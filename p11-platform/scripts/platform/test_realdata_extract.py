#!/usr/bin/env python3
"""Hermetic unittest suite for realdata_extract.py (stdlib only).

Everything runs in memory except tests marked @needs_write, which use
tempfile.TemporaryDirectory and are SKIPPED when ONECLICK_DRAFT_NO_WRITE=1:

    ONECLICK_DRAFT_NO_WRITE=1 python3 -B -m unittest discover -s p11-platform/scripts/platform -p 'test_realdata_*.py' -v

The live checks only READ docs/release-pipeline/real_data_extract_policy.json
and p11-platform/supabase/migrations/. Nothing here connects to a database,
starts Docker, or touches the network (NetworkAndSubprocessGuardTests proves
it by making every socket / subprocess entry point raise).
"""
import contextlib
import copy
from datetime import datetime, timedelta, timezone
from decimal import Decimal
import io
import json
import os
import socket
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import realdata_extract as rx  # noqa: E402

REPO = Path(__file__).resolve().parents[3]
POLICY_PATH = REPO / "docs/release-pipeline/real_data_extract_policy.json"
MIGRATIONS = REPO / "p11-platform/supabase/migrations"
POLICY_BYTES = POLICY_PATH.read_bytes()
POLICY = json.loads(POLICY_BYTES)
NO_WRITE = os.environ.get("ONECLICK_DRAFT_NO_WRITE") == "1"
NEEDS_WRITE_TESTS = []


def needs_write(fn):
    NEEDS_WRITE_TESTS.append(fn.__qualname__)
    return unittest.skipIf(NO_WRITE, "needs-write: skipped under ONECLICK_DRAFT_NO_WRITE=1")(fn)


def tearDownModule():
    if NO_WRITE:
        print(f"\n[test_realdata_extract] ONECLICK_DRAFT_NO_WRITE=1: skipped {len(NEEDS_WRITE_TESTS)} "
              f"needs-write tests: {', '.join(NEEDS_WRITE_TESTS)}", file=sys.stderr)


NOW = datetime(2026, 12, 29, 12, 0, tzinfo=timezone.utc)
KEY = b"unit-test-hmac-key-not-a-secret"
ORG = "11111111-1111-4111-8111-111111111111"
PROP = "22222222-2222-4222-8222-222222222222"
PROP2 = "22222222-2222-4222-8222-222222222223"
APPROVAL_ID = "33333333-3333-4333-8333-333333333333"
LEAD = "44444444-4444-4444-8444-444444444444"
TABLES = ["public.organizations", "public.properties", "public.profiles", "public.community_brain_settings",
          "public.fact_marketing_performance", "private.ga4_daily_traffic", "public.competitors",
          "public.competitor_units", "public.competitor_price_history", "public.leads", "public.tours",
          "public.tour_bookings", "public.lead_scores", "public.delivery_outcomes"]
TS = "2026-12-01T00:00:00Z"
UNSET_ENV = "REALDATA_DEFINITELY_UNSET_HMAC_KEY_FOR_TESTS"


def policy():
    return copy.deepcopy(POLICY)


def entry(p, table):
    return next(e for e in p["allowlist"] if e["table"] == table)


def approval(tables=None, sign=True, key=KEY, **over):
    tables = list(TABLES if tables is None else tables)
    allow = rx.allowlist_index(POLICY)
    rec = {
        "approval_id": APPROVAL_ID,
        "approver_id": "Jordan Owner",
        "approved_at": "2026-12-29T02:00:00-08:00",
        "expires_at": "2027-01-02T02:00:00-08:00",
        "purpose": "Local rehearsal of the leasing funnel for one approved community.",
        "policy_sha256": rx.policy_sha256(POLICY_BYTES),
        "org_ids": [ORG],
        "property_ids": [PROP],
        "tables": tables,
        "tiers": sorted({allow.get(t, {"tier": 1})["tier"] for t in tables}),
        "row_bounds": {t: min(25, allow.get(t, {"max_rows": 25})["max_rows"]) for t in tables},
        "target_db_name": "postgres",
        "source_project_ref": "lmjmutuggvzuadwreqxx",
        "target_project_id": "p11-realdata-isolated",
        "max_ttl_days": 7,
        "salt_reference": "keychain:p11-realdata-salt-run-1",
        "signature": {"method": "hmac-sha256", "value": "0" * 64},
    }
    rec.update(over)
    if sign:
        rec["signature"] = {"method": "hmac-sha256", "value": rx.sign_approval(rec, key)}
    return rec


def run_cli(argv):
    out = io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
        code = rx.main(argv)
    return code, out.getvalue()


class _MemSql:
    """A read-only in-memory stand-in for one committed migration file (no disk writes)."""

    def __init__(self, name, text):
        self.name, self._text = name, text

    def __lt__(self, other):
        return self.name < other.name

    def is_symlink(self):
        return False

    def is_file(self):
        return True

    def read_text(self, **_):
        return self._text


class _MemMigrations:
    """In-memory migrations dir: {file name: sql}. Optionally prefixed by the live committed migrations
    (read-only), so validate_policy runs end to end under ONECLICK_DRAFT_NO_WRITE=1."""

    def __init__(self, files, include_live=False):
        self.files = {}
        if include_live:
            for path in sorted(MIGRATIONS.glob("*.sql")):
                if path.name != "seed.sql" and not path.is_symlink() and path.is_file():
                    self.files[path.name] = path.read_text(encoding="utf-8", errors="replace")
        self.files.update(files)

    def is_dir(self):
        return True

    def glob(self, pattern):
        assert pattern == "*.sql"
        return [_MemSql(n, t) for n, t in self.files.items() if n.endswith(".sql")]


@contextlib.contextmanager
def in_memory_migrations(files, include_live=False):
    mem = _MemMigrations(files, include_live)
    with mock.patch.object(rx, "Path", lambda p: p):
        yield mem


def parse_sql_in_memory(sql, name="20260101000000_x.sql"):
    with in_memory_migrations({name: sql}) as mem:
        return rx.parse_migration_schema(mem)


class LivePolicyReadOnly(unittest.TestCase):
    def test_committed_policy_is_inert_and_valid(self):
        self.assertIs(POLICY["inert_draft_only"], True)
        self.assertIs(POLICY["execution_enabled"], False)
        out = rx.validate_policy(POLICY)
        self.assertEqual(out["status"], "valid")
        self.assertEqual(out["schema_inventory_source"], "committed_migrations_static_parse")
        self.assertIs(out["live_catalog_snapshot_required_before_execution"], True)

    def test_policy_edits_present(self):
        self.assertEqual(entry(POLICY, "public.competitor_price_history")["transforms"], {"capture_id": "NULL"})
        self.assertEqual(entry(POLICY, "public.tours")["transforms"], {"slot_id": "NULL"})
        self.assertEqual(entry(POLICY, "public.tour_bookings")["transforms"], {"slot_id": "NULL"})
        self.assertEqual(len(POLICY["denylist"]["tables"]), 45)
        for t in ("public.crm_handoffs", "public.crm_mapping_reviews", "public.crm_qualifications",
                  "public.crm_setup_operations", "public.crm_validation_receipts", "public.email_token_refreshes",
                  "public.siteforge_component_versions", "public.siteforge_runtime_packages"):
            self.assertIn(t, POLICY["denylist"]["tables"])
        self.assertNotIn("||:salt)", POLICY_BYTES.decode())

    @unittest.skipUnless(MIGRATIONS.is_dir(), "migrations not present")
    def test_committed_policy_against_committed_migrations(self):
        out = rx.validate_policy(POLICY, migrations_dir=MIGRATIONS)
        m = out["migrations"]
        self.assertIn("public.property_websites", m["secret_bearing_tables"])
        self.assertIn("public.property_websites", m["secret_bearing_denylisted"])
        # every secret-bearing table the scan finds is denylisted or excluded_pending_approval
        pending = {e["table"] for e in POLICY["excluded_pending_approval"]}
        self.assertEqual(set(m["secret_bearing_tables"]) - set(m["secret_bearing_denylisted"]) - pending, set())
        self.assertEqual(m["unresolved_ddl_allowlisted_hits"], [])
        self.assertEqual(sorted(m["external_fks_projected_null"]), [
            "public.competitor_price_history.capture_id->public.market_source_captures",
            "public.tour_bookings.slot_id->public.tour_slots", "public.tours.slot_id->public.tour_slots"])

    @unittest.skipUnless(MIGRATIONS.is_dir(), "migrations not present")
    def test_cli_validate_policy_live(self):
        code, out = run_cli(["validate-policy", "--policy", str(POLICY_PATH), "--migrations-dir", str(MIGRATIONS)])
        self.assertEqual(code, 0, out)
        self.assertEqual(json.loads(out)["status"], "valid")


class PolicyMutations(unittest.TestCase):
    def bad(self, fn, needle, migrations=False):
        p = policy()
        fn(p)
        with self.assertRaises(rx.ValidationError) as cm:
            rx.validate_policy(p, migrations_dir=MIGRATIONS if migrations else None)
        self.assertIn(needle, str(cm.exception))

    def test_coalesce_rejected(self):
        self.bad(lambda p: entry(p, "public.leads")["transforms"].update(email="coalesce(email, chr(32))"),
                 "coalesce")

    def test_raw_concat_rejected(self):
        self.bad(lambda p: entry(p, "public.leads")["transforms"].update(email="'x-'||email"), "concatenation")

    def test_identity_rejected(self):
        self.bad(lambda p: entry(p, "public.leads")["transforms"].update(email="email"), "identity")
        self.bad(lambda p: entry(p, "public.leads")["transforms"].update(email='"email"::text'), "identity")

    def test_unknown_template_rejected(self):
        self.bad(lambda p: entry(p, "public.leads")["transforms"].update(email="lower(email)"), "approved")

    def test_placeholder_transform_rejected(self):
        self.bad(lambda p: entry(p, "public.leads")["transforms"].update(email="'<PLACEHOLDER_X>'"), "PLACEHOLDER")

    def test_unguarded_json_extraction_rejected(self):
        def f(p):
            sst = entry(p, "public.leads")["source_side_transforms"]["attribution"]
            sst["sql"] = "jsonb_build_object('campaign', attribution->>'campaign')"
        self.bad(f, "unguarded")

    def test_long_reconstruction_rejected(self):
        def f(p):
            sst = entry(p, "public.tours")["source_side_transforms"]["attribution"]
            sst["sql"] = sst["sql"].replace("200", "500")
        self.bad(f, "max_string_length")

    def test_session_id_column_rejected(self):
        self.bad(lambda p: entry(p, "public.leads")["columns"].append("session_id"), "session_identifier_guard")
        self.bad(lambda p: entry(p, "public.leads")["columns"].append("ga_session_id"), "session_identifier_guard")

    def test_session_json_key_rejected(self):
        for key in ("gaSessionId", "widgetSessionId", "session_id"):
            def f(p, key=key):
                sst = entry(p, "public.leads")["source_side_transforms"]["attribution"]
                sst["allowed_keys"].append(key)
                sst["key_types"][key] = "string|null"
                sst["sql"] = rx.json_reconstruction_sql("attribution", sst["allowed_keys"], 200)
                p["safe_json_reconstruction_keys"].append(key)
            self.bad(f, "session_identifier_guard")

    def test_gclid_json_key_rejected(self):
        def f(p):
            sst = entry(p, "public.leads")["source_side_transforms"]["attribution"]
            sst["allowed_keys"].append("gclid")
            sst["key_types"]["gclid"] = "string|null"
            sst["sql"] = rx.json_reconstruction_sql("attribution", sst["allowed_keys"], 200)
        self.bad(f, "safe_json_reconstruction_keys")

    def test_weakened_session_guard_rejected(self):
        def f(p):
            p["session_identifier_guard"]["pattern"] = "(?i)session_id"
            p["session_identifier_guard"]["must_match"] = ["session_id"]
        self.bad(f, "gaSessionId")

    def test_aggregate_sessions_allowed(self):
        self.assertIn("sessions", entry(POLICY, "private.ga4_daily_traffic")["columns"])
        rx.validate_policy(policy())

    def test_property_websites_reallowlisted_rejected(self):
        def f(p):
            p["allowlist"].append({"table": "public.property_websites", "tier": 1, "max_rows": 10,
                                   "columns": ["id", "property_id"], "transforms": {}})
        self.bad(f, "overlap between allowlist and denylist")

    @unittest.skipUnless(MIGRATIONS.is_dir(), "migrations not present")
    def test_secret_bearing_table_blocked_at_table_level(self):
        def f(p):
            p["denylist"]["tables"].remove("public.property_websites")
            p["allowlist"].append({"table": "public.property_websites", "tier": 1, "max_rows": 10,
                                   "columns": ["id", "property_id"], "transforms": {}})
        self.bad(f, "secret-bearing table", migrations=True)

    @unittest.skipUnless(MIGRATIONS.is_dir(), "migrations not present")
    def test_unknown_column_rejected_by_migration_scan(self):
        self.bad(lambda p: entry(p, "public.properties")["columns"].append("not_a_real_column"),
                 "absent from committed migrations", migrations=True)

    def test_wildcard_rejected(self):
        self.bad(lambda p: entry(p, "public.organizations")["columns"].append("*"), "wildcard")

    def test_allow_deny_overlap_rejected(self):
        self.bad(lambda p: p["denylist"]["tables"].append("public.leads"), "overlap")

    def test_allow_pending_overlap_rejected(self):
        self.bad(lambda p: p["excluded_pending_approval"].append({"table": "public.tours"}), "overlap")

    def test_denylisted_schema_rejected(self):
        def f(p):
            p["allowlist"].append({"table": "auth.identities", "tier": 1, "max_rows": 1,
                                   "columns": ["id"], "transforms": {}})
        self.bad(f, "schema is denylisted")

    def test_automation_flag_not_false_rejected(self):
        self.bad(lambda p: entry(p, "public.workflow_definitions")["transforms"].update(is_active="NULL"),
                 "strictly to false")
        self.bad(lambda p: entry(p, "public.competitors")["transforms"].pop("is_active"), "strictly to false")

    def test_duplicate_columns_rejected(self):
        self.bad(lambda p: entry(p, "public.organizations")["columns"].append("name"), "duplicate columns")

    def test_duplicate_tables_rejected(self):
        self.bad(lambda p: p["allowlist"].append(copy.deepcopy(entry(p, "public.organizations"))),
                 "duplicate table entries")

    def test_guarded_column_without_transform_rejected(self):
        self.bad(lambda p: entry(p, "public.leads")["transforms"].pop("phone"), "column_regex_guard")
        self.bad(lambda p: entry(p, "public.organizations")["columns"].append("settings"), "column_regex_guard")

    def test_transfer_model_and_one_way_rules(self):
        self.bad(lambda p: p.update(transfer_model="pg_dump"), "transfer_model")
        self.bad(lambda p: p.update(raw_dump_post_restore_scrubbing_prohibited=False), "raw_dump")
        self.bad(lambda p: p["one_way_rules"].update(select_star_prohibited=False), "one_way_rules")
        self.bad(lambda p: p["output_schema_validation"].update(on_violation="warn"), "output_schema_validation")

    def test_salted_transform_requires_tier_2(self):
        self.bad(lambda p: entry(p, "public.leads").update(tier=1), "tier 2")

    def test_receipt_fields_exact(self):
        self.bad(lambda p: p["retention"]["deletion_receipt_fields"].append("project_id"), "exactly the 11")


class MandatoryControlsB2(unittest.TestCase):
    """B2 / I4: controls are pinned in code, not derived from policy fields."""

    def bad(self, fn, needle):
        p = policy()
        fn(p)
        with self.assertRaises(rx.ValidationError) as cm:
            rx.validate_policy(p)
        self.assertIn(needle, str(cm.exception))

    def test_profiles_full_name_must_stay_salted(self):
        self.bad(lambda p: entry(p, "public.profiles")["transforms"].update(full_name="'User'"),
                 "MANDATORY_TABLE_CONTROLS")

    def test_brain_flags_pinned_even_if_policy_list_removed(self):
        def f(p):
            e = entry(p, "public.community_brain_settings")
            e["transforms"].pop("ingestion_enabled")
            e["automation_flags_forced_off"].remove("ingestion_enabled")
        self.bad(f, "public.community_brain_settings.ingestion_enabled: MANDATORY_TABLE_CONTROLS")

    def test_slot_and_capture_null_pinned(self):
        self.bad(lambda p: entry(p, "public.tours")["transforms"].pop("slot_id"), "public.tours.slot_id: MANDATORY")
        self.bad(lambda p: entry(p, "public.tour_bookings")["transforms"].pop("slot_id"), "tour_bookings.slot_id")
        self.bad(lambda p: entry(p, "public.competitor_price_history")["transforms"].pop("capture_id"),
                 "capture_id: MANDATORY")

    def test_leads_attribution_reconstruction_pinned(self):
        def f(p):
            e = entry(p, "public.leads")
            del e["source_side_transforms"]["attribution"]
            e["columns"].remove("attribution")
        self.bad(f, "public.leads.attribution: MANDATORY_TABLE_CONTROLS require a json_reconstruction")

    def test_compile_rechecks_independently_of_validate_policy(self):
        p = policy()
        entry(p, "public.tours")["transforms"].pop("slot_id")
        data = json.dumps(p).encode()
        rec = approval(policy_sha256=rx.policy_sha256(data), sign=False)
        rec["signature"] = {"method": "hmac-sha256", "value": rx.sign_approval(rec, KEY)}
        with mock.patch.object(rx, "validate_policy", lambda *a, **k: {"status": "valid"}):
            with self.assertRaises(rx.ValidationError) as cm:
                rx.compile_extract_plan(data, rec, now=NOW, hmac_key=KEY)
        self.assertIn("MANDATORY_TABLE_CONTROLS", str(cm.exception))

    def test_dict_must_match_policy_bytes(self):
        tampered = policy()
        entry(tampered, "public.leads")["columns"].append("notes")
        with self.assertRaises(rx.ValidationError) as cm:
            rx.validate_approval_record(approval(), tampered, POLICY_BYTES, now=NOW)
        self.assertIn("does not match the exact policy_bytes", str(cm.exception))
        with self.assertRaises(rx.ValidationError) as cm:
            rx.compile_extract_plan(tampered, approval(), policy_bytes=POLICY_BYTES, now=NOW, hmac_key=KEY)
        self.assertIn("does not match the exact policy_bytes", str(cm.exception))
        # an equal dict is accepted; the parsed bytes are what get used
        self.assertEqual(rx.validate_approval_record(approval(), policy(), POLICY_BYTES, now=NOW, hmac_key=KEY)
                         ["status"], "authorized_verified")

    def test_policy_bytes_required(self):
        with self.assertRaises(rx.ValidationError):
            rx.validate_approval_record(approval(), POLICY, None, now=NOW)
        with self.assertRaises(rx.ValidationError):
            rx.compile_extract_plan(POLICY, approval(), now=NOW)

    def test_bare_salt_rejected(self):
        with self.assertRaises(rx.ValidationError) as cm:
            rx.classify_transform("last_name", "left(md5(id::text||:salt),8)")
        self.assertIn("bare :salt", str(cm.exception))
        self.assertEqual(rx.classify_transform("last_name", "left(md5(id::text||:'salt'),8)")["kind"], "md5_hex")


