import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
	class LoopItemFinished extends Error {
		constructor(readonly item: unknown) {
			super("finished");
			this.name = "LoopItemFinished";
		}
	}
	return {
		cancelSession: vi.fn(),
		reconcile: vi.fn(),
		audit: vi.fn(),
		LoopItemFinished,
	};
});

vi.mock("@repo/database", () => ({ db: {}, recordAudit: h.audit }));
vi.mock("@temporalio/activity", () => ({
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("../src/lib/coding-execution/loop-client", () => ({
	LoopItemFinished: h.LoopItemFinished,
}));
vi.mock("../src/lib/coding-execution/loop-run-state", () => ({
	reconcileFinishedLoopItem: h.reconcile,
}));
vi.mock("../src/lib/coding-execution/registry", () => ({
	getCodingExecutionProvider: () => ({ cancelSession: h.cancelSession }),
}));

const { cleanupWeaveResourcesActivity } = await import(
	"../src/activities/weave/cleanup-resources"
);

const input = {
	sessionId: "item-1",
	provider: "LOOP",
	providerMetadata: { executionRuntime: "fabric-loop" },
	userId: "example-user",
	organizationId: "example-org",
	codingRunId: "run-1",
	exitReason: "timeout" as const,
	workflowId: "coding-run-run-1",
	runDurationMs: 1,
};

beforeEach(() => vi.clearAllMocks());

it("counts a cancelled item as cleaned up", async () => {
	h.cancelSession.mockResolvedValue(undefined);
	await expect(cleanupWeaveResourcesActivity(input)).resolves.toEqual({
		destroyed: true,
		alreadyTerminal: false,
	});
});

it("takes a finished item's outcome when that finishes the run, with no recovery", async () => {
	const item = { id: "item-1", state: "done" };
	h.cancelSession.mockRejectedValue(new h.LoopItemFinished(item));
	h.reconcile.mockResolvedValue(true);
	await expect(cleanupWeaveResourcesActivity(input)).resolves.toEqual({
		destroyed: true,
		alreadyTerminal: true,
	});
	expect(h.reconcile).toHaveBeenCalledWith(
		{ codingRunId: "run-1", workflowId: "coding-run-run-1" },
		item,
	);
});

it.each([
	["no item could be read", null],
	["the item is still merging", { id: "item-1", state: "merging" }],
])("fails closed when the refused cancel leaves %s", async (_name, item) => {
	h.cancelSession.mockRejectedValue(new h.LoopItemFinished(item));
	h.reconcile.mockResolvedValue(false);
	await expect(cleanupWeaveResourcesActivity(input)).resolves.toEqual({
		destroyed: false,
		alreadyTerminal: false,
	});
});

it("never counts a Loop 404 as destroyed", async () => {
	h.cancelSession.mockRejectedValue(
		Object.assign(new Error("404 not found"), {
			name: "LoopItemUnavailable",
		}),
	);
	await expect(cleanupWeaveResourcesActivity(input)).resolves.toEqual({
		destroyed: false,
		alreadyTerminal: true,
	});
});
