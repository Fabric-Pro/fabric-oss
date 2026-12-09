/**
 * startCodingRun on a Fabric Loop server: the server's kind picks provider
 * LOOP; the Loop flag, organization, implementation-only and option checks
 * refuse before a run row exists; a started run carries the server as its
 * target and the plan gate when asked for.
 */

import { ORPCError } from "@orpc/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
	handlers,
	mockDb,
	mockComputeStoryReadiness,
	mockLogger,
	mockLogWorkflowEvent,
	mockGetTemporalClient,
	workflowStart,
	workflowGetHandle,
	workflowDescribe,
	server,
	steer,
} = vi.hoisted(() => {
	const handlers: Record<string, (...args: unknown[]) => unknown> = {};
	const mockDb = {
		userStory: { findFirst: vi.fn() },
		organization: { findUnique: vi.fn() },
		codingRun: {
			findFirst: vi.fn(),
			create: vi.fn(),
			update: vi.fn(),
		},
	};
	const mockComputeStoryReadiness = vi.fn();
	const mockLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
	const mockLogWorkflowEvent = vi.fn();
	const workflowStart = vi.fn();
	const workflowDescribe = vi.fn();
	const workflowGetHandle = vi.fn(() => ({ describe: workflowDescribe }));
	const mockGetTemporalClient = vi.fn();
	const server = {
		current: {
			id: "example-loop",
			kind: "FABRIC_LOOP",
			name: "Example Loop",
			url: "https://loop.example.com",
			profileId: null as string | null,
		},
	};
	const steer = vi.fn();
	return {
		server,
		steer,
		handlers,
		mockDb,
		mockComputeStoryReadiness,
		mockLogger,
		mockLogWorkflowEvent,
		mockGetTemporalClient,
		workflowStart,
		workflowGetHandle,
		workflowDescribe,
	};
});

vi.mock("@repo/database", () => {
	class StageTransitionBlockedError extends Error {}
	class GovernedActorRequiredError extends Error {}
	class StageTransitionConflictError extends Error {}
	class StageApprovalError extends Error {}
	return {
		db: mockDb,
		canSteerLoopRun: steer,
		computeStoryReadiness: mockComputeStoryReadiness,
		StageTransitionBlockedError,
		GovernedActorRequiredError,
		StageTransitionConflictError,
		StageApprovalError,
	};
});

vi.mock("@repo/logs", () => ({
	logger: mockLogger,
	logWorkflowEvent: mockLogWorkflowEvent,
}));

vi.mock("../lib/remote-server-access", () => ({
	requireRemoteServerAccess: async () => server.current,
}));
vi.mock("@repo/temporal/coding-execution", async () => {
	const { buildLoopRequest } = await import(
		"../../../../temporal/src/lib/coding-execution/loop-request"
	);
	return {
		buildLoopRequest,
		FabricBackgroundAdapter: class {
			constructor(private target: unknown) {}
			executionReadiness = async () => ({ executionTarget: this.target });
		},
	};
});

vi.mock("@repo/temporal", () => ({
	getTemporalClient: mockGetTemporalClient,
}));

vi.mock("../../../orpc/procedures", () => {
	const chainable: any = {
		use: () => chainable,
		route: () => chainable,
		input: () => chainable,
		output: () => chainable,
		handler: (fn: (...args: unknown[]) => unknown) => {
			handlers.start = fn;
			return { _handler: fn };
		},
	};
	return {
		tenantProtectedProcedure: chainable,
		Permissions: new Proxy({}, { get: (_t, p) => String(p) }),
		requirePermission: () => (c: unknown) => c,
		requireProjectPermission: () => (c: unknown) => c,
		resolveOrganizationId: vi.fn(
			(organizationId: string | null) => organizationId,
		),
	};
});

import "../procedures/start-coding-run";

const context = {
	user: { id: "user-1" },
	session: { activeOrganizationId: null },
};

const baseInput = {
	projectId: "proj-1",
	storyId: "story-1",
	organizationId: "example-org",
	kind: "IMPLEMENT" as const,
	serverId: "example-loop",
	approvePlan: true,
} as Record<string, unknown>;

const storyRow = {
	id: "story-1",
	identifier: "F-001",
	title: "Export report",
	description: "Export the current report",
	acceptanceCriteria: "The export contains the current rows",
	kind: "FEATURE",
	tasks: [],
	project: {
		name: "Project",
		organizationId: "example-org",
		repositoryUrl: "https://github.com/acme/repo",
		repositoryOwner: "acme",
		repositoryName: "repo",
		defaultBranch: "main",
	},
};

const readySnapshot = {
	ready: true,
	missing: [],
	advisory: [],
	effectiveTrack: "SPECIFY",
	deliveryTrack: "SPECIFY",
	draftingStage: "PUBLISHED",
	reviewRequired: false,
};

async function callStart(input: Record<string, unknown> = baseInput) {
	return await handlers.start({
		input,
		context: {
			...context,
			session: { activeOrganizationId: "example-org" },
		},
	});
}

async function expectORPCError(
	promise: Promise<unknown>,
	code: string,
): Promise<ORPCError<string, unknown>> {
	const error = await promise.then(
		() => null,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ORPCError);
	expect((error as ORPCError<string, unknown>).code).toBe(code);
	return error as ORPCError<string, unknown>;
}

