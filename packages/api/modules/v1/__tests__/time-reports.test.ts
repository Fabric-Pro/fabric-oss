import { ORPCError } from "@orpc/server";
import { Hono } from "hono";
import { beforeEach, expect, it, vi } from "vitest";
import type {
	ExternalApiContext,
	ExternalApiVariables,
} from "../../external-api/types";

const m = vi.hoisted(() => ({
	user: vi.fn(),
	org: vi.fn(),
	project: vi.fn(),
	visible: vi.fn(),
	authorize: vi.fn(),
	permission: vi.fn(),
	report: vi.fn(),
	save: vi.fn(),
	mutate: vi.fn(),
	people: vi.fn(),
	peer: vi.fn(),
}));
vi.mock("@repo/database", async (importOriginal) => ({
	...(await importOriginal<typeof import("@repo/database")>()),
	db: {
		user: { findUnique: m.user },
		organization: { findFirst: m.org },
		project: { findFirst: m.project },
	},
	hasProjectAccess: m.visible,
	listPeerTimeAccess: m.peer,
	listPeerTimeCandidates: m.people,
	mutatePeerTimeAccess: m.mutate,
	loadAccessibleTimeReportRows: m.report,
	summarizeTimeReport: (rows: unknown[]) => ({
		rows,
		projects: [],
		totals: {},
	}),
	insertSavedTimeQuery: m.save,
}));
vi.mock("../../../orpc/middleware/require-permission", () => ({
	authorizeInputOrganization: m.authorize,
	assertProjectPermission: m.permission,
}));
vi.mock("../../../lib/audit", () => ({ recordAuditFromRequest: vi.fn() }));
vi.mock("../helpers", () => ({
	ok: (data: unknown) => ({ data }),
	badRequest: (message: string) => ({ error: { message } }),
	forbidden: (message?: string) => ({ error: { message } }),
}));

import { registerTimeReportRoutes } from "../time-reports";

const token = {
	keyType: "oauth",
	keyId: "client",
	keyPrefix: "oa",
	userId: "viewer",
	organizationId: "org",
	scopes: ["time:access:request"],
} satisfies ExternalApiContext;
function call(path: string, body: object, key: ExternalApiContext = token) {
	const app = new Hono<{ Variables: ExternalApiVariables }>();
	app.use("*", async (c, next) => {
		c.set("externalApiContext", key);
		await next();
	});
	registerTimeReportRoutes(app);
	return app.request(`/time-tracking/${path}`, {
		method: "POST",
		body: JSON.stringify(body),
		headers: { "content-type": "application/json" },
	});
}
const ask = { projectId: "project", ownerId: "owner" };
beforeEach(() => {
	vi.resetAllMocks();
	m.user.mockResolvedValue({ id: "viewer", banned: false });
	m.project.mockResolvedValue({ id: "project" });
	m.visible.mockResolvedValue(true);
	m.mutate.mockResolvedValue({ id: "request" });
});
it.each([
	{ ...token, scopes: ["time:export:self"] },
	{ ...token, scopes: ["time:report:export"] },
	{ ...token, scopes: ["*"] },
	{ ...token, boundProjectId: "project" },
	{ ...token, keyType: "organization" as const },
	{ ...token, keyType: "personal" as const },
])(
	"rejects credentials without an individual organization sharing grant",
	async (key) => {
		expect((await call("access/request", ask, key)).status).toBe(403);
		expect(m.mutate).not.toHaveBeenCalled();
	},
);
it("does not accept actor or grant coordinates from clients", async () => {
	for (const body of [
		{ ...ask, actorId: "other" },
		{ ...ask, allowExport: true },
		{ ...ask, organizationId: "other" },
	]) {
		expect((await call("access/request", body)).status).toBe(400);
	}
	expect((await call("access/approve", ask)).status).toBe(404);
	expect(m.mutate).not.toHaveBeenCalled();
});
it("requires the bound organization and a live user", async () => {
	expect((await call("access/request?org=elsewhere", ask)).status).toBe(403);
	m.user.mockResolvedValue({ id: "viewer", banned: true, banExpires: null });
	expect((await call("access/request", ask)).status).toBe(403);
	expect(m.mutate).not.toHaveBeenCalled();
});
it("requires the project roster permission even for member discovery", async () => {
	m.permission.mockRejectedValue(new ORPCError("FORBIDDEN"));
	expect((await call("access/people", { projectId: "p" })).status).toBe(403);
	expect(m.people).not.toHaveBeenCalled();
});
it.each([
	["missing project", null, false],
	["other organization", null, true],
	["same organization, no project access", { id: "project" }, false],
	["expired project access", { id: "project" }, false],
])("does not disclose the project: %s", async (_, boundProject, visible) => {
	m.project.mockResolvedValue(boundProject);
	m.visible.mockResolvedValue(visible);
	const r = await call("access/request", ask);
	expect(r.status).toBe(404);
	expect(await r.json()).toEqual({
		error: { code: "NOT_FOUND", message: "Project not found" },
	});
	expect(m.visible).toHaveBeenCalledWith("project", "viewer");
	expect(m.permission).not.toHaveBeenCalled();
	expect(m.mutate).not.toHaveBeenCalled();
});
it("attributes a request to the OAuth actor, not a portal user, without caching", async () => {
	const r = await call("access/request", ask);
	expect(r.status).toBe(200);
	expect(r.headers.get("Cache-Control")).toBe("private, no-store");
	expect(m.mutate).toHaveBeenCalledWith(
		{ ...ask, organizationId: "org", op: "request" },
		{ type: "agent", userId: "viewer" },
	);
});
it.each([
	["reports/export", "time:report:read"],
	["queries/remove", "time:report:read"],
	["reports/run", "time:export:self"],
] as const)("does not infer a wider scope for %s", async (path, scope) => {
	expect((await call(path, {}, { ...token, scopes: [scope] })).status).toBe(
		403,
	);
});

it("passes the bound report actor and returns the number of rows excluded from the file", async () => {
	const input = {
		scope: "all-accessible",
		from: "2026-11-01",
		to: "2026-11-07",
	};
	m.report.mockResolvedValue({
		status: "ok",
		rows: [{ canExport: false, userName: "View-only person" }],
	});
	const r = await call("reports/export", input, {
		...token,
		scopes: ["time:report:export"],
	});
	expect(r.status).toBe(200);
	const { data } = await r.json();
	expect(data).toMatchObject({ exportedRowCount: 0, excludedRowCount: 1 });
	expect(data.csv).not.toContain("View-only person");
	expect(m.report).toHaveBeenCalledWith(
		{ ...input, organizationId: "org" },
		"viewer",
	);
});
it("saves the filter as the current actor, rejects rows in its definition and doesn't grant access", async () => {
	const input = {
		name: "Week",
		visibility: "private",
		filters: { from: "2026-11-01", to: "2026-11-07", scope: "mine" },
	};
	const key = { ...token, scopes: ["time:queries:write"] };
	m.save.mockResolvedValue({ status: "created", id: "saved" });
	expect(
		(await call("queries/save", { ...input, rows: [] }, key)).status,
	).toBe(400);
	expect((await call("queries/save", input, key)).status).toBe(200);
	expect(m.save).toHaveBeenCalledWith(
		{ organizationId: "org", userId: "viewer" },
		expect.objectContaining({
			name: "Week",
			shared: false,
			filters: input.filters,
		}),
	);
	expect(m.mutate).not.toHaveBeenCalled();
});
