import { config } from "@repo/config";
import { PERSONAL_AI_PROVIDERS_PATH } from "@saas/settings/lib/personal-ai-providers-path";
import {
	ActivityIcon,
	BarChart3Icon,
	BellIcon,
	BookOpenCheckIcon,
	BotIcon,
	BrainCircuitIcon,
	CalendarDaysIcon,
	ClipboardCheckIcon,
	ClipboardListIcon,
	ClockIcon,
	CodeIcon,
	CombineIcon,
	ContrastIcon,
	CreditCardIcon,
	FileTextIcon,
	FolderIcon,
	FolderKanbanIcon,
	HeartPulseIcon,
	HomeIcon,
	InboxIcon,
	KeyIcon,
	KeyRoundIcon,
	LayersIcon,
	LayoutDashboardIcon,
	LayoutPanelTopIcon,
	LinkIcon,
	ListTodoIcon,
	LockIcon,
	MapIcon,
	MegaphoneIcon,
	MicIcon,
	NetworkIcon,
	NewspaperIcon,
	PenToolIcon,
	PlugIcon,
	ReceiptIcon,
	RocketIcon,
	ScrollTextIcon,
	SearchIcon,
	ServerIcon,
	SettingsIcon,
	ShieldCheckIcon,
	SparklesIcon,
	TargetIcon,
	TimerIcon,
	TriangleAlertIcon,
	Users2Icon,
	WorkflowIcon,
} from "lucide-react";
import type { ComponentType } from "react";
import {
	anchorForProjectTab,
	ONBOARDING_ANCHORS,
	type ProjectTabId,
} from "./tour-steps";

/**
 * Single source of truth for the "Get started" drawer — a flag-aware overview
 * of every area of Fabric and its components. This is the SELF-DOCUMENTING
 * registry: the drawer, and the drift-guard test, both read it, so the guide
 * stays honest as the product changes.
 *
 * ── Keeping this up to date (enforced by CI) ──────────────────────────────
 * When you add / rename / remove a nav destination, project tab, or settings
 * page, update the matching entry here (and, for a "Show me" spotlight, its
 * `data-onboarding-target` anchor on the live component). Gate anything a
 * build-time feature flag can hide with `enabled`, and anything a
 * per-organization flag can hide with `runtimeGate` (see `GsRuntimeGates` —
 * the rendering component supplies the value). `drift.test.ts` fails when an
 * item's anchor no longer exists or a required area loses coverage. See the
 * "Get Started upkeep" rule in CLAUDE.md / AGENTS.md.
 */

// ── Build-time feature-flag resolution ────────────────────────────────────
// Opt-in flags (default OFF) use literal env reads so Next.js can inline them.
// A flag scoped to named organizations cannot live here — one build carries one
// value — so those entries carry `runtimeGate` instead and are resolved by the
// component that renders them. See `GsRuntimeGates` below.
const ATLAS_ENABLED =
	process.env.NEXT_PUBLIC_FABRIC_FEATURE_ATLAS === "true" ||
	process.env.NEXT_PUBLIC_FABRIC_FEATURE_CODE_UNDERSTANDING === "true";
const TEST_CASES_ENABLED =
	process.env.NEXT_PUBLIC_FABRIC_FEATURE_TEST_CASES === "true";
const PROMPTS_ENABLED = config.prompts.enabled;
const ACCOUNT_BILLING_ENABLED = config.users.enableBilling;

export type GsContext = "workspace" | "project" | "settings";

/** Which workspace an item applies to (settings differ personal vs org). */
type GsScope = "both" | "personal" | "org";

type GsHrefContext = {
	basePath: string;
	projectId?: string | null;
};

/**
 * Flag values the registry cannot resolve for itself.
 *
 * A `NEXT_PUBLIC_*` read is inlined at build time, so it can only carry one
 * answer per deployment. A flag scoped to named organizations needs a different
 * answer per request, so its entries name the gate here and the rendering
 * component supplies the value.
 *
 * Known limitation, deliberate. `AppWrapper` mounts the controller, and the
 * account routes (`app/(saas)/app/(account)/layout.tsx`) render it OUTSIDE the
 * `[organizationSlug]` layout — so there the value comes from the account-wide
 * provider in `app/(saas)/app/layout.tsx` (global override > env > default)
 * with no organization applied. There is no organization to apply at that
 * position, and the nearest substitute, `session.activeOrganizationId`, is
 * shared across tabs and is already documented as the wrong answer by the
 * billing gate in that same layout. It fails safe: the flag's registry default
 * is off, so unless an operator turns it on account-wide the drawer
 * under-reports on those routes and can never advertise the feature to a
 * member of an organization that was never enrolled.
 */
export type GsRuntimeGates = {
	/** `PUBLISHING_SUITE`, resolved for the viewer's organization. */
	publishingSuite: boolean;
	/** `TODO_LIST`, resolved for the viewer's organization (Fizzy #2340). */
	todoList: boolean;
	/**
	 * `GLOSSY_EDITION`, resolved for the viewer's organization (Fizzy #2589).
	 * Gates a single component of the Documents page tour, not a whole page:
	 * Glossy editions are reached from a document, not from a tab of their own.
	 */
	glossyEdition: boolean;
	/**
	 * `PROPOSAL_ARTIFACT`, resolved for the viewer's organization (Fizzy #2801).
	 * Hides nothing in the tour by itself: with it on a Proposal needs no
	 * Glossy edition, so it changes what the Glossy component says (see
	 * `GsPageComponent.gatedCopy`).
	 */
	proposalArtifact: boolean;
	/**
	 * `PARLUME_MEETINGS`, resolved for the viewer's organization. Gates the
	 * meeting assistant's settings page, which 404s where Parlume is off.
	 */
	parlumeMeetings: boolean;
	/**
	 * `CREDENTIAL_MANAGER`, resolved for the viewer's organization. Gates the
	 * Credentials tab under Connections, which is hidden where it is off.
	 */
	credentialManager: boolean;
	/**
	 * `REPORT_SUITE_V2`, resolved for the viewer's organization. On, reports
	 * are managed from each project's Reports tab: the sidebar Reports page
	 * and its tour go away (`hiddenWhen`), and the project tab's tour names
	 * its new sub-tabs (`gatedCopy`).
	 */
	reportSuite: boolean;
	/**
	 * `CLOUD_DRIVE_FOLDERS`, resolved for the viewer's organization (Fizzy
	 * #2808). Hides nothing: it adds OneDrive, SharePoint, Google Drive and
	 * Dropbox folders to what the Add Context component says (`gatedCopy`).
	 */
	cloudDriveFolders: boolean;
};

/**
 * Is this drawer item / page tour available to this viewer?
 *
 * `enabled: false` is absolute and is checked first: a build-time exclusion
 * cannot be reopened by a runtime gate. `hiddenWhen` then hides an entry a
 * per-organization flag replaces, and `runtimeGate` shows one only while its
 * flag is on. An entry with none of them is always available.
 */
export function isGsEntryEnabled(
	entry: {
		enabled?: boolean;
		runtimeGate?: keyof GsRuntimeGates;
		hiddenWhen?: keyof GsRuntimeGates;
	},
	gates: GsRuntimeGates,
): boolean {
	if (entry.enabled === false) {
		return false;
	}
	if (entry.hiddenWhen && gates[entry.hiddenWhen]) {
		return false;
	}
	if (entry.runtimeGate) {
		return gates[entry.runtimeGate];
	}
	return true;
}

export type GsItem = {
	/** Stable id (used for progress + drift test). */
	id: string;
	label: string;
	/** Smart, short, value-focused (best practice: keep it to a sentence). */
	description: string;
	icon: ComponentType<{ className?: string }>;
	/** false → hidden because a feature flag turns the component off. */
	enabled?: boolean;
	/** Gate behind a flag that is resolved per request, not at build time. */
	runtimeGate?: keyof GsRuntimeGates;
	/** Hide while this per-request flag is on (it replaces the destination). */
	hiddenWhen?: keyof GsRuntimeGates;
	/** Hide unless the signed-in user has this role. */
	requiresRole?: "admin";
	/** Only show in this workspace context. */
	scope?: GsScope;
	/** `data-onboarding-target` to spotlight for "Show me" (workspace items). */
	anchor?: string;
	/** Whether mobile Show me refers to the navigation drawer. Defaults to true. */
	inMobileNav?: boolean;
	/** Project tab id — deep-links + spotlights the tab (project items). */
	projectTab?: ProjectTabId;
	/** Builds the "Open / Configure" destination. */
	href?: (ctx: GsHrefContext) => string;
	/** Sub-group label (used to cluster the Settings section). */
	cluster?: string;
};

export type GsGroup = {
	id: string;
	context: GsContext;
	label: string;
	intro: string;
	items: GsItem[];
};

