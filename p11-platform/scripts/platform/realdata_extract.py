#!/usr/bin/env python3
"""OneClick real-data allowlist extractor (INERT DRAFT, fail-closed).

Pure Python 3.11+ standard library. Implements the policy in
docs/release-pipeline/real_data_extract_policy.json:

  validate_policy             structural + transform + guard checks, pinned
                              MANDATORY_TABLE_CONTROLS, declared output schemas
                              (TABLE_COLUMN_SCHEMAS), plus an optional read-only
                              static parse of committed migrations (columns,
                              types, nullability, REFERENCES, DO-block DDL,
                              unresolved_ddl)
  validate_approval_record    exact 17-field approval_record_schema, TTL, policy
                              hash over the exact policy bytes, tenant scope,
                              row bounds, HMAC-SHA256 (authorized_verified vs
                              structurally_valid_unverified)
  compile_extract_plan        deterministic REPEATABLE READ READ ONLY,
                              parameterized SQL plan with correlated tenant
                              subqueries (dry run only; nothing here connects)
  validate_extracted_rows     in-memory per-table typed output-schema validation
  validate_extracted_dataset  whole-run pre-transfer validation: table set,
                              tenant membership, correlated FK integrity
                              (abort_run_write_nothing)
  validate_extracted_dataset_bytes
                              raw-bytes ingestion boundary (dataset, policy and
                              approval all decoded with loads_strict)
  assert_isolated_local_target_dsn
                              loopback-only, isolated-port-only target guard

This module never connects to a database, never calls a provider API, never
reads .env* files and never prints secret values. The `execute` subcommand is
strictly fail-closed (exit 2) while the policy is an inert draft, and in this
draft it stays blocked even if the flags are flipped: live execution requires a
separate reviewed implementation plus an owner-signed approval_record naming
specific community (org/property) IDs.

Exit codes:
  0  valid / plan compiled (dry run)
  1  invalid input or validation failure
  2  blocked (execute is fail-closed)
"""
import argparse
from datetime import date, datetime, time as dtime, timedelta, timezone
from decimal import Decimal
import hashlib
import hmac
import json
import math
import os
import re
import sys
import unicodedata
import uuid
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

EXIT_OK = 0
EXIT_INVALID = 1
EXIT_BLOCKED = 2

EXPECTED_SOURCE_PROJECT_REF = "lmjmutuggvzuadwreqxx"
EXPECTED_TARGET_PROJECT_ID = "p11-realdata-isolated"
EXPECTED_TARGET_DB = "postgres"
ALLOWED_TARGET_HOSTS = frozenset({"127.0.0.1", "localhost"})
MAX_TTL_DAYS_HARD = 7
MAX_JSON_STRING_LEN_HARD = 200
MAX_TEXT_LEN = 2000
MAX_ARRAY_LEN = 100
SIGNATURE_METHOD = "hmac-sha256"

EXPECTED_SESSION_SETTINGS = {
    "default_transaction_read_only": "on",
    "statement_timeout": "60s",
    "idle_in_transaction_session_timeout": "30s",
}
EXPECTED_DELETION_RECEIPT_FIELDS = (
    "approval_id", "deleted_at", "deleted_by", "paths", "docker_volumes", "container_logs", "caches",
    "exports", "backups", "method", "verification",
)

# Built-in fixtures: a policy may not weaken its own guards below these.
REQUIRED_SESSION_MATCHES = (
    "session_id", "auth_session_id", "widget_session_id", "session_token", "sessionId",
    "authSessionId", "widgetSessionId", "sessionToken", "ga_session_id", "gaSessionId",
    "mySessionId", "SESSION_ID", "sessionIdHash", "session_ids",
)
REQUIRED_SESSION_NON_MATCHES = ("sessions", "engaged_sessions", "session_count", "sessions_total")
REQUIRED_COLUMN_GUARD_MATCHES = (
    "email", "contact_email", "phone", "mobile_phone", "first_name", "last_name", "full_name",
    "notes", "website_url", "address", "attribution", "settings", "metadata", "api_key",
    "access_token", "refresh_token", "password", "client_secret", "webhook", "original_file_name",
)

# Table-level secret-bearing detection for the read-only migration scan.
SECRET_COLUMN_RE = re.compile(
    r"(?i)(secret|password|passwd|credential|api_?key|private_key|access_token|refresh_token|"
    r"auth_token|session_token|id_token|oauth_token|signing_key|encryption_key|access_key)")

# Every format regex below is applied with re.fullmatch (a trailing "\n" never passes) and uses
# ASCII [0-9] instead of \d.
TABLE_NAME_RE = re.compile(r"[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*")
COLUMN_NAME_RE = re.compile(r"[a-z_][a-z0-9_]*")
JSON_KEY_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
SHA256_RE = re.compile(r"[a-f0-9]{64}")
ENV_NAME_RE = re.compile(r"[A-Z][A-Z0-9_]{0,63}")
PLACEHOLDER_RE = re.compile(r"(?i)<\s*placeholder")
SALT_REFERENCE_RE = re.compile(
    r"(?:env:[A-Z][A-Z0-9_]{2,63}|op://[A-Za-z0-9_.\-]+/[A-Za-z0-9_.\-]+/[A-Za-z0-9_.\-]+|"
    r"keychain:[A-Za-z0-9_.\-]{3,64}|vault:[A-Za-z0-9_./\-]{3,128})")
DATE_RE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
TIME_RE = re.compile(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](?:\.[0-9]{1,6})?")
TIMESTAMPTZ_RE = re.compile(
    r"[0-9]{4}-[0-9]{2}-[0-9]{2}[T ](?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](?:\.[0-9]{1,6})?"
    r"(?:Z|[+\-](?:[01][0-9]|2[0-3])(?::?[0-5][0-9])?)")

NON_HUMAN_TOKENS = frozenset({
    "agent", "agents", "bot", "bots", "system", "ai", "claude", "gpt", "chatgpt", "codex", "llm",
    "assistant", "automation", "automated", "robot", "service", "svc", "ci", "cron", "daemon",
    "copilot", "cursor", "openai", "anthropic", "gemini", "machine", "noreply", "script",
    "github", "actions", "workflow", "pipeline", "runner", "gitlab", "circleci", "jenkins", "travis",
    "buildkite", "vercel", "render", "supabase", "dependabot", "renovate", "auto",
})
NON_HUMAN_PREFIXES = ("agent", "bot", "system", "robot", "automation", "svc", "service", "github", "gitlab",
                      "workflow", "pipeline", "runner", "jenkins", "circleci", "buildkite", "dependabot",
                      "renovate")

# Credential / PII / serialized-content scans used on extracted rows (never echo the value).
CREDENTIAL_RES = (
    re.compile(r"(?<![A-Za-z0-9])(?:sk|rk|pk)[-_][A-Za-z0-9_\-]{3,}"),
    re.compile(r"(?<![A-Za-z0-9])AKIA[0-9A-Z]{12,}"),
    re.compile(r"(?<![A-Za-z0-9])AIza[0-9A-Za-z_\-]{10,}"),
    re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/\-=]{3,}"),
    re.compile(r"(?<![A-Za-z0-9])eyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}"),
    re.compile(r"(?<![A-Za-z0-9])re_[A-Za-z0-9_\-]{8,}"),
    re.compile(r"ghp_[A-Za-z0-9]{16,}"),
    re.compile(r"gho_[A-Za-z0-9]{16,}"),
    re.compile(r"xox[baprs]-[A-Za-z0-9\-]{8,}"),
    re.compile(r"whsec_[A-Za-z0-9_\-]{8,}"),
    # Quoted / escaped JSON-style credential assignments: "api_key": "...", \"password\":\"...\"
    re.compile(r"(?i)(?:api_?key|password|passwd|token|secret|client_secret|access_token|refresh_token)"
               r"\\?[\"']?\s*[:=]\s*\\?[\"'][^\"'\\\s]{3,}"),
    # Unquoted assignments: password=hunter2, api_key: abc123
    re.compile(r"(?i)\b(?:api_?key|password|passwd|secret|client_secret|access_token|refresh_token)"
               r"\s*[:=]\s*[^\s\"',;]{3,}"),
)
EMAIL_RE = re.compile(r"[A-Za-z0-9._%+\-]+@((?:[A-Za-z0-9\-]+\.)+[A-Za-z]{2,})")
QUOTED_EMAIL_RE = re.compile(r"\"(?:[^\"\\]|\\.)+\"\s*@\s*((?:[A-Za-z0-9\-]+\.)+[A-Za-z]{2,})")
# Separated NANP forms ((212) 555-0123, 415.555.0123, +1 415 555 0123) OR compact E.164 / 10-15 digit runs
# (+12125550123, 2125550123).
PHONE_RE = re.compile(
    r"(?<![0-9])(?:\+?1[\s.\-]?)?(?:\([0-9]{3}\)[\s.\-]?|[0-9]{3}[\s.\-])[0-9]{3}[\s.\-][0-9]{4}(?![0-9])|"
    r"(?<![A-Za-z0-9_])\+?[1-9][0-9]{9,14}(?![A-Za-z0-9_])")
URL_CREDENTIAL_RE = re.compile(r"(?i)[a-z][a-z0-9+.\-]*://[^/\s@]*:[^/\s@]*@")
URL_QUERY_RE = re.compile(r"(?i)https?://[^\s]*\?")
# Exempt from the phone heuristic: the strictly-validated synthetic phone (^\+1555010[0-9]{4}$ transform).
PHONE_SCAN_EXEMPT = frozenset({("public.leads", "phone")})
# Provider account / campaign identifier columns. A value is exempt from the phone heuristic ONLY when the
# ENTIRE string is an unambiguously prefixed provider ID (act_<digits>, properties/<digits>,
# customers/<digits>). A dashed 3-3-4 Google Ads customer ID is exempt ONLY on a row that declares itself
# Google Ads (public.ad_account_connections.platform == "google_ads" or
# public.fact_marketing_performance.channel_id == "google_ads"). A bare digit string ("2125550123") is
# indistinguishable from a phone number and is exempt ONLY when it is in the caller-supplied, exact
# authorized_provider_ids set; anything else ("call (212) 555-0123", "+12125550123") is scanned like any text.
PROVIDER_ID_COLUMNS = frozenset({
    ("public.fact_marketing_performance", "source_account_id"),
    ("public.fact_marketing_performance", "campaign_id"),
    ("private.ga4_daily_traffic", "account_id"),
    ("public.ad_account_connections", "account_id"),
})
PROVIDER_ID_RE = re.compile(r"^(?:act_[0-9]{4,20}|properties/[0-9]{4,20}|customers/[0-9]{6,20})$")
GOOGLE_ADS_DASHED_ID_RE = re.compile(r"^[0-9]{3}-[0-9]{3}-[0-9]{4}$")
# The ONLY shape a caller-supplied authorized_provider_ids entry may take: bare ASCII digits (no \d: Unicode
# digits are refused too).
AUTHORIZED_PROVIDER_ID_RE = re.compile(r"^[0-9]{6,20}$")
# (table, column) -> the row column whose value "google_ads" licenses the dashed 3-3-4 customer-ID form.
GOOGLE_ADS_PLATFORM_COLUMN = {
    "public.ad_account_connections": "platform",
    "public.fact_marketing_performance": "channel_id",
}
# Declared types never phone-scanned (their format validators already exclude free text).
PHONE_SCAN_SKIP_TYPES = frozenset({"uuid", "date", "time", "timestamptz"})
# Pinned independently of the policy file: the ONLY keys a json_reconstruction may ever emit. A policy edit
# that adds gclid / referrer / visitor / fullAddress (or anything else) fails closed everywhere.
PINNED_SAFE_JSON_RECONSTRUCTION_KEYS = frozenset({"source", "medium", "campaign"})

# FK topology used for deterministic ordering and shared tenant scope.
TABLE_ORDER = (
    "public.organizations",
    "public.properties",
    "public.profiles",
    "public.property_units",
    "public.community_profiles",
    "public.community_brain_settings",
    "public.fact_marketing_performance",
    "private.ga4_daily_traffic",
    "public.ad_account_connections",
    "public.documents",
    "public.workflow_definitions",
    "public.content_templates",
    "public.competitors",
    "public.competitor_units",
    "public.competitor_price_history",
    "public.leads",
    "public.tours",
    "public.tour_bookings",
    "public.lead_scores",
    "public.delivery_outcomes",
)
FK_PARENTS = {
    "public.organizations": {},
    "public.properties": {"org_id": "public.organizations"},
    "public.profiles": {"org_id": "public.organizations"},
    "public.property_units": {"org_id": "public.organizations", "property_id": "public.properties"},
    "public.community_profiles": {"property_id": "public.properties"},
    "public.community_brain_settings": {"property_id": "public.properties"},
    "public.fact_marketing_performance": {"property_id": "public.properties"},
    "private.ga4_daily_traffic": {"property_id": "public.properties"},
    "public.ad_account_connections": {"org_id": "public.organizations", "property_id": "public.properties"},
    "public.documents": {"property_id": "public.properties"},
    "public.workflow_definitions": {"property_id": "public.properties"},
    "public.content_templates": {"property_id": "public.properties"},
    "public.competitors": {"property_id": "public.properties"},
    "public.competitor_units": {"competitor_id": "public.competitors"},
    "public.competitor_price_history": {"competitor_unit_id": "public.competitor_units"},
    "public.leads": {"org_id": "public.organizations", "property_id": "public.properties"},
    "public.tours": {"org_id": "public.organizations", "property_id": "public.properties",
                     "lead_id": "public.leads"},
    "public.tour_bookings": {"property_id": "public.properties", "lead_id": "public.leads"},
    "public.lead_scores": {"lead_id": "public.leads"},
    "public.delivery_outcomes": {"org_id": "public.organizations", "property_id": "public.properties",
                                 "lead_id": "public.leads"},
}
# Ownership columns carried by a parent: a child that also holds these columns must match them
# (correlated tuple IN at the source; correlated equality in validate_extracted_dataset).
PARENT_OWNERSHIP = {
    "public.properties": ("org_id",),
    "public.leads": ("property_id", "org_id"),
}
ROOT_FILTERS = {"public.organizations": ("id", "org_ids"), "public.properties": ("id", "property_ids")}
# Deterministic ordering keys (tables without a single `id`).
ORDER_KEYS = {
    "public.community_brain_settings": ("property_id",),
    "private.ga4_daily_traffic": ("property_id", "account_id", "day", "channel"),
}
WINDOW_COLUMNS = {
    "public.fact_marketing_performance": ("date", "date"),
    "private.ga4_daily_traffic": ("day", "date"),
    "public.competitor_price_history": ("recorded_at", "timestamp"),
}
# The only external FK exemption: profiles.id -> auth.users is remapped to a synthetic local UUID.
EXTERNAL_FK_EXEMPTIONS = {("public.profiles", "id"): ("auth.users", "remap_auth_uuid")}

# Pinned independently of the policy file: a policy edit can never relax these.
MANDATORY_TABLE_CONTROLS = {
    "public.profiles": {"transforms": {"id": ("remap_auth_uuid",), "full_name": ("prefixed_md5",)}},
    "public.community_brain_settings": {"transforms": {"ingestion_enabled": ("false",),
                                                       "private_delivery_enabled": ("false",)}},
    "public.ad_account_connections": {"transforms": {"is_active": ("false",)}},
    "public.competitors": {"transforms": {"is_active": ("false",)}},
    "public.workflow_definitions": {"transforms": {"is_active": ("false",)}},
    "public.content_templates": {"transforms": {"is_active": ("false",)}},
    "public.leads": {"transforms": {"first_name": ("label",), "last_name": ("md5_hex", "prefixed_md5"),
                                    "email": ("local_invalid_email",), "phone": ("synthetic_phone",)},
                     "json_reconstruction": ("attribution",)},
    "public.tours": {"transforms": {"slot_id": ("null",)}, "json_reconstruction": ("attribution",)},
    "public.tour_bookings": {"transforms": {"slot_id": ("null",)}, "json_reconstruction": ("attribution",)},
    "public.competitor_price_history": {"transforms": {"capture_id": ("null",)}},
}
STRICT_NULL_COLUMNS = (("public.tours", "slot_id"), ("public.tour_bookings", "slot_id"),
                       ("public.competitor_price_history", "capture_id"))

# Declared output schema of every allowlisted column as EXTRACTED: (type, nullable). Types are the
# final settled SQL types from the committed migrations (validate_policy --migrations-dir cross-checks
# them); nullability is the DDL nullability tightened where the extract itself guarantees a value
# (tenant-scope / FK filter columns, window columns, non-NULL transforms, json_reconstruction).
NOTNULL, NULLABLE = False, True
TABLE_COLUMN_SCHEMAS = {}  # filled below


def _schema(**cols):
    return {c: (v[0], v[1]) for c, v in cols.items()}


TABLE_COLUMN_SCHEMAS.update({
    "public.organizations": _schema(
        id=("uuid", NOTNULL), name=("text", NOTNULL), subscription_tier=("text", NULLABLE), created_at=("timestamptz", NULLABLE)),
    "public.properties": _schema(
        id=("uuid", NOTNULL), org_id=("uuid", NOTNULL), name=("text", NOTNULL), property_type=("text", NULLABLE),
        subject_kind=("text", NOTNULL), unit_count=("int", NULLABLE), year_built=("int", NULLABLE),
        created_at=("timestamptz", NULLABLE), updated_at=("timestamptz", NULLABLE)),
    "public.property_units": _schema(
        id=("uuid", NOTNULL), org_id=("uuid", NOTNULL), property_id=("uuid", NOTNULL), unit_type=("text", NOTNULL),
        bedrooms=("int", NOTNULL), bathrooms=("numeric", NULLABLE), sqft_min=("int", NULLABLE), sqft_max=("int", NULLABLE),
        rent_min=("numeric", NULLABLE), rent_max=("numeric", NULLABLE), deposit=("numeric", NULLABLE), available_count=("int", NULLABLE),
        active=("boolean", NOTNULL), effective_at=("timestamptz", NULLABLE), expires_at=("timestamptz", NULLABLE),
        source=("text", NOTNULL), review_status=("text", NOTNULL), created_at=("timestamptz", NULLABLE),
        last_updated_at=("timestamptz", NULLABLE)),
    "public.community_profiles": _schema(
        id=("uuid", NOTNULL), property_id=("uuid", NOTNULL), community_type=("text", NULLABLE), legal_name=("text", NULLABLE),
        unit_count=("int", NULLABLE), year_built=("int", NULLABLE), intake_completed_at=("timestamptz", NULLABLE),
        created_at=("timestamptz", NULLABLE), updated_at=("timestamptz", NULLABLE)),
    "public.community_brain_settings": _schema(
        property_id=("uuid", NOTNULL), context_enabled=("boolean", NOTNULL), ingestion_enabled=("boolean", NOTNULL),
        feedback_enabled=("boolean", NOTNULL), portfolio_enabled=("boolean", NOTNULL),
        private_delivery_enabled=("boolean", NOTNULL), policy_revision=("int", NOTNULL), updated_at=("timestamptz", NOTNULL)),
    "public.fact_marketing_performance": _schema(
        id=("uuid", NOTNULL), property_id=("uuid", NOTNULL), channel_id=("text", NULLABLE), campaign_id=("text", NOTNULL),
        campaign_name=("text", NULLABLE), source_account_id=("text", NULLABLE), date=("date", NOTNULL), impressions=("bigint", NULLABLE),
        clicks=("bigint", NULLABLE), conversions=("numeric", NULLABLE), spend=("numeric", NULLABLE), currency_code=("text", NULLABLE),
        created_at=("timestamptz", NULLABLE)),
    "private.ga4_daily_traffic": _schema(
        property_id=("uuid", NOTNULL), account_id=("text", NOTNULL), day=("date", NOTNULL), channel=("text", NOTNULL),
        sessions=("bigint", NOTNULL), engaged_sessions=("bigint", NOTNULL), key_events=("numeric", NOTNULL),
        timezone=("text", NOTNULL), job_id=("uuid", NOTNULL)),
    "public.ad_account_connections": _schema(
        id=("uuid", NOTNULL), org_id=("uuid", NOTNULL), property_id=("uuid", NOTNULL), platform=("text", NOTNULL),
        account_id=("text", NOTNULL), account_name=("text", NULLABLE), account_timezone=("text", NULLABLE), currency=("text", NULLABLE),
        is_active=("boolean", NOTNULL), created_at=("timestamptz", NULLABLE), updated_at=("timestamptz", NULLABLE)),
    "public.competitors": _schema(
        id=("uuid", NOTNULL), property_id=("uuid", NOTNULL), name=("text", NOTNULL), is_active=("boolean", NOTNULL),
        property_type=("text", NULLABLE), units_count=("int", NULLABLE), year_built=("int", NULLABLE),
        last_scraped_at=("timestamptz", NULLABLE), version=("int", NOTNULL), created_at=("timestamptz", NULLABLE),
        updated_at=("timestamptz", NULLABLE)),
    "public.competitor_units": _schema(
        id=("uuid", NOTNULL), competitor_id=("uuid", NOTNULL), unit_type=("text", NOTNULL), bedrooms=("int", NOTNULL),
        bathrooms=("numeric", NULLABLE), sqft_min=("int", NULLABLE), sqft_max=("int", NULLABLE), rent_min=("numeric", NULLABLE),
        rent_max=("numeric", NULLABLE), deposit=("numeric", NULLABLE), available_count=("int", NULLABLE), version=("int", NOTNULL),
        created_at=("timestamptz", NULLABLE), last_updated_at=("timestamptz", NULLABLE)),
    "public.competitor_price_history": _schema(
        id=("uuid", NOTNULL), competitor_unit_id=("uuid", NOTNULL), recorded_at=("timestamptz", NOTNULL),
        rent_min=("numeric", NULLABLE), rent_max=("numeric", NULLABLE), available_count=("int", NULLABLE), source=("text", NULLABLE),
        capture_id=("uuid", NULLABLE)),
    "public.documents": _schema(
        id=("uuid", NOTNULL), property_id=("uuid", NOTNULL), original_file_type=("text", NULLABLE),
        original_file_size=("bigint", NULLABLE), embedding_model=("text", NULLABLE), embedding_recipe=("text", NULLABLE),
        created_at=("timestamptz", NULLABLE)),
    "public.workflow_definitions": _schema(
        id=("uuid", NOTNULL), property_id=("uuid", NOTNULL), name=("text", NOTNULL), trigger_on=("text", NOTNULL),
        is_active=("boolean", NOTNULL), created_at=("timestamptz", NULLABLE), updated_at=("timestamptz", NULLABLE)),
    "public.content_templates": _schema(
        id=("uuid", NOTNULL), property_id=("uuid", NOTNULL), name=("text", NOTNULL), content_type=("text", NOTNULL),
        platform=("text_array", NULLABLE), is_active=("boolean", NOTNULL), is_default=("boolean", NULLABLE),
        created_at=("timestamptz", NULLABLE), updated_at=("timestamptz", NULLABLE)),
    "public.profiles": _schema(
        id=("uuid", NOTNULL), org_id=("uuid", NOTNULL), role=("text", NULLABLE), created_at=("timestamptz", NULLABLE),
        full_name=("text", NOTNULL)),
    "public.leads": _schema(
        id=("uuid", NOTNULL), org_id=("uuid", NOTNULL), property_id=("uuid", NOTNULL), source=("text", NULLABLE), status=("text", NULLABLE),
        bedrooms=("text", NULLABLE), move_in_date=("date", NULLABLE), score=("int", NULLABLE), score_bucket=("text", NULLABLE),
        consent=("boolean", NOTNULL), consented_at=("timestamptz", NULLABLE), attribution=("jsonb_reconstructed", NOTNULL),
        created_at=("timestamptz", NULLABLE), updated_at=("timestamptz", NULLABLE), first_name=("text", NOTNULL),
        last_name=("text", NOTNULL), email=("text", NOTNULL), phone=("text", NOTNULL)),
    "public.tours": _schema(
        id=("uuid", NOTNULL), org_id=("uuid", NOTNULL), property_id=("uuid", NOTNULL), lead_id=("uuid", NOTNULL),
        tour_date=("date", NOTNULL), tour_time=("time", NOTNULL), duration_minutes=("int", NOTNULL), tour_type=("text", NULLABLE),
        status=("text", NULLABLE), schedule_timezone=("text", NULLABLE), schedule_version=("int", NOTNULL), slot_id=("uuid", NULLABLE),
        attribution=("jsonb_reconstructed", NOTNULL), created_at=("timestamptz", NULLABLE), updated_at=("timestamptz", NULLABLE)),
    "public.tour_bookings": _schema(
        id=("uuid", NOTNULL), property_id=("uuid", NOTNULL), lead_id=("uuid", NOTNULL), scheduled_date=("date", NOTNULL),
        scheduled_time=("time", NOTNULL), duration_minutes=("int", NULLABLE), status=("text", NULLABLE), source=("text", NULLABLE),
        schedule_timezone=("text", NULLABLE), schedule_version=("int", NOTNULL), slot_id=("uuid", NULLABLE),
        attribution=("jsonb_reconstructed", NOTNULL), completed_at=("timestamptz", NULLABLE), created_at=("timestamptz", NULLABLE),
        updated_at=("timestamptz", NULLABLE)),
    "public.lead_scores": _schema(
        id=("uuid", NOTNULL), lead_id=("uuid", NOTNULL), model_version=("text", NULLABLE), total_score=("int", NOTNULL),
        behavior_score=("int", NULLABLE), completeness_score=("int", NULLABLE), engagement_score=("int", NULLABLE),
        source_score=("int", NULLABLE), timing_score=("int", NULLABLE), score_bucket=("text", NOTNULL), scored_at=("timestamptz", NULLABLE),
        expires_at=("timestamptz", NULLABLE), created_at=("timestamptz", NULLABLE)),
    "public.delivery_outcomes": _schema(
        id=("uuid", NOTNULL), org_id=("uuid", NOTNULL), property_id=("uuid", NOTNULL), lead_id=("uuid", NOTNULL), stage=("text", NOTNULL),
        state=("text", NOTNULL), occurred_on=("date", NOTNULL), source=("text", NOTNULL), revision=("int", NOTNULL),
        updated_at=("timestamptz", NOTNULL)),
})
SCHEMA_TYPES = frozenset({"uuid", "int", "bigint", "numeric", "boolean", "date", "time", "timestamptz", "text",
                          "text_array", "jsonb_reconstructed"})
