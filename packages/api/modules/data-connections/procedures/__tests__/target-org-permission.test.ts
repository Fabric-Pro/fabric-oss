import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const mocks = vi.hoisted(() => ({
	membership: vi.fn(),
	writes: vi.fn(),
	start: vi.fn(),
}));
type Middleware = (
	args: { context: any; next: () => Promise<unknown> },
	input: unknown,
) => Promise<unknown>;
const mounted: Middleware[] = [];
vi.mock("@repo/database", () => ({
	getOrganizationMembership: mocks.membership,
	getTenantContext: () => ({}),
	getDataConnectionById: vi.fn().mockResolvedValue({
		id: "connection",
		provider: "CLICKUP",
		status: "CONNECTED",
		config: {},
	}),
	getDataConnectionCredentialById: vi
		.fn()
		.mockResolvedValue({ id: "credential", provider: "CLICKUP" }),
	updateDataConnection: mocks.writes,
	deleteDataConnection: mocks.writes,
	createSyncJob: mocks.writes,
	getSyncJobs: vi.fn().mockResolvedValue([]),
	getSyncJobById: vi.fn(),
	updateSyncJob: vi.fn(),
	createDataConnectionCredential: vi.fn(),
	getDataConnectionCredentials: vi.fn(),
	DataConnectionStatusSchema: z.string(),
	DataConnectionProviderSchema: z.string(),
	SyncJobTypeSchema: z.string(),
	db: { workspace: { findMany: vi.fn() } },
}));
vi.mock("@repo/temporal", () => ({
	isTemporalAvailable: vi.fn().mockResolvedValue(true),
	getTemporalClient: vi
		.fn()
		.mockResolvedValue({ workflow: { start: mocks.start } }),
}));
vi.mock("../../../organizations/lib/membership", () => ({
	verifyOrganizationMembership: vi.fn().mockResolvedValue(true),
}));
vi.mock("../../../../orpc/procedures", async () => {
	const { requireInputOrgPermission, requirePermission } = await import(
		"../../../../orpc/middleware/require-permission"
	);
	const { Permissions } = await import("@repo/permissions");
	const chain: any = {
		route: () => chain,
		input: () => chain,
		handler: () => chain,
	};
	return {
		Permissions,
		requireInputOrgPermission,
		requirePermission,
		resolveOrganizationId: (id: string | null | undefined, session: any) =>
			id === undefined ? session.activeOrganizationId : (id ?? undefined),
		tenantProtectedProcedure: {
			use: (middleware: Middleware) => {
				mounted.push(middleware);
				return chain;
			},
		},
	};
});
await import("../update");
await import("../sync");
await import("../delete");
await import("../credentials");
const context = {
	user: { id: "example-user" },
	session: { activeOrganizationId: "org-a" },
	activeOrganizationRole: "admin",
	tenantContext: { userId: "example-user", organizationId: "org-a" },
};
const cases = [
	["update", 0],
	["sync.start", 1],
	["delete", 6],
	["credentials.assignToConnection", 10],
] as const;
beforeEach(() => {
	vi.clearAllMocks();
});
describe.each(cases)("%s target organization", (_name, index) => {
	it("refuses a viewer in the target organization before a write or workflow start", async () => {
		mocks.membership.mockResolvedValue({ role: "viewer" });
		await expect(
			mounted[index](
				{ context, next: mocks.writes },
				{ organizationId: "org-b" },
			),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(mocks.writes).not.toHaveBeenCalled();
		expect(mocks.start).not.toHaveBeenCalled();
	});
	it("allows an administrator of the target organization", async () => {
		mocks.membership.mockResolvedValue({ role: "admin" });
		await mounted[index](
			{ context, next: mocks.writes },
			{ organizationId: "org-b" },
		);
		expect(mocks.membership).toHaveBeenCalledWith("org-b", "example-user");
		expect(mocks.writes).toHaveBeenCalledOnce();
	});
	it("refuses explicit null before a write", async () => {
		await expect(
			mounted[index](
				{ context, next: mocks.writes },
				{ organizationId: null },
			),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(mocks.writes).not.toHaveBeenCalled();
		expect(mocks.start).not.toHaveBeenCalled();
	});
});