class DuplicateKeysI4(unittest.TestCase):
    def test_duplicate_keys_rejected(self):
        with self.assertRaises(rx.ValidationError) as cm:
            rx.loads_strict(b'{"a": 1, "a": 2}', "policy")
        self.assertIn("duplicate JSON object key", str(cm.exception))
        dup = POLICY_BYTES.replace(b'"inert_draft_only": true,', b'"inert_draft_only": true, "inert_draft_only": false,', 1)
        self.assertNotEqual(dup, POLICY_BYTES)
        with self.assertRaises(rx.ValidationError):
            rx.validate_policy(dup)
        rec = approval(policy_sha256=rx.policy_sha256(dup))
        with self.assertRaises(rx.ValidationError) as cm:
            rx.validate_approval_record(rec, None, dup, now=NOW)
        self.assertIn("duplicate", str(cm.exception))

    def test_nan_rejected(self):
        with self.assertRaises(rx.ValidationError):
            rx.loads_strict('{"a": NaN}')

    @needs_write
    def test_cli_duplicate_key_approval_rejected(self):
        with tempfile.TemporaryDirectory() as t:
            p = Path(t) / "a.json"
            body = json.dumps(approval())
            p.write_text(body[:-1] + ', "approval_id": "' + APPROVAL_ID + '"}')
            code, out = run_cli(["validate-approval", "--policy", str(POLICY_PATH), "--approval", str(p)])
            self.assertEqual(code, 1)
            self.assertIn("duplicate JSON object key", out)


class ApprovalTests(unittest.TestCase):
    def ok(self, rec, **kw):
        return rx.validate_approval_record(rec, POLICY, POLICY_BYTES, now=NOW, **kw)

    def bad(self, rec, needle, **kw):
        with self.assertRaises(rx.ValidationError) as cm:
            self.ok(rec, **kw)
        self.assertIn(needle, str(cm.exception))

    def test_valid_signed(self):
        out = self.ok(approval(), hmac_key=KEY, require_signature_verification=True)
        self.assertTrue(out["signature_verified"])
        self.assertEqual(out["status"], "authorized_verified")

    def test_unverified_status_is_explicit_b5(self):
        out = self.ok(approval())
        self.assertFalse(out["signature_verified"])
        self.assertEqual(out["status"], "structurally_valid_unverified")

    def test_malformed_signature_rejected_without_key_b5(self):
        for sig in ({"method": "none", "value": None}, {"method": "hmac-sha256", "value": "<PLACEHOLDER_SIGNATURE>"},
                    {"method": "hmac-sha256", "value": "0" * 64}, {"method": "hmac-sha256", "value": "A" * 64},
                    {"method": "hmac-sha256", "value": "ab" * 31 + "a\n"}, {"method": "sha256", "value": "ab" * 32},
                    {"method": "hmac-sha256"}, "unsigned", None):
            self.bad(approval(sign=False, signature=sig), "signature")

    def test_missing_and_extra_keys(self):
        rec = approval()
        del rec["purpose"]
        self.bad(rec, "missing fields: purpose")
        self.bad(approval(extra_field=1, sign=False), "unexpected fields")

    def test_bool_as_int_rejected(self):
        rec = approval(sign=False)
        rec["row_bounds"]["public.leads"] = True
        self.bad(rec, "bool refused")
        self.bad(approval(max_ttl_days=True, sign=False), "max_ttl_days")

    def test_row_bounds_exceed_and_mismatch(self):
        rec = approval(sign=False)
        rec["row_bounds"]["public.profiles"] = 51
        self.bad(rec, "within 1..50")
        rec = approval(sign=False)
        rec["row_bounds"]["public.documents"] = 1
        self.bad(rec, "exactly match tables")
        rec = approval(sign=False)
        rec["row_bounds"]["public.leads"] = 0
        self.bad(rec, "within 1..")

    def test_bad_uuids(self):
        self.bad(approval(approval_id="not-a-uuid", sign=False), "approval_id")
        self.bad(approval(approval_id=APPROVAL_ID + "\n", sign=False), "approval_id")
        self.bad(approval(org_ids=["ABCDEF00-0000-4000-8000-000000000000"], sign=False), "org_ids")
        self.bad(approval(property_ids=["x' OR 1=1 --"], sign=False), "property_ids")
        self.bad(approval(property_ids=[], sign=False), "property_ids")

    def test_non_human_approvers_i7(self):
        for who in ("claude-agent", "deploy-bot", "System", "AI", "codex", "botuser", "github-actions[bot]",
                    "github-actions", "Release Automation", "<PLACEHOLDER_OWNER>", "   ", "", "dependabot",
                    "renovate[bot]", "Vercel Deploy", "render-deployer", "supabase-admin", "CircleCI",
                    "Jenkins Runner", "travis", "buildkite-agent", "gitlab-ci", "pipeline", "auto"):
            self.bad(approval(approver_id=who, sign=False), "approver_id")
        self.ok(approval(approver_id="Aiden Systrom"))
        self.ok(approval(approver_id="Autumn Rivera"))

    def test_allowed_approvers_and_key_binding_i7(self):
        self.ok(approval(), allowed_approvers=["Jordan Owner"])
        self.bad(approval(), "not in allowed_approvers", allowed_approvers=["Someone Else"])
        self.bad(approval(), "allowed_approvers", allowed_approvers=[])
        out = self.ok(approval(), approver_keys={"Jordan Owner": KEY})
        self.assertEqual(out["status"], "authorized_verified")
        self.bad(approval(), "no registered key", approver_keys={"Someone Else": KEY})
        self.bad(approval(), "does not match the approver's registered key", hmac_key=b"other",
                 approver_keys={"Jordan Owner": KEY})
        self.bad(approval(key=b"attacker-key"), "verification failed", approver_keys={"Jordan Owner": KEY})

    def test_hmac_env_fail_closed_i7(self):
        self.assertNotIn(UNSET_ENV, os.environ)
        with self.assertRaises(rx.ValidationError) as cm:
            rx._hmac_key_from_env(UNSET_ENV)
        self.assertIn("unset or empty", str(cm.exception))
        with mock.patch.dict(os.environ, {UNSET_ENV: ""}):
            with self.assertRaises(rx.ValidationError):
                rx._hmac_key_from_env(UNSET_ENV)
        self.assertIsNone(rx._hmac_key_from_env(None))

    def test_salt_reference_grammar_i7(self):
        for bad_ref in ("my-salt", "env:lower", "env:AB", "keychain:", "op://only/two", "file:/etc/salt",
                        "keychain:p11 salt", "env:SALT\n"):
            self.bad(approval(salt_reference=bad_ref, sign=False), "salt_reference")
        for good in ("env:P11_REALDATA_SALT", "op://Vault/item/field", "keychain:p11-salt", "vault:kv/p11/salt"):
            self.ok(approval(salt_reference=good))
        tier1 = ["public.organizations", "public.properties"]
        self.ok(approval(tables=tier1, salt_reference=""))
        self.bad(approval(tables=tier1, salt_reference="garbage value", sign=False), "salt_reference")

    def test_timestamps(self):
        self.bad(approval(approved_at="2026-12-29T02:00:00", sign=False), "timezone-aware")
        self.bad(approval(expires_at="2027-01-09T02:00:00-08:00", sign=False), "exceeds approved_at")
        self.bad(approval(max_ttl_days=8, sign=False), "max_ttl_days")
        self.bad(approval(max_ttl_days=2, sign=False), "exceeds approved_at + 2 days")
        self.bad(approval(expires_at="2026-12-29T01:00:00-08:00", sign=False), "after approved_at")
        with self.assertRaises(rx.ValidationError) as cm:
            rx.validate_approval_record(approval(), POLICY, POLICY_BYTES, now=NOW + timedelta(days=10))
        self.assertIn("expired", str(cm.exception))

    def test_policy_hash(self):
        self.bad(approval(policy_sha256="a" * 64, sign=False), "does not match")
        self.bad(approval(policy_sha256=rx.policy_sha256(POLICY_BYTES) + "\n", sign=False), "64 lowercase hex")
        with self.assertRaises(rx.ValidationError):
            rx.validate_approval_record(approval(), None, POLICY_BYTES + b" ", now=NOW)

    def test_wrong_ids(self):
        self.bad(approval(source_project_ref="abcdefghijabcdefghij", sign=False), "source_project_ref")
        self.bad(approval(target_project_id="p11-platform", sign=False), "target_project_id")
        self.bad(approval(target_db_name="postgres2", sign=False), "target_db_name")

    def test_tables_and_tiers(self):
        self.bad(approval(tables=["public.property_websites"], sign=False), "denylisted")
        self.bad(approval(tables=["public.crm_handoffs"], sign=False), "denylisted")
        self.bad(approval(tables=["public.lumaleasing_config"], sign=False), "excluded_pending_approval")
        self.bad(approval(tiers=[1], sign=False), "exactly cover")

    def test_tier2_salt_reference_required(self):
        self.bad(approval(salt_reference="", sign=False), "salt_reference")
        self.bad(approval(salt_reference="<PLACEHOLDER_SALT_REFERENCE>", sign=False), "salt_reference")

    def test_signature_required_and_mismatch(self):
        self.bad(approval(), "no HMAC key", require_signature_verification=True)
        self.bad(approval(key=b"wrong-key"), "verification failed", hmac_key=KEY)
        rec = approval()
        rec["purpose"] = rec["purpose"] + " (tampered)"
        self.bad(rec, "verification failed", hmac_key=KEY)
        rec = approval()
        rec["signature"] = {"method": "none", "value": rec["signature"]["value"]}
        self.bad(rec, "signature method", hmac_key=KEY)
        self.bad(approval(), "verification failed", hmac_key=b"another-key")


class PlanTests(unittest.TestCase):
    def plan(self, rec=None):
        return rx.compile_extract_plan(POLICY_BYTES, rec or approval(), now=NOW, hmac_key=KEY,
                                       require_signature_verification=True)

    def step(self, table, p=None):
        return next(s for s in (p or self.plan())["steps"] if s["table"] == table)

    def test_fk_order(self):
        order = self.plan()["table_order"]
        idx = order.index
        self.assertEqual(order[0], "public.organizations")
        self.assertLess(idx("public.properties"), idx("public.profiles"))
        self.assertLess(idx("public.competitors"), idx("public.competitor_units"))
        self.assertLess(idx("public.competitor_units"), idx("public.competitor_price_history"))
        for child in ("public.tours", "public.tour_bookings", "public.lead_scores", "public.delivery_outcomes"):
            self.assertLess(idx("public.leads"), idx(child))
        self.assertEqual(order, self.plan()["table_order"])

    def test_deterministic(self):
        self.assertEqual(self.plan()["script"], self.plan()["script"])

    def test_repeatable_read_read_only_preamble_i2(self):
        script = self.plan()["script"]
        for s in ("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;",
                  "SET LOCAL default_transaction_read_only = on;",
                  "SET LOCAL statement_timeout = '60s';", "SET LOCAL idle_in_transaction_session_timeout = '30s';"):
            self.assertIn(s, script)
        self.assertNotIn("BEGIN READ ONLY;", script)
        self.assertTrue(script.rstrip().endswith("ROLLBACK;"))
        for verb in ("INSERT", "UPDATE ", "DELETE", "TRUNCATE", "COPY ", "pg_dump"):
            self.assertNotIn(verb, script)

    def test_columns_quoted_no_select_star(self):
        p = self.plan()
        self.assertNotIn("SELECT *", p["script"])
        self.assertNotIn(".*", p["script"])
        lead = self.step("public.leads", p)
        for c in entry(POLICY, "public.leads")["columns"]:
            self.assertIn(f'AS "{c}"', lead["sql"])
        self.assertIn('FROM "public"."leads" AS t', lead["sql"])

    def test_salt_binding_m3(self):
        p = self.plan()
        self.assertEqual(p["psql_variables_required"], ["salt"])
        self.assertIn(":'salt'", p["script"])
        self.assertNotIn("||:salt", p["script"].replace(" ", ""))
        self.assertNotIn("keychain:p11-realdata-salt-run-1", p["script"])
        self.assertIn("NEVER passed on argv", p["salt_binding"])
        self.assertIn("0600", p["salt_binding"])
        self.assertNotIn("psql -v salt from", p["salt_binding"])

    def test_uuid_scope_and_shared_tenant_m6a(self):
        p = self.plan()
        org_only = {"public.organizations", "public.profiles"}
        for s in p["steps"]:
            self.assertIn(f"'{ORG}'::uuid", s["sql"], s["table"])
            if s["table"] not in org_only:
                self.assertIn(f"'{PROP}'::uuid", s["sql"], s["table"])
                self.assertIn(f"'{ORG}'::uuid", s["sql"], s["table"])
        cu = self.step("public.competitor_units", p)
        self.assertIn('FROM "public"."competitors"', cu["sql"])
        self.assertIn(f"'{PROP}'::uuid", cu["sql"])

    def test_correlated_tuple_subqueries_i2(self):
        p = self.plan()
        self.assertIn('(t."lead_id", t."property_id", t."org_id") IN (SELECT s1."id", s1."property_id", s1."org_id" '
                      'FROM "public"."leads"', self.step("public.tours", p)["sql"])
        self.assertIn('(t."lead_id", t."property_id", t."org_id") IN (SELECT s1."id", s1."property_id", s1."org_id" '
                      'FROM "public"."leads"', self.step("public.delivery_outcomes", p)["sql"])
        self.assertIn('(t."lead_id", t."property_id") IN (SELECT s1."id", s1."property_id" FROM "public"."leads"',
                      self.step("public.tour_bookings", p)["sql"])
        self.assertIn('(t."property_id", t."org_id") IN (SELECT s1."id", s1."org_id" FROM "public"."properties"',
                      self.step("public.leads", p)["sql"])

    def test_property_org_membership_check_i2(self):
        p = self.plan(approval(property_ids=[PROP, PROP2]))
        sql = p["property_org_membership_check_sql"]
        self.assertIn(f"('{PROP}'::uuid), ('{PROP2}'::uuid)", sql)
        self.assertIn(f"p.\"org_id\" IN ('{ORG}'::uuid)", sql)
        self.assertIn(sql, p["script"])
        self.assertEqual(p["property_org_membership_expected"], 0)

    def test_window_closed_upper_bound_m2(self):
        p = self.plan()
        fmp = self.step("public.fact_marketing_performance", p)
        self.assertIn('t."date" > (current_date - 400) AND t."date" <= current_date', fmp["sql"])
        ga4 = self.step("private.ga4_daily_traffic", p)
        self.assertIn('t."day" > (current_date - 400) AND t."day" <= current_date', ga4["sql"])
        cph = self.step("public.competitor_price_history", p)
        self.assertIn('t."recorded_at" >= (now() - make_interval(days => 400)) AND t."recorded_at" <= now()',
                      cph["sql"])
        self.assertTrue(fmp["sql"].endswith("LIMIT 25;"))
        org = self.step("public.organizations", p)
        self.assertTrue(org["sql"].endswith("LIMIT 10;"))

    def test_external_fks_projected_null(self):
        p = self.plan()
        self.assertIn('NULL AS "slot_id"', self.step("public.tours", p)["sql"])
        self.assertIn('NULL AS "slot_id"', self.step("public.tour_bookings", p)["sql"])
        self.assertIn('NULL AS "capture_id"', self.step("public.competitor_price_history", p)["sql"])

    def test_synthetic_auth_stub_without_auth_queries(self):
        p = self.plan()
        self.assertNotIn("auth.users", p["script"])
        self.assertNotIn('"auth"', p["script"])
        stub = p["synthetic_auth_users_stub"]
        self.assertTrue(stub["target_only"])
        self.assertEqual(stub["source_queries"], [])
        self.assertIn("@local.invalid", stub["local_sql"])
        self.assertIn("::uuid AS \"id\"", self.step("public.profiles", p)["sql"])

    def test_json_reconstruction_compiled_guarded(self):
        lead = self.step("public.leads")
        self.assertIn("jsonb_typeof(t.\"attribution\"->'campaign') = 'string'", lead["sql"])
        self.assertNotIn("t.\"attribution\" AS", lead["sql"])

    def test_fk_closure_required(self):
        with self.assertRaises(rx.ValidationError) as cm:
            self.plan(approval(tables=["public.properties", "public.leads"]))
        self.assertIn("requires parent public.organizations", str(cm.exception))

    def test_invalid_approval_rejected(self):
        with self.assertRaises(rx.ValidationError):
            self.plan(approval(key=b"wrong"))
        with self.assertRaises(rx.ValidationError):
            rx.compile_extract_plan(POLICY, approval(), now=NOW)  # dict without bytes

    def test_plan_reports_authorization_status(self):
        self.assertEqual(self.plan()["authorization_status"], "authorized_verified")
        p = rx.compile_extract_plan(POLICY_BYTES, approval(), now=NOW)
        self.assertEqual(p["authorization_status"], "structurally_valid_unverified")

    def test_cli_plan_never_connects(self):
        self.assertFalse(self.plan()["connects"])
        self.assertTrue(self.plan()["dry_run"])


