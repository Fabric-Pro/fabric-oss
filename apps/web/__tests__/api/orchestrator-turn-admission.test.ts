/**
 * POST orchestrator-temporal/stream — Advisor turn admission.
 *
 * Every new turn now goes through the server-owned turn record first:
 *
 *   - the organization is resolved server-side and required (body, else the
 *     session's active organization, with a tie to it), never an optional
 *     extra (ADR-018);
 *   - a conversation the caller cannot access is refused with 403, not
 *     silently discarded;
 *   - a retry carrying the same client key attaches to the turn it already
 *     created and never starts a second workflow; a start whose response was
 *     lost (the workflow already exists) attaches too;
 *   - a second live turn in one conversation is refused with 409 carrying
 *     the live turn's executionId, after the live turn is reconciled against
 *     Temporal (a turn whose workflow is gone is terminalized and the new turn
 *     admitted; a Temporal outage fails closed with 503);
 *   - a key Stop already cancelled before start is refused and starts nothing;
 *   - a client that disconnects during the pre-stream work gets its turn
 *     cancelled (DISCONNECT_BEFORE_START) and no workflow is started;
 *   - the workflow receives the turnId, and the `completed` event reports
 *     the run's domain status ("cancelled") and its limit signals;
 *   - a reattach to a turn that already ended returns its stored result.
 *
 * Harness mirrors orchestrator-resume-no-rebill.test.ts.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
	getSession: vi.fn(),
	getAIModelWithMetadata: vi.fn(),
	trackUsage: vi.fn(),
	getTemporalClient: vi.fn(),
	getHandle: vi.fn(),
	start: vi.fn(),
	hasOrganizationTie: vi.fn(),
	conversationFindFirst: vi.fn(),
	admitConversationTurn: vi.fn(),
	markConversationTurnActive: vi.fn(),
	markConversationTurnStartFailed: vi.fn(),
	abandonConversationTurnStart: vi.fn(),
	finalizeOrphanedConversationTurn: vi.fn(),
	memberFindFirst: vi.fn(),
	requestConversationTurnCancel: vi.fn(),
	finalizeConversationTurn: vi.fn(),
	getConversationTurnForExecution: vi.fn(),
	getConversationTurnOwnerForExecution: vi.fn(),
	getConversationTurnByKey: vi.fn(),
	continuationSnapshot: vi.fn(),
	replayRead: vi.fn(),
	redisMessage: undefined as
		| undefined
		| ((channel: string, message: string) => void),
	limitMetric: vi.fn(),
	resolveChatMediaAccessBatch: vi.fn(),
}));

vi.mock("@saas/auth/lib/server", () => ({
	getSession: () => m.getSession(),
}));
vi.mock("@repo/api/lib/rate-limit", () => ({
	checkRateLimit: vi.fn(async () => ({ allowed: true })),
}));
vi.mock("@repo/ai", () => ({
	getAIModelWithMetadata: (...args: unknown[]) =>
		m.getAIModelWithMetadata(...args),
}));
vi.mock("@repo/agent-core/backend", () => ({
	getDefaultEnabledMcpConfigIds: vi.fn(async () => []),
}));
vi.mock("@repo/observability", () => ({
	metricsTracker: { trackAiLimitSignal: m.limitMetric },
}));
vi.mock("ioredis", () => ({
	default: class {
		on(
			event: string,
			listener: (channel: string, message: string) => void,
		) {
			if (event === "message") {
				m.redisMessage = listener;
			}
			return this;
		}
		async connect() {}
		async subscribe() {}
		unsubscribe() {}
		quit() {}
		disconnect() {}
	},
}));
vi.mock("@repo/payments", () => ({
	AiUsageLimitExceededError: class AiUsageLimitExceededError extends Error {},
}));
vi.mock("@repo/temporal", () => ({
	getTemporalClient: () => m.getTemporalClient(),
}));
vi.mock("@repo/database", () => ({
	CARRIED_OVER_MARKER_PREFIX: "[carried-over]",
	readConversationTurnEvents: m.replayRead,
	hasConversationTurnReplayGap: vi.fn().mockResolvedValue(false),
	ChatEventReplayError: class ChatEventReplayError extends Error {},
	getConversationTurnContinuationSnapshot: (...args: unknown[]) =>
		m.continuationSnapshot(...args),
	db: {
		agentConversation: { findFirst: m.conversationFindFirst },
		member: { findFirst: m.memberFindFirst },
		aiChat: { findFirst: vi.fn(async () => null) },
	},
	getConversationWorkspaces: vi.fn(async () => []),
	filterAccessibleWorkspaceIds: vi.fn(async () => ({
		allowed: [],
		dropped: ["forbidden"],
	})),
	getConversationProject: vi.fn(async () => null),
	hasProjectAccess: vi.fn(async () => true),
	hasOrganizationTie: (...args: unknown[]) => m.hasOrganizationTie(...args),
	resolveChatMediaAccessBatch: (...args: unknown[]) =>
		m.resolveChatMediaAccessBatch(...args),
	admitConversationTurn: (...args: unknown[]) =>
		m.admitConversationTurn(...args),
	// No multi-agent turn in these conversations (see multi-agent-admission.test.ts).
	getLatestConversationTurn: async () => null,
	markConversationTurnActive: (...args: unknown[]) =>
		m.markConversationTurnActive(...args),
	markConversationTurnStartFailed: (...args: unknown[]) =>
		m.markConversationTurnStartFailed(...args),
	abandonConversationTurnStart: (...args: unknown[]) =>
		m.abandonConversationTurnStart(...args),
	finalizeOrphanedConversationTurn: (...args: unknown[]) =>
		m.finalizeOrphanedConversationTurn(...args),
	requestConversationTurnCancel: (...args: unknown[]) =>
		m.requestConversationTurnCancel(...args),
	finalizeConversationTurn: (...args: unknown[]) =>
		m.finalizeConversationTurn(...args),
	getConversationTurnForExecution: (...args: unknown[]) =>
		m.getConversationTurnForExecution(...args),
	getConversationTurnOwnerForExecution: (...args: unknown[]) =>
		m.getConversationTurnOwnerForExecution(...args),
	getConversationTurnByKey: (...args: unknown[]) =>
		m.getConversationTurnByKey(...args),
}));

const USER_ID = "user-turn-1";
const ORG_ID = "org-example-1";
const CONVERSATION_ID = "conversation-example-1";
const KEY = "0f8fad5b-d9cb-469f-a165-70867728950e";
const EXEC_A = "orch-aaaaaaaa-0000-4000-8000-000000000001";
const EXEC_B = "orch-bbbbbbbb-0000-4000-8000-000000000002";
/** Held only by the request that created the turn (admission `created`). */
const START_TOKEN = "start-token-of-request-a";

function turnRow(overrides: Record<string, unknown> = {}) {
	return {
		id: "turn-1",
		userId: USER_ID,
		organizationId: ORG_ID,
		conversationId: CONVERSATION_ID,
		scopeConversationId: CONVERSATION_ID,
		clientRequestKey: KEY,
		executionId: EXEC_A,
		generation: 1,
		executionMode: "balanced",
		status: "START_PENDING",
		cancelSource: null,
		cancelRequestedAt: null,
		terminalAt: null,
		terminalReason: null,
		responseText: null,
		limitSignalSummary: null,
		startToken: null,
		createdAt: new Date(),
		updatedAt: new Date(),
		...overrides,
	};
}

async function readEvents(response: Response) {
	const text = await response.text();
	return text
		.split("\n")
		.filter((line) => line.startsWith("data: "))
		.map((line) => JSON.parse(line.slice(6)) as Record<string, unknown>);
}

function request(body: Record<string, unknown>, signal?: AbortSignal) {
	return { json: async () => body, signal } as never;
}

/** A workflow handle that is already COMPLETED with `result`. */
function completedHandle(
	workflowId: string,
	result: Record<string, unknown> = {
		status: "completed",
		response: "done",
		toolCalls: [],
		totalDurationMs: 1,
	},
) {
	return {
		workflowId,
		describe: vi.fn(async () => ({
			runId: "example-run",
			status: { name: "COMPLETED" },
			memo: { userId: USER_ID, organizationId: ORG_ID },
		})),
		query: vi.fn(async () => {
			throw new Error("workflow closed");
		}),
		result: vi.fn(async () => result),
		cancel: vi.fn(),
	};
}

async function post(body: Record<string, unknown>, signal?: AbortSignal) {
	const { POST } = await import(
		"../../app/api/agents/fabric-ai/orchestrator-temporal/stream/route"
	);
	return POST(request(body, signal));
}

function newTurnBody(overrides: Record<string, unknown> = {}) {
	return {
		message: "What is the launch date?",
		organizationId: ORG_ID,
		conversationId: CONVERSATION_ID,
		clientRequestKey: KEY,
		...overrides,
	};
}

