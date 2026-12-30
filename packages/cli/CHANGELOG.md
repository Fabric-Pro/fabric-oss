# @fabricorg/cli

## 0.13.1

### Patch Changes

- 1182ca2: Limit the tokens used by selected source excerpts in project briefs, Stella drafts, the CLI, SDK, API and MCP. Reusable selections retain the same budget and revision checks.
- 1182ca2: Find exact text or opt into related passages in selected project sources from the portal, API, SDK, CLI or MCP. Stella keeps matching excerpts and their source references in the draft and leaves out unmatched preview text.
- @fabricorg/sdk-mcp@0.5.1

## 0.13.0

### Minor Changes

- a89f4f2: Export the day, week, or month shown in My Time. In the project time report, save filters, request access to a teammate’s entries, and export only the rows you can download.

### Patch Changes

- Updated dependencies [a89f4f2]
  - @fabricorg/sdk-mcp@0.5.0

## 0.12.0

### Minor Changes

- 5ac21c4: Work item categories can be filled again with AI for every existing item after you change their values or instruction, from the Categories settings, the API, SDK, CLI (`fabric features refill-categories`) and MCP; the Fabric Agent now knows a project's categories and values, lists the items missing one, and sets them.
- 5ac21c4: Fabric now pre-investigates backlog items before anyone works on them: it scores how much a look into the project's code, Living Memory, decisions and backlog would settle, investigates items at or above a project threshold (80 by default) automatically, with a project switch to run it only on request, and offers the others with their score and a button, and shows what it found with files and lines at a named commit, the current and proposed text, a verdict for reported bugs, blockers and open questions; work item pages get the same Pre-investigate button, which also runs on Update Full Spec and starts from earlier findings, and all of it is available through the API, SDK, CLI and MCP.
- 5ac21c4: Generate a clickable prototype page of a feature in the project's own style, from the feature page, the MCP gateway, the SDK or the CLI.
- 5ac21c4: Work items can now be grouped by Area or by categories you add in project settings. Fabric keeps one value per name, so "payment" and "Payments" stay the same area, and you can rename, merge and add spellings. The SDK, the CLI (`fabric features categories`, `fabric features set-category`) and MCP tools can list categories and set a work item's values.
- 5ac21c4: Work item categories such as Area can now be filled by AI: give a category an instruction (or generate one from a goal with Fabric), describe its values, then use Fill with AI on a work item or turn on auto-fill for items pulled from your PM tool. Values a person set are never replaced.

### Patch Changes

- @fabricorg/sdk-mcp@0.4.1

## 0.11.0

### Minor Changes

- 30cf9a4: A code repository's AI tool files can now be copied into Coding Instructions without changing the code repository, and the copy can be synced one way from the code repository later; copying, moving, syncing and the move's cleanup pull request are also available through the v1 API, the SDK (`instructions.*AiFiles*`), the CLI (`fabric instructions ai-files`) and the MCP gateway.
- 30cf9a4: Add explicit System prompt enforcement with scoped organization-default cleanup and an atomic activity trail.

### Patch Changes

- Updated dependencies [30cf9a4]
  - @fabricorg/sdk-mcp@0.4.0

## 0.10.0

### Minor Changes

- be69283: Clear prompt overrides in bulk from the Portal, API, SDK, CLI, and MCP with explicit scope confirmation.
- be69283: Review linked implementation merges and dismiss exact evidence through the Roadmap, API, SDK, CLI and MCP.
- be69283: Add an opt-in private dashboard summary with scoped credentials and on-demand source checks.
- be69283: Preview private reports and proposed requirements from current authorized dashboard metrics.
- be69283: Find project settings by describing what you want to configure, then open the matching section.
- be69283: Expose Publishing Suite walkthrough and supporting asset operations through the API, SDK, CLI, and MCP gateway.
- be69283: Preview read-only drafting from multiple projects in Fabric AI, Document Generator, API, SDK, CLI, and MCP.

### Patch Changes

- Updated dependencies [be69283]
- Updated dependencies [be69283]
- Updated dependencies [be69283]
  - @fabricorg/sdk-mcp@0.3.0

## 0.9.7

### Patch Changes