# SQL type class (from the migration parser) -> declared extract type it may be declared as.
SQL_CLASS_TO_SCHEMA = {
    "uuid": "uuid", "int": "int", "bigint": "bigint", "numeric": "numeric", "boolean": "boolean",
    "date": "date", "time": "time", "timestamptz": "timestamptz", "text": "text", "text_array": "text_array",
    "jsonb": "jsonb_reconstructed",
}
TRANSFORM_OUTPUT_TYPES = {"false": "boolean", "label": "text", "remap_auth_uuid": "uuid", "md5_hex": "text",
                          "prefixed_md5": "text", "local_invalid_email": "text", "synthetic_phone": "text"}


class ValidationError(Exception):
    """Fail-closed validation error carrying every violation found."""

    def __init__(self, errors):
        if isinstance(errors, str):
            errors = [errors]
        self.errors = list(errors)
        super().__init__("; ".join(self.errors))


# --------------------------------------------------------------------------- helpers

def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def _strict_uuid(v):
    if not isinstance(v, str) or not UUID_RE.fullmatch(v):
        return False
    try:
        return str(uuid.UUID(v)) == v and v != "00000000-0000-0000-0000-000000000000"
    except ValueError:
        return False


def _parse_aware(v):
    if not isinstance(v, str) or not v.strip():
        return None
    try:
        dt = datetime.fromisoformat(v)
    except ValueError:
        return None
    if dt.tzinfo is None or dt.utcoffset() is None:
        return None
    return dt


def _qi(name):
    """Double-quote an already-validated identifier."""
    if not isinstance(name, str) or not COLUMN_NAME_RE.fullmatch(name):
        raise ValidationError(f"refusing to quote non-validated identifier {name!r}")
    return '"' + name + '"'


def _qt(table):
    schema, name = table.split(".", 1)
    return f"{_qi(schema)}.{_qi(name)}"


def _uuid_list(values):
    for v in values:
        if not _strict_uuid(v):
            raise ValidationError("non-UUID value refused in tenant scope")
    return "(" + ", ".join(f"'{v}'::uuid" for v in sorted(values)) + ")"


def policy_sha256(policy_bytes):
    return hashlib.sha256(policy_bytes).hexdigest()


def _reject_duplicate_keys(pairs):
    seen = {}
    for k, v in pairs:
        if k in seen:
            raise ValidationError(f"duplicate JSON object key refused: {k!r}")
        seen[k] = v
    return seen


def _reject_constant(name):
    raise ValidationError(f"non-finite JSON number refused: {name}")


def loads_strict(data, what="JSON"):
    """json.loads with duplicate-key and NaN/Infinity rejection."""
    if isinstance(data, (bytes, bytearray)):
        try:
            data = bytes(data).decode("utf-8")
        except UnicodeDecodeError:
            raise ValidationError(f"{what} is not valid UTF-8") from None
    try:
        return json.loads(data, object_pairs_hook=_reject_duplicate_keys, parse_constant=_reject_constant)
    except json.JSONDecodeError as exc:
        raise ValidationError(f"{what} is not valid JSON: {exc.msg}") from None
    except ValidationError as exc:
        raise ValidationError([f"{what}: {e}" for e in exc.errors]) from None


def load_policy_file(path):
    data = Path(path).read_bytes()
    return loads_strict(data, "policy"), data


class _VerifiedPolicy:
    """Policy bytes parsed exactly ONCE (loads_strict) and threaded through every authorizing call so the
    dict, the bytes and their sha256 can never diverge."""
    __slots__ = ("policy", "policy_bytes", "sha256")

    def __init__(self, policy, policy_bytes, sha256):
        self.policy, self.policy_bytes, self.sha256 = policy, policy_bytes, sha256

    @classmethod
    def from_bytes(cls, policy_bytes, policy=None):
        if not isinstance(policy_bytes, (bytes, bytearray)):
            raise ValidationError("policy_bytes must be bytes")
        data = bytes(policy_bytes)
        parsed = loads_strict(data, "policy")
        if not isinstance(parsed, dict):
            raise ValidationError("policy must be a JSON object")
        if policy is not None and policy != parsed:
            raise ValidationError("policy dict does not match the exact policy_bytes; refusing (fail closed)")
        return cls(parsed, data, policy_sha256(data))


def _verified_policy(policy, policy_bytes=None):
    """Return a _VerifiedPolicy; raw bytes are REQUIRED (an existing _VerifiedPolicy is reused as-is)."""
    if isinstance(policy, _VerifiedPolicy):
        if policy_bytes is not None and bytes(policy_bytes) != policy.policy_bytes:
            raise ValidationError("policy_bytes do not match the verified policy; refusing (fail closed)")
        return policy
    if isinstance(policy, (bytes, bytearray)) and policy_bytes is None:
        policy_bytes, policy = policy, None
    if not isinstance(policy_bytes, (bytes, bytearray)):
        raise ValidationError("policy_bytes are required (pass raw policy bytes) to verify policy_sha256")
    return _VerifiedPolicy.from_bytes(policy_bytes, policy)


def _policy_and_bytes(policy, policy_bytes=None):
    """Accept a dict or raw bytes. Bytes are parsed ONCE with duplicate-key rejection; when both are
    given, the dict must equal the parsed bytes and the parsed bytes are used exclusively."""
    if isinstance(policy, _VerifiedPolicy):
        vp = _verified_policy(policy, policy_bytes)
        return vp.policy, vp.policy_bytes
    if isinstance(policy, (bytes, bytearray)):
        policy_bytes, policy = bytes(policy), None
    if policy_bytes is not None:
        if not isinstance(policy_bytes, (bytes, bytearray)):
            raise ValidationError("policy_bytes must be bytes")
        parsed = loads_strict(bytes(policy_bytes), "policy")
        if policy is not None and policy != parsed:
            raise ValidationError("policy dict does not match the exact policy_bytes; refusing (fail closed)")
        policy, policy_bytes = parsed, bytes(policy_bytes)
    if not isinstance(policy, dict):
        raise ValidationError("policy must be a JSON object")
    return policy, policy_bytes


def _policy_from_bytes(policy, policy_bytes):
    """Authorizing paths: raw policy bytes are REQUIRED."""
    vp = _verified_policy(policy, policy_bytes)
    return vp.policy, vp.policy_bytes


def allowlist_index(policy):
    return {e["table"]: e for e in policy.get("allowlist", []) if isinstance(e, dict) and "table" in e}


# --------------------------------------------------------------------------- transforms

_SALT = r":'salt'"
_MD5 = r"left\(\s*md5\(\s*id::text\s*\|\|\s*" + _SALT + r"\s*\)\s*,\s*([0-9]+)\s*\)"
_LABEL = r"'([A-Za-z][A-Za-z0-9 _\-]{0,31})'"
_PREFIX = r"'([A-Za-z][A-Za-z0-9 _\-]{0,31})'"
TRANSFORM_TEMPLATES = (
    ("null", re.compile(r"NULL", re.I)),
    ("false", re.compile(r"false")),
    ("label", re.compile(_LABEL)),
    ("remap_auth_uuid", re.compile(r"remap_to_synthetic_local_auth_user_uuid\(\s*id\s*\)")),
    ("md5_hex", re.compile(_MD5)),
    ("prefixed_md5", re.compile(_PREFIX + r"\s*\|\|\s*" + _MD5)),
    ("local_invalid_email", re.compile(
        r"'([a-z][a-z0-9\-]{0,31})'\s*\|\|\s*" + _MD5 + r"\s*\|\|\s*'@local\.invalid'")),
    ("synthetic_phone", re.compile(
        r"'\+1555010'\s*\|\|\s*lpad\(\s*\(\s*abs\(\s*hashtext\(\s*id::text\s*\|\|\s*" + _SALT +
        r"\s*\)\s*\)\s*%\s*10000\s*\)::text\s*,\s*4\s*,\s*'0'\s*\)")),
)
SALTED_KINDS = frozenset({"md5_hex", "prefixed_md5", "local_invalid_email", "synthetic_phone", "remap_auth_uuid"})


def classify_transform(column, expr):
    """Return a parsed transform dict or raise ValidationError with the reason."""
    if not isinstance(expr, str) or not expr.strip():
        raise ValidationError(f"transform for {column} must be a non-empty string")
    e = expr.strip()
    if PLACEHOLDER_RE.search(e):
        raise ValidationError(f"transform for {column} contains a <PLACEHOLDER")
    low = e.lower()
    if re.search(r"\bcoalesce\s*\(", low):
        raise ValidationError(f"transform for {column} uses coalesce(...) which can echo the raw value")
    if "->>" in e and "jsonb_typeof" not in low:
        raise ValidationError(f"transform for {column} uses unguarded JSON extraction (->>)")
    ident = re.sub(r'[\s"()]', "", low)
    ident = re.sub(r"::[a-z ]+$", "", ident)
    if ident.split(".")[-1] == column.lower():
        raise ValidationError(f"transform for {column} is an identity pass-through")
    if re.search(r"(?<!')(?<![A-Za-z0-9_]):salt\b", e):
        raise ValidationError(f"transform for {column} uses bare :salt; bind the salt as :'salt'")
    for kind, rx in TRANSFORM_TEMPLATES:
        m = rx.fullmatch(e)
        if not m:
            continue
        out = {"kind": kind, "expr": e}
        if kind == "label":
            out["value"] = m.group(1)
        elif kind == "md5_hex":
            out["n"] = int(m.group(1))
        elif kind in ("prefixed_md5", "local_invalid_email"):
            out["prefix"], out["n"] = m.group(1), int(m.group(2))
        if "n" in out and not 4 <= out["n"] <= 32:
            raise ValidationError(f"transform for {column} md5 length must be 4..32")
        return out
    if "||" in e:
        raise ValidationError(f"transform for {column} is a raw string concatenation (||) outside approved templates")
    raise ValidationError(f"transform for {column} is not an approved non-identity template")


def transform_sql(column, parsed, alias="t"):
    """Regenerate SQL from the parsed template (policy text is never interpolated)."""
    salt = ":'salt'"
    idref = f'{alias}."id"::text'
    k = parsed["kind"]
    if k == "null":
        return "NULL"
    if k == "false":
        return "false"
    if k == "label":
        return f"'{parsed['value']}'"
    if k == "remap_auth_uuid":
        return f"md5('p11-realdata-auth-user:' || {idref} || {salt})::uuid"
    md5 = f"left(md5({idref} || {salt}), {parsed.get('n', 0)})"
    if k == "md5_hex":
        return md5
    if k == "prefixed_md5":
        return f"'{parsed['prefix']}' || {md5}"
    if k == "local_invalid_email":
        return f"'{parsed['prefix']}' || {md5} || '@local.invalid'"
    if k == "synthetic_phone":
        return f"'+1555010' || lpad((abs(hashtext({idref} || {salt})) % 10000)::text, 4, '0')"
    raise ValidationError(f"unknown transform kind for {column}")


def value_validator(parsed):
    k = parsed["kind"]
    if k == "null":
        return lambda v: v is None
    if k == "false":
        return lambda v: v is False
    if k == "label":
        return lambda v: isinstance(v, str) and v == parsed["value"]
    if k == "remap_auth_uuid":
        return lambda v: isinstance(v, uuid.UUID) or (isinstance(v, str) and _strict_uuid(v))
    n = parsed.get("n", 0)
    if k == "md5_hex":
        rx = re.compile(r"[0-9a-f]{%d}" % n)
    elif k == "prefixed_md5":
        rx = re.compile(re.escape(parsed["prefix"]) + r"[0-9a-f]{%d}" % n)
    elif k == "local_invalid_email":
        rx = re.compile(re.escape(parsed["prefix"]) + r"[0-9a-f]{%d}@local\.invalid" % n)
    elif k == "synthetic_phone":
        rx = re.compile(r"\+1555010[0-9]{4}")
    else:
        return lambda v: False
    return lambda v: isinstance(v, str) and rx.fullmatch(v) is not None


def json_reconstruction_sql(column, keys, max_len, alias=None):
    ref = f'{alias}."{column}"' if alias else column
    parts = [f"'{k}', CASE WHEN jsonb_typeof({ref}->'{k}') = 'string' THEN left({ref}->>'{k}', {max_len}) "
             f"ELSE NULL END" for k in keys]
    return "jsonb_strip_nulls(jsonb_build_object(" + ", ".join(parts) + "))"


def _norm_ws(s):
    return re.sub(r"\s+", " ", s.strip())


def validate_json_reconstruction(table, column, spec, policy, session_rx, column_rx):
    errs = []
    if not isinstance(spec, dict) or spec.get("type") != "json_reconstruction":
        return [f"{table}.{column}: source_side_transforms must be type json_reconstruction"]
    safe = set(policy.get("safe_json_reconstruction_keys") or [])
    keys = spec.get("allowed_keys")
    if not isinstance(keys, list) or not keys or not all(isinstance(k, str) for k in keys):
        return [f"{table}.{column}: allowed_keys must be a non-empty string list"]
    if len(set(keys)) != len(keys):
        errs.append(f"{table}.{column}: duplicate allowed_keys")
    max_len = spec.get("max_string_length")
    if not _is_int(max_len) or not 1 <= max_len <= MAX_JSON_STRING_LEN_HARD:
        errs.append(f"{table}.{column}: max_string_length must be an int in 1..{MAX_JSON_STRING_LEN_HARD}")
        max_len = None
    kt = spec.get("key_types")
    if not isinstance(kt, dict) or set(kt) != set(keys) or any(v != "string|null" for v in kt.values()):
        errs.append(f"{table}.{column}: key_types must declare exactly allowed_keys as string|null")
    sql = spec.get("sql")
    sql_keys = re.findall(r"'([^']*)'\s*,\s*CASE", sql) if isinstance(sql, str) else []
    all_keys = set(keys) | set(kt or {}) | set(sql_keys)
    for k in sorted(all_keys):
        if not JSON_KEY_RE.fullmatch(k):
            errs.append(f"{table}.{column}: invalid reconstructed key {k!r}")
            continue
        if session_rx.search(k):
            errs.append(f"{table}.{column}: reconstructed key {k} matches session_identifier_guard (hard block)")
        if column_rx.search(k) or SECRET_COLUMN_RE.search(k):
            errs.append(f"{table}.{column}: reconstructed key {k} matches column/secret guard")
        if k not in safe:
            errs.append(f"{table}.{column}: reconstructed key {k} is not in safe_json_reconstruction_keys")
        if k not in PINNED_SAFE_JSON_RECONSTRUCTION_KEYS:
            errs.append(f"{table}.{column}: reconstructed key {k} is not in the code-pinned "
                        f"PINNED_SAFE_JSON_RECONSTRUCTION_KEYS (source/medium/campaign)")
    if not isinstance(sql, str) or not sql.strip():
        errs.append(f"{table}.{column}: json_reconstruction sql missing")
    else:
        if PLACEHOLDER_RE.search(sql):
            errs.append(f"{table}.{column}: json_reconstruction sql contains a <PLACEHOLDER")
        if sql.count("->>") > sql.count("jsonb_typeof"):
            errs.append(f"{table}.{column}: unguarded JSON extraction (->> without jsonb_typeof = 'string')")
        if re.search(r"\bcoalesce\s*\(", sql, re.I):
            errs.append(f"{table}.{column}: coalesce(...) refused in json_reconstruction")
        for n in re.findall(r"left\(\s*" + re.escape(column) + r"->>'[^']*'\s*,\s*([0-9]+)\s*\)", sql):
            if int(n) > MAX_JSON_STRING_LEN_HARD or (max_len is not None and int(n) != max_len):
                errs.append(f"{table}.{column}: reconstructed string length {n} exceeds/mismatches max_string_length")
        if max_len is not None and sql_keys:
            canonical = json_reconstruction_sql(column, sql_keys, max_len)
            if _norm_ws(sql) != _norm_ws(canonical):
                errs.append(f"{table}.{column}: json_reconstruction sql is not the exact guarded template")
            if list(sql_keys) != list(keys):
                errs.append(f"{table}.{column}: json_reconstruction sql keys differ from allowed_keys")
        elif not sql_keys:
            errs.append(f"{table}.{column}: json_reconstruction sql is not the exact guarded template")
    return errs


def pinned_reconstruction_key_errors(allow):
    """Independent code-pinned check of every json_reconstruction key list (never derived from policy)."""
    errs = []
    for t, entry in sorted(allow.items()):
        sst = entry.get("source_side_transforms") if isinstance(entry, dict) else None
        if not isinstance(sst, dict):
            continue
        for c, spec in sorted(sst.items()):
            if not isinstance(spec, dict):
                continue
            keys = set()
            for field in ("allowed_keys", "key_types"):
                v = spec.get(field)
                if isinstance(v, (list, dict)):
                    keys |= {k for k in v if isinstance(k, str)}
                    if any(not isinstance(k, str) for k in v):
                        errs.append(f"{t}.{c}: non-string reconstructed key in {field}")
            sql = spec.get("sql")
            if isinstance(sql, str):
                keys |= set(re.findall(r"'([^']*)'\s*,\s*CASE", sql))
            bad = sorted(keys - PINNED_SAFE_JSON_RECONSTRUCTION_KEYS)
            if bad:
                errs.append(f"{t}.{c}: reconstructed keys {', '.join(bad)} are outside the code-pinned "
                            f"PINNED_SAFE_JSON_RECONSTRUCTION_KEYS (source/medium/campaign)")
    return errs


# --------------------------------------------------------------------------- migrations

_DO_TAIL_RE = re.compile(r"(?is)(?:^|[^A-Za-z0-9_])DO(?:\s+LANGUAGE\s+[A-Za-z_]+)?\s*$")
_DDL_START_RE = re.compile(
    r"(?is)\b(?:CREATE\s+(?:(?:GLOBAL|LOCAL)\s+)?(?:(?:TEMP|TEMPORARY|UNLOGGED)\s+)?TABLE|ALTER\s+TABLE|"
    r"DROP\s+TABLE)\b")
