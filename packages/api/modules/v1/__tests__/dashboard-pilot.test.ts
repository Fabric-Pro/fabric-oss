import { ORPCError } from "@orpc/server";
import { Permissions } from "@repo/permissions";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
	ExternalApiContext,
	ExternalApiVariables,
} from "../../external-api/types";

const m = vi.hoisted(() => ({
	status: vi.fn(),
	draft: vi.fn(),
	resolve: vi.fn(),
}));
vi.mock("../../projects/lib/dashboard-pilot", () => ({
	getDashboardPilotStatus: m.status,
	generateDashboardPilotDraft: m.draft,
}));
vi.mock("../contexts", () => ({ resolveContextProject: m.resolve }));
vi.mock("@repo/database", () => ({
	canCreateOrganizationPrompts: vi.fn(),
	canCreateProjectInOrganization: vi.fn(),
	canExecuteOrganizationAgents: vi.fn(),
	canRunOrganizationWorkflows: vi.fn(),
	canUpdateOrganizationPrompts: vi.fn(),
	canUseOrganizationAiChat: vi.fn(),
	canUseOrganizationIntegrations: vi.fn(),
}));
vi.mock("../../users/procedures/api-keys/verify", () => ({
	verifyUserApiKey: vi.fn(),
}));

import { registerDashboardPilotRoutes } from "../dashboard-pilot";
import { registerDashboardPilotHeaders } from "../dashboard-pilot-headers";

const credential: ExternalApiContext = {
	keyType: "oauth",
	keyId: "example-client",
	keyPrefix: "example-prefix",
	userId: "example-user",
	organizationId: "example-org",
	boundProjectId: "example-project",
	scopes: ["dashboard:read"],
};
const path = "/projects/example-project/contexts/dashboard";
function request(draft = false, context = credential, body = "{}", query = "") {
	const app = new Hono<{ Variables: ExternalApiVariables }>();
	registerDashboardPilotHeaders(app);
	app.use("*", async (c, next) => {
		c.set("externalApiContext", context);
		await next();
	});
	registerDashboardPilotRoutes(app);
	return app.request(
		`${path}${draft ? "/draft" : ""}${query}`,
		draft
			? {
					method: "POST",
					headers: { "content-type": "application/json" },
					body,
				}
			: undefined,
	);
}
beforeEach(() => {
	vi.resetAllMocks();
	m.resolve.mockResolvedValue({
		userId: credential.userId,
		organizationId: credential.organizationId,
	});
	m.status.mockResolvedValue({ status: "available" });
	m.draft.mockResolvedValue({
		status: "ready",
		asOf: "2026-11-29T12:00:00.000Z",
		draft: "Example summary",
	});
});
describe("private dashboard REST transport", () => {
	it.each([false, true])(
		"forwards the authenticated project and caller for draft=%s",
		async (draft) => {
			const response = await request(draft);
			expect(response.status).toBe(200);
			expect(response.headers.get("cache-control")).toBe(
				"private, no-store",
			);
			expect(m.resolve).toHaveBeenCalledWith(
				"example-project",
				credential,
				{ org: undefined, personal: false },
				{
					permission: Permissions.CONTEXT_READ,
					refusal: expect.any(String),
				},
			);
			const expected = [
				{ projectId: "example-project", organizationId: "example-org" },
				"example-user",
				...(draft ? ["public-api", "summary"] : []),
			];
			expect(draft ? m.draft : m.status).toHaveBeenCalledWith(
				...expected,
			);
		},
	);
	it.each(["report", "requirements"])(
		"requests a private %s with the existing OAuth scope",
		async (kind) => {
			const response = await request(
				true,
				credential,
				JSON.stringify({ kind }),
			);
			expect(response.status).toBe(200);
			expect(response.headers.get("cache-control")).toBe(
				"private, no-store",
			);
			expect(m.draft).toHaveBeenCalledWith(
				{ projectId: "example-project", organizationId: "example-org" },
				"example-user",
				"public-api",
				kind,
			);
		},
	);
	it.each(["report", "requirements"])(
		"denies an unauthorized %s before source lookup",
		async (kind) => {
			const response = await request(
				true,
				{ ...credential, scopes: ["*"] },
				JSON.stringify({ kind }),
			);
			expect(response.status).toBe(403);
			expect(m.resolve).not.toHaveBeenCalled();
			expect(m.draft).not.toHaveBeenCalled();
		},
	);
	it.each([
		{ keyType: "organization" as const, scopes: ["*"] },
		{ keyType: "personal" as const, scopes: ["*"] },
		{ boundProjectId: undefined },
		{ boundProjectId: "other-project" },
		{ organizationId: undefined },
	])(
		"refuses credentials outside the project sign-in boundary %j",
		async (patch) => {
			expect(
				(await request(true, { ...credential, ...patch })).status,
			).toBe(403);
			expect(m.resolve).not.toHaveBeenCalled();
			expect(m.draft).not.toHaveBeenCalled();
		},
	);
	it("requires dashboard:read before any project or source lookup", async () => {
		expect(
			(await request(true, { ...credential, scopes: ["mcp:read"] }))
				.status,
		).toBe(403);
		expect(m.resolve).not.toHaveBeenCalled();
	});
	it("refuses an actor or body override and caps request bodies", async () => {
		for (const body of [
			'{"userId":"other"}',
			'{"organizationId":"other"}',
			'{"kind":"export"}',
			'{"kind":"report","endpoint":"https://example.com"}',
			"null",
			"[",
		]) {
			expect((await request(true, credential, body)).status).toBe(400);
		}
		expect((await request(true, credential, " ".repeat(129))).status).toBe(
			413,
		);
		expect(
			(await request(false, credential, "", "?personal=1")).status,
		).toBe(400);
		expect(m.draft).not.toHaveBeenCalled();
	});
	it("honors the current permission and tenant refusal", async () => {
		m.resolve.mockResolvedValueOnce({
			error: { message: "Access denied" },
			status: 403,
		});
		expect((await request(true)).status).toBe(403);
		m.resolve.mockResolvedValueOnce({ organizationId: "other-org" });
		expect((await request(true)).status).toBe(404);
		expect(m.draft).not.toHaveBeenCalled();
	});
	it("preserves rate-limit status and redacts unknown errors", async () => {
		m.draft.mockRejectedValueOnce(
			new ORPCError("TOO_MANY_REQUESTS", { message: "private detail" }),
		);
		expect((await request(true)).status).toBe(429);
		m.draft.mockRejectedValueOnce(new Error("sensitive upstream response"));
		const response = await request(true);
		expect(response.status).toBe(503);
		expect(await response.text()).not.toContain("sensitive");
	});
});
