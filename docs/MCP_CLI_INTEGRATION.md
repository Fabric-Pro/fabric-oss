# MCP CLI Integration

This guide covers Fabric Portal's MCP CLI integration, agent handoff links, and interactive MCP Apps.

- **Audience**: Developers and operators
- **Owner**: Platform engineering

## Overview

`mcp-cli` is a lightweight CLI for interacting with MCP (Model Context Protocol) servers. It enables dynamic discovery of MCP tools, reducing context window bloat by loading tool schemas on-demand rather than upfront.

**Key Benefits:**
- **~99% token reduction** compared to static MCP tool loading
- **Dynamic discovery** - agents can find tools without pre-configuration
- **On-demand schema loading** - only fetch schemas when needed
- **Shell-friendly** - supports piping and JSON output for scripting

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                    Fabric Portal                                │
│  ┌─────────────────────────────────────────────────────────────┐│
│  │                   Orchestrator                              ││
│  │  ┌─────────────────────────────────────────────────────────┐││
│  │  │  fabric-ai-tools.ts (Virtual Tools)                     │││
│  │  │  - fabric_mcp_list                                      │││
│  │  │  - fabric_mcp_grep                                      │││
│  │  │  - fabric_mcp_schema                                    │││
│  │  │  - fabric_mcp_call                                      │││
│  │  └─────────────────────────────────────────────────────────┘││
│  │                          │                                  ││
│  │                          ▼                                  ││
│  │  ┌─────────────────────────────────────────────────────────┐││
│  │  │  fabric-ai-handler.ts                                   │││
│  │  │  (Handles fabric_mcp_* tool execution)                  │││
│  │  └─────────────────────────────────────────────────────────┘││
│  └─────────────────────────────────────────────────────────────┘│
│                            │                                    │
│                            ▼                                    │
│  ┌─────────────────────────────────────────────────────────────┐│
│  │              @repo/fabric-ai Client                         ││
│  │  mcpCliList(), mcpCliGrep(), mcpCliSchema(), mcpCliCall()   ││
│  └─────────────────────────────────────────────────────────────┘│
│                            │                                    │
└────────────────────────────│────────────────────────────────────┘
                             │ HTTP
                             ▼
