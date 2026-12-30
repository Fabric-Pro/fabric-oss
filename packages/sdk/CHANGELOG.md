# @fabricorg/sdk

## 0.12.1

### Patch Changes

- 1182ca2: Limit the tokens used by selected source excerpts in project briefs, Stella drafts, the CLI, SDK, API and MCP. Reusable selections retain the same budget and revision checks.
- 1182ca2: Find exact text or opt into related passages in selected project sources from the portal, API, SDK, CLI or MCP. Stella keeps matching excerpts and their source references in the draft and leaves out unmatched preview text.

## 0.12.0

### Minor Changes

- a89f4f2: Export the day, week, or month shown in My Time. In the project time report, save filters, request access to a teammate’s entries, and export only the rows you can download.

## 0.11.0

### Minor Changes

- 5ac21c4: Work item categories can be filled again with AI for every existing item after you change their values or instruction, from the Categories settings, the API, SDK, CLI (`fabric features refill-categories`) and MCP; the Fabric Agent now knows a project's categories and values, lists the items missing one, and sets them.
- 5ac21c4: Fabric now pre-investigates backlog items before anyone works on them: it scores how much a look into the project's code, Living Memory, decisions and backlog would settle, investigates items at or above a project threshold (80 by default) automatically, with a project switch to run it only on request, and offers the others with their score and a button, and shows what it found with files and lines at a named commit, the current and proposed text, a verdict for reported bugs, blockers and open questions; work item pages get the same Pre-investigate button, which also runs on Update Full Spec and starts from earlier findings, and all of it is available through the API, SDK, CLI and MCP.
- 5ac21c4: Generate a clickable prototype page of a feature in the project's own style, from the feature page, the MCP gateway, the SDK or the CLI.
- 5ac21c4: Work items can now be grouped by Area or by categories you add in project settings. Fabric keeps one value per name, so "payment" and "Payments" stay the same area, and you can rename, merge and add spellings. The SDK, the CLI (`fabric features categories`, `fabric features set-category`) and MCP tools can list categories and set a work item's values.
- 5ac21c4: Work item categories such as Area can now be filled by AI: give a category an instruction (or generate one from a goal with Fabric), describe its values, then use Fill with AI on a work item or turn on auto-fill for items pulled from your PM tool. Values a person set are never replaced.

## 0.10.0

### Minor Changes

- 30cf9a4: A code repository's AI tool files can now be copied into Coding Instructions without changing the code repository, and the copy can be synced one way from the code repository later; copying, moving, syncing and the move's cleanup pull request are also available through the v1 API, the SDK (`instructions.*AiFiles*`), the CLI (`fabric instructions ai-files`) and the MCP gateway.
- 30cf9a4: Add explicit System prompt enforcement with scoped organization-default cleanup and an atomic activity trail.
- 30cf9a4: Improve Publishing Suite walkthrough safeguards, still suggestions, and supporting asset review and export.

## 0.9.0

### Minor Changes

- be69283: Clear prompt overrides in bulk from the Portal, API, SDK, CLI, and MCP with explicit scope confirmation.
- be69283: Review linked implementation merges and dismiss exact evidence through the Roadmap, API, SDK, CLI and MCP.
- be69283: Add an opt-in private dashboard summary with scoped credentials and on-demand source checks.
- be69283: Preview private reports and proposed requirements from current authorized dashboard metrics.
- be69283: Find project settings by describing what you want to configure, then open the matching section.
- be69283: Expose Publishing Suite walkthrough and supporting asset operations through the API, SDK, CLI, and MCP gateway.
- be69283: Preview read-only drafting from multiple projects in Fabric AI, Document Generator, API, SDK, CLI, and MCP.

### Patch Changes

- be69283: Show unavailable Publishing attachments and identify transcript quotes without known speaker attribution.

## 0.8.5

### Patch Changes

- 706772d: The CLI, SDK, MCP SDK and integration packages now ship READMEs covering installation, authentication and their public interfaces.

## 0.8.4

### Patch Changes

- 1b48cc5: Projects can now use Initiatives, a new work item type for larger goals that project admins turn on in Project Settings; Initiatives can be created and listed from the roadmap, the API, the SDK, the CLI, MCP tools and AI chat, and hidden or deleted from the roadmap.

## 0.8.3

### Patch Changes

