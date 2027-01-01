# Audit Log Architecture

Data model, emission helpers, redactor, retention, request-span trace
capture on failure, performance characteristics.

- **Audience**: Developers extending the audit log or wiring new emitters
- **Owner**: Platform / SRE

## Data model

The `AuditLog` table is the canonical compliance ledger. One row per
significant actor-driven event. Append-only at the application layer
(no procedure ever updates or deletes a row outside the retention
worker).

```
+------------------+         +------------------------+
|    AuditLog      |         |     RequestSpan        |
|------------------|         |------------------------|
| id (cuid)        |         | id (cuid)              |
| correlationId    +-------->+ correlationId (idx)    |
| organizationId   |    1..* | organizationId         |
| userId           |         | userId                 |
| actorType        |         | kind (db | temporal_*  |
| actorEmail/Name  |         |   | http_outbound)     |
| action (taxonomy)|         | name                   |
| category         |         | startedAt              |
| severity         |         | durationMs             |
| outcome          |         | status                 |
| resourceType/Id  |         | attributes (JSON)      |
| projectId        |         | errorMessage           |
| ipAddress        |         | createdAt              |
| userAgent        |         +------------------------+
| sessionId        |         (persisted ONLY on failure)
| metadata (JSON)  |
| durationMs       |
| createdAt        |
+------------------+
```

Indexes — composite on `(organizationId, createdAt DESC)`,
`(userId, createdAt DESC)`, `(action, createdAt DESC)`,
`(projectId, createdAt DESC)`. `correlationId` trace lookups run as a
Prisma JSON-path filter over the `metadata` column; a partial GIN index
is explicitly deferred to a later phase.

### Why a dedicated table

Audit events have different characteristics from operational logs:

| Property | App logs (consola / Datadog) | Audit log |
|---|---|---|
| Volume | High (10k+ rows/sec) | Low (~100 rows/day/active user) |
| Retention | Days | ≥90 days (compliance floor) |
| Mutability | Ephemeral | Append-only |
| Access | Staff / SREs | Admins + customer themselves |
| Schema | Loose | Tight closed taxonomy |

See [ADR-006](../adr/006-audit-log-separate-table.md) for the full
decision record. An existing logging stub (in a separate internal repo)
and `ProjectActivity` could not be extended to serve the audit-log
purpose without compromising one or both surfaces.

## Closed taxonomy

`AUDIT_ACTIONS` (in `packages/database/prisma/queries/audit-log.ts`) is
an `as const` array of 56+ action keys grouped by category prefix:

- `auth.*` — login, logout, MFA, impersonation, password
- `org.*` — organization + member + API key + integration lifecycle.
  `org.member.removed` attributes removal of another member to the session actor;
  `org.member.left` records a voluntary departure (`/organization/leave`, or a
  member removing themselves) with the leaving user as both actor and resource.
