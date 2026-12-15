# Concepts

Shared domain vocabulary for this project — entities, named processes, and status concepts with project-specific meaning. Seeded with core domain vocabulary, then accretes as ce-compound and ce-compound-refresh process learnings; direct edits are fine. Glossary only, not a spec or catch-all.

## Codebase knowledge

### KBase
A project's attached codebase treated as a knowledge source the AI Assistant can query — the user-facing name for "the code the assistant can read." A project has a KBase when a Repository Integration is connected, code search is enabled, and the Code Index is built; absent any of those, the assistant has no KBase to draw on.

### Repository Integration
A project's connection to a git repository (GitHub, GitLab, or Azure DevOps). Distinct from a one-off clone: it persists credentials and a health status, and is the thing the assistant, code indexing, and local-dev tooling all resolve a project's code through.

Carries a credential health status: active, credentials-expired (the token lapsed and auto-refresh failed — re-authentication required), errored, or disconnected (detached, its stored credentials wiped). A disconnected integration is functionally absent even though its row persists.

### Code Index
The built, searchable index of a connected repository's code that powers the assistant's code search. Separate from the Repository Integration: a repo can be connected while its index is missing, still building, stale, ready, or failed. "Ready" (or stale-but-usable) is the only state in which code search returns results.

### Codebase availability
The discriminated state describing whether — and if not, why not — the assistant can answer code questions for a project. Resolved from the Repository Integration status, the code-search toggle, and the Code Index status together, rather than a single attached/not-attached flag. Distinguishes not-connected, code-search-disabled, credentials-expired, not-yet-indexed, indexing-failed, and available, so the assistant reports the actual reason and the concrete next step instead of a blanket "no repository attached."

## AI surfaces

### Advisor
The workspace assistant's page, and the name the assistant gives itself. Distinct from the assistant embedded in a document. Carries its own history, agent picker, tool and MCP-server toggles, and frames.

Two interface modes, a per-user preference: **Simple** runs every new chat on the Orchestrator and hides how the work is routed; **Advanced** exposes the engine tabs — **Direct**, **Orchestrator** and **Research**. The engines are distinct implementations rather than one shared surface. Direct and Orchestrator both accept document attachments (Excel, PDF, DOCX, and the rest of the shared chat allowlist) alongside images — Direct through its single attachment queue, Orchestrator through two queues (images feed the multimodal-vision path; documents feed RAG plus inline extracted text). A mode does not tell you the engine — Simple and Advanced can both be running the Orchestrator — so always name the engine when reasoning about behavior.