- bf2b743: Rebuilding the same commit now produces the same collaboration worker archive and the same web app build ID and sitemap dates, the published CLI package no longer includes a TypeScript build-info file, and a scheduled job rebuilds the published npm packages and checks them against the registry.

## 0.9.6

### Patch Changes

- 706772d: The CLI, SDK, MCP SDK and integration packages now ship READMEs covering installation, authentication and their public interfaces.
- Updated dependencies [706772d]
  - @fabricorg/sdk-mcp@0.2.6

## 0.9.5

### Patch Changes

- 1b48cc5: Projects can now use Initiatives, a new work item type for larger goals that project admins turn on in Project Settings; Initiatives can be created and listed from the roadmap, the API, the SDK, the CLI, MCP tools and AI chat, and hidden or deleted from the roadmap.
- Updated dependencies [1b48cc5]
  - @fabricorg/sdk-mcp@0.2.5

## 0.9.4

### Patch Changes

- Updated dependencies [e8fb586]
  - @fabricorg/sdk-mcp@0.2.4

## 0.9.3

### Patch Changes

- c283fae: Projects can now split their Coding Instructions into named sets, each a folder (`instructions/<name>/`) of the one instructions source that applies to the code repositories chosen for it. Sets are managed from the Coding Instructions tab, the API, the SDK (`projects.listInstructionSets`, `createInstructionSet`, `updateInstructionSet`, `deleteInstructionSet`) and MCP. `fabric instructions init` picks the set for the current checkout, or the one named with `--set`, and installs a separate plugin per set. Projects without sets keep working as before.
- c283fae: Coding instructions CLI: outside a git checkout with no usable lock, a command without `--project` says to pass one instead of asking you to sign in.
- c283fae: Remove one Living Memory folder, see new lessons in the digest, and show session-start notes to developers as hook messages.
- Updated dependencies [c283fae]
  - @fabricorg/sdk-mcp@0.2.3

## 0.9.2

### Patch Changes

- 527efdf: Coding instructions: the CLI finds a folder's lock through a symlinked path, `init` needs only that project's sign-in, and History names a replacement only when it happened.
- 527efdf: Coding instructions: History labels proposals by review state, file counts read "1 file", and the CLI points to the tab after a removal.
- 527efdf: Coding instructions: `push --rebase` closes the proposal it replaces, refuses leftover markers, and reviewers see changes against the branch.
- 527efdf: Coding instructions: a project admin can remove every version, the published one included, and start over; `sync` then reports NOTHING_PUBLISHED.
- 527efdf: The CLI's project-knowledge rule now tells coding agents that `fabric_semantic_search` searches the project's context (documents, transcripts, notes and synced files) and not the code, so they search the code in `repos/<name>/` themselves.

## 0.9.1

### Patch Changes

- 64b3754: Stop `fabric instructions push --rebase` saying the project was not found when the version a folder last synced is no longer kept.
- 64b3754: Stop the CLI sending people to `fabric auth login` for permissions a browser sign-in cannot grant, stop `check --verify` reporting local overrides as drift, and show a withdrawn proposal as closed rather than rejected.
- 64b3754: `fabric context push` now lists files its lock records as pushed that the server no longer holds, instead of calling them unchanged.
- @fabricorg/sdk-mcp@0.2.2

## 0.9.0

### Minor Changes

- 16fb521: Manage saved-agent runs and recurring schedules consistently through the Portal, API, SDK, CLI and MCP, with explicit recurring-work authorization and verified cancellation acknowledgements.
- 16fb521: Add bounded project context discovery across API, SDK, CLI, and MCP, and support invoking saved agents with retained request keys and recoverable execution receipts. Correct supervisor execution identifiers and improve project report readiness, result links, and citations.
- 16fb521: Coding Instructions: rebase stale proposals, keep CLI local overrides, and edit, delete or restore files on your own proposal branch.
- 16fb521: Add a "Reset Living Memory" action and `fabric context reset` that delete every synced file of a project at once, plus `fabric context push --init`, several folders per push, progress and `--timeout`.
- 16fb521: Reuse Workspace documents in Project Context through authorized references, with multi-document selection, source freshness, current previews and removal that preserves originals. The same operations are available through the API, SDK, CLI and MCP, with separate project and source permissions and atomic mutation auditing.
- 16fb521: Check actual completed agent results against explicit phrase expectations from Run & results, with owner-only evidence, revision verification, a downloadable report and an action to edit the current agent. Equivalent API, SDK, CLI and MCP operations reload the server-recorded answer and preserve run privacy without starting another execution or publishing shared evaluation evidence.

