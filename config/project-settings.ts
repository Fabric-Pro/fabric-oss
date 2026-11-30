export const PROJECT_SETTINGS_SEARCH_MAX_QUERY_LENGTH = 500;

export const PROJECT_SETTINGS_SECTIONS = [
	{
		id: "general",
		label: "General",
		description: "Name, phase, retention",
	},
	{
		id: "engagement",
		label: "Engagement",
		description: "Profile, gates, approvers, vision",
	},
	{
		id: "ai-assistant",
		label: "AI assistant",
		description: "Questions, testing depth, read-only",
	},
	{
		id: "navigation",
		label: "Navigation",
		description: "Project tabs",
	},
	{
		id: "knowledge",
		label: "Knowledge",
		description: "PRD sources, transcripts",
	},
	{
		id: "development",
		label: "Development",
		description: "Repositories & Git",
	},
	{
		id: "project-management",
		label: "Project Management",
		description: "PM tool, feature stages, work item types",
	},
	{
		id: "agent-runtime",
		label: "Agent Runtime",
		description: "Desktop, remote servers, harness",
	},
	{
		id: "members",
		label: "Members",
		description: "Team access & invitations",
	},
	{
		id: "time-tracking",
		label: "Time tracking",
		description: "Project type, entry rules",
	},
	{
		id: "retrieval",
		label: "Retrieval",
		description: "RAG config & chunking",
	},
	{
		id: "environments",
		label: "Environments",
		description: "Deployment targets",
	},
	{
		id: "testing",
		label: "Testing",
		description: "Policy, depth, CI, sceptics",
	},
	{
		id: "newsletter",
		label: "Newsletter",
		description: "External release notes & subscribers",
	},
	{
		id: "publishing",
		label: "Publishing Suite",
		description: "Suggestion cadence & lookback",
	},
	{
		id: "danger",
		label: "Danger Zone",
		description: "Delete project",
	},
] as const;

export type SettingsTab = (typeof PROJECT_SETTINGS_SECTIONS)[number]["id"];
