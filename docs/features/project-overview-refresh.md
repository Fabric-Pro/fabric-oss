# Project Overview Refresh

How a project's "About this project" block gets item states and an AI refresh whose recommendations people decide, who can do what, which transports support which operations, and how to roll it out.

- **Audience**: Developers extending the Project Overview, its API or its MCP tools; operators enabling the feature for an organization
- **Owner**: Projects

## What it is

The Overview's **About this project** block has five sections: **Brief**, **Goals**, **Feature Snapshot**, **Tech Stack** and **Project Types**. With this feature each goal, feature, technology and project type becomes an Overview item with its own state, and a project editor can run **Refresh now**: an AI run that reads the project's sources and proposes changes. Nothing on the Overview changes until a person decides each proposal.

The terms are defined in [CONCEPTS.md](../../CONCEPTS.md): Overview item, Classification, Overview refresh, Overview recommendation, Refresh mode, Section outcome. An Overview refresh is unrelated to a document's Auto-Refresh and its Refresh Proposal.

Refreshes are manual. Opening the Overview never starts one, and there is no scheduled refresh.

## Where the code lives

| Concern | Location |
|---|---|
| Shared vocabulary (sections, classifications, horizons, modes, states, outcomes) and the display-state resolver | `packages/utils/lib/project-overview.ts` (`@repo/utils/project-overview`) |
| Rules: mode planning, As Is evidence, legacy-field projection | `packages/database/src/project-overview-rules.ts`, `packages/database/src/project-overview-sync.ts` |
| Tables and queries | `packages/database/prisma/queries/projects/overview-items.ts`, `overview-read.ts`, `overview-recommendations.ts`, `overview-refresh-runs.ts`, `overview-refresh-context.ts`, `overview-settings.ts` |
| Authorized commands (every transport goes through them) | `packages/api/modules/projects/lib/overview/commands.ts`, `feature.ts`, `evidence.ts`, `view-schema.ts` |
| oRPC procedures (`projects.overview.*`) | `packages/api/modules/projects/procedures/overview/` |
| Refresh workflow and engine | `packages/temporal/src/workflows/overview-refresh-workflow.ts`, `packages/temporal/src/lib/overview-refresh/`, `packages/temporal/src/activities/overview-refresh/` |
| Overview UI | `apps/web/modules/saas/projects/components/overview/` |
| Refresh mode setting | `apps/web/modules/saas/projects/components/ProjectOverviewRefreshModeSettings.tsx` |
| MCP read tools | `apps/web/modules/saas/mcp/lib/gateway/tools/project-overview-tools.ts`, definitions in `packages/temporal/src/lib/fabric-project-read-tool-definitions.ts` |
| Copy | `packages/i18n/translations/en.json` and `de.json` under `projects.overviewRefresh` |
| Rollout flag | `PROJECT_OVERVIEW_REFRESH` in `packages/utils/lib/feature-flag-registry.ts` |

## Items, classification and state

A person, or an accepted recommendation, gives each item a classification: **As Is** (true of the project today), **To Be** (planned direction) or **Not classified**. An item is As Is only with direct source evidence or a person's explicit confirmation; **Mark As Is** in the item menu is that confirmation. Existing content starts as Not classified; a hand-added item takes the classification chosen in the editor.

The badge an item shows is resolved from its classification and what is pending against it, first match wins:

| Shown state | When |
|---|---|
| **Conflicting** | an undecided Conflicting flag on the item |
| **Stale / Needs Review** | an undecided Stale flag on the item |
| **Insufficient Context** | the item is Not classified and the last completed refresh found insufficient context for its section |
| **Recommended** | an undecided addition (no item exists yet); it also shows **Proposed as As Is** or **Proposed as To Be** |
| **As Is** / **To Be** | the item's classification |
| **Not classified** | otherwise |

Each badge pairs text with an icon, so the state never depends on colour alone. A flag leaves the accepted value in place until a person resolves it.

Goals also carry a horizon: **Current / Ongoing**, **Short-Term**, **Long-Term**, **Milestone-Oriented** or **Unspecified**.

### Editing items by hand

The item menu (**Actions for {label}**) offers **Mark As Is**, **Mark To Be**, **Edit**, **Horizon** (goals only) and **Remove**; **Add to {section}** adds an item. Editing an item's text keeps its state and horizon, clears its evidence, and marks recommendations about it outdated. **Remove** applies at once, without a confirmation.

A change to an existing item (text, classification, horizon, remove) carries the revision the person saw. If someone else changed the item in between, the change is refused with "Someone else changed this item. The Overview was reloaded; check it and try again." The menu waits for the reload after each change, so a quick second change of one's own is checked against the new revision too. An entry still shown from a legacy field, with no item behind it yet, has no revision: it is addressed by section, text and position, and a concurrent change to it is not detected.

