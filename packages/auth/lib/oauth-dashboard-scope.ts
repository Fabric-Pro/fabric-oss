import { APIError } from "better-auth/api";

export function authorizeOAuthDashboardScope(
	scopes: readonly string[],
	projectBound: boolean,
): void {
	if (scopes.includes("dashboard:read") && !projectBound) {
		throw new APIError("FORBIDDEN", {
			error: "access_denied",
			error_description:
				"Dashboard access requires explicit consent for one project.",
		});
	}
}
