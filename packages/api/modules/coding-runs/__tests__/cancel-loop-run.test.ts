/**
 * cancelCodingRun for a Fabric Loop run. While the workflow runs it cancels
 * the item itself; once the workflow is gone, a cancel the Loop confirms
 * moves only an active run to CANCELLED, a finished item reconciles the run
 * to it, and any other answer sends the run to recovery, never CANCELLED.
 */

import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
	class LoopItemFinished extends Error {
		constructor(readonly item: unknown) {
			super("finished");
			this.name = "LoopItemFinished";
		}
	}
	return {
		handlers: {} as Record<string, (args: unknown) => Promise<unknown>>,
		getRun: vi.fn(),
		canEdit: vi.fn(),
		access: vi.fn(),
		updateMany: vi.fn(),
		recovery: vi.fn(),
		serverAccess: vi.fn(),
		signal: vi.fn(),
		cancelSession: vi.fn(),
		reconcile: vi.fn(),
		LoopItemFinished,
	};
});

vi.mock("@repo/database", () => ({
	db: { codingRun: { updateMany: h.updateMany } },
	getCodingRun: h.getRun,
	canEditProject: h.canEdit,
	hasProjectAccess: h.access,
	updateCodingRunStatus: vi.fn(),
	markCodingRunRecoveryRequired: h.recovery,
}));
vi.mock("../lib/remote-server-access", () => ({
	remoteServerConnectionId: () => "example-loop",
	requireRemoteServerAccess: h.serverAccess,
}));
vi.mock("@repo/temporal/coding-execution", () => ({
	reconcileFinishedLoopItem: h.reconcile,
	getCodingExecutionProvider: (provider: string) => {
		expect(provider).toBe("LOOP");
		return { cancelSession: h.cancelSession };
	},
	LOOP_RUN_ACTIVE_STATUSES: [
		"QUEUED",
		"STARTING",
		"RUNNING",
		"AWAITING_APPROVAL",
	],
	LoopItemFinished: h.LoopItemFinished,
}));
vi.mock("@repo/temporal", () => ({
	getTemporalClient: async () => ({
		workflow: { getHandle: () => ({ signal: h.signal }) },
	}),
}));
vi.mock("../../../orpc/procedures", () => {
	const chain: any = {
		use: () => chain,
		route: () => chain,
		input: () => chain,
		output: () => chain,
		handler: (fn: (args: unknown) => Promise<unknown>) => {
			h.handlers.cancel = fn;
			return {};
		},
	};
	return {
		tenantProtectedProcedure: chain,
		Permissions: new Proxy({}, { get: (_t, p) => String(p) }),
		requireInputOrgPermission: () => (c: unknown) => c,
		resolveOrganizationId: (id: string | null | undefined) => id ?? null,
	};
});

import "../procedures/cancel-coding-run";

const loopRun = {
	id: "run-1",
	projectId: "proj-1",
	status: "AWAITING_APPROVAL",
	provider: "LOOP",
	workflowId: "coding-run-run-1",
	providerSessionId: "item-1",
	providerMetadata: { executionRuntime: "fabric-loop" },
};
const notFound = () =>
	Object.assign(new Error("gone"), { name: "WorkflowNotFoundError" });
const cancel = () =>
	h.handlers.cancel({
		input: { id: "run-1", organizationId: "example-org" },
		context: { user: { id: "user-1" }, session: {} },
	});

beforeEach(() => {
	vi.clearAllMocks();
	h.getRun.mockResolvedValue(loopRun);
	h.canEdit.mockResolvedValue(true);
	h.access.mockResolvedValue(true);
	h.serverAccess.mockResolvedValue({ id: "example-loop" });
	h.signal.mockResolvedValue(undefined);
	h.cancelSession.mockResolvedValue(undefined);
	h.updateMany.mockResolvedValue({ count: 1 });
});

it("leaves the cancel to a running workflow, including a run awaiting approval", async () => {
	await expect(cancel()).resolves.toEqual({ status: "cancelling" });
	expect(h.signal).toHaveBeenCalledWith("cancelCodingRun");
	expect(h.cancelSession).not.toHaveBeenCalled();
	expect(h.updateMany).not.toHaveBeenCalled();
});

