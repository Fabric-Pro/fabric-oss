/**
 * A HARD usage limit reached partway through a direct chat turn.
 *
 * The resolved model checks the limits before each step's request, so a
 * multi-step turn can be refused after it started. Runs the real
 * `executeDirectChatActivity` and the real AI SDK `streamText` loop over a
 * mock provider model wrapped in the real per-request check, and pins the
 * activity's half of the contract:
 *  - text already streamed is kept: the turn succeeds (so the workflow does
 *    not rerun it without tools), with the limit as `partialError` and the
 *    structured `usageLimit` the route turns into its limit event;
 *  - a turn refused before any text fails with the limit as its `error` and
 *    the same `usageLimit` (the workflow skips the tools-off rerun for it),
 *    also when the refusal came inside the SDK's `RetryError`;
 *  - a refusal at model resolution returns the same structured failure data.
 *
 * Boundaries mocked as in system-prompt-wiring.test.ts: model resolution,
 * the database, tool factories and the shared agent-tool runtime.
 */

import { AiUsageLimitExceededError } from "@repo/payments/lib/ai-usage-limit-error";
import type { LanguageModel } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DirectChatWorkflowInput } from "../../../types";

const state = vi.hoisted(() => ({
	model: undefined as unknown,
	perCallUsage: false,
	resolutionError: undefined as Error | undefined,
	conversionError: undefined as Error | undefined,
	streamErrorAfterStep: undefined as Error | undefined,
	toolErrorBeforeStreamFailure: undefined as Error | undefined,
	streamErrorPartBeforeThrow: undefined as Error | undefined,
	builtInTools: {} as Record<string, unknown>,
	recordAggregateUsage: vi.fn(),
	usageRows: vi.fn(),
	builtInOptions: vi.fn(),
}));

