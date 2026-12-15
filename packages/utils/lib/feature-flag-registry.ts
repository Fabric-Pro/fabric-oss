/**
 * Registry of UI-editable feature flags, and the pure resolution rule.
 *
 * Deliberately curated rather than derived from the FABRIC_FEATURE_* env-var
 * names: the flags are not uniform (opt-in default-OFF vs kill-switch
 * default-ON, and several gate Temporal crons where a runtime flip has
 * workflow-replay implications). Registering a flag here is the deliberate act
 * of declaring it safe to toggle at runtime.
 *
 * This module is pure — no database, no caching, no I/O. That keeps the
 * precedence rule trivially testable and lets `@repo/database` layer the
 * storage on top without a circular dependency.
 */
import { parseOptInFlag } from "./feature-flag";

export interface FeatureFlagDefinition {
	/** Short human label for the admin UI. */
	label: string;
	/** One sentence on what turning this on does. */
	description: string;
	/** Environment fallback, or null for flags resolved only from DB overrides. */
	envVar: string | null;
	/** Value when neither an override nor the env var is set. */
	default: boolean;
	/** Optional risk note surfaced in the admin UI. */
	note?: string;
	/**
	 * Whether this flag may be overridden per organization. Opt-in rather than
	 * universal: a global rollback lever such as UNIFIED_AGENT_INTERFACE has no
	 * meaningful per-organization variant, and offering one in the admin UI
	 * would be actively misleading about what the switch does.
	 */
	orgScopable?: true;
	/**
	 * Feature-defaults generation in which this default-OFF flag was promoted
	 * to ON for new installations, per docs/deployment/feature-flag-maturity.md.
	 * An installation resolves it ON only when it was first initialized at this
	 * generation or later, so an upgrade never changes an existing deployment.
	 */
	matureSince?: number;
}