it("cancels the item itself once the workflow is gone, moving only an active run", async () => {
	h.signal.mockRejectedValue(notFound());
	await expect(cancel()).resolves.toEqual({ status: "cancelled" });
	expect(h.cancelSession).toHaveBeenCalledWith("item-1");
	expect(h.updateMany).toHaveBeenCalledWith({
		where: {
			id: "run-1",
			workflowId: "coding-run-run-1",
			status: {
				in: ["QUEUED", "STARTING", "RUNNING", "AWAITING_APPROVAL"],
			},
		},
		data: { status: "CANCELLED" },
	});
});

it("reconciles the run to a finished item instead of cancelling it", async () => {
	h.signal.mockRejectedValue(notFound());
	const item = { id: "item-1", status: "done" };
	h.cancelSession.mockRejectedValue(new h.LoopItemFinished(item));
	h.reconcile.mockResolvedValue(true);
	await expect(cancel()).resolves.toEqual({ status: "finished" });
	expect(h.reconcile).toHaveBeenCalledWith(
		{ codingRunId: "run-1", workflowId: "coding-run-run-1" },
		item,
	);
	expect(h.updateMany).not.toHaveBeenCalled();
});

it.each([
	["no item could be read", null],
	["an item still merging", { id: "item-1", state: "merging" }],
])(
	"sends the run to recovery when the refused cancel leaves %s",
	async (_name, item) => {
		h.signal.mockRejectedValue(notFound());
		h.cancelSession.mockRejectedValue(new h.LoopItemFinished(item));
		h.reconcile.mockResolvedValue(false);
		await expect(cancel()).rejects.toMatchObject({ code: "CONFLICT" });
		expect(h.recovery).toHaveBeenCalledWith(
			expect.objectContaining({ codingRunId: "run-1" }),
		);
		expect(h.updateMany).not.toHaveBeenCalled();
	},
);

it("sends the run to recovery when the Loop doesn't confirm, never CANCELLED", async () => {
	h.signal.mockRejectedValue(notFound());
	h.cancelSession.mockRejectedValue(
		Object.assign(new Error("not found"), { name: "LoopItemUnavailable" }),
	);
	await expect(cancel()).rejects.toMatchObject({ code: "CONFLICT" });
	expect(h.recovery).toHaveBeenCalledWith(
		expect.objectContaining({ codingRunId: "run-1" }),
	);
	expect(h.updateMany).not.toHaveBeenCalled();
});

it("reports a Temporal outage without touching the run or the item", async () => {
	h.signal.mockRejectedValue(new Error("connection refused"));
	await expect(cancel()).rejects.toMatchObject({
		code: "INTERNAL_SERVER_ERROR",
	});
	expect(h.cancelSession).not.toHaveBeenCalled();
	expect(h.updateMany).not.toHaveBeenCalled();
});

it("checks the run's Loop server is still the caller's to use", async () => {
	h.serverAccess.mockRejectedValue(
		Object.assign(new Error("forbidden"), { code: "FORBIDDEN" }),
	);
	await expect(cancel()).rejects.toMatchObject({ code: "FORBIDDEN" });
	expect(h.signal).not.toHaveBeenCalled();
});

it("cancels a queued run with no item, and sends a later one to recovery", async () => {
	h.signal.mockRejectedValue(notFound());
	h.getRun.mockResolvedValue({
		...loopRun,
		status: "QUEUED",
		providerSessionId: null,
	});
	await expect(cancel()).resolves.toEqual({ status: "cancelled" });
	expect(h.cancelSession).not.toHaveBeenCalled();

	vi.clearAllMocks();
	h.access.mockResolvedValue(true);
	h.canEdit.mockResolvedValue(true);
	h.serverAccess.mockResolvedValue({ id: "example-loop" });
	h.signal.mockRejectedValue(notFound());
	h.getRun.mockResolvedValue({
		...loopRun,
		status: "STARTING",
		providerSessionId: null,
	});
	await expect(cancel()).rejects.toMatchObject({ code: "CONFLICT" });
	expect(h.recovery).toHaveBeenCalled();
	expect(h.updateMany).not.toHaveBeenCalled();
});