"Loom" (and "Nexus", merged into this page by #2040) is a retired name. It survives only as structure — surface literals such as `loom-orchestrator`, Temporal patch ids — and as the name of Weave's routing agent, which is a different thing. One piece of copy keeps it on purpose: the orchestrator's featured card on the AI Agents page is "Fabric Loom" at Product's request, although the page it opens is Advisor. All other copy and prompts say Advisor.

### Attached file
A file the user supplied in the current turn, as opposed to a chunk the knowledge base returned.

Advisor's Direct and Orchestrator engines and the legacy Nexus page all deliver an attached file's full text **inline** — injected into the prompt, so the model has already read every word and must not be told to "open" or "see" it. Nexus and Loom Direct used to upload and extract the same file and then discard the extracted text, leaving its content to reach the model only if similarity retrieval happened to surface a chunk of it. That is no longer true, and reasoning from it now produces wrong scope in the opposite direction.

Inline is **additive to retrieval, never a replacement**. Both run: inline gives completeness on a file small enough to deliver whole, retrieval gives relevance on one that is not — and a file cut by the character budget is exactly the case where retrieval earns its keep. A surface that dropped retrieval on the grounds that it "has the text now" would lose the tail of every large document.

The text is bounded by the Character budget before it reaches the prompt, and travels wrapped in an Attachment envelope.

### Dedicated attachment
A file attached to a work item, stored as its own record rather than inside the item's description. Not an Attached file: that one belongs to a chat turn, this one belongs to the ticket and outlives every conversation about it.

Each carries a **designation** — `LOCKED` ("Asset (protected)") or `UNLOCKED` ("Context only"). The word does two unrelated jobs, and conflating them is the usual source of wrong scope: it decides whether the file can be deleted, *and* it decides whether the AI may read it. So a file cannot currently be both protected from removal and readable by the model, and flipping one intent silently flips the other.

The two upload paths default differently, and the split is deliberate. The create-story dialog opens at Context only — material attached while writing a ticket is mostly reference. The story-detail panel defaults to Asset and offers Context only as a per-upload opt-in, because by the time a ticket exists the panel is also where finished artifacts land, and Asset is the designation that protects them from deletion.

Context only is a permission, not a promise: it means *the model may read this*, not *the model did*. Only text-bearing formats are extracted and delivered — TXT, MD, CSV, DOCX, PDF. A context-only image or video is still never read, which is why the attachment panel labels those rows explicitly rather than leaving the user to assume.

### Attachment envelope
The delimited wrapper around one attached file's text as it reaches the model — a tag pair enclosing the filename and the extracted content.

It exists to make the boundary between the prompt's own structure and a file's content unforgeable. A file's text is untrusted: without a delimiter the model cannot tell a heading the prompt wrote from an identical heading a document contained, and a document that reproduces the surrounding scaffolding can invent a whole attachment section the model is instructed to trust. Occurrences of the delimiter inside the content are therefore mangled rather than deleted — deleting the inner tag of a nested forgery reassembles a live one.

Exactly one builder constructs it, for every surface and for the server-side producer alike. That is a security property, not tidiness: duplication is acceptable for state and rendering, but a guard applied to one copy and not another is a silent hole, and the copy that gets missed is the one nobody remembers exists.

### Character budget
The ceiling on how much of a file's text is handed to the model in one turn, applied on the chat path and deliberately nowhere else.

Knowledge-base ingestion of the same file stays unbounded on purpose, and the asymmetry is the point: chat text goes into a prompt, where overflow is the failure; ingestion text goes to chunking and embedding, where truncation is the failure — a document cut mid-ingest embeds its own truncation marker into the vector store as though it were content. So the bound belongs with the caller that builds a prompt, never inside the shared readers those two paths have in common.

When it truncates, both the model's copy and the user's view have to say so. The copy carries a marker naming what was omitted, or the model reports an omitted line as absent from the document rather than as unread.

## Uploads

### Upload surface
One place a file enters the product, taken as a whole: the picker a person uses, the procedures behind it, and the vocabulary of formats it accepts. The product has several, and they are deliberately not interchangeable — each admits a different set of formats for its own reasons, and each owns its own gate.

Surfaces are the unit that questions about file support have to be scoped to. "Is this format supported?" has no product-wide answer, only a per-surface one, and a finding that omits the surface reads as an all-clear it did not establish. A format working on one surface says nothing about the next.

### Format vocabulary
A single upload surface's authoritative list of the formats it accepts, together with everything derived from it — what its picker advertises, what its gate admits, and the format names its error messages quote.

The derivation is the point, not the list. A surface that restates its formats anywhere — a second array, a hand-written accept string, a hardcoded message — has two lists that agree until someone edits one, and the failure is silent in both directions: a picker offering a format its gate refuses, or a gate admitting one the picker never showed. Vocabularies are per [[Upload surface]] by design, but they compose from one shared resolver rather than each implementing their own.

Where surfaces overlap they share a core and name their own additions, rather than merging into one list — merging would hand every surface the formats only one of them wanted. The drift a core prevents is the kind no per-surface check can see: two vocabularies each internally consistent and collectively disagreeing, so a format is uploadable in one place and refused in another although one reader serves both.

A vocabulary answers *which* formats, never *how a file is identified as one of them* — that is [[Declared type]] versus resolved type, and conflating the two is what makes a format look unsupported when it is merely unrecognised.

### Declared type
The media type a client claims a file has, as opposed to the one the product resolves for it. A claim, not a fact: browsers fill it from the operating system's own registration, so a file whose extension the OS does not know arrives with the claim empty, and a caller reaching a procedure directly can claim anything.

Resolution prefers a declared type the surface's [[Format vocabulary]] recognises, and otherwise falls back to the filename extension — also caller-controlled, but the two disagreeing is what makes an unregistered extension recoverable. It fails closed: neither recognised means refused, except where the extension is a [[Forced type]].

Resolving is not gating. A surface's resolver may be required to return the caller's own value when nothing resolves — where the product normalizes without refusing — so a caller that tests the resolved value for emptiness has no gate at all. Refusal is a separate lookup of the resolved type in the vocabulary.

### Forced type
An extension whose canonical media type is resolved ahead of whatever the client declared, because the declaration is wrong or absent often enough that believing it routes the file to the wrong reader.

Forcing does three jobs at once, which is why it is one mechanism and not three: it rescues a file the operating system gave no type, it collapses alias spellings onto the one media type the readers match on, and it overrides a declaration that would route the file wrongly. It is derived from the [[Format vocabulary]] rather than listed separately — a format added to a vocabulary without reaching its forced list is advertised and then refused for exactly the untyped and alias-typed uploads forcing exists to rescue. Forcing an extension whose family overlaps another format's is what keeps the narrower one from being captured by the wider.

### Document folder
A OneDrive, SharePoint, Google Drive or Dropbox folder connected to a project, whose files Fabric imports as ordinary project context and keeps in step with the drive. The drive is the authority: a new file is imported, a renamed or moved one keeps its context, an edited one is imported again, and one that leaves the folder is removed from context. Each file is typed by the project context [[Format vocabulary]], so a format a project upload refuses is skipped here too.

A folder may carry a description, which reaches the model as the source guidance of every file imported from it that has no guidance of its own. The description lives only on the folder and is read at retrieval time, never copied onto the files or embedded, so an edit applies to the next retrieval and a disconnect ends it. Disconnecting keeps the imported files as ordinary context.

Distinct from a transcript folder, the older OneDrive connection that reads only a folder's top level, imports meeting transcripts and never removes anything. The two kinds keep separate records and separate syncs, and a folder can be neither connected as both nor overlap a folder of the other kind in the same drive.

## Monitored conversations

### Linked conversation
A chat or channel from an external messaging system attached to a project as context. The attachment is a **pointer, not a copy**: it records which conversation to watch and how far it has been read, and nothing about the messages themselves.

This is the distinction that misleads people most often, because a linked conversation appears in the project's context list beside items that do hold their content. Reading one means going out to the source system or to what a [[Conversation bundle]] captured — never to the pointer itself. Only shared channels are eligible to be captured; a one-to-one or group chat can be linked and watched, but its messages are never stored, so it reports where its content lives rather than pretending to hold it.

### Conversation bundle
One analyzed batch of messages from a linked conversation, stored as its own record beneath that conversation's pointer. A conversation accumulates bundles over time; each is written once and never rewritten, so together they partition the conversation rather than overlapping it.

Two rules make bundles behave under concurrency and failure. Identity is claimed per message before a bundle is written, in the same transaction, so two workers reading the same conversation at once end up with disjoint message sets and a retry re-wins exactly what it lost — a bundle can never be silently duplicated or dropped. And a bundle is embedded under a *lease* held while the work is in flight, which is deliberately not the same record as the mark saying embedding finished: a worker that dies mid-embed leaves the lease to expire and the row reclaimable, where writing the completion mark up front would have hidden it from recovery forever.

## Living documents

### Auto-Refresh
A project document's enrollment in a scheduled AI update cycle. Opt-in per document (never on by default), with a cadence set per document — never inherited from the project. An enrolled document is picked up by an hourly sweep once its cadence has elapsed; the sweep stands down rather than acting when the document is locked, was edited within the hour, or the person who enabled it has lost access to the project.

### Refresh Proposal
The candidate update an Auto-Refresh cycle produced, stored against the document rather than written into it. This is the default outcome: the AI proposes and a human accepts or rejects. Applying a proposal re-checks the document version it was generated from, so a proposal overtaken by a human edit is refused rather than applied blind.

Direct writing exists as a separate per-document opt-in (auto-apply, off by default). A cycle that produced a proposal is *complete* — the cadence clock advances — so an unaccepted proposal does not cause the document to be regenerated on a loop.

### Refresh Agent
The non-human author identity that AI-written document versions are attributed to. Deliberately distinct and recognizable, not a generic system label: version history must never let an AI rewrite be mistaken for a person's edit, or a person's edit be mistaken for the agent's.

It is one of several such identities rather than the only one — any automated writer that touches document content needs its own. An automated identity the authorship resolver does not recognise is rendered as an unknown user, which the product reads as a deleted account, so an unregistered writer does not merely go unnamed: version history actively reports it as a person who is gone.

### Imported document
A project document whose body is material a person supplied — pasted or uploaded — rather than text the AI produced. Not a lesser document afterwards: it is versioned, editable, and eligible for every later AI action, including enrolment in Auto-Refresh.

It keeps a link back to the source it came from, and that link has a visible consequence: a source that became a document is no longer listed as loose project context, because it is not a separate thing to reason about any more. Regeneration is where the distinction bites — rewriting one discards the words the person supplied, so it is confirmed differently from regenerating something the AI wrote in the first place.

### Active document
The one document of a given type that the project treats as current. Only an active document is embedded for retrieval, so activeness is what decides whether a document can influence future generation rather than merely sit in a list.

At most one per type is the invariant the whole idea rests on: two active documents of one type put contradicting sources in front of every later run, and neither is marked as the loser. Creating a document of a type that already has an active one therefore produces an inactive one, and promoting it is a separate, deliberate act.

### Source usage
How supplied material is meant to be used at the moment a document is created: as background the AI writes *from*, or as the document body itself, published unchanged.

The two differ in what survives. Used as background, the material is kept as project context and stays available to later generations, and the AI is free to ignore its wording entirely. Used as the body, the words are the document, nothing is generated, and the material is not added to the retrieval corpus a second time — the document already is it.

## Document generation

### Generation attempt
One request to produce a document, identified by the moment it was requested rather than by the document's status. The identity is minted before the work starts and threaded through every write the run makes, so any write can ask *is this row still mine* — a question a status cannot answer, because every attempt on a document passes through the same statuses.

An attempt that finds the document already claimed by a later one is superseded and stops rather than competing for the row. Guards keyed to the attempt are what let a document be regenerated from a finished state at all: a guard keyed to status would have to admit the finished state, and then could no longer tell a legitimate new attempt from a stale one.

### Queued
A generation that has been requested and is deliberately waiting for the project's context work to finish before it starts.

Not a failure and not a state a person needs to act on: it advances on its own and offers nothing to retry. The product's wording is careful about this because someone who reads it as *stuck* will retry, and the retry starts a second attempt that supersedes the healthy first one.

### Generation dependency
A kind of project context work that a generation waits for before it may start — indexing a codebase, extracting a supplied source, and their siblings — drawn from a closed set rather than discovered per document.

A waiting document is told which kinds of work are outstanding and how many of each, never which particular source is responsible. That is deliberate: the explanation is visible to everyone who can see the document, and naming the source would disclose material the reader may not be entitled to. One kind of dependency is another document — a prerequisite that must exist before this type can be generated at all.

## Capability gates

### Rollout gate
The switch that decides whether a capability is available at all — whether its controls render and whether its write paths accept a request. Off means the capability is absent rather than present-and-failing: a surface that renders against a rollout gate its own backend does not honour is the shape of an outage, not of a disabled feature.

### Kill switch
The switch that stops work already in motion, distinct from the Rollout gate and never a synonym for it. It is armed in every environment by design, because its value is that it is available in an incident; it is read again immediately before an unattended write rather than only when the work was scheduled, so flipping it stops a run already under way.

Two consequences follow from what it is for. It reads fail-closed: a switch whose stored state cannot be read resolves to stopped, because the moment its store is faulting is the moment someone is most likely to be reaching for it. And it cannot authorise work on its own — an unattended writer requires its Rollout gate as well, or a capability nobody can see or reach would still be acting on their documents.

## Workspace context

### Workspace
The organization a person is working in. **Workspace** is the user-facing word and **organization** the internal one; they name the same thing, and the surrounding code uses whichever its layer historically used. Prefer *workspace* in anything a user reads.

Every account belongs to one. There is no longer a personal context to work in, so an absent workspace is a failure to resolve one rather than a place someone can be — code that finds itself without one should treat that as a bug, not as a mode.

### Last-active workspace
The durable, per-user record of the workspace someone was last working in. It is not a cache: it is the only thing that remembers where a person works between sessions, and losing it is unrecoverable rather than merely inconvenient.

It decides more than where a sign-in lands. A fresh session is given a workspace by consulting it, so a credential with no workspace of its own — an API key, a protocol client — resolves through it too. A write lost in the background therefore moves a person's next sign-in *and* the tenant their non-browser credentials operate in, with nothing anywhere to explain either.

Distinct from the **active workspace**, which is a property of one session rather than of the person. When the two disagree, the last-active record is the honest one.

### Active workspace
The workspace a single session is currently working in — one last-write-wins value shared by every browser tab on that session, which can outlive several switches.

It is a pointer, not evidence of membership, and the two can come apart: naming a workspace and belonging to it are established at different moments, and removing someone clears only the sessions that exist when the removal runs. A session can therefore go on naming a workspace its owner has left. A request that names one the caller holds no membership in is refused rather than treated as having no workspace at all — the two are different failures, and only the second is a state a caller can legitimately be in.

### Ambiguous resolution
The answer a workspace resolver gives when a person belongs to several and nothing authorised names one of them. It is deliberately distinct from *belongs nowhere*: the first is answerable by the caller naming a workspace, the second is not, and collapsing them turns one into a lockout and the other into a lie.

An ambiguous answer is a refusal, not a default. A caller that converts it into "the first one" has undone the refusal — and where that list has no defined order, has done so unpredictably.

## Connections

### Connections
The destination holding everything Fabric can reach outside itself, and the umbrella term for its two kinds: Integrations and MCP servers. A top-level section of its own, not a settings panel — the catalogue moved out from under Settings, and only the per-provider and per-action detail pages stayed behind on the old slug.

The containment is the whole point of the word. Both kinds exist so an agent can reach a tool or a body of data at runtime; they differ in how the connection is made, not in what it is for. *Avoid:* "Integrations" for the surface as a whole — it names one of the two kinds, so using it for the container silently claims MCP servers are a kind of integration, and leaves a reader who wants the other kind looking in the wrong place.

### Integration
A Fabric-native connector for a service Fabric supports directly — GitHub, Slack, Jira, Google Drive, Teams and the rest of the catalogue. Distinct from a [Repository Integration](#repository-integration), which is one project's binding to one git repository; an Integration here is the organization-level connector that binding is made from.

Carries two independent powers, and a connector may have either or both: Search, meaning Fabric can retrieve from the tool, and Actions, meaning agents can operate it.

### MCP server
A connection made over the Model Context Protocol rather than through a Fabric-authored connector — the open half of Connections, for custom tools, internal systems, databases, scripts, or a SaaS app too niche to have a connector. The choice between the two kinds is a question of whether Fabric already supports the service: an Integration when it does, an MCP server when it does not.

Registered servers live beside the integrations in one catalogue rather than in a separate registry page, so someone adding a capability has one place to look.

## AI access

### BYOK
"Bring your own key": the access model in which a **user-facing** AI operation runs on a provider the tenant configured, and on nothing else. Not a billing arrangement — no allowance, no card, no platform credential stands behind such a request, so a tenant without a configured provider is refused as *not configured* rather than as *out of credit* or *needing a card*.

BYOK is enforced by which resolver a caller reaches, not by a flag it passes. Two named pairs exist: a tenant-facing resolver that cannot reach the platform's own gateway key at all, and a system one that can. An untouched caller therefore stays on the tenant half by default, and the two cannot be passed the wrong way round.

The boundary is **whether a person is waiting**, not what kind of operation it is. Background work keeps the platform key so a keyless tenant's uploads still index; anything a person triggered refuses until they configure a provider. The distinction is easy to misapply, because the same *kind* of work falls on both sides: embedding a document during ingestion is background, while embedding a chat message to retrieve context for a reply is not. Reading the rule by its category rather than its reason is how a waiting user ends up on the platform's key.

A member's own key counts for the provider itself — it resolves inside an organization that has none. It does not count for the Embedding provider, which is read from the tenant alone, so a personal assignment never rescues an organization's document search.

### Embedding provider
The provider designated to turn documents into vectors, chosen separately from the one that answers chat. Distinct from the **default provider**: the default serves generation, the embedding provider serves retrieval, and a tenant can have one without the other.

Which provider an embedding actually runs on is a resolution, not a stored value, and the two disagree in ordinary states. Resolution takes the explicitly designated row first; failing that the tenant's default; failing that the caller's own default; failing that the deployment's own key, and only for background work. So a tenant with no designated row is not necessarily broken — the fallback may land somewhere that serves embeddings — and a tenant whose default cannot serve them is broken even though every row is present and enabled. Anything reporting whether retrieval will work has to ask for the resolved answer; reading the stored rows and ranking them reproduces the order in a second place, where it drifts.

Designation is read from the tenant alone. Inside an organization a member's personal designation is never consulted, which is why the remedy for a missing one is not always the reader's to carry out.

### Search provider
An external web service an organization connects with its own key, for web search and for reading pages. Distinct from an AI provider: it fetches and searches the web, it does not generate or embed.

Not every search provider can read a page, and only one that can lets a website be added as context; crawling a whole path prefix takes a narrower set still. A provider counts only while it is switched on and holds a key, so an organization whose providers only search, or whose page-reader is switched off, has providers connected and still cannot add a link. Connecting one takes an organization admin or owner; any member who may add context may hit the gap without being able to close it.

## Feature specs

### Clean Spec
A feature's specification as one markdown document, assembled from the two columns it is
stored in — the narrative body and the acceptance criteria — and split back apart on save.
The boundary between them is carried by an `Acceptance Criteria` heading inside the text
itself, not by any separate marker, so the split is only ever as reliable as that heading.
Anything that alters the heading line — a rename, a demotion to a lower level, or inline
decoration applied in the editor — can move or lose the boundary.

Every acceptance heading is dropped on the way in and exactly one is re-emitted on the way
out. That is what lets a document which somehow acquired two of them collapse back to one,
and it is why a stray heading must never be left inside the criteria: the readers that
count criteria stop at the first heading they meet.

### Feature maturation
The staged process a feature moves through before it is ready to build, worked in three
views: an AI summary with the open questions it still has, a log of decisions answering
them, and the Clean Spec those decisions are folded into. Maturation is what turns a rough
request into a specification; a feature can be edited outside it, but the decision trail
only exists for features that went through it.

### Pending-integration appendix
A transient block appended to the end of a Clean Spec holding decisions the product owner
has answered but no AI run has yet folded into the body. It is written deterministically
when a question is answered, and the next maturation run is instructed to dissolve each
entry into the appropriate section and then delete the block.

It is also the only channel by which a later run learns those decisions. The agent serving
a run receives the prompt, retrieved context and the spec text — it holds no database
access — and the clause teaching it to integrate them is conditional on the block's exact
heading. So an appendix that is lost, or restored without that heading, does not delay a
decision; it strands it, because nothing on the refresh path reads the decision log.

Absence of the block is treated as proof of integration. Nothing verifies that a run which
deleted it actually moved the content into the body.

### Do Not Modify section
A section of a spec whose body is the reporter's own words, which AI rewrites must return
untouched. Enforced rather than merely requested: the body is extracted before a rewrite
and spliced back afterwards if the model altered it.

The guard is located by matching the section's heading, so it fails **open** — if the
heading cannot be found, nothing is preserved and the rewrite is accepted silently. Any
change to how that heading is matched is a data-integrity change, not a formatting one.

## Prompt routing

### Work item kind
A work item is either a feature or a bug, and nothing else — the third, legacy type was
retired and its rows migrated to feature. The kind is not merely a label: it selects which
prompt every AI action writing that item's body runs, so changing it changes what the next
generation produces.

Kind is a property of the stored row, and the row is the only authority on it. A caller that
names a kind — a browser holding a cached copy, a request that passes one as an argument — is
stating a claim, not a fact, and a template chosen from that claim is a parallel copy of the
routing rule that drifts the moment the two disagree.

Converting an item's kind rewrites its body through the new kind's template, as part of the
conversion and without a separate approval. This supersedes the earlier rule — that a conversion
deliberately left the body alone and the new kind governed only the *next* AI action — which was
reversed under Fizzy #2048 because an item whose type had changed still read in the old type's
shape. The half of that rule which still holds: nothing **already generated** is marked stale, so
a converted item keeps its pre-conversion QA analysis and maturation digest.

The section-signature rules of the destructive-rewrite guard must not run on a conversion or a
mixed-type merge refresh — a cross-type rewrite drops every section of the source type by design,
so those rules would refuse it every time; the guard's kind-agnostic rules (empty or collapsed
output) do still apply, and are the only floor under an unreviewed rewrite.

### Prompt binding
The record tying an agent name and document type to a prompt version, optionally scoped to one
work item kind. A null kind scope means the binding serves both kinds; feature or bug means it
serves only that one.

Resolution is exact-match and never falls back across kinds — a missing bug binding does not
quietly resolve the feature prompt. That is a safety property, not a limitation: the failure it
prevents is a bug body silently rewritten to feature shape, and callers are expected to hold
rather than substitute when a binding is absent. Bindings also resolve per tenant, so an
organization's override shadows the system default without either leaking to the other.

A prompt that lives as a literal in code has no binding, cannot be edited by an administrator,
and is invisible to this resolution — which is why a ticket skeleton written in code is a
routing gap even when its text happens to be right.

### Prompt retirement
A recorded decision that a system prompt key must not come back. Deleting a SYSTEM-scope prompt
writes the key down, and every path that creates one — both seed catalogues and the product's own
create endpoint — refuses that key afterwards. Without the record the deletion is undone by the
next catalogue run, which recreates the prompt under its seed name rather than the name it was
renamed to when it was marked dead.

Retirement is a veto on the **key**, not on a row. Duplicate SYSTEM rows may share a key and
resolution takes the first match, so deleting one row while its twin survives is a deletion that
is reported, recorded and ineffective — which is why the deletion removes every SYSTEM row
carrying the key at once.

The veto does not reach other scopes. An organization may still create its own prompt under a
retired key, and a fork an organization made of the retired prompt survives its parent. That is
deliberate: a platform action does not remove a tenant's data. "This key is retired" therefore
means the platform will not serve it again, not that nobody anywhere can use it.

## Reports

### Report Template Instance
A user's configured, runnable report — a report template bound to specific data sources, parameters, and an optional schedule. Scoped to a single user or an organization, never to a project, so access is resolved through ownership or organization membership rather than project membership.

### Report Execution
A single run of a Report Template Instance. Status lifecycle: Pending, Running, Completed, Failed, Cancelled.

Cancellation is a sticky terminal state — once a user cancels a run, Cancelled wins: the run's own later status writes no longer override it, and the run stops itself rather than relying only on being externally terminated. A run may be cancelled by its owner, or by an admin/owner of its organization, and the cancelling actor is recorded separately from the run's owner. A cancelled run leaves no report output.

## Build updates

Unrelated to Auto-Refresh, despite both being "the app updates itself." Auto-Refresh regenerates a document's *content*; the concepts here reload the *page* onto a newer deployment. Conflating them produces wrong scope.

### Reload Seam
A moment in a session where a full page reload costs the user nothing, so a stale build can be swapped for the current one with no UI at all: an internal link click, a pathname change, or returning to the tab after being away long enough. Reload Seams are the primary update path — the intended experience is that a user never learns a deploy happened.

Qualified deliberately: bare "seam" is already in use across specs in the Michael-Feathers testing sense (a place to substitute behavior under test). The two are unrelated.

### Backstop banner
The countdown banner that appears only when a user has stayed on one screen long past the stale threshold without hitting a single Reload Seam, and would otherwise be stranded on old code. It is the exception, not the update mechanism — reasoning about it as the normal way users receive updates inverts the design.

Because it fires only on a parked user, it always lands on someone mid-task, and almost always on someone scrolled away from the top of the page. That is why it is sticky rather than static: it is the only warning before a forced reload, so a placement that can scroll out of view defeats its whole purpose.

## App shell notices

### Shell notice region
The single in-flow container that owns placement, order and spacing for the app
shell's global notices. A shell notice reserves its own height and is never a
viewport overlay, so page content moves down instead of being covered. The
region renders nothing at all — no element, no space — when it holds no visible
notice, and it yields entirely on routes that paint their own viewport-fixed
chrome rather than rendering behind them.

Order is by priority, highest first: system messages that precede a forced
action, then security, then product setup and onboarding. The Backstop banner
holds the first tier and keeps its own sticky mount above the region, because
absorbing it into a static parent would let it scroll out of view before a
forced reload.

### Advisory dock
The floating, bottom-docked stack of dismissible notices that report a standing
configuration state — no AI provider, a capability gap, a usage limit. The
counterpart class to a shell notice: it never reserves layout height, and a
dismissed member collapses to an icon rather than disappearing. Reasoning about
the two as one kind of banner is what produced four incompatible placements.

## CLI connectivity

### Reach record
The runtime's own note that one credential carried a request into an organization over MCP. It says a request arrived and which credential proved it — nothing about what sent it. The protocol offers a client to name itself at handshake, and the runtime neither reads nor stores that, so a coding tool, a desktop assistant and a script are one and the same fact here. Written by the server for itself at the point it has already decided the request is legitimate — the secret matched, the owner was loaded, membership was re-read — and never for a browser session or an anonymous caller.

It exists because none of the facts that look like it are it. A credential that exists has not necessarily been used; a credential that authenticates may be refused by every tool it calls, since permission is enforced per call rather than at the door; and the usage counters are stamped the moment the secret matches, before the owner lookup and before the membership check, so they count requests that go on to be refused. Each of those was wrong in a state a real caller can reach, which is why the fact is recorded rather than inferred. One record per credential, so that revoking a credential can still change the answer — a single record per organization could not.

### First reach
The permanent mark that an organization was reached over MCP for the first time, kept apart from the Reach record on purpose and never invalidated afterwards.

The separation is what lets adoption stay measurable. Every Reach record can stop counting — the credential is revoked, expires, or its owner leaves — so a funnel built on them would lose its own history the first time a team rotated a key. Electing the first reach is exact: concurrent first requests resolve to one winner. Delivery of any announcement that follows is not, because the winner can vanish after the mark is written and nothing will elect a second one; the mark itself is the durable signal, and anything downstream of it is a convenience.

### Connected organization
An organization that can currently be reached over MCP: at least one of its Reach records still names a credential that is active, unexpired, and held by someone who is still a member. Says nothing about what does the reaching — see Reach record.

Present tense, and deliberately not decaying. Silence is not disconnection — a team that connected once and has been quiet since is still connected, because nothing about their setup has changed. Revocation, expiry and offboarding do change it, and each flips the answer immediately, because the question is asked of the credentials rather than of the calendar. *Avoid:* "has an API key", which is the fact this concept exists to stop standing in for.

## Onboarding

### Get started
The in-app orientation experience as a whole, not a single screen: a contextual drawer listing every area and component, a guided spotlight tour across the app, per-page detailed tours, and one-off "show me" highlights. Reached from a persistent launcher in the sidebar's account utilities, and gated as a unit by one kill switch — disabling it removes every surface at once, so there is no way to retire one piece independently.

### Onboarding tour status
A user's engagement with the guided tour, as one of: not started, in progress, completed, or dismissed. It leaves "not started" only through a deliberate act — starting, finishing, or dismissing the tour — which makes "still not started" the durable definition of a user who has never engaged, and the basis every onboarding nudge targets.

Distinct from whether a user has *seen* a surface: closing the welcome drawer without starting the tour leaves the status untouched.

### Auto-launch cohort
Accounts created on or after the instant the guided tour shipped. Only this cohort gets the one-shot welcome drawer on first login; accounts predating it are never interrupted, on the reasoning that a user should not be ambushed by a feature that arrived after they joined. The cohort boundary is a fixed instant, not a rolling window, so it narrows over time rather than moving.

The exclusion is why nudges toward the tour deliberately do *not* reuse this cohort: the users with no signal at all are precisely the ones outside it.

### Page tour
A short walkthrough of one project page's own in-page components, distinct from the guided tour that crosses the whole app. Auto-opens once per covered page for the auto-launch cohort, and once for everyone when the page itself is newer than the onboarding baseline — a new page announces itself to existing users. Dismissing an auto-opened one opts the user out of all further auto-opens, while a manually started one does not.

### Get started pointer
The affordance that marks the Get started launcher for users whose onboarding tour status is still "not started": a callout shown at most once per browser tab session, plus a quiet static marker on the launcher icon that persists until the user engages or dismisses it. Suppression is permanent and per-user rather than per-device.

Yields to every other onboarding surface, so it never stacks on top of the welcome drawer or a tour — for a brand-new account it is therefore a second-session affordance by design.

## Project access

### Project reach
Whether a person can open a given project: true for the person who created it and for anyone holding an accepted, unexpired membership of it, within the organization that owns the project.

Membership of the organization is **not** reach. It is the single most common way to get this wrong, because organization membership is what most other questions turn on, and because a surface that grants on it looks correct until someone follows a link. The projects list and the project page both enforce the narrow rule, so a surface that grants on organization membership will show a person a project that then refuses to load for them.

Distinct from *tenant scope*, which asks which projects belong to a workspace the person is in at all. The two differ for exactly the projects of your own organization that you were never added to, and that gap is where every disclosure and every dead link in this area has come from. A surface deciding what to **show** may legitimately ask either question; a surface deciding what to **link to** must ask about reach.

Acting on a project requires reach too. An organization role decides which permissions a person holds on a project they can reach, but it never grants reach on its own, so a person who cannot open a project cannot change it either. The one deliberate exception is reports: an organization admin or owner inherits Project Editor on every project's reports. Reach is decided for the project a request names, so a record inside it (a feature's task, a maturation question) is looked up within that project; an id from any other project reads as missing.

