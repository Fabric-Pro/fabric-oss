import { ORPCError } from "@orpc/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { handlers, mockWorkflowStart } = vi.hoisted(() => {
	const handlers: Record<string, (...args: unknown[]) => unknown> = {};
	const mockWorkflowStart = vi.fn();
	return { handlers, mockWorkflowStart };
});

vi.mock("@repo/database", () => ({
	canEditWorkspace: vi.fn().mockResolvedValue(true),
	db: {
		workflowIntegration: { findUnique: vi.fn() },
		member: { findUnique: vi.fn() },
		workspace: { findMany: vi.fn().mockResolvedValue([{ id: "ws-1" }]) },
	},
	getDataConnectionById: vi.fn(),
	createSyncJob: vi.fn(),
	getSyncJobs: vi.fn(),
	getSyncJobById: vi.fn(),
	updateSyncJob: vi.fn(),
	updateDataConnection: vi.fn(),
	SyncJobTypeSchema: {
		default: () => "INCREMENTAL",
	},
}));

vi.mock("@repo/temporal", () => ({
	getTemporalClient: vi.fn().mockResolvedValue({
		workflow: {
			start: mockWorkflowStart,
		},
	}),
	isTemporalAvailable: vi.fn().mockResolvedValue(true),
}));

vi.mock("../../../../orpc/procedures", () => {
	const chainable: any = {
		use: () => chainable,
		route: () => chainable,
		input: () => chainable,
		output: () => chainable,
		handler: (fn: (...args: unknown[]) => unknown) => {
			if (!handlers.start) {
				handlers.start = fn;
			}
			return { _handler: fn };
		},
	};

	return {
		tenantProtectedProcedure: chainable,
		Permissions: new Proxy({}, { get: (_t, p) => String(p) }),
		requireInputOrgPermission: () => (c: unknown) => c,
		requireProjectPermission: () => (c: unknown) => c,
		resolveOrganizationId: vi.fn(
			(organizationId: string | null) => organizationId,
		),
	};
});

vi.mock("../../../organizations/lib/membership", () => ({
	verifyOrganizationMembership: vi.fn().mockResolvedValue(true),
}));

import {
	canEditWorkspace,
	createSyncJob,
	db,
	getDataConnectionById,
	getSyncJobs,
	updateDataConnection,
	updateSyncJob,
} from "@repo/database";
import { isTemporalAvailable } from "@repo/temporal";

import "../sync";

const startInput = {
	input: {
		id: "conn-1",
		organizationId: "org-1",
		type: "INCREMENTAL",
	},
	context: {
		user: { id: "user-1" },
		session: { activeOrganizationId: "org-1" },
	},
};

