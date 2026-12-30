# Real-Data Governance and Sink Spec (INERT DRAFT)

Machine-readable policy: `docs/release-pipeline/real_data_extract_policy.json` (`inert_draft_only: true`,
`execution_enabled: false`). Nothing here runs today.

## 1. Transfer model: source-side allowlist projection only

- Each extract is an explicit `SELECT <listed columns> FROM <allowlisted table> ... LIMIT <max_rows>`.
  It runs in one `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY` transaction under
  `<PLACEHOLDER_READONLY_EXTRACT_ROLE>`, so every table reads the same snapshot. One tenant scope
  (`org_ids` / `property_ids` from the approval) filters every table. Child tables are scoped by a
  correlated tuple `IN` against their parent (for example `(property_id, org_id) IN (SELECT id, org_id FROM
  public.properties ...)`). Date windows are closed on both ends, using exactly these predicates for
  `window_days = N`:
  - `date` columns (`fact_marketing_performance.date`, `ga4_daily_traffic.day`):
    `col > (current_date - N) AND col <= current_date`, which covers the N calendar dates ending today;
  - `timestamptz` columns (`competitor_price_history.recorded_at`):
    `col >= (now() - make_interval(days => N)) AND col <= now()`. `make_interval(days => N)` subtracts N
    calendar days in the session time zone, so across a DST change the window is N×24 hours ± 1 hour.

  The plan also emits a `property_org_membership_check_sql` that must return `0` before any row is read;
  it proves every approved `property_id` belongs to an approved `org_id`.
- **Foreign keys.** An FK to another allowlisted table must be listed in `FK_PARENTS` and stays intact.
  An FK to a table outside the extract must be nullable and projected as `NULL`:
  `competitor_price_history.capture_id` (to `market_source_captures`) and `tours.slot_id` /
  `tour_bookings.slot_id` (to `tour_slots`). The only exemption is `profiles.id` to `auth.users`, which is
  remapped to a synthetic local auth user. If an FK column is left out of the projection entirely, it
  must be nullable with no non-null default, whether the FK has one column or several (see §6).
- Pseudonymization and redaction run **in the source query, before any byte leaves production**.
  For example: `email -> 'lead-'||left(md5(id::text||:'salt'),10)||'@local.invalid'`. The salt is always the
  quoted psql variable `:'salt'`; a bare `:salt` is rejected.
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
  characters or fewer. These three keys are pinned in code (`PINNED_SAFE_JSON_RECONSTRUCTION_KEYS`), not
  only in the policy: adding a key such as `gclid`, `referrer`, `visitor` or `fullAddress` to
  `safe_json_reconstruction_keys`, `allowed_keys`, `key_types` or the reconstruction SQL fails in
  `validate_policy`, `compile_extract_plan`, `validate_extracted_rows` and `validate_extracted_dataset`. That strips session IDs, click IDs, landing/referrer URLs, consent evidence and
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
  45 denylisted tables are never queried. They include `public.property_websites` and eight tables that the
  migration scan detects as secret-bearing: `public.crm_handoffs`, `public.crm_mapping_reviews`,
  `public.crm_qualifications`, `public.crm_setup_operations`, `public.crm_validation_receipts`,
  `public.email_token_refreshes`, `public.siteforge_component_versions` and `public.siteforge_runtime_packages`. `public.conversations`, `public.messages` and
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
  (`<PLACEHOLDER_SALT_REFERENCE>`, never stored here). The salt is **never passed on argv** (it would show in
  `ps` and shell history; `psql -v salt=...` is refused). It is bound inside the session with `\set salt`
  from a `0600` operator-held include file or an inherited stdin/file descriptor, is never exported to child
  processes, and is never stored or printed. `salt_reference` names only where the salt lives:
  `env:NAME`, `op://vault/item/field`, `keychain:name` or `vault:path`.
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
| Env file | `.env.local.realdata`, mode `0600`, exactly 6 keys: `SUPABASE_PROJECT_ID`, `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_URL`, `DATABASE_URL`, `OUTBOUND_DELIVERY_PAUSED`, `WORKFLOW_DELIVERY_PAUSED`. Zero anon or service-role keys, zero provider credentials. |
| Env validation scope | The sandbox tooling reads this file only to enforce the 6-key allowlist, the strict line grammar, loopback `http` URLs on the isolated ports and the pause values. Error messages never echo values. It does not prove what any other process loads. |
| Auth URLs | `auth.site_url` and `auth.additional_redirect_urls` are `http://127.0.0.1:3100`; no `:3000` value may remain. Every `env(...)` reference in the copied `config.toml` is replaced with `""`. |
| libpq overrides | The 16 libpq variables (`PGHOST`, `PGHOSTADDR`, `PGPORT`, `PGSERVICE`, `PGSERVICEFILE`, `PGPASSFILE`, `PGSSLMODE`, ...) must be absent from both the env file and the process environment; presence alone, even when empty, is refused. |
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

