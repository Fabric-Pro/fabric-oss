import { call } from "@orpc/server";
import { beforeEach, expect, it, vi } from "vitest";
import {
	applyProjectImportProcedure,
	getProjectImportProcedure,
} from "../project-import";

const m = vi.hoisted(() => ({
	access: vi.fn(),
	lookup: vi.fn(),
	signal: vi.fn(),
	update: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	getLatestProjectImportRun: m.lookup,
	getProjectImportRun: m.lookup,
	updateProjectImportRun: m.update,
}));
vi.mock("@repo/temporal", () => ({ getTemporalClient: async () => ({}) }));
vi.mock("@repo/temporal/project-import-start", () => ({
	signalProjectImportApply: m.signal,
}));
vi.mock("../../../../lib/audit", () => ({ recordAuditFromRequest: vi.fn() }));
vi.mock("../../../../lib/temporal-correlation", () => ({
	withCorrelationMemo: vi.fn(),
}));
vi.mock("../instructions/hosting-organization", () => ({
	requireHostingOrganizationId: vi.fn(),
}));
vi.mock("../contexts/repository-sync/access", () => ({
	resolveContextSyncAccess: m.access,
}));
vi.mock("../../../../orpc/middleware/project-visibility", async () => {
	const { os } = await import("@orpc/server");
	return {
		projectNotFoundUnlessVisible: os.middleware(({ next }) => next()),
	};
});
vi.mock("../../../../orpc/procedures", async () => {
	const { os } = await import("@orpc/server");
	return {
		tenantProtectedProcedure: os.$context<typeof context>(),
		Permissions: { PROJECT_READ: "read", PROJECT_UPDATE: "update" },
		requireProjectPermission: () => os.middleware(({ next }) => next()),
	};
});
const context = { user: { id: "actor" } };
const scope = { projectId: "project", organizationId: "client-supplied" };
const run = {
	id: "run",
	projectId: "project",
	organizationId: "host",
	userId: "actor",
	status: "REVIEW",
	findings: { canStartContextSync: true },
	createdAt: new Date(),
	updatedAt: new Date(),
	steps: [],
};
const get = () => call(getProjectImportProcedure, scope, { context });
const apply = (automaticContextSync?: boolean) =>
	call(
		applyProjectImportProcedure,
		{
			...scope,
			runId: run.id,
			selection: {
				...(automaticContextSync === undefined
					? {}
					: { automaticContextSync }),
				documents: [{ path: "guide.md", destination: "context" }],
				projectFields: {
					description: false,
					goals: false,
					techStack: false,
					features: false,
				},
			},
		},
		{ context },
	);

beforeEach(() => {
	vi.clearAllMocks();
	m.access.mockResolvedValue({ organizationId: "host", canConfigure: true });
	m.lookup.mockResolvedValue(run);
});
it.each([
	"different actor",
	"different host",
	"old proposal",
	"permission loss",
])("refuses automatic enrollment on %s", async (reason) => {
	if (reason === "different actor") {
		m.lookup.mockResolvedValue({ ...run, userId: "other" });
	}
	if (reason === "different host") {
		m.access.mockResolvedValue({
			organizationId: "other",
			canConfigure: true,
		});
	}
	if (reason === "old proposal") {
		m.lookup.mockResolvedValue({ ...run, findings: {} });
	}
	if (reason === "permission loss") {
		expect((await get()).run?.canEnableContextSync).toBe(true);
		m.access.mockResolvedValue({
			organizationId: "host",
			canConfigure: false,
		});
	}
	expect((await get()).run?.canEnableContextSync).toBe(false);
	await expect(apply(true)).rejects.toMatchObject({
		code: reason === "old proposal" ? "PRECONDITION_FAILED" : "FORBIDDEN",
	});
	if (reason !== "old proposal") {
		await expect(apply(false)).rejects.toMatchObject({ code: "FORBIDDEN" });
		await expect(apply()).rejects.toMatchObject({ code: "FORBIDDEN" });
	}
	expect(m.signal).not.toHaveBeenCalled();
	expect(m.update).not.toHaveBeenCalled();
});
it.each([true, false, undefined])(
	"preserves the reviewed choice %s in the workflow signal",
	async (choice) => {
		if (choice === undefined) {
			m.lookup.mockResolvedValue({ ...run, findings: {} });
		}
		await apply(choice);
		expect(m.signal).toHaveBeenCalledOnce();
		expect(m.signal.mock.calls[0]?.[2].automaticContextSync).toBe(choice);
		if (choice) {
			expect(m.access).toHaveBeenCalledWith("project", "actor", "read");
		}
	},
);
