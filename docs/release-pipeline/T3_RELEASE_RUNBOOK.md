# T3 Release Runbook (INERT DRAFT)

This is a plain-English guide for running OneClick releases from T3 Code. It describes a proposed future
process. Today's policy in `AGENTS.md` (direct fast-forward to `main`, Vercel and Render CLIs) still applies
until the owner adopts this draft.

## 1. Everyday work in a T3 worktree

1. Start a T3 thread with a worktree based on `origin/main` (`jeetjeet26/oneClicknext`).
2. Make the change and run the affected tests locally: web `npm test`/lint, data-engine `pytest`.
3. Run the offline drift gate: `python3 p11-platform/scripts/platform/drift_gate.py check-offline --repo-root <worktree>`.
4. Before pushing, fetch again. Other threads (such as Wave 2B) can move `main`. Reconcile, rerun the
   checks, then push.

### What the drift gate exit codes mean

| Exit | Meaning |
|---|---|
| `0` | Every **executed** check is clean, or each difference is explicitly expected: an allowlisted ledger version, a bound catalog exception, or a gitignored artifact absent offline. The JSON report always lists `executed_checks`, `expected_differences` and `omitted_checks`. With `check-offline` the report also says `partial: true` / `release_evidence: false`, and `omitted_checks` names the live ledger, catalog and signed-theme checks that did **not** run. A `0` from `check-offline` is never release evidence. |
| `2` | Unexpected drift. This includes a SQL hash or statement-shape mismatch, an unused, expired or mismatched exception, a missing inventory artifact, a theme source/zip/manifest mismatch, or an unpinned or unhashed requirement. The gate blocks. |
| `1` | Invalid or missing input. This includes a malformed snapshot or `contentHash`, and any required `check-release` evidence that is missing. CI treats it as a block. |

## 2. Local data loops

| Loop | Data | When |
|---|---|---|
| **Synthetic (default)** | existing local stack + `supabase/seed.sql` | Every change |
| **Isolated real-data (exception)** | `p11-realdata-isolated` with all 8 local ports overridden (see the policy), via the source-side allowlist only | Only with a signed `approval_record`; see `REAL_DATA_GOVERNANCE_AND_SINK_SPEC.md` |

## 3. Release stages (proposed workflow)

1. **Dispatch manually.** Triggers are commented out. Dispatch from `main` with `target_sha` equal to
   `origin/main`. There are no base-SHA inputs: diff bases are never caller-supplied.
2. **`inert-guard-and-plan`.** `mode` defaults to `dry_run`. In `dry_run` this is the **only** job that runs.
   It checks out nothing and runs no repo script; it validates inputs and prints the plan. In `deploy`
   mode it fails closed unless all of these hold: the enable variable is set, the repo is
   `jeetjeet26/oneClicknext`, the ref is `refs/heads/main`, the SHA is 40 hex and equals `git ls-remote`
   `main`.
3. **`detect-changes`.** Discovers **staging's own** live deployed revisions (staging Web, Data Engine and
   Brain Worker). It then reads the one authoritative mapping in `docs/release-pipeline/environment-matrix.json` and diffs each
   component with `git diff --name-only -z --no-renames`, split strictly on NUL bytes. Production never shares
   this base: `deploy-production` rediscovers production's own live revisions fresh. Brain-worker inputs (`community_brain/**`,
   `Dockerfile.community-brain`, `requirements-brain.txt`) are excluded from `data_engine`.
   `googleCalendar` and `seo-audit-worker` have no route.
4. **`qualify-and-drift-gate`.**
   - npm version check (`11.12.1`).
   - `check:schema-types-sync`, `check:schema-truth`, `check:foundation`.
   - `siteforge:verticals:qualify`, `siteforge:artifacts:drift-check` (this is the signed verification).
   - `npm run build` with an offline stub key, and PHP lint.
   - Data Engine and `community_brain` pytest suites.
   - Strict hashed check of both requirements files, then `check-offline`.
