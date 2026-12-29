import { orpc } from "@shared/lib/orpc-query-utils";

// Suggest the same personal GitHub.com accounts in repository setup and
// Stella. Each consumer still resolves access server-side on use.
export function savedGitHubAccounts(organizationId: string) {
	return orpc.credentialManager.list.queryOptions({
		input: { organizationId, provider: "GITHUB" },
		staleTime: 0,
		select: ({ credentials }) =>
			credentials.filter(
				(c) =>
					c.ownedByMe &&
					c.principal === "USER" &&
					c.origin === "https://github.com" &&
					["ACTIVE", "EXPIRING"].includes(c.status) &&
					["OAUTH", "PAT", "GITHUB_APP_USER"].includes(c.kind),
			),
		retry: false,
	});
}
