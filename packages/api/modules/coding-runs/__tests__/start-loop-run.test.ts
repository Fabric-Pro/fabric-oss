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
	readiness,
} = vi.hoisted(() => {
	const handlers: Record<string, (...args: unknown[]) => unknown> = {};
	const mockDb = {
		project: { findUnique: vi.fn() },
		architectureDecision: { findMany: vi.fn() },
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
	const readiness = vi.fn();
	return {
		server,
		steer,
		readiness,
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
		Prisma: { AnyNull: Symbol("AnyNull") },
		canSteerLoopRun: steer,
		canReadLoopDecisions: vi.fn().mockResolvedValue(true),
		// Planned marking off (Fizzy #2188): the fields come back untouched.
		markPlannedOverviewFieldsForPrompt: async (fields: unknown) => fields,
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
	requireRemoteServerAccess: async ({ id }: { id: string }) => {
		if (id === "offline") {
			return { ...server.current, id, dormant: true };
		}
		if (id === "other-project") {
			throw new ORPCError("FORBIDDEN", { message: "different project" });
		}
		if (id === "alternate") {
			return {
				...server.current,
				id,
				name: "Alternate",
				url: "https://alternate.example.com",
			};
		}
		if (id === "other-scope") {
			return { ...server.current, id, scope: "TEAM" };
		}
		if (id === "bridge") {
			return { ...server.current, id, kind: "SESSIONS_BRIDGE" };
		}
		return server.current;
	},
}));
vi.mock("@repo/temporal/coding-execution", async () => {
	const { buildLoopRequest } = await import(
		"../../../../temporal/src/lib/coding-execution/loop-request"
	);
	return {
		buildLoopRequest,
		...(await import(
			"../../../../temporal/src/lib/coding-execution/loop-context"
		)),
		storyUrlFor: async () => "https://portal.example.com/story",
		FabricBackgroundAdapter: class {
			constructor(private target: unknown) {}
			executionReadiness = async () => ({ executionTarget: this.target });
		},
	};
});

vi.mock("../lib/loop-readiness", async (importOriginal) => ({
	...(await importOriginal<typeof import("../lib/loop-readiness")>()),
	readLoopReadiness: readiness,
}));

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
		assertProjectPermission: vi.fn(),
		requireProjectPermission: () => (c: unknown) => c,
		resolveOrganizationId: vi.fn(
			(organizationId: string | null) => organizationId,
		),
	};
});

const comparison = vi.hoisted(() => vi.fn());
vi.mock("../lib/loop-comparison", async (importOriginal) => ({
	...(await importOriginal<typeof import("../lib/loop-comparison")>()),
	loadComparison: comparison,
}));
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
	readiness.mockResolvedValue({ available: true, ready: true, checks: [] });
});

