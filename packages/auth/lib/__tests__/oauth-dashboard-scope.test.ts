import { describe, expect, it } from "vitest";
import { authorizeOAuthDashboardScope } from "../oauth-dashboard-scope";
import { OAUTH_DEFAULT_SCOPES, OAUTH_SCOPES } from "../oauth-scopes";

describe("explicit project dashboard consent", () => {
	it("offers the capability for explicit registration while preserving existing defaults", () => {
		expect(OAUTH_SCOPES).toContain("dashboard:read");
		expect(OAUTH_DEFAULT_SCOPES).not.toContain("dashboard:read");
	});
	it("permits dashboard access only for a project binding", () => {
		expect(() =>
			authorizeOAuthDashboardScope(["dashboard:read"], true),
		).not.toThrow();
		expect(() =>
			authorizeOAuthDashboardScope(["dashboard:read"], false),
		).toThrow();
	});
	it("leaves existing project and organization scopes unchanged", () => {
		for (const projectBound of [false, true]) {
			expect(() =>
				authorizeOAuthDashboardScope(
					OAUTH_DEFAULT_SCOPES,
					projectBound,
				),
			).not.toThrow();
		}
	});
});
