# Assumptions and Untested Items (INERT DRAFT)

## Verified facts (timestamped)

**Audit 2026-12-28 19:40 PST.** Provider facts came from the parent audit thread and were not re-queried here:
- GitHub `jeetjeet26/oneClicknext`: public repository.
- Supabase prod `lmjmutuggvzuadwreqxx`: 347 ledger rows ending `20261222183927`.
- Vercel `prj_086eNgJqvx0RNNShnXslImIB5hWc`: required release metadata is `meta.p11ReleaseCommit` and `meta.p11ReleaseBranch`; `git.deploymentEnabled: false`.
- Render: the data engine and brain worker deploy only through this pipeline's manual path. `googleCalendar` and `seo-audit-worker` are never deployed by this pipeline; their ids come only from the private `vars.RENDER_NEVER_DEPLOY_IDS`.
- Live operational posture and exceptions (branch protection, backups, scheduled jobs, service settings, provider access) are kept in private operator notes outside this public repository.

**Settled post-Wave-2B baseline 2026-12-29.** Re-verified locally and read-only (provider facts from the parent release thread):
- `HEAD` = `8b3ca53e82d51096ba653ccda1f872d48f6ae049`. `ls p11-platform/supabase/migrations/*.sql | wc -l` = 337 committed migrations ending `20261229034627`. Supabase prod `lmjmutuggvzuadwreqxx`: 350 ledger rows ending `20261229034627`. `hellop11.com` is live on the Wave 2B build; record the exact deployment id in the private release receipt. Every ledger comparison binds to an exact commit SHA and snapshot `contentHash`.
- Superseded pre-Wave-2B facts (334 committed + 3 worktree, 347 prod rows ending `20261222183927`) are kept above only as the original audit record.
- `.nvmrc` = `24.21.0`, `packageManager` = `npm@11.12.1`, `runtime.txt` = `python-3.11.16`.
- Both `requirements.txt` (123 pins) and `requirements-brain.txt` (5 pins) pass the strict exact-pin + 64-hex hash parser.
- The four `runtime-assets/*.sha256` sidecars match the prefixes in the brief (`20609631`, `ed68a8dd`, `fe2f0b37`, `24f54cd7`) and form the required inventory.
- The theme zip manifest has `gitSha 8611e06545706b53022a18e064da037b57a03495`, `themeVersion 2.3.4` and 69 file checksums.
  The 69 checksums match the 69 zip members one for one, excluding `build-manifest.json`. Source has 70 files; the extra one is
  `acf-json/.gitkeep`, excluded exactly as `build-siteforge-theme.mjs` `walkFiles()` excludes `.DS_Store`, `.gitkeep` and `build-manifest.json`.
  `drift_gate.py` independently finds `assets/js/analytics.js` mismatched against the zip manifest.
- `Dockerfile.community-brain` copies only `requirements-brain.txt` and `community_brain/`. The data engine itself does not import `community_brain`; only `tests/test_community_processors.py` does.
- `delivery-guard.ts`: `OUTBOUND_DELIVERY_PAUSED?.trim().toLowerCase() !== 'false'`. `workflow-delivery.ts`: hold when `WORKFLOW_DELIVERY_PAUSED` normalizes to `'true'`. `messaging.ts`: paused failure before Telnyx/Resend, with no Mailpit redirect.
- `p11-platform/supabase/config.toml` local ports: api 54321, db 54322, shadow 54320, pooler 54329, studio 54323, inbucket 54324, analytics 54327, edge inspector 8083; `db.seed.enabled = true` (the isolated copy must set it to false).
- The heuristic migration parser finds every allowlisted column in committed migrations. An unknown column now fails validation.

Live payment methods, billing posture (spend caps and overages), backup/PITR status and branch-protection status are maintained in private operator notes outside this public repository.

## Assumptions (linked to placeholders)

| Assumption | Placeholder |
|---|---|
| A separate staging Supabase project will exist; `riixdbjugzyxkjeyqfyk` is not assumed to be it | `<PLACEHOLDER_STAGING_SUPABASE_PROJECT_REF>` |
| Staging uses the 1 included Vercel Custom Environment, named `staging`, inside the production project | `<PLACEHOLDER_STAGING_VERCEL_ENV_SET>` |
| Render staging services are created on Hobby (2 envs/project) | `<PLACEHOLDER_STAGING_RENDER_*>` |
| Render env vars and datastores are unknown | `<PLACEHOLDER_RENDER_ENV_INVENTORY>` |
| `lumaleasing_config` / `reviewflow_config` stay out of the allowlist until exact safe columns and constraints are approved | `excluded_pending_approval` in the policy |
| `property_websites` (holds `wp_credentials` / `wordpress_credential_ref`) is excluded at the table level; no secret-bearing table is ever allowlisted | `denylist.table_level_exclusion_reasons` in the policy |
| Vercel `inspect --json` exposes `id`, `readyState`, `target` and `meta`; the Render API service object exposes `name`, `repo`, `branch`, `rootDir` and `environmentId` (untested; verify before activation) | — |
| The ACF Pro archive URL is supplied out of band and matches the committed `.sha256` sidecar | `<PLACEHOLDER_P11_ACF_ARCHIVE_URL>` |
| Staging live revisions are discoverable from the staging Web host and the staging Render services | `<PLACEHOLDER_STAGING_WEB_HOST>`, `<PLACEHOLDER_STAGING_RENDER_ENVIRONMENT_ID>` |
| Ledger-only exceptions are curated as `{"version", "sqlHash"}` pairs, and each target row has `statementCount == 1` | `<PLACEHOLDER_STAGING_LEDGER_ALLOWLIST_PATH>`, `<PLACEHOLDER_PROD_LEDGER_ALLOWLIST_PATH>` |
| The extract runs under a read-only role over an approved connection | `<PLACEHOLDER_READONLY_EXTRACT_ROLE>`, `<PLACEHOLDER_READONLY_EXTRACT_CONNECTION_REF>` |
| The historical ledger drift (140 repo-only / 150 prod-only) is curated into the post-migration (historical-only) allowlists; the pre-migration allowlists add only the reviewed pending migrations of the release SHA | `<PLACEHOLDER_*_LEDGER_ALLOWLIST_PATH>`, `<PLACEHOLDER_*_PRE_MIGRATION_REVIEWED_PENDING_ALLOWLIST_PATH>` |
| Done: `drift.py` and `drift_gate.py` both accept `('local', 'staging', 'production')`; staging capture uses the same read-only `supabase db query --linked --project-ref` path; `drift.py bundle` stays production-only | — |
| `route_components` logic stays inline in `detect-changes`; the gate is vendored at `p11-platform/scripts/platform/drift_gate.py` and the matrix/policy at `docs/release-pipeline/` | — |
| The approval signature mechanism is designed separately | `<PLACEHOLDER_APPROVAL_SIGNATURE_MECHANISM>` |
| Prices are as observed and must be re-verified before purchase | `<PLACEHOLDER_BILLING_OWNER_APPROVAL>` |
| `requirements-dev.txt` is hashed and installable with `--require-hashes --no-deps` alongside each runtime lock | (verify when vendoring the workflow) |