### Project guest
A member of a project who is not a member of the organization that owns it — typically someone from the client's side, invited to one engagement. A guest can hold any project role, including one that generates documents, so project role says nothing about guest status; only the owning organization's membership does.

A guest works from their own workspace, not the project's. Anything that resolves an organization for work inside a project must take the project's owning organization rather than the one the guest's session carries, or a guest's action lands in the wrong tenant. Whether organization-owned material reaches a guest is decided per kind, never inherited from project access: the Brand kit is readable by guests because their editions carry it, while the Company context is withheld from them. The project's connected code repository follows the project role's repository permission for a guest exactly as for a member: reading its code, the document assistant's code search included, takes Editor or above, so a viewer or commenter cannot read it.

### Company context
The organization's own profile as a vendor — sales assets, case studies, security documents, websites — collected once and drawn on when the organization's Proposals and Business Cases are generated, and searched by the Advisor when a member asks about the organization. It is the vendor-side counterpart to a project's context, which describes the client.

It is organization-owned and never part of any project: it does not appear in a project's context list, readiness or summary, and it feeds only the document types that speak for the vendor and the Advisor's answers to the organization's members, so engineering documents are never shaped by marketing material. A Project guest neither sees it nor retrieves it, but a document an organization member generated from it is an ordinary project document, visible under the project's normal rules. A website source is drawn on only once a crawl of it has finished; until its first crawl ends, which for a large site takes hours, it contributes nothing, even though many of its pages are already indexed. Deleting a source takes it out of generation and refuses any new work on it at once, although its stored data is removed afterwards in the background; until then it stays listed as being deleted, and deleting it again retries the removal.