vi.mock("@repo/agent-core/backend", () => ({
	closeMcpClientSafe: vi.fn(),
	getMcpClient: vi.fn(),
}));
vi.mock("@repo/ai", async () => {
	const ai = await vi.importActual<typeof import("ai")>("ai");
	const usageLogging = await vi.importActual<
		typeof import("@repo/ai/lib/usage-logging-middleware")
	>("@repo/ai/lib/usage-logging-middleware");
	return {
		convertToModelMessages: async (
			messages: Array<{
				role: string;
				parts: Array<{ text: string }>;
			}>,
		) => {
			if (state.conversionError) {
				throw state.conversionError;
			}
			return messages.map((m) => ({
				role: m.role,
				content: m.parts.map((p) => p.text).join(""),
			}));
		},
		enhancePromptWithFabric: async () => ({ fabricUsed: false }),
		getAIModelWithMetadata: async (
			_options: unknown,
			context: import("@repo/ai/lib/usage-logging-middleware").UsageLoggingContext,
		) => {
			if (state.resolutionError) {
				throw state.resolutionError;
			}
			return {
				model: state.perCallUsage
					? ai.wrapLanguageModel({
							model: state.model as never,
							middleware:
								usageLogging.createUsageLoggingMiddleware({
									...context,
									provider: "OPENAI_DIRECT",
									providerModelId: "example-main-model",
								}),
						})
					: state.model,
				metadata: {
					provider: "OPENAI",
					modelString: "gpt-test",
					canonicalName: "gpt-test",
					contextWindow: 200_000,
					selectionSource: "test",
				},
				trackUsage: vi.fn(),
				recordAggregateUsage: (
					record: import("@repo/ai/lib/usage-logging-middleware").AggregateUsageRecord,
				) => {
					state.recordAggregateUsage(record);
					usageLogging.recordAggregateUsage(
						{
							...context,
							provider: "OPENAI_DIRECT",
							providerModelId: "example-model",
						},
						record,
					);
				},
			};
		},
		getCurrentDateContext: () => "Today is October 8, 2026.",
		isStepCount: ai.isStepCount,
		selectAggregateUsageForLogging:
			usageLogging.selectAggregateUsageForLogging,
		streamText: (...args: Parameters<typeof ai.streamText>) => {
			const error = state.streamErrorAfterStep;
			if (!error) {
				return ai.streamText(...args);
			}
			// Exercise the iterator-throw catch after the activity has observed
			// a completed step; the real SDK normally emits an error part.
			return {
				stream: (async function* () {
					yield { type: "start-step" };
					if (state.toolErrorBeforeStreamFailure) {
						yield {
							type: "tool-error",
							toolCallId: "example-tool",
							toolName: "lookup",
							input: {},
							error: state.toolErrorBeforeStreamFailure,
						};
					}
					if (state.streamErrorPartBeforeThrow) {
						yield {
							type: "error",
							error: state.streamErrorPartBeforeThrow,
						};
					}
					yield {
						type: "finish-step",
						usage: {
							inputTokens: 10,
							outputTokens: 5,
							totalTokens: 15,
						},
					};
					throw error;
				})(),
			};
		},
		tool: ai.tool,
	};
});
vi.mock("@repo/ai/capabilities", () => ({
	DEFAULT_MODEL_CAPABILITIES: {},
	getModelCapabilities: () => ({}),
}));
vi.mock("@repo/ai/limits", () => ({ classifyLimitError: () => null }));
vi.mock("@repo/ai/skills", () => ({
	buildSkillsSystemBlock: () => "",
	createSkillTools: () => ({}),
	listAvailableSkills: async () => [],
}));
vi.mock("@repo/database", () => ({
	logAiUsageAsync: state.usageRows,
	ensureSensitiveOperationAuthority: vi.fn(),
	getDefaultRagSettings: () => ({ similarityThreshold: 0.5 }),
	getProjectRagSettings: vi.fn(),
	isFeatureEnabledOrDefault: async () => false,
	getWorkflowById: vi.fn(),
	listWorkflows: vi.fn(),
	loadProjectDatabricksKnowledgeBinding: async () => null,
}));
vi.mock("../../../lib/company-context-chat-access", () => ({
	resolveCompanyContextChatAccess: async () => null,
}));
vi.mock("../../../lib/company-context-search", () => ({
	searchCompanyContext: vi.fn(),
}));
vi.mock("../../shared/project-context-block", () => ({
	buildProjectContextBlock: async () => null,
}));
vi.mock("@temporalio/activity", () => ({ heartbeat: vi.fn() }));
vi.mock("../built-in-tools", () => ({
	createBuiltInTools: async (options: unknown) => {
		state.builtInOptions(options);
		return state.builtInTools;
	},
}));
vi.mock("../advisor-tools", () => ({
	createAdvisorTools: () => ({}),
}));
vi.mock("../../orchestrator/utils", () => ({ jsonSchemaToZod: vi.fn() }));
vi.mock("../../orchestrator/execution/authority-gate", () => ({
	classifyToolAccessLevel: vi.fn(),
	resolveProviderKey: vi.fn(),
}));
vi.mock("../../shared/agent-tool-runtime", () => ({
	agentToolAbortSignal: () => undefined,
	hasExactAgentToolApproval: vi.fn(),
	observeAgentText: vi.fn(),
	prepareAgentTools: async () => undefined,
}));
vi.mock("../../shared/confirmed-workflow", () => ({
	executeApprovedWorkflow: vi.fn(),
}));
vi.mock("../../shared/databricks-knowledge", () => ({
	buildDatabricksKnowledgeToolDefinition: vi.fn(),
	databricksKnowledgeToolName: vi.fn(),
	executeDatabricksKnowledgeSearchSafe: vi.fn(),
	loadAgentDatabricksBindings: async () => [],
	mergeDatabricksBindings: () => [],
}));
vi.mock("../../agent-execution-core", () => ({
	executeAgentTurn: vi.fn(),
	buildKnowledgeContextPrompt: vi.fn(),
}));
vi.mock("../../deployment-execution", () => ({
	buildExecutionContext: vi.fn(),
	fetchKnowledge: vi.fn(),
}));
vi.mock("../fabric-turn-tools", () => ({
	loadFabricToolsForTurn: async () => null,
	fabricToolSources: () => ({}),
	runApprovedAction: vi.fn(),
	confirmationFromToolOutput: vi.fn(),
}));
vi.mock("../../shared/read-only-gate", () => ({
	guardToolWriteForReadOnly: vi.fn(),
}));

import { wrapModelWithUsageLimits } from "@repo/ai/lib/usage-limit-middleware";
import { APICallError, NoOutputGeneratedError, RetryError, tool } from "ai";
import { MockLanguageModelV4, simulateReadableStream } from "ai/test";
import { z } from "zod";
import { executeDirectChatActivity } from "../ai-execution";

/** What the person reads for a provider failure the turn cannot classify. */
const PROVIDER_FAILURE =
	"The AI provider could not complete the request. Try again, or check the provider settings.";