A `?edit=goals|features|techStack|types` link opens the item editor in add mode for someone who can edit, and `?edit=description` opens the Brief editor; for anyone else it only opens the block.

### Legacy fields

Items live beside the project's legacy `goals`, `features`, `techStack` and `projectTypes` fields, which prompt builders, the readiness checklist and the REST API read. Every change that reaches an item, whether by hand or by an accepted recommendation, rewrites the matching legacy field from the items, **To Be items included**. Goals are joined with a blank line between them. Accepting a new Brief writes the project description. Undecided recommendations never reach these fields.

The legacy fields carry no state, so prompts would read an accepted To Be item as current. While the flag is on, the readers that build prompts and agent inputs mark those items as planned; see the enablement notes below.

## Refresh modes and runs

| Mode | What a refresh produces |
|---|---|
| **Determine from Context** | What is true today (As Is), plus Stale and Conflicting flags. No To Be additions. An As Is item the sources describe as planned, or as never true, gets a Conflicting flag on its classification; in **Do Both**, an item the sources describe as planned gets a Change to To Be instead. A suggested new text describes the item as it is today, never a future target. |
| **Recommend To Be** | Planned direction (To Be) grounded in the brief, without judging what exists today. The Brief section is not attempted, and a brief under about 250 characters with no other context yields "brief too thin". |
| **Do Both** | Both. When both propose the same item, As Is wins. This is the mode when none is chosen. |

The project's default mode is set in **Settings > AI assistant**, card **Overview refresh mode**. Only project admins or owners change it; others see it read-only ("Only project admins or owners can change the refresh mode."). Saving says "Refresh mode saved. No refresh was started." The header's **Run once with** menu runs one refresh with another mode and leaves the default as it is.

### What a person sees

1. **Never refreshed.** "This Overview has not been refreshed yet" with an invitation to **Refresh now**. Someone who cannot edit reads "Items show as Not classified until someone who edits the project refreshes the Overview." The header shows **Last refreshed {time}** or **Not refreshed yet**.
2. **Running.** **Refresh now** becomes **Refreshing…** and the page says "Refreshing the Overview. You can leave this page; the result is kept." Reopening the page while a run is active follows that run. On completion: "The Overview refresh finished."
3. **Failed.** "The last refresh failed. Nothing on the Overview changed." (or "The first refresh failed…") with the reason and **Try again**. A failed run leaves items, legacy fields, undecided recommendations and the last-refreshed time unchanged. If the page loses the run after repeated polling errors, it says so and suggests reloading later; the run may still finish.
4. **No AI provider.** "Refreshing needs an AI provider" with **Set up an AI provider**, instead of a button that fails.
5. **Section notices.** A section the refresh could not judge shows why, with the time of that refresh and a link to fix it: no repository connected, code search turned off, expired repository credentials, an unreachable repository, indexing not finished, no context documents, a brief too short, or context still being processed.

### Run lifecycle

- One run per project at a time. Starting while one is active returns a conflict that carries the running run's id, so a client follows it instead.
- A run is RUNNING, then COMPLETED or FAILED. The workflow times out after 30 minutes and the run's lease after 35; past the lease a poll reports the run failed even before anything writes it.
- Polling returns status and section outcomes, never recommendation content. On completion, read the Overview again.
- Failure reasons are a fixed set of codes, each with its own copy under `runErrors`: the run stopped responding, could not start, the project became unavailable or moved organization, the feature was turned off, the starter lost access, sources could not be read, the provider refused or errored, its answer was unusable, the provider is misconfigured, the run timed out, was cancelled, hit the project lock, or failed internally.
- A verifiably absent source yields Insufficient Context for that section and the run completes. A retrieval or provider failure fails the whole run.

### Model routing and providers

- A refresh started by a **member** of the project's organization counts as that person's interactive work, so its model calls may run on their ChatGPT plan or one the organization shares.
- A refresh started by a **guest** invited to the project, or one whose membership lookup fails, runs on the organization's API provider.
- Starting a refresh still requires the organization to have an API provider, even when the starter has a plan: the refresh reads the project's sources by embedding search, and embeddings never run on a plan. The refusal reads "Refreshing the Overview needs an AI provider for this organization, which also reads the project's sources. A ChatGPT plan alone is not enough. Set one up in AI settings, then try again."
- A provider failure is logged with the provider, model, status code and error classification, never the provider's text, and the failure kept in Temporal history carries the error code and a short Fabric-written message, never the provider's text.

## Reviewing recommendations

A refresh produces four kinds of recommendation, each shown as a card: **Add**, **Change**, **Check** (a Stale or Conflicting flag) and **New brief**. The header shows **{n} to review · {m} flagged**, which opens **Recommendations to review**. A card shows the proposal, the rationale, a confidence and **Evidence:** chips.

