# Real-Data Governance and Sink Spec (INERT DRAFT)

Machine-readable policy: `docs/release-pipeline/real_data_extract_policy.json` (`inert_draft_only: true`,
`execution_enabled: false`). Nothing here runs today.

## 1. Transfer model: source-side allowlist projection only

- Each extract is an explicit `SELECT <listed columns> FROM <allowlisted table> ... LIMIT <max_rows>`.
  It runs in a `READ ONLY` transaction under `<PLACEHOLDER_READONLY_EXTRACT_ROLE>`. One tenant scope
  (`org_ids` / `property_ids` from the approval) filters every table, so foreign keys stay intact.
- Pseudonymization and redaction run **in the source query, before any byte leaves production**.
  For example: `email -> 'lead-'||left(md5(id::text||salt),10)||'@local.invalid'`.
  Identity pass-through "transforms" that echo the raw column are invalid.
- **Omitted by default:** opaque JSON, free-text, address, URL and file-name columns. Examples:
  - `organizations.settings`
  - `workflow_definitions.steps/exit_conditions/description`
  - `content_templates.prompt_template/variables/description`
  - `documents.original_file_name`
  - the descriptive/URL columns of `properties`, `community_profiles` and `competitors`
- **Table-level exclusion of secret-bearing tables.** `public.property_websites` is on the denylist (not
  column-projected) because it stores `wp_credentials` and `wordpress_credential_ref`. The rule is strict:
  any table that the read-only migration scan detects as secret-bearing may never appear in the allowlist,
  whatever columns are projected. The draft-pack `validate_draft.py` (kept outside this repo) enforces zero table-level overlap.
- **Attribution JSON** (`leads`, `tours`, `tour_bookings`) is never copied raw. It is rebuilt at the source
  with `jsonb_build_object` containing ONLY `source`, `medium` and `campaign`, each a string of 200
  characters or fewer. That strips session IDs, click IDs, landing/referrer URLs, consent evidence and
  unknown keys. Every key is **type-guarded at the source**:
  `CASE WHEN jsonb_typeof(attribution->'source') = 'string' THEN left(attribution->>'source', 200) ELSE NULL END`
  (same for `medium` and `campaign`), so a nested object or array can never be serialized into a string by `->>`.
- **Strict transform allowlist.** A scalar transform must be one of the approved templates: the `NULL` or
  `false` literal, a constant label literal, `remap_to_synthetic_local_auth_user_uuid(id)`, or a salted
  `md5`/`hashtext` pseudonym of `id` (for example the `@local.invalid` email or the `+1555010…` phone).
  Anything else is rejected, including `coalesce(email, chr(32))` and concatenation with the raw column.
  A `json_reconstruction` must use exactly the guarded `jsonb_typeof(...) = 'string'` + `left(..., <=200)` template.
- **Typed output-schema validation** is required before transfer (`output_schema_validation`). Every
  projected row must have the exact column set and declared types. Every reconstructed JSON object may
  hold only allowed keys with string-or-null values. Any violation aborts the run with zero rows written.
- **Session identifiers are a hard block.** `session_id`, `auth_session_id`, `widget_session_id`,
  `session_token` and their camelCase forms with ANY prefix (`sessionId`, `gaSessionId`, `authSessionId`,
  `widgetSessionId`, `mySessionId`, `sessionToken`) are never selected or reconstructed, with or without a
  transform. This applies to both top-level columns and reconstructed JSON keys. Aggregate counts such
  as `sessions` and `engaged_sessions` are explicitly allowed.
- **Prohibited:** `pg_dump`, full-table copies, `SELECT *`, Storage bucket copies, `auth.users` copies,
  and any "dump raw, scrub after restore" approach (`raw_dump_post_restore_scrubbing_prohibited: true`).
- Denylisted schemas (`auth`, `vault`, `pgsodium`, `realtime`, `supabase_functions`, `storage`) and the
  37 denylisted tables (including `public.property_websites`) are never queried. `public.conversations`, `public.messages` and
  `public.client_portal_accounts` need their own task-specific approval.
- **Excluded pending approval:** `public.lumaleasing_config` and `public.reviewflow_config` are not in the
  active allowlist. `lumaleasing_config.api_key` is `UNIQUE NOT NULL`, so a constant synthetic value would
  violate the constraint. The proposed per-row value is `'local-sink-luma-' || id::text`. Before either
  table is accepted:
  - enumerate type, nullability, defaults, UNIQUE/CHECK constraints and FKs from a live catalog snapshot;
  - prove per-row uniqueness and non-null synthetic values;
  - NULL only nullable FKs;
  - force every automation flag false;
  - have the owner approve the exact column list.
- Tier 2 (personal data) needs an approval that explicitly includes `tier 2`, plus a per-run salt
  (`<PLACEHOLDER_SALT_REFERENCE>`, never stored here).
