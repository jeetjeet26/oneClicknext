# Supabase migration reconciliation, December 4 2026

## What changed

Two migrations that were already in `main` had never been applied to the production database. Both were applied on December 4 2026. The checked-in files were renamed to the versions Supabase recorded, so the repository matches the production migration history.

| Migration | Previous file version | Production receipt |
| --- | --- | --- |
| `protect_integration_credentials_and_ad_links` | `20261103232655` | `20261204212249` |
| `alpha_workflow_and_reporting_fixes` | `20261117234227` | `20261204212446` |

`types/supabase.ts` is stamped with `20261204212446`. No application code changed.

## Community Brain worker access

Every community has Community Brain switched on, but `brain_worker_can` let the worker process only communities with a `community_worker_grants` row. One row existed, for Acacia. Nothing in the application creates these rows. As a result, 343 jobs in 63 communities were never claimed: 331 memory projections and 12 uploaded files awaiting extraction.

Migration `20261204214031_community_brain_worker_default_access` lets the signed-in worker principal process every existing community. A grant row with `revoked_at` set still stops that principal for that community. The worker account's checks for deletion and bans are unchanged. Settings cannot pause a single community: `brain_remember_chat_adoption` turns every setting back on whenever it is saved.

Sign-in is unchanged. `community_brain_access_token_hook` still requires the worker account to hold a live grant, and the Acacia row expires on 2027-10-15. If the worker signs in with a password rather than a pre-issued key, renew that row or change the hook before that date. Do not revoke the Acacia row to pause Acacia.

The worker (`srv-db8ktcs9v7es73el3veg`) was redeployed from `40e80d33` as `dep-dc9j395g1s2s738g70l0` to pick up the Pillow 13 and brotli 1.2.1 security updates. Its previous deploy was `dep-dbh6rnvlot8c73au0v2g` at `4b63f19e`. The Render service still lists the old `codex/property-intelligence-siteforge-release` branch, because CLI 2.18 ignored the branch change.

## Production references

| Component | Reference |
| --- | --- |
| GitHub `main` before this record | `afc3a7f6df6a17f9ba7ab41a97458d10ec47626f` |
| hellop11.com | `dpl_BXi1zgqcDNeHKLDQfuGdNMGiiZs3`, built from `afc3a7f6`. Not redeployed: this record changes no runtime code. |
| Data Engine | Render deploy of `a7060851`. Not redeployed. |

## Verification

- The SQL stored in each migration receipt has the same MD5 as its checked-in file.
- Every function the workflow migration replaces had a production body that matched its previous migration exactly. No hand-applied change was overwritten. After the migration, each function body matches the checked-in source.
- The `anon` and `authenticated` roles can no longer read `integration_credentials` or write `ad_account_connections`. Signed-in users keep community-scoped reads of ad links. `service_role` keeps full access.
- As a signed-in user, ad links for the user's own property are readable and integration credentials return `permission denied`. As `service_role`, campaign facts, the lead funnel (including the new campaign keys), credentials and ad links are readable.
- Types regenerated from production match the checked-in types for every object these migrations touch. The remaining differences come from formatting in a newer generator version.
- Supabase security advisors reported the same findings before and after.
- Vercel production logs showed no errors after the change.
- `check-schema-types-sync`, `check-schema-truth` and `check-rls-policy-guards` pass.
- Worker access was tested on production data in a transaction that was rolled back. Acting as the worker principal: 70 of 71 communities were allowed, the one refused being a community revoked inside the test. Revoked communities, unknown communities and an unknown principal were refused. Five real jobs from different communities were claimed, one memory projection completed, and a file extraction claim could read its original from storage. After the migration was applied, the worker began clearing the backlog with no failures.
- The worker image built from `40e80d33` passed all 10 tests in `tests/test_community_processors.py`.

Not run: the local Docker database test `p11-platform/scripts/test-integration-token-access.py`, the `supabase/tests` SQL suite, and signed-in browser checks on hellop11.com.

## Rollback

- Worker access: restore the definition of `brain_worker_can` from `20261013235537_community_brain_worker_memory_and_manifests.sql`. Jobs that already finished stay finished.

- Security migration: restore the previous privileges with `grant all on table public.integration_credentials, public.ad_account_connections to anon, authenticated;`.
- Workflow migration: restore the previous function bodies from the migrations they replaced (`20260916011315`, `20260916053844`, `20260916084436`, `20260917001351`, `20261001225513` and `20261124175905`). No checked-in migration holds the previous `_brain_run_lead_score_batch`. Its production body differed from the current one only in checking `'rules-v3.0-evidence'`. Then drop `private.workflow_sms_consents`, `private.workflow_sms_optouts`, `private.sms_phone_key`, `public.record_workflow_sms_optout` and `tour_bookings.attribution`, and reset the `lead_score_batches.rules_version` default to `'rules-v3.0-evidence'`.