describe("POST orchestrator-temporal/stream — turn admission", () => {
	const originalCacheHost = process.env.CACHE_HOST;
	const originalRedisUrl = process.env.REDIS_URL;

	beforeEach(() => {
		vi.clearAllMocks();
		m.replayRead.mockReset().mockResolvedValue([]);
		delete process.env.CACHE_HOST;
		delete process.env.REDIS_URL;
		m.getSession.mockResolvedValue({
			user: { id: USER_ID },
			session: { activeOrganizationId: ORG_ID },
		});
		m.getAIModelWithMetadata.mockResolvedValue({
			trackUsage: m.trackUsage,
		});
		m.hasOrganizationTie.mockResolvedValue(true);
		m.resolveChatMediaAccessBatch.mockImplementation(
			async ({ storageKeys }: { storageKeys: string[] }) =>
				new Map(storageKeys.map((storageKey) => [storageKey, "allow"])),
		);
		m.memberFindFirst.mockResolvedValue({ id: "member-1" });
		m.abandonConversationTurnStart.mockResolvedValue(true);
		m.finalizeOrphanedConversationTurn.mockResolvedValue({
			outcome: "finalized",
			status: "FAILED",
		});
		m.conversationFindFirst.mockResolvedValue({
			id: CONVERSATION_ID,
			organizationId: ORG_ID,
			parentConversationId: null,
			carriedOverSummary: null,
		});
		m.admitConversationTurn.mockImplementation(
			async (args: { executionId: string }) => ({
				outcome: "created",
				turn: turnRow({
					executionId: args.executionId,
					startToken: START_TOKEN,
				}),
			}),
		);
		m.markConversationTurnActive.mockResolvedValue(true);
		m.markConversationTurnStartFailed.mockResolvedValue(true);
		m.requestConversationTurnCancel.mockResolvedValue({
			outcome: "recorded",
			turn: turnRow({ status: "CANCEL_REQUESTED" }),
		});
		m.finalizeConversationTurn.mockResolvedValue({
			outcome: "finalized",
			status: "FAILED",
		});
		m.getConversationTurnForExecution.mockResolvedValue(null);
		m.getConversationTurnOwnerForExecution.mockResolvedValue(null);
		m.getConversationTurnByKey.mockResolvedValue(null);
		m.continuationSnapshot.mockReset();
		m.start.mockImplementation(
			async (_name: string, opts: { workflowId: string }) =>
				completedHandle(opts.workflowId),
		);
		m.getHandle.mockImplementation((id: string) => completedHandle(id));
		m.getTemporalClient.mockResolvedValue({
			workflow: { start: m.start, getHandle: m.getHandle },
		});
	});

	it("refuses another member's private attached image before admitting or starting the turn", async () => {
		const storageKey = `${ORG_ID}/chat-images/1794200000000-abc123xy.png`;
		m.resolveChatMediaAccessBatch.mockResolvedValueOnce(
			new Map([[storageKey, "deny"]]),
		);

		const response = await post(
			newTurnBody({
				attachedImageUrls: [storageKey],
			}),
		);

		expect(response.status).toBe(403);
		expect(m.resolveChatMediaAccessBatch).toHaveBeenCalledWith({
			storageKeys: [storageKey],
			userId: USER_ID,
			organizationId: ORG_ID,
		});
		expect(m.admitConversationTurn).not.toHaveBeenCalled();
		expect(m.start).not.toHaveBeenCalled();
	});

	it("refuses an attached image when the batch omits its decision", async () => {
		m.resolveChatMediaAccessBatch.mockResolvedValueOnce(new Map());

		const response = await post(
			newTurnBody({
				attachedImageUrls: [
					`${ORG_ID}/chat-images/1794200000000-abc123xy.png`,
				],
			}),
		);

		expect(response.status).toBe(403);
		expect(m.admitConversationTurn).not.toHaveBeenCalled();
	});

	it.each([
		["a non-array", "example-path"],
		["a non-string entry", [{}]],
		["an empty path", [""]],
	])("refuses attachedImageUrls containing %s", async (_case, value) => {
		const response = await post(newTurnBody({ attachedImageUrls: value }));

		expect(response.status).toBe(400);
		expect(m.resolveChatMediaAccessBatch).not.toHaveBeenCalled();
		expect(m.admitConversationTurn).not.toHaveBeenCalled();
	});

	it("admits more than five accessible attached images through one batched decision", async () => {
		const storageKeys = Array.from(
			{ length: 6 },
			(_, index) =>
				`${ORG_ID}/chat-images/179420000000${index}-image${index}.png`,
		);

		const response = await post(
			newTurnBody({ attachedImageUrls: storageKeys }),
		);

		expect(response.status).toBe(200);
		expect(m.resolveChatMediaAccessBatch).toHaveBeenCalledTimes(1);
		expect(m.resolveChatMediaAccessBatch).toHaveBeenCalledWith({
			storageKeys,
			userId: USER_ID,
			organizationId: ORG_ID,
		});
	});

	it.each(
		[undefined, "call_tool", "other"].flatMap((setting) =>
			["stream", "start"].map((route) => ({ setting, route })),
		),
	)(
		"stamps server tool loading setting $setting through $route",
		async ({ setting, route }) => {
			vi.stubEnv("ADVISOR_TOOL_LOADING", setting);
			try {
				if (route === "stream") {
					await readEvents(
						await post(
							newTurnBody({ toolLoadingMode: "call_tool" }),
						),
					);
				} else {
					const { POST } = await import(
						"../../app/api/agents/fabric-ai/orchestrator-temporal/route"
					);
					const response = await POST(
						request(newTurnBody({ toolLoadingMode: "call_tool" })),
					);
					expect(response.status).toBe(200);
				}
				expect(m.start.mock.calls[0]?.[1].args[0].toolLoadingMode).toBe(
					setting === "call_tool" ? "call_tool" : undefined,
				);
			} finally {
				vi.unstubAllEnvs();
			}
		},
	);

	it.each(["stream", "start", "weave"])(
		"ignores the obsolete result-read input through %s",
		async (route) => {
			// Older clients may still send this unknown field; admission ignores it.
			const body = newTurnBody({
				resultReads: "enabled",
				...(route === "weave" ? { executionMode: "weave" } : {}),
			});
			if (route === "start") {
				const { POST } = await import(
					"../../app/api/agents/fabric-ai/orchestrator-temporal/route"
				);
				expect((await POST(request(body))).status).toBe(200);
			} else {
				await readEvents(await post(body));
			}
			expect(m.start).toHaveBeenCalledTimes(1);
			expect(m.start.mock.calls[0]?.[1].args[0]).not.toHaveProperty(
				"resultReads",
			);
		},
	);

	it.each([true, false])(
		"captures approval rollout for both chat starters: %s",
		async (enabled) => {
			vi.stubEnv(
				"ORCHESTRATOR_APPROVAL_UPDATES_ENABLED",
				String(enabled),
			);
			try {
				for (const executionMode of ["balanced", "weave"]) {
					m.start.mockClear();
					await readEvents(
						await post(newTurnBody({ executionMode })),
					);
					const options = m.start.mock.calls.find(
						(call) => call[0] === "orchestratorExecutionWorkflow",
					)?.[1];
					expect(options).toBeDefined();
					for (const value of [options.args[0], options.memo]) {
						if (enabled) {
							expect(value.approvalProtocol).toBe(2);
						} else {
							expect(value).not.toHaveProperty(
								"approvalProtocol",
							);
						}
					}
				}
			} finally {
				vi.unstubAllEnvs();
			}
		},
	);
	it.each([undefined, "bounded", "other"])(
		"records server history retention setting %s for chat turns",
		async (setting) => {
			vi.stubEnv("ADVISOR_HISTORY_RETENTION", setting);
			try {
				await readEvents(
					await post(newTurnBody({ historyRetention: "bounded" })),
				);
				const started = m.start.mock.calls.find(
					(call) => call[0] === "orchestratorExecutionWorkflow",
				);
				expect(started?.[1].args[0].historyRetention).toBe(
					setting === "bounded" ? "bounded" : undefined,
				);
			} finally {
				vi.unstubAllEnvs();
			}
		},
	);
	it("leaves the legacy Weave starter off with the setting enabled", async () => {
		vi.stubEnv("ADVISOR_HISTORY_RETENTION", "bounded");
		try {
			await readEvents(
				await post(
					newTurnBody({
						executionMode: "weave",
						historyRetention: "bounded",
					}),
				),
			);
			expect(
				m.start.mock.calls[0]?.[1].args[0].historyRetention,
			).toBeUndefined();
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it.each(["balanced", "weave"])(
		"starts %s with two hours for deadline drain",
		async (executionMode) => {
			await readEvents(await post(newTurnBody({ executionMode })));
			expect(m.start).toHaveBeenCalledWith(
				"orchestratorExecutionWorkflow",
				expect.objectContaining({
					workflowExecutionTimeout: "2 hours",
				}),
			);
		},
	);

	const stopped = () =>
		turnRow({
			id: "stopped-example",
			generation: 1,
			status: "LIMITED",
			questionText: "Add links to the report",
			responseText:
				"## What I did\n- Read example report.\n## What's still needed\n- Save links.",
			budgetStop: {
				version: 1,
				kind: "round_limit",
				used: 30,
				limit: 30,
			},
		});
	const continuationBody = () =>
		newTurnBody({
			message: "Continue",
			continueFromTurnId: "stopped-example",
			summary: "CLIENT FORGED SUMMARY",
		});
	it.each([
		{ version: 1, kind: "time_limit", used: 2700, limit: 2700 },
		{ version: 1, kind: "round_limit", used: 30, limit: 30 },
		{
			version: 1,
			kind: "token_budget",
			used: 992001,
			limit: 992000,
			maxTokens: 1000000,
			reservedTokens: 8000,
		},
		{
			kind: "token_allowance",
			allowance: 500000,
			measured: 490000,
			outstanding: 0,
			enforcement: "ENFORCED",
			stopReason: "allowance_exhausted",
		},
	])(
		"continues from the owner's latest stopped server turn with a new allowance: %j",
		async (budgetStop) => {
			const source = { ...stopped(), budgetStop };
			m.admitConversationTurn.mockImplementation(
				async (args: { executionId: string }) => ({
					outcome: "created",
					turn: turnRow({
						executionId: args.executionId,
						startToken: START_TOKEN,
						generation: 2,
					}),
				}),
			);
			m.continuationSnapshot
				.mockResolvedValueOnce({ source, latest: source })
				.mockResolvedValue({
					source,
					latest: turnRow({ generation: 2 }),
				});
			const response = await post(continuationBody());
			await response.text();
			expect(response.status).toBe(200);
			const started = m.start.mock.calls.find(
				(c) => c[0] === "orchestratorExecutionWorkflow",
			);
			expect(started).toBeDefined();
			const history = JSON.stringify(started?.[1].args[0].history);
			expect(history).toContain(source.questionText);
			expect(history).toContain(
				source.responseText.replace(/\n/g, "\\n"),
			);
			expect(history).not.toContain("CLIENT FORGED SUMMARY");
			expect(history).toContain("What's still needed");
			expect(m.continuationSnapshot).toHaveBeenCalledTimes(2);
			expect(
				m.admitConversationTurn.mock.calls[0][0].budget.tokenAllowance,
			).toBe(1_000_000);
		},
	);
	it("preserves the original request, parent context and both summaries across two Continues", async () => {
		const original = "Add direct links to the example cards";
		const first =
			"## Summary\nFirst saved progress: the example cards were located.";
		const second =
			"## Summary\nSecond saved progress: two links were saved.";
		const parent =
			"Example parent context: preserve existing card identifiers.";
		let generation = 0;
		m.conversationFindFirst.mockResolvedValue({
			id: CONVERSATION_ID,
			organizationId: ORG_ID,
			carriedOverSummary: parent,
		});
		m.admitConversationTurn.mockImplementation(
			async (args: { executionId: string; clientRequestKey: string }) => {
				generation++;
				return {
					outcome: "created",
					turn: turnRow({
						id: `example-chain-${generation}`,
						executionId: args.executionId,
						clientRequestKey: args.clientRequestKey,
						generation,
						startToken: START_TOKEN,
					}),
				};
			},
		);
		m.start.mockImplementation(
			async (_name: string, opts: { workflowId: string }) =>
				completedHandle(opts.workflowId, {
					status: "completed",
					response:
						generation === 1
							? first
							: generation === 2
								? second
								: "Finished",
					toolCalls: [],
				}),
		);
		m.continuationSnapshot.mockImplementation(
			async (args: { turnId: string }) => {
				const sourceGeneration =
					args.turnId === "example-chain-1" ? 1 : 2;
				const source = turnRow({
					id: args.turnId,
					generation: sourceGeneration,
					status: "LIMITED",
					questionText:
						sourceGeneration === 1 ? original : "Continue",
					responseText: sourceGeneration === 1 ? first : second,
					budgetStop: {
						version: 1,
						kind: "round_limit",
						used: 30,
						limit: 30,
					},
				});
				return {
					source,
					latest:
						generation === sourceGeneration
							? source
							: turnRow({
									id: `example-chain-${generation}`,
									generation,
								}),
				};
			},
		);
		await readEvents(
			await post(
				newTurnBody({
					message: original,
					clientRequestKey: "example-chain-request-1",
				}),
			),
		);
		await readEvents(
			await post(
				newTurnBody({
					message: "Continue",
					clientRequestKey: "example-chain-request-2",
					continueFromTurnId: "example-chain-1",
					history: [
						{ role: "user", content: original },
						{ role: "assistant", content: first },
					],
				}),
			),
		);
		await readEvents(
			await post(
				newTurnBody({
					message: "Continue",
					clientRequestKey: "example-chain-request-3",
					continueFromTurnId: "example-chain-2",
					summary: "CLIENT FORGED SUMMARY",
					history: [
						{ role: "user", content: original },
						{ role: "assistant", content: first },
						{ role: "user", content: "Continue" },
						{ role: "assistant", content: second },
					],
				}),
			),
		);
		const starts = m.start.mock.calls.filter(
			(c) => c[0] === "orchestratorExecutionWorkflow",
		);
		expect(starts).toHaveLength(3);
		const modelHistory = starts[2][1].args[0].history as Array<{
			role: string;
			content: string;
		}>;
		expect(modelHistory.some((h) => h.content === original)).toBe(true);
		expect(
			modelHistory.some(
				(h) => h.role === "assistant" && h.content === first,
			),
		).toBe(true);
		expect(
			modelHistory.some(
				(h) => h.role === "assistant" && h.content === second,
			),
		).toBe(true);
		expect(modelHistory[0].content).toContain(parent);
		expect(modelHistory.at(-1)?.content).toContain(second);
		expect(modelHistory.at(-1)?.content).not.toContain(
			"CLIENT FORGED SUMMARY",
		);
		expect(modelHistory.at(-1)?.content).not.toContain("Original request:");
	});

	it("rejects continueFromTurnId on the non-stream starter", async () => {
		const { POST } = await import(
			"../../app/api/agents/fabric-ai/orchestrator-temporal/route"
		);
		const response = await POST(request(continuationBody()));
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			code: "INVALID_BUDGET_CONTINUATION",
		});
		expect(m.start).not.toHaveBeenCalled();
	});
	it("reattaches a retry of the continuation key without a second start", async () => {
		const source = stopped();
		const latest = turnRow({
			generation: 2,
			status: "COMPLETED",
			responseText: "Finished",
		});
		m.continuationSnapshot.mockResolvedValue({ source, latest });
		m.admitConversationTurn.mockResolvedValue({
			outcome: "existing",
			turn: latest,
		});
		m.getConversationTurnForExecution.mockResolvedValue(latest);
		const response = await post(continuationBody());
		await response.text();
		expect(response.status).toBe(200);
		expect(m.start).not.toHaveBeenCalled();
	});

	it.each([
		["another user", { userId: "example-other-user" }, false],
		[
			"another organization",
			{ organizationId: "example-other-org" },
			false,
		],
		[
			"another conversation",
			{ conversationId: "example-other-conversation" },
			false,
		],
		["non-latest turn", {}, true],
		["no stop", { budgetStop: null }, false],
		["still running", { status: "ACTIVE" }, false],
		[
			"unknown stop kind",
			{ budgetStop: { version: 1, kind: "future" } },
			false,
		],
	])(
		"rejects %s before admitting or starting",
		async (_name, change, newer) => {
			const source = { ...stopped(), ...change };
			m.continuationSnapshot.mockResolvedValue({
				source,
				latest: newer
					? turnRow({ id: "newer", generation: 3 })
					: source,
			});
			const response = await post(continuationBody());
			expect(response.status).toBeGreaterThanOrEqual(400);
			expect(response.status).toBeLessThan(500);
			expect(await response.json()).toMatchObject({
				code: "INVALID_BUDGET_CONTINUATION",
			});
			expect(m.admitConversationTurn).not.toHaveBeenCalled();
			expect(m.start).not.toHaveBeenCalled();
		},
	);
	it("rechecks the source immediately before workflow start", async () => {
		const source = stopped();
		m.continuationSnapshot
			.mockResolvedValueOnce({ source, latest: source })
			.mockResolvedValue({
				source,
				latest: turnRow({ id: "newer", generation: 9 }),
			});
		const response = await post(continuationBody());
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			code: "INVALID_BUDGET_CONTINUATION",
		});
		expect(m.start).not.toHaveBeenCalled();
	});

	afterEach(() => {
		if (originalCacheHost === undefined) {
			delete process.env.CACHE_HOST;
		} else {
			process.env.CACHE_HOST = originalCacheHost;
		}
		if (originalRedisUrl === undefined) {
			delete process.env.REDIS_URL;
		} else {
			process.env.REDIS_URL = originalRedisUrl;
		}
	});

	it.each([
		[{}, true],
		[{ enabledFabricToolIds: [] }, false],
		[{ advisorOrigin: false }, false],
		[{ projectId: "other" }, false],
		[{ workspaceIds: ["forbidden"] }, false],
		[{ instanceId: "custom" }, false],
		[
			{
				inlineAttachmentContexts: [
					{ name: "source", content: "notes" },
				],
			},
			false,
		],
	])(
		"reserves discovery only for private, unscoped Stella turns %o",
		async (overrides, expected) => {
			m.conversationFindFirst.mockResolvedValue({
				id: CONVERSATION_ID,
				visibility: "PRIVATE",
				status: "ACTIVE",
			});
			const response = await post(
				newTurnBody({
					surface: "loom-orchestrator",
					advisorOrigin: true,
					enabledFabricToolIds: ["search_fabric_context"],
					allowContextDiscovery: true,
					...overrides,
				}),
			);
			expect(response.status).toBe(200);
			await readEvents(response);
			expect(
				m.start.mock.calls[0]?.[1]?.args[0].allowContextDiscovery ===
					true,
			).toBe(expected);
		},
	);
	it("does not authorize discovery for a shared chat even if requested", async () => {
		m.conversationFindFirst.mockResolvedValue({
			id: CONVERSATION_ID,
			visibility: "ORGANIZATION",
			status: "ACTIVE",
		});
		const response = await post(
			newTurnBody({
				surface: "loom-orchestrator",
				advisorOrigin: true,
				enabledFabricToolIds: ["search_fabric_context"],
				allowContextDiscovery: true,
			}),
		);
		expect(response.status).toBe(200);
		await readEvents(response);
		expect(m.start.mock.calls[0][1].args[0]).not.toHaveProperty(
			"allowContextDiscovery",
		);
	});
	it("admits the turn and starts the workflow with its executionId and turnId", async () => {
		const response = await post(newTurnBody());
		expect(response.status).toBe(200);
		await readEvents(response);

		expect(m.admitConversationTurn).toHaveBeenCalledWith(
			expect.objectContaining({
				userId: USER_ID,
				organizationId: ORG_ID,
				conversationId: CONVERSATION_ID,
				clientRequestKey: KEY,
			}),
		);
		expect(m.start).toHaveBeenCalledTimes(1);
		const [, options] = m.start.mock.calls[0] as [
			string,
			{
				workflowId: string;
				args: [Record<string, unknown>];
				memo: Record<string, unknown>;
			},
		];
		const admitted = m.admitConversationTurn.mock.calls[0]?.[0] as {
			executionId: string;
		};
		expect(options.workflowId).toBe(admitted.executionId);
		expect(options.args[0]).toMatchObject({
			executionId: admitted.executionId,
			turnId: "turn-1",
			turnContractVersion: 1,
			organizationId: ORG_ID,
		});
		expect(options.memo).toMatchObject({
			userId: USER_ID,
			organizationId: ORG_ID,
		});
		expect(m.markConversationTurnActive).toHaveBeenCalledWith({
			turnId: "turn-1",
			executionId: admitted.executionId,
		});
	});

	it("refuses with 403 when neither the body nor the session names an organization", async () => {
		m.getSession.mockResolvedValue({
			user: { id: USER_ID },
			session: { activeOrganizationId: null },
		});
		const response = await post(newTurnBody({ organizationId: undefined }));
		expect(response.status).toBe(403);
		expect(m.admitConversationTurn).not.toHaveBeenCalled();
		expect(m.start).not.toHaveBeenCalled();
	});

	it("refuses with 403 an organization the caller is not a member of", async () => {
		m.memberFindFirst.mockResolvedValue(null);
		const response = await post(
			newTurnBody({ organizationId: "org-not-mine" }),
		);
		expect(response.status).toBe(403);
		expect(m.memberFindFirst).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { userId: USER_ID, organizationId: "org-not-mine" },
			}),
		);
		expect(m.admitConversationTurn).not.toHaveBeenCalled();
		expect(m.start).not.toHaveBeenCalled();
	});

	it("refuses with 403 an explicitly named conversation the caller cannot access, instead of discarding it", async () => {
		m.conversationFindFirst.mockResolvedValue(null);
		const response = await post(newTurnBody());
		expect(response.status).toBe(403);
		expect(m.admitConversationTurn).not.toHaveBeenCalled();
		expect(m.start).not.toHaveBeenCalled();
	});

	it("answers 409 with the live turn's executionId when the conversation already has a running turn", async () => {
		m.admitConversationTurn.mockResolvedValue({
			outcome: "conflict",
			turn: turnRow({
				status: "ACTIVE",
				executionId: EXEC_B,
				clientRequestKey: "other-key",
			}),
		});
		m.getHandle.mockImplementation((id: string) => ({
			...completedHandle(id),
			describe: vi.fn(async () => ({
				status: { name: "RUNNING" },
				memo: { userId: USER_ID, organizationId: ORG_ID },
			})),
		}));

		const response = await post(newTurnBody());
		expect(response.status).toBe(409);
		const body = await response.json();
		expect(body).toMatchObject({
			code: "TURN_IN_PROGRESS",
			executionId: EXEC_B,
		});
		expect(m.start).not.toHaveBeenCalled();
		expect(m.finalizeConversationTurn).not.toHaveBeenCalled();
	});

	it.each(["research", "direct"])(
		"refuses an existing %s run key before following it as Orchestrator",
		async (executionMode) => {
			m.admitConversationTurn.mockResolvedValue({
				outcome: "existing",
				turn: turnRow({ executionMode, status: "COMPLETED" }),
			});
			const response = await post(newTurnBody());
			expect(response.status).toBe(422);
			await expect(response.json()).resolves.toMatchObject({
				code: "RUN_ID_REUSED",
			});
			expect(m.start).not.toHaveBeenCalled();
			expect(m.getHandle).not.toHaveBeenCalled();
		},
	);

	it("refuses a research conflict without settling it as an Orchestrator turn", async () => {
		m.admitConversationTurn.mockResolvedValueOnce({
			outcome: "conflict",
			turn: turnRow({ executionMode: "research", status: "ACTIVE" }),
		});
		const response = await post(newTurnBody());
		expect(response.status).toBe(409);
		await expect(response.json()).resolves.toMatchObject({
			code: "TURN_IN_PROGRESS",
		});
		expect(m.getHandle).not.toHaveBeenCalled();
		expect(m.finalizeConversationTurn).not.toHaveBeenCalled();
		expect(m.start).not.toHaveBeenCalled();
	});

	it("reconciles a conflicting turn whose workflow is gone, then admits the new turn", async () => {
		m.admitConversationTurn
			.mockResolvedValueOnce({
				outcome: "conflict",
				turn: turnRow({
					id: "turn-orphan",
					status: "ACTIVE",
					executionId: EXEC_B,
					clientRequestKey: "other-key",
				}),
			})
			.mockImplementation(async (args: { executionId: string }) => ({
				outcome: "created",
				turn: turnRow({
					executionId: args.executionId,
					startToken: START_TOKEN,
				}),
			}));
		const notFound = Object.assign(new Error("workflow not found"), {
			name: "WorkflowNotFoundError",
		});
		m.getHandle.mockImplementation((id: string) =>
			id === EXEC_B
				? {
						...completedHandle(id),
						describe: vi.fn(async () => {
							throw notFound;
						}),
					}
				: completedHandle(id),
		);

		const response = await post(newTurnBody());
		expect(response.status).toBe(200);
		await readEvents(response);
		// A compare-and-set on the state admission observed.
		expect(m.finalizeOrphanedConversationTurn).toHaveBeenCalledWith(
			expect.objectContaining({
				turnId: "turn-orphan",
				executionId: EXEC_B,
				userId: USER_ID,
				organizationId: ORG_ID,
				observedStatus: "ACTIVE",
			}),
		);
		expect(m.admitConversationTurn).toHaveBeenCalledTimes(2);
		expect(m.start).toHaveBeenCalledTimes(1);
	});

	it("fails closed with a retryable 503 when Temporal cannot be reached to reconcile a conflicting turn", async () => {
		m.admitConversationTurn.mockResolvedValue({
			outcome: "conflict",
			turn: turnRow({ status: "ACTIVE", executionId: EXEC_B }),
		});
		m.getHandle.mockImplementation((id: string) => ({
			...completedHandle(id),
			describe: vi.fn(async () => {
				throw Object.assign(
					new Error("14 UNAVAILABLE: connect failed"),
					{
						code: 14,
					},
				);
			}),
		}));

		const response = await post(newTurnBody());
		expect(response.status).toBe(503);
		expect(m.start).not.toHaveBeenCalled();
		expect(m.finalizeConversationTurn).not.toHaveBeenCalled();
	});

	it("attaches an idempotent retry to the turn it already started instead of starting a second workflow", async () => {
		m.admitConversationTurn.mockResolvedValue({
			outcome: "existing",
			turn: turnRow({ status: "ACTIVE", executionId: EXEC_A }),
		});

		const response = await post(newTurnBody());
		expect(response.status).toBe(200);
		const events = await readEvents(response);

		expect(m.start).not.toHaveBeenCalled();
		expect(m.getHandle).toHaveBeenCalledWith(EXEC_A);
		expect(events.find((e) => e.type === "started")).toMatchObject({
			executionId: EXEC_A,
			resumed: true,
		});
		// A retry is not a new turn: it is not billed again.
		expect(m.trackUsage).not.toHaveBeenCalled();
	});

	it("a retry of a turn another request is still starting waits and attaches; it never starts the workflow itself", async () => {
		// The first request's start response was lost (or it is still
		// starting); the retry is not the turn's start owner.
		m.admitConversationTurn.mockResolvedValue({
			outcome: "existing",
			turn: turnRow({ status: "START_PENDING", executionId: EXEC_A }),
		});
		m.getConversationTurnForExecution.mockResolvedValue(
			turnRow({ status: "START_PENDING", executionId: EXEC_A }),
		);

		const response = await post(newTurnBody());
		const events = await readEvents(response);

		expect(m.start).not.toHaveBeenCalled();
		expect(m.getHandle).toHaveBeenCalledWith(EXEC_A);
		expect(events.map((e) => e.type)).toContain("completed");
		expect(events.map((e) => e.type)).not.toContain("error");
		expect(m.abandonConversationTurnStart).not.toHaveBeenCalled();
	});

	it("refuses a key Stop already cancelled before start, and starts nothing", async () => {
		m.admitConversationTurn.mockResolvedValue({
			outcome: "existing",
			turn: turnRow({
				status: "CANCELLED",
				executionId: null,
				generation: null,
				cancelSource: "CANCELLED_BEFORE_START",
			}),
		});
		const response = await post(newTurnBody());
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({ code: "TURN_CANCELLED" });
		expect(m.start).not.toHaveBeenCalled();
	});

	it("records a cancel and starts no workflow when the client disconnects during pre-stream work", async () => {
		const controller = new AbortController();
		m.getAIModelWithMetadata.mockImplementation(async () => {
			controller.abort();
			return { trackUsage: m.trackUsage };
		});

		await post(newTurnBody(), controller.signal);

		// The start owner (it holds the token) cancels its own turn.
		expect(m.abandonConversationTurnStart).toHaveBeenCalledWith(
			expect.objectContaining({
				turnId: "turn-1",
				startToken: START_TOKEN,
				cancelled: true,
			}),
		);
		expect(m.start).not.toHaveBeenCalled();
	});

	it("ends the admitted turn FAILED when the request is refused before the start, so it does not hold the conversation", async () => {
		m.getAIModelWithMetadata.mockRejectedValue(
			new Error("No AI provider configured"),
		);
		const response = await post(newTurnBody());
		expect(response.status).toBe(400);
		expect(m.start).not.toHaveBeenCalled();
		expect(m.abandonConversationTurnStart).toHaveBeenCalledWith(
			expect.objectContaining({
				turnId: "turn-1",
				startToken: START_TOKEN,
				cancelled: false,
			}),
		);
	});

	it("reports a cancelled run as `completed` with status 'cancelled' and forwards its limit signals", async () => {
		const limitSignals = [
			{
				kind: "provider_rate_limit",
				provider: "example",
				message: "slow down",
			},
		];
		m.start.mockImplementation(
			async (_name: string, opts: { workflowId: string }) =>
				completedHandle(opts.workflowId, {
					status: "cancelled",
					response: "partial answer",
					toolCalls: [],
					totalDurationMs: 1,
					limitSignals,
					handoffRecommended: { reason: "x", summary: "y" },
				}),
		);

		const events = await readEvents(await post(newTurnBody()));
		const completed = events.find((e) => e.type === "completed");
		expect(completed).toMatchObject({
			status: "cancelled",
			response: "partial answer",
			limitSignals,
		});
		// A cancelled turn offers no "continue in new chat".
		expect(completed?.handoffRecommended).toBeUndefined();
		expect(events.map((e) => e.type)).not.toContain("error");
	});

	it("rejects malformed replay cursors before opening a stream", async () => {
		const response = await post({
			executionId: EXEC_A,
			eventReplay: true,
			afterEvent: {
				turnId: "example-turn",
				runId: "example-run",
				sequence: "-1",
			},
		});
		expect(response.status).toBe(400);
		expect(m.replayRead).not.toHaveBeenCalled();
	});
	it.each([false, true])(
		"drains the terminal tail and retries transient journal reads (transient=%s)",
		async (transient) => {
			let terminal = false;
			let readCount = 0;
			const handle = {
				workflowId: EXEC_A,
				describe: vi.fn(async () => ({
					runId: "example-run",
					status: { name: terminal ? "COMPLETED" : "RUNNING" },
					memo: { userId: USER_ID, organizationId: ORG_ID },
				})),
				query: vi.fn(async (name: string) =>
					name === "chatReplayStatus"
						? { version: 1, unavailable: false }
						: {},
				),
				result: vi.fn(async () => ({
					status: "completed",
					response: "Final",
					toolCalls: [],
					totalDurationMs: 1,
				})),
			};
			m.getHandle.mockReturnValue(handle);
			m.getConversationTurnForExecution.mockResolvedValue(
				turnRow({ executionId: EXEC_A, status: "ACTIVE" }),
			);
			m.replayRead.mockImplementation(async () => {
				readCount++;
				if (transient && readCount === 1) {
					terminal = true;
					throw new Error("Connection reset");
				}
				if (readCount === (transient ? 2 : 1)) {
					terminal = true;
					return [];
				}
				if (readCount === (transient ? 3 : 2)) {
					return [
						{
							event: "execution.text_delta",
							data: { text: "Tail" },
							cursor: {
								turnId: turnRow().id,
								runId: "example-run",
								sequence: "1",
							},
						},
					];
				}
				return [];
			});
			const events = await readEvents(
				await post({
					executionId: EXEC_A,
					organizationId: ORG_ID,
					eventReplay: true,
				}),
			);
			const tail = events.findIndex(
				(event) =>
					event.type === "text_delta" && event.content === "Tail",
			);
			const completed = events.findIndex(
				(event) => event.type === "completed",
			);
			if (transient) {
				expect(tail).toBe(-1);
				expect(
					events.some((event) => event.type === "replay_unavailable"),
				).toBe(true);
			} else {
				expect(tail).toBeGreaterThan(-1);
			}
			expect(completed).toBeGreaterThan(tail);
			expect(events.some((event) => event.type === "error")).toBe(false);
		},
	);
	it("uses cursor-bearing Redis events to wake replay while workflow polling is blocked, and retains limit metrics", async () => {
		process.env.REDIS_URL = "redis://127.0.0.1:6379";
		let terminal = false;
		let pollingBlocked = false;
		let wokeWhileBlocked = false;
		let releasePoll: () => void = () => {};
		const eventCursor = {
			turnId: turnRow().id,
			runId: "example-run",
			sequence: "1",
		};
		const handle = {
			workflowId: EXEC_A,
			describe: async () => ({
				runId: "example-run",
				status: { name: terminal ? "COMPLETED" : "RUNNING" },
				memo: { userId: USER_ID, organizationId: ORG_ID },
			}),
			query: async (name: string) => {
				if (name === "chatReplayStatus") {
					return { version: 1, unavailable: false };
				}
				if (name === "progress" && !terminal) {
					pollingBlocked = true;
					const wait = new Promise<void>((resolve) => {
						releasePoll = resolve;
					});
					m.redisMessage?.(
						"example",
						JSON.stringify({
							event: "execution.limit_signal",
							data: { kind: "token_budget", provider: "example" },
							eventCursor,
						}),
					);
					await wait;
					pollingBlocked = false;
				}
				return {};
			},
			result: async () => ({
				status: "completed",
				response: "Final",
				toolCalls: [],
				totalDurationMs: 1,
			}),
		};
		m.getHandle.mockReturnValue(handle);
		m.getConversationTurnForExecution.mockResolvedValue(
			turnRow({ executionId: EXEC_A, status: "ACTIVE" }),
		);
		m.replayRead.mockImplementation(async () => {
			if (pollingBlocked) {
				wokeWhileBlocked = true;
				terminal = true;
				releasePoll();
				return [
					{
						event: "execution.text_delta",
						data: { text: "Tail" },
						cursor: eventCursor,
					},
				];
			}
			return [];
		});
		const events = await readEvents(
			await post({
				executionId: EXEC_A,
				organizationId: ORG_ID,
				eventReplay: true,
			}),
		);
		expect(wokeWhileBlocked).toBe(true);
		expect(
			events.filter((event) => event.type === "text_delta"),
		).toHaveLength(1);
		expect(m.limitMetric).toHaveBeenCalledExactlyOnceWith(
			"token_budget",
			"example",
		);
	});
	it("does not use terminal-result fallback after access is revoked during replay", async () => {
		let now = Date.now();
		const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
		try {
			m.getHandle.mockReturnValue({
				workflowId: EXEC_A,
				describe: async () => ({
					runId: "example-run",
					status: { name: "COMPLETED" },
					memo: { userId: USER_ID, organizationId: ORG_ID },
				}),
				query: async () => ({ version: 1, unavailable: false }),
				result: async () => ({
					status: "completed",
					response: "Must not leak",
					toolCalls: [],
				}),
			});
			m.getConversationTurnForExecution.mockResolvedValue(
				turnRow({ executionId: EXEC_A, status: "ACTIVE" }),
			);
			m.replayRead.mockImplementation(async () => {
				now += 6000;
				m.memberFindFirst.mockResolvedValue(null);
				return [
					{
						event: "execution.text_delta",
						data: { text: "Must not leak" },
						cursor: {
							turnId: turnRow().id,
							runId: "example-run",
							sequence: "1",
						},
					},
				];
			});
			const events = await readEvents(
				await post({
					executionId: EXEC_A,
					organizationId: ORG_ID,
					eventReplay: true,
				}),
			);
			expect(
				events.some(
					(event) =>
						event.type === "completed" ||
						event.type === "text_delta",
				),
			).toBe(false);
			expect(events.some((event) => event.type === "error")).toBe(true);
		} finally {
			clock.mockRestore();
		}
	});
	it("returns an authorized final result when the journal has a gap", async () => {
		const { ChatEventReplayError } = await import("@repo/database");
		m.getHandle.mockReturnValue(completedHandle(EXEC_A));
		m.getConversationTurnForExecution.mockResolvedValue(
			turnRow({ executionId: EXEC_A, status: "ACTIVE" }),
		);
		m.replayRead.mockRejectedValue(
			new ChatEventReplayError("Replay incomplete"),
		);
		const events = await readEvents(
			await post({
				executionId: EXEC_A,
				organizationId: ORG_ID,
				eventReplay: true,
			}),
		);
		expect(
			events.find((event) => event.type === "completed")?.response,
		).toBe("done");
		expect(events.some((event) => event.type === "error")).toBe(false);
	});
	it("continues live on a replay-unavailable notification", async () => {
		let terminal = false;
		process.env.REDIS_URL = "redis://127.0.0.1:6379";
		m.getConversationTurnForExecution.mockResolvedValue(
			turnRow({ executionId: EXEC_A, status: "ACTIVE" }),
		);
		m.getHandle.mockReturnValue({
			workflowId: EXEC_A,
			describe: async () => ({
				runId: "example-run",
				status: { name: terminal ? "COMPLETED" : "RUNNING" },
				memo: { userId: USER_ID, organizationId: ORG_ID },
			}),
			result: async () => ({ status: "completed", response: "Final" }),
			query: async () => {
				terminal = true;
				m.redisMessage?.(
					"example",
					JSON.stringify({
						event: "execution.text_delta",
						data: { text: "Unsafe tail" },
						replayUnavailable: true,
					}),
				);
				return {};
			},
		});
		const events = await readEvents(
			await post({
				executionId: EXEC_A,
				organizationId: ORG_ID,
				eventReplay: true,
			}),
		);
		expect(events.some((event) => event.type === "error")).toBe(false);
		expect(
			events.some(
				(event) =>
					event.type === "text_delta" || event.type === "completed",
			),
		).toBe(true);
	});
	it("degrades replay when the authorized physical run changes", async () => {
		let now = Date.now();
		let runId = "example-run";
		let terminal = false;
		const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
		try {
			m.getHandle.mockReturnValue({
				workflowId: EXEC_A,
				describe: async () => ({
					runId,
					status: { name: terminal ? "COMPLETED" : "RUNNING" },
					memo: { userId: USER_ID, organizationId: ORG_ID },
				}),
				result: async () => ({
					status: "completed",
					response: "Final",
				}),
				query: async () => ({}),
			});
			m.getConversationTurnForExecution.mockResolvedValue(
				turnRow({ executionId: EXEC_A, status: "ACTIVE" }),
			);
			m.replayRead.mockImplementation(async () => {
				now += 6000;
				runId = "example-other-run";
				terminal = true;
				return [];
			});
			const events = await readEvents(
				await post({
					executionId: EXEC_A,
					organizationId: ORG_ID,
					eventReplay: true,
				}),
			);
			expect(m.replayRead.mock.calls[0][0].scope.runId).toBe(
				"example-run",
			);
			expect(events.some((event) => event.type === "error")).toBe(false);
			expect(
				events.some((event) => event.type === "replay_unavailable"),
			).toBe(true);
		} finally {
			clock.mockRestore();
		}
	});
	it.each([false, true])(
		"returns the stored result when reattaching to a turn that already ended (replay=%s)",
		async (eventReplay) => {
			m.getConversationTurnForExecution.mockResolvedValue(
				turnRow({
					status: "CANCELLED",
					executionId: EXEC_A,
					responseText: "partial answer",
					terminalAt: new Date(),
				}),
			);

			const events = await readEvents(
				await post({
					executionId: EXEC_A,
					organizationId: ORG_ID,
					eventReplay,
					afterEvent: eventReplay
						? {
								turnId: "example-turn",
								runId: "example-run",
								sequence: "1",
							}
						: undefined,
				}),
			);

			expect(m.getHandle).not.toHaveBeenCalled();
			expect(events.find((e) => e.type === "completed")).toMatchObject({
				status: "cancelled",
				response: "partial answer",
			});
		},
	);

	it.each([
		{ version: 1, kind: "time_limit", used: 2700, limit: 2700 },
		{ version: 1, kind: "round_limit", used: 30, limit: 30 },
		{
			version: 1,
			kind: "token_budget",
			used: 992001,
			limit: 992000,
			maxTokens: 1000000,
			reservedTokens: 8000,
		},
	] as const)(
		"keeps the older browser handoff on stored-turn reconnect for %j",
		async (budgetStop) => {
			m.getConversationTurnForExecution.mockResolvedValue(
				turnRow({
					status: "LIMITED",
					budgetStop,
					responseText: "Server-owned progress",
					terminalAt: new Date(),
				}),
			);
			const events = await readEvents(
				await post({
					executionId: EXEC_A,
					organizationId: ORG_ID,
					conversationId: CONVERSATION_ID,
				}),
			);
			expect(events.find((e) => e.type === "completed")).toMatchObject({
				budgetStop,
				handoffRecommended: {
					reason: expect.stringMatching(
						budgetStop.kind === "time_limit"
							? /^Time limit reached:/
							: budgetStop.kind === "round_limit"
								? /^Iteration limit reached:/
								: /^Token budget exceeded:/,
					),
					summary: "Server-owned progress",
				},
			});
			expect(m.start).not.toHaveBeenCalled();
		},
	);

	it("admits a new turn with the token allowance of its validated mode, and hands the workflow the turn's generation", async () => {
		await readEvents(await post(newTurnBody()));

		expect(m.admitConversationTurn).toHaveBeenCalledWith(
			expect.objectContaining({
				budget: {
					contractVersion: 1,
					// New balanced admissions: 1,000,000 tokens with an 8,000-token reserve.
					tokenAllowance: 1_000_000,
					finalizationReserveTokens: 8_000,
				},
			}),
		);
		const [, options] = m.start.mock.calls[0] as [
			string,
			{ args: [Record<string, unknown>] },
		];
		expect(options.args[0]).toMatchObject({ turnGeneration: 1 });
	});

	it("passes a pre-change turn's frozen allowance to a newly started workflow", async () => {
		m.admitConversationTurn.mockImplementation(
			async (args: { executionId: string }) => ({
				outcome: "created",
				turn: turnRow({
					executionId: args.executionId,
					startToken: START_TOKEN,
					tokenAllowance: 500000,
				}),
			}),
		);
		await readEvents(await post(newTurnBody()));
		const started = m.start.mock.calls.find(
			(c) => c[0] === "orchestratorExecutionWorkflow",
		);
		expect(started?.[1].args[0]).toMatchObject({
			turnTokenAllowance: 500000,
		});
	});

	it("forwards the structured token-allowance stop on the live completed event", async () => {
		const budgetStop = {
			kind: "token_allowance",
			allowance: 500_000,
			measured: 470_000,
			outstanding: 25_000,
			enforcement: "ENFORCED",
			stopReason: "allowance_exhausted",
		};
		m.start.mockImplementation(
			async (_name: string, opts: { workflowId: string }) =>
				completedHandle(opts.workflowId, {
					status: "completed",
					response: "What I found so far.",
					toolCalls: [],
					totalDurationMs: 1,
					budgetStop,
				}),
		);

		const events = await readEvents(await post(newTurnBody()));
		const completed = events.find((e) => e.type === "completed");
		expect(completed).toMatchObject({ status: "completed", budgetStop });
		expect(completed?.handoffRecommended).toBeUndefined();
	});

	it("restores the structured token-allowance stop when reattaching to a LIMITED turn", async () => {
		const budgetStop = {
			kind: "token_allowance",
			allowance: 500_000,
			measured: 470_000,
			outstanding: 25_000,
			enforcement: "MEASURED_ONLY",
			stopReason: "finalization_unavailable",
		};
		m.getConversationTurnForExecution.mockResolvedValue(
			turnRow({
				status: "LIMITED",
				executionId: EXEC_A,
				responseText: "What I found so far.",
				terminalAt: new Date(),
				// The ledger's own columns are BigInt; none reach the stream.
				measuredTokens: BigInt(470_000),
				outstandingTokens: BigInt(25_000),
				budgetStop,
			}),
		);

		const events = await readEvents(
			await post({ executionId: EXEC_A, organizationId: ORG_ID }),
		);

		expect(events.find((e) => e.type === "completed")).toMatchObject({
			status: "completed",
			response: "What I found so far.",
			budgetStop,
		});
	});

	it("reconstructs on reconnect exactly the stop the live completed event carried", async () => {
		// The payload as the turn row returns it (jsonb orders keys its own
		// way); the workflow returns this same stored value as its output.
		const stored = {
			kind: "token_allowance",
			measured: 476_000,
			allowance: 500_000,
			enforcement: "ENFORCED",
			stopReason: "allowance_exhausted",
			outstanding: 3_000,
		};
		m.start.mockImplementation(
			async (_name: string, opts: { workflowId: string }) =>
				completedHandle(opts.workflowId, {
					status: "completed",
					response: "What I found so far.",
					toolCalls: [],
					totalDurationMs: 1,
					budgetStop: stored,
				}),
		);
		const live = (await readEvents(await post(newTurnBody()))).find(
			(e) => e.type === "completed",
		);

		m.getConversationTurnForExecution.mockResolvedValue(
			turnRow({
				status: "LIMITED",
				executionId: EXEC_A,
				responseText: "What I found so far.",
				terminalAt: new Date(),
				measuredTokens: BigInt(476_000),
				outstandingTokens: BigInt(3_000),
				budgetStop: stored,
			}),
		);
		const reconnect = (
			await readEvents(
				await post({ executionId: EXEC_A, organizationId: ORG_ID }),
			)
		).find((e) => e.type === "completed");

		expect(live?.budgetStop).toEqual(stored);
		expect(reconnect?.budgetStop).toEqual(live?.budgetStop);
	});

	it("carries the stored stop of a turn whose Stop won the terminal write, live and on reconnect, with status 'cancelled'", async () => {
		// Budget finalization finished, then the recorded Stop won the
		// terminal write: the row stores CANCELLED with the refreshed stop,
		// and the workflow returns exactly that stored value.
		const stored = {
			kind: "token_allowance",
			measured: 476_000,
			allowance: 500_000,
			enforcement: "ENFORCED",
			stopReason: "allowance_exhausted",
			outstanding: 0,
		};
		m.start.mockImplementation(
			async (_name: string, opts: { workflowId: string }) =>
				completedHandle(opts.workflowId, {
					status: "cancelled",
					response: "What I found so far.",
					toolCalls: [],
					totalDurationMs: 1,
					budgetStop: stored,
				}),
		);
		const live = (await readEvents(await post(newTurnBody()))).find(
			(e) => e.type === "completed",
		);

		m.getConversationTurnForExecution.mockResolvedValue(
			turnRow({
				status: "CANCELLED",
				executionId: EXEC_A,
				responseText: "What I found so far.",
				terminalAt: new Date(),
				measuredTokens: BigInt(476_000),
				outstandingTokens: BigInt(0),
				budgetStop: stored,
			}),
		);
		const reconnect = (
			await readEvents(
				await post({ executionId: EXEC_A, organizationId: ORG_ID }),
			)
		).find((e) => e.type === "completed");

		expect(live).toMatchObject({ status: "cancelled" });
		expect(reconnect).toMatchObject({ status: "cancelled" });
		expect(live?.budgetStop).toEqual(stored);
		expect(reconnect?.budgetStop).toEqual(stored);
		// A stopped turn offers no new-chat handoff.
		expect(live?.handoffRecommended).toBeUndefined();
	});

	it("carries the stored stop on the error event of a failed turn, live and on reconnect", async () => {
		const stored = {
			kind: "token_allowance",
			allowance: 500_000,
			measured: 476_000,
			outstanding: 0,
			enforcement: "ENFORCED",
			stopReason: "allowance_exhausted",
		};
		m.start.mockImplementation(
			async (_name: string, opts: { workflowId: string }) =>
				completedHandle(opts.workflowId, {
					status: "failed",
					error: "The turn had already ended",
					response: "What I found so far.",
					toolCalls: [],
					totalDurationMs: 1,
					budgetStop: stored,
				}),
		);
		const live = (await readEvents(await post(newTurnBody()))).find(
			(e) => e.type === "error",
		);

		m.getConversationTurnForExecution.mockResolvedValue(
			turnRow({
				status: "FAILED",
				executionId: EXEC_A,
				terminalReason: "The turn had already ended",
				terminalAt: new Date(),
				budgetStop: stored,
			}),
		);
		const reconnect = (
			await readEvents(
				await post({ executionId: EXEC_A, organizationId: ORG_ID }),
			)
		).find((e) => e.type === "error");

		expect(live?.budgetStop).toEqual(stored);
		expect(reconnect?.budgetStop).toEqual(stored);
	});

	it("refuses a reattach to another user's turn", async () => {
		m.getConversationTurnForExecution.mockResolvedValue(null);
		m.getConversationTurnOwnerForExecution.mockResolvedValue({
			userId: "user-someone-else",
			organizationId: ORG_ID,
		});

		const response = await post({
			executionId: EXEC_A,
			organizationId: ORG_ID,
		});
		const events =
			response.status === 200 ? await readEvents(response) : [];
		expect(
			response.status === 403 || events.some((e) => e.type === "error"),
		).toBe(true);
		expect(events.map((e) => e.type)).not.toContain("completed");
	});

	it("refuses a reattach to a run whose memo carries no owner (fails closed)", async () => {
		m.getHandle.mockImplementation((id: string) => ({
			...completedHandle(id),
			describe: vi.fn(async () => ({
				status: { name: "COMPLETED" },
				memo: {},
			})),
		}));

		const response = await post({
			executionId: EXEC_A,
			organizationId: ORG_ID,
		});
		const events =
			response.status === 200 ? await readEvents(response) : [];
		expect(
			response.status === 403 || events.some((e) => e.type === "error"),
		).toBe(true);
		expect(events.map((e) => e.type)).not.toContain("completed");
	});

	// ---------------------------------------------------------------------
	// Review round 1
	// ---------------------------------------------------------------------

	/** A Temporal client `ServiceError` wrapping a gRPC status, as the SDK throws it. */
	function serviceError(code: number, message: string) {
		const grpc = Object.assign(new Error(`${code} ${message}`), {
			code,
			details: message,
			metadata: {},
		});
		return Object.assign(new Error("Failed to start Workflow"), {
			name: "ServiceError",
			cause: grpc,
		});
	}

	it("R1-5: keeps the turn START_PENDING when the start fails ambiguously (ServiceError wrapping UNAVAILABLE)", async () => {
		m.start.mockRejectedValue(
			serviceError(14, "UNAVAILABLE: connection reset"),
		);
		await readEvents(await post(newTurnBody()));
		expect(m.abandonConversationTurnStart).not.toHaveBeenCalled();
	});

	it("R2-F2: an ambiguous start is reported as a retryable start_pending event, never as an error", async () => {
		m.start.mockRejectedValue(
			serviceError(14, "UNAVAILABLE: connection reset"),
		);
		const events = await readEvents(await post(newTurnBody()));
		const types = events.map((e) => e.type);
		expect(types).not.toContain("error");
		expect(types).not.toContain("completed");
		const pending = events.find((e) => e.type === "start_pending");
		// The exact shape the client's retry keys on (see
		// useOrchestratorStream.turn.test.ts, "R2-F2").
		expect(pending).toEqual({
			type: "start_pending",
			version: 1,
			retryable: true,
			executionId: expect.stringMatching(/^orch-/),
		});
	});

	it("R2-F2: a definite start failure is still an error event", async () => {
		m.start.mockRejectedValue(
			serviceError(3, "INVALID_ARGUMENT: bad input"),
		);
		const events = await readEvents(await post(newTurnBody()));
		const types = events.map((e) => e.type);
		expect(types).toContain("error");
		expect(types).not.toContain("start_pending");
	});

	it("R1-5: marks the turn FAILED when the start definitely failed (ServiceError wrapping INVALID_ARGUMENT)", async () => {
		m.start.mockRejectedValue(
			serviceError(3, "INVALID_ARGUMENT: bad input"),
		);
		await readEvents(await post(newTurnBody()));
		expect(m.abandonConversationTurnStart).toHaveBeenCalledWith(
			expect.objectContaining({
				turnId: "turn-1",
				startToken: START_TOKEN,
			}),
		);
	});

	it("a plain NOT_FOUND start refusal is definite: the turn is abandoned and reported as an error", async () => {
		m.start.mockRejectedValue(serviceError(5, "NOT_FOUND: namespace"));
		const events = await readEvents(await post(newTurnBody()));
		const types = events.map((e) => e.type);
		expect(types).toContain("error");
		expect(types).not.toContain("start_pending");
		expect(m.abandonConversationTurnStart).toHaveBeenCalledWith(
			expect.objectContaining({
				turnId: "turn-1",
				startToken: START_TOKEN,
			}),
		);
	});

	it("R1-10: starts with REJECT_DUPLICATE and attaches when the execution already exists", async () => {
		await readEvents(await post(newTurnBody()));
		const [, options] = m.start.mock.calls[0] as [
			string,
			{ workflowIdReusePolicy?: string },
		];
		expect(options.workflowIdReusePolicy).toBe("REJECT_DUPLICATE");
	});

	it("R1-10: a start that finds the execution already there (even closed) attaches to it, not a new execution", async () => {
		m.admitConversationTurn.mockResolvedValue({
			outcome: "created",
			turn: turnRow({
				status: "START_PENDING",
				executionId: EXEC_A,
				startToken: START_TOKEN,
			}),
		});
		// With REJECT_DUPLICATE, Temporal refuses a second execution for an
		// id whose first execution has already closed.
		m.start.mockRejectedValue(
			Object.assign(new Error("Workflow execution already started"), {
				name: "WorkflowExecutionAlreadyStartedError",
			}),
		);
		const events = await readEvents(await post(newTurnBody()));
		expect(m.getHandle).toHaveBeenCalledWith(EXEC_A);
		expect(events.find((e) => e.type === "completed")).toMatchObject({
			response: "done",
		});
	});

	it("R1-4: a Planner (save_reuse) chat start is admitted as a turn and the workflow gets its turnId", async () => {
		const response = await post(
			newTurnBody({ executionMode: "save_reuse" }),
		);
		await readEvents(response);
		expect(m.admitConversationTurn).toHaveBeenCalledWith(
			expect.objectContaining({
				clientRequestKey: KEY,
				executionMode: "save_reuse",
			}),
		);
		expect(m.start).toHaveBeenCalledTimes(1);
		const [, options] = m.start.mock.calls[0] as [
			string,
			{
				args: [Record<string, unknown>];
				workflowId: string;
				workflowIdReusePolicy: string;
			},
		];
		const admitted = m.admitConversationTurn.mock.calls[0]?.[0] as {
			executionId: string;
		};
		expect(options.workflowId).toBe(admitted.executionId);
		expect(options.workflowIdReusePolicy).toBe("REJECT_DUPLICATE");
		expect(options.args[0]).toMatchObject({
			executionMode: "save_reuse",
			turnId: "turn-1",
			turnContractVersion: 1,
		});
		expect(m.markConversationTurnActive).toHaveBeenCalledWith({
			turnId: "turn-1",
			executionId: admitted.executionId,
		});
	});

	it("R1-4: a Planner key Stop already cancelled before start is refused, and starts nothing", async () => {
		m.admitConversationTurn.mockResolvedValue({
			outcome: "existing",
			turn: turnRow({
				executionMode: "save_reuse",
				status: "CANCELLED",
				executionId: null,
				generation: null,
				cancelSource: "CANCELLED_BEFORE_START",
			}),
		});
		const response = await post(
			newTurnBody({ executionMode: "save_reuse" }),
		);
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({ code: "TURN_CANCELLED" });
		expect(m.start).not.toHaveBeenCalled();
	});

	it("R1-4: a Planner Stop recorded between admission and start ends the turn cancelled and starts nothing", async () => {
		m.getConversationTurnForExecution.mockImplementation(
			async (args: { executionId: string }) =>
				turnRow({
					executionMode: "save_reuse",
					executionId: args.executionId,
					status: "CANCEL_REQUESTED",
					startToken: START_TOKEN,
				}),
		);
		const events = await readEvents(
			await post(newTurnBody({ executionMode: "save_reuse" })),
		);
		expect(m.start).not.toHaveBeenCalled();
		expect(events.find((e) => e.type === "completed")).toMatchObject({
			status: "cancelled",
		});
	});

	it("R1-4: a Weave chat start still creates no turn and passes no turnId", async () => {
		await readEvents(await post(newTurnBody({ executionMode: "weave" })));
		expect(m.admitConversationTurn).not.toHaveBeenCalled();
		expect(m.start).toHaveBeenCalledTimes(1);
		const [, options] = m.start.mock.calls[0] as [
			string,
			{
				args: [Record<string, unknown>];
				workflowId: string;
				workflowIdReusePolicy?: string;
			},
		];
		expect(options.args[0]).not.toHaveProperty("turnId");
		expect(options.args[0].executionMode).toBe("weave");
		expect(options.workflowId).toMatch(/^orch-[a-f0-9-]{36}$/);
		expect(options.workflowIdReusePolicy).toBeUndefined();
	});

	it("R1-9: a result-fetch outage after describe() says COMPLETED does not terminalize the conflicting turn", async () => {
		m.admitConversationTurn.mockResolvedValue({
			outcome: "conflict",
			turn: turnRow({ status: "ACTIVE", executionId: EXEC_B }),
		});
		m.getHandle.mockImplementation((id: string) => ({
			...completedHandle(id),
			result: vi.fn(async () => {
				throw serviceError(14, "UNAVAILABLE: connection reset");
			}),
		}));
		const response = await post(newTurnBody());
		expect(response.status).toBe(503);
		expect(m.finalizeConversationTurn).not.toHaveBeenCalled();
		expect(m.start).not.toHaveBeenCalled();
	});

	it("R1-9: a proven execution failure from result() still terminalizes the turn FAILED", async () => {
		m.admitConversationTurn
			.mockResolvedValueOnce({
				outcome: "conflict",
				turn: turnRow({ status: "ACTIVE", executionId: EXEC_B }),
			})
			.mockImplementation(async (args: { executionId: string }) => ({
				outcome: "created",
				turn: turnRow({
					executionId: args.executionId,
					startToken: START_TOKEN,
				}),
			}));
		m.getHandle.mockImplementation((id: string) => ({
			...completedHandle(id),
			result: vi.fn(async () => {
				throw Object.assign(new Error("Workflow execution failed"), {
					name: "WorkflowFailedError",
				});
			}),
		}));
		const response = await post(newTurnBody());
		expect(response.status).toBe(200);
		await readEvents(response);
		expect(m.finalizeConversationTurn).toHaveBeenCalledWith(
			expect.objectContaining({ executionId: EXEC_B, outcome: "FAILED" }),
		);
	});

	it("R1-11: refuses a reattach that names a different conversation than the turn's", async () => {
		m.getConversationTurnForExecution.mockResolvedValue(
			turnRow({ status: "ACTIVE", executionId: EXEC_A }),
		);
		m.conversationFindFirst.mockResolvedValue({ id: "conversation-other" });
		const response = await post({
			executionId: EXEC_A,
			organizationId: ORG_ID,
			conversationId: "conversation-other",
		});
		expect(response.status).toBe(403);
		expect(m.getHandle).not.toHaveBeenCalled();
	});

	describe("R1-8: reattaching to a turn whose workflow has not started yet", () => {
		let timing: { waitMs: number; pollMs: number };
		let saved: { waitMs: number; pollMs: number };
		beforeEach(async () => {
			const admission = await import(
				"../../app/api/agents/fabric-ai/orchestrator-temporal/turn-admission"
			);
			timing = admission.PENDING_ATTACH_TIMING;
			saved = { ...timing };
			timing.waitMs = 300;
			timing.pollMs = 20;
			m.getConversationTurnForExecution.mockResolvedValue(
				turnRow({ status: "START_PENDING", executionId: EXEC_A }),
			);
		});
		afterEach(() => {
			timing.waitMs = saved.waitMs;
			timing.pollMs = saved.pollMs;
		});

		const notFound = () =>
			Object.assign(new Error("workflow not found"), {
				name: "WorkflowNotFoundError",
			});

		it("waits for the workflow to appear, then attaches", async () => {
			let describes = 0;
			m.getHandle.mockImplementation((id: string) => ({
				...completedHandle(id),
				describe: vi.fn(async () => {
					describes++;
					if (describes <= 2) {
						throw notFound();
					}
					return {
						status: { name: "COMPLETED" },
						memo: { userId: USER_ID, organizationId: ORG_ID },
					};
				}),
			}));
			const response = await post({
				executionId: EXEC_A,
				organizationId: ORG_ID,
			});
			expect(response.status).toBe(200);
			const events = await readEvents(response);
			expect(events.map((e) => e.type)).toContain("completed");
			expect(events.map((e) => e.type)).not.toContain("error");
		});

		it("R2-3: terminalizes an abandoned turn past the orphan grace period and returns its terminal result", async () => {
			const abandoned = turnRow({
				status: "START_PENDING",
				executionId: EXEC_A,
				createdAt: new Date(Date.now() - 5 * 60_000),
			});
			m.getConversationTurnForExecution
				.mockReset()
				.mockResolvedValueOnce(abandoned) // reattach lookup
				.mockResolvedValueOnce(abandoned) // re-read after the wait
				.mockResolvedValue(
					turnRow({
						status: "FAILED",
						executionId: EXEC_A,
						terminalReason: "reconciled: workflow not found",
						terminalAt: new Date(),
					}),
				);
			m.getHandle.mockImplementation((id: string) => ({
				...completedHandle(id),
				describe: vi.fn(async () => {
					throw notFound();
				}),
			}));
			const response = await post({
				executionId: EXEC_A,
				organizationId: ORG_ID,
			});
			expect(response.status).toBe(200);
			const events = await readEvents(response);
			expect(m.finalizeOrphanedConversationTurn).toHaveBeenCalledWith(
				expect.objectContaining({
					executionId: EXEC_A,
					observedStatus: "START_PENDING",
				}),
			);
			expect(events.find((e) => e.type === "error")).toMatchObject({
				message: "reconciled: workflow not found",
			});
		});

		it("R2-3: returns the stored result when the turn was cancelled during the wait", async () => {
			m.getConversationTurnForExecution
				.mockReset()
				.mockResolvedValueOnce(
					turnRow({ status: "START_PENDING", executionId: EXEC_A }),
				)
				.mockResolvedValue(
					turnRow({
						status: "CANCELLED",
						executionId: EXEC_A,
						responseText: "partial answer",
						terminalAt: new Date(),
					}),
				);
			m.getHandle.mockImplementation((id: string) => ({
				...completedHandle(id),
				describe: vi.fn(async () => {
					throw notFound();
				}),
			}));
			const response = await post({
				executionId: EXEC_A,
				organizationId: ORG_ID,
			});
			expect(response.status).toBe(200);
			const events = await readEvents(response);
			expect(events.find((e) => e.type === "completed")).toMatchObject({
				status: "cancelled",
				response: "partial answer",
			});
			expect(m.finalizeConversationTurn).not.toHaveBeenCalled();
		});

		it("R2-3: a Temporal transport error while waiting stays a retryable 503", async () => {
			m.getHandle.mockImplementation((id: string) => ({
				...completedHandle(id),
				describe: vi.fn(async () => {
					throw serviceError(14, "UNAVAILABLE: connection reset");
				}),
			}));
			const response = await post({
				executionId: EXEC_A,
				organizationId: ORG_ID,
			});
			expect(response.status).toBe(503);
			expect(m.finalizeConversationTurn).not.toHaveBeenCalled();
		});

		it("answers a retryable 409 TURN_PENDING when it never appears within the bound, without failing the turn", async () => {
			m.getHandle.mockImplementation((id: string) => ({
				...completedHandle(id),
				describe: vi.fn(async () => {
					throw notFound();
				}),
			}));
			const response = await post({
				executionId: EXEC_A,
				organizationId: ORG_ID,
			});
			expect(response.status).toBe(409);
			expect(response.headers.get("Retry-After")).toBeTruthy();
			expect(await response.json()).toMatchObject({
				code: "TURN_PENDING",
				executionId: EXEC_A,
			});
			expect(m.abandonConversationTurnStart).not.toHaveBeenCalled();
			expect(m.finalizeConversationTurn).not.toHaveBeenCalled();
		});
	});

	it("R2-2: refuses a Weave start in another user's conversation (the no-turn path)", async () => {
		m.conversationFindFirst.mockResolvedValue(null);
		const response = await post(
			newTurnBody({
				executionMode: "weave",
				conversationId: "conv-other-user",
			}),
		);
		expect(response.status).toBe(403);
		expect(m.start).not.toHaveBeenCalled();
		expect(m.conversationFindFirst).toHaveBeenCalledWith(
			expect.objectContaining({
				where: {
					id: "conv-other-user",
					userId: USER_ID,
					organizationId: ORG_ID,
				},
			}),
		);
	});

	// ---------------------------------------------------------------------
	// Fresh review
	// ---------------------------------------------------------------------

	it("F-4: a duplicate request for a turn another request already promoted neither starts it nor cancels it when it disconnects", async () => {
		// Request B for the same key. A created the turn, started it and
		// marked it ACTIVE; B only ever sees it without the start token.
		m.admitConversationTurn.mockResolvedValue({
			outcome: "existing",
			turn: turnRow({ status: "START_PENDING", executionId: EXEC_A }),
		});
		m.getConversationTurnForExecution.mockResolvedValue(
			turnRow({ status: "ACTIVE", executionId: EXEC_A }),
		);
		const controller = new AbortController();
		controller.abort();

		await post(newTurnBody(), controller.signal);

		expect(m.start).not.toHaveBeenCalled();
		expect(m.abandonConversationTurnStart).not.toHaveBeenCalled();
		expect(m.requestConversationTurnCancel).not.toHaveBeenCalled();
		expect(m.markConversationTurnStartFailed).not.toHaveBeenCalled();
	});

	it("F-4: a duplicate pending request whose wait finds no workflow does not terminalize the turn the other request is starting", async () => {
		const timing = (
			await import(
				"../../app/api/agents/fabric-ai/orchestrator-temporal/turn-admission"
			)
		).PENDING_ATTACH_TIMING;
		const saved = { ...timing };
		timing.waitMs = 100;
		timing.pollMs = 20;
		try {
			m.admitConversationTurn.mockResolvedValue({
				outcome: "existing",
				turn: turnRow({ status: "START_PENDING", executionId: EXEC_A }),
			});
			// Fresh (within the orphan grace period): still being started.
			m.getConversationTurnForExecution.mockResolvedValue(
				turnRow({ status: "START_PENDING", executionId: EXEC_A }),
			);
			m.getHandle.mockImplementation((id: string) => ({
				...completedHandle(id),
				describe: vi.fn(async () => {
					throw Object.assign(new Error("workflow not found"), {
						name: "WorkflowNotFoundError",
					});
				}),
			}));
			const response = await post(newTurnBody());
			expect(response.status).toBe(409);
			expect(await response.json()).toMatchObject({
				code: "TURN_PENDING",
			});
			expect(m.abandonConversationTurnStart).not.toHaveBeenCalled();
			expect(m.finalizeOrphanedConversationTurn).not.toHaveBeenCalled();
			expect(m.start).not.toHaveBeenCalled();
		} finally {
			timing.waitMs = saved.waitMs;
			timing.pollMs = saved.pollMs;
		}
	});

	it("F-5: a conflicting turn the starter promoted after the NotFound observation is not finalized, and the request is refused, not admitted", async () => {
		m.admitConversationTurn.mockResolvedValue({
			outcome: "conflict",
			turn: turnRow({
				id: "turn-racing",
				status: "START_PENDING",
				executionId: EXEC_B,
				clientRequestKey: "other-key",
				createdAt: new Date(Date.now() - 5 * 60_000),
			}),
		});
		m.getHandle.mockImplementation((id: string) => ({
			...completedHandle(id),
			describe: vi.fn(async () => {
				throw Object.assign(new Error("workflow not found"), {
					name: "WorkflowNotFoundError",
				});
			}),
		}));
		// The compare-and-set finds the turn changed (now ACTIVE).
		m.finalizeOrphanedConversationTurn.mockResolvedValue({
			outcome: "changed",
		});

		const response = await post(newTurnBody());
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			code: "TURN_IN_PROGRESS",
			executionId: EXEC_B,
		});
		expect(m.finalizeConversationTurn).not.toHaveBeenCalled();
		expect(m.start).not.toHaveBeenCalled();
		expect(m.admitConversationTurn).toHaveBeenCalledTimes(1);
	});

	it("F-7: a project guest (an organization tie but no membership) is refused at start, as clarify refuses them", async () => {
		m.memberFindFirst.mockResolvedValue(null);
		m.hasOrganizationTie.mockResolvedValue(true);
		const response = await post(newTurnBody());
		expect(response.status).toBe(403);
		expect(m.admitConversationTurn).not.toHaveBeenCalled();
		expect(m.start).not.toHaveBeenCalled();
	});
});