5. **`deploy-staging`.**
   1. Placeholder/format/collision guard. All four Render service ids (staging and production, data engine
      and brain worker) must be pairwise unique, and none may equal a never-deploy id from the private `vars.RENDER_NEVER_DEPLOY_IDS` (comma-separated, at least 2
      ids matching `^(srv|crn)-[a-z0-9]{20}$`; the guard fails closed if it is empty, short, malformed or a placeholder).
   2. Pre-migration `check-ledger` (allowlist = historical drift **plus** the reviewed pending migrations of this
      release SHA, `<PLACEHOLDER_STAGING_PRE_MIGRATION_REVIEWED_PENDING_ALLOWLIST_PATH>`) and `check-catalog` on **every** release.
   3. Apply exactly those reviewed pending migrations, one at a time in version order, with the staging-only
      `<PLACEHOLDER_STAGING_MIGRATION_COMMAND>`. `drift.py bundle` is strictly production-only and is never used on staging.
   4. Provision the gitignored ACF Pro archive from `$P11_ACF_ARCHIVE_URL` and verify its `.sha256`
      (stub-guarded: nothing downloads while the placeholder is unset), then the post-migration `check-release` with
      `--ledger-allowlist <PLACEHOLDER_STAGING_LEDGER_ALLOWLIST_PATH>` (historical drift only: every pending migration
      must now be applied, so none may remain repo-only).
   5. Vercel deploy to the **`staging` Custom Environment** (`--target=staging`, staging env vars only). Assert
      with `jq -e`: `readyState == "READY"`, `target == "staging"`, `meta.p11ReleaseCommit == $RELEASE_SHA`.
   6. Render staging deploys, then smoke tests. Before each deploy, verify the live service identity (name, repo,
      rootDir, branch, environment) via the Render API and re-run `git ls-remote --exit-code origin refs/heads/main`.
6. **Manual `production` approval.** This uses the GitHub `production` environment. The workflow cannot
   prove reviewers exist, so verify `protection_rules` via the GitHub API before activation
   (`<PLACEHOLDER_PRODUCTION_REVIEWERS>`; current status is in private operator notes).
7. **`deploy-production`.**
   1. Recheck `origin/main`, write the rollback receipt (`$PRE_DEPLOY_VERCEL_ID` = live `hellop11.com` id) and
      rediscover production's own live base SHAs.
   2. Run the pre-migration `check-ledger` (`<PLACEHOLDER_PROD_PRE_MIGRATION_REVIEWED_PENDING_ALLOWLIST_PATH>`) and
      `check-catalog`. Then, as two strictly separate steps:
      - **Preparation:** `drift.py bundle` builds the read-only review bundle of exactly the reviewed pending
        migrations (production only). It never applies migrations and rejects an empty pending manifest.
      - **Application:** after owner sign-off on that bundle, a separate approved execution step runs
        `<PLACEHOLDER_APPROVED_PROD_MIGRATION_APPLY_CMD>`.
      - **Zero pending migrations:** skip both `drift.py bundle` and the application command. The pre-migration
        `check-ledger`/`check-catalog` and the post-migration `check-release` gates still run.
      Provision and verify ACF Pro, then run the post-migration `check-release` with
      `--ledger-allowlist <PLACEHOLDER_PROD_LEDGER_ALLOWLIST_PATH>` (historical drift only).
   3. Build a **fresh production-configured candidate**:
      `vercel deploy --prod --skip-domain --archive tgz --meta p11ReleaseCommit="$RELEASE_SHA" --meta p11ReleaseBranch=main`.
   4. Verify that exact `$STAGED_PROD_URL` / `$STAGED_PROD_DEPLOYMENT_ID` with `jq -e` (`READY`,
      `target == "production"`, `meta.p11ReleaseCommit`, `meta.p11ReleaseBranch == "main"`).
   5. Recheck `origin/main`, and assert with `jq -e` that `hellop11.com` still serves `$PRE_DEPLOY_VERCEL_ID`.
      Abort if another release intervened.
   6. Promote **that** `$STAGED_PROD_DEPLOYMENT_ID`. Never the staging build: staging and production are
      two distinct Vercel deployment records.
   7. Deploy `srv-d5rqmn8gjchc73cfsc3g` and/or `srv-db8ktcs9v7es73el3veg` from the full SHA and wait for Live.
      Before each deploy, verify the live Render identity via the API and re-check remote `main` with `git ls-remote`.
8. **Verify.** `/api/health` returns 200 and the live deployment is the promoted id, with
   `meta.p11ReleaseCommit` equal to the SHA. Data-engine `/health` returns 200 and the worker is Live.

## 4. Rollback per layer

The IDs below are a **historical snapshot (2026-12-28 ~19:40 PST)**, given only as examples. Immediately before every
release, capture fresh full IDs and SHAs for rollback: the current `hellop11.com` deployment id, and each
Render service's current Live deploy commit. Never reuse old IDs; capture them immediately before every release.

| Layer | Rollback |
|---|---|
| Vercel | `vercel promote <previously recorded READY production deployment id>`. Use the id from the private pre-deploy receipt |
| Render data engine / worker | `render deploys create <service> --commit <recorded full previous live SHA>`. Record the full SHA in the private rollback receipt |
| Database | Forward-fix migration only. A restore is a last resort and needs owner approval; current backup posture is in private operator notes. |
| SiteForge theme artifact | Restore the previous signed zip + `.sha256` from git and redeploy web |

## 5. Placeholder table

