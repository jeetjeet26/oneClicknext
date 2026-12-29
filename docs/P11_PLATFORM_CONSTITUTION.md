# P11 Platform Constitution

**P11 Console: Know what's working. Fix what isn't.** Real estate marketing from first impression to signed lease or closing, all on one set of facts.

Effective December 28, 2026. This is the current source of truth for product direction and standing rules.

## How to use this document

- When another plan, handoff, README section or rule file disagrees with this one on direction, this document wins. The owner's newer explicit instruction wins over both.
- [`AGENTS.md`](../AGENTS.md) and the [P11 release skill](../.cursor/skills/p11-deploy-pipeline/SKILL.md) govern how work is committed and released.
- Older documents remain useful as history and evidence. Do not restart work from their "current direction" or "next" sections.
- This document states rules. It does not claim that every rule is fully implemented or that any integration is live. Check the code and production evidence for that.
- Change a rule by editing this file in the same commit as the work that needs it.

## 1. SiteForge direction

SiteForge is native to the P11 Console. The delivery path is:

1. **Build.** GPT-6.3 Astra (`gpt-6.3-astra`) generates the website package from a saved snapshot of approved community facts and assets.
2. **Preview.** The console installs the complete site on WordPress/Cloudways staging and checks its pages, navigation, images and floor plans.
3. **Approve.** A person reviews the rendered staging site and approves that exact version.
4. **Deploy.** The console pushes the approved version to production after a verified backup.

Exporting a portable brief for work outside the console is optional. It never starts a build and is not required for delivery.

Direction changed four times. Only the last row is current:

| Stage | Direction | Status |
|---|---|---|
| Original | Blueprint generator with Sonnet and Fable model routing | Retained code for existing sites |
| September 8–12 | Personal Codex skill in each client project | Superseded; brief export remains available |
| October 7 | Astra package generation in the console, with a ZIP download | Built into the current path |
| **Current** | **Astra in the console, then staging preview, approval and deployment** | **Authoritative** |

A finished package, a passing check or an activated theme does not make a site approved or published. [P11_SITEFORGE_ASTRA.md](P11_SITEFORGE_ASTRA.md) has the technical contract.

## 2. One Approval Rulebook

Every product uses the same three choices:

| Setting | Who decides |
|---|---|
| **I approve** | The operator doing the work. This is the default. |
| **Our team approves** | A named teammate with access to the community. |
| **Client approves** | A named client contact. Use it only when the agency chooses client sign-off for that work. |

- **Client silence is never approval.** A reminder, deadline or opened link does not count as a decision.
- Approval applies to the exact version and destination that the person reviewed.
- Only a material change reopens approval, and only for the affected item. Material means a changed fact, price, offer, claim, legal text, audience, budget, destination or visible design. Fixing a typo does not reopen a whole site or campaign.
- Drafting, editing and previewing need no approval.
- The client portal is read-only today. Until it supports recorded decisions, a teammate records the client's explicit decision and its source.

### Five universal hard stops

No approval setting can override these. The work stops until the issue is resolved:

1. **Wrong access.** The actor, community, client or destination account does not match, or its authorization is missing or revoked.
2. **Unsupported or expired facts.** The work invents a fact, or presents an expired price or offer as current.
3. **Fair Housing, privacy or consent.** The content, targeting or data use breaks a legal or consent requirement.
4. **Money or publishing without authority.** Spending, sending or publishing exceeds what was explicitly approved.
5. **Unknown outcome or no recovery.** An earlier attempt is unresolved, or a destructive change has no verified backup.

## 3. Four-tier freshness

Freshness changes how a figure is disclosed. It never deletes, blanks or rewrites the stored figure.

| Tier | Rule | How to use the figure |
|---|---|---|
| **Fresh** | Updated within 24 hours | State it normally. |
| **Aging** | Over 24 hours, up to 7 days | State it with its "as of" date. |
| **Stale** | Over 7 days, or no reliable date | Keep it visible to staff with a warning. Do not volunteer it to prospects; confirm it first. |
| **Expired** | An explicit `expires_at` has passed | Keep it as history. Never present it as a current price or offer. |