- FileVault must be enabled. Directories are `0700` and files `0600`, owned by the current user. FileVault
  covers the boot volume only, so sandboxes under `/Volumes/` are refused
  (`filevault_covers_boot_volume_only: true` in the preflight report).
- Data lives at most **7 days** (`max_ttl_days: 7`, and never longer than the approval's `expires_at`). The TTL
  covers:
  - the workdir and export files;
  - Docker volumes and container logs of `p11-realdata-isolated`;
  - build and app caches produced while connected;
  - local backups/dumps;
  - shell history entries that reference extract files.
- Deletion produces a **deletion receipt** with exactly these 11 top-level fields: `approval_id, deleted_at,
  deleted_by, paths, docker_volumes, container_logs, caches, exports, backups, method, verification`. The
  project id is recorded inside `verification`, not as a twelfth field.

## 5. Approval gate

No extract may run without an `approval_record` that validates against `approval_record_schema`
(`additionalProperties: false`). Required fields:

| Field | Constraint |
|---|---|
| `approval_id` | uuid |
| `approver_id` | a human; never an agent |
| `approved_at` / `expires_at` | timezone required; `expires_at` no more than 7 days after `approved_at`; `approved_at` may be at most 5 minutes in the future (clock-skew tolerance) |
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

## 6. In-repo validators and sandbox harness (inert)

Two stdlib-only Python scripts implement these rules in the repo. They never connect to a database,
start Docker, read production data or call a provider:

- `p11-platform/scripts/platform/realdata_extract.py`
  - `validate-policy` parses the policy bytes once and rejects duplicate JSON keys. It enforces pinned
    per-table controls (`MANDATORY_TABLE_CONTROLS`) and a declared typed column schema for all 20
    allowlisted tables. With `--migrations-dir` it also scans the committed migrations read-only,
    including `DO $$ ... $$` blocks and dynamic `EXECUTE` DDL. It blocks secret-bearing tables at the
    TABLE level, checks the declared schema against the migrations, and checks the FK rules from §1.
    DDL it cannot resolve statically is reported as `unresolved_ddl` and fails if it touches an
    allowlisted table. For dynamic `EXECUTE` DDL that changes a table's shape (`CREATE`/`ALTER`/`DROP
    TABLE`), the target is read from the literal after `TABLE`. A schema-qualified name such as
    `public.leads` is used as written, and an unqualified literal such as `leads` defaults to
    `public.leads`. Every comma-separated target of `DROP TABLE t1, t2, ...` is recorded. If any target is
    a placeholder or a computed name (`%I`, `%s`, `quote_ident(...) || ...`), or the literal closes right
    after the name and is continued by `||` concatenation or a `format(`/`concat(` argument (for example
    `'ALTER TABLE lea' || 'ds ADD COLUMN x int'`), the run **fails closed** whatever table it might touch.
    Adjacent string literals are also joined for detection, so `'ALTER ' || 'TABLE leads ...'` is caught.
    `CREATE`/`DROP TABLE` always counts as shape-changing. A dynamic `ALTER TABLE` counts as
    shape-changing unless its ENTIRE action list is on a narrow allowlist: `ENABLE`/`DISABLE`/`FORCE`/`NO
    FORCE ROW LEVEL SECURITY`, `ADD CONSTRAINT ... CHECK (...)`, `VALIDATE CONSTRAINT ...`, `OWNER TO ...`
    and `REPLICA IDENTITY ...`. Anything else, including `ALTER [COLUMN] x SET DEFAULT ...`, or an action
    list that cannot be read statically, is shape-changing.
    On the 337 committed migrations this gives zero unknown-target hits and zero allowlisted hits; the only
    dynamic-DDL table is `public.fact_marketing_extended`. Each FK keeps its referenced columns and its
    `MATCH` type, and each column records whether it has a non-null default; `ALTER COLUMN ... SET/DROP
    DEFAULT` and `SET/DROP NOT NULL` update both. A single-column FK whose column is omitted from the
    projection is allowed only when that column is nullable and has no non-null default; a `NOT NULL`
    column or a non-null default fails closed. A composite FK that is only partly projected is allowed
    only under `MATCH SIMPLE`, and only when at least one omitted column is nullable and has no non-null
    default. `MATCH FULL`, `MATCH PARTIAL` or a non-null default fails closed. The report always says
    `live_catalog_snapshot_required_before_execution: true`, because the migration files are not the live
    catalog.
  - The policy bytes are parsed exactly once per call (`_VerifiedPolicy`) and threaded through
    `validate_policy`, `validate_approval_record`, `compile_extract_plan` and the dataset validators, so the
    dict, the bytes and `policy_sha256` can never diverge.
  - `init-approval-template` writes a placeholder record and never overwrites an existing file.
  - `validate-approval` checks the 17-field schema, TTL, policy hash, `salt_reference` grammar and the
    approver. Agent, bot and service-account approver names are refused; `--allowed-approvers` pins the
    humans. A malformed or placeholder signature is always rejected. The result is one of:
    - `authorized_verified`: the HMAC-SHA256 signature was verified with a key (`--hmac-key-env`, which
      fails closed if the variable is unset or empty);
    - `structurally_valid_unverified`: well formed, but no key was given, so it is **not** authorization;
    - `not_provided`: no approval was given.
  - `plan` compiles the `REPEATABLE READ READ ONLY`, `:'salt'`-bound, UUID-scoped SQL as a dry run.
  - The extracted dataset must pass `validate_extracted_dataset`: exact column set, declared types,
    nullability and cross-table FK closure. It also scans the content of every pass-through text column
    and every non-null string inside reconstructed `attribution` objects. The scans look for credentials,
    non-`.invalid` emails, serialized JSON, URLs with credentials or a query string, and phone numbers.
    Phone numbers are caught in separated NANP form (`(212) 555-0123`) and in compact E.164 / 10–15 digit
    form (`+12125550123`, `2125550123`). `uuid`, `date`, `time` and `timestamptz` columns are skipped, as is
    `leads.phone`, which must match the strict synthetic `^\+1555010[0-9]{4}$`. The only phone-scan
    exemption is for four provider-ID columns: `fact_marketing_performance.source_account_id` /
    `campaign_id`, `ga4_daily_traffic.account_id` and `ad_account_connections.account_id`. Even there, the
    WHOLE value must be an unambiguously prefixed provider ID: `act_<4-20 digits>`,
    `properties/<4-20 digits>` or `customers/<6-20 digits>`. The dashed Google Ads form `123-456-7890` is
    exempt only on a row that says it is Google Ads: `ad_account_connections.platform == "google_ads"` or
    `fact_marketing_performance.channel_id == "google_ads"`. A bare digit string such as `2125550123`
    looks exactly like a phone number, so it is rejected in every provider-ID column unless the caller
    passes it in `authorized_provider_ids` (an exact set of pre-authorized bare IDs) to
    `validate_extracted_rows` / `validate_extracted_dataset(_bytes)`. `"call (212) 555-0123"` or
    `"+12125550123"` in those columns is always rejected.
  - Ingestion boundary: `validate_extracted_dataset_bytes(dataset_bytes, policy_bytes, approval_bytes)`
    accepts only `bytes`/`bytearray` and always decodes all three with `loads_strict`, which rejects
    duplicate JSON keys and NaN/Infinity. `validate_extracted_dataset` also accepts bytes. It refuses a
    pre-decoded `dict` in either `dataset` or `approval` (including mixed input, such as dataset bytes
    with an approval dict) unless `allow_predecoded_dict=True` is passed explicitly. The result records
    `strict_json_decoded`.
  - `execute` is fail-closed and exits 2. The target DSN guard accepts only loopback hosts on the
    isolated port, refuses query overrides such as `hostaddr`, refuses any libpq override variable, and
    refuses `%` anywhere in the DSN. This blocks percent-decoded smuggling such as
    `?application_name=%61` or `?sslmode=%64isable`.
- `p11-platform/scripts/platform/realdata_sandbox.py`
  - Every sandbox lives in a trusted `--sandbox-root` (default `~/.local/share/p11-realdata-sandboxes`,
    owned by you, not group/other writable). The workdir must be a direct child of it. The root must not
    be `/`, `$HOME`, `/tmp`, `/var` or `/Volumes/...`, and must be outside, and not an ancestor of, the
    repository. Paths must already be fully resolved: on macOS `/tmp` and `/var` are symlinks to
    `/private/...`, and any symlinked component is refused. Because APFS is case-insensitive by default,
    these checks also compare casefolded paths, so `/Users/<you>/ONECLICK/sandbox` and
    `/volumes/sandboxes/test` are always refused, even before the leaf exists. They also compare
    filesystem identities `(st_dev, st_ino)` in both directions:
    - no existing ancestor of the path may be a repo root, and the path may not be an ancestor of one;
    - the path may not be a forbidden root;
    - no existing ancestor may be `/Volumes`.

    The nearest existing ancestor, and the opened `sandbox_root` descriptor, must be on the boot volume
    (the device of `/` or `$HOME`). File operations use directory descriptors with `O_NOFOLLOW` and check
    owner, type and mode.
  - `prepare` builds the isolated `p11-realdata-isolated` workdir: 8 non-overlapping ports,
    seed/pooler/edge runtime disabled, `env(...)` references stripped, auth URLs on
    `http://127.0.0.1:3100`, no `seed.sql`, the 6-key `0600` `.env.local.realdata`, and a 14-key manifest
    with a TTL of 7 days or less. It requires the raw policy bytes.
  - `preflight` re-verifies FileVault (boot volume only), owners and modes, the strict env file, the
    process environment for libpq overrides, the TTL window (`created_at` at most 5 minutes in the future
    as clock-skew tolerance, expiry at most 7 days), and that the manifest's policy, config and migration
    digests still match the trusted repo.
    With `--approval` it also checks that the `approval_id` matches the manifest and that the sandbox TTL
    does not outlive the approval. `--require-signature` or `--hmac-key-env` without `--approval` fails
    closed. The report carries `authorization_status`.
  - `teardown` first proves the directory is a sandbox: the full manifest schema, the env file and the
    config. A directory holding only a manifest is refused.
    - The env file must decode as strict UTF-8 and pass the full env check: strict grammar, no duplicate
      keys, the exact 6-key allowlist, `SUPABASE_PROJECT_ID` equal to the project id, loopback URLs, the
      isolated DSN, both pause flags `true` and no libpq overrides. A line such as
      `export SUPABASE_PROJECT_ID=p11-realdata-isolated` is refused.
    - The config must pass the full `check_isolated_config` and match the manifest `config_sha256`.

    The deletion receipt must never alias the workdir or its quarantine. In both `teardown` and
    `recover-teardown`, the receipt and its directory are refused if any of these is true:
    - their casefolded path lies inside the workdir, the quarantine path, a repo root or `/Volumes`, so
      `<sandbox_root>/SANDBOX/r.json` is refused for workdir `<sandbox_root>/sandbox`;
    - any existing ancestor of the receipt directory has the same `(st_dev, st_ino)` as the workdir, the
      quarantine or an opened target descriptor;
    - the opened receipt-directory descriptor, or any `..` ancestor of it, has one of those identities.

    The descriptor check runs again just before the receipt is reserved and before the final receipt is
    written. Every reservation, temp write and replace goes through that descriptor.

    Removal works like this:
    1. The verified workdir descriptor stays open for the whole teardown.
    2. The receipt path is reserved (`O_EXCL|O_NOFOLLOW`, `0600`) with a `teardown_in_progress` journal,
       then fsynced, and the directory is fsynced.
    3. After the optional `supabase stop`, the entry is checked again: same `(st_dev, st_ino)`, a
       directory, owned by you, mode `0700`. If anything was swapped, nothing is removed.
    4. The journal records the quarantine name and the workdir identity. The entry is then renamed inside
       `sandbox_root` to a private `.teardown-<name>-<random>` name and checked again.
    5. The contents are emptied through the already-open descriptor. Each child directory's opened
       identity is bound to its no-follow `stat` before recursing and before `rmdir`, and mount points are
       never crossed.
    6. The quarantined entry is checked once more, then `rmdir`ed.

    The journal is never truncated in place. Every update, including `teardown_failed_partial` and the
    final 11-field receipt, goes to a unique `0600` sibling temp file. That file is fsynced and then
    atomically `os.replace`d over the receipt, and the directory is fsynced. If a write fails, only the
    temp file is removed, so the last durable journal stays intact. If `supabase stop` fails, the
    reservation is released and nothing is removed. If removal fails part-way, run `recover-teardown
    --receipt <path> --policy <policy>`. It accepts a `teardown_failed_partial` journal, or an interrupted
    `teardown_in_progress` journal that already has a quarantine name. Before it touches disk, it checks
    every journal field's type and that the fields agree with each other:
    - project id, trusted `sandbox_root`, UID and mode `0600`;
    - `workdir_dev`, `workdir_ino` and `files_removed` are non-negative ints (not bools);
    - `quarantine_name` is null or the exact `.teardown-<name>-<16 hex>` form;
    - `paths` is exactly `[workdir_realpath]` and `exports` is a list of paths inside it;
    - `approval_id` is null or a canonical UUID, and `started_at` is timezone-aware;
    - `stop_docker` is a strict bool. If it is true, `docker_stop_returncode` must be the int `0`; if
      false, it must be null.

    A contradictory journal, such as `stop_docker: true` with `docker_stop_returncode: 7`, is refused
    with `ValidationError` and nothing is changed. It then removes only the quarantined directory, or the
    original name if its `(st_dev, st_ino)` still matches, and atomically replaces the journal with the
    exact 11-field receipt. That receipt sets `verification.original_inode_deleted: true`.
    `verification.workdir_absent` is `true` only if the workdir name is really gone. If a different inode
    now sits at the workdir name, it is left untouched, `workdir_absent` is `false` and
    `workdir_name_reused_by_other_inode` is `true`. If neither the quarantine name nor the workdir name
    holds the original inode, deletion cannot be proven. In that case no receipt is written. The journal
    is atomically set to `teardown_unresolved_original_inode_not_found`, with
    `workdir_name_reused_by_other_inode` recorded, the call raises `ValidationError`, and an operator must
    investigate. That status is never recovered automatically.
    Status strings say what was actually done: for example, the Docker volume status (including the
    `analytics` volume) asks the operator to verify absence. It runs `supabase stop --no-backup` only when
    you pass `--stop-docker`.
  - Generated env-file grammar (strict): one `KEY=VALUE` per line, `KEY` matching `[A-Z][A-Z0-9_]*`, no
    spaces around `=`, no `export ` prefix, no quotes, no inline `#` comments, no `$`, backticks or
    backslashes, no CR, and no duplicate keys. Full-line `#` comments and blank lines are allowed.

Tests: `python3 -B -m unittest discover -s p11-platform/scripts/platform -p 'test_realdata_*.py' -v`.
For read-only sandboxes, set `ONECLICK_DRAFT_NO_WRITE=1`. The write tests are then skipped and the count is printed.

**Live execution stays blocked.** It can't run until the owner approves specific community IDs
(`org_ids` / `property_ids`) in a signed `approval_record`, and the policy leaves inert-draft mode
through a separately reviewed change. Until then, `execute` refuses to run.
