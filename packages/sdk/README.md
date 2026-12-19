# @fabricorg/sdk

TypeScript client for Fabric's REST API, with resources for projects, saved
agents, workflows, coding instructions and more.

## Private dashboard drafts

Use a project-bound OAuth token with explicit `dashboard:read` consent for
dashboard operations. The server checks the requester's current project access
and provider grant on every call.

```ts
const report = await fabric.contexts.dashboardDraft("example-project", { kind: "report" });
const requirements = await fabric.contexts.dashboardDraft("example-project", { kind: "requirements" });
```

Omitting `kind` keeps the summary default and empty request body. Each call
fetches current authorized metrics and returns a private draft with its source
timestamp. The client sends each draft request once. The REST endpoint
`POST /api/v1/projects/{projectId}/contexts/dashboard/draft` accepts
`{"kind":"report"}` or `{"kind":"requirements"}`. MCP exposes the same selection
through `fabric_draft_project_dashboard` with `projectId` and `kind`; the existing
`fabric_draft_project_dashboard_summary` tool remains available.

## Install

```sh
npm install @fabricorg/sdk
# Or
pnpm add @fabricorg/sdk
```

## Client and authentication

`createFabric(options)` and `new FabricClient(options)` create the same client.
Supply an API key as `apiKey` or set `FABRIC_API_KEY` in the calling process.
The client sends it as a Bearer credential. Keep the key in server-side code
or a local script.

```ts
import { createFabric } from "@fabricorg/sdk";

const fabric = createFabric({
  apiKey: process.env.FABRIC_API_KEY,
  baseUrl: "https://example.com",
  org: "example-org",
});

const identity = await fabric.auth.whoami();
const projects = await fabric.projects.list();
```

| Option | Default or behavior |
| --- | --- |
| `apiKey` | `FABRIC_API_KEY`. A missing key throws `FabricAuthError`. |
| `baseUrl` | `FABRIC_BASE_URL`, then the default Fabric service. |
| `org` | `FABRIC_ORG`. The default organization slug. |
| `project` | `FABRIC_PROJECT`. The default project ID where the method accepts one. |
| `personal` | **Deprecated.** Personal context is retired. The client still reads `FABRIC_PERSONAL` (`1` or case-insensitive `true`) and throws `INVALID_CONTEXT` if an organization and personal context are both set. |
| `fetch` | Global `fetch`. Supply a compatible implementation to customize requests. |
| `timeoutMs` | 60,000 ms per attempt. |
| `retry` | `maxRetries` defaults to 2, `initialDelayMs` to 250, `multiplier` to 2, and `maxDelayMs` to 5,000. Set `maxRetries: 0` to disable retries. |
| `onEvent` | Optional callback for request, response, retry and error events. |
| `userAgent` | Optional `User-Agent` header. |
| `onUpgradeNotice` | Optional callback receiving the `X-Fabric-Cli-Upgrade` response header value when present. |

`withOrg(slug)`, `withProject(projectId)` and `withoutContext()` return new
clients. Use `withoutContext()` to clear organization and personal defaults
when the request's project determines its organization. Read the client’s
project default through `defaultProject`.

`withPersonal()` is **deprecated**. Personal context is retired. Use
`withOrg(slug)` for organization context, the only supported tenant context.

## Resources

The [SDK entry point](src/index.ts) also exports option, result and domain types.
The linked resource files define method signatures.