# --------------------------------------------------------------------------- dynamic EXECUTE (closed allowlist)
#
# Every EXECUTE inside a DO block is FAIL CLOSED (recorded as [None], an unresolved dynamic DDL target) unless
# the WHOLE statement strictly matches one of three closed, provably non-table-shape forms (exempt, []):
#
#   Form 1  EXECUTE '<lit>' / EXECUTE $tag$<lit>$tag$            one static statement
#   Form 2  EXECUTE format('<lit>', args...)                      one closed safe template
#   Form 3  EXECUTE <v> / EXECUTE replace(<v>, <patch>, <patch>)  <v> only ever holds pg_get_functiondef(...)
#
# (optional trailing USING / INTO for Forms 1 and 2). Nothing is string-emulated: there is no folding of ||,
# concat(), chr(), E'' / U&'' escapes, trim(), reverse(), CASE, variables, etc. Any expression outside the
# three forms - whatever it would evaluate to - is [None].
#
# Known-target exception (reporting only): a Form 1 literal or a Form 2 template (only %I placeholders) that is
# ONE "ALTER TABLE <literal table> <actions>" statement whose actions are NOT all on the safe list records
# [<literal table>] (still unresolved_ddl; validate_policy rejects it when the table is allowlisted).

_TABLE_DDL_WORDS_RE = re.compile(
    r"(?i)\b(?:create|alter|drop)\s+(?:(?:global|local)\s+)?(?:(?:temp|temporary|unlogged|foreign)\s+)?table\b")
_CREATE_ROUTINE_RE = re.compile(r"(?i)\bcreate\s+(?:or\s+replace\s+)?(?:function|procedure)\b")
_TRAILING_DO_RE = re.compile(r"(?is)\bdo(?:\s+language\s+\S+)?\s*$")
_IDENT = r"[A-Za-z_][A-Za-z0-9_$]*"
_IDENT_FULL_RE = re.compile(_IDENT)
_FIELD_FULL_RE = re.compile(rf"({_IDENT})\s*\.\s*({_IDENT})")
_PLAIN_LITERAL_RE = re.compile(r"'(?:[^']|'')*'")
_DOLLAR_TAG_RE = re.compile(r"\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$")
_FORMAT_CALL_RE = re.compile(r"(?is)\s*(?:pg_catalog\s*\.\s*)?format\s*\(")
_REPLACE_CALL_RE = re.compile(r"(?is)\s*(?:pg_catalog\s*\.\s*)?replace\s*\(")
_FUNCDEF_CALL_RE = re.compile(r"(?is)\s*(?:pg_catalog\s*\.\s*)?pg_get_functiondef\s*\(")
_TRAILING_USING_INTO_RE = re.compile(r"(?is)\s*(?:(?:using|into)\b.*)?")

# format() placeholders inside a parsed template (a NUL / \x01 / \x02 in the source template fails closed, so a
# literal can never spoof a marker). %% becomes \x02 (a neutral non-identifier character).
P_I, P_L, P_S = "\x01I\x01", "\x01L\x01", "\x01S\x01"
_MARKER_PCT = "\x02"

# The ONLY ALTER TABLE actions that cannot change a table's columns, types, nullability, defaults or FKs. Only a
# %I placeholder (a quoted identifier) may stand in a name slot. ADD CONSTRAINT ... CHECK (...) is parsed with a
# balanced, quote-aware parenthesis match; after its ')' only NO INHERIT / NOT VALID may follow.
_SAFE_NAME = r"(?:\x01I\x01|\"(?:[^\"]|\"\")+\"|[A-Za-z_][A-Za-z0-9_$]*)"
_DYNAMIC_SAFE_ALTER_ACTION_RE = re.compile(
    r"(?is)(?:(?:enable|disable|force|no\s+force)\s+row\s+level\s+security|"
    r"validate\s+constraint\s+" + _SAFE_NAME + r"|"
    r"owner\s+to\s+" + _SAFE_NAME + r"|"
    r"replica\s+identity\s+(?:default|full|nothing|using\s+index\s+" + _SAFE_NAME + r"))")
_DYNAMIC_CHECK_ACTION_RE = re.compile(r"(?is)add\s+constraint\s+" + _SAFE_NAME + r"\s+check\s*(?=\()")
_DYNAMIC_CHECK_TAIL_RE = re.compile(r"(?is)(?:\s+(?:no\s+inherit|not\s+valid))*\s*")
_ALTER_HEAD_RE = re.compile(r"(?is)\s*alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?")
_TPL_NAME = r'(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*|\x01I\x01)'
_ALTER_TARGET_RE = re.compile(r"(?s)(?:(\x01S\x01)|(" + _TPL_NAME + r")(?:\s*\.\s*(" + _TPL_NAME + r"))?)(?=\s)")
_DYNAMIC_TARGET_KEYWORDS = frozenset({"if", "only", "as", "of", "select", "with", "exists", "not", "table",
                                      "partition", "like", "using", "all"})
# Statement verbs with no possible table-shape effect (Form 1 / Form 2 templates).
_POLICY_VERB_RE = re.compile(r"(?is)\s*(?:create\s+(?:or\s+replace\s+)?|drop\s+)policy\b")
_GRANT_VERB_RE = re.compile(r"(?is)\s*(?:grant|revoke)\b")
_TRIGGER_VERB_RE = re.compile(r"(?is)\s*(?:create\s+(?:or\s+replace\s+)?(?:constraint\s+)?|drop\s+)trigger\b")
_FUNCTION_VERB_RE = re.compile(r"(?is)\s*(?:create\s+(?:or\s+replace\s+)?|alter\s+)function\b")
_DML_VERB_RE = re.compile(r"(?is)\s*(?:update|insert|delete|select)\b")
# A pg_proc / information_schema-sourced "%s" argument: comma-joined %I-quoted identifiers.
_IDENT_LIST_SELECT_RE = re.compile(
    r"(?is)\s*(?:pg_catalog\s*\.\s*)?string_agg\s*\(\s*"
    r"(?:(?:pg_catalog\s*\.\s*)?format\s*\(\s*'%I'\s*,\s*" + _IDENT + r"(?:\s*\.\s*" + _IDENT + r")?\s*\)|"
    r"(?:pg_catalog\s*\.\s*)?quote_ident\s*\(\s*" + _IDENT + r"(?:\s*\.\s*" + _IDENT + r")?\s*\))"
    r"\s*,\s*'[, ]*'\s*(?:order\s+by\s+" + _IDENT + r"(?:\s*\.\s*" + _IDENT + r")?(?:\s+(?:asc|desc))?"
    r"(?:\s*,\s*" + _IDENT + r"(?:\s*\.\s*" + _IDENT + r")?(?:\s+(?:asc|desc))?)*)?\s*\)\s*")
_PG_PROC_ARGS_RE = re.compile(
    r"(?is)\s*(?:pg_catalog\s*\.\s*)?pg_get_function_(?:identity_)?arguments\s*\(\s*" + _IDENT +
    r"\s*\.\s*oid\s*\)\s*")
_SIMPLE_E_ESCAPES = {"n": "\n", "t": "\t", "r": "\r", "\\": "\\", "'": "'"}
MAX_PATCH_VALUES = 256


def _skip_quoted(text, i):
    """Index just past the quoted region starting at text[i] ('...' with '' / E'\\' escapes, "...",
    $tag$...$tag$, --... comment, /*...*/ nested comment), or None when text[i] starts no such region."""
    n = len(text)
    c = text[i]
    if c == "-" and text.startswith("--", i):
        j = text.find("\n", i)
        return n if j < 0 else j + 1
    if c == "/" and text.startswith("/*", i):
        depth, i = 1, i + 2
        while i < n and depth:
            if text.startswith("/*", i):
                depth, i = depth + 1, i + 2
            elif text.startswith("*/", i):
                depth, i = depth - 1, i + 2
            else:
                i += 1
        return i
    if c == "'":
        escape = i > 0 and text[i - 1] in "eE" and (i < 2 or not (text[i - 2].isalnum() or text[i - 2] == "_"))
        i += 1
        while i < n:
            if escape and text[i] == "\\":
                i += 2
                continue
            if text[i] == "'":
                if i + 1 < n and text[i + 1] == "'":
                    i += 2
                    continue
                return i + 1
            i += 1
        return n
    if c == '"':
        j = i + 1
        while j < n:
            if text[j] == '"':
                if j + 1 < n and text[j + 1] == '"':
                    j += 2
                    continue
                return j + 1
            j += 1
        return n
    if c == "$" and not (i > 0 and (text[i - 1].isalnum() or text[i - 1] == "_")):
        m = _DOLLAR_TAG_RE.match(text, i)
        if m:
            j = text.find(m.group(0), m.end())
            return n if j < 0 else j + len(m.group(0))
    return None


def _statement_end(text, pos):
    """Index of the first ';' at or after pos that is NOT inside a '...' literal ('' / E'' escapes), a "..."
    identifier, a $tag$...$tag$ body, a --... line comment or a /*...*/ comment; len(text) when none."""
    i, n = pos, len(text)
    while i < n:
        if text[i] == ";":
            return i
        j = _skip_quoted(text, i)
        i = i + 1 if j is None else j
    return n


def _strip_sql_comments(text):
    """Replace every --... and /*...*/ comment OUTSIDE quotes / dollar-quotes with a single space."""
    out, i, n = [], 0, len(text)
    while i < n:
        j = _skip_quoted(text, i)
        if j is None:
            out.append(text[i])
            i += 1
        elif text.startswith("--", i) or text.startswith("/*", i):
            out.append(" ")
            i = j
        else:
            out.append(text[i:j])
            i = j
    return "".join(out)


def _mask_quoted(text):
    """text with every quoted region / comment replaced by as many \\x07 characters (offsets preserved), so
    keyword, operator and separator scans only ever see PL/pgSQL code."""
    out, i, n = [], 0, len(text)
    while i < n:
        j = _skip_quoted(text, i)
        if j is None:
            out.append(text[i])
            i += 1
        else:
            out.append("\x07" * (j - i))
            i = j
    return "".join(out)


def _ident_char(c):
    return c.isalnum() or c == "_" or c == "$"


def _unquoted_word_positions(text, word_re):
    """(start, end) of every match of word_re that lies OUTSIDE '...' / E'...' literals, "..." identifiers,
    $tag$...$tag$ bodies and comments, and is not part of a longer identifier."""
    i, n = 0, len(text)
    while i < n:
        j = _skip_quoted(text, i)
        if j is not None:
            i = j
            continue
        if i == 0 or not _ident_char(text[i - 1]):
            m = word_re.match(text, i)
            if m and (m.end() >= n or not _ident_char(text[m.end()])):
                yield m.start(), m.end()
                i = m.end()
                continue
        i += 1


_EXECUTE_WORD_RE = re.compile(r"(?i)execute")
_DECLARE_WORD_RE = re.compile(r"(?i)declare")


def _split_code(text, sep):
    """Split text on every top-level `sep` (',' or '||') outside quotes, comments, (...) and [...]."""
    masked = _mask_quoted(text)
    parts, depth, start, i = [], 0, 0, 0
    while i < len(masked):
        c = masked[i]
        if c in "([":
            depth += 1
        elif c in ")]":
            depth -= 1
        elif depth == 0 and masked.startswith(sep, i):
            parts.append(text[start:i])
            i += len(sep)
            start = i
            continue
        i += 1
    parts.append(text[start:])
    return parts


def _literal_value(tok):
    """Content of exactly ONE plain '...' literal, $tag$...$tag$ body, or E'...' literal whose only escapes are
    \\n \\t \\r \\\\ \\' (never octal / hex / unicode escapes); None for anything else (U&'', B'', X'',
    concatenation, implicit newline continuation, expressions)."""
    tok = tok.strip()
    if _PLAIN_LITERAL_RE.fullmatch(tok):
        return tok[1:-1].replace("''", "'")
    m = _DOLLAR_TAG_RE.match(tok)
    if m and len(tok) >= 2 * len(m.group(0)) and tok.endswith(m.group(0)) and \
            tok.find(m.group(0), m.end()) == len(tok) - len(m.group(0)):
        return tok[m.end():len(tok) - len(m.group(0))]
    if len(tok) >= 3 and tok[0] in "eE" and tok[1] == "'" and _skip_quoted(tok, 1) == len(tok) and tok[-1] == "'":
        body, out, i = tok[2:-1], [], 0
        while i < len(body):
            c = body[i]
            if c == "\\":
                if body[i + 1:i + 2] not in _SIMPLE_E_ESCAPES:
                    return None
                out.append(_SIMPLE_E_ESCAPES[body[i + 1]])
                i += 2
            elif c == "'":
                if body[i + 1:i + 2] != "'":
                    return None
                out.append("'")
                i += 2
            else:
                out.append(c)
                i += 1
        return "".join(out)
    return None


def _leading_literal(expr):
    """(content, end) of ONE plain '...' literal or $tag$...$tag$ body at the very start of expr, else None
    (E'' / U&'' / B'' / X'' prefixed literals are never accepted)."""
    if expr.startswith("'"):
        j = _skip_quoted(expr, 0)
        if j is not None and _PLAIN_LITERAL_RE.fullmatch(expr, 0, j):
            return expr[1:j - 1].replace("''", "'"), j
        return None
    m = _DOLLAR_TAG_RE.match(expr)
    if m:
        k = expr.find(m.group(0), m.end())
        if k >= 0:
            return expr[m.end():k], k + len(m.group(0))
    return None


def _call_args(expr, call_re):
    """Top-level argument texts of expr when expr is EXACTLY one call matched by call_re, else None."""
    m = call_re.match(expr)
    if not m:
        return None
    close = _matching_paren(expr, m.end() - 1, sql_quotes=True)
    if close < 0 or expr[close + 1:].strip():
        return None
    return _split_code(expr[m.end():close], ",")


def _is_cast_to(rhs, typ):
    """rhs is `<literal | name | name(...)>::<typ>` (one operand, one trailing cast)."""
    m = re.fullmatch(r"(?is)(.*?)\s*::\s*(?:pg_catalog\s*\.\s*)?" + typ + r"\s*", rhs or "")
    if not m:
        return False
    op = m.group(1).strip()
    if _PLAIN_LITERAL_RE.fullmatch(op) or re.fullmatch(_IDENT + r"(?:\s*\.\s*" + _IDENT + r")?", op):
        return True
    cm = re.match(r"(?is)" + _IDENT + r"(?:\s*\.\s*" + _IDENT + r")?\s*\(", op)
    return bool(cm) and _matching_paren(op, cm.end() - 1, sql_quotes=True) == len(op) - 1


class _DoBlock:
    """Variable facts for ONE DO block body (comments removed; every scan runs over code outside quotes).

    declares      number of DECLARE keywords outside quotes / comments
    types         var -> declared type, only when there is exactly ONE DECLARE (no inner block can shadow)
    binds         var -> every way the block can set it, in textual order:
                  ("set", rhs | None)       := / = assignment or DECLARE default (None: field / element write)
                  ("into", select_list | None)  SELECT ... INTO (None: EXECUTE / RETURNING / FETCH ... INTO)
                  ("for", header, index, count) FOR <targets> IN <header> LOOP
                  ("foreach", None)         FOREACH <var> IN ARRAY
    poisoned      True when the block's variables cannot be tracked at all (several DECLAREs, an unparsable
                  DECLARE item, or a CALL that may write INOUT arguments)."""

    def __init__(self, body):
        self.code = _strip_sql_comments(body)
        self.masked = _mask_quoted(self.code)
        low = self.masked.lower()
        self.declares = len(list(_unquoted_word_positions(self.code, _DECLARE_WORD_RE)))
        self.types, self.binds = {}, {}
        self.poisoned = self.declares > 1 or bool(re.search(r"\bcall\b", low))
        decl = (0, 0)
        if self.declares == 1:
            ds = re.search(r"\bdeclare\b", low).end()
            bm = re.compile(r"\bbegin\b").search(low, ds)
            decl = (ds, bm.start() if bm else len(low))
            self._parse_declare(*decl)
        self._parse_assignments(low, decl)
        self._parse_into(low)
        self._parse_loops(low)
        self._funcdef = None

    def _bind(self, var, entry):
        self.binds.setdefault(var.lower(), []).append(entry)

    def _parse_declare(self, start, stop):
        pos = start
        for item in self.masked[start:stop].split(";"):
            istart, pos = pos, pos + len(item) + 1
            if not item.strip():
                continue
            m = re.fullmatch(r"(?is)\s*(" + _IDENT + r")\s+(?:constant\s+)?(.+?)"
                             r"(?:\s*(?::=|=|\bdefault\b)\s*(.*?))?\s*", item)
            if not m:
                self.poisoned = True
                continue
            typ = re.sub(r"\s+", " ", m.group(2).lower())
            self.types[m.group(1).lower()] = re.sub(r"(?: not null)+$", "", typ).strip()
            if m.group(3) is not None:
                self._bind(m.group(1), ("set", self.code[istart + m.start(3):istart + m.end(3)].strip()))

    def _rhs(self, pos):
        end = self.masked.find(";", pos)
        return self.code[pos:len(self.code) if end < 0 else end].strip()

    def _parse_assignments(self, low, decl):
        lhs_re = re.compile(r"(" + _IDENT + r")((?:\s*\.\s*" + _IDENT + r")?)((?:\s*\[[^\]]*\])?)\s*$")
        for m in re.finditer(r":=|(?<![<>!=:])=(?![=>])", low):
            if decl[0] <= m.start() < decl[1]:
                continue
            lhs = lhs_re.search(low, max(0, m.start() - 256), m.start())
            if not lhs:
                continue
            prefix = low[max(0, lhs.start() - 64):lhs.start()].rstrip()
            if m.group(0) == "=" and prefix and not prefix.endswith((";", ",", ">>")) and \
                    not re.search(r"\b(?:begin|loop|then|else|declare|diagnostics)$", prefix):
                continue  # a comparison, not an assignment
            whole_var = not lhs.group(2) and not lhs.group(3)
            self._bind(lhs.group(1), ("set", self._rhs(m.end()) if whole_var else None))

    def _parse_into(self, low):
        targets_re = re.compile(r"\s+(?:strict\s+)?(" + _IDENT + r"(?:\s*\.\s*" + _IDENT + r")?(?:\s*,\s*" +
                                _IDENT + r"(?:\s*\.\s*" + _IDENT + r")?)*)")
        for m in re.finditer(r"\binto\b", low):
            if re.search(r"\b(?:insert|merge)\s*$", low[:m.start()]):
                continue
            t = targets_re.match(low, m.end())
            if not t:
                continue
            seg_start = low.rfind(";", 0, m.start()) + 1
            seg = low[seg_start:m.start()]
            sels = list(re.finditer(r"\bselect\b", seg))
            select_list = None
            if sels and re.search(r"(?:^|\b(?:begin|loop|then|else)\b|>>)\s*$", seg[:sels[-1].start()]):
                select_list = self.code[seg_start + sels[-1].end():m.start()].strip()
            for name in t.group(1).split(","):
                name = name.strip()
                self._bind(re.split(r"\s*\.\s*", name)[0], ("into", select_list if "." not in name else None))

    def _parse_loops(self, low):
        for m in re.finditer(r"\bfor\s+(" + _IDENT + r"(?:\s*,\s*" + _IDENT + r")*)\s+in\b", low):
            loop = re.compile(r"\bloop\b").search(low, m.end())
            header = self.code[m.end():loop.start()] if loop else None
            names = [x.strip() for x in m.group(1).split(",")]
            for idx, name in enumerate(names):
                self._bind(name, ("for", header, idx, len(names)))
        for m in re.finditer(r"\bforeach\s+(" + _IDENT + r")(?:\s+slice\s+\d+)?\s+in\s+array\b", low):
            self._bind(m.group(1), ("foreach", None))

    # ----- %s argument sources (Form 2)

    def regclass_var(self, name):
        """Declared `regclass`, never bound by FOR / FOREACH (an integer FOR would shadow it), and only ever
        assigned a `...::regclass` expression: its text is always one existing relation's name."""
        if self.poisoned or self.types.get(name) not in ("regclass", "pg_catalog.regclass"):
            return False
        return all(e[0] == "set" and _is_cast_to(e[1], "regclass") for e in self.binds.get(name, []))

    def regprocedure_var(self, name):
        """Declared `regprocedure`, only bound by FOR <v> IN SELECT ... query loops or `...::regprocedure`."""
        if self.poisoned or self.types.get(name) not in ("regprocedure", "pg_catalog.regprocedure"):
            return False
        for e in self.binds.get(name, []):
            if e[0] == "for" and e[1] is not None and e[3] == 1 and re.match(r"(?is)\s*select\b", e[1]):
                continue
            if e[0] == "set" and _is_cast_to(e[1], "regprocedure"):
                continue
            return False
        return True

    def record_field_kind(self, rec, field):
        """'regprocedure' / 'args' when rec is a `record` bound ONLY by one FOR rec IN SELECT ... FROM pg_proc
        loop whose select-list defines field as `...::regprocedure` / pg_get_function[_identity]_arguments(x.oid)."""
        if self.poisoned or self.types.get(rec) != "record":
            return None
        binds = self.binds.get(rec, [])
        if len(binds) != 1 or binds[0][0] != "for" or binds[0][1] is None or binds[0][3] != 1:
            return None
        header = binds[0][1]
        hm = _mask_quoted(header).lower()
        sm = re.match(r"\s*select\b", hm)
        if not sm:
            return None
        depth, frm = 0, None
        for i in range(sm.end(), len(hm)):
            depth += {"(": 1, ")": -1}.get(hm[i], 0)
            if depth == 0 and re.match(r"\bfrom\b", hm[i:]) and not _ident_char(hm[i - 1]):
                frm = i
                break
        if frm is None or not re.search(r"\b(?:pg_catalog\s*\.\s*)?pg_proc\b", hm[frm:]):
            return None
        for item in _split_code(header[sm.end():frm], ","):
            item = item.strip()
            plain = re.fullmatch(r"(?:" + _IDENT + r"\s*\.\s*)?(" + _IDENT + r")", item)
            if plain:
                expr, alias = item, plain.group(1)
            else:
                am = re.fullmatch(r"(?is)(.+?)\s+(?:as\s+)?(" + _IDENT + r")", item)
                if not am:
                    continue
                expr, alias = am.group(1), am.group(2)
            if alias.lower() != field:
                continue
            if _is_cast_to(expr, "regprocedure"):
                return "regprocedure"
            if _PG_PROC_ARGS_RE.fullmatch(expr):
                return "args"
            return None
        return None

    def ident_list_var(self, name):
        """Only ever SELECT string_agg(format('%I', col) | quote_ident(col), '<commas/spaces>' [ORDER BY ...])
        INTO name: comma-joined quoted identifiers (never a literal, expression or loop variable)."""
        if self.poisoned:
            return False
        binds = self.binds.get(name, [])
        return bool(binds) and all(e[0] == "into" and e[1] is not None and _IDENT_LIST_SELECT_RE.fullmatch(e[1])
                                   for e in binds)

    # ----- Form 3 (pg_get_functiondef patches)

    def funcdef_vars(self):
        """Variables whose EVERY binding is pg_get_functiondef(...) (SELECT ... INTO / := / DECLARE default), a
        copy of another such variable, or replace(<such variable>, <patch>, <patch>); never FOR / FOREACH bound,
        never a literal, format(), ||, or anything else. Every accepted variable must BOTH stay closed under
        _funcdef_source (greatest fixed point over all bindings) AND be grounded: reach a direct
        pg_get_functiondef(...) binding through such copies / replaces (least fixed point inside that set). This
        rejects ungrounded copy / replace cycles (a := b; b := a) whose value is never a function definition, while
        keeping grounded cycles such as definition <-> patched in 20261016203038."""
        if self._funcdef is not None:
            return self._funcdef
        cand = set() if self.poisoned else {v for v, b in self.binds.items() if b}
        changed = True
        while changed:
            changed = False
            for v in sorted(cand):
                if not all(self._funcdef_source(e, cand) for e in self.binds[v]):
                    cand.discard(v)
                    changed = True
        grounded = {v for v in cand if any(self._is_direct_funcdef(e) for e in self.binds[v])}
        changed = True
        while changed:
            changed = False
            for v in sorted(cand - grounded):
                if any(self._funcdef_source(e, grounded) for e in self.binds[v]):
                    grounded.add(v)
                    changed = True
        self._funcdef = frozenset(grounded)
        return self._funcdef

    def _is_direct_funcdef(self, e):
        return ((e[0] == "into" and e[1] is not None and _call_args(e[1], _FUNCDEF_CALL_RE) is not None) or
                (e[0] == "set" and e[1] is not None and _call_args(e[1].strip(), _FUNCDEF_CALL_RE) is not None))

    def _funcdef_source(self, e, cand):
        if e[0] == "into":
            return e[1] is not None and _call_args(e[1], _FUNCDEF_CALL_RE) is not None
        if e[0] != "set" or e[1] is None:
            return False
        rhs = e[1].strip()
        if _call_args(rhs, _FUNCDEF_CALL_RE) is not None:
            return True
        if _IDENT_FULL_RE.fullmatch(rhs):
            return rhs.lower() in cand
        args = _call_args(rhs, _REPLACE_CALL_RE)
        return args is not None and len(args) == 3 and args[0].strip().lower() in cand and \
            _IDENT_FULL_RE.fullmatch(args[0].strip()) is not None and self.patch_ok(args[1]) and \
            self.patch_ok(args[2])

    def patch_ok(self, expr):
        """Every possible value of a replace() needle / replacement is literal-derived (patch_values) and can
        neither open nor close a dollar quote (_dollar_tag_free: it can never end the $function$ body), nor
        contain a NUL, CREATE/ALTER/DROP TABLE, CREATE FUNCTION / PROCEDURE, or end in DO (the only ways text
        injected outside the body could form a valid statement)."""
        values = self.patch_values(expr, frozenset())
        if values is None:
            return False
        for v in values:
            bare = re.sub(r"(?s)/\*.*?\*/|--[^\n]*", " ", v)
            if "\x00" in v or not _dollar_tag_free(v) or \
                    any(r.search(t) for r in (_TABLE_DDL_WORDS_RE, _CREATE_ROUTINE_RE, _TRAILING_DO_RE)
                        for t in (v, bare)):
                return False
        return True

    def patch_values(self, expr, seen):
        """Every value of a patch expression built ONLY from literals, || and variables / record fields that
        are themselves only ever literal-derived (:= / DECLARE default, or FOR over a VALUES list of
        literals); None when any part is anything else or there are too many values."""
        acc = {""}
        for part in _split_code(expr, "||"):
            vals = self._operand_values(part.strip(), seen)
            if vals is None:
                return None
            acc = {a + b for a in acc for b in vals}
            if len(acc) > MAX_PATCH_VALUES:
                return None
        return acc

    def _operand_values(self, op, seen):
        lit = _literal_value(op)
        if lit is not None:
            return {lit}
        fm = _FIELD_FULL_RE.fullmatch(op)
        if fm:
            rec, field = fm.group(1).lower(), fm.group(2).lower()
            binds = self.binds.get(rec, [])
            if self.types.get(rec) != "record" or len(binds) != 1 or binds[0][0] != "for" or binds[0][3] != 1:
                return None
            vc = _values_columns(binds[0][1])
            if vc is None or vc[1] is None or field not in vc[1]:
                return None
            col = vc[0][vc[1].index(field)]
            return None if any(v is None for v in col) else set(col)
        if not _IDENT_FULL_RE.fullmatch(op) or self.poisoned:
            return None
        name = op.lower()
        binds = self.binds.get(name, [])
        if name in seen or not binds:
            return None
        out = set()
        for e in binds:
            if e[0] == "set" and e[1] is not None:
                vals = self.patch_values(e[1], seen | {name})
            elif e[0] == "for":
                vc = _values_columns(e[1])
                vals = None
                if vc is not None and len(vc[0]) == e[3] and all(v is not None for v in vc[0][e[2]]):
                    vals = set(vc[0][e[2]])
            else:
                vals = None
            if vals is None:
                return None
            out |= vals
            if len(out) > MAX_PATCH_VALUES:
                return None
        return out


