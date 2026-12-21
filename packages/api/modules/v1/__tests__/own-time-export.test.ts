import { ORPCError } from "@orpc/server";
import { Hono } from "hono";
import { beforeEach, expect, it, vi } from "vitest";
import type {
	ExternalApiContext,
	ExternalApiVariables,
} from "../../external-api/types";

const mocks = vi.hoisted(() => ({
	resolve: vi.fn(),
	authorize: vi.fn(),
	user: vi.fn(),
	org: vi.fn(),
	run: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	db: {
		user: { findUnique: mocks.user },
		organization: { findFirst: mocks.org },
	},
	canCreateOrganizationPrompts: vi.fn(),
	canCreateProjectInOrganization: vi.fn(),
	canExecuteOrganizationAgents: vi.fn(),
	canRunOrganizationWorkflows: vi.fn(),
	canUpdateOrganizationPrompts: vi.fn(),
	canUseOrganizationAiChat: vi.fn(),
	canUseOrganizationIntegrations: vi.fn(),
}));
vi.mock("../../../orpc/middleware/require-permission", () => ({
	authorizeInputOrganization: mocks.authorize,
}));
vi.mock("../../time-tracking/lib/own-time-export", () => ({
	exportOwnTimeCsv: mocks.run,
}));
vi.mock("../helpers", async (importOriginal) => ({
	...(await importOriginal<typeof import("../helpers")>()),
	resolveV1Context: mocks.resolve,
}));

import { registerOwnTimeExportRoute } from "../own-time-export";

const base = {
	keyType: "personal",
	keyId: "k",
	keyPrefix: "test",
	userId: "user-a",
	scopes: ["time:export:self"],
	organizationId: undefined,
} satisfies ExternalApiContext;
function run(
	key: ExternalApiContext,
	parameters = "from=2026-11-01&to=2026-11-30",
) {
	const app = new Hono<{ Variables: ExternalApiVariables }>();
	app.use("*", async (c, next) => {
		c.set("externalApiContext", key);
		await next();
	});
	registerOwnTimeExportRoute(app);
	return app.request(`/time-tracking/entries/csv?${parameters}`);
}
beforeEach(() => {
	vi.resetAllMocks();
	mocks.resolve.mockResolvedValue({
		userId: "user-a",
		organizationId: "org-a",
	});
	mocks.user.mockResolvedValue({ id: "user-a", twoFactorEnabled: true });
	mocks.run.mockResolvedValue({
		filename: "export.csv",
		csv: "work_date\r\n",
	});
});
it("requires individual credentials with export scope and rejects project-bound tokens", async () => {
	for (const key of [
		{ ...base, scopes: ["projects:read"] },
		{ ...base, keyType: "organization" as const },
		{ ...base, keyType: "oauth" as const, boundProjectId: "project-a" },
	]) {
		expect((await run(key)).status).toBe(403);
	}
	expect(mocks.run).not.toHaveBeenCalled();
});
it("rejects another author selector and ranges that exceed 31 days", async () => {
	for (const query of [
		"from=2026-11-01&to=2026-11-30&userId=b",
		"from=2026-11-01&to=2026-12-31",
	]) {
		expect((await run(base, query)).status).toBe(400);
	}
	expect(mocks.run).not.toHaveBeenCalled();
});
it.each([
	["2028-02-29", "2028-02-29", 200],
	["2028-02-01", "2028-02-29", 200],
	["2026-12-15", "2027-01-14", 200],
	["2026-12-15", "2027-01-15", 400],
	["2027-02-29", "2027-02-29", 400],
	["2026-12-20", "2026-12-19", 400],
] as const)(
	"validates inclusive work dates %s to %s",
	async (from, to, status) => {
		const response = await run(
			base,
			new URLSearchParams({ from, to }).toString(),
		);
		expect(response.status).toBe(status);
		if (status === 200) {
			expect(mocks.run).toHaveBeenCalledWith(
				{ organizationId: "org-a", from, to },
				"user-a",
				expect.anything(),
				expect.anything(),
			);
		} else {
			expect(mocks.run).not.toHaveBeenCalled();
		}
	},
);

it("requires an explicit self-export OAuth grant bound to one organization", async () => {
	const oauth = {
		...base,
		keyType: "oauth" as const,
		organizationId: "org-a",
	};
	expect((await run(oauth)).status).toBe(200);
	expect((await run({ ...oauth, organizationId: undefined })).status).toBe(
		403,
	);
	expect((await run({ ...oauth, scopes: ["*"] })).status).toBe(403);
	expect(mocks.run).toHaveBeenCalledTimes(1);
});

it("rechecks live organization permission on wildcard keys", async () => {
	mocks.authorize.mockRejectedValue(new ORPCError("FORBIDDEN"));
	expect((await run({ ...base, scopes: ["*"] })).status).toBe(403);
	expect(mocks.run).not.toHaveBeenCalled();
});
it("exports under the authenticated actor and tenant and disables shared caching", async () => {
	const res = await run(base);
	expect(res.status).toBe(200);
	expect(res.headers.get("Cache-Control")).toBe("private, no-store");
	expect(mocks.run).toHaveBeenCalledWith(
		{ organizationId: "org-a", from: "2026-11-01", to: "2026-11-30" },
		"user-a",
		expect.anything(),
		{ userId: "user-a", type: "api_key" },
	);
});

it("does not silently change a requested organization on a bound sign-in", async () => {
	mocks.org.mockResolvedValue(null);
	const key = { ...base, keyType: "oauth" as const, organizationId: "org-a" };
	expect(
		(await run(key, "from=2026-11-01&to=2026-11-30&org=unrelated")).status,
	).toBe(403);
	expect(mocks.run).not.toHaveBeenCalled();
});
it("refuses an active account ban but not an expired ban", async () => {
	mocks.user.mockResolvedValueOnce({
		id: "user-a",
		banned: true,
		banExpires: null,
	});
	expect((await run(base)).status).toBe(403);
	expect(mocks.run).not.toHaveBeenCalled();
	mocks.user.mockResolvedValueOnce({
		id: "user-a",
		banned: true,
		banExpires: new Date(0),
	});
	expect((await run(base)).status).toBe(200);
});
