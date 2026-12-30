# Context engine boundaries

Ownership of source evidence, conversation history and external tasks.

- **Audience**: Fabric maintainers
- **Owner**: Platform engineering

Run `node scripts/context-inventory.mjs` from the repository root for a local
inventory of Next routes, Prisma mappings, registered flags, package dependencies,
UI module sizes and direct imports of the largest chat and project components.
Next route files and API procedure files are counted separately. One file can expose multiple operations. Environment-only flags are outside the UI registry. Manifests include development dependencies and may include non-workspace packages. Check the target file list before interpreting an empty consumer list. Test references are shown separately for the named components. It cannot establish that
a route or table is unused. Check re-exports, string-based dispatch, deployed
clients, worker histories and data retention separately.

| Area | Ownership and retirement condition |
| --- | --- |
| Stella | Share the chat surface between the page and launcher. Preserve Direct for custom agents and saved threads until their approvals, attachments and reconnect behavior migrate. The orchestrator is also used by agent trials and MCP chat. |
| Research | Keep the durable report engine and resume tokens separate from interactive turns. |
| Project setup | Keep a single intake path. Check repository import, resumed wizard drafts, upload retries and company sources before removing an old form. |
| Source selection | The server assembles readable evidence using the caller’s current grants and pinned revisions. Clients can exchange references. They must revalidate before sharing evidence. |
| Delivery | A reviewed brief can create an external task. An ambiguous dispatch needs reconciliation before retry. Keep existing workflow controls until all running work is settled. |
| Retired agents | Preserve historical identities and explicit unavailable responses. Remove unregistered execution adapters only after checking runtime registration, callers and protocol tests. |
| Time, tasks, pages and workspaces | Keep direct links, search and authorized commands available in secondary navigation. Workspace documents remain source inputs. |
| Storage | Preserve tenant isolation, audit records and existing data. Removing a model requires a separate reviewed migration after all reads and writes have retired. |

See [chat event contracts](../adr/025-versioned-chat-event-contracts.md) and
[execution boundaries](../adr/026-chat-runtime-execution-boundaries.md) for the
proposed runtime contracts.