### Patch Changes

- 16fb521: Open saved-agent details in a drawer, inspect execution results on demand, and search paged run history across agent versions through the UI, API, CLI and MCP.
- 16fb521: `fabric instructions init` now ends with a short checklist of what it set up, marked done, needs action, failed or skipped, followed by numbered next steps, and exits non-zero when a step such as cloning a code repository fails.
- 16fb521: `fabric instructions init --mcp-sign-in` now signs in before it renders the Coding Instructions plugin, so the plugin's own MCP server takes its sign-in from the CLI at the next Claude Code session, and the set-up says the server still needs a `/mcp` sign-in, naming the server, whenever the plugin could not be given one.
- 16fb521: Add project context inspection and deterministic recorded-answer checks in the portal, API, SDK, CLI and MCP, with current permission checks and exact content revision pins. Prevent automatic replay of effectful Databricks requests.
- 16fb521: Living Memory repository syncs and `fabric context push` now always leave out editor settings, generated build output and lock files (`.idea/`, `.vscode/`, `.vs/`, `dist/`, `coverage/`, `.next/`, `.turbo/`, `package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`).
- 16fb521: Improve agent authoring with reviewed configuration suggestions, portable implementation definitions, and clearer execution readiness. Add revision-consistent Workspace document access across API, SDK, CLI, and MCP, and extend recurring reports with evidence periods, restricted audiences, and durable execution admission.
- 16fb521: Save project context evaluations, coordinate approved Databricks jobs through Temporal, and inspect results, comparisons, cancellation and cleanup status in the portal, API, SDK, CLI and MCP. Add administrator approval for organization connections and isolated execution resources.
- 16fb521: Select and inspect current Project Context and Workspace document excerpts with citations, revision checks and independent source permissions through the portal, API, SDK, CLI and MCP. Context exports recheck displayed revisions and do not automatically attach private content to shared tasks or agent runs.
- @fabricorg/sdk-mcp@0.2.1

## 0.8.0

### Minor Changes

- da69d10: Add Fabric UI Kit MCP App resources (`ui://fabric/*`), A2UI v0.9.1 interactive card rendering (`fabric_visualize`), stateless MCP mode, idempotent durable tool calls, and CLI commands for agent delegation (`fabric agents delegate`, `fabric agents desktop`, `fabric agents subscriptions`) and MCP discovery (`fabric mcp tools`, `fabric mcp call`, `fabric mcp apps`).

### Patch Changes

- Updated dependencies [da69d10]
  - @fabricorg/sdk-mcp@0.2.0

## 0.7.5

### Patch Changes

- 97f7cd6: Harden Microsoft Graph request URLs, move CLI hook locks into the user configuration directory, and bound text processing for integration settings and error messages.

## 0.7.4

### Patch Changes

- Updated dependencies [afb2038]
  - @fabricorg/sdk-mcp@0.1.15

## 0.7.3

### Patch Changes

- Updated dependencies [3949a81]
  - @fabricorg/sdk-mcp@0.1.14

## 0.7.2

### Patch Changes

- @fabricorg/sdk-mcp@0.1.13

## 0.7.1

### Patch Changes