## Navigation

### Project shortcut
A quick-access entry beneath the Projects navigation item, pointing straight at one project. The list is per-user and capped at a fixed count (three), and it is composed rather than chosen: favorited projects fill the top slots and the remainder is filled by the most recently visited projects the user has not favorited. The two never appear as separate modes — a user with one favorite still sees a full list.

Ordering inside the favorited group is by recency of visit, with never-visited favorites last. A project is eligible only while it is reachable by that user and neither draft, archived, nor deleted, so a shortcut disappears on its own when any of those stop being true.

Resolution is per tenant, and deliberately not exclusive for guests: someone whose only access is a shared project is presented the personal workspace, and their shortcuts resolve there and link into the project's own organization. Reading the list is a display concern; it never grants access.

### Project visit
A per-user marker that a person opened a project — one overwritten timestamp per user-project pair, **not** a history of opens. There is no visit log and no count; the previous value is simply replaced, and only the most recent one exists.

Recorded whenever the person opens a project's main view, independently of whether any surface that reads it is switched on, so the data is already meaningful the first time a reader is enabled. A write never moves the marker backwards, so two views racing from different places settle on the later one. Retention is the lifetime of the user and the project — deleting either removes it, and nothing expires it sooner.

Distinct from the recent-project list the orchestrator keeps for session continuity: that one records what an agent run was pointed at, this one records what a person navigated to. Treating them as interchangeable produces a list the user never built.