- The draft-pack `validate_draft.py` (kept outside this repo) enforces all of the above against the policy. It also runs in-memory negative
  self-tests: re-adding `settings`, raw attribution, `session_id`, `gaSessionId`, a `widgetSessionId` key, a `gclid`
  reconstruction, an identity transform, `coalesce(email, chr(32))`, an unguarded `attribution->>'campaign'`,
  a 500-character reconstruction, re-allowlisting `property_websites`, or a placeholder in the allowlist must
  each be rejected, while `sessions` / `engaged_sessions` stay allowed. It
  also parses committed migrations read-only and fails on unknown allowlisted columns.

## 2. Fresh isolated local target

| Property | Value |
|---|---|
| Supabase local project id | `p11-realdata-isolated` (a separate `supabase/config.toml` copy in `<PLACEHOLDER_REALDATA_WORKDIR>`) |
| Port overrides (all 8 from `p11-platform/supabase/config.toml`) | `api.port` 54321→56321, `db.port` 54322→56322, `db.shadow_port` 54320→56320, `db.pooler.port` 54329→56329, `studio.port` 54323→56323, `inbucket.port` 54324→56324, `analytics.port` 54327→56327, `edge_runtime.inspector_port` 8083→58083 |
| Required config | `db.seed.enabled = false`, `db.pooler.enabled = false`, `edge_runtime.enabled = false` |
| Env file | `.env.local.realdata`, mode `0600`; contents never read by tooling |
| Must not touch | the existing local `postgres`/Supabase stack, `supabase/seed.sql`, `.env`, `.env.local` |
| Direction | strictly one-way, production to local. No write-back to any remote, ever. |

## 3. Delivery holds and side-effect sinks (as the code actually behaves)

- `delivery-guard.ts` `isDeliveryPaused()` returns
  `process.env.OUTBOUND_DELIVERY_PAUSED?.trim().toLowerCase() !== 'false'`. If the value is unset, or is
  anything other than case-insensitive `false`, delivery pauses. **`' FALSE '` enables delivery**, because
  it is trimmed and lowercased first. The sink env sets `true` and must never contain any spelling of `false`.
- `workflow-delivery.ts` adds its own hold when `WORKFLOW_DELIVERY_PAUSED` normalizes to `=== 'true'`, on top
  of `isDeliveryPaused()`. The sink env sets it to `true`.
- `messaging.ts` returns a paused failure (`DELIVERY_PAUSED_MESSAGE`) **before** it calls Telnyx or Resend. It
  does NOT redirect messages to Mailpit or a local SMS sink. Capturing them locally would need new
  transport-adapter code, which this draft does not include. `<PLACEHOLDER_LOCAL_MAILPIT_PORT>` and
  `<PLACEHOLDER_LOCAL_SMS_SINK_URL>` are reserved for such a future, separately approved adapter.
- Imported automation is inert at the source:
  - `workflow_definitions.is_active`, `content_templates.is_active`, `ad_account_connections.is_active`
    and `competitors.is_active` are projected as `false`;
  - `community_brain_settings.ingestion_enabled` / `private_delivery_enabled` are projected as `false`.
- Workers, schedulers, pg_cron jobs, edge schedules and Vercel/Render crons are disabled for the isolated
  target. Egress to ad, CRM, social, SMS and email providers is default-deny. No provider credentials exist
  in `.env.local.realdata`.

## 4. Retention

- FileVault must be enabled. Directories are `0700` and files `0600`.
- Data lives at most **7 days** (`max_ttl_days: 7`, and never longer than the approval's `expires_at`). The TTL
  covers:
  - the workdir and export files;
  - Docker volumes and container logs of `p11-realdata-isolated`;
  - build and app caches produced while connected;
  - local backups/dumps;
  - shell history entries that reference extract files.
- Deletion produces a **deletion receipt** with `approval_id, deleted_at, deleted_by, paths, docker_volumes,
  container_logs, caches, exports, backups, method, verification`.

## 5. Approval gate

No extract may run without an `approval_record` that validates against `approval_record_schema`
(`additionalProperties: false`). Required fields:

| Field | Constraint |
|---|---|
| `approval_id` | uuid |
| `approver_id` | a human; never an agent |
| `approved_at` / `expires_at` | timezone required; `expires_at` no more than 7 days after `approved_at` |
| `purpose` | — |
| `policy_sha256` | sha256 of this exact policy file |
| `org_ids` | non-empty uuid array |
| `property_ids` | non-empty, all within `org_ids`, one shared tenant scope for FK integrity |
| `tables` | a subset of the allowlist only |
| `tiers` | covers the tiers of the listed tables |
| `row_bounds` | one per table, no more than `max_rows` |
| `target_db_name` | `postgres` inside `p11-realdata-isolated` |
| `source_project_ref` | `lmjmutuggvzuadwreqxx` |
| `target_project_id` | `p11-realdata-isolated` |
| `max_ttl_days` | 7 or less |
| `salt_reference` | — |
| `signature` | verified via `<PLACEHOLDER_APPROVAL_SIGNATURE_MECHANISM>` |

`docs/release-pipeline/local-realdata-preflight.proposed.sh` documents the planned checks with `--explain-inert`. It writes
nothing, using `printf` only, and fails closed with exit `2` on any other invocation.