def _tag_char(c):
    return c.isalnum() or c == "_" or ord(c) > 127


def _dollar_tag_free(v):
    """No '$' in v can be part of a dollar-quote delimiter ($$ / $tag$), even one completed by the text around
    the spot where v is spliced in: every '$' must have a non-tag, non-'$' character before it inside v and a
    character after it inside v that cannot continue a tag ('$' or a tag run ending in '$' / at the end)."""
    for k, c in enumerate(v):
        if c != "$":
            continue
        j = k
        while j > 0 and _tag_char(v[j - 1]):
            j -= 1
        if j == 0 or v[j - 1] == "$":
            return False
        r = k + 1
        if r >= len(v) or v[r] == "$":
            return False
        if v[r].isalpha() or v[r] == "_" or ord(v[r]) > 127:
            while r < len(v) and _tag_char(v[r]):
                r += 1
            if r >= len(v) or v[r] == "$":
                return False
    return True


def _values_columns(header):
    """(columns, names) for a FOR header `[SELECT * FROM] (VALUES (...), ...) [AS] alias(c1, ...)` / `VALUES
    (...), ...` whose every item is a literal (an item with a non-text cast becomes None: unusable as text);
    None for any other header."""
    if header is None:
        return None
    h = header.strip()
    names = None
    m = re.match(r"(?is)select\s+\*\s+from\s*\(", h)
    if m:
        close = _matching_paren(h, m.end() - 1, sql_quotes=True)
        if close < 0:
            return None
        tm = re.fullmatch(r"(?is)\s*(?:as\s+)?" + _IDENT + r"\s*\(([^()]*)\)\s*", h[close + 1:])
        if not tm:
            return None
        names = [x.strip().lower() for x in tm.group(1).split(",")]
        h = h[m.end():close].strip()
    vm = re.match(r"(?is)values\s*", h)
    if not vm:
        return None
    cols = None
    for row in _split_code(h[vm.end():], ","):
        row = row.strip()
        if not row.startswith("(") or _matching_paren(row, 0, sql_quotes=True) != len(row) - 1:
            return None
        vals = []
        for item in _split_code(row[1:-1], ","):
            cm = re.fullmatch(r"(?is)(.*?)\s*::\s*(" + _IDENT + r"(?:\s*\.\s*" + _IDENT + r")?)\s*", item.strip())
            raw, cast = (cm.group(1), cm.group(2).lower()) if cm else (item, None)
            v = _literal_value(raw)
            if v is None and cast is None:
                return None
            vals.append(v if cast in (None, "text", "pg_catalog.text") else None)
        if cols is None:
            cols = [[] for _ in vals]
        if len(vals) != len(cols):
            return None
        for c, v in zip(cols, vals):
            c.append(v)
    if cols is None or (names is not None and len(names) != len(cols)):
        return None
    return cols, names


def _norm_literal_name(tok):
    return tok[1:-1].replace('""', '"') if tok.startswith('"') else tok.lower()


def _safe_alter_actions(actions):
    """True only for a non-empty, COMPLETE action list made entirely of safe actions, with no %s / %L anywhere
    and %I only in a name slot (never inside CHECK (...))."""
    if P_S in actions or P_L in actions:
        return False
    parts = _split_code(actions, ",")
    if not parts or not all(p.strip() for p in parts):
        return False
    for a in parts:
        a = a.strip()
        if _DYNAMIC_SAFE_ALTER_ACTION_RE.fullmatch(a):
            continue
        m = _DYNAMIC_CHECK_ACTION_RE.match(a)
        if not m:
            return False
        close = _matching_paren(a, m.end(), sql_quotes=True)
        if close < 0 or "\x01" in a[m.end():close] or not _DYNAMIC_CHECK_TAIL_RE.fullmatch(a, close + 1):
            return False
    return True


def _alter_targets(stmt, regclass_ok):
    """[] / [<table>] / [None] for ONE ALTER TABLE statement (template markers allowed). regclass_ok(): whether
    the %s target's format() argument is a sound regclass variable."""
    head = _ALTER_HEAD_RE.match(stmt)
    tm = _ALTER_TARGET_RE.match(stmt, head.end())
    if not tm:
        return [None]
    actions = stmt[tm.end():].strip()
    if tm.group(1):
        return [] if regclass_ok() and _safe_alter_actions(actions) else [None]
    first, second = tm.group(2), tm.group(3)
    if "\x01" in first + (second or ""):
        return [] if _safe_alter_actions(actions) else [None]
    a, b = _norm_literal_name(first), (_norm_literal_name(second) if second else None)
    if (not first.startswith('"') and a in _DYNAMIC_TARGET_KEYWORDS) or \
            (b is not None and not second.startswith('"') and b in _DYNAMIC_TARGET_KEYWORDS):
        return [None]
    if _safe_alter_actions(actions):
        return []
    if not actions or "\x01S" in stmt or "\x01L" in stmt or \
            re.search(r"(?i)\brename\s+to\b|\bset\s+schema\b", _mask_quoted(actions)):
        return [None]  # a renamed / moved table, or a run-time action list: target unknown
    return [f"{a}.{b}" if b else f"public.{a}"]  # known-target exception (reporting only)


def _single_statement(sql):
    """sql (comments already removed) is exactly one statement: no ';' outside quotes / dollar-quotes."""
    return bool(sql.strip()) and _statement_end(sql, 0) == len(sql)


def _static_statement_targets(content):
    """Form 1: one static statement."""
    if re.search(r"[\x00-\x02]", content):
        return [None]
    sql = _strip_sql_comments(content)
    if not _single_statement(sql):
        return [None]
    if _ALTER_HEAD_RE.match(sql):
        return _alter_targets(sql, lambda: False)
    masked = _mask_quoted(sql).lower()
    if _DML_VERB_RE.match(sql):
        return [None] if re.search(r"\binto\b", masked) and re.match(r"\s*select\b", masked) else []
    if any(r.match(sql) for r in (_POLICY_VERB_RE, _GRANT_VERB_RE, _TRIGGER_VERB_RE, _FUNCTION_VERB_RE)):
        return []
    return [None]


def _format_template(lit):
    """(template, kinds): %% -> \\x02, %I / %L / %s -> P_I / P_L / P_S, kinds in order. None for any other
    conversion (positional %1$s, width / flags %5s %-5s %*s, %S ...) or a control character that could
    collide with the markers."""
    if re.search(r"[\x00-\x02]", lit):
        return None
    out, kinds, i = [], [], 0
    while i < len(lit):
        c = lit[i]
        if c != "%":
            out.append(c)
            i += 1
            continue
        nxt = lit[i + 1:i + 2]
        if nxt == "%":
            out.append(_MARKER_PCT)
        elif nxt in ("I", "L", "s"):
            out.append({"I": P_I, "L": P_L, "s": P_S}[nxt])
            kinds.append(nxt)
        else:
            return None
        i += 2
    return "".join(out), kinds


def _placeholder_regions(tpl):
    """For each placeholder marker, in order: 'code' or 'dollar' (inside a $tag$ body); None when a placeholder
    sits inside a '...' literal, a "..." identifier or a comment, or directly follows an identifier character
    / '&' / another placeholder (U&%L, E%L, x%I ...)."""
    regions, i, n = [], 0, len(tpl)
    while i < n:
        j = _skip_quoted(tpl, i)
        if j is not None:
            inner = tpl[i:j]
            count = inner.count("\x01") // 2
            if count:
                if not inner.startswith("$"):
                    return None
                regions.extend(["dollar"] * count)
            i = j
            continue
        if tpl.startswith("\x01", i):
            if i > 0 and (_ident_char(tpl[i - 1]) or tpl[i - 1] in "&\x01"):
                return None
            regions.append("code")
            i += 3
            continue
        i += 1
    return regions


def _format_targets(inner, ctx):
    """Form 2: EXECUTE format('<lit>', args...)."""
    args = _split_code(inner, ",")
    first = args[0].strip()
    if not _PLAIN_LITERAL_RE.fullmatch(first):
        return [None]  # E'' / U&'' / $q$ / variable / expression / implicit concatenation format string
    parsed = _format_template(first[1:-1].replace("''", "'"))
    if parsed is None:
        return [None]
    tpl, kinds = parsed
    args = [a.strip() for a in args[1:]]
    if len(args) != len(kinds) or not all(args):
        return [None]
    regions = _placeholder_regions(tpl)
    if regions is None or len(regions) != len(kinds) or not _single_statement(tpl) or \
            "--" in _mask_quoted(tpl) or "/*" in _mask_quoted(tpl):
        return [None]
    s_args = [a for k, a in zip(kinds, args) if k == "s"]
    s_pos = [m.start() for m in re.finditer("\x01S\x01", tpl)]

    def slot(pos):
        before, after = tpl[:pos], tpl[pos + 3:]
        if re.search(r"(?is)\bon\s+function\s+$", before) and re.match(r"(?s)(?:\s|$)", after):
            return "regprocedure"
        if re.search(r"(?s)(?:[A-Za-z0-9_$]|\x01I\x01)\s*\(\s*$", before) and re.match(r"\s*\)", after):
            return "list"
        return None

    def s_arg_ok(arg, kind):
        fm = _FIELD_FULL_RE.fullmatch(arg)
        if fm:
            fk = ctx.record_field_kind(fm.group(1).lower(), fm.group(2).lower())
            return fk == ("regprocedure" if kind == "regprocedure" else "args")
        if not _IDENT_FULL_RE.fullmatch(arg):
            return False
        name = arg.lower()
        if kind == "regclass":
            return ctx.regclass_var(name)
        if kind == "regprocedure":
            return ctx.regprocedure_var(name)
        return ctx.ident_list_var(name)

    if _ALTER_HEAD_RE.match(tpl):
        if "dollar" in regions:
            return [None]
        target_is_s = tpl.startswith(P_S, _ALTER_HEAD_RE.match(tpl).end())
        if len(s_args) != (1 if target_is_s else 0):
            return [None]
        return _alter_targets(tpl, lambda: target_is_s and s_arg_ok(s_args[0], "regclass"))
    if _POLICY_VERB_RE.match(tpl):
        allowed, dollar_ok = {"I", "L"}, False
    elif _GRANT_VERB_RE.match(tpl):
        allowed, dollar_ok = {"I", "s"}, False
    elif _TRIGGER_VERB_RE.match(tpl):
        allowed, dollar_ok = {"I"}, False
    elif _FUNCTION_VERB_RE.match(tpl):
        allowed, dollar_ok = {"I", "L", "s"}, True
    else:
        return [None]
    if not set(kinds) <= allowed or ("dollar" in regions and not dollar_ok):
        return [None]
    for pos, arg in zip(s_pos, s_args):
        kind = slot(pos)
        if kind is None or (kind == "regprocedure" and not _GRANT_VERB_RE.match(tpl)) or not s_arg_ok(arg, kind):
            return [None]
    return []


def _function_patch_ok(expr, ctx):
    """Form 3: EXECUTE <v> / replace(<v>, <patch>, <patch>), <v> a pg_get_functiondef variable, in a DO block
    with at most one DECLARE and no $function / CREATE|ALTER|DROP TABLE text anywhere (comments excluded)."""
    if ctx.poisoned or ctx.declares > 1 or "$function" in ctx.code.lower() or _TABLE_DDL_WORDS_RE.search(ctx.code):
        return False
    fd = ctx.funcdef_vars()
    if _IDENT_FULL_RE.fullmatch(expr):
        return expr.lower() in fd
    args = _call_args(expr, _REPLACE_CALL_RE)
    return args is not None and len(args) == 3 and _IDENT_FULL_RE.fullmatch(args[0].strip()) is not None and \
        args[0].strip().lower() in fd and ctx.patch_ok(args[1]) and ctx.patch_ok(args[2])


def _execute_targets(expr, ctx):
    """[] (exempt: Form 1 / 2 / 3), [<table>] (known-target ALTER TABLE) or [None] (fail closed) for the
    comment-free expression of one EXECUTE statement."""
    expr = expr.strip()
    lit = _leading_literal(expr)
    if lit is not None:
        content, end = lit
        return _static_statement_targets(content) if _TRAILING_USING_INTO_RE.fullmatch(expr, end) else [None]
    if _FORMAT_CALL_RE.match(expr):
        m = _FORMAT_CALL_RE.match(expr)
        close = _matching_paren(expr, m.end() - 1, sql_quotes=True)
        if close < 0 or not _TRAILING_USING_INTO_RE.fullmatch(expr, close + 1):
            return [None]
        return _format_targets(expr[m.end():close], ctx)
    return [] if expr and _function_patch_ok(expr, ctx) else [None]


def _is_trigger_execute_clause(body, start, chunk):
    """`EXECUTE FUNCTION|PROCEDURE f(...)` of a CREATE [CONSTRAINT|EVENT] TRIGGER statement (not PL/pgSQL)."""
    if not re.match(r"(?is)\s*(?:function|procedure)\s+[A-Za-z_\"]", chunk):
        return False
    masked = _mask_quoted(body[:start]).lower()
    seg = masked[masked.rfind(";") + 1:]
    return bool(re.search(r"\bcreate\s+(?:or\s+replace\s+)?(?:constraint\s+|event\s+)?trigger\b", seg))


def _scan_dynamic(body, sink):
    """Record every dynamic EXECUTE inside a DO block body that is not PROVABLY free of table/column DDL.

    Only the PL/pgSQL EXECUTE keyword OUTSIDE quotes, dollar-quotes and comments starts a statement (the word
    inside 'grant execute on function ...' never does; a CREATE TRIGGER ... EXECUTE FUNCTION clause is not a
    PL/pgSQL EXECUTE). The statement ends at the first ';' outside quotes / dollar-quotes / comments.

    Closed allowlist: each statement is exempt ONLY when it is Form 1 / 2 / 3 (see the section comment above);
    a single literal ALTER TABLE <literal table> with a non-safe action list records [<table>]; EVERYTHING else
    records [None], which validate_policy(..., migrations_dir=...) treats as fail closed."""
    ctx = None
    for _, start in _unquoted_word_positions(body, _EXECUTE_WORD_RE):
        chunk = _strip_sql_comments(body[start:_statement_end(body, start)])
        if _is_trigger_execute_clause(body, start, chunk):
            continue
        ctx = ctx or _DoBlock(body)
        targets = _execute_targets(chunk, ctx)
        if targets:
            sink.append(targets)


def _strip_sql(text, dynamic=None, _depth=0):
    """Remove comments and string/dollar-quoted literal bodies (replaced by ''). The body of a DO block
    is NOT blanked: it is stripped recursively and inlined as separate statements so its static DDL is
    parsed; dynamic EXECUTE DDL inside it is recorded in `dynamic`."""
    out = []
    i, n = 0, len(text)
    while i < n:
        c = text[i]
        if c == "-" and text.startswith("--", i):
            j = text.find("\n", i)
            i = n if j < 0 else j
            out.append(" ")
        elif c == "/" and text.startswith("/*", i):
            depth, i = 1, i + 2
            while i < n and depth:
                if text.startswith("/*", i):
                    depth, i = depth + 1, i + 2
                elif text.startswith("*/", i):
                    depth, i = depth - 1, i + 2
                else:
                    i += 1
            out.append(" ")
        elif c == "'":
            escape = i > 0 and text[i - 1] in "eE" and (i < 2 or not (text[i - 2].isalnum() or text[i - 2] == "_"))
            i += 1
            while i < n:
                if escape and text[i] == "\\":
                    i += 2
                    continue
                if text[i] == "'":
                    if i + 1 < n and text[i + 1] == "'":
                        i += 2
                        continue
                    break
                i += 1
            i += 1
            out.append("''")
        elif c == '"':
            j = i + 1
            while j < n:
                if text[j] == '"':
                    if j + 1 < n and text[j + 1] == '"':
                        j += 2
                        continue
                    break
                j += 1
            out.append(text[i:j + 1])
            i = j + 1
        elif c == "$":
            m = re.match(r"\$([A-Za-z_][A-Za-z0-9_]*)?\$", text[i:i + 70])
            if m and not (i > 0 and (text[i - 1].isalnum() or text[i - 1] == "_")):
                tag = m.group(0)
                j = text.find(tag, i + len(tag))
                body = text[i + len(tag):(n if j < 0 else j)]
                i = n if j < 0 else j + len(tag)
                if _depth < 4 and _DO_TAIL_RE.search("".join(out[-80:])):
                    if dynamic is not None:
                        _scan_dynamic(body, dynamic)
                    out.append(" ; " + _strip_sql(body, dynamic, _depth + 1) + " ; ")
                else:
                    out.append("''")
            else:
                out.append(c)
                i += 1
        else:
            out.append(c)
            i += 1
    return "".join(out)