## Meeting commitments

### Action item
A commitment extracted from one meeting's transcript — something a person said they would do.

Action items are not durable rows. Every extraction over a transcript deletes the ones it had produced and writes a new set, so an action item's identity never survives a re-extraction and nothing may hold a reference to one. Completion is recorded here and nowhere else, so a surface that shows the same commitment twice must read it from here rather than keeping a copy.

### To-do
A durable row representing one piece of work a person owes, gathered onto a single workspace-wide list. A to-do either stands alone, created by hand, or stands for exactly one action item.

Unlike an action item, a to-do survives re-extraction, which is what lets an assignment, a snooze, or an age dismissal outlive the meeting text that produced it. It keeps no completion of its own for meeting-sourced work: it holds only a remembered value used while its action item is unreachable, so the meeting digest and the list can never disagree about whether something is done.

### Item key
The identity a to-do uses to find its action item: a digest of the item's own wording, normalized. Deliberately not the action item's row identity, because that identity is destroyed on every extraction.

Two consequences shape everything built on it. Rewording an item produces a different key, so the to-do that held the old wording stops addressing anything live rather than following the edit — and both sides of the pairing must carry the key, because the pairing is resolved by comparing stored keys and not by re-deriving one of them. A commitment worded identically twice in one meeting is told apart by its position among its namesakes.