export const FEATURE_FLAG_REGISTRY = {
	FEATURE_FLAG_RETENTION: {
		label: "Feature flag retention",
		description:
			"Shows cleanup prompts and disable warnings for long-lived feature flags.",
		envVar: "FABRIC_FEATURE_FLAG_RETENTION",
		default: false,
		note: "Fabric keeps tracking deployment-wide overrides while this switch is off.",
	},
	OPENAPI_SPEC_CONTEXT: {
		matureSince: 2,
		label: "OpenAPI/Swagger specs as project context",
		description:
			"Indexes an uploaded API spec by endpoint and model, so the assistant knows the API's contract when planning an integration against it.",
		envVar: "FABRIC_FEATURE_OPENAPI_SPEC_CONTEXT",
		default: false,
		note: "Fizzy #2236. Off = a .json/.yaml spec is chunked by character window exactly as before, so rollback is a flag flip with no redeploy and no migration. Already-ingested specs keep the chunks they have until re-embedded, so flipping this on for an existing project needs a re-embed to take effect.",
	},

	PROJECT_READINESS: {
		matureSince: 2,
		label: "Project readiness checklist",
		description:
			"Shows a phase-aware readiness panel on every project page, listing the setup items a project still needs before Fabric can work well on it.",
		envVar: "FABRIC_FEATURE_PROJECT_READINESS",
		default: false,
		note: "Fizzy #2165. Off means neither the indicator nor the panel renders and no readiness is computed; the stored manual states (snoozed / not applicable / help requested) are left untouched, so flipping it back on restores them exactly. Readiness itself never blocks anything. The one action this flag does gate is adding a link context source: on, the Add Context dialog requires the source to be classified, because the Knowledge Base item reads that classification and nothing could satisfy it otherwise. Off, the link flow is exactly as it was.",
	},
	PERSONAL_MEETINGS: {
		label: "Personal meetings in Meeting Digest",
		description:
			"Adds the All Meetings filter. Personal transcripts are never stored.",
		envVar: "FABRIC_FEATURE_PERSONAL_MEETINGS",
		default: false,
		note: "Privacy-sensitive (#1899). Personal calendar data is fetched per-view and never persisted.",
	},
	PERSONAL_INSIGHTS_CACHE: {
		label: "Remember personal meeting summaries on this device",
		description:
			"Lets a user opt in to caching their own personal meeting summaries in browser storage, so re-opening one is instant and costs no tokens.",
		envVar: "FABRIC_FEATURE_PERSONAL_INSIGHTS_CACHE",
		default: false,
		note: "Privacy-sensitive (#2104). Browser-local only — nothing is stored server-side, so the #1899 no-persistence guarantee is unaffected. Separate from PERSONAL_MEETINGS so the cache can be rolled back without disabling personal meetings.",
	},
	MEETING_CONTEXT_IMPORT: {
		label: "Import a personal meeting into project context",
		description:
			"Lets a user deliberately add one of their own meeting transcripts to a project, where it becomes ordinary project context.",
		envVar: "FABRIC_FEATURE_MEETING_CONTEXT_IMPORT",
		default: false,
		note: "Privacy-sensitive (#2170). This is the ONLY path that stores personal meeting content server-side, and it does so only on an explicit, confirmed user action — everything else in the personal lane stays never-persisted (#1899). Separate from PERSONAL_MEETINGS so it can be withdrawn without taking the read-only personal lane down with it. Turning it off blocks new imports; contexts already imported remain, and are deleted from the project's Context tab like any other source.",
	},
	MEETING_AGENDA: {
		matureSince: 2,
		label: "Pre-meeting agenda generation",
		description:
			"Shows upcoming meetings in the Meeting Digest and lets project admins generate an AI agenda for them.",
		envVar: "FABRIC_FEATURE_MEETING_AGENDA",
		default: false,
		note: "Gates both the upcoming-meetings list (#1901a) and agenda generation (#1901). An upcoming list with no agenda button is a half-feature, so they share one flag.",
	},
	MEETING_ACTION_ITEM_LINKING: {
		matureSince: 2,
		label: "Link meeting action items to work items",
		description:
			"Matches action items in a meeting digest to related features and bugs, and shows the links on both sides.",
		envVar: "FABRIC_FEATURE_MEETING_ACTION_ITEM_LINKING",
		default: false,
		note: "Spends embedding + LLM tokens the first time each meeting is opened (#1902). Off means no matching runs and nothing renders; links already stored are left untouched, so re-enabling restores them.",
	},
	PROJECT_SHORTCUTS: {
		matureSince: 2,
		label: "Quick-access project shortcuts in navigation",
		description:
			"Shows up to three project shortcuts under the Projects nav item — favorites first, remaining slots filled by most recently visited.",
		envVar: "FABRIC_FEATURE_PROJECT_SHORTCUTS",
		default: false,
		note: "Nav-level change (#1694). Visit timestamps are recorded whether or not this is on, so flipping it reveals a populated list rather than an empty one. A visit timestamp is one overwritten marker per user-project pair, not a history of opens; it is retained for as long as both the user and the project exist and is removed when either is deleted. Turning this off leaves the stored columns untouched and re-enabling restores the feature intact.",
	},
	PROJECT_FAVORITES: {
		matureSince: 2,
		label: "Favorite a project",
		description:
			"Adds the star control on the projects list and the project header, letting a user pin projects to the top of their shortcuts.",
		envVar: "FABRIC_FEATURE_PROJECT_FAVORITES",
		default: false,
		note: "Separate from PROJECT_SHORTCUTS (#1694) so the favorite write surface can be rolled back without disabling the shortcuts, which work from recency alone. Off hides the control everywhere; favorites already stored are left untouched and still order the shortcuts.",
	},
	UNIFIED_AGENT_INTERFACE: {
		label: "Unified agent interface",
		description:
			"Serves the consolidated agent chat — one surface reachable as a floating drawer or a full page, with a simple and an advanced mode — in place of the separate Nexus and Loom pages.",
		envVar: "FABRIC_FEATURE_UNIFIED_AGENT_INTERFACE",
		default: true,
		note: "Default-ON and deliberately temporary (#2040). It is a rollback lever, not a phased rollout: nobody is staged onto the old path and there is no cohort logic, so the flag exists purely so a regression is one setting away from reverted rather than a revert of a very large change. Off restores the previous surfaces; conversations are written to the same tables either way, so flipping it in either direction never strands a thread. Remove it, and the superseded surfaces, once the unified interface has been stable in production for a release or two — while it lives, both code paths must be kept working, which is exactly the duplication this consolidation exists to end.",
	},
	NEWSLETTER_APPROVAL_CHAT: {
		label: "Release-notes review alerts in chat",
		description:
			'Posts the "release notes await review" alert to each project\'s configured Teams and Slack channels, beside the in-app bell and the reviewer email.',
		envVar: "FABRIC_FEATURE_NEWSLETTER_APPROVAL_CHAT",
		default: true,
		note: "Fizzy #2203. Nothing is posted for a project that has selected no channels — the per-project channel picker in Newsletter settings is the real opt-in, and this flag only decides whether that picker is honoured. Two consequences follow from the default being ON. From the first APPROVAL row an environment writes, rolling that environment's worker back to a build predating the delivery kind is unsafe: those older ledger queries key without it and will clobber or miscount the row, and no schema change undoes that — forward-fix only. And because the default is ON rather than OFF, an override table that cannot be read resolves this flag back ON rather than off, so turning it off here is not durable against a fault in the override table itself. Read only in a Temporal activity, never in workflow code (determinism).",
	},
	ROLE_TAG_ENFORCEMENT: {
		label: "Require a role/function tag",
		description:
			"Blocks the app with a modal until a user has set at least one default role/function tag, and asks members to confirm their role the first time they open a project.",
		envVar: "FABRIC_FEATURE_ROLE_TAG_ENFORCEMENT",
		default: false,
		note: "Fizzy #2264. On, any user with no default role/function tag is blocked by an undismissable modal until they set one — including users who previously chose 'Don't ask again', whose opt-out this deliberately ignores. Off restores the previous dismissible prompt exactly; no data is written or removed either way. Rollback is this switch: a page load or an explicit reload both re-read the flag through the same ~10s server-side flag cache, so either clears a client within ~10s of an admin's change — a reload is not instant, it's bound by that same cache. An already-open gate on an active tab clears within ~40s (that ~10s cache plus the gate's 30s kill-switch poll).",
	},
	PUBLISHING_INBOX: {
		label: "Publishing Suite Inbox",
		description:
			"Replaces the unfiltered publishing topic list with a two-section Inbox — Recently Modified and Suggested — whose rows expand, carry per-user read state, and can be snoozed.",
		envVar: "FABRIC_FEATURE_PUBLISHING_INBOX",
		default: true,
		note: "Fizzy #2265. This is a UI switch: off renders the previous flat list exactly, with no redeploy and no migration. The two write procedures are deliberately NOT behind it — gating them here would mean turning this off strands every snoozed topic, because the un-snooze call would be rejected by the same switch that hid the button. Consequences differ by field and both are intended. Read markers are inert when off, since nothing renders them. Snooze is not: the status chips already exclude snoozed topics and the Snoozed chip already exists, both from the earlier slice and both independent of this flag, so a topic snoozed while this was on stays hidden from the status chips afterwards and is found under the Snoozed chip. Nothing becomes unreachable. Separately, the earlier slice's migration is not gated by this flag and does not reverse: previously deferred topics were moved to Suggestion when it shipped, whatever this is set to. Default ON since the whole of 1D was exercised on staging with it enabled — both sections, read state, all three snooze presets with a rationale, and the decline rationale. Nothing sets this flag's env var in any deployed environment, so this default is what governs there; a deploy can still force it off through the env var, and this switch beats both. One consequence of ON rather than OFF: getFlagOverrides swallows a read error from the override table and returns an empty map, so a fault in that table specifically resolves this flag back ON rather than off, and an admin's OFF is not durable against it.",
	},
	LIVING_DOCS_REFRESH: {
		label: "Living Documents auto-refresh (rollout)",
		description:
			"Whether members can see and use scheduled auto-refresh on a document — the masthead control and the four enrolment procedures.",
		envVar: "FABRIC_FEATURE_LIVING_DOCS_REFRESH_ROLLOUT",
		default: false,
		note: "Fizzy #2210. This is the ROLLOUT switch, deliberately NOT the same gate as LIVING_DOCS_REFRESH_SWEEP. Before this entry existed the rollout lived in a build-time client variable (NEXT_PUBLIC_FABRIC_FEATURE_LIVING_DOCS_REFRESH) that could never change at runtime, while the API tier read a different variable with a different parser — two readers of one capability that nothing kept in agreement. Note what that did and did not cause: when the reported failure was investigated both variables were set true, so the drift was possible rather than actual, and it does not explain that report. It is fixed because a gate that CAN disagree with itself will, not because it did. One runtime-resolved reader now drives the control and the four procedures together. Off: the control does not render and the procedures reject as NOT_FOUND; enrolment rows and any stored proposal survive untouched, so turning it back on restores the previous state with no migration. The env var is a NEW name on purpose — the old FABRIC_FEATURE_LIVING_DOCS_REFRESH is the sweep kill switch and is true in every environment, so inheriting it here would have silently launched the feature on deploy.",
	},
	LIVING_DOCS_REFRESH_SWEEP: {
		label: "Living Documents auto-refresh (sweep kill switch)",
		description:
			"Whether the hourly sweep may run and an in-flight refresh may commit. The brakes, not the accelerator.",
		envVar: "FABRIC_FEATURE_LIVING_DOCS_REFRESH",
		default: false,
		note: "Fizzy #2210. Carries the ORIGINAL env var and the original meaning: TRUE in every environment, prod included, because it is the kill switch rather than the rollout. The sweep re-reads it immediately before it writes, so setting it false stops an unattended AI mid-run without a redeploy (ADR-009 consequence 2). Registered here so that stop is now also reachable from the admin console instead of only a redeploy. Kept separate from LIVING_DOCS_REFRESH so an operator can hold 'not rolled out' and 'brakes armed' at the same time — collapsing them would mean enabling the rollout also arms every enrolled document's sweep in the same action. The registry default is false; deployments that want the brakes armed set the env var, which every current environment already does.",
	},
	QUESTION_ASSIGNMENT: {
		matureSince: 2,
		label: "Assign people to open maturation questions",
		description:
			"Adds a people-picker, @mentions and an assignee status tally to a feature's open questions, so a question that needs someone else's input can be routed to them and they are notified.",
		envVar: "FABRIC_FEATURE_QUESTION_ASSIGNMENT",
		default: false,
		note: "Fizzy #1751. Off renders the questions panel exactly as before — no picker, no avatars, no tally, and the answer box is the plain textarea with a single Answer button. Answering and auto-resolution are untouched either way, so this is a pure UI/notification switch with no migration to reverse. Resolved SERVER-side in getEditorState and gated by the absence of `questionAssignees` in the payload: there is deliberately no client-side flag read, because a NEXT_PUBLIC_ mirror is inlined at build time and would put the kill switch back behind a redeploy. Turning it off leaves existing assignment rows in place, so flipping it on again restores them exactly; while off they are simply never read and no notification is emitted.",
	},
	PUBLISHING_SUITE: {
		label: "Publishing Suite",
		description:
			"Offers the Publishing Suite — the daily topic-suggestion sweep and the topic list, settings and deep-link pages that go with it.",
		envVar: "FABRIC_FEATURE_PUBLISHING_SUITE",
		default: false,
		orgScopable: true,
		note: 'Registered so the rollout can be scoped to named organizations rather than to a whole deployment. The env var it names is unchanged and still seeds this flag, so every existing environment resolves exactly as it did before this entry existed. Off is the safe direction here: the registry default is false, and an unreadable override table degrades to "no overrides", which sends this flag to its env/default value rather than on. An organization with no row INHERITS rather than being denied — the row stores a value precisely so an organization can also be explicitly excluded from a globally-enabled feature, which a bare membership entry could never express. Turning this ON here (the instance-wide override, not a per-organization one) is a real spend switch: it starts the daily topic sweep for every organization that has no explicit disabled row, and opens the manual "Scan for topics" route for every one of their projects immediately, regardless of cadence. It is a VISIBILITY switch as well as a server one: the client availability ceiling now resolves at runtime, so this value reaches the browser through the organization layout\'s flag provider and decides the project Publishing tab, the Publishing section of project settings, and the Get started drawer entry and page tour — a change here alters what users see on their next page load, with no redeploy. Do not read it in workflow code: resolve it in an activity and pass the result in, so that flipping it cannot make a replayed workflow non-deterministic.',
	},
	PUBLISHING_SUITE_BETA_LABEL: {
		label: "Publishing Suite — beta label",
		description:
			"Marks the Publishing Suite as work in progress: a Beta label on the project tab and on the list page heading.",
		envVar: "FABRIC_FEATURE_PUBLISHING_SUITE_BETA_LABEL",
		default: true,
		note: 'Fizzy #2348. A pre-GA marker, not a gate. It decorates the Publishing Suite tab and page heading and changes nothing else — access is governed by PUBLISHING_SUITE alone, so turning this off never grants or removes anything, and turning it on never reveals the feature to an organization that does not already have it. Default ON because the feature reaches its first organizations while it is still work in progress; turn it OFF here at general availability, which is a console change rather than a deploy. Nothing sets its env var in any deployed environment, so this default is what governs there; a deployment can still force it either way through the env var, and an override here beats that. Deliberately NOT orgScopable: "is this feature finished" is a property of the deployment, not of a tenant, and a per-organization variant would let one organization be told the feature is finished while another is told it is not. One consequence of defaulting ON: getFlagOverrides swallows a read error from the override table and returns an empty map, so a fault there resolves this back ON rather than off, and an admin\'s OFF is not durable against it — the same trade PUBLISHING_INBOX makes, and harmless in the same way, because the worst case is a label that should have gone away.',
	},
	MEETING_SYNC_CONTROLS: {
		label: "Meeting sync controls",
		description:
			"Adds a non-destructive Stop syncing action to linked meetings, and restricts unlinking a meeting or channel to project admins and owners.",
		envVar: "FABRIC_FEATURE_MEETING_SYNC_CONTROLS",
		default: false,
		note: "Fizzy #2355. This flag gates a capability REMOVAL, which is why it is registered here rather than read from the env: with it on, an EDITOR can no longer unlink a meeting or a monitored channel, and a kill switch that needs a redeploy is not a kill switch. Off restores today's floor exactly — unlink stays on PROJECT_UPDATE and the row renders the single unlink button — and any meeting already stopped keeps its deactivatedAt untouched, so flipping it back on restores that state. Linking is deliberately NOT gated either way: a team member may need to add a meeting the owner was not in.",
	},
	SIMPLIFIED_PROJECT_CREATION: {
		matureSince: 2,
		label: "Simplified project creation",
		description:
			"Serves a single-step new-project form — title, description, phase and, for Discovery/Planning, an expected development start date — in place of the five-step setup wizard.",
		envVar: "FABRIC_FEATURE_SIMPLIFIED_PROJECT_CREATION",
		default: false,
		orgScopable: true,
		note: 'Fizzy #2247. A rollback lever, not a phased migration: the five-step wizard is left intact behind this switch, so off restores it exactly, with no redeploy and no migration. Deliberately NOT ANDed with PROJECT_READINESS even though the readiness checklist is what replaces the removed steps as the guidance surface — nothing in the simplified path reads readiness (the panel mounts above the project tab bar on its own), so the dependency is one of rollout order rather than of code, and a code AND would make this switch read "on" while the behaviour was off because readiness had been toggled for an unrelated reason. Turn readiness on first; a deployment that turns this on without it gets a form whose follow-up guidance is missing, which is degraded rather than broken, because every field the wizard collected has a post-creation home in project settings. Drafts are unaffected in both directions: the simplified form autosaves through the same saveDraft procedure and resumes an existing DRAFT by its stored draftKey, so a draft started under either path is resumable under the other. What this switch does NOT reach: the wizard remains the only way to run codebase analysis or generate a document set at creation time, so while it is on those two actions are unavailable to a new project — deliberate, and the reason the wizard is not deleted here.',
	},
	CLI_CONNECTION_NUDGE: {
		matureSince: 2,
		label: "CLI connection nudge",
		description:
			'Shows the CLI-connection prompt on a project, and the "Organization connected over MCP" readiness row, when nothing in the project\'s organization is reaching Fabric over MCP.',
		envVar: "FABRIC_FEATURE_CLI_CONNECTION_NUDGE",
		default: false,
		orgScopable: true,
		note: 'Fizzy #2457. A rollout gate, not a kill switch: it decides whether the two CLI-connection surfaces — the project prompt and the "Organization connected over MCP" readiness row — exist at all, and it is how they roll out one organization at a time. Off means absent rather than present-and-failing, and an unreadable override table degrades to the env/default value rather than on. The env var is a new name on purpose, shared with no other entry: LIVING_DOCS_REFRESH records what reusing one costs, since inheriting a name that is true in every environment would have launched that feature on deploy. orgScopable so a named organization can be enabled ahead of the rest; an organization with no row inherits rather than being denied. Deliberately NOT ANDed with PROJECT_READINESS, on the grounds SIMPLIFIED_PROJECT_CREATION already gives: both surfaces read the readiness payload, which is empty when readiness is off, so the coupling is structural and a code AND would only make this switch read "on" while the behaviour was off. The dependency is rollout order — readiness first, then this. PROJECT_READINESS is not itself orgScopable, so enabling one organization here presupposes readiness being on deployment-wide. No env template, deployment parameter or NEXT_PUBLIC_ mirror: a build-time mirror would put a runtime switch behind a redeploy.',
	},
	AI_ANSWER_RECOMMENDATIONS: {
		matureSince: 2,
		label: "AI-recommended answers to open questions",
		description:
			"Suggests up to four justified answers for each new open question in a feature's Summary & Questions tab, which a member can pick as-is or edit before saving.",
		envVar: "FABRIC_FEATURE_AI_ANSWER_RECOMMENDATIONS",
		default: false,
		orgScopable: true,
		note: 'Fizzy #2300. Replaces the SQL-only aiAnswerRecommendationsEnabled organization column, which nothing in the product could set. Every organization enabled on that column was carried over as a per-organization Enabled row by migration, unless a row for this key already existed, and the column is no longer read, so setting it by SQL after this change does nothing. Rows written for this key by hand before this entry existed were ignored until now and take effect with it. The flag is resolved for the organization that owns the project, and applies only to a request made in that organization; a request naming any other organization gets no recommendations. It covers feature and bug maturation questions only: Publishing Suite topic questions carry their own suggested answers, governed by PUBLISHING_SUITE. ON is a spend switch: each batch of newly extracted open questions costs a model call, plus a context retrieval, in every organization it covers. The instance-wide switch reaches EVERY organization that has no explicit per-organization row, which is a rollout to all tenants; the per-organization control enrols one organization at a time, and a per-organization Disabled beats an instance-wide Enabled. OFF stops generation AND hides suggestions already stored on open questions, in the feature editor and the Decision Log API alike, along with the "Auto-propose answers" switch; while ON, that per-feature switch still applies on top. The env var is a new name that no deployment sets, so the registry default governs until it is changed here. An unreadable per-organization override table falls back to the instance-wide value, then to the env var and the default, so it resolves off unless the instance-wide switch is ON. Rollback: a build older than this entry ignores this switch and reads the old column again, so an organization enabled only through this switch loses the feature and a column-enabled organization disabled here regains it. Resolve it only in API code, never in workflow code.',
	},
	CAPABILITY_GATING: {
		label: "Dependency-aware capability gating",
		description:
			"Shows on a setup-dependent action why it cannot run yet and what would unlock it, instead of letting it fail when someone presses it.",
		envVar: "FABRIC_FEATURE_CAPABILITY_GATING",
		default: false,
		orgScopable: true,
		note: "Fizzy #1930. Gates the server-side gate resolution AND the fail-closed assert every mutating procedure makes before it acts — deliberately not the client render alone. That pairing is what makes rollback work: a flag that gated only rendering would leave an action blocked while it was on still blocked after it was turned off, because the assert would go on refusing what nothing on the page was left to explain. Off means every gated surface behaves exactly as it does today — no gate is resolved, no assert is thrown, nothing is hidden or disabled. Deliberately NOT tied to PROJECT_READINESS, and the independence is stronger than the one SIMPLIFIED_PROJECT_CREATION and CLI_CONNECTION_NUDGE record: those two read the readiness payload, so their coupling is structural and only a code AND was rejected. This feature never reads readiness at all — not an item state, not a level, not its evidence — because a snoozed item is a person saying 'stop asking', not the dependency appearing, and it must never unlock anything. The two answer different questions: readiness asks whether a project has been set up, gating asks whether a capability can run right now, and either ships without the other. Nothing about a gate is stored; the one persisted thing is a warning suppression, which is left untouched when this goes off, so flipping it back on restores them exactly.",
	},
	ROADMAP_RECOMMENDATIONS: {
		matureSince: 2,
		label: "Roadmap feature recommendations",
		description:
			"Lets a member ask Fabric to recommend a batch of Features from the project's context and live Roadmap, reviewed in the proposal inbox before anything is created.",
		envVar: "FABRIC_FEATURE_ROADMAP_RECOMMENDATIONS",
		default: false,
		orgScopable: true,
		note: "Fizzy #2204 and #2208. One flag for every recommendation entry point: the empty-state Recommend and Do Both cards, the mature Roadmap's Recommend menu item, and the server door that starts a recommendation run. Off means the entries are not rendered and the door answers NOT_FOUND, rather than present and failing. Always resolved with the organization that owns the project, and only in API code, never in workflow code. It is not capability-gating evidence: the gate says whether a recommendation can run well, this says whether the feature exists at all, and folding one into the other would make a rollback look like a missing dependency. Rollback: turn it off. Features already accepted from a batch stay, with their AI Recommended source.",
	},
	AI_RECOMMENDED_LIFECYCLE: {
		matureSince: 2,
		label: "AI-recommended item lifecycle",
		description:
			"Lets an editor protect a Feature accepted from a recommendation batch, or remove the batch's unprotected, untouched items in one step.",
		envVar: "FABRIC_FEATURE_AI_RECOMMENDED_LIFECYCLE",
		default: false,
		orgScopable: true,
		note: "Fizzy #2211. The rollback lever for Protect, Remove, the provisional-item guidance, the post-accept notice and the projects.aiRecommended.* procedures, which answer NOT_FOUND when it is off. Stamping an item's source and batch at creation is NOT gated, so turning this off and on again loses no durable fact. Resolved with the organization that owns the project, and only in API code. Hiding the Remove entry when no batch is eligible also needs CAPABILITY_GATING; with gating off the entry shows to anyone who may update work items, and the door refuses an empty batch on its own.",
	},
	TODO_LIST: {
		matureSince: 2,
		label: "Consolidated To Do list",
		description:
			"Adds a workspace-level To Do page that gathers meeting action items and manually created to-dos into one list, with snooze, an Unassigned bucket and assignment to people who have no account.",
		envVar: "FABRIC_FEATURE_TODO_LIST",
		default: false,
		orgScopable: true,
		note: "Fizzy #2340. This is a Rollout gate, not a Kill switch: off means the capability is absent — the navigation entry does not render, the page is unreachable, and the owner matcher writes nothing — rather than present and failing. It gates reads, writes and navigation together on purpose, so a surface can never render against a backend that refuses it. Turning it on does not populate history by itself: a meeting whose insights were already extracted does not re-extract, so nothing re-starts the owner matcher for it. The page catches those up rather than backfilling — opening it calls `todos.catchUp` (packages/api/modules/todos/procedures/catch-up.ts), which starts the matcher for the meetings of projects the viewer can reach whose `todosMatchedAt` is unset or whose `todoMatchVersion` is superseded. That call is capped per open and ordered newest meeting first, so a long history drains over several opens instead of all at once, and to-dos appear as each run finishes rather than in the same response. Turning it off again leaves rows already written in place; they simply stop being read. The non-member contact register in Members settings is deliberately outside this gate, because a contact outlives the page that motivated it.",
	},
	LINEAR_INTEGRATION: {
		label: "Linear integration",
		description:
			"Shows the Linear integration across Workflow Builder, MCP servers, and Data Connections.",
		envVar: "FABRIC_FEATURE_LINEAR_INTEGRATION",
		default: false,
		orgScopable: true,
		note: "Fizzy #2628. Hides Linear from integration catalogs and pickers while keeping underlying code and configurations intact.",
	},
	GLOSSY_EDITION: {
		matureSince: 2,
		label: "Glossy Version Export",
		description:
			"Lets a project editor turn a Proposal or Business Case into a stakeholder-ready Glossy edition — internal scaffolding relocated, executive text, branded data-faithful visuals — without changing the source document.",
		envVar: "FABRIC_FEATURE_GLOSSY_EDITION",
		default: false,
		orgScopable: true,
		note: "Fizzy #2589. This is the ONLY switch for the feature — there is no kill switch, because a build writes only Glossy-owned rows and never the document or retrieval, and the prepare step re-reads this gate before every build (KTD20). Off: the Glossy page returns 404, every procedure returns NOT_FOUND, an in-flight build is left to finish (its writes are already isolated), and any edition already built lies dormant rather than being torn down. Enable it for an organization only after BOTH the web deployment and the `glossy-edition` Temporal worker have rolled out — the build runs on its own task queue, and an organization gated on with no worker listening would claim builds that never start.",
	},
	PARLUME_MEETINGS: {
		label: "Parlume meeting agent",
		description:
			"Lets project administrators invite a project-bound Fabric Agent to a Teams meeting by link.",
		envVar: "FABRIC_FEATURE_PARLUME_MEETINGS",
		default: false,
		orgScopable: true,
		note: "Default-off preview. The API verifies the project, agent binding and operator-managed media bridge before it creates a bot, so enabling this flag alone never starts a meeting or creates an idle service.",
	},
	COMPANY_CONTEXT: {
		label: "Company context",
		description:
			"Lets an organization maintain sources about itself that Proposal and Business Case generation retrieve alongside the project's own context.",
		envVar: "FABRIC_FEATURE_COMPANY_CONTEXT",
		default: false,
		orgScopable: true,
		note: "Fizzy #2719. One switch for the company context page, retrieval and the empty-context notice together; off, all three are absent. Turning it off keeps every source and vector, and scheduled company crawls exit without calling the crawler; turning it back on restores everything. Roll out through the per-organization override so the web tier and the Temporal worker read the same value, and enable an organization only after BOTH the web deployment and the worker rollout have fully completed — workers polling the company context task queue are live and no older worker still polls project-documents. On a worker rollback, turn it off.",
	},
	CHATGPT_PLAN: {
		label: "ChatGPT plans as AI providers",
		description:
			"Lets a member connect their own ChatGPT plan with `fabric connect chatgpt` and run their own interactive AI work on it instead of the organization's provider, and lets organization admins share ChatGPT plan accounts for the organization's background jobs and members without a plan.",
		envVar: "FABRIC_FEATURE_CHATGPT_PLAN",
		default: false,
		orgScopable: true,
		note: "Fizzy #2939. Self-hosted deployments only: keep this off on the hosted SaaS until OpenAI confirms that plan sign-ins may be used by a multi-user hosted service. Enable it per organization only, never through the instance-wide switch, which would reach every organization without a row of its own. On, a member who has connected a plan and turned it on for this organization has their own interactive calls (feature enhancement, chat, document generation they start, the LangGraph agents) sent to their plan; embeddings and every background or scheduled job stay on the organization's provider. Off, nothing routes to a plan and the settings section is hidden, while stored connections and per-organization choices are kept, so turning it back on restores them exactly. It also gates the organization's shared accounts (Fizzy #2770, formerly a second flag, CHATGPT_PLAN_POOLING): nothing routes to one until an organization owner has accepted the sharing terms, and then every account an admin set to serve does; off, every pool procedure answers NOT_FOUND and the accounts and policy are kept. Resolve it in API code and activities, never in workflow code.",
	},
	PROPOSAL_ARTIFACT: {
		label: "Proposal artifact",
		description:
			"Generates a Proposal as one client-ready Main Document that appears section by section with its visuals, followed by a separate Internal Analysis that only organization members can read, on a document page with Main Document, Internal Analysis and Style tabs.",
		envVar: "FABRIC_FEATURE_PROPOSAL_ARTIFACT",
		default: false,
		orgScopable: true,
		note: "Fizzy #2801. The rollout gate for the Proposal artifact, read for the project's OWNING organization, never the session's. Off, Proposals keep today's Draft and Glossy flow, the document page is unchanged, and every Internal Analysis and Style procedure answers NOT_FOUND; documents, analyses and styles already written are kept, so turning it back on restores them. The recipient brand and Brand kit procedures accept this gate or GLOSSY_EDITION; every other Glossy procedure still needs GLOSSY_EDITION. The worker reads the gate once at the start of each generation, so a run already under way keeps the flow it started with. Enable it per organization only, after BOTH the web deployment and the Temporal worker rollout have completed and the client-only Main prompt action is bound: an organization gated on with nothing bound has its Proposal generation refused. Business Case and every other document type are unaffected. Resolve it in API code and activities, never in workflow code.",
	},
	DOCUMENT_ROOM_CONVERGENCE: {
		label: "Collaborative editor room convergence",
		description:
			"Keeps a collaborative editor room on the saved document: after a generation or another server write, open editors bring the room to the saved body, and every save from the room names the version and body it was based on, so an older body can never be saved over a newer one.",
		envVar: "FABRIC_FEATURE_DOCUMENT_ROOM_CONVERGENCE",
		default: true,
		orgScopable: true,
		note: "Fizzy #2946. Default-ON rollback lever, read for the project's OWNING organization. Off, the editor behaves as before it: no room stamp, no convergence, saves send no base (except an accepted AI change on a client-document Proposal, which still sends the editor's own loaded base), and the server requires no base from a client-document Proposal; on, a Proposal save without a base (an editor bundle from before this change) is refused with a reload code, and other document types accept and log it. No data is migrated either way: the stamp lives in the room, so turning it back on resumes from the next save or server write.",
	},
	DECISION_REPLAY: {
		label: "Decision Replay capture",
		description:
			"Records the history of AI suggestions and their outcomes.",
		envVar: null,
		default: false,
		orgScopable: true,
		note: "Override-only: database capture triggers cannot read application environment variables. Resolution uses the organization override, then the global override, then false, matching lakehouse_export.capture_enabled. Application readers may cache overrides for up to 10 seconds; triggers read them at write time.",
	},
	COPILOTKIT_DURABLE_ASSISTANTS: {
		label: "Durable document, feature and topic assistants",
		description:
			"Runs the document, feature and topic assistants' turns as Temporal workflows on the worker, so closing the tab no longer stops a turn and reopening the page reattaches to it.",
		envVar: "FABRIC_FEATURE_COPILOTKIT_DURABLE_ASSISTANTS",
		default: false,
		orgScopable: true,
		note: "A rollout gate for the CopilotKit migration, removed when the migration's cleanup phase lands. Read on /api/copilotkit for the request's organization. Off, the assistants run inside the request on CopilotKit's in-memory runner exactly as before, with no Redis and no Temporal involved. On, a turn is a workflow on its own agui-runs queue whose events go through a Redis stream; when Redis, the workflow start or the worker's pickup fails, the turn still runs inside the request, so turning it on never leaves an organization without an assistant. Turning it off leaves turns already started running on the worker to their end, but a page opened afterwards no longer reattaches to them. Needs the web deployment to reach the same Redis as the worker. The assistants' stable conversation thread id is not behind this switch. The env var is a new name that no deployment sets, so the registry default governs. Resolve it only in API code, never in workflow code.",
	},
	COPILOTKIT_DIRECT_CHAT: {
		label: "Fabric AI Direct chat on the agent runtime",
		description:
			"Runs the Fabric AI Direct chat through the agent runtime, so a turn is saved by the server, Stop goes through the runtime, and reopening a conversation whose turn is still running reattaches to it.",
		envVar: "FABRIC_FEATURE_COPILOTKIT_DIRECT_CHAT",
		default: false,
		orgScopable: true,
		note: "A rollout gate for the CopilotKit migration, removed when the migration's cleanup phase lands. Read in the browser for the organization on screen and fixed when the chat mounts, so a flip takes effect on the next chat or page load. Off, the Direct chat streams from its own route and saves the conversation from the browser exactly as before. On, members whose role may create and update conversations use /api/agents/runtime; project guests and viewers stay on the Direct route either way, because the runtime saves the conversation server-side and refuses callers who may not. The runtime also refuses a new Direct turn while the flag is off for the organization (FEATURE_DISABLED); it still reconnects to, saves and stops a turn that started before the flag went off. The env var is a new name that no deployment sets, so the registry default governs.",
	},
	COPILOTKIT_ORCHESTRATOR_CHAT: {
		label: "Fabric AI Orchestrator chat on the agent runtime",
		description:
			"Runs the Fabric AI Orchestrator chat (the Advisor) through the agent runtime, so a turn is saved by the server, approvals and clarifying questions are answered through the runtime, and reopening a conversation whose turn is still running reattaches to it.",
		envVar: "FABRIC_FEATURE_COPILOTKIT_ORCHESTRATOR_CHAT",
		default: false,
		orgScopable: true,
		note: "A rollout gate for the CopilotKit migration, removed when the migration's cleanup phase lands. Read in the browser for the organization on screen and fixed when the chat mounts, so a flip takes effect on the next chat or page load; the runtime's Orchestrator engine also refuses a run, connect or stop for an organization it is off for. Off, the Orchestrator chat streams from its own route and saves the conversation from the browser exactly as before. On, members whose role may create and update conversations use /api/agents/runtime; project guests and viewers stay on the Orchestrator route either way, because the runtime saves the conversation server-side and refuses callers who may not. The env var is a new name that no deployment sets, so the registry default governs.",
	},
	COPILOTKIT_MULTI_AGENT_CHAT: {
		label: "Multi-agent turns in the Fabric AI Orchestrator chat",
		description:
			"Lets the Fabric AI page's Orchestrator chat send one message to two to four picked agents or models at once and show their answers side by side, as Nexus did.",
		envVar: "FABRIC_FEATURE_COPILOTKIT_MULTI_AGENT_CHAT",
		default: false,
		orgScopable: true,
		note: "A rollout gate for the CopilotKit migration, removed when the migration's cleanup phase lands. Works only together with COPILOTKIT_ORCHESTRATOR_CHAT: the multi-agent turn runs on the agent runtime's Orchestrator engine, which refuses it for an organization either switch is off for. Read in the browser for the organization on screen and fixed when the chat mounts. Off, the Orchestrator chat's picker keeps one agent or model, exactly as before. On, the full Fabric AI page's picker takes up to four, and a message with two or more picked starts one Orchestrator workflow per pick; the launcher drawer keeps one pick either way. The env var is a new name that no deployment sets, so the registry default governs.",
	},
	COPILOTKIT_LIBRARY_CHAT: {
		label: "Library document chat on the agent runtime",
		description:
			"Runs a library's Chat with Documents dialog through the agent runtime, so the answer streams in as the model writes it and its sources arrive with it.",
		envVar: "FABRIC_FEATURE_COPILOTKIT_LIBRARY_CHAT",
		default: false,
		orgScopable: true,
		note: "A rollout gate for the CopilotKit migration, removed when the migration's cleanup phase lands. Read in the browser for the organization on screen and fixed when the dialog mounts, so a flip takes effect on the next page load; the runtime's library-chat engine also refuses a run for an organization it is off for. A personal library is read under the organization on screen, as every runtime request runs in one; a viewer with no organization on screen stays on the old route. Off, the dialog asks /api/workspaces/chat and shows the whole answer at once, exactly as before. On, it streams from /api/agents/runtime with the same workspace access check, retrieval and search settings, prompt and billing, with three differences: each run counts against the caller's oRPC request budget; a dialog closed before the model is asked makes no model call (and bills no answer), where the route answered it anyway; and the route saves an organization workspace's chat and restores it the next time the dialog opens, where the runtime neither saves nor restores it. The env var is a new name that no deployment sets, so the registry default governs.",
	},
	COPILOTKIT_ATLAS_CHAT: {
		label: "Atlas codebase chat on the agent runtime",
		description:
			"Runs the Atlas tab's codebase chat through the agent runtime, with the same project, AI chat and capability checks, the same saved conversations and the same graph focus.",
		envVar: "FABRIC_FEATURE_COPILOTKIT_ATLAS_CHAT",
		default: false,
		orgScopable: true,
		note: "A rollout gate for the CopilotKit migration, removed when the migration's cleanup phase lands. Read in the browser for the organization on screen and fixed when the chat panel mounts, so a flip takes effect on the next page load; the runtime's atlas-chat engine also refuses a run for an organization it is off for. Only the single-repository chat moves; the System map chat stays on atlas.systemChat. Project guests, viewers and anyone with no organization on screen stay on the oRPC procedure, because the runtime evaluates AI chat permission in the organization on screen. Off, the panel streams from atlas.chat exactly as before. On, it streams from /api/agents/runtime under the conversation's own id, with the same checks, request budget, prompt, persistence, billing and audit rows, and these differences: AI chat permission is judged, as on atlas.chat, on the role in the organization the session names, and also in the organization on screen, which owns the project; a run the runtime refuses before the access checks, such as a spent request budget, writes no failure row; two tabs answering in the same conversation at once are refused with 'This chat is still answering.'; and an answer still streaming 270 seconds after the request began stops there and is saved as interrupted, because the runtime route ends a request at 300 seconds (atlas.chat's route allows 800). The env var is a new name that no deployment sets, so the registry default governs.",
	},
	COPILOTKIT_SIDEKICK_CHAT: {
		label: "Agent Builder Sidekick on the agent runtime",
		description:
			"Runs the Agent Builder Sidekick through the agent runtime, with the same access checks, model, tools and billing as its own route.",
		envVar: "FABRIC_FEATURE_COPILOTKIT_SIDEKICK_CHAT",
		default: false,
		orgScopable: true,
		note: "A rollout gate for the CopilotKit migration, removed when the migration's cleanup phase lands. Read in the browser for the organization on screen and fixed when the Sidekick panel mounts, so a flip takes effect on the next panel or page load; the runtime's agent-builder-sidekick engine also refuses a run for an organization it is off for. A viewer with no organization on screen stays on the old route. Off, the panel streams from /api/agents/sidekick/stream exactly as before. On, it streams from /api/agents/runtime; suggestion cards, form auto-apply and instruction accept are unchanged, and the route's access checks for an instance or a new agent run with the organization on screen as the named one: an instance of another organization is refused, and either needs a role there that may manage agent templates. Each run also counts against the caller's oRPC request budget. Nothing is saved either way. The env var is a new name that no deployment sets, so the registry default governs.",
	},
	COPILOTKIT_WEAVE_REFINE_CHAT: {
		label: "Weave plan refinement on the agent runtime",
		description:
			"Runs Create Plan's Refine request with AI chat through the agent runtime, so the assistant's reply streams in as the model writes it and the improved request is written into the form when it ends.",
		envVar: "FABRIC_FEATURE_COPILOTKIT_WEAVE_REFINE_CHAT",
		default: false,
		orgScopable: true,
		note: "A rollout gate for the CopilotKit migration, removed when the migration's cleanup phase lands. Read in the browser for the organization on screen and fixed when the form mounts, so a flip takes effect on the next page load; the runtime's weave-refine engine also refuses a run for an organization it is off for. A viewer with no organization on screen stays on the old procedure. Off, the form calls weave.plans.refine and shows each reply whole, exactly as before. On, it streams from /api/agents/runtime with the same per-user request limit (one budget shared with oRPC), project permission (AGENT_EXECUTE), organization match, organization and project access checks, prompt, parsing, usage recording and audit rows; a usage-limit or missing-provider refusal shows its own message rather than a wrapped refinement failure, and any other model failure a generic one. Nothing is saved either way. The env var is a new name that no deployment sets, so the registry default governs.",
	},
	COPILOTKIT_RESEARCH_RUNS: {
		label: "Deep Research runs on the agent runtime",
		description:
			"Runs the Fabric AI page's Deep Research mode through the agent runtime, so a research run is saved as a conversation, survives a reload or a closed tab, can be stopped, and its clarifying question is answered through the runtime.",
		envVar: "FABRIC_FEATURE_COPILOTKIT_RESEARCH_RUNS",
		default: false,
		orgScopable: true,
		note: "A rollout gate for the CopilotKit migration, removed when the migration's cleanup phase lands. Read in the browser for the organization on screen and fixed when the Fabric AI page mounts, so a flip takes effect on the next page load; the runtime's deep-researcher engine also refuses a run, connect or stop for an organization it is off for. Off, Deep Research streams from /api/agents/workflow-templates/stream and saves nothing, exactly as before. On, members whose role may create and update conversations use /api/agents/runtime with the stream route's membership check, and each run is saved as a Fabric AI conversation in Research mode; project guests and viewers stay on the stream route either way. Turning it off leaves runs already started running to their end, but the page no longer follows or reopens them in Research mode. The env var is a new name that no deployment sets, so the registry default governs.",
	},
	COPILOTKIT_CUGA_CHAT: {
		label: "CUGA generalist chat on the agent runtime",
		description:
			"Runs the CUGA generalist chat through the agent runtime, so its reply, reasoning, tool calls and artifacts arrive as agent-runtime events.",
		envVar: "FABRIC_FEATURE_COPILOTKIT_CUGA_CHAT",
		default: false,
		orgScopable: true,
		note: "A rollout gate for the CopilotKit migration, removed when the migration's cleanup phase lands. Read in the browser for the organization on screen and fixed when the chat mounts, so a flip takes effect on the next chat or page load; the runtime's cuga-generalist engine also refuses a run for an organization it is off for. Off, the chat asks /api/agents/a2a/send exactly as before. On, it asks /api/agents/runtime with the same SYSTEM-agent lookup, endpoint check, membership check, model and AI token; the reply still arrives whole, and a relay that runs past about four minutes ends with an error instead of being cut off. Two more differences: each run counts against the caller's oRPC request budget, and leaving the chat mid-reply ends the relay to the agent, where the route ran it to its end. Nothing is saved either way. The env var is a new name that no deployment sets, so the registry default governs.",
	},
	COPILOTKIT_DATA_ANALYST_CHAT: {
		label: "Data analyst chat on the agent runtime",
		description:
			"Runs the Data Analyst agent's chat page through the agent runtime, showing its tool calls and charts as they arrive.",
		envVar: "FABRIC_FEATURE_COPILOTKIT_DATA_ANALYST_CHAT",
		default: false,
		orgScopable: true,
		note: "A rollout gate for the CopilotKit migration, removed when the migration's cleanup phase lands. Read in the browser for the organization on screen and fixed when the chat mounts; the runtime's data-analyst engine also refuses a run for an organization it is off for. Off, the Data Analyst chat page keeps its CopilotKit chat on /api/copilotkit, unchanged. On, the page runs the agent through the agent runtime with the same service key, tenant headers and AI token: only organization members are served (project guests, whom the old chat served, are refused), a member may start 20 runs a minute and each run also counts against the caller's oRPC request budget, a run ends after 240 seconds (the old chat allowed 800), the browser's options, state and tools never reach the agent, remote images in replies are not loaded, and nothing is saved. The env var is a new name that no deployment sets, so the registry default governs.",
	},
	CREDENTIAL_MANAGER: {
		label: "Credential manager",
		description:
			"Shows the Credentials tab under Connections, where members save personal access tokens and API keys once and reuse them wherever something connects.",
		envVar: "FABRIC_FEATURE_CREDENTIAL_MANAGER",
		default: false,
		orgScopable: true,
		note: "Rollout gate for docs/adr/026-outbound-credentials-are-one-entity.md (phase 1). Off hides the tab and makes the credentials procedures refuse; no existing connection reads the new credential table yet, so turning it off strands nothing. Credentials saved while it was on stay stored, encrypted, and reappear when it is turned back on.",
	},
	CONTENT_AWARE_CHUNKING: {
		label: "Chunk content by content type",
		description:
			"Lets a project chunk each source by what it is (sections, list items, dated entries, speaker turns, table rows) instead of one project-wide window, once someone turns on Chunk by content type in its RAG settings.",
		envVar: "FABRIC_FEATURE_CONTENT_AWARE_CHUNKING",
		default: false,
		orgScopable: true,
		note: "Both this flag and the project's own Chunk by content type toggle must be on. Off, every source is chunked exactly as before, knowledge entries included (one vector, 24,000-character cut). Flipping it does not re-chunk anything: only saving a project's chunking settings does. Turning it off after projects were re-chunked keeps their existing points; new ingestion falls back to the project setting.",
	},
	REPORT_SUITE_V2: {
		label: "Project report suite",
		description:
			"Manages report templates and reports from a project's Reports tab, with guided report setup, visible and editable prompts, relative date ranges and readiness checks, and removes the separate report templates page.",
		envVar: "FABRIC_FEATURE_REPORT_SUITE_V2",
		default: false,
		orgScopable: true,
		note: "Gates the suite's user interface, and on the server: applying an organization's and a project's defaults to a new report, including ones already stored; saving to a template and publishing a template; one-click generation, sample reports and AI parameter suggestions; the checks that refuse a run before it starts; and an organization admin's reach to projects they hold no row on. Off, an organization creates reports as it did before. The report permission checks (system and public templates limited to platform admins; report changes limited to the owner, organization admins and owners, platform admins and project editors) apply with the flag off too, and so do the improvements to how a report's worker gathers its data, which reach every organization. Reports created on a project while it was on stay attached to that project when it is turned off, and keep the prompts and values they copied from its defaults.",
	},
	CLOUD_DRIVE_FOLDERS: {
		label: "Cloud drive document folders",
		description:
			"Lets a project editor connect OneDrive, SharePoint and Google Drive folders, each with a description, whose files Fabric imports as project context and keeps in step with the drive.",
		envVar: "FABRIC_FEATURE_CLOUD_DRIVE_FOLDERS",
		default: false,
		orgScopable: true,
		note: "Fizzy #2808. One gate for the document folder entry points and their Get Started copy, the document folder procedures (which answer NOT_FOUND while it is off) and the document folder sync. Enable an organization only after the Temporal worker that registers documentFolderSyncWorkflow is live. Off, the sync's listing activity reports that nothing is due, so the workflow waits rather than ends, and turning it back on resumes reads; connected folders and imported files are kept. Transcript folders are unaffected. Resolve it in API code and activities, never in workflow code.",
	},
	CROSS_PROJECT_AI_CONTEXT: {
		label: "Cross-project AI drafting",
		description:
			"Enables read-only drafting from two to six projects in the same organization in Fabric AI and Document Generator.",
		envVar: null,
		default: false,
		orgScopable: true,
		note: "Fizzy #2405. To enroll a test organization, open its Admin organization details, find Feature flags, and set Cross-project AI drafting to Enabled. The picker and draft route require an explicit organization override and ignore the deployment-wide value. The flag grants no project access.",
	},
	PROTOTYPE_SANDBOX: {
		label: "Prototype sandbox",
		description:
			"Lets a product owner generate a clickable, self-contained HTML prototype of a feature in the project's style, saved as a Page that project members can click through and comment on.",
		envVar: "FABRIC_FEATURE_PROTOTYPE_SANDBOX",
		default: false,
		orgScopable: true,
		note: "Fizzy #2611. One gate for the Generate prototype entry points, the prototype procedures (which answer NOT_FOUND while it is off) and the targeted code search the design-system document generator adds. Enable an organization only after the Temporal worker that registers prototypeRunWorkflow is live; without it a started run is never picked up. Off hides the entry points and refuses new runs; prototypes already generated stay as ordinary Pages. Resolve it in API code and activities, never in workflow code.",
	},
	PROJECT_OVERVIEW_REFRESH: {
		label: "Project Overview refresh",
		description:
			"Gives the Project Overview's Brief, Goals, Feature Snapshot, Tech Stack and Project Types a state for each item and lets project editors run a refresh whose AI recommendations they accept or reject.",
		envVar: "FABRIC_FEATURE_PROJECT_OVERVIEW_REFRESH",
		default: false,
		orgScopable: true,
		note: "Fizzy #2188. A rollout gate and a spend switch: each refresh costs several model calls and context retrievals. Off means absent rather than present and failing: the Overview renders as before it, its procedures answer NOT_FOUND, and items, refreshes and undecided recommendations are kept but never read, so turning it back on restores them, and a field edited while it was off wins. Prompts, agent inputs and coding-agent context that read the Overview fields receive accepted To Be items marked as planned (markPlannedOverviewFieldsForPrompt in @repo/database), resolved from this same flag; a new reader of those fields must be classified in the database package's reader-inventory ratchet. Turning the flag off after use stops that marking while accepted To Be items stay in the fields, so prompts read them as current again until it is turned back on. Enable it per organization, after both the web deployment and the Temporal worker rollout have completed. The env var is a new name that no deployment sets, so the registry default governs. Resolve it for the organization that owns the project, in API code and activities, never in workflow code.",
	},
	FABRIC_SELF_KNOWLEDGE: {
		label: "Fabric self-knowledge",
		description:
			'Tells the assistant what Fabric is, that an unqualified "Fabric" means this product, and to answer questions about Fabric from its public docs, so a question such as "what can Fabric do?" is answered rather than met with "which Fabric do you mean?".',
		envVar: "FABRIC_FEATURE_FABRIC_SELF_KNOWLEDGE",
		default: true,
		orgScopable: true,
		note: "Default-ON rollback lever. Off restores the prior behavior at every entry point it gates: no product hint in the Direct or Orchestrator system prompt, no Fabric rule for the Orchestrator's intake reviewer, and no docs search pre-registered in the Simple Mode (Orchestrator) loop. It also gates the source code index: off for an organization, fabric_search_docs with scope 'source' answers that the code cannot be searched there; off instance-wide, the worker's daily refresh of that index does nothing and the last loaded index is kept. It also gates fabric_search_docs's docs scope and routing: off for an organization, the docs search matches terms anywhere in a word with no product overview fallback, and tool search no longer routes questions such as 'what can Fabric do?' or 'how is Fabric implemented?' to fabric_search_docs, as before this feature; how-to questions still reach the docs search. Because the default is ON, a flag lookup that fails resolves ON, so an admin's OFF is not durable against a fault in the override table. Resolved in activities and in the gateway's fabric_search_docs handler, never in workflow code: the preload activity answers for the Orchestrator, which reads that recorded answer.",
	},
} as const satisfies Record<string, FeatureFlagDefinition>;