/** Temporal's typed rejection for a workflow id with no execution. */
function workflowNotFoundError() {
	const error = new Error("Workflow execution not found");
	error.name = "WorkflowNotFoundError";
	return error;
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.unstubAllEnvs();
	vi.stubEnv("FABRIC_LOOP_PROVIDER_ENABLED", "true");
	vi.stubEnv("FABRIC_AGENTS_EXECUTION_BRIDGE_ENABLED", "false");
	server.current = {
		id: "example-loop",
		kind: "FABRIC_LOOP",
		name: "Example Loop",
		url: "https://loop.example.com",
		profileId: null,
	};
	steer.mockResolvedValue({ ok: true });
	mockDb.userStory.findFirst.mockResolvedValue(storyRow);
	mockDb.organization.findUnique.mockResolvedValue(null);
	mockDb.codingRun.findFirst.mockResolvedValue(null);
	mockDb.codingRun.create.mockResolvedValue({ id: "run-1" });
	mockDb.codingRun.update.mockResolvedValue({});
	mockGetTemporalClient.mockResolvedValue({
		workflow: { start: workflowStart, getHandle: workflowGetHandle },
	});
	workflowStart.mockResolvedValue({ firstExecutionRunId: "temporal-run" });
	// Default verdict after a failed start: Temporal has no execution.
	workflowDescribe.mockRejectedValue(workflowNotFoundError());
	mockLogWorkflowEvent.mockResolvedValue(undefined);
	mockComputeStoryReadiness.mockResolvedValue(readySnapshot);
});

describe("a Fabric Loop server", () => {
	it("starts a LOOP run with the server as its target and the plan gate", async () => {
		const before = Date.now();
		await callStart();
		expect(mockDb.codingRun.create).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					provider: "LOOP",
					providerMetadata: {
						executionRuntime: "fabric-loop",
						executionTarget: {
							kind: "FABRIC_LOOP",
							name: "Example Loop",
							url: "https://loop.example.com",
							connectionId: "example-loop",
							projectId: "proj-1",
							organizationId: "example-org",
							userId: "user-1",
						},
					},
				}),
			}),
		);
		expect(workflowStart).toHaveBeenCalledTimes(1);
		const [name, options] = workflowStart.mock.calls[0] as [
			string,
			{
				workflowExecutionTimeout: string;
				args: [Record<string, unknown>];
			},
		];
		expect(name).toBe("loopCodingRunWorkflow");
		expect(options.workflowExecutionTimeout).toBe(`${15 * 24}h`);
		const args = options.args[0];
		expect(args).toMatchObject({
			codingRunId: "run-1",
			organizationId: "example-org",
			projectId: "proj-1",
			storyId: "story-1",
			userId: "user-1",
			gates: ["plan"],
			maxDays: 14,
		});
		expect(args.deadlineMs as number).toBeGreaterThanOrEqual(
			before + 14 * 86_400_000,
		);
	});

	it("leaves the plan gate off when asked", async () => {
		await callStart({ ...baseInput, approvePlan: false });
		const options = workflowStart.mock.calls[0]?.[1] as {
			args: [{ gates: string[] }];
		};
		expect(options.args[0].gates).toEqual([]);
	});

	it.each([
		[
			"the Loop is off",
			() => vi.stubEnv("FABRIC_LOOP_PROVIDER_ENABLED", "false"),
			{},
			"PRECONDITION_FAILED",
		],
		["a spike", () => {}, { kind: "SPIKE" }, "BAD_REQUEST"],
		["a chosen model", () => {}, { model: "example-model" }, "BAD_REQUEST"],
		[
			"a chosen machine",
			() => {},
			{ targetMachine: "example-machine" },
			"BAD_REQUEST",
		],
		[
			"a fallback policy",
			() => {},
			{ fallbackPolicy: "NONE" },
			"BAD_REQUEST",
		],
	] as const)(
		"refuses %s before creating a run",
		async (_name, setup, extra, code) => {
			setup();
			await expectORPCError(callStart({ ...baseInput, ...extra }), code);
			expect(mockDb.codingRun.create).not.toHaveBeenCalled();
			expect(workflowStart).not.toHaveBeenCalled();
		},
	);

	it("refuses a personal project", async () => {
		mockDb.userStory.findFirst.mockResolvedValue({
			...storyRow,
			project: { ...storyRow.project, organizationId: null },
		});
		await expectORPCError(callStart(), "PRECONDITION_FAILED");
		expect(mockDb.codingRun.create).not.toHaveBeenCalled();
	});

	it("refuses a caller who can't steer runs on the project", async () => {
		steer.mockResolvedValue({ ok: false, reason: "access" });
		await expectORPCError(callStart(), "FORBIDDEN");
		expect(steer).toHaveBeenCalledWith("proj-1", "user-1", "example-org");
		expect(mockDb.codingRun.create).not.toHaveBeenCalled();
	});

	it("refuses a story the Loop can't take, before creating a run", async () => {
		mockDb.userStory.findFirst.mockResolvedValue({
			...storyRow,
			acceptanceCriteria: "x".repeat(2_001),
		});
		await expectORPCError(callStart(), "BAD_REQUEST");
		expect(mockDb.codingRun.create).not.toHaveBeenCalled();
	});

	it.each([
		[
			"more than 50 criteria",
			{
				acceptanceCriteria: Array.from(
					{ length: 51 },
					(_, i) => `- criterion ${i + 1}`,
				).join("\n"),
			},
		],
		[
			"a description over 60,000 characters",
			{ description: "x".repeat(60_001) },
		],
	])("refuses %s before creating a run", async (_name, over) => {
		mockDb.userStory.findFirst.mockResolvedValue({ ...storyRow, ...over });
		await expectORPCError(callStart(), "BAD_REQUEST");
		expect(mockDb.codingRun.create).not.toHaveBeenCalled();
	});

	it("still refuses a bridge server while the bridge is off", async () => {
		server.current = {
			...server.current,
			kind: "SESSIONS_BRIDGE",
			profileId: "example-profile",
		};
		await expectORPCError(callStart(), "PRECONDITION_FAILED");
		expect(mockDb.codingRun.create).not.toHaveBeenCalled();
	});
});