class NetworkAndSubprocessGuardTests(unittest.TestCase):
    """M6(b): prove zero network / subprocess activity across policy, approval, plan and row validation."""

    def test_no_socket_or_subprocess(self):
        def boom(*a, **k):
            raise AssertionError("network/subprocess attempted")
        with mock.patch.object(socket, "socket", boom), mock.patch.object(socket, "create_connection", boom), \
                mock.patch.object(socket, "getaddrinfo", boom), mock.patch.object(subprocess, "Popen", boom), \
                mock.patch.object(os, "system", boom):
            rx.validate_policy(POLICY_BYTES, migrations_dir=MIGRATIONS if MIGRATIONS.is_dir() else None)
            rx.validate_approval_record(approval(), None, POLICY_BYTES, now=NOW, hmac_key=KEY)
            p = rx.compile_extract_plan(POLICY_BYTES, approval(), now=NOW, hmac_key=KEY)
            self.assertFalse(p["connects"])
            rx.validate_extracted_rows("public.leads", [lead_row()], POLICY, 10)
            rx.assert_isolated_local_target_dsn("postgresql://127.0.0.1:56322/postgres", POLICY, environ={})
            code, _ = run_cli(["execute", "--policy", str(POLICY_PATH)])
            self.assertEqual(code, 2)


def lead_row(**over):
    row = {"id": LEAD, "org_id": ORG, "property_id": PROP,
           "source": "website", "status": "new", "bedrooms": "2", "move_in_date": "2027-02-01", "score": 50,
           "score_bucket": "warm", "consent": True, "consented_at": TS,
           "attribution": {"source": "google", "medium": "cpc", "campaign": "winter"},
           "created_at": TS, "updated_at": TS,
           "first_name": "Lead", "last_name": "0a1b2c3d", "email": "lead-0123456789@local.invalid",
           "phone": "+15550101234"}
    row.update(over)
    return row


def org_row(**over):
    row = {"id": ORG, "name": "Acme Living", "subscription_tier": "pro", "created_at": TS}
    row.update(over)
    return row


def prop_row(pid=PROP, **over):
    row = {"id": pid, "org_id": ORG, "name": "Maple Commons", "property_type": "multifamily",
           "subject_kind": "community", "unit_count": 120, "year_built": 2004, "created_at": TS, "updated_at": TS}
    row.update(over)
    return row


def tour_row(**over):
    row = {"id": "55555555-5555-4555-8555-555555555555", "org_id": ORG, "property_id": PROP, "lead_id": LEAD,
           "tour_date": "2027-01-05", "tour_time": "14:30:00", "duration_minutes": 30, "tour_type": "in_person",
           "status": "scheduled", "schedule_timezone": "America/Los_Angeles", "schedule_version": 1, "slot_id": None,
           "attribution": {}, "created_at": TS, "updated_at": TS}
    row.update(over)
    return row


def booking_row(**over):
    row = {"id": "66666666-6666-4666-8666-666666666666", "property_id": PROP, "lead_id": LEAD,
           "scheduled_date": "2027-01-06", "scheduled_time": "10:00:00", "duration_minutes": 30,
           "status": "confirmed", "source": "direct", "schedule_timezone": "America/Los_Angeles",
           "schedule_version": 1, "slot_id": None, "attribution": {"source": "google"}, "completed_at": None,
           "created_at": TS, "updated_at": TS}
    row.update(over)
    return row


class RowValidatorTests(unittest.TestCase):
    def ok(self, rows, table="public.leads", n=10):
        return rx.validate_extracted_rows(table, rows, POLICY, n)

    def bad(self, rows, needle, table="public.leads", n=10):
        with self.assertRaises(rx.ValidationError) as cm:
            self.ok(rows, table, n)
        self.assertIn(needle, str(cm.exception))
        self.assertIn("abort_run_write_nothing", str(cm.exception))
        return str(cm.exception)

    def test_valid(self):
        self.assertEqual(self.ok([lead_row(), lead_row(attribution={}, bedrooms=None, score=None)])["rows"], 2)

    def test_row_cap(self):
        self.bad([lead_row()] * 3, "exceeds row bound", n=2)
        with self.assertRaises(rx.ValidationError):
            self.ok([lead_row()], n=1001)

    def test_column_set(self):
        r = lead_row()
        del r["phone"]
        self.bad([r], "column set mismatch")
        self.bad([lead_row(notes="x")], "column set mismatch")

    def test_typed_schema_b4(self):
        self.bad([lead_row(id=False)], "id: value is not a valid uuid")
        self.bad([lead_row(score="x")], "score: value is not a valid int")
        self.bad([lead_row(score=True)], "score: value is not a valid int")
        self.bad([lead_row(attribution=None)], "attribution: NULL in a non-nullable jsonb_reconstructed")
        self.bad([lead_row(bedrooms=2)], "bedrooms: value is not a valid text")  # text since phase-five migration
        self.bad([lead_row(consent=None)], "consent: NULL in a non-nullable boolean")
        self.bad([lead_row(consent=1)], "consent: value is not a valid boolean")
        self.bad([lead_row(move_in_date="2027-02-30")], "move_in_date: value is not a valid date")
        self.bad([lead_row(move_in_date="2027-02-01T00:00:00Z")], "move_in_date")
        self.bad([lead_row(created_at="2026-12-01T00:00:00")], "created_at: value is not a valid timestamptz")
        self.bad([lead_row(created_at="yesterday")], "created_at")
        self.bad([lead_row(org_id=None)], "org_id: NULL")
        self.bad([lead_row(source="x" * (rx.MAX_TEXT_LEN + 1))], "source: value is not a valid text")
        self.bad([lead_row(status="new\x00")], "status: value is not a valid text")
        self.ok([lead_row(created_at=datetime(2026, 12, 1, tzinfo=timezone.utc))])
        self.bad([lead_row(created_at=datetime(2026, 12, 1))], "created_at")

    def test_numeric_and_time_validators_b4(self):
        unit = {"id": "77777777-7777-4777-8777-777777777777", "competitor_id": "88888888-8888-4888-8888-888888888888",
                "unit_type": "1x1", "bedrooms": 1, "bathrooms": Decimal("1.5"), "sqft_min": 600, "sqft_max": 700,
                "rent_min": 1800.0, "rent_max": 2100, "deposit": None, "available_count": 2, "version": 1,
                "created_at": TS, "last_updated_at": TS}
        t = "public.competitor_units"
        self.ok([unit], table=t)
        for bad_v in (float("nan"), float("inf"), Decimal("NaN"), True, "1800"):
            self.bad([dict(unit, rent_min=bad_v)], "rent_min: value is not a valid numeric", table=t)
        self.bad([dict(unit, bedrooms=2**40)], "bedrooms: value is not a valid int", table=t)
        self.ok([tour_row()], table="public.tours")
        for bad_t in ("25:00:00", "14:30", "14:30:00Z", "14:30:00\n"):
            self.bad([tour_row(tour_time=bad_t)], "tour_time: value is not a valid time", table="public.tours")

    def test_text_array_b4(self):
        tpl = {"id": "99999999-9999-4999-8999-999999999999", "property_id": PROP, "name": "Promo",
               "content_type": "social", "platform": ["instagram", "facebook"], "is_active": False,
               "is_default": None, "created_at": TS, "updated_at": TS}
        t = "public.content_templates"
        self.ok([tpl], table=t)
        self.ok([dict(tpl, platform=None)], table=t)
        self.bad([dict(tpl, platform="instagram")], "platform: value is not a valid text_array", table=t)
        self.bad([dict(tpl, platform=[1])], "platform", table=t)

    def test_slot_and_capture_must_be_null(self):
        self.bad([tour_row(slot_id="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")], "slot_id", table="public.tours")
        self.bad([booking_row(slot_id="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")], "slot_id",
                 table="public.tour_bookings")

    def test_json_reconstruction_violations(self):
        self.bad([lead_row(attribution={"gclid": "abc"})], "not in allowed_keys")
        self.bad([lead_row(attribution={"source": {"nested": "x"}})], "string or null")
        self.bad([lead_row(attribution={"source": "x" * 201})], "max_string_length")
        self.bad([lead_row(attribution="raw")], "attribution: value is not a valid jsonb_reconstructed")
        self.bad([lead_row(attribution={"session_id": "s"})], "allowed_keys")

    def test_pseudonym_formats(self):
        self.bad([lead_row(email="jane@example.com")], "pseudonym")
        self.bad([lead_row(phone="+16195551234")], "pseudonym")
        self.bad([lead_row(first_name="Jane")], "pseudonym")
        self.bad([lead_row(last_name="Smith")], "pseudonym")
        prof = {"id": "55555555-5555-4555-8555-555555555555", "org_id": ORG, "role": "admin",
                "created_at": TS, "full_name": "User a1b2c3"}
        self.assertEqual(self.ok([prof], table="public.profiles")["rows"], 1)
        self.bad([dict(prof, full_name="Jane Doe")], "pseudonym", table="public.profiles")
        self.bad([dict(prof, id="not-uuid")], "id: value is not a valid uuid", table="public.profiles")

    def test_trailing_newline_rejected_m1(self):
        self.bad([lead_row(last_name="abcdef12\n")], "last_name: value is not a valid text")
        self.bad([lead_row(email="lead-0123456789@local.invalid\n")], "email")
        self.bad([lead_row(phone="+15550101234\n")], "phone")
        v = rx.value_validator(rx.classify_transform("last_name", "left(md5(id::text||:'salt'),8)"))
        self.assertFalse(v("abcdef12\n"))
        self.assertTrue(v("abcdef12"))
        self.assertFalse(rx.value_validator({"kind": "synthetic_phone"})("+1555010١٢٣٤"))  # non-ASCII digits

    def test_automation_flags_strictly_false(self):
        base = {"id": "66666666-6666-4666-8666-666666666666", "property_id": PROP, "name": "W",
                "trigger_on": "lead_created", "is_active": False, "created_at": TS, "updated_at": TS}
        self.assertEqual(self.ok([base], table="public.workflow_definitions")["rows"], 1)
        for v in (0, "false", None, True):
            self.bad([dict(base, is_active=v)], "strictly False", table="public.workflow_definitions")

    def test_credential_leak_rejected_without_echo(self):
        secret = "sk_live_ABCDEF1234567890"
        msg = self.bad([lead_row(source=secret)], "raw credential")
        self.assertNotIn(secret, msg)
        for s in ("sk-proj-abcdefgh1234", "AKIAABCDEFGHIJKLMNOP", "AIzaSyA1234567890abcdef", "Bearer abc.def",
                  "pk_test_abcdef123456"):
            self.bad([lead_row(status=s)], "raw credential")
        self.bad([lead_row(attribution={"campaign": "Bearer zzz"})], "raw credential")

    def test_strengthened_scans_i5(self):
        cred = ("bearer abc", "BEARER abc123", "re_123456789abcdef", "sk-123", "rk_live_abc", "ghp_" + "a" * 20,
                "gho_" + "B" * 20, "xoxb-12345678-abc", "whsec_abcdefgh123", '{\\"api_key\\":\\"abcdef\\"}',
                "\"password\": \"hunter22\"", "client_secret=s3cr3tvalue", "token: 'abcdef'")
        for s in cred:
            self.bad([lead_row(source=s)], "raw credential")
        for s in ('"Jane Doe"@example.com', '"jane.doe"@example.org', "contact jane@example.com"):
            self.bad([lead_row(source=s)], "non-.invalid email")
        for s in ("(212) 555-0123", "+1 (415)555-0123", "415-555-0123", "415.555.0123", "call 415 555 0123"):
            self.bad([lead_row(source=s)], "phone number")
        self.bad([lead_row(source='{"a": 1}')], "serialized JSON")
        self.bad([lead_row(source='["x", "y"]')], "serialized JSON")
        self.bad([lead_row(source="https://example.com/landing?gclid=abc")], "URL with credentials or query")
        self.bad([lead_row(source="postgres://u:p@db.example.com/x")], "URL with credentials")
        for s in ("risk-free", "task_x", "skillfully", "Organic Search", "Spring Campaign", "[Brand] Spring Promo",
                  "website", "Zillow", "2026-12-01"):
            self.ok([lead_row(source=s, status=s)])
        acct = {"id": "77777777-7777-4777-8777-777777777777", "org_id": ORG, "property_id": PROP,
                "platform": "google_ads", "account_id": "123-456-7890", "account_name": "Maple Ads",
                "account_timezone": "America/Los_Angeles", "currency": "USD", "is_active": False,
                "created_at": TS, "updated_at": TS}
        self.ok([acct], table="public.ad_account_connections")
        self.bad([dict(acct, account_name="(212) 555-0123")], "phone number", table="public.ad_account_connections")
        self.bad([dict(acct, property_id=None)], "property_id: NULL", table="public.ad_account_connections")

    def test_non_invalid_email_rejected(self):
        self.bad([lead_row(source="contact jane@example.com")], "non-.invalid email")
        self.bad([lead_row(attribution={"campaign": "a@b.co"})], "non-.invalid email")

    def test_spec_must_match_policy(self):
        spec = copy.deepcopy(entry(POLICY, "public.leads"))
        spec["columns"].append("notes")
        with self.assertRaises(rx.ValidationError):
            rx.validate_extracted_rows(spec, [], POLICY, 1)


class SchemaDeclarationB4(unittest.TestCase):
    def test_every_allowlisted_column_declared(self):
        allow = rx.allowlist_index(POLICY)
        self.assertEqual(set(allow), set(rx.TABLE_COLUMN_SCHEMAS))
        self.assertEqual(len(rx.TABLE_COLUMN_SCHEMAS), 20)
        for t, e in allow.items():
            self.assertEqual(set(e["columns"]), set(rx.TABLE_COLUMN_SCHEMAS[t]), t)
        s = rx.TABLE_COLUMN_SCHEMAS
        self.assertEqual(s["public.leads"]["bedrooms"], ("text", True))
        self.assertEqual(s["public.content_templates"]["platform"], ("text_array", True))
        for t in ("public.leads", "public.tours", "public.tour_bookings"):
            self.assertEqual(s[t]["attribution"], ("jsonb_reconstructed", False))
        self.assertEqual(s["public.ad_account_connections"]["property_id"], ("uuid", False))

    def test_undeclared_column_rejected(self):
        p = policy()
        entry(p, "public.organizations")["columns"].append("brand_name")
        with self.assertRaises(rx.ValidationError) as cm:
            rx.validate_policy(p)
        self.assertIn("without a declared output schema: brand_name", str(cm.exception))

    def test_drifted_declared_column_rejected(self):
        patched = copy.deepcopy(rx.TABLE_COLUMN_SCHEMAS)
        patched["public.organizations"]["ghost"] = ("text", True)
        with mock.patch.object(rx, "TABLE_COLUMN_SCHEMAS", patched):
            with self.assertRaises(rx.ValidationError) as cm:
                rx.validate_policy(POLICY)
        self.assertIn("drifted columns", str(cm.exception))

    def test_transform_nullability_drift_rejected(self):
        patched = copy.deepcopy(rx.TABLE_COLUMN_SCHEMAS)
        patched["public.tours"]["slot_id"] = ("uuid", False)
        with mock.patch.object(rx, "TABLE_COLUMN_SCHEMAS", patched):
            with self.assertRaises(rx.ValidationError) as cm:
                rx.validate_policy(POLICY)
        self.assertIn("public.tours.slot_id: declared nullable=False", str(cm.exception))

    @unittest.skipUnless(MIGRATIONS.is_dir(), "migrations not present")
    def test_migration_type_drift_rejected(self):
        patched = copy.deepcopy(rx.TABLE_COLUMN_SCHEMAS)
        patched["public.leads"]["bedrooms"] = ("int", True)
        with mock.patch.object(rx, "TABLE_COLUMN_SCHEMAS", patched):
            with self.assertRaises(rx.ValidationError) as cm:
                rx.validate_policy(POLICY, migrations_dir=MIGRATIONS)
        self.assertIn("public.leads.bedrooms: declared type int drifts from expected text", str(cm.exception))


def dataset():
    return {"public.organizations": [org_row()], "public.properties": [prop_row(), prop_row(PROP2, name="Birch")],
            "public.leads": [lead_row()], "public.tours": [tour_row()], "public.tour_bookings": [booking_row()]}


DS_TABLES = ["public.organizations", "public.properties", "public.leads", "public.tours", "public.tour_bookings"]