describe("startSyncProcedure", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(getDataConnectionById).mockResolvedValue({
			id: "conn-1",
			provider: "GITHUB",
			status: "CONNECTED",
			organizationId: "org-1",
			boundWorkflowIntegrationId: "example-sign-in",
			boundProviderAccountId: "123",
			config: { workspaceIds: ["ws-1"] },
		} as any);
		vi.mocked(db.workflowIntegration.findUnique).mockResolvedValue({
			organizationId: "org-1",
			userId: "user-1",
			provider: "GITHUB",
			workflowId: null,
			isActive: true,
			name: "Example sign-in",
			settings: { githubUserId: 123 },
		} as any);
		vi.mocked(db.member.findUnique).mockResolvedValue({
			organization: { deletedAt: null },
		} as any);
		vi.mocked(getSyncJobs).mockResolvedValue([]);
		vi.mocked(createSyncJob).mockResolvedValue({
			id: "job-1",
		} as any);
		vi.mocked(updateDataConnection).mockResolvedValue({ count: 1 } as any);
		mockWorkflowStart.mockResolvedValue({});
	});

	it("starts connectorSyncWorkflow on the fabric-worker queue", async () => {
		const result = await handlers.start({
			input: {
				id: "conn-1",
				organizationId: "org-1",
				type: "INCREMENTAL",
			},
			context: {
				user: { id: "user-1" },
				session: { activeOrganizationId: "org-1" },
			},
		});

		expect(createSyncJob).toHaveBeenCalled();
		expect(updateDataConnection).toHaveBeenCalledWith(
			expect.objectContaining({
				id: "conn-1",
				organizationId: "org-1",
				userId: "user-1",
				data: { status: "SYNCING" },
			}),
		);
		expect(mockWorkflowStart).toHaveBeenCalledWith(
			"connectorSyncWorkflow",
			expect.objectContaining({
				taskQueue: "fabric-worker",
				args: [
					expect.objectContaining({
						connectorId: "conn-1",
						provider: "GITHUB",
						syncType: "incremental",
						workspaceIds: ["ws-1"],
					}),
				],
			}),
		);
		expect(result.workflowId).toContain("data-sync-conn-1-");
	});

	it("refuses a stakeholder before writing a job or starting a workflow", async () => {
		// The connection's sign-in owner passes the owner check but is only a
		// stakeholder of the target workspace, so the workspace check refuses.
		vi.mocked(canEditWorkspace).mockResolvedValueOnce(false);
		await expect(
			handlers.start({
				input: {
					id: "conn-1",
					organizationId: "org-1",
					type: "INCREMENTAL",
				},
				context: {
					user: { id: "user-1" },
					session: { activeOrganizationId: "org-1" },
				},
			}),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(canEditWorkspace).toHaveBeenCalledWith("ws-1", "user-1");
		expect(createSyncJob).not.toHaveBeenCalled();
		expect(updateDataConnection).not.toHaveBeenCalled();
		expect(mockWorkflowStart).not.toHaveBeenCalled();
	});

	it("refuses a workspace outside the connection organization before writing a job", async () => {
		vi.mocked(db.workspace.findMany).mockResolvedValueOnce([]);
		await expect(
			handlers.start({
				input: {
					id: "conn-1",
					organizationId: "org-1",
					type: "INCREMENTAL",
				},
				context: {
					user: { id: "user-1" },
					session: { activeOrganizationId: "org-1" },
				},
			}),
		).rejects.toThrow(
			"Workspace targets must belong to the connection organization",
		);
		expect(createSyncJob).not.toHaveBeenCalled();
		expect(updateDataConnection).not.toHaveBeenCalled();
		expect(mockWorkflowStart).not.toHaveBeenCalled();
	});

	it("rejects when a sync is already running", async () => {
		vi.mocked(getSyncJobs).mockResolvedValueOnce([
			{ id: "job-running", status: "RUNNING" },
		] as any);

		await expect(
			handlers.start({
				input: {
					id: "conn-1",
					organizationId: "org-1",
					type: "INCREMENTAL",
				},
				context: {
					user: { id: "user-1" },
					session: { activeOrganizationId: "org-1" },
				},
			}),
		).rejects.toThrow(ORPCError);

		expect(mockWorkflowStart).not.toHaveBeenCalled();
	});

	it("refuses before writing a job when Temporal is unavailable", async () => {
		vi.mocked(isTemporalAvailable).mockResolvedValueOnce(false);

		await expect(handlers.start(startInput)).rejects.toMatchObject({
			code: "SERVICE_UNAVAILABLE",
		});

		expect(createSyncJob).not.toHaveBeenCalled();
		expect(updateDataConnection).not.toHaveBeenCalled();
		expect(mockWorkflowStart).not.toHaveBeenCalled();
	});

	it("fails the job and restores the connection when the workflow does not start", async () => {
		const startError = new Error("temporal start refused");
		mockWorkflowStart.mockRejectedValueOnce(startError);

		await expect(handlers.start(startInput)).rejects.toBe(startError);

		expect(updateSyncJob).toHaveBeenCalledWith({
			id: "job-1",
			data: {
				status: "FAILED",
				completedAt: expect.any(Date),
				error: "temporal start refused",
			},
		});
		expect(updateDataConnection).toHaveBeenLastCalledWith({
			id: "conn-1",
			userId: "user-1",
			organizationId: "org-1",
			data: { status: "CONNECTED" },
		});
	});

	it("restores the connection and rethrows the start error when failing the job also fails", async () => {
		const startError = new Error("temporal start refused");
		mockWorkflowStart.mockRejectedValueOnce(startError);
		vi.mocked(updateSyncJob).mockRejectedValueOnce(
			new Error("database unavailable"),
		);

		await expect(handlers.start(startInput)).rejects.toBe(startError);

		expect(updateDataConnection).toHaveBeenLastCalledWith({
			id: "conn-1",
			userId: "user-1",
			organizationId: "org-1",
			data: { status: "CONNECTED" },
		});
	});

	it("gives an errored connection back its ERROR status after a failed start", async () => {
		vi.mocked(getDataConnectionById).mockResolvedValueOnce({
			id: "conn-1",
			provider: "GITHUB",
			status: "ERROR",
			organizationId: "org-1",
			boundWorkflowIntegrationId: "example-sign-in",
			boundProviderAccountId: "123",
			config: { workspaceIds: ["ws-1"] },
		} as any);
		mockWorkflowStart.mockRejectedValueOnce(new Error("start failed"));

		await expect(handlers.start(startInput)).rejects.toThrow(
			"start failed",
		);

		expect(updateDataConnection).toHaveBeenLastCalledWith(
			expect.objectContaining({ data: { status: "ERROR" } }),
		);
	});
});
