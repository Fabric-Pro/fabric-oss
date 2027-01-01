/**
 * `executeAgentTurn` and `previewAgentTurn` put a rolling Anthropic cache
 * breakpoint on each tool-loop step, only for models that take one and only
 * when tools are passed (Fizzy #3098).
 *
 * Boundaries mocked: the AI SDK stream, model lookup and the database, so the
 * real executors run and the `streamText` request is captured.
 */

import { AiUsageLimitExceededError } from "@repo/payments/lib/ai-usage-limit-error";
import type { ModelMessage } from "ai";
import { RetryError } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	streamText: vi.fn(),
	getAiModelWithSelection: vi.fn(),
	getAIModelWithMetadata: vi.fn(),
	analysis: vi.fn(),
	image: vi.fn(),
	speech: vi.fn(),
	resolveChatMediaAccess: vi.fn(),
}));

vi.mock("@repo/ai", async (original) => ({
	...(await original<typeof import("@repo/ai")>()),
	streamText: (...a: unknown[]) => mocks.streamText(...a),
	getAIModelWithMetadata: (...a: unknown[]) =>
		mocks.getAIModelWithMetadata(...a),
}));
vi.mock("@temporalio/activity", async (original) => ({
	...(await original<typeof import("@temporalio/activity")>()),
	Context: {
		current: () => ({ cancellationSignal: new AbortController().signal }),
	},
	heartbeat: vi.fn(),
}));
vi.mock("@repo/database", async (original) => ({
	...(await original<typeof import("@repo/database")>()),
	canCreateProjectStory: vi.fn(async () => false),
	loadProjectDatabricksKnowledgeBinding: async () => null,
	resolveChatMediaAccess: (...a: unknown[]) =>
		mocks.resolveChatMediaAccess(...a),
}));
vi.mock("../orchestrator/utils/model-selector", () => ({
	getAiModel: vi.fn(),
	getAiModelWithSelection: (...a: unknown[]) =>
		mocks.getAiModelWithSelection(...a),
}));
vi.mock("../lib/get-search-provider", () => ({
	resolveSearchProviderForTenant: async () => null,
}));
vi.mock("../fabric-ai", () => ({
	searchWebActivity: mocks.analysis,
	searchAndAnalyzeActivity: mocks.analysis,
	scrapeAndAnalyzeActivity: mocks.analysis,
}));
vi.mock("../image-generation", () => ({ generateImageActivity: mocks.image }));
vi.mock("../../lib/text-to-speech", () => ({
	synthesizeToolSpeech: mocks.speech,
}));

import {
	executeAgentTurn,
	previewAgentTurn,
} from "../agent-execution-core/agent-executor";

type PrepareStep = (options: { messages: ModelMessage[] }) => {
	messages?: ModelMessage[];
};

const STOP = new Error("captured streamText request");

const stepTwoMessages: ModelMessage[] = [
	{ role: "user", content: "PROMPT" },
	{
		role: "assistant",
		content: [
			{ type: "tool-call", toolCallId: "c1", toolName: "t", input: {} },
		],
	},
	{
		role: "tool",
		content: [
			{
				type: "tool-result",
				toolCallId: "c1",
				toolName: "t",
				output: { type: "text", value: "[]" },
			},
		],
	},
];

const turnInput = {
	systemPrompt: "Agent",
	userMessage: "Create a ticket",
	userId: "user-1",
	organizationId: "org-1",
	projectId: "project",
};

const runners = {
	executeAgentTurn: (extra: Record<string, unknown>) =>
		executeAgentTurn({ ...turnInput, ...extra } as never),
	previewAgentTurn: (extra: Record<string, unknown>) =>
		previewAgentTurn({
			systemPrompt: "Agent",
			userMessage: "Hi",
			userId: "user-1",
			organizationId: "org-1",
			...extra,
		} as never),
};

async function capture(
	run: (extra: Record<string, unknown>) => Promise<unknown>,
	provider: string,
	modelString: string,
	extra: Record<string, unknown>,
) {
	mocks.getAiModelWithSelection.mockResolvedValue({
		model: { id: modelString },
		provider,
		modelString,
	});
	mocks.getAIModelWithMetadata.mockResolvedValue({
		model: { id: modelString },
		metadata: { provider, modelString },
	});
	await run(extra).catch(() => undefined);
	return mocks.streamText.mock.calls[0][0] as {
		prepareStep?: PrepareStep;
		tools?: unknown;
	};
}