const USAGE = {
	inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
	outputTokens: { total: 5, text: 5, reasoning: 0 },
};

/** Step 1 of a tool turn: optional text, then a call to `lookup`. */
function firstStep(text: string | null, toolName = "lookup") {
	return {
		stream: simulateReadableStream({
			chunks: [
				{ type: "stream-start" as const, warnings: [] },
				...(text
					? [
							{ type: "text-start" as const, id: "t1" },
							{
								type: "text-delta" as const,
								id: "t1",
								delta: text,
							},
							{ type: "text-end" as const, id: "t1" },
						]
					: []),
				{
					type: "tool-call" as const,
					toolCallId: "call-1",
					toolName,
					input: "{}",
				},
				{
					type: "finish" as const,
					finishReason: {
						unified: "tool-calls" as const,
						raw: undefined,
					},
					usage: USAGE,
				},
			],
		}),
	};
}

function limitError(limitId = "limit-1") {
	return new AiUsageLimitExceededError({
		message: `AI usage limit exceeded: ${limitId} (TOKENS, MONTHLY)`,
		limitId,
		dimension: "TOKENS" as never,
		window: "MONTHLY" as never,
		used: BigInt(100),
		max: BigInt(100),
		manageLimitsUrl: "https://example.com/limits",
	});
}

/** A provider model whose limit check passes `allowed` times, then refuses. */
function useModel(
	provider: MockLanguageModelV4,
	allowed: number,
	refusal: Error,
) {
	let remaining = allowed;
	state.model = wrapModelWithUsageLimits(
		provider as unknown as LanguageModel,
		async () => {
			if (remaining <= 0) {
				throw refusal;
			}
			remaining -= 1;
		},
	);
}

/** Step 1's provider usage, as the ledger row and the turn result carry it. */
const STEP_ONE_SPEND = { inputTokens: 10, outputTokens: 5, totalTokens: 15 };

function expectStepOneSpend(result: { usage?: unknown }) {
	expect(state.recordAggregateUsage).toHaveBeenCalledTimes(1);
	expect(state.recordAggregateUsage).toHaveBeenCalledWith(
		expect.objectContaining({
			success: false,
			usage: expect.objectContaining(STEP_ONE_SPEND),
		}),
	);
	expect(result.usage).toMatchObject(STEP_ONE_SPEND);
}

function runTurn() {
	return executeDirectChatActivity(
		{
			executionId: "exec-1",
			message: "What is on the roadmap?",
			history: [],
			userId: "user-1",
			organizationId: "org-1",
			reasoningMode: "balanced",
		} as DirectChatWorkflowInput,
		[],
		"",
		"",
	);
}

beforeEach(() => {
	state.resolutionError = undefined;
	state.conversionError = undefined;
	state.streamErrorAfterStep = undefined;
	state.toolErrorBeforeStreamFailure = undefined;
	state.streamErrorPartBeforeThrow = undefined;
	state.recordAggregateUsage.mockReset();
	state.usageRows.mockReset();
	state.builtInOptions.mockReset();
	state.builtInTools = {
		lookup: tool({
			inputSchema: z.object({}),
			execute: async () => ({ found: true }),
		}),
	};
});

