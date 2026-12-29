#!/usr/bin/env bash
# OneClick isolated real-data local preflight -- INERT PROPOSED DRAFT.
#
# Default behaviour: fail closed (exit 2) without touching anything.
#   --explain-inert   print the planned read-only checks and exit 0.
#
# This draft never starts Docker, never connects to any database, never reads
# .env* files, never copies data, never contacts a provider, and never writes
# any file (no heredocs/temp files: output uses printf only, so --explain-inert
# succeeds even under a write-denied shell).
set -euo pipefail

ONECLICK_PREFLIGHT_INERT_DRAFT="${ONECLICK_PREFLIGHT_INERT_DRAFT:-1}"
POLICY_FILE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/real_data_extract_policy.json"

explain() {
  printf '%s\n' \
    'OneClick local real-data preflight (INERT DRAFT) -- planned checks, none executed:' \
    '' \
    '  1. approval_record present and valid against approval_record_schema: approval_id (uuid),' \
    '     human approver_id, approved_at/expires_at with timezone and expires_at <= approved_at + 7d,' \
    '     policy_sha256 == sha256(real_data_extract_policy.json), non-empty org_ids (uuid),' \
    '     property_ids within org_ids applied as ONE tenant scope to every table (FK integrity),' \
    '     tables subset of allowlist (never excluded_pending_approval/denylist), tiers cover tables,' \
    '     row_bounds per table <= max_rows, target_db_name == postgres,' \
    '     source_project_ref == lmjmutuggvzuadwreqxx, target_project_id == p11-realdata-isolated,' \
    '     signature verified (<PLACEHOLDER_APPROVAL_SIGNATURE_MECHANISM>).' \
    '  2. Policy file: inert_draft_only/execution_enabled reviewed; transfer_model ==' \
    '     source_side_allowlist_projection_only; zero allowlist/denylist overlap; typed output-schema' \
    '     validation (output_schema_validation) enforced before any row is written.' \
    '  3. FileVault enabled (fdesetup status) -- read-only query.' \
    '  4. Work dir <PLACEHOLDER_REALDATA_WORKDIR> exists with mode 0700; env file' \
    '     .env.local.realdata exists with mode 0600 (permissions checked via stat only,' \
    '     contents NEVER read by this script).' \
    '  5. Isolated config.toml (project_id p11-realdata-isolated) overrides EVERY local port from' \
    '     p11-platform/supabase/config.toml with non-overlapping values:' \
    '       api.port 54321->56321, db.port 54322->56322, db.shadow_port 54320->56320,' \
    '       db.pooler.port 54329->56329, studio.port 54323->56323, inbucket.port 54324->56324,' \
    '       analytics.port 54327->56327, edge_runtime.inspector_port 8083->58083;' \
    '     db.seed.enabled = false; existing default stack, seed.sql, .env and .env.local untouched.' \
    '  6. Delivery holds: OUTBOUND_DELIVERY_PAUSED=true and WORKFLOW_DELIVERY_PAUSED=true.' \
    "     delivery-guard.ts pauses unless the value trims+lowercases to 'false' (so ' FALSE '" \
    "     ENABLES delivery); workflow-delivery.ts adds its hold when the value normalizes to 'true'." \
    '     messaging.ts returns a paused failure before Telnyx/Resend; nothing is redirected to' \
    '     Mailpit or a local SMS sink without new transport-adapter code.' \
    '  7. Imported automation inert: workflow_definitions/content_templates is_active projected false;' \
    '     workers, schedulers, crons disabled; default-deny egress to ad/CRM/social/SMS/email hosts.' \
    '  8. Retention: TTL <= 7 days covers workdir, exports, Docker volumes, container logs,' \
    '     build/app caches and local backups; deletion receipt template prepared.' \
    '' \
    'Exit codes: --explain-inert => 0; any other invocation => 2 (fail closed).'
}

case "${1:-}" in
  --explain-inert)
    explain
    exit 0
    ;;
esac

if [ "${ONECLICK_PREFLIGHT_INERT_DRAFT}" = "1" ]; then
  printf '%s\n' "BLOCKED: inert draft (ONECLICK_PREFLIGHT_INERT_DRAFT=1). No checks executed." >&2
  printf '%s\n' "Policy: ${POLICY_FILE}" >&2
  exit 2
fi

# Even with the inert flag cleared, no live implementation exists in this draft.
printf '%s\n' "BLOCKED: live preflight is not implemented in this draft; requires separate review and approval_record." >&2
exit 2
