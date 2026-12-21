# @fabricorg/sdk-mcp

Build an MCP server exposing the Fabric workspace catalog, integration tools
and built-in MCP App resources.

```sh
npm install @fabricorg/sdk-mcp @fabricorg/sdk
```

Pass a configured SDK client to `createFabricMcpServer({ fabric, name?, version? })`
and connect the returned server to your transport. The `FabricLike` type describes
the required client shape. The client supplies authentication, typically through
its `apiKey` option or `FABRIC_API_KEY`.

```ts
import { createFabric } from "@fabricorg/sdk";
import { createFabricMcpServer } from "@fabricorg/sdk-mcp";

const fabric = createFabric({ apiKey: process.env.FABRIC_API_KEY });
const server = createFabricMcpServer({ fabric });
```

For a ready-made stdio transport, call `runStdio()` from
`@fabricorg/sdk-mcp/stdio`. It builds the client from SDK environment defaults,
including `FABRIC_API_KEY`, `FABRIC_BASE_URL` and `FABRIC_ORG`. Keep stdout
available for MCP messages.

`fabric_export_my_time` is available through this SDK server and `fabric mcp serve`,
not the hosted MCP gateway. For stdio, supply an individual API key with
`time:export:self` through `FABRIC_API_KEY`. It accepts `from`, `to`, and an optional
organization slug (`org`). It returns at most 31 days of the requesting person's
time on projects they can still read, without notes or work-item titles.

For reports and peer requests, sign in with the CLI for one organization and start this server with `fabric mcp serve --use-sign-in`. `fabric auth login --time-scope report:read report:export` allows reading and exporting only what the signed-in user can access. The tools are `fabric_run_time_report`, `fabric_export_time_report`, and `fabric_list_time_queries`. Optional `queries:write` enables saving, favoriting and removing filters; `access:request` enables looking up eligible people and listing, requesting or ending sharing on a project. No tool can approve or deny a peer request. These are stdio tools, not hosted gateway tools.


`fabric_clear_prompt_overrides` is available through this SDK server and
`fabric mcp serve`. Use a personal API key with `prompts:write`. Supply `org`
with the selected organization slug. Set
`confirmOrganization` to `false` for your own defaults or `true` to include
the selected organization's defaults. The server checks your current role.
Use the stdio bridge for this operation. The hosted gateway does not expose it.

Use `FABRIC_MCP_APP_RESOURCES` and `readFabricMcpAppResource` to enumerate and
read built-in apps, `withFabricApp` to attach app metadata to a tool definition,
and `buildFabricVisualizePayload` to build a visualization payload. The package
also exports `FABRIC_BRAND` and `FABRIC_MARK_DATA_URI`.

See [MCP and CLI integration](../../docs/MCP_CLI_INTEGRATION.md).

[MIT](LICENSE).