def _split_top(s, sep=","):
    parts, depth, cur, inq = [], 0, [], False
    for ch in s:
        if ch == '"':
            inq = not inq
        if not inq:
            if ch == "(":
                depth += 1
            elif ch == ")":
                depth -= 1
            elif ch == sep and depth == 0:
                parts.append("".join(cur))
                cur = []
                continue
        cur.append(ch)
    parts.append("".join(cur))
    return [p.strip() for p in parts if p.strip()]


_IDENT = r'(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)'
_QNAME = _IDENT + r"(?:\s*\.\s*" + _IDENT + r")?"
_CONSTRAINT_WORDS = {"CONSTRAINT", "PRIMARY", "UNIQUE", "CHECK", "FOREIGN", "EXCLUDE", "LIKE"}
_COLDEF_STOP_RE = re.compile(
    r"(?i)\b(?:NOT\s+NULL|NULL|DEFAULT|PRIMARY\s+KEY|UNIQUE|REFERENCES|CHECK|CONSTRAINT|GENERATED|COLLATE)\b")


def _ident(tok):
    tok = tok.strip()
    if tok.startswith('"'):
        return tok[1:-1].replace('""', '"')
    return tok.lower()


def _qname(tok):
    parts = re.findall(_IDENT, tok)
    if len(parts) == 1:
        return "public." + _ident(parts[0])
    return _ident(parts[0]) + "." + _ident(parts[1])


def _matching_paren(s, start, sql_quotes=False):
    """Index of the ')' matching the first '(' at or after start, or -1. "..." identifiers are skipped; with
    sql_quotes=True every '...' / E'...' literal, $tag$...$tag$ body and comment is skipped too."""
    depth, inq, i, n = 0, False, start, len(s)
    while i < n:
        ch = s[i]
        if sql_quotes:
            j = _skip_quoted(s, i)
            if j is not None:
                i = j
                continue
        if ch == '"':
            inq = not inq
        elif not inq and ch == "(":
            depth += 1
        elif not inq and ch == ")":
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return -1


def _strip_parens(s):
    out, depth = [], 0
    for ch in s:
        if ch == "(":
            depth += 1
            continue
        if ch == ")":
            depth = max(0, depth - 1)
            continue
        if depth == 0:
            out.append(ch)
    return "".join(out)


def sql_type_class(raw):
    """Normalize a SQL type spelling to a coarse class used for schema cross-checks."""
    s = re.sub(r"\s+", " ", raw.strip().lower().replace('"', ""))
    is_array = s.endswith("[]")
    s = re.sub(r"\[\s*\]", "", s).strip()
    s = re.sub(r"\(.*?\)", "", s).strip()
    if s.startswith("array"):
        is_array = True
    s = s.split(".")[-1].strip()
    mapping = {
        "uuid": "uuid", "text": "text", "varchar": "text", "character varying": "text", "char": "text",
        "character": "text", "citext": "text", "bpchar": "text", "name": "text",
        "int": "int", "integer": "int", "int4": "int", "smallint": "int", "int2": "int", "serial": "int",
        "smallserial": "int", "bigint": "bigint", "int8": "bigint", "bigserial": "bigint",
        "numeric": "numeric", "decimal": "numeric", "real": "numeric", "float4": "numeric",
        "float8": "numeric", "double precision": "numeric", "float": "numeric",
        "boolean": "boolean", "bool": "boolean", "date": "date",
        "time": "time", "time without time zone": "time",
        "timestamptz": "timestamptz", "timestamp with time zone": "timestamptz",
        "timestamp": "timestamp", "timestamp without time zone": "timestamp",
        "jsonb": "jsonb", "json": "jsonb",
    }
    cls = mapping.get(s, "other:" + s if s else "unknown")
    if is_array:
        return "text_array" if cls == "text" else cls + "_array"
    return cls


_NULL_DEFAULT_RE = re.compile(r"(?is)\s*\(?\s*NULL\s*\)?(?:\s*::\s*[A-Za-z0-9_\s\[\]().\"]+)?\s*")
_MATCH_RE = re.compile(r"(?i)\bMATCH\s+(FULL|PARTIAL|SIMPLE)\b")


def _default_is_non_null(expr):
    """True unless the DEFAULT expression is the literal NULL (optionally cast / parenthesized)."""
    return not _NULL_DEFAULT_RE.fullmatch(expr or "")


def _fk_tail(s):
    """(ref_cols, match_type) of the text immediately after REFERENCES <target>."""
    s = s.lstrip()
    ref_cols = ()
    if s.startswith("("):
        end = _matching_paren(s, 0)
        ref_cols = tuple(_ident(c) for c in _split_top(s[1:end if end > 0 else len(s)]))
        s = s[end + 1:] if end > 0 else ""
    mt = _MATCH_RE.match(s.lstrip())
    return ref_cols, (mt.group(1).upper() if mt else "SIMPLE")


def _parse_coldef(item):
    """Parse `name type [constraints...]` -> (name, type_class, raw_type, not_null, ref_target, ref_cols,
    match_type, has_non_null_default)."""
    first = re.match(_IDENT, item)
    name = _ident(first.group(0))
    rest = item[first.end():].strip()
    m = _COLDEF_STOP_RE.search(rest)
    raw_type = (rest[:m.start()] if m else rest).strip()
    raw_cons = rest[m.start():] if m else ""
    cons = _strip_parens(raw_cons)
    not_null = re.search(r"(?i)\bNOT\s+NULL\b|\bPRIMARY\s+KEY\b", cons) is not None
    ref = re.search(r"(?i)\bREFERENCES\s+(" + _QNAME + r")", raw_cons)
    ref_cols, match_type = _fk_tail(raw_cons[ref.end():]) if ref else ((), "SIMPLE")
    dm = re.search(r"(?is)\bDEFAULT\b(.*?)(?=\b(?:NOT\s+NULL|PRIMARY\s+KEY|UNIQUE|REFERENCES|CHECK|"
                   r"CONSTRAINT|GENERATED|COLLATE)\b|$)", raw_cons)
    has_default = (dm is not None and _default_is_non_null(dm.group(1))) or \
        re.search(r"(?i)\bGENERATED\b", cons) is not None or \
        re.search(r"(?i)\b(?:small|big)?serial\b", raw_type) is not None
    return (name, sql_type_class(raw_type) if raw_type else "unknown", raw_type, not_null,
            (_qname(ref.group(1)) if ref else None), ref_cols, match_type, has_default)


def _new_table():
    return {"columns": {}, "fks": {}}


def _add_column(info, table, item):
    name, cls, raw, not_null, ref, ref_cols, match_type, has_default = _parse_coldef(item)
    info["columns"][name] = {"type": cls, "raw_type": raw, "nullable": not not_null,
                             "has_non_null_default": has_default}
    if ref:
        info["fks"][f"{table.split('.')[1]}_{name}_fkey"] = ((name,), ref, ref_cols, match_type)
    return name


def _table_constraint(info, table, item):
    """CONSTRAINT/PRIMARY KEY/FOREIGN KEY at table level or via ALTER TABLE ADD."""
    con = re.match(r"(?is)^CONSTRAINT\s+(" + _IDENT + r")\s+(.*)$", item)
    conname, body = (_ident(con.group(1)), con.group(2)) if con else (None, item)
    pk = re.match(r"(?is)^PRIMARY\s+KEY\s*\(([^)]*)\)", body)
    if pk:
        for c in _split_top(pk.group(1)):
            col = info["columns"].get(_ident(c))
            if col:
                col["nullable"] = False
        return
    fk = re.match(r"(?is)^FOREIGN\s+KEY\s*\(([^)]*)\)\s*REFERENCES\s+(" + _QNAME + r")", body)
    if fk:
        cols = tuple(_ident(c) for c in _split_top(fk.group(1)))
        name = conname or f"{table.split('.')[1]}_{cols[0]}_fkey"
        ref_cols, match_type = _fk_tail(body[fk.end():])
        info["fks"][name] = (cols, _qname(fk.group(2)), ref_cols, match_type)


def parse_migration_schema(migrations_dir):
    """Read-only static parse of committed *.sql migrations (including static DDL inside DO blocks).

    Returns {"tables": {schema.table: {"columns": {col: {type, raw_type, nullable, has_non_null_default}},
    "fks": {name: (cols, target, ref_cols, match_type)}}}, "unresolved_ddl": [{"table", "kind", "file"}]}.
    unresolved_ddl lists DDL whose effect on columns cannot be determined statically (CREATE TABLE AS/OF,
    INHERITS, dynamic EXECUTE DDL, ALTER TABLE on a table never created in the committed migrations);
    dynamic DDL whose target cannot be resolved is recorded with table None."""
    mdir = Path(migrations_dir)
    if not mdir.is_dir():
        raise ValidationError(f"migrations dir not found: {migrations_dir}")
    tables, unresolved = {}, []
    create_re = re.compile(
        r"^CREATE\s+(?:(?:GLOBAL|LOCAL)\s+)?(?:(TEMP|TEMPORARY|UNLOGGED)\s+)?TABLE\s+"
        r"(IF\s+NOT\s+EXISTS\s+)?(" + _QNAME + r")\s*(.*)$", re.I | re.S)
    alter_re = re.compile(r"^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(" + _QNAME + r")\s*\*?\s+(.*)$",
                          re.I | re.S)
    drop_re = re.compile(r"^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(.*?)(?:\s+(?:CASCADE|RESTRICT))?$", re.I | re.S)
    for path in sorted(mdir.glob("*.sql")):
        if path.name == "seed.sql" or path.is_symlink() or not path.is_file():
            continue
        dynamic = []
        text = _strip_sql(path.read_text(encoding="utf-8", errors="replace"), dynamic)
        for names in dynamic:
            for t in names:
                unresolved.append({"table": t, "kind": "dynamic_execute_ddl", "file": path.name})
        for stmt in _split_top(text, ";"):
            sm = _DDL_START_RE.search(stmt)
            if not sm:
                continue
            stmt = stmt[sm.start():].strip()
            m = create_re.match(stmt)
            if m:
                if m.group(1) and m.group(1).upper().startswith("TEMP"):
                    continue
                name, rest = _qname(m.group(3)), m.group(4).strip()
                if m.group(2) and name in tables:
                    continue  # IF NOT EXISTS on an existing table is a no-op in Postgres
                info = _new_table()
                po = re.match(r"^PARTITION\s+OF\s+(" + _QNAME + r")", rest, re.I)
                if po:
                    parent = tables.get(_qname(po.group(1)))
                    if parent is None:
                        unresolved.append({"table": name, "kind": "partition_of_unknown_parent", "file": path.name})
                    else:
                        info["columns"] = {k: dict(v) for k, v in parent["columns"].items()}
                elif rest.startswith("("):
                    end = _matching_paren(rest, 0)
                    body = rest[1:end] if end > 0 else rest[1:]
                    tail = rest[end + 1:] if end > 0 else ""
                    if re.search(r"(?i)\bINHERITS\s*\(", tail):
                        unresolved.append({"table": name, "kind": "inherits", "file": path.name})
                    if re.match(r"(?is)^\s*AS\b", tail):
                        unresolved.append({"table": name, "kind": "create_table_as", "file": path.name})
                    pending = []
                    for item in _split_top(body):
                        first = re.match(_IDENT, item)
                        if not first:
                            continue
                        word = first.group(0)
                        if word.upper() in _CONSTRAINT_WORDS and not word.startswith('"'):
                            if word.upper() == "LIKE":
                                lk = re.match(r"LIKE\s+(" + _QNAME + r")", item, re.I)
                                src = tables.get(_qname(lk.group(1))) if lk else None
                                if src is None:
                                    unresolved.append({"table": name, "kind": "like_unknown_source",
                                                       "file": path.name})
                                else:
                                    info["columns"].update({k: dict(v) for k, v in src["columns"].items()})
                            else:
                                pending.append(item)
                            continue
                        _add_column(info, name, item)
                    for item in pending:
                        _table_constraint(info, name, item)
                else:
                    kind = "create_table_as" if re.match(r"(?is)^(?:\([^)]*\)\s*)?AS\b", rest) else \
                        "create_table_of_type" if re.match(r"(?is)^OF\b", rest) else "create_table_unparsed"
                    unresolved.append({"table": name, "kind": kind, "file": path.name})
                    continue
                tables[name] = info
                continue
            m = alter_re.match(stmt)
            if m:
                name = _qname(m.group(1))
                if name not in tables:
                    unresolved.append({"table": name, "kind": "alter_table_without_create", "file": path.name})
                    tables[name] = _new_table()
                info = tables[name]
                for action in _split_top(m.group(2)):
                    a = action.strip()
                    ac = re.match(r"(?is)^ADD\s+(CONSTRAINT\s+.*|PRIMARY\s+KEY.*|FOREIGN\s+KEY.*|UNIQUE.*|"
                                  r"CHECK.*|EXCLUDE.*)$", a)
                    if ac:
                        _table_constraint(info, name, ac.group(1))
                        continue
                    am = re.match(r"(?is)^ADD\s+(?:COLUMN\s+)?(IF\s+NOT\s+EXISTS\s+)?(" + _IDENT + r".*)$", a)
                    if am:
                        cname = _ident(re.match(_IDENT, am.group(2)).group(0))
                        if am.group(1) and cname in info["columns"]:
                            continue
                        _add_column(info, name, am.group(2))
                        continue
                    dc = re.match(r"(?is)^DROP\s+CONSTRAINT\s+(?:IF\s+EXISTS\s+)?(" + _IDENT + r")", a)
                    if dc:
                        info["fks"].pop(_ident(dc.group(1)), None)
                        continue
                    dm = re.match(r"(?is)^DROP\s+(?:COLUMN\s+)?(?:IF\s+EXISTS\s+)?(" + _IDENT + r")", a)
                    if dm and dm.group(1).upper() not in {"CONSTRAINT", "DEFAULT", "NOT"}:
                        col = _ident(dm.group(1))
                        info["columns"].pop(col, None)
                        info["fks"] = {k: v for k, v in info["fks"].items() if col not in v[0]}
                        continue
                    al = re.match(r"(?is)^ALTER\s+(?:COLUMN\s+)?(" + _IDENT + r")\s+(.*)$", a)
                    if al and al.group(1).upper() != "CONSTRAINT":
                        col = info["columns"].get(_ident(al.group(1)))
                        act = al.group(2).strip()
                        ty = re.match(r"(?is)^(?:SET\s+DATA\s+)?TYPE\s+(.*?)(?:\s+USING\b.*|\s+COLLATE\b.*)?$", act)
                        if col is None:
                            continue
                        if ty:
                            col["type"], col["raw_type"] = sql_type_class(ty.group(1)), ty.group(1).strip()
                        elif re.match(r"(?i)^SET\s+NOT\s+NULL\b", act):
                            col["nullable"] = False
                        elif re.match(r"(?i)^DROP\s+NOT\s+NULL\b", act):
                            col["nullable"] = True
                        elif re.match(r"(?is)^SET\s+DEFAULT\b", act):
                            col["has_non_null_default"] = _default_is_non_null(
                                re.match(r"(?is)^SET\s+DEFAULT\b(.*)$", act).group(1))
                        elif re.match(r"(?i)^DROP\s+DEFAULT\b", act):
                            col["has_non_null_default"] = False
                        elif re.match(r"(?i)^(?:ADD\s+GENERATED|SET\s+GENERATED)\b", act):
                            col["has_non_null_default"] = True
                        continue
                    rt = re.match(r"(?is)^RENAME\s+TO\s+(" + _IDENT + r")\s*$", a)
                    if rt:
                        new = name.split(".")[0] + "." + _ident(rt.group(1))
                        tables[new] = tables.pop(name)
                        name, info = new, tables[new]
                        continue
                    rc = re.match(r"(?is)^RENAME\s+(?:COLUMN\s+)?(" + _IDENT + r")\s+TO\s+(" + _IDENT + r")\s*$", a)
                    if rc and rc.group(1).upper() != "CONSTRAINT":
                        old, new = _ident(rc.group(1)), _ident(rc.group(2))
                        if old in info["columns"]:
                            info["columns"][new] = info["columns"].pop(old)
                        info["fks"] = {k: (tuple(new if c == old else c for c in v[0]),) + tuple(v[1:])
                                       for k, v in info["fks"].items()}
                        continue
                    ss = re.match(r"(?is)^SET\s+SCHEMA\s+(" + _IDENT + r")\s*$", a)
                    if ss:
                        new = _ident(ss.group(1)) + "." + name.split(".", 1)[1]
                        tables[new] = tables.pop(name)
                        name, info = new, tables[new]
                    if re.match(r"(?is)^INHERIT\b", a):
                        unresolved.append({"table": name, "kind": "inherits", "file": path.name})
                continue
            m = drop_re.match(stmt)
            if m:
                for tok in _split_top(m.group(1)):
                    tables.pop(_qname(tok), None)
    return {"tables": tables, "unresolved_ddl": unresolved}


def parse_migration_columns(migrations_dir):
    """Back-compat: {schema.table: set(columns)}."""
    return {t: set(info["columns"]) for t, info in parse_migration_schema(migrations_dir)["tables"].items()}


def table_foreign_keys(info):
    out = {}
    for fk in info["fks"].values():
        cols, target = fk[0], fk[1]
        for c in cols:
            out[c] = target
    return out


def secret_bearing_tables(tables):
    return {t: sorted(c for c in cols if SECRET_COLUMN_RE.search(c)) for t, cols in tables.items()
            if any(SECRET_COLUMN_RE.search(c) for c in cols)}


# --------------------------------------------------------------------------- policy

def _compile_guard(policy, key, errs):
    g = policy.get(key)
    if not isinstance(g, dict) or not isinstance(g.get("pattern"), str):
        errs.append(f"{key}.pattern missing")
        return None
    try:
        return re.compile(g["pattern"])
    except re.error as exc:
        errs.append(f"{key}.pattern invalid: {exc}")
        return None


def mandatory_control_errors(allow):
    """Independently pinned table controls (never derived from the policy file)."""
    errs = []
    for t, ctl in MANDATORY_TABLE_CONTROLS.items():
        entry = allow.get(t)
        if entry is None:
            continue
        cols = entry.get("columns") or []
        transforms = entry.get("transforms") or {}
        sst = entry.get("source_side_transforms") or {}
        if not isinstance(transforms, dict) or not isinstance(sst, dict):
            errs.append(f"{t}: MANDATORY_TABLE_CONTROLS require object transforms")
            continue
        for c, kinds in ctl.get("transforms", {}).items():
            if c not in cols:
                errs.append(f"{t}.{c}: MANDATORY_TABLE_CONTROLS column must be selected with its pinned transform")
                continue
            try:
                kind = classify_transform(c, transforms.get(c))["kind"]
            except ValidationError:
                kind = None
            if kind not in kinds:
                errs.append(f"{t}.{c}: MANDATORY_TABLE_CONTROLS require transform kind {'/'.join(kinds)}")
        for c in ctl.get("json_reconstruction", ()):
            spec = sst.get(c)
            if c not in cols or not isinstance(spec, dict) or spec.get("type") != "json_reconstruction":
                errs.append(f"{t}.{c}: MANDATORY_TABLE_CONTROLS require a json_reconstruction")
    return errs


def expected_extract_schema(table, entry, ddl_columns=None):
    """Expected (type, nullable) per column from transforms + extract filters (+ DDL when given)."""
    transforms = entry.get("transforms") or {}
    sst = entry.get("source_side_transforms") or {}
    scope = set(FK_PARENTS.get(table, {}))
    if table in ROOT_FILTERS:
        scope.add(ROOT_FILTERS[table][0])
    if table in WINDOW_COLUMNS:
        scope.add(WINDOW_COLUMNS[table][0])
    out = {}
    for c in entry.get("columns") or []:
        ddl = (ddl_columns or {}).get(c)
        ddl_type = SQL_CLASS_TO_SCHEMA.get(ddl["type"], "text" if ddl["type"].startswith("other:") else None) \
            if ddl else None
        ddl_nullable = ddl["nullable"] if ddl else None
        if c in transforms:
            kind = classify_transform(c, transforms[c])["kind"]
            if kind == "null":
                out[c] = (ddl_type, True)
            else:
                out[c] = (TRANSFORM_OUTPUT_TYPES[kind], False)
        elif c in sst:
            out[c] = ("jsonb_reconstructed", False)
        else:
            out[c] = (ddl_type, False if c in scope else ddl_nullable)
    return out


def _schema_errors(t, entry, ddl_columns=None):
    errs = []
    declared = TABLE_COLUMN_SCHEMAS.get(t)
    cols = [c for c in entry.get("columns") or [] if isinstance(c, str)]
    if declared is None:
        return [f"{t}: no TABLE_COLUMN_SCHEMAS entry (typed output schema required before transfer)"]
    missing = sorted(set(cols) - set(declared))
    extra = sorted(set(declared) - set(cols))
    if missing:
        errs.append(f"{t}: allowlisted columns without a declared output schema: {', '.join(missing)}")
    if extra:
        errs.append(f"{t}: TABLE_COLUMN_SCHEMAS declares drifted columns not in the allowlist: {', '.join(extra)}")
    try:
        expected = expected_extract_schema(t, entry, ddl_columns)
    except (ValidationError, KeyError):
        return errs
    for c, (ty, nullable) in declared.items():
        if ty not in SCHEMA_TYPES:
            errs.append(f"{t}.{c}: unknown declared type {ty}")
        if c not in expected:
            continue
        ety, enull = expected[c]
        if ety is not None and ety != ty:
            errs.append(f"{t}.{c}: declared type {ty} drifts from expected {ety}")
        if enull is not None and enull != nullable:
            errs.append(f"{t}.{c}: declared nullable={nullable} drifts from expected nullable={enull}")
    return errs


