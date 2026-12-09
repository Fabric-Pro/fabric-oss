/**
 * decideLoopCheckpoint: who may answer a Loop run's plan, and how an answer
 * is recorded (once per id, one per checkpoint, never with its note in the
 * audit log or in Temporal).
 */

import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	handlers: {} as Record<string, (args: unknown) => Promise<any>>,
	findRun: vi.fn(),
	lockedRun: vi.fn(),
	queryRaw: vi.fn(),
	findEvent: vi.fn(),
	findEvents: vi.fn(),
	createEvent: vi.fn(),
	updateEvents: vi.fn(),
	auditTx: vi.fn(),
	steer: vi.fn(),
	assertProject: vi.fn(),
	serverAccess: vi.fn(),
	signal: vi.fn(),
	getHandle: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	db: {
		codingRun: { findUnique: h.findRun },
		codingRunEvent: { updateMany: h.updateEvents },
		$transaction: (fn: (tx: unknown) => unknown) =>
			fn({
				$queryRaw: h.queryRaw,
				codingRun: { findUnique: h.lockedRun },
				codingRunEvent: {
					findFirst: h.findEvent,
					findMany: h.findEvents,
					create: h.createEvent,
				},
			}),
	},
	canSteerLoopRun: h.steer,
	recordAuditTx: h.auditTx,
}));
vi.mock("@repo/utils", () => ({
	READ_ONLY_MODE_ERROR_CODE: "READ_ONLY_MODE",
	READ_ONLY_MODE_MESSAGE: "Read-only",
}));
vi.mock("../lib/remote-server-access", () => ({
	remoteServerConnectionId: (metadata: any) =>
		metadata?.executionTarget?.connectionId,
	requireRemoteServerAccess: h.serverAccess,
}));
vi.mock("@repo/temporal", () => ({
	getTemporalClient: async () => ({ workflow: { getHandle: h.getHandle } }),
}));
vi.mock("../../../orpc/procedures", () => {
	const chain: any = {
		use: () => chain,
		route: () => chain,
		input: () => chain,
		output: () => chain,
		handler: (fn: (args: unknown) => Promise<unknown>) => {
			h.handlers.decide = fn;
			return {};
		},
	};
	return {
		protectedProcedure: chain,
		assertProjectPermission: h.assertProject,
		Permissions: { AGENT_EXECUTE: "agent:execute" },
	};
});

import { loopDecisionEventId } from "../procedures/decide-loop-checkpoint";

const decisionId = "00000000-0000-4000-8000-000000000001";
const input = {
	id: "run-1",
	checkpointId: "cp-1",
	decision: "revise",
	note: "Split the migration into two steps.",
	decisionId,
};
const context = {
	user: { id: "user-1", email: "person@example.com", name: "Example Person" },
};
const run = {
	id: "run-1",
	provider: "LOOP",
	projectId: "proj-1",
	organizationId: "example-org",
	workflowId: "coding-run-run-1",
	providerMetadata: {
		executionRuntime: "fabric-loop",
		executionTarget: { connectionId: "example-loop" },
	},
};
const decide = (overrides: Record<string, unknown> = {}) =>
	h.handlers.decide({ input: { ...input, ...overrides }, context });

beforeEach(() => {
	vi.clearAllMocks();
	h.findRun.mockResolvedValue(run);
	h.assertProject.mockResolvedValue({
		projectId: "proj-1",
		organizationId: "example-org",
	});
	h.steer.mockResolvedValue({ ok: true });
	h.serverAccess.mockResolvedValue({ id: "example-loop" });
	h.lockedRun.mockResolvedValue({
		status: "AWAITING_APPROVAL",
		providerMetadata: { loop: { checkpoint: { id: "cp-1" } } },
	});
	h.findEvent.mockResolvedValue(null);
	h.findEvents.mockResolvedValue([]);
	h.getHandle.mockReturnValue({ signal: h.signal });
	h.signal.mockResolvedValue(undefined);
});

it("queues the answer, audits it without the note and signals only its id", async () => {
	await expect(decide()).resolves.toEqual({ decisionId, state: "queued" });
	expect(h.queryRaw).toHaveBeenCalled();
	const created = h.createEvent.mock.calls[0]?.[0];
	expect(created.data).toMatchObject({
		id: loopDecisionEventId("run-1", decisionId),
		codingRunId: "run-1",
		eventType: "loop_decision",
		payloadJson: {
			state: "queued",
			checkpoint: "cp-1",
			decision: "revise",
			note: input.note,
			actorId: "user-1",
		},
	});
	expect(h.auditTx).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({
			action: "weave.session.plan_decided",
			metadata: {
				decision: "revise",
				checkpointId: "cp-1",
				runId: "run-1",
			},
		}),
	);
	expect(JSON.stringify(h.auditTx.mock.calls)).not.toContain(input.note);
	expect(h.getHandle).toHaveBeenCalledWith("coding-run-run-1");
	expect(h.signal).toHaveBeenCalledWith("loopDecision", { decisionId });
	expect(JSON.stringify(h.signal.mock.calls)).not.toContain(input.note);
});

