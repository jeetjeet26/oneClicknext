# OneClick Production Pipeline — INERT REVIEW DRAFT

> **INERT. NOT INSTALLED. NOTHING HERE DEPLOYS, CONNECTS, OR COPIES DATA.**
> This folder is documentation inside the repo. The workflow is a `.proposed.yml` and is
> NOT under `.github/workflows` (never move it there without a separate reviewed change). In `dry_run`
> only the guard job runs, and it executes no repository code. Every provider or DB command is preceded
> by a draft `exit 1`. The preflight script fails closed. The extract policy has `execution_enabled: false`.
> Every unverified service, credential and access setting is a `<PLACEHOLDER_*>` marker.

## Snapshot

| When | What |
|---|---|
| 2026-12-28 **19:40 PST** | Provider audit (GitHub, Supabase, Vercel, Render). Local `HEAD` `4df80741` (Wave 2A). Wave 2B had 19 modified and 13 untracked files, with migrations `20261229030000/030100/030200`. |
| 2026-12-28 **21:09 PST** | Worktree check. `HEAD` was still `4df80741` and `types/supabase.ts` was modified. The Wave 2B migrations had been renamed to `20261229034522_wave2b_inbound_sms_ledger.sql`, `20261229034548_wave2b_attribution_ils_branding.sql` and `20261229034627_wave2b_channel_authority_deliverables.sql` (20 modified, 11 untracked). |
| 2026-12-29 | Settled baseline. Wave 2B landed on `main` as `8b3ca53e82d51096ba653ccda1f872d48f6ae049`. 337 committed migrations ending `20261229034627`. Prod `lmjmutuggvzuadwreqxx` ledger: 350 rows ending `20261229034627`. `hellop11.com` live on the Wave 2B build (deployment id in the private release receipt). `drift.py` now accepts `source: 'staging'`. |

## File index

| File | Purpose |
|---|---|
| `docs/release-pipeline/environment-matrix.json` | Verified IDs, placeholders, plan options, and the **authoritative** path-to-component routing. Live payment methods, billing posture, backup status and branch-protection status are maintained in private operator notes outside this public repository. |
| `docs/release-pipeline/COST_AND_ISOLATION_COMPARISON.md` | Render Hobby vs Pro, shared isolation controls, itemized costs |
| `docs/release-pipeline/REAL_DATA_GOVERNANCE_AND_SINK_SPEC.md` | Source-side allowlist extraction, isolated local target, delivery holds, retention, approval |
| `docs/release-pipeline/T3_RELEASE_RUNBOOK.md` | Plain-English T3 workflow, release stages, rollback, placeholder table |
| `docs/release-pipeline/ASSUMPTIONS_AND_UNTESTED.md` | Verified facts, assumptions, offline validations, untested items |
| `docs/release-pipeline/oneclick-release-pipeline.proposed.yml` | Inert GitHub Actions draft (manual `dry_run` default). Stays here, never under `.github/workflows/` |
| `docs/release-pipeline/real_data_extract_policy.json` | Allowlist/denylist, transforms, JSON reconstruction, tiers, sinks, retention, approval schema |
| `docs/release-pipeline/local-realdata-preflight.proposed.sh` | Inert preflight (`--explain-inert` exits 0; otherwise exits 2) |
| `p11-platform/scripts/platform/drift_gate.py` | Read-only drift gate: `check-ledger`, `check-catalog`, `check-deps`, `check-artifacts`, `check-offline` (partial), `check-release` (fail-closed) |
| `p11-platform/scripts/platform/test_drift_gate.py` | Hermetic unit tests, plus a read-only smoke test against this repo |
| `p11-platform/scripts/platform/drift.py` | Read-only snapshot capture/compare/bundle. Sources: `local`, `staging`, `production` (bundle stays production-only) |

The draft pack's offline validator (`validate_draft.py`) was not vendored; it remains in the original
review folder outside this repository.

## Validate

```sh
python3 -m unittest discover -s p11-platform/scripts/platform -v
bash -n docs/release-pipeline/local-realdata-preflight.proposed.sh
bash docs/release-pipeline/local-realdata-preflight.proposed.sh --explain-inert
```

Run the drift gate on its own (read-only):

```sh
python3 p11-platform/scripts/platform/drift_gate.py check-offline --repo-root .
```

`check-offline` is marked `partial: true` and is never release evidence. Release evidence comes only
from `check-release`, which exits `1` unless the ledger snapshot, the expected baseline snapshot, the
live target snapshot, the environment, the release SHA, the project ref and the types hash are all supplied.

At the settled `8b3ca53e` baseline, `check-offline` exits `2` and reports the theme artifact drift.
`wordpress-theme/oneclick-siteforge/assets/js/analytics.js` (changed in `95db6635`) no longer
matches the `fileChecksums` in the `oneclick-siteforge.zip` manifest (`gitSha 8611e065…`, theme `2.3.4`).
The zip can only be rebuilt and re-signed with `SITEFORGE_THEME_SIGNING_KEY`, which is absent locally:
run `npm --prefix p11-platform/apps/web run siteforge:artifacts:build` once the key is supplied, or in CI.

## Wave 2B reconciliation checklist

- [x] Wave 2B landed on `main`: `8b3ca53e82d51096ba653ccda1f872d48f6ae049`.
- [x] Final Wave 2B migrations: `20261229034522_wave2b_inbound_sms_ledger.sql`, `20261229034548_wave2b_attribution_ils_branding.sql`, `20261229034627_wave2b_channel_authority_deliverables.sql`. 337 committed migrations in total.
- [x] `drift.py` accepts `source: 'staging'` (same `[a-z]{20}` project-ref rule as production).
- [ ] Decide whether the new Wave 2B tables belong on the denylist. `private.inbound_sms_replies` is already listed.
- [ ] Add `brand_name` and `brand_logo_url` to the `public.organizations` allowlist only after review (the Wave 2B migration is applied to prod).
- [ ] Regenerate the expected `types/supabase.ts` hash from `8b3ca53e`.
- [ ] Recount the repo vs prod ledger from fresh snapshots: 350 prod rows (ending `20261229034627`) vs 337 committed files (ending `20261229034627`). Refresh the ledger allowlist. Every ledger comparison binds to an exact commit SHA and snapshot hash (`contentHash`).
- [ ] Rebuild and re-sign `oneclick-siteforge.zip` (`npm --prefix p11-platform/apps/web run siteforge:artifacts:build` with `SITEFORGE_THEME_SIGNING_KEY`) so the theme drift gate is clean.
- [ ] Recheck GitHub `main` and production state just before any release.