describe("direct chat — a usage limit reached during the turn", () => {
	it("keeps the streamed answer and carries the limit when a later step is refused", async () => {
		const refusal = limitError();
		const provider = new MockLanguageModelV4({
			doStream: async () => firstStep("Here is the first part."),
		});
		useModel(provider, 1, refusal);

		const result = await runTurn();

		expect(provider.doStreamCalls).toHaveLength(1);
		expect(result).toMatchObject({
			success: true,
			responseText: "Here is the first part.",
			partialError: refusal.message,
			usageLimit: {
				message: refusal.message,
				limitId: "limit-1",
				dimension: "TOKENS",
				window: "MONTHLY",
				used: "100",
				max: "100",
				manageLimitsUrl: "https://example.com/limits",
			},
		});
		// Survives the workflow result's JSON round trip unchanged.
		expect(JSON.parse(JSON.stringify(result.usageLimit))).toEqual(
			result.usageLimit,
		);
		expect(result).not.toHaveProperty("limitSignal");
		// Step 1's actual spend is recorded once and returned, not an
		// estimate and not zero.
		expectStepOneSpend(result);
	});

	it("fails the turn with the limit when nothing was answered before the refusal", async () => {
		const refusal = limitError();
		const provider = new MockLanguageModelV4({
			doStream: async () => firstStep(null),
		});
		useModel(provider, 1, refusal);

		const result = await runTurn();

		expect(provider.doStreamCalls).toHaveLength(1);
		expect(result).toMatchObject({
			success: false,
			error: refusal.message,
			usageLimit: { limitId: "limit-1", used: "100", max: "100" },
		});
		// Step 1's actual spend is recorded once and returned, never zero.
		expectStepOneSpend(result);
	});

	it("does not record a first-request refusal from the usage-limit chokepoint", async () => {
		const provider = new MockLanguageModelV4({
			doStream: async () => firstStep(null),
		});
		useModel(provider, 0, limitError());
		await expect(runTurn()).resolves.toMatchObject({
			success: false,
			usageLimit: { limitId: "limit-1" },
		});
		expect(provider.doStreamCalls).toHaveLength(0);
		expect(state.recordAggregateUsage).not.toHaveBeenCalled();
	});

	it("fails the turn with the limit when it refused an SDK retry of the first step", async () => {
		const refusal = limitError();
		const provider = new MockLanguageModelV4({
			doStream: async () => {
				throw new APICallError({
					message: "provider overloaded",
					url: "https://provider.example.com/v1",
					requestBodyValues: {},
					statusCode: 503,
					isRetryable: true,
				});
			},
		});
		useModel(provider, 1, refusal);

		const result = await runTurn();

		expect(provider.doStreamCalls).toHaveLength(1);
		expect(result).toMatchObject({
			success: false,
			error: refusal.message,
			usageLimit: { limitId: "limit-1", used: "100", max: "100" },
		});
	});

	it("records a started provider step even when its refusal has no reported usage", async () => {
		const refusal = limitError();
		state.model = new MockLanguageModelV4({
			doStream: async () => ({
				stream: simulateReadableStream({
					chunks: [
						{ type: "stream-start" as const, warnings: [] },
						{ type: "error" as const, error: refusal },
					],
				}),
			}),
		});
		await expect(runTurn()).resolves.toMatchObject({
			success: false,
			usageLimit: { limitId: "limit-1" },
		});
		expect(state.recordAggregateUsage).toHaveBeenCalledTimes(1);
		expect(state.recordAggregateUsage).toHaveBeenCalledWith(
			expect.objectContaining({
				success: false,
			}),
		);
		expect(state.recordAggregateUsage.mock.calls[0][0].steps).toHaveLength(
			1,
		);
	});

	it("records completed usage once when the stream iterator throws a wrapped refusal", async () => {
		state.streamErrorAfterStep = new RetryError({
			message: "Request refused",
			reason: "errorNotRetryable",
			errors: [limitError()],
		});
		await expect(runTurn()).resolves.toMatchObject({
			success: false,
			usageLimit: { limitId: "limit-1" },
		});
		expect(state.recordAggregateUsage).toHaveBeenCalledTimes(1);
		expect(state.recordAggregateUsage).toHaveBeenCalledWith(
			expect.objectContaining({
				success: false,
				usage: expect.objectContaining(STEP_ONE_SPEND),
			}),
		);
	});

	it("does not record a refusal thrown before any request was dispatched", async () => {
		const refusal = limitError();
		state.conversionError = new RetryError({
			message: "Request refused",
			reason: "errorNotRetryable",
			errors: [refusal],
		});
		await expect(runTurn()).resolves.toMatchObject({
			success: false,
			error: refusal.message,
			usageLimit: { limitId: "limit-1" },
		});
		expect(state.recordAggregateUsage).not.toHaveBeenCalled();
	});

	it.each([false, true])(
		"returns a refusal at model resolution as data (wrapped: %s)",
		async (wrapped) => {
			const refusal = limitError();
			state.resolutionError = wrapped
				? new RetryError({
						message: "Model resolution failed",
						reason: "errorNotRetryable",
						errors: [refusal],
					})
				: refusal;

			await expect(runTurn()).resolves.toMatchObject({
				success: false,
				error: refusal.message,
				durationMs: expect.any(Number),
				usageLimit: {
					message: refusal.message,
					limitId: "limit-1",
					dimension: "TOKENS",
					window: "MONTHLY",
					used: "100",
					max: "100",
					manageLimitsUrl: "https://example.com/limits",
				},
			});
			// Resolution refused before a model/usage recorder was returned.
			expect(state.recordAggregateUsage).not.toHaveBeenCalled();
		},
	);
});