export type FeatureFlagKey = keyof typeof FEATURE_FLAG_REGISTRY;

/** Where a resolved value came from. Surfaced in the admin UI. */
export type FlagSource = "org-override" | "override" | "env" | "default";

export function isFeatureFlagKey(value: string): value is FeatureFlagKey {
	return Object.hasOwn(FEATURE_FLAG_REGISTRY, value);
}

export const FEATURE_FLAG_KEYS = Object.keys(
	FEATURE_FLAG_REGISTRY,
) as FeatureFlagKey[];

/**
 * Whether `key` may carry a per-organization override row.
 *
 * Lives here rather than at each call site for the same reason
 * {@link resolveFlag} applies the constraint internally: the resolver, the
 * admin write procedures and the admin UI all need the same answer, and a
 * check that disagreed in one of them would either offer a switch that does
 * nothing or refuse a row the resolver would have honoured.
 *
 * The explicit `FeatureFlagDefinition` annotation is required, not stylistic:
 * `orgScopable` is optional and most registry entries omit it, so the
 * indexed-access union `(typeof FEATURE_FLAG_REGISTRY)[FeatureFlagKey]` has
 * members without the property and a direct read fails to compile.
 */
export function isOrgScopableFlag(key: FeatureFlagKey): boolean {
	const definition: FeatureFlagDefinition = FEATURE_FLAG_REGISTRY[key];
	return definition.orgScopable === true;
}