def validate_policy(policy, migrations_dir=None):
    """Validate the extract policy. Returns a summary dict or raises ValidationError."""
    policy, _ = _policy_and_bytes(policy)
    errs = []
    safe_keys = policy.get("safe_json_reconstruction_keys")
    if not isinstance(safe_keys, list) or not safe_keys or not all(isinstance(k, str) for k in safe_keys) or \
            len(set(safe_keys)) != len(safe_keys):
        errs.append("safe_json_reconstruction_keys must be a non-empty unique string list")
    elif not set(safe_keys) <= PINNED_SAFE_JSON_RECONSTRUCTION_KEYS:
        errs.append(f"safe_json_reconstruction_keys {sorted(set(safe_keys) - PINNED_SAFE_JSON_RECONSTRUCTION_KEYS)} "
                    f"are outside the code-pinned PINNED_SAFE_JSON_RECONSTRUCTION_KEYS (source/medium/campaign)")
    if policy.get("transfer_model") != "source_side_allowlist_projection_only":
        errs.append("transfer_model must be source_side_allowlist_projection_only")
    if policy.get("raw_dump_post_restore_scrubbing_prohibited") is not True:
        errs.append("raw_dump_post_restore_scrubbing_prohibited must be true")
    for flag in ("inert_draft_only", "execution_enabled"):
        if not isinstance(policy.get(flag), bool):
            errs.append(f"{flag} must be a boolean")
    owr = policy.get("one_way_rules")
    required_owr = ("write_back_to_any_remote_prohibited", "pg_dump_or_full_table_copy_prohibited",
                    "select_star_prohibited", "storage_bucket_copy_prohibited", "auth_users_copy_prohibited")
    if not isinstance(owr, dict) or owr.get("direction") != "production_to_isolated_local_only" or \
            any(owr.get(k) is not True for k in required_owr):
        errs.append("one_way_rules must be production_to_isolated_local_only with every prohibition true")
    osv = policy.get("output_schema_validation")
    if not isinstance(osv, dict) or osv.get("required_before_transfer") is not True or \
            osv.get("on_violation") != "abort_run_write_nothing":
        errs.append("output_schema_validation must require validation before transfer and abort_run_write_nothing")
    dcr = policy.get("default_column_rules") or {}
    if dcr.get("identity_pass_through_transforms_prohibited") is not True:
        errs.append("default_column_rules.identity_pass_through_transforms_prohibited must be true")
    src = policy.get("source") or {}
    if src.get("supabase_project_ref") != EXPECTED_SOURCE_PROJECT_REF:
        errs.append("source.supabase_project_ref mismatch")
    if src.get("session_settings") != EXPECTED_SESSION_SETTINGS:
        errs.append("source.session_settings must be read-only with 60s statement / 30s idle timeouts")
    tgt = policy.get("isolated_local_target") or {}
    if tgt.get("supabase_project_id") != EXPECTED_TARGET_PROJECT_ID:
        errs.append("isolated_local_target.supabase_project_id mismatch")
    ret = policy.get("retention") or {}
    if not _is_int(ret.get("max_ttl_days")) or not 1 <= ret["max_ttl_days"] <= MAX_TTL_DAYS_HARD:
        errs.append("retention.max_ttl_days must be an int in 1..7")
    if list(ret.get("deletion_receipt_fields") or []) != list(EXPECTED_DELETION_RECEIPT_FIELDS):
        errs.append("retention.deletion_receipt_fields must list exactly the 11 receipt fields")

    session_rx = _compile_guard(policy, "session_identifier_guard", errs)
    column_rx = _compile_guard(policy, "column_regex_guard", errs)
    if session_rx:
        g = policy["session_identifier_guard"]
        for s in list(g.get("must_match") or []) + list(REQUIRED_SESSION_MATCHES):
            if not session_rx.search(s):
                errs.append(f"session_identifier_guard fails must_match fixture {s}")
        for s in list(g.get("must_not_match") or []) + list(REQUIRED_SESSION_NON_MATCHES):
            if session_rx.search(s):
                errs.append(f"session_identifier_guard wrongly matches allowed fixture {s}")
    if column_rx:
        for s in REQUIRED_COLUMN_GUARD_MATCHES:
            if not column_rx.search(s):
                errs.append(f"column_regex_guard weakened: does not match {s}")
    if not session_rx or not column_rx:
        raise ValidationError(errs)

    deny = policy.get("denylist") or {}
    deny_schemas = set(deny.get("schemas") or [])
    deny_tables = list(deny.get("tables") or [])
    pending = [e.get("table") for e in policy.get("excluded_pending_approval") or [] if isinstance(e, dict)]
    for label, seq in (("denylist.tables", deny_tables), ("excluded_pending_approval", pending)):
        if len(set(seq)) != len(seq):
            errs.append(f"duplicate table entries in {label}")
    allow = policy.get("allowlist")
    if not isinstance(allow, list) or not allow:
        errs.append("allowlist must be a non-empty list")
        raise ValidationError(errs)
    names = [e.get("table") if isinstance(e, dict) else None for e in allow]
    if len(set(names)) != len(names):
        errs.append("duplicate table entries in allowlist")
    if set(deny_tables) & set(pending):
        errs.append("overlap between denylist.tables and excluded_pending_approval")

    summary_tables = []
    for entry in allow:
        if not isinstance(entry, dict):
            errs.append("allowlist entries must be objects")
            continue
        t = entry.get("table")
        if not isinstance(t, str) or not TABLE_NAME_RE.fullmatch(t):
            errs.append(f"invalid allowlist table name {t!r}")
            continue
        if PLACEHOLDER_RE.search(json.dumps(entry)):
            errs.append(f"{t}: <PLACEHOLDER text in allowlist entry")
        if t in deny_tables:
            errs.append(f"{t}: overlap between allowlist and denylist.tables")
        if t in pending:
            errs.append(f"{t}: overlap between allowlist and excluded_pending_approval")
        if t.split(".")[0] in deny_schemas:
            errs.append(f"{t}: schema is denylisted")
        tier = entry.get("tier")
        if tier not in (1, 2) or isinstance(tier, bool):
            errs.append(f"{t}: tier must be 1 or 2")
        if not _is_int(entry.get("max_rows")) or entry["max_rows"] < 1:
            errs.append(f"{t}: max_rows must be a positive int")
        if "window_days" in entry:
            wd = entry["window_days"]
            if not _is_int(wd) or not 1 <= wd <= 3660:
                errs.append(f"{t}: window_days must be an int in 1..3660")
            elif t not in WINDOW_COLUMNS:
                errs.append(f"{t}: window_days has no known cutoff column")
        cols = entry.get("columns")
        if not isinstance(cols, list) or not cols:
            errs.append(f"{t}: columns must be a non-empty explicit list")
            continue
        if len(set(map(str, cols))) != len(cols):
            errs.append(f"{t}: duplicate columns")
        for c in cols:
            if not isinstance(c, str) or "*" in c:
                errs.append(f"{t}: wildcard or non-string column refused ({c!r})")
            elif not COLUMN_NAME_RE.fullmatch(c):
                errs.append(f"{t}: invalid column name {c!r}")
            elif session_rx.search(c):
                errs.append(f"{t}.{c}: matches session_identifier_guard (hard block)")
        excluded = set(entry.get("excluded_columns") or [])
        if excluded & set(c for c in cols if isinstance(c, str)):
            errs.append(f"{t}: column both selected and excluded")
        transforms = entry.get("transforms") or {}
        sst = entry.get("source_side_transforms") or {}
        if not isinstance(transforms, dict) or not isinstance(sst, dict):
            errs.append(f"{t}: transforms/source_side_transforms must be objects")
            continue
        for c in set(transforms) & set(sst):
            errs.append(f"{t}.{c}: both a scalar transform and a source_side_transform")
        salted = False
        transforms_ok = True
        for c, expr in transforms.items():
            if c not in cols:
                errs.append(f"{t}.{c}: transform for a column that is not selected")
                transforms_ok = False
                continue
            try:
                parsed = classify_transform(c, expr)
                salted = salted or parsed["kind"] in SALTED_KINDS
                if parsed["kind"] == "remap_auth_uuid" and (t != "public.profiles" or c != "id"):
                    errs.append(f"{t}.{c}: remap_to_synthetic_local_auth_user_uuid only allowed for public.profiles.id")
            except ValidationError as exc:
                transforms_ok = False
                errs.extend(f"{t}: {e}" for e in exc.errors)
        for c, spec in sst.items():
            if c not in cols:
                errs.append(f"{t}.{c}: source_side_transform for a column that is not selected")
                continue
            errs.extend(validate_json_reconstruction(t, c, spec, policy, session_rx, column_rx))
        for c in cols:
            if isinstance(c, str) and column_rx.search(c) and c not in transforms and c not in sst:
                errs.append(f"{t}.{c}: matches column_regex_guard but has no approved non-identity transform")
        if salted and tier != 2:
            errs.append(f"{t}: salted pseudonym transforms require tier 2")
        forced = entry.get("automation_flags_forced_off") or []
        if not isinstance(forced, list):
            errs.append(f"{t}: automation_flags_forced_off must be a list")
            forced = []
        for c in forced:
            if c not in cols:
                errs.append(f"{t}.{c}: automation_flags_forced_off column is not selected")
            elif transforms.get(c) != "false":
                errs.append(f"{t}.{c}: automation_flags_forced_off must resolve strictly to false")
        if transforms_ok:
            errs.extend(_schema_errors(t, entry))
        summary_tables.append(t)
    errs.extend(mandatory_control_errors(allowlist_index(policy)))
    errs.extend(e for e in pinned_reconstruction_key_errors(allowlist_index(policy)) if e not in errs)

    migration_report = None
    if migrations_dir is not None:
        schema = parse_migration_schema(migrations_dir)
        parsed = schema["tables"]
        secret = secret_bearing_tables({t: set(i["columns"]) for t, i in parsed.items()})
        allow_names = {e["table"] for e in allow if isinstance(e, dict) and isinstance(e.get("table"), str)}
        unresolved_hits = sorted({u["table"] for u in schema["unresolved_ddl"] if u["table"] in allow_names})
        unknown_targets = sorted({u["file"] for u in schema["unresolved_ddl"] if u["table"] is None})
        external_fk_nulls = []
        for t in unresolved_hits:
            errs.append(f"{t}: allowlisted table has unresolved_ddl in committed migrations (static parse "
                        f"cannot determine its columns; fail closed)")
        for f in unknown_targets:
            errs.append(f"{f}: dynamic schema-changing DDL targets a table that cannot be resolved statically "
                        f"(placeholder / computed name); it could alter an allowlisted table (fail closed)")
        for entry in allow:
            if not isinstance(entry, dict) or not isinstance(entry.get("table"), str):
                continue
            t = entry["table"]
            if t in secret:
                errs.append(f"{t}: secret-bearing table (columns {', '.join(secret[t])}) is blocked at the TABLE level")
            if t not in parsed:
                errs.append(f"{t}: allowlisted table not found in committed migrations")
                continue
            ddl = parsed[t]["columns"]
            cols = [c for c in entry.get("columns") or [] if isinstance(c, str)]
            missing = [c for c in cols if c not in ddl]
            for c in missing:
                errs.append(f"{t}.{c}: allowlisted column absent from committed migrations")
            if not missing:
                try:
                    errs.extend(_schema_errors(t, entry, ddl))
                except ValidationError as exc:
                    errs.extend(exc.errors)
            transforms = entry.get("transforms") or {}
            kinds = {}
            for c in cols:
                try:
                    kinds[c] = classify_transform(c, transforms[c])["kind"] if c in transforms else None
                except ValidationError:
                    kinds[c] = "invalid"
            for conname, fk in sorted(parsed[t]["fks"].items()):
                fcols, target = fk[0], fk[1]
                match_type = fk[3] if len(fk) > 3 else "SIMPLE"
                omitted = [c for c in fcols if c not in cols]
                if omitted:
                    if len(fcols) == 1:
                        # Single-column FK not projected: the column loads with its target-side default. The FK
                        # is unenforced ONLY when that column is provably nullable with no non-null default
                        # (otherwise the load fails or silently fabricates a reference; fail closed).
                        c0 = fcols[0]
                        if not (c0 in ddl and ddl[c0].get("nullable") is True and
                                ddl[c0].get("has_non_null_default") is False):
                            errs.append(f"{t}.{c0}: single-column FK {conname} -> {target} is omitted from the "
                                        f"projection; the omitted column must be nullable with no non-null "
                                        f"default (fail closed)")
                        continue
                    # Composite FK partially projected: the omitted column(s) load as NULL in the target. That
                    # leaves the FK unenforced ONLY under MATCH SIMPLE with a provably nullable, default-free
                    # omitted column; MATCH FULL / PARTIAL or a non-null default would enforce it (fail closed).
                    safe_null = [c for c in omitted if c in ddl and ddl[c].get("nullable") is True and
                                 ddl[c].get("has_non_null_default") is False]
                    if match_type != "SIMPLE" or not safe_null:
                        errs.append(f"{t}.{'/'.join(fcols)}: composite FK {conname} -> {target} (MATCH "
                                    f"{match_type}) is partially projected; omitted column(s) "
                                    f"{', '.join(omitted)} must be nullable with no non-null default under MATCH "
                                    f"SIMPLE (fail closed)")
                    continue
                if target in allow_names:
                    rep = [c for c in fcols if FK_PARENTS.get(t, {}).get(c) == target and kinds[c] is None]
                    others = set(fcols) - set(rep[:1])
                    if not rep or not others <= set(PARENT_OWNERSHIP.get(target, ())):
                        errs.append(f"{t}.{'/'.join(fcols)}: internal FK -> {target} is not represented in "
                                    f"FK_PARENTS / PARENT_OWNERSHIP")
                    continue
                if len(fcols) == 1:
                    exempt = EXTERNAL_FK_EXEMPTIONS.get((t, fcols[0]))
                    if exempt and exempt[0] == target and kinds[fcols[0]] == exempt[1]:
                        continue
                nulled = [c for c in fcols if kinds[c] == "null" and ddl[c]["nullable"]]
                bad = [c for c in fcols if c not in nulled and (len(fcols) == 1 or kinds[c] == "null")]
                if not nulled or bad:
                    errs.append(f"{t}.{'/'.join(fcols)}: external FK -> {target} (outside the allowlist) must be "
                                f"a nullable column projected with transform \"NULL\"")
                else:
                    external_fk_nulls.append(f"{t}.{'/'.join(fcols)}->{target}")
        migration_report = {"tables_parsed": len(parsed),
                            "secret_bearing_tables": sorted(secret),
                            "secret_bearing_denylisted": sorted(set(secret) & set(deny_tables)),
                            "unresolved_ddl_count": len(schema["unresolved_ddl"]),
                            "unresolved_ddl_allowlisted_hits": unresolved_hits,
                            "external_fks_projected_null": sorted(external_fk_nulls)}
    if errs:
        raise ValidationError(errs)
    return {"status": "valid", "allowlist_tables": summary_tables,
            "inert_draft_only": policy.get("inert_draft_only"),
            "execution_enabled": policy.get("execution_enabled"),
            "schema_inventory_source": "committed_migrations_static_parse",
            "live_catalog_snapshot_required_before_execution": True,
            "migrations": migration_report}


# --------------------------------------------------------------------------- approval

def canonical_approval_bytes(record):
    body = {k: v for k, v in record.items() if k != "signature"}
    return json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("utf-8")


def sign_approval(record, hmac_key):
    if isinstance(hmac_key, str):
        hmac_key = hmac_key.encode("utf-8")
    return hmac.new(hmac_key, canonical_approval_bytes(record), hashlib.sha256).hexdigest()


def _non_human(name):
    tokens = [t.lower() for t in re.findall(r"[A-Z]?[a-z0-9]+|[A-Z]+(?![a-z])", name)]
    tokens += [t.lower() for t in re.split(r"[^A-Za-z0-9]+", name) if t]
    for t in tokens:
        if t in NON_HUMAN_TOKENS or any(t.startswith(p) for p in NON_HUMAN_PREFIXES):
            return True
    return False


def _signature_shape_errors(sig):
    if not isinstance(sig, dict) or set(sig) != {"method", "value"}:
        return ["signature must be an object with exactly method and value"]
    errs = []
    if sig.get("method") != SIGNATURE_METHOD:
        errs.append(f"signature method must be {SIGNATURE_METHOD}")
    v = sig.get("value")
    if not isinstance(v, str) or not SHA256_RE.fullmatch(v):
        errs.append(f"signature must be {{method: {SIGNATURE_METHOD}, value: <64 lowercase hex>}}")
    elif len(set(v)) == 1 or PLACEHOLDER_RE.search(v):
        errs.append("signature value is a placeholder")
    return errs


def _as_key(k):
    if isinstance(k, str):
        return k.encode("utf-8")
    if isinstance(k, (bytes, bytearray)):
        return bytes(k)
    return None


def validate_approval_record(record, policy, policy_bytes, now=None, hmac_key=None,
                             require_signature_verification=False, allowed_approvers=None, approver_keys=None):
    """Validate an approval_record. Returns a summary dict or raises ValidationError.

    status is "authorized_verified" only when the HMAC was verified; otherwise
    "structurally_valid_unverified" (never sufficient to authorize an extract on its own)."""
    policy, policy_bytes = _policy_from_bytes(policy, policy_bytes)
    if not isinstance(record, dict):
        raise ValidationError("approval_record must be a JSON object")
    now = now or datetime.now(timezone.utc)
    schema = policy.get("approval_record_schema") or {}
    required = schema.get("required") or []
    errs = []
    if schema.get("additionalProperties") is not False or len(required) != 17:
        errs.append("policy approval_record_schema must be closed with 17 required fields")
    missing = sorted(set(required) - set(record))
    extra = sorted(set(record) - set(required))
    if missing:
        errs.append(f"approval_record missing fields: {', '.join(missing)}")
    if extra:
        errs.append(f"approval_record has unexpected fields: {', '.join(extra)}")
    if missing:
        raise ValidationError(errs)
    g = record.get
    if not _strict_uuid(g("approval_id")):
        errs.append("approval_id must be a canonical lowercase UUID")
    ap = g("approver_id")
    if not isinstance(ap, str) or not ap.strip():
        errs.append("approver_id must be a non-empty human identity")
        ap = None
    elif PLACEHOLDER_RE.search(ap) or "placeholder" in ap.lower():
        errs.append("approver_id is a placeholder")
    elif _non_human(ap):
        errs.append("approver_id must be a human owner, never an agent/bot/system/AI/CI identity")
    if allowed_approvers is not None:
        allowed = list(allowed_approvers) if not isinstance(allowed_approvers, str) else [allowed_approvers]
        if not allowed or not all(isinstance(a, str) and a.strip() for a in allowed):
            errs.append("allowed_approvers must be a non-empty list of exact human identities")
        elif ap not in set(allowed):
            errs.append("approver_id is not in allowed_approvers")
    key = _as_key(hmac_key) if hmac_key is not None else None
    if hmac_key is not None and key is None:
        errs.append("hmac_key must be bytes or str")
    if approver_keys is not None:
        if not isinstance(approver_keys, dict) or not approver_keys:
            errs.append("approver_keys must be a non-empty {approver_id: hmac_key} mapping")
        elif ap not in approver_keys or _as_key(approver_keys.get(ap)) in (None, b""):
            errs.append("approver_id has no registered key in approver_keys")
        else:
            registered = _as_key(approver_keys[ap])
            if key is not None and not hmac.compare_digest(key, registered):
                errs.append("hmac_key does not match the approver's registered key")
            key = registered
            require_signature_verification = True
    approved, expires = _parse_aware(g("approved_at")), _parse_aware(g("expires_at"))
    if approved is None:
        errs.append("approved_at must be a timezone-aware ISO-8601 timestamp")
    if expires is None:
        errs.append("expires_at must be a timezone-aware ISO-8601 timestamp")
    ttl = g("max_ttl_days")
    if not _is_int(ttl) or not 1 <= ttl <= MAX_TTL_DAYS_HARD:
        errs.append("max_ttl_days must be an int in 1..7")
        ttl = None
    if now.tzinfo is None:
        errs.append("now must be timezone-aware")
    elif approved and expires:
        if expires <= approved:
            errs.append("expires_at must be after approved_at")
        cap = min(ttl or MAX_TTL_DAYS_HARD, MAX_TTL_DAYS_HARD, (policy.get("retention") or {}).get("max_ttl_days", 7))
        if expires > approved + timedelta(days=cap):
            errs.append(f"expires_at exceeds approved_at + {cap} days")
        if not now < expires:
            errs.append("approval_record has expired")
        if approved > now + timedelta(minutes=5):
            errs.append("approved_at is in the future")
    purpose = g("purpose")
    if not isinstance(purpose, str) or len(purpose.strip()) < 10 or PLACEHOLDER_RE.search(purpose):
        errs.append("purpose must be a real description of at least 10 characters")
    ps = g("policy_sha256")
    if not isinstance(ps, str) or not SHA256_RE.fullmatch(ps):
        errs.append("policy_sha256 must be 64 lowercase hex characters")
    elif not hmac.compare_digest(ps, policy_sha256(policy_bytes)):
        errs.append("policy_sha256 does not match the exact policy file bytes")
    for k in ("org_ids", "property_ids"):
        v = g(k)
        if not isinstance(v, list) or not v:
            errs.append(f"{k} must be a non-empty list")
        elif not all(_strict_uuid(x) for x in v):
            errs.append(f"{k} must contain only canonical UUIDs")
        elif len(set(v)) != len(v):
            errs.append(f"{k} must be unique")
    allow = allowlist_index(policy)
    deny = set((policy.get("denylist") or {}).get("tables") or [])
    pending = {e.get("table") for e in policy.get("excluded_pending_approval") or [] if isinstance(e, dict)}
    tables = g("tables")
    table_tiers = set()
    if not isinstance(tables, list) or not tables or not all(isinstance(t, str) for t in tables):
        errs.append("tables must be a non-empty list of table names")
        tables = []
    else:
        if len(set(tables)) != len(tables):
            errs.append("tables must be unique")
        for t in tables:
            if t in deny or t in pending:
                errs.append(f"{t}: denylisted / excluded_pending_approval table refused")
            elif t not in allow:
                errs.append(f"{t}: not in the allowlist")
            else:
                table_tiers.add(allow[t]["tier"])
    tiers = g("tiers")
    if not isinstance(tiers, list) or not tiers or not all(_is_int(x) and x in (1, 2) for x in tiers) \
            or len(set(tiers)) != len(tiers):
        errs.append("tiers must be a unique non-empty list drawn from [1, 2]")
        tiers = []
    elif set(tiers) != table_tiers and table_tiers:
        errs.append(f"tiers {sorted(tiers)} must exactly cover the listed tables' tiers {sorted(table_tiers)}")
    salt = g("salt_reference")
    if not isinstance(salt, str):
        errs.append("salt_reference must be a string")
    else:
        tier2 = 2 in table_tiers or 2 in tiers
        if tier2 and (not salt.strip() or PLACEHOLDER_RE.search(salt) or "placeholder" in salt.lower()):
            errs.append("tier 2 requires a non-empty, non-placeholder salt_reference")
        elif (tier2 or salt != "") and not SALT_REFERENCE_RE.fullmatch(salt):
            errs.append("salt_reference must be env:NAME, op://vault/item/field, keychain:name or vault:path")
    rb = g("row_bounds")
    if not isinstance(rb, dict):
        errs.append("row_bounds must be an object")
    else:
        if set(rb) != set(tables):
            errs.append("row_bounds keys must exactly match tables")
        for t, n in rb.items():
            if not _is_int(n):
                errs.append(f"row_bounds[{t}] must be an integer (bool refused)")
            elif t in allow and not 1 <= n <= allow[t]["max_rows"]:
                errs.append(f"row_bounds[{t}] must be within 1..{allow[t]['max_rows']}")
    if g("target_db_name") != EXPECTED_TARGET_DB:
        errs.append("target_db_name must be postgres")
    if g("source_project_ref") != EXPECTED_SOURCE_PROJECT_REF or \
            g("source_project_ref") != (policy.get("source") or {}).get("supabase_project_ref"):
        errs.append("source_project_ref mismatch")
    if g("target_project_id") != EXPECTED_TARGET_PROJECT_ID or \
            g("target_project_id") != (policy.get("isolated_local_target") or {}).get("supabase_project_id"):
        errs.append("target_project_id mismatch")
    sig = g("signature")
    shape_errs = _signature_shape_errors(sig)
    errs.extend(shape_errs)  # unconditional: malformed signatures are refused even when not verifying
    verified = False
    if key is not None or require_signature_verification:
        if key is None or len(key) == 0:
            errs.append("signature verification required but no HMAC key supplied")
        elif not shape_errs:
            if hmac.compare_digest(sig["value"], sign_approval(record, key)):
                verified = True
            else:
                errs.append("signature verification failed")
    if errs:
        raise ValidationError(errs)
    return {"status": "authorized_verified" if verified else "structurally_valid_unverified",
            "approval_id": record["approval_id"], "approver_id": record["approver_id"], "tables": list(tables),
            "tiers": sorted(tiers), "signature_verified": verified, "expires_at": record["expires_at"]}