class DatasetValidationB4(unittest.TestCase):
    def rec(self, **over):
        over.setdefault("property_ids", [PROP, PROP2])
        return approval(tables=DS_TABLES, **over)

    def ok(self, ds, rec=None):
        # strict raw-bytes boundary (duplicate JSON keys refused in dataset, policy and approval)
        return rx.validate_extracted_dataset_bytes(json.dumps(ds).encode(), POLICY_BYTES,
                                                   json.dumps(rec or self.rec()).encode(), now=NOW, hmac_key=KEY)

    def bad(self, ds, needle, rec=None):
        with self.assertRaises(rx.ValidationError) as cm:
            self.ok(ds, rec)
        self.assertIn(needle, str(cm.exception))
        self.assertIn("abort_run_write_nothing", str(cm.exception))

    def test_valid_dataset(self):
        out = self.ok(dataset())
        self.assertEqual(out["status"], "valid")
        self.assertEqual(out["authorization_status"], "authorized_verified")
        self.assertIs(out["strict_json_decoded"], True)

    def test_table_set_must_equal_approval(self):
        ds = dataset()
        del ds["public.tour_bookings"]
        self.bad(ds, "exactly equal approval.tables")
        ds = dataset()
        ds["public.lead_scores"] = []
        self.bad(ds, "exactly equal approval.tables")

    def test_row_bounds_respected(self):
        rec = self.rec()
        rec["row_bounds"]["public.leads"] = 1
        rec["signature"] = {"method": "hmac-sha256", "value": rx.sign_approval(rec, KEY)}
        ds = dataset()
        ds["public.leads"].append(lead_row(id="44444444-4444-4444-8444-444444444445"))
        self.bad(ds, "exceeds row bound 1", rec)

    def test_tenant_membership(self):
        ds = dataset()
        ds["public.organizations"][0]["id"] = "11111111-1111-4111-8111-999999999999"
        self.bad(ds, "id outside approval org_ids")
        ds = dataset()
        ds["public.properties"].append(prop_row("22222222-2222-4222-8222-999999999999"))
        self.bad(ds, "id outside approval property_ids")
        ds = dataset()
        ds["public.properties"][1]["org_id"] = "11111111-1111-4111-8111-999999999999"
        self.bad(ds, "org_id outside the extracted/approved organizations")

    def test_cross_table_fk_mismatch(self):
        ds = dataset()
        ds["public.tours"][0]["property_id"] = PROP2  # lead belongs to PROP
        self.bad(ds, "public.tours[row 0].lead_id: correlated ownership mismatch on property_id")
        ds = dataset()
        ds["public.tour_bookings"][0]["property_id"] = PROP2
        self.bad(ds, "public.tour_bookings[row 0].lead_id: correlated ownership mismatch on property_id")
        ds = dataset()
        ds["public.tours"][0]["lead_id"] = "44444444-4444-4444-8444-999999999999"
        self.bad(ds, "lead_id: FK does not reference an extracted public.leads row")

    def test_invalid_approval_or_rows_abort(self):
        with self.assertRaises(rx.ValidationError):
            rx.validate_extracted_dataset(dataset(), POLICY_BYTES, self.rec(key=b"x"), now=NOW, hmac_key=KEY,
                                          allow_predecoded_dict=True)
        ds = dataset()
        ds["public.tours"][0]["slot_id"] = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        self.bad(ds, "slot_id")
        with self.assertRaises(rx.ValidationError):
            rx.validate_extracted_dataset(dataset(), POLICY, self.rec(), now=NOW,
                                          allow_predecoded_dict=True)  # policy dict, not bytes


class MigrationParserI1I3(unittest.TestCase):
    @unittest.skipUnless(MIGRATIONS.is_dir(), "migrations not present")
    def test_live_do_block_and_references(self):
        s = rx.parse_migration_schema(MIGRATIONS)
        t = s["tables"]
        self.assertEqual(t["public.leads"]["columns"]["bedrooms"]["type"], "text")  # DO $$ alter column type
        self.assertEqual(rx.table_foreign_keys(t["public.tours"])["slot_id"], "public.tour_slots")
        self.assertEqual(rx.table_foreign_keys(t["public.competitor_price_history"])["capture_id"],
                         "public.market_source_captures")
        self.assertEqual(rx.table_foreign_keys(t["public.profiles"])["id"], "auth.users")
        allow = set(rx.allowlist_index(POLICY))
        self.assertEqual([u for u in s["unresolved_ddl"] if u["table"] in allow], [])

    @unittest.skipUnless(MIGRATIONS.is_dir(), "migrations not present")
    def test_external_fk_must_be_null(self):
        p = policy()
        entry(p, "public.tours")["transforms"].pop("slot_id")
        with self.assertRaises(rx.ValidationError) as cm:
            rx.validate_policy(p, migrations_dir=MIGRATIONS)
        self.assertIn("public.tours.slot_id: external FK -> public.tour_slots", str(cm.exception))

    @unittest.skipUnless(MIGRATIONS.is_dir(), "migrations not present")
    def test_internal_fk_must_be_in_fk_parents(self):
        patched = copy.deepcopy(rx.FK_PARENTS)
        del patched["public.tours"]["lead_id"]
        with mock.patch.object(rx, "FK_PARENTS", patched):
            with self.assertRaises(rx.ValidationError) as cm:
                rx.validate_policy(POLICY, migrations_dir=MIGRATIONS)
        self.assertIn("public.tours.lead_id: internal FK -> public.leads is not represented", str(cm.exception))

    @unittest.skipUnless(MIGRATIONS.is_dir(), "migrations not present")
    def test_unresolved_ddl_on_allowlisted_table_fails_closed(self):
        real = rx.parse_migration_schema(MIGRATIONS)

        def fake(_):
            out = copy.deepcopy(real)
            out["unresolved_ddl"].append({"table": "public.leads", "kind": "dynamic_execute_ddl", "file": "x.sql"})
            return out
        with mock.patch.object(rx, "parse_migration_schema", fake):
            with self.assertRaises(rx.ValidationError) as cm:
                rx.validate_policy(POLICY, migrations_dir=MIGRATIONS)
        self.assertIn("public.leads: allowlisted table has unresolved_ddl", str(cm.exception))

    def test_synthetic_migrations(self):
        sql = """
        create table public.parent (id uuid primary key);
        create table public.child (
          id uuid primary key,
          parent_id uuid references parent(id),
          other_id uuid,
          n int not null,
          note text check (note is not null),
          constraint child_other_fk foreign key (other_id) references public.parent (id)
        );
        do $$ begin
          if true then alter table public.child alter column n type text using n::text; end if;
          alter table public.child add column extra numeric(10,2);
          execute format('alter table public.child add column %I text', 'dyn');
          execute format('alter table public.%I enable row level security', 'child');
        end $$;
        create table public.snap as select * from public.child;
        create table public.kid (id uuid) inherits (public.parent);
        create table public.typed of some_type;
        alter table public.never_created add column x int;
        alter table public.child drop constraint child_other_fk;
        """
        s = parse_sql_in_memory(sql)
        child = s["tables"]["public.child"]
        self.assertEqual(child["columns"]["n"]["type"], "text")
        self.assertFalse(child["columns"]["n"]["nullable"])
        self.assertTrue(child["columns"]["note"]["nullable"])  # CHECK (... is not null) is not NOT NULL
        self.assertEqual(child["columns"]["extra"]["type"], "numeric")
        fks = rx.table_foreign_keys(child)
        self.assertEqual(fks.get("parent_id"), "public.parent")
        self.assertNotIn("other_id", fks)  # dropped constraint
        kinds = {(u["table"], u["kind"]) for u in s["unresolved_ddl"]}
        self.assertIn(("public.child", "dynamic_execute_ddl"), kinds)
        self.assertIn(("public.snap", "create_table_as"), kinds)
        self.assertIn(("public.kid", "inherits"), kinds)
        self.assertIn(("public.typed", "create_table_of_type"), kinds)
        self.assertIn(("public.never_created", "alter_table_without_create"), kinds)
        self.assertEqual(sum(1 for u in s["unresolved_ddl"] if u["kind"] == "dynamic_execute_ddl"), 1)