- 57e3bdc: Load repository instruction plugins in bounded batches, verify their Git blobs, and respect server rate-limit waits during cold installs.
- 57e3bdc: AI Providers warns only when nothing serves you, shared ChatGPT accounts flag unaccepted terms, and `fabric connect chatgpt` shows its real result.
- 57e3bdc: The Codex plugin that `fabric instructions init --tool codex` renders now loads the project's Fabric MCP server: its manifest is at `.codex-plugin/plugin.json`, where Codex reads it.
- 57e3bdc: `fabric memory pull --accept-remote` now clears a conflict on a memory file that was removed on the server since, by removing the local copy.
- 57e3bdc: The CLI signs in again after an upgrade that asks for a new scope, registering a fresh OAuth client instead of failing with invalid_scope.
- 57e3bdc: Harden filename and response parsing, local configuration reads, and diagnostic logging against malformed inputs.
- 57e3bdc: The public docs now describe coding instructions as a plugin and saving agents' specs to the repository through Living Memory write folders, checked against the shipped code in CI.
- 57e3bdc: Keep every coding instruction path discoverable through a generated plugin skill and metadata catalog. Sessions receive guidance for reading referenced files on demand, while rules beyond automatic delivery limits remain available as passive plugin files.
- 57e3bdc: Project rules from the instructions now reach Claude Code (.claude/rules/fabric-<id>/) and Codex (AGENTS.override.md).
- 57e3bdc: The Coding Instructions tab lists the published files a coding-tool plugin leaves out, with the reason for each; the standard layout is documented.
- 57e3bdc: Agents can now check a Living Memory write that the session hook sent: the plugin's memory skill and `fabric_memory_write_status` point to the write ids in `.fabric/memory.lock`.
- 57e3bdc: Agents can list and read Living Memory files through a new MCP tool, so a work item's specs and tasks can be resumed without a local copy.
- 57e3bdc: Plugins are now bound to one project and deployment, Codex's installed copy stays current, and the Connect dialog has a plugin step per tool.
- @fabricorg/sdk-mcp@0.1.12

## 0.7.0

### Minor Changes

- 1da1843: Coding Instructions can now reach Claude Code and Codex as a plugin Fabric builds on demand, with no clone, and the project's memory folders are mirrored as plain files that reach the repository through Fabric.

### Patch Changes

- 1da1843: Harden Microsoft Graph pagination, local Git exclude updates, code-indexing temporary files, document parsing, OAuth error redaction, and integration logging against untrusted input.
- @fabricorg/sdk-mcp@0.1.11

## 0.6.1

### Patch Changes

- bb63a9f: ChatGPT plans recognize one account across sign-ins, run on Sol and Luna by default, and show members the plan that serves their work.
- bb63a9f: `fabric instructions init` names each project's MCP server `fabric-<project id>` for every coding tool, keeps existing setups working, and never stops on a server it didn't create.
- bb63a9f: ChatGPT plan follow-ups: clear spent-plan messages, safer embedding model changes, optional plan type, and a CLI connect fix.
- bb63a9f: The coding-instructions hook now ends within its deadline, fast-forwards past line-ending-only rewrites, and takes about 2 s when current.
- bb63a9f: Fixes from a full Coding Instructions and Living Memory QA pass: MCP knowledge search works again, tighter MCP, CORS and OAuth, and many UI fixes.

## 0.6.0

### Minor Changes

- 436db8c: Members can connect their own ChatGPT plan with `fabric connect chatgpt` and run their own AI work on it, behind an organization flag.
- 436db8c: Organizations can share ChatGPT plan accounts for background jobs and members without a plan, behind the CHATGPT_PLAN_POOLING flag.

### Patch Changes

- 436db8c: Upgrade authentication with compatible agent registration, resource-bound OAuth grants, and explicit authenticator enrollment.
- 436db8c: Read repository coding instructions directly from Git with native commit history and pull request links, preserving existing checkouts and local changes during agent setup.
- 436db8c: Coding Instructions: the session hook fast-forwards like git pull --ff-only, closed Azure DevOps suggestions settle at once, and editors get a current/behind verdict.
- 436db8c: Coding Instructions: expired sign-ins offer Reconnect, Azure DevOps commits offer Compare and Revert, and the session hook updates on its first run.
- 436db8c: Explain the separate repository-read capability required for native Git setup in CI. Preserve the MCP key's instruction scopes and guide headless users to the existing API key settings without widening viewer permissions.
- 436db8c: Restore coding-tool setup and file actions for Git-backed instructions served through Fabric, preserve existing checkout changes, and improve download performance and cancellation.
- Updated dependencies [436db8c]
- Updated dependencies [436db8c]
- Updated dependencies [436db8c]
  - @fabricorg/sdk-mcp@0.1.10

## 0.5.1

### Patch Changes

