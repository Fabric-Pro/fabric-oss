# @fabricorg/sdk-mcp

## 0.5.1

### Patch Changes

- Updated dependencies [1182ca2]
- Updated dependencies [1182ca2]
  - @fabricorg/sdk@0.12.1

## 0.5.0

### Minor Changes

- a89f4f2: Export the day, week, or month shown in My Time. In the project time report, save filters, request access to a teammate’s entries, and export only the rows you can download.

### Patch Changes

- Updated dependencies [a89f4f2]
  - @fabricorg/sdk@0.12.0

## 0.4.1

### Patch Changes

- Updated dependencies [5ac21c4]
- Updated dependencies [5ac21c4]
- Updated dependencies [5ac21c4]
- Updated dependencies [5ac21c4]
- Updated dependencies [5ac21c4]
  - @fabricorg/sdk@0.11.0

## 0.4.0

### Minor Changes

- 30cf9a4: Add explicit System prompt enforcement with scoped organization-default cleanup and an atomic activity trail.

### Patch Changes

- Updated dependencies [30cf9a4]
- Updated dependencies [30cf9a4]
- Updated dependencies [30cf9a4]
  - @fabricorg/sdk@0.10.0

## 0.3.0

### Minor Changes

- be69283: Clear prompt overrides in bulk from the Portal, API, SDK, CLI, and MCP with explicit scope confirmation.
- be69283: Review linked implementation merges and dismiss exact evidence through the Roadmap, API, SDK, CLI and MCP.
- be69283: Find project settings by describing what you want to configure, then open the matching section.

### Patch Changes

- Updated dependencies [be69283]
- Updated dependencies [be69283]
- Updated dependencies [be69283]
- Updated dependencies [be69283]
- Updated dependencies [be69283]
- Updated dependencies [be69283]
- Updated dependencies [be69283]
- Updated dependencies [be69283]
  - @fabricorg/sdk@0.9.0

## 0.2.6

### Patch Changes

- 706772d: The CLI, SDK, MCP SDK and integration packages now ship READMEs covering installation, authentication and their public interfaces.
- Updated dependencies [706772d]
  - @fabricorg/sdk@0.8.5

## 0.2.5

### Patch Changes

- 1b48cc5: Projects can now use Initiatives, a new work item type for larger goals that project admins turn on in Project Settings; Initiatives can be created and listed from the roadmap, the API, the SDK, the CLI, MCP tools and AI chat, and hidden or deleted from the roadmap.
- Updated dependencies [1b48cc5]
  - @fabricorg/sdk@0.8.4

## 0.2.4

### Patch Changes

- e8fb586: Published SDK and integration declaration files now retain entry documentation comments.
- Updated dependencies [e8fb586]
  - @fabricorg/sdk@0.8.3

## 0.2.3

### Patch Changes

- c283fae: The Fabric MCP App cards' **Open in Fabric Desktop** buttons now open a new Fabric Agents chat with the task filled in, **Delegate to Remote Server** asks your assistant to hand the task to a Remote Fabric Agents Server, and a card button whose request fails now says why instead of doing nothing.
- Updated dependencies [c283fae]
- Updated dependencies [c283fae]
  - @fabricorg/sdk@0.8.2

## 0.2.2

### Patch Changes

- Updated dependencies [64b3754]
  - @fabricorg/sdk@0.8.1

## 0.2.1

### Patch Changes

- Updated dependencies [16fb521]
- Updated dependencies [16fb521]
- Updated dependencies [16fb521]
- Updated dependencies [16fb521]
- Updated dependencies [16fb521]
- Updated dependencies [16fb521]
- Updated dependencies [16fb521]
- Updated dependencies [16fb521]
- Updated dependencies [16fb521]
- Updated dependencies [16fb521]
- Updated dependencies [16fb521]
- Updated dependencies [16fb521]
  - @fabricorg/sdk@0.8.0

## 0.2.0

### Minor Changes

- da69d10: Add Fabric UI Kit MCP App resources (`ui://fabric/*`), A2UI v0.9.1 interactive card rendering (`fabric_visualize`), stateless MCP mode, idempotent durable tool calls, and CLI commands for agent delegation (`fabric agents delegate`, `fabric agents desktop`, `fabric agents subscriptions`) and MCP discovery (`fabric mcp tools`, `fabric mcp call`, `fabric mcp apps`).

## 0.1.15

### Patch Changes

- afb2038: Validation built on zod 4 now requires zod 4.6.7, which rejects a list over its size limit before checking each item, so an oversized input no longer drives memory use up through those schemas.

## 0.1.14

### Patch Changes

- 3949a81: The type declaration files of the Fabric SDK, SDK MCP server and integration packages no longer end with a `sourceMappingURL` comment that points at a declaration map the packages do not ship.
- Updated dependencies [3949a81]
  - @fabricorg/sdk@0.7.1

## 0.1.13

### Patch Changes

- Updated dependencies [cf12607]
  - @fabricorg/sdk@0.7.0

## 0.1.12

### Patch Changes

- Updated dependencies [57e3bdc]
- Updated dependencies [57e3bdc]
  - @fabricorg/sdk@0.6.1

## 0.1.11

### Patch Changes

- Updated dependencies [1da1843]
  - @fabricorg/sdk@0.6.0

## 0.1.10

### Patch Changes

- 436db8c: MCP OAuth credentials are now bound to the authorization server that issued them, so a refresh token, client secret or authorization code is never sent to a server an MCP server names later.
- 436db8c: Restore coding-tool setup and file actions for Git-backed instructions served through Fabric, preserve existing checkout changes, and improve download performance and cancellation.
- 436db8c: The Fabric SDK, SDK MCP server and integration packages are now built with tsdown instead of tsup, with the same entry points, exports and ES2015 output; `@fabricorg/sdk-mcp` also exports its `FabricLike` client type.
- Updated dependencies [436db8c]
- Updated dependencies [436db8c]
- Updated dependencies [436db8c]
  - @fabricorg/sdk@0.5.0

## 0.1.9

### Patch Changes

- Updated dependencies [94e1e9d]
- Updated dependencies [e875302]
- Updated dependencies [bab1886]
- Updated dependencies [8f45162]
- Updated dependencies [2a8962e]
  - @fabricorg/sdk@0.4.1

## 0.1.8

### Patch Changes

- Updated dependencies [08da8e3]
  - @fabricorg/sdk@0.4.0

## 0.1.7

### Patch Changes

- Updated dependencies [5bb7b31]
  - @fabricorg/sdk@0.3.5

## 0.1.6

### Patch Changes

- Updated dependencies [9857fb1]
  - @fabricorg/sdk@0.3.4

## 0.1.5

### Patch Changes

- Updated dependencies [03c57c1]
  - @fabricorg/sdk@0.3.3

## 0.1.4

### Patch Changes

- Updated dependencies [46cf1d6]
- Updated dependencies [c7210f3]
  - @fabricorg/sdk@0.3.2

## 0.1.3

### Patch Changes

- Updated dependencies [6c575f1]
  - @fabricorg/sdk@0.3.1

## 0.1.2

### Patch Changes

- Updated dependencies [ed95a0b]
  - @fabricorg/sdk@0.3.0

## 0.1.1

### Patch Changes

- Updated dependencies [94ab06a]
  - @fabricorg/sdk@0.2.0