// ── Workspace navigation ──────────────────────────────────────────────────
const WORKSPACE_GROUP: GsGroup = {
	id: "workspace",
	context: "workspace",
	label: "Get around Fabric",
	intro: "The main areas in the sidebar — what each one is for.",
	items: [
		{
			id: "global-search",
			label: "Search Fabric",
			description:
				"Select Search Fabric beside the navigation, or press Command+K or Ctrl+K. Try searching for Members or Roadmap. Inside a project, it also finds documents by their text. To ask Genie instead, choose Ask Genie at the end of the list or press Command+0 or Ctrl+0.",
			icon: SearchIcon,
			anchor: "nav-global-search",
			inMobileNav: false,
		},
		{
			id: "home",
			label: "Home",
			description:
				"Your dashboard — recent activity, key metrics, and quick actions across every project and agent.",
			icon: HomeIcon,
			anchor: "nav-home",
			href: ({ basePath }) => basePath,
		},
		{
			id: "needs-you",
			label: "Needs you",
			description:
				"See plans awaiting approval, blocked work and pull requests across your projects.",
			icon: InboxIcon,
			anchor: "nav-needs-you",
			href: ({ basePath }) => `${basePath}/agents/inbox`,
		},
		{
			id: "nexus",
			label: "Genie",
			description:
				"Your always-on AI assistant — plan work, draft specs, and answer questions about your projects. The same conversation the floating button opens, as a full page.",
			icon: SparklesIcon,
			anchor: "nav-nexus",
			href: ({ basePath }) => `${basePath}/agents/fabric-ai`,
		},
		{
			id: "prompts",
			label: "Prompts",
			description:
				"A reusable library of prompts you and your team can save, share, and run.",
			icon: FileTextIcon,
			enabled: PROMPTS_ENABLED,
			anchor: "nav-prompts",
			href: ({ basePath }) => `${basePath}/prompts`,
		},
		{
			id: "projects",
			label: "Projects",
			description:
				"Each project is a workspace for one initiative — its docs, roadmap, agents, and code map live together.",
			icon: FolderKanbanIcon,
			anchor: "nav-projects",
			href: ({ basePath }) => `${basePath}/projects`,
		},
		{
			id: "todos",
			label: "To Do",
			description:
				"Everything you owe across this workspace in one list — action items your meetings produced and to-dos you wrote yourself, with snooze and an Unassigned bucket per project.",
			icon: ListTodoIcon,
			// A per-organization rollout (#2340), so the value cannot be read
			// at build time: `runtimeGate`, never `enabled`. Off, the sidebar
			// entry it points at is not rendered either.
			runtimeGate: "todoList",
			anchor: "nav-todos",
			href: ({ basePath }) => `${basePath}/todos`,
		},
		{
			id: "time",
			label: "Time",
			description:
				"Log the time you spend on each project, with an optional work item, or run a timer, and see your own week at a glance.",
			icon: ClockIcon,
			anchor: ONBOARDING_ANCHORS.navTime,
			href: ({ basePath }) => `${basePath}/time`,
		},
		{
			id: "agents",
			label: "AI Agents",
			description:
				"Build and manage AI agents with project context, knowledge, Skills and connections. Try a saved agent in chat, run a background task, inspect its results, check the actual recorded answer, or schedule recurring work from its detail page.",
			icon: BotIcon,
			anchor: "nav-agents",
			href: ({ basePath }) => `${basePath}/agents`,
		},
		{
			id: "workflows",
			label: "Workflows",
			description:
				"Design multi-step automations that chain agents, tools, and approvals together.",
			icon: WorkflowIcon,
			anchor: "nav-workflows",
			href: ({ basePath }) => `${basePath}/workflows`,
		},
		{
			id: "integrations",
			label: "Connections",
			description:
				"Connect Fabric to external tools and systems using native integrations or MCP servers.",
			icon: PlugIcon,
			anchor: "nav-integrations",
			href: ({ basePath }) => `${basePath}/connections`,
		},
		{
			id: "pages",
			label: "Pages",
			description:
				"Pages your team opens every day, written by Fabric Agent from a description and shared with your organization by default: a delivery board, a weekly digest, a small tool with a refresh button.",
			icon: LayoutPanelTopIcon,
			anchor: "nav-pages",
			href: ({ basePath }) => `${basePath}/pages`,
		},
		{
			id: "workspaces",
			label: "Workspaces",
			description:
				"Group documents into workspaces your team and agents can search and draw on, and chat with the documents directly.",
			icon: LayersIcon,
			anchor: "nav-workspaces",
			href: ({ basePath }) => `${basePath}/workspaces`,
		},
		{
			id: "mcp-servers",
			label: "MCP servers",
			description:
				"Register Model Context Protocol servers to give agents new tools and data sources. They live under Connections, beside the integrations.",
			icon: ServerIcon,
			// `nav-integrations` on purpose, and it is meant to be the same row
			// the Connections item above points at. "Show me" renders a card
			// titled "Where it lives" — the question it answers is where in the
			// sidebar this thing is reached, and MCP servers really is reached
			// through Connections. Sharing the row is the answer, not a collision.
			//
			// Pointing it at an in-page anchor instead (`mcp-servers-add-registry`,
			// which mounts only on the MCP tab) was tried and reverted: an `anchor`
			// target never navigates — `navigate` only fills the "Take me there"
			// CTA, auto-navigation exists solely for `projectTab`/`projectComponent`
			// (GetStartedSpotlight.tsx). So from every page except that one tab the
			// anchor is absent, the spotlight times out into a centered card, and
			// "Take me there" then lands without scrolling or highlighting
			// anything. A nav anchor is the only one present everywhere.
			anchor: "nav-integrations",
			href: ({ basePath }) => `${basePath}/connections?tab=mcp`,
		},
		{
			id: "credentials",
			label: "Credentials",
			description:
				"Save a token or key once and reuse it wherever Fabric connects, privately or shared with your organization.",
			icon: KeyRoundIcon,
			// Same row as MCP servers above, for the same reason: the tab is
			// reached through Connections, and a nav anchor is the only one
			// present on every page.
			anchor: "nav-integrations",
			runtimeGate: "credentialManager",
			href: ({ basePath }) => `${basePath}/connections?tab=credentials`,
		},
		{
			id: "reports",
			label: "Reports",
			description:
				"Turn project activity into recurring summaries and AI-assisted check-ins from report templates.",
			icon: ClipboardListIcon,
			anchor: "nav-reports",
			// The report suite removes this page; reports live in each
			// project's Reports tab ("project-reports").
			hiddenWhen: "reportSuite",
			href: ({ basePath }) => `${basePath}/report-templates`,
		},
		{
			id: "system-health",
			label: "System Health",
			description:
				"Check live platform status and whether a problem is on our side or yours, without waiting on support.",
			icon: HeartPulseIcon,
			anchor: "nav-system-health",
			href: ({ basePath }) => `${basePath}/system-health`,
		},
	],
};

// ── Inside a project ──────────────────────────────────────────────────────
const projectHref = (tab: string) => (ctx: GsHrefContext) =>
	`${ctx.basePath}/projects/${ctx.projectId}?tab=${tab}`;

const PROJECT_GROUP: GsGroup = {
	id: "project",
	context: "project",
	label: "Inside a project",
	intro: "Every tab in a project and what it does.",
	items: [
		{
			id: "overview",
			label: "Overview",
			description:
				"Mission control — a snapshot of the project's scope, goals, and how ready it is to ship.",
			icon: LayoutDashboardIcon,
			projectTab: "overview",
			anchor: anchorForProjectTab("overview"),
			href: projectHref("overview"),
		},
		{
			id: "daily-brief",
			label: "Daily Brief",
			description:
				"An auto-generated digest of what changed — commits, docs, features, meetings — over your chosen window.",
			icon: NewspaperIcon,
			projectTab: "daily-brief",
			anchor: anchorForProjectTab("daily-brief"),
			href: projectHref("daily-brief"),
		},
		{
			id: "meeting-digest",
			label: "Meeting Digest",
			description:
				"Sync meeting transcripts and get AI summaries and action items you can turn into work.",
			icon: CalendarDaysIcon,
			projectTab: "meeting-digest",
			anchor: anchorForProjectTab("meeting-digest"),
			href: projectHref("meeting-digest"),
		},
		{
			id: "release-notes",
			label: "Release Notes",
			description:
				"AI-curated, newsletter-style summaries of the major features shipped in this project.",
			icon: RocketIcon,
			projectTab: "release-notes",
			anchor: anchorForProjectTab("release-notes"),
			href: projectHref("release-notes"),
		},
		{
			id: "documents",
			label: "Documents",
			description:
				"One home for source docs, AI-generated specs, and editable working artifacts kept in sync.",
			icon: FileTextIcon,
			projectTab: "documents",
			anchor: anchorForProjectTab("documents"),
			href: projectHref("documents"),
		},
		{
			id: "decisions",
			label: "Decisions",
			description:
				"A living decision log — capture, endorse, and pin key project decisions, with AI suggestions.",
			icon: ScrollTextIcon,
			projectTab: "decisions",
			anchor: anchorForProjectTab("decisions"),
			href: projectHref("decisions"),
		},
		{
			id: "context",
			label: "Context",
			description:
				"Reference material — files, links, notes, integrations — that grounds AI recommendations.",
			icon: FolderIcon,
			projectTab: "context",
			anchor: anchorForProjectTab("context"),
			href: projectHref("context"),
		},
		{
			id: "coding-instructions",
			label: "Coding Instructions",
			description:
				"The skills, agents, rules and setup files your coding agents follow on this project, uploaded or synced from a connected repository, kept as one published version.",
			icon: BookOpenCheckIcon,
			projectTab: "coding-instructions",
			anchor: anchorForProjectTab("coding-instructions"),
			href: projectHref("coding-instructions"),
		},
		{
			id: "roadmap",
			label: "Roadmap",
			description:
				"Track features and tasks through delivery stages, spot bottlenecks, and sync to your PM tool. When remote servers are enabled, assign work from a feature’s Start work menu to your own or a team server and inspect its session. Switch to Priority for the shared, scored worklist.",
			icon: MapIcon,
			projectTab: "stories",
			anchor: anchorForProjectTab("stories"),
			href: projectHref("stories"),
		},
		{
			id: "test-cases",
			label: "Testing",
			description:
				"Draft test cases with ordered steps, group them into plans, link them to the work they verify, and read what CI reported back.",
			icon: ClipboardCheckIcon,
			enabled: TEST_CASES_ENABLED,
			projectTab: "test-cases",
			anchor: anchorForProjectTab("test-cases"),
			href: projectHref("test-cases"),
		},
		{
			id: "publishing-suite",
			label: "Publishing Suite",
			description:
				"Fabric surfaces publishing topics from your project's work — triage them here or add your own.",
			icon: MegaphoneIcon,
			runtimeGate: "publishingSuite",
			projectTab: "publishing-suite",
			anchor: anchorForProjectTab("publishing-suite"),
			href: projectHref("publishing-suite"),
		},
		{
			id: "weave",
			label: "Weave",
			description:
				"Multi-agent orchestration — plan work, delegate to specialized agents, and track it with checkpoints.",
			icon: CombineIcon,
			projectTab: "weave",
			anchor: anchorForProjectTab("weave"),
			href: projectHref("weave"),
		},
		{
			id: "coding-agents",
			label: "Coding Agents",
			description:
				"Delegate features and tasks to remote Fabric Agents servers, local desktop agents, or subscription CLIs via MCP, and sync progress back to Fabric.",
			icon: BotIcon,
			projectTab: "kanban",
			anchor: anchorForProjectTab("kanban"),
			href: projectHref("kanban"),
		},
		{
			id: "agent-activity",
			label: "Agent Activity",
			description:
				"An audit feed of human-approved Fabric Agent actions across the project.",
			icon: ActivityIcon,
			projectTab: "agent-activity",
			anchor: anchorForProjectTab("agent-activity"),
			href: projectHref("agent-activity"),
		},
		{
			id: "diagrams",
			label: "Diagrams",
			description:
				"Create and manage Excalidraw canvases, including diagrams auto-inserted from chat.",
			icon: PenToolIcon,
			projectTab: "diagrams",
			anchor: anchorForProjectTab("diagrams"),
			href: projectHref("diagrams"),
		},
		{
			id: "project-reports",
			label: "Reports",
			description:
				"Turn this project's activity into recurring summaries and snapshots you can revisit over time.",
			icon: ClipboardListIcon,
			projectTab: "reports",
			anchor: anchorForProjectTab("reports"),
			href: projectHref("reports"),
		},
		{
			id: "usage",
			label: "Usage",
			description:
				"AI token and cost usage for this project, including own-key usage Fabric doesn't bill.",
			icon: ReceiptIcon,
			projectTab: "usage",
			anchor: anchorForProjectTab("usage"),
			href: projectHref("usage"),
		},
		{
			id: "artifacts",
			label: "Artifacts",
			description:
				"Pages Fabric Agent writes for this project, such as status boards, reports and small tools, saved here and opened in a locked-down viewer.",
			icon: CodeIcon,
			projectTab: "artifacts",
			anchor: anchorForProjectTab("artifacts"),
			href: projectHref("artifacts"),
		},
		{
			id: "problem-log",
			label: "Problem Log",
			description:
				"Failures Fabric recorded for this project — sync errors, failed jobs and deliveries — with their resolution status.",
			icon: TriangleAlertIcon,
			projectTab: "problem-log",
			anchor: anchorForProjectTab("problem-log"),
			href: projectHref("problem-log"),
		},
		{
			id: "outcomes",
			label: "Outcomes",
			description:
				"Success metrics, decisions, demos and shipped work in one customer-facing view you can share by link.",
			icon: TargetIcon,
			projectTab: "outcomes",
			anchor: anchorForProjectTab("outcomes"),
			href: projectHref("outcomes"),
		},
		{
			id: "atlas",
			label: "Atlas",
			description:
				"Map and explore your codebase — modules and dependencies (technical) and capabilities (business).",
			icon: NetworkIcon,
			enabled: ATLAS_ENABLED,
			projectTab: "atlas",
			anchor: anchorForProjectTab("atlas"),
			href: projectHref("atlas"),
		},
		{
			id: "security",
			label: "Security & Accessibility",
			description:
				"Run AI scans against OWASP Top 10 and WCAG 2.1 AA, gate risky changes, and triage findings.",
			icon: ShieldCheckIcon,
			projectTab: "security",
			anchor: anchorForProjectTab("security"),
			href: projectHref("security"),
		},
		{
			id: "project-settings",
			label: "Project Settings",
			description:
				"Configure the project — details, the recipient brand its Glossy editions are prepared for, PM/integration credentials, Machines & execution (connect a machine, check its repository and choose where work runs), context import, time tracking (project type and entry rules, with its time report), deployment environments, the QA testing policy (including which branch each repo's CI results come from), and danger zone.",
			icon: SettingsIcon,
			projectTab: "settings",
			anchor: anchorForProjectTab("settings"),
			href: projectHref("settings"),
		},
	],
};