- 044fa84: Preserve existing Git checkouts during agent setup, report incomplete cloning and MCP registration, support coding-instruction snapshots above 50 MiB with streaming exports and bounded downloads, show one current progress display per repository sync, and organize commit history into a searchable list with selected-commit details and on-demand comparison. Repository syncs now verify and promote source bytes without a content-secret scan while uploads, edits, and proposals retain it; filename, path, size, hash, and `.fabricignore` validation still apply. Large repository finalization has its own longer activity budget and stops durable work when Temporal cancels an attempt. Normal missing-object metadata probes no longer open the storage circuit breaker.

## 0.5.0

### Minor Changes

- 88b322e: One `fabric instructions init` sets a repository project's checkout up: it finds the project, signs in, and writes each coding tool's hook.

### Patch Changes

- 88b322e: `init` no longer runs Codex's add where it would wait for a browser, and tells a rerun that a registered server may not be signed in.
- 88b322e: `fabric auth logout` takes `--base-url`, so a person signed in to two deployments can sign out of one.
- 88b322e: The npm CLI signs in through the browser like the served one, and `instructions init --clone` makes the same clone as `git clone`.
- 88b322e: The CLI signs in for one project and `init` registers that project's MCP server with Claude Code and Codex.

## 0.4.0

### Minor Changes

- eed28ee: Coding instructions synced from a repository now stay current on their own: Fabric picks up a pushed change right after each push to GitHub, and otherwise normally 15 to 20 minutes after a push (longer while the poll works through a backlog or a sync is backing off after failures), publishes a new version only when the files changed, and pauses with a message in the tab if the branch is deleted or the member it publishes as can no longer publish.
- aa7dcff: `fabric instructions doctor` reports whether a machine is set up the way a project's published coding instructions expect, and the MCP gateway gains a `fabric_instruction_checks` tool that returns the same checks so an agent can self-diagnose at session start.
- f2040ef: The `fabric instructions` session hook and `init` now work in a checkout of a project's instruction repository, reporting when the configured branch has newer published instructions instead of refusing.

### Patch Changes

- ad1e1c1: A project's Living Memory can now be synced from selected folders and files of a repository connected to the project: Sync from repository picks the repository, a branch and the paths to read, checks that the branch and paths exist, and Sync now reads them again at the branch's current commit, creates, updates and removes knowledge files to match, and reports what it kept, what it skipped and why.
- 94e1e9d: `fabric instructions push` on a repository-backed project now reports the member's own pull request: it prints "Opened pull request <url>" for the branch's first change, "Added to your pull request <url>" for a later one, and "Already on your branch; nothing to add." when every file already matched.
- c44f8e4: A coding-instructions version that only changes a file's executable bit now gets a new digest, so `sinceDigest` callers and `fabric instructions sync` pick it up instead of reporting no change. The CLI still installs versions published before this change; an older CLI release refuses a newly published version that contains an executable file until it is upgraded.
- 17dc24e: Coding Instructions now exclude `CLAUDE.local.md` at any depth from every snapshot, whether it arrives by folder upload or by repository sync, and the CLI never writes, deletes, or pushes that file, matching how `.claude/settings.local.json` is already kept out. Claude Code reads `CLAUDE.local.md` as machine-personal notes in any directory, so publishing one shared a file that was only ever meant for the machine it was written on.
- d279597: A coding agent can now record a lesson from a session — a mistake the team should not repeat — as a proposed coding-instructions file with the new MCP tool `fabric_add_instruction_lesson`, and `fabric instructions init --lessons` installs a Claude Code Stop hook that asks the developer once per session whether there is one worth keeping.
- bab1886: Suggesting a change to coding instructions on a repository-backed project now opens a pull request in the connected repository.
- 8f45162: The published-instructions API, SDK, CLI lock file, `check`/`doctor` commands and MCP gateway now report the repository, branch, root path and commit a repository-published snapshot came from.
- 2a8962e: `fabric instructions push` no longer sends a change again when one of your open proposals already carries it, listing each file it leaves out with that proposal's version and pull request, and a new `--include-proposed` flag sends them anyway.
- Updated dependencies [94e1e9d]
- Updated dependencies [e875302]
- Updated dependencies [bab1886]
- Updated dependencies [8f45162]
- Updated dependencies [2a8962e]
  - @fabricorg/sdk@0.4.1
  - @fabricorg/sdk-mcp@0.1.9