# --------------------------------------------------------------------------- plan

def _order_key(table, entry):
    if table in ORDER_KEYS:
        return ORDER_KEYS[table]
    if "id" in entry["columns"]:
        return ("id",)
    raise ValidationError(f"{table}: no deterministic order key")


def fk_closure_errors(allow, approved):
    errs = []
    for t in sorted(approved):
        if t not in FK_PARENTS:
            errs.append(f"{t}: no FK scope definition; refusing to compile")
            continue
        for fk, parent in FK_PARENTS[t].items():
            if fk not in allow[t]["columns"]:
                errs.append(f"{t}.{fk}: FK scope column not selected")
            if parent not in approved:
                errs.append(f"{t} requires parent {parent} in approval.tables (FK closure)")
    return errs


def _fk_tuple(table, fk, parent):
    """Child columns and parent columns of the correlated tuple IN for one FK."""
    child = [fk]
    par = ["id"]
    for oc in PARENT_OWNERSHIP.get(parent, ()):
        if oc in FK_PARENTS[table] and oc != fk:
            child.append(oc)
            par.append(oc)
    return child, par


def compile_extract_plan(policy, approval, policy_bytes=None, now=None, hmac_key=None,
                         require_signature_verification=False, migrations_dir=None, allowed_approvers=None,
                         approver_keys=None):
    """Compile a deterministic dry-run plan. Never connects to anything."""
    vp = _verified_policy(policy, policy_bytes)  # the ONLY parse of the policy bytes
    policy, policy_bytes = vp.policy, vp.policy_bytes
    validate_policy(vp, migrations_dir=migrations_dir)
    allow = allowlist_index(policy)
    pinned = mandatory_control_errors(allow) + pinned_reconstruction_key_errors(allow)  # independent re-check
    if pinned:
        raise ValidationError(pinned)
    approval_summary = validate_approval_record(approval, vp, None, now=now, hmac_key=hmac_key,
                                                require_signature_verification=require_signature_verification,
                                                allowed_approvers=allowed_approvers, approver_keys=approver_keys)
    approved = set(approval["tables"])
    errs = fk_closure_errors(allow, approved)
    if errs:
        raise ValidationError(errs)
    order = [t for t in TABLE_ORDER if t in approved]
    pos = {t: i for i, t in enumerate(order)}
    for t in order:
        for parent in FK_PARENTS[t].values():
            if pos[parent] >= pos[t]:
                raise ValidationError(f"FK order violation: {parent} must precede {t}")
    orgs = _uuid_list(approval["org_ids"])
    props = _uuid_list(approval["property_ids"])
    bounds = approval["row_bounds"]
    for t, n in bounds.items():
        if not _is_int(n):
            raise ValidationError("row bound must be int")

    def where(t, alias, depth):
        entry = allow[t]
        conds = []
        if t in ROOT_FILTERS:
            col, which = ROOT_FILTERS[t]
            conds.append(f'{alias}.{_qi(col)} IN {orgs if which == "org_ids" else props}')
        if t == "public.properties":
            conds.append(f'{alias}."org_id" IN {orgs}')
        for fk, parent in sorted(FK_PARENTS[t].items()):
            child, par = _fk_tuple(t, fk, parent)
            if len(child) == 1:
                conds.append(f"{alias}.{_qi(fk)} IN ({key_subquery(parent, depth + 1, par)})")
            else:
                lhs = "(" + ", ".join(f"{alias}.{_qi(c)}" for c in child) + ")"
                conds.append(f"{lhs} IN ({key_subquery(parent, depth + 1, par)})")
        wd = entry.get("window_days")
        if wd is not None:
            wcol, kind = WINDOW_COLUMNS[t]
            if not _is_int(wd):
                raise ValidationError("window_days must be int")
            ref = f"{alias}.{_qi(wcol)}"
            if kind == "date":
                conds.append(f"{ref} > (current_date - {int(wd)}) AND {ref} <= current_date")
            else:
                conds.append(f"{ref} >= (now() - make_interval(days => {int(wd)})) AND {ref} <= now()")
        return conds

    def key_subquery(t, depth, cols):
        a = f"s{depth}"
        conds = " AND ".join(where(t, a, depth))
        keys = ", ".join(f"{a}.{_qi(k)}" for k in _order_key(t, allow[t]))
        sel = ", ".join(f"{a}.{_qi(c)}" for c in cols)
        return (f"SELECT {sel} FROM {_qt(t)} AS {a} WHERE {conds} "
                f"ORDER BY {keys} LIMIT {int(bounds[t])}")

    session = policy["source"]["session_settings"]
    preamble = [
        "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;",
        f"SET LOCAL default_transaction_read_only = {session['default_transaction_read_only']};",
        f"SET LOCAL statement_timeout = '{session['statement_timeout']}';",
        f"SET LOCAL idle_in_transaction_session_timeout = '{session['idle_in_transaction_session_timeout']}';",
    ]
    values = ", ".join(f"('{p}'::uuid)" for p in sorted(approval["property_ids"]))
    membership_sql = (
        "SELECT count(*) AS approved_properties_outside_org_scope FROM (VALUES " + values + ") AS v(\"id\") "
        "WHERE NOT EXISTS (SELECT 1 FROM \"public\".\"properties\" AS p WHERE p.\"id\" = v.\"id\" "
        f"AND p.\"org_id\" IN {orgs});")
    steps = []
    needs_salt = False
    for i, t in enumerate(order, 1):
        entry = allow[t]
        transforms = entry.get("transforms") or {}
        sst = entry.get("source_side_transforms") or {}
        exprs = []
        for c in entry["columns"]:
            if c in transforms:
                parsed = classify_transform(c, transforms[c])
                needs_salt = needs_salt or parsed["kind"] in SALTED_KINDS
                exprs.append(f"{transform_sql(c, parsed)} AS {_qi(c)}")
            elif c in sst:
                spec = sst[c]
                exprs.append(f"{json_reconstruction_sql(c, spec['allowed_keys'], int(spec['max_string_length']), 't')} "
                             f"AS {_qi(c)}")
            else:
                exprs.append(f't.{_qi(c)} AS {_qi(c)}')
        conds = where(t, "t", 0)
        keys = ", ".join(f"t.{_qi(k)}" for k in _order_key(t, entry))
        sql = ("SELECT\n  " + ",\n  ".join(exprs) + f"\nFROM {_qt(t)} AS t\nWHERE " +
               "\n  AND ".join(conds) + f"\nORDER BY {keys}\nLIMIT {int(bounds[t])};")
        steps.append({"order": i, "table": t, "tier": entry["tier"], "columns": list(entry["columns"]),
                      "limit": int(bounds[t]), "window_days": entry.get("window_days"),
                      "fk_parents": dict(FK_PARENTS[t]), "sql": sql})
    script = "\n".join(["\\set ON_ERROR_STOP on"] + preamble + [membership_sql] + [s["sql"] for s in steps] +
                       ["ROLLBACK;"])
    stub = None
    if "public.profiles" in approved:
        stub = {
            "target_only": True,
            "source_queries": [],
            "queries_auth_users_at_source": False,
            "derived_from": "public.profiles.id synthetic remap (md5 of 'p11-realdata-auth-user:' || id || :'salt')",
            "local_sql": ("INSERT INTO auth.users (id, aud, role, email, encrypted_password, created_at, updated_at) "
                          "VALUES ($1::uuid, 'authenticated', 'authenticated', "
                          "'user-' || left($1::text, 8) || '@local.invalid', '', now(), now()) "
                          "ON CONFLICT (id) DO NOTHING;"),
            "note": "Executed only against the isolated local target before loading public.profiles; "
                    "no real auth.users rows, emails or password hashes are ever read.",
        }
    return {
        "inert_draft": True, "dry_run": True, "connects": False,
        "approval_id": approval_summary["approval_id"],
        "authorization_status": approval_summary["status"],
        "policy_sha256": policy_sha256(policy_bytes),
        "psql_variables_required": ["salt"] if needs_salt else [],
        "salt_binding": (":'salt' psql variable, bound inside the session from a 0600 operator-held file or an "
                         "inherited stdin/file descriptor (e.g. a 0600 include file containing \\set salt ...); "
                         "NEVER passed on argv (psql -v salt=... is refused), never exported to child "
                         "processes, never stored or printed"),
        "session_preamble": preamble,
        "property_org_membership_check_sql": membership_sql,
        "property_org_membership_expected": 0,
        "table_order": order,
        "steps": steps,
        "script": script,
        "synthetic_auth_users_stub": stub,
        "pre_transfer_validation": "validate_extracted_dataset (whole run); on_violation abort_run_write_nothing",
    }


# --------------------------------------------------------------------------- rows

def _scan_text(value, path, errs):
    for rx in CREDENTIAL_RES:
        if rx.search(value):
            errs.append(f"{path}: value looks like a raw credential")
            break
    for dom in EMAIL_RE.findall(value) + QUOTED_EMAIL_RE.findall(value):
        if not dom.lower().endswith(".invalid"):
            errs.append(f"{path}: contains a non-.invalid email address")
            break


def _scan_strings(value, path, errs, depth=0):
    if depth > 20:
        errs.append(f"{path}: nesting too deep")
        return
    if isinstance(value, str):
        _scan_text(value, path, errs)
    elif isinstance(value, dict):
        for k, v in value.items():
            _scan_strings(k, f"{path}.<key>", errs, depth + 1)
            _scan_strings(v, f"{path}.<value>", errs, depth + 1)
    elif isinstance(value, (list, tuple)):
        for v in value:
            _scan_strings(v, f"{path}[]", errs, depth + 1)


def _has_control(s):
    """True if s contains any Unicode category C* code point: C0 controls, DEL, C1 controls (U+0080-U+009F),
    format/bidi controls (Cf, e.g. U+202E), surrogates (Cs), private-use (Co) or unassigned (Cn)."""
    return any(unicodedata.category(ch).startswith("C") for ch in s)


def _looks_serialized(s):
    st = s.strip()
    if len(st) >= 2 and ((st[0] == "{" and st[-1] == "}") or (st[0] == "[" and st[-1] == "]")):
        try:
            return isinstance(json.loads(st), (dict, list))
        except ValueError:
            return False
    return False


def _sensitive_text_errors(s, where, label, phone_scan, errs):
    """Serialized JSON, URLs with credentials / query strings and phone numbers (values never echoed)."""
    if _looks_serialized(s):
        errs.append(f"{where}: unexpected serialized JSON in a {label}")
    if URL_CREDENTIAL_RE.search(s) or URL_QUERY_RE.search(s):
        errs.append(f"{where}: URL with credentials or query string in a {label}")
    if phone_scan and PHONE_RE.search(s):
        errs.append(f"{where}: looks like a phone number in a non-synthetic {label}")
    # credentials / non-.invalid emails: _scan_strings(row) covers every string, including JSON values


def check_value_type(kind, v):
    """Strict type validators for the declared extract schema (v is never None here)."""
    if kind == "uuid":
        return isinstance(v, uuid.UUID) or _strict_uuid(v)
    if kind == "int":
        return _is_int(v) and -2**31 <= v < 2**31
    if kind == "bigint":
        return _is_int(v) and -2**63 <= v < 2**63
    if kind == "numeric":
        if _is_int(v):
            return True
        if isinstance(v, float):
            return math.isfinite(v)
        if isinstance(v, Decimal):
            return v.is_finite()
        return False
    if kind == "boolean":
        return v is True or v is False
    if kind == "date":
        if isinstance(v, datetime):
            return False
        if isinstance(v, date):
            return True
        if not isinstance(v, str) or not DATE_RE.fullmatch(v):
            return False
        try:
            date.fromisoformat(v)
            return True
        except ValueError:
            return False
    if kind == "time":
        if isinstance(v, dtime):
            return v.tzinfo is None
        return isinstance(v, str) and TIME_RE.fullmatch(v) is not None
    if kind == "timestamptz":
        if isinstance(v, datetime):
            return v.tzinfo is not None and v.utcoffset() is not None
        return isinstance(v, str) and TIMESTAMPTZ_RE.fullmatch(v) is not None and _parse_aware(v) is not None
    if kind == "text":
        return isinstance(v, str) and len(v) <= MAX_TEXT_LEN and not _has_control(v)
    if kind == "text_array":
        return isinstance(v, list) and len(v) <= MAX_ARRAY_LEN and \
            all(isinstance(x, str) and len(x) <= MAX_TEXT_LEN and not _has_control(x) for x in v)
    if kind == "jsonb_reconstructed":
        return isinstance(v, dict)
    return False


def _authorized_provider_id_set(authorized_provider_ids):
    if authorized_provider_ids is None:
        return frozenset()
    items = tuple(authorized_provider_ids) if isinstance(authorized_provider_ids, (set, frozenset, list, tuple)) \
        else None
    if items is None or not all(isinstance(x, str) and x for x in items):
        raise ValidationError("authorized_provider_ids must be a set/list/tuple of exact non-empty strings "
                              "(abort_run_write_nothing)")
    if not all(AUTHORIZED_PROVIDER_ID_RE.fullmatch(x) for x in items):
        # A dashed 3-3-4 Google Ads ID is licensed ONLY by the row's google_ads platform/channel_id binding;
        # anything that is not a bare 6-20 digit string can never be pre-authorized.
        raise ValidationError("authorized_provider_ids entries must be bare ASCII digit strings (6-20 digits); "
                              "dashed / formatted values are never pre-authorized (abort_run_write_nothing)")
    return frozenset(items)


def is_exempt_provider_id(table, column, value, row, authorized_provider_ids=frozenset()):
    """True only when `value` (in a PROVIDER_ID_COLUMNS column) is unambiguously a provider identifier."""
    if (table, column) not in PROVIDER_ID_COLUMNS or not isinstance(value, str):
        return False
    if PROVIDER_ID_RE.fullmatch(value):
        return True
    pcol = GOOGLE_ADS_PLATFORM_COLUMN.get(table)
    if pcol is not None and isinstance(row, dict) and row.get(pcol) == "google_ads" and \
            GOOGLE_ADS_DASHED_ID_RE.fullmatch(value):
        return True
    return bool(AUTHORIZED_PROVIDER_ID_RE.fullmatch(value)) and value in authorized_provider_ids


def validate_extracted_rows(table_spec, rows, policy, max_rows, authorized_provider_ids=None):
    """In-memory pre-transfer validation. Raises ValidationError (abort_run_write_nothing).

    authorized_provider_ids: optional collection of exact, pre-authorized bare provider IDs (e.g. a bare
    digit account ID) that may appear in PROVIDER_ID_COLUMNS; when absent, a bare digit string is
    phone-scanned like any other text."""
    policy, _ = _policy_and_bytes(policy)
    authorized = _authorized_provider_id_set(authorized_provider_ids)
    allow = allowlist_index(policy)
    if isinstance(table_spec, str):
        if table_spec not in allow:
            raise ValidationError(f"{table_spec}: not in allowlist (abort_run_write_nothing)")
        table_spec = allow[table_spec]
    t = table_spec.get("table")
    if t not in allow or allow[t] != table_spec:
        raise ValidationError(f"{t}: table spec does not match the policy allowlist (abort_run_write_nothing)")
    schema_errs = _schema_errors(t, table_spec) + mandatory_control_errors({t: table_spec}) + \
        pinned_reconstruction_key_errors({t: table_spec})
    if schema_errs:
        raise ValidationError(schema_errs + [f"{t}: on_violation abort_run_write_nothing"])
    declared = TABLE_COLUMN_SCHEMAS[t]
    session_rx = re.compile(policy["session_identifier_guard"]["pattern"])
    column_rx = re.compile(policy["column_regex_guard"]["pattern"])
    if not _is_int(max_rows) or not 1 <= max_rows <= table_spec["max_rows"]:
        raise ValidationError(f"{t}: max_rows must be an int within 1..{table_spec['max_rows']}")
    if not isinstance(rows, list):
        raise ValidationError(f"{t}: rows must be a list")
    errs = []
    if len(rows) > max_rows:
        errs.append(f"{t}: {len(rows)} rows exceeds row bound {max_rows}")
    cols = list(table_spec["columns"])
    colset = set(cols)
    transforms = table_spec.get("transforms") or {}
    sst = table_spec.get("source_side_transforms") or {}
    forced = set(table_spec.get("automation_flags_forced_off") or [])
    checkers = {c: value_validator(classify_transform(c, e)) for c, e in transforms.items()}
    for i, row in enumerate(rows):
        where = f"{t}[row {i}]"
        if not isinstance(row, dict):
            errs.append(f"{where}: row must be an object")
            continue
        if set(row) != colset:
            miss, extra = sorted(colset - set(row)), sorted(set(row) - colset)
            errs.append(f"{where}: column set mismatch (missing {miss}, extra {extra})")
            continue
        for c in cols:
            v = row[c]
            kind, nullable = declared[c]
            if c in forced and v is not False:
                errs.append(f"{where}.{c}: automation flag must be strictly False")
                continue
            if v is None:
                if not nullable:
                    errs.append(f"{where}.{c}: NULL in a non-nullable {kind} column")
                elif c in checkers and not checkers[c](v):
                    errs.append(f"{where}.{c}: value does not match the pseudonym/transform format")
                continue
            if not check_value_type(kind, v):
                errs.append(f"{where}.{c}: value is not a valid {kind}")
                continue
            if c in checkers:
                if not checkers[c](v):
                    errs.append(f"{where}.{c}: value does not match the pseudonym/transform format")
                continue
            if c in sst:
                spec = sst[c]
                allowed = set(spec["allowed_keys"]) & PINNED_SAFE_JSON_RECONSTRUCTION_KEYS
                for k, kv in v.items():
                    if not isinstance(k, str) or k not in allowed:
                        errs.append(f"{where}.{c}: key not in allowed_keys / PINNED_SAFE_JSON_RECONSTRUCTION_KEYS")
                    elif session_rx.search(k) or column_rx.search(k) or SECRET_COLUMN_RE.search(k):
                        errs.append(f"{where}.{c}: session/secret key refused")
                    if kv is not None and not isinstance(kv, str):
                        errs.append(f"{where}.{c}: value must be string or null")
                    elif isinstance(kv, str) and len(kv) > min(spec["max_string_length"], MAX_JSON_STRING_LEN_HARD):
                        errs.append(f"{where}.{c}: string exceeds max_string_length")
                    elif isinstance(kv, str) and _has_control(kv):
                        errs.append(f"{where}.{c}: control characters refused")
                    elif isinstance(kv, str):
                        _sensitive_text_errors(kv, f"{where}.{c}", "reconstructed JSON value", True, errs)
                continue
            # pass-through scalar text columns: serialized JSON, URLs with credentials/query, phones
            if kind in PHONE_SCAN_SKIP_TYPES:
                continue
            texts = v if isinstance(v, list) else [v] if isinstance(v, str) else []
            for s in texts:
                phone_scan = (t, c) not in PHONE_SCAN_EXEMPT and \
                    not is_exempt_provider_id(t, c, s, row, authorized)
                _sensitive_text_errors(s, f"{where}.{c}", "pass-through column", phone_scan, errs)
        for c in cols:
            _scan_strings(row[c], f"{where}.{c}", errs)
    if errs:
        raise ValidationError(errs + [f"{t}: on_violation abort_run_write_nothing"])
    return {"table": t, "rows": len(rows), "status": "valid"}