- Age alone never makes a record expired.
- A failed or empty import never erases the last known price or availability.
- Leaving an expired price out of generated content is correct. Removing it from storage is not.
- Missing data is unknown. Never display it as `0` or `$0`.

## 4. Communities and product defaults

P11 natively supports several kinds of real estate. Apartments are not the assumed default.

- **First priority:** multifamily, new homes (homebuilders and master-planned communities), and build-to-rent.
- **Through profiles:** senior and 55+, and student housing. A 55+ claim requires a verified age qualification.
- Rental communities track applications and leases. For-sale communities track appointments, contracts and closings. Do not borrow one model's labels for the other.
- An unknown community type gets neutral wording and keeps full product access.

Standard products are on by default for every new and existing community, as required by [`AGENTS.md`](../AGENTS.md). Do not add activation switches, opt-ins or community allowlists. Access checks, provider authorization, and pausing or disconnecting an individual integration remain.

## 5. Basecamp boundary

Basecamp owns project management: tasks, assignments, deadlines, playbooks and discussion. P11 owns facts, product work, approvals, results and evidence.

P11 may link to Basecamp. It must not bring back the retired console task queues, including **Work & priorities** and **Quality & effort**. Product queues such as import jobs or review replies are execution, not project management, and stay in P11.

## 6. Models and sign-in

- Use existing models first. Do not train or fine-tune model weights until a measured return justifies it.
- Recording an action does not make it eligible for training.
- Keep the model recorded on each saved job. Do not silently substitute another.
- Email and password remains the default sign-in through Phases 1–3. Do not require MFA, magic links or single sign-on during those phases.

## 7. Five non-negotiable architecture rules

1. **Postgres owns state; Workflow owns execution.** Business state lives in Postgres. Workflows perform steps and can be resumed or replaced without losing the record.
2. **Tenant isolation survives service-role access.** Service-role code bypasses row-level security, so it must check the actor, organization and community itself on every read and write.
3. **Permission follows purpose.** Access granted for one use does not extend to another. Reading a source does not permit publishing it, training on it or sending it to an ad platform.
4. **Truth is versioned and reversible.** Facts keep their source, date, reviewer and history. Corrections add a version, and recovery uses a known earlier version.
5. **Scale is proven under failure.** Test retries, duplicates, timeouts, partial results and lost responses. A successful run in ideal conditions is not enough.

### Fair Housing and privacy separation

Internal reporting and ad-platform conversion exports are separate systems with separate permissions.

- **Internal BI** may connect an inquiry to its lease or closing for authorized staff.
- **Offline conversion exports** send only the minimum approved fields, for a recorded purpose and with the required consent.
- Never export protected-class data or likely proxies, screening results, conversation text or internal notes. Never use them for ad targeting or optimization.
- Internal BI access never grants permission to export.

## 8. Integration Qualification Ladder

Describe an integration by the highest level it has proven, with every lower level also met.

| Level | Name | Evidence required |
|---|---|---|
| **L0** | Planned | A documented need and owner. No working claim. |
| **L1** | Built | Code and automated tests pass with fixtures. |
| **L2** | Connected | A real account is authorized and a real read succeeds. |
| **L3** | Reconciled | Real production rows match the provider's totals, dates and account. |
| **L4** | Operating | Scheduled runs succeed, failures are visible, and recovery has been tested. |
| **L5** | Proven | Customers use it routinely and its effect on a decision or outcome is measured. |

Provider writes need their own evidence. A qualified read does not qualify a write. An integration drops a level when its evidence stops being true.

### Production row counts prevent shelfware

- Before calling a feature live, record its production row count, the number of communities represented and the newest row date. Exclude fixtures and tests.
- Zero production rows means the feature is not in use, whatever its tests or interface show.
- Before extending a feature with zero rows, get one real community using it, or retire it.
- A row count proves use, not correctness. L3 still requires reconciliation.