describe("direct chat — provider error after Anthropic message_start", () => {
	it.each([false, true])(
		"retains measured spend with an earlier completed step: %s",
		async (completedFirstStep) => {
			let call = 0;
			const provider = new MockLanguageModelV4({
				doStream: async () => {
					if (completedFirstStep && call++ === 0) {
						return firstStep("First step.");
					}
					return {
						stream: simulateReadableStream({
							chunks: [
								{ type: "stream-start" as const, warnings: [] },
								{
									type: "custom" as const,
									kind: "anthropic.message_start",
									providerMetadata: {
										anthropic: {
											usage: {
												input_tokens: 100,
												cache_read_input_tokens: 70,
												cache_creation_input_tokens: 20,
												output_tokens: 2,
											},
										},
									},
								},
								{
									type: "text-start" as const,
									id: "example-text",
								},
								{
									type: "text-delta" as const,
									id: "example-text",
									delta: "Partial answer.",
								},
								{
									type: "error" as const,
									error: new Error("Provider stream failed"),
								},
							],
						}),
					};
				},
			});
			state.model = provider;
			const result = await runTurn();
			expect(provider.doStreamCalls).toHaveLength(
				completedFirstStep ? 2 : 1,
			);
			expect(result).toMatchObject({
				partialError: PROVIDER_FAILURE,
			});
			expect(state.recordAggregateUsage).toHaveBeenCalledTimes(1);
			const row = state.recordAggregateUsage.mock.calls[0][0];
			expect(row).toMatchObject({
				success: false,
				usage: {
					inputTokens: completedFirstStep ? 200 : 190,
					outputTokens: completedFirstStep ? 7 : 2,
					totalTokens: completedFirstStep ? 207 : 192,
					inputTokenDetails: {
						cacheReadTokens: 70,
						cacheWriteTokens: 20,
					},
				},
				errorDetails: { usageReportedAt: "stream_start" },
			});
			expect(result.usage).toMatchObject({
				inputTokens: row.usage.inputTokens,
				outputTokens: row.usage.outputTokens,
				totalTokens: row.usage.totalTokens,
				cachedInputTokens: 70,
				cacheCreationInputTokens: 20,
			});
			expect(row.steps).toHaveLength(completedFirstStep ? 2 : 1);
		},
	);
});

describe("direct chat — COMPLEX tool refusal while CHAT succeeds", () => {
	it.each([
		[false, true],
		[true, true],
		[false, false],
		[true, false],
	])(
		"reports the tool limit (wrapped: %s, CHAT answers: %s)",
		async (wrapped, answers) => {
			const refusal = limitError();
			const complexModel = wrapModelWithUsageLimits(
				new MockLanguageModelV4() as unknown as LanguageModel,
				async () => {
					throw refusal;
				},
			);
			state.builtInTools = {
				lookup: tool({
					inputSchema: z.object({}),
					execute: async () => {
						try {
							await (await import("ai")).generateText({
								model: complexModel,
								prompt: "Generate a frame",
							});
						} catch (error) {
							throw wrapped
								? new RetryError({
										message: "Retry refused",
										reason: "errorNotRetryable",
										errors: [error],
									})
								: error;
						}
					},
				}),
			};
			let step = 0;
			const provider = new MockLanguageModelV4({
				doStream: async () => {
					if (step++ === 0) {
						return firstStep(null);
					}
					if (!answers) {
						return {
							stream: simulateReadableStream({
								chunks: [
									{
										type: "stream-start" as const,
										warnings: [],
									},
									{
										type: "error" as const,
										error: new Error("CHAT stream failed"),
									},
								],
							}),
						};
					}
					return {
						stream: simulateReadableStream({
							chunks: [
								{ type: "stream-start" as const, warnings: [] },
								{ type: "text-start" as const, id: "answer" },
								{
									type: "text-delta" as const,
									id: "answer",
									delta: "The frame could not be generated.",
								},
								{ type: "text-end" as const, id: "answer" },
								{
									type: "finish" as const,
									finishReason: {
										unified: "stop" as const,
										raw: undefined,
									},
									usage: USAGE,
								},
							],
						}),
					};
				},
			});
			state.model = provider;
			const result = await runTurn();
			expect(provider.doStreamCalls).toHaveLength(2);
			if (answers) {
				expect(result).toMatchObject({
					success: true,
					responseText: "The frame could not be generated.",
					partialError: refusal.message,
					usageLimit: { limitId: "limit-1" },
					toolCalls: [{ status: "error" }],
				});
			} else {
				expect(result).toMatchObject({
					success: false,
					error: expect.stringContaining(PROVIDER_FAILURE),
					usageLimit: { limitId: "limit-1" },
				});
			}
		},
	);
});