def _norm_id(v):
    return str(v).lower() if isinstance(v, (str, uuid.UUID)) else None


def validate_extracted_dataset_bytes(dataset_bytes, policy_bytes, approval_bytes, **kwargs):
    """Raw-bytes ingestion boundary: dataset, policy and approval MUST all be bytes/bytearray and are ALWAYS
    decoded with loads_strict (duplicate JSON keys / NaN / Infinity refused in every one of them)."""
    for what, v in (("dataset_bytes", dataset_bytes), ("policy_bytes", policy_bytes),
                    ("approval_bytes", approval_bytes)):
        if not isinstance(v, (bytes, bytearray)):
            raise ValidationError([f"{what} must be raw bytes (pre-decoded objects are refused)",
                                   "on_violation abort_run_write_nothing"])
    kwargs.pop("allow_predecoded_dict", None)
    return validate_extracted_dataset(bytes(dataset_bytes), policy_bytes, bytes(approval_bytes), **kwargs)


def validate_extracted_dataset(dataset, policy_bytes, approval, *, now=None, hmac_key=None,
                               require_signature_verification=False, migrations_dir=None, allowed_approvers=None,
                               approver_keys=None, allow_predecoded_dict=False, authorized_provider_ids=None):
    """Whole-run pre-transfer validation over {table: rows}. Any violation aborts the run with nothing
    written (ValidationError ... abort_run_write_nothing).

    `dataset` / `approval` should be raw JSON bytes (decoded here with loads_strict). A pre-decoded dict is
    refused unless allow_predecoded_dict=True is passed explicitly (it cannot prove duplicate keys were
    rejected) -- for `dataset` AND for `approval`; the result records strict_json_decoded."""
    strict = True
    try:
        if allow_predecoded_dict is not True and not (isinstance(dataset, (bytes, bytearray)) and
                                                      isinstance(approval, (bytes, bytearray))):
            raise ValidationError("dataset and approval must both be raw JSON bytes (a pre-decoded dict in "
                                  "either requires allow_predecoded_dict=True)")
        if isinstance(dataset, (bytes, bytearray)):
            dataset = loads_strict(bytes(dataset), "dataset")
        elif isinstance(dataset, dict) and allow_predecoded_dict is True:
            strict = False
        else:
            raise ValidationError("dataset must be raw JSON bytes (pre-decoded dict requires "
                                  "allow_predecoded_dict=True)")
        if isinstance(approval, (bytes, bytearray)):
            approval = loads_strict(bytes(approval), "approval_record")
        elif isinstance(approval, dict) and allow_predecoded_dict is True:
            strict = False
        else:
            raise ValidationError("approval must be raw JSON bytes (pre-decoded dict requires "
                                  "allow_predecoded_dict=True)")
    except ValidationError as exc:
        raise ValidationError(exc.errors + ["on_violation abort_run_write_nothing"]) from None
    vp = _verified_policy(None, policy_bytes)
    policy, policy_bytes = vp.policy, vp.policy_bytes
    validate_policy(vp, migrations_dir=migrations_dir)
    allow = allowlist_index(policy)
    summary = validate_approval_record(approval, vp, None, now=now, hmac_key=hmac_key,
                                       require_signature_verification=require_signature_verification,
                                       allowed_approvers=allowed_approvers, approver_keys=approver_keys)
    approved = set(approval["tables"])
    errs = fk_closure_errors(allow, approved)
    if not isinstance(dataset, dict):
        raise ValidationError(["dataset must be an object {table: rows}", "on_violation abort_run_write_nothing"])
    if set(dataset) != approved:
        errs.append(f"dataset tables must exactly equal approval.tables (missing "
                    f"{sorted(approved - set(dataset))}, extra {sorted(set(dataset) - approved)})")
    if errs:
        raise ValidationError(errs + ["on_violation abort_run_write_nothing"])
    order = [t for t in TABLE_ORDER if t in approved]
    for t in order:
        try:
            validate_extracted_rows(t, dataset[t], policy, approval["row_bounds"][t],
                                    authorized_provider_ids=authorized_provider_ids)
        except ValidationError as exc:
            errs.extend(exc.errors)
    if errs:
        raise ValidationError(errs + ["on_violation abort_run_write_nothing"])
    org_scope = {x.lower() for x in approval["org_ids"]}
    prop_scope = {x.lower() for x in approval["property_ids"]}
    by_id = {}
    for t in order:
        if "id" in allow[t]["columns"]:
            by_id[t] = {}
            for i, row in enumerate(dataset[t]):
                rid = _norm_id(row["id"])
                if rid in by_id[t]:
                    errs.append(f"{t}[row {i}]: duplicate id")
                by_id[t][rid] = row
    for i, row in enumerate(dataset.get("public.organizations", [])):
        if _norm_id(row["id"]) not in org_scope:
            errs.append(f"public.organizations[row {i}]: id outside approval org_ids")
    for i, row in enumerate(dataset.get("public.properties", [])):
        if _norm_id(row["id"]) not in prop_scope:
            errs.append(f"public.properties[row {i}]: id outside approval property_ids")
        if _norm_id(row["org_id"]) not in org_scope or _norm_id(row["org_id"]) not in by_id.get("public.organizations", {}):
            errs.append(f"public.properties[row {i}]: org_id outside the extracted/approved organizations")
    for t in order:
        for i, row in enumerate(dataset[t]):
            where = f"{t}[row {i}]"
            for fk, parent in sorted(FK_PARENTS[t].items()):
                ref = _norm_id(row.get(fk))
                prow = by_id.get(parent, {}).get(ref)
                if prow is None:
                    errs.append(f"{where}.{fk}: FK does not reference an extracted {parent} row")
                    continue
                for oc in PARENT_OWNERSHIP.get(parent, ()):
                    if oc in FK_PARENTS[t] and oc != fk and _norm_id(row.get(oc)) != _norm_id(prow.get(oc)):
                        errs.append(f"{where}.{fk}: correlated ownership mismatch on {oc} with {parent}")
            if t == "public.properties" or "org_id" in FK_PARENTS[t]:
                if _norm_id(row.get("org_id")) not in org_scope:
                    errs.append(f"{where}.org_id: outside approval org_ids")
            if "property_id" in FK_PARENTS[t] and _norm_id(row.get("property_id")) not in prop_scope:
                errs.append(f"{where}.property_id: outside approval property_ids")
            for st, sc in STRICT_NULL_COLUMNS:
                if st == t and row.get(sc) is not None:
                    errs.append(f"{where}.{sc}: external FK must be NULL")
    if errs:
        raise ValidationError(errs + ["on_violation abort_run_write_nothing"])
    return {"status": "valid", "tables": order, "rows": {t: len(dataset[t]) for t in order},
            "authorization_status": summary["status"], "strict_json_decoded": strict}


# --------------------------------------------------------------------------- DSN

LIBPQ_OVERRIDE_ENV = ("PGHOST", "PGHOSTADDR", "PGPORT", "PGDATABASE", "PGSERVICE", "PGSERVICEFILE", "PGPASSFILE",
                      "PGOPTIONS", "PGSSLMODE", "PGSSLROOTCERT", "PGSSLCERT", "PGSSLKEY", "PGCHANNELBINDING",
                      "PGUSER", "PGPASSWORD", "PGREQUIRESSL")
DSN_PARAM_VALIDATORS = {
    "sslmode": lambda v: v in ("disable", "prefer", "allow"),
    "connect_timeout": lambda v: v.isascii() and v.isdigit() and len(v) <= 4,
    "application_name": lambda v: re.fullmatch(r"[A-Za-z0-9_.\-]{1,63}", v) is not None,
}
CONNINFO_KEYS = frozenset({"host", "port", "dbname", "user", "password"}) | frozenset(DSN_PARAM_VALIDATORS)


def assert_no_libpq_env_overrides(environ=None):
    """PGHOSTADDR etc. would silently redirect or reconfigure a connection; refuse when PRESENT (even
    empty). Names only are reported."""
    environ = os.environ if environ is None else environ
    present = [k for k in LIBPQ_OVERRIDE_ENV if k in environ]
    if present:
        raise ValidationError(f"libpq environment overrides present: {', '.join(present)}")


def _parse_conninfo(s):
    pairs, i, n = [], 0, len(s)
    while i < n:
        while i < n and s[i] in " \t":
            i += 1
        if i >= n:
            break
        m = re.match(r"([A-Za-z_][A-Za-z0-9_]*)[ \t]*=[ \t]*", s[i:])
        if not m:
            raise ValidationError("target DSN is not a valid key=value conninfo")
        key = m.group(1)
        i += m.end()
        if i < n and s[i] == "'":
            i += 1
            buf = []
            while i < n and s[i] != "'":
                if s[i] == "\\" and i + 1 < n:
                    i += 1
                buf.append(s[i])
                i += 1
            if i >= n:
                raise ValidationError("target DSN has an unterminated quoted value")
            i += 1
            val = "".join(buf)
        else:
            j = i
            while j < n and s[j] not in " \t":
                if s[j] == "\\":
                    raise ValidationError("backslash outside a single-quoted conninfo value refused")
                j += 1
            val = s[i:j]
            i = j
        pairs.append((key, val))
    return pairs


def assert_isolated_local_target_dsn(dsn, policy, check_env=True, environ=None):
    """Raise ValidationError unless dsn targets the isolated loopback DB. Never echoes the DSN.

    Returns canonical reconstructed components (credentials never included)."""
    policy, _ = _policy_and_bytes(policy)
    if check_env:
        assert_no_libpq_env_overrides(environ)
    tgt = policy.get("isolated_local_target") or {}
    port = (tgt.get("port_overrides") or {}).get("db.port")
    if not _is_int(port):
        raise ValidationError("policy isolated_local_target.port_overrides.db.port missing")
    db_pattern = ((policy.get("approval_record_schema") or {}).get("properties") or {}) \
        .get("target_db_name", {}).get("pattern", "^postgres$")
    if not isinstance(dsn, str) or not dsn.strip():
        raise ValidationError("target DSN missing")
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in dsn):
        raise ValidationError("control characters in target DSN refused")
    if "%" in dsn:
        # Unconditional: percent-decoding in ANY component (query values such as application_name=%61 or
        # sslmode=%64isable, netloc, path, conninfo values) could smuggle a value past the validators.
        raise ValidationError("percent-encoding anywhere in the target DSN refused")
    dsn = dsn.strip(" ")
    if re.match(r"^[A-Za-z][A-Za-z0-9+.\-]*://", dsn):
        if "\\" in dsn:
            raise ValidationError("backslash in target DSN URI refused")
        parts = urlsplit(dsn)
        if parts.scheme not in ("postgresql", "postgres"):
            raise ValidationError("target DSN scheme must be postgresql:// or postgres://")
        if parts.fragment or "#" in dsn:
            raise ValidationError("target DSN fragment refused")
        if "%" in parts.netloc or "%" in parts.path:
            raise ValidationError("percent-encoding in target DSN netloc/path refused (unix socket / smuggling)")
        hostport = parts.netloc.rsplit("@", 1)[-1]
        if "," in hostport:
            raise ValidationError("multi-host target DSN refused")
        qs = parse_qsl(parts.query, keep_blank_values=True, strict_parsing=bool(parts.query))
        keys = [k.lower() for k, _ in qs]
        if len(set(keys)) != len(keys):
            raise ValidationError("duplicate target DSN query parameters refused")
        bad = sorted(set(keys) - set(DSN_PARAM_VALIDATORS))
        if bad:
            raise ValidationError(f"target DSN query overrides refused: {', '.join(bad)}")
        for k, v in qs:
            if not DSN_PARAM_VALIDATORS[k.lower()](v):
                raise ValidationError(f"target DSN query parameter {k.lower()} has a refused value")
        if hostport.startswith("["):
            raise ValidationError("target host must be 127.0.0.1 or localhost")
        if not hostport:
            raise ValidationError("target DSN host missing (unix socket / default host refused)")
        host, sep, port_s = hostport.rpartition(":")
        if not sep:
            raise ValidationError("target DSN port missing")
        if not host:
            raise ValidationError("target DSN host missing (unix socket / default host refused)")
        if host.startswith("/"):
            raise ValidationError("unix socket target refused")
        if not (port_s.isascii() and port_s.isdigit()):
            raise ValidationError("target DSN port invalid")
        p = int(port_s)
        if not parts.path.startswith("/") or len(parts.path) < 2:
            raise ValidationError("target DSN database missing")
        db = parts.path[1:]
        if "/" in db:
            raise ValidationError("target DSN path refused")
        host = host.lower()
    else:
        pairs = _parse_conninfo(dsn)
        keys = [k.lower() for k, _ in pairs]
        if len(set(keys)) != len(keys):
            raise ValidationError("duplicate target DSN keys refused")
        kv = {k.lower(): v for k, v in pairs}
        bad = sorted(set(kv) - CONNINFO_KEYS)
        if bad:
            raise ValidationError(f"target DSN key {', '.join(bad)} refused")
        for k in DSN_PARAM_VALIDATORS:
            if k in kv and not DSN_PARAM_VALIDATORS[k](kv[k]):
                raise ValidationError(f"target DSN key {k} has a refused value")
        for k in ("host", "port", "dbname"):
            if not kv.get(k):
                raise ValidationError(f"target DSN {k} missing")
        host, db = kv["host"], kv["dbname"]
        if "," in host or "," in kv["port"]:
            raise ValidationError("multi-host target DSN refused")
        if host.startswith("/") or host.startswith("@"):
            raise ValidationError("unix socket target refused")
        if not (kv["port"].isascii() and kv["port"].isdigit()):
            raise ValidationError("target DSN port invalid")
        p = int(kv["port"])
    if host not in ALLOWED_TARGET_HOSTS:
        raise ValidationError("target host must be 127.0.0.1 or localhost")
    if p != port:
        raise ValidationError(f"target port must be the isolated db port {port}")
    if db != EXPECTED_TARGET_DB or not re.match(db_pattern, db):
        raise ValidationError("target database must be postgres")
    return {"host": host, "port": p, "dbname": db, "canonical_uri": f"postgresql://{host}:{p}/{db}"}


# --------------------------------------------------------------------------- CLI

def _emit(obj):
    print(json.dumps(obj, indent=2, sort_keys=True))


def _read_json(path, what):
    return loads_strict(Path(path).read_bytes(), what)


def _hmac_key_from_env(name):
    """Names only. FAILS CLOSED when a name is given but the variable is unset or empty."""
    if name is None:
        return None
    if not isinstance(name, str) or not ENV_NAME_RE.fullmatch(name):
        raise ValidationError("--hmac-key-env must be an environment variable NAME")
    val = os.environ.get(name)
    if not val:
        raise ValidationError(f"--hmac-key-env {name} is unset or empty; refusing to continue unverified")
    return val.encode("utf-8")


def _allowed_approvers_arg(values):
    if not values:
        return None
    out = [v.strip() for item in values for v in item.split(",")]
    if any(not v for v in out):
        raise ValidationError("--allowed-approvers entries must be non-empty exact identities")
    return out


def _cmd_validate_policy(a):
    policy, _ = load_policy_file(a.policy)
    return validate_policy(policy, migrations_dir=a.migrations_dir)


def approval_template(policy, policy_bytes):
    return {
        "approval_id": "<PLACEHOLDER_APPROVAL_UUID>",
        "approver_id": "<PLACEHOLDER_HUMAN_OWNER_ID>",
        "approved_at": "<PLACEHOLDER_ISO8601_WITH_TZ>",
        "expires_at": "<PLACEHOLDER_ISO8601_WITH_TZ_MAX_7_DAYS>",
        "purpose": "<PLACEHOLDER_PURPOSE>",
        "policy_sha256": policy_sha256(policy_bytes),
        "org_ids": ["<PLACEHOLDER_ORG_UUID>"],
        "property_ids": ["<PLACEHOLDER_PROPERTY_UUID>"],
        "tables": [],
        "tiers": [],
        "row_bounds": {},
        "target_db_name": EXPECTED_TARGET_DB,
        "source_project_ref": (policy.get("source") or {}).get("supabase_project_ref"),
        "target_project_id": (policy.get("isolated_local_target") or {}).get("supabase_project_id"),
        "max_ttl_days": MAX_TTL_DAYS_HARD,
        "salt_reference": "<PLACEHOLDER_SALT_REFERENCE>",
        "signature": {"method": SIGNATURE_METHOD, "value": "<PLACEHOLDER_SIGNATURE>"},
    }


def _cmd_init_template(a):
    policy, data = load_policy_file(a.policy)
    out = Path(a.out)
    if os.path.lexists(out):
        raise ValidationError("--out already exists; refusing to overwrite")
    body = json.dumps(approval_template(policy, data), indent=2, sort_keys=True) + "\n"
    fd = os.open(out, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(body)
    return {"status": "template_written", "out": str(out), "note": "fill every <PLACEHOLDER; it will not validate until then"}


def _cmd_validate_approval(a):
    _, data = load_policy_file(a.policy)
    rec = _read_json(a.approval, "approval")
    return validate_approval_record(rec, None, data, hmac_key=_hmac_key_from_env(a.hmac_key_env),
                                    require_signature_verification=a.require_signature,
                                    allowed_approvers=_allowed_approvers_arg(a.allowed_approvers))


def _cmd_plan(a):
    _, data = load_policy_file(a.policy)
    rec = _read_json(a.approval, "approval")
    return compile_extract_plan(data, rec, hmac_key=_hmac_key_from_env(a.hmac_key_env),
                                require_signature_verification=a.require_signature,
                                migrations_dir=a.migrations_dir,
                                allowed_approvers=_allowed_approvers_arg(a.allowed_approvers))


def _cmd_execute(argv, environ=None):
    """Strictly fail-closed. Accepts env var NAMES only; never reads or echoes values."""
    p = argparse.ArgumentParser(prog="realdata_extract.py execute", add_help=False)
    p.add_argument("--policy")
    p.add_argument("--approval")
    for name in ("--source-dsn-env", "--target-dsn-env", "--salt-env", "--hmac-key-env"):
        p.add_argument(name)
    a, unknown = p.parse_known_args(argv)
    report = {"inert_draft": True, "command": "execute", "status": "blocked", "exit_code": EXIT_BLOCKED}
    if unknown:
        report["error"] = "unsupported arguments refused (inline secrets are never accepted; pass env var NAMES)"
        _emit(report)
        return EXIT_BLOCKED
    for name in (a.source_dsn_env, a.target_dsn_env, a.salt_env, a.hmac_key_env):
        if name is not None and not ENV_NAME_RE.fullmatch(name):
            report["error"] = "secret references must be environment variable NAMES"
            _emit(report)
            return EXIT_BLOCKED
    reasons = []
    try:
        assert_no_libpq_env_overrides(environ)
    except ValidationError as exc:
        reasons.extend(exc.errors)
    try:
        policy, _ = load_policy_file(a.policy) if a.policy else ({}, b"")
        if policy.get("inert_draft_only") is not False:
            reasons.append("policy inert_draft_only is true (or unreadable)")
        if policy.get("execution_enabled") is not True:
            reasons.append("policy execution_enabled is false (or unreadable)")
    except (OSError, ValueError, ValidationError):
        reasons.append("policy unreadable")
    reasons.append("live execution is not implemented in this draft; requires separate review and an "
                   "owner-approved approval_record for specific community IDs")
    report["reasons"] = reasons
    _emit(report)
    return EXIT_BLOCKED


def build_parser():
    p = argparse.ArgumentParser(description="OneClick real-data allowlist extractor (inert draft)")
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("validate-policy")
    s.add_argument("--policy", required=True)
    s.add_argument("--migrations-dir")
    s.set_defaults(fn=_cmd_validate_policy)
    s = sub.add_parser("init-approval-template")
    s.add_argument("--policy", required=True)
    s.add_argument("--out", required=True)
    s.set_defaults(fn=_cmd_init_template)
    for name, fn in (("validate-approval", _cmd_validate_approval), ("plan", _cmd_plan)):
        s = sub.add_parser(name)
        s.add_argument("--policy", required=True)
        s.add_argument("--approval", required=True)
        if name == "plan":
            s.add_argument("--migrations-dir")
        s.add_argument("--require-signature", action="store_true")
        s.add_argument("--hmac-key-env")
        s.add_argument("--allowed-approvers", action="append",
                       help="exact human approver identity (comma-separated or repeated)")
        s.set_defaults(fn=fn)
    sub.add_parser("execute", add_help=False)
    return p


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    if argv and argv[0] == "execute":
        return _cmd_execute(argv[1:])
    try:
        args = build_parser().parse_args(argv)
    except SystemExit as exc:
        return EXIT_INVALID if exc.code else EXIT_OK
    try:
        out = args.fn(args)
    except ValidationError as exc:
        _emit({"inert_draft": True, "command": args.cmd, "status": "invalid", "exit_code": EXIT_INVALID,
               "errors": exc.errors})
        return EXIT_INVALID
    except (OSError, ValueError) as exc:
        _emit({"inert_draft": True, "command": args.cmd, "status": "invalid_input", "exit_code": EXIT_INVALID,
               "error": type(exc).__name__})
        return EXIT_INVALID
    out = dict(out)
    out.update({"inert_draft": True, "command": args.cmd, "exit_code": EXIT_OK})
    _emit(out)
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main())