describe("a Fabric Loop server", () => {
	it("pins the ready alternate to the created run including its URL", async () => {
		const checks = [
			"enabled",
			"agents:planner",
			"agents:builder",
			"agents:reviewer",
			"approved:acme/repo",
		].map((id) => ({ id, status: "ok" }));
		readiness.mockImplementation(async ({ connectionId }) => ({
			available: true,
			ready: true,
			checks,
			capacity: {
				limit: 4,
				available: connectionId === "alternate" ? 4 : 1,
			},
		}));
		await callStart({ ...baseInput, loopAlternates: ["alternate"] });
		expect(
			mockDb.codingRun.create.mock.calls[0]?.[0].data.providerMetadata
				.executionTarget,
		).toMatchObject({
			connectionId: "alternate",
			name: "Alternate",
			url: "https://alternate.example.com",
			projectId: "proj-1",
			userId: "user-1",
		});
	});
	it("declines a dormant primary before creating a run", async () => {
		await expectORPCError(
			callStart({ ...baseInput, serverId: "offline" }),
			"PRECONDITION_FAILED",
		);
		expect(mockDb.codingRun.create).not.toHaveBeenCalled();
	});
	it.each(["other-scope", "bridge", "offline"])(
		"refuses %s before probing readiness",
		async (id) => {
			await expectORPCError(
				callStart({ ...baseInput, loopAlternates: [id] }),
				"FORBIDDEN",
			);
			expect(readiness).not.toHaveBeenCalled();
			expect(mockDb.codingRun.create).not.toHaveBeenCalled();
		},
	);
	it("rejects a pool including a server outside the project before contacting it", async () => {
		await expectORPCError(
			callStart({ ...baseInput, loopAlternates: ["other-project"] }),
			"FORBIDDEN",
		);
		expect(readiness).not.toHaveBeenCalled();
		expect(mockDb.codingRun.create).not.toHaveBeenCalled();
	});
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

describe("a Fabric Loop server's readiness before a start", () => {
	const named = (name: string, extra: Record<string, unknown> = {}) =>
		Object.assign(new Error("refused"), { name, ...extra });

	it("asks for the run's repository and refuses on an error there or server-wide, before anything is created", async () => {
		readiness.mockResolvedValue({
			available: true,
			ready: false,
			checks: [
				{
					id: "enabled",
					status: "error",
					title: "Loop",
					detail: "Off in this workspace",
					fix: "fabric-cli loop on",
				},
				{
					id: "agents:builder",
					status: "warning",
					title: "Builder",
					detail: "only its fallback agent can run",
				},
			],
		});
		const error = await expectORPCError(callStart(), "PRECONDITION_FAILED");
		expect(error.message).toContain(
			"Loop: Off in this workspace (fabric-cli loop on)",
		);
		expect(error.message).not.toContain("fallback");
		expect(readiness.mock.calls[0]?.[1]).toBe("acme/repo");
		expect(mockDb.codingRun.create).not.toHaveBeenCalled();
	});

	it("is not stopped by another repository's error, or by warnings alone", async () => {
		readiness.mockResolvedValue({
			available: true,
			ready: false,
			checks: [
				{
					id: "approved:acme/other",
					status: "error",
					title: "acme/other",
					detail: "not approved",
				},
				{
					id: "agents:red_team",
					status: "warning",
					title: "Red team",
					detail: "advisory",
				},
			],
		});
		await callStart();
		expect(mockDb.codingRun.create).toHaveBeenCalledTimes(1);
	});

	it("starts on an older server (no readiness) or when the read fails on the network, the relay, a bad request or a rate limit", async () => {
		readiness.mockResolvedValueOnce({ available: false });
		await callStart();
		for (const name of [
			"NetworkError",
			"LoopRelayTimeout",
			"SessionValidationError",
			"RateLimitError",
			"TimeoutError",
		]) {
			readiness.mockRejectedValueOnce(named(name));
			await callStart();
		}
		expect(mockDb.codingRun.create).toHaveBeenCalledTimes(6);
	});

	it("refuses on an error in the run's own repository's checks, whatever its case", async () => {
		readiness.mockResolvedValue({
			available: true,
			ready: false,
			checks: [
				{
					id: "approved:Acme/Repo",
					status: "error",
					code: "not-approved",
					title: "Acme/Repo",
					detail: "not approved",
					fix: "fabric-cli loop setup --repo acme/repo",
				},
			],
		});
		const error = await expectORPCError(callStart(), "PRECONDITION_FAILED");
		expect(error.message).toContain("isn't ready for acme/repo");
		expect(error.message).toContain("Acme/Repo: not approved");
		expect(mockDb.codingRun.create).not.toHaveBeenCalled();
	});

	it("refuses with words a person can act on when the token may not use the repository, is refused, or the server was disconnected", async () => {
		readiness.mockRejectedValueOnce(
			named("AuthError", { problemCode: "REPO_DENIED" }),
		);
		expect(
			(await expectORPCError(callStart(), "PRECONDITION_FAILED")).message,
		).toContain("may not use acme/repo: pair the server again");
		readiness.mockRejectedValueOnce(named("AuthError"));
		expect(
			(await expectORPCError(callStart(), "PRECONDITION_FAILED")).message,
		).toContain("reconnect the server");
		// (a disconnected server is an AuthError too: matched first)
		readiness.mockRejectedValueOnce(named("LoopCredentialUnavailable"));
		expect(
			(await expectORPCError(callStart(), "PRECONDITION_FAILED")).message,
		).toContain("was disconnected");
		expect(mockDb.codingRun.create).not.toHaveBeenCalled();
	});
});

describe("selected project context", () => {
	const row = {
		...storyRow,
		sourceMeetingTranscriptId: "call-1",
		project: { ...storyRow.project, techStack: ["TypeScript"] },
	};
	beforeEach(() => {
		mockDb.userStory.findFirst.mockResolvedValue(row);
		readiness.mockResolvedValue({
			available: true,
			ready: true,
			checks: [],
			supportsContext: true,
		});
		mockDb.architectureDecision.findMany.mockResolvedValue([
			{
				identifier: "ADR-003",
				title: "Retention",
				decision: "Keep audit logs",
				sourceKind: "meeting_decision",
				currentVersion: 2,
				sourceMetadata: { originalText: "do not forward" },
			},
		]);
	});
	it("pins only server-rendered references before dispatch and keeps the workflow free of excerpts", async () => {
		const { previewLoopContext } = await import("../lib/loop-context");
		const preview = await previewLoopContext(
			"proj-1",
			"story-1",
			"example-org",
			"user-1",
		);
		expect(preview.sources.map((s) => s.ref)).toEqual([
			"tech-stack",
			"ADR-003.v2",
		]);
		expect(JSON.stringify(preview)).not.toContain("do not forward");
		expect(mockDb.architectureDecision.findMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({
					projectId: "proj-1",
					organizationId: "example-org",
					status: "ACCEPTED",
					deletedAt: null,
				}),
			}),
		);
		await callStart({
			...baseInput,
			loopContext: { refs: ["ADR-003.v2"], digest: preview.digest },
		});
		const data = mockDb.codingRun.create.mock.calls[0]?.[0].data;
		const body = JSON.parse(data.promptText);
		expect(body.external.runId).toBe(data.id);
		expect(body.external.url).toBe("https://portal.example.com/story");
		expect(body.contextSnapshot.sources).toEqual([preview.sources[1]]);
		expect(JSON.stringify(workflowStart.mock.calls)).not.toContain(
			"Keep audit logs",
		);
	});
	it("checks the feature flag and organization for the preview endpoint", async () => {
		const start = handlers.start;
		try {
			const { loopContextProcedure } = await import(
				"../procedures/loop-context"
			);
			const { _handler } = loopContextProcedure as unknown as {
				_handler: (args: unknown) => Promise<unknown>;
			};
			const preview = async () => _handler({ input: baseInput, context });
			vi.stubEnv("FABRIC_LOOP_PROVIDER_ENABLED", "false");
			await expectORPCError(preview(), "PRECONDITION_FAILED");
			vi.stubEnv("FABRIC_LOOP_PROVIDER_ENABLED", "true");
			mockDb.project.findUnique.mockResolvedValue({
				organizationId: "example-org",
			});
			await expectORPCError(
				_handler({
					input: { ...baseInput, organizationId: "another-org" },
					context,
				}),
				"BAD_REQUEST",
			);
			expect(steer).not.toHaveBeenCalled();
			expect(mockDb.userStory.findFirst).not.toHaveBeenCalled();
			mockDb.userStory.findFirst.mockResolvedValueOnce(null);
			await expectORPCError(preview(), "NOT_FOUND");
			expect(mockDb.userStory.findFirst).toHaveBeenCalledWith(
				expect.objectContaining({
					where: {
						id: "story-1",
						projectId: "proj-1",
						project: { organizationId: "example-org" },
					},
				}),
			);
			expect(mockDb.architectureDecision.findMany).not.toHaveBeenCalled();
		} finally {
			if (start) {
				handlers.start = start;
			}
		}
	});
	it("never routes selected project context to a pool", async () => {
		await expectORPCError(
			callStart({
				...baseInput,
				loopAlternates: ["alternate"],
				loopContext: { refs: ["tech-stack"], digest: "a".repeat(64) },
			}),
			"BAD_REQUEST",
		);
		expect(readiness).not.toHaveBeenCalled();
		expect(mockDb.codingRun.create).not.toHaveBeenCalled();
	});
	it("does not create a run when the target cannot consume the selected context", async () => {
		const { previewLoopContext } = await import("../lib/loop-context");
		const { digest } = await previewLoopContext(
			"proj-1",
			"story-1",
			"example-org",
			"user-1",
		);
		readiness.mockResolvedValueOnce({
			available: true,
			ready: true,
			checks: [],
		});
		await expectORPCError(
			callStart({
				...baseInput,
				loopContext: { refs: ["tech-stack"], digest },
			}),
			"PRECONDITION_FAILED",
		);
		expect(mockDb.codingRun.create).not.toHaveBeenCalled();
	});
	it("refuses stale or unauthorized references before creating a run", async () => {
		const { previewLoopContext } = await import("../lib/loop-context");
		const preview = await previewLoopContext(
			"proj-1",
			"story-1",
			"example-org",
			"user-1",
		);
		for (const refs of [["other"], ["tech-stack", "tech-stack"]]) {
			await expectORPCError(
				callStart({
					...baseInput,
					loopContext: { refs, digest: preview.digest },
				}),
				"PRECONDITION_FAILED",
			);
		}
		const { canReadLoopDecisions } = await import("@repo/database");
		vi.mocked(canReadLoopDecisions).mockResolvedValueOnce(false);
		await expectORPCError(
			callStart({
				...baseInput,
				loopContext: { refs: ["ADR-003.v2"], digest: preview.digest },
			}),
			"PRECONDITION_FAILED",
		);
		expect(mockDb.codingRun.create).not.toHaveBeenCalled();
		steer.mockResolvedValueOnce({ ok: false, reason: "access" });
		await expectORPCError(
			previewLoopContext("proj-1", "story-1", "other", "user-1"),
			"FORBIDDEN",
		);
	});
});

