# Cost and Isolation Comparison (INERT DRAFT)

Snapshot: 2026-12-28 19:40 PST. Prices are as observed in the audit. Re-verify every price against live
pricing before any purchase. **This document authorizes no purchase or plan change.**

## Render: Hobby (current) vs Pro

| | Hobby (`hobby_minimum_safe`) | Pro (`pro_upgrade_if_needed`) |
|---|---|---|
| Workspace fee | **$0/mo** (current, `tea-d5rqjcn18n1s73dfkbt0`) | **+$25/mo**, plus compute |
| Environments per project | 2 (enough for production + staging) | More, including network-isolated environments |
| Private-network isolation | None. Services in one workspace can reach each other's private addresses. | Network-isolated environments block private Render traffic across the environment boundary |
| Blocks public internet / Supabase traffic? | No | **No.** Pro isolation does NOT stop a staging service from reaching prod Supabase or any public endpoint. |
| Staging compute | Separate services at their own plan rates (e.g. `standard` $25/mo each) | Same |

Render Pro is the **lowest qualifying plan** for Render private-network isolation (network-isolated
environments). That is subject to renewed verification of live pricing and plan features before purchase.
Pro isolation adds only private-network separation. The controls that actually keep staging away from
production data are the shared controls below, and they apply on either plan.

## Shared real-isolation controls (both plans)

1. Separate credentials per environment. Staging never holds prod `SUPABASE_SERVICE_ROLE_KEY`,
   `ENCRYPTION_KEY`, `CRON_SECRET` or provider tokens.
2. A separate Supabase project for staging (`<PLACEHOLDER_STAGING_SUPABASE_PROJECT_REF>`).
   `riixdbjugzyxkjeyqfyk` is unverified and must not be assumed to be staging.
3. Split the Vercel env vars. The `staging` Custom Environment needs its own set, and no staging variable
   may reference production Supabase or production credentials.
4. Delivery holds stay on outside production. `OUTBOUND_DELIVERY_PAUSED` must never trim and lowercase
   to `false`, and `WORKFLOW_DELIVERY_PAUSED` must be `true`.
5. No crons or webhooks in staging that point at production endpoints.
6. Never auto-deploy `googleCalendar` or `seo-audit-worker`.

## Upgrade trigger criteria (Render Pro)

Upgrade only if one of these becomes true, and only with `<PLACEHOLDER_BILLING_OWNER_APPROVAL>`:
- Services need private Render networking **within each environment** (for example, staging data-engine to a
  staging-only private service), and that private traffic must be separated from the other environment's
  services. Cross-environment private traffic should never be required; Pro is what blocks it at the network level.
- More than 2 Render environments are needed in one project.
- A compliance requirement explicitly asks for network-level separation.

## Itemized: plan fees vs recurring compute/usage

| Item | Type | Amount | Notes |
|---|---|---|---|
| Render workspace (Hobby) | Plan fee | $0/mo | Current |
| Render Pro (optional) | Plan fee | +$25/mo | Only on trigger |
| Render staging data-engine/worker | Compute | e.g. $25/mo per `standard`/1c-2g service | Optional; can use a smaller plan |
| Supabase org (Pro) | Plan fee | existing | Already Pro |
| Supabase compute credit | Credit | $10/mo, **already consumed** | New projects are charged in full |
| Supabase staging Micro | Compute | $0.01344/hr ≈ **$9.81 per 730h** | Plus storage/egress usage; incremental total depends on private billing settings |
| Supabase PITR (optional, 7d) | Add-on | ~**$100/mo** | Optional; current backup posture is in private operator notes |
| Vercel Pro | Plan fee | existing | 1 custom environment included (0 used) |
| GitHub `oneClicknext` | Plan | Public: $0 | See below (`<PLACEHOLDER_GITHUB_PLAN_DECISION>`) |
| Local Docker (synthetic + isolated real-data) | Local | $0 | Runs on the owner's Mac |

**GitHub.** Public repositories get branch protection and rulesets on Free. If the repo is made Private,
do not assume that a paid plan (GitHub Pro for a personal account, or Team) provides every protection
you need. Required-reviewer deployment protection for private-repo environments varies by plan and
account type. Verify branch rules, rulesets and environment deployment protection independently in
GitHub's current docs and settings before relying on them, and re-verify prices.

**Billing and operational posture.** Live payment methods, billing posture (spend caps and overages), backup/PITR status and branch-protection status are maintained in private operator notes outside this public repository. Do not change any payment method, spend setting or plan without the owner.