it("treats a non-Loop run as not found", async () => {
	h.findRun.mockResolvedValue({ ...run, provider: "BACKGROUND_AGENTS" });
	await expect(decide()).rejects.toMatchObject({ code: "NOT_FOUND" });
	expect(h.assertProject).not.toHaveBeenCalled();
});

it("treats a run in another organization than its project's as not found", async () => {
	h.findRun.mockResolvedValue({ ...run, organizationId: "other-org" });
	await expect(decide()).rejects.toMatchObject({ code: "NOT_FOUND" });
	expect(h.createEvent).not.toHaveBeenCalled();
});

it.each([
	[{ ok: false, reason: "access" }, "FORBIDDEN"],
	[{ ok: false, reason: "read-only" }, "CONFLICT"],
])("refuses a caller who can't steer the run (%o)", async (access, code) => {
	h.steer.mockResolvedValue(access);
	await expect(decide()).rejects.toMatchObject({ code });
	expect(h.createEvent).not.toHaveBeenCalled();
	expect(h.signal).not.toHaveBeenCalled();
});

it("refuses a caller who can't use the run's Loop server", async () => {
	h.serverAccess.mockRejectedValue(
		Object.assign(new Error("forbidden"), { code: "FORBIDDEN" }),
	);
	await expect(decide()).rejects.toMatchObject({ code: "FORBIDDEN" });
	expect(h.createEvent).not.toHaveBeenCalled();
});

it.each([
	[
		{
			status: "RUNNING",
			providerMetadata: { loop: { checkpoint: { id: "cp-1" } } },
		},
	],
	[
		{
			status: "AWAITING_APPROVAL",
			providerMetadata: { loop: { checkpoint: { id: "cp-2" } } },
		},
	],
	[
		{
			status: "AWAITING_APPROVAL",
			providerMetadata: { loop: { checkpoint: null } },
		},
	],
])("answers a stale checkpoint with CHECKPOINT_STALE (%o)", async (locked) => {
	h.lockedRun.mockResolvedValue(locked);
	await expect(decide()).rejects.toMatchObject({
		code: "CONFLICT",
		data: { code: "CHECKPOINT_STALE" },
	});
	expect(h.createEvent).not.toHaveBeenCalled();
});

it("blocks a second answer while one is queued or sent, but not after a refused one", async () => {
	const recent = new Date().toISOString();
	h.findEvents.mockResolvedValue([
		{
			payloadJson: {
				checkpoint: "cp-1",
				state: "queued",
				createdAt: recent,
			},
		},
	]);
	await expect(decide()).rejects.toMatchObject({ code: "CONFLICT" });
	h.findEvents.mockResolvedValue([
		{
			payloadJson: {
				checkpoint: "cp-1",
				state: "sent",
				createdAt: recent,
			},
		},
	]);
	await expect(decide()).rejects.toMatchObject({ code: "CONFLICT" });
	expect(h.createEvent).not.toHaveBeenCalled();

	h.findEvents.mockResolvedValue([
		{
			payloadJson: {
				checkpoint: "cp-1",
				state: "refused",
				createdAt: recent,
			},
		},
		{
			payloadJson: {
				checkpoint: "cp-1",
				state: "queued",
				createdAt: new Date(Date.now() - 16 * 60_000).toISOString(),
			},
		},
	]);
	await expect(decide()).resolves.toMatchObject({ state: "queued" });
});

it("replays the same answer by its id, and refuses the id for a different answer", async () => {
	const { createHash } = await import("node:crypto");
	const digest = createHash("sha256").update(input.note).digest("hex");
	h.findEvent.mockResolvedValue({
		payloadJson: {
			state: "sent",
			checkpoint: "cp-1",
			decision: "revise",
			noteDigest: digest,
			actorId: "user-1",
		},
	});
	await expect(decide()).resolves.toEqual({ decisionId, state: "sent" });
	expect(h.createEvent).not.toHaveBeenCalled();
	expect(h.signal).not.toHaveBeenCalled();

	await expect(decide({ note: "Something else." })).rejects.toMatchObject({
		code: "CONFLICT",
	});
	await expect(
		decide({ decision: "approve", note: undefined }),
	).rejects.toMatchObject({
		code: "CONFLICT",
	});
});

it("settles a queued answer as refused when the workflow is gone", async () => {
	h.signal.mockRejectedValue(
		Object.assign(new Error("gone"), { name: "WorkflowNotFoundError" }),
	);
	await expect(decide()).rejects.toMatchObject({ code: "CONFLICT" });
	const update = h.updateEvents.mock.calls[0]?.[0];
	expect(update.where).toMatchObject({
		id: loopDecisionEventId("run-1", decisionId),
		payloadJson: { path: ["state"], equals: "queued" },
	});
	expect(update.data.payloadJson.state).toBe("refused");
	expect(JSON.stringify(update)).not.toContain(input.note);
});

it("keeps a queued answer for a retry when Temporal can't be reached", async () => {
	h.signal.mockRejectedValue(new Error("connection refused"));
	await expect(decide()).rejects.toMatchObject({
		code: "SERVICE_UNAVAILABLE",
	});
	expect(h.updateEvents).not.toHaveBeenCalled();
});