// ── Configure Fabric (Settings) ───────────────────────────────────────────
const settingsHref = (page: string) => (ctx: GsHrefContext) =>
	`${ctx.basePath}/settings/${page}`;

const SETTINGS_GROUP: GsGroup = {
	id: "settings",
	context: "settings",
	label: "Configure Fabric",
	intro: "Set up your account and workspace. Each item opens the page where you configure it.",
	items: [
		{
			id: "settings-general",
			label: "General",
			description:
				"Your profile — name, avatar, and account basics (org name, logo, slug, the Brand kit — colours, fonts, hero image and website — that styles Glossy editions and client Proposals, and the coding instructions template other projects can start from, in an organization).",
			icon: SettingsIcon,
			cluster: "Account & profile",
			href: settingsHref("general"),
		},
		// Account-global (Fizzy #1444): colour mode and high contrast. Rooted
		// under `account/` like the other person-owned pages, which resolves in
		// an organization and redirects there from the personal base.
		{
			id: "settings-appearance",
			label: "Appearance",
			description:
				"Colour mode and the high-contrast theme. High contrast is saved to your account, so it follows you to every device.",
			icon: ContrastIcon,
			cluster: "Account & profile",
			href: settingsHref("account/appearance"),
		},
		// No `scope` on either of these: both surfaces are account-global and
		// now have an organization-rooted route as well as a personal one
		// (Fizzy #1875, R7/R8), so `settingsHref` resolves in both contexts.
		// `settings-security` was marked personal-only, which hid it from the
		// drawer in an organization — wrong once the page is reachable there.
		{
			id: "settings-security",
			label: "Security",
			description:
				"Password, passkeys, two-factor authentication, and your active sessions.",
			icon: LockIcon,
			cluster: "Account & profile",
			href: settingsHref("security"),
		},
		{
			id: "settings-notifications",
			label: "Notifications",
			description:
				"Pick which notification categories reach your Notification Center, and whether they also go to email or a signed webhook.",
			icon: BellIcon,
			cluster: "Account & profile",
			href: settingsHref("notifications"),
		},
		{
			id: "settings-members",
			label: "Members",
			description:
				"Invite teammates, manage roles, handle pending invitations, and keep the register of contacts who have no account.",
			icon: Users2Icon,
			cluster: "Account & profile",
			scope: "org",
			href: settingsHref("members"),
		},
		// Two entries, not one amended entry: these are different destinations
		// for different audiences (Fizzy #1875, R12), now two tabs of one page
		// (Fizzy #3082). The Organization tab is where an admin configures the
		// keys the whole tenant runs on and renders read-only for everyone
		// else; the Personal tab is where any member — admin or not — adds a
		// key of their own, which resolves for them inside an organization
		// that has none. Folding them together would put the same "Configure"
		// button in front of a member who cannot use it, which is the gap this
		// unit exists to close.
		{
			id: "settings-ai-providers",
			label: "AI Providers",
			description:
				"Connect the LLM providers and API keys your organization runs on (OpenAI, Anthropic, Azure, and more). Organization admins configure these on the Organization tab; everyone else sees them read-only.",
			icon: BrainCircuitIcon,
			cluster: "AI configuration",
			href: settingsHref("ai-providers"),
		},
		{
			id: "settings-account-ai-providers",
			label: "Your own AI keys",
			description:
				"On the Personal tab of AI Providers, add an AI provider key of your own or connect your ChatGPT plan. Your key is used only when the organization you are in has no provider of its own, and is billed to you.",
			icon: KeyRoundIcon,
			cluster: "AI configuration",
			href: (ctx) => `${ctx.basePath}/${PERSONAL_AI_PROVIDERS_PATH}`,
		},
		{
			id: "settings-ai-models",
			label: "AI Models",
			description:
				"Choose the default model for each AI task so every feature uses the right one.",
			icon: SparklesIcon,
			cluster: "AI configuration",
			href: settingsHref("ai-models"),
		},
		{
			id: "settings-meeting-assistant",
			label: "Meeting assistant",
			description:
				"Set up Parlume's meeting bot (your Attendee key, a self-hosted Attendee URL, how it signs in to Teams and with which login group), the Azure deployment its realtime voice runs on, with a test for each, and the shared Microsoft account it replies with in Teams channels.",
			icon: MicIcon,
			cluster: "AI configuration",
			scope: "org",
			runtimeGate: "parlumeMeetings",
			href: settingsHref("meeting-assistant"),
		},
		{
			id: "settings-mcp",
			label: "MCP Registry",
			description:
				"Register Model Context Protocol servers that give agents extra tools and data.",
			icon: ServerIcon,
			cluster: "Tools & connections",
			href: settingsHref("mcp"),
		},
		{
			id: "settings-openapi",
			label: "OpenAPI Services",
			description:
				"Register OpenAPI/REST services so agents can call them as tools.",
			icon: LinkIcon,
			cluster: "Tools & connections",
			href: settingsHref("openapi"),
		},
		{
			id: "settings-api-keys",
			label: "API Keys",
			description:
				"Create and revoke your own keys, each personal to you and carrying the same access you have inside the app.",
			icon: KeyIcon,
			cluster: "Tools & connections",
			href: settingsHref("api-keys"),
		},
		{
			id: "settings-connected-agents",
			label: "Connected agents",
			description:
				"See the coding agents you have signed in to Fabric, the project or organization each works in and what it can do, and revoke one to sign it out at once.",
			icon: BotIcon,
			cluster: "Tools & connections",
			href: settingsHref("account/connected-agents"),
		},
		{
			id: "settings-billing",
			label: "Billing",
			description: "Manage your subscription, plan, and payment details.",
			icon: CreditCardIcon,
			cluster: "Billing & usage",
			scope: "personal",
			enabled: ACCOUNT_BILLING_ENABLED,
			href: settingsHref("billing"),
		},
		{
			id: "settings-usage",
			label: "AI Usage",
			description:
				"Track AI token and cost usage, and manage usage limits.",
			icon: BarChart3Icon,
			cluster: "Billing & usage",
			href: settingsHref("usage"),
		},
		{
			id: "settings-audit-log",
			label: "Audit Log",
			description:
				"Review a tamper-evident trail of security-relevant events (admins in an organization).",
			icon: ScrollTextIcon,
			cluster: "Admin & records",
			href: settingsHref("audit-log"),
		},
		{
			id: "settings-time-tracking",
			label: "Time tracking",
			description:
				"The entry rules every project starts from: whether time needs start and stop times, and whether new entries are billable. Administrators change them; everyone else sees them read-only.",
			icon: ClockIcon,
			cluster: "Admin & records",
			scope: "org",
			href: settingsHref("time-tracking"),
		},
		{
			id: "settings-time-reports",
			label: "Time reports",
			description:
				"Everyone's time on the organization's projects, a month at a time, filtered by project, person, billable, activity and project type, with a CSV export for billing (owners and admins).",
			icon: TimerIcon,
			cluster: "Admin & records",
			scope: "org",
			href: settingsHref("time-reports"),
		},
	],
};

export const GET_STARTED_GROUPS: readonly GsGroup[] = [
	WORKSPACE_GROUP,
	PROJECT_GROUP,
	SETTINGS_GROUP,
];

/** Areas the drawer MUST always document (drift test asserts coverage). */
export const GET_STARTED_REQUIRED_GROUPS: readonly GsContext[] = [
	"workspace",
	"project",
	"settings",
];

/** All `data-onboarding-target` anchors the registry depends on (drift test). */
export function registryAnchors(): string[] {
	const ids = new Set<string>();
	for (const group of GET_STARTED_GROUPS) {
		for (const item of group.items) {
			if (item.anchor) {
				ids.add(item.anchor);
			}
		}
	}
	return [...ids];
}

// ── Per-page detailed tours ────────────────────────────────────────────────
// Each covered project page has its own mini-tour that spotlights the real
// in-page components (not just the tab). These drive the "Tour this page"
// action in the drawer and the first-visit auto-open. Copy is inline (like the
// drawer descriptions) so ad-hoc spotlight steps render without i18n keys.

/** An in-page component the detailed page tour spotlights. */
type GsPageComponent = {
	id: string;
	/** `data-onboarding-target` on the live component. */
	anchor: string;
	title: string;
	body: string;
	/**
	 * Rendered only in some states (e.g. a button that appears when proposals
	 * exist). The mini-tour skips it when the anchor isn't in the DOM.
	 */
	conditional?: boolean;
	/**
	 * Gate this one component behind a per-organization flag while the rest of
	 * its page stays ungated. Read through `pageComponentsFor`, which drops it
	 * when the gate is off even if something happens to render its anchor.
	 */
	runtimeGate?: keyof GsRuntimeGates;
	/**
	 * Copy to show instead of `title` and `body` while this per-organization
	 * flag is on: the component stays, but its usual words would describe
	 * something the flag takes away. Resolved by `pageComponentsFor`.
	 */
	gatedCopy?: {
		runtimeGate: keyof GsRuntimeGates;
		title: string;
		body: string;
	};
};

/** A covered page and the components its detailed tour walks through. */
export type GsPage = {
	/**
	 * Page id — a project tab id (`overview`, `security`, …) or a top-level app
	 * page id (`agents`, `prompts`, `settings`, …). Matched by `pageForTab`
	 * and the `getStartedPageId` header prop.
	 */
	tab: string;
	/** True for top-level app/sidebar pages (not a project tab). */
	app?: boolean;
	label: string;
	icon: ComponentType<{ className?: string }>;
	/** Gate the whole page tour behind a feature flag. */
	enabled?: boolean;
	/** Gate behind a flag that is resolved per request, not at build time. */
	runtimeGate?: keyof GsRuntimeGates;
	/** Hide while this per-request flag is on (it replaces the page). */
	hiddenWhen?: keyof GsRuntimeGates;
	/**
	 * ISO date the page's tour was introduced. A page added AFTER
	 * `ONBOARDING_PAGE_BASELINE` auto-opens once for EXISTING users too — not
	 * just the new-account cohort — so a new feature announces itself. Omit it
	 * for the original rollout pages; existing users reach those via the Compass.
	 */
	since?: string;
	components: readonly GsPageComponent[];
};