/**
 * Every flag an organization may override, in registry order. The admin
 * per-organization panel renders exactly this list — deriving it here means a
 * flag becomes per-org configurable by declaring `orgScopable` and nothing
 * else, with no second list to keep in step.
 */
export const ORG_SCOPABLE_FLAG_KEYS =
	FEATURE_FLAG_KEYS.filter(isOrgScopableFlag);

/**
 * Feature-defaults generation stamped on a new installation. Generation 0 is
 * every installation initialized before mature defaults existed. Derived from
 * the registry so a promotion cannot ship without advancing it.
 */
export const FEATURE_DEFAULTS_GENERATION = Math.max(
	1,
	...FEATURE_FLAG_KEYS.map((key) => {
		const definition: FeatureFlagDefinition = FEATURE_FLAG_REGISTRY[key];
		return definition.matureSince ?? 0;
	}),
);

/** The override levels, named rather than positional. */
export interface FlagOverrides {
	/** Per-organization row. `undefined` means "no row", not "disabled". */
	org?: boolean;
	/** Instance-wide row. `undefined` means "no row", not "disabled". */
	global?: boolean;
	/**
	 * Feature-defaults generation this installation was initialized at.
	 * `undefined` (unknown) never applies a mature default.
	 */
	installGeneration?: number;
}