- e8fb586: Published SDK and integration declaration files now retain entry documentation comments.

## 0.8.2

### Patch Changes

- c283fae: Projects can now split their Coding Instructions into named sets, each a folder (`instructions/<name>/`) of the one instructions source that applies to the code repositories chosen for it. Sets are managed from the Coding Instructions tab, the API, the SDK (`projects.listInstructionSets`, `createInstructionSet`, `updateInstructionSet`, `deleteInstructionSet`) and MCP. `fabric instructions init` picks the set for the current checkout, or the one named with `--set`, and installs a separate plugin per set. Projects without sets keep working as before.
- c283fae: Remove one Living Memory folder, see new lessons in the digest, and show session-start notes to developers as hook messages.

## 0.8.1

### Patch Changes

- 64b3754: `fabric context push` now lists files its lock records as pushed that the server no longer holds, instead of calling them unchanged.

## 0.8.0

### Minor Changes

- 16fb521: Manage saved-agent runs and recurring schedules consistently through the Portal, API, SDK, CLI and MCP, with explicit recurring-work authorization and verified cancellation acknowledgements.
- 16fb521: Add bounded project context discovery across API, SDK, CLI, and MCP, and support invoking saved agents with retained request keys and recoverable execution receipts. Correct supervisor execution identifiers and improve project report readiness, result links, and citations.
- 16fb521: Coding Instructions: rebase stale proposals, keep CLI local overrides, and edit, delete or restore files on your own proposal branch.
- 16fb521: Add a "Reset Living Memory" action and `fabric context reset` that delete every synced file of a project at once, plus `fabric context push --init`, several folders per push, progress and `--timeout`.
- 16fb521: Reuse Workspace documents in Project Context through authorized references, with multi-document selection, source freshness, current previews and removal that preserves originals. The same operations are available through the API, SDK, CLI and MCP, with separate project and source permissions and atomic mutation auditing.
- 16fb521: Check actual completed agent results against explicit phrase expectations from Run & results, with owner-only evidence, revision verification, a downloadable report and an action to edit the current agent. Equivalent API, SDK, CLI and MCP operations reload the server-recorded answer and preserve run privacy without starting another execution or publishing shared evaluation evidence.

### Patch Changes

- 16fb521: Open saved-agent details in a drawer, inspect execution results on demand, and search paged run history across agent versions through the UI, API, CLI and MCP.
- 16fb521: Add project context inspection and deterministic recorded-answer checks in the portal, API, SDK, CLI and MCP, with current permission checks and exact content revision pins. Prevent automatic replay of effectful Databricks requests.
- 16fb521: Improve agent authoring with reviewed configuration suggestions, portable implementation definitions, and clearer execution readiness. Add revision-consistent Workspace document access across API, SDK, CLI, and MCP, and extend recurring reports with evidence periods, restricted audiences, and durable execution admission.
- 16fb521: Expose saved-agent invocation receipts and verified Temporal execution state types for clients reconnecting to existing runs.
- 16fb521: Save project context evaluations, coordinate approved Databricks jobs through Temporal, and inspect results, comparisons, cancellation and cleanup status in the portal, API, SDK, CLI and MCP. Add administrator approval for organization connections and isolated execution resources.
- 16fb521: Select and inspect current Project Context and Workspace document excerpts with citations, revision checks and independent source permissions through the portal, API, SDK, CLI and MCP. Context exports recheck displayed revisions and do not automatically attach private content to shared tasks or agent runs.

## 0.7.1

### Patch Changes

- 3949a81: The type declaration files of the Fabric SDK, SDK MCP server and integration packages no longer end with a `sourceMappingURL` comment that points at a declaration map the packages do not ship.

## 0.7.0

### Minor Changes

- cf12607: The SDK now returns a document's `contentHash`, lets `updateDocument` send `expectedVersion` and `expectedContentHash` so an update based on an outdated read is refused instead of overwriting newer changes, accepts only the statuses a caller may set when creating or updating a document, and exports the document error codes as `DOCUMENT_ERROR_CODES`.

## 0.6.1

### Patch Changes

- 57e3bdc: Load repository instruction plugins in bounded batches, verify their Git blobs, and respect server rate-limit waits during cold installs.
- 57e3bdc: The Coding Instructions tab lists the published files a coding-tool plugin leaves out, with the reason for each; the standard layout is documented.

## 0.6.0