## 0.3.7

### Patch Changes

- 08da8e3: `fabric context push` now renames a moved or renamed file in the project's Context instead of leaving a second copy behind, and a new `--prune` flag deletes the server entries of files removed from the folder, but only in the version the folder last pushed.
- Updated dependencies [08da8e3]
  - @fabricorg/sdk@0.4.0
  - @fabricorg/sdk-mcp@0.1.8

## 0.3.6

### Patch Changes

- 5bb7b31: The Fabric CLI can now sync a folder of knowledge files into a project's Context with `fabric context push <dir> --project <id>`, sending only the files that changed since the last push and never overwriting a version someone else changed on the server.
- Updated dependencies [5bb7b31]
  - @fabricorg/sdk@0.3.5
  - @fabricorg/sdk-mcp@0.1.7

## 0.3.5

### Patch Changes

- 9857fb1: A developer can now publish a coding-instructions change straight from the command line with `fabric instructions push --publish`, using an API key granted a new organization scope, `instructions:publish`, that is separate from the one the Connect dialog issues.
- Updated dependencies [9857fb1]
  - @fabricorg/sdk@0.3.4
  - @fabricorg/sdk-mcp@0.1.6

## 0.3.4

### Patch Changes

- 628963f: Fabric coding instructions can now configure a local Codex session hook alongside Claude Code for users to review and trust.

## 0.3.3

### Patch Changes

- 03c57c1: Publishing a project's coding instructions now pre-builds the download archive, and the builder fetches the snapshot's files concurrently instead of one at a time, so the first `fabric instructions sync` or `init` of a newly published version no longer times out on a large instruction tree.
- Updated dependencies [03c57c1]
  - @fabricorg/sdk@0.3.3
  - @fabricorg/sdk-mcp@0.1.5

## 0.3.2

### Patch Changes

- 46cf1d6: A developer's local coding agent can now suggest an edit to a project's coding instructions without opening the browser, through the new `fabric instructions push` command or the MCP tool `fabric_propose_project_instruction_change`.
- c7210f3: A coding-instruction proposal that is sent twice — a client retrying after a timeout, or the same push repeated — now returns the pending proposal that already exists instead of opening a duplicate that holds a second review slot, and the browser tab refuses an identical pending proposal with a message naming the version to review or cancel. Because a repeated push is now safe, the CLI and the SDK retry a transient network failure on `instructions push` again rather than failing on the first one.
- Updated dependencies [46cf1d6]
- Updated dependencies [c7210f3]
  - @fabricorg/sdk@0.3.2
  - @fabricorg/sdk-mcp@0.1.4

## 0.3.1

### Patch Changes

- 6c575f1: The CLI now saves an explicitly selected Fabric deployment with the active profile, and coding-instructions setup syncs a published snapshot before installing its session hook. The SDK now defaults requests to `https://fabric.pro` while preserving explicit and `FABRIC_BASE_URL` overrides.
- ac88b17: The CLI now reports its installed version, distinguishes authentication failures from deployment errors during sign-in, and includes installation in coding-instructions setup.
- Updated dependencies [6c575f1]
  - @fabricorg/sdk@0.3.1
  - @fabricorg/sdk-mcp@0.1.3

## 0.3.0

### Minor Changes

- ed95a0b: The Fabric CLI can now keep a working copy current with a project's published coding instructions: `fabric instructions init --project <id> --tool claude-code` adds a session-start check and takes the first copy, `fabric instructions check` reports what changed, and `fabric instructions sync` applies it. A sync also repairs a working copy that drifted from the published version — an edited, deleted or chmod-ed instruction file is put back on the next run, without waiting for anyone to publish again — and `fabric instructions check --verify` reports that drift without changing anything.

### Patch Changes

- Updated dependencies [ed95a0b]
  - @fabricorg/sdk@0.3.0
  - @fabricorg/sdk-mcp@0.1.2

## 0.2.1

### Patch Changes

- Updated dependencies [94ab06a]
  - @fabricorg/sdk@0.2.0
  - @fabricorg/sdk-mcp@0.1.1

## 0.2.0

### Minor Changes

- e9dfb8b: The command-line client retires personal context