describe("CHAT error precedence after a tool usage refusal", () => {
	it.each([
		[false, false],
		[false, true],
		[true, false],
		[true, true],
	])(
		"preserves the CHAT stream failure (CHAT limit: %s, partial text: %s)",
		async (chatLimit, partialText) => {
			const toolRefusal = limitError("example-tool-limit");
			const chatError = chatLimit
				? limitError("example-chat-limit")
				: new Error("Example CHAT provider failure");
			state.builtInTools = {
				lookup: tool({
					inputSchema: z.object({}),
					execute: async (): Promise<unknown> => {
						throw toolRefusal;
					},
				}),
			};
			let step = 0;
			state.model = new MockLanguageModelV4({
				doStream: async () => {
					if (step++ === 0) {
						return firstStep(
							partialText ? "Partial CHAT answer." : null,
						);
					}
					return {
						stream: simulateReadableStream({
							chunks: [
								{ type: "stream-start", warnings: [] },
								{ type: "error", error: chatError },
							],
						}),
					};
				},
			});
			const result = await runTurn();
			expect(result.usageLimit?.limitId).toBe(
				chatLimit ? "example-chat-limit" : "example-tool-limit",
			);
			// A limit keeps its own message; a provider failure reads as the
			// shared provider-failure message, never the provider's text.
			const shown = chatLimit ? chatError.message : PROVIDER_FAILURE;
			if (partialText) {
				expect(result).toMatchObject({
					success: true,
					responseText: "Partial CHAT answer.",
					partialError: shown,
				});
			} else {
				expect(result).toMatchObject({
					success: false,
					error: expect.stringContaining(shown),
				});
			}
		},
	);
	it.each([
		[false, false],
		[true, false],
		[false, true],
		[true, true],
	])(
		"preserves a thrown CHAT failure in the catch path (CHAT limit: %s, no-output envelope: %s)",
		async (chatLimit, envelope) => {
			const chatError = chatLimit
				? limitError("example-chat-limit")
				: new Error("Example CHAT iterator failure");
			state.toolErrorBeforeStreamFailure =
				limitError("example-tool-limit");
			state.streamErrorPartBeforeThrow = envelope ? chatError : undefined;
			state.streamErrorAfterStep = envelope
				? new NoOutputGeneratedError()
				: chatError;
			const result = await runTurn();
			expect(result).toMatchObject({
				success: false,
				error: chatLimit ? chatError.message : PROVIDER_FAILURE,
				usageLimit: {
					limitId: chatLimit
						? "example-chat-limit"
						: "example-tool-limit",
				},
			});
		},
	);
});

// Shares this file's real streamText loop; not a usage-limit case.
describe("direct chat — a provider failure reads as the shared message", () => {
	const LEAKY =
		"Incorrect API key provided: sk-proj-abc123****wxyz. See https://platform.example.com/account/api-keys.";
	const AUTH_FAILURE =
		"The AI provider rejected the request (authentication). Check the provider settings.";

	function failingProvider(text: string | null) {
		return new MockLanguageModelV4({
			doStream: async () => ({
				stream: simulateReadableStream({
					chunks: [
						{ type: "stream-start" as const, warnings: [] },
						...(text
							? [
									{ type: "text-start" as const, id: "t" },
									{
										type: "text-delta" as const,
										id: "t",
										delta: text,
									},
								]
							: []),
						{
							type: "error" as const,
							error: new APICallError({
								message: LEAKY,
								url: "https://api.example.com/v1/chat/completions",
								requestBodyValues: {},
								statusCode: 401,
								isRetryable: false,
							}),
						},
					],
				}),
			}),
		});
	}

	it("names the cause, never the provider's URL or key, when nothing was answered", async () => {
		state.model = failingProvider(null);

		const result = await runTurn();

		expect(result.success).toBe(false);
		expect(result.error).toContain(AUTH_FAILURE);
		expect(result.error).not.toMatch(/sk-|example\.com|\*\*\*\*/);
	});

	it("does the same for the error kept beside a partial answer", async () => {
		state.model = failingProvider("Partial answer.");

		const result = await runTurn();

		expect(result).toMatchObject({
			success: true,
			responseText: "Partial answer.",
			partialError: AUTH_FAILURE,
		});
	});
});