const withTools = { builtInToolNames: ["create-story"] };

describe("executeAgentTurn nested tool attribution", () => {
	beforeEach(() => {
		mocks.streamText.mockReset().mockImplementation(() => {
			throw STOP;
		});
		mocks.analysis
			.mockReset()
			.mockResolvedValue({ success: true, analysis: "Summary" });
		mocks.image
			.mockReset()
			.mockResolvedValue({ success: false, error: "fixture" });
		mocks.speech
			.mockReset()
			.mockResolvedValue({ ok: false, error: "fixture" });
		mocks.resolveChatMediaAccess.mockReset().mockResolvedValue("allow");
	});

	it("refuses a private peer imageRef before the activity downloads or calls the model", async () => {
		mocks.resolveChatMediaAccess.mockResolvedValueOnce("deny");

		const result = await runners.executeAgentTurn({
			imageRefs: [
				{
					storagePath: "org-1/chat-images/1794200000000-abc123xy.png",
					mimeType: "image/png",
					name: "private.png",
					accessUserId: "user-1",
				},
			],
		});

		expect(result).toMatchObject({ success: false });
		expect(mocks.resolveChatMediaAccess).toHaveBeenCalledWith({
			storageKey: "org-1/chat-images/1794200000000-abc123xy.png",
			userId: "user-1",
			organizationId: "org-1",
		});
		expect(mocks.streamText).not.toHaveBeenCalled();
	});

	it.each([
		{
			key: "create-images",
			name: "fabric_generate_image",
			mock: mocks.image,
			nested: true,
		},
		{
			key: "speech-generator",
			name: "fabric_text_to_speech",
			mock: mocks.speech,
			nested: true,
		},
		{
			key: "web-search",
			name: "fabric_search_and_analyze",
			mock: mocks.analysis,
			nested: false,
		},
		{
			key: "web-search",
			name: "fabric_scrape_and_analyze",
			mock: mocks.analysis,
			nested: false,
		},
	])(
		"attributes overridden $name to its actual parent run",
		async ({ key, name, mock, nested }) => {
			const call = await capture(
				runners.executeAgentTurn,
				"OPENAI",
				"example-model",
				{
					builtInToolNames: [key],
					frameId: "frame-example",
					workflowExecutionId: "execution-example",
				},
			);
			if (!call.tools || typeof call.tools !== "object") {
				throw new Error("Expected captured tools");
			}
			const selected = Object.getOwnPropertyDescriptor(
				call.tools,
				name,
			)?.value;
			if (!selected || typeof selected.execute !== "function") {
				throw new Error(`Missing tool executor: ${name}`);
			}
			await selected.execute(
				{
					prompt: "boat",
					text: "speech",
					query: "summary",
					url: "https://example.com",
					usageOrigin: { frameId: "spoofed" },
				},
				{ toolCallId: "call", messages: [], context: undefined },
			);
			expect(mock).toHaveBeenCalledOnce();
			const request = mock.mock.calls[0][0];
			expect(nested ? request.usageOrigin : request).toMatchObject({
				projectId: "project",
				frameId: "frame-example",
				workflowExecutionId: "execution-example",
			});
		},
	);

	it.each(["fabric_web_search", "fabric_search_and_analyze"])(
		"%s fetches the number of results the model asks for",
		async (name) => {
			const call = await capture(
				runners.executeAgentTurn,
				"OPENAI",
				"example-model",
				{ builtInToolNames: ["web-search"] },
			);
			const tools = call.tools as Record<
				string,
				{ execute: (args: unknown, options: unknown) => unknown }
			>;
			await tools[name].execute(
				{ query: "q", maxResults: 3 },
				{ toolCallId: "call", messages: [], context: undefined },
			);
			expect(mocks.analysis.mock.calls[0][0]).toMatchObject({
				question: "q",
				maxResults: 3,
			});
		},
	);
});