| Card | Portal actions | Result |
|---|---|---|
| **Add**, **Change**, **New brief** | **Accept**, **Accept with edits** (with **Confirm as current** where an As Is proposal lost its evidence) | Applied, as As Is or To Be for an item ("Applied as To Be.") |
| **Add**, **Change**, **New brief** | **Reject** | "Rejected. Nothing was changed." No content or source is deleted. |
| **Check** | **Keep as it is** | "Kept as it is. The flag is not raised again until the item or its sources change." |
| **Check** | **Apply the suggestion**, or **Apply** after editing (with **Confirm as current** where new text on an As Is item has no source showing it is true today) | The suggested or edited value is applied. New text on an As Is item stays As Is only when a cited source that can show As Is still exists, or the reviewer chooses **Confirm as current**; the same text in another case or spacing is not new text; otherwise the item is stored as To Be, because a confirmation of the old text does not carry over to new text. |
| **Check** | **Remove the item** | The item is removed |

A Check card has no Reject in the portal; keeping it is how a reviewer dismisses a flag. The decide procedure also accepts reject on a flag and remove on a change, but no portal control sends them.

**Select all** and **Accept selected (n)** decide many cards at once; they leave out flags, which need a choice. A decide call takes 1 to 50 recommendations, each at most once. A refused recommendation is an outcome on its card, not an error for the batch: the others still apply.

Outcomes a card can show after a decision:

- **Applied**, including "Applied as To Be: no source still supports As Is." when an As Is proposal lost its evidence, or new text on an As Is item has no source showing it is true today, and the reviewer did not choose **Confirm as current**.
- **Rejected**, **Kept**, **Removed**.
- **Superseded: {reason}**: a refresh that completed after the page loaded replaced it.
- **Outdated: {reason}**: the item or brief changed, the item was removed, or an item with that text now exists. An outdated recommendation is never applied over the newer value.
- **Already decided by {name}.**: someone else decided it first; the page refreshes that card.
- **Not applied: {reason}**: an invalid edit, such as empty or over-long text.

Decided cards stay visible, without actions, on that page until the next completed refresh or a reload; the Overview read returns only undecided, superseded and outdated recommendations. **All decided** therefore shows only for the current session; after a reload the panel reads **Up to date, nothing to recommend**.

### Across refreshes

- Undecided recommendations persist until someone decides them, or until they become outdated (their target changed) or superseded.
- A later refresh reconciles with them. The same proposal again joins the existing card and adds its evidence; for an addition this is rare, because the model is asked not to propose a waiting addition again (see below). A different verdict on the same item supersedes the earlier card with a reason. A card is not superseded merely because a later refresh did not mention it. A new brief is matched by the brief it would replace, not by its proposed text: while the description is unchanged, a later refresh adds its evidence to the pending New brief card and keeps that card's original proposed text.
- A rejected recommendation, or a kept flag, is not proposed again unless its target changed or a source added or changed after the decision supports it.
- The server matches a repeated addition only by its normalized text (case, spacing and Unicode form), so each refresh also shows the model the section's additions still waiting for review and its recently rejected additions (the 20 most recent of each), and asks it not to propose them again, in the same or other words. A waiting addition therefore keeps the evidence it had: if that source is deleted, accepting it stores To Be unless the reviewer confirms it as current. A rewording can still reach the review; the reviewer rejects it like any other card. An addition whose evidence names a meeting transcript the person who started the refresh did not attend is left out of these lists.
- Recommendations that became superseded or outdated since the latest completed refresh began, including those outdated by a hand edit or by another change to the project, are listed in a collapsed group, **{n} superseded or outdated recommendations**, each with **Superseded: {reason}** or **Outdated: {reason}**.

### Evidence and withheld recommendations

Evidence chips read **{category}: {label}**. The categories are **Context document**, **Generated document**, **Roadmap item**, **Project management record**, **Meeting transcript**, **Code file** and **Code manifest**. A context document, generated document, roadmap item or project management record that is gone reads **Source no longer available**; code evidence shows its file path or manifest name.

A chip opens its source where the app has a page for it. Evidence the reader may not open shows its category alone. Each kind needs the reader's own permission for that source (context, documents, roadmap items or the repository), and a meeting transcript also follows the meeting attendee rule.

A recommendation that cites evidence the reader may not open arrives with its text withheld, for every transport. Its card shows a **Details withheld** badge, a title naming only the kind ("A recommended addition", "A recommended change to {label}", "A check on {label}", "A new brief"), the restricted chips and "The details of this recommendation come from a source you can't open, so they are hidden from you." It offers only **Reject**, or **Keep as it is** for a flag, and bulk selection leaves it out. The server enforces the same limit for every caller: an accept or a remove of such a recommendation is refused as not applied, because it comes from a source the reviewer can't open.