class DsnGuardTests(unittest.TestCase):
    def ok(self, dsn, environ=None):
        return rx.assert_isolated_local_target_dsn(dsn, POLICY, environ={} if environ is None else environ)

    def bad(self, dsn, needle, environ=None):
        with self.assertRaises(rx.ValidationError) as cm:
            self.ok(dsn, environ)
        self.assertIn(needle, str(cm.exception))
        self.assertNotIn("hunter2", str(cm.exception))

    def test_valid(self):
        out = self.ok("postgresql://postgres:hunter2@127.0.0.1:56322/postgres")
        self.assertEqual(out["port"], 56322)
        self.assertEqual(out["canonical_uri"], "postgresql://127.0.0.1:56322/postgres")
        self.assertNotIn("hunter2", json.dumps(out))
        self.assertEqual(self.ok("postgres://localhost:56322/postgres?sslmode=disable")["host"], "localhost")
        self.assertEqual(self.ok("host=127.0.0.1 port=56322 dbname=postgres user=postgres password='hun ter2'")
                         ["dbname"], "postgres")
        self.ok("postgresql://127.0.0.1:56322/postgres?connect_timeout=5&application_name=p11-sink")

    def test_remote_host(self):
        self.bad("postgresql://u:hunter2@db.lmjmutuggvzuadwreqxx.supabase.co:56322/postgres", "127.0.0.1")
        self.bad("host=10.0.0.5 port=56322 dbname=postgres", "127.0.0.1")
        self.bad("postgresql://[::1]:56322/postgres", "127.0.0.1")

    def test_wrong_port_and_db(self):
        self.bad("postgresql://127.0.0.1:54322/postgres", "56322")
        self.bad("postgresql://127.0.0.1/postgres", "port missing")
        self.bad("postgresql://127.0.0.1:56322/other", "postgres")
        self.bad("postgresql://127.0.0.1:56322", "database missing")
        self.bad("host=127.0.0.1 port=56322 dbname=template1", "postgres")

    def test_overrides(self):
        for q in ("host=10.0.0.1", "hostaddr=192.0.2.1", "port=5432", "dbname=x", "service=prod", "options=-c",
                  "passfile=/x", "user=postgres", "target_session_attrs=any"):
            self.bad(f"postgresql://127.0.0.1:56322/postgres?{q}", "overrides refused")
        self.bad("host=127.0.0.1 hostaddr=10.0.0.1 port=56322 dbname=postgres", "hostaddr")
        self.bad("service=prod host=127.0.0.1 port=56322 dbname=postgres", "service")
        self.bad("host=127.0.0.1 port=56322 dbname=postgres options='-c search_path=evil'", "options")
        self.bad("host=127.0.0.1 port=56322 dbname=postgres passfile=/tmp/x", "passfile")
        self.bad("host=127.0.0.1 port=56322 dbname=postgres servicefile=/tmp/x", "servicefile")
        self.bad("host=127.0.0.1 host=10.0.0.1 port=56322 dbname=postgres", "duplicate")

    def test_strict_values_i6(self):
        self.bad("postgresql://127.0.0.1:56322/postgres?sslmode=require", "sslmode")
        self.bad("postgresql://127.0.0.1:56322/postgres?connect_timeout=1e3", "connect_timeout")
        self.bad("postgresql://127.0.0.1:56322/postgres?application_name=a%20b", "percent-encoding")
        self.bad("postgresql://127.0.0.1:５６３２２/postgres", "port invalid")
        self.bad("host=127.0.0.1 port=５６３２２ dbname=postgres", "port invalid")

    def test_control_chars_backslash_percent_i6(self):
        self.bad("postgresql://127.0.0.1:56322/postgres\x00", "control characters")
        self.bad("host=127.0.0.1\nhostaddr=10.0.0.1 port=56322 dbname=postgres", "control characters")
        self.bad("host=127.0.0.1 port=56322 dbname=post\\ gres", "backslash")
        self.bad("postgresql://127.0.0.1:56322/post\\gres", "backslash")
        self.bad("postgresql://u:hunter2%40x@127.0.0.1:56322/postgres", "percent-encoding")
        self.bad("postgresql://127.0.0.1:56322/postgres%3Fhost%3Dx", "percent-encoding")
        self.bad("postgresql://127.0.0.1:56322/postgres#frag", "fragment")

    def test_multi_host_and_socket(self):
        self.bad("postgresql://127.0.0.1:56322,10.0.0.1:5432/postgres", "multi-host")
        self.bad("host=127.0.0.1,10.0.0.1 port=56322 dbname=postgres", "multi-host")
        self.bad("postgresql:///postgres?host=/tmp", "refused")
        self.bad("postgresql://%2Ftmp:56322/postgres", "percent-encoding")
        self.bad("host=/var/run/postgresql port=56322 dbname=postgres", "unix socket")
        self.bad("mysql://127.0.0.1:56322/postgres", "scheme")

    def test_libpq_env_overrides_b3_i6(self):
        for k in rx.LIBPQ_OVERRIDE_ENV:
            with self.assertRaises(rx.ValidationError):
                rx.assert_no_libpq_env_overrides({k: ""})  # presence, even empty
        self.assertEqual(len(rx.LIBPQ_OVERRIDE_ENV), 16)
        rx.assert_no_libpq_env_overrides({})
        self.bad("postgresql://127.0.0.1:56322/postgres", "PGHOSTADDR", environ={"PGHOSTADDR": "192.0.2.1"})
        self.assertEqual(rx.assert_isolated_local_target_dsn("postgresql://127.0.0.1:56322/postgres", POLICY,
                                                             check_env=False)["port"], 56322)

    def test_execute_checks_libpq_env(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = rx._cmd_execute(["--policy", str(POLICY_PATH)], environ={"PGHOST": "x"})
        self.assertEqual(code, 2)
        self.assertIn("libpq environment overrides present: PGHOST", out.getvalue())



# --------------------------------------------------------------------------- GPT-6.3-Astra re-check fixes

EXPANSION_KEYS = ("gclid", "referrer", "visitor", "fullAddress")
ATTR_TABLES = ("public.leads", "public.tours", "public.tour_bookings")


def expanded_policy(key, only_safe_list=False):
    p = policy()
    p["safe_json_reconstruction_keys"].append(key)
    if not only_safe_list:
        for t in ATTR_TABLES:
            spec = entry(p, t)["source_side_transforms"]["attribution"]
            spec["allowed_keys"].append(key)
            spec["key_types"][key] = "string|null"
            spec["sql"] = rx.json_reconstruction_sql("attribution", spec["allowed_keys"], 200)
    return p


class PinnedAttributionKeysA4(unittest.TestCase):
    def test_pinned_constant(self):
        self.assertEqual(rx.PINNED_SAFE_JSON_RECONSTRUCTION_KEYS, frozenset({"source", "medium", "campaign"}))
        self.assertEqual(set(POLICY["safe_json_reconstruction_keys"]), rx.PINNED_SAFE_JSON_RECONSTRUCTION_KEYS)

    def test_policy_expansion_rejected_by_validate_policy(self):
        for key in EXPANSION_KEYS:
            for only in (True, False):
                with self.assertRaises(rx.ValidationError) as cm:
                    rx.validate_policy(expanded_policy(key, only_safe_list=only))
                self.assertIn("PINNED_SAFE_JSON_RECONSTRUCTION_KEYS", str(cm.exception), key)
        p = policy()
        p["safe_json_reconstruction_keys"] = []
        with self.assertRaisesRegex(rx.ValidationError, "non-empty"):
            rx.validate_policy(p)

    def test_validate_json_reconstruction_rejects_each_list(self):
        session_rx = rx.re.compile(POLICY["session_identifier_guard"]["pattern"])
        column_rx = rx.re.compile(POLICY["column_regex_guard"]["pattern"])
        lax = dict(policy(), safe_json_reconstruction_keys=["source", "medium", "campaign"] + list(EXPANSION_KEYS))
        for key in EXPANSION_KEYS:
            spec = copy.deepcopy(entry(POLICY, "public.leads")["source_side_transforms"]["attribution"])
            spec["allowed_keys"].append(key)
            spec["key_types"][key] = "string|null"
            spec["sql"] = rx.json_reconstruction_sql("attribution", spec["allowed_keys"], 200)
            errs = rx.validate_json_reconstruction("public.leads", "attribution", spec, lax, session_rx, column_rx)
            self.assertTrue(any(f"reconstructed key {key} is not in the code-pinned" in e for e in errs), errs)

    def test_policy_expansion_rejected_by_compile_extract_plan(self):
        for key in EXPANSION_KEYS:
            pb = json.dumps(expanded_policy(key)).encode()
            rec = approval(policy_sha256=rx.policy_sha256(pb))
            with self.assertRaisesRegex(rx.ValidationError, "PINNED_SAFE_JSON_RECONSTRUCTION_KEYS"):
                rx.compile_extract_plan(pb, rec, now=NOW, hmac_key=KEY)
            # independent of validate_policy: the plan re-checks the pinned set itself
            with mock.patch.object(rx, "validate_policy", lambda *a, **k: None):
                with self.assertRaisesRegex(rx.ValidationError, "PINNED_SAFE_JSON_RECONSTRUCTION_KEYS"):
                    rx.compile_extract_plan(pb, rec, now=NOW, hmac_key=KEY)

    def test_policy_expansion_rejected_by_row_validator(self):
        for key in EXPANSION_KEYS:
            p = expanded_policy(key)
            with self.assertRaises(rx.ValidationError) as cm:
                rx.validate_extracted_rows("public.leads", [lead_row(attribution={"source": "g", key: "x"})], p, 10)
            self.assertIn("PINNED_SAFE_JSON_RECONSTRUCTION_KEYS", str(cm.exception))
            self.assertIn("abort_run_write_nothing", str(cm.exception))

    def test_policy_expansion_rejected_by_dataset_validator(self):
        p = expanded_policy("gclid")
        pb = json.dumps(p).encode()
        rec = approval(tables=DS_TABLES, property_ids=[PROP, PROP2], policy_sha256=rx.policy_sha256(pb))
        with self.assertRaisesRegex(rx.ValidationError, "PINNED_SAFE_JSON_RECONSTRUCTION_KEYS"):
            rx.validate_extracted_dataset_bytes(json.dumps(dataset()).encode(), pb, json.dumps(rec).encode(),
                                                now=NOW, hmac_key=KEY)


def acct_row(**over):
    row = {"id": "77777777-7777-4777-8777-777777777777", "org_id": ORG, "property_id": PROP,
           "platform": "google_ads", "account_id": "123-456-7890", "account_name": "Maple Ads",
           "account_timezone": "America/Los_Angeles", "currency": "USD", "is_active": False,
           "created_at": TS, "updated_at": TS}
    row.update(over)
    return row


def ga4_row(**over):
    row = {"property_id": PROP, "account_id": "properties/12345678", "day": "2026-12-01", "channel": "Organic Search",
           "sessions": 10, "engaged_sessions": 5, "key_events": 1, "timezone": "America/Los_Angeles",
           "job_id": "99999999-9999-4999-8999-999999999999"}
    row.update(over)
    return row


def fmp_row(**over):
    row = {"id": "88888888-8888-4888-8888-888888888888", "property_id": PROP, "channel_id": "google_ads",
           "campaign_id": "customers/1234567890", "campaign_name": "Spring Promo", "source_account_id": "123-456-7890",
           "date": "2026-12-01", "impressions": 100, "clicks": 3, "conversions": 1, "spend": 12.5,
           "currency_code": "USD", "created_at": TS}
    row.update(over)
    return row


class ProviderIdAndContentScanA5(unittest.TestCase):
    def ok(self, rows, table):
        return rx.validate_extracted_rows(table, rows, POLICY, 10)

    def bad(self, rows, table, needle):
        with self.assertRaises(rx.ValidationError) as cm:
            self.ok(rows, table)
        self.assertIn(needle, str(cm.exception))
        return str(cm.exception)

    def test_blanket_column_exemption_removed(self):
        self.assertFalse(hasattr(rx, "PHONE_SCAN_EXEMPT_COLUMNS"))
        self.assertEqual(len(rx.PROVIDER_ID_COLUMNS), 4)

    def test_valid_provider_ids_accepted(self):
        self.assertNotIn("[0-9]{6,20})$", rx.PROVIDER_ID_RE.pattern.replace("customers/[0-9]{6,20}", ""))
        for v in ("act_1234567890", "customers/1234567890"):
            self.ok([acct_row(account_id=v)], "public.ad_account_connections")
        self.ok([acct_row(account_id="123-456-7890", platform="google_ads")], "public.ad_account_connections")
        for v in ("properties/12345678",):
            self.ok([ga4_row(account_id=v)], "private.ga4_daily_traffic")
        for v in ("123-456-7890", "act_1234567890", "customers/1234567890", None):
            self.ok([fmp_row(source_account_id=v)], "public.fact_marketing_performance")  # channel google_ads

    def test_bare_phone_rejected_unless_authorized_important1(self):
        # A bare digit string is indistinguishable from a phone number: refused in EVERY provider column ...
        msg = self.bad([acct_row(account_id="2125550123")], "public.ad_account_connections", "phone number")
        self.assertNotIn("2125550123", msg)
        self.bad([ga4_row(account_id="2125550123")], "private.ga4_daily_traffic", "phone number")
        self.bad([fmp_row(source_account_id="2125550123")], "public.fact_marketing_performance", "phone number")
        self.bad([fmp_row(campaign_id="2125550123")], "public.fact_marketing_performance", "phone number")
        # ... and allowed ONLY when it is an exact, pre-authorized provider ID.
        rx.validate_extracted_rows("public.ad_account_connections", [acct_row(account_id="2125550123")], POLICY,
                                   10, authorized_provider_ids={"2125550123"})
        rx.validate_extracted_rows("public.fact_marketing_performance", [fmp_row(campaign_id="2125550123")],
                                   POLICY, 10, authorized_provider_ids=["2125550123"])
        with self.assertRaisesRegex(rx.ValidationError, "phone number"):
            rx.validate_extracted_rows("public.ad_account_connections", [acct_row(account_id="2125550123")],
                                       POLICY, 10, authorized_provider_ids={"2125550124"})
        # the authorization is per provider column: the same value in a free-text column is still scanned
        with self.assertRaisesRegex(rx.ValidationError, "phone number"):
            rx.validate_extracted_rows("public.ad_account_connections", [acct_row(account_name="2125550123")],
                                       POLICY, 10, authorized_provider_ids={"2125550123"})
        for bad_ids in ("2125550123", b"2125550123", {"2125550123": 1}, [2125550123], [""]):
            with self.assertRaisesRegex(rx.ValidationError, "authorized_provider_ids"):
                rx.validate_extracted_rows("public.ad_account_connections", [acct_row()], POLICY, 10,
                                           authorized_provider_ids=bad_ids)

    def test_google_ads_dashed_id_platform_bound_important1(self):
        dashed = "212-555-0123"
        self.ok([acct_row(account_id=dashed, platform="google_ads")], "public.ad_account_connections")
        self.ok([fmp_row(source_account_id=dashed, channel_id="google_ads")], "public.fact_marketing_performance")
        self.ok([fmp_row(campaign_id="123-456-7890", channel_id="google_ads")], "public.fact_marketing_performance")
        for plat in ("meta_ads", "GOOGLE_ADS", None):
            self.bad([acct_row(account_id=dashed, platform=plat)], "public.ad_account_connections", "phone number")
            self.bad([fmp_row(source_account_id=dashed, channel_id=plat)], "public.fact_marketing_performance",
                     "phone number")
        # the dashed form is never exempt on GA4 (no google_ads platform column)
        self.bad([ga4_row(account_id=dashed)], "private.ga4_daily_traffic", "phone number")
        self.assertTrue(rx.is_exempt_provider_id("public.ad_account_connections", "account_id", "123-456-7890",
                                                 {"platform": "google_ads"}))
        self.assertFalse(rx.is_exempt_provider_id("public.ad_account_connections", "account_id", "123-456-7890",
                                                  {"platform": "meta_ads"}))
        self.assertFalse(rx.is_exempt_provider_id("public.ad_account_connections", "account_id", "2125550123", {}))

    def _ds_with_account(self, account_id, platform):
        ds = dataset()
        ds["public.ad_account_connections"] = [acct_row(account_id=account_id, platform=platform)]
        tables = DS_TABLES + ["public.ad_account_connections"]
        rec = approval(tables=tables, property_ids=[PROP, PROP2])
        return json.dumps(ds).encode(), json.dumps(rec).encode()

    def _validate_ds(self, account_id, platform, authorized):
        ds, rec = self._ds_with_account(account_id, platform)
        return rx.validate_extracted_dataset_bytes(ds, POLICY_BYTES, rec, now=NOW, hmac_key=KEY,
                                                   authorized_provider_ids=authorized)

    def test_dataset_passes_authorized_provider_ids_important1(self):
        """Minor M1 / Important I1: the dataset boundary forwards authorized_provider_ids, which may ONLY hold
        bare ASCII digit strings, and a dashed ID is licensed solely by the google_ads row binding."""
        bare = "2125550123"
        # no authorization / wrong authorization: the bare value is phone-shaped and refused
        for authorized in (None, {"9998887776"}):
            with self.assertRaisesRegex(rx.ValidationError, "phone number", msg=authorized) as cm:
                self._validate_ds(bare, "meta_ads", authorized)
            self.assertNotIn(bare, str(cm.exception))
            self.assertIn("abort_run_write_nothing", str(cm.exception))
        # non-bare-digit authorization entries are refused outright (never pre-authorized)
        for authorized in ({"123-456-7890"}, {"call (212) 555-0123"}, {bare, "123-456-7890"}, {"+12125550123"},
                           {"\u0662\u0661\u0662\u0665\u0665\u0665\u0660\u0661\u0662\u0663"}, {"12345"},
                           {bare + "\n"}):
            with self.assertRaisesRegex(rx.ValidationError, "bare ASCII digit", msg=authorized):
                self._validate_ds(bare, "meta_ads", authorized)
        # exact bare authorization passes
        out = self._validate_ds(bare, "meta_ads", {bare})
        self.assertEqual(out["status"], "valid")
        # a dashed ID on a meta_ads row is refused even when the caller tries to authorize it ...
        with self.assertRaisesRegex(rx.ValidationError, "bare ASCII digit"):
            self._validate_ds("123-456-7890", "meta_ads", {"123-456-7890"})
        with self.assertRaisesRegex(rx.ValidationError, "phone number"):
            self._validate_ds("123-456-7890", "meta_ads", {bare})
        with self.assertRaisesRegex(rx.ValidationError, "bare ASCII digit"):
            rx.validate_extracted_rows("public.ad_account_connections",
                                       [acct_row(account_id="123-456-7890", platform="meta_ads")], POLICY, 10,
                                       authorized_provider_ids={"123-456-7890"})
        self.assertFalse(rx.is_exempt_provider_id("public.ad_account_connections", "account_id", "123-456-7890",
                                                  {"platform": "meta_ads"}, frozenset({"123-456-7890"})))
        # ... and is accepted ONLY through the google_ads platform binding
        self.assertEqual(self._validate_ds("123-456-7890", "google_ads", None)["status"], "valid")

    def test_phone_shaped_provider_values_rejected(self):
        for v in ("call (212) 555-0123", "+12125550123", "act_1 212-555-0123", "(212) 555-0123"):
            msg = self.bad([acct_row(account_id=v)], "public.ad_account_connections", "phone number")
            self.assertNotIn(v, msg)
        self.bad([ga4_row(account_id="+12125550123")], "private.ga4_daily_traffic", "phone number")
        self.bad([fmp_row(source_account_id="tel +1 415 555 0123")], "public.fact_marketing_performance",
                 "phone number")
        self.bad([fmp_row(campaign_id="+12125550123")], "public.fact_marketing_performance", "phone number")
        # the exemption is per (table, column): the same value elsewhere is scanned
        self.bad([acct_row(account_name="2125550123")], "public.ad_account_connections", "phone number")

    def test_compact_phones_on_text_columns(self):
        for v in ("+12125550123", "2125550123", "call 2125550123 now", "+442071838750"):
            self.bad([lead_row(source=v)], "public.leads", "phone number")
        for v in ("website", "Zillow", "2026-12-01", "Spring 2026", "123456789", "id_2125550123"):
            self.ok([lead_row(source=v)], "public.leads")
        self.ok([lead_row(phone="+15550101234")], "public.leads")  # strict synthetic phone, exempt

    def test_attribution_values_content_scanned(self):
        for attr, needle in (({"campaign": "(212) 555-0123"}, "phone number"),
                             ({"source": "+12125550123"}, "phone number"),
                             ({"medium": "2125550123"}, "phone number"),
                             ({"source": "https://example.com/landing?gclid=abc"}, "URL with credentials or query"),
                             ({"source": "postgres://u:p@db.example.com/x"}, "URL with credentials"),
                             ({"campaign": '{"visitor": "v1"}'}, "serialized JSON"),
                             ({"campaign": '["a", "b"]'}, "serialized JSON"),
                             ({"campaign": "sk_live_ABCDEF1234567890"}, "raw credential"),
                             ({"campaign": "jane@example.com"}, "non-.invalid email")):
            for table, row in (("public.leads", lead_row(attribution=attr)),
                               ("public.tours", tour_row(attribution=attr)),
                               ("public.tour_bookings", booking_row(attribution=attr))):
                msg = self.bad([row], table, needle)
                self.assertIn("attribution", msg)
        self.ok([lead_row(attribution={"source": "google", "medium": "cpc", "campaign": "Spring 2026"})],
                "public.leads")


class DynamicDdlTargetsA6(unittest.TestCase):
    def test_target_resolution(self):
        """Closed allowlist: only ONE literal ALTER TABLE <literal table> statement reports its table; every
        other unproven dynamic DDL is the fail-closed [None]."""
        for expr, want in (("format('alter table %I add column x text', tbl)", [[None]]),
                           ("format('alter table public.%I add column x text', tbl)", [[None]]),
                           ("'alter table ' || quote_ident(tbl) || ' add column x text'", [[None]]),
                           ("'alter table leads add column x text'", [["public.leads"]]),
                           ("'ALTER TABLE IF EXISTS ONLY Leads DROP COLUMN x'", [["public.leads"]]),
                           ("'alter table private.ga4_daily_traffic add column x int'",
                            [["private.ga4_daily_traffic"]]),
                           ("'create table if not exists leads_copy (id uuid)'", [[None]]),
                           ("'drop table leads'", [[None]])):
            self.assertEqual(_scan(f"begin execute {expr}; end"), want, expr)

    def test_scan_dynamic_records_unknown_and_unqualified(self):
        sink = []
        sql = """do $$ declare t text := 'leads'; begin
          execute format('alter table %I add column ssn text', t);
          execute 'alter table leads add column email2 text';
          execute format('alter table %I add constraint f foreign key (a) references public.properties(id)', t);
          execute format('alter table public.%I enable row level security', t);
        end $$;"""
        rx._strip_sql(sql, sink)
        # no variable folding: a %I target is the fail-closed None; the literal ALTER reports public.leads
        self.assertEqual(sink, [[None], ["public.leads"], [None]])

    @unittest.skipUnless(MIGRATIONS.is_dir(), "migrations not present")
    def test_unknown_target_fails_closed_in_validate_policy(self):
        real = rx.parse_migration_schema(MIGRATIONS)

        def fake(_):
            out = copy.deepcopy(real)
            out["unresolved_ddl"].append({"table": None, "kind": "dynamic_execute_ddl", "file": "x.sql"})
            return out
        with mock.patch.object(rx, "parse_migration_schema", fake):
            with self.assertRaises(rx.ValidationError) as cm:
                rx.validate_policy(POLICY, migrations_dir=MIGRATIONS)
        self.assertIn("x.sql: dynamic schema-changing DDL targets a table that cannot be resolved", str(cm.exception))

        def fake_unqualified(_):
            out = copy.deepcopy(real)
            sink = []
            rx._strip_sql("do $$ begin execute 'alter table leads add column ssn text'; end $$;", sink)
            out["unresolved_ddl"].extend({"table": n, "kind": "dynamic_execute_ddl", "file": "y.sql"}
                                         for names in sink for n in names)
            return out
        with mock.patch.object(rx, "parse_migration_schema", fake_unqualified):
            with self.assertRaisesRegex(rx.ValidationError, "public.leads: allowlisted table has unresolved_ddl"):
                rx.validate_policy(POLICY, migrations_dir=MIGRATIONS)

    @unittest.skipUnless(MIGRATIONS.is_dir(), "migrations not present")
    def test_live_migrations_clean(self):
        files = [p for p in MIGRATIONS.glob("*.sql") if p.name != "seed.sql"]
        self.assertGreaterEqual(len(files), 337)
        s = rx.parse_migration_schema(MIGRATIONS)
        dyn = [u for u in s["unresolved_ddl"] if u["kind"] == "dynamic_execute_ddl"]
        self.assertEqual([u for u in dyn if u["table"] is None], [])
        self.assertEqual({u["table"] for u in dyn}, {"public.fact_marketing_extended"})
        m = rx.validate_policy(POLICY, migrations_dir=MIGRATIONS)["migrations"]
        self.assertEqual(m["unresolved_ddl_allowlisted_hits"], [])


class CompositeFkA7(unittest.TestCase):
    def _with_fk(self, match_type, nullable=True, has_default=False):
        real = rx.parse_migration_schema(MIGRATIONS)

        def fake(_):
            out = copy.deepcopy(real)
            info = out["tables"]["public.leads"]
            info["columns"]["ghost_unit_id"] = {"type": "uuid", "raw_type": "uuid", "nullable": nullable,
                                                "has_non_null_default": has_default}
            info["fks"]["leads_ghost_owner"] = (("ghost_unit_id", "property_id"), "public.property_units",
                                                ("id", "property_id"), match_type)
            return out
        return mock.patch.object(rx, "parse_migration_schema", fake)

    @unittest.skipUnless(MIGRATIONS.is_dir(), "migrations not present")
    def test_match_simple_nullable_no_default_passes(self):
        with self._with_fk("SIMPLE"):
            rx.validate_policy(POLICY, migrations_dir=MIGRATIONS)

    @unittest.skipUnless(MIGRATIONS.is_dir(), "migrations not present")
    def test_match_full_partial_or_default_fails_closed(self):
        for kw in ({"match_type": "FULL"}, {"match_type": "PARTIAL"},
                   {"match_type": "SIMPLE", "has_default": True}, {"match_type": "SIMPLE", "nullable": False}):
            with self._with_fk(**kw):
                with self.assertRaises(rx.ValidationError) as cm:
                    rx.validate_policy(POLICY, migrations_dir=MIGRATIONS)
            self.assertIn("composite FK leads_ghost_owner -> public.property_units", str(cm.exception), kw)

    @unittest.skipUnless(MIGRATIONS.is_dir(), "migrations not present")
    def test_live_fk_shape_preserved(self):
        t = rx.parse_migration_schema(MIGRATIONS)["tables"]
        for name, fk in t["public.property_units"]["fks"].items():
            self.assertEqual(len(fk), 4, name)
            self.assertIn(fk[3], ("SIMPLE", "FULL", "PARTIAL"))
        for col in t["public.leads"]["columns"].values():
            self.assertIn("has_non_null_default", col)

    def test_parser_match_type_and_defaults(self):
        sql = """
        create table public.p (id uuid primary key, k text);
        create table public.c (
          id uuid primary key default gen_random_uuid(),
          a uuid, b text default 'x', d text default null, n int default null not null,
          e int generated always as identity, s bigserial,
          constraint c_ab foreign key (a, b) references public.p (id, k) match full,
          constraint c_ad foreign key (a, d) references public.p (id, k) on delete cascade
        );
        alter table public.c alter column d set default now();
        alter table public.c alter column b drop default;
        alter table public.c add column z uuid references public.p (id) match simple;
        """
        s = parse_sql_in_memory(sql)
        c = s["tables"]["public.c"]
        self.assertEqual(c["fks"]["c_ab"], (("a", "b"), "public.p", ("id", "k"), "FULL"))
        self.assertEqual(c["fks"]["c_ad"], (("a", "d"), "public.p", ("id", "k"), "SIMPLE"))
        self.assertEqual(c["fks"]["c_z_fkey"], (("z",), "public.p", ("id",), "SIMPLE"))
        cols = c["columns"]
        self.assertTrue(cols["id"]["has_non_null_default"])
        self.assertFalse(cols["a"]["has_non_null_default"])
        self.assertFalse(cols["b"]["has_non_null_default"])  # dropped
        self.assertTrue(cols["d"]["has_non_null_default"])  # set default now()
        self.assertFalse(cols["n"]["has_non_null_default"])
        self.assertFalse(cols["n"]["nullable"])
        self.assertTrue(cols["e"]["has_non_null_default"])
        self.assertTrue(cols["s"]["has_non_null_default"])


class DatasetBytesBoundaryA8(unittest.TestCase):
    def rec(self):
        return approval(tables=DS_TABLES, property_ids=[PROP, PROP2])

    def test_bytes_boundary_valid_and_strict(self):
        out = rx.validate_extracted_dataset_bytes(json.dumps(dataset()).encode(), POLICY_BYTES,
                                                  bytearray(json.dumps(self.rec()).encode()), now=NOW, hmac_key=KEY)
        self.assertEqual(out["status"], "valid")
        self.assertIs(out["strict_json_decoded"], True)

    def test_non_bytes_inputs_refused(self):
        ds, rec = json.dumps(dataset()).encode(), json.dumps(self.rec()).encode()
        for args in ((dataset(), POLICY_BYTES, rec), (ds, POLICY, rec), (ds, POLICY_BYTES, self.rec()),
                     (json.dumps(dataset()), POLICY_BYTES, rec)):
            with self.assertRaisesRegex(rx.ValidationError, "must be raw bytes"):
                rx.validate_extracted_dataset_bytes(*args, now=NOW, hmac_key=KEY)

    def test_duplicate_keys_rejected_in_all_three(self):
        ds = json.dumps(dataset()).encode()
        dup_ds = ds[:-1] + b', "public.leads": []}'
        rec = json.dumps(self.rec()).encode()
        dup_rec = rec[:-1] + b', "approval_id": "' + APPROVAL_ID.encode() + b'"}'
        dup_policy = POLICY_BYTES.replace(b"{", b'{"inert_draft_only": true, ', 1)
        self.assertNotEqual(dup_policy, POLICY_BYTES)
        for args in ((dup_ds, POLICY_BYTES, rec), (ds, POLICY_BYTES, dup_rec), (ds, dup_policy, rec)):
            with self.assertRaisesRegex(rx.ValidationError, "duplicate JSON object key"):
                rx.validate_extracted_dataset_bytes(*args, now=NOW, hmac_key=KEY)
        with self.assertRaisesRegex(rx.ValidationError, "duplicate JSON object key"):
            rx.validate_extracted_dataset(dup_ds, POLICY_BYTES, rec, now=NOW, hmac_key=KEY)

    def test_predecoded_dict_requires_explicit_flag(self):
        with self.assertRaisesRegex(rx.ValidationError, "allow_predecoded_dict=True"):
            rx.validate_extracted_dataset(dataset(), POLICY_BYTES, self.rec(), now=NOW, hmac_key=KEY)
        out = rx.validate_extracted_dataset(dataset(), POLICY_BYTES, self.rec(), now=NOW, hmac_key=KEY,
                                            allow_predecoded_dict=True)
        self.assertIs(out["strict_json_decoded"], False)
        out = rx.validate_extracted_dataset(json.dumps(dataset()).encode(), POLICY_BYTES,
                                            json.dumps(self.rec()).encode(), now=NOW, hmac_key=KEY)
        self.assertIs(out["strict_json_decoded"], True)


class SinglePolicyParseA10(unittest.TestCase):
    def count_policy_parses(self, fn):
        real, calls = rx.loads_strict, []

        def counting(data, what="JSON"):
            if isinstance(data, (bytes, bytearray)) and bytes(data) == POLICY_BYTES:
                calls.append(what)
            return real(data, what)
        with mock.patch.object(rx, "loads_strict", counting):
            fn()
        return len(calls)

    def test_compile_extract_plan_parses_policy_bytes_once(self):
        n = self.count_policy_parses(lambda: rx.compile_extract_plan(POLICY_BYTES, approval(), now=NOW, hmac_key=KEY))
        self.assertEqual(n, 1)
        n = self.count_policy_parses(lambda: rx.compile_extract_plan(POLICY, approval(), policy_bytes=POLICY_BYTES,
                                                                     now=NOW, hmac_key=KEY))
        self.assertEqual(n, 1)

    def test_dataset_and_approval_parse_policy_bytes_once(self):
        rec = approval(tables=DS_TABLES, property_ids=[PROP, PROP2])
        n = self.count_policy_parses(lambda: rx.validate_extracted_dataset_bytes(
            json.dumps(dataset()).encode(), POLICY_BYTES, json.dumps(rec).encode(), now=NOW, hmac_key=KEY))
        self.assertEqual(n, 1)
        n = self.count_policy_parses(lambda: rx.validate_approval_record(approval(), None, POLICY_BYTES, now=NOW,
                                                                         hmac_key=KEY))
        self.assertEqual(n, 1)

    def test_verified_policy_mismatch_refused(self):
        vp = rx._VerifiedPolicy.from_bytes(POLICY_BYTES)
        self.assertEqual(vp.sha256, rx.policy_sha256(POLICY_BYTES))
        with self.assertRaisesRegex(rx.ValidationError, "do not match the verified policy"):
            rx.compile_extract_plan(vp, approval(), policy_bytes=POLICY_BYTES + b" ", now=NOW, hmac_key=KEY)
        p = policy()
        p["execution_enabled"] = True
        with self.assertRaisesRegex(rx.ValidationError, "does not match the exact policy_bytes"):
            rx._VerifiedPolicy.from_bytes(POLICY_BYTES, p)


class DsnPercentA11(unittest.TestCase):
    def test_percent_anywhere_rejected(self):
        for dsn in ("postgresql://127.0.0.1:56322/postgres?application_name=%61",
                    "postgresql://127.0.0.1:56322/postgres?sslmode=%64isable",
                    "postgresql://postgres:pa%25ss@127.0.0.1:56322/postgres",
                    "host=127.0.0.1 port=56322 dbname=postgres password=a%62c",
                    "host=127.0.0.1 port=56322 dbname=postgres application_name='x%y'"):
            with self.assertRaises(rx.ValidationError) as cm:
                rx.assert_isolated_local_target_dsn(dsn, POLICY, environ={})
            self.assertIn("percent-encoding anywhere", str(cm.exception))
            self.assertNotIn("%6", str(cm.exception))
        rx.assert_isolated_local_target_dsn("postgresql://127.0.0.1:56322/postgres?sslmode=disable", POLICY,
                                            environ={})

class CliTests(unittest.TestCase):
    def test_execute_fail_closed(self):
        code, out = run_cli(["execute", "--policy", str(POLICY_PATH), "--target-dsn-env", "REALDATA_TARGET_DSN"])
        self.assertEqual(code, 2)
        self.assertEqual(json.loads(out)["status"], "blocked")

    def test_execute_refuses_inline_secret_without_echo(self):
        code, out = run_cli(["execute", "--target-dsn", "postgresql://u:hunter2@127.0.0.1:56322/postgres"])
        self.assertEqual(code, 2)
        self.assertNotIn("hunter2", out)
        code, out = run_cli(["execute", "--salt-env", "lower-case-not-a-name"])
        self.assertEqual(code, 2)

    @needs_write
    def test_execute_blocked_even_if_flags_flipped_m6c(self):
        p = policy()
        p["inert_draft_only"] = False
        p["execution_enabled"] = True
        with tempfile.TemporaryDirectory() as t:
            path = Path(t) / "flipped-policy.json"
            path.write_text(json.dumps(p))
            code, out = run_cli(["execute", "--policy", str(path)])
        self.assertEqual(code, 2)
        report = json.loads(out)
        self.assertEqual(report["status"], "blocked")
        self.assertNotIn("policy inert_draft_only is true (or unreadable)", report["reasons"])
        self.assertNotIn("policy execution_enabled is false (or unreadable)", report["reasons"])
        self.assertTrue(any("not implemented" in r for r in report["reasons"]))

    def test_validate_policy_missing_file(self):
        code, _ = run_cli(["validate-policy", "--policy", str(REPO / "does-not-exist.json")])
        self.assertEqual(code, 1)

    @needs_write
    def test_init_template_never_overwrites_and_does_not_validate(self):
        with tempfile.TemporaryDirectory() as t:
            out = Path(t) / "approval.json"
            code, _ = run_cli(["init-approval-template", "--policy", str(POLICY_PATH), "--out", str(out)])
            self.assertEqual(code, 0)
            self.assertEqual(out.stat().st_mode & 0o777, 0o600)
            before = out.read_bytes()
            code, _ = run_cli(["init-approval-template", "--policy", str(POLICY_PATH), "--out", str(out)])
            self.assertEqual(code, 1)
            self.assertEqual(out.read_bytes(), before)
            code, _ = run_cli(["validate-approval", "--policy", str(POLICY_PATH), "--approval", str(out)])
            self.assertEqual(code, 1)

    @needs_write
    def test_cli_validate_approval_and_plan(self):
        rec = approval(expires_at=(datetime.now(timezone.utc) + timedelta(days=2)).isoformat(),
                       approved_at=datetime.now(timezone.utc).isoformat(), sign=False)
        rec["signature"] = {"method": "hmac-sha256", "value": rx.sign_approval(rec, KEY)}
        with tempfile.TemporaryDirectory() as t:
            path = Path(t) / "approval.json"
            path.write_text(json.dumps(rec))
            env = "REALDATA_TEST_HMAC_KEY_UNITTEST"
            with mock.patch.dict(os.environ, {env: KEY.decode()}):
                code, out = run_cli(["validate-approval", "--policy", str(POLICY_PATH), "--approval", str(path),
                                     "--require-signature", "--hmac-key-env", env])
                self.assertEqual(code, 0, out)
                self.assertNotIn(KEY.decode(), out)
                self.assertEqual(json.loads(out)["status"], "authorized_verified")
                code, out = run_cli(["plan", "--policy", str(POLICY_PATH), "--approval", str(path),
                                     "--require-signature", "--hmac-key-env", env,
                                     "--allowed-approvers", "Jordan Owner,Backup Owner"])
                self.assertEqual(code, 0, out)
                self.assertTrue(json.loads(out)["dry_run"])
                code, out = run_cli(["plan", "--policy", str(POLICY_PATH), "--approval", str(path),
                                     "--hmac-key-env", env, "--allowed-approvers", "Someone Else"])
                self.assertEqual(code, 1)
                self.assertIn("not in allowed_approvers", out)
            # missing --hmac-key-env variable fails closed (never silently unverified)
            code, out = run_cli(["validate-approval", "--policy", str(POLICY_PATH), "--approval", str(path),
                                 "--hmac-key-env", env])
            self.assertEqual(code, 1)
            self.assertIn("unset or empty", out)



# --------------------------------------------------------------------------- GPT-6.3-Astra final surgical fixes

UNRESOLVED_MSG = "dynamic schema-changing DDL targets a table that cannot be resolved"
LEADS_MSG = "public.leads: allowlisted table has unresolved_ddl"


def _scan(body):
    sink = []
    rx._scan_dynamic(body, sink)
    return sink


def _expected_rejection(sink):
    """The validate_policy message a dynamic EXECUTE recording must produce: an unresolved (None) target is
    rejected as unresolvable, a known public.leads target as an allowlisted-table hit."""
    return UNRESOLVED_MSG if any(None in names for names in sink) else LEADS_MSG


class DynamicDdlBypassImportant2(unittest.TestCase):
    """Important #2: concatenated / multi-target / non-allowlisted dynamic ALTER fail closed."""

    BYPASSES = {
        "concat_name": "EXECUTE 'ALTER TABLE lea' || 'ds ADD COLUMN x int';",
        "multi_drop": "EXECUTE 'DROP TABLE foo, leads';",
        "set_default": "EXECUTE format('ALTER TABLE %I ALTER x SET DEFAULT 1', tbl);",
    }

    def scan(self, stmt):
        return _scan(stmt)

    def test_scan_records_fail_closed_targets(self):
        self.assertEqual(self.scan(self.BYPASSES["concat_name"]), [[None]])
        self.assertEqual(self.scan(self.BYPASSES["multi_drop"]), [[None]])
        self.assertEqual(self.scan(self.BYPASSES["set_default"]), [[None]])
        self.assertEqual(self.scan("EXECUTE format('ALTER TABLE %I ALTER COLUMN x SET DEFAULT 1', tbl);"), [[None]])
        self.assertEqual(self.scan("EXECUTE concat('ALTER TABLE lea', 'ds ADD COLUMN x int');"), [[None]])
        self.assertEqual(self.scan("EXECUTE 'DROP TABLE IF EXISTS public.a, private.b CASCADE';"), [[None]])
        self.assertEqual(self.scan("EXECUTE 'DROP TABLE foo, ' || t;"), [[None]])
        self.assertEqual(self.scan("EXECUTE 'ALTER ' || 'TABLE leads ADD COLUMN x int';"), [[None]])
        self.assertEqual(self.scan("EXECUTE 'ALTER TABLE public.leads ALTER COLUMN x TYPE text';"),
                         [["public.leads"]])
        self.assertEqual(self.scan("EXECUTE 'ALTER TABLE ' || quote_ident(t) || ' ENABLE ROW LEVEL SECURITY';"),
                         [[None]])

    def test_safe_alter_allowlist_not_recorded(self):
        for stmt in ("EXECUTE format('alter table public.%I enable row level security', t);",
                     "EXECUTE format('ALTER TABLE %I NO FORCE ROW LEVEL SECURITY', t);",
                     "EXECUTE 'ALTER TABLE public.leads ADD CONSTRAINT c CHECK (x > 0), VALIDATE CONSTRAINT c';",
                     "declare t regclass; begin EXECUTE format('alter table %s add constraint %I check "
                     "((a is null) = (b is null))', t, c); end",
                     "EXECUTE 'ALTER TABLE public.leads OWNER TO postgres';",
                     "EXECUTE 'ALTER TABLE public.leads REPLICA IDENTITY FULL';"):
            self.assertEqual(self.scan(stmt), [], stmt)
        for stmt, want in (("EXECUTE format('alter table public.%I drop constraint %I', t, c);", [[None]]),
                           ("EXECUTE 'ALTER TABLE public.leads ENABLE ROW LEVEL SECURITY, ALTER x SET DEFAULT 1';",
                            [["public.leads"]]),
                           ("EXECUTE 'ALTER TABLE public.leads ADD CONSTRAINT c UNIQUE (x)';", [["public.leads"]]),
                           ("EXECUTE 'ALTER TABLE public.leads ALTER x DROP DEFAULT';", [["public.leads"]])):
            self.assertEqual(self.scan(stmt), want, stmt)

    @unittest.skipUnless(MIGRATIONS.is_dir(), "migrations not present")
    def test_bypasses_rejected_by_validate_policy(self):
        for key, stmt in self.BYPASSES.items():
            sql = f"do $$ declare tbl text := 'leads'; begin {stmt} end $$;"
            with in_memory_migrations({"z_bypass.sql": sql}, include_live=True) as mem:
                with self.assertRaises(rx.ValidationError, msg=key) as cm:
                    rx.validate_policy(POLICY, migrations_dir=mem)
            self.assertIn("z_bypass.sql: " + UNRESOLVED_MSG, str(cm.exception), key)

    @unittest.skipUnless(MIGRATIONS.is_dir(), "migrations not present")
    def test_live_committed_migrations_still_clean(self):
        with in_memory_migrations({}, include_live=True) as mem:
            self.assertGreaterEqual(len(mem.files), 337)
            s = rx.parse_migration_schema(mem)
            m = rx.validate_policy(POLICY, migrations_dir=mem)["migrations"]
        self.assertEqual([u for u in s["unresolved_ddl"] if u["table"] is None], [])
        self.assertEqual({u["table"] for u in s["unresolved_ddl"]}, {"public.fact_marketing_extended"})
        self.assertEqual(m["unresolved_ddl_allowlisted_hits"], [])


class DynamicDdlScannerBypassesI2(unittest.TestCase):
    """Important I2 (v3 re-check): quote/comment-aware EXECUTE boundaries, comments inside dynamic SQL,
    implicit newline / || / concat() literals and complete-action-list proof for dynamic ALTER."""

    BYPASSES = {
        "semicolon_in_literal": "EXECUTE 'SELECT 1; ALTER TABLE leads ADD COLUMN x int';",
        "comment_in_drop_list": "EXECUTE 'DROP TABLE foo /*a*/, leads';",
        "line_comment_in_drop_list": "EXECUTE 'DROP TABLE foo -- a\n, leads';",
        "concat_extra_action": "EXECUTE concat('ALTER TABLE leads ENABLE ROW LEVEL SECURITY', ', ADD COLUMN x int');",
        "implicit_newline_concat": "EXECUTE 'ALTER '\n'TABLE leads ADD COLUMN x int';",
        "implicit_newline_extra_action": "EXECUTE 'ALTER TABLE leads ENABLE ROW LEVEL SECURITY'\n"
                                         "  ', ADD COLUMN x int';",
        "pipe_extra_action": "EXECUTE 'ALTER TABLE leads ENABLE ROW LEVEL SECURITY' || ', ADD COLUMN x int';",
        "format_hole_in_check": "EXECUTE format('ALTER TABLE leads ADD CONSTRAINT c CHECK (%s)', v);",
        "format_hole_after_action": "EXECUTE format('ALTER TABLE leads ENABLE ROW LEVEL SECURITY%s', v);",
        "concat_dynamic_tail": "EXECUTE concat('ALTER TABLE leads ENABLE ROW LEVEL SECURITY', v);",
        "dollar_quoted": "EXECUTE $q$ALTER TABLE leads ADD COLUMN x int$q$;",
        "escape_string": "EXECUTE E'ALTER TABLE leads\\nADD COLUMN x int';",
    }
    KNOWN_TARGET = {"dollar_quoted": [["public.leads"]]}

    def scan(self, stmt):
        return _scan(stmt)

    def test_statement_boundary_is_quote_and_comment_aware(self):
        body = "EXECUTE 'a;b' || $x$c;d$x$ -- e;f\n /* g;h */ ; tail"
        self.assertEqual(body[rx._statement_end(body, 0)], ";")
        self.assertEqual(body[rx._statement_end(body, 0):], "; tail")
        self.assertEqual(rx._statement_end("EXECUTE 'it''s;x'", 0), len("EXECUTE 'it''s;x'"))

    def test_no_string_emulation_machinery(self):
        for name in ("_fold_dynamic_sql", "_fold_format", "_ExprFolder", "_decode_escape_literal",
                     "_decode_unicode_literal", "_dynamic_ddl_targets", "_value_choices", "REGCLASS_HOLE"):
            self.assertFalse(hasattr(rx, name), name)

    def test_scan_detects_every_bypass(self):
        for key, stmt in self.BYPASSES.items():
            self.assertEqual(self.scan(stmt), self.KNOWN_TARGET.get(key, [[None]]), key)

    def test_safe_complete_action_lists_still_clean(self):
        for stmt in ("EXECUTE format('alter table public.%I enable row level security', t);",
                     "EXECUTE 'ALTER TABLE leads ENABLE ROW LEVEL SECURITY';",
                     "EXECUTE 'ALTER TABLE leads ENABLE ROW LEVEL SECURITY' /* ; */ ;",
                     "EXECUTE format('ALTER TABLE leads ADD CONSTRAINT %I CHECK (x > 0)', n);",
                     "declare t regclass; begin "
                     "EXECUTE format('alter table %s add constraint %I check (k ~ ''^[a-z]{1,9}$'')', t, c); end",
                     "EXECUTE format('ALTER TABLE leads OWNER TO %I', r);"):
            self.assertEqual(self.scan(stmt), [], stmt)
        for stmt in ("EXECUTE 'SELECT 1; SELECT 2';",
                     "EXECUTE concat('ALTER TABLE leads ENABLE ROW LEVEL SECURITY', ', ADD COLUMN x int');",
                     "EXECUTE 'ALTER TABLE leads ENABLE ROW LEVEL SECURITY; x';",
                     "EXECUTE format('ALTER TABLE leads OWNER TO %s', r);",
                     "EXECUTE format('ALTER TABLE leads OWNER TO %L', r);"):
            self.assertEqual(self.scan(stmt), [[None]], stmt)

    def test_bypasses_rejected_end_to_end_by_validate_policy(self):
        """In memory (runs under ONECLICK_DRAFT_NO_WRITE=1): each bypass is the only migration."""
        for key, stmt in self.BYPASSES.items():
            sql = f"do $$ declare v text := 'x'; begin {stmt} end $$;"
            with in_memory_migrations({"20260101000000_z_bypass.sql": sql}) as mem:
                with self.assertRaises(rx.ValidationError, msg=key) as cm:
                    rx.validate_policy(POLICY, migrations_dir=mem)
            self.assertIn(_expected_rejection(self.KNOWN_TARGET.get(key, [[None]])), str(cm.exception), key)

    @unittest.skipUnless(MIGRATIONS.is_dir(), "migrations not present")
    def test_bypasses_rejected_alongside_live_migrations(self):
        for key, stmt in self.BYPASSES.items():
            sql = f"do $$ declare v text := 'x'; begin {stmt} end $$;"
            with in_memory_migrations({"z_bypass.sql": sql}, include_live=True) as mem:
                with self.assertRaises(rx.ValidationError, msg=key) as cm:
                    rx.validate_policy(POLICY, migrations_dir=mem)
            self.assertIn(_expected_rejection(self.KNOWN_TARGET.get(key, [[None]])), str(cm.exception), key)


class UnicodeControlTextI4(unittest.TestCase):
    """I4 (v4): every Unicode category C* code point (C0, DEL, C1, Cf bidi/format, Cs surrogate) is a control."""

    def test_has_control_rejects_every_c_category(self):
        for ch in ("\x00", "\x1f", "\x7f", "\u0080", "\u0085", "\u009b", "\u009f", "\u200b", "\u202e", "\u2066",
                   "\ufeff", "\ud800", "\udfff", "\ue000"):
            self.assertTrue(rx._has_control("ab" + ch + "c"), repr(ch))
        for ok in ("plain", "caf\u00e9", "\u65e5\u672c", "a-b_c.d", "\u00a0nbsp"):
            self.assertFalse(rx._has_control(ok), repr(ok))

    def test_extracted_text_with_c1_or_bidi_refused(self):
        for ch in ("\u0085", "\u009b", "\u202e"):
            with self.assertRaises(rx.ValidationError, msg=repr(ch)) as cm:
                rx.validate_extracted_rows("public.leads", [lead_row(status="new" + ch)], POLICY, 10)
            self.assertIn("status: value is not a valid text", str(cm.exception))
            self.assertIn("abort_run_write_nothing", str(cm.exception))


class DynamicDdlV4HardeningI2(unittest.TestCase):
    """I2 (v4): %s / %L table targets, format() conversions, balanced CHECK (...), escapes, string functions,
    variables and quote-aware EXECUTE scanning - all fail closed under the closed allowlist."""

    REGCLASS_OK = ("declare target_table regclass; begin "
                   "execute format('alter table %s add constraint %I check ((a is null) = (b is null))', "
                   "target_table, 'c'); end")

    BYPASSES = {
        # I2-A: %s / %L table targets fed a literal, a text variable or an expression
        "a_literal_target": "EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', 'leads');",
        "a_text_var_target": "declare t text := 'leads'; begin "
                             "EXECUTE format('alter table %s add constraint %I check (true)', t, 'c'); end",
        # I2-B: format() argument substitution / conversions
        "b_whole_statement": "EXECUTE format('%s', 'ALTER TABLE leads ADD COLUMN x int');",
        "b_split_statement": "EXECUTE format('%s %s', 'ALTER TABLE', 'leads ADD COLUMN x int');",
        "b_target_injection": "EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', "
                              "'leads ADD COLUMN x int, ');",
        "b_positional": "EXECUTE format('%2$s %1$s', 'leads ADD COLUMN x int', 'ALTER TABLE');",
        "b_width": "EXECUTE format('%-12sleads ADD COLUMN x int', 'ALTER TABLE');",
        "b_star_width": "EXECUTE format('%*s', 1, 'ALTER TABLE leads ADD COLUMN x int');",
        # I2-C: balanced CHECK (...) and %I-only name slots
        "c_check_then_action": "EXECUTE 'ALTER TABLE leads ADD CONSTRAINT c CHECK (true) "
                               "ADD COLUMN x int DEFAULT (1)';",
        "c_quoted_paren_in_check": "EXECUTE 'ALTER TABLE leads ADD CONSTRAINT c CHECK (x <> '')'') "
                                   "ADD COLUMN y int';",
        "c_s_constraint_name": "EXECUTE format('ALTER TABLE leads ADD CONSTRAINT %s CHECK (true)', n);",
        "c_L_owner": "EXECUTE format('ALTER TABLE leads OWNER TO %L', r);",
        # I2-D: escapes, string functions, variables
        "d_hex_escape": "EXECUTE E'\\x41LTER TABLE leads ADD COLUMN x int';",
        "d_octal_escape": "EXECUTE E'\\101LTER TABLE leads ADD COLUMN x int';",
        "d_u_escape": "EXECUTE E'\\u0041LTER TABLE leads ADD COLUMN x int';",
        "d_U_escape": "EXECUTE E'\\U00000041LTER TABLE leads ADD COLUMN x int';",
        "d_unicode_string": "EXECUTE U&'\\0041LTER TABLE leads ADD COLUMN x int';",
        "d_unicode_uescape": "EXECUTE U&'!0041LTER TABLE leads ADD COLUMN x int' UESCAPE '!';",
        "d_replace": "EXECUTE replace('ALTER TABLE leads ENABLE ROW LEVEL SECURITY', "
                     "'ENABLE ROW LEVEL SECURITY', 'ADD COLUMN x int');",
        "d_chr": "EXECUTE chr(65) || 'LTER TABLE leads ADD COLUMN x int';",
        "d_upper": "EXECUTE upper('alter table leads add column x int');",
        "d_lower": "EXECUTE lower('ALTER TABLE LEADS ADD COLUMN X INT');",
        "d_trim": "EXECUTE btrim('  ALTER TABLE leads ADD COLUMN x int  ');",
        "d_var": "declare v text; begin v := 'ALTER TABLE leads ADD COLUMN x int'; EXECUTE v; end",
        "d_var_default": "declare v text := 'ALTER TABLE leads ADD COLUMN x int'; begin EXECUTE v; end",
        "d_var_chain": "declare v text; begin v := 'ALTER TABLE leads ENABLE ROW LEVEL SECURITY'; "
                       "v := v || ', ADD COLUMN x int'; EXECUTE v; end",
        "d_var_branch": "declare v text; begin if true then v := 'ALTER TABLE leads ADD COLUMN x int'; "
                        "else v := 'SELECT 1'; end if; EXECUTE v; end",
    }
    # a single literal ALTER TABLE <literal table> with a non-safe action list reports its known table
    KNOWN_TARGET = {"c_check_then_action": [["public.leads"]], "c_quoted_paren_in_check": [["public.leads"]]}

    def test_every_bypass_fails_closed(self):
        for key, body in self.BYPASSES.items():
            self.assertEqual(_scan(body), self.KNOWN_TARGET.get(key, [[None]]), key)

    def test_regclass_target_is_the_only_accepted_percent_s_target(self):
        self.assertEqual(_scan(self.REGCLASS_OK), [])
        self.assertEqual(_scan("declare t regclass; begin t := format('public.%I', n)::regclass; "
                               "execute format('alter table %s enable row level security', t); end"), [])
        for body in (
                # undeclared / text / expression / qualified / shadowed / %L regclass
                "EXECUTE format('alter table %s add constraint %I check (true)', target_table, 'c');",
                "declare target_table text; begin execute format('alter table %s enable row level security', "
                "target_table); end",
                "declare t regclass; begin execute format('alter table %s enable row level security', "
                "t::text || ''); end",
                "declare t regclass; begin execute format('alter table public.%s enable row level security', t); end",
                "declare t regclass; begin declare t text := 'x'; begin "
                "execute format('alter table %s enable row level security', t); end; end",
                "declare t regclass; begin execute format('alter table %L enable row level security', t); end",
                # a regclass variable assigned anything but a ::regclass expression, or bound by FOR / FOREACH
                "declare t regclass; begin t := 'leads'; "
                "execute format('alter table %s enable row level security', t); end",
                "declare t regclass; begin select 'leads' into t; "
                "execute format('alter table %s enable row level security', t); end",
                "declare t regclass; begin foreach t in array array['leads'::regclass] loop "
                "execute format('alter table %s enable row level security', t); end loop; end",
                # a %L table target is never accepted, even with a literal argument
                "EXECUTE format('ALTER TABLE %L ENABLE ROW LEVEL SECURITY', 'leads');",
                # a regclass target with a shape-changing action is still recorded (target unresolved)
                "declare t regclass; begin execute format('alter table %s add column x int', t); end"):
            self.assertEqual(_scan(body), [[None]], body)

    def test_balanced_check_parsing(self):
        def safe(actions):
            return rx._safe_alter_actions(rx._format_template(actions)[0])
        self.assertTrue(safe("ADD CONSTRAINT c CHECK ((a) = (b))"))
        self.assertTrue(safe("ADD CONSTRAINT c CHECK (x ~ '^(a|b)$') NOT VALID"))
        self.assertTrue(safe("ADD CONSTRAINT c CHECK (x > 0) NO INHERIT NOT VALID, VALIDATE CONSTRAINT c"))
        self.assertTrue(safe("ADD CONSTRAINT %I CHECK (x > 0)"))
        for bad in ("ADD CONSTRAINT c CHECK (true) ADD COLUMN x int DEFAULT (1)",
                    "ADD CONSTRAINT c CHECK (x <> ')') ADD COLUMN y int",
                    "ADD CONSTRAINT c CHECK (x > 0) DEFERRABLE",
                    "ADD CONSTRAINT c CHECK (x > 0",
                    "ADD CONSTRAINT c CHECK (x > %I)",
                    "ADD CONSTRAINT %s CHECK (true)",
                    "ADD CONSTRAINT %L CHECK (true)",
                    "OWNER TO %s", "OWNER TO %L", "VALIDATE CONSTRAINT %s", "REPLICA IDENTITY USING INDEX %L", ""):
            self.assertFalse(safe(bad), bad)

    def test_execute_keyword_only_outside_quotes_and_comments(self):
        body = ("begin perform 1; raise notice 'execute ''ALTER TABLE leads ADD COLUMN x int'''; "
                "-- execute 'ALTER TABLE leads ADD COLUMN x int';\n"
                "/* execute 'DROP TABLE leads'; */ "
                "EXECUTE 'grant execute on function public.f() to authenticated'; "
                "perform $q$ execute 'drop table leads' $q$; end")
        self.assertEqual(_scan(body), [])
        self.assertEqual(list(rx._unquoted_word_positions(body, rx._EXECUTE_WORD_RE)),
                         [(body.index("EXECUTE"), body.index("EXECUTE") + 7)])
        self.assertEqual(_scan(body[:-4] + " execute 'drop table leads'; end"), [[None]])

    def test_trigger_execute_function_clause_is_not_plpgsql_execute(self):
        self.assertEqual(_scan("begin create trigger g before insert on public.t for each row "
                               "execute function public.f(); end"), [])
        # a variable that happens to be named "function" is still a PL/pgSQL EXECUTE
        self.assertEqual(_scan("declare function text := 'alter table leads add x int'; begin "
                               "execute function; end"), [[None]])

    def test_function_patching_assignments_stay_clean(self):
        body = ("declare definition text; begin "
                "definition := pg_get_functiondef('public.f(uuid)'::regprocedure); "
                "definition := replace(definition, 'a.x=1', 'a.x=1 and public.g()'); "
                "execute definition; "
                "execute replace(definition, 'when a', 'when a or b'); end")
        self.assertEqual(_scan(body), [])

    def test_too_many_variable_values_fail_closed(self):
        assigns = " ".join(f"if x = {i} then v := 'select {i}'; end if;" for i in range(20))
        self.assertEqual(_scan(f"declare v text; begin {assigns} execute v; end"), [[None]])

    def test_bypasses_rejected_end_to_end_by_validate_policy(self):
        """In memory (runs under ONECLICK_DRAFT_NO_WRITE=1): each bypass is the only migration."""
        for key, body in self.BYPASSES.items():
            if not body.startswith("declare"):
                body = f"declare v text := 'x'; begin {body} end"
            sql = f"do $$ {body} $$;"
            with in_memory_migrations({"20260101000000_z_bypass.sql": sql}) as mem:
                with self.assertRaises(rx.ValidationError, msg=key) as cm:
                    rx.validate_policy(POLICY, migrations_dir=mem)
            self.assertIn(_expected_rejection(self.KNOWN_TARGET.get(key, [[None]])), str(cm.exception), key)

    @unittest.skipUnless(MIGRATIONS.is_dir(), "migrations not present")
    def test_bypasses_rejected_alongside_live_migrations(self):
        for key in ("a_literal_target", "b_target_injection", "c_check_then_action", "d_unicode_string",
                    "d_var", "d_replace"):
            body = self.BYPASSES[key]
            if not body.startswith("declare"):
                body = f"declare v text := 'x'; begin {body} end"
            with in_memory_migrations({"z_bypass.sql": f"do $$ {body} $$;"}, include_live=True) as mem:
                with self.assertRaises(rx.ValidationError, msg=key) as cm:
                    rx.validate_policy(POLICY, migrations_dir=mem)
            self.assertIn(_expected_rejection(self.KNOWN_TARGET.get(key, [[None]])), str(cm.exception), key)

    @unittest.skipUnless(MIGRATIONS.is_dir(), "migrations not present")
    def test_all_live_migrations_still_clean(self):
        with in_memory_migrations({}, include_live=True) as mem:
            self.assertGreaterEqual(len(mem.files), 337)
            s = rx.parse_migration_schema(mem)
            m = rx.validate_policy(POLICY, migrations_dir=mem)["migrations"]
        self.assertEqual([u for u in s["unresolved_ddl"] if u["table"] is None], [])
        self.assertEqual({u["table"] for u in s["unresolved_ddl"]}, {"public.fact_marketing_extended"})
        self.assertEqual(m["unresolved_ddl_count"], 1)
        self.assertEqual(m["unresolved_ddl_allowlisted_hits"], [])
        live_regclass = MIGRATIONS / "20260814042254_siteforge_vertical_identity_launch.sql"
        self.assertIn("target_table regclass", live_regclass.read_text())


class DynamicDdlClosedAllowlistV5(unittest.TestCase):
    """GPT-6.3-Astra v5: the dynamic EXECUTE scanner is a closed allowlist (Form 1 static literal, Form 2
    format() closed template, Form 3 pg_get_functiondef patch); every other expression is [None]."""

    V5_REPROS = {
        "v5_1_transitive_assignment":
            "declare a text; q text; begin if true then a := 'ALTER TABLE leads ADD COLUMN x int'; "
            "else a := 'SELECT 1'; end if; q := a; execute q; end",
        "v5_2_negative_star_width":
            "begin execute format('%*sleads ADD COLUMN x int', -12, 'ALTER TABLE'); end",
        "v5_3_sql_standard_trim":
            "begin execute TRIM(BOTH 'x' FROM 'xALTERx') || ' TABLE leads ADD COLUMN x int'; end",
        "v5_4_stored_format_result":
            "declare q text; begin q := format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', 'leads'); "
            "execute q; end",
        "v5_5_integer_loop_shadows_regclass":
            "declare t regclass; begin for t in 1..1 loop "
            "execute format('alter table %s enable row level security', t); end loop; end",
    }

    EXTRA = {
        "reverse": "begin execute reverse('tni x NMULOC DDA sdael ELBAT RETLA'); end",
        "substring_overlay_case":
            "begin execute case when true then overlay('ALTER TABLE leads ADD COLUMN x int' placing 'A' "
            "from 1 for 1) end; end",
        "grant_function_literal":
            "begin execute format('grant execute on function %s to anon', "
            "'public.f(); alter table leads add column x int'); end",
        "grant_function_string_var":
            "declare f text := 'public.f(); alter table leads add column x int'; begin "
            "execute format('grant execute on function %s to anon', f); end",
        "grant_function_regprocedure_assigned_string":
            "declare f regprocedure; begin f := 'public.f()'; "
            "execute format('grant execute on function %s to anon', f); end",
        "grant_columns_string_var":
            "declare c text := 'x) on public.t to anon; alter table leads add column y int; select (z'; begin "
            "execute format('grant select (%s) on table public.%I to anon', c, 't'); end",
        "format_e_string": "begin execute format(E'ALTER TABLE leads ENABLE ROW LEVEL SECURITY'); end",
        "format_u_string": "begin execute format(U&'ALTER TABLE leads ENABLE ROW LEVEL SECURITY'); end",
        "format_variable_template": "declare f text := '%s'; begin execute format(f, 'x'); end",
        "format_concat_outer": "begin execute format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t) || ', ADD x int'; end",
        "format_placeholder_in_quotes": "begin execute format('create policy p on public.t using (x = ''%I'')', v); end",
        "funcdef_overwritten_with_literal":
            "declare d text; begin select pg_get_functiondef('public.f()'::regprocedure) into d; "
            "d := 'ALTER TABLE leads ADD COLUMN x int'; execute d; end",
        "funcdef_loop_bound":
            "declare d text; begin for d in select 'alter table leads add x int' loop execute d; end loop; end",
        "funcdef_replacement_closes_body":
            "declare d text; begin d := pg_get_functiondef('public.f()'::regprocedure); "
            "execute replace(d, 'begin', '$function$; alter table leads add column x int; select $function$'); end",
        "funcdef_replacement_opens_dollar_quote":
            "declare d text; begin d := pg_get_functiondef('public.f()'::regprocedure); "
            "execute replace(d, 'AS ', 'AS $q$'); end",
        "funcdef_replacement_split_ddl":
            "declare d text; r text := 'x; ALTER TA' || 'BLE leads ADD x int'; begin "
            "d := pg_get_functiondef('public.f()'::regprocedure); execute replace(d, 'a', r); end",
        "funcdef_replacement_computed": "declare d text; begin d := pg_get_functiondef('public.f()'::regprocedure); "
                                        "execute replace(d, 'a', chr(36)); end",
        "funcdef_two_declares":
            "declare d text; begin d := pg_get_functiondef('public.f()'::regprocedure); "
            "declare d text := 'alter table leads add x int'; begin execute d; end; end",
        "select_into_creates_table": "begin execute 'select * into public.leads2 from public.leads'; end",
        "do_block": "begin execute 'do $x$ begin null; end $x$'; end",
        "rename_into_allowlisted_name": "begin execute 'ALTER TABLE public.tmp RENAME TO leads'; end",
    }

    def test_v5_repros_fail_closed(self):
        for key, body in self.V5_REPROS.items():
            self.assertEqual(_scan(body), [[None]], key)

    def test_extra_expressions_fail_closed(self):
        for key, body in self.EXTRA.items():
            self.assertEqual(_scan(body), [[None]], key)

    def test_v5_repros_rejected_by_validate_policy(self):
        """In memory (runs under ONECLICK_DRAFT_NO_WRITE=1)."""
        for key, body in {**self.V5_REPROS, **self.EXTRA}.items():
            with in_memory_migrations({"20260101000000_z_v5.sql": f"do $$ {body} $$;"}) as mem:
                with self.assertRaises(rx.ValidationError, msg=key) as cm:
                    rx.validate_policy(POLICY, migrations_dir=mem)
            self.assertIn("20260101000000_z_v5.sql: " + UNRESOLVED_MSG, str(cm.exception), key)

    @unittest.skipUnless(MIGRATIONS.is_dir(), "migrations not present")
    def test_v5_repros_rejected_alongside_live_migrations(self):
        for key, body in self.V5_REPROS.items():
            with in_memory_migrations({"z_v5.sql": f"do $$ {body} $$;"}, include_live=True) as mem:
                with self.assertRaises(rx.ValidationError, msg=key) as cm:
                    rx.validate_policy(POLICY, migrations_dir=mem)
            self.assertIn("z_v5.sql: " + UNRESOLVED_MSG, str(cm.exception), key)

    def test_known_target_exception(self):
        self.assertEqual(_scan("begin execute format('ALTER TABLE public.leads ADD COLUMN x int'); end"),
                         [["public.leads"]])
        self.assertEqual(_scan("begin execute format('alter table public.fact_marketing_extended "
                               "drop constraint %I', name); end"), [["public.fact_marketing_extended"]])
        for body in ("begin execute format('ALTER TABLE public.leads ADD COLUMN %s int', c); end",
                     "begin execute format('ALTER TABLE public.leads ALTER x SET DEFAULT %L', v); end",
                     "begin execute format('ALTER TABLE public.leads ADD x int; SELECT 1'); end"):
            self.assertEqual(_scan(body), [[None]], body)
        with in_memory_migrations({"20260101000000_z_known.sql":
                                   "do $$ begin execute format('ALTER TABLE public.leads ADD COLUMN x int'); "
                                   "end $$;"}) as mem:
            with self.assertRaisesRegex(rx.ValidationError, LEADS_MSG):
                rx.validate_policy(POLICY, migrations_dir=mem)

    def test_closed_forms_exempt(self):
        for body in (
                # Form 1
                "begin execute $backfill$ update public.content_assets set a = b where c is null $backfill$; end",
                "begin execute 'grant select on public.t to service_role'; end",
                # Form 2
                "declare v_table text; begin execute format('create policy %I on public.%I for all using "
                "(auth.role() = ''service_role'')', 'Service role manages ' || v_table, v_table); end",
                "declare r record; begin for r in select policyname from pg_policies loop "
                "execute format('drop policy %I on storage.objects', r.policyname); end loop; end",
                "declare t text; begin execute format('create trigger g before update on public.%I for each row "
                "execute function public.f()', t); end",
                "declare f regprocedure; begin for f in select p.oid::regprocedure from pg_proc p loop "
                "execute format('revoke all on function %s from public', f); end loop; end",
                "declare helper record; begin for helper in select p.oid::regprocedure as signature from pg_proc p "
                "loop execute format('grant execute on function %s to service_role', helper.signature); "
                "end loop; end",
                "declare target_table text; readable_columns text; begin "
                "select string_agg(format('%I', column_name), ', ' order by ordinal_position) into readable_columns "
                "from information_schema.columns where table_name = target_table; "
                "execute format('grant select (%s) on table public.%I to anon', readable_columns, target_table); end",
                "declare f record; v_name text; begin for f in select p.proname, "
                "pg_get_function_identity_arguments(p.oid) identity_args from pg_proc p loop "
                "v_name := '_x_' || f.proname; "
                "execute format('alter function public.%I(%s) rename to %I', f.proname, f.identity_args, v_name); "
                "end loop; end",
                # Form 3
                "declare item record; definition text; begin for item in select * from (values "
                "('public.f(uuid)', $old$a=1$old$, $new$a=1 and b=2$new$)) as changes(signature, original, "
                "replacement) loop definition := pg_get_functiondef(item.signature::regprocedure); "
                "execute replace(definition, item.original, item.replacement); end loop; end",
                "declare definition text; g text := $g$if x then return 1; end if;$g$; begin "
                "select pg_get_functiondef('public.f()'::regprocedure) into definition; "
                "execute replace(definition, 'select 1', g || E'\\n select 1'); end"):
            self.assertEqual(_scan(body), [], body)

    def test_percent_s_sources_are_strict(self):
        for body in (
                # a record field that is not from pg_proc, or not a regprocedure / argument-list column
                "declare r record; begin for r in select 'public.f(); alter table leads add x int' as s loop "
                "execute format('grant execute on function %s to anon', r.s); end loop; end",
                "declare f record; begin for f in select p.proname as identity_args from pg_proc p loop "
                "execute format('alter function public.%I(%s) owner to x', f.proname, f.identity_args); "
                "end loop; end",
                # an identifier list built from anything but string_agg(format('%I', ...))
                "declare c text; begin select string_agg(column_name, ', ') into c from information_schema.columns; "
                "execute format('grant select (%s) on table public.t to anon', c); end",
                # %s outside an allowlisted slot
                "declare f regprocedure; begin for f in select p.oid::regprocedure from pg_proc p loop "
                "execute format('grant execute on function public.x to %s', f); end loop; end",
                # policies / triggers never take %s
                "declare f regprocedure; begin for f in select p.oid::regprocedure from pg_proc p loop "
                "execute format('create policy p on public.t using (%s)', f); end loop; end"):
            self.assertEqual(_scan(body), [[None]], body)



class UngroundedFuncdefCyclesV6(unittest.TestCase):
    """v6: Form 3 variables must reach a direct pg_get_functiondef(...) source; ungrounded copy / replace cycles
    (greatest fixed point alone keeps them) are the fail-closed [None]. In memory, so these run under
    ONECLICK_DRAFT_NO_WRITE=1."""

    UNGROUNDED = {
        "mutual_copy_cycle": "declare a text; b text; begin a := b; b := a; execute a; end",
        "self_copy_cycle": "declare a text; begin a := a; execute a; end",
        "replace_cycle": "declare a text; b text; begin a := replace(b, 'x', 'y'); b := replace(a, 'y', 'x'); "
                         "execute a; end",
        "hybrid_grounded_plus_ungrounded_cycle":
            "declare definition text; c text; d text; begin "
            "select pg_get_functiondef('public.f()'::regprocedure) into definition; "
            "execute replace(definition, 'a', 'b'); c := d; d := c; execute c; end",
    }
    GROUNDED_CYCLE = ("declare definition text; patched text; begin "
                      "select pg_get_functiondef('public.f()'::regprocedure) into definition; "
                      "patched := replace(definition, 'a', 'b'); definition := patched; execute patched; end")

    def test_ungrounded_cycles_fail_closed(self):
        for key, body in self.UNGROUNDED.items():
            self.assertEqual(_scan(body), [[None]], key)

    def test_grounded_cycle_still_exempt(self):
        """Matches the definition <-> patched shape of 20261016203038."""
        self.assertEqual(_scan(self.GROUNDED_CYCLE), [])

    def test_ungrounded_cycles_rejected_by_validate_policy(self):
        for key, body in self.UNGROUNDED.items():
            with in_memory_migrations({"20260101000000_z_v6.sql": f"do $$ {body} $$;"}) as mem:
                with self.assertRaises(rx.ValidationError, msg=key) as cm:
                    rx.validate_policy(POLICY, migrations_dir=mem)
            self.assertIn("20260101000000_z_v6.sql: " + UNRESOLVED_MSG, str(cm.exception), key)

    @unittest.skipUnless(MIGRATIONS.is_dir(), "migrations not present")
    def test_ungrounded_cycles_rejected_alongside_live_migrations(self):
        live = [p for p in MIGRATIONS.glob("*.sql") if p.name != "seed.sql"]
        self.assertGreaterEqual(len(live), 337)
        for key, body in self.UNGROUNDED.items():
            with in_memory_migrations({"z_v6.sql": f"do $$ {body} $$;"}, include_live=True) as mem:
                with self.assertRaises(rx.ValidationError, msg=key) as cm:
                    rx.validate_policy(POLICY, migrations_dir=mem)
            self.assertIn("z_v6.sql: " + UNRESOLVED_MSG, str(cm.exception), key)

    @unittest.skipUnless(MIGRATIONS.is_dir(), "migrations not present")
    def test_grounded_cycle_accepted_alongside_live_migrations(self):
        with in_memory_migrations({"z_v6.sql": f"do $$ {self.GROUNDED_CYCLE} $$;"}, include_live=True) as mem:
            rx.validate_policy(POLICY, migrations_dir=mem)

class SingleColumnOmittedFkImportant3(unittest.TestCase):
    """Important #3: an omitted single-column FK must be nullable with no non-null default."""

    def _with_fk(self, nullable, has_default):
        real = rx.parse_migration_schema(MIGRATIONS)

        def fake(_):
            out = copy.deepcopy(real)
            info = out["tables"]["public.leads"]
            info["columns"]["ghost_unit_id"] = {"type": "uuid", "raw_type": "uuid", "nullable": nullable,
                                                "has_non_null_default": has_default}
            info["fks"]["leads_ghost_unit_fk"] = (("ghost_unit_id",), "public.property_units", ("id",), "SIMPLE")
            return out
        return mock.patch.object(rx, "parse_migration_schema", fake)

    @unittest.skipUnless(MIGRATIONS.is_dir(), "migrations not present")
    def test_nullable_no_default_passes(self):
        with self._with_fk(True, False):
            rx.validate_policy(POLICY, migrations_dir=MIGRATIONS)

    @unittest.skipUnless(MIGRATIONS.is_dir(), "migrations not present")
    def test_not_null_or_default_fails_closed(self):
        for nullable, has_default in ((False, False), (True, True), (False, True)):
            with self._with_fk(nullable, has_default):
                with self.assertRaises(rx.ValidationError) as cm:
                    rx.validate_policy(POLICY, migrations_dir=MIGRATIONS)
            self.assertIn("public.leads.ghost_unit_id: single-column FK leads_ghost_unit_fk -> "
                          "public.property_units is omitted", str(cm.exception), (nullable, has_default))

    def test_in_memory_parse_end_to_end(self):
        sql = """
        create table public.p (id uuid primary key);
        create table public.c (id uuid primary key, a uuid not null references public.p (id),
                               b uuid default gen_random_uuid() references public.p (id),
                               d uuid references public.p (id));
        """
        cols = parse_sql_in_memory(sql)["tables"]["public.c"]["columns"]
        self.assertEqual((cols["a"]["nullable"], cols["a"]["has_non_null_default"]), (False, False))
        self.assertEqual((cols["b"]["nullable"], cols["b"]["has_non_null_default"]), (True, True))
        self.assertEqual((cols["d"]["nullable"], cols["d"]["has_non_null_default"]), (True, False))


class PredecodedApprovalImportant4(unittest.TestCase):
    """Important #4: a pre-decoded approval dict needs allow_predecoded_dict=True too."""

    def rec(self):
        return approval(tables=DS_TABLES, property_ids=[PROP, PROP2])

    def test_mixed_bytes_dataset_and_dict_approval_refused(self):
        ds = json.dumps(dataset()).encode()
        with self.assertRaisesRegex(rx.ValidationError, "allow_predecoded_dict=True") as cm:
            rx.validate_extracted_dataset(ds, POLICY_BYTES, self.rec(), now=NOW, hmac_key=KEY)
        self.assertIn("abort_run_write_nothing", str(cm.exception))
        with self.assertRaisesRegex(rx.ValidationError, "allow_predecoded_dict=True"):
            rx.validate_extracted_dataset(dataset(), POLICY_BYTES, json.dumps(self.rec()).encode(), now=NOW,
                                          hmac_key=KEY)
        with self.assertRaisesRegex(rx.ValidationError, "approval must be raw JSON bytes"):
            rx.validate_extracted_dataset(ds, POLICY_BYTES, [self.rec()], now=NOW, hmac_key=KEY,
                                          allow_predecoded_dict=True)
        out = rx.validate_extracted_dataset(ds, POLICY_BYTES, self.rec(), now=NOW, hmac_key=KEY,
                                            allow_predecoded_dict=True)
        self.assertIs(out["strict_json_decoded"], False)


class ApprovalFutureSkewBoundary(unittest.TestCase):
    def test_exact_five_minute_boundary(self):
        exp = (NOW + timedelta(days=3)).isoformat()
        ok = approval(approved_at=(NOW + timedelta(seconds=300)).isoformat(), expires_at=exp)
        rx.validate_approval_record(ok, POLICY, POLICY_BYTES, now=NOW, hmac_key=KEY)
        late = approval(approved_at=(NOW + timedelta(seconds=301)).isoformat(), expires_at=exp)
        with self.assertRaisesRegex(rx.ValidationError, "approved_at is in the future"):
            rx.validate_approval_record(late, POLICY, POLICY_BYTES, now=NOW, hmac_key=KEY)

if __name__ == "__main__":
    unittest.main()