- `account.*` — personal API key lifecycle, and the OAuth authorization server:
  consent granted or revoked, `account.oauth.client_registered`,
  `account.oauth.client_registration_refused` and
  `account.oauth.authorization_refused` (see
  [OAuth registration and refusals](#oauth-registration-and-refusals))
- `project.*`, `story.*` — project + feature management
- `audit.*` — viewer + export + retention + REST API requests
- `admin.*` — staff-only actions (e.g. `admin.auditLog.viaApiKey`)
- `mcp.*` — MCP configuration, organization selection refusals, and platform tool argument type refusals
- `incident.*` — bridge from `IncidentEvent` lifecycle (state transitions only)
- `error.*` — open-namespace, populated by the automatic error-capture middleware

Any action not in the closed set still persists, but `buildAuditRow`
emits an `audit.unknown_action` warning log so a typo surfaces in
observability rather than failing the write.

## Emission helpers

Two patterns, both in `packages/database/prisma/queries/audit-log.ts`:

| Helper | Use when |
|---|---|
| `recordAudit(input)` | Default for procedure handlers + Temporal activities. Fire-and-forget — returns `void` synchronously. Failures route through `onAuditWriteFailure` (structured log + counter + stdout fallback). |
| `recordAuditTx(tx, input)` | When the audit row must commit/roll back atomically with another mutation. Accepts a Prisma transaction client and awaits the insert. Errors propagate. |

Both helpers run the metadata redactor unconditionally before insert
(see below). Callers are NOT trusted to redact themselves.

### Automatic error capture

`packages/api/orpc/middleware/audit-error-middleware.ts` wraps every
oRPC procedure call. When an `ORPCError` is thrown, the middleware
records an `error.*` audit row with the action mapped from the error
code, severity from the classifier, the cleaned stack trace, the
fingerprint (`sha256(type | code | topFrame)`), and the full cause
chain. Zero per-callsite work — every existing and future procedure is
covered.

The row also keeps a snapshot of the call's input. It is the raw input,
taken before the procedure's own validation, so a call refused for bad
input is captured too. The snapshot goes through the sensitive-key
redactor first and is only then cut to 8 KiB: a snapshot over the cap
is stored as a `_truncated` string, a prefix of the already redacted
JSON, so a `password` or `apiKey` past the cap is `[REDACTED]` there
too. A snapshot the redactor cannot walk is stored as a placeholder.

Before that, any field that carries a whole user-written body (a
document, a context source or its summary, a file, a prompt or skill, a
publishing draft, a private notebook, a chat transcript or an agent run's
execution record, a story, task, test case or other work item, a comment,
an answer to an open question, an architecture decision, a message or
feedback to a running agent) is replaced by
`{ redacted: true, bytes, contentHash }`, so a refused call never copies
that text into a row organization admins read. A body that is not a
string is recorded as `{ redacted: true }`, and a null one stays null.
The other fields, such as ids, versions, statuses, timestamps and file
paths, stay. The fields are listed per procedure path in
`REDACTED_BODY_FIELDS` in the middleware, as dotted paths that can reach
into nested objects and arrays: `content` on `projects.documents.update`,
`projectManagementAdditionalContext.prdContent` on `projects.create`,
`blocks[].content` on `frames.update`, `messages[].toolCalls[].result`
and `execution.finalResponse` on `agents.conversations.saveTurn`, and
`messages[].parts[].output` on `ai.chats.messages.add`. Secrets that are
not on the sensitive-key denylist, such as an OAuth callback's `code`,
are listed in `REDACTED_SECRET_FIELDS` in the same form and recorded as
`{ redacted: true }` alone, with no size or hash. The input of a listed
path is not trusted to be an object: each element of an array input has
its fields replaced the same way, and any other value is summarized
whole. A test checks every listed path and field against the router.
Paths whose input is private in full are skipped instead
(`ALWAYS_SKIP_PATHS` in the middleware).

An unlisted body is still recorded as sent, up to the 8 KiB cap: a new
procedure that takes user-written text needs its own entry.

### Automatic latency capture

`packages/api/orpc/middleware/audit-timing-middleware.ts` opens a
timing frame via `AsyncLocalStorage` before the procedure runs and
closes it on completion. `recordAudit` reads the elapsed value via
`getAuditTimingDurationMs()` and stores it in the row's `durationMs`
column. The success path drops the timing frame with zero cost.

## Sensitive-key redactor

`redactSensitiveKeys` runs at write time on every metadata payload.
Match is on the KEY name (case-insensitive substring), not the value —
a non-sensitive key whose value looks like a secret is preserved, and
a sensitive key with a benign value is still redacted.

Denylist (extend in `audit-log.ts` — no migration required):

```
password, passwd, pass, token, accesstoken, refreshtoken,
idtoken, bearer, apikey, api_key, secret, clientsecret,
cookie, authorization, pin, cvv, ssn
```

When a key matches, the entire value is replaced with `"[REDACTED]"` —
including nested objects and arrays — so a recursive walk never leaks
a secret nested deeper.

> **Naming note**: the REST middleware deliberately uses `keyPrefix` /
> `keyId` (not `apiKeyPrefix` / `apiKeyId`) when emitting
> `audit.api_request` rows, so the redactor does not strip the
> operator-visible identifiers. The prefix is non-secret by design (12
> chars, can't authenticate); the keyId is a CUID already exposed via
> the management UI.

## Tail-sampled request-span capture

The `RequestSpan` table captures deep observability spans (DB queries,
Temporal workflow / activity events, outbound HTTP calls) buffered
per-request in `AsyncLocalStorage` and persisted **ONLY on failure**.

- The success path drops the buffer with zero DB writes — the audit
  log stays clean, the storage cost stays proportional to the failure
  rate (≈ 1% of total traffic in practice).
- Buffer cap: 200 spans per request, enforced in the buffer helper.
- TTL: 7 days, enforced by the Temporal retention activity (mirrors
  the audit-log retention pattern).
- The trace panel in the row drawer fetches via `audit.tracedRequest`,
  which returns audit rows + spans interleaved by timestamp.

Wiring:

- Prisma `$use` middleware → buffers `kind: "db"`.
- Temporal `WorkflowInboundCallsInterceptor` +
  `ActivityInboundCallsInterceptor` → buffer `kind: "temporal_*"`.
- `recordAuditFromRequest` → flushes the buffer when the request
  outcome is `failure`, drops it when `success`.
- REST middleware in `audit/rest/routes.ts` → flushes if response
  status ≥ 400.

## Retention

The default retention floor is 90 days. Cleanup is opt-in:

- `FABRIC_AUDIT_LOG_RETENTION_ENABLED=true` (default `false`)
- `FABRIC_AUDIT_LOG_RETENTION_DAYS=90` (default `90`)

When enabled, a Temporal scheduled workflow
(`packages/temporal/src/workflows/audit-log-retention.ts`) runs daily,
batched-deletes rows older than the threshold, and emits an
`audit.retention.purged` row capturing the deleted count.

`RequestSpan` rows are purged on a separate, shorter schedule (7-day
default).

## Tamper-evidence: append-only (WORM) + cryptographic sealing

Two layers protect the integrity of the trail (SOC 2 CC7.1/CC7.2):

**1. Append-only (WORM) — always on.** A row-level `BEFORE UPDATE OR DELETE`
trigger (`audit_log_worm`, migration `20260702130000`) rejects every UPDATE
(except the FK `ON DELETE SET NULL` transition of `userId` / `organizationId` /
`projectId`) and every DELETE that has not opted into the retention bypass GUC
(`SET LOCAL app.audit_allow_delete = 'on'`, set only by the retention activity).
Because it is a trigger, it binds every role — including the table owner and
superusers — so the log is immutable through normal database access.

**2. Cryptographic sealing — opt-in.** The WORM trigger protects the log *while
it is intact*; it cannot, on its own, prove after the fact that nobody with
direct database ownership dropped the trigger, edited rows, and restored it.
Sealing closes that gap using the AWS-CloudTrail log-file-validation model:

- An hourly Temporal schedule (`audit-log-seal`, registered only when
  `FABRIC_AUDIT_LOG_SEALING_ENABLED=true`) computes a **seal** over the
  immutable content of every audit row in a time window, **chains** it to the
  previous seal, and **HMAC-signs** it with a key held *outside* the database.
- The seal covers every immutable column but deliberately **excludes**
  `organizationId` / `userId` / `projectId` — the three columns the WORM trigger
  lets transition to NULL on referent deletion — so a legitimate org deletion
  never raises a false tamper alarm. Their integrity is enforced by the trigger.
- Seals live in `audit_log_seal`, itself append-only (own `audit_log_seal_worm`
  trigger). Sealing runs off the insert hot path, so `recordAudit` stays fast.
- **Signing key**: `AUDIT_LOG_SIGNING_KEY` (preferred; from Secrets Manager /
  Key Vault) or, with zero config, a key HKDF-derived from `BETTER_AUTH_SECRET`.
  Each seal records a non-secret `keyId` (algorithm + fingerprint) so keys
  rotate non-destructively — set `AUDIT_LOG_SIGNING_KEY_PREVIOUS` during a
  rotation and old seals still verify.
- **Lag**: only rows older than `FABRIC_AUDIT_LOG_SEAL_LAG_SECONDS` (default
  300) are sealed, so in-flight inserts land before their window closes.

### Provisioning and rotating the signing key

The dedicated key is provisioned in Azure Key Vault as `audit-log-signing-key`
(with `audit-log-signing-key-previous` as its rotation partner) and injected into
the Temporal worker as `AUDIT_LOG_SIGNING_KEY` / `AUDIT_LOG_SIGNING_KEY_PREVIOUS`
(`deployment/azure/main.bicep`). GitHub Secrets are the source of truth: the
`sync-keyvault-secrets` CI job writes real values into Key Vault on each deploy
and rolls the worker onto a fresh revision. Until a real value is set the entry
stays at the `"placeholder"` written by the deploy pre-populate step — the worker
runs and seals, but keeps using the `BETTER_AUTH_SECRET`-derived fallback below.

**Initial provisioning** (per environment — dev, staging, prod):

1. Generate a high-entropy key: `openssl rand -base64 32`.
2. Set it as the `AUDIT_LOG_SIGNING_KEY` GitHub environment secret for that
   environment. Leave `AUDIT_LOG_SIGNING_KEY_PREVIOUS` unset until a rotation.
3. Trigger a deploy. `sync-keyvault-secrets` writes the value to Key Vault and
   rolls the worker; from the next hourly seal onward `keyId` reflects the
   dedicated key instead of the `BETTER_AUTH_SECRET`-derived fingerprint.
4. Confirm with `pnpm --filter @repo/database verify:audit-seals:<env>` — it
   exits 0, verifying both old (HKDF-fallback) and new (dedicated-key) seals.

> **Avoid an interim `"placeholder"` gap.** Because `"placeholder"` is a *non-empty*
> value, once the wiring deploys the sealer signs new seals with it (deterministic,
> publicly known → no real tamper-evidence) rather than the HKDF fallback. Prefer
> setting the real GitHub Secret in the *same* deploy that ships this wiring, so no
> seal is ever signed under `"placeholder"`. If seals were already written under it,
> set `AUDIT_LOG_SIGNING_KEY_PREVIOUS="placeholder"` alongside the first real key so
> those interim seals keep verifying, then clear it once they have been re-verified.

**Rotation** (non-destructive):

1. Set `AUDIT_LOG_SIGNING_KEY_PREVIOUS` to the *current* value of
   `AUDIT_LOG_SIGNING_KEY`.
2. Set `AUDIT_LOG_SIGNING_KEY` to a freshly generated value.
3. Deploy. New seals sign with the new key; old seals resolve via the `-previous`
   candidate, so `verify:audit-seals` stays green throughout.
4. Once every seal predating the rotation has been re-verified, you may clear
   `AUDIT_LOG_SIGNING_KEY_PREVIOUS`. Clearing it *before* those seals are verified
   makes them fail with `KEY_UNAVAILABLE`.

**Non-destructive fallback guarantee.** `BETTER_AUTH_SECRET` remains available as
the third key candidate, so seals written before any dedicated key was provisioned
keep verifying without a backfill or re-seal. Never roll a dedicated key back to
`"placeholder"` once real seals exist under it — use the `-previous` slot instead.

Verify the chain on demand — the tool an auditor runs to prove the trail is
intact — with:

```
pnpm --filter @repo/database verify:audit-seals            # local
pnpm --filter @repo/database verify:audit-seals:staging    # staging
pnpm --filter @repo/database verify:audit-seals:prod       # production
```

It re-derives every seal from the current rows and reports the first failure
(modified / inserted / deleted row, broken chain, forged seal, or missing key),
exiting non-zero. Design + crypto: `prisma/queries/audit-log-seal.ts`.

### Export of sealed windows to Log Analytics

Sealing proves the trail intact *inside* Postgres. The exporter gives it an
external, independently retained copy: every 15 minutes the opt-in
`audit-log-export` Temporal schedule streams the **oldest unexported sealed
window** to Azure Log Analytics. Only sealed windows are ever exported —
selection is driven by `audit_log_seal` rows, so the unsealed tail is
structurally unreachable.

- **Gate and configuration (default off).** The schedule registers only when
  `FABRIC_AUDIT_LOG_EXPORT_ENABLED=true` (mirroring the sealing gate). Ingestion
  additionally requires `FABRIC_AUDIT_LOG_EXPORT_DCE_ENDPOINT`,
  `FABRIC_AUDIT_LOG_EXPORT_DCR_ID`, and `FABRIC_AUDIT_LOG_EXPORT_STREAM_NAME`;
  if any is missing the run reports `not_configured` and touches nothing — no
  ingestion call and no marker, never a fake success. Batches are POSTed
  (gzip-compressed, managed-identity bearer token) to the Data Collection
  Endpoint/Rule ingestion URL, capped at 500 rows and ~1 MB serialized per POST.
- **At-least-once, marker after acceptance.** A window's marker row in
  `audit_log_export` (unique `sealSequence`, `rowCount`, and a SHA-256
  `contentHash` over the exported payloads; itself append-only under its own
  WORM trigger) is written **only after every batch for the window was accepted
  (HTTP 204)**. Any non-204 aborts the run before the marker, so the next run
  re-sends the same window with the same stable `AuditId`s (the `audit_log` row
  ids) and downstream deduplication by `AuditId` collapses the overlap.
- **Heartbeat.** When no sealed window is pending, the run posts one heartbeat
  record to the same stream instead — so a missing heartbeat in Log Analytics
  is the alertable signal that the exporter itself has stopped.
- **Status.** The exporter core (pure mapping/batching/hashing in
  `prisma/queries/audit-log-export.ts`, DB store in `audit-log-export-store.ts`,
  Temporal activity/workflow under `packages/temporal/src/`) has landed. The
  Azure IaC follow-up — provisioning the Data Collection Endpoint/Rule and
  wiring `FABRIC_AUDIT_LOG_EXPORT_*` into the deployment — is still pending:
  `deployment/azure/` provisions no ingestion target at HEAD, so enabling the
  exporter in the Azure deployment awaits that work. (Sealing itself is not
  self-hosted-only: the Azure IaC already enables it — see the signing-key
  provisioning above.)

## Multi-tenant isolation

Every read uses the standard XOR pattern:

```ts
// Org context
{ organizationId: orgId, userId: null }
// Personal context
{ organizationId: null, userId: callerId }
```

The REST verifier derives the scope from the API key itself
(`org_*` → org, `fab_*` → personal); query-string `organizationId`
parameters are NOT accepted on the public surface. RLS policies
applied via `pnpm --filter @repo/database apply:rls` enforce isolation
at the database layer as a defense in depth.

The hosted MCP routes share `recordPlatformArgumentRefusal` in
`apps/web/modules/saas/mcp/lib/gateway/record-platform-argument-refusal.ts`.
Its `mcp.tool.argument_type_denied` event belongs to the authenticated session
organization. An `mcp.session.organization_denied` event has no organization
because the requested organization's membership check failed.

The gateway schedules the insert in the background. The audit ledger collapses
repeated refusals from the same user in the same organization for the same tool
and schema argument path within a short window. Each type refusal emits a
console warning.

### OAuth registration and refusals

`POST /api/auth/oauth2/register` and `/api/auth/oauth2/authorize` accept callers
who are not signed in, so their rows have a system actor and neither a user nor
an organization. No organization or personal scope matches such a row: it is not
returned by the viewer, the export or the REST API, and is read from the
database or from the sealed export.

- `account.oauth.client_registered` carries the client id and name, client type,
  requested scopes and redirect URI hosts.
- `account.oauth.client_registration_refused` carries a reason code only. A
  request whose body was not JSON, or that the rate limit turned away, is not
  recorded.
- `account.oauth.authorization_refused` carries a reason code, the refused
  parameter's name when the answer identifies one, and the client id as sent in
  the query. The client id is null for a form `POST` and for a query that repeats
  it. One warning log event accompanies each row.

A reason code comes from the fixed list in `packages/auth/lib/oauth-refusal.ts`.
At either endpoint, a 4xx JSON answer with any other code or with no OAuth
`error`, such as the origin check's, and one whose body could not be read are
recorded as `unspecified`. A 404, a 429, and the router's answer to a body that
is not JSON or to another media type are not refusals.

The authorization rows are a signal for bursts of refused requests, not a
complete record. A refusal is recorded when:

- Fabric itself refuses the requested project, wherever the answer goes;
- the answer is a 4xx JSON error, such as a malformed project resource, a DPoP
  request, a form `POST` from an untrusted origin, or a person who may not
  authorize an agent; or
- the provider answers on the server's error page, `/api/auth/error`, which it
  does for an unknown or disabled client, a redirect URI the client did not
  register, and an unsupported `select_account` prompt.

A refusal the provider delivers to the client's own redirect URI is not
recorded, because that URL also holds whatever the client registered in it and
cannot be read reliably. With a registered client and redirect URI this covers
an invalid scope, response type, resource, claims or other malformed parameter, a
missing or unsupported PKCE challenge, and a `prompt=none` request that would
need the person. An authorization refused while it resumes inside sign-in,
consent or continue is answered by those endpoints and is not recorded either.

`packages/api/lib/oauth-refusal-audit.ts` records both refusals in the
background, from a copy of the answer. The body of a JSON answer is read only
when it is a byte stream, which the provider's answers are; they declare no
`content-length` to decide from first. It is read into one buffer of 64 KiB and a
byte, so no read takes more than that, and given up after a second, by a timer
and by the clock. A JSON answer that is longer, later or not a byte stream is not
parsed: a 4xx one is recorded as `unspecified`, and an authorization answered on
the error page as such JSON is not recorded. These limits are on what the audit
step takes from the copy. The copy is a branch of the response stream, so a chunk
that the client's own read takes from the producer is also queued on it until it
is cancelled.

How many rows one client can cause:

- Authorization refusals: about ten a minute per client address (the shared
  limiter's window is approximate), with one allowance for all callers whose
  address is unknown. Past that, or when the limiter does not answer within a
  second, a refusal leaves neither a row nor a warning.
- Registrations, accepted or refused: at most one row for each request the
  endpoint answers, with no separate allowance. The shared limit in
  `packages/api/lib/auth-rate-limit.ts` allows ten requests a minute per client
  address, but lets a request through when its store does not answer within five
  seconds, and tells callers without a known address apart by headers they
  choose. In production the provider also allows five a minute per address on
  each server instance. Neither is a strict bound on the number of rows.

Text taken from the request is cut to a fixed length and stripped of control
characters. An address is recorded in one spelling, which is also what the
allowance counts by: IPv6 in its shortest form, an IPv4 address in IPv6 form as
IPv4, and anything that is not an address as `unknown`.

## Performance characteristics

| Op | Cost |
|---|---|
| `recordAudit` synchronous call | Single allocation (input object) + microtask schedule. |
| Async insert | One row plus its composite btree index updates. ≈ 1 ms p99 in dev. |
| `audit.list` page query | One `findMany` keyset paginated on `(createdAt, id)`. ≈ 5 ms p99 for 50-row pages over 90-day data. |
| `audit.tracedRequest` join | Two `findMany`s by `correlationId` (audit + spans), merged client-side. Cap 200 spans + reasonable audit count → no N+1. |
| `RequestSpan` buffer on success | Zero DB writes. The buffer is local memory; the originating procedure never awaits an insert. |
| Composite-index hit ratio | All filterable columns (`action`, `actorId`, `projectId`, `createdAt`) are covered. |

## File map (load-bearing entry points)

- `packages/database/prisma/schema.prisma` — `AuditLog`, `AuditLogSeal`, `RequestSpan` models
- `packages/database/prisma/queries/audit-log.ts` — taxonomy, helpers, redactor
- `packages/database/prisma/queries/audit-log-seal.ts` — seal crypto (canonicalize, hash, sign, verify, key rotation)
- `packages/database/prisma/queries/audit-log-seal-store.ts` — DB orchestration (`sealNextAuditWindow`, `verifyAllAuditSeals`)
- `packages/database/scripts/verify-audit-seals.ts` — on-demand chain verifier (`verify:audit-seals`)
- `packages/temporal/src/{activities,workflows}/audit-log-seal.ts` — hourly sealing schedule
- `packages/database/prisma/queries/audit-log-export.ts` — exporter pure core (payload mapping, batching, content hash, marker-after-204 orchestration)
- `packages/database/prisma/queries/audit-log-export-store.ts` — exporter DB orchestration (`findNextUnexportedSeal`, `streamSealedAuditWindow`, `writeAuditExportMarker`)
- `packages/temporal/src/{activities,workflows}/audit-log-export.ts` — 15-minute export schedule (DCE/DCR ingestion, heartbeat when caught up)
- `packages/database/prisma/queries/component-incidents.ts` — incident bridge
- `packages/api/orpc/middleware/audit-error-middleware.ts` — auto error capture
- `packages/api/orpc/middleware/audit-timing-middleware.ts` — latency capture
- `packages/api/lib/audit.ts` — `recordAuditFromRequest`, observability wiring
- `packages/api/lib/request-span.ts` — span buffer + flush helpers
- `packages/api/modules/audit/` — oRPC procedures (list, export, stats, taxonomy, tracedRequest)
- `packages/api/modules/audit/rest/` — public REST surface
- `apps/web/modules/saas/settings/components/audit-log/` — viewer components

## Related docs

- [`README.md`](./README.md) — index of the feature's documentation.
- [`api.md`](./api.md) — public REST surface.
- [`client-tools.md`](./client-tools.md) — staff workflow for
  cross-tenant reads via API key.
- [`../adr/006-audit-log-separate-table.md`](../adr/006-audit-log-separate-table.md)
  — the decision to use a dedicated table rather than extend the
  operational log stream or `ProjectActivity`.

Global admin demotion on operator organization departure emits `account.role_changed`
with a system actor and the previous and resulting roles, in the role update transaction.
