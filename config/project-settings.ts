export const PROJECT_SETTINGS_SEARCH_MAX_QUERY_LENGTH = 500;

export const PROJECT_SETTINGS_SECTIONS = [
	{
		id: "general",
		label: "General",
		description: "Name, phase, retention",
		/** What the section holds, so search finds a setting by its own name. */
		keywords:
			"project name, rename, phase, retention, removed attachments, recipient branding, logo",
	},
	{
		id: "engagement",
		label: "Engagement",
		description: "Profile, gates, approvers, vision",
		keywords:
			"engagement profile, governed, explore, delegated, gates, approvers, approval, vision",
	},
	{
		id: "ai-assistant",
		label: "AI assistant",
		description: "Questions, testing depth, read-only",
		keywords:
			"read-only, clarifying questions, testing depth, QA depth, action prompts",
	},
	{
		id: "navigation",
		label: "Navigation",
		description: "Project tabs",
		keywords: "tabs, tab visibility, hide tabs, show tabs",
	},
	{
		id: "knowledge",
		label: "Knowledge",
		description: "PRD sources, transcripts",
		keywords:
			"PRD, Google Docs, Databricks, meeting transcripts, transcript folders, Teams channel, Teams chat, Slack channel, chat monitors, work capture, action items, action item routing, pre-investigate, pre-investigation, investigation threshold",
	},
	{
		id: "development",
		label: "Development",
		description: "Repositories & Git",
		keywords:
			"repositories, GitHub, GitLab, Bitbucket, Azure Repos, branches, code index, codebase indexing",
	},
	{
		id: "project-management",
		label: "Project Management",
		description: "PM tool, feature stages, work item types",
		keywords:
			"PM tool, Jira, Azure DevOps, Linear, GitHub Issues, Fizzy, ticket sync, auto-push, status sync, terminal statuses, field mapping, feature stages, work item types, initiatives, categories, area, auto-fill, category instruction",
	},
	{
		id: "connections",
		label: "Connections",
		description: "Accounts & credentials in use",
		keywords: "accounts, credentials, tokens, keys, integrations",
	},
	{
		id: "agent-runtime",
		label: "Machines & execution",
		description: "Connection, access and routing",
		keywords:
			"agent runtime, pairing, machines, remote servers, Fabric Desktop, harness, coding tasks, MCP, CLI, execution defaults",
	},
	{
		id: "members",
		label: "Members",
		description: "Team access & invitations",
		keywords: "team, access, invitations, invite, roles, guests",
	},
	{
		id: "time-tracking",
		label: "Time tracking",
		description: "Project type, entry rules",
		keywords: "timesheets, billable, entry rules, time report",
	},
	{
		id: "retrieval",
		label: "Retrieval",
		description: "RAG config & chunking",
		keywords: "RAG, chunking, embeddings, search",
	},
	{
		id: "environments",
		label: "Environments",
		description: "Deployment targets",
		keywords: "deployment targets, staging, production, URLs",
	},
	{
		id: "testing",
		label: "Testing",
		description: "Policy, depth, CI, sceptics",
		keywords: "testing policy, QA, test depth, CI, sceptics, test cases",
	},
	{
		id: "newsletter",
		label: "Newsletter",
		description: "External release notes & subscribers",
		keywords: "release notes, subscribers, stakeholder updates",
	},
	{
		id: "publishing",
		label: "Publishing Suite",
		description: "Suggestion cadence & lookback",
		keywords: "topic suggestions, cadence, lookback, posts",
	},
	{
		id: "danger",
		label: "Danger Zone",
		description: "Delete project",
		keywords: "delete project",
	},
] as const;

export type SettingsTab = (typeof PROJECT_SETTINGS_SECTIONS)[number]["id"];

/**
 * DOM ids of the cards inside a settings section, so a deep link
 * (`?settingsAnchor=`) and search can scroll to the card itself.
 */
export const PROJECT_SETTINGS_CARD_ANCHORS = {
	pmTool: "project-pm-settings",
	stageVisibility: "project-stage-visibility-settings",
	initiatives: "project-initiatives-settings",
	categories: "project-categories-settings",
} as const;

/**
 * The card each keyword of a section lives in. Search finds "categories" in
 * Project Management by its keyword; this sends it on to the Categories card
 * rather than the top of a long section. Keys must be keywords of that section.
 */
export const PROJECT_SETTINGS_KEYWORD_ANCHORS: Partial<
	Record<SettingsTab, Record<string, string>>
> = {
	"project-management": {
		"feature stages": PROJECT_SETTINGS_CARD_ANCHORS.stageVisibility,
		initiatives: PROJECT_SETTINGS_CARD_ANCHORS.initiatives,
		categories: PROJECT_SETTINGS_CARD_ANCHORS.categories,
		area: PROJECT_SETTINGS_CARD_ANCHORS.categories,
		"auto-fill": PROJECT_SETTINGS_CARD_ANCHORS.categories,
		"category instruction": PROJECT_SETTINGS_CARD_ANCHORS.categories,
	},
};