describe.each(Object.entries(runners))("%s prompt cache", (_name, run) => {
	beforeEach(() => {
		mocks.streamText.mockReset();
		mocks.streamText.mockImplementation(() => {
			throw STOP;
		});
		mocks.getAiModelWithSelection.mockReset();
		mocks.getAIModelWithMetadata.mockReset();
	});

	it.each([
		["selected", {}],
		["overridden", { model: "claude-haiku-5-5" }],
	])(
		"puts exactly one breakpoint on the last message with tools on Anthropic (%s model)",
		async (_label, extra) => {
			const call = await capture(
				run,
				"ANTHROPIC_DIRECT",
				"claude-haiku-5-5",
				{ ...withTools, ...extra },
			);
			expect(call.tools).toBeDefined();
			const { messages } =
				call.prepareStep?.({ messages: stepTwoMessages }) ?? {};
			expect(messages?.at(-1)?.providerOptions).toEqual({
				anthropic: { cacheControl: { type: "ephemeral" } },
			});
			expect(
				messages?.filter((m) => m.providerOptions !== undefined),
			).toHaveLength(1);
		},
	);

	it("adds no breakpoint on a provider that does not take one", async () => {
		const call = await capture(run, "OPENAI", "gpt-6.1", withTools);
		expect(call.prepareStep).toBeUndefined();
	});
});

describe("executeAgentTurn without tools", () => {
	it.each([undefined, "example-model"])(
		"preserves workflow attribution with model %s",
		async (model) => {
			mocks.streamText.mockReset();
			mocks.getAiModelWithSelection.mockReset();
			mocks.getAIModelWithMetadata.mockReset();
			mocks.streamText.mockImplementation(() => {
				throw STOP;
			});
			await capture(runners.executeAgentTurn, "OPENAI", "example-model", {
				model,
				workflowExecutionId: "execution-1",
				promptVersionId: "prompt-1",
				featureKey: "scheduled-agent-task",
				jobType: "workflow-builder",
			});
			const context = model
				? mocks.getAIModelWithMetadata.mock.calls[0][1]
				: mocks.getAiModelWithSelection.mock.calls[0][5];
			expect(context.callPurpose).toBeUndefined();
			expect(context).toMatchObject({
				workflowExecutionId: "execution-1",
				promptVersionId: "prompt-1",
				featureKey: "scheduled-agent-task",
			});
			if (model) {
				expect(context.jobType).toBe("workflow-builder");
			} else {
				expect(mocks.getAiModelWithSelection.mock.calls[0][4]).toBe(
					"workflow-builder",
				);
			}
		},
	);

	it("passes no tools, so no cache breakpoint is requested", async () => {
		mocks.streamText.mockReset();
		mocks.streamText.mockImplementation(() => {
			throw STOP;
		});
		const call = await capture(
			runners.executeAgentTurn,
			"ANTHROPIC_DIRECT",
			"claude-haiku-5-5",
			{ projectId: undefined },
		);
		expect(call.tools).toBeUndefined();
		expect(call.prepareStep).toBeUndefined();
	});
});

it("reports a wrapped frame tool refusal instead of a successful agent turn", async () => {
	const refusal = new AiUsageLimitExceededError({
		message: "Example limit exhausted",
		limitId: "example-limit",
		dimension: "TOKENS" as never,
		window: "MONTHLY" as never,
		used: 100n,
		max: 100n,
		manageLimitsUrl: "https://example.com/limits",
	});
	mocks.getAiModelWithSelection.mockResolvedValue({
		model: {},
		provider: "OPENAI",
		modelString: "example-model",
	});
	mocks.streamText.mockImplementation((options) => {
		options.onChunk({
			chunk: {
				type: "tool-error",
				error: new RetryError({
					message: "Retry refused",
					reason: "errorNotRetryable",
					errors: [refusal],
				}),
			},
		});
		return {
			text: Promise.resolve("Could not create frame."),
			usage: Promise.resolve({ inputTokens: 10, outputTokens: 5 }),
		};
	});
	await expect(
		runners.executeAgentTurn({ builtInToolNames: ["create-frames"] }),
	).resolves.toMatchObject({ success: false, error: refusal.message });
});