| Namespace | Methods |
| --- | --- |
| [`auth`](src/resources/auth.ts) | `whoami`, `listKeys`, `createKey`, `revokeKey` |
| [`orgs`](src/resources/orgs.ts) | `list` |
| [`projects`](src/resources/projects.ts) | `list`, `get`, `create`, `update`, `listCodeRepositories`, `listFeatures`, `getFeature`, `createFeature`, `updateFeature`, `assignFeature`, `listCategories`, `resolveCategoryValue`, `addCategoryValue`, `setFeatureCategories`, `fillFeatureCategories`, `refillCategories`, `getCategoryRefill`, `updateCategory`, `suggestCategoryInstruction`, `investigateProposal`, `getProposalInvestigation`, `preInvestigateFeature`, `getFeaturePreInvestigation`, `listTasks`, `listDocuments`, `getDocument`, `createDocument`, `updateDocument`, `listInstructionSets`, `createInstructionSet`, `updateInstructionSet`, `deleteInstructionSet`, `getPluginName` |
| [`workflows`](src/resources/workflows.ts) | `list`, `get`, `trigger`, `getExecution`, `listExecutions`, `cancelExecution` |
| [`prompts`](src/resources/prompts.ts) | `list`, `get`, `create`, `update`, `clearAllOverrides` |
| [`agents`](src/resources/agents.ts) | `list`, `get`, `invoke`, `invokeInstance`, `getInstanceExecution`, `execute` (**deprecated**, use `invoke`) |
| [`agentRuns`](src/resources/agent-runs.ts) | `search`, `list`, `get`, `cancel`, `getSchedule`, `setSchedule` |
| [`skills`](src/resources/skills.ts) | `list`, `get` |
| [`mcp`](src/resources/mcp.ts) | `listServers`, `listConfigs`, `getConfig`, `deleteConfig` |
| [`frames`](src/resources/frames.ts) | `list`, `get` |
| [`instructions`](src/resources/instructions.ts) | `getPublished`, `getRepositoryState`, `listRepositoryFiles`, `readRepositoryFiles`, `getRepositoryFile`, `resolveCheckout`, `createDownloadUrl`, `createFileDownloadUrls`, `createVersionFileDownloadUrls`, `submitRepositoryChange`, `submitChange`, `getProposalPullRequest`, `getOpenProposals`, `publishChange` |
| [`contexts`](src/resources/contexts.ts) | `linkedDocuments`, `linkWorkspaceDocument`, `unlinkWorkspaceDocument`, `readLinkedDocument`, `assemble`, `manifest`, `upsertSyncedFile`, `deleteSyncedFile`, `findMissingSyncedFiles`, `resetSyncedFiles`, `listCrossProjectDraftSources`, `generateCrossProjectDraft` |
| [`contextQuality`](src/resources/context-quality.ts) | `inspectAgentResult`, `checkAgentResult`, `inspect`, `evaluate` |
| [`contextQuality.runs`](src/resources/context-quality.ts) | `capabilities`, `create`, `list`, `get`, `cancel`, `compare` |
| [`memory`](src/resources/memory.ts) | `getTargets`, `listFiles`, `getFile`, `createUploadUrls`, `submitWrite`, `getWrite` |
| [`workspaces`](src/resources/workspaces.ts) | `list`, `get`, `listDocuments`, `readDocument`, `query` |
| [`chats`](src/resources/chats.ts) | `list`, `get`, `create`, `rename`, `update`, `delete`, `sendMessage` |
| [`reports`](src/resources/reports.ts) | `listTemplates`, `getTemplate`, `listExecutions` |
| [`integrations`](src/resources/integrations.ts) | `list`, `[slug].call(operation, args)`, and vendor operation paths such as `slack.channels.list()`. Vendor packages add types for their paths. |
| [`channels`](src/resources/channels.ts) | `list`, `send` |
| [`approvals`](src/resources/approvals.ts) | `list`, `approve`, `deny` |
| [`knowledge`](src/resources/knowledge.ts) | `getProjectTypes`, `search` |

The root exports `planPluginFiles`, `pluginPathFor`, `projectRulePathFor` and
`PLUGIN_LEFT_OUT_REASONS` for coding-tool file mapping, plus
`DOCUMENT_ERROR_CODES` for document errors.

## Cross-project drafting preview

Use an API key with `projects:read` to list eligible draft projects.
Drafting also requires `workspaces:read` because it can use linked Workspace documents.
The server checks enrollment and the key creator's current project access for each request.

```ts
const page = await fabric.contexts.listCrossProjectDraftSources({ org: "sample-team" });
const result = await fabric.contexts.generateCrossProjectDraft(
  { projectIds: ["project-a", "project-b"], prompt: "Summarize the release risks." },
  { org: "sample-team" },
);
```

The draft is returned with source statuses. A client can supply an abort signal.
Draft generation has automatic retries disabled because a new call can consume AI usage.

## Errors

- `FabricError` exposes `status`, optional `code` and optional structured `data`.
  Transport failures can use `NETWORK_ERROR` or `TIMEOUT`.
- `FabricAuthError` covers missing API keys and HTTP 401.
- `FabricForbiddenError` covers HTTP 403, including scope or access refusals.
- `FabricNotFoundError` covers HTTP 404.
- `FabricContextConflictError` exposes `conflict` for recognized synced-context
  file version conflicts (HTTP 409).

## Related references

- [Audit Log REST API](../../docs/audit-log/api.md) for direct HTTP calls.

## License

[MIT](LICENSE).


### Export your time

With an individual credential authorized for `time:export:self`,
`fabric.timeTracking.exportOwnCsv({ org, from, to })` returns `{ filename, csv }`.
Supply inclusive work dates (YYYY-MM-DD, up to 31 days). Notes and work-item
titles aren't included. Organization keys and project-bound sign-ins cannot
export someone's personal time.

### Project and accessible time reports

Use an individual OAuth token for the organization API. Neither shared API keys, personal keys, nor project-bound tokens can act on peer consent or run these reports. Time operations never add a permission to the underlying project. Dates are inclusive; the longest report covers 366 days.

| Scope | Methods on `fabric.timeTracking` | REST endpoint suffixes under `/api/v1/time-tracking/` (POST) |
| --- | --- | --- |
| `time:report:read` | `runReport`, `listQueries` | `reports/run`, `queries/list` |
| `time:report:export` | `exportReportCsv` | `reports/export` |
| `time:queries:write` | `saveQuery`, `favoriteQuery`, `removeQuery` | `queries/save`, `queries/favorite`, `queries/remove` |
| `time:access:request` | `findPeople`, `requestAccess`, `listAccess`, `revokeAccess` | `access/people`, `access/request`, `access/list`, `access/revoke` |

```ts
const input = { scope: "all-accessible" as const, from: "2026-11-01", to: "2026-11-30" };
const { rows, excludedRowCount } = await fabric.timeTracking.runReport(input);
const { csv, exportedRowCount } = await fabric.timeTracking.exportReportCsv(input);
```

For one project use `scope: "project"` and `projectId`. The organization comes from the sign-in; an optional `org` slug must match. The report, export and filters are checked against current rights on each call. A saved query shares filters only. Access decisions are made by the entry owner in the app, not through automation.