describe("Loop submission receipts", () => {
	const input = {
		...baseInput,
		submissionId: "1913e390-f225-4806-95cb-05ac4b3ce66f",
	};
	function ready() {
		readiness.mockResolvedValue({
			available: true,
			ready: true,
			capacity: { limit: 1, available: 1 },
			checks: [
				"enabled",
				"agents:planner",
				"agents:builder",
				"agents:reviewer",
				"approved:acme/repo",
			].map((id) => ({ id, status: "ok" })),
		});
	}

	const build = {
		owner: "acme",
		repo: "repo",
		number: 7,
		connectionId: "example-loop",
		base: "a".repeat(40),
		head: "b".repeat(40),
		revision: 2,
	};
	const revisionOf = {
		runId: "first",
		build,
		feedback: "Keep the original column order",
	};
	const source = {
		provider: "LOOP",
		repositoryOwner: "acme",
		repositoryName: "repo",
		pullRequestNumber: 7,
		pullRequestUrl: "https://github.com/acme/repo/pull/7",
		providerMetadata: {
			loop: build,
			executionTarget: {
				kind: "FABRIC_LOOP",
				connectionId: build.connectionId,
			},
		},
		loopEvidence: { head: build.head },
	};
	function prepareRevision() {
		ready();
		mockDb.codingRun.findFirst
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce(source);
		comparison.mockResolvedValue({ state: "current", head: build.head });
	}
	it("pins the request to an approved plan on the original machine and keeps feedback out of list metadata and workflow arguments", async () => {
		prepareRevision();
		mockDb.codingRun.findFirst.mockResolvedValueOnce(source);
		await callStart({ ...input, revisionOf });
		const data = mockDb.codingRun.create.mock.calls[0][0].data;
		const request = JSON.parse(data.promptText);
		expect(request.gates).toEqual(["plan"]);
		expect(request.description).toContain(revisionOf.feedback);
		expect(
			request.description.slice(
				data.providerMetadata.revisionOf.requirementsLength,
			),
		).toMatch(/^\n\n## Revision request\n\n/);
		expect(request.description).toContain(build.head);
		expect(data.providerMetadata.revisionOf.runId).toBe("first");
		expect(
			JSON.stringify([workflowStart.mock.calls, data.providerMetadata]),
		).not.toContain(revisionOf.feedback);
		expect(comparison).toHaveBeenCalledWith(
			build,
			"user-1",
			"example-org",
			true,
			true,
		);
		expect(mockDb.codingRun.findFirst).toHaveBeenLastCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({
					id: "first",
					storyId: "story-1",
					projectId: "proj-1",
					organizationId: "example-org",
					mergedAt: null,
					status: "COMPLETED",
					targetBranch: "main",
				}),
			}),
		);
		mockDb.codingRun.findFirst.mockResolvedValue(data);
		await expectORPCError(
			callStart({
				...input,
				revisionOf: { ...revisionOf, feedback: "Other" },
			}),
			"CONFLICT",
		);
		expect(mockDb.codingRun.create).toHaveBeenCalledTimes(1);
	});
	it.each(["changed", "connect", "unavailable"])(
		"refuses a revision when the PR is %s",
		async (state) => {
			prepareRevision();
			comparison.mockResolvedValue({ state });
			await expectORPCError(
				callStart({ ...input, revisionOf }),
				"PRECONDITION_FAILED",
			);
			expect(mockDb.codingRun.create).not.toHaveBeenCalled();
		},
	);
	it("rechecks the original after contacting GitHub", async () => {
		prepareRevision();
		mockDb.codingRun.findFirst.mockResolvedValueOnce(null);
		await expectORPCError(
			callStart({ ...input, revisionOf }),
			"PRECONDITION_FAILED",
		);
		expect(mockDb.codingRun.create).not.toHaveBeenCalled();
	});
	it.each([
		{ approvePlan: false },
		{ submissionId: undefined },
		{ loopAlternates: ["alternate"] },
		{ organizationId: "other" },
		{ serverId: "alternate" },
	])(
		"refuses modified routing, tenants and approval gates %j",
		async (change) => {
			ready();
			await expectORPCError(
				callStart({ ...input, revisionOf, ...change }),
				"BAD_REQUEST",
			);
			expect(mockDb.codingRun.create).not.toHaveBeenCalled();
		},
	);
	it("returns one run after a lost response and rejects changed approval or repository", async () => {
		ready();
		mockDb.codingRun.create.mockImplementationOnce(({ data }) => data);
		const first = await callStart(input);
		const row = mockDb.codingRun.create.mock.calls[0][0].data;
		expect(row.id).toBe(`sub_${input.submissionId}`);
		mockDb.codingRun.findFirst.mockResolvedValue(row);
		await expectORPCError(callStart(input), "SERVICE_UNAVAILABLE");
		mockDb.codingRun.findFirst.mockResolvedValueOnce({
			...row,
			status: "FAILED",
		});
		await expectORPCError(callStart(input), "PRECONDITION_FAILED");
		workflowDescribe.mockResolvedValueOnce({ runId: "temporal-run" });
		expect(await callStart(input)).toMatchObject({ codingRunId: row.id });
		expect(first).toMatchObject({ codingRunId: row.id });
		await expectORPCError(
			callStart({ ...input, approvePlan: false }),
			"CONFLICT",
		);
		mockDb.userStory.findFirst.mockResolvedValueOnce({
			...storyRow,
			project: { ...storyRow.project, defaultBranch: "changed" },
		});
		await expectORPCError(callStart(input), "CONFLICT");
		expect(workflowStart).toHaveBeenCalledTimes(1);
		expect(mockDb.codingRun.create).toHaveBeenCalledTimes(1);
	});
	it("does not start when no fresh approved repository is reported", async () => {
		await expect(callStart(input)).rejects.toThrow();
		expect(mockDb.codingRun.create).not.toHaveBeenCalled();
	});
	it("recovers the winning row on a concurrent insert", async () => {
		workflowDescribe.mockResolvedValueOnce({ runId: "concurrent-run" });
		ready();
		mockDb.codingRun.create.mockImplementationOnce(({ data }) => {
			mockDb.codingRun.findFirst.mockResolvedValue(data);
			throw { code: "P2002" };
		});
		expect(await callStart(input)).toMatchObject({
			codingRunId: `sub_${input.submissionId}`,
		});
		expect(workflowStart).not.toHaveBeenCalled();
	});
});