### Minor Changes

- 1da1843: Coding Instructions can now reach Claude Code and Codex as a plugin Fabric builds on demand, with no clone, and the project's memory folders are mirrored as plain files that reach the repository through Fabric.

## 0.5.0

### Minor Changes

- 436db8c: Read repository coding instructions directly from Git with native commit history and pull request links, preserving existing checkouts and local changes during agent setup.

### Patch Changes

- 436db8c: Restore coding-tool setup and file actions for Git-backed instructions served through Fabric, preserve existing checkout changes, and improve download performance and cancellation.
- 436db8c: The Fabric SDK, SDK MCP server and integration packages are now built with tsdown instead of tsup, with the same entry points, exports and ES2015 output; `@fabricorg/sdk-mcp` also exports its `FabricLike` client type.

## 0.4.1

### Patch Changes

- 94e1e9d: `fabric instructions push` on a repository-backed project now reports the member's own pull request: it prints "Opened pull request <url>" for the branch's first change, "Added to your pull request <url>" for a later one, and "Already on your branch; nothing to add." when every file already matched.
- e875302: Suggestions to coding instructions on a repository-backed project now collect on one branch and pull request per member instead of opening a pull request each.
- bab1886: Suggesting a change to coding instructions on a repository-backed project now opens a pull request in the connected repository.
- 8f45162: The published-instructions API, SDK, CLI lock file, `check`/`doctor` commands and MCP gateway now report the repository, branch, root path and commit a repository-published snapshot came from.
- 2a8962e: `fabric instructions push` no longer sends a change again when one of your open proposals already carries it, listing each file it leaves out with that proposal's version and pull request, and a new `--include-proposed` flag sends them anyway.

## 0.4.0

### Minor Changes

- 08da8e3: `fabric context push` now renames a moved or renamed file in the project's Context instead of leaving a second copy behind, and a new `--prune` flag deletes the server entries of files removed from the folder, but only in the version the folder last pushed.

## 0.3.5

### Patch Changes

- 5bb7b31: The Fabric CLI can now sync a folder of knowledge files into a project's Context with `fabric context push <dir> --project <id>`, sending only the files that changed since the last push and never overwriting a version someone else changed on the server.

## 0.3.4

### Patch Changes

- 9857fb1: A developer can now publish a coding-instructions change straight from the command line with `fabric instructions push --publish`, using an API key granted a new organization scope, `instructions:publish`, that is separate from the one the Connect dialog issues.

## 0.3.3

### Patch Changes

- 03c57c1: Publishing a project's coding instructions now pre-builds the download archive, and the builder fetches the snapshot's files concurrently instead of one at a time, so the first `fabric instructions sync` or `init` of a newly published version no longer times out on a large instruction tree.

## 0.3.2

### Patch Changes

- 46cf1d6: A developer's local coding agent can now suggest an edit to a project's coding instructions without opening the browser, through the new `fabric instructions push` command or the MCP tool `fabric_propose_project_instruction_change`.
- c7210f3: A coding-instruction proposal that is sent twice — a client retrying after a timeout, or the same push repeated — now returns the pending proposal that already exists instead of opening a duplicate that holds a second review slot, and the browser tab refuses an identical pending proposal with a message naming the version to review or cancel. Because a repeated push is now safe, the CLI and the SDK retry a transient network failure on `instructions push` again rather than failing on the first one.

## 0.3.1

### Patch Changes

- 6c575f1: The CLI now saves an explicitly selected Fabric deployment with the active profile, and coding-instructions setup syncs a published snapshot before installing its session hook. The SDK now defaults requests to `https://fabric.pro` while preserving explicit and `FABRIC_BASE_URL` overrides.

## 0.3.0

### Minor Changes

- ed95a0b: The Fabric CLI can now keep a working copy current with a project's published coding instructions: `fabric instructions init --project <id> --tool claude-code` adds a session-start check and takes the first copy, `fabric instructions check` reports what changed, and `fabric instructions sync` applies it. A sync also repairs a working copy that drifted from the published version — an edited, deleted or chmod-ed instruction file is put back on the next run, without waiting for anyone to publish again — and `fabric instructions check --verify` reports that drift without changing anything.

## 0.2.0

### Minor Changes

- 94ab06a: Wait for a project's context to finish arriving before generating a document, instead of generating against a half-built picture of it