/**
 * Resolve one flag. Order is org override > global override > env var >
 * registry default — but the org level applies only to a flag whose
 * definition declares `orgScopable`; every other flag resolves as if no org
 * level were ever supplied.
 *
 * At BOTH override levels, `undefined` means "no row", which is distinct from
 * `false` ("an operator explicitly turned it off") — the latter must beat every
 * level beneath it, which is the whole point of the feature. An org-level
 * `false` therefore beats a global `true`, and that is the only way to exclude
 * one organization from a globally-enabled flag.
 *
 * The levels arrive as a named object rather than as two positional booleans:
 * two adjacent `boolean | undefined` parameters accept each other silently, and
 * getting them the wrong way round would resolve every organization against the
 * instance-wide value with no visible cause.
 */
export function resolveFlag(
	key: FeatureFlagKey,
	overrides: FlagOverrides,
	env: NodeJS.ProcessEnv = process.env,
): { enabled: boolean; source: FlagSource } {
	// Typed explicitly as `FeatureFlagDefinition` rather than left as the
	// indexed-access union `(typeof FEATURE_FLAG_REGISTRY)[FeatureFlagKey]`:
	// most entries never write `orgScopable` at all (it is optional), so that
	// union's members do not uniformly have the property and a direct
	// `FEATURE_FLAG_REGISTRY[key].orgScopable` fails to compile.
	const definition: FeatureFlagDefinition = FEATURE_FLAG_REGISTRY[key];

	// `orgScopable` is a constraint, not a label. A flag that does not declare
	// it has no meaningful per-organization variant — several are instance-wide
	// rollback levers — and an override row for one can only have arrived by a
	// direct write. Ignoring it here rather than at each caller is deliberate:
	// the client provider and the server gates both resolve through this
	// function, and a check in only one of them would let the UI and the
	// runtime disagree about the same row.
	if (overrides.org !== undefined && definition.orgScopable) {
		return { enabled: overrides.org, source: "org-override" };
	}

	if (overrides.global !== undefined) {
		return { enabled: overrides.global, source: "override" };
	}

	const raw = definition.envVar === null ? undefined : env[definition.envVar];
	if (raw !== undefined) {
		return { enabled: parseOptInFlag(raw), source: "env" };
	}

	return {
		enabled: resolveDefault(definition, overrides.installGeneration),
		source: "default",
	};
}

/**
 * The registry default for an installation: a flag promoted under the
 * maturity policy is ON only for installations initialized at or after its
 * promotion generation. An unknown generation applies no mature default.
 */
export function resolveDefault(
	definition: FeatureFlagDefinition,
	installGeneration: number | undefined,
): boolean {
	if (definition.default) {
		return true;
	}
	return (
		definition.matureSince !== undefined &&
		installGeneration !== undefined &&
		installGeneration >= definition.matureSince
	);
}