### Orphaned to-do
A to-do whose key no longer addresses any live action item, because the wording it was built from changed or the commitment left the meeting.

It is retained, never deleted and never stripped of its key: the key is its address, and a wording that reverts re-pairs the same row and restores its history. Any assignment it carried is demoted to a suggestion so the page can offer the person back with one click, and an assignment a human made by hand is left exactly as it stands.

### Match stamp
The mark on a transcript saying its to-dos have been built, carried together with the vocabulary version they were built under.

It is load-bearing in a way that is easy to miss: the only thing that looks for meetings still needing to-dos is a query for transcripts this mark is unset or superseded on. Setting it therefore removes the meeting from the only process that would ever look again, so it must be withheld by any run that cannot honestly claim to have processed the commitments currently on the transcript. Moving the vocabulary version invalidates every stamp taken under the old one.

## Glossy editions

### Glossy edition
The stakeholder-facing rendition of one Proposal or Business Case: scaffolding moved to an appendix, text rewritten for an external reader, and visuals added. A document has at most one current edition, and building it never touches the document itself.

It is deliberately not a document. Stored as a second document of the same type it would contest the Active document invariant and feed client-facing rewrites into retrieval, where they would steer later generations. An edition records the source content and title it was built from, so an edition can be *out of date* — a state that asks for a rebuild, not a failure.

