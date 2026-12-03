# Mature feature defaults for new self-hosted installations

A new self-hosted installation turns on the feature flags that have proven
themselves in hosted use. Experimental and newly introduced features stay off
until they are promoted. Existing installations keep the flag values they
already resolve to when they upgrade.

## How it works

Each deployment stores one **feature-defaults generation** in the
`feature_defaults_installation` table:

- A deployment that existed before this mechanism shipped is pinned to
  generation `0` by the migration that creates the table.
- A fresh installation stamps the running release's generation
  (`FEATURE_DEFAULTS_GENERATION` in `packages/utils/lib/feature-flag-registry.ts`)
  the first time Fabric reads a feature flag.
- The stored generation is never rewritten. Upgrading Fabric does not change it.

A flag promoted under this policy carries `matureSince: <generation>` in the
registry. It resolves ON by default only for an installation whose stored
generation is at least `matureSince`. Resolution order is unchanged:

1. Organization override (for organization-scopable flags).
2. Deployment-wide override set in **Admin → Feature flags**.
3. The flag's `FABRIC_FEATURE_*` environment variable.
4. The registry default, including a mature default.

So an administrator who sets an environment variable to `false`, or turns the
flag off in the admin console, keeps the flag off. Promoted flags remain
configurable in the admin console like every other registered flag. Promotion
does not remove the flag or its dependent code.

If the generation cannot be read (for example, during a database outage), Fabric
applies no mature defaults and retries on the next read.

## Maturity policy

A default-OFF flag is eligible for promotion when all of these hold:

1. **Hosted enablement.** The flag has been ON deployment-wide in the hosted
   production deployment, without interruption, for at least 60 days. The
   evidence is the hosted override row together with the `featureFlag.updated`
   audit history for the key: the last change must have set the current ON
   value at least 60 days ago. Use `feature_flag_lifecycle.enabledSince` only
   when it postdates its 2026-11-30 backfill. For an environment-variable flag,
   use the deployment configuration history. The flag's age in the codebase is
   not evidence of hosted enablement.
2. **Stable.** No rollback of the flag and no open defect against the gated
   capability in that period.
3. **Self-contained.** The capability works on a fresh installation without
   extra infrastructure, credentials or per-organization setup. A flag whose
   capability needs such setup stays off until that setup is part of the
   standard installation.
4. **Not an opt-in by design.** Privacy-sensitive opt-ins, enforcement gates
   that block users, rollback levers and kill switches are not promoted.

Sixty days is the engineering default. A maintainer may require a longer period
for a flag with cost, data-retention or tenancy implications.

## Promoting a flag

1. Collect the hosted evidence above for the candidate. Record only dates,
   states and counts — never tenant names or data.
2. Add a row to the eligibility record below with the conditions evaluated, the
   evidence and the decision.
3. For an eligible flag, set `matureSince` to `FEATURE_DEFAULTS_GENERATION + 1`
   of the last published release. Flags promoted for the same release share one
   generation. `FEATURE_DEFAULTS_GENERATION` follows automatically.
4. Add a changeset that names the promoted flag.
5. Before release, validate the capability on a fresh self-hosted installation
   with no explicit value for the flag, and confirm that an upgraded
   installation keeps its previous value.

## Eligibility record

Initial evaluation on 2026-12-03 against hosted production. Evidence is the
global override row (ON) and the date of the last `featureFlag.updated` audit
entry, read in a read-only transaction. The 60-day cutoff was 2026-10-04.

| Flag | Conditions evaluated | Hosted evidence (ON since) | Decision | Generation |
|---|---|---|---|---|
| `MEETING_AGENDA` | 1–4 | 2026-08-12 | Promoted | 2 |
| `PROJECT_FAVORITES` | 1–4 | 2026-08-12 | Promoted | 2 |
| `MEETING_ACTION_ITEM_LINKING` | 1–4 | 2026-08-25 | Promoted (spends tokens only when a meeting is opened) | 2 |
| `OPENAPI_SPEC_CONTEXT` | 1–4 | 2026-08-25 | Promoted | 2 |
| `PROJECT_READINESS` | 1–4 | 2026-08-25 | Promoted | 2 |
| `PROJECT_SHORTCUTS` | 1–4 | 2026-08-25 | Promoted | 2 |
| `QUESTION_ASSIGNMENT` | 1–4 | 2026-09-02 | Promoted | 2 |
| `AI_ANSWER_RECOMMENDATIONS` | 1–4 | 2026-09-18 | Promoted | 2 |
| `CLI_CONNECTION_NUDGE` | 1–4 | 2026-09-18 | Promoted | 2 |
| `SIMPLIFIED_PROJECT_CREATION` | 1–4 | 2026-09-21 (5 changes 09-18 to 09-21, ON since) | Promoted | 2 |
| `TODO_LIST` | 1–4 | 2026-09-22 | Promoted | 2 |
| `AI_RECOMMENDED_LIFECYCLE` | 1–4 | 2026-09-28 | Promoted | 2 |
| `ROADMAP_RECOMMENDATIONS` | 1–4 | 2026-09-28 | Promoted | 2 |
| `GLOSSY_EDITION` | 1–4 | 2026-10-03 | Promoted | 2 |
| `PERSONAL_MEETINGS` | 4 | 2026-08-12 | Not eligible: privacy-sensitive opt-in | — |
| `PERSONAL_INSIGHTS_CACHE` | 4 | 2026-08-25 | Not eligible: privacy-sensitive opt-in | — |
| `MEETING_CONTEXT_IMPORT` | 4 | 2026-08-25 | Not eligible: privacy-sensitive opt-in | — |
| `ROLE_TAG_ENFORCEMENT` | 4 | 2026-08-25 | Not eligible: enforcement gate that blocks users | — |
| `MEETING_SYNC_CONTROLS` | 4 | 2026-09-09 | Not eligible: removes an editor capability; a policy choice per deployment | — |
| `CAPABILITY_GATING` | 3, 4 | 2026-09-22 | Not eligible: fail-closed gate on mutating actions | — |
| `PUBLISHING_SUITE` | 3 | 2026-09-03 | Not eligible: credit-spending sweep that also needs worker configuration | — |
| `LIVING_DOCS_REFRESH` | 3 | 2026-09-11 | Not eligible: paired with the worker-side sweep switch | — |
| `COMPANY_CONTEXT` | 3 | 2026-10-02 | Not eligible yet: scheduled crawls need crawler setup on a fresh installation | — |
| `CROSS_PROJECT_AI_CONTEXT` | 3, 4 | 2026-12-02 | Not eligible: requires an explicit organization override by design | — |
| `FEATURE_FLAG_RETENTION` | 1 | 2026-12-02 | Not yet: under 60 days | — |
| `PARLUME_MEETINGS` | 1 | 2026-10-06 | Not yet: under 60 days | — |
| `CHATGPT_PLAN`, `PROPOSAL_ARTIFACT` | 1 | 2026-10-13 | Not yet: under 60 days | — |
| `CONTENT_AWARE_CHUNKING`, `CREDENTIAL_MANAGER`, `REPORT_SUITE_V2`, `DECISION_REPLAY`, every `COPILOTKIT_*` flag | 1 | 2026-11-11 | Not yet: under 60 days | — |
| `CLOUD_DRIVE_FOLDERS` | 1 | 2026-11-30 | Not yet: under 60 days | — |
| Every other default-OFF registry flag | 1 | No hosted ON override | Not eligible | — |