// Shares this file's real streamText loop; not a usage-limit case.
describe("direct chat — text on both sides of a tool call", () => {
	it("starts the text after the tool step as a new paragraph", async () => {
		const provider = new MockLanguageModelV4({
			doStream: async () =>
				provider.doStreamCalls.length === 1
					? firstStep("Let me check the roadmap.")
					: {
							stream: simulateReadableStream({
								chunks: [
									{
										type: "stream-start" as const,
										warnings: [],
									},
									{ type: "text-start" as const, id: "t2" },
									{
										type: "text-delta" as const,
										id: "t2",
										delta: "There is one open feature.",
									},
									{ type: "text-end" as const, id: "t2" },
									{
										type: "finish" as const,
										finishReason: {
											unified: "stop" as const,
											raw: undefined,
										},
										usage: USAGE,
									},
								],
							}),
						},
		});
		useModel(provider, 2, limitError());

		const result = await runTurn();

		expect(provider.doStreamCalls).toHaveLength(2);
		expect(result).toMatchObject({
			success: true,
			responseText:
				"Let me check the roadmap.\n\nThere is one open feature.",
		});
	});
});

it.each(["Direct stream-route activity", "Parlume in-process"])(
	"per-call main rows and unlabelled tools resist an enclosing scope via %s",
	async (caller) => {
		const { currentAiCallPurpose, runWithAiCallPurpose } = await import(
			"@repo/ai/lib/call-purpose-context"
		);
		const { createUsageLoggingMiddleware } = await import(
			"@repo/ai/lib/usage-logging-middleware"
		);
		const seen: (string | undefined)[] = [];
		const toolUsage = createUsageLoggingMiddleware({
			provider: "VERCEL_GATEWAY",
			providerModelId: "example-tool-model",
			featureKey: "code-index",
		}) as any;
		state.builtInTools = {
			lookup: tool({
				inputSchema: z.object({}),
				execute: async () => {
					seen.push(currentAiCallPurpose());
					await toolUsage.wrapGenerate({
						doGenerate: async () => ({
							usage: {
								inputTokens: 2,
								outputTokens: 1,
								totalTokens: 3,
							},
						}),
					});
					return { found: true };
				},
			}),
		};
		const provider = new MockLanguageModelV4({
			doStream: async () => firstStep("Partial answer"),
		});
		useModel(provider, 1, limitError());
		state.perCallUsage = true;
		try {
			await runWithAiCallPurpose("compaction", async () => {
				if (caller === "Direct stream-route activity") {
					await runTurn();
				} else {
					const { executeParlumeAgent } = await import(
						"../../parlume-agent"
					);
					await executeParlumeAgent({
						agent: {
							kind: "FABRIC_AGENT",
							enabledMcpConfigIds: [],
							workspaceIds: [],
							reasoningMode: "balanced",
						} as any,
						session: {
							id: "example-session",
							agentKind: "FABRIC_AGENT",
							agentInstanceSId: null,
							projectId: "example-project",
							organizationId: "example-org",
							userId: "example-user",
						},
						requesterUserId: "example-user",
						turnId: "example-turn",
						message: "What is on the roadmap?",
						voiceInstructions: "",
						knowledgeContext: "",
						history: [],
						gathered: Promise.resolve([
							{ mcpToolInfo: [] } as any,
							{ context: "", chunkCount: 0 },
						]),
					});
				}
			});
		} finally {
			state.perCallUsage = false;
		}
		// The turn-entry reset enforces isolation for tool work without an operation label.
		expect(seen).toEqual([undefined]);
		expect(state.usageRows).toHaveBeenCalledWith(
			expect.objectContaining({
				providerModelId: "example-main-model",
				callPurpose: "direct-main",
				inputTokens: 10,
				outputTokens: 5,
				featureKey:
					caller === "Direct stream-route activity"
						? "chat-agent"
						: "parlume",
			}),
		);
		expect(state.usageRows).toHaveBeenCalledWith(
			expect.objectContaining({
				providerModelId: "example-tool-model",
				callPurpose: undefined,
				featureKey: "code-index",
			}),
		);
		expect(currentAiCallPurpose()).toBeUndefined();
	},
);