### Visual slot
A marker an editor places in a document body to say *a visual belongs here*, with a kind and an optional hint. A Glossy build fills slots before anything it detects on its own; every other download omits them.

A slot is the editor's own work inside text that AI and API writers replace wholesale, so every such writer must carry it through — lifted out before the rewrite and returned under the same section heading. A slot whose section no longer exists is moved to the end with a note rather than dropped. Slots carried through from an earlier read are only right for the version that read saw, so a writer that returns them refuses to overwrite a newer version rather than drop a slot added since or restore one deleted since; a body with no slot on either side is written exactly as before.

### Generated visual
A diagram Fabric's visuals step added to a client-document Proposal, or one a person redrew with Edit with instructions. Its fence opens with a `%% fabric-visual: <id>` line, and Fabric keeps the fact-checked spec it was drawn from beside the document. A diagram reads as generated while its body still matches a stored spec; once a person or a writer changes the body it reads as edited, and a diagram with no marker, or with an id repeated or foreign to the document, is treated as a person's own. Losing the marker deletes nothing: the spec simply stops applying. Writers that replace the whole body restore the marker of a diagram they left unchanged.

### Brand kit
The organization's own branding as a preparer of documents — its logo, primary and accent colours, fonts, hero image, website and guidance text. It belongs to the organization, applies to every project's Glossy editions and client-document Proposals, and only its admins change it. A colour fetched from the organization's website is a separate Brand source below it, never written into it.

### Recipient brand
The branding of the party a project's documents are prepared for, held on the project because a project is normally one engagement with one recipient. Distinct from the Brand kit: the Brand kit says who wrote the edition, the recipient brand says who it is for, and an edition can carry both. Only members of the organization that owns the project who can edit the project change it; a project guest reads it. A fetch of the recipient's website is a suggestion, applied one field at a time after a member confirms it.

### Brand source
Where a brand value comes from: a person's choice for the document, the Brand kit, the organization's website, or the neutral default for the proposer; a person's entry or confirmation for the recipient, with a fetched, unconfirmed suggestion shown but never applied. A source is the store a value lives in, not a label beside it, so an automated fetch can never replace a value a person chose, and a person's override never erases what a fetch found.

## Proposal artifact

### Proposal artifact
A Proposal produced by one coordinated generation: a client-only Main Document whose sections appear as they are written, visuals added in the same run, and an Internal Analysis kept apart from it. It replaces the Draft followed by a Glossy edition for organizations that have it switched on, and only for Proposals.

The Main Document is the client artifact itself, not a draft to be cleaned later, so nothing that would have to be removed before a client sees it may enter it: the prompt that writes it is pinned to the client-only action and never falls back to another. The one internal input it may receive is a set of Finding responses, given as settled decisions to act on and never to quote; a save that repeats their wording is refused. Its live sections are previews owned by one run; the document's content changes only when that run's final save succeeds. While a run is queued or generating, no outside write (an agent, the API, a status change, a version restore, a rejected regeneration, a refresh) may change a Proposal's body or status, whether the Proposal artifact is on or off, since a run outlives a change of that switch; a regeneration asked for meanwhile joins the run rather than starting another. Queued and generating are set only by a run's start, never by a caller.

Every other AI edit of the Main Document follows the same rule. Chat and a finding's applied recommendation run on the organization's client-only revision prompt, resolved on the server for the project's owning organization and never sent by the browser; they change only the sections they target and never an existing diagram, which changes only through its own edit with instructions. Fabric's own rewrites of the whole body, such as an update from new context or a scheduled refresh, are refused, and only a regeneration rewrites it whole; an update through the MCP or v1 API may change prose but may not change or remove an existing diagram, and may not repeat a settled decision.

### Client document
A Proposal whose owning organization has the Proposal artifact switched on, treated as the deliverable its client receives rather than an internal draft, whichever way it was generated.

A Project guest reads and downloads it as a member does. Its PDF and Word downloads are made on the server in the look of its page, and they never carry the sources apparatus (citation markers and the list of sources), anything that refers to a stored file, or the Internal Analysis. Every other document, and a Proposal whose organization has the Proposal artifact off, keeps the plain download.

### Proposal theme
The one look a Client document wears: the same for organization members and Project guests, on its page, in its PDF and in its Word file, with the print layer in the same stylesheet as the page. Its values come field by field from the Brand sources, through a resolver that never reads the Style tab's direction or the Brand kit's guidance. A colour that does not read against the theme's background is painted with a safer colour in its place (another brand colour, the ink or the neutral default), while the token keeps its value and source. Only a Client document wears it; every other document and the diff review keep the app's own styling.

### Internal Analysis
A review of a saved Main Document against the same source context that produced it, recorded as findings with a severity and a type and, when the analysis prompt asks for one, an overall report: its assessment, summary, scope review, what to resolve before sending and during discovery, and the full report text. It is supplementary: it runs after the Main Document is saved, it can fail without affecting it, and nothing waits on it.

