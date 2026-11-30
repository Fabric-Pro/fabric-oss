/** Provider pairs supported by the explicit link-from-Actions operation. */
const LINKABLE_PROVIDER_MAP: Record<
	string,
	{ workflowProvider: string; dataConnectionProvider: string }
> = {
	ASANA: { workflowProvider: "ASANA", dataConnectionProvider: "ASANA" },
	BITBUCKET: {
		workflowProvider: "BITBUCKET",
		dataConnectionProvider: "BITBUCKET",
	},
	GITHUB: { workflowProvider: "GITHUB", dataConnectionProvider: "GITHUB" },
	GITLAB: { workflowProvider: "GITLAB", dataConnectionProvider: "GITLAB" },
	GMAIL: { workflowProvider: "GMAIL", dataConnectionProvider: "GMAIL" },
	GOOGLE_DRIVE: {
		workflowProvider: "GOOGLE_DRIVE",
		dataConnectionProvider: "GOOGLE_DRIVE",
	},
	HUBSPOT: {
		workflowProvider: "HUBSPOT",
		dataConnectionProvider: "HUBSPOT",
	},
	INTERCOM: {
		workflowProvider: "INTERCOM",
		dataConnectionProvider: "INTERCOM",
	},
	LINEAR: { workflowProvider: "LINEAR", dataConnectionProvider: "LINEAR" },
	// TEAMS uses MICROSOFT_GRAPH as the workflow provider
	TEAMS: {
		workflowProvider: "MICROSOFT_GRAPH",
		dataConnectionProvider: "TEAMS",
	},
	MICROSOFT_365: {
		workflowProvider: "MICROSOFT_GRAPH",
		dataConnectionProvider: "MICROSOFT_365",
	},
	NOTION: { workflowProvider: "NOTION", dataConnectionProvider: "NOTION" },
	SLACK: { workflowProvider: "SLACK", dataConnectionProvider: "SLACK" },
};

export function getLinkableProviderInfo(provider: string) {
	return LINKABLE_PROVIDER_MAP[provider] ?? null;
}