## Who can do what

| Person | Sees | Can do |
|---|---|---|
| Project owner or admin | everything an editor sees | everything an editor does, and change the default refresh mode |
| Editor, including an invited guest Editor | items, states and recommendations with evidence they may open | Refresh now, decide recommendations, edit items |
| Viewer or Commenter | items and their states, and a count: "{n} recommendations pending review by a project editor." | nothing |

Deciding follows the person's project permission, so a guest Editor decides and an organization admin whose project role is Viewer does not.

## Rollout, rollback and enablement

The feature is behind the `project-overview-refresh` rollout flag (`PROJECT_OVERVIEW_REFRESH`, env `FABRIC_FEATURE_PROJECT_OVERVIEW_REFRESH`), off by default and scopable per organization. It is resolved for the organization that owns the project, never the session's.

- **Off means absent.** The Overview renders as it did before the feature, the refresh-mode card is not shown, and every `projects.overview.*` procedure and both MCP tools answer not-found, as for an unknown project.
- **Rollback keeps data.** Items, runs and undecided recommendations are kept but never read while the flag is off. Turning it back on restores them, and a legacy field edited while it was off wins.
- **Planned items in prompts.** While the flag is on for the project's organization, the AI features that build prompts or agent inputs from the legacy fields, such as document generation and coding agents, receive accepted To Be entries with the suffix `(planned: accepted future direction)`, so they treat them as a direction rather than as current. Turning the flag off after use stops the marking, while accepted To Be items stay in the legacy fields, so prompts read them as current again until it is turned back on.
  - **Left unmarked.** The code analysis started from code setup reads the fields as they are, so that no copy of the suffix is saved into project context. A goals field, or a list entry, edited outside the Overview so that it no longer matches its items is passed unmarked. When the flag or the items cannot be read, most readers continue unmarked rather than fail.
  - **Saved output.** Document generation, discovery, feature enhancement and spike findings appended to a story remove the suffix from what they save. Other output, such as code a coding agent writes or a spike's own findings page, can keep a copy; Overview refresh removes it from the sources it reads.
- Enable per organization only after both the web deployment and the Temporal worker rollout have completed. The flag is also a spend switch: each refresh makes several model calls and context retrievals.

## Transports

The portal and the MCP tools call the same authorized commands. The portal's `projects.overview.*` procedures accept browser sessions only; no API key reaches them.

| Operation | Portal | MCP and in-app chat | REST v1, SDK, CLI |
|---|---|---|---|
| Read the Overview with states and structured goals | Yes | Yes, `fabric_get_project_overview` | Not supported; the legacy fields keep serving, without state |
| List undecided recommendations | Yes | Yes, `fabric_list_project_overview_recommendations`; not offered to the meeting agent | Not supported |
| Refresh now and run status | Yes | Starting is not supported; the Overview read reports whether a refresh is in progress and the last one | Not supported |
| Set the refresh mode | Yes | Not supported | Not supported |
| Accept, edit, reject | Yes | Not supported; people decide in the portal | Not supported; people decide in the portal |
| Edit items by hand | Yes | Not supported | Not supported |
| Write the Brief | Existing project edit | Existing project tools, unchanged | Existing endpoints, unchanged |

MCP details:

- Both tools need the `projects:read` scope and are read-only.
- `fabric_get_project_overview` returns the accepted Overview: Brief, goals with state and horizon, Feature Snapshot, Tech Stack and Project Types with state, the mode, whether a refresh is in progress, last-refresh details, section outcomes and the undecided count. An item with an undecided flag shows that state; the flag's content, rationale and evidence are not returned.
- `fabric_list_project_overview_recommendations` also requires the credential creator's current permission to decide. It returns the undecided, superseded and outdated recommendations that person would see in the portal. Roadmap item and project management record evidence also needs `features:read`; without it that evidence is restricted and the recommendation's text is withheld.
- No tool starts a refresh, decides a recommendation or edits an item.

## Audit

| Action | When | Metadata |
|---|---|---|
| `project.overview.refresh_started` | a refresh starts | run id, mode, whether the mode was a one-time override |
| `project.overview.recommendations_decided` | a decide call reaches at least one decision | `changedFields` (legacy fields rewritten, and `description` when a Brief was accepted); per recommendation: decision, outcome, section, item, classification, edited, confirmed as current; never a proposed or edited value |
| `project.overview.refresh_mode_changed` | the default mode changes | previous and new mode |
| `project.updated` | an item is added, edited, classified, given a horizon or removed | `overviewItem` (item, section, change, classification or horizon, whether the legacy field was rewritten); `changedFields` names the legacy field only when it was rewritten |

A change that alters nothing records no audit row.