┌─────────────────────────────────────────────────────────────────┐
│                  Fabric AI Server (Go)                          │
│  ┌─────────────────────────────────────────────────────────────┐│
│  │  /mcp-cli/* endpoints                                       ││
│  │  - POST /mcp-cli/list                                       ││
│  │  - POST /mcp-cli/grep                                       ││
│  │  - POST /mcp-cli/schema                                     ││
│  │  - POST /mcp-cli/call                                       ││
│  └─────────────────────────────────────────────────────────────┘│
│                            │                                    │
│                            ▼                                    │
│  ┌─────────────────────────────────────────────────────────────┐│
│  │  internal/tools/mcpcli/mcpcli.go                            ││
│  │  (Go wrapper for mcp-cli binary)                                      ││
│  └─────────────────────────────────────────────────────────────┘│
│                            │                                    │
└────────────────────────────│────────────────────────────────────┘
                             │ subprocess
                             ▼
┌─────────────────────────────────────────────────────────────────┐
│                  mcp-cli Binary                                 │
│  (Installed via: curl -fsSL .../install.sh | bash)              │
│                            │                                    │
│                            ▼                                    │
│  ┌─────────────────────────────────────────────────────────────┐│
│  │              mcp_servers.json                               ││
│  │  (Config file with MCP server definitions)                  ││
│  └─────────────────────────────────────────────────────────────┘│
│                            │                                    │
│                            ▼                                    │
│  ┌───────────────┐  ┌───────────────┐  ┌───────────────┐       │
│  │ MCP Server 1  │  │ MCP Server 2  │  │ MCP Server N  │       │
│  │  (stdio/HTTP) │  │  (stdio/HTTP) │  │  (stdio/HTTP) │       │
│  └───────────────┘  └───────────────┘  └───────────────┘       │
└─────────────────────────────────────────────────────────────────┘
```

## Installation

### 1. Install mcp-cli Binary

On the Fabric AI server machine:

```bash
# Using the install script
curl -fsSL https://raw.githubusercontent.com/philschmid/mcp-cli/main/install.sh | bash

# Or using bun
bun install -g https://github.com/philschmid/mcp-cli
```

### 2. Configure MCP Servers

Create `mcp_servers.json` in one of these locations:
- Current directory (`./mcp_servers.json`)
- Home directory (`~/.mcp_servers.json`)
- Config directory (`~/.config/mcp/mcp_servers.json`)

Example configuration:

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "."]
    },
    "github": {
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": {
        "Authorization": "Bearer ${GITHUB_TOKEN}"
      }
    },
    "deepwiki": {
      "url": "https://mcp.deepwiki.com/mcp"
    }
  }
}
```

## Virtual Tools

The following virtual tools are available to AI agents via the orchestrator:

### fabric_mcp_list

List all available MCP servers and their tools.

**Input:**
```json
{
  "withDescriptions": false  // Optional: include tool descriptions
}
```

**Output:**
```
**filesystem**
  - read_file
  - write_file
  - list_directory

**github**
  - search_repositories
  - get_file_contents
```

### fabric_mcp_grep

Search for tools by glob pattern across all servers.

**Input:**
```json
{
  "pattern": "*file*",       // Required: glob pattern
  "withDescriptions": false  // Optional: include descriptions
}
```

**Output:**
```
- filesystem/read_file - Read the contents of a file
- filesystem/write_file - Write content to a file
- github/get_file_contents - Get contents of a file
```

### fabric_mcp_schema

Get the full JSON schema for a specific tool.

**Input:**
```json
{
  "serverTool": "filesystem/read_file"  // Required: server/tool format
}
```

**Output:**
```json
{
  "name": "read_file",
  "server": "filesystem",
  "description": "Read the complete contents of a file as text",
  "inputSchema": {
    "type": "object",
    "properties": {
      "path": {
        "type": "string",
        "description": "Path to the file to read"
      }
    },
    "required": ["path"]
  }
}
```

### fabric_mcp_call

Execute an MCP tool with arguments.

**Input:**
```json
{
  "serverTool": "filesystem/read_file",  // Required: server/tool format
  "arguments": {
    "path": "./README.md"
  }
}
```

**Output:**
```
# Project README
...file contents...
```

## Agent Workflow

The recommended workflow for agents using MCP CLI tools:

1. **Discover** - Use `fabric_mcp_grep` to find relevant tools
   ```
   fabric_mcp_grep pattern="*search*"
   ```

2. **Inspect** - Use `fabric_mcp_schema` to get parameter details
   ```
   fabric_mcp_schema serverTool="github/search_repositories"
   ```

3. **Execute** - Use `fabric_mcp_call` to run the tool
   ```
   fabric_mcp_call serverTool="github/search_repositories" arguments={"query": "mcp server"}
   ```

## Comparison with Fabric's Existing MCP

| Aspect | Existing Fabric MCP | mcp-cli Integration |
|--------|---------------------|---------------------|
| Discovery | Semantic search via Qdrant | Pattern matching via glob |
| Schema Loading | During routing (upfront) | On-demand via `fabric_mcp_schema` |
| Execution | Native SDK clients | Subprocess via mcp-cli |
| Use Case | Orchestrator's planning phase | Agent runtime tool discovery |
| Token Usage | ~8.7K tokens (optimized) | ~400 tokens (minimal) |

**When to use which:**
- **Orchestrator planning**: Use Fabric's existing semantic search (more intelligent matching)
- **Agent runtime**: Use mcp-cli tools (more flexible, on-demand discovery)

## Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `MCP_CONFIG_PATH` | Path to mcp_servers.json | Auto-detected |
| `MCP_TIMEOUT` | Request timeout in seconds | 30 |
| `MCP_CONCURRENCY` | Max parallel server connections | 5 |
| `MCP_MAX_RETRIES` | Retry attempts for transient errors | 3 |

## Troubleshooting

### mcp-cli not found

Ensure mcp-cli is installed and in PATH:

```bash
which mcp-cli
mcp-cli --version
```

### No servers found

Check that mcp_servers.json exists and is valid:

```bash
mcp-cli  # Should list servers
```

### Connection errors

Check server configuration and ensure required environment variables are set.

## `@fabricorg/cli` and `@fabricorg/sdk-mcp` Commands

The published `@fabricorg/cli` and `@fabricorg/sdk-mcp` packages expose first-class terminal commands and programmatic helpers for Fabric Agents, MCP Gateway tool calls, and interactive MCP Apps. The MCP SDK reports the version from its own package metadata.

### Agent Delegation & Subscriptions (`fabric agents`)

`fabric agents delegate` and `fabric agents desktop` generate handoff links. Replace the example project ID and server URL with values from your configured environment.

```bash
# Print a link to your configured Fabric Agents server
fabric agents delegate \
  --project "your-project-id" \
  --prompt "Summarize the tests for this component" \
  --target remote \
  --server-url "https://agents.example.com" \
  --harness claude-max \
  --quiet

# Print a Fabric Agents Desktop link (fabricagents://allSessions?...)
fabric agents desktop --project "your-project-id" --quiet

# List recognized subscription harnesses
fabric agents subscriptions --format json
```

Open the remote link in a browser that can reach the configured server. If you start a coding task there, check its session for execution status, provider, and usage.

To open the Desktop link, install [Fabric Agents Desktop](https://agents.fabric.pro) on that machine and confirm it is registered to handle `fabricagents://`. The example targets the All Sessions view.

The harness list describes CLI options. Check provider availability on the execution host.

For terminal execution on an existing Fabric Agents server, use the separate `fabric-cli` client with that server's authenticated connection and workspace. Follow the [Fabric Agents CLI reference](https://github.com/Fabric-Pro/fabric-agents/blob/fabric-main/apps/docs/content/docs/reference/cli.mdx) to create a session, send a prompt, and inspect the messages.

### MCP Gateway, Durable Tool Execution & MCP Apps (`fabric mcp`)

```bash
# List tools exposed by the Fabric MCP Gateway (stateless by default; use --no-stateless for a persistent session)
fabric mcp tools --stateless

# Execute an MCP tool with a 24-hour idempotency receipt
fabric mcp call <tool-name> --durable --idempotency-key <key> --input '{"projectId":"proj_123"}'

# List or inspect interactive Fabric MCP Apps (ui://fabric/*)
fabric mcp apps
fabric mcp apps --uri ui://fabric/visualize --json

# Run a local stdio MCP server bridged to your Fabric organization
fabric mcp serve --project <project-id>
```

Durable calls are scoped to the authenticated organization, user, credential identity, project binding, selected server or MCP configuration, tool, key, and canonical argument hash. A matching completed call is not executed again for 24 hours. The gateway either replays a safe stored result or returns a non-error receipt containing the execution ID and completion time. When `_meta.durableExecution.resultWithheld` is `true`, the historical result is omitted and the receipt directs the caller to the matching get/list tool for current state. A live call reports that it is in progress, while a failed or expired receipt, or a `RUNNING` receipt older than 10 minutes, can be reclaimed. Without `--idempotency-key`, `--durable` runs the tool without deduplication and reports `reason: "no_idempotency_key"`.

### Built-in Interactive MCP Apps (`ui://fabric/*`)

Both the HTTP MCP Gateway (`/mcp` and `/api/mcp-gateway`) and `@fabricorg/sdk-mcp` serve self-contained `text/html;profile=mcp-app` resources built with the Fabric UI Kit (`#bc3e0b` warm vermilion palette, 3-arc Fabric mark, SHA-256 script CSP, and A2UI v0.9.1 runtime). Users can sign in using OAuth 2.1 with PKCE (`Bearer fat_xxx`), Personal API Keys (`Bearer fab_xxx`), Organization API Keys (`Bearer org_xxx`), or `fabric login` and ask the MCP server for their projects, artifacts, and assigned tickets:

| Resource URI | Companion Tools | Description |
|---|---|---|
| `ui://fabric/project-dashboard` | `fabric_list_projects`, `fabric_get_project`, `fabric_list_frames`, `fabric_get_frame`, `fabric_list_workspaces`, `fabric_get_workspace`, `fabric_list_artifacts`, `fabric_get_artifact`, `fabric_get_identity` | Interactive **Fabric Projects** and **Fabric Artifacts & Workspaces** cards with KPI metrics, artifact surface/kind badges, and 1-click **Open Artifact in Portal**, **Open in Fabric Desktop**, and **My Assigned Tickets** actions |
| `ui://fabric/agent-delegation` | `fabric_list_features` (`assignedToMe: true`), `fabric_get_feature`, `fabric_list_project_pm_assigned_items`, `fabric_list_tickets`, `fabric_delegate_agent`, `fabric_subscription_status` | Interactive **Fabric Tickets & Backlog** (`Tickets Assigned to You`) and **Agent Delegation** cards with ticket priority/status/task progress and 1-click **Start Ticket in Fabric Desktop** or **Delegate Ticket to Remote Server** actions |
| `ui://fabric/workflow-visualizer` | `fabric_list_workflows`, `fabric_get_workflow`, `fabric_execute_workflow` | Visual DAG pipeline inspector for workflow steps actually returned by the server |
| `ui://fabric/genie-insights` | `fabric_query_workspace`, `fabric_search_knowledge`, `fabric_list_documents`, `fabric_get_document` | Databricks Genie Agents & Lakebase workspace card with hybrid RAG citations, SQL, and metric summaries |
| `ui://fabric/visualize` | `fabric_visualize` | Declarative A2UI v0.9.1 canvas rendering KpiGrid, BarChart, LineChart, DataTable, BadgeList, and Timeline |

### The 3 MCP Entry Points & When to Use Each

Fabric exposes the same workspace catalog, authentication model, and `ui://fabric/*` MCP Apps across three transport entry points so every MCP client can connect using its preferred standard:

| Entry Point | Production URL / Command | Transport | Best For |
|---|---|---|---|
| **1. Primary MCP Gateway** *(Recommended)* | `https://fabric.pro/api/mcp-gateway` or `https://fabric.pro/api/mcp-gateway/projects/<project-id>` | Streamable HTTP (`2025-11-25`) | **Claude Code, Codex CLI, Cursor, VS Code, Fabric Desktop, Remote Fabric Agents Server** — exposes all 169 platform tools + connected 3rd-party MCP servers + OAuth 2.1 PKCE browser sign-in + project scoping + 24-hour idempotent durable calls |
| **2. Canonical `/mcp` Short-Path** | `https://fabric.pro/mcp` (`?stateless=1` supported) | Streamable HTTP (`2025-11-25`) | **claude.ai, ChatGPT Connectors, OpenCode, and MCP App hosts** that expect the canonical `/mcp` root path with `.well-known/oauth-protected-resource` discovery |
| **3. Local Stdio Bridge (`@fabricorg/sdk-mcp`)** | `fabric mcp serve` (or `npx -y @fabricorg/sdk-mcp`) | `stdio` JSON-RPC | **Stdio-only desktop clients or local scripts** that prefer spawning a local process authenticated via `fabric login` (`~/.config/fabric/config.json`) or `FABRIC_API_KEY` |

#### Production Setup Commands

```bash
# Claude Code (Zero-Key Browser OAuth 2.1 PKCE)
claude mcp add --transport http fabric https://fabric.pro/api/mcp-gateway

# Codex CLI
codex mcp add fabric --url https://fabric.pro/api/mcp-gateway

# OpenCode (~/.config/opencode/opencode.json)
# { "mcp": { "fabric": { "type": "remote", "url": "https://fabric.pro/mcp", "enabled": true } } }

# Local Stdio Bridge (Claude Desktop / Cursor stdio mode)
npm install -g @fabricorg/cli@latest @fabricorg/sdk-mcp@latest
fabric login --url https://fabric.pro
fabric mcp serve
```

## Related Files

- `services/fabric-ai-server/internal/tools/mcpcli/mcpcli.go` - Go wrapper
- `services/fabric-ai-server/internal/server/delegated.go` - HTTP endpoints
- `packages/fabric-ai/client.ts` - TypeScript client methods
- `packages/sdk-mcp/src/mcp-apps.ts` - SDK MCP Apps & A2UI v0.9.1 catalog
- `packages/cli/src/commands/agents/index.ts` - `fabric agents` CLI commands
- `packages/cli/src/commands/mcp/index.ts` - `fabric mcp` CLI commands
- `apps/web/modules/saas/mcp/lib/gateway/mcp-apps.ts` - Gateway MCP Apps and durable idempotency receipts
- `packages/temporal/src/activities/orchestrator/tools/fabric-ai-tools.ts` - Virtual tool definitions
- `packages/temporal/src/activities/orchestrator/execution/handlers/fabric-ai-handler.ts` - Tool handlers

## References

- [mcp-cli GitHub Repository](https://github.com/philschmid/mcp-cli)
- [MCP CLI Introduction Article](https://www.philschmid.de/mcp-cli)
- [Model Context Protocol Specification](https://modelcontextprotocol.io/)