export const GET_STARTED_PAGES: readonly GsPage[] = [
	{
		tab: "overview",
		label: "Overview",
		icon: LayoutDashboardIcon,
		components: [
			{
				id: "overview-readiness",
				anchor: "overview-readiness",
				title: "Delivery readiness",
				body: "Not a vanity score — it tracks how many of the six core planning docs are complete. When this bar fills, the AI finally has enough to build from.",
			},
			{
				id: "overview-metrics",
				anchor: "overview-metrics",
				title: "What the AI has to work with",
				body: "These four counts are the raw material behind every generated doc and roadmap item. A low Context number is usually why AI output feels thin — top it up in the Context tab.",
			},
			{
				id: "overview-pipeline",
				anchor: "overview-pipeline",
				title: "Your planning checklist",
				body: "The six artifacts a project needs before build — PRD, tech spec, frontend, backend, security, implementation plan. Each gap here is a document you can create from the Documents tab.",
			},
		],
	},
	{
		tab: "documents",
		label: "Documents",
		icon: FileTextIcon,
		components: [
			{
				id: "documents-create",
				anchor: "documents-create",
				title: "Draft a doc with AI",
				body: "Pick a typed kind (PRD, architecture, tech spec, API spec…) — Generate with AI starts on by default, drafting from a type-scoped prompt plus any instructions you add. Paste in source text to steer the draft, or use it verbatim instead. If the project's context is still arriving — a repository indexing, a site being crawled, a document this one builds on — the request is accepted and waits, showing what it is waiting for; it starts on its own when that clears. No AI configured? A title alone still creates it.",
			},
			{
				id: "documents-list",
				anchor: "documents-list",
				title: "Versioned, exportable, non-destructive",
				body: "Each card exports to Markdown/PDF/DOCX, renames inline, and regenerates without losing the old version. The rule that matters: only the one 'Active' doc per type flows into the AI.",
				conditional: true,
			},
			{
				id: "documents-glossy",
				// On the cards whose Download menu offers the Glossy item, so
				// it is absent until a Proposal or Business Case exists.
				anchor: "documents-glossy",
				title: "A Glossy edition for stakeholders",
				body: "A Proposal or Business Case can also become a Glossy edition — a stakeholder-ready version with internal scaffolding moved to an appendix, text rewritten for an executive reader, and branded visuals. Open it from the card's Download menu, or from Glossy version at the top of the document's editor. Building it never changes the source document.",
				conditional: true,
				// A per-organization rollout (#2589): `runtimeGate`, never
				// `enabled`. Off, neither entry point renders.
				runtimeGate: "glossyEdition",
				// Fizzy #2801: under the Proposal artifact gate a Proposal is
				// written client-ready and offers no Glossy entry unless it
				// already has an edition, so the copy stops promising one.
				// Fizzy #2946: its Download menu prints it from its theme, and
				// its diagrams' actions sit in one menu.
				gatedCopy: {
					runtimeGate: "proposalArtifact",
					title: "A Glossy edition for stakeholders",
					body: "A Business Case can also become a Glossy edition — a stakeholder-ready version with internal scaffolding moved to an appendix, text rewritten for an executive reader, and branded visuals. Open it from the card's Download menu, or from Glossy version at the top of the document's editor. Building it never changes the source document. A Proposal needs none: it is written client-ready, with Main Document, Internal Analysis and Style tabs on its page (Style shows where each of your brand's and the client's values comes from, and a client brand found on their website applies only once you confirm it), and its Download menu, on the card or at the top of its page, saves it as a branded PDF or Word file in the same look. Each diagram on its page has a Diagram actions menu, shown when you point at or tab to it: Edit with instructions describes a change to a flowchart and shows a fact-checked version to apply or discard, beside editing the source, the caption and deleting it. One that already has a Glossy edition keeps it.",
				},
			},
		],
	},
	{
		tab: "stories",
		label: "Roadmap",
		icon: MapIcon,
		components: [
			{
				id: "roadmap-ai-update",
				anchor: "roadmap-ai-update",
				title: "AI Update — restructure in plain English",
				body: "Use AI Update on the right of the Roadmap header. Say 'split the auth feature into three and add rate-limiting tasks' and it drafts the change — never applied silently: you review, approve, and can cancel mid-apply. It can even build the update from what was discussed in linked meetings and channels.",
			},
			{
				id: "roadmap-add",
				anchor: "roadmap-add",
				title: "Add work item",
				body: "Use Add work item beside AI Update in the header. You don't pre-sort work — an AI classifier reads what you type and decides Bug vs Feature for you. (Backend still models these as features and tasks, shown as F-XXX.)",
			},
			{
				id: "roadmap-implementation-review",
				anchor: "roadmap-implementation-review",
				title: "Review implementation evidence",
				body: "Review implementation lists work items with a linked GitHub implementation pull request merged into the repository's monitored branch. Check the evidence, then open the current work item and confirm Hide if its requirements are met. Dismiss clears the flag. A later qualifying merge can raise a new flag.",
			},
			{
				id: "roadmap-priority",
				anchor: "roadmap-priority",
				title: "Priority — what to work on next",
				body: "The section switcher beside the Roadmap title has two views. 'Work items' is your full list; 'Priority' is a shared, scored worklist of the same items, with blockers and open questions surfaced inline. 'Re-prioritize' asks the AI to re-assess every item's P0–P3 band together and writes back only what it actually moves — over the whole roadmap, or, when filters are on, whichever set you choose. The sparkle beside any priority control does the same for a single item on its own, without weighing the rest of the list. You can override any priority by hand with a comment, and every change is kept in a per-item history — so you can always see who changed it, when and why. Priority lives in Fabric and is never pushed to your PM tool.",
			},
			{
				id: "roadmap-board",
				anchor: "roadmap-board",
				title: "A two-way board, not just a Kanban",
				body: "Dragging a card between stages syncs its status out to your PM tool (Jira/GitLab/ADO); 'Pull' brings changes back. Switch Table/Board/Plain views, save your own layout, and 'Scan for duplicates' semantically merges overlaps.",
			},
			{
				id: "roadmap-start-building",
				anchor: "roadmap-start-building",
				title: "Start building an empty Roadmap",
				body: "While nothing on the Roadmap counts as planned work yet, this panel offers the ways in: pull existing work items from your connected PM tool, have Fabric recommend feature candidates from project context, or do both in order. Items not yet moved past their first stage or status, finished items, and hidden or declined items don't count yet.",
				conditional: true,
			},
			{
				id: "roadmap-actions",
				anchor: "roadmap-actions",
				title: "Roadmap actions",
				body: "The labelled Actions menu beside Add work item contains Classify delivery tracks, Scan for duplicates, Export estimate (Markdown or CSV), Refresh, History and Rejected proposals, plus available recommendation actions. Rejected proposals remain reachable when the pending queue is empty.",
			},
			{
				id: "roadmap-review-proposals",
				anchor: "roadmap-review-proposals",
				title: "Your approval inbox",
				body: "Use Review proposals in the status row above the filters, beside the separate Sync issues queue. Roadmap changes proposed automatically — chiefly by the monitor watching your linked Teams/Slack channels — queue here. Nothing reaches the board until you approve it; the amber count means decisions are waiting.",
				conditional: true,
			},
		],
	},
	{
		tab: "security",
		label: "Security & Accessibility",
		icon: ShieldCheckIcon,
		components: [
			{
				id: "security-run-scan",
				anchor: "security-run-scan",
				title: "Run a scan",
				body: "A split button: the primary click runs an incremental scan (only what changed since last time); the dropdown does a full re-analysis or purges findings. It stays disabled until you enable at least one engine below, and the scan also needs a repository that is connected, reachable and indexed.",
			},
			{
				id: "security-scan-config",
				anchor: "security-scan-config",
				title: "Four engines — including your specs",
				body: "Two AI reviewers read your features and docs against the OWASP Top 10 and WCAG 2.1 AA — catching insecure design in the spec itself — while Semgrep scans connected-repo code and gitleaks scans git history for leaked secrets. Switch on 'Block' to auto-gate the work items a finding touches.",
			},
			{
				id: "security-results",
				anchor: "security-results",
				title: "Triage, don't just read",
				body: "Each finding carries severity, the rule that fired, and a fix — and an AI reviewer reversibly auto-dismisses likely false positives. Turn a real one into a work-item block in a click; secrets are redacted before they're ever stored.",
			},
		],
	},
	{
		tab: "context",
		label: "Context",
		icon: FolderIcon,
		components: [
			{
				id: "context-add",
				anchor: "context-add",
				title: "This is the AI's memory",
				body: "Not just file uploads — pull from Teams, Slack, Notion, Confluence and Google Docs, or point the Link tab at a docs site and crawl the whole thing (up to 500 pages) on a refresh cadence. Everything here is what the AI retrieves and cites.",
				// Fizzy #2808: a per-organization rollout adds connected
				// folders, so the copy names them only where they exist.
				gatedCopy: {
					runtimeGate: "cloudDriveFolders",
					title: "This is the AI's memory",
					body: "Not just file uploads — pull from Teams, Slack, Notion, Confluence and Google Docs, connect OneDrive and SharePoint folders, Google Drive folders or Dropbox folders that stay in step as files change (each with a description the AI reads as guidance), or point the Link tab at a docs site and crawl the whole thing (up to 500 pages) on a refresh cadence. Everything here is what the AI retrieves and cites.",
				},
			},
			{
				id: "context-add-meeting",
				anchor: "context-add-meeting",
				title: "Add meetings here too",
				body: "The same choices as the Meeting Digest: link a meeting from your calendar, upload a transcript file, configure the Teams and Slack meeting series, or connect a OneDrive transcript folder. A linked meeting is listed as waiting until its first transcript arrives, and folder imports show their progress here.",
				conditional: true,
			},
			{
				id: "context-readiness",
				anchor: "context-readiness",
				title: "Watch for 'Embedded'",
				body: "A source only helps the AI once it's been extracted and embedded — not the moment it's uploaded. These counts track that pipeline live and self-refresh, so wait for Ready before expecting grounded output.",
			},
			{
				id: "context-protected-dashboard",
				anchor: "context-protected-dashboard",
				title: "Read protected dashboard metrics",
				body: "When your organization enables a dashboard pilot for you, draft a private summary from current authorized metrics. Each request checks your access again. Ask the pilot operator to reconnect your credential through the Credential Manager API when access expires.",
				conditional: true,
			},
			{
				id: "context-workspace-documents",
				anchor: "context-workspace-documents",
				title: "Reuse Workspace documents",
				body: "Choose Add from Workspace to link ready original documents without another upload. Each person and agent still needs source access. See freshness, preview current text, or remove the reference without deleting the original. These links are available through explicit agent reads; project-wide search still uses uploaded and connected sources.",
			},
			{
				id: "context-quality",
				anchor: "context-quality",
				title: "Check answers and track evaluations",
				body: "Inspect a current source revision and check a recorded answer against literal phrases and declared references. Quick checks run no agent, model or search. Save an evaluation to export pinned evidence through the project's approved evaluation connection. Saved runs remain available without current sources. Track execution, request cancellation and compare reports here. Completed execution does not mean every check passed.",
			},
			{
				id: "context-summary",
				anchor: "context-summary",
				title: "Compressed project memory",
				body: "As context piles up, Fabric compresses the older history into one traceable summary — goals, decisions, constraints, and open items — that the AI reads instead of the full backlog, so prompts stay small without losing knowledge. Each point links back to its original source, and raw context is never deleted. Open it for the full read.",
				conditional: true,
			},
			{
				id: "context-sync-from-repository",
				anchor: "context-sync-from-repository",
				title: "Sync Living Memory from a repository",
				body: "Point this at selected folders or files on one branch of a connected repository, and Fabric keeps them applied — the repository stays the author of record, so nothing else can overwrite or delete the files it produced.",
				conditional: true,
			},
			{
				id: "context-sync-now",
				anchor: "context-sync-now",
				title: "Sync now",
				body: "Re-applies the configured paths from the pinned commit — edits, new files and removals in the repository all land here on the next run, with the outcome and anything needing attention shown right below.",
				conditional: true,
			},
		],
	},
	{
		tab: "coding-instructions",
		label: "Coding Instructions",
		icon: BookOpenCheckIcon,
		since: "2026-09-16T00:00:00.000Z",
		components: [
			{
				id: "coding-instructions-status",
				anchor: "coding-instructions-status",
				title: "The instruction source at a glance",
				body: "For an attached repository, the summary shows its branch, folder and current Git commit. Fabric reads files directly from that commit. Refresh loads the latest branch head. Uploaded instructions show their published version, author and stored file count.",
				conditional: true,
			},
			{
				id: "coding-instructions-tree",
				anchor: "coding-instructions-tree",
				title: "Browse original paths",
				body: "Browse the attached repository at one Git commit or the published uploaded version. Search filters the tree before you select a file; repository file contents load when opened. Uploaded versions also support searching frontmatter names and descriptions.",
				conditional: true,
			},
			{
				id: "coding-instructions-file-view",
				anchor: "coding-instructions-file-view",
				title: "Read an instruction file",
				body: "Select a path to read its content. Repository reads stay pinned to the commit shown in the summary, including later pages of a long file. Uploaded skill and agent files can show a header from their frontmatter.",
				conditional: true,
			},
			{
				id: "coding-instructions-commit",
				anchor: "coding-instructions-commit",
				title: "Edit an instruction file",
				body: "Edit opens the file in Fabric. On an attached repository, write a commit message, then Commit to the branch, or Suggest as a pull request to have the change reviewed there. On an upload project, Edit saves a proposed or published version according to your permissions.",
				conditional: true,
			},
			{
				id: "instructions-more-actions",
				anchor: "instructions-more-actions",
				title: "Configure the source",
				body: "Repository settings select the connected repository, branch, folder and excluded paths. Refresh reads the current Git source. On an upload project, More contains upload and proposal actions, Add files from the organization template when your organization has one, and Settings offers Move to a repository. An open move retains the uploaded version until it completes; Cancel move or Switch to upload mode follows its recovery controls.",
			},
			{
				id: "coding-instructions-history",
				anchor: "coding-instructions-history",
				title: "History and suggestions",
				body: "For an attached repository, Commits shows native history for the configured folder. The pull requests behind your suggestions are under More, in Your proposals (Suggested changes for reviewers): follow a provider link there to review or merge. Upload projects retain version history and its publish, download and delete controls.",
			},
			{
				id: "coding-instructions-connect",
				anchor: "coding-instructions-connect",
				title: "Connect your agent",
				body: "Choose your coding tool and follow its MCP installation link or setup steps. Sign in through the ordinary browser flow to connect to this project. Direct repository instructions are read through Fabric MCP or your native checkout; the connection does not replace repository files or require a Fabric snapshot installation.",
				conditional: true,
			},
		],
	},
	{
		tab: "reports",
		label: "Reports",
		icon: ClipboardListIcon,
		components: [
			{
				id: "reports-browse-templates",
				anchor: "reports-browse-templates",
				title: "Templates are recipes",
				body: "A template is the shape of a report; you turn it into a running instance with a cadence — daily, weekly, monthly — so project activity becomes a scheduled AI summary that arrives on rhythm, not a one-time export.",
				gatedCopy: {
					runtimeGate: "reportSuite",
					title: "Templates are recipes",
					body: "A template is the shape of a report. Browse templates opens the Templates tab, where Generate report starts a report for this project in one click, with its connection, board and settings filled in where Fabric can find them; when something is still missing it asks. Preview on any template shows its latest report, or a sample labelled as sample data. Admins create, edit and archive templates there.",
				},
			},
			{
				id: "reports-tabs",
				anchor: "reports-tabs",
				title: "Instances vs templates",
				body: "'My Report Instances' are what's actually running — each shows its last run and Active/Paused state; 'Available Templates' are what you can start from. The instance is the live, scheduled thing.",
				gatedCopy: {
					runtimeGate: "reportSuite",
					title: "This project's reports and templates",
					body: "'My Instances' lists this project's reports, whoever set them up, drafts included, with their last run and Active/Paused state; a report's owner can Generate a ready one in one click, and a report that is not ready says what it still needs. 'Templates' lists what you can start a new report from. The tab opens on My Instances once you have a report in this project, and on Templates until then.",
				},
			},
		],
	},

	{
		tab: "daily-brief",
		label: "Daily Brief",
		icon: NewspaperIcon,
		components: [
			{
				id: "daily-brief-window",
				anchor: "daily-brief-window",
				title: "Each window is its own brief",
				body: "24h / 7d / 2w aren't client filters — each fetches a separately generated brief that fans out across commits, docs, features, meetings and deploys, then has AI write the summary.",
			},
			{
				id: "daily-brief-since-review",
				anchor: "daily-brief-since-review",
				title: "Your catch-up switch",
				body: "Flips every source to just what changed since you last opened the brief — it tracks a private read cursor. A real standup replacement; it unlocks after your first visit.",
			},
			{
				id: "daily-brief-priority-actions",
				anchor: "daily-brief-priority-actions",
				title: "Start here: Priority Actions",
				body: "The AI's ranked 'do these next', synthesized across every source — and deliberately never hidden by the 'since' filter, because urgency isn't a time window.",
				conditional: true,
			},
			{
				id: "daily-brief-regenerate",
				anchor: "daily-brief-regenerate",
				title: "Regenerate on demand",
				body: "Rebuild after a burst of activity instead of waiting for the next auto-run; the page then live-polls until the fresh brief is ready. (It's gently rate-limited.)",
			},
		],
	},
	{
		tab: "meeting-digest",
		label: "Meeting Digest",
		icon: CalendarDaysIcon,
		components: [
			{
				id: "meeting-digest-header",
				anchor: "meeting-digest-header",
				title: "Meetings become tracked work",
				body: "AI reads each synced Teams transcript and pulls out decisions, action items and open questions — so nobody re-watches a recording. Decisions flow into your Decisions log; action items become tasks.",
			},
			{
				id: "parlume-history",
				anchor: "parlume-history",
				title: "Open Parlume",
				body: "Open Parlume to invite the voice agent into a Teams meeting, follow the live transcript, ask it questions only the page answers, have it say a suggestion, and review past sessions, requests, suggestions and spend. Invitations take notes only by default; Listen also answers in the meeting chat and Voice also answers aloud. With actions on, Parlume makes the changes attendees ask for, with your permissions.",
				conditional: true,
			},
			{
				id: "meeting-digest-add",
				anchor: "meeting-digest-add",
				title: "Every way to add a meeting",
				body: "Link a meeting from your calendar, upload a .txt, .vtt, .docx or .md transcript for meetings outside Teams, configure the Teams and Slack meeting series, or connect a OneDrive folder whose transcripts are imported as they arrive. Imports show their progress here, and a meeting whose date is not known waits under Unknown date.",
				conditional: true,
			},
			{
				id: "meeting-digest-configure",
				anchor: "meeting-digest-configure",
				title: "Choose what's analyzed",
				body: "Pick which meeting series feed the digest. A series can be included but still say 'no transcripts yet' until Fabric's scheduled sync pulls one — inclusion isn't instant.",
				conditional: true,
				gatedCopy: {
					runtimeGate: "parlumeMeetings",
					title: "Choose what's analyzed, and where Parlume joins",
					body: "Pick which meeting series feed the digest — inclusion waits for Fabric's scheduled sync to pull a transcript. Where meeting agendas are on, a series can also be selected for Parlume, which then tries to join each of its meetings about a minute before it starts, using your Teams calendar and your permissions. Each series shows whether Parlume attended its last meeting.",
				},
			},
			{
				id: "meeting-digest-view-toggle",
				anchor: "meeting-digest-view-toggle",
				title: "Calendar vs Agenda",
				body: "Month is a heatmap of where meetings landed; Agenda is the working feed — day-grouped decisions and check-off-able action items, each meeting showing how many tasks it spawned.",
				conditional: true,
			},
		],
	},
	{
		tab: "release-notes",
		label: "Release Notes",
		icon: RocketIcon,
		components: [
			{
				id: "release-notes-panel",
				anchor: "release-notes-panel",
				title: "An auto-published newsletter",
				body: "Not a static changelog — each row is a release newsletter AI writes from what shipped and actually sends to your team. 'Being prepared…' rows are still generating; click any to read the full notes.",
			},
			{
				id: "release-notes-settings",
				anchor: "release-notes-settings",
				title: "Set up the delivery loop",
				body: "The gear is where the value lives: who receives it (email subscribers or a Teams/Slack channel), how often, and how detailed — Brief, Standard or Detailed. You can even embed it as a public widget.",
				conditional: true,
			},
		],
	},
	{
		tab: "decisions",
		label: "Decisions",
		icon: ScrollTextIcon,
		components: [
			{
				id: "decisions-header",
				anchor: "decisions-header",
				title: "A constraint set the AI obeys",
				body: "This isn't a doc — an Accepted decision becomes a binding rule the AI plans around, and a Rejected one is never re-proposed. The (i) by the title explains how; there's a Markdown export too.",
			},
			{
				id: "decisions-meeting-candidates",
				anchor: "decisions-meeting-candidates",
				title: "Decisions caught from meetings",
				body: "AI spots decisions in recent meeting transcripts and queues them here — review the side-by-side, and nothing is saved until you accept. The transcript-to-record pipeline, automated.",
				conditional: true,
			},
			{
				id: "decisions-new",
				anchor: "decisions-new",
				title: "Capture the 'why'",
				body: "Record context, the decision, and alternatives so the reasoning is permanent — then set its status, since status is what tells the AI whether to treat it as binding.",
				conditional: true,
			},
			{
				id: "decisions-status-tabs",
				anchor: "decisions-status-tabs",
				title: "Status changes AI behavior",
				body: "More than a filter: Accepted / Rejected / Superseded each steer the AI differently (see the Legend). Endorse and Pin add weight to the ones that matter most.",
				conditional: true,
			},
		],
	},
	{
		tab: "test-cases",
		label: "Testing",
		icon: ClipboardCheckIcon,
		enabled: TEST_CASES_ENABLED,
		components: [
			{
				id: "test-cases-health",
				anchor: "test-cases-health",
				title: "The three numbers that matter",
				body: 'How big the suite is, how much of it passes, and how much of it runs without a person.\n\nPassing is measured over cases that actually have a verdict — passed plus failed plus blocked — NOT over the total. Over the total, a project with 200 cases where 10 have run and all 10 passed would report "5% passing", which reads as a catastrophe rather than as "barely started". The bar beside it splits those verdicts so you can see whether the misses are failures or blockages.\n\nAutomation counts only cases that are marked automated AND carry a real automation reference, so intent recorded without a link cannot inflate it. It turns amber when it falls under the coverage target set in Settings ▸ Testing ▸ Confidence & coverage.\n\nEvery figure describes the whole filtered set, not the page on screen — so narrowing the table changes them, but paging through it does not. Hover any of them for the underlying counts.',
			},
			{
				id: "test-cases-segment",
				anchor: "test-cases-segment",
				title: "Six views of the same suite — and when to switch",
				body: 'These are not six features; they are six angles on one body of work, and each one answers a question the others cannot.\n\nStart at CASES when you know what you are looking for — it is the full table, one row per test, with the filters and the sort. Move to COVERAGE when you want the opposite question: not "what have we written" but "what have we missed". It lists work items with no case at all, and its badge counts the gap rather than the total, so it falls as you close it. Pick a feature there and it drops you back on Cases, filtered to that feature — the two tabs are meant to be used in a loop.\n\nPLANS is for when "run everything" is the wrong answer: a smoke set, a release checklist. A plan references cases rather than copying them, so editing a case updates every plan holding it. RUNS is the execution history from both sources — Fabric\'s own runs and whatever your CI reported — and it is where a failure becomes a finding someone can triage. PULL REQUESTS holds the diffs Fabric has read, so you can see what a review would be based on. QUESTIONS collects the ambiguities raised while drafting, so the thing actually blocking coverage is visible without opening every case; its badge counts only the open ones.\n\nEvery tab remembers its place in the address bar, so moving between them and pressing Back does what you expect. Hover any tab to see this again for that one.',
			},
			{
				id: "test-cases-attention",
				anchor: "test-cases-attention",
				title: "Start with what is broken",
				body: "Four one-press filters, in the order worth acting on them.\n\nFAILING is a known defect — the last run said so. BLOCKED could not reach a verdict at all: a broken environment, missing data, a dependency that never came up. That distinction matters, because blocked proves nothing in either direction while failing proves something is wrong. AWAITING REVIEW is cases an adversarial AI reviewer proposed that nobody has ruled on; accepting moves one to Draft, rejecting closes it, and either way it stays on the record rather than vanishing. NEVER RUN is the quiet one — an untested case looks exactly like a passing one in every total except this chip.\n\nEach chip is a real server-side query, so pressing it takes you to a page of exactly those cases rather than highlighting a few on the page you happened to be on. A chip only appears when its count is above zero: an invitation to a guaranteed-empty list is worse than no invitation. Pressing a second chip replaces the first rather than compounding with it, so you cannot accidentally filter your way to nothing.",
				conditional: true,
			},
			{
				id: "test-cases-about",
				anchor: "test-cases-about",
				title: "What am I looking at?",
				body: "Every tab explains itself here — what belongs in it, and what it deliberately does not do, which is usually the part that saves you looking in the wrong place. It describes whichever tab is selected, so it changes as you move along the bar.",
			},
			{
				id: "test-cases-generate-ai",
				anchor: "test-cases-generate-ai",
				title: "Draft from acceptance criteria",
				body: "This doesn't invent tests — it reads a feature's acceptance criteria and drafts editable cases with steps from them. Write good ACs on the roadmap, then generate the coverage here.",
				conditional: true,
			},
			{
				id: "test-cases-untracked",
				anchor: "test-cases-untracked",
				title: "Tests CI runs that Fabric isn't tracking",
				body: "When a pipeline reports a test that matches no case here, it still counts as work your suite does but your coverage numbers ignore. This list collects those, failing ones first, and creating a case from a row seeds it with that test's own name and file so the next sync links them automatically. It disappears once nothing is untracked.",
				conditional: true,
			},
			{
				id: "test-cases-new",
				anchor: "test-cases-new",
				title: "Author, then sync out",
				body: "Add a manual case with ordered steps and mark run results inline, then bulk-sync to your PM tool — but only tools that hold native test cases (Azure DevOps, Xray, Zephyr) accept them, which is why Sync sometimes greys out.",
				conditional: true,
			},
			{
				id: "test-cases-pagination",
				anchor: "test-cases-pagination",
				title: "A view you can send to someone",
				body: "Filters, sort and page all live in the address bar, so this exact view is a link — paste it into a ticket and the other person lands on the same rows. It also means Back works: open a case, press Back, and your filters are still there rather than reset to an unfiltered first page.",
				conditional: true,
			},
		],
	},
	{
		tab: "outcomes",
		label: "Outcomes",
		icon: TargetIcon,
		since: "2026-09-15T00:00:00.000Z",
		components: [
			{
				id: "outcomes-metrics",
				anchor: "outcomes-metrics",
				title: "Success metrics",
				body: "A metric is something you and the customer agreed to watch — with a direction (Up or Down is good) and an optional target. Record observations by hand, or give your system a signed webhook; the secret is shown once and only its hash is kept. Drift shows up in the Daily Brief.",
			},
			{
				id: "outcomes-publish",
				anchor: "outcomes-publish",
				title: "Share a customer page",
				body: "Publish creates a token-scoped read-only page with no story ids, descriptions or people on it — only what a customer should see. Copy the link, or revoke it and the link stops working immediately.",
			},
			{
				id: "outcomes-preview",
				anchor: "outcomes-preview",
				title: "What the customer sees",
				body: "The preview is the published page exactly: the project vision, accepted decisions, spike demos you can play with, shipped work with merge dates, and the metrics above. Keep the vision current — it is the first thing they read.",
			},
		],
	},
	{
		tab: "publishing-suite",
		label: "Publishing Suite",
		icon: MegaphoneIcon,
		runtimeGate: "publishingSuite",
		since: "2026-07-13T00:00:00.000Z",
		components: [
			{
				id: "publishing-suite-list",
				anchor: "publishing-suite-list",
				title: "Topics worth writing about",
				body: "Fabric analyses your project's code changes, calls, release notes and features to surface publishing topics. Set each one's status to triage your queue.",
			},
			{
				id: "publishing-suite-inbox",
				anchor: "publishing-suite-inbox",
				title: "Two sections, not one long list",
				body: "With no filter selected the queue splits in two: Recently Modified holds what you and your team are actively working on, newest first and capped at three so it stays a shortlist, and Suggested holds everything Fabric has surfaced that nobody has picked up yet. Choosing a status chip swaps back to a single flat list of just that status.",
				conditional: true,
			},
			{
				id: "publishing-suite-snooze",
				anchor: "publishing-suite-snooze",
				title: "Not now, but not never",
				body: "Snoozing hides a topic from the Inbox for a week, a month or three months, and it comes back on its own when that time is up — in whichever section its status belongs to by then. It keeps its status the whole time, so snoozing something you had already started does not lose that you started it. Declining is the permanent version; this is the one you can forget about safely.",
				conditional: true,
			},
			{
				id: "publishing-suite-scan",
				anchor: "publishing-suite-scan",
				title: "Scan for topics now",
				body: "Scan for topics looks through this project's recent work right away and adds anything worth writing about to this list — whether or not scheduled scans are turned on in Settings. It can run once an hour per project, and each run's result is listed in Refresh history.",
				conditional: true,
			},
			{
				id: "publishing-suite-new",
				anchor: "publishing-suite-new",
				title: "Add your own topic",
				body: "Have something to write about that Fabric hasn't surfaced yet? Add it manually and it joins the same queue.",
				conditional: true,
			},
			{
				id: "publishing-history",
				anchor: "publishing-history",
				title: "Every refresh, not just the last one",
				body: "This opens the history behind the list — every refresh that produced it, when each ran, whether it was scheduled or someone asked for it, and what it found. It lives behind a button rather than under the list because it is reference material: worth reaching for when the topics above are thinner than you expected, and out of the way the rest of the time. A dot on the button means the most recent refresh failed.",
			},
		],
	},
	{
		tab: "weave",
		label: "Weave",
		icon: CombineIcon,
		components: [
			{
				id: "weave-tabs",
				anchor: "weave-tabs",
				title: "Plan, monitor, create",
				body: "Three views: your plans, a live Monitor that streams a running plan's steps as they execute, and New Plan. The hero badges tell you where a plan is awaiting review or already running.",
			},
			{
				id: "weave-new-plan",
				anchor: "weave-new-plan",
				title: "Brief the agents",
				body: "Describe a task and the Pattern agent writes a step-by-step plan, each step assigned to a specialist. 'Refine with AI' has it ask clarifying questions first — a sharper brief yields sharper steps. Linking a plan to a Feature is what unlocks cloud Background Agents.",
			},
			{
				id: "weave-plan-list",
				anchor: "weave-plan-list",
				title: "Nothing runs until you approve",
				body: "Generated plans wait in 'Pending approval' — you review, revise, or approve before a single step executes. This is the safety checkpoint on autonomous agents.",
			},
		],
	},
	{
		tab: "kanban",
		label: "Coding Agents",
		icon: BotIcon,
		components: [
			{
				id: "kanban-quickstart",
				anchor: "kanban-quickstart",
				title: "Connect your machine",
				body: "Use Launch Fabric Desktop for installation and native launch options. Delegate to Remote Server loads your registered personal and team servers. Assign a published Roadmap feature through Start work; its session uses the credentials on that host.",
			},
			{
				id: "kanban-board",
				anchor: "kanban-board",
				title: "A live window, not server data",
				body: "This optional board uses its own local runtime. Its availability does not report whether a Fabric Agents server is online. Choose a published Roadmap feature and use Start work for remote assignment; follow the actual execution from that feature.",
			},
		],
	},
	{
		tab: "agent-activity",
		label: "Agent Activity",
		icon: ActivityIcon,
		components: [
			{
				id: "agent-activity-header",
				anchor: "agent-activity-header",
				title: "The agent's audit trail",
				body: "A read-only record of what the Fabric Agent actually did here — and every entry is something a human approved. It fills in only as you use and approve agent flows; nothing lands passively.",
			},
			{
				id: "agent-activity-list",
				anchor: "agent-activity-list",
				title: "Approved actions, by type",
				body: "Each row is a signed-off action — a task created, an update drafted, a session started, a skill saved. Read it as accountability ('what did the AI do?'), not a task inbox.",
			},
		],
	},
	{
		tab: "diagrams",
		label: "Diagrams",
		icon: PenToolIcon,
		components: [
			{
				id: "diagrams-header",
				anchor: "diagrams-header",
				title: "Diagrams the AI can draw",
				body: "Excalidraw canvases for this project — but the point is the AI can generate and iterate on them from chat (they land here automatically), and the editor is checkpointed so you can roll back.",
			},
			{
				id: "diagrams-new",
				anchor: "diagrams-new",
				title: "Draw it, or ask for it",
				body: "Start a blank canvas — or just ask the AI in chat to draw the architecture or flow, and it appears in this same list.",
			},
		],
	},
	{
		tab: "artifacts",
		label: "Artifacts",
		icon: CodeIcon,
		since: "2026-10-14T00:00:00.000Z",
		components: [
			{
				id: "artifacts-header",
				anchor: "artifacts-header",
				title: "Pages Fabric Agent writes for you",
				body: "Nothing here is a template. Ask Fabric Agent for a status board, a report or a small tool and it writes the whole page, saves it to this list and explains what it shows. Everyone on the project can open it.",
			},
			{
				id: "artifacts-ask",
				anchor: "artifacts-ask",
				title: "Ask for a page, or for a change",
				body: "Opens Fabric Agent already pointed at this project's Artifacts. Describe the page you want, or ask for a refresh button or a new section on an existing one, and the agent rewrites it for you.",
			},
			{
				id: "artifacts-list",
				anchor: "artifacts-list",
				title: "Open a page",
				body: "Each card is one artifact. Opening it shows the page in a sandbox with no network of its own; a button the agent wrote can read Fabric as you, and asks before it changes anything.",
				conditional: true,
			},
		],
	},
	{
		tab: "usage",
		label: "Usage",
		icon: ReceiptIcon,
		components: [
			{
				id: "usage-range",
				anchor: "usage-range",
				title: "Time range",
				body: "Choose 7 / 30 / 90 days or all-time for the selected view.",
			},
			{
				id: "usage-ai-outcomes",
				anchor: "usage-ai-outcomes",
				title: "See what happened to AI suggestions",
				body: "Switch between Cost and AI outcomes to review waiting proposals, acceptance, review time, and what stayed as applied.",
				conditional: true,
			},
			{
				id: "usage-summary",
				conditional: true,
				anchor: "usage-summary",
				title: "Platform spend vs your own keys",
				body: "The distinction that matters: usage on your own API keys (BYOK) runs on your account and Fabric doesn't bill it — shown separately from platform spend. Check here before worrying about a bill.",
			},
			{
				id: "usage-breakdown",
				conditional: true,
				anchor: "usage-breakdown",
				title: "Find what's burning budget",
				body: "Re-pivot spend by model, provider, task type, or agent — the fastest way to spot which agent or task is driving cost.",
			},
		],
	},
	{
		tab: "problem-log",
		label: "Problem Log",
		icon: TriangleAlertIcon,
		since: "2026-10-14T00:00:00.000Z",
		components: [
			{
				id: "problem-log-list",
				anchor: "problem-log-list",
				title: "What went wrong, counted once",
				body: "Fabric records failed PM syncs, background jobs, notification deliveries, server errors and access denials here as they happen. A repeat of the same problem adds to its count instead of a new row; open an entry to mark it resolved — the change and your note go to the audit log.",
			},
		],
	},
	{
		tab: "atlas",
		label: "Atlas",
		icon: NetworkIcon,
		enabled: ATLAS_ENABLED,
		components: [
			{
				id: "atlas-analyze",
				anchor: "atlas-analyze",
				title: "Map your codebase with AI",
				body: "One click runs an AI pass that reads the repo and derives two lenses over the same graph — a Business view of capabilities and a Technical view of modules and dependencies. Re-run anytime to refresh after changes.",
				conditional: true,
			},
			{
				id: "atlas-view-switch",
				anchor: "atlas-view-switch",
				title: "Three views — and a code chat",
				body: "Overview (dashboard + export), Graph (interactive, with an always-on AI chat that answers questions and links to real nodes), and System — the cross-repo map that unlocks once you've analyzed two or more connected repos.",
				conditional: true,
			},
		],
	},
	{
		tab: "settings",
		label: "Project Settings",
		icon: SettingsIcon,
		components: [
			{
				id: "project-settings-search",
				anchor: "project-settings-search",
				title: "Find a setting",
				body: "Type a setting's name to see it as you type, or describe what you want to configure and search with AI. Select a result to open it in this project.",
			},
			{
				id: "project-settings-nav",
				anchor: "project-settings-nav",
				title: "This is the project's AI wiring",
				body: "Not cosmetics: Knowledge = what agents can read, Development = connected repositories, Project Management = where roadmap work syncs to your PM tool, Connections = every account and saved credential the project uses and whether it works, Machines & execution = where you connect a machine and check access before sending work, Retrieval = how RAG chunks it, Environments = the deployment targets automation points at, Testing = the QA policy (rigor, evidence, sceptic roles) agents follow. The green dot means an area is configured, so it doubles as a setup checklist.",
			},
			{
				id: "project-settings-content",
				anchor: "project-settings-content",
				title: "Start with Knowledge and Development",
				body: "The highest-leverage stops for a new project: connect a PRD source under Knowledge so specs and agents have ground truth, connect your repo under Development so delegation works, and connect your PM tool under Project Management so roadmap sync works.",
			},
			{
				id: "project-databricks-knowledge",
				anchor: "project-databricks-knowledge",
				title: "Bring your Databricks corpus along",
				body: "If your org connected Databricks Vector Search, bind this project to specific indexes here (read-only). Agents in the project get a search tool over that corpus, and 'Update using context' folds matching chunks in as an external, undated source — reconnect or disconnect freely, nothing is copied.",
				// Renders only on the Knowledge sub-tab, and only when the
				// workspace has an active Databricks connection.
				conditional: true,
			},
		],
	},

	// ── Top-level app / sidebar pages ──────────────────────────────────────
	{
		tab: "agents",
		app: true,
		label: "AI Agents",
		icon: BotIcon,
		components: [
			{
				id: "agents-scope-filter",
				anchor: "agents-scope-filter",
				title: "Three kinds of agent, unified",
				body: "One registry for Fabric's built-in system agents, the ones you build, and external agents you register over A2A/MCP. The catalog filters distinguish system and organization agents; every agent operates within the selected organization.",
			},
			{
				id: "agents-new",
				anchor: "agents-new",
				title: "An agent is what you attach to it",
				body: "Start with a purpose, optional project and expected output. Advanced configuration reveals tools, skills, loops and triggers while preserving your draft. Sidekick opens with a welcome question and proposes changes for review; its prompt stays visible at the bottom. Preview tests unsaved instructions. Insights opens saved-agent run evidence. Opening the builder does not start an AI request. Click a saved agent to open its details drawer. Use Run agent for a background task, Runs to inspect results, or Triggers to set a schedule. Edit opens the full builder. Runs & History provides paged, searchable execution history; open a completed project result to check its answer against exact phrases. Import agent previews a Fabric definition and creates a draft; reconnect its organization resources before running it.",
			},
			{
				id: "agent-builder-workspace",
				anchor: "agent-builder-workspace",
				title: "Configure, test, and improve",
				body: "The full-height editor aligns the agent title and close control with the Sidekick, Preview, and Insights tabs at the top of the two panes, with independent scrolling and a visible chat prompt. Sidekick proposes changes for review. Preview tests unsaved instructions without tools or knowledge; save and run the agent to test its full configuration. Insights shows real saved-agent runs. On smaller screens, switch between Configuration and Assistant. Save and Cancel stay at the bottom; Close returns to where you opened the editor and asks before discarding unsaved configuration.",
				conditional: true,
			},
			{
				id: "agent-details-overview",
				anchor: "agent-details-overview",
				title: "Inspect first, edit when needed",
				body: "Click a saved agent to inspect its instructions and connections without leaving the directory. Edit opens the full builder. Run agent asks for a task before starting work; closing the drawer leaves accepted work running.",
				conditional: true,
			},
			{
				id: "agents-runs",
				anchor: "agents-runs",
				title: "Find the result you need",
				body: "Runs shows recent execution metadata for the agent owner. Runs & History searches earlier versions and pages through large histories. Every full-history row names its agent. Select an agent name to narrow the history; the heading names the selected agent and All agents restores the combined view. Filter by task, status, trigger or date, then select one run to load its output and recorded steps.",
				conditional: true,
			},
			{
				id: "agents-featured",
				anchor: "agents-featured",
				title: "Start with the orchestrator",
				body: "The featured orchestrator routes your task through the available agents in Advisor. Start here when you need help choosing an agent.",
			},
		],
	},
	{
		tab: "prompts",
		app: true,
		label: "Prompts",
		icon: FileTextIcon,
		enabled: PROMPTS_ENABLED,
		components: [
			{
				id: "prompts-tabs",
				anchor: "prompts-tabs",
				title: "The control panel for Fabric's AI",
				body: "Prompts is the library: every prompt you and your team own, filtered by whose default is in force. Actions flips to the same prompts grouped by the work they do — pick the thing you are trying to do and see every prompt that could serve it, with the one currently running marked.",
			},
			{
				id: "prompts-scope",
				anchor: "prompts-scope",
				title: "System, org, or yours",
				body: "Prompts come in three scopes. You can't edit a SYSTEM prompt in place — the pattern is Duplicate → edit → 'Set as Default', which makes your version win by precedence without touching the global one.",
			},
			{
				id: "prompts-new",
				anchor: "prompts-new",
				title: "Reusable and templated",
				body: "Prompts support variables and Handlebars/Mustache/Liquid/Jinja templating, and the same prompt can drive documents, agents, or workflows — write once, parameterize everywhere.",
			},
		],
	},
	{
		tab: "projects",
		app: true,
		label: "Projects",
		icon: FolderKanbanIcon,
		components: [
			{
				id: "projects-status-filter",
				anchor: "projects-status-filter",
				title: "The delivery lifecycle",
				body: "Projects move through Draft → Active → Completed → Archived. A Draft is one you started but never finished setting up — the Draft pill and the resume banner are how you get back into it.",
			},
			{
				id: "projects-search",
				anchor: "projects-search",
				title: "Find any project",
				body: "Jump to a project by name. In your personal space, projects shared with you from other orgs show up in their own 'Shared with me' section.",
			},
			{
				id: "projects-new",
				anchor: "projects-new",
				title: "A project is a whole initiative",
				body: "Not just a name — it scaffolds the full project: documents, roadmap, agents, code map, reports. (A 'library', by contrast, is just a document knowledge base.) This is the real starting move in Fabric.",
			},
		],
	},
	{
		tab: "workflows",
		app: true,
		label: "Workflows",
		icon: WorkflowIcon,
		components: [
			{
				id: "workflows-new",
				anchor: "workflows-new",
				title: "One workflow studio",
				body: "Create or select a saved workflow in the navigator. Add connected integration, AI, and logic steps on the canvas; configure each step in the inspector. Use the Workflow Assistant to build a graph from a prompt.",
			},
			{
				id: "workflows-status-filter",
				anchor: "workflows-status-filter",
				title: "Filter saved workflows",
				body: "Choose a status and combine it with Scheduled to narrow the navigator. Search applies alongside these filters. Open a workflow to save, publish, and inspect its runs.",
			},
			{
				id: "workflows-search",
				anchor: "workflows-search",
				title: "Find and inspect workflows",
				body: "Search and filter saved workflows in the navigator. Open Runs and select an execution, then click a step to read its result first. Details shows the full execution; Back to editing returns to the draft.",
			},
		],
	},
	{
		tab: "integrations",
		app: true,
		label: "Connections",
		icon: PlugIcon,
		components: [
			{
				id: "integrations-add",
				anchor: "integrations-add",
				title: "The reliable way to connect a tool",
				body: "Connect GitHub/GitLab, Jira, Teams, Slack and more here — the OAuth-managed, first-class path (more reliable than wiring the same system as a raw MCP server). Everything you connect feeds agents, workflows, and report data sources.",
			},
			{
				id: "integrations-capability-filter",
				anchor: "integrations-capability-filter",
				title: "Search vs Actions — the key idea",
				body: "Every connector has two independent powers: Search (Fabric can retrieve from that tool) and Actions (agents can operate it) — or Hybrid for both. The count badges show your current reach at a glance.",
			},
			{
				id: "integrations-search",
				anchor: "integrations-search",
				title: "Find a connector",
				body: "Search the catalog by name, or by the kind of data you want to reach.",
			},
		],
	},
	{
		tab: "workspaces",
		app: true,
		label: "Workspaces",
		icon: LayersIcon,
		components: [
			{
				id: "workspaces-new",
				anchor: "workspaces-new",
				title: "A knowledge base you can chat with",
				body: "A workspace is a document bucket agents retrieve from — and you can chat with its docs directly. It's the reusable knowledge layer Reports and agents point at (different from a Project, which runs an initiative).",
			},
			{
				id: "workspaces-card",
				anchor: "workspaces-card",
				title: "What a workspace holds",
				body: "Each card shows its document count against the limit, how many chats you've had with it, and its type — plus archive/reactivate. This is where the value lives, not the name.",
				conditional: true,
			},
			{
				id: "workspaces-status-filter",
				anchor: "workspaces-status-filter",
				title: "Archived are hidden by default",
				body: "You're seeing Active workspaces only. Archiving is non-destructive — flip this to find and reactivate an old one anytime.",
			},
		],
	},
	{
		tab: "pages",
		app: true,
		label: "Pages",
		icon: LayoutPanelTopIcon,
		since: "2026-10-14T00:00:00.000Z",
		components: [
			{
				id: "pages-new",
				anchor: "pages-new",
				title: "Describe the page you want",
				body: "A Page is an interactive experience Fabric Agent writes for your organization, shared with everyone in it unless you ask for it to stay private. Describe what you want to see and it writes the whole page, opens it here and explains it. Nothing is a template, so ask for a refresh button or a new section and it rewrites the page.",
			},
			{
				id: "pages-list",
				anchor: "pages-list",
				title: "Your organization's pages",
				body: "Each card is one Page you can open, with who it is shared with: your own, and the ones shared with the organization. Open one to read it, ask Fabric Agent to change it, or change who can open it.",
				conditional: true,
			},
		],
	},
	{
		tab: "time",
		app: true,
		label: "My time",
		icon: ClockIcon,
		since: "2026-11-11T00:00:00.000Z",
		components: [
			{
				id: "time-view-switch",
				anchor: "time-view-switch",
				title: "Your month, week or one day",
				body: "Month shows a calendar of your hours per day. Week shows your hours per project and day. Day lists one day's entries and the line to log more. The arrows step back and forward, and the total on the right counts only the period on screen.",
			},
			{
				id: "time-log-time",
				anchor: "time-log-time",
				title: "Log time in one line",
				body: "Log time opens the entry line for the selected day. Type a duration such as 1h 30m and press Enter; project and activity start from your last entry. Note, billable and time zone are under More.",
				conditional: true,
			},
			{
				id: "time-start-timer",
				anchor: "time-start-timer",
				title: "Or run a timer",
				body: "Start timer times the project, activity and work item in the entry line. A small timer at the bottom right of every page pauses it, and Stop and save turns it into entries under the same rules as typed time. The gear beside the title turns the widget and reminders on or off.",
				conditional: true,
			},
			{
				id: "time-suggestions",
				anchor: "time-suggestions",
				title: "Time to confirm",
				body: "Check my activity suggests time from your own meetings, calendar, test runs and work item edits, one line each. Type or keep the duration and press Confirm, or choose Not work time. Open a row to change its note, billable, activity or work item first.",
				conditional: true,
			},
			{
				id: "time-week-table",
				anchor: "time-week-table",
				title: "Hours per project and day",
				body: "One row per project you logged time on this week, with totals per row and per day. Select a day or a cell to open that day and change its entries. Expand a project's row to see each entry as a bar sized by its time.",
				conditional: true,
			},
			{
				id: "time-month-calendar",
				anchor: "time-month-calendar",
				title: "Your month at a glance",
				body: "Every day of the month with its total and its biggest projects. Select a day to open it and change its entries. Days with time waiting to be confirmed carry a dot.",
				conditional: true,
			},
			{
				id: "time-day-strip",
				anchor: "time-day-strip",
				title: "Jump between days",
				body: "Each day of the week with its total. Select one to see its entries and log time on it; the selected day has a heavier border.",
				conditional: true,
			},
			{
				id: "time-quick-entry",
				anchor: "time-quick-entry",
				title: "Add an entry",
				body: "Duration first, then project, activity and an optional work item. A project that needs start and stop times asks for both instead; for work past midnight, choose the next day as the stop date.",
				conditional: true,
			},
		],
	},
	{
		tab: "mcp-servers",
		app: true,
		label: "MCP Servers",
		icon: ServerIcon,
		components: [
			{
				id: "mcp-servers-add-registry",
				anchor: "mcp-servers-add-registry",
				title: "The fastest path: the registry",
				body: "Pick a known server (GitHub, Slack, Notion, GitLab…) and it prefills transport and auth. Note: if Fabric already offers a first-class Integration for that tool, the built-in connector is usually the better choice.",
			},
			{
				id: "mcp-servers-add-custom",
				anchor: "mcp-servers-add-custom",
				title: "Custom servers — and how agents pick",
				body: "Register any server by URL. The Description, Domain Keywords and Example Queries fields aren't decoration — they drive which server an agent reaches for when you have many. Keys are stored encrypted; 'Test Connection' verifies before use.",
			},
			{
				id: "mcp-servers-search",
				anchor: "mcp-servers-search",
				title: "MCP vs Integrations",
				body: "MCP is the open 'bring anything' surface; Integrations is the curated, first-class list. Use an Integration when one exists for your tool; use MCP for everything else.",
			},
		],
	},
	{
		tab: "reports-hub",
		app: true,
		label: "Reports",
		icon: ClipboardListIcon,
		hiddenWhen: "reportSuite",
		components: [
			{
				id: "reports-hub-tabs",
				anchor: "reports-hub-tabs",
				title: "Templates vs My Instances",
				body: "A template is a recipe — it declares data sources, required integrations, AI agents, and a schedule. 'My Instances' are the ones you've configured and are actually running. New users conflate the two.",
			},
			{
				id: "reports-template-card",
				anchor: "reports-template-card",
				title: "The card is a readiness checklist",
				body: "A template's chips turn green when the MCP server it needs is connected, amber 'Needs configuration' when not — so you can see whether a report will run before you start it. 'Use Template' opens the instance wizard.",
				conditional: true,
			},
			{
				id: "reports-category-filter",
				anchor: "reports-category-filter",
				title: "Browse by what you're summarizing",
				body: "Categories map to the source material — Development, Communication, Video & Audio, Business — each needing different data connections.",
				conditional: true,
			},
			{
				id: "reports-new-template",
				anchor: "reports-new-template",
				title: "Roll your own recipe",
				body: "When no gallery template fits, build a custom one — pick its data sources, agents, output format, and schedule. Instance evidence settings define the report period, timezone and calendar independently of cadence. Choose organization or project audience at creation; later audience changes require a new report.",
				conditional: true,
			},
		],
	},
	{
		tab: "skills",
		app: true,
		label: "Skills",
		icon: SparklesIcon,
		components: [
			{
				id: "skills-new",
				anchor: "skills-new",
				title: "A skill is know-how, not code",
				body: "You author Markdown — one focused capability (a process, guidelines, examples) that's injected into an agent's system prompt at runtime. Write it once and any agent reuses it; keep it single-purpose so it doesn't dilute the agent.",
			},
			{
				id: "skills-sort",
				anchor: "skills-sort",
				title: "Find battle-tested ones",
				body: "Sort by Popular to surface skills agents actually rely on, and use the scope control to separate Fabric's built-in SYSTEM skills from your org's and your own.",
			},
			{
				id: "skills-search",
				anchor: "skills-search",
				title: "Skill vs tool vs prompt",
				body: "A skill teaches how to do something well; a built-in tool or MCP gives an agent a new action; a prompt is a bound instruction template. Skills are the know-how layer you attach to agents.",
			},
		],
	},
	{
		tab: "agent-templates",
		app: true,
		label: "Agent Templates",
		icon: BotIcon,
		components: [
			{
				id: "agent-templates-category-filter",
				anchor: "agent-templates-category-filter",
				title: "Blueprints by the job",
				body: "Templates are pre-written agent blueprints organized by function — Engineering, Data, Sales, Support, Product. Each card previews the actual instructions and its use count, so you can judge fit before you commit.",
			},
			{
				id: "agent-templates-create-agent",
				anchor: "agent-templates-create-agent",
				title: "A template just seeds the builder",
				body: "'Use this template' pre-fills the same agent builder you'd get from scratch — you still add knowledge, tools, and a name before the agent exists. A blueprint you customize, not a finished agent. (Different from Automation Templates, which are browser macros.)",
			},
			{
				id: "agent-templates-search",
				anchor: "agent-templates-search",
				title: "Find and @-mention",
				body: "Search the gallery by name — and note templates are @-mentionable elsewhere in Fabric, so a good one becomes shared team infrastructure.",
			},
		],
	},
	{
		tab: "automation-templates",
		app: true,
		label: "Automation Templates",
		icon: CombineIcon,
		components: [
			{
				id: "automation-templates-new",
				anchor: "automation-templates-new",
				title: "Record once, replay with inputs",
				body: "These are real browser automations, not LLM calls — usually born from a browser task you already ran, then saved as a reusable, parameterized template (URLs, selectors, JSON) you replay deterministically. A different subsystem from Workflows.",
			},
			{
				id: "automation-templates-visibility",
				anchor: "automation-templates-visibility",
				title: "Share proven automations",
				body: "Private vs Public is a sharing control — make one public and a working automation becomes team infrastructure. Cards show run counts and last-used as social proof.",
			},
			{
				id: "automation-templates-search",
				anchor: "automation-templates-search",
				title: "Find a saved automation",
				body: "Search your saved browser automations by name.",
			},
		],
	},
	{
		tab: "app-settings",
		app: true,
		label: "Settings",
		icon: SettingsIcon,
		components: [
			{
				id: "settings-nav",
				anchor: "settings-nav",
				title: "Do this first: AI Providers",
				body: "This menu spans your whole account — but the make-or-break page is AI Providers: connect an LLM key (OpenAI, Anthropic, Azure…) or nothing AI in Fabric works. Then AI Models routes each task to the right model. Everything else — integrations, MCP, billing, audit log — clusters below.",
			},
		],
	},
];