It is internal to the organization that owns the project. A Project guest neither reads nor retrieves it, its findings, their evidence and its report are never part of the document's content, versions, exports or retrieval, and a generation a guest started does not produce one. Only the answers members give to findings travel further, as Finding responses, and a finding's recommendation when a member applies it to its section: the recommendation becomes the instruction for that one section, never text to quote, and the finding's detail, evidence and report stay behind. A run analyses one version of the Main Document; once the text of the document changes, the run describes an earlier version rather than the current one. Formatting that leaves the text unchanged, such as an editor save or a recolour, does not. A run can also be started on demand, against the current text and the sources of the generation that produced it.

### Finding response
An organization member's confirmation of, or answer to, an Internal Analysis finding, or the record that the finding's recommendation was applied to its section (Resolved), which only the accepted save of that revision writes. It belongs to the document and the finding's stable key (its type, section and subject, never its wording), not to a run, so it outlives the run it was given on: a later run that does not raise the key lists it as no longer raised.

It needs review when the text of its section has changed since it was given, when its section is gone, or when a later run raises the same finding again; undoing the edit restores it. Until then, and only for work started by an organization member with access to the project, it reaches later Main Document generations and analysis runs as a settled decision: used, never quoted. Answering takes membership of the organization and edit rights on the project; commenters and viewers read, and a Project guest neither reads one nor carries one into a generation.

## Project Overview

### Overview item
One entry in a section of a project's "About this project" block: a goal, a Feature Snapshot entry, a Tech Stack entry or a Project Type. The Brief is a section but not an item. Each item carries its own Classification, its rationale, confidence and evidence, and a goal also carries a horizon.

Items exist alongside the project's legacy goals, features, tech stack and project types fields, not instead of them. Every accepted change is also written to the matching legacy field, because prompt builders, the readiness checklist and the REST API read those fields and nothing else. The legacy fields carry no state, so an accepted To Be item reaches them looking exactly like current reality. While the feature is on, most prompt and agent readers therefore mark accepted To Be entries as planned; the feature documentation lists the exceptions.

### Classification
What a person, or an accepted recommendation, has said an Overview item is: As Is (true of the project today), To Be (planned direction) or Not classified. An item becomes As Is only with direct source evidence or a person's explicit confirmation; marking an item As Is by hand is that confirmation. Editing an As Is item's text by hand keeps it As Is and clears its evidence.

Not the same as the state the Overview displays. The displayed state is resolved from the classification plus anything pending against the item, so an As Is or To Be item can show Conflicting or Stale / Needs Review while its classification is unchanged. Insufficient Context is a Section outcome showing through on an item nobody has classified yet, not a classification anyone chose.

### Overview refresh
One AI run over a project's sources that produces Overview recommendations and changes nothing else. Started by a person with Refresh now; opening the Overview never starts one. One runs per project at a time, and a failed refresh leaves items, undecided recommendations and the last-refreshed time untouched.

Distinct from a document's Auto-Refresh: that is a scheduled cycle enrolled per document, whose output is a Refresh Proposal against the document's body. An Overview refresh is manual, belongs to the project, and its output is many small recommendations decided one by one.

### Overview recommendation
A proposed change to the Overview that waits for a person's decision: an addition, a change to an item, a flag on an item (a check that it may be stale or conflicting), or a new Brief. A person accepts, accepts with edits or rejects it; a flag can also be kept as it is or resolved by removing the item. Rejecting deletes no content and no source.

A recommendation is not a fact. Undecided recommendations never reach the legacy fields, and their content never reaches the agents' accepted-Overview read, which shows only an undecided flag as its item's state and the undecided count. They persist across refreshes, and a later refresh reconciles with them: a duplicate joins the existing recommendation, and one that newer context contradicts stays visible as superseded, with the reason. An accept against a target that changed since the refresh is refused as outdated rather than applied over the newer value.

### Refresh mode
What an Overview refresh is asked to produce: Determine from Context (what is true today, plus stale and conflicting flags), Recommend To Be (planned direction from the brief), or Do Both, which applies when no mode is chosen. A project has a default; Refresh now can run once with another mode without changing it, and changing the default never starts a refresh.

### Section outcome
What an Overview refresh concluded for one section: determined, insufficient context (with the verifiable reasons, such as no connected repository or no context documents), brief too thin, not attempted (the mode skips the section), or context still processing. It is recorded for every section of every completed refresh, so a thin section reads as "Fabric could not tell, and here is why" rather than as "nothing to recommend".

The line it draws is between absence and outage. A source that is verifiably absent yields insufficient context and the refresh completes; a retrieval or provider failure fails the whole refresh instead. Codebase availability supplies the repository side of that judgment.

## Flagged ambiguities

- "Queued" had been used for both a generation deliberately holding until the project's context work completes, and a job step that simply has not been reached yet — these are distinct. The first advances on its own and offers nothing to retry; the second is only a step's position in a list. Copy that blurs them invites a retry that supersedes a healthy attempt.
- "Action item" and "To-do" had been used for the same thing — these are distinct, and only one of them owns completion. Treating them as interchangeable is what produces two places to mark work done, and then two answers about whether it is.
- "Feature flag" had been used for both the Rollout gate and the Kill switch — these are distinct, and a capability can need one of each. Merging them turns an always-armed brake into a switch that launches the feature.

*Source usage* and an attachment's *designation* are different axes and must not be
described in each other's words. Designation decides whether a file is protected from
deletion and whether the model may read it; source usage decides whether supplied
material feeds a generation or becomes a document body. Both are two-valued and both
say "context" in one of their values, which is exactly why conflating them is easy —
and why a change to one has never implied a change to the other.

- "Connected" had been used for both *holding a credential* and *having actually been
reached through one* — these are distinct, and the gap between them is reachable by an
ordinary caller. A credential can exist unused, can authenticate and then be refused by
every tool it calls, and can have its usage counter stamped on a request that goes on to
return unauthorized. Only a Reach record says something arrived; everything else says
someone was issued the means to try.

- "Refresh" names two unrelated processes — these are distinct. An *Overview refresh* is a manual run over one project's About block that yields many small Overview recommendations; a document's *Auto-Refresh* is a scheduled cycle that yields one Refresh Proposal against the document body, and its AI writes are attributed to the Refresh Agent. A setting, notice or rollout decision about one says nothing about the other.
