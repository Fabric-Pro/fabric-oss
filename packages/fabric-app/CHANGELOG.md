# fabric-app

## 1.19.6

### Patch Changes

- 121981d: Testing a draft agent no longer lets it use connected tools that would need an approval in a real run, such as tools that create or change data.
- 121981d: The audit log now records dynamically registered OAuth clients, refused registrations, and authorization requests refused before they reach the client's redirect URI or for lack of project access, each refusal with a reason code and subject to rate limits.
- 121981d: The unused username sign-in and username availability endpoints are no longer served. Email sign-in failure and account lockout warnings now include client address information. RPC and OpenAPI error logs include client address information and identify the endpoint when available.
- 121981d: Updated the js-yaml, ws and @grpc/grpc-js dependencies to versions that include upstream security fixes.
- 121981d: The database now validates the existing rule that limits system-enforced prompt bindings to system-scope agent defaults against the rows stored before the rule was added.
- 121981d: Web searches by agents and in chat now fetch the number of results the assistant asks for, up to 20, instead of a fixed number.

## 1.19.5

### Patch Changes

- 1182ca2: Fabric now shows which linked channels have captured messages, prompts you to inspect new captures again, and hides direct read actions for sources over 96 KiB.
- 1182ca2: Project briefs keep their source selections through temporary refresh failures and recheck the underlying evidence when indexing finishes.
- 1182ca2: Limit the tokens used by selected source excerpts in project briefs, Stella drafts, the CLI, SDK, API and MCP. Reusable selections retain the same budget and revision checks.
- 1182ca2: Paste files into the context uploader, review possible duplicates, and retry interrupted transfers without uploading the whole batch again. Project editors can also retry eligible failed files directly from the source list.
- 1182ca2: Fabric keeps each file’s name when you add files in batches, shows upload and indexing progress, and preserves your project context selection when other sources refresh.
- 1182ca2: Switch between managing project sources and inspecting selected excerpts without losing your task brief. Ask Stella about a selection, then review the destination and exact text before creating a SuperPlane draft.
- 1182ca2: Load workflow editors on demand, search and page through templates, and retry connection status checks. Private browser templates are restricted to their owners, and workflow AI edits exclude saved configuration values from model requests.
- 1182ca2: Find exact text or opt into related passages in selected project sources from the portal, API, SDK, CLI or MCP. Stella keeps matching excerpts and their source references in the draft and leaves out unmatched preview text.
- 1182ca2: Open Stella directly from project context, review selected excerpts within a default token budget, edit your question separately from attached sources, and use a quieter sidebar with the full Fabric wordmark.
- 1182ca2: Stella can start a chat with a selected Ollama model when the team has no default AI provider.
- 1182ca2: Open context sources directly from the project list or grid, filter projects by status, and return to the same search and page after opening a project. Use one Stella navigation entry and open project context directly on the source list, with task preparation and extra tools available on demand. Keep project setup compact across tabs and move document management actions into a menu.
- 1182ca2: Project navigation now keeps secondary sections under Tools. Overview shows recent sources, decisions, roadmap activity and open testing questions with links to the relevant project sections.
- 1182ca2: Project Context now lets you inspect selected sources, prepare a cited brief with Stella and review the text before creating a draft in SuperPlane Cloud.
- 1182ca2: Fabric now confirms previously submitted files and keeps accepted or unconfirmed links out of bulk retries. Stella checks recent project notes while indexing catches up and reduces repeated text in source excerpts.
- 1182ca2: Fabric now finds passages from split documents, linked pages, and channel messages when searching selected project sources. Stella limits project search results to excerpts and keeps the source labels and freshness notes with them.
- 1182ca2: Stella now puts model selection and a keyboard-accessible prompt library beside the greeting, with a consistent composer and smoother movement into conversations.
- 1182ca2: Stella opens recent conversations beside the chat on desktop, keeps the model picker in the composer, and hides the provider setup reminder when a local model is available. Short definition questions with a one-sentence answer request use a smaller prompt on supported local chat models.
- 1182ca2: Stella adjusts project excerpts to the selected model, prioritizes relevant passages and lets you open the source behind a numbered citation.
- 1182ca2: Stella keeps the composer visible on send and uses consistent typography for conversations and source selection. Reuse inspected sources in the CLI, API and MCP with revision checks and no copied excerpts.
- 1182ca2: Stella keeps unsent text and selected prompts separate when switching conversations. Pinned chats appear together, and you can copy a reply beside its model name.
- 1182ca2: Stella checks team decisions and open questions together, searches saved notes when semantic search is unavailable, and shows source passages alongside the answer. You can also edit and preview a task brief before sending it to SuperPlane.
- 1182ca2: Stella uses shorter prompts for standalone questions and previews external links from generated replies before opening them. Links in retrieved sources still open directly.
- 1182ca2: Stella now checks selected project or library sources before planning a feature and distinguishes recent project evidence from confirmed assignments in project recaps.
- 1182ca2: Stella now shows source previews while answers stream, prefers the requested project or workspace when searching, and keeps your model choice when chat history loads late.
- 1182ca2: Stella starts new chats on the only available local model when there is no saved choice or provider default, keeps drafts while you choose a model, and processes pasted meeting notes with shorter instructions on supported local models.
- 1182ca2: Stella keeps your draft when an upload fails and reuses successful uploads on retry. Local chat can now show the original timestamped lines from meeting notes and use the resulting table for follow-up questions and implementation briefs.
- 1182ca2: Stella now has a compact navigation rail and chat history. Project and company uploads keep file actions in reach on small screens and tuck optional settings under File options.
- 1182ca2: Stella and Document Generator now offer multi-project drafts only to enrolled teams. If access changes, the picker offers a way back instead of a disabled form.
- 1182ca2: Stella shows new words as they arrive, uses a narrower navigation rail and keeps matching ticket numbers and quoted phrases in view when shortening long sources. Project names distinguish otherwise identical citations.
- 1182ca2: Home now puts recent projects, their sources and documents, and work awaiting review first. Open Team activity and metrics for the full dashboard.

## 1.19.4

### Patch Changes

- c9da28d: Update the sign-in library, the axios HTTP client and the es-toolkit utility library to releases that fix published security advisories, and make the message after you open an email confirmation link match what happened.
- c9da28d: Update the axios HTTP client used by the Slack connector to 1.23.0, which fixes a case where a request that reused an open connection could fail with a "socket hang up" error.
- c9da28d: Fabric now batches embeddings and search index writes for long project sources. It rejects incomplete embedding responses before replacing existing search results.
- c9da28d: The page that opens from an email confirmation link no longer says you will need to sign in afterwards, which was often not the case.
- c9da28d: Oversized cron expressions are now refused instead of exhausting the server's memory, and saving a managed agent run schedule with the unsupported `#` modifier (such as "first Monday of the month") is refused instead of setting up a weekly run.
- c9da28d: Guide new teams through choosing a repository, connecting ticket tools and configuring Stella before they review their first project. Members can return to setup from Get started.
- c9da28d: Updated the API, agent and MCP wrapper servers to `hono` 4.13.28, which cancels streaming responses to `HEAD` requests instead of leaving them running (GHSA-mw99-gmf7-9h45). Execution and Weave event streams also no longer open a Redis connection after the client has left, and an execution stream releases its Redis connection if it cannot create its Temporal client.
- c9da28d: Initialize document and chat storage on a fresh installation without treating missing buckets as service outages.
- c9da28d: Find settings by name in a full-height sidebar, keep high contrast during sign-in and use Search Fabric even when a keyboard event has no key. Guest searches omit workspace shortcuts and timers.
- c9da28d: Prepare project storage for links to meeting excerpts, blueprint decisions, per-user delivery settings and factory delivery receipts.
- c9da28d: New repository imports can keep selected project context files up to date automatically. Review the setting before importing or choose manual updates.
- c9da28d: Project Context refreshes when a linked meeting receives its first transcript. Retry failed checks in place or open meeting settings to repair a sync. Eligible project managers can open Parlume from Add meeting.
- c9da28d: Project pages load with fewer repeated permission lookups and refresh access to settings and approvals on every visit.
- c9da28d: Open run activity from a project or story and see when a pull request has merged. Review links now exclude merged changes, private sessions, research runs, and individual tasks.
- c9da28d: Project Overview shows which recent sources are readable, still processing or need attention. Open repository sync details or prepare a project brief in Stella for review before sending.
- c9da28d: Create a project with just a title, attach files, meeting transcripts or connected sources to the draft or resume setup after connecting an account.
- c9da28d: Preview prompt starters with your own notes, open a draft in Stella, and find saved prompts or action defaults from the same library.
- c9da28d: Review focused Stella edits in the document, choose a model for the current conversation, and accept or reject individual changes before saving. Document history loads on demand and context search failures are explained before a revision is applied.
- c9da28d: Review a project run’s pull request by file, jump between changes and wrap long lines. If GitHub needs to be connected, eligible reviewers can open settings without leaving the run.
- c9da28d: Stella now checks source access and freshness when answering project questions, distinguishes repeated results from additional evidence, and cites conflicting decisions. Chat shows the selected model, streams replies incrementally, and keeps source links, diagrams and charts with the answer.
- c9da28d: Time reports group each project's entries by person, with every person's billable, non-billable and total hours on a row that opens onto their entries.
- c9da28d: Fabric reduces web deployment size by packaging the CLI manifest separately and keeping local model settings, the knowledge index and worker-only document scoring out of web bundles.
- c9da28d: Update YamlDotNet to 18.1.2 in the local Aspire AppHost to clear a high-severity advisory

## 1.19.3

### Patch Changes

- a89f4f2: Pressing Ctrl+J while typing in a text field no longer opens the browser's Downloads panel; outside a field the shortcut still opens the AI assistant.
- a89f4f2: The avatar uploader in account setup and account settings now says Upload photo and Replace photo instead of logo wording, and its remove button and crop dialog are translated.
- a89f4f2: Export the day, week, or month shown in My Time. In the project time report, save filters, request access to a teammate’s entries, and export only the rows you can download.
- a89f4f2: The project invitation screen now names the project admin role Admin, matching the project members page.
- a89f4f2: On wider screens, the account setup screen now tells new users where to find the AI assistant once they are in Fabric and which keyboard shortcut opens it.
- a89f4f2: You can now paste images straight from the clipboard into the create work item dialog, and they are attached to the new work item with the same type and size checks as dropped or picked images.
- a89f4f2: Fabric updates its DOCX, CSV and HTML parsers and MySQL driver to address denial-of-service and SQL injection vulnerabilities.
- a89f4f2: The project members list now shows the project's creator as Owner, and the project admin role is labelled Admin everywhere it can be assigned.
- a89f4f2: Project settings search now finds a setting by its name as you type, regardless of letter case, shows the section that holds it, and offers AI search when no setting matches.

## 1.19.2

### Patch Changes

- 8cdf764: A new prototype version from comments now edits only what the comments ask, so a small change takes seconds instead of rewriting the whole page.
- 8cdf764: Fabric updates Vite to 7.3.8 to address a security advisory.

## 1.19.1

### Patch Changes

- 1ea186c: Show recent work, review links and decisions on project Overview. Keep requirements visible when Portal AI is unavailable and allow authorized manual edits to text when no provider is configured.
- 1ea186c: Cloud drive folder dialogs, the Dropbox connection page and the Dropbox setup guide now use clearer wording for how imported files stay in sync and who can see them.
- 1ea186c: Open a completed Fabric run from the pull request number beside its Roadmap title, even after the recent activity badge expires. Roadmap and Settings now keep project details on Overview to leave more room for work.
- 1ea186c: Connecting a repository now fills in missing owner and repository details when the project already has the same URL. This lets coding runs start on projects created through the API without replacing an existing primary repository.
- 1ea186c: Review a run in one reading column. Open the checks, guide, diff or timeline from the same work item. Press / inside the workbench to search run actions. The project sidebar returns to its previous width when you leave.
- 1ea186c: Story sync, prototype styling, project context extraction and code indexing now handle unusually long or malformed text without slow regex searches.
- 1ea186c: Review planned acceptance commands and see which checks passed on the pull request commit. Fabric now distinguishes executable results from reviewer judgement and reuses the original task when a submission is retried.
- 1ea186c: Show which Loop checks ran and which criteria a reviewer judged. Flag evidence for an older commit, show the next CI check while it is scheduled, and recover the estimate after an interrupted runner resumes. Clarify how to connect multiple clients to a shared runner.
- 1ea186c: Inspect a Fabric Loop pull request by file and line in the story review workspace. Open a current finding in the diff or confirm a linked follow-up task for a shared run.
- 1ea186c: Shared Fabric Agents runners can receive work from multiple trackers. Fabric now ignores notifications from other systems and checks the story ID when a runner supplies it.
- 1ea186c: Review changes to the story, open tasks, acceptance criteria and selected project references after a Fabric Loop run starts. Rechecking leaves the submitted task untouched.
- 1ea186c: Open a story workbench from a Fabric Loop session to switch between runs, inspect plans and attempts, and compare review evidence with the reported commit.
- 1ea186c: Connect a Fabric Agents machine with an explicit repository approval, choose a machine for each project, and open run activity and review evidence from the roadmap. The portal now separates project setup from run readiness and checks for an existing submission when the connection drops.
- 1ea186c: Link a meeting suggestion to a feature or bug while reviewing it in Decisions. Accepted decisions can be selected in the Fabric Loop preview. The preview shows the receiving server and asks you to revisit selections when the project context changes.
- 1ea186c: Project Overview recommendations that cite a source the reviewer cannot open can no longer be accepted or used to remove an item, even through a direct API request; the reviewer can still reject them or keep a flagged item as it is.
- 1ea186c: When Project Overview refresh is enabled, AI features that read a project's goals, tech stack, features and project types now see items accepted as future direction marked as planned, so generated documents and coding agents no longer treat them as current.
- 1ea186c: The Overview review now warns that accepting a Tech Stack As Is recommendation stores it as To Be, and offers Confirm as current, when the code it cites is no longer in the project; project settings search also finds the Overview refresh mode setting.
- 1ea186c: Project Overview refreshes now show the model the additions already waiting for review and those a reviewer rejected, and ask it not to propose them again; move As Is items the project's sources describe as planned to To Be, or flag them when the run may not propose To Be, and flag As Is items the sources describe as never true; store applied new text on an As Is item as To Be unless a source still supports it or the reviewer confirms it; and keep "Last refreshed" up to date while the page is open.
- 1ea186c: Overview refresh no longer reads a copied planned-item label in a project's sources as evidence, so an accepted future direction is not mistaken for something the project already does.
- 1ea186c: Find outstanding plans and pull requests across projects in Needs you, inspect the exact run, request a new plan with feedback, and check the selected machine from project settings.
- 1ea186c: Open Ask Fabric from navigation, expand setup and filters when needed, and review roadmap items on narrow screens without scrolling across columns. Project settings now keep search alongside the section list.
- 1ea186c: Remember your chosen project machine across browsers. Clearing it removes the old browser preference from consideration. Losing access prompts you to choose again.
- 1ea186c: Dependencies glob, minimatch and protobufjs are updated to releases that fix published security advisories.
- 1ea186c: Administrator actions such as impersonation and role changes gain a two-factor step-up prompt when enforcement is enabled; the safety check first runs in measurement mode with no visible change.
- 1ea186c: Sealed audit-log windows can now be streamed to Log Analytics by a scheduled exporter, starting disabled until its Azure ingestion resources are provisioned.
- 1ea186c: Login now fails with a retryable unavailable response instead of being allowed through unchecked when the brute-force lockout check itself errors.
- 1ea186c: Organizations that require two-factor authentication now also enforce it for direct API calls, starting in a measurement mode that records would-be refusals before enforcement begins.
- 1ea186c: Passkey sign-ins now emit the same login audit events as other sign-in methods, including recorded failures.
- 1ea186c: Teams tools now keep message lookups within the project's linked chats and channels, and imported story text preserves literal HTML entities.

## 1.19.0

### Minor Changes

- 35c1c31: A Fabric Loop run shows its evidence: how many acceptance criteria an accepted review verified, each criterion's status and reason, the checks that ran, review findings (open, fixed after review, advisory) and which models built and checked the change. Kept in a new `loopEvidence` column, read only with the run itself and withheld from other members for a private server's run.
- 35c1c31: Connect a Fabric Loop server with a pairing code: the portal shows a one-use code and the command to run on the server, which makes its own token and sets up notifications itself. Pasting a token stays available.
- 35c1c31: Fabric checks a Fabric Loop server before sending it work. Choosing a Loop server, opening the send dialog or connecting a server shows **Ready** or **Needs attention** with each problem and its fix (read again with **Check**), and a run won't start while a check is an error for its repository or the whole server. An older server, or one that can't be reached, never blocks a start. Connecting now says whether the Loop is off in the token's workspace or not set up on the server. Checking is limited to the project's own repositories, and a failed **Check** is always said, never hidden behind an earlier **Ready**.
- 35c1c31: Fabric Loop servers with no public address (behind NAT, on a laptop or a private network) can now connect: pair with `fabric-cli loop pair <portal> <code> --relay`, and the server collects Fabric's requests over its own signed outbound connection. The list shows such a server as "Through the relay".

### Patch Changes

- 35c1c31: Azure DevOps pushes no longer leave a drift baseline that flags the next push as a conflict.
- 35c1c31: Reading an Azure DevOps pull request that adds or changes images no longer fails with an internal server error.
- 35c1c31: Azure DevOps pull request reviews read the diff again, and the pull request link names Azure DevOps instead of GitHub.
- 35c1c31: Pulling work items from Azure DevOps now brings their acceptance criteria into Fabric instead of leaving Fabric's copy to overwrite them on the next push.
- 35c1c31: Azure DevOps pull requests can now be reviewed automatically through a per-project service-hook webhook, with a choice of posting the review thread active or closed, an optional separate posting credential, and a list of recent pull-request deliveries and their results in Testing settings.
- 35c1c31: Acceptance criteria on work items pushed to Azure DevOps through the AI-update path now stay visible for work item types without an Acceptance Criteria field, test cases render their formatting in Azure DevOps, and a successful push no longer leaves a stale sync baseline behind.
- 35c1c31: Features pushed to Azure DevOps now show their headings, lists and links, and their acceptance criteria land in the Acceptance Criteria field.
- 35c1c31: A vote or other update that changes no code on an already-reviewed pull request no longer starts a redundant automatic review when the architecture lens cannot run yet because the repository has not been indexed.
- 35c1c31: Pull-request webhook deliveries that Fabric refuses because they are rate-limited, too large or not valid JSON now appear in the project's recent deliveries, and a vote on an already-reviewed pull request no longer runs the test-coverage lens again when it already ran on that commit and could not complete.
- 35c1c31: The AI Advisor's Teams search and project and workspace document searches no longer time out and start a second attempt when they run outside a chat, for example in story automations or project setup. Stopping a turn now also ends a slow meeting transcript listing, and stops a Slack search sooner.
- 35c1c31: The project docs now explain how to connect a Fabric Loop server, send it a feature, approve its plan and follow or cancel the run, with screenshots, in English and German. A Fabric Loop run's dialog now describes the Loop's work instead of a Fabric Agents session, and a finished run's plan reads as what the Loop planned rather than what it is building.
- 35c1c31: Fabric Loop runs now finish when the Loop publishes a branch instead of a pull request. Before, Fabric refused the item the Loop sent for it and the run stayed in progress. The link a Loop item carries now opens the story on the project's Roadmap, not the project overview. The notification secret shown once after connecting a Loop server stays visible when the connect form folds away. Where only the Fabric Loop runs work, Start work and its dialog name the Loop and no longer offer Fabric Agents Desktop.
- 35c1c31: The send dialog speaks for the Fabric Loop when a Loop server is chosen: its title, label, description, guide link, missing-repository message and button (**Send to the Fabric Loop**) say what the Loop does and link to its guide, while the Fabric Agents bridge keeps its own words.
- 35c1c31: Refreshing a project overview can now run on a ChatGPT plan, the starter's own or one their organization shares, instead of always using the organization's default model provider; a guest invited to the project stays on that provider.
- 35c1c31: In the Overview review panel, a recommendation whose details come from a source the reviewer cannot open now says so, names only its kind and the item it concerns, and offers Reject (Keep for a flag) but no Accept, including through Accept selected.
- 35c1c31: Project Overview recommendations written from a source a person may not open, such as a meeting transcript they did not attend, now hide their text from that person in the app as well as over MCP, and the MCP Overview read no longer resolves recommendation evidence it does not return.
- 35c1c31: Nested lists and multi-line list items now render correctly when work items are pushed to Azure DevOps, Fizzy, Asana and Monday.
- 35c1c31: Organizations with the stateful Project Overview turned on can refresh the Overview with AI, see each goal, feature, technology and project type with its state, edit items in place, and review the proposed changes from the Overview page.
- 35c1c31: The Prompt Library no longer offers organization, project or personal defaults for the two Fabric self-knowledge prompts, which only platform administrators manage.
- 35c1c31: Turning off Fabric self-knowledge for an organization now also returns the docs search to its previous matching, without the product overview fallback, and stops routing questions about Fabric itself to it.
- 35c1c31: Retrying a test case stuck in a sync conflict now heals it instead of looping on the same conflict forever.

## 1.18.4

### Patch Changes

- fa5907b: The public snapshot image build accepts the repository's own knowledge-index step again, so self-hosted worker images are published with the Fabric knowledge index of their release.

## 1.18.3

### Patch Changes

- 7a34135: The AI Advisor's Slack search and meeting transcript listing no longer time out and start a second attempt while a slow first attempt is still running. A Slack search now stops after 60 seconds and says that Slack did not answer, and stopping a turn also stops its Slack search.
- 7a34135: The assistant now knows it runs inside Fabric, so a question such as "What can Fabric do?" is answered from Fabric's public docs with links instead of being met with "Which Fabric do you mean?", and the docs search matches whole words and returns the product overview when nothing matches closely.
- 7a34135: When a data connection sync fails to start, the connection now returns to its previous status even if recording the failed job also fails, and the original start error is reported.
- 7a34135: Starting a data connection sync while the sync engine is unavailable, or when the sync cannot start, no longer leaves the connection stuck as syncing: the failed job is marked failed and the connection accepts a new sync.
- 7a34135: Self-hosted worker images now bundle the Fabric knowledge index of their own release instead of the previous one, files flagged by the secret scan are left out of the index, and a hosted worker reports a release that is missing its index as a refresh failure.
- 7a34135: Genie finds the right Fabric source files more often when you ask how Fabric is implemented: source search now matches word forms, weighs rare terms and file names, returns at most two passages per file, and stays fast right after the index is refreshed.
- 7a34135: Genie can now answer how Fabric itself is implemented by searching an index of the public source code of the latest published Fabric release, naming the release its answer describes and linking the files and lines on GitHub; the hosted service refreshes the index daily, and self-hosted workers load the index their image carried when it was built, without contacting GitHub.
- 7a34135: Global search inside a project now finds the project readiness checklist's actions, such as Add context, Create PRD and Connect codebase, and opens the same editor, settings section or window as the checklist. Search also lists ten results at most: when roadmap items would pass that, it shows the best ones and a Search Roadmap result that opens the roadmap's AI search with your query.
- 7a34135: Allowing a participant from Parlume's meeting message now brings Parlume back into the meeting, instead of failing with an invalid meeting link.
- 7a34135: Parlume now stays in a meeting with someone who holds a pending invitation to the project, lets a project Editor or Admin in the meeting allow a blocked participant for that meeting only, and explains its permission restrictions before it joins and when it leaves.
- 7a34135: Parlume now leaves a meeting when someone it cannot confirm was already there as it joined, instead of sometimes staying silent without explaining why.
- 7a34135: Parlume no longer leaves a meeting when someone it admitted on a project invitation has that invitation withdrawn after being given project access on their own account.
- 7a34135: A pre-investigation no longer fails when the model's structured summary of its findings is cut short; the summary gets room for a long report, and if it still cannot be read the report itself is kept.
- 7a34135: Behind a disabled-by-default rollout flag, a project editor can now ask AI to refresh the Project Overview and then accept, edit, reject or keep each recommendation it proposes; nothing changes on the Overview until a person decides, and a recommendation whose target changed in the meantime is refused instead of applied.
- 7a34135: Generated prototypes now look like a finished product, and rich pages no longer come back empty or cut off.
- 7a34135: Search Fabric now finds every page and settings section of a recently visited project, such as Decisions or Documents, without opening the project first.
- 7a34135: Organization admins can no longer replace the prompts that tell the assistant about Fabric itself; Fabric platform administrators manage them.
- 7a34135: My time adds a Month calendar beside Day and Week, and time-entry notes now grow to show several lines, with Enter starting a new line in the note.

## 1.18.2

### Patch Changes

- c845812: Firecrawl scraping, site discovery, search, and key checks now use Firecrawl's v2 API, ahead of the v1 API's retirement.
- c845812: Agents can now read a project's accepted Overview over MCP, and people who may edit the project can list its Overview recommendations with their rationale, while deciding stays in the app and a project whose organization has not enabled the Overview reads as not found.

## 1.18.1

### Patch Changes

- bee36f9: Coding runs can be delegated to a Fabric Loop server, with an optional approval of the plan before it is built.
- bee36f9: Importing a repository into a project no longer overwrites goals, tech stack, features or project types that someone edits at the same moment: the import now waits for the edit to finish and retries when the project is busy.
- bee36f9: Make the next version of a prototype page from the comments left on it, editing the current version or rebuilding it from the feature.
- bee36f9: Video attachments on a feature can now be up to 200 MB, show a video icon, and play in a pop-up player with the download link kept as a fallback; uploads show per-file progress and a failed upload can be retried.
- bee36f9: When GitHub refuses a pasted token during repository import, the reason now appears directly under the token field with a warning icon, so it can be noticed without relying on color.

## 1.18.0

### Minor Changes

- 5ac21c4: Generate a clickable prototype page of a feature in the project's own style, from the feature page, the MCP gateway, the SDK or the CLI.

### Patch Changes

- 5ac21c4: Add DevOps Engineer and Other as role options when choosing your role in an organization or project.
- 5ac21c4: Agent chat messages and the controls above the message box take less vertical space, so a one-line message no longer sits in an oversized bubble.
- 5ac21c4: The AI chat composer is a quieter rounded card with a soft shadow, a plus button for attachments and a one-line starting height, without the coloured focus ring.
- 5ac21c4: The Fabric Agent now knows where you are in Fabric on every page (the project, tab and section, or the work item you have open) and what the page shows, so it reads "here" and "this" as that page.
- 5ac21c4: The Fabric Agent now reads what the Roadmap shows with every message (layout, filters, and the visible work items with their categories), so a request about "these items" needs no clarifying question.
- 5ac21c4: The Fabric Agent panel can float over the page as a window you move by its header and resize by its edges, keeping the page visible, or dock back to the side; the choice, position and size are remembered on the device.
- 5ac21c4: AI assistants and chat can now search code, read files and list folders in connected Bitbucket Cloud repositories; search needs Bitbucket code search turned on and covers each repository's default branch. A Bitbucket repository that loses access recovers once its connection is fixed, and project admins can reconnect it with their own Bitbucket connection or choose a saved Bitbucket credential.
- 5ac21c4: Bitbucket Cloud repositories can now be chosen when creating a project, are code-indexed and kept up to date like other repositories, and are read by the existing-project setup analysis that drafts the project's documents. Coding instructions sync and agent write folders do not support Bitbucket yet, and now say so clearly instead of failing.
- 5ac21c4: Assist for work item categories now starts the Fabric Agent from the categories' current instructions, values and descriptions and asks it for a draft from the project's context, instead of a question about what the category is.
- 5ac21c4: Category instructions are now worked out with the Fabric Agent: Assist in a category's instruction dialog, or next to the Categories heading for all of them, opens a conversation that drafts the instruction and value descriptions and saves them once you approve.
- 5ac21c4: Work item categories can be filled again with AI for every existing item after you change their values or instruction, from the Categories settings, the API, SDK, CLI (`fabric features refill-categories`) and MCP; the Fabric Agent now knows a project's categories and values, lists the items missing one, and sets them.
- 5ac21c4: Saved tokens and keys on the Credentials tab can now be updated in place, so every connection that uses them keeps working without picking a new credential.
- 5ac21c4: The Credentials tab has a Verify button that checks a saved GitHub, GitLab or Azure DevOps token with its provider and shows whether it still works.
- 5ac21c4: Update DOMPurify to 3.5.1 to pick up the fix for a high-severity advisory (GHSA-hrxw-jjj6-2g2j).
- 5ac21c4: Saving an OAuth app's client credentials is now recorded in the audit log, Fabric reads Dropbox's OAuth client from `DROPBOX_CLIENT_ID` and `DROPBOX_CLIENT_SECRET`, and a new documentation page explains how to connect Dropbox folders to a project.
- 5ac21c4: Dropbox now appears under Cloud Storage on the Connections page when document folders are enabled for the organization and a Dropbox app is configured for the Fabric instance, where members can connect their own Dropbox account and see how to import Dropbox folders into project context, and organization admins can disconnect their Dropbox.
- 5ac21c4: Update fast-xml-parser to 5.12.1 in the Temporal worker, which validates and parses long XML attribute values, such as SVG path data, faster.
- 5ac21c4: GitHub issues labelled `bug` or titled as a bug (for example "BUG-12: …" or "[Bug] …") now arrive on the roadmap as bugs rather than features, also when pulled in bulk.
- 5ac21c4: Pulling from GitHub Projects lists a large board much faster: Fabric reads the board once instead of re-reading it for every page of tickets.
- 5ac21c4: Connecting the GitLab (Official) MCP server now uses Fabric's GitLab OAuth app instead of failing with "OAuth client ID not configured".
- 5ac21c4: The workflow builder no longer offers Bitbucket issue steps, which Atlassian retired, or Zendesk and Intercom steps; saved workflows that already use them keep running.
- 5ac21c4: Project settings have a Connections tab that lists everything a project connects to, which saved credential or whose connection each one uses, and whether it works, with a button to check the saved credentials.
- 5ac21c4: Fabric now pre-investigates backlog items before anyone works on them: it scores how much a look into the project's code, Living Memory, decisions and backlog would settle, investigates items at or above a project threshold (80 by default) automatically, with a project switch to run it only on request, and offers the others with their score and a button, and shows what it found with files and lines at a named commit, the current and proposed text, a verdict for reported bugs, blockers and open questions; work item pages get the same Pre-investigate button, which also runs on Update Full Spec and starts from earlier findings, and all of it is available through the API, SDK, CLI and MCP.
- 5ac21c4: Prototypes on a project with an indexed repository now generate the design document first and use its style, instead of always falling back to the default style.
- 5ac21c4: A link inside a prototype now switches its screen instead of loading Fabric's sign-in page, and a prototype opened from its feature leads back to it.
- 5ac21c4: When an AI provider or another connected service rejects the key or token Fabric uses, Fabric now says which service refused it and that the fix is in Settings, instead of showing "Internal server error".
- 5ac21c4: Run Qdrant v1.20.3 in the Docker Compose and local Aspire stacks, replacing Compose's unpinned `latest` and Aspire's v1.19.2; a local Qdrant volume last used by a version older than 1.19 must be upgraded one minor version at a time, or reset and re-indexed.
- 5ac21c4: The time entry quick view leaves out the note when an entry has none, as it already did for a missing work item or start and stop time.
- 5ac21c4: Escape now returns focus to a time entry after you pin its mouse-opened quick view with a click.
- 5ac21c4: The time entry quick view keeps a small gap from the screen edge on narrow phones instead of touching it.
- 5ac21c4: Time reports now open the same quick view for each entry, showing who logged it, every saved detail and the full note.
- 5ac21c4: Run again on a failed code analysis works for a project whose only repository also holds the coding instructions or documentation a sync reads, instead of saying the project has no code repository.
- 5ac21c4: Switching the roadmap layout or grouping on a large project is faster: the view settings respond at once, and each work item row now loads its menus, dialogs and tooltips only when you use them.
- 5ac21c4: The roadmap's table, plain and board layouts now render only the work items near the screen, so switching the layout or grouping of a large project no longer waits for every item to load.
- 5ac21c4: Search Fabric finds every page and settings page the Get Started guide documents, such as Credentials and MCP servers under Connections, by name, description, or the parts of the page.
- 5ac21c4: Global search keeps its spinner up when you click again while a chosen result opens.
- 5ac21c4: Global search ignores mouse clicks while a chosen result opens, as it already did for keys.
- 5ac21c4: Global search keeps Ask Genie pinned at the bottom of the results and shows a spinner on the chosen result until its page opens.
- 5ac21c4: Search Fabric finds the pages and settings of every project you can open, such as a project's Settings or Roadmap by project name, and finds a setting by what its section holds, such as Categories under Project Management.
- 5ac21c4: Global search inside a project now also lists Fabric pages such as Pages and Workspaces, under "Fabric pages" after the project's own results.
- 5ac21c4: Opening a project setting from Search Fabric by what it holds, such as Categories or Initiatives, now scrolls to that card instead of the top of its settings section.
- 5ac21c4: A page shared by public link no longer shows the analytics consent banner twice, once around the page and once inside it.
- 5ac21c4: A folder someone shared and that was added to your OneDrive with "Add shortcut to My files" can now be chosen as a meeting transcript folder.
- 5ac21c4: Transcripts imported from a SharePoint folder are now labeled SharePoint on the Context tab instead of OneDrive, and folder import progress no longer names OneDrive.
- 5ac21c4: My time shows a quick view of each time entry with its saved details and full note, on hover, click or keyboard, and lists a week cell's entries on hover.
- 5ac21c4: The time tracking week view can expand a project's row into its entries for each day, shown as bars sized by their time.
- 5ac21c4: The guided onboarding tour now introduces Fabric search in its own step, showing where to find it and how to open it with Command+K or Ctrl+K, separately from the Genie introduction.
- 5ac21c4: MP4 meeting recordings in a connected OneDrive or SharePoint transcript folder can now be turned into transcripts with the organization's OpenAI or Groq key. Each folder has a "Transcribe MP4 recordings" switch: it is on for folders connected from now on and off for folders connected before, until someone who can edit the project turns it on.
- 5ac21c4: The Week view's entry card shows each entry's full note and work item title instead of a shortened preview.
- 5ac21c4: The Week view's quick view lists each entry on one short line, so it fits without scrolling and points to the day for full details.
- 5ac21c4: On touch devices, tapping a day's total in the Week view of My time no longer logs a browser console warning.
- 5ac21c4: Work items can now be grouped by Area or by categories you add in project settings. Fabric keeps one value per name, so "payment" and "Payments" stay the same area, and you can rename, merge and add spellings. The SDK, the CLI (`fabric features categories`, `fabric features set-category`) and MCP tools can list categories and set a work item's values.
- 5ac21c4: Work item categories such as Area can now be filled by AI: give a category an instruction (or generate one from a goal with Fabric), describe its values, then use Fill with AI on a work item or turn on auto-fill for items pulled from your PM tool. Values a person set are never replaced.
- 5ac21c4: Opening a work item now shows a loading placeholder at once, and submenu items such as Download and Change priority line up with the other menu items.

## 1.17.3

### Patch Changes

- 76c55d1: The Azure DevOps state poll now stops with a clear "reconnect the integration" failure when Azure DevOps rejects a disabled or unauthorized account.
- 76c55d1: A failed Azure DevOps state poll now records the activity's real reason on its scan job instead of Temporal's generic "Activity task failed".
- 76c55d1: The feature flag admin panel shows the chosen cleanup proposals project as soon as it is saved, without a page reload.
- 76c55d1: Feature flags due for cleanup now get an AI-reviewed removal proposal in a chosen project's Proposal Inbox for human review.
- 76c55d1: Genie now reaches for the Fabric docs, not a web search, when asked how to use Fabric.
- 76c55d1: Find Genie conversations by title or message text and give past chats names you can find again.
- 76c55d1: Genie can answer how-to questions about Fabric from the public product docs and links the docs section it used.
- 76c55d1: Global search now ends with an Ask Genie action (Enter, or Cmd/Ctrl+0) that opens Genie and sends the typed query at once.
- 76c55d1: Global search finds documents in the open project by their text and shows the matching passage in a new Content group.
- 76c55d1: Global search no longer pre-selects Ask Genie while results load, so Enter after typing opens the top result again.
- 76c55d1: Showing hidden matches in global search now lists the closed work items first, so they are never cut off by the result limit.
- 76c55d1: Global search shows readable text for documents stored as JSON instead of raw JSON in the Content group.
- 76c55d1: Log time opened from global search now takes keyboard focus instead of leaving it on the search button behind the window.
- 76c55d1: Global search finds projects, lets you search within one project as a scope, and groups results by the projects you opened most recently.
- 76c55d1: Global search without a project scope now lists matching project settings inside each recent project's group, between its pages and work items.
- 76c55d1: Global search's recent list now includes projects and work items you opened, rechecked against your current access each time it opens.
- 76c55d1: Global search no longer lists the page you are on as a recent location.
- 76c55d1: Global search opens the first nine results with Cmd/Ctrl+1–9, finds pages by familiar terms such as "backlog", and lists recent pages when empty.
- 76c55d1: Global search content snippets keep the match in view when the search or text uses Markdown marks, and keep underscores such as `__init__`.
- 76c55d1: Start the timer or log time in a compact window straight from global search, without leaving the current page.
- 76c55d1: Global search shows organization settings in a project scope, names the release-notes alias for Newsletter, and shows content snippets as plain text.
- 76c55d1: New self-hosted installations turn on 14 mature features by default, while existing installations keep their flag values.
- 76c55d1: Administrators now see feature flags that an upgrade introduced and that are still off, with a link to each flag's control and an Admin nav count.
- 76c55d1: Project creation now sits beside Projects in the sidebar as a red plus control, replacing the standalone New button.
- 76c55d1: The plus control beside Projects in the sidebar now uses the brand red instead of the orange primary colour.
- 76c55d1: Keep Genie history accessible when cross-project context is disabled.
- 76c55d1: Show possible duplicate titles as separate, readable bullets in the Roadmap tooltip.
- 76c55d1: Search Fabric now opens every project tab you can see, such as Decisions, Meeting Digest and Release Notes.
- 76c55d1: Global search content results show link text instead of Markdown link syntax and no longer list documents whose only match is inside their markup.
- 76c55d1: Global search runs "Log time" on Enter when the query names it, and content snippets no longer show escaped Markdown such as "\##".
- 76c55d1: Global search content passages show link text for Markdown links whose text wraps a line or whose URL ends with a space.
- 76c55d1: The AI Configuration docs now explain how to connect and share ChatGPT plans and what happens when every plan is spent.

## 1.17.2

### Patch Changes

- 30cf9a4: The Add Context dialog names its folder tabs "Google Drive" and "Dropbox", and a wrapped row of tabs keeps the same spacing as the row above instead of stretching across the dialog.
- 30cf9a4: A code repository's AI tool files can now be copied into Coding Instructions without changing the code repository, and the copy can be synced one way from the code repository later; copying, moving, syncing and the move's cleanup pull request are also available through the v1 API, the SDK (`instructions.*AiFiles*`), the CLI (`fabric instructions ai-files`) and the MCP gateway.
- 30cf9a4: Updated cross-spawn to 7.1 and engine.io to 6.6.13 to pick up fixes for a Windows command-injection advisory and a WebSocket upgrade crash.
- 30cf9a4: Document folders skip empty files instead of reporting them as failed, and explain a skipped Dropbox Paper doc as a Paper doc rather than as a file whose owner blocked downloading.
- 30cf9a4: Add explicit System prompt enforcement with scoped organization-default cleanup and an atomic activity trail.
- 30cf9a4: Find Fabric pages, settings, and roadmap items with Command or Control+K.
- 30cf9a4: Opening the sidebar on a work item, the prompt enhancer or a full-screen Genie conversation now moves the page over instead of covering it.
- 30cf9a4: Updated minimatch to 11.0.9 and ws to 8.23 to pick up fixes for a slow wildcard pattern compile and a WebSocket memory exhaustion advisory.
- 30cf9a4: Improve Publishing Suite walkthrough safeguards, still suggestions, and supporting asset review and export.
- 30cf9a4: Meeting transcript folders can now be chosen from SharePoint as well as OneDrive: pick a site you follow or search for, then one of its document libraries or a folder inside it.
- 30cf9a4: Keep Search Fabric results in place while work item matches load so clicks open the intended destination.
- 30cf9a4: An open question in Summary & Questions no longer shows its text twice when the question body only repeats its title.
- 30cf9a4: When a transcript folder's import ends with files that could not be copied, the Meeting Digest and the Context tab now say how many and link to the folder settings, where they can be tried again.

## 1.17.1

### Patch Changes

- 0dca45c: A connected OneDrive transcript folder with files that could not be copied now offers a Reconnect button next to them, which tries those files again.

## 1.17.0

### Minor Changes

- be69283: Track enabled feature flags and surface cleanup prompts, exemptions, and disable warnings for instance administrators.
- be69283: Review linked implementation merges and dismiss exact evidence through the Roadmap, API, SDK, CLI and MCP.
- be69283: Add an opt-in private dashboard summary with scoped credentials and on-demand source checks.
- be69283: Find project settings by describing what you want to configure, then open the matching section.
- be69283: Draft video walkthrough scripts and review supporting asset and still candidates in Publishing Suite topics.
- be69283: Preview read-only drafting from multiple projects in Fabric AI, Document Generator, API, SDK, CLI, and MCP.

### Patch Changes

- be69283: AI Providers settings now present the custom provider as a generic OpenAI-compatible endpoint and drop the unsupported remote-server subscription bridge.
- be69283: Read protected dashboard request counts from Azure Monitor with a scoped, expiring grant.
- be69283: Allow project members to connect Bitbucket Cloud repositories from Project Settings with repository access verification, default branch detection, and scheduled health checks, and make Bitbucket available in Connections.
- be69283: GitHub, Gmail, Google Drive, Microsoft 365, Teams, Slack, and Notion data connections use the connecting person's live sign-in after setup or relinking, and only that person can sync or reconfigure connections that read their own mail, files, chats, or repositories.
- be69283: Check my activity no longer suggests a calendar meeting before it is over, and says when a row mixes scheduled and agent-measured meeting time.
- be69283: Check my activity now suggests Teams meetings you were invited to and did not decline, names each meeting, and says when your calendar could not be read.
- be69283: Clear prompt overrides in bulk from the Portal, API, SDK, CLI, and MCP with explicit scope confirmation.
- be69283: Show supported retain and merge recommendations with explanations in Proposal Inbox duplicate review.
- be69283: The hosted MCP gateway now rejects platform tool arguments with the wrong JSON type before running the tool.
- be69283: Show recorded workflow step output beside its settings with the source run and a distinct no-output state.
- be69283: Let users close the Document Generator assistant from its header on narrow screens.
- be69283: The Add Context dialog keeps every source tab's label on one line and wraps the tabs onto another row when they do not fit, so Google Docs is no longer split over two lines or cut off at the dialog's edge.
- be69283: Route external dashboard drafts through the organization's public API model policy.
- be69283: Data connection actions now check the caller's role in the organization that owns the connection, and syncs only write into that organization's workspaces.
- be69283: Keep the Document Generator formatting toolbar clear of the AI Assistant panel.
- be69283: Project editors can connect Dropbox folders, including team-space folders, as document folders that stay in step with the drive like OneDrive and Google Drive folders, and connecting a drive from a folder picker no longer changes the organization's knowledge connectors.
- be69283: Include eligible deployment-wide feature flag overrides in cleanup review while protecting beta flags and explicit organization settings.
- be69283: Apply the standard feature flag cleanup window to the project readiness checklist, AI-recommended item lifecycle, and roadmap recommendations.
- be69283: Federated search now queries Slack and GitHub with the searching member's own sign-in, so it no longer returns messages or repositories that only the person who connected the data connection can see, and it skips a source the member has not signed in to.
- be69283: Only authorized data connection setup can create or reconnect an organization's data connection during OAuth sign-in.
- be69283: The Google Drive folder prompts now ask you to connect or reconnect Google Drive from the folder picker instead of pointing to Settings, where the Google Drive card is a different connection.
- be69283: The Proposal Inbox now lists, groups and searches every open proposal its badge counts, not only the newest 200, so older and Failed proposals are no longer missing.
- be69283: By default, code indexing keeps repository tokens out of new Temporal workflow histories by resolving credentials in the worker when it clones.
- be69283: Restore pull request links from legacy coding sessions so they can provide evidence for implementation review.
- be69283: The Feature Assistant now searches every connected GitHub and Azure DevOps repository and labels each answer with the repository's role tag, and Update Full Spec draws on indexed code from all included repositories.
- be69283: A Parlume session delete that fails part-way now stays marked as incomplete, so the session page asks for a retry instead of showing the delete as done.
- be69283: Parlume now joins in Notes only, Listen or Voice mode, and each selected meeting series shows whether Parlume attended its last meeting.
- be69283: Parlume transcripts open only for meeting attendees, retention is configurable, and a delete is complete only when every copy is gone.
- be69283: Configure deployment-wide flag retention and adopt inherited values with an observed lifecycle.
- be69283: Improve AI project settings search for requests that no available settings section can fulfill.
- be69283: GitLab projects connected through their token now push approved and edited tickets to GitLab when the project stores its GitLab server by catalog id.
- be69283: PM sync failures caused by an unreachable PM project now say to check the linked project, not that the card was deleted.
- be69283: Preview private reports and proposed requirements from current authorized dashboard metrics.
- be69283: Choosing an organization prompt as your personal default now copies it to My prompts and sets the copy, instead of failing with "You cannot use this prompt version".
- be69283: Show prompt details and the authorized clear action when an organization default is the only prompt for an action.
- be69283: Proposal Inbox: Approve all and Reject all replace checkboxes, items sync to the PM tool by default, and decisions no longer block each other.
- be69283: The Proposal Inbox loads each group a page at a time and searches on the server, so every proposal the badge counts can be reached.
- be69283: Proposal Inbox: approving an item with "Sync to GitLab" on now pushes it when GitLab is connected through its token, and decisions start without a status round trip.
- be69283: Show eligible still opportunities from generated Publishing Suite drafts.
- be69283: Show planned mockups as selectable still opportunities on Publishing Suite topics.
- be69283: Expose Publishing Suite walkthrough and supporting asset operations through the API, SDK, CLI, and MCP gateway.
- be69283: Track when explicit organization flag overrides turn on and warn before disabling a long-lived override.
- be69283: Show unavailable Publishing attachments and identify transcript quotes without known speaker attribution.
- be69283: The MCP STDIO wrapper now writes one structured log line per tool call (tool name, connection, user, organization, duration and a specific failure code that separates startup from request failures), one per server launch and one per refused request, and no longer logs tool-name lists or health-check requests.
- be69283: Record hosted MCP platform tool argument type refusals in the organization audit log with the acting user and type details.
- be69283: Creating a project by importing a repository now works with GitLab and Azure DevOps repositories as well as GitHub, for the product repository and for the instructions, code and Living Memory repositories beside it, and keeps their tokens in the credential manager.
- be69283: Retire the Playwright, Memory, and Everything MCP servers from the shared STDIO wrapper: they are no longer offered, new connections are refused, and existing connections no longer run and should be removed. A Playwright MCP server you host yourself can still be connected by URL as a custom server.
- be69283: Roadmap AI search keeps long work item titles inside the chat panel, and New search puts the cursor back in the message box.
- be69283: Roadmap AI search now opens a chat seeded with your search text. It links matching work items, asks when it needs detail, and lets you refine.
- be69283: Hide inline Roadmap tags in fresh views and preserve saved column choices.
- be69283: Show a saved description excerpt when a Roadmap item has no summary.
- be69283: Preserve Roadmap Tags visibility after saving and reloading a personal view.
- be69283: Show saved work item summaries and tags in the Roadmap list and board action menus.
- be69283: Label Roadmap description excerpts when a generated summary is unavailable.
- be69283: The self-hosted Helm chart removes its PostgreSQL TLS fallback and checks migration and seed database URLs for verifying TLS settings before either job connects.
- be69283: The sidebar's footer controls wrap onto a second line when they do not fit, so the high-contrast toggle is no longer cut off while the incident indicator is shown.
- be69283: Attach multiple projects to Fabric AI and Document Generator sessions for read-only drafting.
- be69283: Apply the dashboard OAuth scope to the existing staging resource policies.
- be69283: Restore the Document Generator editor for system agent records without editor metadata.
- be69283: Discover anchored transcript quotes and check supporting-asset eligibility across Publishing Suite draft saves.
- be69283: The Create work item dialog now accepts PDF files under Attach documents, next to DOCX, XLSX, MD, TXT and EXCALIDRAW.
- be69283: Google Drive document folders keep syncing after the first access token expires, because the background worker now receives the Google OAuth client credentials.

## 1.16.50

### Patch Changes

- bf2b743: Instruction proposal listings now apply a proposer filter whenever one is supplied.
- bf2b743: Upgrade Mastra to remove an AI SDK dependency affected by uncontrolled response resource consumption.
- bf2b743: URL source crawls now look up the scraper credential when they run, so scheduled refreshes use the current key.
- bf2b743: The external agent execution API now returns a 400 validation error, instead of a 500, when the request body is JSON `null` or an image entry is `null`.
- bf2b743: The weekly URL source schedule cleanup no longer removes its own schedule, so it keeps running every week.
- bf2b743: Project editors can connect Google Drive folders from My Drive and shared drives as document folders, with Google Docs, Sheets and Slides imported as DOCX, XLSX and PDF and kept in step with the drive like OneDrive folders.
- bf2b743: Project features now consistently refuse organization members who cannot open the project, and projects that belong to a deleted organization.
- bf2b743: Keep required password changes in force, reject non-text email on sign-in and sign-up, skip seat updates after a failed invitation acceptance, and scope several background project reads to their organization.
- bf2b743: An opt-in server setting lets URL crawls start without passing the search provider key to background jobs.
- bf2b743: Rebuilding the same commit now produces the same collaboration worker archive and the same web app build ID and sitemap dates, the published CLI package no longer includes a TypeScript build-info file, and a scheduled job rebuilds the published npm packages and checks them against the registry.
- bf2b743: Data connection syncs now check that each connection belongs to the organization running the sync, and load its credentials only in the step that uses them.
- bf2b743: REST API routes now return 400 instead of 500 for a null JSON body, REST and MCP chat reads require the key owner's current AI chat permission, VS Code organization defaults require a tie to the organization, and one-shot authority grant consumption is hardened.
- bf2b743: Require an organization and current AI chat permission for VS Code completions.

## 1.16.49

### Patch Changes

- 706772d: Record ChatGPT plan telemetry for each AI SDK model attempt and for LangChain calls with bound tools, including reported token usage when generation or streaming fails.
- 706772d: Project editors can now connect OneDrive and SharePoint folders, each with a description, on a project's Context tab: Fabric imports the supported files in them and their subfolders as project context, keeps them in step with each folder, and gives the model a folder's description as the source guidance of its files.
- 706772d: The `fabric_update_project` MCP tool now updates the name and description of projects that belong to an organization, applies the same limits as the app, records the change in the audit log, and refuses a status change or an empty update instead of reporting a success that changed nothing. MCP project tools also refuse to read or change a project whose organization is being deleted, as the app does.
- 706772d: Meeting transcripts in connected OneDrive transcript folders now download and import instead of failing with "Microsoft Graph returned no usable download link", and files in OneDrive and SharePoint document folders download the same way.
- 706772d: Fabric now offers GPT-6.2 Astra and Sol, defaults to GPT-6.2 Sol for standard OpenAI chat and reasoning, uses GPT Image 2.6 Sunburst as the OpenAI image default in place of DALL-E 3, and allows GPT-Transcribe to be selected for transcription.
- 706772d: The recurring-error scan no longer proposes bugs for Container Apps revision updates canceled during a rollout when the same app reports a successful update within two minutes.
- 706772d: Automatic generation of remote agent server secrets now requires cryptographically secure browser randomness and displays a clear error when generation fails.

## 1.16.48

### Patch Changes

- 10c020b: The agent server's streaming endpoints now share one connection helper for enqueueing, closing and keepalive handling, with no intended change in behavior.
- 10c020b: Organizations that the operator has enabled can set their Anthropic provider to use short-lived workload identity federation tokens instead of a stored API key.
- 10c020b: Update local Fabric development to Aspire 17.0.0, which requires the Aspire CLI bundle and includes the redesigned local dashboard.
- 10c020b: Replace the local Aspire ngrok container with an opt-in fixed-ID dev tunnel and add a read-only MCP server for the local Postgres database.
- 10c020b: The audit log now names an AI agent acting for a member, such as Fabric Parlume, instead of showing "system", and marks the row with an AI agent badge.
- 10c020b: Azure deployments now use the stable 2026-02-01 Key Vault management API to provision the vault and configure the Redis URL secret. The Redis secret now waits for vault creation on a new deployment.
- 10c020b: Apply to document no longer copies the Direct chat's "no tool ran" notice into a story, and a quick Reject keeps its outcome and chat record.
- 10c020b: Automatic duplicate checks on new work items can now run on an organization's shared ChatGPT plan accounts. When those accounts are used up as a check starts and the organization does not allow falling back to its API provider, the check waits for the estimated reset, up to six hours, and tries once more.
- 10c020b: Fix Editing Assistant decisions, duplicated story criteria, fenced code splits, the model picker's scope note and Direct attachments lost on reload.
- 10c020b: Viewers get a read-only story editor, a chat keeps its ChatGPT plan model after a reload, and a refined Weave request waits for Use refined request.
- 10c020b: Viewers get a read-only document editor and no write controls, and the story's kind change and Start work are disabled for them.
- 10c020b: Chat engines now share one end state and safe error text for failures and limits, and deleted conversations take their finished turns with them.
- 10c020b: Chat engines now tell declined Weave refinements apart, survive deleting the open conversation, hide usage-limit ids, and apply project limits to Research.
- 10c020b: A Proposal Inbox item now lists every confirmed possible duplicate, so a matching roadmap ticket is no longer hidden behind other inbox matches.
- 10c020b: A Proposal Inbox item keeps showing the duplicates the verifier confirmed, and shows "Still checking" while a changed one is verified again.
- 10c020b: Proposal Inbox duplicate flags now show only pairs the roadmap's duplicate verifier has confirmed, and say when an item is still being checked.
- 10c020b: A possible duplicate between two items of one inbox proposal can now be merged or moved to Rejected from its note.
- 10c020b: The diagram picker now opens on the full-page agent chat, names the project, and labels each tab's search and empty state correctly.
- 10c020b: The story assistant names a provider failure in one line, multi-agent deletes remove every agent's turns, and Parlume's Done post says what was not done.
- 10c020b: Moving off the open multi-agent conversation clears its turn from screen, and a Parlume chat post that may be in the thread stays playable.
- 10c020b: Parlume now says when a chat post it made for a request did not show up, and the realtime voice answers the request said after a bare "Hey, Fabric."
- 10c020b: Parlume's realtime voice no longer answers "Hey Fabric, …" before the request is heard, and a refused newsletter screenshot capture says what is missing.
- 10c020b: Parlume's realtime voice says it is posting to the meeting chat, never that a post is already there.
- 10c020b: Parlume's realtime voice says a chat post is there only once the chat shows it, and no longer answers the pause after "Hey Fabric," before the request.
- 10c020b: Parlume's realtime voice posts to the meeting chat in a read-only meeting instead of refusing.
- 10c020b: Parlume's realtime voice no longer posts a Fabric answer to the chat a second time when Fabric already posted it.
- 10c020b: Weave shows policy rejections as declined, a live Orchestrator turn stopped by a usage limit shows the paused line, and two inbox and Reports fixes.
- 10c020b: A live Orchestrator turn refused by a usage limit before any output now shows the paused message in the thread.
- 10c020b: The Add dialog's Proposal Inbox matches now use the roadmap duplicate rule, including Scope weighting when the description has a Scope section.
- 10c020b: Projects can now add meeting transcripts as Markdown (.md) files, through the transcript upload and connected OneDrive folders, with speaker names read from bold or heading-style labels.
- 10c020b: Organization members can now delete their own MCP server connections without organization admin permissions; deleting the organization's custom MCP servers still requires an admin.
- 10c020b: Parlume keeps chat tags unique across sessions, routes realtime links through Fabric, and lets "go" cut in without cancelling Fabric work.
- 10c020b: Parlume's audit row for an answered meeting request now names the participant who asked, whose access the request used, not the inviter.
- 10c020b: Parlume's Actions mode now says a member confirms each change, and the proposal page and live activity show results and dismissals in plain words.
- 10c020b: Parlume no longer says it cannot write in the meeting chat when its join notice shows up just after the confirmation window.
- 10c020b: Parlume's meeting chat now titles a lone link written a blank line below a line ending in a colon, instead of showing its raw address.
- 10c020b: Parlume answers only in front of people it confirms can read the project, and its chat says plainly what became of a tag or a request.
- 10c020b: Parlume invited back to a meeting no longer reuses the tag of the notice it posted when it last left.
- 10c020b: Parlume: in a meeting's last two minutes, a held request that comes while Fabric is busy asks its asker to type it instead of failing.
- 10c020b: The organization audit log now records the outcome of every Parlume change a member confirms, with Fabric Parlume acting for that member.
- 10c020b: Parlume's audit row for a confirmed meeting change now also names the member who invited Parlume, as the answered-request row already does.
- 10c020b: Parlume waits five minutes in the Teams lobby with an admit hint, caches shared suggestion context, and sends its lifecycle and speech-health events to Application Insights.
- 10c020b: Parlume's realtime voice no longer loses a meeting's first spoken request to an audio-buffer error, or turns later requests away as still running.
- 10c020b: Parlume's "Notes only" chat notice for an invited guest now waits until the meeting has the join notice, so it is no longer lost.
- 10c020b: Parlume understands a spoken post tag above twenty, such as "Parlume, go P thirty", and the guide's meeting chat picture shows the current posts.
- 10c020b: Members invited to a meeting Parlume joined on its own can read its transcript, and the bridge deletes its copy as soon as the meeting is saved.
- 10c020b: Parlume records when the meeting got its join notice before it posts the notes-only notice, so the recorded time is no longer late.
- 10c020b: Parlume's realtime voice now posts answers with links, keeps requests made while muted, and no longer cuts long chat answers short.
- 10c020b: Parlume now says why it leaves when an unconfirmed attendee was there first, posts the recap after its join notice, and labels proposal fields.
- 10c020b: Parlume explains a guest-caused leave while still joining, keeps tag numbers across meeting links, finalizes a left session, and tags a held recap.
- 10c020b: Parlume explains an entry leave, refuses a second bot in one meeting, names requested parts it cannot do, and hears a split wake request.
- 10c020b: Parlume no longer posts a second "waits for a member" line after a proposal, answers private messages only by asking for the chat, and links a change's result only when it was made on this site.
- 10c020b: Parlume now tells the inviter when its bot waits in a Teams lobby, and keeps each chat post to eight lines and 600 characters.
- 10c020b: Parlume now gives every item of a list you ask for in the meeting chat, with "more" for the part a post leaves out, instead of silently dropping items.
- 10c020b: Parlume looks things up with the access of the person who asked, and a meeting or part of one can be marked confidential and kept to the people in it.
- 10c020b: Parlume notes link each bullet to its transcript line, cover long meetings end to end, and survive a failed model call; join failures now tell the inviter.
- 10c020b: Parlume warns before its four-hour limit and shows its state on its video tile; its page adds a live transcript, questions and suggestion buttons.
- 10c020b: Parlume posts a join notice, stays quiet with guests, needs a member to confirm changes, can be stopped or paused, and deletes transcripts after 90 days.
- 10c020b: A Parlume proposal to create a bug now reads "Create bug" instead of "Create feature".
- 10c020b: The audit log now records each meeting request Parlume answers, and shows under Fabric Parlume the email of the person it acted for.
- 10c020b: In a meeting's last two minutes, Parlume's realtime voice answers requests still waiting, and their Fabric results, in the chat instead of aloud.
- 10c020b: Parlume's realtime voice can post code names like "React.memo/useMemo" and reads the fixed line for an unknown post tag.
- 10c020b: Parlume's realtime voice now reads "go P#" posts reliably, repeats a Fabric answer a read cut off, and titles lone links in the meeting chat.
- 10c020b: Parlume stops only on a stop phrase, queues new requests behind the current answer, and never speaks longer than 45 seconds at a time.
- 10c020b: Parlume now records an answer stopped from the chat or the Parlume page as stopped, even when its worker finished first.
- 10c020b: Parlume keeps the meeting of a Teams web short link, so meetings invited from the web client no longer continue one another's chat tags.
- 10c020b: Parlume keeps prepared answers playable all meeting, says when they end, reads posts word for word, and announces itself once it can hear.
- 10c020b: A meeting's confidential marks sit where they were set in its transcript, the transcript page keeps one line per line, and the refusal to download a confidential transcript no longer points to notes the reader cannot see.
- 10c020b: The Context tab no longer shows a preview of a Parlume meeting transcript to project members who may not read that transcript.
- 10c020b: Project settings now always show a Project Management tab, and feature stages and work item types have moved there from Navigation; existing settings are preserved.
- 10c020b: Proposal Inbox duplicate flags now follow the roadmap's rule and survive a slow check, and Reject all changes works on the first click.
- 10c020b: A line-by-line review now applies nothing until a change is accepted, and keeps a table in a moved list item one change, inside its item.
- 10c020b: Proposal Inbox summaries and counts now match what apply writes, held-back items are named on every path, and the Rejected list shows its count.
- 10c020b: A line-by-line review now marks a list line moved to another level as one change, and Apply Selected names the real reason an Enrich item blocks it.
- 10c020b: Proposal inbox updates change a sentence inside a paragraph in place, summarize the real change, and report a failed restore of a deleted ticket clearly.
- 10c020b: Proposal Inbox items show accurate approve labels, restored and checking states, and keep keyboard focus after an item decision.
- 10c020b: Proposal Inbox checks every pending item for duplicates, merges duplicate items, and reviews updates line by line on the ticket.
- 10c020b: An inbox update now writes only its own edits, in the line review and with Apply all changes, never text a model merge added or changed.
- 10c020b: Applying a line-by-line review now writes only the changes the reviewer decided; every other line of the ticket is saved exactly as it was.
- 10c020b: AI updates to existing work items now include a size-limited portion of project context when merging each change, which reduces the input sent for each merge on projects with long context documents.
- 10c020b: Remove unused streaming code paths from the shared agent server; agent behavior is unchanged.
- 10c020b: A project's report card keeps Generate busy from the press until the list shows the new run, so a second press cannot start a second run.
- 10c020b: A project's report card leaves "Running now" when its run ends, and its Generate button keeps keyboard focus while the run starts.
- 10c020b: Enter now chooses an option in a select that asks for confirmation, and focus returns to the control after newsletter and report dialogs close.
- 10c020b: A report's "Couldn't delete" toast closes when a later attempt for that report starts, so a retry that deletes it no longer leaves the failure beside "Report deleted".
- 10c020b: Report deletes ask you to sign in when your session has expired, and the story editor no longer loses typing after an AI run ends without a review.
- 10c020b: Recent time notes show five distinct, distinguishable notes, reports open after a workspace switch, and two misleading time prompts are fixed.
- 10c020b: Report lists gain View and history links, duplicate warnings compare every report, and recent time notes are easier to tell apart.
- 10c020b: OpenTelemetry HTTP and undici instrumentation spans no longer record query-string values or URL credentials from outgoing `fetch` requests, or signed-URL credentials such as `sig` from incoming requests, and the AI chat runtime's GraphQL scalars library now uses a release without the PhoneNumber regular-expression denial-of-service flaw.
- 10c020b: Store acceptance criteria once for older stories that held them twice, list "Changes rejected." after its proposal, and clear unsaved state after Approve.
- 10c020b: Project access checks now apply consistently to every project action.
- 10c020b: Teams monitor reconnect reports when the connected Microsoft account lacks permission to read a channel or chat.
- 10c020b: The background worker releases dropped Redis connections before opening replacements, preventing them from accumulating and exhausting the server’s connection limit.
- 10c020b: Transcript uploads now show a check mark and confirmation once the files have been read, with a Close button to dismiss the upload dialog.
- 10c020b: Report Rename focuses the name from any tab, typed text survives an assistant send, stored criteria show once, and pickers rank by last edit.

## 1.16.47

### Patch Changes

- 1b48cc5: The Advisor can create a feature or bug from the start of a project chat without searching for the tool first.
- 1b48cc5: A stopped reply on the shared agent runtime now ends as cancelled on every chat, and Direct chat stops starting new turns once its rollout flag is off.
- 1b48cc5: The Agent Builder Sidekick on the agent runtime now refuses the same callers its own route refuses, and library document chat on the runtime uses the workspace's search settings.
- 1b48cc5: Uploaded chat documents that take longer than 30 seconds to extract no longer fail with an activity heartbeat timeout.
- 1b48cc5: Custom Webhook integration calls in chat now refuse private and disallowed destinations and redirects, and send the saved secret only to the saved webhook's origin.
- 1b48cc5: Workflow integration connection tests validate Zendesk tenant names and apply HTTPS, address, and redirect checks to affected provider requests. Entered MCP connection tests use the same destination rules as the runtime MCP client.
- 1b48cc5: Projects can now use Initiatives, a new work item type for larger goals that project admins turn on in Project Settings; Initiatives can be created and listed from the roadmap, the API, the SDK, the CLI, MCP tools and AI chat, and hidden or deleted from the roadmap.
- 1b48cc5: MCP connections now accept command arguments only for servers that need them and validate their format, and the Filesystem server is no longer offered.
- 1b48cc5: The MCP STDIO wrapper now starts only the pinned servers in the Fabric catalog, checks each server's command arguments and credential names itself, and gives each server process a fixed set of environment variables. Connections to retired STDIO servers no longer start and show a message asking to remove them.
- 1b48cc5: The MCP STDIO wrapper now requires `MCP_WRAPPER_API_KEY` in production and answers its MCP and statistics routes with 503 until the key is set. Self-hosted Helm and Aspire deployments must set the same key on the wrapper, the web app and the Temporal worker before upgrading.
- 1b48cc5: Parlume's meeting-chat links now show their page title when the title and the address are on separate lines, and the last link of a shortened answer opens its page instead of an address broken by the trailing "…".
- 1b48cc5: Parlume's meeting-chat posts now keep their line breaks and make every address a clickable link, Parlume can post a link to the project's Coding Instructions and the repository they sync from, and it answers in the chat when a `say`, `go` or `more` names a post it no longer has. Parlume spend is now shown only to the people who can invite Parlume, and a meeting's agent no longer lists the inviter's own AI chats or connected servers.
- 1b48cc5: Parlume can now link a project's Overview, Daily Brief, Meeting Digest, Release Notes and Testing tabs in the meeting chat, as it already did for Documents, Decisions, Context, Roadmap and Coding Instructions, instead of answering that the link is unavailable.
- 1b48cc5: Parlume now hears a request someone asks over another speaker, links the Coding Instructions page and other project items in typed and realtime answers, shows Markdown links as links, keeps suggestions and the recap in their earlier chat form, and no longer gives a meeting the inviter's own chats, agents, connections, or workflows and pages from other projects, while project readers' usage views leave out Parlume spend.
- 1b48cc5: Parlume's meeting-chat posts are easier to read in Teams: each opens with a short lead line, keeps its lines, paragraphs and lists, shows links by their titles instead of long addresses, never shows Markdown symbols, and a long answer is shortened with a pointer to the rest. When a post is read aloud, either voice reads link titles and list items as sentences and never spells out an address or a formatting mark. Meeting answers no longer recall saved memories, and they use external MCP servers, integrations and workspaces only for a project agent whose new **Use external tools in meetings** setting is on; the Fabric Agent never uses them in a meeting. New Parlume sessions and newly linked series send suggestions and the recap to the team's Parlume page by default, and a linked meeting series can be marked **Confidential** to keep its transcripts out of later answers, recaps, agendas, daily briefs, publishing drafts and the project summary.
- 1b48cc5: A failed proposal in the Proposal Inbox now offers Approve and Move to Rejected on each of its remaining items, as a pending proposal does.
- 1b48cc5: The Proposal Inbox now lets reviewers search proposals by summary, item title or ticket ID, approve or move a single item to Rejected while the rest stay pending, and open merge targets and created tickets in a new tab. Update items show a summary of each proposed change, can be applied in full or reviewed line by line, and record the outcome in the ticket's Decision Log. Duplicate checks now also cover items waiting in the inbox, both when creating a work item and when reviewing a proposal, and an update that targets a ticket outside the project is refused with a message that names the item.
- 1b48cc5: The Proposal Inbox now refuses an approval made from an outdated view of a proposal, keeps per-item approve and reject available on proposals whose apply failed, flags roadmap tickets that duplicate a new item using the same check as the create dialog, and counts acceptance criteria correctly in change summaries.
- 1b48cc5: In the Proposal Inbox's line-by-line review, a field now shows "Rejected" once every line in it is rejected, and restoring the field brings its lines back.
- 1b48cc5: Going back to a report after deleting it now shows that the report no longer exists, instead of showing the deleted report as if it were still there.
- 1b48cc5: Project report cards and pages now have a View action that opens the latest successful report, report names that open Execution History, a Back to Project Reports link, a Rename action, a warning before creating a report with the same title or prompt as an existing one, and clearer deletion feedback; the release-notes newsletter settings now show automatic screenshots under Images in highlights with what they need, and the review dialog links to them while images are added by hand.
- 1b48cc5: Deleting a report from its own page now returns to the project's reports, the older report list uses the same deletion feedback, a one-click report no longer warns twice about a likely duplicate, report downloads check a report's project for reports bound to it directly, and the newsletter's automatic-screenshot setup link is shown only to people who can edit settings and only where environments can be added.
- 1b48cc5: Organization API keys used with the runtime model, agent and tenant resolution endpoints are now accepted only while their creator is a member of the organization and holds the permission behind the key's scope, as on the rest of the API.
- 1b48cc5: Rejecting an Editing Assistant proposal in the story editor no longer saves the story when nothing was changed.
- 1b48cc5: When the story editor's AI assistant stops or fails before its draft is ready for review, the editor now puts the specification back as it was instead of leaving the partial draft highlighted.
- 1b48cc5: Images and file attachments in a story are now downloaded with outbound address checks and a size limit, and images must have an image content type, when the story is synced to a project-management tool.
- 1b48cc5: Choosing a recent note in the timer now fills the note field, which is saved when you leave it, instead of saving straight away, and the feature list for a new Weave plan shows the most recently edited work items first.
- 1b48cc5: Logging time now keeps the note field visible and offers up to five of your recent notes on the chosen project to reuse, on My time, on a work item and in the timer, and work item pickers list the most recently edited items first.
- 1b48cc5: Check my activity now suggests time for Teams meetings in your own Microsoft 365 calendar and credits auto-joined meeting agent sessions to members who accepted them.
- 1b48cc5: Workflow steps that call external services now apply outbound address checks to the destination, and provider steps require an https address.

## 1.16.46

### Patch Changes

- e8fb586: The Fabric Agent now shows your message and upload progress as soon as you send, uploads attachments in parallel, and lists new conversations in history right away.
- e8fb586: Usage records for the AI Assistant now include the conversation, the request and the time to first streamed text or tool-call output, or reasoning when the provider streams it as message content.
- e8fb586: Saving a large code-map analysis no longer fails when the save takes longer than five seconds.
- e8fb586: Image uploads in the Fabric Agent no longer fail with "Could not upload file to S3" when the server route loads the circuit breakers without the rest of the observability package; Stripe and Resend calls made from such routes are covered by the same fix.
- e8fb586: Published SDK and integration declaration files now retain entry documentation comments.
- e8fb586: The recurring-error scan no longer reports a CPU metric gap logged as `FailedGetResourceMetric` or `FailedGetContainerResourceMetric` when a revision teardown or a brief CPU metrics API outage across several apps explains it, as it already did for `FailedComputeMetricsReplicas`.
- e8fb586: Preserve backslashes in link destinations and titles when saving editor content as Markdown.
- e8fb586: Harden diagram parsing and model endpoint normalization against slow inputs.
- e8fb586: Updates the Hono web framework to 4.13.18, which fixes upstream security issues in mounted-path routing, wildcard middleware matching, form validation, request body size limits, CSS escaping and CSRF checks.
- e8fb586: Harden repository content parsing and resource normalization against excessive processing time on malicious input.
- e8fb586: Connections to the retired Postgres, Obsidian, Upstash and Google Maps MCP servers that cannot start are now refused with a prompt to remove them, instead of failing on every call, and an MCP server that stops unexpectedly now reports its exit code or signal.
- e8fb586: "Sync now" for linked meetings now reports how the run ended: how many new transcripts it stored, or why it failed.
- e8fb586: A linked meeting's transcript list is now ordered by meeting date, newest first, so meetings recovered by a sync no longer sit above newer ones.
- e8fb586: Microsoft Teams, Graph, and identity requests now time out after 30 seconds, with a 60-second deadline for OneDrive file downloads, instead of hanging until the server limit.
- e8fb586: Upgrades Next.js to 16.4.5, which fixes several moderate security advisories in caching, image optimization and Edge runtime cookie handling.
- e8fb586: When the embedding provider rejects a key, the orchestrator no longer reports the execution as stored in semantic memory. The worker log now names whose key was rejected (a user's, an organization's or the platform AI Gateway key) instead of repeating the provider's advice to set the platform key.
- e8fb586: Images you attach in the Fabric Agent stay visible while your message is sent, instead of disappearing until the thumbnails load.
- e8fb586: A recurring-error proposal waiting in the review inbox now shows "Below threshold" with the latest sighting of its own or related errors once a complete log scan no longer finds the error at the threshold, and the marker clears when the error recurs.
- e8fb586: After a bug tracked by the recurring-error scan is no longer open, the scan waits seven days from the first scan that sees this before proposing that error again. It no longer files a new proposal for an error whose bug was declined, though it still adds the error to a matching open bug or pending proposal, and it keeps the record of the open bugs it ruled out when a pending proposal's evidence is refreshed.
- e8fb586: The recurring-error scan no longer reports autoscaler warnings about missing CPU samples when a container on the same revision started within two minutes before or after the warning, or the revision's autoscaler started within the two minutes before it.
- e8fb586: Use cryptographic randomness in the storage keys for uploaded and generated chat media, AI chat documents, document and story media, and temporary uploads.
- e8fb586: Filter the roadmap by the PM status shown in the PM sync column: pick one status under More filters to see only work items at that stage, and clear it to return to your other roadmap filters.
- e8fb586: The recurring-error scan can now join related errors found in the same scan into one proposal even when the project had no open bug or pending proposal when the scan started.

## 1.16.45

### Patch Changes

- c283fae: Text on the brand-orange highlight — the active item in the settings menu, selected chips and tabs — is now dark enough to read, and success, warning and error captions are no longer faded. Deferred work items keep their strike-through without being dimmed, and the test-case tab counters read clearly on the active tab.
- c283fae: Coloured status text — green, amber, red, blue and the other badge and label colours — is now dark enough to read in the light theme and light enough in the dark theme, so every status label clears the WCAG AA contrast minimum in both.
- c283fae: Advisor now keeps a snapshot of each successful read result from a chat answer for two days, so a later change can reuse it in the next message instead of running the tool again.
- c283fae: Advisor can now read a tool result saved from an earlier message of the same chat instead of running the tool again.
- c283fae: Advisor chat turns now keep ordinary tool results of up to 32,000 characters in full before summarization, up from 12,000, so answers using mid-sized results are faster and can quote exact content.
- c283fae: Agent services now shut down cleanly when they stop or scale down, finishing in-flight requests instead of being force-stopped.
- c283fae: AI usage limits no longer miss usage that the web app records just after sending a response, so spending and token limits count those AI calls toward their totals.
- c283fae: API key delete and revoke buttons are now named for screen readers and confirm in the app's own dialog instead of the browser prompt.
- c283fae: The app request timing log also records CPU time and the longest event-loop stall, to tell slow queries from a busy process.
- c283fae: Update the Aspire AppHost to 13.6.5, which fixes a high-severity security advisory in Aspire.Hosting and Aspire.Hosting.AppHost.
- c283fae: Project name checks, approval templates, Kanban pushes, and document uploads now only act in an organization you have access to.
- c283fae: Image generation now works for organizations whose default AI provider is not Vercel AI Gateway but which have a Vercel AI Gateway connection, the Advisor no longer asks for delete approval before generating an image, and approval cards show the risk level the Advisor actually assigned.
- c283fae: Advisor chat answers can now read back exact pages of a large tool result from the same answer instead of working from a summary of it.
- c283fae: Measure and Suggest settings on RAG Settings now show their progress, run one at a time per project, and Suggest settings becomes available after a measure has finished.
- c283fae: Projects can now split their Coding Instructions into named sets, each a folder (`instructions/<name>/`) of the one instructions source that applies to the code repositories chosen for it. Sets are managed from the Coding Instructions tab, the API, the SDK (`projects.listInstructionSets`, `createInstructionSet`, `updateInstructionSet`, `deleteInstructionSet`) and MCP. `fabric instructions init` picks the set for the current checkout, or the one named with `--set`, and installs a separate plugin per set. Projects without sets keep working as before.
- c283fae: App pages log where a slow or first request spent its time, from the proxy receiving it to the response finishing.
- c283fae: Cold pages no longer wait for the App Insights client: the root layout starts log forwarding after the response is sent.
- c283fae: A report's send history dialog no longer returns to the first page on its own shortly after it opens, undoing a page you had just picked.
- c283fae: Direct Gemini image generation now defaults to Nano Banana 2.1 instead of a retired model.
- c283fae: Document generation and regeneration can now search the web for external evidence when you turn on Allow web research for that run; it is off by default.
- c283fae: Document generation gains the server side of optional web research: an internal endpoint that searches the web and reads public pages only for a generation the user explicitly allowed, checks project access, and refuses queries or links that name the organization, project or client. Nothing calls it yet; the generation option arrives in a later release.
- c283fae: Plain PDF and Word exports of a document now show Markdown quotes as indented quotes instead of a paragraph starting with ">".
- c283fae: The Engineering Metrics template description names the repository records it needs, so the data gathering step reads merged pull requests for lead time.
- c283fae: Update fast-xml-parser to 5.12.0 for its UTF-8 input and metadata-offset fixes.
- c283fae: Image generation can now edit an attached image with GPT Image models, and refuses edit requests on image providers that cannot edit.
- c283fae: Microsoft Graph reads now retry a 500 server error, so one failed calendar page no longer fails a whole meeting sync.
- c283fae: A high-contrast theme can be turned on from the sidebar, the user menu, or the new Account → Appearance settings page. It works with both light and dark mode, applies immediately, and is saved to your account so it follows you to every device. Secondary text across the app — captions, labels, helper text — is now dark enough to read in the ordinary light and dark themes too, and links in the document editor show in the link colour again.
- c283fae: Updated the agent and MCP wrapper HTTP servers to `@hono/node-server` 2.1.6, which rejects a raw backslash in the request path with `400 Bad Request` instead of treating it as a path separator (GHSA-jpvv-r467-5p4w).
- c283fae: The image and decision model pickers now group choices by the connection that runs them and show the selected connection before saving.
- c283fae: The organization template picker offers only projects that can be the template and marks those with nothing published yet.
- c283fae: The organization template picker lists projects with published coding instructions first, then sorts names ignoring case.
- c283fae: Coding instructions CLI: outside a git checkout with no usable lock, a command without `--project` says to pass one instead of asking you to sign in.
- c283fae: New server processes load less code before their first page: password dictionaries, email templates, the Stripe and S3 SDKs and the OpenTelemetry SDK now load on first use.
- c283fae: Living Memory decisions now link their work item, say when a file was only partly read, and a scan covers never-read files and notifies reviewers.
- c283fae: Remove one Living Memory folder, see new lessons in the digest, and show session-start notes to developers as hook messages.
- c283fae: Opening the Fabric AI page no longer saves your chat and reasoning modes: they are saved only when you change them.
- c283fae: Add My time: log, edit and review your own time per project by day or week, from the new Time page or a work item.
- c283fae: The Fabric MCP App cards' **Open in Fabric Desktop** buttons now open a new Fabric Agents chat with the task filled in, **Delegate to Remote Server** asks your assistant to hand the task to a Remote Fabric Agents Server, and a card button whose request fails now says why instead of doing nothing.
- c283fae: Informational startup messages from MCP servers are no longer reported as errors in monitoring.
- c283fae: Project admins can now add meetings from the Meeting Digest and the Context tab in three ways: link a meeting from their calendar, upload a transcript file, or configure the Teams and Slack meeting series. Uploads show their progress in the Meeting Digest, and linked meetings are listed on the Context tab while they wait for their first transcript.
- c283fae: The meeting sync warning no longer counts stopped meetings, so it stops reporting "2 of 1 meetings are not syncing".
- c283fae: Teams channel meeting sync reads a transcript from the meeting recording when Microsoft lists the transcript but refuses to return it.
- c283fae: Teams meeting sync stores new transcripts again when Microsoft refuses one transcript's structured content.
- c283fae: GPT Image 2.6 Sunburst and Flare, Nano Banana 2.1, and Nano Banana 2 Lite are available for image generation, Nano Banana 2.1 is now the default image model on Vercel AI Gateway, and Nano Banana 2 now uses Google’s stable model.
- c283fae: Release notes can now capture screenshots of the product automatically from a chosen sample-data environment, with review or sent directly.
- c283fae: Newsletter screenshots wait for an in-app navigation to finish before reading the page, and a click blocked by a dialog fails fast and says what covers it.
- c283fae: Automatic release-notes screenshots no longer save the wrong screen or a cookie banner: an unreachable screen now leaves an empty slot with a reason.
- c283fae: Release-notes screenshots now stay out of admin screens, never double up on a rerun, and approval waits for screenshots still being captured.
- c283fae: Automatic release-notes screenshots no longer fail at the masking step before every capture.
- c283fae: Release-notes screenshots no longer stall behind an open menu or a cookie banner: overlays are hidden on every page read and a blocked click is retried after Escape.
- c283fae: Newsletter screenshots wait for a screen to finish loading before reading it, and hide floating chat buttons from the picture.
- c283fae: Download in the newsletter review image dialog now saves the image instead of opening it in a new tab.
- c283fae: Newsletter send history now shows which repositories failed, and why, when a send is skipped because the release scan was incomplete.
- c283fae: Removing one published newsletter image now says "Remove published image" and "Remove image" instead of the plural.
- c283fae: Newsletter screenshots stay readable in the email, the image dialog shows each field once, and the first keyboard move of a highlight works.
- c283fae: Pressing Escape while reordering highlights in the newsletter review now cancels only the reorder instead of closing the review.
- c283fae: Fix newsletter review images: wide but light images upload, the awaiting-review list refreshes by itself, and "Add image" is a small button.
- c283fae: Release-notes review images must now really be PNG or JPEG files, and a rejected or expired draft's images are removed from storage.
- c283fae: Release-notes reviewers can attach up to two images to each highlight of a held newsletter and reorder its highlights before approving.
- c283fae: Newsletter review: the first arrow key moves a highlight, and the send and image-removal dialogs say exactly what will happen.
- c283fae: Newsletter screenshots: captures read the pull requests a release names, skip settings views opened in place, log why they stop, and leave no stray images in storage.
- c283fae: Newsletter reviewers can place images above the text, include all images at once and take down a sent newsletter's images.
- c283fae: Fabric's services, agents and CI now run on Node.js 24, ahead of Node.js 22 reaching end of life.
- c283fae: Projects can now import meeting transcripts from OneDrive folders: connect a folder from the Meeting Digest, the Context tab or Settings → Knowledge, and the .txt, .vtt and .docx transcripts already in it, and those added later, are imported with their progress shown. Each meeting is dated from its file, meetings whose date is not known are listed under Unknown date, and any meeting's title and date can be corrected.
- c283fae: Organizations can generate images with image models selected through their direct OpenAI connection, and that choice applies to every image request in the organization.
- c283fae: Direct OpenAI one-off requests using GPT-5.6 and later avoid prompt-cache writes when the caller has not selected caching.
- c283fae: Organizations can name a coding instructions template project; other projects can add its published files from the Coding Instructions tab.
- c283fae: Plain PDF exports keep bold text inside quotes, such as the label of a research notice, instead of drawing it in the regular font.
- c283fae: Project admins can now change the roles of project members other than owners and remove them from a project's Members settings, and they no longer see a notice that only owners can invite. Only a project owner can remove another owner.
- c283fae: Project documents stay searchable when updating their search index fails, for example during an AI provider outage, instead of dropping out of search until the next successful update.
- c283fae: The project "More" tabs menu now fits the window and scrolls, so its last tabs can be reached on short screens.
- c283fae: Project knowledge search now shows the passages it matched in each source in the order they appear in that source instead of by relevance, so a meeting transcript's later decisions follow the earlier discussion they respond to.
- c283fae: Story and bug drafts now use the most relevant passages from project documents instead of whole documents.
- c283fae: The recurring-error scan no longer proposes bugs for Container Apps deployment updates canceled during a rollout when the same app reports a successful update within two minutes.
- c283fae: Release notes now read far enough back through busy repositories to cover the whole send window, a disabled newsletter no longer enrolls project members when someone sends it manually, the Send now dialog shows how many people will be emailed, a code index you cancel now shows as cancelled instead of failed, and a project log source that cannot be used now says exactly why, with the deployment's shared telemetry workspace refused when it is saved.
- c283fae: Release notes no longer stop sending for a project whose repository publishes many releases: package releases no longer crowd production releases out of the scan, and a backlog larger than one issue holds now sends its newest releases instead of being skipped as an incomplete scan every week.
- c283fae: Removes the temporary staging render CPU profile.
- c283fae: Removes the temporary staging startup CPU profiler now that its first-request profiles are captured.
- c283fae: The recurring-error scan no longer proposes a bug when a Container Apps replica waits for infrastructure and the platform schedules that replica in the same moment, and a replica that stays unscheduled is still reported even when another replica of the same revision is scheduled.
- c283fae: The recurring-error scan no longer proposes a bug when a Container Apps replica waits for infrastructure on a revision that a newer deploy removes within two minutes.
- c283fae: A GitHub token refresh no longer marks a repository the token cannot read as active again.
- c283fae: Reports read a busy repository's whole commit history for the period and keep each commit small, so they are no longer marked partial for dropped commits.
- c283fae: Engineering Metrics reports can be told where deployments are recorded, and count revert and hotfix pull requests themselves for the change failure rate proxy.
- c283fae: Engineering Metrics states that named deployment records set deployment frequency, and that the release proxy applies only when no records are named.
- c283fae: Engineering Metrics reports deployment frequency from the deployment records a person names, instead of falling back to the release count.
- c283fae: Engineering Metrics reports compute pull request lead time from every merged pull request read, instead of leaving the median to the model.
- c283fae: Reports keep each pull request and issue they read small, so a busy repository's three months of merged pull requests no longer get dropped and marked partial.
- c283fae: Reports read searches past GitHub's 1,000-result limit, the standard template seed leaves person-made templates alone, and report callouts lose their stray quotation marks.
- c283fae: The report gathering step is no longer told that a full search is too large, a line that led it to skip the pull request search.
- c283fae: A repository whose CI-results sync fails now shows one compact warning line with the provider's full answer behind it, the duplicate Choose credential button is gone from the card, and row menu icons are easier to see.
- c283fae: Connected repositories now use their own default branch as the provider reports it, so a repository on `master` is no longer treated as `main`, and the Coding Instructions and Living Memory sync dialogs suggest the repository's real branches.
- c283fae: Archiving and restoring notifications works again, and platform administrators see the weekly incident digest in the notification bell.
- c283fae: A connection to the retired Fetch, Time or SQLite MCP server is no longer started: their packages are not published on npm, so every start failed. Using one now says plainly that the server can no longer run and should be removed in MCP Settings.
- c283fae: A connection to the retired Raycast, Notion, Vercel, Turso, Asana or Browserbase MCP server is no longer started: their packages are not published on npm, or need more credentials than a connection can hold, so every start failed. Using one now says plainly that the server can no longer run and should be removed in MCP Settings.
- c283fae: Remove the server process warm-up; it raised memory by about 200 MB per process and did not shorten the first page load.
- c283fae: The "Revise this section" button on a Proposal's section headings now sits inside the heading, and its instruction box is as wide as the heading instead of overhanging it.
- c283fae: Deployments now fail when a database access policy cannot be applied, and the self-hosted production Helm profile runs the background worker with its dedicated database role.
- c283fae: The recurring-error scan sets aside cancelled app-setting updates during a rollout, not only cancelled deployment updates.
- c283fae: A project created from a repository now connects a separate coding instructions or Living Memory repository on that repository's own default branch, instead of the product repository's branch, so the coding instructions sync is set up as chosen.
- c283fae: When Slack refuses a user's connection, Fabric now records one warning that names the Slack error and asks that user to reconnect Slack, instead of logging a worker error for every linked channel on each request.
- c283fae: Success states, added diff lines and passed results show in green again, traceability results read as words, and the Proposed chip fits its column.
- c283fae: Cancelling a workflow, for example by disconnecting a repository while it is being indexed, is no longer recorded as hundreds of errors in tracing, and the recurring-error scan no longer proposes a bug for it.
- c283fae: Agent templates, chat artifacts and notifications no longer show or change content that belongs to an organization you have no access to.
- c283fae: Time report CSV uses stable column names, ISO 8601 start and stop times with UTC offsets and a time zone column, and entries can be logged in a chosen time zone.
- c283fae: Time suggestions Fabric created on its own no longer show in To confirm after their project changes to Fixed bid; ones you asked for still do.
- c283fae: Time and materials projects now fill "To confirm" on their own after your meetings and when you open My time; fixed bid projects stay on demand.
- c283fae: Time report CSV exports open correctly in Excel, and automatic background reads no longer count as user activity for the forgotten-timer check.
- c283fae: Time tracking keeps logged time when an account is deleted, clears a skipped entry, records CSV exports in the audit log and adds German for My time.
- c283fae: Time suggestions now count your own GitHub pull request pushes, and a new push on a time and materials project starts a suggestion run for that day.
- c283fae: My time now offers only projects you created or are a member of, and no longer logs a page-load error in the week view.
- c283fae: Add time-tracking settings (project type, start/stop times, billable default) and time reports with CSV export for projects and organizations.
- c283fae: Add time suggestions: Fabric proposes time entries from your own meetings, test runs and edits, for you to confirm or dismiss.
- c283fae: Project time reports filter by work item and date range, new entries start in your profile time zone, and overlaps across projects are flagged.
- c283fae: Add a running timer: start it from My time or a work item, pause or stop it from a widget on every page, and it saves as time entries.
- c283fae: The running timer's chip now sits in the bottom-right dock on every page, so it no longer covers page controls such as the dashboard's filters.
- c283fae: "Open the timer" and "Stop it and start one here" on the Timer running menu now keep the timer's panel open.
- c283fae: Timer reminders now arrive while the Fabric tab is in the background, instead of only once you return to it.
- c283fae: A retired MCP server that cannot start now says so without claiming its package is missing from npm.
- c283fae: Document version history now labels each version with the change that made it, at the time it was made, instead of the change that later replaced it, says what made the current version beside its number, and credits a version replaced by a regeneration to whoever wrote it rather than to whoever regenerated it.
- c283fae: Background worker errors now reach application logs with their message, status code and cause instead of an empty `{}`.

## 1.16.44

### Patch Changes

- 527efdf: A proposed diagram from Edit with instructions now stays on screen, or says the diagram changed, when the collaborative editor reconnects; diagram, stat tile and visual slot controls come back without a reload once the editor accepts input again; and rejecting a paragraph the AI added, or accepting one it deleted, removes the paragraph instead of leaving an empty line behind.
- 527efdf: Opening the sidebar while editing a document now moves the editor over instead of covering its outline and title.
- 527efdf: Saving a document after a small edit now keeps the rest of its Markdown exactly as it was written, so numbered headings, italic text and tight lists no longer show up as changed in version history.
- 527efdf: Document version history now says which writer made each version, telling a chat edit, Edit with instructions on a diagram, an applied recommendation, an update from context, a regeneration and a restore apart.
- 527efdf: Engineering Metrics counts releases for deployment frequency when the deployment records it can read cover only part of the period.
- 527efdf: A document created from an attached file that cannot be read now shows as failed, with the reason, within seconds instead of staying on "generating" for up to 40 minutes. Downloading a project context as PDF or Word now shows a "Preparing" message until the file is saved, closes the menu, and cannot start twice for the same item.
- 527efdf: Coding instructions: the CLI finds a folder's lock through a symlinked path, `init` needs only that project's sign-in, and History names a replacement only when it happened.
- 527efdf: Coding instructions: the upload dialog keeps a side margin on tablets, History rows no longer split "1 file stored" across lines, and checkbox rows meet the 24px target.
- 527efdf: Coding instructions: "Since your last visit" no longer says "Version 0, the one you last saw, is no longer kept" after a visit with nothing published.
- 527efdf: Coding instructions: History labels proposals by review state, file counts read "1 file", and the CLI points to the tab after a removal.
- 527efdf: Coding instructions: `push --rebase` closes the proposal it replaces, refuses leftover markers, and reviewers see changes against the branch.
- 527efdf: Fabric's MCP semantic search tool now says it searches a project's Context (documents, transcripts, notes and synced files), not its code.
- 527efdf: Empty Notion pages are refused with a clear message, and stuck Notion context sources with saved content can be retried.
- 527efdf: AI edits to client proposals now also refuse text that repeats an internal review finding's title word for word, and the assistant checks a project guest's replies and proposed edits more strictly for wording from the proposal's internal instructions.
- 527efdf: A client Proposal's primary brand colour now marks the step numbers of its process and timeline figures, the cover and section eyebrows, and the contents page's section numbers, lightened where needed so each still reads against its background.
- 527efdf: Proposal step diagrams now spread their steps over evenly filled rows instead of leaving a lone step on the last row, a diagram without a caption is captioned with its section's heading on the page and in PDF, Word and Markdown downloads, and cover logos that read on the dark cover are no longer framed in a white box.
- 527efdf: Members who can edit a client-ready Proposal can now revise a single section from its heading with their own instruction, and review the change with Accept or Reject before it is saved.
- 527efdf: A Proposal's Word download now looks like its PDF: a dark cover with the lead and the parties at its foot, each section opening on a new page with a dark card holding its number, title and subtitle, dark table header rows, and no running header.
- 527efdf: Coding instructions: a project admin can remove every version, the published one included, and start over; `sync` then reports NOTHING_PUBLISHED.
- 527efdf: Reports now name what closed in a period on large boards, and engineering metrics use release and pull request proxies instead of "Not available".
- 527efdf: Reports now read repository lists back to the start of the report period, and engineering metrics give a labelled value for a partly covered period.
- 527efdf: Reports now page through repository listings that return a full batch, so engineering metrics cover the whole report period.
- 527efdf: Reports with a period such as "Last 3 months" now read repository lists back to the start of that period, and the data gathering step is told the period.
- 527efdf: Reports now read repository lists such as pull requests and releases past their first page, so engineering metrics cover a three-month period.
- 527efdf: A large repository search no longer crowds every other report source down to one record, and a list read twice with fewer fields is counted once.
- 527efdf: Reports read every page of a repository search up to its match count, count a list read twice only once, and the report preview no longer pushes the form down while it loads.
- 527efdf: A project Viewer's report page now shows its settings as read-only, so typing can no longer look like an edit that goes nowhere.
- 527efdf: The Wiki Connected readiness item now counts only Notion sources, so chat and other integrations no longer hold it In progress or mark it complete.

## 1.16.43

### Patch Changes

- 64b3754: A refused proposal approval now says why, instead of "You don't have permission to do that".
- 64b3754: Stop saying "you see the published version" above a file your proposal branch changes, where the viewer shows your branch's version.
- 64b3754: Azure deployments now set the coding bridge flag in lowercase, so Temporal workers start instead of restarting at launch.
- 64b3754: Stop `fabric instructions push --rebase` saying the project was not found when the version a folder last synced is no longer kept.
- 64b3754: Stop the CLI sending people to `fabric auth login` for permissions a browser sign-in cannot grant, stop `check --verify` reporting local overrides as drift, and show a withdrawn proposal as closed rather than rejected.
- 64b3754: A sync that changes many Living Memory files now sends each person one "decisions to review" notification with the total.
- 64b3754: Open the documentation site as a product manual, with its own header, a task-first sidebar, and shorter pages for the first conversation and the first agent.
- 64b3754: Show Coding Instructions, Living Memory and repository-import audit-log entries in German instead of English.
- 64b3754: Code indexing, Atlas and security scans can clone repositories again after the move of the token out of the clone URL.
- 64b3754: Teams, Slack huddle and meeting transcript monitors with nothing linked no longer grow without limit, and stop once their project is deleted.
- 64b3754: Tighten coding-instruction reviews, rebases and Living Memory decision suggestions so each counts, closes and notifies only what it should.
- 64b3754: Show additions, removals and list bullets in the rendered proposal diff, and stop the digest calling a withdrawn proposal "rejected by a teammate".
- 64b3754: Accepting a Living Memory update now supersedes the old decision, and a repository's first sync no longer reads every file with AI unless a member asks.
- 64b3754: Decisions found in synced Living Memory files now appear as review candidates in the project's Decisions tab, marked "From Living Memory".
- 64b3754: Living Memory dialogs now say a repository path is too long instead of calling it misspelled, and the digest no longer reads "0 files changed".
- 64b3754: Answer proposals, Weave delegations and the Weave planner now receive the matching passages of project documents within a size limit instead of whole documents.
- 64b3754: Check the caller's current membership and role in the organization named by an MCP tool call, resource fetch or client-session request.
- 64b3754: Custom MCP servers now show the icon the server lists for itself: after a successful connection test, Fabric stores the server's own icon (a light-background SVG first, then a large PNG) for servers your organization added, without replacing an icon from anywhere else.
- 64b3754: Projects now have a Problem Log that records failed PM syncs, failed background jobs, undelivered notifications, server errors and access denials as they happen, counts repeats of the same problem on one entry, drafts the issues, blockers and risks raised in project meetings for an admin to confirm, edit or dismiss, lets organization and project admins mark entries resolved with every status change and review kept in the audit log, and produces incident reports for one entry or a filtered date range with an on-screen preview and CSV or PDF download.
- 64b3754: Reports: organizations without the new report suite keep their full template list, without the suite's catalog filter or publish actions.
- 64b3754: A report whose sources return no records now says so, report pages name data sources ("Fizzy") instead of internal ids, and the unused template "Default Prompt" box is gone.
- 64b3754: Reports: the Refine with AI dialog keeps the prompt editor and its Save button clear of the assistant panel.
- 64b3754: Reports: when Generate is refused, the report page names the data source that did not connect.
- 64b3754: Reports: a catalog of working templates, template publishing, save-to-template prompts, instant samples, Refine with AI and agent report edits.
- 64b3754: Reports: large boards generate faster, project Editors can edit reports, and agent-created reports use the project's connection.
- 64b3754: Reports stop repeating their header and footer, know today's date, and report dialogs keep connect links in the organization.
- 64b3754: The reports-only project page loads again, and reports answer questions that compare cards on a large board.
- 64b3754: Reports: one-click generate, seven standard templates that work with any connected tool, whole-board counts, and project prompt overrides.
- 64b3754: Reports: Generate tests required connections first, Fabric Agent can create reports, and report parameters can become template or default values.
- 64b3754: Project knowledge search and source cleanup now filter only on fields the vector database indexes, so the search that leaves out generated project documents is no longer rejected and still finds sources stored without a document link.
- 64b3754: An assistant proposal left unanswered in a shared document, for example when the browser tab reviewing it crashed, is no longer saved as if it had been accepted: the other editors pause while nobody reviews it, then reject it automatically, keeping any text typed in the document, and say so once.
- 64b3754: `fabric context push` now lists files its lock records as pushed that the server no longer holds, instead of calling them unchanged.
- 64b3754: Temporal workers use less memory at rest and during startup, which gives them more headroom before their container limit.
- 64b3754: Temporal workers now log their memory use, so a worker that dies silently leaves a record of how close it came to its limit.

## 1.16.42

### Patch Changes

- 16fb521: Open saved-agent details in a drawer, inspect execution results on demand, and search paged run history across agent versions through the UI, API, CLI and MCP.
- 16fb521: Manage saved-agent runs and recurring schedules consistently through the Portal, API, SDK, CLI and MCP, with explicit recurring-work authorization and verified cancellation acknowledgements.
- 16fb521: Provide a full-height agent editor with aligned title and assistance tabs, independently scrolling configuration and assistance, a persistent Sidekick composer and welcome, instruction previews, saved-run insights, hidden scrollbars, and confirmation before discarding unsaved configuration. Identify agents clearly in run history, with direct controls to switch between an agent’s runs and all agents.
- 16fb521: When you ask the AI Assistant to apply a value such as a fee or a start date, it now more reliably updates every section of the document that depends on it, replaces the "TBD" and "not yet defined" placeholders for that value, and leaves placeholders for values you have not given untouched.
- 16fb521: The Chunking Strategy table in project RAG settings no longer runs its column headers together, keeps its buttons visible on narrow screens and shows the size and overlap fields in full.
- 16fb521: `fabric instructions init` now ends with a short checklist of what it set up, marked done, needs action, failed or skipped, followed by numbered next steps, and exits non-zero when a step such as cloning a code repository fails.
- 16fb521: `fabric instructions init --mcp-sign-in` now signs in before it renders the Coding Instructions plugin, so the plugin's own MCP server takes its sign-in from the CLI at the next Claude Code session, and the set-up says the server still needs a `/mcp` sign-in, naming the server, whenever the plugin could not be given one.
- 16fb521: Moving AI files out of a code repository now keeps the files the repository ships with its own coding-tool plugin, such as skills referenced by its plugin manifest or generated by its build scripts, and lets you review and choose each file before anything moves.
- 16fb521: After moving AI files into an instructions repository, you can now merge the cleanup pull request from the Coding Instructions tab after a confirmation, and the tab shows whether that pull request is open, merged or closed.
- 16fb521: Moving AI files out of a code repository no longer reports a failure when the files already reached the instructions repository.
- 16fb521: Add project context inspection and deterministic recorded-answer checks in the portal, API, SDK, CLI and MCP, with current permission checks and exact content revision pins. Prevent automatic replay of effectful Databricks requests.
- 16fb521: Living Memory repository syncs and `fabric context push` now always leave out editor settings, generated build output and lock files (`.idea/`, `.vscode/`, `.vs/`, `dist/`, `coverage/`, `.next/`, `.turbo/`, `package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`).
- 16fb521: You can connect a repository from a project's Context tab; it opens the same repository connection as Settings → Repositories.
- 16fb521: Add a portable Databricks MLflow capability pilot, explicit workspace bindings and a read-only preflight for qualifying context quality infrastructure with synthetic data. Keep deployment state separate when testing across different workspaces.
- 16fb521: Improve agent authoring with reviewed configuration suggestions, portable implementation definitions, and clearer execution readiness. Add revision-consistent Workspace document access across API, SDK, CLI, and MCP, and extend recurring reports with evidence periods, restricted audiences, and durable execution admission.
- 16fb521: Add bounded project context discovery across API, SDK, CLI, and MCP, and support invoking saved agents with retained request keys and recoverable execution receipts. Correct supervisor execution identifiers and improve project report readiness, result links, and citations.
- 16fb521: Use Temporal-owned saved-agent execution identities, durable model and tool steps, and verified live execution reads so interrupted requests reconnect to existing work. Retire periodic receipt observation from the normal execution path.
- 16fb521: Links to files that cannot be indexed, such as images or archives, are skipped quietly instead of being reported as errors.
- 16fb521: A saved GitHub token now records the GitHub account it belongs to and is checked for the permissions Fabric needs before it is saved, so Plugin access recognizes the repository owner and members who already have access instead of asking them to connect GitHub.
- 16fb521: With the credential manager on, connecting GitHub now saves the connection as your own GitHub credential, and a repository connected this way uses that credential; reconnecting the same GitHub account updates it instead of adding another.
- 16fb521: Connecting GitHub now asks once for every permission Fabric uses (repositories, workflows, organization teams, Projects and your profile), so a connection made in one place works everywhere.
- 16fb521: Coding Instructions: a reviewer rejecting or a proposer canceling a proposal while someone approves it no longer fails with a database deadlock.
- 16fb521: Repository clones for code indexing, Atlas and security scans no longer put the integration token in the clone URL, and three Coding Instructions and Living Memory errors now name the right problem.
- 16fb521: Coding Instructions: rebase stale proposals, keep CLI local overrides, and edit, delete or restore files on your own proposal branch.
- 16fb521: Project settings editors can now give project members read access to a project's coding-instructions GitHub repository from the Coding Instructions tab, so members can install the instructions plugin, and can revoke the access Fabric granted.
- 16fb521: Coding Instructions: multi-approval proposal review, rendered Markdown diffs, publish notifications and a since-your-last-visit digest.
- 16fb521: Add a "Reset Living Memory" action and `fabric context reset` that delete every synced file of a project at once, plus `fabric context push --init`, several folders per push, progress and `--timeout`.
- 16fb521: When a command-line MCP server fails to install from npm, its error now names the npm error (for example a missing package) instead of only pointing at a log file.
- 16fb521: A test now checks that every activity a workflow calls, by its own name or a renamed one, is registered with the implementation the workflow expects, including activities wrapped for organization logging.
- 16fb521: Parlume can raise questions a meeting may have missed, and can keep its suggestions and recap off the meeting chat for your team only.
- 16fb521: Team-only Parlume suggestions keep working when the meeting chat is unavailable, and the Parlume page says more accurately where each one went.
- 16fb521: The personal-repository note in Coding Instructions plugin access is now one short line with a warning icon instead of a large alert box.
- 16fb521: Plugin access shows the personal-repository caveat as a warning icon next to the repository name; its details open on click.
- 16fb521: When GitHub, GitLab or Azure DevOps refuses to open the pull request that moves AI files out of a code repository, the error now says why, including a missing GitHub App permission, instead of only saying the pull request could not be opened.
- 16fb521: Reuse Workspace documents in Project Context through authorized references, with multi-document selection, source freshness, current previews and removal that preserves originals. The same operations are available through the API, SDK, CLI and MCP, with separate project and source permissions and atomic mutation auditing.
- 16fb521: Fix the web build failing on the proxy matcher, which Next.js could not read once it carried a `satisfies` annotation.
- 16fb521: Check actual completed agent results against explicit phrase expectations from Run & results, with owner-only evidence, revision verification, a downloadable report and an action to edit the current agent. Equivalent API, SDK, CLI and MCP operations reload the server-recorded answer and preserve run privacy without starting another execution or publishing shared evaluation evidence.
- 16fb521: The unused story-task agent API and its live-progress room have been removed.
- 16fb521: Background AI steps now request structured answers through the AI SDK's supported structured-output API, with unchanged results and error handling, so the worker no longer logs a deprecation warning for every structured call.
- 16fb521: New reports keep the board picked while creating them, so they no longer open asking to re-select the project.
- 16fb521: A new report no longer pre-selects a board that no longer exists, and the project Reports count reads "1 report".
- 16fb521: Project reports pre-fill from the project's connection, preview the last run, take project and organization defaults, and can be generated by the Fabric Agent.
- 16fb521: Repository sync dialogs: keyboard tree navigation, "Show only selected", .contextignore preview for Living Memory, and typed "leave out" paths.
- 16fb521: When a project's code analysis fails, the project page now says so, and anyone who can edit the project can run the analysis again from there.
- 16fb521: Rules health, the AI rules review and its suggested edits now use the same finding categories and file counts, every flagged file is either edited or listed as not changed, a commit shows its progress only on the dialog's button and its result as one linked line, and the budget meter's colour follows the rules' state.
- 16fb521: The AI rules review on the Coding Instructions tab can now turn its suggestions into file edits that you check, compare and submit as one ordinary instruction change.
- 16fb521: A GitHub token pasted when importing or connecting a repository can now be saved in the credential manager, and a token already saved for the same GitHub account is offered instead of a duplicate.
- 16fb521: Show saved agent results before the task form, improve agent creation and Sidekick recovery, and evaluate goal-oriented agents against their latest deliverable while preserving execution traces and Temporal replay compatibility.
- 16fb521: Run saved agents from their detail page, inspect live progress and readable results, request cancellation at safe checkpoints, and manage recurring tasks through durable schedules.
- 16fb521: Save project context evaluations, coordinate approved Databricks jobs through Temporal, and inspect results, comparisons, cancellation and cleanup status in the portal, API, SDK, CLI and MCP. Add administrator approval for organization connections and isolated execution resources.
- 16fb521: Select and inspect current Project Context and Workspace document excerpts with citations, revision checks and independent source permissions through the portal, API, SDK, CLI and MCP. Context exports recheck displayed revisions and do not automatically attach private content to shared tasks or agent runs.
- 16fb521: Planner knowledge-search plan steps now return matching project-document passages and apply one shared size limit across project, workspace, connector, web, and code results.
- 16fb521: Unify workflow creation and execution in one studio with saved drafts, version publishing, run history, and authorized Databricks SQL and AI connections. Keep workflow navigation clear of the app sidebar, with compact filters and canvas fitting as panels resize. Restore document Workspaces alongside generated Pages, with persistent document chat and shared document-reading tools for Fabric agents.

## 1.16.41

### Patch Changes

- a280dc2: Keep `/docs-sitemap.xml` excluded from `beforeFiles` locale rewrites and lock the excluded-path list shared between `proxy.ts` and `lib/locale-rewrite.ts` against drift.
- a280dc2: Project context searches for story drafting, feature enhancement, description refinement, meeting suggestions, planning chat, and answer recommendations now include the acceptance criteria and other task inputs used by their AI prompts.
- a280dc2: Surface specific workspace and service-secret readiness diagnostics when connecting a Fabric Agents remote server, and match loopback presets and embedded Web UI guidance to browser SameSite cookie rules.
- a280dc2: Reports can be managed from each project's Reports tab, and only platform admins can create system or public report templates.

## 1.16.40

### Patch Changes

- c6ea9c1: Searches with a very long query, such as a pasted log or document in chat, now trim the query to the embedding model's input limit instead of failing, and the keyword half of the search uses the same trimmed text.
- c6ea9c1: The data analyst agent's web app now uses the Fabric browser tab icon instead of the default Next.js one.
- c6ea9c1: Production builds deployed with a prebuilt Vercel output now keep fabric.pro's marketing pages routed to the marketing site, instead of falling back to the portal's own landing page.
- c6ea9c1: The browser tab icon is now a white Fabric mark on a dark square, so it stays visible on dark browser themes.
- c6ea9c1: New features and bugs created on the roadmap now start with auto-sync on and create their work item in your connected PM tool, like items created by the AI assistant. You can still pause auto-sync on any item.
- c6ea9c1: Features and test cases now turn on auto-sync as soon as they're linked to your PM tool, so later edits push automatically. You can still pause auto-sync on any item.
- c6ea9c1: When the vector database cannot answer whether a collection exists, for example while it restarts, the operation now fails without trying to create the collection, so a later attempt can succeed once the database is back.

## 1.16.39

### Patch Changes

- 1da0060: The keyword-vector backfill skips points whose text has no keyword terms instead of stopping on a Qdrant validation error.
- 1da0060: Enable keyword search on existing project-context Qdrant collections while preserving dense search on older servers.
- 1da0060: Background document indexing no longer repeats AI work when the embedding provider rejects its credentials, an embedding failure during re-indexing now leaves the document's previous search index in place, and failed embedding calls appear in AI usage.

## 1.16.38

### Patch Changes

- 370ccaf: Speed up simple attached-document questions in Genie, add a dedicated Agent Runtime page in Project Settings, redesign the Project Readiness checklist with direct editor actions, and align AI Agents directory icons with the sidebar navigation.
- 370ccaf: Answer recommendations now search project context using the open questions, bug re-evaluation searches with the new information you provide, and a project context search query too long for the embedding model is shortened instead of returning no context.
- 370ccaf: With the credential manager on, a GitHub or GitLab repository can run with a saved credential chosen from its menu, which replaces Reconnect and the token dialog there; the repository then uses only that credential.
- 370ccaf: Fix an infinite 307 redirect loop on `/` and unprefixed marketing pages when the web server is bound to a loopback IP such as `127.0.0.1` or `::1`.

## 1.16.37

### Patch Changes

- 1fc19d0: The Advisor no longer asks what you mean when you answer its offer with a short agreement such as "go ahead".
- 1fc19d0: A Deep Research run stopped from the chat now shows that it was stopped, and the agent builder's Sidekick no longer falls back to its older chat route after a full page load.
- 1fc19d0: The code index now shows which step is running while it indexes, and it splits each file by its kind: documents at their headings, configuration at its top-level keys, and code along its structure.
- 1fc19d0: Projects now choose how AI agents search their code — Off, live Code search, or RAG — and which repositories are included; in RAG mode every source file in any language is indexed whole with line ranges, kept current by a scheduled refresh, and agents read files and folders from the index. RAG Settings shows each content type's chunks, sizes, recall and sources in one table, where each type can be chunked with its own split method, size and overlap.
- 1fc19d0: Organizations can turn on a Credentials tab under Connections, where members save a personal access token, API key or user name and token once, keep it private or share it with the organization, and remove it later; every change is recorded in the audit log and the token is never shown again after saving.
- 1fc19d0: Document generation now searches project context the same way as the other project searches, including website pages and keyword matching where the search index supports it. The project minimum similarity setting and the knowledge search API's `minSimilarity` now filter semantic matches in hybrid search; keyword matches are kept regardless.
- 1fc19d0: Documentation pages start right under the site header: the empty band above each page is gone, and the page, the sidebar and the "On this page" list now line up.
- 1fc19d0: Links in notification emails and webhooks now open the right page in Fabric instead of a page-not-found error.
- 1fc19d0: Project context search reranks results through Vercel AI Gateway with the organization's own gateway key and skips the unavailable local reranker on Vercel without logging load errors when no key is configured.
- 1fc19d0: When no GitHub Projects board is listed, project settings now say whether the GitHub connection cannot see personal-account boards (fine-grained token or GitHub sign-in) and that a classic token with the repo and project scopes is needed.
- 1fc19d0: GitHub Projects can now be chosen as a project's project-management tool: pick a Projects board in Project Settings, and stories sync to it as typed issues (Feature or Bug) in a chosen repository — or as draft items when no repository is set — with the board's Status field mapped to Fabric statuses in both directions.
- 1fc19d0: GitHub Projects can now run with a GitHub token saved in the credential manager: choose a saved credential, or add a new one, right in the project's project-management settings; boards are listed even when the token cannot read the account's organizations.
- 1fc19d0: Syncing a single feature to GitHub Projects now runs with the project's chosen GitHub credential instead of asking for an MCP connection, and a feature's version history lists the current version first, marked Current, above the earlier versions it can be compared with or restored to.
- 1fc19d0: The conversation history list now previews a chat's last answer instead of a "SYSTEM" copy of it, for chats that ran on the agent runtime.
- 1fc19d0: Importing a project from a repository can now connect more code repositories and keep a documentation repository's folders in Living Memory, and the analysis reads the instructions and documentation repositories for what they are rather than as product code.
- 1fc19d0: A file synced into Living Memory can be removed from it without changing the repository; removed files stay visible in their folder, marked Left out, and can be restored from there.
- 1fc19d0: Files that Living Memory already keeps in a project's Context are no longer indexed a second time as code, and the code index takes them back when they leave Living Memory; the scheduled code index refresh now runs in local development too.
- 1fc19d0: Coding tools connected to Fabric's MCP server can now run a semantic search over a project's Context and code index, the same retrieval the Fabric chat answers from.
- 1fc19d0: Coding tools working through the Coding Instructions plugin can now list a project's code repositories over MCP and clone them with git into the workspace's `repos/` folder.
- 1fc19d0: Search engines can find the documentation again on fabric.pro: the app publishes its own sitemap of docs, changelog and MCP registry pages at /docs-sitemap.xml, and the old localised workspaces docs address redirects to the Libraries page.
- 1fc19d0: Voice project context now uses the passages that matched the question and respects its source limit, Weave planning shows real source names instead of "Context N", and the local reranker gives up after its timeout instead of holding a search open.
- 1fc19d0: Project context search reranks matching passages, caps the sources returned even when reranking is unavailable, and makes the number of sources configurable in project RAG settings.
- 1fc19d0: Release notes review requests now go only to people who can open the project, so the review link always works.
- 1fc19d0: Creating a project from a repository now connects it with a GitHub token pasted in Integrations, says which repositories could not be connected, and marks a repository the project only links to as "Not connected" instead of "Active".
- 1fc19d0: Importing a repository now reads it again after signing in with GitHub, and a pasted GitHub personal access token replaces an earlier GitHub sign-in instead of being ignored.
- 1fc19d0: The Stopped mark on a stopped Deep Research run now sits on its own line above the New Research button instead of touching it.

## 1.16.36

### Patch Changes

- d729258: Organization admins can invite up to 500 people at once by pasting a list of email addresses, with a result for each one.
- d729258: Keep the Data Analyst welcome and composer server-rendered while loading generation transport, event validation and rich assistant results only when a turn starts. The empty chat no longer initializes those modules during first-focus hydration, and cancelling or resetting during loading cannot start a stale request.
- d729258: Connect Parlume to Teams channel meeting threads through an authorized Microsoft connection, with exact thread binding and observed chat delivery.
- d729258: Accepting an AI edit that changes or removes a link or image now saves the intended destination instead of a corrupted URL.
- d729258: The documentation sidebar now starts directly under the site header instead of leaving an empty band below the logo.
- d729258: Links in table cells of stories pushed to Fizzy now keep only web, email and in-page destinations, and the other formatting tags in those cells are sent without attributes.
- d729258: Flowchart node labels are now broken into lines when their measured font width would come too close to the sides of their box on a document page, when a document is downloaded, and in a client proposal's PDF and Word file, while labels that fit stay on one line regardless of character count, and layouts whose labels fit their boxes are preferred over layouts whose labels spill.
- d729258: Bitbucket no longer appears in the Integrations list for new connections.
- d729258: The marketing home page now names itself as its canonical URL, the MCP registry page loads at /mcp-registry instead of returning a 404, and the sitemap lists the home, changelog, MCP registry and legal pages at the addresses they are served from, so search engines can index them.
- d729258: fabric.pro can now serve its marketing pages from the separate marketing site while the app keeps every other path, switched per environment and off by default.
- d729258: Subscribers keep their place in the newsletter list after being excluded or included, so a row no longer jumps to another page.
- d729258: Project admins can send release notes to their entire organization, with per-person exclusions, and anyone who unsubscribed stays unsubscribed.
- d729258: PDF downloads of documents and Glossy editions keep ordinary words whole in tables, with columns sized to the words they hold instead of splitting them across lines; a table row taller than a page continues on the next page instead of being cut off, long headings and image or diagram placeholders wrap inside the page, and underscores inside identifiers such as `snake_case` stay in the text.
- d729258: Project admins can now add people from their organization to a project by picking them from a searchable list.
- d729258: Generated Proposals now caption every figure, wrap figure text at word boundaries and leave out a description too long to fit instead of cutting it mid-phrase, size an architecture figure's layer names to fit, keep timelines to real dates, capitalize diagram labels and leave out lopsided comparison tables, and the PDF no longer leaves a section's last few lines alone on a nearly empty page. In the PDF and Word file, a diagram's node label is broken into lines when its width would overflow its box, Cyrillic and Greek capitals included, and the PDF draws diagram text set at medium weight, such as node labels and chart axis titles, in the same Inter Medium as the page. On a client proposal's page and in its PDF and Word file, a diagram that is one plain chain of seven or more steps is drawn as a grid of numbered steps, four to a row, instead of a column too tall to read. In the PDF a figure taller than a page allows is shrunk to fit one page with its caption, and a figure on a section's opening page is shrunk to the room left there only while its labels stay readable, otherwise moving whole to the next page, with a warning in the download menu only when a figure's text is too small to read even on a page of its own.
- d729258: A file attached in a client proposal's chat now reaches the model only in the turn it was attached, a proposal's failed model or tool call no longer writes the provider's error text or the proposal's prompt to server logs, the document assistant's live thread updates and restored sidebar require access to the document's project, a trigger whose Slack reply could not be posted is recorded as failed, a Slack or Teams mention whose reply could not be posted no longer leaves that undelivered reply in the thread's history, and the assistant's repository tools name the project's current repository after it changes on an open page.
- d729258: Keep verified Teams channel chat delivery separate from project changes when writing meeting notes and recaps.
- d729258: Speed up Markdown reference-link definition scanning and block parsing during streaming and completed document diffs.
- d729258: Registered agent chats now use the organization authorized by their page when rendering the initial chat and selecting its transport, so a delayed organization context does not replace the prefetched welcome with a loading spinner.
- d729258: Add direct task and feature delegation to Fabric Remote Agent Servers and Fabric Desktop with subscription-first AI connection controls, add a Remote & Subscription Agent Bridges section to the AI Providers settings page, and update AI Provider cards to a uniform Databricks Marketplace layout.
- d729258: Switching between the Sidekick and Guide or Preview tabs in the Agent Builder no longer restarts the Sidekick, so its conversation is kept and no new AI request is sent.
- d729258: Show the model that actually answered in Library, Atlas, Sidekick, Weave refinement, Data Analyst, and Research, including saved answers and model fallbacks.
- d729258: The server can now read a meeting transcript from an uploaded file, in preparation for uploading transcripts from project settings.
- d729258: Projects can now add meeting transcripts as .txt, .vtt or .docx files, and get the same summaries, decisions and action items as Teams meetings.
- d729258: Vercel no longer builds deployments from Git pushes; the staging web app is built and deployed by the deployment pipeline for each merged change, so contributors no longer need a Vercel account for their changes to deploy.

## 1.16.35

### Patch Changes

- 6f670d4: Agent chats stop request-bound work when the browser disconnects and keep cleanup running until partial replies are saved.
- 6f670d4: Stop the recurring-error scan filing autoscaler metric gaps that a revision rollout, a replica start or a brief metrics outage explains.
- 6f670d4: Stop request-bound agent replies when their response closes, preserving interrupted Atlas answers while durable conversations continue after a viewer disconnects. Load registered agent chat data directly through its authorized server procedures instead of making two HTTP calls back to the application before rendering.
- 6f670d4: Flowchart node labels of 40 characters or more are now broken into lines on a document page and when a document is downloaded, and in a client proposal's PDF wherever that prints larger than the label on one line, so most labels of 40 to 59 characters with dashes or narrow letters no longer run past their box.
- 6f670d4: A document generation that fails part-way now falls back to a fresh generation or fails, instead of saving the partial text as a complete document.
- 6f670d4: Log which Temporal activity failed and why once it runs out of retries, instead of only a generic failure message.
- 6f670d4: Show every member's role on the organization Members page instead of a blank field when the viewer cannot assign that role.
- 6f670d4: Let project and organization admins connect and configure PM tools, which until now only owners could do.
- 6f670d4: The last card of a process or timeline figure, and the last box of a layers figure without a cross-cutting column, now print their outline in full instead of losing their right edge at the page column.
- 6f670d4: Wait for the organization context before loading a registered agent's Try workspace, avoiding a transient access error during navigation.
- 6f670d4: Setting a first password now signs you out cleanly and asks you to sign in with it, instead of trapping you in a redirect loop on a blank page.

## 1.16.34

### Patch Changes

- da69d10: Keep the AI Assistant's tool and reasoning trace and the document visible throughout a reply, and keep the assistant's context intact after stopping a reply, instead of resetting them at every step.
- da69d10: Stop showing an "AI request failed" error when you press Stop on an AI Assistant reply.
- da69d10: Show the AI Assistant's reply word by word as it is written in the document editor, on the feature page and in the publishing topic assistant, instead of all at once when it finishes.
- da69d10: Reduce redundant re-rendering in the backlog chat and the prompt Enhance page while the AI Assistant is working, so both stay responsive during a reply.
- da69d10: Keep agent chat and try workspaces clear of navigation so their breadcrumbs, responses, charts and message controls remain visible when the sidebar changes size.
- da69d10: Give fullscreen charts the dialog's remaining height and scale pie radii to fit short or narrow viewports. Keep chat engine controls named when their text labels are hidden on mobile.
- da69d10: Browser automation tools on the MCP endpoint now require the matching API key scope and the key creator's current organization permission, list and run only the caller's organization's templates, and organization keys can select dedicated browser read and write scopes.
- da69d10: Load Excalidraw styles with the canvas widget and defer rich search-result rendering, so empty chats do not request their styles. Run independent AI configuration status reads concurrently while retaining tenant checks, fallback behavior and dependent embedding resolution.
- da69d10: Restore Atlas messages when reopening the current conversation, hide Sidekick execution payloads from assistant bubbles, keep agent-builder actions reachable on narrow screens, and render research source descriptions as text instead of broken links.
- da69d10: Preserve completed tool results in agent chat streams so Data Analyst can display tool output and charts. Keep the agent-builder Sidekick composer reachable on narrow screens.
- da69d10: AI usage charts include all usage in the selected period, and activity totals require fewer database queries.
- da69d10: Confluence pages can now be added as project context from your Confluence Integration when no Confluence MCP server is configured.
- da69d10: Add organization-controlled rollout of the agent runtime for Sidekick, library document chat, plan refinement, CUGA, Data Analyst, Deep Research, and Atlas. Each new rollout switch defaults to off, and the existing chat routes remain available.
- da69d10: The Agent Builder Sidekick can run on the agent runtime (COPILOTKIT_SIDEKICK_CHAT), and runtime chats show their routes' plan and usage-limit toasts.
- da69d10: The date picker now opens its calendar on the month of the selected date instead of the current month.
- da69d10: Starting a new Direct chat no longer makes it reopen as an Orchestrator chat carrying another conversation's history.
- da69d10: Add Fabric UI Kit MCP App resources (`ui://fabric/*`), A2UI v0.9.1 interactive card rendering (`fabric_visualize`), stateless MCP mode, idempotent durable tool calls, and CLI commands for agent delegation (`fabric agents delegate`, `fabric agents desktop`, `fabric agents subscriptions`) and MCP discovery (`fabric mcp tools`, `fabric mcp call`, `fabric mcp apps`).
- da69d10: Reconstruct bounded chat requests from their URL and public fields so Next.js request proxies work with private-field Request implementations. Preserve the existing 8 MiB limit and request cancellation.
- da69d10: Show "Accepted" or "Rejected" on a feature page AI Assistant change once you decide on it, instead of leaving it on "Pending", and keep it after reloading the page.
- da69d10: Update follow-redirects to 1.16.2, which fixes a case where custom credential headers could be forwarded when an HTTP request made through axios followed a redirect.
- da69d10: Keep agent chat composers clear of the floating launcher and wrap starter descriptions within narrow workspaces.
- da69d10: Agent deployments now stop accepting new runs when their owner leaves the organization, and trigger changes require current organization access.
- da69d10: Interactive MCP app views now refuse MCP servers on internal network addresses and no longer show error details from the server, and saved MCP credentials are only sent to the server address they were saved with.
- da69d10: Moved the remaining `@hono/node-server` 1.x copies, used through the MCP SDK and CopilotKit runtime, onto the patched 2.1.3 release, so no installed version is affected by the `serveStatic` path-decoding bypass (GHSA-rmxm-3fg6-px4f).
- da69d10: Updated the agent and MCP wrapper HTTP servers to `@hono/node-server` 2.1.3, which fixes a `serveStatic` path-decoding bypass (GHSA-rmxm-3fg6-px4f), and refreshed the pinned CI actions (setup-node, docker/login-action, CodeQL and the TruffleHog wrapper).
- da69d10: The Fabric Kanban API now requires API keys with the new Kanban read and write scopes; create a replacement under your organization's Settings → API keys and select Kanban Read and Kanban Write, or Kanban Read alone for a read-only role.
- da69d10: AI agents use less CPU while streaming long documents, because LangChain is upgraded to parse a streamed tool call's arguments when they are read instead of again on every chunk.
- da69d10: Improve conversation history loading by fetching only the data needed for list entries.
- da69d10: Load the feature board and roadmap with much smaller responses by searching feature descriptions on the server, and show when a description search is still running, failed, or was skipped.
- da69d10: Public API keys now act only within their creator's current role in the organization, so a viewer's key, or a key whose owner was demoted, can no longer run agents, create projects, chat, run workflows or use integrations.
- da69d10: Flowchart labels no longer spill out of their boxes on a document page or when a document is downloaded as PDF or Word: long node labels are broken into lines, and the diagram is drawn in one font family instead of a font list no font matched. On a client proposal's page, a flowchart is laid out as its PDF prints it: one too small to read on paper is drawn top-down or with its labels broken, and a tall one keeps its labels on one line so it still fits a page. The document's diagram text is not changed.
- da69d10: Keep Fabric AI Direct and Orchestrator chats responsive while an answer streams: the Direct status caption no longer flips between two labels several times a second, and the Orchestrator applies streamed text in batches instead of redrawing the chat for every piece.
- da69d10: Update telemetry, agent validation, provider utilities and GraphQL dependencies to maintained security fixes, and use the unified agent servers during development.
- da69d10: Connecting an MCP server through OAuth now completes only for the signed-in account that started the connection, with that account's access to the server configuration checked again, and each authorization link can be used once.
- da69d10: The Fabric AI page no longer crashes when a new chat's first message goes to several agents.
- da69d10: Reloading during a message sent to several agents no longer shows the question twice, and reopening the chat keeps every agent it was sent to picked.
- da69d10: The chat image link now serves only chat images and generated images, so an organization member can no longer use it to open another member's private chat document.
- da69d10: Run coding tasks on a compatible Fabric Agents server with authenticated execution readiness, confirmed cancellation of owned background work, and durable continuation of completed sessions with synchronized pull request results.
- da69d10: Notification webhooks now refuse endpoints whose hostname resolves to an internal network address.
- da69d10: Identity-provider ID tokens are discarded instead of stored unencrypted when encryption fails during sign-in or account linking.
- da69d10: OpenAPI service onboarding no longer resolves external `$ref` references in a spec, and spec downloads, tool test requests and saved base URLs now go through the outbound address guard, so they cannot reach local files or private network addresses.
- da69d10: Protect code-index checkout and manifest paths with owner-only POSIX modes or a checked Windows DACL for the current identity and SYSTEM. Keep published manifest files protected after atomic replacement, and make source-invariant tests independent of external grep.
- da69d10: Client Proposals can now hold card grids, two-column blocks, bar charts with a threshold line and project timelines (Gantt), drawn in the editor, the PDF and the Word file, and a generated Proposal now writes these forms itself, together with a title, key figures, section subtitles and, where useful, a cover letter. The PDF follows a business-case design: darker headings with labels in the brand colour, a cover that can carry the document type, the client's organization, the prepared-for and prepared-by details and a version, a cover letter page after the cover, a contents page numbered 1, 2, 3 with appendices listed by letter, and tables without a header row when the header is left empty. Word files now embed the same typefaces as the PDF, the visuals step can add architecture-layer and team diagrams, and chat edits keep the cover details as they are and write a cover letter in the same form.
- da69d10: Long-form Publishing Suite drafts (blog posts, case studies, stakeholder emails, webinar scripts and newsletter blurbs) no longer regenerate and report themselves superseded when creating the editable working draft fails after the draft was saved.
- da69d10: Opening a question notification while already viewing that publishing topic now switches to the Summary & Questions view, opens the group that holds the question, and scrolls to it; on a feature page already open, it now scrolls to the question.
- da69d10: Load rich chat renderers and unselected agent interfaces when needed so empty chats do not wait for code highlighting, charts or document editors. Give fullscreen charts an accessible description and measure their host before mounting, preserving window resizing.
- da69d10: Chat images, generated images and text-to-speech audio now open only for their creator or for organization members who can currently see the conversation they came from, and text-to-speech audio links in chat now work.
- da69d10: The recurring-error scan no longer proposes bugs for Key Vault secret-sync failures canceled during Container Apps rollouts that recover within minutes.
- da69d10: The recurring-error scan stops proposing bugs for Container Apps replica scheduling waits, autoscaler checks that run before a new revision exists, and readiness-check failures while a replica starts or shuts down when matching lifecycle events explain them.
- da69d10: The recurring-error scan no longer files bugs for KEDA external-metric failures that come from a revision being retired, or from a brief metrics-service outage that hits several apps at the same moment.
- da69d10: The unused Kanban webhook endpoint has been removed; the Fabric Kanban CLI continues to use the authenticated Kanban API.
- da69d10: The Document Generator agent's chat no longer re-renders its whole editor on every assistant update, and the standalone Document Generator, Task Planner and custom agent editor pages, which nothing in the app linked to, have been removed.
- da69d10: Recover missed Research and Orchestrator chat output when reconnecting to existing workflows, using retained text and tool events with scoped resume cursors to prevent duplicate output. Recovery preserves partial replies, respects cancellation and current access, and never resubmits the original message or re-executes tools.
- da69d10: Canceling an email change now holds even if the verification link is opened while the service that records cancellations cannot be reached; the link asks you to try again instead of completing the change.
- da69d10: The Fabric Kanban API now rechecks credential-owner permissions and limits queue updates to work queued by that owner.
- da69d10: Resetting your password now signs out every existing session immediately, and the reset reports an error if those sessions could not be signed out.
- da69d10: Slack agent triggers now use the Slack workspace from the agent owner's own Slack connection instead of a workspace id supplied with the trigger, and incoming Slack messages only reach triggers whose owner is still connected to that workspace; a cleared Channel ID still means any channel.
- da69d10: Bound chat transport to 8 MiB while retaining long Orchestrator threads through the canonical history window. Update chat math and multipart security dependencies, and backport removal of automatic PostgreSQL username telemetry. Stabilize the initial control deck and composer layout, and reuse the Analyst registry query across its page and chat.
- da69d10: The tool router now checks the caller's organization role on every tool request, so viewers can no longer call tools through a connection shared with the organization.
- da69d10: Reduce database index overhead while preserving usage reporting and code search lookups.
- da69d10: Vercel no longer builds a preview for every branch push, and the web app's Vercel build no longer repeats the type check that CI already runs on every pull request.
- da69d10: Former organization members can no longer delete shared workspaces they created, and workspace update, archive, restore and delete now act only on workspaces in the organization you are working in.

## 1.16.33

### Patch Changes

- 97f7cd6: Admins can now search the feature-flag console and an organization's feature-flag overrides by name, description, key or environment variable.
- 97f7cd6: The admin Organizations page now shows platform totals and sortable member and project counts, supports active and deactivated filters, and fixes search and pagination; the separate Hosted Adoption page is removed; list pages across the app now let you jump to a specific page number.
- 97f7cd6: The Advisor now shows "not applied" next to a selected agent or model, and the ChatGPT plan's "Spent until" notice, in amber instead of grey so they read as warnings.
- 97f7cd6: Features created by AI Update are now checked for duplicates automatically, not only the bugs it creates.
- 97f7cd6: Point the local Temporal worker at the web app's origin so local chats load Fabric platform tools.
- 97f7cd6: Make long AI Assistant conversations more responsive by re-rendering only the messages that change.
- 97f7cd6: Keep each AI Assistant reply's Thinking & Tools trace after later replies and after reloading the page.
- 97f7cd6: Show AI Assistant diagrams, tool traces and the insert-diagram button with the reply that produced them instead of at the end of the conversation.
- 97f7cd6: The AI Update backlog chat recognizes connected Teams, Slack and Notion integrations again on the first message after opening.
- 97f7cd6: Sending a message to the AI Assistant on a feature page or in the document editor no longer re-renders the whole page on every assistant update, so the request starts sooner and the feature's profile and stage controls stay in place while the reply is generated.
- 97f7cd6: A model override naming a retired or switched-off model, such as a saved chat model pick, now falls back to the task's default model instead of running the retired model, matching the chat picker's availability notice.
- 97f7cd6: Add consistent page numbers and Go to page controls across paged lists, and make report instances beyond the first 50 accessible.
- 97f7cd6: The topic assistant and the prompt enhancer chats see the current document and prompt again on the first message after opening.
- 97f7cd6: Document, feature and topic assistants keep one conversation thread across turns and reloads, and can run turns durably per organization.
- 97f7cd6: Fabric AI's Direct chat can run over the CopilotKit agent runtime per organization, behind the new `COPILOTKIT_DIRECT_CHAT` switch (off by default).
- 97f7cd6: The Fabric AI Orchestrator chat can send one message to two to four picked agents at once and show their answers side by side.
- 97f7cd6: Fabric AI's Orchestrator chat can run over the CopilotKit agent runtime per organization, behind the new `COPILOTKIT_ORCHESTRATOR_CHAT` switch (off by default).
- 97f7cd6: Add a durable agent runtime endpoint that serves Direct chat turns over AG-UI from Temporal, so a closed tab no longer ends a running answer.
- 97f7cd6: The CopilotKit runtime route now serves every assistant through CopilotKit's v2 runtime handler instead of the deprecated v1 endpoint, with no change to what the assistants do.
- 97f7cd6: AI ratings now show which model produced each accepted or rejected AI draft.
- 97f7cd6: Automatic duplicate checks now finish large batches of new items instead of stopping after the first 60 pairs.
- 97f7cd6: Feature duplicate candidates are now chosen on their Scope-weighted score, so features that only read alike are no longer flagged.
- 97f7cd6: Duplicate scans show feature pairs on the same scale as other pairs, confirm changed verdicts, and finish large scans in one click.
- 97f7cd6: Duplicate detection runs now stop after seven minutes and leave the remaining pairs for the next run, instead of timing out.
- 97f7cd6: Duplicate detection now checks two features whose Scope sections match even when the rest of their specs read differently.
- 97f7cd6: Duplicate detection lets the verifier judge every feature candidate on its Scope, instead of dropping low-scoring pairs unseen
- 97f7cd6: Durable document assistant runs now use the request's AI token and fall back to an in-request run when the worker cannot set the run up.
- 97f7cd6: The editor's AI assistant no longer changes its instructions with every document edit, so the question after an edit can reuse more of the model provider's prompt cache instead of caching the whole request again.
- 97f7cd6: The document and feature editor AI Assistant now gets matching passages from project knowledge and can open a source in full.
- 97f7cd6: The document and feature editor AI Assistant now reuses the ChatGPT plan's prompt cache across rounds of one chat.
- 97f7cd6: Fix sending messages in long AI Assistant conversations freezing the editor for several seconds.
- 97f7cd6: GPT-6.1 Terra is now available through OpenAI, Vercel AI Gateway, OpenRouter and ChatGPT plans, and is the default model for simple tasks on OpenAI and ChatGPT plans in place of GPT-6 Luna.
- 97f7cd6: Harden Microsoft Graph request URLs, move CLI hook locks into the user configuration directory, and bound text processing for integration settings and error messages.
- 97f7cd6: Global admins can see platform-wide organization, project and user-account counts on a new Hosted Adoption page in the admin console.
- 97f7cd6: MCP tool requests show a short explanation for connection failures and bounded tool error messages instead of exposing internal connection details.
- 97f7cd6: Correct member removal audit attribution and record voluntary organization departures.
- 97f7cd6: Restrict global admin grants and access to members of an optionally configured operator organization and demote admins when they leave it.
- 97f7cd6: Keep long Fabric AI Orchestrator conversations responsive by avoiding unnecessary redraws of earlier turns during streaming.
- 97f7cd6: When the open project tab has moved into the tab bar's overflow menu, the menu button now keeps its dropdown arrow visible instead of looking like a plain tab, so the other hidden tabs are reachable from any tab.
- 97f7cd6: The prompt enhancer assistant now improves the prompt as it currently appears in the editor, instead of the text from an earlier assistant run, when you edit or reject a suggestion and ask again.
- 97f7cd6: Opening a menu or dialog while a Proposal is open in the editor no longer rewrites its diagrams' source onto one line and saves that damage as an edit.
- 97f7cd6: Proposal PDFs now follow a designed layout: a full-page dark cover with the key figures, a dark card opening each section on a new page, Poppins headings with JetBrains Mono labels, restyled tables, callouts and stat tiles, a footer-only page frame, and process, timeline, architecture and team figures drawn from purpose-built templates and numbered "Figure n." in the PDF, the Word file and on the page. A diagram that cannot be drawn is left out of exports and marked in the editor, frame PDFs no longer print gaps inside words, and a large brand hero image now prints.
- 97f7cd6: Accepting an AI change that deletes a linked phrase or a bullet made of a link no longer fails with a revision error or leaves an empty bullet, a linked image keeps its link when the document is saved, the refusal message now says that the revision expired or the accepted text differs from what was reviewed, and the offer to copy refused text closes once a new revision is shown or an AI change is saved. Chat history shows "No decision recorded" instead of "Pending" for proposals that were never answered, and a reopened document keeps a code block's language as written and a code block inside a quote inside that quote. The document assistant can now use the editor's clarifying-question card and, when the project has a GitHub or GitLab repository, its repository lookups; on a client proposal it follows the organization's clarifying-question prompt for members, says when it left a diagram unchanged, and gives project guests a general message for every error. Version history names assistant edits and applied recommendations. Audit log entries for a failed save of a chat transcript, an assistant run, a story, task, test case, comment, answer or architecture decision record the body's size and fingerprint instead of its text, OAuth codes are no longer recorded, and secrets are removed before a large entry is shortened. Shared document assistant conversations now need access to the document's project, and Slack replies, reactions and actions for an organization need the connecting person to still be a member of it.
- 97f7cd6: The document assistant on a client proposal now follows the organization's Client proposal (revision) prompt instead of a built-in template, edits only the sections it is asked to change, and leaves diagrams as they are. A finding in the Internal Analysis can be applied to its section with Apply recommendation: the change is shown for review in the document, and accepting it marks the finding Resolved. Update using context and automatic refresh no longer rewrite a client proposal, and an AI change that would alter other sections, a diagram or the team's settled answers is refused when it is saved; updates through the MCP tools and the API may still change prose but may not change or remove an existing diagram. Audit log entries for a failed save of a document, context, prompt, file or other written content now record the body's size and fingerprint instead of its text. The document assistant's code search now needs the same repository permission as the app, so viewers and commenters no longer read the connected repository through it.
- 97f7cd6: Publishing Suite gets a Simple mode that generates a ready-to-copy draft after choosing a content type, and drafts now avoid common AI-sounding phrasing.
- 97f7cd6: Update serialize-javascript to 7.1.4 so the content build uses the release that escapes a closing script tag at the end of a serialized function body.
- 97f7cd6: The Publishing Suite topic assistant keeps its chat history again after the first visit, instead of failing to save every turn with "Conversation not found".
- 97f7cd6: The Publishing Suite topic assistant now knows which topic it is open beside, so it answers questions about the topic's title, angle, pitch and open questions.

## 1.16.32

### Patch Changes

- 148e792: Chat answers now identify the model that served the response in Direct chat and Advisor, including saved conversations.
- 148e792: Retrying a single failed AI Update whose changes are all already on the roadmap now marks its update history entry as Applied instead of leaving it shown as Failed.
- 148e792: The web build's memory report now also shows the working set and the cgroup's OOM counters, so the real margin under the build machine's limit is visible.
- 148e792: The web build now collects page data with two workers instead of three, for more memory headroom on the 16 GB build machine.
- 148e792: The chat model picker now offers only models your organization's default AI provider can run, and a model picked earlier that it cannot run shows as not applied instead of appearing selected.
- 148e792: ChatGPT plan settings now say when sharing waits on an owner accepting the terms, instead of hiding the share button and the warning.
- 148e792: Upgrade CopilotKit to 1.80.0 for the document, story and other in-app assistants.
- 148e792: Duplicate re-scans now clear stale pending flags and read acceptance criteria correctly on legacy feature stubs
- 148e792: Duplicate detection compares features mainly on their Scope section, falling back to acceptance criteria, so topic-alike features stop being flagged
- 148e792: Preserve stable prompt request IDs and native message receipts when coding sessions retry. Show actionable feedback when an existing Fabric session needs recovery or approval, and open canonical Fabric desktop links without guessing links for headless servers.
- 148e792: Add an opt-in migration from legacy background coding execution to Fabric Agents isolated git worktrees, multi-backend selection, live session step progress, interactive agent replies, and direct desktop/Web UI deep-linking across implementation and spike coding runs.
- 148e792: A chat model picked before a ChatGPT plan was turned on now shows as not applied while the plan answers, with a note and a link to the plan's settings, instead of appearing selected.
- 148e792: Validate structured results from registered NHTSA and Databricks Vector Search operations before returning them to chat or workflow steps. Tool discovery now includes matching output schemas, read/write effects, and retry-safety metadata.
- 148e792: Plan steps that call a built-in integration such as Slack, Resend or a custom webhook now refuse an operation the integration doesn't support, so a step whose operation is named like a read can no longer send a message, email or webhook without write authority.
- 148e792: Your organization's MCP servers now appear at the top of the MCP tab on the Connections page, above the servers you can add.
- 148e792: Planner plan approvals now show the plan's own risk level with a matching score, no longer list a text-only answer step as an irreversible action, show readable step descriptions instead of clipped fragments, and ask for approval when a read step uses a writing tool or integration operation, or an integration step names no operation.
- 148e792: Workflow plans are no longer offered Slack search, thread or shared-file steps, or Fal.ai, database, MCP and AI Gateway integration steps, that the integration step cannot run and that made those plans fail.
- 148e792: Export agent instructions, user-maintained portable skills, and model settings as JSON or YAML, and preview imported definitions before creating an organization-owned draft. Imports retain setup requirements without carrying source connections, credentials, triggers, or approvals, reject duplicate definition keys, and record one curated audit event with the draft creation.
- 148e792: A chosen model that the AI provider in use cannot serve is now skipped in favor of the task's default model instead of failing the request.
- 148e792: Validate versioned chat events across Direct, Orchestrator, and Research, preserve partial replies and failure details when streams disconnect, and provide workflow confirmation controls that prevent duplicate clicks and distinguish confirmed starts from uncertain outcomes. Keep approval Updates opt-in for new runs, preserve legacy signal submission by default during web and worker rollouts, and retain usage-limit details in chat streams.

## 1.16.31

### Patch Changes

- 15f1014: Advisor answers keep the same skills and model for every step of an answer, so later steps can reuse the prompt cache.
- 15f1014: The Advisor can run tools it finds through search without changing its tool list mid-answer, behind a setting that is off by default.
- 15f1014: Project knowledge search returns the passages that match from each source and names how to read a whole source where one can be read; feature lists stop at a size limit and continue on the next page, and feature details arrive as an overview with paged descriptions, acceptance criteria and tasks.
- 15f1014: Advisor memory keeps each conversation under its main request and summarizes its recent turns instead of only its last message.
- 15f1014: Protect Advisor conversation summaries and memory preferences with user-scoped database row-level security, including paged history and organization-specific settings requests.
- 15f1014: Advisor tool search skips the extra agent and integration searches when a tool already matches the request well or the request names a tool exactly, and the tool list in the prompt no longer repeats tools that are already attached.
- 15f1014: Advisor request logs on routes that send the system prompt as a developer message now record the system prompt in its own section, so prompt changes are attributed correctly.
- 15f1014: Advisor follow-up answers read more of their prompt from the provider cache, because the parts of the system prompt that change each turn now come after the parts that stay the same.
- 15f1014: A task whose model runs on an Azure AI Foundry provider other than the default now uses that provider's deployment name instead of the model name.
- 15f1014: Retrying a failed backlog proposal whose changes are all already on the roadmap now records the retry as the reviewer's approval, so Decision Replay counts it as approved like any other retry.
- 15f1014: Numbered list items, and list items that follow an item ending in a comma or semicolon, now stay separate when a document is reopened instead of being joined to the item above.
- 15f1014: Linking meetings to a project now lists the next 14 days of your Teams calendar too, so a new series can be linked, and Parlume set to join it, before it first meets.
- 15f1014: The conversation memory settings page now pages through all of a user's saved conversations instead of only the 10 newest, and expanded summaries keep their line breaks.
- 15f1014: Parlume now answers a "Parlume, …" spoken right after another participant's sentence, and answers the person who asked it.
- 15f1014: Parlume opens a recurring meeting with a short "Since last time" chat post: what the last meeting decided and left open, and what moved since.
- 15f1014: Planner routing no longer treats words such as "decode" or "transcript" as a request for browser or code execution.
- 15f1014: Planner routing no longer sends a request to an assigned tool server's full tool list when only a connected integration matched it.
- 15f1014: While an assistant proposal is being written or reviewed in one tab of a shared document, the document's other open tabs hold still until it is answered: they take no input, do not save, and do not regenerate, restore a version or apply their own assistant's changes, and they say who is reviewing. Leaving the document mid-review, or leaving the proposal unanswered for ten minutes while another tab waits, rejects it, so an unanswered proposal is not saved from another tab.
- 15f1014: Advisor routing searches integrations when tool search only returned a fallback list, so a request no assigned tool can handle can still reach a matching integration.

## 1.16.30

### Patch Changes

- 93a250e: The Advisor's per-turn token allowance now counts Gemini image generation, Perplexity searches and Databricks knowledge searches, and charges a conservative estimate for each delegation to another agent and each Fabric AI pattern run, so these tools are no longer left out of the allowance.
- 93a250e: Advisor answers can keep earlier tool results unchanged within a size limit, behind a setting that is off by default, so more of each request can be read from the prompt cache; each request now records its cache use.
- 93a250e: Usage records distinguish chat-document, project-context, execution-search, and code-search query embeddings by operation, alongside answer generation, summaries, analysis, and media generation. Report generation and analysis now have their own feature attribution in usage views.
- 93a250e: An answered Advisor clarifying question now shows as the question and your answer instead of as a message you typed.
- 93a250e: The Advisor can now change part of a page block in place instead of resending the whole block, so edits to large pages take fewer steps.
- 93a250e: Advisor answers count prompt tokens read from the cache at a tenth of their size against the per-answer allowance, and with the history setting on they keep earlier tool results until a much larger size before one reset, so long answers stop less often and read more from the prompt cache.
- 93a250e: Advisor memory now collapses repeated questions in the same project and workspace scope only when each conversation has one recorded turn, keeping short replies and conversations with multiple or missing turn records separate.
- 93a250e: Advisor answers use smaller memory context by combining repeated past conversations and limiting the space used by recalled episodes.
- 93a250e: Advisor answers respect each model's output limit, preventing failures on models with smaller output budgets.
- 93a250e: Advisor answers in balanced mode can now take up to 30 steps, background checks no longer use those steps up, and an answer that reaches its limit offers Continue in the same chat, which picks up from where it stopped.
- 93a250e: Advisor settings now keep a saved agent, MCP server or workspace selection after you leave the chat and come back, instead of showing the previous selection and sending it back on the next change.
- 93a250e: Advisor answers skip an unused lookup of past executions, and the Sources tab no longer lists that lookup as a source. The completion summary continues to identify memory context supplied to the model.
- 93a250e: Advisor answers retain the model's notes between tool calls and keep unchanged attached images available in later steps.
- 93a250e: Fix agents such as the data analyst failing on Anthropic with "Streaming is required for operations that may take longer than 10 minutes" by streaming direct Anthropic model calls.
- 93a250e: Update the Aspire AppHost to 13.6.4, which fixes local resources that could fail to start or stop updating and moves MessagePack to a release that resolves GHSA-qhrr-8q5h-9q3h.
- 93a250e: Retrying a failed partial backlog apply now re-applies only the changes the reviewer selected, preserving their edits and PM sync choices. Approving a backlog proposal records the offered changes and the reviewer's selection.
- 93a250e: Use the unmodified upstream braces dependency again, now that the advisory its local nesting-depth patch addressed has been withdrawn as not practically exploitable.
- 93a250e: Advisor GitHub pull request and issue details return only the fields a question needs, and feature lists can be sorted by most recently updated.
- 93a250e: Approving or rejecting an AI draft now counts toward AI outcome reporting.
- 93a250e: Copilot reply ratings are now exported for AI quality analytics as Copilot reply ratings instead of an unknown subject type.
- 93a250e: Ratings on Copilot replies now record which AI model wrote the reply, so AI quality reports can compare models.
- 93a250e: Copilot replies in project documents, features and the Publishing topic assistant can now be rated thumbs-up or thumbs-down, and each rating is saved for AI quality tracking.
- 93a250e: The data analyst agent can now use the read-only tools of your organization's connected MCP servers when Fabric AI delegates a task to it, and Fabric now keeps those servers' credentials instead of passing them to the agent.
- 93a250e: The data analyst now tells users which of their MCP servers need reconnecting or are otherwise unavailable, can use tools from STDIO-based MCP servers, and passes those servers' tool errors back to the model so it can correct the call.
- 93a250e: The Data Analyst agent now shows the model each connected MCP tool's real parameters, so tools that need arguments can be called correctly and any extra keys a tool's schema allows reach the tool.
- 93a250e: Databricks requests with a resolved model identity now decide prompt caching by model family, with endpoint-name detection retained as a fallback.
- 93a250e: Databricks connections configured with a bare workspace URL or the classic serving path now send Unity Catalog models through Unity Gateway, avoiding endpoint-not-found errors while preserving custom serving endpoints.
- 93a250e: Databricks Vector Search now appears under Knowledge & Docs on the Integrations page instead of a separate Action integrations section.
- 93a250e: Add project-scoped AI decision outcomes, a proposal review queue and timeline, and secure dashboard embedding for Decision Replay.
- 93a250e: Add AI outcome summaries, a proposal review queue, embedded trends, and proposal decision timelines to project Usage and the Roadmap inbox.
- 93a250e: Preserve sidebar direct-apply proposal identifiers in Decision Replay capture so proposal decisions, applied changes, and subsequent story edits remain linked.
- 93a250e: Add a Databricks deployment bundle with Decision Replay gold tables and a project-scoped embeddable analytics dashboard.
- 93a250e: Count the application's human acceptance and recoverable rejection paths in Decision Replay daily metrics, and display user-facing proposal outcomes in the dashboard.
- 93a250e: The Decision Replay database migration now applies on hosts where migrations run as a non-superuser role; its capture preflight refuses to run inside a tenant context instead of clearing it.
- 93a250e: The Trends dashboard in project Usage is now tall enough to show its longest page without an inner scrollbar on desktop screens, and it says it refreshes on a schedule, so new decisions can take several hours to appear, instead of promising a refresh about an hour after each decision.
- 93a250e: Decision Replay now records which suggested changes a reviewer selected, which changes were already on the roadmap, and items created from Teams and Slack approvals, while the proposal timeline summarizes each review in one line.
- 93a250e: Fabric AI no longer asks you to approve a delegated task as a possible deletion just because the task quotes words such as "remove", and a delegation that fails or is cancelled now shows as an error instead of a normal answer.
- 93a250e: Updated the URI and IP address parsing libraries used during JSON schema validation and rate limiting to releases that reject malformed and spoofed input.
- 93a250e: Direct chat now says an answer was cut short, and offers to continue it, even when the same turn also ended with an error such as a tool reaching its AI usage limit.
- 93a250e: Some background AI jobs on Vercel AI Gateway (publishing suggestions, living-document refreshes, scheduled newsletters and recurring-error scans) now request the lower-cost flex tier where the model supports it.
- 93a250e: Fixed a crash in background processing when listing Fabric's own tools took too long; the Advisor now continues without those tools instead of stalling.
- 93a250e: Gemini 4 Argon is now available in AI model settings through Google Vertex AI, OpenRouter and Vercel AI Gateway.
- 93a250e: Zendesk and Intercom no longer appear in the Integrations list for new connections; organizations that already connected them keep access.
- 93a250e: Model calls on OpenRouter and Cloudflare AI Gateway connections now go to the provider's own endpoint instead of Vercel AI Gateway.
- 93a250e: Advisor's Simple mode now says when a reply finished on API billing because every ChatGPT plan ran out mid-turn.
- 93a250e: Parlume's chat suggestions now name the topic, the speaker and the words they answer, and are posted at most every five minutes.
- 93a250e: Parlume auto-join can no longer be switched on for a meeting series whose syncing is stopped, and the series explains why.
- 93a250e: Parlume can now join every occurrence of a linked Teams meeting series on its own, switched on per series in Meeting Digest's Configure meetings.
- 93a250e: Parlume's realtime voice runs on an Azure AI Foundry resource, and only the requester or words addressed to Parlume stop its answers.
- 93a250e: Parlume keeps listening while it posts to the Teams chat: posts are pasted rather than typed, and audio gaps reach the transcriber as silence.
- 93a250e: Parlume bills meeting-bot time from the invite, waits ten minutes in the lobby, and shows its costs with clear names and no false latency.
- 93a250e: Parlume's standard voice answers sooner: requests start on Flux's early end-of-turn, and the agent's lookups run alongside the meeting context.
- 93a250e: Parlume says it is working on a request once rather than over and over, and its realtime voice sounds more like a person on the call.
- 93a250e: Parlume no longer loses words or misplaces speakers after its transcription stream reconnects.
- 93a250e: While Parlume speaks, other attendees' side talk no longer cuts it off: a partial transcript stops it only when it addresses Parlume.
- 93a250e: Organizations set up Parlume's meeting bot and voice in Settings → Meeting assistant, and the Parlume page lists what is missing.
- 93a250e: Parlume's realtime voice connects again, and spoken chat post commands such as "Parlume read P one" work in both voices.
- 93a250e: Parlume's realtime voice tries Azure before OpenAI, and unattributed side talk or a stray "Parlume, stop" no longer interrupts or starts a turn.
- 93a250e: Parlume switches to its standard voice when realtime sessions keep closing right after they open, instead of reconnecting forever in silence.
- 93a250e: Parlume's realtime voice no longer answers side talk because of a wake phrase it had already answered.
- 93a250e: Saying "Parlume, stop" while Parlume answers in the realtime voice stops it without starting a new reply.
- 93a250e: Parlume's chat suggestions arrive sooner after the remark they answer and no longer fail when the model reasons before answering.
- 93a250e: Parlume's chat suggestion pass now runs as soon as enough has been said, not on the next once-a-minute check.
- 93a250e: Parlume's chat suggestions now draw on the project's open work items, so they can answer questions such as what has the highest priority or who owns a feature.
- 93a250e: Parlume no longer loses the sentence being spoken when transcription reconnects, and its realtime voice keeps the meeting's context across a bridge restart.
- 93a250e: Parlume hands spoken requests to Fabric faster and reads less project text before answering.
- 93a250e: Parlume speaks as soon as its first sentence is ready, takes "go P3" and "more on P3" by voice, and posts readable chat messages.
- 93a250e: Parlume answers "Parlume, …" requests even when the transcript drops the comma, and answers in the standard voice while its realtime voice reconnects.
- 93a250e: Parlume now hears "Hey Parlume" when transcription writes it as "A Parlume", and no longer mistakes its own chat tags (P1, P2) for work item IDs.
- 93a250e: Features and bugs linked to a ticket in your PM tool now show that ticket's current status, such as In Progress or QA, read-only in the card's PM column, exactly as the PM tool reports it.
- 93a250e: Upgrade the database layer to Prisma ORM 7.10.1, with migrations still connecting through the direct, non-pooled database URL.
- 93a250e: A database transaction whose COMMIT or ROLLBACK fails, such as a serialization failure or a dropped connection, now returns its connection to the pool instead of holding it until the process restarts.
- 93a250e: Database writes started during a web request now keep the function alive until their transaction finishes, reducing interrupted writes that leave transactions open and block migrations.
- 93a250e: Recording when an AI provider was last used no longer leaves a database transaction open after a request ends, which could block schema migrations during a deploy.
- 93a250e: Project Usage now counts AI outcomes per change, showing Changes accepted as a count such as 5 of 8, changes not selected or already on the roadmap, and partly applied proposals. The Databricks dashboard includes matching change outcomes and acceptance counts.
- 93a250e: Fabric can now record the history of AI suggestions and their outcomes behind an off-by-default Decision Replay flag.
- 93a250e: The Advisor's Sources tab shows readable names and fitting icons for project context and other sources in new answers; sources in earlier saved conversations keep their stored names and get the fitting icon.
- 93a250e: Advisor answers no longer stop early when a model writes its next tool call in a supported text format; Fabric now runs that call. Direct chat uses the same recovery, preserving prose before and between calls while omitting text after the last recovered call.
- 93a250e: The "Read the full release notes" link in Slack and Teams release-notes posts now opens that specific release note in the project instead of the release notes list.
- 93a250e: The retired Features document type is no longer offered when creating a document or setting up a project, and new Features documents can no longer be created through the API; existing Features documents remain readable.
- 93a250e: Removed the unused backlogged-proposals count endpoint, which the Roadmap stopped reading when rejected proposals moved into its Actions menu.
- 93a250e: The unused Feature Maturation approval-mode API endpoints, which were never wired into the app, have been removed, along with the retired patch-based Clean Spec update path; answers continue to be recorded in the Clean Spec as before.
- 93a250e: The project Roadmap header is simpler: the main actions sit beside the title, an Actions menu holds the less frequent tools, and proposals, stage approvals and sync issues appear together only when something needs review. Filters fit in one compact row, and each date filter now opens a single range calendar with quick presets instead of separate start and end pickers.
- 93a250e: Roadmap list rows now line up in labelled columns for item, title, priority, stage and PM sync, so titles start at the same place on every row and show the real priority. Details such as track, estimate, flags, tags and source sit on one labelled line under the title; when space runs short, the least important details collapse into a "+N" summary while flags stay visible.
- 93a250e: The code-execution sandbox image now runs Node.js 22.23.4 and Bun 1.4.4, which fix a Brotli decoder vulnerability (CVE-2026-111497).
- 93a250e: The tenant-isolated database client now accepts lookups, updates and deletes by unique key, and keeps a caller's own OR conditions on scoped tables, instead of rejecting the query or dropping the caller's filter.
- 93a250e: The tenant-isolated database client now passes the tenant context to PostgreSQL row-level security policies for each model query it runs, and rejects transactions it cannot keep atomic.
- 93a250e: Agent tools whose input schema explicitly allows extra keys now receive those keys instead of having them silently dropped before the tool runs.
- 93a250e: The data analyst, document generator, and Weave agents now validate input with the patched validation library.

## 1.16.29

### Patch Changes

- afb2038: Stopping a chat turn now also stops most built-in agents the assistant had delegated to, instead of letting them finish in the background.
- afb2038: Agents, research, triggers, Sidekick, and Weave readers now tell the model when a tool call repeats an identical earlier result so it can answer without spending its remaining steps on the same call.
- afb2038: Slack and Teams agent mention replies now show a neutral failure message or an AI usage limit notice without exposing internal error details.
- afb2038: Project Settings ▸ AI assistant is redesigned: option cards for each level, a grouped and searchable prompt list, and prompt names that open the prompt.
- afb2038: Accepting an AI Assistant edit now saves exactly the AI's document when it deletes bullets or numbered items, turns paragraphs into bullets, or edits code blocks.
- afb2038: AI Assistant edits no longer swap in curly quotes; quotes the AI adds are saved straight, and curly quotes already in the document are kept.
- afb2038: AI Update session history now counts the changes that applied when some items conflict with the PM tool, instead of reporting 0 applied and every change failed.
- afb2038: While the assistant finishes its reply after you accept a proposal, the document editor now says "The assistant is finishing…" instead of silently not taking input for a few seconds.
- afb2038: AI Update no longer reports an apply or analysis as failed while it is still running: the page keeps waiting for the server's result, says when a run is taking longer than usual, and shows a neutral "may still be running" note instead of a failure when it loses track of one.
- afb2038: When only one existing ticket is close to a new item, the duplicate check and action-item routing can now use decision models that reject a single-option choice, instead of falling back to the slower language model.
- afb2038: Upgrade body-parser to 1.20.9 and 2.4.0, fixing a high-severity denial of service from trailing bytes after a compressed request body.
- afb2038: ChatGPT plan model calls now send a stable session header so repeated prompts in the same conversation or run can be served from the prompt cache.
- afb2038: Server requests now use undici 6.29.1, 7.30.1 and 8.12.3 or later, which fix a denial of service from responses with too many content encodings.
- afb2038: Accepting an AI edit no longer drops horizontal rules, un-nests list items, leaves stray hyphens or glues added lines together.
- afb2038: AI edits that turn a paragraph into a list item or heading now show as a visible change in the review instead of being applied silently on accept.
- afb2038: Project documents no longer gain stray backslashes from AI Assistant edits, and AI review diffs no longer show a struck-through backslash.
- afb2038: Documents, synced pages and crawled web pages no longer spend AI calls on chunk enrichment, or retry, when the organization's embedding model cannot be used.
- afb2038: Fabric now refuses an embeddings model whose vectors the document index cannot store, such as the 1024-dimension Databricks, Mistral and Cohere models, and shows a message to choose a compatible model instead of failing on every index and search.
- afb2038: Show the AI usage-limit notice when a usage limit stops a chat from generating a frame or slideshow, instead of saving placeholder content as a finished frame.
- afb2038: Update Full Spec and stage Enhance on a feature or bug now give the AI assistant the Clean Spec prompt as its own instructions, so the refreshed spec keeps the Clean Spec layout instead of gaining generic Document Control and Revision History sections and losing its closing sections.
- afb2038: You can now add Notion pages as project context using your Notion connection from Integrations, without setting up a Notion MCP server.
- afb2038: GitLab imports routed through GitLab's official MCP server now report a failed tool call as an error, instead of showing an empty ticket list or overwriting a re-imported story with a placeholder title.
- afb2038: GitLab connections that use GitLab's official MCP server can again list issues for import, read issue comments for AI Update, update an existing issue from a story, and read repository files, because Fabric now sends those requests over the GitLab REST API instead of asking the MCP server for tools it does not provide.
- afb2038: The assistant's shared organization memory no longer keeps a history of members' requests and plan steps or logs them as routing suggestions, and history already stored there is emptied the next time the organization uses the assistant.
- afb2038: Organizations can select OpenJev on Databricks as their decision model in AI Models settings.
- afb2038: Parlume stays in a meeting while people use its chat, and leaves cleanly after the provider reconnects its stream.
- afb2038: Parlume confirms its meeting chat posts, reads and answers the chat, offers occasional suggestions there, and can join Teams signed in.
- afb2038: Parlume meeting transcripts and notes now retain recorded Fabric responses and individual action receipt statuses, including failed or unconfirmed changes.
- afb2038: With an OpenAI key, Parlume speaks through OpenAI's realtime voice: faster replies, natural barge-in, and Fabric work in the background.
- afb2038: Keep continuations of a payload-free meeting-chat instruction together for the same identified speaker, waiting for 2.5 seconds of quiet within an eight-second total cap while complete inline requests retain no extra delay.
- afb2038: Use spoken-word timestamps for Parlume speaker attribution so preceding silence and earlier speakers do not skew transcript ownership.
- afb2038: Parlume ignores "yeah" and "mm-hmm", goes quiet instead of giving up when spoken over, and sends the detail of an answer to the meeting chat.
- afb2038: A chat reply whose ChatGPT plans run out mid-turn now continues on API billing when the organization chose "Use API billing", instead of stopping.
- afb2038: A full pull from a project management tool no longer removes Fabric stories when the listing reports unread results or reaches its page limit before completion.
- afb2038: Project admins can now choose the Azure Monitor workspace a project's recurring-error scan reads, under Settings › Testing.
- afb2038: Document generation (PRD and other project documents) now uses the project's own prompt default when one is set, before the organization's.
- afb2038: Client proposals now take their brand from the right place and show where each value comes from: the document's own choice first, then the organization's Brand kit, then the colours the organization's own website declares, then a neutral style, while the client's brand found on their website is only a suggestion until a member confirms it.
- afb2038: Diagram captions are now saved with the diagram, so they survive reloads, AI edits and exports, where they print under the figure. Client proposals get more of their automatic diagrams, because a diagram refused for stating something the section does not say is drafted once more, and exported proposals break long diagram labels into lines so they print at a readable size. While an AI edit to a diagram is under review, the diagram shows its marked source and a drawing of the proposed version instead of a picture mixing old and new lines.
- afb2038: Diagrams in a client proposal now have a Diagram actions menu with Edit with instructions, which redraws one diagram from a request and changes nothing else; they take the brand's colours when drawn, so a Style or brand change recolours them without rewriting the text; they stay readable at page width, with short labels that no longer repeat themselves, and a diagram that would print too small is drawn top-down in the PDF, with a warning when one still cannot be read; and Fabric's automatic diagrams can be turned off per document in the Style tab. Accepting or rejecting an AI edit to any diagram or code block now keeps its lines and indentation, highlighting changed lines whole, and a diagram's source no longer shows as plain text above the drawn diagram.
- afb2038: Proposal PDF downloads no longer print gaps between letters, and the cover prints on its own full page again instead of shifted onto the page margins with a running header and page number.
- afb2038: After you accept an assistant proposal in the document, story or prompt editor, the assistant no longer says the changes were applied before they are saved: its reply only confirms the acceptance, and the chat shows when the accepted changes could not be saved. A save error now goes away once the document saves. Undoing an edit in a shared document (Ctrl+Z or Cmd+Z) is now saved like any other edit, and an accepted proposal you undo before it is saved is no longer saved when you leave.
- afb2038: Projects can opt in to recurring-error detection, which proposes a bug in the review inbox for each error or bug-report cluster that keeps recurring.
- afb2038: Recurring-error scans finish within their time limit on projects with many open bugs, and the proposal inbox names recurring errors as a source.
- afb2038: Project admins can now set the recurring-error scan's occurrence threshold, time window and similarity threshold in QA settings.
- afb2038: Recurring-error scans now file one proposal and one bug note per problem, and work items from meetings or AI Update no longer say they were reported via Teams.
- afb2038: Recurring-error detection now adds new occurrences to an open bug someone already filed instead of proposing a duplicate, and reads Container Apps platform events.
- afb2038: Recurring-error scans now find the open bug someone filed by hand for a log error, and follow approved scan bugs on later scans.
- afb2038: Recurring-error evidence no longer shows raw Markdown code fences in bug notes or the inbox: sample log lines are indented instead.
- afb2038: When the recurring-error scan adds errors to an open bug or pending proposal, it now records how confident the match was and the project's similarity threshold.
- afb2038: The recurring-error detection thresholds in QA settings no longer overlap or clip their values in the narrow settings card.
- afb2038: AI Assistant text edits no longer add an indent that the edited text did not have.
- afb2038: AI Assistant text edits no longer strip the indent of the first edited line or join the last edited line onto the next one.
- afb2038: AI review diffs no longer show a struck-through backslash when the rewrite inserts new words before a bracketed reference.
- afb2038: The AI change review now highlights a table the AI edited, added or removed, counts it as a change, and lets you accept or reject it on its own.
- afb2038: Edits made after accepting an assistant proposal are saved again: a confirm card shown again in the chat no longer leaves the editor treating the proposal as still under review. Open document pages and the documents list now hear about a generation's progress and end from the server as they happen, also on deployments whose workers publish through the web app. The raw markdown view follows the document while it has no edits of its own and stays read-only while a generation runs, the "The assistant is finishing…" status shows only after you answer a proposal, the proposal's chip records whether you accepted or rejected it, and a documents list brought back to the front refreshes.
- afb2038: Static artifacts and workspaces now open in about a second, and pages still loading show a clear centered spinner instead of an empty panel.
- afb2038: Scheduled and event-driven agent triggers no longer send an empty response to their configured outputs when the agent run fails, and the failure is now recorded in the trigger's stats instead of being counted as a success.
- afb2038: Validation built on zod 4 now requires zod 4.6.7, which rejects a list over its size limit before checking each item, so an oversized input no longer drives memory use up through those schemas.

## 1.16.28

### Patch Changes

- efc60b6: The Advisor page can now search an attached project's repository code, so questions about a project's codebase no longer loop on listing Context-tab sources until the chat runs out of steps, and code search now rechecks the user's project access on every call.
- efc60b6: The Advisor no longer offers the library search tools in a chat with no workspace attached, where every call failed and used up one of the turn's steps.
- efc60b6: Advisor chats in orchestrator mode can now read an attached project’s connected repositories when Fabric tools are enabled.
- efc60b6: Advisor now tells the model when a tool call returns the same result as an identical earlier call in the turn, so a turn that keeps repeating a call can answer instead of running out of steps.
- efc60b6: Feature documents no longer gain stray backslashes each time an AI Assistant edit is accepted.
- efc60b6: AI Update applies and retried proposals now show as Applied or Failed when they finish, instead of staying pending and timing out.
- efc60b6: AI Update now reads further pages of PM boards whose list tools page by number or offset (up to 500 items), and says when it could read only part of a board.
- efc60b6: AI Update now reads a short description preview for every Fizzy card instead of losing card descriptions to a size limit on large boards, so it matches changes against existing cards more reliably.
- efc60b6: When AI Update shortens long meeting transcripts, it now asks for extracts sized to land within the room the analysis has for them, so action items and open questions at the end of an extract are much less likely to be cut off.
- efc60b6: AI Update no longer summarizes every meeting transcript longer than 50,000 characters: a long meeting now reaches the analysis in full when there is room for it, and meetings are summarized only when the selection is too large to fit.
- efc60b6: When AI Update has to shorten a long meeting transcript, it now extracts requests, problems, decisions, action items and open questions with speaker attribution, sized to the room available for analysis.
- efc60b6: AI usage reports now group calls under the catalog model name even when a model override or an agent reported the provider's own model id, so usage limits set for a model apply to those calls too.
- efc60b6: AI structured responses now use schema enforcement on supported provider routes and compatible schemas while preserving optional fields for callers.
- efc60b6: Connecting a ChatGPT plan is clearer: the approval page leads with the ChatGPT and Fabric marks, plan cards show ChatGPT's logo, and the command runs without installing the CLI.
- efc60b6: Updated Next.js, DOMPurify and other dependencies to versions that fix published security advisories.
- efc60b6: Model choices on the AI Models page now match the models that run, and switching the default API provider previews which saved choices will change.
- efc60b6: Changing the default AI provider no longer changes the model that documents are embedded with, and changing the embeddings model in organization AI settings now asks the admin to type a confirmation when indexed content would need re-indexing.
- efc60b6: AI memory now keeps the latest turn of a conversation instead of only the first, and deleting a memory now also removes it from the memory search index.
- efc60b6: When Fabric Agent can't answer an @Fabric comment, its reply now says only that an AI usage limit was reached or that it ran into an error, instead of showing the raw failure text and usage-limit counters to everyone who can read the project.
- efc60b6: Workspace pages and artifacts now size to their content, so a page is no longer cut off at the bottom or left with a blank band after it gets shorter.
- efc60b6: AI usage made through a gateway on the tenant's own provider keys now records the provider's charge instead of zero.
- efc60b6: The Temporal worker container image now rebuilds faster after a change to application code alone, because its dependency, browser and tool layers no longer have to be unpacked again; the image contents are unchanged.
- efc60b6: Feature documents keep hard line breaks, horizontal rules, literal hyphens and straight quotes through AI edits and the raw markdown view.
- efc60b6: The MCP stdio wrapper image now installs the same pinned pnpm release as every other Fabric image, instead of whichever pnpm 11 release is newest when the image is built.
- efc60b6: AI Update and document meeting notes now use only a transcript recorded close to the selected occurrence of a recurring meeting, and report when that occurrence has no transcript yet instead of falling back to the nearest one from any day.
- efc60b6: Orchestrator chats no longer offer project-only tools when no project is attached, avoiding calls that ask for a project and consume a step.
- efc60b6: Orchestrator chats no longer offer the workspace document search tools when no workspace is attached, where every call came back empty and used up a step.
- efc60b6: Orchestrator chat now shows the usage-limit notice when an AI usage limit stops a run partway through, instead of a generic error.
- efc60b6: Show the AI usage-limit notice when a limit is reached during the final summary or a Planner step, instead of returning a summary or completing a run with failed steps.
- efc60b6: New and newly switched AI provider connections default to Claude Sonnet 5.5, Opus 5.5, Haiku 5.5, GPT-6.1 Sol, GPT-6 Luna, and Grok 4.1 Fast where supported, while existing connections keep their current task defaults. The platform's default chat model is now Claude Sonnet 5.5.
- efc60b6: Feature analysis and drafting now use a project's own default prompt when one is set, falling back to the organization default and then the system prompt.
- efc60b6: When a generation ends while a document is open in a shared editor, the tabs that learn of the end before the new version reaches the shared editor no longer leave the previous version on screen and open to typing for a few seconds: they stop taking input at once and show the new version shortly after, until the shared editor holds it.
- efc60b6: The Roadmap's "Review proposals" count now matches what the review inbox shows, because the inbox now lists proposals that are still being applied. A proposal stuck while being applied is now marked as timed out after 15 minutes without progress, so it can be retried or dismissed instead of being counted forever.
- efc60b6: AI memory no longer recalls past run summaries from projects or workspaces the user can no longer access. Run memories saved before this update are no longer recalled.
- efc60b6: The AI Models cost note for Simple tasks now depends on the model's price rather than its quality tier, so affordable large models no longer show it.
- efc60b6: The AI Models settings page now warns when a selected model is a weak fit for a task, and AI usage activity marks runs that used one.
- efc60b6: The workflow editor no longer shows the floating Fabric Agent button on top of its Ask AI bar.
- efc60b6: The workflow editor fills the window again, and its zoom controls, Ask AI bar, run pill and details panel no longer overlap each other or the steps.
- efc60b6: The workflow editor has a single-line header, a compact runs panel, step cards laid out top to bottom with insert buttons, a run overlay that shows each step's result, and a Workflow/Step inspector.

## 1.16.27

### Patch Changes

- 3949a81: AI Updates and other structured AI steps now work with Claude models on a direct Anthropic connection when their output format is too large for Anthropic's structured-output limits.
- 3949a81: The Review project conversations action in the AI Backlog Update panel now shows the conversation selector on the first click.
- 3949a81: Batch document generation, project setup and older document generation runs now write a document only while that run still holds it, so a resumed or slow run no longer overwrites a document that someone saved or that a newer generation took over, and saving over a stalled generation run now stops that run.
- 3949a81: AI Update no longer times out and restarts when merging several updates into existing work items takes a long time; merges that run out of time during analysis now finish when you approve the proposal.
- 3949a81: A chat turn that fails before the model starts answering, for example because a usage limit refused it or no AI provider is configured, now closes the MCP server and Fabric connections it opened instead of leaving them open on the worker.
- 3949a81: Direct chat now shows the usage-limit notice when a usage limit refuses a turn, and the underlying error when a turn fails.
- 3949a81: AI Usage now attributes document-generation retrieval, orchestrator memory, workspace chat and task-agent retrieval embeddings to a feature.
- 3949a81: AI Usage now attributes document indexing, retrieval, tool-catalogue embeddings, the decision pre-check and AI Update body merges to a feature.
- 3949a81: AI usage from an organization's or user's own gateway key now records the actual billed cost instead of keeping the estimate.
- 3949a81: Gateway AI usage now records its actual billed cost: the cost lookup reads `total_cost` from the gateway's `data` envelope.
- 3949a81: Requesting a connection now opens a pre-filled email in your own mail app, so the support team receives it from you and can reply directly.
- 3949a81: The Run Spike dialog, the project metrics webhook hint, the shared ChatGPT plan link error and the coding instructions plugin report no longer show a literal angle-bracket placeholder, which broke these messages on a development server.
- 3949a81: AI memory recall inside an organization now returns only the requesting user's own memories and leaves out conversation memories from projects or workspaces they can no longer access, and generated project documents no longer include conversation memories.
- 3949a81: Remove the worker-wide tool-learning cache that added earlier runs' tool arguments and error text to the orchestrator model's instructions.
- 3949a81: Orchestrator steps that run at the same time now each return only the charts they created, instead of sometimes showing a chart from another run or losing their own.
- 3949a81: Simple-mode approvals for creating or changing a workflow now list every step it would save, and a step-built workflow can name its project.
- 3949a81: Every page now runs in the strict sandbox, workflow approval cards show every step's settings, story reviews publish a designed page, and sprint reviews can select by any field the process assigns work through.
- 3949a81: AI Updates now explain when a project-management board could not be read or has no workflow columns, and existing-project setup reports failed board reads instead of saving empty backlog context.
- 3949a81: GitHub projects connected through MCP now show the first page of their issues in PM imports, pulls and board analysis instead of appearing empty, and a pull no longer removes Fabric stories when the PM listing reported more results than it returned or came back in an unrecognised format.
- 3949a81: When a Proposal generation started by a colleague, the API or an agent finishes while the document is open, the shared editor now shows the new version straight away instead of showing the previous version for a few seconds, even when a tab still holds the review of an earlier generation, which now closes as soon as the newer generation starts.
- 3949a81: Rejecting a regenerated Proposal from a review that another run has since replaced is refused instead of reverting the newer run, a shared-editor tab that has not been typed in no longer saves the document on its own, the editor no longer flashes an older or empty version when a generation finishes or is rejected, and switching to the raw view and back without editing no longer writes over a colleague's typing.
- 3949a81: AI Update and automatic backlog suggestions no longer drop proposed updates to existing work items when the AI leaves out a title or field it is not changing, and the proposal summary now says when any proposed change could not be read.
- 3949a81: Workflow approval cards show settings one level down, review cards name who a story was picked for, and a first review no longer claims nothing changed.
- 3949a81: Approving AI-proposed work item updates from the AI Update panel or a Teams, Slack or meeting proposal no longer runs a second AI merge on a description that was already merged into the item's existing structure during analysis, so approvals make one fewer AI call per update.
- 3949a81: The type declaration files of the Fabric SDK, SDK MCP server and integration packages no longer end with a `sourceMappingURL` comment that points at a declaration map the packages do not ship.
- 3949a81: Adding a website as context now says why it cannot start and who can fix it: the notice names a search provider that is saved but switched off or that can only search, asks members to contact an organization admin instead of linking to settings they cannot change, and a failed provider check offers a retry without blocking the form.

## 1.16.26

### Patch Changes

- cf12607: Read Azure DevOps sprint relationships separately from selected work-item fields so sprint reviews can capture linked requirements without an invalid provider request.
- cf12607: Features and bugs created by approving Teams, meeting, or Slack proposals now retain the proposal description and acceptance criteria when AI drafting fails.
- cf12607: Keep fire-and-forget audit writes alive until they finish, so rejected and failed requests are no longer missing from the audit log.
- cf12607: Roadmap AI Updates now runs source selection, analysis and review in order once per request, preventing repeated analyses and reopened source selectors.
- cf12607: Roadmap AI Updates start the analysis after you confirm meetings or channels, instead of showing the source selector again.
- cf12607: Updates the Markdown renderer to markdown-it 14.3.3, which fixes a high-severity security advisory.
- cf12607: Update the Markdown parser to 14.3.3 to prevent excessive CPU use when rendering malformed multiline link definitions.
- cf12607: Add a Native Platform Read workflow step that reuses registered project readers with current access checks and published configuration, allowing authored scripts to process their structured results.
- cf12607: Carry the parent Workspace and workflow execution into AI Usage attribution for nested agent tools, embeddings, image generation, speech, transcription, and in-process pattern model calls.
- cf12607: Update Vite and launch-editor to patched releases that validate Windows editor paths before launching them.
- cf12607: Add workflow steps for reading and writing Workspace JSON data with current binding checks and versioned writes.
- cf12607: Creating a feature or bug now tells you to reconnect your ChatGPT plan, wait for its usage to reset, choose a supported model, or raise an AI usage limit instead of saving it without its AI-drafted specification.
- cf12607: Document writes that a running generation would overwrite are now refused by default, an open client Proposal or shared editor learns at once when someone else starts a generation, version restores wait for a running generation to finish, accepting a stored refresh proposal is refused when the document changed since it was drafted, pausing a document batch or project setup no longer reopens documents someone has since saved or another run has taken, and refused saves, restores and updates explain why in the reader's language.
- cf12607: Update the Python agent certificate bundle to remove the compromised emSign roots identified in GHSA-6q48-6c7w-9gw2.
- cf12607: Workflows refuse a schedule trigger with no `scheduleCron` instead of publishing it as a schedule that never fires.
- cf12607: AI Usage now tags tool-search embeddings, including the tool catalogue's re-index, instead of listing them as untagged rows.
- cf12607: Let Fabric Agent write JavaScript and TypeScript transformation steps for published Workspace workflows, with bounded JSON inputs and outputs and isolated execution without network access.
- cf12607: Allow Workspace owners to confirm published workflows in the same project and use generic run and history controls. Keep bindings in trusted server metadata, reject stale or unpublished changes, and preserve request idempotency and project access checks.
- cf12607: The Agent now builds Workspace Run buttons that pass the required timestamps, and publishes and rebinds in the same turn as a workflow edit.

## 1.16.25

### Patch Changes

- 57e3bdc: The agent chat relay now sends messages only to Fabric-operated agents, and delegation to agents that members register refuses addresses that resolve to private networks or redirect elsewhere.
- 57e3bdc: Agent tasks no longer echo the AI provider key or AI token they were sent with: the task returned by an agent, and the copy it keeps for status lookups, now redact credential fields while the agent itself still receives them.
- 57e3bdc: Agents registered by users, and agents reached through the agent chat proxy, no longer receive Fabric's internal service credential.
- 57e3bdc: Capture Azure DevOps work-item comments when the provider omits the deletion flag, while continuing to reject malformed or incomplete comment data.
- 57e3bdc: Fabric Agent and project connections can read bounded pages of directly assigned Azure DevOps items and inspect their requirement fields and versioned comments.
- 57e3bdc: Keep scheduled story-review comparisons anchored to the prior scheduled capture while reusing compatible AI judgments from completed manual or scheduled runs.
- 57e3bdc: Advisor delegation to Fabric's built-in agents now authenticates, so delegated tasks are no longer rejected.
- 57e3bdc: The Advisor now keeps the agent, MCP server, workspace and integration selections it caches in the browser separately for each user and organization, so a new organization's default agents are enabled instead of choices carried over from another organization.
- 57e3bdc: Built-in agents the Advisor delegates to now run on the model selected for the conversation instead of the organization's task model.
- 57e3bdc: The Advisor no longer turns off delegation to every agent when your saved settings contain an empty agent list, which earlier settings changes could create without you choosing it. Turning off all agents now lasts until you reload or leave the Advisor page.
- 57e3bdc: When Advisor settings fail to save, the error notice now stays open with a working Retry, and the unsaved changes are sent with your next Advisor edit, or when the connection returns while Advisor is open, instead of being dropped.
- 57e3bdc: Advisor no longer reports work from an earlier conversation as done now; it checks a recalled workflow or change with a tool before saying it exists.
- 57e3bdc: A delegated Advisor agent running on a ChatGPT plan model that the plan added to the catalog itself now gets that model's context window and output limits, as other picked models already did.
- 57e3bdc: Advisor keeps a stopped answer under its own question instead of moving it below later messages, and saves the partial answer that was shown.
- 57e3bdc: Advisor now catches a reply that says it did something when it called no tool, and gets one more round to really do it or say plainly it did not.
- 57e3bdc: Agent capability lookups now cache each agent's card under the agent registration visible to the requesting user and organization, so organizations whose agents share a name no longer see each other's skills and capabilities.
- 57e3bdc: Creating an agent conversation now requires an organization and checks that the user's role there allows creating agent conversations, so a request without an organization can no longer skip that check.
- 57e3bdc: Creating an agent conversation now rejects agents that belong to another organization or user, returning the same error as an unknown agent.
- 57e3bdc: The background agent health check now applies the same network protections as delegation to agents that members register: it refuses addresses that resolve to private networks and does not follow redirects.
- 57e3bdc: Editing, creating, archiving, restoring or deleting an agent instance, and modifying an agent conversation, now check your role in the target organization. Restoring an archived agent version now requires permission to manage agents, as editing one does, so members who previously restored versions through the API can no longer do so. Agent instances without an organization can no longer be read or changed.
- 57e3bdc: Agent API run responses now label each returned message with its real role (user, assistant, system or tool), keep tool call links, and return the text of multi-part messages instead of "[object Object]".
- 57e3bdc: The agent list's conversation count for each agent, including Fabric's built-in agents, now covers only conversations in your organization rather than every organization on the platform.
- 57e3bdc: Creating or dynamically registering an agent and restoring an agent instance version now require an organization and check that the user's role there permits the operation, so requests without an organization cannot skip those permission checks.
- 57e3bdc: AI usage records for built-in agents now name the model that actually ran when a task-specific model replaced the default.
- 57e3bdc: Refreshing a dynamically registered agent now requires an organization context and checks who owns the agent: only its owner can refresh a personal agent, organization agents need an organization owner or admin, and system agents cannot be refreshed through the API.
- 57e3bdc: AI Update runs on selected meetings alone no longer pull in Slack messages, security findings, application logs or project search results, so suggestions stay focused on those meetings.
- 57e3bdc: Keep project-attached Workspace page reads within their attached project and refuse page tools whose results or effects cannot be scoped to that project.
- 57e3bdc: Validate Azure AI Foundry endpoint URLs when saving provider settings so direct saves reject unsafe destinations while accepting supported Azure endpoints.
- 57e3bdc: Roadmap AI Updates now use the meetings and channels you confirmed, the document assistant uses the meetings you confirmed, and a failed analysis stops instead of retrying repeatedly.
- 57e3bdc: Backlog analysis now keeps the meeting transcript intact for projects with large backlogs, trimming the list of existing work items instead and no longer listing synced project-management items twice.
- 57e3bdc: When applying an approved backlog proposal fails on a database error, the proposal inbox and approval responses now show a short database error instead of raw database error text.
- 57e3bdc: Load repository instruction plugins in bounded batches, verify their Git blobs, and respect server rate-limit waits during cold installs.
- 57e3bdc: Prepare bounded Azure DevOps story and comment reads for scheduled requirements reviews, with explicit incomplete results and project isolation.
- 57e3bdc: Show the approval-expired notice without an additional AI failure alert when answering an approval that is no longer pending.
- 57e3bdc: Prevent bulk story pushes from updating tickets linked to a different project management server or GitLab instance, and offer Unlink & re-create to replace the link.
- 57e3bdc: Prevent test-case pushes from updating tickets linked to a different project management tool, and offer Unlink & re-create to replace the stale link.
- 57e3bdc: AI Providers warns only when nothing serves you, shared ChatGPT accounts flag unaccepted terms, and `fabric connect chatgpt` shows its real result.
- 57e3bdc: The Codex plugin that `fabric instructions init --tool codex` renders now loads the project's Fabric MCP server: its manifest is at `.codex-plugin/plugin.json`, where Codex reads it.
- 57e3bdc: `fabric memory pull --accept-remote` now clears a conflict on a memory file that was removed on the server since, by removing the local copy.
- 57e3bdc: The CLI signs in again after an upgrade that asks for a new scope, registering a fresh OAuth client instead of failing with invalid_scope.
- 57e3bdc: Render saved Workspace and project artifact links in chat as clickable links while preserving unsafe URL blocking.
- 57e3bdc: Harden filename and response parsing, local configuration reads, and diagnostic logging against malformed inputs.
- 57e3bdc: The public docs now describe coding instructions as a plugin and saving agents' specs to the repository through Living Memory write folders, checked against the shipped code in CI.
- 57e3bdc: Attribute chat model calls and supporting memory and discovery embeddings to the validated project, conversation, and frame in AI Usage.
- 57e3bdc: Question and answer text is now also cleared from turn records of conversations deleted before the clearing trigger existed.
- 57e3bdc: Deleting a conversation now also deletes the question and answer its chat turns kept, instead of leaving them on the turn records.
- 57e3bdc: Typed decision calls through Vercel AI Gateway now record their cost in AI usage reports and count toward AI spending limits, instead of being logged as free.
- 57e3bdc: When a built-in agent the Advisor delegates to fails partway through its run, the Advisor now sees the failure and its reason instead of an empty or echoed answer reported as a success.
- 57e3bdc: Fix delegated agents losing model credentials, tenant context, and usage attribution, and prevent request metadata from overriding the tenant or model endpoint resolved by the server.
- 57e3bdc: Delegating to a built-in agent by name now reaches that built-in agent even when an organization agent shares the name, and no longer falls back to a different agent when the built-in one is unavailable.
- 57e3bdc: Stopping a direct chat reply, or closing the page while it streams, now stops the model call instead of letting it run to completion.
- 57e3bdc: Stopping a Direct chat answer from an Anthropic model, or losing it to a provider error mid-stream, now records the input tokens the provider already counted for the step that was streaming.
- 57e3bdc: In Direct chat, approving a new workflow now covers exactly one publish and one run with no inputs, as in Simple mode; anything more asks again.
- 57e3bdc: Starting a document assistant conversation now applies the same agent access check as other agent conversations, rejecting an unregistered agent or one the user cannot use with the same error.
- 57e3bdc: Document quality evaluations now record the project they ran in, so their AI usage is attributed to that project and project usage limits apply to them.
- 57e3bdc: The unused legacy organization-level Firecrawl columns are removed from the database; organization search providers are configured only through search provider settings.
- 57e3bdc: A new frame is private until its creator shares it, and a new API key starts read-only with MCP Write labelled as the every-write-tool scope it is.
- 57e3bdc: Frame procedures answer 404 Not Found, not a 500, when the frame is missing or belongs to another organization.
- 57e3bdc: Make Workspaces safer to share and run, improve project tool discovery, and stabilize agent connections, memory and audit diagnostics.
- 57e3bdc: The Google Drive MCP server now runs a pinned version installed in the server image, instead of downloading the latest release from npm each time a connection starts.
- 57e3bdc: Add on-demand Git file history and guarded single-file restore APIs for Coding Instructions.
- 57e3bdc: AI Update now keeps its suggestions grounded in the meeting you selected, instead of proposing unrelated items from security findings, logs or other project context.
- 57e3bdc: The Hono web framework behind the API and agent servers is updated to 4.13.13, picking up upstream fixes to content negotiation, routing and response typing.
- 57e3bdc: Project rules from the instructions now reach Claude Code (.claude/rules/fabric-<id>/) and Codex (AGENTS.override.md).
- 57e3bdc: The Coding Instructions tab lists the published files a coding-tool plugin leaves out, with the reason for each; the standard layout is documented.
- 57e3bdc: Agents can now check a Living Memory write that the session hook sent: the plugin's memory skill and `fabric_memory_write_status` point to the write ids in `.fabric/memory.lock`.
- 57e3bdc: Agents can list and read Living Memory files through a new MCP tool, so a work item's specs and tasks can be resumed without a local copy.
- 57e3bdc: Living Memory write folders can be set to Store only: files stay readable but are left out of AI search, keyword search and summaries.
- 57e3bdc: When an MCP server connection closes while a tool call is in flight, Fabric no longer sends the call a second time unless the tool declares itself read-only, so a ticket create or message post cannot run twice, and a connection that keeps closing is retried at most once.
- 57e3bdc: When meeting analysis fails on the automatic scan or the meeting digest's "Create feature proposals" button, the meeting now shows the actual reason, such as a transcript that is too long for the model or a spent ChatGPT plan, instead of the generic "Activity task failed".
- 57e3bdc: Retry a Living Memory or instructions direct push that loses a race with another writer instead of turning it into a "protected branch" pull request.
- 57e3bdc: Simple-mode chat no longer hangs on "Approval needed" without an Approve card: a silent stream reconnects and shows the pending approval, or the turn fails visibly.
- 57e3bdc: A repeated or late Approve click can no longer approve a chat's next request: the run now takes an answer only for the approval card it was given for.
- 57e3bdc: Reopening a Simple-mode chat mid-turn reconnects to the running turn, so its progress and any pending Approve card show again and can be answered.
- 57e3bdc: Approve-all no longer answers an approval that needs an explicit click, and a stale Approve click now says the approval was already answered instead of reporting success.
- 57e3bdc: Reopening a Simple-mode conversation now shows the question of a turn that is still running or was never saved, instead of dropping it.
- 57e3bdc: Approving a new workflow in Simple mode now also covers its first run when the agent starts it with empty inputs, instead of asking a second time.
- 57e3bdc: Parlume now makes the changes attendees ask for straight away, creates work items within seconds, and no longer asks inviters to tick a recording box.
- 57e3bdc: Parlume's Fabric Agent gets the chat's tools in meetings: Fabric MCP, your MCP servers and work item creation, with changes held for confirmation.
- 57e3bdc: Parlume's Fabric Agent can use 38 Fabric portal tools in a meeting, held to the inviter, their organization and the meeting's project.
- 57e3bdc: Members can opt a personal key in to carry their own work while the ChatGPT plans are spent and the organization would stop it.
- 57e3bdc: The Add MCP Server dialog now explains that searching finds more MCP servers than the ones listed.
- 57e3bdc: The plugin binding check's internal reader is no longer exported, which clears the Knip unused-export failure on `staging`.
- 57e3bdc: Name the Claude Code plugin's MCP server `fabric`, so `/mcp` lists it as `plugin:fabric-<id>:fabric` instead of repeating the plugin name; refresh the coding-instructions docs with a flow diagram.
- 57e3bdc: Plugins are now bound to one project and deployment, Codex's installed copy stays current, and the Connect dialog has a plugin step per tool.
- 57e3bdc: When a ticket is created in a project management tool but Fabric cannot save its link, the error shown on the story or work item now gives a short reason instead of raw database error text.
- 57e3bdc: A full story pull no longer deletes stories, or their attachments, that are linked to a different organisation, site, instance, board or project of the same PM tool, and pushes and pulls refuse to update a story linked to one of them from an item in another.
- 57e3bdc: PM sync no longer removes a story's link to its PM ticket when a Fabric database error, or a call that never reached the PM tool, looks like a missing ticket.
- 57e3bdc: A full story pull no longer deletes stories, or their attachments, that are still linked to a PM tool the project used before.
- 57e3bdc: When a PM sync fails because of an internal database error, the story, test case and Sync Log now show a short "database error" message instead of the raw database error text.
- 57e3bdc: Pushing a story or bug that is already linked to a PM tool item now fails with a clear error when the connected PM tool cannot update items, instead of reporting a successful sync that changed nothing.
- 57e3bdc: Pulling test cases from a PM tool now restores a deleted Fabric test case that is still linked to the pulled work item, instead of failing that item with a database error on every pull.
- 57e3bdc: Bump the pinned pnpm from 11.28.2 to 11.28.6.
- 57e3bdc: AI usage from backlog analysis, story maturation, specification drafting, publishing summaries, decision tagging, test-failure analysis and document updates from context is now recorded against its project, so project usage limits apply to those calls.
- 57e3bdc: A Proposal's Internal Analysis now keeps the overall review report its analysis prompt asks for beside the findings, and shows organization members the assessment, the summary and what to resolve before sending above the findings, with the full report and its cited sources on demand.
- 57e3bdc: Proposal PDF downloads now number their contents page when printed on the server; the page lookup behind those numbers had been finding no sections there.
- 57e3bdc: Proposal PDF downloads now show each section's page number on the contents page; the server-made PDF had been listing its sections without them.
- 57e3bdc: Client-ready Proposals now download as a branded PDF or Word file made from the same theme as their page, with a cover, a contents page, running headers and page numbers, styled tables, stat tiles and diagrams. Citation markers and source indexes are left out of every download, and project guests can download the Proposal too.
- 57e3bdc: A regenerated client Proposal no longer flashes back to, or is saved over with, the previous version in the shared editor: the editor keeps the run's state through a lost connection, brings an out-of-date shared room up to the saved body, and refuses agent edits, status changes, version restores, rejected regenerations and accepted refresh proposals that would overwrite a body a run is still writing.
- 57e3bdc: Meeting and channel proposals now say in their summary when suggested items were matched to existing work items and will update them.
- 57e3bdc: Update the HTTP redirect dependency to fix sensitive-header handling during cross-origin redirects.
- 57e3bdc: The MCP server catalog no longer offers servers whose packages are unpublished, deprecated or unsupported, connects Cloudflare through its hosted server with OAuth, and pins exact versions for the remaining local servers.
- 57e3bdc: Pages that were made public by an old default, while shown to their owners as private, are private again; an owner can share one publicly again in one click.
- 57e3bdc: Agents that hand work to another agent can no longer load a different member's personal agent from the same organization; only system agents, the organization's shared agents and your own personal agents can be run.
- 57e3bdc: Scheduled agent workflows work end to end from chat: the result link opens, the agent can be given project data, and the page shows the right time.
- 57e3bdc: Allow Azure DevOps story reviews to select sprint tasks, follow parent stories, and include immediate child and Related requirements and comments while reusing unchanged judgments and preserving scheduled comparisons.
- 57e3bdc: Sentry and Stripe connections now pass the saved key under the environment variable each server reads, so they start instead of exiting for a missing credential, and the hidden Upstash and Browserbase entries, which need more than one secret, are retired.
- 57e3bdc: Show files in a Store only Living Memory folder as Ready with a "Store only" label instead of leaving them "Pending" and counted as sources still processing.
- 57e3bdc: Pulling or importing stories from a PM tool now refuses to overwrite a story linked to a different PM tool and reports failed story pulls as failures.
- 57e3bdc: When a PM tool accepts a story's create but returns no item id, the story's sync history now records one failure for the attempt instead of two.
- 57e3bdc: Pulling or importing test cases from a PM tool no longer overwrites a test case that is linked to an item in a different PM tool; the pull reports that case instead, and an import restores a deleted test case only when its link belongs to the current PM tool.
- 57e3bdc: Test cases pulled in bulk from a project-management tool are now indexed for AI search as soon as they are created, updated or restored.
- 57e3bdc: ClickUp workflow steps now use the API token saved on the ClickUp connection, so creating and searching ClickUp tasks works.
- 57e3bdc: Load saved Workspace and artifact declarations and version metadata into their viewers from the authorized frame read. Refuse runtime access for unavailable, replaced or unattended content, and describe sensitive read approvals without claiming they change data. Clarify that project members retain access to project-linked PRIVATE pages.
- 57e3bdc: AI usage records now carry the chat or conversation they belong to for chat answers and titles, public API chats, embeddings, image generation, text-to-speech and agents the Advisor delegates to that record their own usage.
- 57e3bdc: Supabase MCP connections now find Supabase's OAuth login server, so connecting Supabase with OAuth works.
- 57e3bdc: Web app pages now ship roughly half as much server code, because shared layouts no longer pull in the AI, Temporal and integration packages, the document editor no longer bundles a server-side DOM, and unused syntax-highlighting grammars are left out of page functions.
- 57e3bdc: Workflow cards give the title the full width and show when the workflow last ran, which is now recorded on every run.
- 57e3bdc: A workflow card's status badge sits beside the title instead of over it, so a long workflow name wraps cleanly in the grid.
- 57e3bdc: Stack workflow list summaries above their metadata on narrow screens so scheduled badges and action controls cannot squeeze the title out of view.
- 57e3bdc: Keep workflow edit times unchanged when runs publish pages or update schedule state. Restore missing last-run times from accepted executions so older runs appear correctly on workflow cards.
- 57e3bdc: Opening a workspace link right after signing in no longer shows "Project not found" until a reload.
- 57e3bdc: Advisor and chat agent settings now load and save for the workspace on screen, and pending Advisor settings changes are saved when leaving the page.
- 57e3bdc: Attribute Workspace questions and workflow model calls to their saved page or execution in AI Usage, including prompt versions and source links in activity details and exports.

## 1.16.24

### Patch Changes

- 1da1843: The Advisor now marks its conversation for Anthropic prompt caching, so on Claude models later tool rounds can read the shared prompt prefix from the cache instead of paying full input price for it again.
- 1da1843: Advisor conversations now show completed answers and interrupted turn outcomes when reopened after the browser disconnected before saving the result.
- 1da1843: Advisor model usage is now recorded against the chat it was made for, so a conversation's AI cost can be reviewed on its own.
- 1da1843: Projects get an Artifacts tab and organizations get Workspaces of pages Fabric Agent writes; document workspaces are now Libraries.
- 1da1843: AI Providers now has Organization and Personal tabs, and Fabric tells you when your work in an organization runs on your own key.
- 1da1843: Decision-model calls no longer fail as a whole when two choice options are nearly tied, so fewer classifications fall back to the slower language model.
- 1da1843: Chat, Sidekick and the weave reader agents now cache the Claude prompt prefix across tool rounds within a turn, while chat and Sidekick keep reusing cached conversation history on the next turn, reducing input cost.
- 1da1843: Twilio is available again as an MCP connection using Twilio's official MCP server. Enter your Twilio Account SID, API Key SID and API Key Secret.
- 1da1843: Organization queries no longer load the unused legacy organization-level Firecrawl columns, so those columns can be removed in a later release.
- 1da1843: Fabric Agent can create, publish, pause, resume and run scheduled workflows from chat, through the same Fabric MCP tools that coding agents and the app's own pages call.
- 1da1843: Coding Instructions can now reach Claude Code and Codex as a plugin Fabric builds on demand, with no clone, and the project's memory folders are mirrored as plain files that reach the repository through Fabric.
- 1da1843: Web search with Jina as the search provider now returns each result's own title, snippet and content instead of repeating the opening of the whole response for every result.
- 1da1843: Agents and the CLI can now write files into a project's Living Memory folders through a new opt-in `memory:write` scope, REST routes and three MCP tools.
- 1da1843: Living Memory's sync menu now has a Write folders dialog for choosing the folders agents write their files into, and how each lands.
- 1da1843: Living Memory write folders now accept agent writes: Fabric commits them or opens a pull request, then syncs them into Living Memory.
- 1da1843: The v1 MCP configuration export no longer includes OAuth refresh tokens: it returns each server's access token, with its expiry and scope when available, and clients fetch the export again once that token expires, so only Fabric refreshes a connected grant.
- 1da1843: When an MCP tool call over HTTP or SSE times out or is cancelled, Fabric now aborts the request it sent instead of leaving it running in the background.
- 1da1843: When two servers refresh the same MCP OAuth connection at once, the one that loses the race now uses the access token the winner just saved instead of spending the newly rotated refresh token again, which could otherwise get the connection revoked by providers that detect refresh-token reuse.
- 1da1843: Deleting a project or an organization for good now also removes the agent-written pages it owned, with their records and stored files.
- 1da1843: Forms on agent-written pages now work: a page that saves through a form's submit handler no longer does nothing when you click its button.
- 1da1843: Agent-written pages keep the element ids and form limits their own scripts use, so a page's save button works.
- 1da1843: Fabric Agent finds the page tools on a follow-up request and no longer hands a page write to itself.
- 1da1843: Parlume joins Teams meetings through hosted Attendee instead of Meeting BaaS, whose Teams bot garbled the audio it played.
- 1da1843: Give Parlume a streaming Aura voice synthesized in the bridge, and let it post anything, including full direct links, to the meeting chat on request.
- 1da1843: Parlume starts speaking sooner: replies play a sentence at a time, and read-only answers begin while the agent is still writing them.
- 1da1843: Parlume hears Teams meetings again: the bridge feeds Flux 16 kHz meeting audio in 80 ms batches instead of 24 kHz in 10 ms chunks.
- 1da1843: Parlume's meeting notes render as formatted text (headings, lists, emphasis) instead of raw markdown in the sessions table.
- 1da1843: Redesign the Parlume page with join progress, a live card, tabbed sessions and requests, and a consent step before inviting.
- 1da1843: The Parlume page pages its sessions five at a time, shows spend in cents, and a finalized failed session no longer records its bot time twice.
- 1da1843: Speed up Parlume replies: no extra wait after a complete request, minimal reasoning, a slimmer prompt, a warm start and per-turn timing logs.
- 1da1843: Owners, admins and whoever started the work are notified when background work pauses for, or stops on, spent ChatGPT plans.
- 1da1843: After switching organizations, AI notices no longer use the previous organization's ChatGPT plan status.
- 1da1843: Plan steps that call connected tools, triggered agents, and sub-agents started with run_agent now reuse Anthropic's prompt cache between tool rounds, so Claude models no longer bill the repeated instructions and earlier tool results at full input price on every round.
- 1da1843: Pushing a story to the project management tool with "sync with tasks" no longer creates a second copy of tasks that are already linked; only tasks without a link are created.
- 1da1843: Members with edit rights can now confirm or answer each finding of a Proposal's Internal Analysis, see which findings need review after the text of their section changes, re-run the analysis on the current text, and open the sources a finding cites; their answers guide later generations of the Proposal without being quoted in it.
- 1da1843: Proposals in artifact mode now show their Main Document on one shared Proposal theme, for organization members and project guests alike: the document sits on its own light paper in both colour modes, brand colours that would be hard to read fall back to a neutral style, and in those Proposals `stat-tiles` blocks are drawn as big-number tiles in the live sections and in the editor outside a shared editing session, while every other document keeps them as code blocks.
- 1da1843: Agent runs, deep research and research agents now cache the Claude prompt prefix across tool rounds within a call, reducing input cost.
- 1da1843: Workflows can run an unattended AI agent on a schedule and publish its result as a frame, with a schedule time zone, and a workflow that fails three scheduled runs in a row now pauses itself and tells its owner.
- 1da1843: Fabric Agent in Simple mode now loads the page and workflow tools it names, so "create a Workspace" no longer ends with "I don't have that tool".
- 1da1843: Harden Microsoft Graph pagination, local Git exclude updates, code-indexing temporary files, document parsing, OAuth error redaction, and integration logging against untrusted input.
- 1da1843: Simple mode now says when an open chat stays on the engine it was started on, such as a Direct chat left open after switching from Advanced, and offers a New chat button to use the Advisor.
- 1da1843: New and edited seeded skills now reach every environment, and a Fabric Agent request for a Workspace page no longer asks for write access to unrelated connected servers.
- 1da1843: A model response stopped part-way now records the input tokens the provider reported when it started, instead of zero, so usage and cost reports count stopped turns.
- 1da1843: Workspace pages can keep data, files and comments and read your accounts; Fabric Agent conversations get a history you can share.

## 1.16.23

### Patch Changes

- 163de8f: Agents reading a web page with the Scrape URL tool now use the organization's configured scraper provider (Firecrawl, Jina, Tavily, Exa or Cloudflare Browser Rendering) instead of only a Jina key.
- 163de8f: Agents searching the web with the Search Web tools now use the organization's configured search provider (Exa, Parallel, Tavily, Firecrawl or Jina) instead of only a Jina key.
- 163de8f: Organizations can now add Cloudflare Browser Rendering as a search provider with an account ID and API token, and single-page URL sources can use it to scrape pages that need JavaScript to render.
- 163de8f: URL context sources can crawl a path prefix with Cloudflare Browser Rendering: the crawl starts at the given page and follows its links under the same path, up to the page limit.
- 163de8f: Path-prefix website crawls now follow sub-page links written as bare `www.` text on https sites, instead of skipping them as links to a different site.
- 163de8f: Add a Request connection button to the Connections page so users can request an integration or MCP server that is not yet available.
- 163de8f: Living Memory sync can now name folders agents may write to, each opening a pull request or, by admin opt-in, pushing directly; writing comes later.
- 163de8f: Parlume speaks to meetings at 16 kHz, the rate Meeting BaaS's own speaking bot uses, and wakes when addressed by name at the start of a phrase.
- 163de8f: Parlume streams audio to the meeting bot continuously in real time, silence between replies, so Teams no longer garbles its voice from bursts and gaps.
- 163de8f: Parlume feeds meeting audio to the bot at twice real time, as Meeting BaaS's own speaking bot does, so the bot holds a full playback buffer.
- 163de8f: Parlume sends audio to the meeting bot only while it is speaking, removing a ~40 s delay that streaming silence between replies caused.
- 163de8f: Organization Firecrawl keys are now read only from the search provider settings; the retired organization-level Firecrawl key endpoints have been removed.
- 163de8f: Saving or removing a search or scraper provider API key now records an audit-log entry, and the masked key shown after saving a provider matches the one shown when the settings are reloaded.
- 163de8f: Re-syncing, retrying and rescheduling a URL context source now uses whichever search provider with scraping the workspace has enabled, instead of requiring a Firecrawl key, so sources added with Jina, Tavily, Exa or Cloudflare Browser Rendering keep working after they are added.

## 1.16.22

### Patch Changes

- 3923a89: Parlume replies play smoothly in meetings: the bridge now keeps half a second of speech queued at the bot instead of feeding it at exactly real time.
- 3923a89: The research agents' page-reading tools now ask websites for Markdown before HTML, so sites that serve Markdown to AI agents return a smaller, cleaner page, and a Markdown page reaches the agent unchanged instead of losing text that looks like HTML tags.

## 1.16.21

### Patch Changes

- fd90a35: Each Advisor chat answer now keeps a durable record of its token allowance: every model request it makes is reserved against the allowance before it is sent and settled to its reported usage after, so failed, retried or reconnected requests stay counted, and an answer that uses its allowance still ends with a written reply, sized to the tokens set aside for it and drawn from its most recent findings, and an invitation to continue in the same chat instead of a suggestion to start a new one.
- fd90a35: Atlassian connections now use Atlassian's Rovo MCP v2 server, adding Bitbucket support; existing Atlassian connections need to be reconnected.
- fd90a35: Voice and transcription now run only on your organization's own AI provider key, with a clear message when none is set.
- fd90a35: Scans and batch document generation pause when every shared ChatGPT plan is spent and resume after the reset, with Cancel and Run now on API billing.
- fd90a35: ChatGPT connection commands now target the same Fabric address as the page that displays them.
- fd90a35: Scheduled jobs, mentions, external agents, the public API and decision calls now run on your organization's shared ChatGPT plans.
- fd90a35: Scans, project setup, Atlas analysis and batch document generation now run on your organization's shared ChatGPT plans, never your own.
- fd90a35: AI actions you start yourself, like Update with context, roadmap recommendations and test-case drafts, now run on your ChatGPT plan.
- fd90a35: Simplify shared ChatGPT plan settings: one Serves choice per account, Advanced for headroom and fair share, and Stop sharing in place of Take back.
- fd90a35: Scan for topics runs on shared ChatGPT plans, and scans, setup, Atlas and batch generation wait for a plan reset instead of failing.
- fd90a35: Publishing drafts, newsletter sends, Glossy builds, scans, setups and other person-started AI runs now use the starter's ChatGPT plan.
- fd90a35: ChatGPT plan usage is now billed to the account that served each request, and a fallback model's usage limits are checked before it runs.
- fd90a35: Admins can let people's own AI work continue on API billing when every ChatGPT plan is spent, with clearer plan settings and connect steps.
- fd90a35: When no shared ChatGPT plan serves members, their AI requests now say so and point to Serves: Everything instead of "No AI provider configured".
- fd90a35: Leftover ChatGPT plan usage and model records of deleted users and organizations are now cleaned up automatically.
- fd90a35: Publishing drafts and other structured AI answers on a ChatGPT plan accept unused optional fields the model returns as empty (null).
- fd90a35: Connected ChatGPT plans now have a Test button that checks whether the plan answers, needs a reconnect, or has reached its usage limit.
- fd90a35: ChatGPT plan usage shows ChatGPT's own reported percent when available, and Fabric's estimate no longer blocks a member on its own.
- fd90a35: ChatGPT plan usage reports are stored before the Test button answers, and every source logs which usage headers arrived.
- fd90a35: ChatGPT plan usage estimates now weigh each model's share of the window and follow the reset time ChatGPT reports.
- fd90a35: Reset exhaustion, served models, subscription metadata, and last use when a different ChatGPT account replaces a personal connection, while preserving the state of the same account on reconnect.
- fd90a35: Hide integrations that have no working setup yet from the Connections page.
- fd90a35: Decision-model usage limits are now checked before every decision call, not only when a batch starts, so once a batch's recorded usage reaches a hard limit its remaining decision calls are refused.
- fd90a35: A new story's open questions or pending product decisions no longer put it on the Deferred delivery track.
- fd90a35: A scope boundary inside a story's use cases or requirements no longer parks the story on the Defer track.
- fd90a35: Uploaded files can now be downloaded exactly as they were uploaded: an OpenAPI or Swagger file on the Context tab downloads as its original file instead of a PDF of its text, and a document imported from a file offers that original file alongside its Markdown, PDF and Word exports.
- fd90a35: A ChatGPT plan request that was already running when its account was replaced or disconnected no longer records its usage limit, model list or subscription details against the new account.
- fd90a35: Hard AI usage limits are now checked before each request a chat, agent run or batch makes to its language model, not only when it starts, and when a limit is reached partway through a direct chat reply, the chat keeps the text already written and shows the usage-limit notice.
- fd90a35: Atlassian connections now find your Atlassian site automatically, so choosing a Jira project and adding Confluence pages as context work reliably.
- fd90a35: The MCP gateway's tool list now marks only tools that write as needing runtime authority, matching the check a call actually goes through, and reports approval as `providerAuthorityStatus` because it reflects any approved grant for the provider rather than a promise for that tool.
- fd90a35: MCP gateway clients that cannot take the full tool list can connect with `?mode=discovery` to see three tools that search for, describe and call the gateway's tools instead.
- fd90a35: MCP gateway tools from a connection whose name starts with "Fabric" can now be called, and a connection named "Fabric" gets its own prefix instead of sharing the name that selects the platform tools.
- fd90a35: The organization-wide MCP gateway now accepts a `servers` URL parameter, such as `?servers=fabric,linear` or `?servers=fabric,fizzy:fizzy_get_cards`, so a client can choose which Fabric platform tools, connected servers and individual tools it sees, and a call to a tool outside that choice is refused.
- fd90a35: The MCP gateway's Fabric tool definitions are now about 47% smaller, so MCP clients that resend them with every request spend fewer tokens per turn and stay within client tool-definition limits.
- fd90a35: When an MCP connection is renamed, added, removed, enabled or disabled in a way that changes its gateway tool names, the MCP gateway now lists and routes tools by the new names on the next request, instead of keeping the old names for up to five minutes.
- fd90a35: MCP servers connected with OAuth now stay connected more reliably: Fabric alone refreshes each connection's access token, so a server that rejects an expired token no longer triggers a second, competing refresh that could force a reconnect, and Google Drive's access token is now refreshed by Fabric before it expires.
- fd90a35: Expired MCP OAuth sign-in states and expired MCP client sessions are now purged hourly by a Temporal schedule in every deployment, instead of only by a Vercel cron.
- fd90a35: Remove the Fabric entry from the MCP registry in Connections and show its endpoint in the Connections guidance.
- fd90a35: The "Document search needs an AI provider" notice no longer shows when an embeddings-only key already serves document search.
- fd90a35: Atlas and project setup now pause for a ChatGPT plan reset and resume; scheduled jobs wait or skip cleanly instead of failing or losing work.
- fd90a35: Work the ChatGPT plan refused is retried after the reset, without failure emails, and AI usage and agent labels read correctly.
- fd90a35: A PM sync that finishes late no longer overwrites the status of a newer sync of the same item, and a ticket that was created in the PM tool but could not be linked is now reported as a failed sync instead of being retried into a duplicate.
- fd90a35: A batch or automatic PM sync that finishes after you retried an item no longer overwrites that retry's pending status, so the item shows the retry's own outcome.
- fd90a35: Syncing many stories to a PM tool no longer creates a second ticket for a story when an earlier create was not confirmed, and no longer replaces a story's link to another PM tool with a new ticket.
- fd90a35: Syncing a single story or bug to a PM tool (Sync now, retry, auto-push or an applied backlog proposal) no longer creates a second ticket when an earlier create may already have reached the PM tool without being linked; the item is marked as a failed sync that asks you to check the PM tool, and Unlink & re-create makes a new ticket when none exists.
- fd90a35: When Fabric could not confirm that a story, bug or test case was created in your PM tool, you can now link it to the item that was created with the new Link to existing item action, instead of making a second item with Unlink & re-create.
- fd90a35: Syncing a test case to a PM tool no longer creates a second PM item when an earlier create was not confirmed, and a test case whose earlier create may already exist now offers Unlink & re-create.
- fd90a35: A PM sync whose start timed out but actually went through no longer shows as failed while it runs, a late failure no longer overwrites a newer sync attempt, and syncs left pending now give up after about an hour in every deployment.
- fd90a35: Deferred items explain why their type can't change, templated stories no longer auto-defer, and code-index embeddings show in AI Usage.
- fd90a35: Document generation and the AI's project context use your connected sources again when the project's repository has been code-indexed.
- fd90a35: Generated documents and task-agent runs now draw on the messages captured from your monitored Teams and Slack channels.
- fd90a35: Keep ChatGPT plan credentials consistent when reconnecting, refreshing, disconnecting, or moving an account at the same time.
- fd90a35: Atlassian project management and Confluence page selection work with Atlassian's Rovo MCP v2 tools.
- fd90a35: Short posts no longer come back empty when the bound prompt asks for a Markdown document, and an all-empty answer now asks you to add context.
- fd90a35: Pushing stories to Jira, pulling updates from Jira, and testing the Jira connection from project settings now work with Atlassian's current connection.
- fd90a35: The engagement profile metadata row (Delivery Track, Estimate Confidence) can now be collapsed and expanded without entering Focus Mode. It starts collapsed by default, and Fabric remembers your choice in your browser.
- fd90a35: Keep reconnected ChatGPT plans active when an earlier token refresh reports a delayed failure.

## 1.16.20

### Patch Changes

- bb63a9f: Fabric now uses the AI SDK's current decision API, and OpenAI GPT-6 Luna Decisions is the default decision model for organizations that have not chosen one, with TypeSafe AI Jev still selectable in organization AI model settings.
- bb63a9f: Cut the cold start of the API function: module routers and the REST surfaces load on demand, and the proxy no longer initialises App Insights.
- bb63a9f: Browser test runs now enforce request deadlines independently of the transport and report navigation timeouts without raw browser call logs.
- bb63a9f: Pick a ChatGPT plan model per chat in Advisor and ⌘J, plan defaults move to GPT-6.1 Sol and GPT-6 Luna, and embeddings-only keys work end to end.
- bb63a9f: Shared ChatGPT plan accounts can now run meeting sync and Slack/Teams channel monitoring for their organization.
- bb63a9f: Members can share their own ChatGPT plan with an organization and take it back without signing in again; settings navigation hints at more below.
- bb63a9f: ChatGPT plans recognize one account across sign-ins, run on Sol and Luna by default, and show members the plan that serves their work.
- bb63a9f: Organization admins choose which ChatGPT subscription model runs each kind of work, and members see that choice when they connect a plan.
- bb63a9f: Shared ChatGPT plans get a unified AI Models page, fair-share caps, reconnect alerts, learned window budgets and clearer spent-plan messages.
- bb63a9f: Shared and personal ChatGPT plans now show their tier and paid-until date even when a token refresh brings no new ID token.
- bb63a9f: Claude Haiku 5.5 is now available in AI model settings through Anthropic, Vercel AI Gateway, OpenRouter, AWS Bedrock and Databricks.
- bb63a9f: `fabric instructions init` names each project's MCP server `fabric-<project id>` for every coding tool, keeps existing setups working, and never stops on a server it didn't create.
- bb63a9f: Sequential Thinking and Memory MCP servers are no longer listed in Connections or the MCP registry; existing configurations keep working.
- bb63a9f: AI decision calls now emit OpenTelemetry spans and metrics for latency, model, confidence and fallback outcome, without recording prompt or decision content.
- bb63a9f: PDF and Word downloads of documents now draw Markdown tables as tables, with a header row, instead of printing each row as raw text.
- bb63a9f: ChatGPT plan follow-ups: clear spent-plan messages, safer embedding model changes, optional plan type, and a CLI connect fix.
- bb63a9f: Fix `instructions init --clone` on GitHub-backed projects by forwarding gzip-encoded Git fetch requests, and log why the Git transport returns 503.
- bb63a9f: Keep agentic QA browser redirects within the selected environment and screen every network hop. Report skipped interactions and blocked navigation with their actual reasons instead of allowing misleading passes.
- bb63a9f: Update handlebars to 4.7.10 for two critical template-compilation advisories (GHSA-8r5x-fm3f-whwj, GHSA-p8wg-vrv2-v86f).
- bb63a9f: Hide rarely used and local-only MCP servers (such as Fetch, Time, SQLite, Puppeteer, Brave Search and Google Maps) from Add from Registry.
- bb63a9f: Coding Instructions: Close no longer fails while a pull request is being opened, and suggestion cards update within seconds.
- bb63a9f: The coding-instructions hook now ends within its deadline, fast-forwards past line-ending-only rewrites, and takes about 2 s when current.
- bb63a9f: Coding Instructions: each suggestion in Your proposals settles within seconds of its pull request opening or closing.
- bb63a9f: Coding Instructions: Your proposals refreshes each suggestion as soon as its branch's pull request opens or closes.
- bb63a9f: Fixes from a full Coding Instructions and Living Memory QA pass: MCP knowledge search works again, tighter MCP, CORS and OAuth, and many UI fixes.
- bb63a9f: Coding Instructions: a rename stays on the file without flashing AGENTS.md, Close works right after Suggest, and dialogs no longer overflow.
- bb63a9f: Coding Instructions: closed pull requests are classified from one evidence step, and direct repository reads share one authorization path.
- bb63a9f: The Coding Instructions file tree now scrolls inside its own box and stays beside the open file, and the tab makes fewer redundant reads on load.
- bb63a9f: Coding Instructions tab opens faster on large repositories, the MCP instruction list is paged, and the checkout check now matches the CLI's definition of clean.
- bb63a9f: Coding Instructions says it is withdrawing changes when no pull request exists yet, and Living Memory's indexing line updates every few seconds.
- bb63a9f: MCP gateway: connected-server tools need the right scope, delegated agents get read access only to tools a server declares read-only, and consent says exactly what it grants.
- bb63a9f: Upgrade Next.js to 16.3.8 for the image-optimization server-side request forgery advisory (GHSA-cjq9-62q9-8jv4).
- bb63a9f: The Internal Analysis tab now shows a Proposal's new analysis as soon as it is ready, without reloading the page; PDF downloads keep a table's header row with its first row and repeat it on each page, and draw symbols such as ≥ and → legibly; the prompt editor saves exactly the text shown in its plain view; and setting a prompt with no content as a default explains why it is not possible.
- bb63a9f: Organizations can now generate a client-ready Proposal in one step: its sections appear as they are written, visuals are added in the same run, and a separate Internal Analysis with severity and type for each finding is shown to organization members only, behind a new per-organization setting.
- bb63a9f: PDF and Word downloads no longer turn a horizontal rule into an empty bullet, a PDF heading moves to the next page with the start of its section instead of being left at the foot of a page, and a Proposal's Internal Analysis tab says its new analysis is on the way between the end of a generation and the analysis appearing.

## 1.16.19

### Patch Changes

- 436db8c: In Orchestrator mode, the Advisor no longer asks which company is meant when an organization member asks about "our company"; it searches the organization's company context directly.
- 436db8c: The Advisor now knows which organization it works for and can search the organization's company context when a member asks about the company, naming the sources it used.
- 436db8c: The Advisor's session review now reads only your own conversations, as the app shows them, instead of every member's conversations in the organization.
- 436db8c: When the Advisor refuses the first message of a new chat because another message in that conversation is already being answered, the refused message is no longer left saved in the conversation, so it no longer reappears after a reload or in later answers' history.
- 436db8c: Pressing Stop in the Advisor now also stops a Fabric AI web search, page scrape or pattern that is already running, instead of letting it finish or retry through a fallback.
- 436db8c: Stopping an Advisor chat now also stops the lookups it runs while answering (finding tools, agents and integrations, searching workspace documents, project context, Teams messages and Databricks knowledge, and loading the Advisor's memory): once the stop is recorded, each further model, embedding or Databricks search request they make is refused before it is sent, one already sent is cancelled when the stop reaches the worker, and a stopped lookup ends the turn as stopped instead of being handed to the Advisor as an empty or failed result.
- 436db8c: Pressing Stop in the Advisor now also stops a Planner chat, including while it is still planning, and the stopped message is shown as cancelled rather than failed.
- 436db8c: Saving an Advisor answer no longer overwrites messages and answers that another open tab saved in the same conversation.
- 436db8c: Upgrade authentication with compatible agent registration, resource-bound OAuth grants, and explicit authenticator enrollment.
- 436db8c: The Workflow Template, CUGA and Agent Builder Sidekick chat boxes now grow with what you type, up to a maximum height, instead of staying at their starting height and scrolling a long message inside a small box.
- 436db8c: Members can connect their own ChatGPT plan with `fabric connect chatgpt` and run their own AI work on it, behind an organization flag.
- 436db8c: Organizations can share ChatGPT plan accounts for background jobs and members without a plan, behind the CHATGPT_PLAN_POOLING flag.
- 436db8c: Company context: a website's first crawl shows how many of its pages are done, and the list keeps updating until the crawl finishes.
- 436db8c: Adding a website to company context no longer offers the Live refresh option, which never re-fetched a company website and behaved like Once; choose Once, Daily, Weekly or Monthly instead. A company website saved earlier with Live now shows "No automatic refresh", which is how it behaves. Project context sources keep the Live option.
- 436db8c: Cursor can now sign in to Fabric's MCP gateway: its OAuth callback is accepted at client registration.
- 436db8c: Cursor's MCP sign-in no longer fails with a server error: the database accepts its OAuth callback like the API does.
- 436db8c: The database change that lets Cursor sign in now applies under the normal migration role instead of failing on environments where a person installed the OAuth trigger.
- 436db8c: Read repository coding instructions directly from Git with native commit history and pull request links, preserving existing checkouts and local changes during agent setup.
- 436db8c: Google Drive integration settings now display a notice explaining that Google Drive access requires Google verification.
- 436db8c: Feature and bug drafts now follow the selected prompt's structure instead of drifting into short placeholder drafts on some models, and drafting no longer fails on OpenAI, Groq and Cerebras models when a response field is optional.
- 436db8c: Coding Instructions: direct repository reads cache commit-addressed answers and run their provider calls together, so repeat views stop re-asking the provider.
- 436db8c: Coding Instructions: the session hook fast-forwards like git pull --ff-only, closed Azure DevOps suggestions settle at once, and editors get a current/behind verdict.
- 436db8c: Coding Instructions: expired sign-ins offer Reconnect, Azure DevOps commits offer Compare and Revert, and the session hook updates on its first run.
- 436db8c: Keep the Coding Instructions proposals dialog and header in step with the repository after Refresh, external pushes and commits.
- 436db8c: Load the Coding Instructions tab faster by starting its repository reads earlier and deferring the commit list.
- 436db8c: MCP OAuth credentials are now bound to the authorization server that issued them, so a refresh token, client secret or authorization code is never sent to a server an MCP server names later.
- 436db8c: Describe native repository commits and pull requests without promising a copied snapshot or scanning stage. Preserve the existing wording for uploaded snapshots.
- 436db8c: Prepare OAuth storage for the authentication upgrade and reject revoked or proof-bound tokens on bearer endpoints.
- 436db8c: Refreshing an open coding-instructions proposal branch now performs one bounded, authorized provider status check and immediately reloads the branch view.
- 436db8c: Restore sign-in and session checks by matching the username plugin to the existing user schema.
- 436db8c: Refreshing an instruction suggestion or its branch now settles a closed or merged pull request immediately instead of waiting for the scheduler.
- 436db8c: Refreshing a closed or merged instruction suggestion now settles it within seconds; the settlement wake no longer stops before it starts.
- 436db8c: Explain the separate repository-read capability required for native Git setup in CI. Preserve the MCP key's instruction scopes and guide headless users to the existing API key settings without widening viewer permissions.
- 436db8c: Restore coding-tool setup and file actions for Git-backed instructions served through Fabric, preserve existing checkout changes, and improve download performance and cancellation.
- 436db8c: The Fabric SDK, SDK MCP server and integration packages are now built with tsdown instead of tsup, with the same entry points, exports and ES2015 output; `@fabricorg/sdk-mcp` also exports its `FabricLike` client type.
- 436db8c: Image processing now uses sharp 0.35.5 and the MCP command wrapper uses shell-quote 1.12, picking up fixes for a high-severity librsvg vulnerability and a critical command-injection advisory in `quote()`.
- 436db8c: Website sources no longer lose an indexed page when its scrape fails during a refresh; the page is kept, marked as failed with the reason, and recovers on the next successful fetch.

## 1.16.18

### Patch Changes

- 044fa84: Azure DevOps connections with an expired or invalid personal access token are now reported as rejected credentials everywhere they are used, instead of being accepted as valid or failing with a parse error.
- 044fa84: When the Advisor stops because it ran out of steps rather than tokens, the notice now says it reached its step limit instead of its token budget, and no longer points to Billing settings. The token budget notice now shows its usage as a whole percentage.
- 044fa84: Stopping an Advisor chat now stops its work: once the stop is recorded, no request to the Advisor's chat model, its image generator or a delegated agent starts unless its check passed just before the stop was recorded (at most one such request for each call in progress), and every request in progress, that one included, is cancelled when the stop reaches the worker; Stop also works before the response has started, and the message is shown as stopped rather than failed or completed.
- 044fa84: The Advisor keeps its system prompt the same across the tool-calling steps of one answer, so AI providers can reuse their prompt cache, helping lower the cost and latency of multi-step answers.
- 044fa84: Resetting the Fabric Agent drawer's conversation now keeps the project attached, so the next message still gets the project's documents, roadmap and repository tools.
- 044fa84: The Fabric Agent chat box now grows with what you type, up to a fixed height, instead of staying two lines tall and scrolling inside a narrow box.
- 044fa84: Code indexing no longer stays on "Indexing…" after its run has stopped, and failed file summaries are retried and reported.
- 044fa84: The repository browsing tool now lists large repositories in pages of a fixed number of entries, so an assistant that requests several pages at once no longer skips files between them. Very long file paths are shortened in the listing instead of hiding the rest of their repository.
- 044fa84: The Context tab's stalled-source banner now names the stuck sources, jumps to them and offers Retry, and no longer fires for live integrations.
- 044fa84: The Connections page now explains that external tools can reach Fabric through the Fabric MCP with an API key, and the Add connection menu links to API key creation.
- 044fa84: Preserve existing Git checkouts during agent setup, report incomplete cloning and MCP registration, support coding-instruction snapshots above 50 MiB with streaming exports and bounded downloads, show one current progress display per repository sync, and organize commit history into a searchable list with selected-commit details and on-demand comparison. Repository syncs now verify and promote source bytes without a content-secret scan while uploads, edits, and proposals retain it; filename, path, size, hash, and `.fabricignore` validation still apply. Large repository finalization has its own longer activity budget and stops durable work when Temporal cancels an attempt. Normal missing-object metadata probes no longer open the storage circuit breaker.
- 044fa84: Reading a file from GitHub or GitLab without naming a branch now reads the repository's default branch instead of assuming `main`, so repositories whose default branch has another name no longer fail.
- 044fa84: Keep project discovery, scope intake, meeting operations, and ingestion progress updates responsive while bulk context indexing is busy.
- 044fa84: Fix dependency vulnerabilities in Git command handling, GraphQL merging, proxy trust, and indexed source maps.
- 044fa84: Keep document generation responsive during background indexing by reserving separate activity queues for generation, including its awaited document embedding, and background project embeddings while retaining workers for previously scheduled work.
- 044fa84: MCP servers that can only read data, such as Figma, now show a Read-only badge with a tooltip explaining that agents can't make changes through them.
- 044fa84: A sandbox session that clones a repository without naming a branch now checks out the repository's default branch instead of assuming `main`, so repositories whose default branch has another name no longer fail to clone.
- 044fa84: A story task agent no longer stops the whole task when several tool calls it made together in one step all fail; it now stops only after five steps in a row in which every tool call failed.
- 044fa84: A story task agent that recovers from every failed tool call, by using the same tool successfully in a later turn of the agent's work, is now reported as completed instead of failed, even when the task produced no pull request, issue or document.

## 1.16.17

### Patch Changes

- 88b322e: Azure DevOps: setup finds the project from a legacy visualstudio.com remote, and the Commits view offers Revert and Compare.
- 88b322e: The chat Advisor in a project now has the repository readers `code_tree`, `code_file_get` and `code_search` from its first step, and tool search no longer hides Fabric AI tools from a chat with MCP servers assigned, so it reads the project's connected repositories instead of falling back to other integrations.
- 88b322e: When one tool keeps failing, the chat Advisor now answers from what it has already gathered and says which tool failed and why, instead of ending the reply with only an error.
- 88b322e: The chat Advisor can now read long project documents and large repository trees page by page, reports a denied or failed repository read as such instead of "not found", keeps a loaded skill's instructions for the whole answer, and tells the model when a repeated lookup returned nothing new.
- 88b322e: Preserve an AI agent's configured Project Context and tool bindings when opening its chat or selecting it in the shared agent picker, including restored selections and inherited retrieval capabilities.
- 88b322e: Open dedicated agent chats with their selected version instead of an unrelated saved agent selection, and refresh agent lists after saving or creating an agent. Show the version used in chat and indicate when a newer version is available.
- 88b322e: AI features such as workflow generation, task generation, description refinement, project setup and document indexing now run only on the AI provider of an organization the caller belongs to, using the project's own organization for project actions, and the Fabric Code completion endpoint refuses an organization the key's user has no tie to.
- 88b322e: AI text, workflow and PRD generation requests now record one usage entry per call instead of two, so AI usage history, estimated cost and AI usage limits count each of these calls once.
- 88b322e: Estimated AI usage cost no longer double-counts Anthropic prompt-cache tokens, and new AI usage records include prompt-cache tokens in their input totals regardless of which runtime made the call.
- 88b322e: Agents running on a direct Anthropic connection no longer record one extra output token for every streamed reply in AI usage history.
- 88b322e: Authentication now runs on Better Auth 1.6.33, which validates the Origin header on cookieless magic-link sends and marks session responses `Cache-Control: no-store`.
- 88b322e: Limit deeply nested brace and parenthesis patterns in the shared braces dependency to prevent call-stack exhaustion during parsing, compilation and expansion. Harden multipart parsing against prototype-named header crashes and oversized-boundary CPU loops by updating the shared Busboy dependency.
- 88b322e: Verify inbound Slack and Telegram channel webhooks only with the deployment's own signing secret, so a secret saved on one organization's connection can no longer decide which messages are accepted for every organization. Slack events are verified only with the deployment's `SLACK_SIGNING_SECRET`, and Telegram webhooks are now rejected in production until `TELEGRAM_WEBHOOK_SECRET` is configured.
- 88b322e: `init` no longer runs Codex's add where it would wait for a browser, and tells a rerun that a registered server may not be signed in.
- 88b322e: Coding-instructions setup works from the one npx line alone: the session hook runs a kept copy of the CLI, and every printed command is runnable.
- 88b322e: The CLI copy a session hook runs now updates itself once a day from its own deployment, and printed remedies are the short npx line.
- 88b322e: `fabric auth logout` takes `--base-url`, so a person signed in to two deployments can sign out of one.
- 88b322e: The npm CLI signs in through the browser like the served one, and `instructions init --clone` makes the same clone as `git clone`.
- 88b322e: Doctor and sync print repair commands that paste into PowerShell, cmd.exe and Git Bash on Windows.
- 88b322e: Repository code search in the assistant and the document editors now reports a denied, rate-limited or failed search as a failure instead of as no matches, so a failed search no longer tells the model that the code does not exist.
- 88b322e: The chat Advisor can show a large repository's top-level folders without paging through every file, because the repository listing tool now accepts a depth and gives each folder that has entries below it a count of them.
- 88b322e: A document written by hand can now leave Draft: the editor's Save completes a draft that has content, and the Documents tab offers Mark as complete.
- 88b322e: The Connect your coding tool dialog is redesigned: pick a tool from logo tiles and follow numbered steps, with one copyable command per setup.
- 88b322e: Agent sign-in no longer ends on "refused to connect", upload-project hooks stay quiet when nothing changed, and Azure DevOps git sign-in advice works.
- 88b322e: Small files in the Add Context and Workspace document upload lists now show their size in bytes or kilobytes instead of "0.00 MB".
- 88b322e: Streamed Claude calls served through Databricks now record their prompt-cache reads and writes even when the stream's final usage report leaves them out, so a cached prompt is no longer charged at the full input rate in AI usage cost estimates.
- 88b322e: A document card now opens on a click or tap, shows its action buttons on tablets and phones, and the Overview's pipeline rows link to their documents.
- 88b322e: On a tablet or phone, a long document title now ends with an ellipsis inside its card instead of running under the Active badge.
- 88b322e: The feature and document editor assistants now report a repository read the provider denied, rate-limited or failed as a failure, instead of as a missing file or an empty directory, whenever the web app supplies the reason.
- 88b322e: Integration connections now stay private by default, with explicit organization sharing and approved API executions that retain the original requester and selected connection.
- 88b322e: GitHub connection tests now renew expired OAuth tokens automatically, distinguish authorization failures from temporary outages, and offer direct reconnection when authorization must be renewed. Saved connections show that access needs checking until a successful test confirms it, and GitHub reconnection automatically verifies the renewed authorization.
- 88b322e: Codex can sign in to the MCP gateway, a revoked sign-in is told to sign in again, and two projects of one name get different editor server names.
- 88b322e: GitHub token refresh no longer uses another organization's or user's stored OAuth app credentials when the caller has no configured app.
- 88b322e: Your GitLab connection is now kept in one place per organization, so a token refresh, reconnect, personal access token or disconnect applies to project management sync, the GitLab MCP servers, GitLab workflow steps, agent GitLab tools and the GitLab repository pickers. Requests made with a connection to a self-hosted GitLab instance go only to that instance, and a GitLab address that is not https or that points at a loopback, private, link-local or cloud-metadata host is refused instead of being contacted. Workflow GitLab steps always run on the acting person's own GitLab connection, never on another member's. A GitLab connection stays personal: it is shown as one that cannot be shared with the organization, and a request to share it is refused. Connecting a repository to a project no longer replaces your own GitLab connection. A project's GitLab project-management selection now remembers which GitLab instance it was chosen on, and someone whose GitLab connection is on a different instance is told so instead of reading or writing an unrelated project there, whether the call would go through GitLab MCP or the GitLab API.
- 88b322e: A GitLab data connection no longer keeps its own copy of a GitLab token: a sync now uses the GitLab account of the person who starts it, sends requests only to that account's GitLab instance, and stops with a clear message when that person needs to connect GitLab.
- 88b322e: Your GitLab sign-in is now kept only in your GitLab connection: the old copies of GitLab tokens and personal access tokens stored with GitLab MCP server settings are moved into your GitLab connection or removed, and a copy left from an earlier version no longer counts as a connection anywhere in Fabric.
- 88b322e: Your GitLab connection now shows the same status everywhere (connected, needs reconnecting, or not connected), and disconnecting it from any screen disconnects it everywhere, including from the project-management picker, agents and the MCP server tiles.
- 88b322e: Coding Instructions no longer sticks on "Checking your upload" when storage is unreachable, and a stuck upload can be discarded from the tab.
- 88b322e: One `fabric instructions init` sets a repository project's checkout up: it finds the project, signs in, and writes each coding tool's hook.
- 88b322e: On a project whose coding instructions come from a repository, the tab now commits to the branch, lists its commits, compares them and reverts one, as in git.
- 88b322e: Coding instructions synced from a repository can be committed to the synced branch, with its history, a commit diff and a revert, as in git.
- 88b322e: Uploaded coding instructions can be moved into a repository as one pull request, and the tab follows the move until the project switches over.
- 88b322e: An upload-backed project's coding instructions can be moved into a repository folder as one pull request, and the project syncs from that folder once it is merged.
- 88b322e: Coding instructions resolve a git checkout to its project, report each repository's clone URL and sync state, and sync automatically by default.
- 88b322e: Connect a coding tool with one line per tab, run from the deployment's own CLI, and a Coding Instructions tab that states its sync state.
- 88b322e: Coding Instructions: truthful sync copy, a clearer way to sync the repository root, and no stale commit notice or foreign-checkout sync fix.
- 88b322e: Redesign the Coding Instructions tab: labelled status facts, changes marked in the file tree, left-out files on request, and a tidier file header.
- 88b322e: Background workflows and agents stop using an MCP connection as soon as its owner leaves the organization or loses the role that allows the action, instead of continuing until the connection is deleted.
- 88b322e: MCP tool calls, MCP App resources, and the Fizzy board and column pickers now check that you are still a member of the organization, and that your role there allows the action, before they use one of your MCP connections.
- 88b322e: Connecting an agent from a project now signs it in for that one project only, with no organization or project to pick.
- 88b322e: The CLI signs in for one project and `init` registers that project's MCP server with Claude Code and Codex.
- 88b322e: Project features use the project's own organization for AI providers, embeddings, crawls, security scans and automation triggers, and reject a request that names a different organization; organization-level AI and provider settings now check the caller's role in the organization the request names.
- 88b322e: The Roadmap now opens in the Plain layout with the newest work items first and the Size field hidden, for anyone who has not saved a view for that project.
- 88b322e: In-app AI calls and agents now share one implementation of the Databricks Model Serving compatibility handling, so a fix to how Databricks requests or streamed responses are adjusted applies to both at once.
- 88b322e: Add project knowledge search to the MCP gateway, returning ranked excerpts from features, authored documents, and available context sources within a response byte budget.
- 88b322e: Tool search no longer offers a tool that the chat has turned off when it answers from its in-memory index, which it uses for quick keyword matches and when the vector search is unavailable.
- 88b322e: A manual instructions check in a repository checkout no longer says to take a copy, and Commits names a synced folder that is gone.
- 88b322e: Native Windows workers now report forward-slashed code-index secret-scan paths and kill a runaway git process together with its helpers.
- 88b322e: The chat Advisor can read a project's connected repositories with `code_tree` and `code_file_get` again, and knowledge search works again for people with a GitHub data connection, because the background worker now loads the integration code those steps need.

## 1.16.16

### Patch Changes

- 75707ae: LangGraph agents now retry gateway outages, overloads and connection timeouts instead of failing the request outright.
- 75707ae: The prompt enhancer and project document assistants now report authentication, permission and other permanent provider errors immediately instead of retrying them several times first.
- 75707ae: Update the Aspire AppHost to 13.6.0, adding dashboard run history that survives AppHost restarts and higher telemetry limits for local development.
- 75707ae: Organization admins can now build a company context in organization settings — files, pasted text and websites about their own company — and Proposal and Business Case generation draws on it alongside the project's context, with a notice in document creation when it is still empty.
- 75707ae: Structured AI features such as story maturation seeding, background re-analysis and delivery-track classification now work when an organization selects Claude Sonnet 5.5, Opus 5.5, Fable 5.1 or Mythos 5.1 on Databricks, instead of failing because Databricks cannot serve structured output to those models.
- 75707ae: Images uploaded into a document or a story description no longer show "Image unavailable" once their storage link is more than an hour old, including after the image is resized or captioned.
- 75707ae: Delivery track, estimate confidence and readiness details are now hidden in Focus Mode on feature pages to reclaim vertical screen space for the specification editor.
- 75707ae: Connecting or disconnecting GitLab, GitHub or another OAuth integration no longer overwrites or removes the organization's saved OAuth app credentials, so the OAuth connect option stays available instead of falling back to the personal access token form.
- 75707ae: Coding Instructions checks large uploads and repository syncs several times faster by overlapping each file's storage round trips.
- 75707ae: Changing one Coding Instructions or Living Memory file now processes one file, and coding agents sign in through the browser, with no API key.
- 75707ae: Coding Instructions and Living Memory syncs now judge long paths inside ignored folders correctly, show translated failure messages, and state over-limit sizes so they visibly exceed the limit.
- aa9afe2: Coding Instructions and Living Memory repository syncs are faster on hostile input, hide their data from organization members with no project tie, and report failed syncs with the exact limit they hit.
- 75707ae: Uploads and syncs show exact per-file progress, and concurrent publish, retry, delete and sync actions are now race-safe.
- 75707ae: Several simultaneous uploads to one project no longer time out; version numbers are allocated without waiting on a lock.
- 75707ae: Consolidate the Project Settings Knowledge tab layout into a consistent vertical stack, removing unbalanced negative space on large displays.
- 75707ae: In an organization, the task agent's GitHub repository clone, the GitHub and Microsoft Teams tools offered to agents and the orchestrator, GitLab project-management sync, and an agent's newly connected OAuth knowledge sources now use only the acting user's own connection, never a teammate's.
- 75707ae: Parlume now receives raw meeting audio and transcribes it with Deepgram Flux on Cloudflare Workers AI, so its spoken replies are played into the Teams meeting; transcription is recorded in the project's AI usage.
- 75707ae: Parlume's spoken replies are now played into the Teams meeting through the bot's own audio input instead of being sent to the transcription stream, where they were never heard.
- dd563c9: A Parlume session whose bot has already left the meeting now finalizes at the next access check when no transcription stream is open, instead of waiting for the four-hour cap.
- 75707ae: Parlume now speaks through the organization's AI Gateway, falling back to its OpenAI key, posts a reply to the meeting chat when it cannot be spoken, recognizes its name however transcription spells it, and records a stop or idle leave as a normal end.
- 24884bc: Parlume gets a dedicated project page for invitations, live status, sessions, requests, and spend. A session now ends on its own when the bot is removed from the meeting or nobody has spoken for three minutes, and records why it ended. Parlume spend is attributed in project AI usage, and every step emits a structured log event.
- 76f9746: Listing a project's Parlume sessions now finalizes any session that outlived its hard stop after the meeting provider reported its bot gone, so a lost bridge alarm no longer strands a session.
- 24884bc: Parlume now waits for the requester to finish speaking before answering, so a request split across transcript segments is no longer cut off by its own continuation. Only speech while Parlume is audible interrupts it, and live transcription recognizes the Parlume name.
- 75707ae: Parlume now answers spoken requests: meeting turns run on the worker's chat queue instead of a queue nothing served, the wake phrase accepts the spellings live transcription produces for "Fabric" and "Parlume", and both names are boosted in transcription.
- c9c187f: Parlume's meeting-provider usage row now ends at the moment the bot left the call rather than at finalization, and meeting-notes usage carries the session id so per-meeting spend is complete.
- 75707ae: Bump the pinned pnpm from 11.25.0 to 11.28.2.
- 75707ae: Reject dependency versions published without the provenance or trusted-publishing evidence that earlier releases carried, a possible sign of a hijacked maintainer account.
- 7df8ed5: Release preparation now supports automated validation and authorization of private staging batches before public publication.
- 75707ae: Chat, the orchestrator and document generation no longer give the AI model instructions that contradict each other or name tools it was not given, so answers follow the persona, tools and document rules that actually apply.
- 75707ae: A regenerated document's version history now names the prompt version that actually wrote it, and the document editor's prompt picker keeps showing the default prompt and binds its newest version when that prompt is bound at more than one level.
- 75707ae: Fix data analyst startup when bundled dependencies load Node.js built-in modules.
- 75707ae: Disconnecting GitLab from the workflow integration settings page now fully disconnects your GitLab connection, including the official GitLab MCP server, instead of leaving GitLab tools working, and removing a connection there no longer deletes the stored OAuth app credentials.
- 75707ae: The document and story breakdown assistants now ask the model to try again when it returns a document in the wrong format, instead of saving it as a successful edit.

## 1.16.15

### Patch Changes

- a46bf49: Saving, changing or deleting an AI provider configuration is now recorded in the audit log, without the API key or client secret.
- fe74a27: Azure AI Foundry can now be connected in AI Providers settings, including project /openai/v1 endpoints, and Test Connection checks your deployment.
- 9224661: Azure AI Foundry accepts any of its endpoint URLs, including a copied request URL, and AI agents now use the same Azure endpoint handling as chat.
- 55af83d: Embeddings now work when Azure AI Foundry is configured with a project endpoint, and Test Connection names deployments that cannot serve chat.
- cb4082e: Update brace-expansion and engine.io to releases that fix newly published high-severity advisories.
- 9cd51fb: Measure root locale and server startup time to identify slow catalog responses on staging.
- 586ca4e: Claude Sonnet 5.5 is now available in AI model settings through Anthropic, Vercel AI Gateway, OpenRouter, AWS Bedrock and Databricks.
- 33f9038: Preserve error names and redacted error messages in exported console telemetry so failed MCP calls retain useful diagnostic details.
- f95a263: Repository code indexing no longer fails, or stays stuck as "indexing", when a different worker picks up the job between cloning a repository and scanning it.
- 2e74d25: Re-indexing a repository no longer lets the replaced indexing run overwrite the new run's result: a late write from the superseded run can no longer mark a finished index as failed, reset it to indexing, or close the new run's Job Hub entry.
- d601b49: Repository code indexing now reconstructs and scans the pinned repository inside each processing activity, so changing workers no longer loses the checkout or file manifest during indexing.
- cffbfea: Once a synced version's checks are retried and it publishes, the Coding instructions sync line reports the publication instead of a red failure.
- 09383cf: Coding instructions can now retry a version whose checks could not finish, including in repository mode, and a failed sync names the limit it hit.
- b8bbeab: The coding instructions upload names an oversized file before uploading, sizes read as "5 MB", and a retried check no longer looks failed.
- 8d48e53: The Temporal worker can now be limited to a subset of its task queues, so CPU-heavy repository analysis and code indexing can run in a separate worker process and no longer stall every other background job while they work.
- 32fa005: Restore document LLM evaluation metrics for current AI SDK model implementations and make GPT-6 Luna selectable for document evaluations.
- 0f90b4f: Update fast-uri to 3.1.8, which fixes inconsistent host case normalization for percent-encoded hostnames (GHSA-hrr3-gc8f-f4qj).
- 4acbf86: Requests to Claude Sonnet 5 and 5.5, Opus 4.7, 4.8, 5 and 5.5 through Vercel AI Gateway, OpenRouter or Cloudflare AI no longer send a temperature, top-p or top-k value, which those models reject.
- bcd11c3: Restore keyboard focus after closing Parlume invitations, improve mobile dialog controls and project action layout, and keep tooltips stable when text resizes.
- 3764980: Bound the GitHub workflow-integration token refresh so a stalled exchange can no longer outlive its refresh lock and strand a rotated refresh token.
- d245159: Glossy editions now move a Proposal's header fields out of the main text, put the document's own title on the cover, drop labelled reference citations, leave out visuals made of placeholder values, embed the cover logo reliably, and give DOCX downloads a sans-serif font with brand-colored headings.
- fc3ebca: Glossy edition PDFs no longer garble or cut off lines that contain symbols such as `≥` or `→`, and they embed images compressed. DOCX downloads now break pages without a stray box character, use a sans-serif font in every viewer, and space their paragraphs and headings. Glossy cleanup now keeps quoted evidence anchors out of the text, drops the Business Case self-check section and `(per Reference N)` citations, and visuals no longer draw flows from plain lists or org charts with reporting lines the document does not state.
- d9447e4: Add GPT-6.1 Sol to the AI model catalog and retire proprietary OpenAI chat models older than GPT-5.5 with automatic replacements for saved task preferences and updated task defaults.
- 429dd60: Load MCP seeding and Temporal account deletion modules only when their auth write hooks run, reducing server startup work for authenticated page reads.
- 875805d: Document rendering now uses markdown-it 14.3.2, which keeps a hard line break after a backslash followed by trailing spaces, treats lowercase HTML declarations such as `<!doctype html>` as HTML blocks, and bounds the work smart-quote conversion does on quote-heavy input.
- 695370a: Deleting an organization now also removes its conversation memory from the vector store, and a partial vector cleanup is reported as a failure instead of being treated as complete.
- 2afbcf1: Parlume can invite the built-in project Fabric Agent to Teams meetings without creating a custom agent, while preserving existing custom-agent invitations.
- b80e47e: Parlume follows the selected agent's current capabilities, supports optional actions with spoken confirmation, and keeps project request history with streamed voice replies.
- 56e28d6: Add the default-off Parlume project meeting preview. Project administrators can invite an existing project-bound Fabric Agent to a Teams meeting by link, with scoped session controls, live transcript capture, spoken answers and project meeting notes.
- bf3f4dc: Fix Teams invitations by using the meeting name Fabric Parlume and support the wake phrases Hey Fabric, Hey Parlume, and Hey Fabric Parlume. gRPC is updated to a patched version to address a newly disclosed security advisory.
- 5552602: Update DOMPurify to improve HTML and SVG sanitization and correct module declarations.
- 46a1ff6: You now get a notification when a to-do is assigned to you, whether a teammate picks you on the To Do page or a meeting's action items are matched to you.
- 51a78a8: Raise the undici and ip-address dependency floors to their patched releases, closing a WebSocket decompression denial-of-service advisory in undici and IPv6 link-local and NAT64 misclassification advisories in ip-address.

## 1.16.14

### Patch Changes

- 78d4259: The Teams channel monitor now analyzes and captures replies posted to a thread after that thread was first analyzed, instead of ignoring them, and proposes backlog changes only for what the new replies add.
- 761be22: Teams channel and chat monitors no longer run an AI backlog analysis on conversation threads posted only by apps, bots, or connectors, so a channel that only ever receives automated messages stops generating and paying for per-thread AI calls that were never going to produce anything.

## 1.16.13

### Patch Changes

- 16bdf46: Record phase timings for prompt catalog server rendering so slow first loads can be diagnosed without exposing account or organization details.

## 1.16.12

### Patch Changes

- fa0436a: Azure DevOps sync now sends a valid work item type lookup, so state polls no longer fail one request for every work item type.
- c1a2666: The AI assistant now introduces itself as Advisor on both its Direct and Orchestrator engines, and agent registration, the MCP chat dialog and the agent template gallery no longer use the retired "Fabric Loom" and "Nexus" names.
- 5a8f2f8: CI failure reports now preserve repeated Playwright expected and actual values and keep legacy fenced failure output as code in the rich bug editor.
- 15711a0: Atlas can analyse large repositories without blocking the shared background worker: import resolution now looks candidates up in a prebuilt file-path index instead of scanning every file for each one.
- 95cb843: Audit rows for testing environment credentials, testing webhook rotations, to-do snoozes, Atlas branch pinning and completed Atlas analyses now record their details instead of showing them as redacted. The keys are renamed so the audit redactor no longer mistakes them for secrets: `valueSupplied`, `valueWritten` and `valueCleared` on credential updates, `overlapEndsAt` on webhook rotations, `priorSnoozedUntil` on snoozes, `branches` on Atlas branch pinning, and `usageTotal` (model tokens) on completed analyses.
- f99230c: Load the browser RPC base URL helper directly so the prompt catalog does not download unrelated shared utility modules on initial render.
- 6036773: Avoid storage bucket checks and Azure VM detection requests when starting web instances on Vercel, reducing delays on unrelated pages.
- eb1d71a: Two Azure Monitor alert rules in the Azure deployment templates now satisfy Azure's scheduled-query rules: the circuit-breaker alert evaluates every five minutes instead of every minute, and the collector-heartbeat alert fires on a single violating period.
- 360f625: Bug summaries now keep unverified causes out of the observed-failure section and identify any proposed explanation as an unverified hypothesis.
- 98e1511: The AI assistant lists and reads a project's documents and Context-tab sources, and no longer asks approval for read-only searches.
- 5b07134: Organization admins can clear their organization's prompt override even when their own personal default is in force, and overrides saved for actions no longer listed can now be cleared from the Actions tab.
- e88a617: Frame PDF export sanitises a frame's joined HTML blocks until nothing more can be removed and no longer lets markup split across two blocks, reference-encoded script URLs, non-image `data:` URLs or attributes written without a preceding space through, and several parsers of uploaded or synced text now run in linear time on hostile input.
- af5d0f1: The Connect your agent dialog now shows the setup instructions from the start with a placeholder key, and creating a key on the same screen fills the real key in, so members who already hold a key can read the steps without minting another.
- 9f93836: The Coding Instructions tab's "Connect your agent" dialog now offers the CLI setup for repository-sourced projects too: clone the repository, sign in, and run `fabric instructions init` in the checkout to install the session-start hook that reports newer published instructions.
- 494eec7: A project's Living Memory repository sync can now keep itself up to date: with "Keep in sync automatically" on, Fabric checks the branch every few minutes and also reacts to a GitHub push right away, running the same sync a manual Sync now performs and recording each run with what triggered it.
- 69245b1: Fix URL context crawl notification links and add web redirects to open the project Context tab directly.
- ad1e1c1: A project's Living Memory can now be synced from selected folders and files of a repository connected to the project: Sync from repository picks the repository, a branch and the paths to read, checks that the branch and paths exist, and Sync now reads them again at the branch's current commit, creates, updates and removes knowledge files to match, and reports what it kept, what it skipped and why.
- edbc4db: The Living Memory repository-sync dialog can now list a repository's folders and files for GitHub and Azure DevOps repositories.
- 63310e1: Turning Living Memory's automatic sync on or off, or re-enabling it after a pause, no longer resets the Context tab to "Not synced yet" or cancels a sync that is already running, and the tab now shows an automatic sync that finishes while it is open.
- 960b40c: Load the Fabric Agent drawer when it is first opened while keeping its conversation mounted across later closes.
- 29d2393: When the secret scan of coding instructions published before their scan cannot read some files, the Coding Instructions page and History now list those files as "Could not be checked" instead of only saying that the scan could not finish.
- cd3f0c1: A document created from pasted text no longer leaves its project showing "Processing your sources" and "Add context" in progress.
- 31c421e: The duplicate check now starts while the user is still filling in the form, so creating a work item usually doesn't wait on it.
- 96f1a76: The duplicate check now gives up after a fixed time so creating a work item never waits on a slow AI provider.
- 30bb1ff: Long work item titles in the duplicate warning now truncate inside the create dialog instead of running past its edge.
- fecded9: Creating a work item from the roadmap now checks it against existing items first, and warns before creating a likely duplicate so it can be merged into the existing one instead.
- 905a29f: Self-hosted AWS deployments now encrypt service-to-service traffic inside the cluster: the Terraform profiles default to node types that encrypt traffic between instances, and `terraform plan` refuses node types that do not.
- 626d0bd: Serve the application stylesheet as a cached asset instead of repeating it in page HTML and the React stream.
- f87d5d3: Features created from a Teams or Slack proposal now show a "Proposed via" strip with a link to the source conversation, like bugs already do.
- 5e3145e: Failure findings now preserve reliable expected and actual assertion values, keep CI output safely contained in bug descriptions, and clear stale analysis when an assertion changes.
- 9de97b0: A coding-instructions file whose frontmatter double-quotes a value containing a `"` or `\` now reads back with those characters decoded, so a lesson or skill title written with correct YAML escaping shows the title itself rather than the escape sequences.
- ae439f7: Glossy editions now remove inline evidence and source clauses, numeric and footnote citations, reference lists and document-control tables from the main text, keep every negated statement negated, keep cached visuals and review decisions when a document's title changes, style visuals neutrally or in the recipient's colors when the preparer has no brand color, and draw swimlanes for flows that name who performs each step.
- 1d9aec0: Proposals and Business Cases can now be turned into a Glossy edition — a branded, stakeholder-ready version with internal scaffolding moved to an appendix, tightened executive text, and data-faithful visuals — reviewed and downloaded as PDF or DOCX from a new Glossy page, without changing the source document.
- 3003923: Coding Instructions History can now publish or roll back to a version whose after-publish secret scan found possible secrets or could not finish, once the member chooses to publish it before its scan and acknowledges the risk.
- db8515b: Inline initial styles so prompt catalog text can render without waiting for a separate stylesheet download.
- 28ff106: Coding Instructions audit rows now show how many possible secrets a rejected or flagged version had, and whether a repository sync change moved its folder, instead of recording both as redacted. Rejection counts are recorded as `metadata.reasons`, a list of `{ reason, count }`, and the folder flag as `metadata.rootChanged`.
- eed28ee: Coding instructions synced from a repository now stay current on their own: Fabric picks up a pushed change right after each push to GitHub, and otherwise normally 15 to 20 minutes after a push (longer while the poll works through a backlog or a sync is backing off after failures), publishes a new version only when the files changed, and pauses with a message in the tab if the branch is deleted or the member it publishes as can no longer publish.
- 94e1e9d: `fabric instructions push` on a repository-backed project now reports the member's own pull request: it prints "Opened pull request <url>" for the branch's first change, "Added to your pull request <url>" for a later one, and "Already on your branch; nothing to add." when every file already matched.
- ecfac82: Coding Instructions now refuses a single-file add or edit whose name is already a folder in the published version, or that sits under a name stored as a file, instead of publishing a version the CLI sync cannot install.
- c44f8e4: A coding-instructions version that only changes a file's executable bit now gets a new digest, so `sinceDigest` callers and `fabric instructions sync` pick it up instead of reporting no change. The CLI still installs versions published before this change; an older CLI release refuses a newly published version that contains an executable file until it is upgraded.
- aa7dcff: `fabric instructions doctor` reports whether a machine is set up the way a project's published coding instructions expect, and the MCP gateway gains a `fabric_instruction_checks` tool that returns the same checks so an agent can self-diagnose at session start.
- 17dc24e: Coding Instructions now exclude `CLAUDE.local.md` at any depth from every snapshot, whether it arrives by folder upload or by repository sync, and the CLI never writes, deletes, or pushes that file, matching how `.claude/settings.local.json` is already kept out. Claude Code reads `CLAUDE.local.md` as machine-personal notes in any directory, so publishing one shared a file that was only ever meant for the machine it was written on.
- 237e2d3: The Coding Instructions header no longer squeezes the heading, published badge and summary into a narrow column when its action buttons do not fit beside them; the buttons move to their own row instead.
- fde7a2f: Coding-instruction uploads and repository syncs never publish the `.fabric/` directory, so a repository that commits the CLI's `.fabric/instructions.lock` still publishes a bundle that `fabric instructions sync` accepts.
- 85ff6ae: Coding Instructions keeps the repository-sync run history when a project switches back to upload mode or its repository is disconnected, and marks runs that came from a switched-off configuration.
- af0b2d2: Automatic coding-instructions sync now leases its poll checks on the database clock and dates their schedule writes from it, so a worker whose clock drifts no longer stalls or floods the schedule.
- d279597: A coding agent can now record a lesson from a session — a mistake the team should not repeat — as a proposed coding-instructions file with the new MCP tool `fabric_add_instruction_lesson`, and `fabric instructions init --lessons` installs a Claude Code Stop hook that asks the developer once per session whether there is one worth keeping.
- e69988c: A manual "Sync now" of coding instructions that fails no longer pauses or delays the project's automatic repository sync; the failure stays on that run's own row and polling continues on its schedule.
- e875302: Suggestions to coding instructions on a repository-backed project now collect on one branch and pull request per member instead of opening a pull request each.
- 54eae05: The Coding Instructions upload dialog now accepts several folders and individual root files in one upload, lets you choose per folder whether its name stays in the stored paths, and no longer counts excluded files against the upload limit.
- b3456d3: A coding-instructions repository sync that pauses (missing branch or revoked delegate) no longer keeps a stale next-check time from the poll's expired lease; the schedule is cleared until the sync is configured again.
- 78240cd: The automatic coding-instructions poll now claims at most 400 syncs in one five-minute tick; a larger backlog is spread over the following ticks, which keeps each run's workflow history small and quick to replay.
- 1656825: An uncaught coding-instructions automatic-check failure now logs the stage that failed, the sync and project identifiers, and the error's class before the check rethrows it.
- bab1886: Suggesting a change to coding instructions on a repository-backed project now opens a pull request in the connected repository.
- 4b3978d: Members who can publish coding instructions can now choose to publish an upload or an added file immediately and have its secret scan run afterwards, with the scan's findings shown on the Coding Instructions page.
- 8f45162: The published-instructions API, SDK, CLI lock file, `check`/`doctor` commands and MCP gateway now report the repository, branch, root path and commit a repository-published snapshot came from.
- 8f43ec1: A push that arrives while a coding-instructions repository sync is already running is now re-checked at the next poll tick after that run finishes, instead of waiting for the 15-minute schedule.
- 2a8962e: `fabric instructions push` no longer sends a change again when one of your open proposals already carries it, listing each file it leaves out with that proposal's version and pull request, and a new `--include-proposed` flag sends them anyway.
- 7d3d746: The Coding Instructions cleanup sweep no longer gets stuck behind uploads and validations whose workflows are still running or cannot be checked, so an abandoned upload or a validation that stopped responding behind them is still closed out.
- f2040ef: The `fabric instructions` session hook and `init` now work in a checkout of a project's instruction repository, reporting when the configured branch has newer published instructions instead of refusing.
- 736f668: A project's coding instructions can now be synced from a branch and folder of a repository connected to the project: Sync from repository checks that the branch exists, reads the files, runs the same secret scan an upload gets and publishes them as a new version, and Sync now reads the branch again and publishes only when something changed.
- bf32ef8: A repository-backed coding-instructions sync of an unchanged commit now republishes when the published version still contains a path the server no longer publishes, such as a machine-local `CLAUDE.local.md` or a committed `.fabric/instructions.lock`, instead of keeping that version until the next commit.
- 88087e9: A coding-instructions sync that finishes with a scheduling effect the server does not recognise now records an error and backs off the next check instead of silently skipping the schedule write.
- 02c9e3d: Coding Instructions repository sync now lets you pick the instructions folder from the branch's file tree instead of typing it.
- 2a77936: Coding Instructions repository sync now lets you exclude folders under the synced folder from its tree, and shows which folders and files the sync will skip and why.
- d6b6f83: Turning Coding Instructions' automatic repository sync on or off, or re-enabling it after a pause, no longer cancels a sync that is already running or makes suggestions in flight stale.
- 8ca9875: Coding Instructions repository sync and change proposals now answer "Project not found" to an organization member who cannot see the project, instead of showing or changing its sync or its proposals.
- 95bb46b: The coding-instructions History list of sync runs now refreshes as soon as the repository sync is reconfigured or switched to upload mode, so each run's "from an earlier configuration" marking is current when History is next opened rather than up to a minute stale.
- e4c2ab8: A GitHub push that reaches many projects' coding-instructions syncs now starts at most a fixed number of them from the webhook; the rest are picked up by the automatic poll on their own schedule, and the delivery logs how many it left to it.
- 59c430e: GPT-6 Astra, Sol and Luna and Claude Opus 5 and 5.5 are now available in AI model settings, older Claude Opus 4.5–4.7 and Sonnet 4.5 are retired in favour of Opus 4.8 and Sonnet 4.6, and deep-reasoning mode no longer fails on Claude Sonnet 5 and Opus 4.7/4.8.
- 10f204c: Keep the AI usage threshold notifier registered at web boot without loading notification delivery, mail, and payment providers on every page render.
- f986401: Clicking the add action on an MCP server tile on the Connections page now opens the configuration dialog directly for that server with parameters pre-filled, or opens the registry search dialog when the server is not an exact match.
- 2c77329: Azure DevOps connections now start in seconds, so hourly project-management polls no longer time out before reaching Azure DevOps.
- 224c21d: Meeting Digest now opens to the Calendar view by default instead of the Upcoming list view.
- 0c174c6: Adding new detail to an existing work item no longer turns characters such as &, < and quotes into HTML codes like &amp; in its description or acceptance criteria.
- b2e9d2d: Prompt catalog action rows keep all their buttons on the card at phone width, and the "No longer listed" label now matches the groups above it.
- a320734: Check required storage buckets concurrently to reduce web server startup delays.
- b6aa1e3: After "Sync now" finishes, the failure list and each test case's latest result update on their own instead of waiting for a page reload.
- 84fb5d9: After "Sync now", the Testing tab's case results, feature coverage and plan pass rates also update without a reload, even if you switch views mid-sync or the sync takes a while.
- 0abfe81: The Testing tab stops checking for sync progress as soon as a sync finishes, even when a disconnected repository left an old sync record behind.
- 4925fb6: The Set as Default dialog's "could not load this prompt's latest version" notice now appears at the top of the dialog, where it is visible on a phone.
- e89bba5: Exclude handed-back defaults from the actions affected by a prompt edit.
- 2095b1f: Show loading feedback while a prompt's latest version is unavailable in the Set as Default dialog.
- ef5273c: Prompt bodies are now capped at 50,000 characters, a rename and a body edit save together or not at all, and an empty or over-long body shows an inline error.
- d5d156e: The reason a prompt body cannot be saved is now always visible in the prompt enhancer, and the prompt preview panel fits on phone screens.
- e9e0535: The prompt enhancer page no longer hides its title and editor behind the navigation sidebar or the AI assistant panel.
- 94d1bea: A prompt longer than 50,000 characters can no longer be forked, bound as a default, or nominated, and one saved before the limit can still be renamed in the editor.
- 1779858: Prompt pages keep what they already loaded when a refresh fails, and the prompt picker says when it could not load instead of claiming no prompts exist.
- 083f4ef: Prompt pages now say when they could not load and offer a retry, instead of showing an empty library, "not found", or a false "no organization prompt" picture.
- 8b2e4f6: Warn before editing a prompt shared by multiple personal actions while working inside an organization.
- 424bea8: The prompt preview panel's close button no longer sits on top of the prompt's scope badge.
- 513ac62: The prompt preview panel now opens at its intended 600px width on desktop instead of a cramped 384px.
- dbcc1f4: Redact error stacks and protect prompt reads and bound-action saves.
- e6790d9: Restoring a prompt version that is blank or over 50,000 characters is now disabled in the version comparison, with the reason shown beside the button.
- c5dc04e: A merged or closed coding instructions pull request is now picked up within ten minutes, as intended, instead of up to fifteen: an open pull request is re-checked on every second sweep rather than every third.
- 2a101a4: Proposals from monitored Teams chats now link back to the chat message they came from, and Teams and Slack proposals show the original conversation.
- 7f2db3e: Publishing Suite: marking a topic Selected no longer waits for its planning analysis to start, so the status saves as quickly as any other.
- 725ad1d: A topic's status control in the Publishing Suite list and on the topic page no longer jumps sideways while its "Saving…", "Saved" or "Not saved" note is shown; the note now appears after the control.
- b0ee27d: Publishing Suite: editors can assign people and scan for topics straight from the topic list, change a topic's status from its own page, and see each status change saved as soon as it is made.
- ebb2b2c: Publishing Suite: a topic page whose background refresh fails now keeps the topic on screen with Try again, instead of saying it was not found.
- eac5aef: A double-clicked or retried Start on a QA test run no longer dispatches a second run or spends a second bill.
- 775d281: Scripted URL assertions no longer record query or fragment values, and a blocked navigation now says which side to check only when it can tell.
- fba1872: Test runs show per-step evidence for scripted cases, a cost estimate before an Agentic run, and a clearer reason when a navigation is blocked.
- cfaae31: Test-failure analysis and bugs filed from failures now read expected vs actual correctly and never state a firmer cause than the analysis did.
- 0d2bd54: Fixes slow parsing of long test-failure messages and keeps an AI-summarized bug cause properly hedged.
- b511976: Long feature titles no longer push the Remove AI Recommended Items dialog wider than the screen and hide its confirm button.
- d650626: Older coding-instruction suggestions that opened their own pull request no longer offer a separate "Retry opening" action; every suggestion to a repository-backed project is now handled only through its member's branch.
- b19a8b3: Coding Instructions and Living Memory repository syncs without a webhook now check their branch every 15 minutes as intended, instead of every 20, so a pushed change is picked up sooner.
- fffa298: Choosing what a repository sync reads now works the same way in Coding Instructions and Living Memory: tick the folders and files to sync in one tree, untick anything inside a ticked folder to leave it out, and read a summary of what the sync will include before saving.
- 2c91c01: The repository-sync folder tree gains a Collapse all button in Coding Instructions and Living Memory. The Coding Instructions configure dialog now opens with every left-out item in view, and says so when ticking another folder clears the changes you made under the previous one.
- f79e9c2: Repository connections now store a canonical repository URL: user credentials in the URL are stripped (so Azure DevOps Clone-button URLs connect), and URLs carrying a query string, a fragment, or a non-default port are rejected with a clear error, as is a GitHub/GitLab OAuth connection whose repository URL names a different repository than the one selected.
- 5d01be5: Restore the documentation stylesheet's original loading order so responsive navigation and typography remain consistent.
- d2360c9: Restore inlined application CSS so initial page content can paint without waiting for a separate stylesheet request.
- 1c24a70: The Pipeline tab is retired: feature recommendations now live in Roadmap, and Features documents are marked deprecated, historical snapshots.
- 0ba4e6e: Roadmaps on maturation boards stop showing Start Building once an item moves past To Do, and several Roadmap review surfaces read more clearly.
- d8b6c98: The AI assistant now reports roadmap totals as shown on the page and recognizes declined or closed work items as existing rather than missing.
- 368b453: When an API call fails with a proxy or platform error page, the browser console now shows the server's own text instead of a bare "Internal Server Error".
- 6818272: Failed API calls in the browser console now name the request that failed, so a network error is traceable instead of a bare "Failed to fetch".
- 1c59b17: Reduce the styles shipped with application pages by loading documentation and image-cropping CSS only in their respective views.
- 5ee520b: Security & Accessibility scans of large projects cover up to 200 items again: the AI scanners now read the project content themselves instead of receiving it through the workflow.
- 3d5e756: A failed Security & Accessibility scan now says which step failed and why, instead of the generic "Activity task failed".
- 58b79eb: Security & Accessibility scans of large projects no longer fail every time: the scanned content now stays within Temporal's payload limits.
- 5a838a3: A security scan that fails at a non-AI step no longer blames the AI model: a timed-out step now reads "Gathering the project content timed out." with a retry hint.
- 9cac7bc: Load only the web logging modules during startup when OpenTelemetry is disabled, preserving provider registrations and App Insights log forwarding.
- bd06a26: The work item source strip hides its "Proposed via" label in a narrow story column instead of showing an empty badge.
- 0885f8a: Phones show the "Reported via" and "Proposed via" label on the work item source strip again.
- 5ede1ed: The work item source strip keeps its "View source conversation" link readable when the story column is narrow.
- 7d60418: The source strip on work items stays on one line, so opening the AI assistant no longer shifts the page, and source links are easier to tap.
- a6dbdd8: QA's "Sync now" now reliably shows the results it ingested — findings, case results, and section badges — without a page reload.
- 7fa5906: QA's "Sync now" now catches up its results even when a sync runs long, instead of only when it closes cleanly.
- 23ce09a: Features and bugs approved from a monitored Teams chat now link back to the chat message they came from, and Teams features show that link in their details.
- 8636460: Fabric AI can read the project's live roadmap, flags cut-off answers with a Continue button, and keeps long chats, images and diagrams working.
- e7e4ef4: Fabric AI's Simple mode and the ⌘J drawer now run on the same orchestrator engine as the full page, with inline approval for write actions.
- 97a3215: Fabric AI no longer answers a feature lookup with a bug of the same number, its feature lists match the roadmap, and opened chats keep their history on screen.
- 790a697: The public API now lets only organization admins and owners create or rename organization prompts, matching the app.
- 7563ce3: Web deployments now include application source files whose names start with `check-`, which the deployment upload had been skipping.
- 805e353: Self-hosted AWS deployments now start in production and verify the database's TLS certificate: the Terraform-built database URLs require verified TLS against the Amazon RDS certificate authorities, which the Helm chart now mounts in every pod.
- 3817e79: Hide the Linear integration from active integration and workflow catalogs behind a feature flag.
- 7f5d38d: Fix web app logs and RPC failures never reaching Application Insights, and fix the reported AppRoleName defaulting to "unknown_service".
- 7b8dbc8: The web app now forwards its server logs and unexpected client-side oRPC failures to Application Insights, like every other backend service.
- 5633e51: A CI run with no test results yet now shows a muted "No test results" badge instead of "0/0 passed", in the run list and in the run detail.

## 1.16.11

### Patch Changes

- 0c45c7a: The "Show me around" button in the onboarding tour invitation now sits inside the callout instead of hanging over its right edge, with even spacing from the card's borders and its usual alignment against "Don't show again".
- fd9e8db: The pull-request "Review for test coverage" button now runs under the project's organization, using its AI provider and spend ledger instead of reporting that none is configured.
- 067b023: Project-scoped API procedures, and the public coding-instructions API when used with a personal key, now answer "Project not found" to a signed-in user who has no membership in a project or its organization, instead of "Forbidden", so a request can no longer reveal whether a project id in another organization exists. Members whose role lacks a permission still receive the permission error.
- f6bb0b4: The Roadmap now helps you start: pull work from your PM tool or have Fabric recommend features, review them in the inbox, and remove an AI batch safely.

## 1.16.10

### Patch Changes

- dfd3514: Agent instance runs now search only the attached workspaces that belong to the run's own organization (or, for a personal run, the user's own personal workspaces), so an instance saved before attachments were checked against its organization can no longer read documents from another organization's workspace or from a personal one.
- 5f0539b: An "Indexing your repository" notice in the create-document dialog now clears on its own once indexing finishes.
- df66752: Settings now warn when no chat channel is linked for Work Capture, and a document's auto-refresh settings warn when a refresh has nothing to read.
- a3bf3cd: Capability gates now name the real prerequisite, offer a working fix or retry, refresh on their own, and support dismissing a warning for the session.
- 539de46: Deleting an item from a project's Context tab now targets the search-index cleanup at the organization that hosts the project.
- 25170b2: The Context tab's "Remove duplicates" flow now lists which items are duplicates and which item each one is a copy of, both in the banner and in the confirmation dialog, before anything is deleted.
- 08da8e3: `fabric context push` now renames a moved or renamed file in the project's Context instead of leaving a second copy behind, and a new `--prune` flag deletes the server entries of files removed from the folder, but only in the version the folder last pushed.
- 6f0f196: A browser that has never had a theme chosen in it now follows the operating system's light or dark setting on first load, instead of always opening in light mode. Anyone who has picked Light, Dark or System keeps that choice; nothing stored changes.
- d9ef4fc: A meeting is now named by the occurrence it actually was, everywhere it is cited as a source: the To Do list, the meeting digest grid and detail pane, and a story's source-meeting label. Renaming a recurring Teams series no longer retitles every past occurrence that was recorded under the old name.
- 15187f1: The orchestrator chat stream now drops attached workspaces the caller cannot open or that belong to a different organization, matching the direct chat stream.

## 1.16.9

### Patch Changes

- 1ab7705: Failed AI usage records now capture the provider's HTTP status code and the gateway's routing details so outages can be attributed to the gateway or the upstream model provider.
- d84faaf: Files synced into a project's Context tab from a working tree now appear under Living Memory, grouped by folder, and the contexts list can be filtered by folder path.
- 5bb7b31: The Fabric CLI can now sync a folder of knowledge files into a project's Context with `fabric context push <dir> --project <id>`, sending only the files that changed since the last push and never overwriting a version someone else changed on the server.
- e336c58: Project context items now record a content hash for every upload, and the Context tab flags items whose content duplicates another item and can remove the extra copies together.
- bbb1f10: MCP clients and the API can now push a text file into a project's Context by its path, with unchanged files skipped and changed files re-indexed in place instead of duplicated.
- fbd496c: The `fabric_get_project_context` and `fabric_get_feature_decisions` MCP tools now return crawled URL text, captured channel conversations, and decision log entries to invited guests from another organization, instead of an empty result.
- 26c7299: A coding agent connected to the Fabric MCP gateway is now told how to bootstrap a project's context — setting its description and pushing the README and key docs from the working tree — and the MCP gateway documentation describes the same flow.
- 1e9d19d: Organization-scoped MCP API keys are now refused as not found on projects hosted by another organization, across the gateway's project read and write tools, so a key issued for one organization can no longer reach another organization's project through its creator's guest membership.
- 14c11b8: MCP clients can now update a project context's source type and AI instructions with the new `fabric_update_project_context` tool, matching the edit available in the project Context tab.
- 060c136: Organization-scoped API keys are now refused as not found on workspaces hosted by another organization, in the MCP gateway's `fabric_get_workspace` and `fabric_query_workspace` tools and in the v1 REST `POST /workspaces/:id/query` route, so a key issued for one organization can no longer read another organization's workspace through its creator's membership there.

## 1.16.8

### Patch Changes

- 9857fb1: A developer can now publish a coding-instructions change straight from the command line with `fabric instructions push --publish`, using an API key granted a new organization scope, `instructions:publish`, that is separate from the one the Connect dialog issues.
- 1ed4a23: Meeting transcript sync no longer stores a meeting occurrence a second time when Microsoft Graph reissues its transcript under a new id, so the Proposal Inbox stops filling with suggestions re-analyzed from months-old meetings.
- 603b887: A confirmed asset now leaves a draft's needs-confirmation list, and a draft can raise that confirmation question itself.
- 1efe10b: The status-sync line on a project's PM settings card no longer shows a healthy check when tickets could not be read: a run that read some tickets but not all is shown as a warning, and a run that read none is shown as a failure.
- c1b52a1: The To Do list now shows work from the projects you actually belong to, and the "Open in the meeting" link on a to-do reaches that meeting instead of a "Project not found" page.
- 7838b96: The weave-readers agent bundle loads again: it no longer fails at start-up with `Dynamic require of "process" is not supported` from an inlined CommonJS dependency, and a load-time smoke test now runs the built bundle so the same class of failure is caught before a container image is built.

## 1.16.7

### Patch Changes

- 628963f: Fabric coding instructions can now configure a local Codex session hook alongside Claude Code for users to review and trust.
- fa9a23c: Update the oRPC server, client and OpenAPI packages to 1.15.2, fixing a denial-of-service in RPC request decoding and two prototype-pollution issues in schema coercion.
- c918a75: Feature and bug statuses can now follow their linked PM ticket's mapped status, including GitLab label maps, behind a per-project switch.

## 1.16.6

### Patch Changes

- 03c57c1: Publishing a project's coding instructions now pre-builds the download archive, and the builder fetches the snapshot's files concurrently instead of one at a time, so the first `fabric instructions sync` or `init` of a newly published version no longer times out on a large instruction tree.

## 1.16.5

### Patch Changes

- c465cc1: Action-item create-vs-enrich routing now uses an organization's configured decision model to settle confident verdicts before falling back to the language judge.
- a410743: Capability gates now refresh after any change that can affect them, and the "Add context" link on a gate reaches a page that exists.
- 78eda29: Setup-dependent actions now say what is missing and what would unlock them, instead of failing when pressed or quietly returning a worse answer.
- db4d27b: A setup-dependent action refreshes its explanation as soon as the setting behind it is saved, and its thin-context warning can now appear at all.
- 8437a6c: Fabric now has a To Do page that gathers the action items from every meeting, alongside to-dos you create yourself, into one list you can filter by project and by the person who owes the work. Items are assigned automatically when a meeting names their owner unambiguously, and land in an Unassigned group with a suggestion to confirm when the name is a guess. You can snooze a to-do and bring it back early, hide older ones and clear them in bulk, and assign work to people who have no Fabric account through a new register of contacts in workspace settings. Completing an item from the To Do page or from the meeting digest is the same act, so the two never disagree. Where a meeting produced feature proposals still awaiting review, the list says so once for that meeting and links into the inbox, and an item can show the work items an accepted proposal created — with a way to reject a link that turned out wrong, which the meeting digest then reflects too. Meetings analysed before the page was switched on are picked up as you open it, newest first and a batch at a time, so an existing history fills in over the first few visits rather than all at once.
- 6cfc2e4: Organization AI settings can now switch the decision model off, so work-item classification and action-item routing use the organization's regular AI model instead of the typed decision model.
- 435e75c: Backlog delivery-track classification now uses an organization's configured decision model for confident track verdicts before falling back to the language classifier.
- a16b8ba: Allow project members to propose coding instruction file changes for editors to review and approve before publication.
- 336ba1d: Coding Instructions can now show exactly what changed between two versions, as a line-by-line diff of each changed file.
- 46cf1d6: A developer's local coding agent can now suggest an edit to a project's coding instructions without opening the browser, through the new `fabric instructions push` command or the MCP tool `fabric_propose_project_instruction_change`.
- 0cf50b6: Meeting-digest action-item linking now uses an organization's configured decision model for confident link verdicts before falling back to the language verifier.
- f58ba33: Webinar / Demo Script drafts now generate for topics with little webinar context, and both newer content types show their version history
- 462d759: Maturation question topic labelling now uses an organization's configured decision model for confident topic verdicts before falling back to the language model.
- acd2ea4: Use the configured decision model to classify work items as bugs or features, with regular AI classification as fallback when Vercel AI Gateway is unavailable or the decision is uncertain.
- 06c3c8b: Add a dedicated Decisions model setting with support for Jev through Vercel AI Gateway.
- 2973217: Add an option to automatically sync published coding instructions at session start when connecting Claude Code.
- c7210f3: A coding-instruction proposal that is sent twice — a client retrying after a timeout, or the same push repeated — now returns the pending proposal that already exists instead of opening a duplicate that holds a second review slot, and the browser tab refuses an identical pending proposal with a message naming the version to review or cancel. Because a repeated push is now safe, the CLI and the SDK retry a transient network failure on `instructions push` again rather than failing on the first one.

## 1.16.4

### Patch Changes

- fdb3c55: Every AI feature in the application now runs on Vercel AI SDK 7.
- 6c575f1: The CLI now saves an explicitly selected Fabric deployment with the active profile, and coding-instructions setup syncs a published snapshot before installing its session hook. The SDK now defaults requests to `https://fabric.pro` while preserving explicit and `FABRIC_BASE_URL` overrides.
- ac88b17: The CLI now reports its installed version, distinguishes authentication failures from deployment errors during sign-in, and includes installation in coding-instructions setup.
- 93e3cb5: Case study, newsletter blurb, stakeholder email and webinar script drafts now show the model the question a project member answered, and any questions merged into it, beside each settled approval, and tell it that an answer approves what those questions asked and what the answer itself names, not more; an answer started before a newer planning analysis refreshed the question is no longer recorded, and the page asks for it again.
- 6c15e72: Publishing no longer calls a question the planning analysis stopped raising "open" or "answered": topic readiness now counts closed decisions, and the generation tab and drafting prompts call such questions unresolved.

## 1.16.3

### Patch Changes

- f782b90: Administrators can now turn AI-recommended answers to open questions on for one organization or for the whole instance from the admin console, and the "Auto-propose answers" switch in a feature's Summary & Questions tab now appears only where those recommendations are enabled.
- c96135b: The Coding Instructions tab shows "Checking your upload" as a highlighted status with a spinner instead of a plain sentence under the summary, and no longer keeps a deleted file selected after the version that removed it is published.
- ed95a0b: The Fabric CLI can now keep a working copy current with a project's published coding instructions: `fabric instructions init --project <id> --tool claude-code` adds a session-start check and takes the first copy, `fabric instructions check` reports what changed, and `fabric instructions sync` applies it. A sync also repairs a working copy that drifted from the published version — an edited, deleted or chmod-ed instruction file is put back on the next run, without waiting for anyone to publish again — and `fabric instructions check --verify` reports that drift without changing anything.
- d92404c: The Coding Instructions tab now has a "Connect your agent" button that mints a read-only API key and hands you a ready-to-paste MCP configuration for your coding tool, so developers can start pointing coding agents at a project's published instructions without leaving the tab.
- fba9d15: The Coding Instructions "Connect your agent" dialog now leads with the CLI route for Claude Code (sign in, then `fabric instructions init`) as its own copyable step, presents the MCP configuration as the alternative, and offers the command before the first version is published as well.
- a7b5a0f: Project members can now fix, remove or add a single coding-instructions file from the Coding Instructions tab instead of re-uploading the whole folder, and each change publishes as a new version that has passed the same secret and integrity checks an upload does.
- 82f2963: Coding Instructions uploads that never finish are now closed out automatically after six hours, failed uploads no longer accumulate staged files, and an uploaded .fabricignore must match the rules it was previewed with.
- b7a82f3: Coding agents connected over the MCP gateway now learn from project responses when a project has published coding instructions, skip re-downloading when the digest they last installed is still current, and see which paths changed when it is not.
- ce6df6e: Publishing an earlier coding-instructions version from History now works: the button reads "Roll back to this version" and moves the project back to it, instead of refusing with "A newer version is already published".
- af74305: Projects gain a Coding Instructions tab where a folder of coding-agent skills, rules, and setup files is uploaded, checked for secrets, stored as a published version, browsed, downloaded, and served to coding agents over MCP.
- f24a493: Publishing Suite treats a rough summary as raw material rather than a gap, makes it editable, and stops losing unsaved analysis edits
- c4c8400: A note sent to a colleague from a publishing question now appears under that question, whether it is open, set aside or answered, instead of being shown or counted as its answer; opening a question from a notification expands the group it is in; and an answer that was saved empty can now be amended.
- 91eebef: Refining a Publishing Suite draft returns one revision of your working copy instead of three fresh candidates
- f84cc20: Refining a Publishing Suite draft now shows the proposal as a reviewable diff instead of doing nothing visible

## 1.16.2

### Patch Changes

- b867f12: The chat entry points now bind a client-supplied organization to the caller's memberships
- 23be7df: Direct chat now marks retrieved context as data rather than instructions
- c2df859: The Active count in a project's Document State card is readable in dark mode
- 41078a1: Integration OAuth callbacks now belong to the session that started them, and a state can be redeemed once
- fca1e7a: Orchestrator authority check fails closed, tool memory and trajectories are tenant-scoped, and column automations actually run
- fa62c8a: MCP App frames no longer run third-party HTML in the app's own origin
- 406db68: Every RPC call now has a per-caller ceiling, workflow starts are quota'd and idempotent, and the busiest user-typed inputs have a size limit
- 54d67ee: Fix typo and action badge pluralization on integration provider detail pages.
- 18b465f: MCP servers, search-provider endpoints, OpenID discovery and browser automation no longer let the server be aimed at internal addresses
- c6847ff: Workflow-builder runs no longer die at the heartbeat timeout, start under the wrong name, or spin forever on a join they cannot reach

## 1.16.1

### Patch Changes

- 1674913: The data analyst agent now runs on Vercel AI SDK 7, so its streamed chat replies and its MCP tool calls keep working on the SDK's current major release.
- 2c30a74: Point a publishing prompt's approval rules at the decisions a project member actually settled, so an approval claimed only in source material no longer clears them and only a decision that grants permission can.
- 9ebbe5a: A publishing question the analysis stopped raising no longer counts as one you still have to answer.

## 1.16.0

### Minor Changes

- 9af13a4: Engagement profiles and delivery tracks: the backlog now runs the inverted loop where it applies

### Patch Changes

- 0e89e35: The Getting Started tour now calls the AI assistant "Advisor", matching the sidebar entry the tour points at, and the Get started drawer and the Model Configuration page use that name too.
- c889b41: The Vercel AI SDK and every `@ai-sdk/*` provider are now on their current in-major releases, so provider schema additions such as OpenAI cache-write usage fields reach the app without a month-long lag.
- a665399: The Connections page now opens the MCP servers walkthrough on its MCP tab, and Show me for MCP servers points there instead of the sidebar.
- 89ebdac: The Get Started guide now calls the connections area "Connections", matching the page it opens, and that page explains when to use a native Integration versus an MCP server — both as an introduction above the two options and as an on-demand hint at the control where the choice is made.
- a3e93d8: Completed Databricks-served Claude calls through the AI SDK now record prompt-cache write tokens, so cost estimates apply the cache-write rate instead of pricing those tokens as ordinary input.
- f18e676: A document already carrying stray tilde characters around quoted phrases is now repaired when it is opened, instead of rendering damaged forever.
- f672e2f: Image generation now calls the AI SDK's stable `generateImage` entry point instead of the deprecated experimental alias, so the image-generation activities keep working when the alias is removed in the next SDK major.
- d1975c4: A GitLab token refresh that takes a few seconds no longer has its database transaction pulled out from under it, which was retiring the stored credentials and forcing a reconnect.
- 52b1b15: Slack huddle notes ingest now reports when a missing workspace permission has stopped it, instead of continuing to look like it is running.
- 52b1b15: Messages from linked Slack and Teams channels are now neutralized before they reach an AI prompt, so channel content cannot pose as instructions.
- 14d50b3: Read-only agent tools no longer ask for write authority, so a permission prompt means a genuine write again.
- 6a41038: "Show me" for MCP servers points at the sidebar row again, so it works from any page rather than only from the MCP servers tab.
- 2577fdb: Narrow the Fabric Code extension keys issued before the mint was scoped, so they no longer act as full-access credentials.
- f3318e6: Deleting a system prompt now resolves the workspace itself when the session names none and the answer is unambiguous, instead of refusing.
- 484f6f7: Show the answers a publishing question is generated with — including Approved and Not approved for an asset that needs approval — as choices to pick, instead of only a free-text box. An open question already on a topic gains its choices the next time the topic's planning analysis is regenerated.
- d12643e: A proposed planning analysis is now reviewed as a diff before it replaces the document.
- c190059: Treat a publishing decision as settled only when a project member answered it, so a question the planning analysis stopped raising keeps restricting drafts generated from then on, including the assets and safety fields Fabric checks, instead of being reported as confirmed.
- f63441a: The publishing Planning & Analysis asks for each decision once — not again after it is answered, and not twice in one run.
- 7b45ba3: Rename the CLI-connection readiness item so its name says which scope it reports.
- d77e8fa: Keep the roadmap's status, source, tag and PM sync columns lined up across every row, whether or not a row has tags.
- a2ea75d: A Slack channel that can no longer be read — archived, or with the bot removed — now stops being scanned instead of failing on every interval forever.
- a2ea75d: A finished Slack channel scan now reports what it found, so a scan with nothing to do is no longer indistinguishable from a broken one.
- 52b1b15: Slack search results returned to an AI agent are now neutralized, so a channel message cannot pose as retrieval scaffolding.
- b30356b: Pass system instructions through the AI SDK's system option instead of inline system messages, which removes a per-call SDK warning and prepares the code for AI SDK 7's stricter prompt validation.
- 069373c: The weave reader agents (Thread, Spindle, Weft, Warp) now advertise their web-search, web-fetch and sandbox tools to the model with real input schemas, so the model can pass a search query, a URL or a file path instead of being limited to argument-less calls.

## 1.15.1

### Patch Changes

- 7253e9b: A publishing topic's Summary & Questions tab now collapses its answered questions behind a count, and offers one content-types control instead of two.
- 194d382: Log an error when a publishing prompt's built-in default body also fails to render, instead of reporting only a clean recovery.

## 1.15.0

### Minor Changes

- 2f29014: The app takes on the Fabric design system: Inter, a neutral light and charcoal dark palette, compact page headers, and the left rail keeping its state across pages. The Advisor is rebuilt on the Cosmos pattern with a pill composer, starters, a resume row, a history sheet and a full-screen toggle, and its replies now stream tool calls and text as they happen instead of arriving all at once. The Advisor can review its own recent sessions, agents and connections. Integrations and MCP servers share one Connections page, agent tiles say who owns an agent and whether it is reachable, and creating a template with a taken slug returns a clear conflict instead of a server error.
- 05b9168: The project page and the project creation wizard take on the design system. The tab bar is one row of underline tabs in your saved order; tabs that do not fit fold into a "More" menu grouped by purpose, and Settings is pinned at the right edge. The wizard loses its cards-inside-a-card shell, keeps Continue in view at the bottom of the screen while a long step scrolls, and names missing required fields next to the field instead of only in a toast.

### Patch Changes

- d1c1ff3: The A2A relay and agent delegation no longer let the server be aimed at an address the deployment has not permitted
- f6eacfd: Organizations without a logo show a monogram on a brand tint instead of a grey blob. The admin area names itself once and its Monitoring and Audit Log pages drop their boxed heroes. Open incidents in admin monitoring show the vendor's incident title, affected parts and a link to their status page, and System health names the provider behind a degraded capability and links to its status page instead of saying "an upstream service".
- 76c284d: Agent discovery and registration no longer let the server be aimed at internal addresses
- d1c1ff3: Revoked API keys stay revoked, key deletion is gated and recorded, and offboarding retires the keys a departing member minted
- 76c284d: An API key now stops working the moment its owner loses the access behind it, not only when they leave the organization
- 8a9a6c8: Speed up Atlas graph loading, repository resolution, node edits, and relationship remapping by batching database work.
- daa97f5: Make the AI provider and Anthropic capability banner tests wait for their request and rendered notice instead of assuming React Query finishes both within one timer tick.
- 2c77e24: Preserve saved project-management context during hourly ticket polling and classify per-ticket fetch failures at the PM boundary.
- 720169a: Fix user avatar fallback initials to display first-and-last initials instead of the first two letters of the first name.
- 9235b09: Ask a teammate to connect a coding tool, see when an API key is close to expiring, and let a read-only member create a read-only key.
- 63f5bd5: Prompt a project team to connect a coding CLI, with a readiness checklist row and a dialog that issues a scoped key and a ready-to-paste config.
- 82b1967: Say what actually happens to a code-of-conduct report instead of promising blanket confidentiality
- 9bff538: Keep the emailed organization-deletion link working when opened from a signed-out browser
- a8cb498: Consolidate the remaining published contact addresses onto the single support inbox
- 3efa783: Correct local reranking to score query-document pairs with the model's relevance output instead of returning zero for every passage.
- 2f6f0b8: Restore real-time document collaboration by refreshing expired credentials instead of repeatedly reconnecting with a rejected token.
- a54bfb6: Reuse stored GitHub Personal Access Tokens when connecting repositories from the browse picker instead of prompting for OAuth authorization.
- bdc1370: Update Hono across Fabric services to 4.13.7 for security fixes while preserving the existing browser CORS method policy.
- 904697d: Make scheduled document auto-refresh actually run, and stop it reporting no changes on a document with new material waiting
- 113f26b: Show each day of the Meeting Digest month calendar in time order, whatever kind of meeting it holds, so a personal calendar entry that starts before a team meeting now appears above it instead of below it.
- f2ad6c5: Stop a punctuated MCP server name from stripping every tool out of a chat turn
- a13d35b: Make a deleted organization unreachable by URL, and name the organization in the deletion confirmation email and page
- 75d9fa0: Publishing now supports Newsletter Blurb as a seventh content type, from topic suggestion through draft generation and download
- 4fab170: Add valid CPU scaling rules for non-HTTP Azure Container Apps so workers can scale without KEDA trigger errors.
- 0f11059: The AI advisory notices stay dismissed once cancelled, across pages and reloads, and collapse to a small marker that reopens them. Prompt names are no longer cut short on the prompts list cards, the list view, or the prompt detail page.
- 3cca595: Make the meeting transcript lookup reachable from the iterative agent instead of failing as a missing MCP server
- 140d83c: Fix the emailed organization-deletion confirmation link landing on a 404 instead of the confirmation page
- 71eb49e: Deleting an organization is now a seven-day recoverable window rather than an irreversible click.
- 71d273f: A deleted organization is now recoverable for 30 days rather than 7, and the docs say so.
- 917ab41: Show an unresolved-approval subject to the drafting model as quoted data rather than as one of its own rules
- d09264d: Stop sending display names of people who no longer have project access to the AI provider during publishing generation
- e46413f: Name an unresolved approval the same way on the topic page and in every drafting prompt
- 512fe62: A publishing draft now says when somebody else is editing it, and short-form drafts can be edited, copied and downloaded like every other format.
- 512fe62: Publishing topics put their context above the tabs, collapse four rows of chrome into one toolbar, group questions by what they are about, and give an approval question answers to pick between.
- 98a8bcc: Publishing Suite: every generated draft version is reachable, blockers are named separately from questions, decisions carry their author, and the analysis starts when a topic is selected.
- 479bb7a: Publishing topic pages stop repeating themselves: one way to pick content types, source signals collapsed to a line, and "type your own" recorded as a manual answer again.
- 5d08fe3: Improve LLM and service telemetry, worker trace correlation, and alerts for application failures and collector health.
- 0869848: Reduce project-management sync database and capability-discovery round trips while preserving bounded cleanup behavior.
- 114421f: Reduce prompt-resolution queries while preserving personal, project, organization, and system default precedence.
- da4c56f: Add a Design Document item to the project readiness checklist
- 00fa342: Store local reranker model files in the runtime temporary directory so non-root deployments can load and reuse the cross-encoder model.
- 954e34f: Support reusing stored Personal Access Tokens when connecting additional GitHub repositories via the repository browse dropdown in project settings.
- 3621d9b: Prevent collaborative document sessions from reconnecting with credentials issued to a previous user or document.
- 8433fc3: Account and setup notices now stack in one region at the top of the page instead of floating over it, so a banner no longer covers the page heading or, on narrow screens, the navigation itself
- bef3f51: Sort meetings chronologically by start time in the Meeting Digest calendar and agenda views.
- edc46e0: Split the publishing draft-lock index into its own migration so the concurrent build no longer runs inside a transaction
- 81a0efc: Allow Container App health probes enough time to distinguish brief event-loop delays from unhealthy replicas.
- 8ca5fec: Improve MCP gateway project-tool query efficiency.
- f1154e7: Add a date-aware meeting transcript lookup so the assistant stops reporting meetings that exist as missing
- d1c1ff3: A tool-router session now reaches no further than the API key that minted it, and only into organizations its owner belongs to
- d1c1ff3: The Fabric Code routes now require a scope, and a personal key's wildcard is honoured the way an organization key's already was
- 9bff674: Prevent unauthenticated STDIO MCP connections from spawning child processes, and stop failed initialization from reusing disconnected transports.
- 95d183a: Publishing now supports Webinar / Demo Script as a sixth content type, from topic suggestion through draft generation and download
- 12a2303: A session now carries its workspace from the moment it is created, so the first request made with it resolves the workspace the page is showing.

## 1.14.10

### Patch Changes

- 445c71a: Point the code-of-conduct, contributing and waitlist contact addresses at the single support inbox
- fdd78d9: Move the whole Tiptap editor family onto one 3.31.3 release line so `@tiptap/core` runs against the `@tiptap/pm` it declares.

## 1.14.9

### Patch Changes

- 7a75c23: Echo provider permission header on HTTP 403 during CI result sync rather than guessing missing Actions: read.
- 191ae7d: Agent health probes refresh the cached agent card at most every 30 minutes and regenerate its search embedding only when the text changes or daily.
- 340546b: Page the Planning & Analysis version history instead of loading every revision at once
- 1018bf6: Fabric now says up front that Anthropic cannot serve embeddings, image generation or audio, on its provider card and across the app.
- df57463: The API Keys settings page now says plainly that a key is yours and carries only the access you already have in the app
- ec59ac3: Stop the Loom orchestrator re-asking clarifying questions the conversation already answered
- 185d5ae: The confirmation dialog's third button no longer hangs outside the dialog, and its stacked mobile layout no longer runs the buttons together.
- 94ab06a: Wait for a project's context to finish arriving before generating a document, instead of generating against a half-built picture of it
- 384b301: Point "Edit Project" at project settings when the simplified creation flow is on, instead of a creation route that sends it straight back.
- 0d0d14d: Correct the "Edit Project" tooltip, which described the wizard rather than the edit screen.
- 00b8331: Stop handing a generation run the same source twice, and localize the regenerate toast
- aef8887: Publishing Suite topics now age, then archive themselves out of the inbox, and a read-only planning analysis sizes to its content
- c33af88: The page copilot no longer answers that it has no tools, or sends you to a surface the app no longer has.
- 2eac740: A browser with no stored theme preference now renders Fabric in light mode, so a first visit lands on a bright interface instead of a dark one.
- 0249906: Re-enable AVIF image optimization, and restore the web build's type-check heap
- aef8887: Publishing Suite: amend a settled answer, date repeated meeting citations, expand the participants list, and give the list page its breadcrumb trail
- ecd5dfc: The workspace switcher no longer names a personal account on the shell that `/app` paints on its way into an organization.
- 67ffb29: The organization a page resolved on the server now reaches the browser, so the workspace switcher no longer flashes "Your account" on load.
- e2979a7: Meeting transcript sync now reads each linked meeting from the calendar of the person who linked it, instead of one account for the whole project.
- aef8887: Topic Planning & Analysis now recommends LinkedIn as a content format of its own on already-deployed environments
- 60ed7a3: Reserve part of the generator prompt budget for the structured planning-analysis half when the prose half would otherwise consume it
- c961973: Wait for a running project-management scan before generating a document
- f876965: Stop rewriting the integration provider registry on every API boot and every monitoring poll.
- 4205730: Sink quiet topics down the Inbox instead of only fading them where they stand
- aef8887: A publishing topic's Planning & Analysis now says when answers have been recorded that it does not yet reflect
- 16f7305: Publishing topics: the Planning & Analysis worksheet is now an editable, versioned document whose edits reach every generator.
- 4205730: Let a project turn off the AI's suggested answers
- 4205730: Start the planning analysis when the tab is opened on a topic that never had one
- 4205730: Put the regenerate action in the banner that asks for it, and mark format tabs that have nothing to show yet
- 4205730: Tell a reader which generation tabs have changed since they were last there
- 4205730: Make content types a setting on the topic's first tab, not a question behind a modal
- 4205730: Credit the people who actually wrote the code a publishing topic is about
- aef8887: Publishing drafts read as drafts: short-post candidates preview as posts, and a regenerated long-form draft sits beside the one you saved.
- 4205730: Stop asking the same publishing decision twice
- aef8887: The daily publishing scan can recommend LinkedIn, and a topic suited to every format no longer fails the whole cycle
- 4205730: Fix the Publishing Suite's contributor picker losing a selection, and the analysis banner missing an amended answer
- 4205730: Show the questions a finished planning analysis raised, without waiting for a reload
- 4205730: Show a saved analysis revision in History without a reload, and stop offering a restore that changes nothing
- 4205730: Stop printing the Planning & Analysis heading twice, and put the analysis document back beside its contents rail
- 4205730: Show the generalization note that belongs to the draft on screen
- 4205730: Move refresh history behind a button, and mark it when a run has failed
- 4205730: Give the Inbox a "Worth a look" section, ranked by the model against its own batch
- 4205730: Make the whole Inbox card open its topic, and let the age and role reason be seen
- aef8887: Add LinkedIn as a Publishing Suite content type, with a prompt written for the feed's "see more" fold rather than a character limit.
- aef8887: Publishing Suite topics now show their age, stale suggestions sink to the bottom of the queue, and the list is searchable
- 4205730: Let a reader choose how their Inbox is sorted and laid out, and remember it
- aef8887: An amended publishing answer keeps its text when the server refuses the write, and the topic masthead stops colliding with its label
- aef8887: The Planning & Analysis editor keeps a stable height, gains a table of contents, and puts version provenance next to the button that changes it
- 4205730: Say when a topic is older than the format recommendations, instead of showing an empty picker
- be42a21: Let a publishing topic's open questions be assigned to the people who can answer them
- aef8887: A publishing topic now shows how many of its decisions are answered, and puts the questions above the reference material
- aef8887: The Publishing Suite's post-type picker now shows what the analysis recommended and why, instead of presenting four unexplained options
- aef8887: You can now refine a saved publishing draft with an instruction instead of only regenerating it from scratch
- 4205730: Offer several suggested answers per question, as Feature Maturation does
- aef8887: Measure the Publishing Suite: record every human verdict on a generated draft, analysis revision and topic outcome
- aef8887: Assign people to a publishing topic — pick several, drop yourself, and everyone added gets an in-app heads-up.
- be42a21: Add an AI assistant rail to the publishing Topic Item Page, able to rewrite the planning analysis for review
- aef8887: Publishing Suite topic pages now show content types as a second row of the same tab strip instead of a separate block below every tab
- aef8887: Content-type questions on a publishing topic now answer with Yes or No instead of a free-text box
- c368698: Stop the project readiness checklist re-fetching on every re-render after a mutation succeeds.
- 35524ce: Merge registered-agent metadata keys with one atomic jsonb UPDATE so concurrent card-cache, embedding and refresh writes no longer drop each other's keys.
- e61bd8a: Roadmap filters now survive opening a feature and clicking "Back to roadmap"
- aef8887: Patch seven dependency advisories, including two unauthenticated remote-code-execution criticals in Next.js
- 6114e79: Add a single-step project creation form, behind a switch that restores the five-step wizard.
- 7d238db: Give a live project an edit screen that asks the same four questions as project creation.
- 752a5bb: Show when a linked Teams chat can't be read by the current user, so it's clear it won't be used as context for them.
- 320c85f: Reject commit subjects over 120 characters at authorship, so the published-side length limit no longer costs a round trip.
- aef8887: The prompt that picks a project's publishing topics is now editable in the Prompt Library
- bbf6432: Stop asking for standalone output on Vercel, which failed every deploy on Next 16.3 with a missing next-server.js.nft.json

## 1.14.8

### Patch Changes

- 2c1c9f9: Bound the LangGraph agents' model-call retries and share one retry helper across the agents.
- 52688cf: Type-check all seven LangChain agents in CI; fix the zod 3 tool-schema blow-up that made two of them impossible to check
- 88b1d21: Run the dev-mode LangGraph agent containers on node:22-slim so in-container builds work against the host's node_modules and dist/ stays host-owned.
- 4631e71: Drop the five unused Aspire.Hosting.Azure packages from the AppHost so the security-scanned .NET lock file no longer carries the Azure SDK graph.
- 60166ef: Add an opt-in ngrok tunnel resource to the Aspire AppHost so OAuth callbacks and webhooks reach local development without a hand-fed URL.
- bdc89ff: Add Aspire dashboard commands to rebuild-and-restart each agent, run database seeds, and apply RLS policies
- de9e7f9: Give the auth package's Better Auth harness suites a 30 s per-test ceiling so they survive the full parallel monorepo sweep
- a663ab6: Browser-automation sessions now verify the calling user owns the session before navigating, extracting, screenshotting or closing it.
- c0347ad: Pin the data-analyst playground's @ai-sdk/react to the release built on its own ai@6, removing the unsound message-type cast
- 96f20df: Speed up project document generation by reusing prompt settings across a run and recording usage asynchronously.
- 77ff2a3: Reuse the document generator's tool definitions across a generation run instead of rebuilding them on every tool call.
- 772bdca: Bring the DB-gated wizard draft integration test back in line with the oRPC procedure shape so it runs green again
- 6048731: Speed up AI agent tools by eliminating redundant project lookups.
- 9cfcd91: Update the LangChain 1.x packages (core, langgraph, openai, anthropic, groq, sdk) to their current releases.
- d80ba12: Fix every MCP tool call failing with a missing-scope error on the hosted `/mcp` server.
- b106702: Teams and Slack conversations can be paused without deleting their context, and a monitor whose bound account has gone can be reconnected.
- 899528e: Put the pause control next to unlink on a linked channel or chat, instead of stranded in the middle of the row.
- 63141c1: Constrain the OAuth callback redirect target to a same-origin path so a caller-chosen returnUrl can no longer send the user off-site
- d2fcb15: Say "Every linked Teams chat is paused", not "teams chat", when a monitor has nothing left to scan.
- 65f75b9: Bump the pinned pnpm from 10.14.0 to 10.34.5, the current 10.x release.
- 738dfea: Migrate the toolchain to pnpm 11 and move pnpm settings from package.json/.npmrc into pnpm-workspace.yaml
- 7cb70d9: Record the fourteen dependencies whose install scripts pnpm skips, silencing the "Ignored build scripts" warning on every install
- 85ea4ae: Quarantine freshly published dependency versions for 24 hours before pnpm will resolve or install them
- b9ce279: Give the PriorityRankedList large no-filter re-prioritize test its own 30 s ceiling so it stops timing out under the CI fan-out
- 85ab03d: Let editors choose a publishing topic's contributors, and feed that choice — not the AI-resolved list — to every content-generation prompt
- db0956a: Run the root `pnpm test` sweep one turbo task at a time so CPU-bound suites stop timing out from starvation (Fizzy #2411)
- cf7b0e6: Stop the root `pnpm test` sweep from automatically sourcing `.env.local`, so local credentials no longer flow into unit tests
- 4bbdd19: Add real-time progress indicator, dynamic query polling, and queue status badges for document generation and regeneration jobs.
- 6fc1b0b: Run @repo/temporal's real-Postgres test files one at a time so the publishing drain and redrive suites stop failing each other in CI
- cc66127: Bundle the OpenTelemetry workflow interceptor so Temporal workflow spans are actually produced and exported
- 4fe4590: Temporal: route every client connection through the shared TLS/API-key/fail-closed policy and remove the dead @repo/rag browser extractor
- 38ba40d: Raise pnpm override floors for the dompurify, postcss-selector-parser and uuid transitive dependency advisories.
- 9be51df: Resolve open dependency advisories for qs, @xmldom/xmldom, @humanfs/node, fflate and @simplewebauthn/server via root pnpm overrides.
- 4152ee7: Bump wrangler in both Cloudflare workers to 4.107.1 so its bundled esbuild moves off the 0.27.x advisory range

## 1.14.7

### Patch Changes

- 9e1ef8f: AI Update no longer surfaces a raw Zod error dump when the model's structured output fails validation
- f72d683: Members can create and revoke their own API keys, and a key can no longer do anything its owner could not do in the app.
- 38db6f3: AI now runs on the provider key you configure — the included $5 allowance, the card collection behind it, and the platform-key fallback are gone
- 09ca36d: Fix the CodeQL findings that the security-extended suite raised beyond the default-suite baseline and write the per-rule policy for them
- 3c726ed: Log request-derived values as structured arguments and create evidence/audit temp directories with mkdtemp (CodeQL log-injection, insecure-temporary-file)
- 527cd96: Upgrade CopilotKit to 1.70.1 so opening a feature makes one runtime handshake instead of ~55 connects
- cb86a71: Fix every POST to /api/copilotkit failing at module load on Vercel after the CopilotKit 1.70 upgrade (ERR_REQUIRE_CYCLE_MODULE)
- cc64956: Share one CopilotKit chat hook per page so opening a feature makes two agent connects instead of one per mounted message
- a3bc0f0: Fix feature and document workspaces not scrolling with the mouse (no scrollbar, keyboard scroll only) after the CopilotKit 1.70 upgrade
- 82a2bed: Show the document read-only with a reload option when the document assistant fails to start, instead of losing the editor
- 82be1b3: Stop the document editor reporting a failed AI review when the assistant handshake starts before the editor has mounted
- bb9a425: Fix a mentioned user seeing "Document not found" inside an opened document, and stop each document open costing two identical fetches.
- 38db6f3: Make every AI surface refuse a missing provider the same way, and stop the provider notice from hiding while calls fail.
- d55e271: Bump @modelcontextprotocol/sdk from 1.26 to 1.30 so CopilotKit react-core 1.70 runs on the MCP SDK floor it declares
- dab0a26: Keep the meeting recycle bin reachable after the last meeting is deleted, count a disconnect the Graph tool reports rather than throws, and stop the sync menu's hint running into its label.
- 96667dc: Meetings can be stopped without deleting their transcripts, deleted meetings are recoverable for 7 days, and a broken sync is now visible and repairable.
- e1019d6: The onboarding tour now opens by telling you an AI provider key is required, and closes with how to connect external AI tools over MCP.
- 9b2b3fa: Show the onboarding tour's "Create your first project" card once instead of five times in a row when the account has no project yet (Fizzy #2360).
- 7f84c34: Stop the OpenTelemetry shutdown flush from logging an error when the local OTLP collector has already been torn down
- 38db6f3: Signing in now returns you to the workspace you last worked in, instead of whichever organization the session or the query happened to name.
- 160fc6b: Fix the reconnect preflight reporting every meeting as invisible, so repairing a healthy sync no longer offers "Reconnect 0 meetings".
- 5a879d7: Offer "Reconnect sync to me" from the sync menu at any time, not only once five consecutive failures have been recorded.
- 5266ecc: Open one presence connection per project page instead of two, halving the join, heartbeat and SSE traffic a project detail page generates.
- 143ab43: Make the publishing topic's post-type editor read as the multi-select it already is, instead of as a radio group
- d44f216: Remove the unused repo-root vercel.json so the live Ignored Build Step policy in apps/web/vercel.json is the only one in the tree
- 5baa4a6: Keep who linked a meeting when it is restored from the recovery archive, instead of silently clearing it.
- 077fba6: Export the Temporal SDK's core worker metrics (task slots, sticky cache, schedule-to-start latency) to the OTLP collector so worker saturation is observable.
- c9aec0d: Upgrade the Temporal TypeScript SDK to 1.23 and move worker tracing to the OpenTelemetry v2 interceptors
- 7526821: Register the correlation workflow interceptor with the workflow bundler so workflow → activity correlation-ID propagation actually runs
- 38db6f3: Close two gaps found in review: a user-facing AI path that could still reach the platform key, and a post-login redirect the API could not see.
- 6344bbc: Override the transitive `toml` parser to 4.3.0 so a crafted TOML front matter block can no longer pollute `Object.prototype` (GHSA-v5mp-jgw5-2x6j).
- 38db6f3: Image generation and chat retrieval now run on the tenant's own key, closing the last paths where a waiting user was served on the platform's.
- 0773873: Stop deploying the changesets staging ref, which spent an orphan full build on every master merge

## 1.14.6

### Patch Changes

- ab450ce: Update the Aspire AppHost to 13.5.3, picking up the interaction service, dashboard refresh, and polyglot AppHost fixes.
- 8865562: Migrate the release pipeline to Changesets CLI v3 and changesets/action v2.
- 4fdddd1: Fix the CodeQL baseline findings and scan the public repository on every master push without blocking the relay
- 8b80325: Stop the context-export repeat-archive test from failing when its two exports straddle a second boundary.
- 6c0d705: Revoke a departing member's project access before the removal commits, and on the voluntary-leave path too
- e28ca2c: Scope offboarding revocation through the relation instead of a snapshot of ids, and stop understating what it revoked
- 6a2bf28: Collapse the three copies of the project-authorization ladder in projects.ts into one
- 57430c9: Show which organizations a feature flag is enrolled in or excluded from, on the instance feature-flag console
- de6bba9: Add a per-organization feature-flag control to the admin console, so a rollout can be scoped to named organizations without a deploy-time script.
- 33157de: Publishing Suite visibility now resolves per organization at runtime instead of from a build-time flag baked into the deployment.
- 4f1ea79: Open a personal prompt from inside an organization instead of answering "Prompt not found"
- 19572b5: Stop the project page sending a leave/join/heartbeat burst on every tab change, and fetch the review-center badge count once per mount instead of once per observer.
- 29ace65: Recover a lost prompt-bind race in a fresh transaction, and rank the picker's default by the binding's tier
- 4ed9532: Make every prompt-default screen agree with the prompt the agent actually runs, and give the binding key real uniqueness
- 19efde4: Draft a case study from a publishing topic, and keep its unapproved claims generalized rather than asserted
- 59eaf86: Publishing generation now re-checks the permission the API gate actually checked, so an invited project editor can use the five generation tabs
- 4e13cbd: Say why a publishing draft was not committed instead of calling every refusal a supersession
- 6d25c4e: Draft a stakeholder update email for a publishing topic, and say plainly when nobody confirmed whether the work shipped
- b5aee49: Mark the Publishing Suite as Beta on its project tab and page heading while the rollout is still work in progress
- 7eee292: Make the shared document prefix of RAG chunk enrichment cacheable, so each chunk no longer re-bills the whole document (Fizzy #2362)
- 7c59382: Give the Re-prioritize roadmap test a longer wait for its button, so a loaded CI runner is far less likely to fail it before the project query resolves.
- dbbcb72: Platform administrators can now delete system prompts from the Prompt Management UI, with a platform-wide impact warning, and a deleted prompt no longer returns on the next catalogue seed.
- a6d656c: Each project tab can now show its icon, its title, both, or neither, chosen per tab by each member.
- fd2f2d8: Cover the authorization branch that decides who may hide a project tab for everyone.

## 1.14.5

### Patch Changes

- b00ed14: Patch GHSA-ggr8-5vv4-36mx by overriding `deepmerge-ts` to 8.0.2 and retire its documented dismissal

## 1.14.4

### Patch Changes

- 63d9fe3: Stop writing Databricks prompt-cache entries on one-shot completions, where they can never be read back

## 1.14.3

### Patch Changes

- f7d456f: Tell the person who asked a question when it gets answered, and tell anyone an answer cites
- 192aee5: Pin that an owner-assignment notification reaches the owner's bell, not only the notifications table
- 69b3538: Pin the Daily Brief collector caps with a test that measures what they prevent
- e236382: Send only recent chat history when retrying a failed message, so a long conversation cannot outgrow the workflow payload limit
- 157ae3a: Fix the data-analyst agent crash-looping on startup with "Cannot find package 'nunjucks'" by declaring the dependency its bundle loads at runtime.
- 7549174: Require a type and duration when capturing a decision, record where it came from, and let the owner acknowledge it
- a74f13c: Raise the fast-uri pnpm override floor to clear four high-severity advisories
- 98d9b8f: Raise the fast-xml-parser v5 floor to 5.11.1 so JUnit result parsing picks up upstream's DOCTYPE hardening and malformed-tag fix.
- 1aff9ff: Fizzy backlog pulls now walk every page of each board column, so columns holding more than one page of cards no longer lose cards or delete their stories.
- d8dd329: Mark a decision that is missing its type or duration, so a failed AI tagging cannot hide
- 13fdcae: The prompt library shows Default/Available badges again, tags match in Settings, and dead stage-default code is gone.
- 103dde1: Refuse the MCP gateway's standalone GET stream with 405 so spec-following clients stop reconnecting once a second
- a61452c: Stop one `@` mention naming two people when one display name is a prefix of another
- 42599e9: Render the orchestrator's date context date-only and append it last so provider prompt caching survives across calls within a day
- 1799be3: Publishing Suite can now be enabled for named organizations rather than for a whole deployment.
- 07a1344: Skip no-op story writes in the PM poll and debounce the AI provider "last used" write, cutting two top sources of database write load.
- c049179: Make the migration preflight's long-transaction failure say what each session is doing
- 3017d89: A project can now be given its own default prompts, from the project's settings.
- 06ad4c4: Editing a default prompt resolves its audience once instead of once per action, and the universal-tier role lookup is now indexed.
- 26f2543: Editing a default prompt now costs one lookup instead of one per action it wins, and the contrast guard covers the tier it was written for.
- 13fdcae: Editing a published default prompt now notifies the people it affects, and the tier badges meet AA contrast.
- d3700af: Publishing Suite: the Blog Post tab now drafts one editable post for a topic, and a regeneration cannot overwrite the saved one
- c911f95: Publishing Suite: the Short Post / Tweet tab now drafts three labeled options for a topic, and one can be saved as its working draft
- 7899528: Retry the app navigation when a completed QA sign-in redirect aborts the first attempt.
- 20c5955: Testing settings: the coverage target splits into an Automation target (reporting) and a Test Coverage Target Done-gate that ships off; device defaults become one Chrome window size with custom support, and sceptic roles default to UX Skeptic only.
- 9cc88e7: Show the sentence an asker typed in the question notification and on the question itself, and stop a second `@` mention un-naming the first
- 0cc6d90: Request help now opens a pre-filled draft in your own mail client instead of sending from Fabric, and replies to Fabric email reach the support inbox
- 12b9598: Fix a flaky reasoning-trace unit test by sampling the completion time once per reasoning update
- ca0befc: Remove two never-called AI provider config getters and the result interface only they used
- c6abaf7: Let a project retire a decision type it no longer uses, and keep the label on decisions that already carry it
- be2c734: Roadmap keyword search now lists the work items your query names and collapses description-only matches behind a count you can expand.
- 28d93e8: Saving any Testing setting no longer silently drops the UX Skeptic role from a project that had never configured one.
- 9420530: Every project tab is now visible by default, and the tab bar shows icons with the tab name on hover.
- 1277c07: Update the rich-text editor core so untrusted HTML attributes can no longer reach an object's prototype when pasted content is merged

## 1.14.2

### Patch Changes

- e9dfb8b: Account-level links follow the organization you belong to, not the one in the URL
- f38f20b: Allow QA browser runs to complete validated same-origin authentication redirects.
- 37d4372: Make AI Readiness use type-specific rubrics while excluding engineering-only investigation work from product readiness gaps.
- 835e154: Amend the answer to an already-resolved question from a feature's Decisions tab.
- e9dfb8b: Every account now gets an organization
- 12f2d0a: Update the browser compatibility data dependency to its patched release line.
- b3742d3: Recover a channel meeting's transcript from its recording even when Microsoft Graph refuses to look the meeting up
- e9dfb8b: The command-line client retires personal context
- 821431f: Cap how many rows each Daily Brief collector returns so a busy project cannot outgrow the workflow payload limit
- 62e3077: A project's owner can be assigned as a decision owner again — the membership check no longer rejects the creator, who has no membership row.
- 215ea68: Add Design System (`design.md`) as a generated project document.
- e9dfb8b: Stop the personal-context drop job deleting audit rows that were never personal, and tell the operator when a signup could not get an organization
- e9dfb8b: Refuse a user whose vector delete was not confirmed, instead of clearing them and orphaning their embeddings
- e9dfb8b: Stop the personal-context drop from taking global rows, and let its dry run report what it would take
- e9dfb8b: Sweep every storage bucket when dropping a user's personal files, not just one
- e9dfb8b: The personal-context drop job runs in two phases, and the inventory agrees with it
- e9dfb8b: Add the personal-context drop job
- 9be3e24: Edit an AI-suggested answer before saving it on a feature's Summary + Questions tab.
- e9dfb8b: Fix four in-app links that addressed an organization by id in a path segment that resolves by slug
- 047aa2a: Stop a Fizzy board pull from silently dropping a column whose card listing cannot be read
- e9dfb8b: A project-only guest's chrome names their own organization instead of a personal workspace, and no page's breadcrumb names the host
- e9dfb8b: Ship the guest-scenario harness that found the guest defects
- e9dfb8b: Restore project-scoped guests' access to weave, and use the object-level permission check where the procedure is project-scoped
- e9dfb8b: Remove the dead settings forms and unused exports the personal-context removal left behind, restoring the knip gate
- 300d915: Make auto-refresh and document regeneration report the failure that actually happened instead of a generic or misattributed one
- 7342f90: Give a suggestion card its full width by replacing the text Edit button with a pencil icon, and guard the Decision Log against future model-facing leaks of retracted answers.
- e9dfb8b: Close the last protocol path that ran in no organization
- e9dfb8b: The protocol server now verifies membership before honouring an organization named on a request
- e9dfb8b: Never seed a personal tenant, and give every existing account an organization
- e72c3fa: Backlog analysis now records which context sources its token budget evicted, so context pressure can be measured instead of guessed at (Fizzy #2316)
- 276f8cf: Repair documents whose organization was left unset, so auto-refresh stops reporting a document it just rendered as missing
- 3b9c5e3: Meeting transcripts are now stored in full instead of being replaced by an AI summary once they pass a length threshold (Fizzy #2316)
- e9dfb8b: Extract the project-permission decision so a handler can make it, and record why the last twelve procedures are a product call
- e9dfb8b: Protocol callers now resolve into an organization, and account settings are reachable from one
- e9dfb8b: Context is organization-only
- e9dfb8b: Make twenty-nine permission checks actually evaluate, against the organization the handler acts on
- e9dfb8b: Add a read-only inventory of what personal context actually holds
- e9dfb8b: Add the personal-context surface map: what must exist in an organization before personal context can be removed
- 325476f: Let the identifier guard block a two-word name without blocking the ordinary English word its parts spell
- 8dbdd95: Fix Newsletter and Daily Brief returning "Project not found" for project members who are not the project's owner
- 79291fc: Publishing Suite: the topic page's content-generation tabs now show what is recommended, what has been drafted, and what still needs approval
- 1888cbb: Publishing Suite: answer a topic's AI-raised planning questions and review every decision in a filterable Decision Log
- bffbfc4: Publishing Suite: make the Topic Item Page's edit controls work, and let the Decision Log fill its tab panel
- 1785f3b: Publishing Suite topics now open on their own page, with Summary & Questions, Planning & Analysis and Decision Log tabs.
- 898d090: Publishing Suite: generate a Planning & Analysis worksheet for a topic, and surface its open questions on the topic page
- 21f79ed: Explain the Publishing Suite topic row's two icon buttons on hover, so the envelope and the alarm clock say what they do
- eb3f923: Preserve authenticated sessions when QA browser runs follow same-origin redirects.
- d42643a: Assign project members to open maturation questions, so a question that needs someone else's input can reach them.
- 193ae07: Make the question-assignment flag a runtime toggle instead of an env var, so turning it on no longer needs a redeploy.
- 297e05e: Backlog analysis now retrieves context across distinct documents, so one long meeting transcript can no longer hide a project's PRDs and decisions (Fizzy #2316)
- e095786: The readiness panel now asks for attention when something has actually changed, instead of on every visit.
- 78aee1a: Readiness calls to action no longer lead nowhere when their destination tab is switched off.
- 78aee1a: Readiness checklist: connecting a chat app and defining terminal statuses now satisfy their items, instead of silently waiting on an unrelated toggle.
- dffed97: Asking for help on a readiness item now reaches a support inbox instead of only setting a flag
- 78aee1a: Readiness rows no longer show two different meanings under the word "not applicable".
- 78aee1a: The collapsed readiness panel keeps working, blocked items say what would unlock them, and each row's actions move into one menu.
- 78aee1a: Readiness checklist items now say what is still needed, not only why they matter.
- b0dfea1: Refresh four pinned GitHub Actions and raise the postcss and uuid floors, collapsing four postcss copies onto one
- e9dfb8b: The personal settings tree is gone
- e9dfb8b: Retire the personal route trees under the account group, leaving one redirect where each stood
- e9dfb8b: Retire the personal agents and frames route trees, which sat outside the account group and had been missed
- e9dfb8b: Retire the interface strings that name personal tenancy, keeping the ones that name a credential
- e9dfb8b: Add a revocation pass for personal API keys issued before they resolved into an organization
- e9dfb8b: Give every session the organization it runs in, and refuse a request that resolves to none
- e9dfb8b: The versioned REST API resolves an organization instead of honouring a personal-context flag
- e9dfb8b: Weave procedures now verify membership before honouring an organization named in their input
- e9dfb8b: Make the last twelve weave permission checks evaluate, and rule what a project guest may do
- 5478356: Remove duplicate Description, Goals, Project Types, and Tech Stack fields from Settings > General.

## 1.14.1

### Patch Changes

- d5b8332: Monitored Teams and Slack channels now keep their conversations, so they export and the assistant can cite them.
- d5b8332: A Notion page bound as a project's PRD source now reaches a terminal indexed state instead of sitting on "Pending" forever.
- e360efa: Stop an unrestricted MCP selection collapsing to the managed defaults, so a chat runs with every server the user has enabled rather than only Excalidraw
- 64bc5d5: Ship a corrective migration so the publishing-topic enum contract also applies where no role can bypass row-level security.
- 518b0b1: Fix Teams channel and chat monitors failing with a Microsoft Graph 401 by naming the Graph resource when refreshing a token.
- 88761f4: Remove two unused AI provider "last used" timestamp helpers from the database query layer.
- 662579f: PM Integration no longer shows a healthy status when the caller's MCP connection is missing or disabled — it names the reason and links to the fix.
- 9db8411: Repoint public-tree links at the open-source repository, drop instructions and run logs that only made sense inside the private tree.
- d5b8332: A linked one-to-one or group chat now says it is excluded by design, instead of reporting itself as a channel whose messages have not been captured yet.
- f832c26: Turn the Publishing Suite Inbox on by default, so publishing topics open into the two-section Inbox without an administrator enabling it
- f832c26: Stop the Publishing Suite list reordering itself after an unrelated write, by breaking `createdAt` ties on a unique key
- d5b8332: A captured channel conversation whose search indexing failed is now finished automatically instead of staying unsearchable forever.
- d5b8332: A vector hit on a captured channel conversation now resolves to that conversation's text, so embedding one actually makes it retrievable
- aee05e5: Stop the scan-procedures suite failing intermittently in CI by paying its module transform once instead of inside a test's timeout.
- 5e04927: Dismissing a readiness-checklist callout now closes it, instead of opening the Get started drawer over the component it just pointed at
- d5b8332: Unlink no longer strands conversation vectors when the store refuses, and the batch export stops allocating before it refuses for size
- d5b8332: Unlinking a monitored Teams or Slack channel now deletes the context captured from it, together with its vectors
- 19a4ea3: Fabric MCP now exposes a feature's decision log and revision history, and reports whether the linked PM-tool card still reflects the spec.

## 1.14.0

### Minor Changes

- 42c7975: Import GitLab attachments back into Fabric, completing bidirectional attachment sync

### Patch Changes

- 4a0e7b8: Let a project reach chat-channel setup from the settings cards that select channels, including when channels are already linked.
- 42c7975: Decision ownership now rejects non-members, survives version reverts safely, and stops re-notifying the owner on every save.
- 42c7975: Decisions can now be tagged with a type from a per-project AI-recommended taxonomy, an accountable owner, a long-standing/short-term duration, and a Priority flag that feeds roadmap prioritization.
- 42c7975: Re-drafting test cases no longer duplicates cases when the model spells the same criterion differently
- 42c7975: AI-drafted test cases now link to the acceptance criteria they validate
- ad9cddd: Stop Direct chat dropping whole MCP servers from the model's tool list while still showing them as connected
- 42c7975: Prompt tags become one green-filled pill everywhere, and default badges are outlined and coloured by tier.
- 42c7975: Tidy the Temporal payload-bounding helpers after three-lens review
- b42e34e: New project members now appear in an enabled newsletter's recipient list as soon as they join, instead of only after the next send or a disable/re-enable toggle.
- 42c7975: Add project-level prompt defaults: a project can override the organization's choice for its own actions.
- 42c7975: Prompt notifications now deep-link into the organization's own pages, and the nomination title reads "an organization".
- 42c7975: Fix the `prompts.bind.listForStages` test expectations left behind by the project prompt tier, which were failing on master.
- 3378c7f: Publishing topics now open into a two-section Inbox with read/unread state and snooze, behind the default-off PUBLISHING_INBOX flag.
- d0db49f: Remove the retired Deferred status from the publishing topic type, completing the move to the snooze overlay
- 42c7975: QA Suite Phase 1 enabled on production workers
- 42c7975: Test cases mirrored for AI retrieval name the acceptance criteria they cover again
- 42c7975: Test-case AI context names the same acceptance criterion the coverage ring counts
- 9c5aff8: Readiness checklist: a document being regenerated no longer disappears from the checklist, and a failed re-run no longer takes it away for good.
- 9c5aff8: Readiness checklist: show when an item's work is already running, and finish without a page refresh. Also restores the callout behaviour a merge had reverted.
- 42c7975: Readiness checklist: keep an item's actions reachable while it is snoozed, reject a development start date in the past, point the chat and transcript items at something, and return the checklist to 26 rows.
- 64c156f: Rework the release BOM around attested container snapshots and a credential-free collab-worker artifact, and emit release-manifest schema 2.0.0.
- 479d829: Normalize test-fixture emails and filesystem paths to reserved RFC 2606 placeholders ahead of the public-repo flip.
- 42c7975: Clearing a prompt default keeps the binding available for one-click restore.
- 42c7975: Support 1:1 direct chats alongside group chats in Microsoft Teams Chat Monitor and integration contexts.
- 42c7975: One prompts page with Prompts and Actions tabs, and scope tabs as the library's primary filter.
- 42c7975: Close post-ship review gaps in the Temporal payload bounding: bound every MCP tool-result exit, never corrupt JSON listings, keep elision visible
- 42c7975: Bound Temporal payloads under the 4 MiB gRPC frame limit so large board pulls, story-sync listings and MCP tool results degrade gracefully instead of stalling
- 42c7975: Test fixtures now use example.com placeholder emails instead of ad-hoc short domains.
- 42c7975: Repair the generated Zod barrel so database schemas import cleanly again.

## 1.13.7

### Patch Changes

- 23162e2: Recover Teams channel-meeting transcripts from the meeting recording when Microsoft Graph declines to serve them, and stop a failed sync from reporting itself as healthy.
- 25f86df: Repair the My Overrides view so master type-checks, its prompt tests run, and formatting is clean again.
- 1761d37: Attribute retrieved code and repository context to role tags so AI answers cite the right codebase.
- 09ea06b: AI Update no longer proposes backlog changes from a meeting it never received — it says so instead.
- cdd2bdc: Stop the channel-meeting recording fallback re-ingesting occurrences that already have a transcript.
- 95c74a5: Report GitLab attachment-push failures in the sync log and the notification centre, and say what a failure actually means
- f541b61: Stop the refresh history explaining a refresh that produced topics as one that produced none, and label topic-generation jobs in German.
- d978372: Record the preference fingerprint only when the worker actually read them, and share one label-normalization rule across form, API and prompt.
- 915f27a: Publishing Suite topics can now be snoozed for a fixed period and track read state per person.
- 5caecdc: Make the project readiness checklist legible: a visible progress meter, checklist-order rows, an inline phase correction, and a refresh-free update when you switch tabs.
- 524110f: Readiness checklist: make "not ready" actually look not-ready, and make its calls-to-action land somewhere useful.
- 5caecdc: Readiness snoozes can be lifted, re-timed, and now say how long they have left; Not Applicable can be taken back
- 143f0c6: Keep AI-renumbered acceptance criteria as list items instead of escaping the marker and fencing their prose, and repair damaged specs on load
- 10afd33: Add a My Overrides view: every action where your own default prompt is in force.

## 1.13.6

### Patch Changes

- e1da628: Add repository role tagging (e.g. Legacy vs. New) for project codebases.
- db7ff7c: AI usage ledger now records failed model calls and labels four more background pipelines
- 10db681: No product change — regression tests for AI usage image-generation markers
- 330c3f0: AI usage now records background and scheduled job spend with a per-pipeline label
- 8c3f05f: Weave reader agents and the API agent now report AI usage with attribution
- 2a962e6: Pattern planner model calls now report AI usage with actor attribution
- 872de52: Failed AI calls now leave a visible trace in the usage ledger, with error text bounded and credential-shaped tokens redacted
- 6b208e4: No product change — closes the two untested paths of the background-usage attribution feature
- c24a429: Prove prompt notification delivery against a real database, permanently in CI.
- bc31c34: Reduce project-page database transfer by loading document and context summaries instead of full content bodies.
- 2db87ae: Bug-analysis log access now scopes shared log workspaces to the requesting organization and binds analysis progress reads to the authorized project.
- 5b5ca4c: The privacy banner is now dismissible without any client-side JavaScript, and its first render matches the server so a hydration mismatch cannot leave it inert.
- 62b7b59: Fix the context-source "Edit source details" dialog never opening from card menus.
- 45ca987: Fixes a stranded dropdown menu when choosing "Edit source details" from a context card.
- 1363e6e: Context source type labels and AI instructions are now on for everyone — the feature flag is gone.
- 62b7b59: Fixes the context source "Edit source details" dialog never opening when chosen from a card menu.
- e8670ef: Context sources can now carry a type label (e.g. Client Chat) and optional AI instructions that tell the model how to interpret that source.
- e2d7fcc: Release-notes review alerts and published notes can now share a chat channel.
- 48afc7e: Tab customize dialog: Reset can now be persisted when saved customizations exist, and the admin visibility switches announce the action their click performs instead of the current state.
- bb4dc34: Restore the per-deployment feature-flag gates (Atlas, Testing, Publishing Suite) as the availability ceiling over project tab resolution, and replay a tab's first-visit tour when it becomes visible to a member again.
- e2b38da: Project tabs become customizable: admins choose which tabs a project offers from Settings → General → Tab visibility, and each member can hide tabs for themselves and reorder their tab bar via a new Customize control — preferences persist per user per project across devices.
- a53a4ac: Tab customize dialog: Reset is now available immediately when saved customizations exist, without requiring a throwaway edit first.
- 00054ea: Tab Customize control becomes a quiet icon-only button so personalization is discoverable without competing with the tabs for attention.
- cb79233: Fix tab customization endpoints returning NOT_FOUND for organization projects (follow-up to the tab visibility feature): access is now resolved against the project's own organization instead of matching personal projects only.
- a0cb173: Push unlocked story attachments to GitLab; pull, and everything past it, is not built.
- b03786b: GitLab OAuth project flows pin the stored repository URL to gitlab.com
- f5c471b: Bug-analysis log access is now enabled in production, and analysis activities tag their logs with the organization id.
- 1339978: Serving the deployment log workspace for bug analysis is now operator opt-in, and the log-access ADR records the security-review tenancy model.
- e978f9c: Project admins can choose which Slack or Teams channels receive the "release notes await review" alert.
- 1e712c1: Fine-tune AI Readiness scoring to exclude dev investigation items and engineering deferrals
- 8ab654a: Release-notes review alerts now post to chat by default, and can be turned off from the admin console without a deploy.
- c7ce482: Release-notes review-alert settings tell the truth about dispatch, mark only genuinely shared channels, and refresh while a send is still delivering.
- 121eec7: Post-ship review fixes for context source labels: two more AI paths now honour source type labels and instructions, and the labeling UI is fully localized.
- 7841cfe: Post-ship review fixes: correct the log-access ADR's minter record and rename the workflow-id module to cover both id families.
- 41e312a: Fix prompt defaults set from the UI that silently never took effect, and give every binding surface a Personal option
- fc5d69d: Replace real names and production identifiers in example strings, prompts, and code comments with neutral placeholders.
- 2837944: Show why a publishing refresh did or did not notify contributors, in a new Notified column in the refresh history.
- d673ffa: Let a publishing project say which themes and post types its suggestions should favour, and have topic generation actually read them.
- 9d59d69: Give a publishing project one reprocessing run when its generation preferences change, instead of burying the content they skipped.
- b618b64: Show publishing topic generation in the Job Hub, from dispatch through to its terminal state.
- 0803117: Rename 'Done' Feature Maturation status display label to 'Requirements Complete' across all user-facing displays.
- 4817584: Sweep retirement for permanently unreadable repos; GitLab bulk-import probes; oauth-state and atlas remedy hardening
- 0c0f547: Repository access follow-through: PAT rebinding without disconnecting, repo-scoped sweep for Azure DevOps too
- 81836e2: Repository probe treats rate-limit walls as inconclusive; attach-PAT org no longer from caller input
- 9f9c9be: Recovery paths reset a No-access row's probe-failure counter, and the GitHub App link passes contrast in dark mode
- 4ce42b9: Sweep verdicts pinned to their credential snapshot; account-level probes stop flipping status on 5xx
- dae71a4: Repository status now answers whether Fabric can actually read the repo, not just whether the token is alive
- cd05de5: Retired the classic editor toggle and migrated the roadmap board's stage lanes to the three-status Feature Maturation Workflow (To Do / Discovery / Requirements Complete).
- 89ea6ab: Roadmap AI search shows a coverage note when a cold backlog was only partially warmed, and the shared story-embedding cache writes land in one database round trip instead of one per row.
- 3522358: Roadmap search results now show a relative match badge (best result = 100%), and AI search falls back to keyword results with an explicit notice when nothing matches semantically.
- a84ba80: Roadmap search now ranks results by relevance with title matches first; a new AI mode adds semantic ranking for natural-language queries.
- 403dd65: Roadmap AI search: fix active-toggle contrast, add a query-preserving "Turn off AI search" empty-state action, stop reloading the whole embedding corpus per search, and warm cold backlogs most-recently-updated first.
- 1febf01: Behind a default-off flag, block the app with an undismissable modal until a user has set at least one default role/function tag.
- a63b863: Behind the same default-off flag, ask each member to confirm their role the first time they open a project, and re-ask when an admin changes it.
- ee15cdb: Clearing a prompt default keeps the binding available for one-click restore.
- cc620b7: Act on the prompt feature's review feedback: modal overflow fix, list sort and unused filter, Org Overrides view, tier renames, and a Propose Change entry point.
- 2ffbeca: Replace the table-of-contents edge pill with a labelled spine that says what it opens.

## 1.13.5

### Patch Changes

- bb9065b: Allow the release BOM gate to discover and verify draft releases before publishing them

## 1.13.4

### Patch Changes

- 099b667: Meeting Digest: stop telling you a private meeting is already in the project (Fizzy #2170)
- de1b4f9: Show every prompt bound to an action in the catalog, and let people switch to one.
- 9e28087: Prove the batch prompt bind rolls back, and pin both prompt notification payloads against their schemas.
- 2d9631d: Let people clear their own personal prompt default from inside an organization.
- 0720af1: A prompt can now be bound to several actions at once, in one transaction.
- 89491d9: Give the refresh history's chat disclosure its own column, so the topic count can no longer be read as a channel count.
- 721c57d: Let a nomination cover several actions at once — chosen by the nominator, editable by the reviewer before approving.
- dd392da: Refuse to switch attachment sync on through the API while the feature does not exist.
- bce8441: Stop offering an attachment-sync setting that does nothing.
- a4a7729: Cover the authorization gate and the three WHERE clauses that had no tests.
- 4db8ac1: Require organization admin to fork a prompt into an organization, the same as creating one there.
- 6a142b2: Add a phase-aware project readiness checklist that shows what a project still needs before Fabric can work well on it.
- 8cfa12b: Let a project's phase be set after creation, so the readiness checklist can actually appear.
- 5152ec4: Tell the admins who can decide a nomination that one is waiting.
- f34ee87: Cover the fork scope choice with tests, so a permission gate cannot quietly turn Fork into a dead button.
- 9117fce: Listing system prompts now requires a session. It was reachable without one.
- a8ca018: Check that a nominated prompt is one its author may actually use, closing a path that could expose another tenant's prompt content.
- 471900d: Detect a codebase attached through a repository integration, and add Show All to the readiness panel.
- 70c2b7a: Let a personal default prompt override the organization's, for the person who set it.
- 23a6df2: Fix: the prompt queries module contained two NUL bytes, which made every text tool treat it as binary.
- 4e7ccc9: Let anyone propose a prompt as an organization or universal default, and give admins a review queue that shows competing proposals for the same action together.
- 115fc0f: Exercise the nomination lifecycle against a real Postgres, and apply the XOR rule to the last query that was missing it.
- 5e093bf: People subject to a universal or organization default prompt are now told when it changes.
- 9b9f4f9: Fix three ways a prompt-default approval could bind actions nobody chose.
- 9c20675: Correct the project-phase help text, which described behaviour that no longer exists.
- c7dc738: Project readiness items can now be acted on, newly completed ones are acknowledged, and link sources can be classified
- c535f62: Releases are now published only after a verified bill of materials is attached, so a partial build leaves a draft instead of a published release
- d7ef5f9: Show the readiness checklist on every project, inferring the phase when nobody has chosen one.
- ea826d9: Organization admins can see, in one list, which actions their organization has configured a prompt for.
- cd2e628: The prompt catalog now covers every agent the seeds bind, warns before an edit reaches several actions, and two authorization gaps are closed.
- 5583b29: Make "Clear Default Override" reachable for every action, and link into the catalog from where prompts are actually chosen.
- 7b4b4de: Prove tier precedence against real rows, and cover the catalog link that nothing asserted.
- 7c09b18: Cover four requirements that no test named, and make the shared-edit warning rule directly assertable.
- 1e2869d: Recognise a codebase indexed through the repository integration, not just the legacy column.
- c0621ff: Validate the notification ledger's leased-channel fence against existing rows, closing the last deferred schema obligation of the notification work.

## 1.13.3

### Patch Changes

- 0ba2106: An org or personal prompt default can now be cleared, falling back to the tier below, and a binding saved as "not default" no longer acts as one.
- 2995012: Databricks Claude prompt cache now extends across tool-calling agent loops instead of staying pinned at the first turn's prefix
- fbb9d0d: Use an attached file as the document itself, and stop offering it as generation input.
- f91412f: State the source mode inside the file upload rather than passing it from dialog state, which a debounced effect was overwriting.
- 5db9d2a: Prompts can now be browsed by the action they serve, at Feature Type › Action › Prompt.
- 47f71db: The prompt library now says which tier the default prompt comes from, and what else is available.
- 6a9b916: Document the dismissal of GHSA-8988-4f7v-96qf on the v1 `@opentelemetry/core` copy
- 949e0f1: Project document generator's finalize turn now keeps the prompt-cache prefix intact instead of discarding it on the run's most expensive call
- 6392243: Show which chat channels a publishing refresh reached, and why any were skipped or failed
- 96c3590: The Publishing Suite tab now lists past refreshes, so a run that failed or produced nothing stays visible after the next one starts
- affadab: Force the transitive `ts-deepmerge` dependency to 8.0.0 or later to clear GHSA-87mf-gv2c-c62c
- ab0c4d6: "View in Catalog" links a prompt to the actions it serves, and the catalog says which other actions each prompt is used for.
- 23324dc: Platform admins can now set the universal default prompt from the UI, and only they can.
- fe2f8bb: Register nine Temporal activities that workflows called but the worker never loaded — frame PDF export failed outright, and backlog analysis, daily briefs, story sync and orchestrator authority steps lost work.

## 1.13.2

### Patch Changes

- c1b2f83: AI Feature Assistant: an oversized attachment is refused up front, and a refused request no longer kills the chat thread
- 8a42283: Meeting Digest: the personal-meetings consent notice now accounts for importing a meeting into a project (#2170).
- 4202d84: Personal meetings: say when Microsoft cannot find a meeting, instead of failing (Fizzy #2170)
- 35c6852: Fix four things QA found on the personal-meeting import (Fizzy #2170)
- ecc77f5: Meeting Digest: stop returning another occurrence's transcript (Fizzy #2170)
- 49088fe: Authorize AI document generation against the project role model, so a read-only project member can no longer overwrite a document by regenerating it.
- 6304322: Create a project document from pasted source text, with AI drafting on by default and a type-scoped prompt to steer it.
- c1d53c4: Document agents now retry once with a larger output budget when the model returns nothing, and report the failure instead of silently leaving the document unchanged
- 931c295: Stand down every active document of a type when a new one takes over, not just one of them.
- e5f6760: Make a newly created document the active one of its type, standing the previous one down inside the same transaction.
- 45d2e17: Add QA Strategy document type to Prompt Library filter tabs, Set As Default dialog, and Prompt Binding Manager.
- 5841e8c: The Fabric Agent can now read the project's Security tab findings, enabling AI-assisted triage and ticket drafting from scan results.
- 258698b: Add an instance-admin AI Adoption dashboard showing how AI recommendations are received: taken as-is, edited, or replaced (Fizzy #2230, Phase 0).
- b868856: Show AI acceptance split by the model and prompt version that produced the output, alongside the changes that could explain a movement (Fizzy #2230, Phase 3).
- 84aa6d0: Let people rate AI chat answers, and record every human verdict on AI output in one place (Fizzy #2230, Phase 2).
- b41c2bf: Tag AI model calls with the feature that made them and the prompt version they ran with, so adoption metrics can be split per feature and per prompt (Fizzy #2230, Phase 1).
- c640bd1: Stop one malformed change costing the whole AI Update run
- add35bd: Add an Azure Monitor log source for bug analysis, and fix the context budget overshooting its cap.
- c034d0c: Stop AI Update losing a whole run over a missing sentence, and stop a search-indexing failure claiming the content is broken
- 60c894c: Cover the workflow-to-analyzer handoff for bug-analysis log context with a real Temporal execution test.
- dc91ce6: Make restore-point dumps work under row-level security, by proving the role sees every row before trusting it.
- e694985: Bug analysis can now use redacted application logs as root-cause evidence, behind a feature flag that is off everywhere pending review.
- a86cbd9: Tag chat calls where the answer is actually generated, so chat adoption is measurable at all (Fizzy #2230).
- 9354518: Tag the chat generation paths that actually run, traced from the entry point (Fizzy #2230).
- 4152117: The privacy consent banner can now always be dismissed, even in browsers whose tracking-prevention or policy settings silently block cookie writes.
- 41e900c: Count an attached file as source content, so a file can be used as the document with generation turned off.
- 43e6a9d: Switch the source mode to Use As-Is when Generate with AI is turned off, so an attached file is not routed into a run the user just switched off.
- eeb54cc: Cron routes now require the `CRON_SECRET` bearer token — the spoofable `vercel-cron` User-Agent fallback is removed
- 7409699: Surface Databricks-served Claude's cached-token usage in AI usage logging instead of showing every cached call as if nothing was cached.
- d498a7c: Databricks-served Claude now caches its prompt prefix, so repeated system prompts and conversation history bill at the cache-read rate
- 1b2d5b5: Send an explicit output-token budget on Direct chat turns so long answers stop being truncated mid-sentence
- 1b2d5b5: Stop a Direct chat turn that produced no answer from reporting success, and settle tool calls the model stream abandoned
- dc94140: Sweep documents left stuck on "generating" by a dispatch whose workflow never started, once Temporal can confirm nothing is running for them.
- 3d8ea3d: Point the two server-side document-title defaults at the shared type catalog, so the same document type stops getting two different names.
- 6ec108c: Sanitize rendered diagram markup before injection, give the prompt selector an accessible name, and parallelize two permission lookups.
- e59cca3: Offer "set as active" on any inactive document that has content, not only completed ones.
- 5169499: Drop the AI thumbs control and record spec-patch acceptance from the action itself instead (Fizzy #2230).
- 837472d: Make the OpenAPI spec-context feature flag a runtime toggle instead of an environment variable, and seed it on outside production.
- f7d103a: Stop the chat's engine pills from answering a click by doing nothing, and bound the orchestrator's MCP tool calls
- b2afe9c: Fix infrastructure deploys failing: the bug-analysis log feature declared a role assignment the deploy identity cannot create.
- f43e3f6: Run the generation started from an extracted file on the generation queue, and mark the document failed when that run does not finish.
- 4ac859b: Fix the two faults that stopped the bug-analysis log connector authenticating to Log Analytics.
- c06349d: Make every reader of a context row agree about what "not searchable" means
- 8f41206: Adopt knip for dead-code detection and remove nearly 200 verified unused dependencies across the monorepo.
- 442dcdc: Gate knip in CI so the clean dead-code and dependency baseline can't silently regress.
- 5fa0313: Demote or delete ~1,270 unused exports, types, and duplicate exports reported by knip, retiring ~12,000 lines of dead code.
- f8cdb1d: Remove 259 verified dead files reported by knip and the ten unused dependencies their deletion unlocked.
- b33ec22: Fix the bug-analysis log adapter returning nothing for real Application Insights rows.
- ae15a76: Add a repeatable script for granting the worker read access to an environment's Log Analytics workspace.
- ec8de91: Fix bug-analysis log context never reaching the model, and stop non-log MCP servers being probed as log sources.
- cb081a2: Bug-analysis log context: drop structured properties by default, require project-admin rights, and put log platforms behind a provider registry.
- 3db4c90: Make the bug-analysis log section consistent with every other prompt context source, and drop two parameters no caller sets.
- 6d603a3: Fix the weave-planners image, which stopped building, and put the other eleven langchain agents under the workspace-closure guard.
- 295743e: Answering an open question no longer loses the answer when a concurrently generated AI spec draft is accepted or rejected.
- b5f84b8: MCP project-context tools no longer report a whitespace-only extraction as readable text (Fizzy #2222).
- 0885731: Fabric MCP can now fetch a project's context sources — uploads, meeting transcripts, crawled links and notes (Fizzy #2222).
- d0630eb: Fix the defects that made Fabric AI drop the MCP servers you attached, hang on a tool call, or refuse a whole conversation
- 2fbc10a: Actually run no-parameter tools — the previous repair was a no-op against the real provider
- 1d535b4: Attach an OpenAPI/Swagger spec to a project and the assistant knows the API's endpoints, models, inputs, outputs and status codes when planning an integration against it.
- f280c7c: Run the api and temporal test suites in parallel instead of pinning each to a single worker.
- 51cc487: Pull-request review comments now say which lenses actually ran, so "nothing outstanding" can no longer mean "nothing was checked".
- b172bfc: Database promotion preflight now waits out a brief long-running transaction instead of failing the deploy on a single sample
- 9731c7e: Database promotion preflight now tells a blocked operator which `migrate resolve` form applies, instead of naming the bare command
- 8dfffdb: Let each project choose its own log source for bug analysis, instead of one setting for the whole deployment.
- a3578f3: Neutralize retrieved context before it reaches a generation prompt, so a channel message cannot forge the scaffolding the agent trusts.
- 75b751e: Bound one attempt's contributor-email walk and give it a ledger cursor, so a large roster converges instead of being killed mid-send.
- 9d1d377: Publishing Suite: the chat broadcast now heartbeats as targets finish, so a healthy fan-out is no longer killed as though it had stalled
- 60ac782: Publishing Suite: the chat broadcast's documented retry contract now matches the code — one attempt per channel, per cycle
- 7f7b0df: A mail-key outage now delays a contributor's publishing email instead of losing it, for the recipients whose only channel is email.
- f94fd85: Deferred contributor emails now actually send: the hourly sweep claims each overdue obligation, re-checks the recipient, and delivers once the mail key returns.
- 97574bb: Confine the leased delivery statuses to the email channel, so a third notification channel cannot be swept, claimed or delivered on email's terms.
- e9bb882: Publishing Suite: the hourly reconciliation sweep now clears stale contributor-notification obligations as well as stale cycles.
- 02e313b: Publishing Suite: a ready suggestion cycle is now broadcast to the project's selected Teams and Slack channels
- 05e31be: Let a project pick which Teams or Slack channels a publishing run should broadcast to, and give those broadcasts their own delivery ledger.
- e29bfc0: Stop retrying GitHub repository connections whose refresh token the provider has revoked, and prompt the project owner to reconnect instead.
- 010fbb9: Regenerate the Prisma Zod schemas for project repository integrations so `refreshTokenRejectedAt` validates correctly.
- c39a8e0: Run tools that take no parameters — `@ai-sdk/openai@3` was dropping their calls silently
- 1d9f6e7: AI document assistant can now replace every instance of a phrase in one edit instead of silently changing only some occurrences.
- d8cd21d: Temporal replay validation now fails when it replayed nothing, instead of reporting success on an empty fixture set
- a678ea8: Add GitLab and Azure DevOps repository pickers to project Settings, and fix the finish step's broken "Project settings" link
- 3f6edd2: Re-enable bug-analysis log context outside production, now that the deploy blocker is gone.
- df0701f: Drop the dead control-deck rail from the simple agent interface, offer the model picker in both modes, and default to Claude Sonnet 5
- 30cdbd0: Ship the licence and attribution notices inside every container image we publish, and enforce it on every pull request.
- 973e717: Show the reason a chat tool call failed instead of an empty red box
- ce00364: Add Focus Mode to Project Atlas and the Feature/Bug Spec Editor with keyboard shortcuts and isolated sidebar collapse
- 8c8996b: Stabilize system-prompt date prefixes so provider prompt caching (OpenAI, Anthropic, Databricks) actually hits.

## 1.13.1

### Patch Changes

- 96f99d6: AI Feature Assistant: attaching an image no longer kills the chat thread
- 390f837: Hourly OAuth-state cleanup cron no longer 401s on every scheduled tick, and a configured `CRON_SECRET` can no longer be bypassed.
- 116cb89: MCP gateway agents can now file feature requests with `fabric_create_feature`, deduped by title so a repeated request returns the existing item.

## 1.13.0

### Minor Changes

- 82e037a: Meeting Digest: you can now add one of your own meetings to a project as context (#2170).
- 4286e0f: Authenticate the Databricks AI provider with an OAuth service principal (client ID + secret) as an alternative to a personal access token

### Patch Changes

- 162fe28: Meeting Digest: three corrections to the opt-in on-device cache for personal meeting summaries (#2104).
- 5967a84: Meeting Digest: three fixes from staging QA of the personal meeting summaries work (#2104).
- ccbe5ba: Stopped the AI Assistant invoking Excalidraw for non-diagram requests and fixed diagrams erroring with "Diagram has no elements".
- 53219c9: Stop an unparseable attachment-retention entry from silently clearing the configured window instead of being refused
- bb528b0: Fix `canEditProject` so an active ProjectMember row takes precedence over the caller's org role, honoring per-project demotions.
- 9e60657: Restore the gitlab-official MCP catalog row: curate it so the registry seed cleanup stops deleting it, and re-run the enterprise seed to recreate it.
- fd66b95: Record a documented dismissal for GHSA-ggr8-5vv4-36mx (deepmerge-ts via the Prisma CLI's config loader). The advisory is patchable by a pnpm override; we decline it because that forces an unsupported major into a third-party CLI's own loader, for an availability-only flaw on a build-time path no untrusted input reaches. Unblocks the high+ dependency gate on every branch.
- 74e6a07: Surface document generation failures in the editor immediately instead of leaving the "Regenerating Document…" spinner stuck for 5 minutes.
- 1677a38: Run the Evidence Docker builder through execFile with argument arrays so caller-supplied paths and image names never reach a shell
- c593263: Cut the Fizzy import pickers' board listing from multi-MB to low-KB by opting into the upstream `fields=summary` card projection.
- 1f237f1: Retry Microsoft Graph GETs that fail with a transient 502/504 gateway error instead of dropping the sync (#2859).
- 7c1756b: Security: raise the hono and @hono/node-server override floors above their patch lines, closing HIGH GHSA-88fw-hqm2-52qc and 17 lower advisories the old floors admitted.
- 955b4f5: MCP gateway: new `fabric_create_bug` tool that files deduplicated bugs, and `fabric_list_features` now returns and filters on work-item kind.
- 09f27d0: Sanitize the `redirectTo` query param on the login, signup and onboarding forms so a crafted link cannot redirect off-origin after sign-in.
- 58048f0: Stop OpenTelemetry host-ID detection from recording a machine-id ENOENT exception on every container start
- a0d43b6: Recover 42.6 MB of headroom under Vercel's 250 MB function limit by dropping Prisma's unused database engines from the traced bundle
- a12f201: Publishing cycles stuck PENDING now raise an alert on an hourly sweep, and the email claim can no longer re-take an obligation that is no longer owed
- 25b6452: Stop paging engineers for customer-side QA pipeline sync failures, and surface a reconnect action only where reconnecting is genuinely the fix.
- 4f8d4ec: Take the full Next.js production build off the type-check critical path and persist TypeScript incremental state across CI runs
- ea0d249: Switch the roadmap Stage filter to Maturation V2 statuses (To Do, Discovery, Done) and enforce strict closed item isolation.
- e3084bf: Log the expected "Microsoft not connected" Teams state at warn instead of error, so it stops polluting prod error-level monitoring.
- 5b2efba: Attachment retention is now configurable per project and per organization, cascading to the 90-day default.
- bd2af29: Correct stale code comments claiming Better Auth's `incrementOne` is emulated/non-atomic on the Prisma adapter
- 4c071c6: Text-to-speech now decrypts the tenant's OpenAI provider key instead of sending the encrypted blob as the bearer token.
- f01491d: The 2FA gate now denies by default: any request that freshly mints a session for a 2FA user is challenged unless its path is explicitly exempted.
- 0987cac: Require a fresh second-factor verification, not just the password, to disable 2FA, rotate the TOTP secret, read it back or regenerate backup codes
- 4ef3594: Record an auth.login.success audit row when email verification auto-signs in a non-2FA user
- 291065b: Add Hidden status option to Feature Maturation V2 workspace editor status dropdown matching the Classic editor's Hidden control.

## 1.12.0

### Minor Changes

- f256350: Fix four 2FA gaps; BREAKING: Google idToken sign-in now returns UNAUTHORIZED, closing a bypass that skipped the 2FA challenge for non-web clients

### Patch Changes

- 92473ac: Add test coverage proving the account-level 2FA lockout also protects bridge-created challenges from the magic-link/OAuth sign-in path
- a186961: Add a contract test that fails when better-auth's 2FA challenge shape drifts away from the replica that gates magic-link and OAuth sign-ins
- c7ad3c6: 2FA sign-in lockout now uses better-auth's built-in policy (10 failures/15-min lock), replacing a Redis counter that could lock out legitimate users.
- f636c70: Show the "account temporarily locked" message in the 2FA settings dialog instead of the generic error when the step-up attempt cap is hit
- 2c557c0: Cap repeated failed 2FA verification attempts made from an already signed-in session, which previously had no per-account limit
- 2bba951: MCP: enforce the OAuth refresh circuit breaker, and only let evidence of a dead grant trip it
- 67066ba: Enforce user verification on passkeys so passkey sign-in legitimately satisfies 2FA instead of silently bypassing it
- 3c8cbdd: Index the publishing delivery ledger for the deferral drain page and the lease-reclaim scan, so both stay bounded as the backlog grows.
- 1d32b4a: Email-verification links no longer sign a 2FA user straight in: `/verify-email` now raises the same second-factor challenge as magic-link and OAuth.

## 1.11.5

### Patch Changes

- 3c9ccfa: Microsoft 365 now requests the Graph permissions its features actually call, so sending chat messages, sending mail, creating calendar events and listing directory users stop failing with 403
- 76e50b0: Stop an AI edit inside a code fence saving as old+new text, stop a routine save conflict reading as "Internal server error", and stop a failed AI turn poisoning the next
- f7c0d83: Stop a raw wire code reaching the user, and announce when a stalled assistant recovers
- 23ba696: Make the assistant's empty-turn diagnostic actually record why the turn ended, and pin the Attachments spacing it silently changed
- 60863d8: Tell the user when an AI run has gone quiet, and name the provider whose credit ran out
- b94ec7d: Fix a deferred save that could be cancelled or run against stale editor state
- 384939d: Document generation on reasoning-capable models gets output-budget headroom for thinking tokens, and truncated generations are now detected on gateway providers.
- b02705d: Stop document-generation retry storms from wedging agent containers: fail fast on truncated tool calls and bound streaming buffers (#2774)
- 392c6d4: Record when an agent run ends with tool calls and no text, the one path that still leaves an empty turn on screen
- f3056b2: Log the empty-turn trace at info rather than warn, since the ordinary tool-calling turn reaches it too
- 5e89bc0: Stop a deletion that spans a code-fence boundary saving the old text joined onto the new
- 188aedb: Add a read-only audit that finds feature specs whose fenced code blocks still hold text the AI accept path joined instead of replacing
- 47e337c: Harden Temporal PartyKit publishers: broadcast activities never throw, publish requests time out, and missing realtime config is logged at boot.
- 862eb89: Stop a resolved incident being re-inserted forever, expire delegated AI tokens with the run rather than during it, and stop two log paths reporting benign outcomes as errors
- 3bbe7f4: Stop the worker abandoning work on shutdown, starving its own database pool, and losing live streaming to reaped Redis connections
- d4476f1: Give the delivery ledger a deferral deadline, an attempt count, and two new states, DEFERRED and EXPIRED, to represent a deferred obligation.
- c3fb012: Rename the recoverable AI proposal dismissal state from Backlog to Rejected across the review action, archive panel, status labels, and accessible copy. Existing `BACKLOG` storage and API values remain unchanged for compatibility.
- 5cfa73d: Surface an AI run that fails after its response already succeeded, instead of leaving the assistant silent
- 7bc38e8: Stop an AI stage transition silently overwriting an edit that landed while it was running
- b4a226d: Fix 2FA login 500 by adding the twoFactor lockout columns better-auth 1.6.22 writes on every TOTP verify

## 1.11.4

### Patch Changes

- 504a8cf: Project Management settings: the auto-close and attachment-sync toggles now name the connected PM tool instead of always saying "the PM tool"
- 6c542df: The "Image unavailable" placeholder no longer leaks into saved story and document bodies, and failed-media placeholders are no longer pushed back to the PM tool
- 49b5c7f: A broken image is now actually hidden behind its "Image unavailable" message instead of rendering its native broken icon directly above it
- 7127305: Broken images in the story and document editors now show a readable "Image unavailable" placeholder instead of the browser's native broken-image icon, and failed PM-tool media imports are styled rather than rendered as bare italic text
- 3e245f1: Unavailable media in a story or document now reads as one consistent state instead of two unrelated-looking errors
- b1181ac: Pre-meeting agenda generation now uses an editable prompt from the Prompt Library. Teams can fork the "Meeting Agenda Generator" prompt and bind it at organization or personal scope to tune agenda output — item count, ordering, emphasis and section wording — without a deploy.
- 652540d: "How this agenda was built" now names the prompt that produced the agenda, not just the data that went into it. Now that the agenda prompt is editable, an agenda's shape can change with no deploy, and the expander records which prompt and version shaped each run.
- 45435e3: The agenda button on a meeting row now says what it will do. It opens the agenda panel in every state, but always read "Generate agenda" — including next to a row already marked "Agenda ready", where it looked like an offer to overwrite an agenda that had just been written. It now reads "View agenda" once one exists, "Retry agenda" when the last attempt failed, and "Generate agenda" only when there is nothing there yet.
- c458952: Close the two gaps the post-ship review found: three more AI chat surfaces never shrank images, and two more orchestrator starters had no wall-clock ceiling
- 7eed77b: Stop the AI Assistant dying on a conversation the provider refuses, and surface the provider's reason instead of an empty 400
- 086d941: Draft test cases on every route to Ready for Dev, and bill the manual draft to the project's own organization
- f955133: Recover a test-case revision the structured-output schema rejected, instead of returning an internal error
- 3d5f394: Never hand the AI provider an empty message history, and share one history-shaping helper across all six agents.
- bd5ba9e: Stop a reworded acceptance heading proposing to wipe the criteria column, and file every AI generation under the project it ran for
- e06fc69: Project context, the wizard and workspace documents now accept XML, YAML and JSON, and refuse unsupported files before upload rather than after.
- 3abbb86: Couple the drafting-failure redaction to the error the encryption module actually throws
- f27a1c4: Expanding the agent drawer to the full page now works while a reply is still streaming, instead of being blocked until it finishes
- 43f3770: Scope the default-agent availability check to the provider general chat actually runs on.
- 12a884a: Make the unified-agent-interface rollback actually roll back: gate the nav destination on the same flag as the route.
- af52d20: Stop an automatic review billing again for a commit it has already reviewed.
- dc97ee6: Suppress the destructive re-index warning when a codebase has never been indexed, and prompt the user to run the first index instead.
- 84b1bb2: Documents: tables no longer degrade into raw pipe/dash text after an AI Assist edit, and documents already damaged that way repair themselves on load
- 4777aa8: Read and comment on a pull request in GitLab and Azure DevOps, not only GitHub.
- 0bf47d3: Publish the implementation-verifier persona to Factory, and stop the document editor's status cluster squeezing out the project name on a phone
- c60cb6c: Stop shipping the LangGraph dev CLI into production agent images
- f268c32: Recover when a review's comment was deleted, and retry a comment the lenses already earned.
- 5924c81: Pull-request review findings now carry a remediation field, the QA depth tier reaches the model, a project can declare the imports its architecture requires, the dismissal rate is measured, and a review can be posted back to its pull request.
- 82a80ef: The revise-from-implementation control on a test-case row is labelled "Revise", so it stops truncating the case title.
- 23cfe10: Strip the drafting-attribution marker from a QA warning wherever the model wrote it, so the raw `Drafting revealed:` text stops showing in the analysis prose
- 5dc3ba0: Repositories connected with a personal access token (PAT) are now visible to Atlas.
- c7573ec: Move the nanoid override off the version a high-severity advisory now names.
- ddfbe5f: Log when AI-drafted acceptance criteria have to be recovered from the description
- 43eda86: Fix two Azure DevOps defects found by reading the code rather than running it: the API path named the wrong project, and the diff was the whole file twice.
- e78cef2: Stop the AI error toast from firing for background suggestions and for uploads whose caller already reports the failure.
- 374d97b: Pull requests can be reviewed automatically from GitHub's webhook, the model is shown the line numbers it must cite, and the analysis says who closes the gaps it found.
- cd0ba81: Cover the test-case auto-draft on the feature editor's own stage transition, which nothing asserted.
- cef09d1: Publish the implementation-verifier persona where Factory actually reads it, `.factory/droids/`, instead of an `agents/` folder the CLI never scans.
- 086d941: Stop the feature header's breadcrumb colliding with the PM-sync chip on a phone
- 43c17fd: Let the Orchestrator tab choose which model it reasons with, matching the picker Direct already had
- d1cc21c: Fix the pull-request comment update, which 404'd every time, and document the setup an operator and a team each need.
- 14b7bb2: Offer every connected repository in the pull-request review picker, not only GitHub, and correct the docs that still said GitHub-only
- 45435e3: A prompt whose body has no usable content is no longer accepted silently.
- fb0ecfc: Prompt version history can now be compared and restored. Selecting an earlier version shows a line diff against the current one, and restoring saves that body forward as a new version — history is never rewritten, and agents bound to the prompt pick the restored body up the same way they pick up an ordinary edit. This replaces a "Compare" button that only reported the feature as unavailable, and it means a prompt whose default text is seeded once (agent prompts are insert-only) can be walked back from the UI instead of by hand.
- 9bc7f6b: A prompt body made only of invisible characters is no longer accepted.
- 8420b42: Publishing Suite's suggestion cadence now defaults to manual generation instead of weekly.
- c052fc9: Notify project contributors in the app when a publishing suggestion cycle finds topics they contributed to.
- 4985182: Publishing suggestion cycles now email the contributors they are about, alongside the in-app notification, behind an opt-out preference.
- 764c9f3: Fix publishing suggestion cycles being reported as superseded when a persist activity retried after already committing.
- f24aa0d: Attribute test-case drafting and step revision to the project they ran for
- 2774840: Remember which comment a review was posted as, guard the webhook's foreground reads, and delete a duplicate composer the tests were pinning instead of the live one.
- 8c7cc45: Heartbeat between embedding batches so a large backlog cannot trip the analysis activity's heartbeat timeout, and align the per-input token cap with the model catalog.
- 4a44d0c: Close the four gaps left open by the QA follow-up work: the document editor's phone header, the starved project name, an uncapped AI endpoint, and features created straight at Ready for Dev
- 5d65459: Test cases now draft automatically on the default flow too, after the feature review — previously only test-first projects ever got an automatic draft.
- 1824fa6: Fail fast with a clear message when the AI provider account is out of credit, instead of retrying five times and reporting a generic failure.
- 0289329: Recover a test-case revision from four more rejected-completion shapes, and stop a failed background continuation from disappearing
- f24aa0d: Recover acceptance criteria a model folded into the feature description instead of returning them separately
- 2747c2c: Enable file, story and user mentions in Loom Orchestrator, and move the agent/model picker into the shared chat module
- 55cf2dd: Stop a truncated diff carrying a character the source never had, and stop a failed file read looking like a whole file was added.
- 2aaad47: Review a pull request for every project that connected the repository, not whichever one the database returned first.
- e21b661: Stop a deployment activating an encryption key version it holds no material for, and refuse to start a worker that has one
- cca17f4: Surface every AI failure as a clear error toast, from any provider and on any AI surface, instead of the assistant silently going quiet.
- 07535ad: Fix the architecture lens's audit record, which had started reporting a constant instead of what the run actually saw.
- 3b84bd2: Remove 27 unused files from the AI chat surfaces ahead of the unified agent interface work
- 2b22eed: The QA analysis button's tooltip now says when pressing it also starts a drafting run.
- bd99d6e: Make the project name readable in the feature header on a phone
- dd4ebeb: Let the floating agent drawer expand into the full page without losing the conversation.
- 59a0913: Add the unified agent interface rollback flag and persist the simple/advanced interface mode per user and organization.
- dd4ebeb: Persist the last-used agent in the unified agent interface, and tell the user when a saved agent is no longer available.
- dd4ebeb: Give the full-page agent chat a nav entry, so it is reachable without knowing its URL.
- 43f3770: Retire Nexus into the unified agent interface: the chat nav entry and the /nexus route now lead to one surface.
- 4578ad1: Make the AI usage interceptor report its own blind spots instead of dropping them silently
- ee54f16: Record AI usage from providers that report tokens under OpenAI-compatible field names
- 3102f1f: Record AI usage again for providers that report tokens as a v6 breakdown object instead of a plain number
- 7b1bcf5: Match a pull-request webhook to its project whichever URL form GitHub sends, instead of missing repositories stored without the `.git` suffix.
- 756532f: Batch embedding requests are now split to stay under the provider's per-request token limit, so a large backlog no longer fails duplicate detection outright.

## 1.11.3

### Patch Changes

- 93ff9e6: Add the data model, API surface and UI states for bidirectional PM attachment sync
- b988ac1: Searching the Roadmap no longer yanks you back to a previously deep-linked tab — `?tab=` is now consumed once and stripped from the URL.
- 2ebec64: Publishing Suite projects can now set how often topic suggestions are generated, how far back they look, and generate suggestions on demand.

## 1.11.2

### Patch Changes

- 3a3eb76: The historical edit-clock backfill now fills each batch in one statement instead of one per row, and runs after the catalog seeds rather than ahead of them.
- 22ee9b2: Two test fixtures no longer cast away the type error that was hiding missing required User fields.
- 7898151: Pins the three last-edit attribution behaviours that the deployed environment could not exercise.
- d5732a7: The historical edit-clock backfill no longer credits an earlier author for a change they did not make, and repairs the rows where it already did.
- 82ca759: The real-Postgres last-edit suite now runs in CI, and the concurrency guard no longer fires on writes that are not edits.
- 16094b5: Repairs four real-Postgres suites that could not run, including the coverage ranking left unverified by the semantic edit clock.
- 98c72d0: Runs four real-Postgres suites in CI that previously reported green only because they never executed.
- 8c6275d: Corrects a database test that still asserted the old Feature Maturation V2 default, and had been failing unnoticed since the default was flipped.
- 9498969: Rename the user-facing "Feature Proposals" label to "Proposal Inbox" across the proposals drawer, meeting digest copy, onboarding tour, and API docs.

## 1.11.1

### Patch Changes

- d2b8ee1: Stop the status page saying "All systems operational" above a live major announcement
- 5207677: Cap the Next build's page-data workers so the web build stops being OOM-killed.
- d1cea22: Profile the web build's memory over time to establish whether it leaks or simply peaks
- 8a88ef3: Report the web build's peak memory, so the recurring OOM can be measured instead of guessed at
- 30506b8: Feature "Updated" times and authors now track real ticket edits instead of Prisma's row-write clock, which derived summary and hash writes also moved.
- f34cb73: Generated branch edges no longer loop back on their own condition, and a template reference to an object now yields its JSON instead of `[object Object]`.
- e0a36eb: Fix Release Notes delivery to Teams and Slack channels, and surface the per-channel reason when a chat delivery fails.
- eed30b3: Block a push when the local blocked-term list is older than the shared one, before any ref reaches the remote
- b4e7e21: Run history gains a status filter and shows how each run was triggered; per-node input is recorded; an execution now names the version that actually ran; and the unauthenticated webhook health check no longer returns the workflow's name.
- b6d11f7: Pausing a workflow now takes its schedule down, condition nodes evaluate `.includes()` and node labels containing spaces, and the workflow docs are rebuilt from the live registry.
- 6594720: Release-notes reviewers now get an email, excluded items no longer read as deleted, and email failures stop being recorded as delivered
- bb789a4: Move npm publishing to trusted publishing (OIDC) and split client delivery out of the release workflow
- 1895b38: Add per-project stage visibility so hidden Feature Maturation V2 stages are omitted from the stage dropdown without affecting existing assignments.
- 3830183: Score spec readiness for bugs against a bug-specific rubric, and fix AI Readiness evaluation
- 065d4f6: Fix request spans never being persisted, so audit.tracedRequest stops serving an empty list
- 58b929a: Approving or rejecting a stale release-notes review is now a neutral no-op instead of a red "Failed to approve" banner
- 4137f2e: Turn status-announcement notifications on by default, and treat the flag as a kill switch
- 1926ee9: Show the auto-generated table of contents on feature work item pages, matching the document editor.
- 479122d: Fix uploads being refused for files the operating system does not register a MIME type for, such as `.md` on Windows
- 4747909: Workflow Editor: the canvas now fills the window instead of collapsing to a ~210px strip
- 4747909: Workflow Editor: publishing, unpublishing and rolling back a workflow now require ownership, not just membership of the organization that hosts it
- b14cc06: Cover the last of the Workflow Editor scenarios that had no test: duplication, invalid and unsaved-graph runs, list tenancy, and per-node execution logs
- eb0aaf7: Scheduled workflows now actually record their runs, and AI-generated workflows can no longer contain node types nothing can execute
- 06d7cb2: Cover the workflow tenancy gate directly, so the rule the publish lifecycle depends on is asserted rather than assumed
- 5ccbe59: Webhook-triggered workflow runs now honour the concurrency cap and run ceiling the manual path always had, and a run that fails to start is recorded as failed instead of sitting queued forever

## 1.11.0

### Minor Changes

- 1968b98: Meeting Digest: transcripts and summaries can now be expanded into a large in-place reading view.
- c02bb71: Meeting Digest: the whole meeting panel can now be expanded, not just the summary and transcript sections.
- b90e4ee: PM field mapping: derive content fields from the work item form definition, and preview the content a mapping would produce.
- 3c9ee77: PM field mapping: suggest fields from one representative ticket instead of making admins hunt through a several-hundred-row field catalog.
- 1917366: The Projects nav item now shows up to three quick-access shortcuts: your favorites first, remaining slots filled by recently opened projects.

### Patch Changes

- 673e83e: Action items captured from meetings and monitored chats can now be routed to enrich an existing ticket instead of always proposing a duplicate new one, with a diff preview and per-item override.
- a3c150e: Automatic activity capture no longer records the 75 read procedures that declare POST because they take a request body, so the audit log stops filling with reads.
- 8612835: Meeting Digest polls (agenda generation, insight extraction) now continue while the tab is hidden, so a generation that completes in the background reaches the UI instead of freezing on "Drafting…" until a reload.
- 6d63ab7: Surface terminal agent errors in chat instead of failing silently, and stop generating the malformed tool-message history that made the provider reject document generation with an empty-body 400
- 4cf4819: Burn-rate alerts now create an incident instead of being accepted and discarded, so `ErrorRateIncident` stops being permanently empty.
- 6db78ee: The customer status page no longer reports "All systems operational" when nothing is being monitored.
- e040b1b: Status announcements about a provider are now hidden from tenants who never connected that provider, which the schema already promised but nothing implemented.
- 15f4b2c: Rejected public-API key attempts are now recorded in the owning tenant's audit log when the key's secret verified, instead of being written where no read surface could reach them.
- d8f0d5e: Correct the audit_log index migration: it applies automatically, and the manual-application note it inherited was wrong.
- 30aa646: Stop the audit-retention purge from deleting rows that an audit seal already covers, which would have made the tamper-evidence chain report tampering.
- 3a38d72: Meeting Digest cleanups from the 2026-08-03 regression run: expired or stale-version personal-summary cache entries are now deleted on read instead of lingering in browser storage, and the regenerate-over-edited-agenda warning uses the app's confirmation dialog instead of a native browser confirm.
- 4762111: Corrects two false claims in the customer-status doc — one of which was wrong when it was written.
- 2cb3793: Add a customer-facing System Health dashboard, capture every successful mutation in the audit log automatically, and fix three defects in the external API-key surface.
- 2f2a7a2: The Meeting Digest page now has separate "Upcoming" and "Calendar" tabs, so you can view either without scrolling past the other.
- b117716: Add an auto-generated, collapsible table of contents panel to the document editor with click-to-jump navigation.
- 1c46919: Proposal review diffs now show the text that actually changed, instead of the first 80 characters of each side.
- 7f0fb9e: Route Fabric marketing and documentation traffic through consent-aware PostHog analytics, make TechFabric ownership explicit, send contact intent to TechFabric's contact experience, and forward confirmed Fabric newsletter opt-ins into GTM Brain.
- f7ed299: Fixes two GitLab OAuth callback tests that failed on master because the test performed real network I/O.
- 15f4b2c: Adds `/api/health/ready`, a dependency-aware health check with a per-check body, and documents why `/api/health` must stay shallow.
- 34a8820: Fixes AI Readiness evaluation failing on longer specs by replacing the hard 500-token output cap with a scaled budget.
- e1174d0: Job Hub reports a failed Slack backfill's real reason, and a channel's failure now shows on its connection row from the first failure.
- 8de6c64: Job Hub no longer reports an empty code index as success, leaves a finished job showing a queued step, or mislabels a cancelled index as a timeout.
- fbfa961: Force js-yaml >=3.15.1 / >=4.3.1 to clear the !!omap quadratic-CPU advisory (GHSA-5p4m-2wfm-xmqj).
- fd12916: AI-merged work-item bodies no longer accumulate HTML entities like `&#x27;` where an apostrophe belongs.
- 1d4067c: Update mermaid to 11.16.1, picking up its prototype-pollution hardening (GHSA-c4c3-pg64-4m4v) and diagram rendering fixes.
- eb69b4e: Patch seven high-severity nanoid advisories that were failing the dependency audit repo-wide
- ec67b72: Enable the Helm chart's NetworkPolicy by default so a bare-values deploy is segmented rather than wide open
- 48cfde2: Fix the GitLab OIDC trust policy, which trusted a branch no pipeline pushes to
- c6dfb0d: The README now states the real Apache-2.0/MIT license instead of "Proprietary and confidential", and the legal pages say which deployment they cover.
- 60153a7: Parameterize the GitLab/EKS deploy wiring so the Helm chart is no longer pinned to a single AWS account
- 07285bb: Pin the catalogued Azure DevOps MCP command to 2.8.0 so a new connection can't silently land on the consolidated tool surface
- 07285bb: Fix PM capability reads failing with a 500 on any project that has saved an inbound field mapping, which left the mapping panel with no picker at all
- ff3541d: PM field mapping: stop enumerating the whole field catalog on every settings-page load.
- a331511: Revives the request-span DB instrumentation, which had silently captured nothing since the Prisma 6 upgrade because it depended on the removed `$use` API.
- 979d402: A work item's type now decides its AI template on the server, so converting a feature to a bug no longer regenerates it with the old type's spec.
- 47edf88: Reverted the Fizzy-style notification deck: the bell popover and the inbox no longer cascade stacked notifications into a deck with collapsed strips. In stacked mode, notifications render as a flat list of cards again.
- 20f0c29: Reverted the floating notification pile: unread notifications live in the bell popover's stacked deck again, and nothing floats over the app surface. This rolls back the unreleased pile experiment, so released behavior is unchanged.
- ec195ad: Stop action-item routing from dropping a candidate whose cached embedding row disappears mid-run.
- 58f4c5a: Route action items through the shared matching stack, read whole tickets, and let a reviewer turn a rejected match into a properly-drafted new ticket.
- 7a0fde0: Action-item routing now caches ticket embeddings instead of re-embedding the whole backlog on every ingestion run.
- 014d70a: The Create-vs-Enrich routing judge now sends an output-token ceiling, so a runaway generation fails as an error rather than hanging the ingest.
- 8999af0: Scope Azure OIDC id-token permissions to the jobs that need them, and harden the OIDC bootstrap script to a least-privilege, per-environment design.
- ab7697a: Request spans are now persisted with the tenant that can read them, so traced requests actually show database activity.
- b1f1200: Make a superseded status-announcement sweep actually stop, instead of racing its own retry
- 6edb321: Fix status-announcement notifications reaching only one organization when a person is owner or admin of several
- f0a023d: Notify organization owners and admins about live high-impact platform status announcements, behind a default-off flag
- 7c84f94: Fix status-announcement notifications re-sending every 5 minutes to anyone who read one
- a944b18: Fixes two WCAG AA contrast failures on the customer status badges, and adds a test that computes the ratios from the real tokens so they cannot regress.
- e0201b6: Adds a dual-mode Specification Readiness bar with an AI Mode toggle to the Feature Maturation Summary & Questions tab.
- fc7307a: Fix sub-AA contrast on the System Health status badges, stop a datastore failure blanking the whole dashboard, and correct three documents that asserted things the code did not do.
- a2ebc72: Fix three defects in the System Health dashboard and audit activity capture found during staging verification.
- 15f4b2c: Adds integration coverage for the customer status overview assembler, including the per-signal degradation that keeps one failing datastore read from blanking the whole status page.
- 29c9229: Fix automatically-captured audit rows landing in the wrong tenant, cap unbounded global reads on the health dashboard, and add the time-ordered audit_log index the seal and retention jobs already assumed existed.
- af20079: Converting a work item's type now regenerates its body through the new type's template, and a mixed-type merge follows the surviving item's type.

## 1.10.0

### Minor Changes

- ff1e08c: Meeting Digest: opt in to remembering personal meeting summaries on your device, so re-opening a meeting is instant and costs no AI tokens.
- f09efa0: Meeting agendas now aggregate context across a recurring series and separate carried-forward "old business" from new items.
- 04f8537: Meeting action items now link to related features and bugs, with back-references on the work item.

### Patch Changes

- ff95a9a: Meeting Digest: an awaiting-transcript meeting no longer gets pushed behind "+N more" by the viewer's own personal calendar entries.
- f12cdf6: Meeting Digest now shows included meetings whose transcript has not synced yet as inert "Not synced yet" rows instead of omitting them.
- ec930b4: Meeting Digest: signing out from the sidebar now clears personal meeting summaries cached on the device.
- 9d8d395: Fix the meeting agenda under-reporting truncated context when most open action items carried forward.
- 85dc2a0: Meeting agendas now spend their whole open-action-item budget on genuinely new work.
- 53ab6d9: The architecture review lens reports circular imports, computed from the reviewed project's own index rather than asked of a model.
- 8e39484: Bump brace-expansion 5.x to 5.0.9 (GHSA-rgw5-rvv9-x895) and drop the now-moot 1.x/2.x dismissal
- 263ac08: Clear both high-severity `brace-expansion` advisories by raising the 1.x and 2.x override floors to their patched releases.
- 9041fa5: Fix dead AI-busy gates, stop-request swallowing, and the "AI is generating" pill falsely appearing during page-load handshakes.
- 74188d8: Living Documents auto-refresh gains a Daily cadence, with the jitter window scaled so daily means daily
- 778a7e8: Clear the five high+ dependency advisories published the evening of 2026-08-03
- b2c0efa: Group the Meeting Digest's upcoming meetings by day, load later days on demand, and show which meetings already have an agenda (#2106).
- 3f24da1: Refresh the Meeting Digest's agenda indicator when a generation finishes, not just when it starts (#2106).
- 0dcb036: Fix two defects found during staging QA of the Meeting Digest day headers (#2106).
- 35360d4: Make the public docs screenshots reproducible, and add two more: the Cases segment and the CI findings list.
- 01c35f8: Documents can refresh on every deploy, not only on a schedule
- 68dccea: AI-drafted test cases now arrive tagged with their test-pyramid level instead of landing unclassified
- 1f23ced: Turn on the temporal worker's sandbox wiring, so scripted QA runs can execute.
- 9b157cb: URL source ingestion now fails fast instead of retrying when a URL returns an unsupported binary content type (e.g. SVG images).
- 439b507: Greet a first-time account with a two-choice welcome dialog — take the guided tour, or explore alone — instead of the area-listing drawer.
- 988023c: Fix Daily document refresh silently behaving as weekly
- 4a22cac: Fix the Document editor masthead overflowing under the AI assistant panel at narrow widths
- 2f8af5e: Stacked notifications now render as a Fizzy-style deck: unread notifications pile behind the newest one as collapsed strips, and clicking the pile fans them out into the full card list. Read notifications sit flat below the deck, and the Unread tab stays flat (everything there is unread already). The stacked-mode empty state and load-more footer regained their container frame.
- d428e1a: Point users who have never taken the "Get started" tour at its sidebar launcher with a one-time callout and a quiet marker.
- bd7845c: Keep the "Get started" callout from opening against a launcher that has scrolled out of view.
- dac0531: Mark the "Get started" launcher with a "New" badge instead of a bare dot.
- 90685a7: Fixed an issue where highlighting text on a feature page could duplicate its acceptance criteria and corrupt the document.
- bab7063: Support uploading .html, .htm, and .xhtml files as project context and as feature assets, with their text available to Fabric AI.
- 727921e: Eliminate Node DEP0169 `url.parse()` deprecation warnings in production error logs by upgrading ioredis to 5.11.1
- efab2be: Job Hub: a slide-out panel in the app navigation showing live progress, subtasks, and failure reasons for channel-monitoring and ingestion jobs.
- 3170657: Add Apache-2.0/MIT license files, third-party notices, manifest license metadata, and the authoritative path-to-SPDX map.
- 68ca187: Fix: a meeting back-reference now opens the digest on the Actions tab, where the highlighted action item actually is.
- 4a978d0: Fix: a total AI outage during action-item matching no longer marks a meeting permanently unlinked.
- 5a136fb: Fix: a work item's "Referenced in meetings" count now reads live instead of from the 60s-stale cache.
- 6f4d9a0: Ask for confirmation before unlinking a meeting in project settings, and fix three defects found in the code that gate depends on.
- 8272d8c: A test case outside its project's QA depth tier now arrives as Proposed instead of quietly counting as coverage
- 6cef321: Replace unlicensed fonts with open families and remove colleague names from fixtures, comments and architecture records.
- 87f766b: Real organization, deployment and person names are now blocked from entering file content, commit messages, branch names, PR titles and PR bodies.
- 87f766b: Fixtures, examples and operator-facing messages now use placeholder values instead of real organization, deployment and person names.
- eda8833: Pin the relationship between the Mode B script timeout and its Temporal activity timeout so raising one alone cannot silently break runs.
- a9f7f5d: Fix staleness badge to correctly update on manual spec edits. The `handleSave` path in `StoryWorkspace` now passes the `isContextUpdate` flag, ensuring that the "Updated X ago" badge resets to "Updated just now" when a user manually types and saves changes to a story, rather than only updating on AI-driven edits.
- 22d75fb: The architecture review lens no longer reports layer rules it could not actually prove for the reviewed repository.
- 5622e1c: Add the architecture review lens: circular imports a pull request is part of, computed from Atlas's import graph with no AI involved.
- 3f3b02d: Every pull request into master now gets an automatic review comment, computed from the changed lines rather than asked of a model.
- ad5a1fc: Close the the pull-request review work requirements that were missed, and the six coverage gaps the QA lens found in its own implementation.
- 1bac156: Raise the QA lens's diff bound from 60 KB to 200 KB — measurement showed it was truncating a quarter of all pull requests, not the very large ones.
- b7ff1af: Add a per-project switch for each pull-request review lens, refusing before anything is spent.
- 4bced1b: Correct the Pull requests panel intro, which still said "No analysis yet" with both review lenses sitting directly beneath it.
- 2eaca4f: Add a Pull requests view to the Testing tab that reads a GitHub pull request through the project's own repository credential and stores the exact diff Fabric saw.
- 1836a53: Add the QA review lens: ask a read pull request what behaviour it introduces that no test case covers, with findings that cannot cite a file the change never touched.
- 0214c06: Stop the migration preflight rejecting migrations that were explicitly resolved as rolled back, which blocked every deploy.
- 5d802d8: The QA depth tier now also checks a drafted case's quality dimension, not just its pyramid level
- c58c7bb: A test case linked to a criterion Fabric cannot place no longer reads as "not mapped", and the device settings now say what they actually do.
- 1881b9c: The confidence threshold in Testing settings now does what it has always said it does: a step Fabric is unsure about reports Needs review instead of a pass or a fail.
- 3b59529: The coverage target's "record a reason" escape hatch now exists in the product, not just the API — and the QA docs gained five screenshots.
- 2b5e86a: The coverage target now blocks a feature from being marked done — and takes a recorded reason instead of being immovable.
- f9dbd73: Setting Light depth now genuinely gives you a light suite: a sceptic role whose dimension your depth excludes no longer writes cases.
- bbfe610: Settings ▸ Testing no longer shows two different names for the same depth tier.
- a285cea: QA depth tier now decides which test types get drafted, and the QA surface gains user-facing documentation
- 534e78b: The architecture review lens can now check a project's own architecture rules, not just circular imports.
- 1bfe64b: Test-first projects now draft their test cases when a feature reaches Ready for Dev, which is what the switch has always promised.
- a82f5e0: QA run screenshots now expire on a per-project retention window instead of being kept forever, and a ledger makes them findable at all.
- 8a64ffd: A feature's Testing tab now shows the run it just started, while it is running.
- bb370f1: Duplicate CI findings can now be merged into one and noise can be dismissed, three unbounded QA read paths are bounded, and a fixed Azure DevOps repository URL now clears the sync failure it used to leave behind forever.
- b1f07de: A test case can now cover more than one acceptance criterion, and the traceability matrix counts it under each.
- 0c78fe2: A person authoring a test case can now name every acceptance criterion it covers, and a criterion chosen while creating a case is no longer silently discarded.
- 159d47b: The acceptance-criterion picker and the feature coverage list now have tests that render them, and three settings rulings are written down.
- 8b96def: QA settings now save from a sticky footer instead of a button 4,000px above the controls, the scheduled result sync honours its configured interval again, and auto-filed bugs no longer carry an internal ticket number into customers' roadmaps.
- 781f425: Settings ▸ Testing gains a real **Required test types** control, and its depth tiers now read Light / Standard / Enterprise.
- cb0c4d3: Label the QA sceptic-roles control "Required test types", and record requirement traces for cards 1641, 1689 and 1688.
- 2b317ee: Test cases can now be revised against the pull request that implemented a feature, not just against its specification.
- bfd1957: "Select all N matching" can now start a run. It was the widest selection the cases list offers and the only one that dispatched nothing.
- afe6bfd: Run evidence is now shown in the run detail and can be downloaded with a usable filename, instead of being a link labelled "screenshot".
- aea291f: A blocked test run now says why it was blocked instead of "Activity task failed".
- 3a268ae: A project can require QA sign-offs before a feature may be marked Done
- 0067566: A project can now set how many QA sign-offs a feature needs before it can move to Done. The gate existed and was enforced; nothing could switch it on.
- 0a73ced: With the QA feature switched off, the scheduled sweep no longer calls a customer's CI every fifteen minutes.
- bf5861b: The QA tab now explains WHY its run list is empty, and the JUnit parser's entity limits are pinned in Fabric's own code.
- acc996b: Test-first projects now hold the line: Fabric will not start an implementation session for a feature that has no test cases.
- 564b1c8: Starting a CI run now requires choosing a pipeline, instead of arriving with one already selected.
- 7274271: The implementation-verifier persona now says the same thing to every coding tool, and CI keeps it that way.
- 548a016: QA webhook deliveries are now filtered to the watched branch, matching what the scheduled sync already does.
- 42f426e: Remove a dead workflow-id helper left behind by the deploy-refresh design change
- 81cec6b: Repair 25 comments across 24 files that an earlier automated citation removal left reading like transmission errors.
- a150534: Capture a Neon restore point before each database promotion, and correct the forward-fix runbook against a real rehearsal.
- d741553: Stop a failed restore-point capture from blocking a promotion unless --require asked it to.
- 84232dc: Support pg_dump as well as Neon for pre-migration restore points, and ship the licence with every published image.
- 957717b: Check the pg_dump client version against the server before dumping, and install a matching client in CI.
- df4885c: Serialize database migrations ahead of the application rollout, and add an expand/contract migration linter plus a release-pinned migration-runner image.
- b3a238c: Install wrangler globally and pinned in the sandbox deploy job, matching how this workflow already runs wrangler elsewhere.
- d856829: Fix the sandbox worker's deploy job, which failed on its first real run.
- 88f562d: Resolve wrangler once in the sandbox deploy job, so it stops failing on where the binary lives.
- 501ef52: Sandbox `/sessions/:id/exec` answers 400 with a readable message for an invalid request instead of 500 with the raw schema internals.
- df5b48f: The Cloudflare sandbox worker can be deployed again, and now deploys itself when it changes.
- d6d7403: Bring the Cloudflare sandbox worker into the pnpm workspace, so CI can actually install it.
- 1f10641: Replace real Azure DevOps org, project and repo names in test fixtures and a doc-comment with placeholder values
- 299c0e8: Redact connection-string passwords from CI provider bodies and ingested test failures — the previous scrub missed them entirely.
- 04efd5c: Redact credentials from CI provider error bodies before they are shown, stored, or sent to a model, and bound the size of a provider JSON response.
- b44e773: Fix the QA sign-off gate refusing edits to features that are already Done
- eec9aaa: Fix a QA sign-off being tagged with the caller's tenant instead of the project's
- c992388: Notifications can now be displayed as stacked cards — opt in under Settings → Notifications.
- 8ec1dbb: Remove 141 dead spec and ticket citations from `packages/api`, including one that was published in an API route's own description.
- cead4a8: Remove dead spec references from `packages/auth` and `packages/integrations` — second and third areas of the reference sweep.
- 717d74d: Remove 83 dead spec and ticket citations from `packages/database`, whose schema and query comments are the most-read documentation in the repo.
- 6ef7ad0: Remove dead ticket and spec references from the QA procedure layer — first area of the repo-wide sweep.
- fe72795: Remove dead spec and ticket citations from five packages, and fix a test that timed out whenever the `@repo/ai` barrel was edited.
- 7a3f307: Remove 156 dead spec and ticket citations from `packages/temporal`, including one that shipped in a Temporal schedule's operator-facing note.
- 6ba7418: Remove 188 dead spec and ticket citations from `apps/web`, the largest area of the reference sweep.
- bb965fa: Make the test-case generation settings' TDD step 3 distinguishable in the QA analysis, and record requirement traces for cards 1878 and 1834.
- 9de41b5: The temporal worker can now be given the sandbox worker's URL and auth secret, which is what scripted QA runs need to execute at all.
- 1157a49: Testing → Cases: filters are now added on demand rather than six dropdowns shown at all times, and three dropped accessible names are restored.
- c63e228: Testing: acceptance criteria in the traceability matrix no longer render their raw markdown, and the feature-tab docs cover the three analysis sections they had omitted.
- 8ac6102: Fix row density and hidden columns having no effect on the table rows.
- a7d3886: Add row density, a column chooser and a ⌘K search shortcut to the Testing tab's Cases table.
- 2e67b41: Docs: the Testing feature is now one nested section instead of four sibling pages, with a new overview, a page for a feature's Testing tab, and a work-item tutorial.
- fee1045: Docs: the Testing section's overview page is titled "Overview", so its breadcrumb no longer reads "Features › Testing › Testing".
- 803a1ca: The pull-request review documentation no longer describes two dependency rules that were withdrawn, and the testing docs cover the sign-off control and run evidence.
- bd5761e: Docs: corrects the feature-Testing-tab screenshot and its button names against the real panel.
- c68948b: Docs: adds screenshots of a feature's Testing tab and the Cases filter builder, documents the filter builder, and matches the docs' wording to the product's "QA analysis" label.
- ded3bb2: Give the feature editor's Testing tab a right rail with a coverage summary, sign-offs, recent runs and history.
- ab1e63c: Testing → Cases: adding a filter now moves focus to the control it added.
- d3e407f: Fix the vitest teardown so a green suite exits 0 instead of 1, and drop a docs screenshot that showed the pre-redesign Testing tab.
- 169d7ca: Stop the Cases table clipping its "Last run" column heading to "LAS…".
- 4807438: Make the CI findings row's actions reachable on a phone, and enlarge the section-hint tap target to 24px.
- 10a4c00: Give the Cases table's priority column enough room for its chip.
- 799ff11: Renames the remaining QA wording in the audit action reference, which sits beside the labels renamed alongside it.
- 48490c3: Renames the QA-era labels on the audit log and the webhook UI to Testing, in both locales.
- ab5a76a: Redesign the Testing surface: a dense paginated cases table with shareable URL filters, a one-line health header, and Settings ▸ Testing split into nine navigable sections.
- c68948b: Stop the Cases table overflowing its card and drawing columns over each other, and explain every column on hover.
- 0fd227b: Explain every filter, state segment and sort control on the Testing tab's toolbar.
- 0bfe6f4: Traceability: a feature's acceptance criteria are now parsed as separate criteria when the spec numbers them in prose, the coverage list opens the feature it names, and a test case's criterion is picked from the parent's real criteria instead of typed.
- 4fd8062: Meeting transcript sync now reports the exact Teams tenant-admin setting blocking transcript access instead of a generic missing-permission error.
- 7d8d542: Fix the web Docker image, which has not built since Lakebase support landed.

## 1.9.2

### Patch Changes

- 2c24c2f: Close the `uuid` 13.x advisory and raise the 11.x line, the two Dependabot findings fixable without forcing a major.

## 1.9.1

### Patch Changes

- 20ab127: A failed pipeline sync is now a banner naming the failing repo, with the provider's raw response behind a hover instead of inlined into the sentence.
- 6e9ced7: Fix the weave-planners agent Docker build failing with "Could not resolve @repo/databricks" by copying the missing packages/integrations manifest.

## 1.9.0

### Minor Changes

- ce4dd81: Meeting Digest now shows your upcoming meetings, and project admins can generate an AI agenda for one — drafted from prior meeting summaries in that series, open action items, unresolved decision-log questions, and blocked work items. The agenda is shared per meeting, editable, and everything is behind the `MEETING_AGENDA` feature flag (default off).

### Patch Changes

- 6284c15: Surface Architecture Decision Log (Decisions tab) in AI pipelines.
- d6f1df8: Keep connected code repositories authenticated: GitHub OAuth tokens now refresh on every path that reads them, so indexing, Atlas, code search, test cases and scans stop failing a day after you connect.
- 44a44cf: Resolve the fixable Dependabot advisories by bumping transitive dependencies through `pnpm.overrides`, keeping every bump inside its existing major line.
- 9677de6: Orchestrator chat streams now auto-resume across Vercel streaming windows instead of failing with "Execution timed out"
- 6284c15: Expose feature-level decision log context to agent tooling and spec update flows.
- 82e15c3: A finding's name now updates when it recurs, so findings created with a placeholder name become readable instead of keeping it forever.
- a905986: Meeting Digest transcript download is now limited to team meetings; personal meetings no longer surface the download action.
- 9677de6: Stop Vercel 300s hard kills on the fabric-ai, orchestrator, and workflow-template POST streams by exporting maxDuration above each internal deadline
- 01f0596: Close realtime SSE streams ~30s before Vercel's 300s limit and return 405 for the undeliverable MCP standalone GET stream, ending repeated timeouts.
- fe0f6ed: Report pipeline adapts to fizzy-mcp 1.1.0: paginated get_cards envelopes merge correctly and the report agent paginates using real totals.
- 14e01b9: Fix GitLab PAT connect rejecting correctly-scoped fine-grained tokens: validate against the repo (`GET /projects/:path`), not `/user`.
- 0a3621d: LOOM chat can now discover and run configured integrations like Databricks Vector Search via a shared, validated executor registry
- 5ef108f: Bring `@repo/mcp` under `turbo type-check`, which was silently skipping it, and fix the type error that skip was hiding.
- 7b49e6d: Meeting Digest: the "Connect Microsoft" prompt in the Upcoming section is now an actionable link to the Microsoft Teams (MICROSOFT_GRAPH) connect page under Settings → Integrations → Actions, instead of dead text. Previously it told users to connect but gave them nothing to click, and the underlying not-connected guidance pointed at the org "Microsoft 365" knowledge connector, which cannot grant the per-user delegated calendar access the upcoming-meetings read requires. Found during #1901 staging QA.
- 5148a35: Upgrade nanoid from 5.1.6 to 6.0.0 (4× faster ID generation; drops Node 18/20 support, repo baseline is already Node ≥22).
- a566053: Fix the "Updated X ago" badge not refreshing after an AI context refresh (Update Full Spec / Re-Evaluate Bug)
- 32a8e85: Orchestrator chat retries when the AI provider signals tool calls but streams none, and fails visibly instead of returning an empty response
- 111936a: Re-enable the orchestrator and task-agent live streams in production behind short-lived, room-scoped JWTs (issue #624).
- fb53785: PAT-connected GitHub and GitLab repositories no longer show a false "Connection error — reconnect to restore access", and are no longer skipped by the daily brief and security scans.
- ad6a1b4: Fix: CI pipeline-results sync no longer stops when a repo's code-indexing fails.
- 430ffca: Fix two credential-refresh defects a post-ship review found: connections with an unrecorded expiry were never refreshed, and a rate-limited access token was wrongly reported as needing reconnection.
- 02f67e1: Projects can now bind Databricks Vector Search indexes as read-only knowledge: agents get a search tool and "Update using context" folds matching chunks in as an external source.
- b40a4a5: A failed pipeline sync now says what the provider actually refused, instead of blaming the credential for everything.
- b903bed: A finding from a Fabric-driven test run is now named after its test case instead of showing a raw internal id, and appears without a page reload.
- 022aa4c: Re-running a failing test case now updates its existing finding instead of creating a duplicate, and a failure analysis shows the changed files it reasoned over.
- 28acfbe: Fabric can now run a test case: it drives a browser through the case's own authored steps against one of your environments, and reports what it saw.
- af8bc38: Record the owning organization on QA audit events, so run dispatches, credential changes and CI triggers appear in the organization's audit log.
- fd86b22: Announce the reason drag-to-reorder is unavailable, which #2317 claimed to do and did not.
- b9e8f6b: A test run that could not actually test anything no longer reports as passed, and a case blocked before its first step now says why.
- 3542fb9: Let cases be reordered by hand where that is coherent, and let an open question be attached to a feature as it is asked.
- 473d230: QA: Fabric can now hand you the CI configuration that makes your pipeline report test results back to it, for GitHub Actions, GitLab CI or Azure DevOps.
- cebb6ff: QA can now start a run in your existing CI pipeline — GitHub Actions, GitLab CI or Azure DevOps — without Fabric touching your CI configuration.
- 0b53e03: QA coverage completeness: export the traceability matrix for audit, and surface the automated tests CI runs but Fabric isn't tracking.
- af4799e: The traceability matrix now reports what kind of coverage each criterion has — pyramid level, spec file, proving commit, evidence count and an out-of-date flag — not just which cases exist.
- e4d7c1c: QA: the coverage target in Settings ▸ Testing now actually measures the coverage rings on the Test Cases tab, instead of only describing itself as doing so.
- d39cec0: Project documents can now be created as Test Plan, Test Report or Traceability Matrix, alongside the existing QA Strategy type.
- c261780: Re-running "Draft cases" on a feature no longer creates a second copy of everything.
- 5d16d16: A Fabric test run now executes any number of selected cases in durable batches, instead of refusing more than fifty and asking you to split the selection yourself.
- 1d73bdf: A project environment can now carry the sign-in credentials a Fabric-driven test run needs, encrypted at rest.
- 4277d9e: Let a model propose a likely cause for a tracked CI failure, as an advisory hypothesis a human reads before deciding to file anything.
- 2cb94ef: QA: adds stable failure fingerprinting, so the same broken test recognised across CI runs can be grouped as one finding rather than a fresh one every night.
- 967ef15: A failing test that recurs every night is now one tracked finding with a rising count, instead of looking new each time.
- 94a49e6: The QA tab now shows what keeps breaking, not just what happened last night — and a failure can be turned into a bug with one click.
- 19c97fd: Move test-case generation, TDD ordering and automatic bugs-for-failing-tests from Settings ▸ AI Assistant to Settings ▸ Testing, beside the rest of the QA policy.
- 2a3bf57: QA: testing unknowns raised during planning can now be recorded as tracked open questions instead of prose buried in an analysis.
- f366e5d: Scope the feature QA tab's CI run history to the runs that actually tested that feature, instead of showing every run in the project.
- 4f85301: QA pipeline results can now follow a branch of your choosing per connected repository, instead of always the repository default.
- c4d862c: QA: CI results no longer go missing — the sync cursor waits for runs that are still in flight, `@TC-7` tags match `TC-007` cases, nested acceptance criteria stop inflating the traceability matrix, and bulk "select all matching" no longer inverts when you untick a row.
- 211489a: QA gets pipeline provider marks, full run history with who triggered each run, an in-Fabric run detail, CI-run coverage, and a per-project Testing/Environments settings page.
- e4d7c1c: QA: the rigor, evidence policy and sceptic roles set in Settings ▸ Testing now shape what the AI drafts, instead of being stored and ignored.
- 1e15a28: Test cases invented by an adversarial sceptic role now arrive as Proposed and need an explicit Accept or Reject before they join the suite or count as coverage.
- 967ef15: A bug opened from a failing pipeline test now shows what CI actually reported, instead of only that something failed.
- f9b5c03: Give two shipped-but-unreachable QA capabilities a UI: the CI setup snippet, and editing a deployment target.
- 89dfeb8: Stop a second case reorder from silently eating the first, let a mis-picked feature be removed, and announce why dragging is unavailable.
- 6589568: QA: a re-run of a failing CI job now clears the test case — previously the case stayed FAILED and its auto-opened bug stayed open, because both GitHub and GitLab reuse the run id on a re-run.
- 58c12c5: Starting a Fabric test run now opens a configuration dialog — pick the environment, browser and resolution, and save the combination for next time.
- 0af2001: Explain the test-run case limit on screen instead of only disabling the button, and give the run-detail sheet an accessible name while it loads.
- 784fcbe: Say what the case limit is when a test run exceeds it, instead of "Input validation failed".
- c588d25: Show a test run's progress while it is running, instead of only when it finishes.
- 3f1fc79: QA test runs can now actually decide a step, audit rows name who caused them and reach the org log, and an environment can say where its sign-in form lives.
- da1b885: Log what the model actually returned when a test-run step cannot be decided, so the failure can be diagnosed instead of guessed at.
- 7b772bd: Pull CI pipeline results on a schedule instead of only when someone presses "Sync now".
- eb81844: QA now reports a deliberately skipped test as Skipped rather than Blocked, and the number labelled "skipped" finally counts skips.
- feb24bd: QA pipeline results: stop reporting a partly-successful sync as a failed one, and stop claiming a run reported no tests when its breakdown simply wasn't recorded.
- ac9485d: QA: with "Apply TDD approach" on, the AI feature review now reads the test cases already written for the feature and flags where the spec and the cases disagree.
- a7dd4f7: Test cases drafted from a feature now flag themselves as out of date when that feature's text changes, with AI-proposed steps a reviewer accepts or rejects.
- 22d5b51: Record the first live verification pass of the QA pipeline against real CI providers.
- a8614e2: Serialize personal GitHub/GitLab token refresh across processes, stop federated GitHub search dying silently after 8 hours, and refresh GitHub connections whose stored credentials predate expiry tracking.
- 1e581e0: Extend the code-repo token fix to GitLab and every remaining consumer: Atlas, the branch pickers and the legacy single-repo paths now refresh too, and GitLab refreshes are serialized across processes so they stop invalidating each other.
- 2284471: Repository integrations: connect GitHub and GitLab repos with a Personal Access Token, not just OAuth (extends the existing Azure DevOps PAT path).
- 942a43b: The sandbox image can now launch a browser, and CI builds it on every PR that could break it.
- 8d3fed8: Deploy pipeline now strips a UTF-8 BOM and surrounding whitespace from every secret it syncs to Key Vault, so a mis-encoded value can never silently break an environment again.
- 6a4c482: Deploy a staging collab worker (fabric-collab-staging) on Cloudflare and fail closed when the collab worker's publish/cleanup secret is unset
- ab2d988: Tool-result summarization now rides out LLM rate limits with Retry-After-aware backoff and heartbeats instead of silently truncating summaries.
- 6fde296: Fix GitHub and GitLab repo/workflow token refreshes racing each other: the four advisory-lock implementations guarding them now share one address space, so two callers refreshing the same connection can no longer both spend the same single-use refresh token.
- c28bec2: Fix the Temporal worker image build, which had failed on every master push since the agentic browser runner landed, leaving the worker undeployed.

## 1.8.0

### Minor Changes

- be09015: Add "Reset to default" to the admin Feature Flags console. A new `admin.featureFlags.reset` procedure deletes a flag's override row, returning it to its environment/registry-resolved value; the panel shows the control only when a flag's source is an explicit `override`.
- 69fba46: Add a UI-editable feature-flag console for instance admins (Admin → Feature Flags).
- 9c00b3b: User Activity now shows when a member last used Fabric, not just when they last signed in.

### Patch Changes

- b9cc7c8: Fix agent runs dying mid-generation: AI token now outlives the CopilotKit run budget, with 401-aware tool/usage logging and hardened verification.
- 2513983: Fix .xlsx attachment rejected in Loom despite the picker offering it, and let manually-created work items use spreadsheets as AI context
- 71029e4: Bump the S3 SDK from exact-pinned 3.437.0 to ^3.1094.0 with S3-compatible checksum mitigations for Cloudflare R2 and MinIO.
- edf634e: Bump brace-expansion 5.x to 5.0.8 (GHSA-mh99-v99m-4gvg OOM DoS) and time-box a dismissal for the unpatched 1.x/2.x maintenance lines
- 19fa043: Fixed a bug where the Feature Proposals badge count did not match the empty drawer by excluding `APPROVED` items from the pending count.
- 6dea71c: Files attached to a feature and marked "Context only" are now read by the AI — Clean Spec generation, feature maturation, and the AI Assistant.
- 153171a: Add Databricks Vector Search as a knowledge integration: connect a workspace, pick Unity Catalog indexes per agent, and agents gain a RAG tool.
- 26c50f6: Bump diff to 8.0.3 (parsePatch DoS/ReDoS fixes) and drop the deprecated @types/diff stub plus redundant ambient type shims.
- ff137a8: AI test-case drafting failures now say why — "Feature 3 has no acceptance criteria — add criteria, then draft again." instead of a generic error.
- 08117c6: Cut Log Analytics ingestion: drop per-heap-space `v8js.memory.heap.*` gauges (~76%) and keep each consola log call on a single line.
- 8c6ddfd: Duplicate detection now compares acceptance criteria too, and the verifier must state each item's own problem before judging.
- 79c240f: Duplicate detection now flags overlapping-scope pairs for review, weighs create-date proximity, and re-examines the backlog after logic upgrades.
- 24d869e: A duplicate scan that couldn't check anything no longer looks like a clean scan — it says so and offers "Scan again".
- ba2ae72: Fix duplicate detection re-billing an already-flagged pair every scan when the verifier later judges it distinct.
- 4310bc6: Extend PR #2198's explicit output-token budget to 17 more AI generation paths that truncated at Databricks' injected 8,192-token default (or Anthropic-direct's 4,096 fallback), and honor the MCP client's maxTokens in sampling.
- e53618f: Fix the Administration feature-flag switches appearing not to work — a toggle persisted but the row never updated until a full page reload
- 2668e64: Guard the data-analyst agent's tool loop against GraphRecursionError and wire explicit LangGraph recursion limits across sibling agents (#2123)
- 96cbb49: Fix the AI assistant panel overlapping the editor on medium-width screens (640–767px)
- a5444c6: Fix the story editor masthead overflowing under the AI assistant panel at narrow widths
- 81e6beb: Fix "Update using context" failing on large specs: send an explicit output-token budget (Databricks injects an 8k default; Anthropic SDK falls back to 4k on unrecognized models) and surface truncation as a clear error instead of "AI provider not configured".
- 2ebbe4a: Eliminate all web build warnings: keep spawn commands static to stop Turbopack's whole-monorepo NFT trace, inject the ::highlight rule at runtime, and defer extractor env warnings to actual use.
- 63d2481: Show the function-tags prompt to any tagless user, once per session, until they set tags or opt out (flag-gated; #1767 FR4).
- dad5a4d: Fix history paging dropping or repeating an entry when several events share one timestamp.
- 2f4b4ca: Fixed an issue where Atlas failed to connect to repositories by dynamically fetching the default branch instead of hardcoding it to "main".
- 443902e: Bump liquidjs ^10.26.0 -> ^10.27.1 (resolves 10.27.2) to clear GHSA-g357-x5c3-c72p (HIGH: `pop` filter bypasses `memoryLimit` accounting).
- f1a603c: Loom Orchestrator can now attach documents and Excel files as AI context, matching Direct and Nexus.
- 3f5deab: test(meeting-digest): add accessibility coverage for the meeting picker (Fizzy #1898). Test-only — an RTL test (accessible name/description, focus-into-dialog on open, Escape-to-close, keyboard checkbox selection) plus a gated Playwright test (Tab focus-trap and focus-return to the opener in a real browser, which jsdom cannot assert). No product code changes.
- 139b683: Bump Next.js to 16.2.11 (web, data-analyst agent) and 15.5.21 (autofabric) to patch four high-severity advisories
- 2466520: Security: Next.js patched to 16.2.11 (web) / 15.5.21 (autofabric) for four HIGH advisories published 2026-07-23 (SSRF in Server Actions and rewrites, App Router DoS, middleware bypass).
- b6fc332: Drop the unused `yaml` dependency from @repo/openapi-tools and cap the langsmith override at `<1.0.0` so a future major can't drift in.
- 72ce18d: Prioritizing an MCP server in the orchestrator now implicitly enables it, so a starred server's tools execute instead of being silently excluded.
- 1a9ad7e: Meetings linked to a project no longer disappear from the Meeting Digest's "All meetings" view while their transcript is still unsynced.
- 6dc5459: Opening a meeting someone else organised no longer reports a failure when Microsoft declines to look it up.
- cc914eb: Security: force postcss >=8.5.12 across the dependency tree (GHSA-6g55-p6wh-862q — arbitrary file read via attacker-controlled sourceMappingURL in CSS comments).
- ddd5a7d: The per-item AI re-prioritization affordance now hides itself wherever the server would refuse it, and joins the story form's Priority field.
- 0d4f5e5: The per-item AI re-prioritization now also appears in the roadmap row menu and the right-click menu.
- b7456d9: The board-tile menu's AI re-prioritization entries now hide on declined and completed items, matching every other surface.
- ab8f361: Roadmap Re-prioritize now weighs the project's confirmed Decisions-tab decisions as guidance, and the Priority help lists the criteria it considers.
- b5a4ec9: Test-only: cover the V1 story-editor Priority sparkle draft-sync (no runtime change).
- f0f6c5c: Priority: the per-item AI sparkle now re-assesses that item alone, and the list-wide Re-prioritize asks which set to run when filters are on and cautions before large runs.
- bbf168d: Roadmap Priority: the band editor is always open on an expanded row, and a new AI sparkle re-assesses a single item's priority on demand.
- 73d93f4: Project admins can enable a Read-only mode in project settings that blocks all Fabric writes to connected sources (PM tools, docs, chat, diagrams) while reads/sync-in continue.
- cc07cd2: Publishing Suite: recommend the best-positioned author(s) for each suggested topic
- 3c6fa29: Publishing Suite: explain why each topic is ranked where it is — a per-viewer "why ranked" line on the card.
- ed0258c: Publishing Suite: editors can confirm or override a topic's suggested post types via a checkbox dialog, falling back to the AI suggestion.
- e9f2520: Publishing Suite: credit the engineers who wrote the PRs behind a topic — PR authors with a linked GitHub account now appear among the topic's contributors.
- 1d869cb: Publishing Suite can now surface one subject as up to two angle-differentiated topic cards, grouped and labelled with a Subject line.
- 779dae0: Publishing Suite: label each suggested topic with a short angle
- b40acd2: Publishing Suite: topic cards now name project members who spoke in the cited meetings, matched from transcript speaker names.
- 5ef20d0: Publishing Suite: show a "Based on …" line on each suggested topic naming the stories, documents, and meetings (plus a PR count) behind it.
- f66d754: Test cases now have a per-case Activity timeline, and the QA tab shows the drafting-run and QA-analysis history for a feature.
- ce2ab91: Add per-project QA test-case generation settings — a switch to turn manual test-case drafting on/off (off spends no credits) and a TDD ordering preference
- b9e5c44: QA tab and case history now refresh immediately after the action that changes them, and a demoted "Acceptance Criteria" heading can no longer empty a feature's criteria.
- 61d0a5c: QA and test-case history panels now show the latest 5 entries with a "View all" dialog that pages 15 at a time instead of silently truncating.
- af9723a: QA pipeline results now pull CI test runs from GitHub Actions and GitLab CI, not just Azure DevOps (card 1834 FR2).
- 5318e01: Add the QA pipeline-results foundation (schema + linkage + feature flag) — dark, no user-facing change yet
- deee0a8: QA: graduate automated-test pipeline results out of dark launch — the "Pipeline results" section, "Sync now", and RCA→bug now ride the Test Cases feature gate.
- 17edce4: Add the QA pipeline-result ingestion engine, read API, and run-history display (card 1834) — flag-gated, dark
- bbb3005: QA: pull automated CI test results into the feature QA tab and open bugs for failing tests (cards 1834 / 1688).
- bcd21b6: Cancelling an AI test-case drafting run now guarantees no cases are appended after the cancel — and a cancel that lands before generation no longer bills at all.
- b501767: QA drafting closes its last concurrency window with an atomic per-project claim, and the QA tab's cases list pages past 100 linked cases with Load more.
- 0345816: QA drafting and analysis are now double-fire safe: overlapping test-case draft runs are rejected server-side, and re-generating an unchanged QA analysis replays the stored result instead of billing a second model call.
- 4d8aa8b: The QA tab no longer shows a phantom "AC N: \* \*" criterion from markdown divider lines, and every control on the tab now explains itself with tooltips.
- ab9daa7: QA tab hardening from post-ship review: stuck draft runs no longer block a project forever, conflict errors name the blocked features, an up-to-date analysis says so instead of silently no-opping, cross-feature risks are grounded in the project's real features, and test-case links open the feature's QA tab.
- 21de9b3: QA tab scope closure: per-criterion drafting coverage (cap now rises with the criteria count), a Cancel button on drafting runs, and acceptance criteria correctly bounded so spec sections below them no longer surface as fake criteria.
- 8c22bbe: Read-only mode: token-level write-verb detection closes the compound-name classifier gap (search_and_replace-shaped tools) without touching any real read.
- 058082f: Read-only mode hardening: close every write escape found by a five-lens post-ship review and stop blocking legitimate reads.
- ebd2ab2: Read-only mode now blocks writes to connected sources through a single global interceptor, so current and future write paths — including background jobs — are covered automatically instead of gate-by-gate.
- 2aea0a6: Fixed an issue where middle-clicking or right-clicking → "Open in new tab" on the 'Roadmap' breadcrumb incorrectly opened the project Overview page instead of the Roadmap page in a new tab.
- 5e26d4b: Fix low-contrast text in the Re-prioritize large-list caution (was unreadable in dark mode).
- be8c978: Roadmap Re-prioritize now re-ranks the whole list you confirm (up to 500 in one pass), instead of silently capping every run at 100
- fa119ce: Security: raise the shell-quote override floor to ^1.9.0 (GHSA-395f-4hp3-45gv — quadratic-complexity DoS in parse()).
- 8e2a9fe: QA tab in the feature maturation editor: AI-drafted test cases per acceptance criterion, traceability matrix, integration/E2E analysis, and under-specification warnings (card 1639).
- 6729a61: Security: force yaml >=2.8.3 across the dependency tree (GHSA-48c2-rrv3-qjmp — stack-overflow DoS via deeply nested YAML collections).

## 1.7.2

### Patch Changes

- 5cc4532: Add APP_RLS_BYPASS to the RLS deploy so fabric_app gets per-table app_bypass policies on Lakebase
- 8eb42db: Bound attachment text before it reaches the model, stop file content forging the prompt envelope, and deliver attachments inline in Nexus and Loom
- 98a7ab8: Allow attaching .excalidraw diagrams in the Create work item dialog.
- 7cc3458: Fixed an issue where edits made in the Feature item description editor — including bulleted list formatting — could be lost if the document was not saved frequently.
- fed01a6: fix(project-doc-gen): raise LangGraph recursion limit above the tool-iteration guard so long research runs finalize gracefully instead of crashing with GraphRecursionError
- b682c6e: Resolve @@group mentions with a single roster read per save instead of one read per mentioned tag (flag-gated; identical recipients on success).
- 1432dce: Add @@group mentions: address project members by function tag in documents and comments, notifying current tag-holders (flag-gated, off by default).
- 2fb2441: Fix the Biome lint violations in the Claude hook scripts that were failing the Code Quality gate on every PR.
- 4419bd8: feat(meeting-digest): add and configure meetings directly from the Meeting Digest view (Fizzy #1898)
- d1ff3b4: Scope the roadmap open-decisions query to the authorized project, closing a cross-project read of open questions within an organization.
- 4db76b7: Meeting Digest: add an "All Meetings" filter that shows your personal Microsoft calendar meetings alongside team meetings. Personal meetings are off by default, require an explicit opt-in each session, are visible only to you, and their transcripts are fetched on demand and never stored.
- 9af4ff4: Close the remaining post-ship review items: validate the input organization, replace the open-decisions row fetch with an aggregate plus a bounded LATERAL, add an AA-compliant ink token, localize the Priority row, and scan the Python lockfile.
- e383b56: Make the new --primary-ink token follow the organization's brand colour instead of a hardcoded rose.
- 059e153: Show the actual open questions on a roadmap Priority row (was a bare count) and link a work item back to the backlog proposal that created it.
- d1ff3b4: Fix repeat proposal deep links being silently dropped, bump the direct js-yaml dependency past its advisory, and clear the Priority layout's caching and overflow defects.
- a029345: Revert the app-wide dark-mode --primary change and replace the open-decisions performance claims with measured numbers.
- 62d898b: Publishing Suite: mark a topic Published with an optional URL, shown as a link on the topic list, and edit or add it afterward.
- fca67ae: Publishing Suite: personalize topic ranking by role, and enrich suggested post types with a theme and rationale.
- 43598c5: Roadmap Priority: a scored, shared worklist with per-item band history, AI re-prioritization with a review-and-revert digest, and inline change rationale.
- 684b0b8: Fix the staging outage: trace sharp 0.35's relocated libvips native libraries into every serverless function.
- a45e94c: Sync History and Change History rows are keyboard-scrollable again, and a failed sync log now shows an error instead of claiming the project never synced.
- ef1b2d8: Finish the tooltip a11y follow-ups: honest cursor affordances, real `<time>` elements, tooltips on truncated buttons, and shared destructive styling.
- 712439f: Wire a dedicated worker-database-url Key Vault secret so temporal-worker and weave-planners can connect as the fabric_worker role on Lakebase

## 1.7.1

### Patch Changes

- 8f5d7bf: Fix: AI Assistant edits no longer silently wipe a feature's Acceptance Criteria when the section heading is renamed, removed, or demoted.
- 868ad08: AI-chat attachment uploads now enforce their size cap at the storage edge and check file type on every upload path.
- 24cbb58: AI document editor now propagates a cross-cutting change to every affected section, and warns you when it couldn't fully update a section after retries.
- 0756bbd: AI spec editor now actually persists clean lower sections: the markdown-structure repair runs at the editor's save boundary, so split bold markers and split Open Questions are fixed in the saved document, not just in the agent's output.
- 12584cb: AI spec editor now repairs the two markdown breakages that used to survive into a spec's lower sections and defeat a parser: a bold marker split across a bullet boundary, and an Open Question split across two bullets.
- c8a41e2: The attach control now names every format it accepts, derived from the shared vocabulary instead of a hand-kept string.
- c18664f: Bump tar, brace-expansion, engine.io and js-yaml past the DoS advisories that were failing the high+ dependency audit.
- 055232f: Context summarization no longer discards a whole summary when one fold returns an empty model response.
- a685d89: Context summaries now cite decisions, roadmap, and code-repo sources — not only meeting transcripts — and render with readable formatting.
- 8f2badf: Destructive red now meets WCAG AA in light mode, and the 18 hand-rolled destructive confirm surfaces share one definition.
- f77b388: AI document editor now rejects and retries when a rewrite drops or collapses a whole section (e.g. Acceptance Criteria) the user didn't ask to remove.
- 16c07ea: Support uploading .excalidraw diagram files as story attachments and project context.
- fb02774: You can now attach Excel workbooks (.xlsx) in the AI Feature Assistant chat, and the assistant reads every sheet — no sheet picking needed.
- a217f24: Feature proposal descriptions and acceptance criteria now render Markdown as formatted output instead of showing raw `**`/`##`/`|` syntax.
- c766463: Fix AI usage limit emails rendering raw i18n key paths as copy and a relative, unclickable "Manage limits" link.
- 981f0f9: Add the function-tags UI (self-service defaults, per-member admin assignment, first-login prompt) plus a new Designer role (Fizzy #1767 Stages 2-3).
- 82f8434: Inject function-tag context into AI generation with role-calibrated tone, behind the opt-in FABRIC_FEATURE_FUNCTION_TAGS flag (Fizzy #1767 Stage 4).
- 48c9999: Add backend foundation for project member role/function tags (enum, per-user default, per-project overrides, copy-on-join, oRPC procedures).
- 1aa77dd: Tooltips are now legible in both themes and no longer stretch across the viewport — fixed centrally in the shared primitive instead of per call site.
- 7df23ef: Slim the internal @fabricorg/mcp-server package to hosted-server primitives; remove the broken stdio client and mark it private.
- 8f2badf: Native `title=` tooltips across the app are now real, themed, translated tooltips — and the migration fixed five accessibility defects it uncovered along the way.
- 179f13d: Fix roadmap Priority insights returning no explanations on models that emit the insights array as a JSON-encoded string.
- 18ad428: Fix drag-reorder failing on backlogs over 500 items in the roadmap Priority layout, plus permission, accessibility and contrast defects found in review.
- 6601861: Publishing Suite: topic cards now show contributor handles and AI-suggested post types, and the list ranks the topics you contributed to first.
- 6e18603: Add a Priority layout to the project roadmap: one ranked worklist per work-item kind, with blockers, open decisions and an AI explanation surfaced per row.
- 9319cc5: Security scan failures now surface a specific reason and a Try-again action in the Security tab instead of a bare "Failed" badge.
- 77c0154: Feature Maturation's Decision Log now tracks and displays the origin of every decision. Entries clearly show the author's name and exactly where the decision was captured (e.g., inline Full Spec edits, AI Feature Assistant, etc.).
- 486b77a: Fix the Review Center's "View all in Sync History" opening nothing, and stop the roadmap history tabs from resetting each other's filters.
- a22482f: Sync history moved from Project Settings into the Roadmap's change-history modal, with a "View sync log" link in Project Management settings.
- 1b0e2f9: Sync History is now readable by anyone who can read the project, matching the Change History tab it sits beside.
- 2795d62: The update banner now renders in the page flow instead of floating over the project header, where it covered the title and blocked clicks.

## 1.7.0

### Minor Changes

- 6471856: Make Fabric free to use with bring-your-own-keys: remove pricing from the landing page and disable user billing.
- 00aff25: Meeting Digest insight items now link to their source in the transcript. Each decision, action item, and open question that the AI could tie to a specific passage shows a "Jump to transcript" control; clicking it opens the meeting's Transcript tab and scrolls to and highlights the exact line. The Transcript tab also gains a Download button that saves the transcript as a Markdown file.
- 44b66cc: Meeting Digest transcripts can now be opened full-screen at a specific line. The Transcript tab gains an "Open full transcript" link that deep-links to the full-screen reader (carrying the line you last jumped to), and the reader scrolls to and highlights the line named by a `#t-<line>` URL fragment (so those links are shareable). Screen-reader users hear the landing passage announced on both surfaces.
- 7bd5be2: Add per-project custom field read-mapping for Azure DevOps — project admins can pick and order which work-item fields aggregate into a story's Fabric content.
- 146ff23: Test Cases: correct sorting and bulk actions across the whole result set, per-feature coverage, automation links, plan runs, and durable AI generation.

### Patch Changes

- 2539829: A context-summary run that folds sources but produces an empty digest now fails instead of replacing the prior summary with an empty one.
- ebdb356: Changing a context summary's source selection now forces a full rebuild, so deselecting a source actually removes it (and re-selecting one adds it) instead of inheriting the prior digest.
- ec07ca6: AI test-case drafting: salvage the retry's completion too, not just the first attempt's.
- 746bbb7: AI test-case drafting: recover a wrapped completion from the model's own text instead of losing the run to a second failed retry.
- 97338d9: Fix Administration > Users search and pagination: the search box now filters by name or email (case-insensitive) in real time, the result count reflects the filtered set, and page navigation works. (Fizzy #1709, GAP-1)
- c6330a9: Widen the Get started tour card so its navigation stays on one line
- 62b9ecc: Fix the Get started tour navigation buttons overflowing the popover card
- 0c5a9bd: Give the Get started tour a proper phone layout: full-width step bar, centred buttons
- c8f3d7c: Fix PM custom-field mapping: field enumeration failed on Azure DevOps ("every wit_get_work_item_type call failed").
- af8882a: Resolved a circular dependency during the database seed process by directly using `better-auth/crypto` instead of importing the full `@repo/auth` package. Additionally, updated the README with clear instructions for configuring local Aspire environment secrets.
- 2f182fa: Living Documents auto-refresh now reports what the last cycle actually did — a failed refresh was previously invisible.
- 44b66cc: Meeting Digest "Jump to transcript" now announces the landing passage to screen readers via a polite live region, so assistive-tech users get feedback that the transcript pane moved to the linked line (the scroll and highlight are visual-only).
- 6db4d0a: Newsletter review: highlights are now selected (checked) by default — unchecking one strikes it through and excludes it from the send
- 1338c08: Build @fabricorg/\* packages and weave agents automatically on pnpm install so dev starts cleanly after a pull
- abb460f: Add the Publishing Suite daily topic-suggestion engine (Phase 1A Plan 2) behind a default-off flag — no user-facing surface yet.
- 16b2276: Add the Publishing Suite data foundation: topic-suggestion tables with multi-tenant RLS isolation and PUBLISHING_TOPIC permissions.
- 0041f54: Publishing Suite (Phase 1A): Fabric now surfaces publishing topic suggestions from your project's code changes, calls, release notes, and feature history on a new project tab — triage them by status or add your own.
- 7db310b: Remove the user-facing Labels system from work items — Tags are now the single classification primitive. GitLab label-status sync is unchanged.
- d65e673: Clear the 7 Semgrep findings that kept the weekly security cron red (SOC 2 CC6.8/CC7.1).
- 8163ca7: Remove the wildcard CORS policy from Container Apps ingress, which was overriding the application's fail-closed CORS (SOC 2 CC6.6/CC6.7).
- 32b7e42: Add the SOC 2 CC5.3/CC7.1 Azure Policy guardrails as IaC (audit effect, off until an RBAC grant lands).
- f5913dd: Add retention for conversation and agent history, the store C1.2 names explicitly (opt-in, off until a period is agreed).
- 23cbce5: Unit-test the dependency gate, fix the MCP wrapper build, and record the scanning controls honestly.
- b2ccf11: Restore working dependency and secret scanning, and scan container images before deploy (SOC 2 CC6.8 / CC7.1).
- d7fc605: Scope the container image gate to OS packages so vendored Go binaries stop blocking deploys.

## 1.6.1

### Patch Changes

- a52a6f5: Compress a project's older accumulated context into a structured, queryable summary that the AI reads alongside recent raw context (Fizzy #1365)
- 3112e1b: Release notes can now be delivered to Microsoft Teams and Slack channels, not just email — choose Email, Chat, or Both per project.
- 2fd3107: Fix PM-state poll never auto-hiding Done/Closed cards on large projects: the hourly fetch no longer returns card title/description for every linked item, keeping its result under Temporal's 4MB gRPC limit so the auto-hide reconcile actually runs.
- 8c3786a: Fix maturation "Update Clean Spec": inline diff no longer vanishes mid-review and the "X decisions not added" banner now clears (Fizzy #1863)
- a000461: Fix "Update Clean Spec" dumping raw meeting-transcript context into the visible AI Assistant chat for bugs and features
- 5e0f5b1: Fix document AI Assistant "Update using context" / custom-prompt Confirm applying no changes and saving no new version
- 4ac5853: Add a per-project review-and-approve gate for the release-notes newsletter so admins can drop feature-flagged or unreleased items before sending.
- 8014511: Fix Databricks-served DeepSeek-R1 leaking raw `<think>` reasoning tags into output
- 648f64a: Warn when AI output contradicts a logged project decision, with an inline override that's recorded to the immutable audit log
- bd27792: chore(tooling): normalize repo-wide Biome formatting and enforce it in CI
- db3555b: Fixed a bug in the Feature Maturation V2 UI where tooltip descriptions were unreadable (black-on-black or white-on-white) by updating the TooltipContent components to use the popover surface variant.
- 6938ad8: Code fetch no longer assumes a "main" default branch — GitHub/ADO now resolve the repo's real default, fixing silent 404s on master-default repositories.
- 173d686: Code-index clone resolves the repo's real default branch instead of assuming "main", and redacts credentials from git error messages.
- 93891f4: Add an indexing-details panel to repository settings: live progress bar, indexed branch, index history, and a diff against un-indexed commits
- a4b1924: Make code indexing resume across worker redeploys instead of failing or restarting
- 4347169: Code indexing now embeds files with bounded concurrency instead of one at a time, cutting a full index build's wall-clock time several-fold.
- 0200511: Project settings now shows an honest code-search status — live on-demand vs a ready/building/failed pre-built index — instead of silently degrading.
- d6c1bc2: Code indexing now updates incrementally on a push — re-embedding only changed files and purging their stale vectors — instead of a full reindex every time.
- 491f31e: Code indexing now scales to very large monorepos: symbols are persisted per-batch (not accumulated in one call) and the workflow timeout is raised so a full index can complete.
- 9f0e279: Add activity-level tests for the code-index on-disk manifest (walk → slice reads → incremental changed-subset)
- 1e9113e: Code search now indexes every connected repository independently, with per-repo Re-index/Cancel controls and per-repo index persistence.
- 7923acc: Scale code indexing to any repo size by streaming the file manifest through disk instead of the Temporal payload
- 703ee08: Set the repository code-index details in their own inset section inside the connected-repo card
- edb6b10: Show the code-index "N commits behind" diff for GitHub, GitLab and Azure DevOps, and add per-repo manual "Update index" (incremental) + guarded "Full re-index"
- 21d27f8: Durably enable code indexing on staging via the worker deploy config (Bicep), with production off by default.
- d836921: Code-search status: report a failed or offline index check honestly instead of a false "not indexed", and stop sending the raw indexer error to the client.
- 47c6c24: Context Summary gains user controls: version history with dates + real token spend, source selection, a live progress bar, cancel, an editable admin-tunable system prompt, and manual editing with preserved references.
- 99589a4: Open the context summary in a dedicated full-page reader with breadcrumbs instead of a cramped dialog
- 88f81e6: Context Summarization now covers a project's whole history via durable map-reduce batches with a true watermark and source-level references, instead of silently truncating.
- 6569e5c: Context summaries now also fold in roadmap items (excluding hidden/rejected) and a high-level code-repo/index signal, kept intentionally high-level.
- ac3cc3b: Fix the summary roadmap gather: user_story is project-scoped (no organizationId column), so filter by projectId only.
- 9af3003: Harden the summary's roadmap + code-repo gathers so a stale worker Prisma client can never break summarization, and so roadmap items resolve reliably.
- 7f7159f: Fix roadmap reference drill-down: resolve project-scoped user_story by projectId only (it has no organizationId column).
- 5210b01: Add per-project daily-brief release-notes exclusions so admins can hide flag-gated or unreleased items (by PR or feature) from the daily brief.
- 3981beb: Fix Databricks (Unity AI Gateway) hard-fail in the api-agent by routing model creation through the shared agent-core provider factory
- 159d800: Fix Databricks (and other base-URL-required providers) misrouting to OpenRouter and enforce `requiresBaseUrl` server-side
- 194fc0f: Fix Databricks compat shim: preserve the response body on malformed JSON and handle CRLF-delimited SSE streams
- 49c49f0: Databricks BYOK now works through the CopilotKit runtime path.
- 152788c: Compile @repo/database's generated Prisma client to .d.ts, dropping type-check memory from >8GB to the default Node heap
- 09684e0: Make the backlog decision-override log truly server-authoritative — the apply path can no longer be suppressed by client input
- d28e53d: Make the AI decision pre-check always-on by removing its FABRIC_FEATURE_DECISION_PRECHECK feature flag
- 6299239: Close the last decision pre-check bypass — run the judge authoritatively at apply time when no result was relayed
- 1833fe2: Fix the AI-Update "checking decisions…" indicator sticking forever when the pre-check poll's clear was skipped
- 9f3b4e0: Harden the AI decision pre-check: audit-log integrity, admin-only override view, async backlog check, and resilient document warnings
- 4ea2a9f: Fix the AI-Update sidebar not showing the decision-conflict warning that the async pre-check surfaced a beat after the proposal
- dd54844: Polish the AI-Update decision pre-check: add a "checking…" state, stop the poll the instant it resolves, and cancel it when the panel closes
- 987f0d1: Attach .docx/.md/.txt files when creating a feature, tagged Asset (protected) or Context only.
- 0552301: Get started: add detailed page tours (and the header launcher) to the Context, Pipeline, and Reports project tabs.
- 34008f3: Get started: a CI coverage guard so a new project tab can't ship without a tour or with placeholder copy.
- 4923c1a: Get started: move the drawer's reusable chrome labels to i18n.
- bb992f0: Get started: move the per-page tour launcher into the page header as a quiet Compass, and make it reusable across every page.
- 373628b: Get started: the guided tour and new per-page tours now spotlight real in-page components (not just tabs), and each project page opens a detailed walkthrough on a user's first visit.
- a4e8ccb: Get started: a newly added page now auto-opens its tour once for existing users, not just new signups.
- 612ceb4: Get started: add a per-page "?" that opens each covered page's detailed tour, de-clutter the guided-tour card, and drop the redundant sidebar help icon.
- 6143d79: Get started: add detailed page tours + the header launcher to the remaining project tabs — completing coverage on every page.
- 952e53b: Get started: add detailed page tours + the header Compass to every top-level sidebar page.
- d3779c9: Get started: show exactly one header Compass per page (fix the duplicate on the Integrations settings page) and enforce the launcher↔page wiring in CI.
- 174ca3d: Get started: rewrite every page tour to teach what the feature actually does, not restate the screen.
- 3f613d7: Get started: harden the onboarding spotlight into a true, accessible modal and let users opt out of first-visit tours.
- 388b13e: Renamed all user-facing instances of "Clean Specification" to "Full Specification" across the Feature Maturation UI to improve clarity.
- 251fd9f: add CLI script to create and verify new users via seed:user command
- beed9ef: Living documents can be enrolled in auto-refresh: an AI keeps them current on a per-document cadence and proposes each update for review.
- b41886b: Fix MCP workspace-search embedding routing so query vectors use the same provider/model as ingest (correct serving URL for Databricks/Azure BYOK)
- bf0b28e: Meeting Digest: linked-ticket traceability with live completion checkmarks and story links, "Last scanned" timestamps, per-action-item ticket proposals (via the Feature Proposals inbox), and an inline Generate-summary button on pending agenda entries. Fizzy card 1823.
- f5123f3: Show human-readable labels for newsletter approval-gate statuses in the release-notes send history instead of raw enum values
- 955634a: Require Node.js 22 (LTS): move CI runners, engines floor, and the Evidence builder image off end-of-life Node 20
- 0360ef7: Add a Notification Settings link to the notifications dropdown and the View All Notifications page for quick access to your preferences.
- 892d682: Support self-hosting PartyKit (real-time collaboration) in Kubernetes as a Cloudflare-free alternative, plus startup validation and three-mode deployment docs.
- f49f038: Add a 60s heartbeat-timeout backstop so a stalled Fizzy MCP call fails the PM state-poll in ~60s instead of hanging it for ~15 minutes
- 35e5b95: Remove the public Release Notes page and its nav/footer links
- 7abc58e: Self-heal expired GitHub/GitLab repo tokens on the code-indexing clone instead of hard-failing the index
- 1abc81c: Revert the opt-in MCP starvation probe (#1990) — #1741's poll failure is a Temporal payload-size limit, not event-loop starvation, so the diagnostic is moot.
- f29d5d0: CI: run the RLS-policy enforcement suite under a non-superuser role in the db-integration gate
- 346aa33: Upgrade undici 7→8.7.0 and route the extended-timeout dispatcher through undici's native fetch

## 1.6.0

### Minor Changes

- f535bfe: Add Databricks (Model Serving / Mosaic AI Gateway) as a BYOK AI provider for chat, tool-calling, embeddings, and LangGraph agents.

### Patch Changes

- bd4bd1d: Add Claude Opus 4.8 to the AI model catalog as the new flagship Opus.
- 6c483bb: fix(agents): make the Databricks AI Gateway work for LangGraph agents (Claude Sonnet strict-schema compat)
- 23f6b3d: Provision a dedicated AUDIT_LOG_SIGNING_KEY (plus rotation partner) in Azure Key Vault and wire it into the Temporal worker for SOC 2 FR-6.
- 0a85c1d: Bump better-auth 1.6.11 → 1.6.13 to patch a high-severity stored-XSS advisory (GHSA-86j7-9j95-vpqj).
- 7edb5e8: fix(databricks): make security scanning (and all structured-output features) work on the Databricks AI provider
- 5b38723: Fix CI change-detection so AI model catalog edits actually seed and rebuild containers
- 7f75910: Add a contextual "Get started" drawer — a flag-aware, self-documenting overview of every area of Fabric and how to configure it.
- 5b33cb4: Security Center: incremental, branch-scoped scanning — per-branch commit checkpoints, code-scanner git-diff, and a branch coverage panel.
- 05f4d66: Meeting Digest: agenda view with day-grouped summaries, checkable action items, and one-click feature-proposal generation.
- 91b4382: Meeting Digest: stories created from meetings now store and display their source meeting; action items become first-class records.
- 3709ab2: Meeting Digest: summaries now generate automatically after transcript sync; manual Regenerate and readable failure states.
- 9ddb509: Add an interactive in-app "Get started" onboarding tour that spotlights core features for new users.
- 4931d40: Keep the Embeddings model unchanged when switching the default AI provider unless the new provider is also the "Use for Documents" provider.
- 840d96f: Review Proposals: show titles for monitored-source proposals, list all pending items, and surface monitored Teams channels/chats in the source picker.
- 84e9f47: Clarify the Security scan-branch tooltip: "Choose the branch that the Semgrep code scan and Git history secret scan will analyze."
- 27bfa74: Prevent browser credential autofill on search inputs across the app via a shared SearchInput primitive (type="search" + autoComplete="off").
- ffef649: Bump @temporalio/\* to ~1.16.3 to fix a latent workflow-isolation bug under reuseV8Context (Temporal SDK advisory #2170).
- d95e68e: fix(temporal): copy databricks package.json in the temporal worker Docker build so the worker can start
- 4ec2cd2: Test-case auto-sync no longer drops a sync when the PM-tool capability probe transiently fails — it skips only on a definitive "unsupported"
- b903f85: Test Cases: gate PM sync to tools with native test cases, move the AI drafting prompt to a customizable system prompt, and remove the dead run-results sync stack

## 1.5.1

### Patch Changes

- 20f1806: Fix langchain agent Docker builds failing to resolve `@repo/logs` after the Databricks dependency was added to `@repo/database`
- 7892831: Project Overview Document Pipeline now lists the project's actual documents with a "View More" link to the Documents tab instead of a fixed six-card preset.
- 30865d5: Add a configurable detail level (Brief / Standard / Detailed) to AI-generated release-notes newsletters.

## 1.5.0

### Minor Changes

- ff2f458: Add the project Meeting Digest surface (#1598): a browsable calendar view of a project's included Teams meetings with a per-meeting detail panel and admin include/exclude.
- 304b0cb: Add manual "Group into tickets" action that clusters open Security/Accessibility findings into thematic backlog tickets.
- fcbb011: Org-scoped User Activity dashboard (Fizzy #1709): settings page showing each member's last login and login history over 7/30/90 days, sourced from audit-log auth events. Admin/owner only, behind FABRIC_FEATURE_USER_ACTIVITY_DASHBOARD.

### Patch Changes

- 699a5bb: Remove the orphaned StoryEditorSheet 4-tab editor and surface feature provenance via an info popover in the live editor
- f87a9f5: Add a story-level comments entry point to the live feature editor; reject cross-story/cross-task comment-reply parentId.
- 64219bc: Meeting Digest follow-up fixes (#1598), from staging verification:
- d348d8c: Meeting Digest: meetings now self-populate their summary and Decisions/Actions/Questions tabs.
- 8cfb64f: Meeting Digest: month navigation, expandable day overflow, transcript tab in the meeting detail, and a note for included meetings with no synced transcripts.
- 0577d8a: Meeting sync: optional 90/180-day backfill window on "Sync now", and the Meeting Digest config panel now shows each series' last meeting date.
- e65ecd1: User Activity: the member drawer's daily-login chart now actually renders, plus a11y and audit-catalog polish.
- 570d6e0: Feature editor: attachment count badge, comments active-state, and dedicated-attachments uploader now accepts Markdown and common video files.
- b404dc1: Show a comment count badge on the feature editor comments icon, matching the attachment badge, so discussion is visible at a glance.
- e034c3a: Maturation V2 editor: merge "Update using context" into "Update Clean Spec" and show a summary-loading indicator from first render
- 8523f05: Feature Maturation V2: restore the yellow staleness tint at the 1–2 week band on the "Updated X ago" label
- 2076478: Make the Maturation V2 AI Summary first-load state a visible "generating" indicator instead of a bare micro-spinner
- e87affb: Enable Feature Maturation V2 for all organizations and personal workspaces
- 15c8df9: Route every work-item creation path (manual, Slack/Teams, AI Update, transcript) to the Clean Spec prompts instead of the legacy draft templates
- 7ce513a: Allow the Nexus composer to send without an explicit agent selection
- e21e047: Add Playwright dependencies to mcp-stdio-wrapper Dockerfile
- 132965a: Fix the AI Assistant reporting "no repository attached" when a repository is connected but its credentials expired or its code is still indexing.
- d9b0ccb: feat(ai-usage): reconcile AI usage rows to the gateway's actual billed cost instead of a computed estimate
- 1e80ab5: feat(ai-usage): LangGraph agent usage carries the gateway generationId + full token breakdown, so it reconciles to actual cost
- 1a7e053: Make Atlas analysis resilient to worker disruptions: detect a dead worker in ~2 minutes instead of 30, and resume the AI work instead of restarting it.
- 5d33c19: fix(atlas): yield to the event loop during graph assembly so large-repo analyses don't heartbeat-timeout
- 7fc65bd: fix(atlas): repo-agnostic shallow clone — stop partial-clone/promisor failures breaking analysis on large repos
- c529e6a: fix(atlas): auto-rebuild the Temporal worker on @repo/atlas changes and retry the repo-credentials read on a transient DB error
- 6261f3c: Presence bar shows "Viewing Atlas" for stale clients still broadcasting the legacy "understanding" tab id
- 878e5fa: Atlas: restore the blobless (`--filter=blob:none`) analysis clone for a minimal disk footprint, with a back-fill retry for robustness.
- 6191d74: Make the Atlas structure (clone+parse) phase resumable, so a worker disrupted mid-parse continues instead of re-parsing the whole repo.
- b70c0d4: AI Assistant: show an informational notice when an attached file is empty (0 bytes) instead of silently ingesting no context.
- b8344b7: Graduate dedicated attachments to always-on: remove the six #1702 feature-flag gates.
- 242781f: Add an opt-in sweep that reclaims orphaned attachment objects under story-attachments/, closing the F2 crash-window residual (#1702).
- 400770a: removeAttachment re-checks storage-key ownership before its best-effort delete, narrowing the #1702 key-reuse ABA window (F1).
- 66b105e: Add opt-in attachment retention: removeAttachment soft-deletes instead of hard-deleting; a daily job purges expired rows + R2 objects (#1702 Part 5).
- 78556ff: Add a daily, opt-in Temporal sweep that reclaims abandoned attachment temp-uploads once they are provably past promotion, closing the last storage-hygiene gate before the dedicated-attachments feature can be enabled.
- ea7ceed: Surface dedicated story attachments in the live feature editor via a flag-gated Attachments panel
- e5571d3: Add opt-in cryptographic sealing that makes the audit log tamper-evident (SOC 2 CC7.1/CC7.2): an hourly job chains and HMAC-signs a seal over each window of rows, verifiable on demand.
- 10c7390: Label the Backlog view's back link "Back to Backlog" (was "Back to inbox")
- c7e19ea: Make the Backlog a dedicated list, separate from the review inbox
- 66eeb92: Refine the AI-suggested Backlog flow: funnel through Backlog before Reject, and a quieter roadmap entry point
- bcbe0d0: Harden background Temporal workflows against transient Postgres connection/auth blips so they retry instead of hard-failing
- 364eae2: Reclaim attachment objects on every bulk story/project deletion path, closing R2 storage leaks that the single-story delete already avoided.
- e833760: Add a Cancel button to in-progress report generation jobs in the Report Center
- aeec508: Add user-to-user threaded replies to feature and task comments (single-level nesting).
- 6d73212: Close the promote-after-delete orphan race in create-attachment so a concurrent parent-delete can no longer leave an orphaned attachment object.
- e33b59f: Databricks Phase 1: run Fabric's Postgres on Lakebase — new @repo/databricks auth package, OAuth connection rotation, and a WORKER_RLS_MODE fallback.
- 8800fa9: Document the "Group findings into tickets" capability in the Security & Accessibility feature guide.
- b8be13f: Revoke GitHub/Slack OAuth tokens on disconnect and tenant-isolate agent workspace-file storage paths (F-099)
- 7a413c5: Add an in-editor Notify action to tag project members and deep-link them to a feature
- 8bb2e0d: Security findings: fix broken feature/ticket links and stop hiding half the findings
- 6a2deac: Fix scheduled reports failing with "Complete result exceeds size limit" by bounding the agent loop's gathered data to Temporal's payload limit.
- 9f75d56: Fix the Roadmap "Backlog" proposal-count pill 404ing on org-shared projects
- 7a71a7d: Fix two latent master build breaks: lazy-init the AI-credit Decimal (`Prisma is not defined`) and commit the patched generated Zod schema
- 6d7bbd8: Fix the Review-inbox "Failed" proposal-count 404ing on org-shared projects
- 7d7c709: Fix repo OAuth connections expiring every few hours: project-repo token refresh ran $queryRaw on a void-returning advisory lock and threw on every attempt
- 21fd96a: Fix a generated-Zod build break that failed `@repo/weave-core`'s build and blocked master/staging deploys (apply the `fix-zod-imports` post-generate step).
- d9585a0: Fix production deploy break: regenerate zod schemas without stale `Prisma.Decimal` refs
- 5f5ade5: Fix broken GitHub repository reconnect (regression from #1822): send a relative returnUrl to the OAuth start
- a079e57: Stop the gitleaks allowlist from hiding a real inter-service HMAC secret; scope markdown allowlisting to docs directories only
- 2bc16f1: feat(ai-usage): record every AI call automatically via a global model interceptor + price prompt-cache tokens correctly
- 15e19b3: Fix: an empty "Group into tickets" review (e.g. after declining or re-adding every proposal) now shows "Finish review" so the run can be completed, instead of leaving it stuck awaiting review and blocking new runs.
- 35fbe9f: Add a manual "Reattach" action to the security finding-grouping results so a theme can be pointed at an existing ticket of your choice.
- c60d4d5: Security "Group into tickets": a proposed ticket is never headlined "Untitled" — the title generator's literal "Untitled" (and empty/blank-rule themes) now fall back to a rule-based title.
- 02c2af2: fix(infra): stop the SOC2 diagnostic-settings conflict that was failing every Azure deploy
- 3df3f62: AI Assistant now treats dedicated (locked) attachments as read-only: it must never modify, delete, invent, or claim to have analysed them.
- 6f9dc22: Feature Maturation V2: AI now proposes recommended answers (with multiple-choice options) for newly surfaced open questions, with a per-feature toggle to turn it off.
- d9a058d: Feature Maturation V2: the AI answer-recommendations dogfood flag now also hides already-generated options at the display layer, so turning it off fully reverts to baseline behavior.
- 488d8fb: Feature Maturation V2 AI answer recommendations: each suggested answer now shows a justification, options are org-editable per ticket type, and the feature is gated by a dogfood flag.
- cbcdaba: Redact MCP tool-call argument values from worker logs — log argument keys only, never card title/description/body.
- 3a89398: Roadmap sort order now persists per user and per project, restored automatically across navigation and sessions.
- d2814f0: Fix PM state poll dying inside a hung Fizzy fetch so Done features auto-hide again (Fizzy 1741)
- 98c503a: fix: update Azure DevOps URL regex patterns to support optional project segments and clean up formatting
- 03343c0: perf(report-agent): cache the report loop's growing conversation prefix so each iteration isn't re-billed for the whole transcript
- b3b0ad1: Reviewers can now defer an AI-suggested proposal to a new "Backlog" status instead of only approving or rejecting it
- 5bcfc6b: Move the scheduled production-release tick to 07:00 UTC (from 09:00); the day is still gated by the `PROD_RELEASE_DAYS` variable.
- 6dee3a9: Scheduled prod-release now merges the Version PR with `--admin`, bypassing its "awaiting approval" required checks — the same "merge without waiting for requirements" a maintainer does by hand, safe because the version-bump-only PR's code already passed CI on master. Conflicted PRs are still left for a human.
- 1375487: Scheduled prod-release can now merge the Version PR with a self-service `RELEASE_MERGE_TOKEN` PAT (preferred when set), falling back to the Release GitHub App — so releases aren't blocked on an org owner granting the App `pull_requests` permission.
- 353fd26: Production deploys now post a single completion notification (success or failure, with the released version) straight to a chat webhook from CI — no in-app service in the loop.
- 6ddcf77: Production deploy notifications now also fire for manual `workflow_dispatch` prod deploys, not just tagged releases — so both auto and manual prod deploys post to chat.
- 52f418b: Harden the production deploy-notify and scheduled-release workflows: bound both jobs with `timeout-minutes` so a stuck API call can never hang, and retry the chat-webhook POST on transient network failures.
- 8d81cde: Scheduled reports no longer fail intermittently when the agentic data-gathering model returns an empty turn
- 9312acb: Eliminate empty-turn truncation in report generation: cap model output tokens, detect provider stream truncation via finishReason, and retry transient drops with backoff.
- 1581d05: Fix the "Review findings" proposals dialog flashing a stale prior review when re-run on a fresh page load.
- ca7ff42: fix: update Playwright MCP command arguments and remove redundant seed configuration
- 7f3a9f0: Fix a foot-gun in the git-history secret-remediation runbook: replace `git push --force --mirror` with delete-only tag handling
- 0dcd1e8: Security scan: scan chunks with adaptive gateway-aware concurrency (AIMD) instead of strictly one-at-a-time
- 4d53d08: Add per-branch security scanning: pick which git branch the repo scanners (Semgrep SAST + git-history secrets) clone, recorded per scan, with a branch-aware results view.
- 15706e8: Security & accessibility scans that fail wholesale now explain why (AI model rate-limited / timed out / temporarily unavailable) and that it's usually temporary, instead of a bare "Every scanner failed to complete".
- 937b94a: Stabilize security/accessibility finding identity so a full rescan carries findings forward and groups into the same tickets instead of creating duplicates, and give large scans enough time to finish.
- 548f3c7: Security scan: sharply cut false positives, and actually deploy the FP contract
- a8ed94c: Security scan: feed real code evidence to the false-positive judge, auto-triage findings, and default-hide low-signal audit noise
- d286d9c: Security scan hardening: close review-found gaps in the adaptive-concurrency + cancel changes
- 2a172b8: Cache the AI security/accessibility scanner's fixed prompt as a provider-agnostic system prefix so it is no longer re-billed on every content chunk.
- d348d22: Security scan: suppress self-referential "echo" false positives — flag Fabric-held tickets/docs/test-cases only for real sensitive data or a concrete introduced flaw
- f62ffc5: Security scan: raise the AI scan activity timeout to 60 min (single attempt) and add a Cancel button to stop a running scan
- c76bd99: Suppress confirmed secret-scan false positives via a committed `.gitleaks.toml` allowlist and add an optional local pre-commit secret scan
- d281151: Fix the "Group into tickets" results dialog flashing a stale prior run on re-run, and cap the finding-grouping LLM prompt for very large themes.
- 8390637: Security "Group into tickets" now previews each ticket before creating it — per-ticket PM-sync choice, persistent decline + one-click re-add, and large themes split by severity.
- 83dcd1b: Harden the self-hosted deployment for SOC 2: assert runAsNonRoot on the agent pods, and make RDS Multi-AZ, backup retention, and apply-immediately configurable for production.
- e36e879: Add a per-account 2FA verify lockout so TOTP can't be brute-forced across many IPs
- bf4b084: Make the audit log tamper-evident: append-only WORM trigger on audit_log and preserve the audit trail when an organization is deleted
- 53a5ac3: Audit ALL login methods, not just password, and fix the verify-totp MFA-enrollment miscoding (SOC 2 CC7.2 — H6).
- d2e268f: Fix audit-log retention purge to set the WORM bypass GUC so scheduled deletes are not blocked by the new append-only trigger
- 2ed0e20: Harden authentication: fail-closed BETTER_AUTH_SECRET boot guard and a server-side forced-password-rotation gate that cannot be bypassed by cookie tampering
- 5fb854a: Fail closed on CORS: the shared agent server and sandbox worker no longer default to a wildcard Access-Control-Allow-Origin in production
- 4b7f058: Add a Report-Only Content-Security-Policy and a violation-report endpoint to measure a future enforced CSP without breaking the app
- 3c9c741: Purge project-document blobs on permanent delete and escalate an orphaned-Qdrant failure to error
- c5e7f06: Remediate the dependency-vulnerability backlog (SOC 2 CC7.1): fix the 1 critical + 22 of 24 high advisories and restore an always-on high+ audit gate.
- 210d6e4: Encrypt DataConnection credentials, webhook signing secrets, and Account OAuth tokens at rest (SOC 2 encryption-audit remediation).
- 3a5fbae: Encrypt the GitHub OAuth auto-heal DataConnection token write, completing at-rest encryption across every write path (SOC 2 CC6.1).
- 932679e: Complete the self-hosted SOC 2 requirements FR-2 (production Terraform profile) and FR-7 (all Fabric containers run non-root).
- c7ce2df: Encrypt Account.idToken at rest via Better Auth databaseHooks (SOC 2 register E10) and reconcile the compliance docs with the shipped key rotation.
- c984671: Stop leaking partial credentials and PM-card content to logs (SOC 2 CC6.1), surfaced by the integration data-flow review.
- cbe91f1: Activate encryption key version 2 for dev/staging (SOC 2 CC6.1 key-rotation flip); prod stays inactive until the ordered later release.
- 3483e72: Wire versioned encryption keys (ENCRYPTION_KEYS) through Bicep, the deploy workflow, and the Vercel env sync; add the key-rotation runbook (SOC 2 CC6.1).
- 4247ff5: Add opt-in versioned key rotation to the encryption primitive (SOC 2 CC6.1 — bounded key blast radius).
- 42bb605: Fix the SOC 2 Key Vault unauthorized-access alert to count real 403 denials, not the benign 401 Azure AD auth challenge that was paging SEV-1 every ~15 min
- ba9b347: Harden audit-log secret redaction and make internal service-token checks constant-time (SOC 2 CC6.1/CC7.2)
- 9a9d6f8: Record MCP credential-config deletion in the audit ledger
- 8a55945: Add opt-in organization-wide two-factor authentication (MFA) enforcement
- 8af1a51: Redact sensitive keys from request-span attributes before persisting so secrets never land in request_span rows
- 8af1a51: Add a default-on daily retention job that purges request_span rows older than 7 days
- 9fe9139: Sanitize 500 error bodies, fail /metrics closed in production, and fix reflected XSS + open-redirect on the GitHub OAuth callback
- 8f2e2a4: Close a GitHub OAuth callback open-redirect, revoke GitHub tokens on disconnect, and make the org.deleted audit row durable (SOC 2)
- 1e760bb: Fix a silent RLS allowlist bug and add an enforced RLS-coverage guard (SOC 2 CC6.1).
- 4d611dc: Add baseline HTTP security headers (HSTS, nosniff, Referrer-Policy, Permissions-Policy) and a production database-TLS enforcement warning
- 4f8c30d: Harden SSRF and egress: block internal/private targets on tenant MCP + workflow-HTTP requests, and fail closed on plaintext Redis in production
- d4f4e45: Fail-closed TLS for the Temporal connection in production (SOC 2 CC6.7).
- 5d3b784: Close a systemic cross-tenant authorization gap (SOC 2 CC6.1/CC6.3): verify org membership against the resolved input org, not just the session org, across the oRPC API.
- 0c0df94: Fail-closed TLS to Postgres: production refuses to start if DATABASE_URL does not require TLS (SOC 2 CC6.7).
- 166f33d: Fail-closed webhook authentication + clickjacking protection for the authenticated app (SOC 2 CC6.1 / CC6.6).
- 6108fdd: Fail closed on webhook secrets: require KANBAN_WEBHOOK_SECRET in production and make new agent webhook triggers signature-required by default
- 672c183: Fix proposal-attached screenshots not rendering in Fabric stories, and place them above the "View in Fabric" link
- da0ffac: Subscribe to document and feature change notifications: opt in to a document or feature and get a notification whenever it changes
- e21e047: Add the official Playwright MCP server to the registry seeders.
- 8f9ace2: filter document metrics by active status and update total count calculation in the overview tab
- aa09fa4: Test Cases: the per-case "Auto-sync" toggle now actually pushes edits to the PM tool (it was a no-op).
- 406abe4: Test Cases: show a "Test Cases" breadcrumb crumb (matching the feature editor), and stop a concurrent double-push from creating duplicate PM work items.
- febdfad: Test Cases: harden the delete/reset confirm dialogs and extract shared sync-gate + plan-form components (internal quality, no behavior change).
- f2c1acf: Test Cases: the work-item "tested by" indicator is now a compact icon + count with a hover tooltip, and clicking it drills into the covering test cases.
- c1c5f95: Test Cases: the global Fabric Agent is now aware of the test cases on screen when the Test Cases tab is active.
- 5d1d5cf: Fix test-case push to Fizzy failing with "Account slug is required" — thread the connected tool's account_slug into the flat create/update args.
- 5d6de08: Test Cases: add plan edit/delete + Active/Inactive, gate the case PM-sync controls on tool capability, and fix a dialog a11y warning.
- ec081ea: Fix PM test-case import failing with "Project not found" on organization projects, and the import dialog overflowing on long ticket titles.
- dd05d72: Fix PM test-case import for tools that key work items by an internal id (e.g. Fizzy): import by the display id so the card is actually found.
- 8b5ad4b: Fix a 500 when re-importing a PM work item whose Fabric test case was previously deleted: resurrect the soft-deleted case in place instead of colliding on the unique index.
- dc163db: Test Cases: browse the connected PM tool and import its work items as test cases from the Test Cases tab.
- de59937: Fix: test-case push now stamps a drift baseline, so a PM-side edit is detected as a CONFLICT instead of being silently overwritten.
- a71a087: Test-case PM sync now works with any create/update-capable PM tool, not just Azure DevOps; unsupported tools get a disabled sync control.
- 3885d25: Add Test Cases (authoring, manual run results with provenance history, and capability-tiered PM sync) behind the FABRIC_FEATURE_TEST_CASES flag — default off.
- 3d8f9b5: Redact PM work-item titles and other business content from temporal-worker logs — log metadata (lengths, IDs, booleans) only.
- 33fae71: Repair the generated Prisma Zod schema so the web type-check/build passes again (BigInt defaults + Decimal validators).

## 1.4.3

### Patch Changes

- f97d732: Rename the "Code Understanding" feature to Atlas everywhere — the project presence bar now reads "Viewing Atlas" instead of the raw tab id.
- 9fe466a: Fix the "open existing ticket" affordance not appearing on Feature Proposal "Update" rows that reference an existing ticket.
- a3d2105: Correct the temporal-worker resource bump to 1.75 vCPU / 3.5 GiB (heap cap 2560). The previous 2 vCPU / 4 GiB failed Container Apps preflight: on the Consumption profile the TOTAL across all containers must be a valid combo, and the otel-collector sidecar (0.25 / 0.5) pushed worker + sidecar to 2.25 / 4.5, over the 2.0 / 4.0 maximum. 1.75 / 3.5 totals exactly 2.0 / 4.0 (the max) and still clears the ~2.1 GiB OOM ceiling with headroom.
- bf49fd1: Give the temporal-worker memory headroom (2 vCPU / 4 GiB) and cap the V8 heap to stop the hourly OOM-restarts that were killing long Atlas/code-indexing analyses mid-run.

## 1.4.2

### Patch Changes

- 0c801fb: AI Update now incorporates the linked PM ticket's comment history (Azure DevOps, Fizzy, GitLab, and any MCP tool exposing a comments tool) so decisions and context captured in comments are reflected in proposed spec updates.
- 60aa29c: AI Update's terminal-state redirect is now retry-safe: a closed/hidden ticket update can no longer create duplicate tickets under slow-LLM retries.
- f72b7d2: AI Update redirects edits of closed/declined/hidden tickets to a new linked ticket instead of mutating them; deduplication now ignores terminal items.
- 6e08d3d: Fix Atlas codebase analysis failing on production with a raw "Authentication failed" error when the connected GitHub repo token had gone stale
- 82a5177: Story attachments are now overwrite-safe: uploads land on a temp key and are promoted to an immutable final key only after the row is reserved.
- 82a5177: Add a dedicated, AI-safe attachments section to the feature/bug editor (behind an opt-in flag): drag-drop/browse upload, list, download, remove (Unlocked-only), and lock/unlock — stored separately from the description so the AI Assistant cannot modify or delete them.
- 7e244f2: Restructure the feature editor into a tabbed sidebar (Details, Tasks, Attachments, AI Assistant) with a provenance Details tab and Fabric-only tags.
- cb5845e: Resolve all legacy lint, type-check, and format errors (44 lint + 18 type + 774 format) so the PR quality-gate runs fully clean.
- f3349a5: Feature Maturation: persist accepted-run change summaries as collapsed "AI Updates" notes in the Decision Log
- f3349a5: Feature Maturation: stop the AI re-asking answered questions and drop the placeholder's duplicate question list
- f3349a5: Feature Maturation: collapsible confirm-time change summary with click-to-locate
- f3349a5: Feature Maturation: collapsible Decision Log groups with a compact two-column layout
- 4c76dd7: Feature Maturation: clarify the Notes hint — the AI never reads _or_ edits it
- f3349a5: Feature Maturation: group open questions by topic on the Summary & Questions tab
- 1f1d4bb: Feature Maturation V2: answering an open question now resolves it in place (and tidy the Decision Log default).
- aaf7067: Feature Maturation V2: auto-populate the Summary & Questions tab on open so it's never empty.
- 10829b2: Feature Maturation V2: single configurable Clean Spec prompt + Refresh button, configurable/regenerating AI Summary prompt, staleness cue on context refresh, and soft-close reconciliation for stale questions.
- 7561a31: Feature Maturation V2: surface only the spec's stated questions, and show a change summary before accepting an AI run.
- fd0cda2: Feature Maturation: four follow-up fixes (AI update notes, answer→chat sync, rebuild-stage decisions, change-summary coverage)
- 908afb8: Feature Maturation: add the "X New Decisions" bar — a salient, cross-tab indicator of how many answered questions are recorded but not yet merged into the Clean Spec, with an Update CTA that batches them into one refresh.
- 90ba063: Feature Maturation V2: notebook realignment — questions come from maturation runs, answers flow through the spec, the editor keeps all its controls, and Tab 1 gains a human-owned Notes section.
- 90ba063: Feature Maturation V2: stop the question scan from resurfacing already-answered questions.
- 8c82ab2: Feature Maturation V2: open questions now surface in the Summary & Questions tab no matter how the spec was generated.
- dc5c42a: Feature Maturation V2 follow-up: separate bug/feature prompts (Summary + Clean Spec), route "Refresh Clean Spec" through the AI Assistant chat, and richer staleness cue (relative date + fill color + proactive pill).
- 8c82ab2: Feature Maturation V2: per-run change summary — review ~4 lines instead of a 1k-row diff after a maturation run.
- 38330cd: Feature Maturation: render the "Updated X ago" staleness indicator as a plain inline date label (clock icon + muted text) instead of a bordered, button-height pill that read as a clickable control. Severity is still conveyed by the colour-filled "Update using context" button beside it.
- 908afb8: Maturation V2: replace the five-stage editor bar with a To Do / Discovery / Done status picker and drop the Enhance button; show the same label on roadmap cards.
- aa7609f: Meeting auto-scan UI polish + accessibility fixes (follow-up to the scan-status feature).
- 34ed641: Meeting auto-scan: per-transcript scan-status view, a conflict toast when a proposal was already actioned, and an in-app transcript view + meeting date on meeting proposals.
- 70b32e0: Add a read-only full-page reader for project meeting transcripts in the Context tab
- 57d93e4: feat(newsletter): per-project embeddable release-notes widget — opt-in, themeable, with a revocable per-project token and double-opt-in subscribe
- 090b711: Paginate the project newsletter subscriber and unsubscribed lists, and refresh them immediately when the newsletter is enabled.
- d93da6e: Newsletter settings now show unsubscribed subscribers in a separate labelled block when revealed, instead of mixed into the active subscribers list.
- 2e09d11: Add user-configurable Notification Center preferences with per-category toggles, plus an admin-only weekly per-project service-alert digest.
- 127951b: Add per-user notification delivery preferences — opt in to email and signed webhook channels alongside the always-on in-app center
- ce7ecde: You can now open the existing feature referenced by an AI Update or Feature Proposal row in a new browser tab.
- 0fff8c3: PM sync: make the pull-side work-item-type → `StoryKind` reverse-map honour `FEATURE_PM_TYPE_MAPPING` from the runtime that owns the flag, instead of the Temporal worker's own environment.
- 2516de4: PM sync: resolve non-bug PM work-item types to FEATURE (not the retired USER_STORY), fixing an Azure DevOps pull crash.
- 5c2c514: Repair repository connections in place: each row now has Reconnect (GitHub/GitLab) and Edit-branch actions instead of delete-and-re-add.
- 0538377: Repository connections now self-heal: expired/errored repos return to ACTIVE automatically once their credentials work again.
- 3e2aaff: Stop the repo health check from firing a spurious credentials-expired notification when a connection is disconnected mid-cycle.
- aaf8feb: Report-run notifications now also email the run owner on completion and failure, with a per-user opt-out (Fizzy #1692).
- a616af9: Report runs now send an in-app notification on success and failure, so users no longer have to open the Execution History tab to learn a run's outcome.
- a3c516d: Reports: a removed data-source connection now prompts a manual reconnect ("Reconnect required") instead of silently switching to another connection.
- c900abc: Reports: self-heal a data source bound to a deleted/changed MCP connection to the user's current one, instead of failing every run and save
- 26caba3: Security scan: a single failed chunk no longer zeroes out a whole scan
- 8267e9b: Security scan: refine the findings list grouping, results bar, AI review dialog, and history
- b2f69ec: Security scan: ride out model rate limits instead of failing the scan
- 8b478b6: Security scan: scan one chunk at a time + larger chunks so large scans fit the model's token-per-minute quota
- 8bc3ca5: Fix Timezone field styling in the per-instance report schedule editor: stack its label above the control and match the other schedule fields' dark background.
- 5709baa: Scheduled reports now run automatically. A report template's Auto-generate schedule is inherited by its instances and fired by a new 15-minute Temporal Schedule, with timezone-aware next-run computation, idempotent dispatch (no missed or duplicate runs), and a one-time backfill for already-configured schedules.
- d3927b9: Add a per-report schedule control (Inherit / Custom / Off) so scheduled reports can be retimed or durably turned off.
- a738191: Security scan: confidence scores, cross-scan dedup, full-project coverage, an on-demand AI false-positive review, and a configurable severity rubric.
- d4ff617: Add the official Playwright MCP server to the registry seeders.

## 1.4.1

### Patch Changes

- 509364c: fix(deploy): force a unique revision suffix when rotating Container Apps for changed Key Vault secrets so the rotation can't silently no-op

## 1.4.0

### Minor Changes

- bf328c2: Add **Business Case** as a first-class AI-generated project document type (Fizzy #1450), alongside PRD and Proposal. Users can select it on the document-generation surface; it generates from project context via a dedicated, editable seeded prompt, is RAG-embedded, runs first in Phase 1 of "Generate All", and gets the title `Business Case — {project} — {date}`. Batch intra-phase ordering (Business Case leads Phase 1) is gated behind a Temporal `patched()` marker so in-flight `batchDocumentGenerationWorkflow` histories replay safely. Requires the new `BUSINESS_CASE` PostgreSQL enum migration to be applied and the `business_case_template` prompt to be seeded before use.
- 6900c91: Add **QA Strategy** as a first-class AI-generated project document type (Fizzy #1535), alongside PRD, Proposal, and Business Case. It generates a project-level Testing Overview from project context via a dedicated, editable seeded prompt (`qa_strategy_template`) and is RAG-embedded so future QA agents can reference it. A new per-project `Project.qaStrategyLevel` setting (`LIGHT | STANDARD | STRICT`, default `STANDARD`) scales document depth: LIGHT covers functional/acceptance testing only; STANDARD adds automated regression, security (SAST), and a browser/device matrix; STRICT adds DAST framing, performance/SLO, and WCAG 2.1 AA accessibility. The generator distinguishes "Enforced today" from "Recommended target" and routes unbacked requirements into a required Coverage Gaps section (STANDARD/STRICT) so the document is a roadmap rather than evidence of compliance. Depth is read inside the generation activity (not threaded through Temporal workflow input), so existing workflow command sequences replay unchanged. Requires the new `QA_STRATEGY` PostgreSQL enum value, the `QaStrategyLevel` enum, and the `Project.qaStrategyLevel` column migrations to be applied, and the `qa_strategy_template` prompt to be seeded before use.

### Patch Changes

- d77df51: Dashboard welcome widget now greets recently-added project members and lets project-only guests reach the home page
- c968d69: Fix: the in-document Fabric Agent now reliably sees the open document's sections
- 66e08d7: AI clarifying questions now surface as an in-chat answer card with clickable suggested options plus a "type your own" field, and a new project-level setting controls how often the assistant asks.
- fcc6607: AI-created proposals now show the proper bug/feature-prompt draft in the review the moment you open one — drafting no longer waits until you approve.
- cc884ea: AI Update now preserves the existing structure of a work item and makes targeted, type-aware edits — bugs stay bugs, features stay features — instead of rewriting the whole card.
- 0b1701a: AI Update structure-preservation now runs at the apply step too, so updates from every path — including the chat agent's "skip analysis" shortcut — preserve the existing work-item structure.
- 0548863: Speed up the AI Updates meetings source dropdown with client + server caching and background prefetch; repeat opens are now instant.
- 2cf05f0: Speed up AI Update meeting-transcript fetching: concurrent fetch + Microsoft Graph throttle backoff + per-user transcript caching (was strictly sequential).
- 7bcce05: Add an Architecture Decision Log ("Decisions" tab): capture architectural decisions with rationale, alternatives, participants, status, comments, version history, and AI context.
- 85b1cb7: Auto-analyze freshly-synced monitored meeting transcripts into feature proposals (opt-in per-project; reuses the existing AI Update analysis).
- 4707640: Blocked work items: clickable Blocked chip (edit reason / unblock), keep findings ↔ work-item views in sync, richer enforcement info
- 8b0fc92: Bulk sync to a PM tool is much faster: the per-item conflict check now reuses the capabilities discovered once for the run instead of re-discovering them for every item.
- a2f5f20: Bulk sync to a PM tool now aborts fast with a clear message when the PM tool is unreachable, instead of spinning for minutes.
- 7f3cfed: Bulk sync to a PM tool no longer reports a premature "Sync finished" — it shows the real synced / needs-review / failed summary (and the Review-conflicts shortcut).
- ffd8e52: Extend the clarifying-question card to the standalone Document Generator agent page
- c94dba8: Align the clarifying-question option number badge to the first line of text for long, multi-line options
- 213962c: Pre-fill the Prompt Library search from the `?search=` query param so the AI-settings "Customize these prompts" deep link arrives filtered
- 21ad45d: Fix the in-chat clarifying-question card rendering many duplicate copies for a single question
- 14123b6: Clarifying questions now reliably render as the interactive in-chat card, and the Prompt Library deep link arrives pre-filtered.
- aa0b331: Fix clarifying-question card answers failing the AI continuation with a 400 ("tool_result must have a corresponding tool_use block")
- 0cbe795: AI clarifying questions now reliably render as the in-chat answer card, and the per-tier question prompts are editable in the Prompt Library with a deep link from the project AI settings.
- 4dfe0b6: Stop the clarifying-question card from stacking duplicate copies (route the synthesized HITL action to graph end, not tool_node)
- 640562c: Fix project-context embeddings being silently marked COMPLETED when generation actually failed, defeating Temporal's retry policy
- b24ac16: Stop the document-assistant from opening a realtime SSE for conversations that don't exist, which spammed the console with repeated 404s.
- ca71981: Enable Custom Tags on every work item by default — remove the opt-in feature flag
- f9d6167: Add custom tags to roadmap work items: add/remove tags on the feature detail view with autocomplete, display them on the roadmap card, and filter the roadmap by tag with AND/OR logic. Tags are Fabric-internal and never synced to connected PM tools. Behind the NEXT_PUBLIC_FABRIC_FEATURE_CUSTOM_TAGS opt-in flag.
- 1bbd1d7: Architecture Decision Log: replace the meeting-candidate "Show more" reveal with a numbered pager (10 per page, Prev · pages · Next)
- b402919: Architecture Decision Log: review AI-detected meeting decisions in a preview before anything is written, page through long candidate lists, and see a current-vs-proposed comparison for updates
- 81eca86: Architecture Decision Log: explain where meeting suggestions come from — in the Decisions info popover and the feature doc
- 7039c07: Modernize the standalone Document Generator AI Assistant to match the project editors (panel chrome + session history) and fix the toolbar bleed-through
- 30cea92: Fix Document Generator chat history never persisting (so the history drawer stayed empty)
- 30cea92: Fix the Document Generator editor toolbar bleeding through the top of the AI Assistant panel
- c68f466: Fix the docs marketing footer being overlapped by the fixed documentation sidebar at the bottom of the page.
- 9dfebab: Fix docs integrations footer-nav descriptions clipping to one line when the sidebar is open.
- e03dc7e: Add Security & Accessibility Scanning documentation (user guide, architecture reference, and ADR)
- 200dc2f: Fix: the Fabric Agent (page copilot) now sees the full content of the feature/document you have open
- c4afec9: Fabric Agent reads across all relevant project documents, streams live progress on long answers, and degrades gracefully if the Nexus page errors
- adf873e: Fix a cross-workspace data-isolation gap: three org-scoped queries cached their results under a workspace-agnostic key, so after switching workspaces they could briefly surface the previous workspace's data.
- 242b506: Surface failed AI document generation in the editor (Fizzy #1450, AC-7). When a document's generation fails, the row is persisted with `status = "FAILED"` and a `generationError`, but the editor previously rendered the empty content as a normal saved document with no indication of failure. The editor now shows a `DocumentGenerationFailedNotice` with the server-provided reason and a Regenerate action when the persisted status is `FAILED`.
- cb5a64a: Fix Fabric Agent failing with a generic error ("Workflow execution failed" / "No output generated") on complex requests when many MCP servers are enabled. The real provider error is now surfaced, the MCP tool payload is validated and capped before the model call, the turn retries once without tools on a tools-related failure, and "Suggested next actions" no longer render on errored messages. (Fizzy #1644)
- 08b7eb5: Fix the invite redirect loop that blocked switching to a different account while already signed in.
- 0cff644: Reclaim stale newsletter sends with a dead workflow id so Send now self-heals after a Temporal worker outage
- 8e19334: Give scan findings meaningful titles when the AI model omits them
- 22eb345: Make the scan findings schema tolerate fields the AI model omits
- 2ed3bfc: Fix security & accessibility scan schema being rejected by the AI gateway
- 7163f33: Fix security & accessibility scans failing when the AI model returns non-canonical severity labels
- 595d22e: Fix Slack huddle-notes ingestion silently failing on the Temporal worker
- e905e15: Fix newsletter unsubscribe link returning 404 by bypassing locale middleware for /unsubscribe
- 436ced8: Fix GitHub repo integrations dropping to TOKEN_EXPIRED by serializing single-use token refresh and stopping the background health-check refresh
- 5a15480: Fix: the Bug/Feature toggle and the in-review draft now work in the monitored-sources proposal inbox — it was silently doing nothing because the inbox didn't pass projectId to the proposal review.
- 0183037: Show a "drafting…" banner in the proposal detail while a Bug/Feature switch (or the on-open draft) is reformatting, so the ~minute-long LLM draft no longer looks frozen.
- c1c82e7: Fix the Loom up-front clarifying question never firing (the surface tag wasn't sent to the workflow)
- 63a4086: Fabric Agent (Loom) planner mode now asks a per-step clarifying question for any planned step whose intent is ambiguous, before that step runs
- 579bf56: Fabric Agent (Loom) now asks one clarifying question up front when a request is materially ambiguous, before committing to a multi-agent plan
- 1975a89: Add the Feature Maturation V2 data model: threaded Decision Log, per-tab approval preferences, and working-notes columns (additive, inert until the editor ships).
- 1975a89: Lay Feature Maturation V2 groundwork: an org-level opt-in flag (default off) and the scoped spec-patch propagation core — both inert until the editor ships.
- 1975a89: Add Feature Maturation V2 non-gated backend: three-tab editor state, threaded Decision Log, and per-tab approval modes
- 4aa7ed5: Feature Maturation V2: auto-propagate confirmed decisions into the Clean Spec as scoped patches (flag-gated, inert by default)
- 1975a89: Add Feature Maturation V2 three-tab editor shell behind the org flag, with a session v1/v2 toggle
- dadf076: Keep Meeting Transcript Sync meeting-row metadata fully visible on narrow screens
- ca25494: Reflow Meeting Transcript Sync meeting rows on narrow screens so the name and metadata stay readable
- 8605cbb: Redesign the Meeting Transcript Sync settings card and theme the project settings section headers
- 459ac56: Make workspace switching (and every page load) much faster by prefetching sidebar routes on hover/focus instead of eagerly for every link.
- 5b71def: Add a configurable newsletter lookback window (per-project "Lookback window (days)")
- c84f14a: Newsletter email matches the design mockup: filled grey version pills, project-scoped unsubscribe notice, and an arrow on the Open Fabric button.
- 2057f83: Newsletter: in-app member-facing Release Notes page
- 1b8058a: Newsletter: auto-enrol project members as release-notes subscribers and add privacy/terms links to the email footer
- 92729eb: Newsletter: public Release Notes archive on fabric.pro
- 507e952: Public newsletter opt-in (double opt-in): visitors can subscribe to the Fabric release-notes newsletter from the homepage and the public /release-notes page, confirming via an emailed link before joining the list.
- 686b305: Newsletter now sources release notes from published production releases (v\* tags) instead of production-branch-merge PRs.
- 9ae264c: Add an external-stakeholder release-notes email newsletter: per-project subscriber list and configurable cadence, AI-curated major-feature summaries, manual "send now" plus an hourly scheduled dispatcher, with one-click unsubscribe.
- cd8852f: Newsletter send history now shows human-readable statuses and warns when a project's repository credentials have expired, instead of an opaque SKIPPED_EMPTY.
- 84ce7b5: Redesigned the release-notes newsletter email (warm-paper editorial style, release-grouped highlights with version badges, no raw links) and made the send history paginated with a status filter.
- 4e26e92: Add a webmaster embed kit: a copy-paste iframe snippet on the public Release Notes page lets external sites host the Fabric newsletter double opt-in signup form.
- 85bbd39: Scope the attached-document similarity-floor bypass to chat surfaces so the v1 knowledge API keeps its relevance threshold
- 46936f8: Improve image and short-text attachment handling across all AI surfaces
- 9a26bdb: Fix Nexus document attachments: explicitly-attached files (PDF, Markdown, etc.) are now always readable by the AI regardless of question-to-content similarity
- 0754176: Nexus now shows attached images to vision-capable models, not just a text description
- 4c81c18: Speed up Projects, MCP Servers, Workflows and the dashboard by removing redundant queries and runaway polling.
- 06b968f: Proposal drafts are now generated once on the server and shared with your whole team — with a live counter, cancel/restart, a per-project "pre-draft on open" toggle, and verbatim create.
- 005708a: Cap simultaneous persistent error toasts at 10 with replace-oldest overflow, so a burst of failures can no longer pile up unbounded.
- 0b96f7b: Fix two roadmap clicks that opened inside an installed PWA's standalone window instead of a regular browser tab when the user had the destination PWA installed:
- fb48784: Fix PM sync table and code-block round-tripping for Azure DevOps and Fizzy
- 2654347: PM sync: add a flag-gated (`FEATURE_PM_TYPE_MAPPING`) work-item type mapping layer between Fabric `StoryKind` (Bug / Feature / User Story) and external PM work-item types (Azure DevOps this increment). Behavior-preserving when the flag is off or no mapping is stored — the immediate effect is correct `StoryKind` classification of newly imported items. A pure resolver in `@repo/utils` is consumed by all three push-create surfaces and the pull-create surfaces; reverse mapping is create-only with a drift-log warning on re-pull of existing stories. Jira `issueTypeName` mapping, ADO multi-backlog pull discovery, and the mapping UI/AI remain follow-ups.
- 03208a5: Proposal drafting is now an explicit "Draft with AI" action — no per-project toggle, no auto-draft-on-open — and tickets are always created through the type prompt, with PM sync only firing after the draft is done.
- 458f24a: Remove dead test-mock references to the dropped `predraftProposalsOnOpen` project column (test-only; no behavior change).
- a63020a: Fix RAG retrieval embedding on the wrong tenant's provider when organizationId is dropped — resolve the tenant from the project
- 0fca8d5: Fix the document-assistant realtime SSE 404 retry loop for org conversations by deriving the tenant from the conversation instead of the (often-null) session active org.
- f1fe580: Let teammates receive realtime updates on SHARED document-assistant conversations (fixes a 404 retry loop on shared documents).
- 8ef5be6: Remember last active organization or personal workspace across login sessions.
- 4d57c15: Remove the throwaway Slack huddle-canvas extraction PoC
- 595d22e: Remove the throwaway Slack huddle-ingest diagnostic endpoint
- 4ac8ed3: Reports instance page: un-hide the wired Fabric AI Enhancement (drop stale "Coming soon") and replace the native delete confirm with an in-app dialog
- 7052647: Redesign the Report instance page into a focused two-column workspace with a sticky readiness rail and clear banners for connection/config issues
- 1ee8b7e: Reports: surface the full two-step connection-recovery flow and replace raw error strings with plain-language, actionable guidance
- d4b61fb: Review Center: add a Dismiss action to conflict rows so a deleted-PM-card conflict can reach a terminal state.
- 0b63a1b: Review Center: clear stuck failed syncs with a new Dismiss action, and surface the Unlink/Re-push recovery for deleted-PM-ticket items.
- 780235b: Roadmap: replace the tall project hero with a compact header and a slim, explainable stats line so the work-item table leads the page.
- 06b513b: Roadmap: the "Project Roadmap" header label now uses the project's primary theme color (via the shared app editorial-label) instead of a hardcoded marketing-red, so it matches the active theme in the strip and the About popover.
- 31408b3: Roadmap PM-sync & panels: batch sync now routes conflicts to the Review Center with a clear per-item summary, "Also sync to PM tool" works for all users, and the side panels open faster and scroll smoother.
- 939e78f: Roadmap performance: memoize the story/status transforms and React.memo the row cards so unrelated re-renders don't re-render every row.
- 6a32c1b: Redesigned project roadmap — table/board/plain views with saved per-user layout & ordering, bulk actions with undo, richer filters, and a Hidden stage facet.
- 196be9b: Security scanning: Block enforcement mode now auto-blocks work items tied to findings
- f0c0a5d: Work-item Blocked flag: align permission, refresh the roadmap from a finding-block, and add unit coverage
- eb11e12: Work items: Blocked flag (with version history) + block findings against existing features; remove "convert to work item"
- 24da67b: Security & Accessibility scanning: let users override a finding's status, category, and severity
- 6ed451d: Scope the security & accessibility findings list to the latest scan so re-running a scan replaces results instead of stacking them
- fc2ad64: Security & Accessibility scanning: incremental "Scan" vs "Full scan", git-history secret scanning, and scan telemetry in History
- 383ade8: Security & Accessibility scanning: source links to verify findings, split History, git-history as 4th scanner, and clearer enforcement
- 916c17e: Detect outdated frontend builds after a release and seamlessly upgrade users to the latest version without a disruptive hard refresh.
- 0afc100: Frontend auto-update is now fully silent on normal releases; a one-minute countdown banner appears only as a backstop after 10+ minutes stuck on a stale build.
- 8a0f70f: Add AI security & accessibility scanning agents that surface OWASP and WCAG 2.1 AA findings on a per-project page
- 9a7b843: Security & Accessibility scanning: redesigned results, convert findings to work items, page history, real Semgrep SAST, and secret redaction
- 5f528a4: Security & Accessibility: run a scan with only the repo scanners on, survive a sub-scanner timeout, and show each finding's source scanner + a live run timer
- b9c68ca: Give every icon in the collapsed sidebar a consistent hover tooltip and straighten their alignment.
- 90e5ede: Center the collapsed-sidebar logout icon so it lines up with the rest of the rail. The logout control is a `<button>` (which doesn't stretch like the `<a>` nav items), so it sat a few pixels left of the column; making it full-width centers it.
- 79e7a08: Fix sidebar nav on the System theme and when collapsed: Workflow/MCP icons stay visible, the workspace shows as a circular avatar, and the sidebar can be expanded on fullscreen pages.
- 06b4d81: PoC (#1634): inspect full huddle-transcript body for embedded transcript text
- 5325c86: PoC (#1634): follow huddle_transcript_file_id to fetch the verbatim huddle transcript
- 34f6fc2: PoC (story #1634): probe whether Slack huddle-notes Canvas content is reachable via bot-token APIs
- 7a46be6: PoC (#1634): extend huddle diagnostic to trace the store step
- 4877c5b: PoC (#1634): throwaway diagnostic to trace Slack huddle-notes detection
- 37d29ac: Ingest Slack huddle AI-notes into AI Updates (Teams transcript parity)
- bba9992: Reports: the readiness rail is now genuinely sticky and identical across the Overview and Execution History tabs
- fdf91c4: Bulk sync to a PM tool no longer shows a false "Sync failed" when a single progress poll hits a transient error.
- a5e9a99: Fix the Temporal worker crash-looping on boot (`Cannot find module '@repo/config'`) by copying the `@repo/i18n` manifest into the worker image.
- 6c368f8: Fix project newsletter sends failing by wiring RESEND_API_KEY into the Temporal worker so worker-originated emails actually reach Resend.
- 3c5a30f: Workspace switching now shows an inline loading state, ignores repeat clicks while a switch is in flight, and navigates faster.
- e58ad11: Harden the workspace-switch loading state so it can never get stuck and announces reliably to screen readers.
- b81e90a: Make workspace switching navigate optimistically so clicking elsewhere mid-switch no longer bounces you back to the old workspace.

## 1.3.7

### Patch Changes

- c9c86fd: Move the deploy pipeline's Docker layer caches from GitHub Actions cache to ACR registry caches (`:buildcache` tags) — GitHub's 10 GB cache pool cannot hold the full 13-image set (~13–15 GB), so warm builds were eviction-lottery; ACR has no such cap. Skip Vercel builds for the bot-managed `changeset-release/*` branch (it is force-pushed after every master merge and its preview is the already-deployed master plus version strings — ~900 wasted Enhanced-machine minutes/month). Add a weekly ACR cleanup workflow that deletes image tags older than 30 days while keeping everything referenced by active Container App revisions (the dev registry runs legacy apps on months-old tags), `latest`, and `buildcache` — the dev registry had accumulated ~3 TB of unreferenced images (~$270/month of storage overage).
- 2848f31: Purge "user story" terminology from the agent-framework, MCP server, and seeded-agent generation layer — they now describe and produce Features.
- 6fbd532: Improve the roadmap change-history window: ticket-ID open-in-new-tab, change-source labels, a page indicator, and date + person filters.
- 4063fed: Add a read-only AI Backlog change history with two tabs in the proposals drawer: "Session history" (AI Update runs with author, time, status, and proposed changes) and "Audit" (backlog item changes — created/updated/moved/deleted — attributed to AI vs. a teammate, with timestamps).
- 21f7094: Harden the AI Backlog change history: personal-project AI audit visibility, no stuck "Applying…" sessions, actor email fallback, plus dark-mode/a11y/responsive polish.
- 271cbf9: Relocate the AI Backlog change history: a searchable roadmap Audit window, and Session history (with the conversation) moved inside the AI Update window.
- 92a5992: AI chat: show a live spinner on the "Thinking" reasoning trace while the agent is still working.
- 7ea33b8: AI Update apply no longer fails the whole run when a story's linked PM ticket was deleted in the PM tool.
- c765272: AI chat: show a live "Thinking…" spinner while the agent is working, before the first reasoning/response token.
- dd04795: AI Update apply: a PM-sync content conflict no longer fails the whole proposal; the Fabric change applies and the drifted items route to the Review Center.
- 341c6c3: Fixed AI Update referencing work items that could not be found via search.
- ee98074: AI Update result card: link each applied ticket to its detail page, opening in a new tab.
- 7f893ab: AI Update Session-history detail: right-align the run time, and clearly mark a deleted ticket in the results.
- fdfd2f4: AI Update Session history: header button, live status, read-only conversation replay, and linked result cards.
- a04849c: AI Update Session history: link a session's tickets even when the create's audit row wasn't tagged with the proposal id.
- 1d01854: Remove the disabled "Read-only" composer from the AI Update Session-history detail view — it served no purpose (the view is already clearly read-only).
- 2af5f48: AI Updates: surface per-item Skipped and Failed outcomes in the accept result summary, with screen-reader announcements.
- 3325dec: Ground Atlas chat in cross-repository references and edge descriptions, with explicit reference citations.
- 63afd86: Atlas: stage structural graph edits with Save/Discard, draw connections by dragging with a type + description editor, and re-type existing connections.
- 26fb3e1: Atlas: self-healing repo credentials, monitored-branch editor, unified assistant, floating node details, loss-proof chat history.
- 4a4d4db: Atlas System map: sharpen cross-repo references so the microservices map is correct and meaningful — AI links now require a confidence signal (low-confidence dropped; vague "shared domain" kept only when high-confidence) and the prompt rejects superficial similarity, plus a deterministic DEPENDS_ON when one repo depends on another's published package.
- 3325dec: Atlas: persist System-map node layout and make connections editable, manual, and soft-deletable with history.
- 8b79b2b: Atlas: grouped + paginated chat & analysis history, non-interactive graph edges, and read-only category chips with hover explanations
- d814108: Atlas: add a multi-repository "System map" that shows connected repositories together with cross-repo relationships and answers Q&A across them.
- 63afd86: Atlas: add "Re-map relationships" to regenerate AI-derived connections on demand (solo graph + System map), with keep-my-edits and fresh modes.
- 684988e: Atlas: LLM-categorized graph, per-run analysis cost/token telemetry in History, editable node descriptions & categories that feed the AI, branch picker, non-blocking re-analysis, and a redesigned graph + overview.
- 08eb1d3: AI Update: cancel a backlog apply that's stuck "Applying…", plus an automatic watchdog that recovers proposals stuck mid-apply past 15 minutes.
- c94cc24: Daily Brief now collects releases and pull-request activity from GitLab and Azure DevOps repositories, with GitHub behavior unchanged.
- 650ea7d: Daily Brief: latest production release anchor now shows one per connected repo (multi-repo projects see every repo's current prod release).
- 8b9adb9: Daily Brief: show full GitHub release notes and surface the latest production release.
- 2848f31: Purge "User Story" terminology from document-generation prompts — generators now emit Feature (`F-XXX`) leaves with a `Description` section, and a migration rewrites already-seeded prompt rows.
- 9bea551: Duplicate scan completion now opens a summary dialog with a one-click "View Duplicates" filter instead of a transient toast.
- 596c836: Duplicate scan is now incremental (only new/changed items are re-embedded and re-verified) and the completion modal reports the flagged-item count.
- 31a8131: Speed up frontend builds on Vercel and in the prod deploy workflow:
- 7b88f80: Fix AI document edits corrupting tables and stripping in-cell bold by unifying the editor markdown serializer across all three editors
- 52dfcf0: Fix the AI Backlog Update panel (and other CopilotKit default-header surfaces) rendering a white header strip in dark mode.
- 4d4a198: Fix multi-tab refresh hijacking a tab into another tab's org/page state
- 1f79e20: Fix the cropped action bar and unreadable title/description in the prompt preview panel.
- d73a626: Daily Brief now surfaces published GitHub Releases in a new Deployments section
- 303df8c: AI Backlog history dialogs (roadmap "Change history" + AI Update "Session history"): uniform row heights, a wider window, and hover-to-reveal full text on truncated titles.
- 32e1ccc: Add a "New Project" welcome widget to the dashboard that surfaces your most recent pending project invitation with one-click open, persistent dismissal, and a link to view all invites.
- fe799fa: Notifications: clicking a notification now always opens the project workspace of the notification's own organization (Fizzy #1528).
- f7d264c: PM-sync: collapse content-drift notifications into one per project so a bulk external edit can't flood the notification bell
- 52b28d5: PM-sync: baseline content-drift detection from what the tool STORED, not what we pushed — stops re-rendering tools (Fizzy/Asana/Monday) from false-flagging every synced item as drift
- 632c00a: PM sync (GitLab): round-trip images & file attachments on import/pull and push, and stop failed-pull placeholders from clobbering the source.
- 42b40ad: PM sync: pull images & file attachments from ADO/Fizzy/GitLab into stories and fix the push round-trips (line breaks, attachments, image re-ingest)
- 5908ed6: Truncate over-long work-item titles to the PM tool's limit before pushing, fixing an opaque "Fizzy API error: 500" that permanently stranded features/bugs with long titles.
- 244201e: Review Center: explicit Unlink/Re-push/Dismiss recovery actions, a retry fix, cross-tab dedup, "Sync Drift" rename, tab tooltips, and bulk Failures-retry.
- eab4524: Repository settings: remove the internal "Code search not configured" warning from the code-search toggle
- 826a405: Remove the "Suggest with AI" button from the project terminal-status editor.
- 62355bf: Add two repo-integration credential-health alert rules (worker GitHub OAuth app credential rejection + >50% unhealthy ratio), querying the worker's Log Analytics console logs.
- 59a1534: Fix generated board reports rendering with a dark theme in Fabric light mode by enforcing a fixed, self-contained light theme.
- 0b2b32d: Verification emails can now be resent directly from the post-signup and invitation "check your email" screens, with a 60s cooldown armed from the start.
- 2848f31: Retire "User Story" as a Fabric work-item type — AI generation, proposals, roadmap, prompts, and PM-tool mappings now use only Feature and Bug.
- 97e14cc: Roadmap Change-history: mark deleted tickets and group bulk changes.
- 6af8f26: Fix roadmap search so multi-word queries match regardless of word order
- 226cf7f: Sync the SYSTEM prompt seed with the latest production prompt content (15 prompts) so a fresh database seed matches what production serves.
- 9ea4f28: Fix long selected values overflowing the select trigger and overlapping the field label and helper text (e.g. New Plan "Link to Feature").
- 68eaa07: Pending invitations now auto-resolve once the email is verified, every invite signup requires real verification, and guests get a Shared with me section.

## 1.3.6

### Patch Changes

- 6a114b8: AI Update features now appear on the Roadmap, and the pending-proposals inbox no longer mislabels AI Update runs as monitored-channel proposals
- 25421ef: Add a maintenance script that migrates stranded Feature-container rows into roadmap-visible feature cards
- b0ee6b9: Unify the conflict-modal timestamp word order across the Fabric and PM-tool columns.
- de32ed8: Fixed resolved PM sync conflicts leaving a stale conflict pill on roadmap tickets and a lagging Review Center count.
- 78aa32d: Consolidate work items into a single user_story table: drop the legacy epic/feature folder tables so the roadmap has one source of truth and items can never be split across invisible containers.
- 5c18c42: Error toasts now persist until dismissed instead of auto-closing after a few seconds
- 30c13c7: Surface the Fizzy ticket's last-changed date in the PM-sync conflict dialog.
- 24db74c: Fix PM-sync pull capturing Fizzy's internal id instead of the addressable card number, which made every later push 404 ("Resource not found").
- 11f5111: AI assistant: hide the redundant success operation-result card from the chat thread
- e60795f: PM sync failure panel: Retry now re-creates a deleted PM card, with clearer "card missing" copy and a disabled-with-reason "View in tool" link.
- 96336bd: PM sync: the failure panel now offers "Push & relink" for a tool-mismatch instead of a dead Retry.
- 8efa766: PM pull UX: show "• marked done" toast on checkmark-only sync; PM auto-push/auto-close settings toggles now flip instantly with rollback.
- 6999f94: PM sync (editor): collapse the cloud toggle + status badges into ONE chip with a dropdown of actions.
- 77372bc: PM sync (editor): fix the chip stuck on "Syncing…", drop the manual refresh button + spinner, collapse the "PM card missing" chip into "PM sync failed", and show the PM-tool link only when synced.
- 789b9f8: Bring the feature editor to PM-sync parity with the roadmap card via a shared `PmSyncControls` cluster.
- b1e9403: AI-Update pushes to a deleted PM card now propose a one-click unlink instead of failing silently, and Review Center rows link out to the PM tool.
- ddadc1f: The PM-sync failure panel now offers a one-click "Unlink & re-create" for a deleted PM card, and the confusing "Needs re-link" chip is removed.
- edb7879: Fix "View in PM tool" / the synced cloud icon opening a blank tab — open the linked ticket directly.
- 663a77d: Per-item "Pull from {tool}" now also runs the PM terminal-status reconcile for that story (checkmark + hide/unhide per Auto-close), across MCP and GitLab-REST sync paths. Pull no longer unlinks a story whose linked ticket is not found when the link has a known PM server (deletion stays owned by the scheduled poll's human-reviewed flag); legacy links with no recorded server still self-heal. Transient sync errors never unlink.
- 3c9faaa: Weave: cancelling a run during its final step now restores the plan instead of leaving it stuck in Running.
- e0819ec: Weave: add a "Cancel run" button to the execution monitor, and restore the plan to Approved instantly on cancel.
- dfc2a3d: Weave: cancelling a run reliably restores the plan, and a finished run no longer leaves the plan stuck "Running".
- c6e7718: Weave: cancelling a Background Agents run now stops it promptly, and plans can be deleted.
- d3d7dbd: Plan with Weave no longer fails silently — unreachable services surface clear errors, failed runs are marked Failed, and plans can be retried.

## 1.3.5

### Patch Changes

- e1272d4: Align the Review Center content-drift modal with the roadmap conflict modal, and show absolute timestamps.
- 059eb16: Monitored Slack/Teams channel proposals now flag genuine near-duplicates as "Possible duplicate" on approval while remaining create-only.
- 9a9b54f: Align the PM-sync conflict dialog columns by giving the PM TOOL side a source row so both columns share the same header height.
- 0b5d6f8: Add Confluence as a first-class project context source — pages can now be imported into project RAG, AI Backlog Update, and the feature-editor "Update with context" helper, the same way Notion works.
- adeb2fb: Fix "Add Confluence context": support Atlassian Rovo's MCP tools so the page picker lists spaces/pages instead of erroring with "Missing required tools".
- 6f6681e: AI assistant error toasts now stay on screen until dismissed instead of auto-vanishing after a few seconds
- 0679592: Give the duplicate-merge dialog far more room to read each ticket by compacting its header and surfacing metadata clearly
- e59fb61: Fix the duplicate-merge dialog's metadata tooltip (values were invisible in both themes) and add a hover explainer for the similarity/match-confidence score.
- 889e09f: Conflict comparison dialog now shows the Fabric author, the change source, and a per-column word count.
- 059eb16: Feature work items now sync to flat PM tools (Fizzy, GitLab, Linear, Jira, etc.) on AI Update apply — previously only bugs synced.
- b61fe87: Harden the invitation-only signup gate to also accept project invitations, so external project-only invitees can still sign up when global signup is disabled.
- ddd06f5: Keep the PM-tool dropdown in place when editing the Project Management Integration.
- 919f4f7: Clear a stale "PM sync failed" badge when a single-story push succeeds.
- 518cefe: Fix unreliable PM-tool sync: org-wide GitLab connection resolution, concurrent-sync de-duplication, external-link write retries, and a cross-tool "needs re-link" status.
- 059eb16: Feature proposal review: the "Type changed from AI suggestion" indicator now only appears when the chosen type actually differs from what the AI suggested.
- e35ab0d: Remove the redundant "Sync Failures" banner from the project Roadmap.
- 1ebfa93: Report generation now reports which data source failed and why, runs on healthy sources instead of failing instantly when one MCP server is down, and offers a Reconnect action.
- b2b820f: Review Center groups PM-sync work into Conflicts / Failures / Pull Drift tabs with accurate per-category counts.

## 1.3.4

### Patch Changes

- 7faee9c: Pull images from Azure DevOps tickets into Fabric on import/sync instead of showing broken image icons.
- 7faee9c: Atlas chat: a smarter assistant that cross-references the code and the business view instead of deflecting
- 7faee9c: Atlas: re-attach a previously-analysed map when a repo is removed and re-added, and move History beside Re-analyse
- 7faee9c: Atlas: keep a previously-analysed map viewable when repo credentials lapse, notify on expiry, and refine the Overview dashboard
- 7faee9c: Atlas: polish chat readability, conversation labels, graph controls, and add a "How Atlas works" popover
- 7faee9c: S3 storage provider now falls back to the AWS default credential chain when static S3 credentials (`S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY`) are not configured, enabling IRSA (IAM Roles for Service Accounts) authentication for in-cluster pods. Part of adding AWS EKS deployment support (Terraform infrastructure + Helm chart + GitLab CI/CD pipeline).
- 7faee9c: Fix backlogApplyChangesWorkflow replay nondeterminism by guarding the Step 6 operation-result activity behind a patched() marker.
- 7faee9c: Add an operator-run backfill that enrolls existing PM-linked story/epic/feature rows into FLAG_MISSING by stamping externalMcpServerId only on verified org/tenant matches.
- 7faee9c: Monitored Slack/Teams channel feature proposals now only create new work items — duplicate detection and "update existing ticket" suggestions are reserved for the AI Update flow.
- 7faee9c: Add a "Understanding" project tab that analyses a connected repository into an interactive, AI-described dependency graph with Technical and Business lenses and a graph-grounded AI chat (behind a default-off feature flag).
- 7faee9c: Atlas (Code Understanding): add a Cancel-analysis button, raise the analysis timeout to 5h, and shrink the repo clone so large monorepos fit constrained workers.
- 7faee9c: Run Code Understanding analysis on its own dedicated Temporal task queue + worker.
- 7faee9c: Duplicate-merge dialog: per-ticket metadata, attachment preservation on the kept item, and a "Declined duplicate" chip on the closed discarded item
- 7faee9c: Fix Fizzy PM-state detection (#1360): detect card closure via the `closed` boolean and the kanban column, and surface deleted-card FLAG_MISSING by unwrapping the MCP `{error}` shape that was being lost as "[object Object]".
- 7faee9c: Detect deleted non-ADO PM tickets structurally in the FLAG_MISSING poll instead of fabricating phantom work items.
- 7faee9c: Fix blank PM-tool conflict diff for non-creators and show why when a PM connection is missing or expired
- 7faee9c: PM sync conflict dialog: per-column "last changed" reference line, and AI-merge no longer 400s on a stale client.
- 7faee9c: PM sync AI merge now reconciles the title alongside the description, and its prompt is configurable via the Prompt Library.
- 7faee9c: Show the connected PM tool's name (e.g. "GitHub", "GitLab") in the roadmap and proposal "Also sync to {tool}" checkbox even when the current user's PM connection can't be resolved, instead of the generic "PM Tool".
- 7faee9c: Add a "Sync to PM tool" checkbox to the monitored-channel feature-proposal review (off by default), giving reviewers explicit control over whether an approved Slack/Teams proposal pushes to the connected PM tool — consistent with the AI Update flow.
- 7faee9c: Review Center conflict dialog now shows the Fabric "Updated {when}" timestamp instead of the "date unavailable" fallback.
- 7faee9c: Auto-dismiss stale FLAG_MISSING proposals when a PM ticket reappears, and make both Accept routes consume the pending row atomically so a reappeared ticket can't be wrongly unlinked.
- 7faee9c: Keep the diff mode toggle (inline / side-by-side / full preview) and accept/reject bar pinned to the top while reviewing long documents
- 7faee9c: Keep the conflict and duplicate modal action buttons visible without scrolling by pinning them in a sticky footer while only the content scrolls
- 7faee9c: Fix Temporal worker crash-loop on startup by adding `@repo/code-understanding` to the worker Dockerfile's dependency-install scope.
- 7faee9c: Upgrade vitest 3.2.4 → 4.x and align the test suite with its breaking changes.

## 1.3.3

### Patch Changes

- 7acc31a: Show the body of bugs pushed to Azure DevOps (write to Repro Steps, not just Description)
- 970861b: Push ADO bugs as the "Bug" work-item type, and surface the real PM-tool error on a failed create
- 293eed9: Let users close and reopen the AI Assistant chat panel in the Feature and Document editors
- efc708c: AI Assistant chat: action buttons under AI messages no longer overlap the message timestamp, and the timestamp hover tooltip now shows the reader's local time instead of UTC
- 47b3d38: Add a Copy Link button to the work item editor that copies a rich-text hyperlink to the clipboard in a single click
- d820691: Fix status chips (Needs More Info, Possible Duplicate, and others) that were unreadable in dark mode
- c7a7b34: Fix AI Backlog Update failing to create features and epics when "sync to PM tool" is enabled
- 555381b: Roadmap filter toolbar count now reads "N work items" instead of "N features", matching the type-agnostic roadmap labels.
- f6ac810: Roadmap now uses the type-agnostic term "work item" instead of "Feature" for counts, empty states, and actions, so projects containing Bugs read correctly.
- 0e419b4: Fix search provider usage counts not incrementing in Settings.
- b9f6bb3: Fix "View in Fizzy / View in PM tool" links on backlog story cards opening inside the linked PM tool's installed PWA (e.g., Fizzy.io desktop app) instead of a regular browser tab. Applied the same programmatic anchor click pattern used for the in-Fabric "Open in new tab" action: the click handler creates a transient `<a target="_blank" rel="noopener noreferrer">`, calls `.click()`, then removes it — Chrome treats this as user-initiated link navigation that is not captured into the destination PWA's standalone window. Covers the PmSyncCloudToggle brand icon, the "Open ticket" affordance inside its tooltip, and the kebab-menu "View in {pmToolName}" entry. Right-click and middle-click on the underlying `<a href>` are unchanged.
- 526cf9d: Fix Jira nested-fields / ADF handling across PM-sync read paths
- 6d4e6e4: Fix Jira (Rovo) pull no-op (false "Success") and save/auto-push "does not have required capabilities"
- 17314e3: Fix Jira (Rovo MCP) push failing with "createJiraIssue: cloudId / issueTypeName Required"
- 00b1328: Duplicate merge now surfaces and handles linked PM-tool tickets, so a sync connection is never silently lost when you merge two work items.
- 9181abb: Rename the PM terminal-status poll pipeline's internal ado* identifiers to pm* (durable names deferred)
- 4061c7f: PM sync: epic/feature now carry externalMcpServerId into the push-side mismatch guard, so cross-tool migrations hard-block instead of silently mis-syncing to a foreign PM tool.
- b5f03cd: Fix "View in Fizzy / Jira / Azure DevOps" links on backlog story cards opening inside the linked PM tool's installed PWA (e.g., Fizzy.io desktop app) instead of a regular browser tab. Chrome's cross-origin PWA capture intercepts declarative `<a target="_blank">` clicks, programmatic anchor clicks, and `window.open` calls when the destination origin has `capture_links` enabled in its installed PWA manifest. The only reliable source-side bypass is to open `about:blank` first — a same-origin `about:` window that no installed PWA can claim — and then assign `location.href` to navigate the new tab to the ticket URL. `w.opener = null` severs the backref so the opened tab cannot manipulate this one via `window.opener`, preserving the security guarantee normally provided by `rel="noopener"`. Covers the PmSyncCloudToggle brand icon, the "Open ticket" affordance inside its tooltip, and the kebab-menu "View in {pmToolName}" entry.
- 4061c7f: PM terminal-status: single-row Accept of EPIC/FEATURE HIDE, UNHIDE, and FLAG_MISSING proposals now applies instead of being dismissed.
- c1002c6: Detect deleted PM tickets and flag the orphaned story for unlink
- 55ac81d: PM terminal-status: unify "Closed/Close/Re-open" UI vocabulary to "Hidden/Hide/Unhide" and add a "Last synced" staleness indicator on the project's PM settings card.
- c4fffec: PM terminal-status: auto-unhide (or propose unhiding) a story when its PM ticket is reopened after being auto-hidden.
- 8ee1629: Soften the dark-mode Roadmap attention chips (Needs More Info, Possible Duplicate) to neutral muted-gray text instead of near-white
- c89e862: Detect deleted Azure DevOps tickets structurally via batch silent-drop (activates ADO FLAG_MISSING, was inert under the permission veto)
- c7da1d3: Fix cropped Restore/Compare action buttons on version-history cards in the Feature and Document editors

## 1.3.2

### Patch Changes

- 6d487bb: Fix the Add Context dialog cropping its content on the right at narrow viewports
- b2c0848: Widen the Add Context dialog so all seven source tabs fit on one line
- 1783f91: Reveal full text in a tooltip for truncated labels in the project setup Add Context step
- 2ff1d93: Keep system admins in their current workspace when using the Admin area
- a9c0816: Strip markdown title prefixes and duplicate body H1 from AI Update-created work items at write-time.
- 3bae80f: Run AI-created-story duplicate detection in a retried background Temporal workflow instead of inline
- cd34154: Fix background duplicate detection silently flagging nothing in the Temporal worker: verify candidate pairs with the COMPLEX model tier (reliable structured output in the worker) and fail loudly on a wholesale verifier outage so Temporal retries.
- 5345afc: Run semantic duplicate detection automatically on AI-created stories and add a "Possible duplicates" roadmap filter
- b6c1957: Fix long context names overflowing the Add Context list instead of truncating
- f5bc157: Highlight the selected diff review mode in the Inline / Side-by-side / Full preview toggle
- 2ab89de: Fix the diff review mode toggle so the selected mode is actually highlighted
- c56db17: Render diagrams, images, and rich content correctly in the document diff side-by-side / full-preview panes
- 4e766a4: Add Inline / Side-by-side / Full-preview review modes to the AI document-update diff in the Feature and Document editors
- eb34dda: Overhaul the roadmap duplicate-resolve dialog: two ticket columns each independently switch between Original and an AI-merged version, with the regenerate folded into the AI-merge button, a loading state, an info tooltip, a header "open in Fabric" link, and per-card merge actions.
- 55efd65: Duplicate-resolve dialog: move the "keep this" selector onto each ticket card so it sits with the card it controls (left card → left, right card → right), instead of a detached top toggle.
- d417c55: Harden the duplicate "true merge": Prompt Library resolution can never fail the combine — fall back to the in-code prompt bodies on any resolution error instead of surfacing a generic 500.
- 523d322: fix(weave-planners): add createRequire banner to tsup config so Pattern boots. The ESM bundle crash-looped on startup with `Dynamic require of "punycode" is not supported` — a transitive CJS dep (whatwg-url, via node-fetch → openai → @langchain/core) calls `require()` at runtime, which esbuild's ESM output can't satisfy. Injects `createRequire(import.meta.url)` as a banner (same fix already used in packages/cli and packages/mcp-server). This was the second boot crash in the Pattern container; the first (`iife` export) was fixed by the langchain 1.x bump in #1302.
- 064f5a9: fix(weave-planners): bump `@langchain/core` to `^1.1.24` and `@langchain/langgraph` to `^1.1.4` to match the rest of the agent fleet. The mismatched 0.3.x pin caused pnpm to install the modern 1.x runtime in the bundle while the dev/typecheck still resolved against 0.3 types, which manifested in production as `The requested module '@langchain/core/messages' does not provide an export named 'iife'` and crash-looped the Pattern Container App. Source code only uses stable primitives (`Annotation`, `END`, `START`, `StateGraph`, `BaseMessage`, `HumanMessage`) so no code changes are required.
- 6e62f80: Fizzy #1412 AC-2: operation-result chat messages now appear when you return to the tab — no reload needed
- e4392c6: Keep the sidebar alert/incident control in the current organization workspace instead of switching to Personal when clicked
- fee3073: Paginate the admin monitoring "Incident history" timeline and move it to the bottom of the dashboard
- 7d5f733: Move incident alerts off the notification bell into a complete monitoring-page history timeline
- b2c06d5: Operation-result chat card: outcome-tinted styling + terse success copy
- 64ec775: Roadmap items linked to a PM ticket now show a checkmark when the ticket reaches a configurable terminal status, with an optional per-project auto-close toggle and an AI-seeded, editable terminal-status list (ADO).
- 58f411a: PM terminal-status checkmark + auto-close now work for every connected PM tool (Fizzy/Jira/GitHub via MCP, GitLab via REST), not just Azure DevOps.
- deed701: Fixed a crash (infinite render loop) when opening the Edit Project flow for a project that has a connected backlog.
- c5730b3: Fixed the unified project creation wizard step counter intermittently showing only 2 steps ("Brief", "Review") instead of all 5 on the first page.
- 742002a: Revert the streaming duplicate-merge combine (broken on staging)
- 12de4b0: Surface roadmap duplicate-detection chips on the Kanban board, add backend test coverage, and de-duplicate the scan logic
- c7d1f30: Internationalize the roadmap duplicate-detection UI (en/de) and remove unused Kanban wiring
- a2cc93a: Rework the duplicate-merge dialog into two wide ticket columns with per-ticket Raw/AI toggle, diff, attachments, and focus
- c1a976e: Rework the duplicate-merge dialog into a read-only 3-column conflict-style view
- 82c0cce: Extend the roadmap duplicate "true merge" to also combine acceptance criteria
- cb36329: Redesign the duplicate-merge dialog to match the PM-sync conflict resolver (wide 3-column diff, dark-theme legible)
- a343a73: Speed up the duplicate "true merge" combine by generating the two fields in parallel
- 1cd6f40: Improve the roadmap duplicate-merge dialog: full content, diff preview, and persistent AI proposals
- e7e6a40: Speed up the duplicate "true merge" combine by trimming the per-side input cap
- 5125103: Add an AI-assisted "true merge" that combines the unique requirements of two duplicate features into one
- e545609: Add semantic duplicate detection to the roadmap with a Merge/Dismiss resolution path
- 563ddbc: Roadmap filters: every facet (Type, Priority, Stage, Sync, Source) is now the same compact dropdown, and selecting a value no longer shifts the row.
- 5d73f2a: Roadmap filters: surface the four flag filters as a single multiselect dropdown (consistent with the other facets) instead of a stack of toggles, move the recency windows (Any / 7d / 30d / 90d) beside the date ranges, keep recency labels on one line, and tighten responsiveness on both the filters panel and the duplicate-merge dialog.
- d8b22b3: Roadmap filters: add a "Needs more info" flag, move the recency (Recently approved / added / Date modified) controls under the Dates section, and align their label sizing with the other date filters.
- c3fd348: Fix Slack channels added via the "Add Context" dialog never being linked or monitored. The prior fix (#1312) shipped this wiring for the Teams selector but the matching change to `SlackChannelSelectorDialog` was lost before commit — only a cosmetic edit landed, so the changeset's Slack claim was untrue. As a result a Slack channel added through the dialog created a metadata-only `ProjectContext` row that sat in `PENDING` forever: no `ProjectLinkedSlackChannel` row, no monitor, no messages flowing into RAG (verified on staging — `slackChannelMonitor.linkChannel` was never called and `listLinkedChannels` returned `[]`).
- 6b03ada: Context items now show a source-specific icon everywhere they're listed. The Add Context dialog's Teams tab uses the real Microsoft Teams logo (was a generic chat bubble), and both the wizard's pending-context list and the in-project context list resolve each row's icon from its type/provider via a shared `getContextIcon` helper — so a Teams chat shows the Teams logo, Slack shows Slack, Notion shows Notion, Google Docs shows Drive, a PM-tool backlog shows its brand icon, and File/Link/Text keep their glyphs. Previously every integration row rendered the same speech-bubble icon, making it impossible to tell sources apart at a glance.
- d30df11: Wire metadata-only INTEGRATION contexts (Teams group chat, Teams channel, Slack channel) into their monitor workflows when added via the project wizard's Add Context dialog. PR #1298 marked these rows `COMPLETED` to clear the stuck "Pending" pill, but the row never reached `ProjectLinkedTeamsChat` / `ProjectLinkedTeamsChannel` / `ProjectLinkedSlackChannel`, so no monitor ever picked them up — chat messages were not flowing into the project's RAG store and AI generation never saw them. Now `createContextProcedure` calls the matching `linkXxxToProject` helper at create-time (and surfaces FAILED + extractionError on link errors), and `createIntegrationContexts` fires one `enable*Monitor` per family after the loop. Notion and Google Docs are unchanged (they already attach real fetched content and go through `contextEmbeddingWorkflow`). Confluence stays PENDING — no Confluence monitor exists yet; tracked as a separate follow-up.
- 2ca8f2e: Enable the Teams/Slack chat monitors from the Add Context dialog's chat/channel selectors. PR #1306 linked Teams chats server-side but only enabled the monitor in the project-activation path (`createIntegrationContexts`), which the dialog bypasses — it creates contexts through `TeamsChatSelectorDialog` / `SlackChannelSelectorDialog`. So a Teams chat added via the dialog was linked but never polled into RAG, and Slack was neither linked nor monitored. Both selectors now enable the matching monitor after adding rows: Teams group/channel monitors are enabled (rows already linked server-side); Slack channels are linked via `slackChannelMonitor.linkChannel` (resolves slackTeamId) then monitored. `slackChannelMonitor.linkChannel` also flips the matching PENDING Slack context row to COMPLETED so its status pill is truthful. Teams/Slack messages added through the dialog now flow into the project's RAG store.
- 5d2ede5: Fix two regressions in the unified project setup wizard's Add Context dialog:

## 1.3.1

### Patch Changes

- edd1e70: Stop the Teams/Slack channel-monitor feature-proposal flow from generating the unsupported Epic work-item type; it now proposes only Feature and Bug.
- f4602e1: Fix Slack Channel Monitor: "Save settings" no longer 500s on alternate clicks and "Monitor now" no longer 404s.
- 0630b65: PM integration now shows the GitLab name in project settings and the roadmap "Pull from GitLab" button (was generic/blank)
- f162e0d: GitLab REST conflict modal now shows live PM-side title + description (was empty)
- 44b56d2: Fix Atlassian Jira (Rovo MCP) being unusable as a project's Project Management Tool — picker now resolves the Jira project list
- 486121e: Revert "push ADO bugs as Bug work-item type" (#1287) — it broke ADO sync on real projects
- 91c8e86: Refine roadmap filters: count on its own line, no-jump facet pills, reliable cyclic sort, and Stage/Source as searchable multiselect dropdowns.
- 3eeed74: Move the roadmap filters inline on the canvas — a collapsible panel whose open/closed state is remembered per browser — and refine the feature-count display.
- fb483c3: Tier the roadmap filters — keep the primary facets (Type, Priority, Stage) always inline and move the rest under an inline "More filters" disclosure.

## 1.3.0

### Minor Changes

- 2a363b9: Switch the Google Docs project-context picker to the Google Picker SDK (adds the `drive.file` scope; needs new `GOOGLE_PICKER_*` env vars).
- 2a363b9: Add Google Docs as project context (flag: `feature-google-docs-context`) — pick docs from connected Drive and ingest them into the project's RAG store.

### Patch Changes

- ca759d7: Surface partial-batch failure counts in the AI Update chat result card so users see "30 of 32 added to roadmap — 2 failed" without leaving the sidebar.
- 7403b75: Add Azure DevOps as a code-repository option in project context settings and both setup wizards (shared PAT picker).
- ea87178: Fix middle-click on backlog story cards not opening a new tab on staging/production (switched `onAuxClick` → `onMouseDown`).
- 892f534: Fix "Open in new tab" on backlog story cards opening inside the installed PWA window instead of a regular browser tab.
- 1db88fd: Watchdog cron now also accepts Vercel-internal cron invocations (`vercel-cron` UA) so it fires even when `CRON_SECRET` is unset.
- 65fa7b3: Fix action dropdown menus being clipped at the viewport edge and under high browser zoom.
- 97d799c: `enqueuePmSync` now stamps rows FAILED with an actionable message when the user has no resolvable MCP config, and auto-recovers via the GitLab REST path.
- 8026dc5: Fix `appendConversationMessage` raw-SQL table name — `recordOperationResult` no longer returns 500 (Fizzy #1412 staging regression)
- d6dabe6: Fizzy `fetchPMItemsByIds` now resolves `account_slug` from the accounts/identity fallback when the project's stored context is missing it.
- 3957535: Loosen agentId status check in conversations.create to warn-only — fixes staging incident blocking all new conversations (Fizzy #1412 hotfix)
- 3118f75: Server-side agentId validation in `agents.conversations.create` (Fizzy #1412 round-2 follow-up)
- 3afe17b: Wire CopilotKit `confirm_changes` resolution in DocumentEditor into `agents.conversations.recordOperationResult` (Fizzy #1412 PR3 §7.4 Option A — phase 2)
- 0a21a55: Wire CopilotKit `confirm_changes` resolution in StoryWorkspace into `agents.conversations.recordOperationResult` (Fizzy #1412 PR3 §7.4 Option A follow-up)
- bc52d52: Migrate Tier 1 chat call sites + persisted rows to the canonical `fabric-workspace-assistant` agentId (keeps the `fabric-ai` seed alias).
- a187677: Add foundation for persistent operation-completion system messages in AI Assistant chat threads (Fizzy #1412 PR1, dark — no callers yet)
- a790e06: Wire Temporal-driven chat surfaces to PR1's operation-result foundation (Fizzy #1412 PR2)
- 6d67b5e: Wire BacklogChat into the operation-result foundation (Fizzy #1412 PR3)
- a0b63a9: Fix PM-sync: a Fizzy-pushed feature no longer shows "Unsynced" on the roadmap (and the next sync no longer creates a duplicate Fizzy card)
- 54a0f71: Fix PM-sync: surface create-orphan failures from approve/apply + retry flows + task sync (follow-up to roadmap-Unsynced fix)
- 2be98eb: Fix PM-sync: manual-push orphans no longer stay silently Unsynced (stamp FAILED before the throw in syncStoryToPM)
- 08b11b5: GitLab error UX hardening: Pull dialog + recheck capabilities + status cache + Test Sync audit log
- 8120fc7: Fix four GitLab integration UX bugs (stale "Connection Failed" banner, missing Disconnect confirm, no reauth callout, hydration mismatches).
- 0d4ba40: Fix the GitLab refresh path so a dead refresh token flips `needsReauth=true`, surfacing the "Reconnect required" callout proactively.
- 673eb85: Fix three GitLab PM container-picker defaulting bugs and harden the helper.
- 673eb85: Default the GitLab PM container picker to the codebase repository when the codebase is connected via GitLab.
- eedeb12: Auto-push on save now fires for GitLab REST projects (was a silent no-op)
- 7c9adb5: Add push-time conflict guard to GitLab REST sync (T2 parity — match ADO/Jira/Linear behavior)
- de84d68: Record PM-sync audit logs for GitLab REST sync (was invisible in Sync History while MCP tools like Fizzy logged normally)
- 9bcbadf: Hierarchy-sync now sends the required `fields: {summary, description}` payload for Atlassian Rovo `editJiraIssue` calls (closes #1270).
- b50506a: Relocate the active-incident signal to an inline dashboard-hero chip and a sidebar-footer marker, replacing the floating top-right chip.
- 136a0dc: Bring the project-invitation modal's inline signup/sign-in forms to full UX parity with the regular `SignupForm` / `LoginForm`.
- b4e52cf: Fix project-invitation modal copy where the project name, role, and email placeholders rendered as empty.
- 883ebae: PM-tool analyzer now detects Atlassian Rovo `editJiraIssue` (and any MCP update tool with a REQUIRED `fields` object) regardless of incidental top-level title/description param matches — closes #1266.
- a5c36ec: Fix stale Fizzy context lingering on a project after switching its PM tool to GitLab REST.
- a94431c: feat(pm-sync): ADO pull-side content drift detection + review (Chunk C)
- 542609f: Add the `projects.stories.sync.proposeAiMerge` oRPC procedure — a 2-way, description-only advisory AI merge for conflicting descriptions.
- 542609f: PM sync conflict v2: capture and propagate the PM ticket's last-changed author and date through the conflict-preview chain.
- 09fb23f: Normalize the PM side of the conflict-resolve diff to markdown so it shows real content changes instead of HTML-vs-markdown syntax noise
- 542609f: Update the PM-sync conflict-path E2E to the unified ConflictResolveDialog and add an AI-merge happy-path test.
- a6a4a40: Fix PM-sync AI-merge silently truncating long conflict descriptions; surface sync-failure detail in Sync History; fix dark-theme diff contrast.
- 29c3323: Record inbound PM-tool imports as "pull" rows in Sync History (previously unlogged for every tool — only the back-link push showed)
- 542609f: PM-sync: generalize `resolveConflict` over entity type (+ `overrideDescription`)
- 542609f: Rewire Review Center conflict rows to the unified conflict-resolve modal, making Epic and Feature conflicts resolvable.
- 542609f: PM sync: route StoryCard push-time conflicts through the unified resolve modal
- b6a84b3: Watchdog cron flips PM-sync rows stuck in PENDING > 10 minutes into FAILED so they surface in the Review Center for retry.
- c010711: `PmSyncCloudToggle` now surfaces the FAILED sync state on the cloud icon (red ring, "Failed" pill, and error tooltip).
- 542609f: Rewrite `ConflictResolveDialog` as the single canonical resolve modal with a diff-rich layout and an advisory AI-merge view.
- dfbca08: Channel-monitor approve now defaults to PM sync when the project has a PM tool configured.
- 6e3e4ab: Approved AI Update / channel-monitor proposals + agent-created stories now reliably push to the configured PM tool and stay in sync on later edits.
- 0d030af: Render Code Repository provider icons in brand colors (GitHub octocat, GitLab orange, Azure DevOps blue) instead of muted gray.
- a5958c0: Redesign the Roadmap filters into a single consolidated, responsive panel with grouped facets and an accurate result count.
- 7c7efc6: Extend title-collision dedup guard to fabric_create_story agent tool; relocate guard to @repo/database
- 2bd333c: Block duplicate-by-title CREATE in Teams/Slack proposal approval
- b53a74e: Preserve failed AI Update proposals in the queue with retry, dismiss, and a roadmap banner so silent sync failures stop losing tickets.
- 6423c63: Unify the "New Project" and "Existing Project" onboarding into a single project setup wizard.
- c66f556: Refine the unified setup wizard's Brief step: provider-card Code Repository layout, plain (non-accordion) sections, Website URLs removed.
- 9db69e5: Watchdog cron now retries stuck PM-sync workflows for up to 60 min before stamping FAILED, recovering when the Temporal worker returns.
- 8fd585a: Fix Weave background agents running indefinitely after task completion.
- 0091da1: Label the new weave audit-log actions so the UI stops saying "Unknown action".
- d62a349: Fix misleading `outcome: "failure"` on the no-op cleanup audit row.
- a03eea2: Wrap weave teardown activities in `workflow.patched()` to preserve replay determinism

## 1.2.0

### Minor Changes

- 207022b: Hybrid Atlassian Cloud OAuth 3LO for real Jira screenshot attachments.

### Patch Changes

- 446b4e8: Atlassian Cloud attachments — wire OAuth env vars into deploys + add onboarding banner.
- afdc690: Route Jira attachment uploads to each issue's own Atlassian site.
- 6ef91d4: Right-click / middle-click any backlog work item to open it in a new tab (keyboard-accessible via Shift+F10, telemetry-tagged).
- 79d86bf: Eliminate duplicate brand-name accessible labels by switching branded inline SVG icons to decorative (`aria-hidden`).
- 3b2e13e: Truncate each CHANGELOG entry to its headline via a custom changesets formatter.
- 1b7f8a8: Auto-attach Slack and Teams chat-thread images to AI-generated backlog items at approval time, with a warning fallback when downloads fail.
- 48c84b5: Bring the unified "Add Context" section to the Existing Project creation wizard (File / Link / URL / Text / Teams / Slack / Notion with live Ready/Indexed status).
- 5945729: AI-generated Excalidraw diagrams auto-land in the editor — agent emits inline `<excalidraw-embed>` from `create_view`, or chat surfaces show an "Insert into Doc" button.
- e7da027: Cap backlog-snapshot descriptions so the Temporal activity input stays under 2 MiB.
- 0076a34: Demote forced `tool_choice` to "auto" in direct chat when Anthropic thinking is enabled.
- 351528a: Detect Claude by model name (not LangChain wrapper class) when demoting `tool_choice` force.
- c5c04fb: Drop the eager `tool_choice` force entirely — universal across all reasoning-model providers.
- f6d5dcc: Stamp org id on Excalidraw embeds so saved diagrams load on reload instead of 404ing.
- c36e84b: Resolve the active org in the Excalidraw embed so saved diagrams render (no more 404 on reload).
- 8e82584: Preserve `<excalidraw-embed>` through the Markdown save path so diagrams no longer vanish on save.
- 321bf9f: Show the diagram "Insert into…" button only in the AI Assistant (hidden in Nexus / Loom).
- 61cef03: Unblock the staging Excalidraw agent (thinking + `tool_choice`) and return a structured 403 on `createFromChat`.
- 76d16c1: GitLab audit batch 1 — five focused fixes (test infra, indexing, REST sync, MCP refresh, error classification).
- 4e76341: GitLab audit batch 2 — OAuth / token-refresh hardening (3 coordinated fixes including advisory-lock follow-up).
- fdbab07: Surface silent decrypt failures in GitLab and workflow integration paths so missing credentials no longer fail quietly.
- c120429: GitLab PM picker — surface a connect-for-org CTA when GitLab is in personal scope.
- e085399: Surface GitLab in the project-creation picker via REST whenever a GitLab `WorkflowIntegration` exists, even if the `MCPServer` catalog row is missing.
- 63fef13: Honor the `key:gitlab-official` sentinel in single-story push, the "Test Sync" settings button, and background temporal pulls.
- 20332da: Honor the `key:gitlab-official` sentinel in PM auto-wire on OAuth callback, the capabilities resolver, and PM target resolution.
- fd7e9dd: GitLab PM tool UI parity sweep — shared REST client, health-check, and feature alignment with other PM tools (closes Fizzy #1414).
- 8f0c3f6: Upload Jira screenshots on the worker / auto-push path and surface attachment failures to the user.
- ffda200: Render Jira and Fizzy screenshots inline on auto-pushed tickets.
- 0b20ca6: Atlassian OAuth auto-chain — one click connects both Rovo and Cloud.
- 5608c64: Reset MCPConfig `status` to `HEALTHY` when storing fresh OAuth tokens (no more lingering `UNAVAILABLE`).
- 685d275: Serialize OAuth refresh and retry on `invalid_grant` to handle single-use refresh tokens safely.
- 2e60b97: Convert the full body to HTML on ADO push (not just tables) — follow-up to #1155 / #1158.
- 239f970: Recognise Atlassian Rovo MCP's camelCase tool names + fields-object update shape.
- 70b4f46: Use Fizzy's `attachable_sgid` for ActionText attachments and remove the probe — fixes broken-icon glyphs on Fizzy cards.
- 59c1063: Inline Fizzy images as base64 + replace in-cell `<br>` with `/` on Jira (follow-up to #1155 / #1158 / #1160 / #1162).
- 9a5b9a2: Switch Fizzy push to native Rails ActionText `direct_uploads` for images instead of base64.
- b59e108: Keep the Sync History tab and Review Center current without a page reload.
- 9c237a3: Upload images as Jira attachments and rewrite description URLs to the attachment links.
- c5b9cba: Inline images as base64 data URLs on Jira push (revert silent attachment upload).
- 3c70674: Unify description format across PM tools (Markdown for GitHub / GitLab / Linear / ClickUp / Trello).
- 6e51fb3: Durable PmSyncLog audit log + unified Review Center (Chunk A) — `PmSyncLog` schema with XOR tenant scoping, `recordPmSyncLog` write helper wired into the five PM-sync outcome boundaries, oRPC procedures + paginated `listPmSyncLog`, opt-in TTL retention cleanup, read-only Sync History tab in Project Settings, inbox-style Review Center on the roadmap toolbar, RTL hardening, and two Review Center defect fixes (per-row PM-tool label + in-page Settings deep link).
- da80e3b: PM-sync — actionable error + one-click board re-select for stale-site failures.
- 3fbc1a7: Detect product-infix PM-tool names (Atlassian Rovo) in capability detection.
- 519a9a4: Roadmap filters — audit pass for Fizzy #1411 (accuracy fixes + surface logically empty combinations).
- 475d544: Per-project sequential ticket IDs via an atomic counter + `(projectId, identifier)` unique constraint — eliminates the duplicate-row race; legacy prefixed IDs still searchable; PM-sync titles no longer carry the Fabric prefix on new pushes.
- c7096f2: Teams attachments — retry on 404 + root-URL fallback for reply hostedContent downloads.
- 7fa7630: Teams attachments — use verbatim hostedContent `srcUrl` for reply attachments.
- 290cd76: Unified context uploader in project creation — `ContextUploaderDialog` mounts inside `BasicInfoStep` with File / Link / Text / Teams / Slack / Notion against the auto-saved DRAFT, plus a `draftProjectCleanupWorkflow` that cancels in-flight crawls on abandonment.
- 6380e87: Polish for the unified context uploader wizard — fix status polling staleness on TEXT / INTEGRATION and a11y contrast on the success token.

## 1.1.0

### Minor Changes

- 7998d05: Track the deployable app via a private `fabric-app` package and adopt changesets-driven releases with auto-tagged prod deploys.
- 8b797e3: Fix CopilotKit 1.52 reload hydration race so the AI chat sidebar repaints prior messages + image previews; adds a "View version" link next to accepted diffs in the History drawer.
- 30a2435: Fix AI Assistant sidebar hydration flake on reload by rendering historical messages outside CopilotKit's lifecycle via a new `<CustomMessages>` component reading from a hydrated-blob provider.
- cccd1eb: Close two AI Assistant gaps from PR #1133 staging — persistence walker now merges tool-call sibling messages so diff outcome chips render in prod, and cross-tab sync gains a localStorage fallback for privacy-mode / Safari ITP contexts.
- 9ee6836: AI Assistant session UX: visibility lock chip updates immediately on first message, rejected diffs get a "View version" link, and outcome chips now appear in the live chat (not just the History drawer).
- a174010: Per-message timestamps on every chat bubble (live + drawer) and a Fork-from-here action that copies messages [0..N] into a new conversation with attachments / toolCalls preserved.

### Patch Changes

- f465454: Fix AI Update creating duplicate work-item rows — server-side pre-create dedup guard on normalized titles blocks LLM CREATE/UPDATE confusion, legacy `[BUG]`-prefix collisions, and intra-batch repeats.
- 57932b7: Add inline Feature/Bug type selector to the AI Update approval flow so PMs can correct kind before approval (bypasses F-171 classifier and flows to PM-tool sync); selection persists per-row in localStorage.
- 57932b7: Retire `type: "story"` from AI Update proposals (DSU 2026-05-23 decision) — analyzer prompt now forbids Story, removing a primary source of duplicate ticket pairs.
- dfbd469: Make `AttachmentsField` dropzone keyboard-accessible (WCAG 2.1 AA) with `role="button"`, focus ring, and Enter/Space file-picker activation.
- dfbd469: Localise `AttachmentsField` via `next-intl` — move five hard-coded English strings into the `projects.stories.create.attachments` namespace (en/de).
- c343c5e: Recognize `confirm_changes` (the LangGraph agent's real diff tool name) and walk AGUI-format messages so Accepted/Rejected chips + View version button light up after a real accept on staging.
- 802b2d8: Expand `isVisionUnsupportedError` regex to catch OpenAI/Azure "unsupported image" phrasing — vision-incompatible tenants now fail fast with the actionable user message instead of retrying through MAX_RETRIES.
- 541e074: Fix file-picker no-op on attach buttons app-wide: replace `className="hidden"` with `sr-only` on every programmatically-clicked `<input type="file">` (Chromium 124+ blocks pickers on `display:none` inputs).
- 3430bd5: Fix Fizzy push so Tiptap-authored tables render as real tables instead of escaped `<table>` text by pre-extracting and converting each table to Lexxy's shape before the HTML-escape pass.
- fdf2ab0: Follow-ups from PR #1154 — Fork no longer crashes the editor (dropped the mid-render `setCopilotMessages` push), and the Pending diff chip now renders on reload by exposing the previously-filtered no-outcome state.
- 0ed3c00: Fix GitLab PM sync for projects migrated from MCP to REST — the REST fallback now engages on stale `projectManagementMcpConfigId` so Roadmap Pull and Test Sync work for users with an OAuth connection.
- 0d475f1: Fix the AI Assistant sidebar staying empty on ~1 in 5 reloads — clear the hydrator's dedupe set when `useAgent` swaps from provisional to real agent so writes re-fire.
- 9eb0455: Re-arm AI Assistant hydration when CopilotKit's `connectAgent` wipes our writes — the hydrator watches the live-message high-water mark and re-fires on a detected post-write wipe.
- 3c3e9fd: Fix Accepted/Rejected chip + View version never rendering on real diffs — switch the matcher from `useCopilotChat().visibleMessages` (empty on staging) to the internal store the persistence walker uses.
- ee5cd49: DB-driven content versioning for the MCP registry Redis cache — a Postgres trigger bumps a counter embedded in the cache key on every `mcp_server` write, so any write (Prisma, migration, hand-edit) naturally invalidates the cache.
- 31fc365: Preserve `<br>` and `<ul>` / `<li>` inside table cells on GFM cell conversion (Jira/GitHub/GitLab/Linear), and route ADO push through a clean-HTML transform so `System.Description` renders tables as real tables instead of literal markdown.
- 7be0473: Preserve tables and images when pushing Fabric features to PM tools — Tiptap tables convert to GFM (or Lexxy for Fizzy) and `story-media/...` images resolve to 7-day signed S3 URLs across all three push paths. Closes 2026-05-21 known limitation.
- 8ccf646: Fix PRIVATE conversation visibility not honored on first send — chip toggle now propagates to parent state via a new `onVisibilityChange` callback, so the lazy-create call receives the user's choice.
- f2a3a74: Finish the toolCalls-persistence fix from #1138 — server merges toolCalls on duplicate id when the existing row has none, and the client walker dispatches a patch persist call when the tool-call sibling arrives a tick after its parent text.
- 9ee6836: Fix the AI Assistant sidebar staying empty after every reload — replace HTTP self-fetch in SSR loaders (`ECONNREFUSED` on Vercel + Node prod) with an in-process DB call across all four loaders.
- dfbd469: Attach images in the Create Story Dialog (Kanban + Roadmap variants) — `<AttachmentsField>` uploads files after story creation and appends keys as a `## Attachments` markdown block. Closes Fizzy #1389 Phase 1.
- 96f06a7: AI Feature Assistant reads story-attached images multimodally — resolves `story-media/...` keys server-side, base64-encodes, and appends to `ragContexts` so they attach as `image_url` parts on the last `HumanMessage`. Closes Fizzy #1389 Phase 2.
- 120d043: Fix story-media images not rendering when inserted as bare markdown `![alt](story-media/...)` — extract regex into `extractStoryS3KeyFromImgSrc` that recognises bare, root-relative, and full signed-URL shapes.
- d2be4e8: Fix AI Feature Assistant multimodal pipeline silently broken since Phase 2 — move resolver from `@repo/api` (whose deep imports broke the agent's tsup build) into a new oRPC procedure `projects.stories.resolveMediaForAgent` called from `StoryWorkspace`.
- defac32: Tighten `isVisionUnsupportedError` regex to avoid false positives on generic upload-validation strings — anchor "image is valid" patterns on "make sure your image is" so own oRPC validation messages don't short-circuit the retry loop.

## 1.0.0

### Major Changes

- First release.