/** Look up the detailed page tour for a project tab (if one exists + enabled per `gates`). */
export function pageForTab(
	tab: string | null | undefined,
	gates: GsRuntimeGates,
): GsPage | null {
	if (!tab) {
		return null;
	}
	const page = GET_STARTED_PAGES.find((p) => p.tab === tab);
	return page && isGsEntryEnabled(page, gates) ? page : null;
}

/**
 * The components of `page` this viewer may be walked through: the ones whose
 * own `runtimeGate` is on (or that have none), each with the copy its
 * `gatedCopy` gate selects. The single place page tours and "Show me" read
 * components from, so a gated component cannot be spotlighted by one path
 * while another withholds it, nor described differently by each.
 */
export function pageComponentsFor(
	page: GsPage,
	gates: GsRuntimeGates,
): readonly GsPageComponent[] {
	return page.components
		.filter((component) => isGsEntryEnabled(component, gates))
		.map((component) =>
			component.gatedCopy && gates[component.gatedCopy.runtimeGate]
				? {
						...component,
						title: component.gatedCopy.title,
						body: component.gatedCopy.body,
					}
				: component,
		);
}

/**
 * Pages introduced on/before this instant are treated as already-known to users
 * who existed before the get-started rollout — they aren't auto-opened for them.
 * A page whose `since` is AFTER this baseline is a genuinely new feature and
 * auto-opens once for everyone (see the first-visit effect in
 * GetStartedController). Bump the `since` on a page — never this constant.
 */
export const ONBOARDING_PAGE_BASELINE = "2026-07-09T00:00:00.000Z";

/** True when a page's tour was introduced after the baseline (a new feature). */
export function isNewlyIntroducedPage(page: GsPage): boolean {
	return page.since != null && page.since > ONBOARDING_PAGE_BASELINE;
}

/** All in-page component anchors the page tours depend on (drift test). */
export function pageComponentAnchors(): string[] {
	const ids = new Set<string>();
	for (const page of GET_STARTED_PAGES) {
		for (const component of page.components) {
			ids.add(component.anchor);
		}
	}
	return [...ids];
}