## Offline validations run

| Command | Result |
|---|---|
| `ONECLICK_DRAFT_NO_WRITE=1 python3 -B -m unittest discover -s p11-platform/scripts/platform -p test_drift_gate.py -v` | read-only drift_gate suite passes |
| `python3 -m unittest discover -s p11-platform/scripts/platform -v` | all tests pass (drift, drift_gate hermetic + 1 read-only live smoke, other platform scripts) |
| `python3 p11-platform/scripts/platform/drift_gate.py check-offline --repo-root .` | exit 2, `partial: true`: dependencies clean; artifacts drift (theme `analytics.js` only) |
| Draft-pack `validate_draft.py` (not vendored; outside this repo) | exit 0 at draft time |
| `node` + repo `js-yaml` load of the workflow | parses; DAG, gates, permissions, env-only inputs and checkout settings verified |
| `jq empty` on both JSON files | OK |
| `bash -n` on the preflight script; `--explain-inert` gives 0 using printf only, default gives 2, `ONECLICK_PREFLIGHT_INERT_DRAFT=0` gives 2 | OK |
| Secret-pattern scan (`sk-`, `gho_`, `ghp_`, `sbp_`, `rnd_`, `eyJ` JWT, private key headers) | no hits |

## Untested

- The workflow has never run on GitHub Actions. Action versions are unpinned tags (they must be pinned to reviewed SHAs before activation), and runner images are unverified.
- No ledger or catalog snapshot was captured from staging or prod. `check-ledger`/`check-catalog`/`check-release` were tested on fixtures only.
- `check-release` binding (implemented and fixture-tested): it runs read-only `git -C <repo-root> --no-optional-locks rev-parse --verify HEAD` and `status --porcelain --untracked-files=all` as argument lists (no shell). A non-git directory, any git error, a HEAD that is not exactly `--release-sha`, or any modified/untracked path yields a `checkout_identity` drift result (exit 2). The ledger, baseline and candidate snapshots are each loaded once and validated; the ledger must also match `--environment`/`--expected-project-ref`. Provenance is checked first: a ledger or candidate whose `source` or `projectRef` differs from the expected environment/project ref is invalid input (exit 1). With matching provenance, a ledger whose `migrations` or `catalogQueryHash` differ from the candidate yields a `snapshot_consistency` drift result (exit 2). The report records `verified_head_sha` and the `contentHash` of each snapshot (`ledger_snapshot_hash`, `baseline_snapshot_hash`, `candidate_snapshot_hash`). It does not prove that the snapshots were captured *after* the commit, or that the deployed artifact was built from this checkout; those remain operator receipts.
- `check-ledger --release-sha <40-hex>` only records the SHA in the report; it does not inspect a git checkout.
- No Vercel or Render CLI command in the workflow has been executed. Every provider/DB step begins with a draft `exit 1`.
- The source-side extract SQL and the typed output-schema validator are not implemented. The transforms are expressions on paper only.
- The isolated local stack, port overrides, egress blocking and any Mailpit/SMS capture adapter have not been built or tested.
- The signed theme verification (`SITEFORGE_THEME_SIGNING_KEY`) runs only in CI. The offline check is an unsigned checksum check.
- The migration parser is heuristic (CREATE TABLE / ALTER TABLE ADD COLUMN). It does not model renames or drops.
- Counts above are the settled `8b3ca53e` baseline; recompute from fresh snapshots immediately before any release.

## Known artifact drift: `oneclick-siteforge.zip`

`p11-platform/apps/web/runtime-assets/oneclick-siteforge.zip` still carries the `95db6635` theme drift:
`wordpress-theme/oneclick-siteforge/assets/js/analytics.js` changed after the zip was built, so its checksum no longer
matches the zip manifest (`gitSha 8611e065…`, theme `2.3.4`). The zip was intentionally NOT rebuilt here because
`SITEFORGE_THEME_SIGNING_KEY` is absent locally and an unsigned rebuild would fail signature verification. Once the key is
supplied (or in CI where the secret exists), run:

```sh
npm --prefix p11-platform/apps/web run siteforge:artifacts:build
```

then re-run `drift_gate.py check-offline`; the artifacts check should return clean.