| Placeholder | Meaning | Owner action |
|---|---|---|
| `<PLACEHOLDER_STAGING_SUPABASE_PROJECT_REF>` | Staging DB project | Create or verify (do not assume `riixdbjugzyxkjeyqfyk`) |
| `<PLACEHOLDER_STAGING_VERCEL_ENV_SET>` | Env values for the `staging` Custom Environment | Split from All-Environments |
| `<PLACEHOLDER_STAGING_RENDER_DATA_ENGINE_SERVICE_ID>` | Staging data engine | Create (cost: see cost doc) |
| `<PLACEHOLDER_STAGING_RENDER_BRAIN_WORKER_SERVICE_ID>` | Staging worker | Create or skip |
| `<PLACEHOLDER_STAGING_RENDER_ENVIRONMENT_ID>` | Render env (Hobby allows 2) | Create |
| `<PLACEHOLDER_RENDER_ENV_INVENTORY>` | Render env vars/datastores | Inventory and verify before activation |
| `<PLACEHOLDER_PRODUCTION_REVIEWERS>` | GitHub production reviewers | Configure, then verify via API |
| `<PLACEHOLDER_VERCEL_TOKEN_SECRET>` | CI Vercel token secret name | Create when enabling |
| `<PLACEHOLDER_RENDER_API_KEY_SECRET>` | CI Render key secret name | Create when enabling |
| `<PLACEHOLDER_STAGING_LEDGER_SNAPSHOT>` / `<PLACEHOLDER_PROD_LEDGER_SNAPSHOT>` | Format-2 ledger snapshot | Capture read-only |
| `<PLACEHOLDER_*_EXPECTED_BASELINE>` / `<PLACEHOLDER_*_LIVE_SNAPSHOT>` / `<PLACEHOLDER_*_POST_MIGRATION_*>` | Catalog snapshots | Capture read-only |
| `<PLACEHOLDER_*_CATALOG_EXCEPTIONS>` | Bound catalog exceptions | Author per release |
| `<PLACEHOLDER_TYPES_SHA256>` | Expected `types/supabase.ts` hash | Record per release |
| `<PLACEHOLDER_STAGING_LEDGER_ALLOWLIST_PATH>` / `<PLACEHOLDER_PROD_LEDGER_ALLOWLIST_PATH>` | Post-migration: accepted historical drift only (140/150) | Curate after Wave 2B |
| `<PLACEHOLDER_STAGING_PRE_MIGRATION_REVIEWED_PENDING_ALLOWLIST_PATH>` / `<PLACEHOLDER_PROD_PRE_MIGRATION_REVIEWED_PENDING_ALLOWLIST_PATH>` | Pre-migration: historical drift plus the reviewed pending migrations of this release SHA | Review per release |
| `<PLACEHOLDER_STAGING_MIGRATION_COMMAND>` | Reviewed staging migration apply | Design |
| `<PLACEHOLDER_APPROVED_PROD_MIGRATION_APPLY_CMD>` | Approved production migration application (separate from `drift.py bundle` preparation; skipped when zero are pending) | Design |
| `vars.RENDER_NEVER_DEPLOY_IDS` | Private never-deploy Render ids (googleCalendar, seo-audit-worker) | Configure privately; never commit |
| `<PLACEHOLDER_STAGING_SMOKE_SUITE>` | Functional checks | Define |
| `<PLACEHOLDER_BILLING_OWNER_APPROVAL>` | Plan upgrades | Owner |
| `<PLACEHOLDER_GITHUB_PLAN_DECISION>` | Public vs Private | Owner |
| `<PLACEHOLDER_READONLY_EXTRACT_ROLE>` / `<PLACEHOLDER_READONLY_EXTRACT_CONNECTION_REF>` | Extract identity | Design with approval |
| `<PLACEHOLDER_REALDATA_WORKDIR>` | Isolated workdir | Choose (`0700`) |
| `<PLACEHOLDER_LOCAL_MAILPIT_PORT>` / `<PLACEHOLDER_LOCAL_SMS_SINK_URL>` | Future capture adapters | Design (needs new transport-adapter code) |
| `<PLACEHOLDER_SALT_REFERENCE>` | Pseudonymization salt | Hold outside repo |
| `<PLACEHOLDER_APPROVAL_SIGNATURE_MECHANISM>` | approval_record signature verification | Design |

## 6. Wave 2B reconciliation and repo roles

- Reconcile only after Wave 2B settles. Follow the checklist in `README.md`.
- `jeetjeet26/oneClicknext` is canonical. `jeetjeet26/oneClick` is the historical archive (keep intact; stale
  ref at `README.md:212`). `jeetjeet26/oneClickv2` is an unused placeholder (keep intact). **No repo,
  branch, PR or project deletions.** Stale PRs #2/#3 and the 9 `codex/*` branches are listed for owner review only.
- Known repo artifact drift: the theme zip was not rebuilt after `95db6635` (see `ASSUMPTIONS_AND_UNTESTED.md`).
