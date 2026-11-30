import { ORPCError } from "@orpc/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { serviceSessionHasTool } from "../project-binding";
import { dashboardPilotToolVisible } from "../tools/dashboard-pilot-policy";
import { createDashboardPilotTools } from "../tools/dashboard-pilot-tools";
import type { GatewaySession } from "../types";

const m = vi.hoisted(() => ({ status: vi.fn(), draft: vi.fn() }));
vi.mock("@repo/api/modules/projects/lib/dashboard-pilot", () => ({
	getDashboardPilotStatus: m.status,
	generateDashboardPilotDraft: m.draft,
}));
const session: GatewaySession = {
	sessionId: "example-session",
	userId: "example-user",
	organizationId: "example-org",
	projectId: "example-project",
	userName: "Example User",
	email: "dev@example.com",
	role: "user",
	credential: "oauth",
	scopes: ["dashboard:read"],
	createdAt: new Date(),
	expiresAt: new Date(Date.now() + 60_000),
};
const authorize = vi.fn();
const family = createDashboardPilotTools(authorize);
const statusName = "fabric_get_project_dashboard_status";
const draftName = "fabric_draft_project_dashboard_summary";
const previewName = "fabric_draft_project_dashboard";
const status = family.handlers.get(statusName);
const draft = family.handlers.get(draftName);
const preview = family.handlers.get(previewName);
if (!status || !draft || !preview) {
	throw new Error("Dashboard tool handlers must be registered.");
}
beforeEach(() => {
	vi.resetAllMocks();
	authorize.mockResolvedValue({ organizationId: "example-org" });
	m.status.mockResolvedValue({ status: "available" });
	m.draft.mockResolvedValue({ status: "reconnect" });
});
describe("private dashboard MCP transports", () => {
	it.each(["report", "requirements"])(
		"previews a private %s with the exact caller and public API routing",
		async (kind) => {
			expect(
				(await preview({ projectId: "example-project", kind }, session))
					.isError,
			).not.toBe(true);
			expect(m.draft).toHaveBeenCalledWith(
				{ projectId: "example-project", organizationId: "example-org" },
				"example-user",
				"public-api",
				kind,
			);
		},
	);
	it.each(["report", "requirements"])(
		"denies a %s without explicit dashboard consent",
		async (kind) => {
			const current = { ...session, scopes: ["*"] };
			expect(dashboardPilotToolVisible(previewName, current)).toBe(false);
			expect(
				(await preview({ projectId: "example-project", kind }, current))
					.isError,
			).toBe(true);
			expect(authorize).not.toHaveBeenCalled();
			expect(m.draft).not.toHaveBeenCalled();
		},
	);
	it("rejects preview kind and actor overrides", async () => {
		for (const args of [
			{ projectId: "example-project", kind: "export" },
			{
				projectId: "example-project",
				kind: "report",
				userId: "another-user",
			},
		]) {
			expect((await preview(args, session)).isError).toBe(true);
		}
		expect(authorize).not.toHaveBeenCalled();
	});
	it("keeps discovery and invocation authority aligned for every credential", () => {
		for (const credential of [
			"personal-key",
			"organization-key",
			"service",
			"oauth",
			"session",
		] as const) {
			const current = { ...session, credential };
			expect(dashboardPilotToolVisible(draftName, current)).toBe(
				credential === "oauth" || credential === "session",
			);
			expect(dashboardPilotToolVisible(previewName, current)).toBe(
				credential === "oauth" || credential === "session",
			);
			expect(
				dashboardPilotToolVisible("fabric_get_project", current),
			).toBe(true);
		}
		expect(
			dashboardPilotToolVisible(draftName, {
				...session,
				projectId: undefined,
			}),
		).toBe(false);
		expect(
			dashboardPilotToolVisible(draftName, {
				...session,
				scopes: ["mcp:read"],
			}),
		).toBe(false);
		expect(
			dashboardPilotToolVisible(draftName, {
				...session,
				credential: "session",
				projectId: undefined,
			}),
		).toBe(true);
	});
	it("binds both operations to the authenticated caller and exact project", async () => {
		const args = { projectId: "example-project" };
		expect((await status(args, session)).isError).not.toBe(true);
		expect((await draft(args, session)).isError).not.toBe(true);
		expect(m.status).toHaveBeenCalledWith(
			{ projectId: "example-project", organizationId: "example-org" },
			"example-user",
		);
		expect(m.draft).toHaveBeenCalledWith(
			{ projectId: "example-project", organizationId: "example-org" },
			"example-user",
			"public-api",
			"summary",
		);
	});
	it("allows an interactive session while retaining shared access checks", async () => {
		expect(
			(
				await draft(
					{ projectId: "example-project" },
					{ ...session, credential: "session", projectId: undefined },
				)
			).isError,
		).not.toBe(true);
		expect(authorize).toHaveBeenCalledOnce();
	});
	it.each<Partial<GatewaySession>>([
		{ credential: "organization-key", scopes: ["*"] },
		{ credential: "personal-key", scopes: ["*"] },
		{ credential: "service", scopes: ["*"] },
		{ projectId: undefined },
		{ projectId: "other-project" },
		{ organizationId: null },
		{ scopes: ["mcp:read"] },
		{ scopes: ["projects:read"] },
		{ scopes: ["*"] },
	])(
		"rejects incompatible authority before project or provider access %j",
		async (patch) => {
			expect(
				(
					await draft(
						{ projectId: "example-project" },
						{ ...session, ...patch },
					)
				).isError,
			).toBe(true);
			for (const kind of ["report", "requirements"]) {
				expect(
					(
						await preview(
							{ projectId: "example-project", kind },
							{ ...session, ...patch },
						)
					).isError,
				).toBe(true);
			}
			expect(authorize).not.toHaveBeenCalled();
			expect(m.draft).not.toHaveBeenCalled();
		},
	);
	it("rejects actor overrides and foreign resolved tenants", async () => {
		expect(
			(
				await draft(
					{ projectId: "example-project", userId: "other-user" },
					session,
				)
			).isError,
		).toBe(true);
		authorize.mockResolvedValueOnce({ organizationId: "other-org" });
		expect(
			(await draft({ projectId: "example-project" }, session)).isError,
		).toBe(true);
		expect(m.draft).not.toHaveBeenCalled();
	});
	it("keeps rate refusals distinguishable and sanitizes upstream errors", async () => {
		m.draft.mockRejectedValueOnce(
			new ORPCError("TOO_MANY_REQUESTS", { message: "private error" }),
		);
		expect(
			JSON.stringify(
				await draft({ projectId: "example-project" }, session),
			),
		).toContain("TOO_MANY_REQUESTS");
		m.draft.mockRejectedValueOnce(new Error("private upstream body"));
		const response = await draft({ projectId: "example-project" }, session);
		expect(response.isError).toBe(true);
		expect(JSON.stringify(response)).not.toContain("private upstream");
	});
	it("marks drafting as non-idempotent and excludes both tools from service discovery", () => {
		expect(
			family.definitions.find((tool) => tool.name === draftName)
				?.annotations?.idempotentHint,
		).toBe(false);
		for (const name of [statusName, draftName, previewName]) {
			expect(serviceSessionHasTool({}, name)).toBe(false);
			expect(
				serviceSessionHasTool(
					{ pinnedProjectId: "example-project" },
					name,
				),
			).toBe(false);
		}
	});
});
