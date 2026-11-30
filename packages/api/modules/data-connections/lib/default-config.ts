import type { DataConnectionProvider } from "@repo/database";

export function buildDefaultDataConnectionConfig(input: {
	provider: DataConnectionProvider;
	login?: string;
}): Record<string, unknown> {
	switch (input.provider) {
		case "AIRTABLE":
			return {};
		case "ASANA":
			return {};
		case "BITBUCKET":
			return {
				includeIssues: true,
				includePullRequests: true,
			};
		case "DROPBOX":
			return {
				includePaperDocs: true,
			};
		case "GITHUB":
			return {
				owner: input.login,
				includeIssues: true,
				includePullRequests: true,
				includeDiscussions: false,
				includeCode: false,
			};
		case "SLACK":
			return {
				includePublicChannels: true,
				includePrivateChannels: false,
				includeThreads: true,
			};
		case "NOTION":
			return {
				includePages: true,
			};
		case "GOOGLE_DRIVE":
			return {
				includeSharedDrives: true,
			};
		case "HUBSPOT":
			return {
				objectTypes: ["tickets", "companies", "deals", "contacts"],
			};
		case "LINEAR":
			return {};
		case "GMAIL":
			return {
				labelIds: ["INBOX"],
				includeSpamTrash: false,
			};
		case "GITLAB":
			return {
				includeIssues: true,
				includeMergeRequests: true,
			};
		case "INTERCOM":
			return {
				includeArticles: true,
				includeConversations: true,
			};
		case "MICROSOFT_365":
			return {
				includeSharePoint: true,
				includeOneDrive: true,
				includeTeams: false,
			};
		default:
			return {};
	}
}
