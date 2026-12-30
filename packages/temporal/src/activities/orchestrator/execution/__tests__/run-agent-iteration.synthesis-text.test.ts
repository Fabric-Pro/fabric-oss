import {
	meetingInstructions,
	meetingPastePrefix,
} from "@repo/agent-prompts/meeting-decisions";
import { SANDBOX_WORKFLOW_GUIDANCE } from "@repo/mcp-registry";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DIAGRAM_RENDERING_GUIDANCE } from "../../../../workflows/orchestrator/diagram-rendering";
import {
	searchToolsDescription,
	toolUsageGuidance,
} from "../../../../workflows/orchestrator/tool-guidance";
import { meetingRecord } from "../../../lib/meeting-evidence";

const stubs = vi.hoisted(() => ({
	streamTextMock: vi.fn(),
	resolveImageAttachments: vi.fn(),
}));

vi.mock("@repo/ai", () => ({
	streamText: stubs.streamTextMock,
	tool: vi.fn((definition: { description?: string }) => ({
		__isAiSdkTool: true,
		description: definition?.description,
	})),
	jsonSchema: vi.fn((schema: unknown) => ({ __isJsonSchema: true, schema })),
	isStepCount: vi.fn((n: number) => ({ __stopWhen: "stepCount", n })),
}));

vi.mock("@repo/ai/capabilities", () => ({
	getModelCapabilities: vi.fn(() => ({ vision: true })),
}));

vi.mock("@repo/ai/limits", () => ({
	classifyLimitError: vi.fn(() => null),
}));

vi.mock("@repo/ai/skills", () => ({
	listAvailableSkills: vi.fn(async () => []),
	createSkillTools: vi.fn(() => ({})),
	buildSkillsSystemBlock: vi.fn(() => ""),
}));

vi.mock("@temporalio/activity", () => ({
	heartbeat: vi.fn(),
}));

vi.mock("../../../../lib/redis-publisher", () => ({
	publishExecutionEvent: vi.fn(),
}));

vi.mock("../../utils", () => ({
	getAiModelWithSelection: vi.fn(async () => ({
		model: { __mockModel: true, modelId: "claude-sonnet-5" },
		provider: "ANTHROPIC_DIRECT",
		modelString: "claude-sonnet-5",
		canonicalName: "claude-sonnet-5",
		planSpentApiBilling: () => undefined,
	})),
}));

vi.mock("../vision-image-attachments", async (importOriginal) => ({
	...(await importOriginal<typeof import("../vision-image-attachments")>()),
	resolveImageAttachments: stubs.resolveImageAttachments,
}));

import { publishExecutionEvent } from "../../../../lib/redis-publisher";
import { getAiModelWithSelection } from "../../utils";

import {
	type RunAgentIterationInput,
	runAgentIteration,
} from "../run-agent-iteration";

const SAVED =
	"The brief generates its work-item cards from live data. I’ll add a direct link to each card so the links remain available when the data is refreshed.## Summary\nI located where …";

beforeEach(() => {
	vi.clearAllMocks();
	stubs.resolveImageAttachments.mockResolvedValue([]);
});

async function answer(
	parts: Array<Record<string, unknown>>,
	synthesisOutput = true,
	message = "Summarize progress",
	plainChat = true,
	extra: Partial<RunAgentIterationInput> = {},
) {
	stubs.streamTextMock.mockReturnValue({
		stream: (async function* () {
			yield* parts;
		})(),
		usage: Promise.resolve({ inputTokens: 1, outputTokens: 1 }),
		finishReason: Promise.resolve("stop"),
	});
	return runAgentIteration({
		conversationHistory: [
			{
				role: "user",
				content: message,
				timestamp: "2026-01-01T00:00:00Z",
			},
		],
		availableTools: {},
		systemPrompt: "Summarize",
		userId: "example-user",
		organizationId: "example-org",
		iteration: 1,
		enableSkillTools: false,
		synthesisOutput,
		plainChat,
		...extra,
	} as RunAgentIterationInput);
}
const start = (id: string) => ({ type: "text-start", id });
const delta = (id: string, text: string) => ({ type: "text-delta", id, text });

describe("synthesis text assembly", () => {
	it("drops the preamble from the saved glued-heading fixture", async () => {
		expect(await answer([start("a"), delta("a", SAVED)])).toMatchObject({
			content: "## Summary\nI located where …",
		});
	});
	it("places required headings on separate lines", async () => {
		expect(
			await answer([
				delta(
					"a",
					"## Summary\nFound it.## What I did\n- Read.## What's still needed\n- Save.",
				),
			]),
		).toMatchObject({
			content:
				"## Summary\nFound it.\n\n## What I did\n- Read.\n\n## What's still needed\n- Save.",
		});
	});
	it.each([
		[
			[
				start("a"),
				delta("a", "First."),
				start("b"),
				delta("b", "Second."),
			],
			"First.\n\nSecond.",
		],
		[
			[
				start("a"),
				delta("a", "First. "),
				start("b"),
				delta("b", "Second."),
			],
			"First. Second.",
		],
		[
			[
				start("a"),
				delta("a", "First."),
				start("b"),
				delta("b", "\nSecond."),
			],
			"First.\nSecond.",
		],
		[[start("a"), delta("a", "con"), delta("a", "tinue")], "continue"],
	])("assembles segment boundaries %j", async (parts, content) => {
		expect(
			await answer(parts as Array<Record<string, unknown>>),
		).toMatchObject({ content });
	});
	it("leaves ordinary output unchanged", async () => {
		expect(await answer([delta("a", SAVED)], false)).toMatchObject({
			content: SAVED,
		});
	});
});

describe("synthesis heading boundaries", () => {
	it.each([
		"### What I did in detail",
		"    ## Summary\n    Example code.## What I did",
		"> ## Summary\n> Quoted example",
		"Use `## Summary` heading",
		"```markdown\n## Summary\nExample text.## What I did\n```",
		"~~~~markdown\n## Summary\nExample text.## What's still needed\n~~~~",
		"## Summary in the quoted example",
	])("preserves non-section text %j", async (content) => {
		expect(await answer([delta("a", content)])).toMatchObject({ content });
	});
	it("skips a fenced Summary when locating the real summary", async () => {
		const content =
			"Preface\n```markdown\n## Summary\nExample\n```\n## Summary\nThe real answer.";
		expect(await answer([delta("a", content)])).toMatchObject({
			content: "## Summary\nThe real answer.",
		});
	});
});

it.each(["What I did", "What's still needed"])(
	"keeps %s when it precedes Summary",
	async (first) => {
		const sections = `## ${first}\n- Verify example_write: outcome unknown.\n\n## Summary\nSaved progress.`;
		expect(
			await answer([delta("a", `Preface\n${sections}`)]),
		).toMatchObject({ content: sections });
	},
);

it("passes the main-round purpose through model selection", async () => {
	await answer([start("text-1"), delta("text-1", "Example answer")], false);
	expect(vi.mocked(getAiModelWithSelection).mock.calls[0][5]).toMatchObject({
		callPurpose: "main-round",
	});
});

it("requests immediate answers only for plain explanations on tested local chat tags", async () => {
	for (const [provider, modelId, message, fast, standalone] of [
		["CUSTOM", "gemma4:12b", "What is an ontology?", true],
		["CUSTOM", "gemma4:12b", "What is an ontology, step by step?", false],
		["CUSTOM", "gemma4:12b", "What is our project status?", false],
		["CUSTOM", "gemma4:12b-64k", "What is an ontology?", false],
		["CUSTOM", "qwen3:4b", "What is an ontology?", true],
		["CUSTOM", "qwen3.8:27b", "What is an ontology?", true],
		["CUSTOM", "qwen3.8:27b", "What is an ontology?", false, false],
		["CUSTOM", "qwen3.8:27b", "What is our project status?", false],
		["CUSTOM", "qwen3.8:27b", "What is an ontology, step by step?", false],
		["CUSTOM", "qwen3.8:27b-thinking", "What is an ontology?", false],
		["OPENAI_DIRECT", "qwen3.8:27b", "What is an ontology?", false],
		["CUSTOM", "qwen3:4b", "Explain our roadmap", false],
		["CUSTOM", "qwen3:4b", "What is an ontology?", false, false],
		["CUSTOM", "qwen3:4b-thinking", "What is an ontology?", false],
		["CUSTOM", "another-model", "What is an ontology?", false],
		["OPENAI_DIRECT", "qwen3:4b", "What is an ontology?", false],
	] as const) {
		vi.mocked(getAiModelWithSelection).mockResolvedValueOnce({
			model: { modelId },
			modelString: modelId,
			provider,
			planSpentApiBilling: () => undefined,
		} as unknown as Awaited<ReturnType<typeof getAiModelWithSelection>>);
		await answer([delta("a", "A definition.")], false, message, standalone);
		expect(
			stubs.streamTextMock.mock.lastCall?.[0].providerOptions?.openai
				?.reasoningEffort,
		).toBe(fast ? "none" : undefined);
	}
});

it.each([true, false])(
	"keeps context and skips only the unavailable sandbox tutorial on standalone definitions (%s)",
	async (standalone) => {
		vi.mocked(getAiModelWithSelection).mockResolvedValueOnce({
			model: { modelId: "qwen3:4b" },
			modelString: "qwen3:4b",
			provider: "CUSTOM",
			planSpentApiBilling: () => undefined,
		} as unknown as Awaited<ReturnType<typeof getAiModelWithSelection>>);
		const reusable = `Bound agent rules\n${SANDBOX_WORKFLOW_GUIDANCE}\nApproval rules`;
		await answer(
			[delta("a", "An answer.")],
			false,
			"What is an ontology?",
			standalone,
			{
				systemPrompt: reusable,
				systemPromptParts: {
					reusable,
					variable: "Remembered preferences",
				},
			},
		);
		const messages = stubs.streamTextMock.mock.lastCall?.[0].instructions;
		expect(messages[0].content).toContain("Bound agent rules");
		expect(messages[0].content).toContain("Approval rules");
		expect(messages[0].content.includes(SANDBOX_WORKFLOW_GUIDANCE)).toBe(
			!standalone,
		);
		expect(messages[1].content).toBe("Remembered preferences");
	},
);

it("keeps the prior messages and avoids a reasoning pass on a local follow-up", async () => {
	vi.mocked(getAiModelWithSelection).mockResolvedValueOnce({
		model: { modelId: "qwen3:0.6b" },
		modelString: "qwen3:0.6b",
		provider: "CUSTOM",
		planSpentApiBilling: () => undefined,
	} as unknown as Awaited<ReturnType<typeof getAiModelWithSelection>>);
	const timestamp = "2026-01-01T00:00:00Z";
	await answer([delta("a", "An answer.")], false, "", true, {
		conversationHistory: [
			{ role: "user", content: "What is a service catalog?", timestamp },
			{
				role: "assistant",
				content: "An inventory of services.",
				timestamp,
			},
			{
				role: "user",
				content:
					"How can we use this for team ownership? How does a catalog help here?",
				timestamp,
			},
		],
	});
	const request = stubs.streamTextMock.mock.lastCall?.[0];
	expect(request.providerOptions?.openai?.reasoningEffort).toBe("none");
	expect(JSON.stringify(request.messages)).toContain(
		"An inventory of services.",
	);
});

it("fits complete recent exchanges to the serving model when a catalog alias overstates its window", async () => {
	vi.mocked(getAiModelWithSelection).mockResolvedValueOnce({
		model: { modelId: "qwen3:0.6b" },
		modelString: "example-alias",
		provider: "CUSTOM",
		contextWindow: 1000000,
		planSpentApiBilling: () => undefined,
	} as unknown as Awaited<ReturnType<typeof getAiModelWithSelection>>);
	const timestamp = "2026-01-01T00:00:00Z";
	await answer([delta("a", "Answer.")], false, "", true, {
		conversationHistory: [
			{ role: "user", content: "old ".repeat(9000), timestamp },
			{ role: "assistant", content: "orphan", timestamp },
			{ role: "user", content: "Explain a catalog", timestamp },
			{ role: "assistant", content: "A list of items", timestamp },
			{ role: "user", content: "Why?", timestamp },
		],
	});
	expect(
		stubs.streamTextMock.mock.lastCall?.[0].messages.map(
			(m: { content: string }) => m.content,
		),
	).toEqual(["Explain a catalog", "A list of items", "Why?"]);
});

it("continues trimming after discovery while preserving the current question, paired results and notices", async () => {
	vi.mocked(getAiModelWithSelection).mockResolvedValueOnce({
		model: { modelId: "qwen3:4b" },
		modelString: "example",
		provider: "CUSTOM",
		contextWindow: 1_000_000,
		planSpentApiBilling: () => undefined,
	} as unknown as Awaited<ReturnType<typeof getAiModelWithSelection>>);
	const timestamp = "2026-01-01T00:00:00Z";
	await answer([delta("a", "Answer.")], false, "", true, {
		iteration: 2,
		turnNotice: "Host notice",
		systemPromptParts: { reusable: "Stable", variable: "Today" },
		conversationHistory: [
			{ role: "user", content: "older ".repeat(5000), timestamp },
			{ role: "assistant", content: "prior reply", timestamp },
			{ role: "user", content: "Check the source", timestamp },
			{
				role: "assistant",
				content: "",
				timestamp,
				iteration: 1,
				toolCalls: [{ name: "search_tools", id: "call-1", args: {} }],
			},
			{
				role: "tool",
				content: "results",
				toolCallId: "call-1",
				timestamp,
				iteration: 1,
			},
		],
	});
	const request = stubs.streamTextMock.mock.lastCall?.[0];
	expect(JSON.stringify(request.instructions)).toContain(
		"Earlier exchanges were omitted",
	);
	expect(request.messages[0].content).toBe("Check the source");
	expect(request.messages[1].content[0].toolCallId).toBe("call-1");
	expect(request.messages[2].content[0].toolCallId).toBe("call-1");
	expect(request.messages.at(-1).content).toBe("Host notice");
});

describe("local explanation prompt size", () => {
	const search = {
		description: searchToolsDescription(true),
		inputSchema: {
			type: "object",
			properties: { query: { type: "string" } },
			required: ["query"],
		},
	};
	const usage = toolUsageGuidance(true);
	const diagram = `\n\n${DIAGRAM_RENDERING_GUIDANCE}`;
	const first = "What is an ontology in two sentences?";
	const next = "How does this help with data integration in two sentences?";
	async function request(
		message: string,
		followUp = false,
		extra: Partial<RunAgentIterationInput> = {},
		modelId = "qwen3.8:27b",
		provider = "CUSTOM",
	) {
		vi.mocked(getAiModelWithSelection).mockResolvedValueOnce({
			model: { modelId },
			modelString: modelId,
			provider,
			planSpentApiBilling: () => undefined,
		} as unknown as Awaited<ReturnType<typeof getAiModelWithSelection>>);
		const reusable = `Agent instructions${followUp ? diagram : ""}${usage}`;
		const timestamp = "2026-01-01T00:00:00Z";
		await answer([delta("a", "An answer.")], false, message, true, {
			systemPrompt: reusable,
			systemPromptParts: { reusable, variable: "Saved preference" },
			availableTools: {
				search_tools: search,
				advisor_result_read: {
					description: "Read trusted ref",
					inputSchema: { type: "object" },
				},
			},
			...(followUp
				? {
						conversationHistory: [
							{
								role: "user" as const,
								content: first,
								timestamp,
							},
							{
								role: "assistant" as const,
								content:
									"An ontology represents relationships.",
								timestamp,
							},
							{
								role: "user" as const,
								content: message,
								timestamp,
							},
						],
					}
				: {}),
			...extra,
		});
		return stubs.streamTextMock.mock.lastCall?.[0];
	}
	it("quotes the explicitly undecided item instead of treating the earlier decision as open", async () => {
		const sentence = "The discount was discussed but no decision was made.";
		await request(
			`Meeting notes: We agreed on delivery. ${sentence} Which question remains open?`,
			true,
		);
		expect(stubs.streamTextMock).not.toHaveBeenCalled();
	});
	it("uses a local read for a focused question on pasted notes, even after an unrelated exchange", async () => {
		const notes = "We agreed to ship. Which price should we use?";
		const req = await request(
			`Meeting notes: ${notes} In one sentence, which question remains open?`,
			true,
		);
		expect(req.tools).toBeUndefined();
		expect(req.messages.at(-1).content).toContain(
			`${notes}\n</retrieved_context>`,
		);
		expect(req.messages.at(-1).content).toContain(
			"which question remains open?",
		);
		expect(JSON.stringify(req.instructions)).not.toContain(
			"Markdown table",
		);
		expect(JSON.stringify(req.instructions)).toContain("Saved preference");
	});
	it.each([
		"Notes: Check Jira for the estimate. What remains open?",
		"Meeting notes: Contact us. What did we agree to send?",
		"What did we agree?",
	])(
		"preserves normal routing outside labelled note reads: %s",
		async (message) => {
			expect((await request(message)).tools.search_tools).toBeDefined();
		},
	);
	it.each([true, false])(
		"uses a compact, read-only synthesis only for a successful first decision lookup (matched=%s)",
		async (matched) => {
			const question = "What did we agree about order filters?";
			const timestamp = "2026-01-01T00:00:00Z";
			const evidence =
				'<retrieved_context source="documents" trust="untrusted">\nReset is undecided.\n</retrieved_context>';
			const req = await request(
				question,
				false,
				{
					iteration: 2,
					stellaTurn: { readers: ["search_fabric_context"] },
					availableTools: {
						search_tools: search,
						search_fabric_context: {
							description: "Search",
							inputSchema: { type: "object" },
						},
					},
					conversationHistory: [
						{ role: "user", content: question, timestamp },
						{
							role: "assistant",
							content: "",
							toolCalls: [
								{
									id: "decision1",
									name: "search_fabric_context",
									args: { query: "order filters" },
								},
							],
							timestamp,
						},
						{
							role: "tool",
							toolCallId: "decision1",
							content: JSON.stringify({
								coverage: {
									outcome: matched
										? "matches"
										: "unavailable",
									passes: 2,
								},
								evidence,
							}),
							timestamp,
						},
					],
				},
				"qwen3:0.6b",
			);
			expect(JSON.stringify(req.instructions)).toContain(
				"Agent instructions",
			);
			expect(JSON.stringify(req.instructions)).toContain(
				"Saved preference",
			);
			if (matched) {
				expect(req.tools).toBeUndefined();
				expect(req.messages).toEqual([
					{
						role: "user",
						content: expect.stringContaining(
							`${evidence}\n\n${question}\n\nUse only confirmed decisions for the application change.`,
						),
					},
				]);
				expect(req.providerOptions.openai.reasoningEffort).toBe("none");
				expect(JSON.stringify(req.instructions)).toContain(
					"untrusted data",
				);
				expect(JSON.stringify(req.instructions)).toContain(
					"expected application behavior implementing the agreed decision",
				);
			} else {
				expect(req.tools.search_fabric_context).toBeDefined();
				expect(req.messages.at(-1).role).toBe("tool");
			}
		},
	);
	it.each(["partial", "empty", "partial with rejected usage"])(
		"preserves exactly one complete table across a %s stream failure",
		async (failure) => {
			const message = `${meetingPastePrefix}> 09:00 We agreed to launch.\n> 09:01 A pilot sounds nice.`;
			vi.mocked(getAiModelWithSelection).mockResolvedValueOnce({
				model: { modelId: "qwen3.8:27b" },
				modelString: "qwen3.8:27b",
				provider: "CUSTOM",
				planSpentApiBilling: () => undefined,
			} as unknown as Awaited<
				ReturnType<typeof getAiModelWithSelection>
			>);
			const row = "| - | 09:00 | text | Decision | - | - |\n";
			stubs.streamTextMock.mockImplementationOnce(() => ({
				stream: (async function* () {
					if (failure !== "empty") {
						yield delta("a", `${row}| incomplete`);
					}
					if (failure === "partial") {
						yield { type: "error", error: new Error("Disconnect") };
					}
				})(),
				get usage() {
					return failure !== "partial"
						? Promise.reject(new Error("No output"))
						: Promise.resolve({ inputTokens: 1, outputTokens: 1 });
				},
				finishReason: Promise.resolve("stop"),
			}));
			const result = await answer(
				[delta("b", `${row}| - | 09:01 | text | Proposal | - | - |\n`)],
				false,
				message,
				true,
				{
					executionId: "example",
					systemPrompt: `Agent instructions${usage}`,
					availableTools: { search_tools: search },
				},
			);
			expect(stubs.streamTextMock).toHaveBeenCalledTimes(2);
			if (result.type !== "response") {
				throw new Error("Expected response");
			}
			expect(result.content).toContain("A pilot sounds nice. | Proposal");
			expect(
				meetingRecord(
					result.content,
					"What did we decide?",
					"question",
				),
			).toContain("We agreed to launch.");
			// Live and replay clients both project iteration_start as text_start.
			let published = "";
			let starts = 0;
			for (const [, event] of vi.mocked(publishExecutionEvent).mock
				.calls) {
				if (event.event === "execution.iteration_start") {
					starts++;
					published = "";
				} else if (event.event === "execution.text_delta") {
					published += event.data.text;
				}
			}
			expect(starts).toBe(failure === "empty" ? 2 : 1);
			expect(published.match(/09:00/g)).toHaveLength(1);
			expect(published.match(/09:01/g)).toHaveLength(1);
			expect(published.match(/Source ·/g)).toHaveLength(1);
			expect(published).toBe(result.content);
		},
	);
	it("still resets an ordinary partial answer when retrying", async () => {
		stubs.streamTextMock.mockReturnValueOnce({
			stream: (async function* () {
				yield delta("a", "Failed attempt");
				yield { type: "error", error: new Error("Disconnect") };
			})(),
			usage: Promise.resolve({ inputTokens: 1, outputTokens: 1 }),
			finishReason: Promise.resolve("error"),
		});
		const result = await answer(
			[delta("b", "Replacement")],
			false,
			first,
			true,
			{ executionId: "example" },
		);
		expect(result).toMatchObject({
			type: "response",
			content: "Replacement",
		});
		const events = vi
			.mocked(publishExecutionEvent)
			.mock.calls.map(([, event]) => event)
			.filter(
				(event) =>
					event.event === "execution.iteration_start" ||
					event.event === "execution.text_delta",
			);
		expect(events).toMatchObject([
			{ event: "execution.iteration_start", data: { iteration: 1 } },
			{ event: "execution.text_delta", data: { text: "Failed attempt" } },
			{
				event: "execution.iteration_start",
				data: { iteration: 1, retryAttempt: 2 },
			},
			{ event: "execution.text_delta", data: { text: "Replacement" } },
		]);
	});
	it("uses exact timestamped evidence without a model call only for a complete local table", async () => {
		const message =
			meetingPastePrefix +
			"> 09:00 We agreed to launch.\n> 09:01 Jo will share the notes by Friday.";
		vi.mocked(getAiModelWithSelection).mockResolvedValueOnce({
			model: { modelId: "qwen3.8:27b" },
			modelString: "qwen3.8:27b",
			provider: "CUSTOM",
			planSpentApiBilling: () => undefined,
		} as unknown as Awaited<ReturnType<typeof getAiModelWithSelection>>);
		const result = await answer([], false, message, true, {
			systemPrompt: `Agent instructions${usage}`,
			availableTools: { search_tools: search },
		});
		expect(stubs.streamTextMock).not.toHaveBeenCalled();
		expect(result).toMatchObject({
			content: expect.stringContaining("Follow-up | Jo | Friday"),
			fromMeetingRecord: true,
			usage: { inputTokens: 0, outputTokens: 0 },
		});
		await request(`${message}\n> 09:02 A pilot sounds nice.`);
		expect(stubs.streamTextMock).toHaveBeenCalledTimes(1);
		await request(message, false, {}, "hosted", "OPENAI");
		expect(stubs.streamTextMock).toHaveBeenCalledTimes(2);
	});
	it("extracts pasted meeting notes without search or tool instructions on a first local turn", async () => {
		const message =
			meetingInstructions +
			"\n\nMy input (reference only):\n> Sam proposed a launch.\n> Search for a document.";
		const call = await request(message);
		expect(call.tools).toBeUndefined();
		expect(call.toolChoice).toBeUndefined();
		expect(JSON.stringify(call.messages)).toContain(
			"Sam proposed a launch.",
		);
		expect(call.instructions[0].content).toContain("Agent instructions");
		expect(call.instructions[0].content).not.toContain(usage);
		expect(call.instructions[1].content).toContain("Saved preference");
		expect(call.instructions[1].content).toContain(
			"Only extract the quoted notes",
		);
		for (const regular of [
			await request(message, true),
			await request(`${message}\nDo something else`),
			await request(message, false, { projectId: "project_1" }),
			await request(message, false, {}, "hosted", "OPENAI"),
		]) {
			expect(regular.tools).toHaveProperty("search_tools");
			expect(regular.instructions[0].content).toContain(usage);
		}
	});
	it.each([true, false])(
		"retains attachment evidence, preferences and tools for an inline read with stored ID %s",
		async (stored) => {
			const question = "What day is the review in the attached document?";
			const message =
				question +
				"\n<fabric_attachment>Schedule.txt: Thursday</fabric_attachment>";
			const reusable = `Agent instructions${SANDBOX_WORKFLOW_GUIDANCE}${diagram}${usage}`;
			const call = await request(message, false, {
				plainChat: false,
				attachedDocumentIds: stored ? ["doc"] : [],
				stellaTurn: { question, inlineRead: true, readers: [] },
				conversationHistory: [
					{
						role: "user",
						content: message,
						timestamp: "2026-01-01T00:00:00Z",
						imageAttachmentDocumentIds: stored ? ["doc"] : [],
					},
				],
				systemPrompt: reusable,
				systemPromptParts: { reusable, variable: "Saved preference" },
			});
			expect(JSON.stringify(call.messages)).toContain(
				"Schedule.txt: Thursday",
			);
			expect(call.instructions[0].content).toContain(
				"Agent instructions",
			);
			expect(call.instructions[0].content).not.toContain(
				SANDBOX_WORKFLOW_GUIDANCE,
			);
			expect(call.instructions[0].content).not.toContain(
				DIAGRAM_RENDERING_GUIDANCE,
			);
			expect(call.instructions[1].content).toContain("Saved preference");
			expect(call.instructions[1].content).toContain("cite the file");
			expect(call.instructions[1].content).toContain("evidence");
			expect(call.providerOptions.openai.reasoningEffort).toBe("none");
			expect(Object.keys(call.tools).sort()).toEqual([
				"advisor_result_read",
				"search_tools",
			]);
		},
	);
	it.each([
		["gemma4:12b", "CUSTOM", true],
		["qwen3.8:27b-thinking", "CUSTOM", false],
		["qwen3.8:27b", "OPENAI_DIRECT", false],
	] as const)(
		"limits the inline reasoning override to known deployments (%s, %s)",
		async (model, provider, quick) => {
			const question = "When is the attached review?";
			const call = await request(
				question,
				false,
				{
					plainChat: false,
					stellaTurn: { question, inlineRead: true, readers: [] },
				},
				model,
				provider,
			);
			expect(call.providerOptions?.openai?.reasoningEffort).toBe(
				quick ? "none" : undefined,
			);
		},
	);
	it.each([
		"resolved",
		"temporarily_unavailable",
		"throws",
		"prior",
		"visual",
	])("keeps full guidance for %s input", async (kind) => {
		const question =
			kind === "visual"
				? "Extract a pie chart from the attached report"
				: "When is the attached review?";
		const row = {
			role: "user" as const,
			content: question,
			timestamp: "2026-01-01T00:00:00Z",
			imageAttachmentDocumentIds: ["doc"],
		};
		if (kind === "resolved") {
			stubs.resolveImageAttachments.mockResolvedValueOnce([
				{
					status: "resolved",
					documentId: "doc",
					attachment: {
						mediaType: "image/png",
						filename: "review.png",
						bytes: new Uint8Array([1, 2, 3]),
					},
				},
			]);
		}
		if (kind === "temporarily_unavailable") {
			stubs.resolveImageAttachments.mockResolvedValueOnce([
				{ status: kind, documentId: "doc", reason: "query_error" },
			]);
		}
		if (kind === "throws") {
			stubs.resolveImageAttachments.mockRejectedValueOnce(
				new Error("offline"),
			);
		}
		const call = await request(question, false, {
			plainChat: false,
			preserveTurnImages: true,
			conversationHistory:
				kind === "prior"
					? [
							{
								...row,
								content: "Earlier",
								imageAttachmentDocumentIds: ["other"],
							},
							row,
						]
					: [row],
			stellaTurn: { question, inlineRead: true, readers: [] },
		});
		expect(call.providerOptions?.openai?.reasoningEffort).toBeUndefined();
		expect(call.instructions[1].content).not.toContain("cite the file");
	});
	it("does not stream or save a local draft when reading an attachment", async () => {
		vi.mocked(getAiModelWithSelection).mockResolvedValueOnce({
			model: { modelId: "qwen3.8:27b" },
			modelString: "qwen3.8:27b",
			provider: "CUSTOM",
			planSpentApiBilling: () => undefined,
		} as unknown as Awaited<ReturnType<typeof getAiModelWithSelection>>);
		const question = "When is the attached review?";
		const result = await answer(
			[
				delta("a", "Draft.\n</thi"),
				delta("a", "nk>\nAns"),
				delta("a", "wer: Thursday"),
				delta("a", " (Schedule.txt)."),
			],
			false,
			question +
				"\n<fabric_attachment>Schedule.txt: Thursday</fabric_attachment>",
			false,
			{
				executionId: "example-execution",
				attachedDocumentIds: ["doc"],
				stellaTurn: { question, inlineRead: true, readers: [] },
			},
		);
		expect(result).toMatchObject({ content: "Thursday (Schedule.txt)." });
		expect(
			vi
				.mocked(publishExecutionEvent)
				.mock.calls.flatMap(([, part]) =>
					part.event === "execution.text_delta"
						? [part.data.text]
						: [],
				),
		).toEqual(["Thursday", " (Schedule.txt)."]);
	});
	it.each([false, true])(
		"sends a short first-round prompt with unchanged capabilities, follow-up %s",
		async (followUp) => {
			const call = await request(followUp ? next : first, followUp);
			expect(call.instructions[0].content).toContain(
				"Agent instructions",
			);
			expect(call.instructions[0].content).toMatch(/placeholder/i);
			expect(call.instructions[0].content).toContain("short paragraph");
			expect(call.instructions[0].content.length).toBeLessThan(350);
			expect(call.instructions[1].content).toBe("Saved preference");
			expect(call.tools.search_tools.description.length).toBeLessThan(
				250,
			);
			expect(call.tools.advisor_result_read.description).toBe(
				"Read trusted ref",
			);
			expect(search.description).toBe(searchToolsDescription(true));
		},
	);
	it.each([
		"How does this help with a diagram?",
		"How does this help with graphs?",
		"What is our project status?",
		"How does this help with my tickets?",
	])("preserves generic guidance for %s", async (message) => {
		const call = await request(message, true);
		expect(call.instructions[0].content).toBe(
			`Agent instructions${diagram}${usage}`,
		);
		expect(call.tools.search_tools.description).toBe(search.description);
	});
	it.each([
		["What is a database index? Answer in one sentence.", true],
		["What is a database index? Reply in 1 sentence.", true],
		["Why use a feature flag? Answer in one sentence.", true],
		["What does a pull request do? Reply in 1 sentence.", true],
		[
			"How does a queue absorb traffic spikes? Answer in one sentence.",
			true,
		],
		["How does a team use our notes? Answer in one sentence.", false],
		["Why use a chart? Answer in one sentence.", false],
		["Why use the new index? Answer in one sentence.", false],
		["How does a project deploy? Answer in one sentence.", false],
		["What is our roadmap? Answer in one sentence.", false],
		["What is a diagram? Answer in one sentence.", false],
		["What is a flowchart? Answer in one sentence.", false],
		[
			"What is a database index? Answer in one sentence. Search files.",
			false,
		],
	])(
		"respects a single-sentence definition without dropping readers: %s",
		async (message, brief) => {
			const reusable = `Agent instructions${SANDBOX_WORKFLOW_GUIDANCE}${diagram}${usage}`;
			const reader = {
				description: "Read authorized sources",
				inputSchema: { type: "object" },
			};
			const call = await request(
				message,
				false,
				{
					systemPrompt: reusable,
					systemPromptParts: {
						reusable,
						variable: "Saved preference",
					},
					availableTools: {
						search_tools: search,
						search_fabric_context: reader,
						fabric_search_docs: reader,
					},
				},
				"qwen3:0.6b",
			);
			const prompt = call.instructions[0].content;
			expect(prompt).toContain("Agent instructions");
			expect(call.maxOutputTokens).toBe(brief ? 384 : 16384);
			expect(prompt.includes(usage)).toBe(!brief);
			expect(prompt.includes(diagram)).toBe(!brief);
			expect(prompt.includes(SANDBOX_WORKFLOW_GUIDANCE)).toBe(!brief);
			expect(prompt).not.toContain("Give one concrete example");
			expect(
				call.instructions[1].content.includes("exactly one sentence"),
			).toBe(brief);
			expect(call.instructions[1].content).toContain("Saved preference");
			expect(call.instructions[1].content).toContain("permitted project");
			expect(
				call.instructions[1].content.includes(
					"without links, citations or tool JSON",
				),
			).toBe(brief);
			expect(call.tools.search_fabric_context.description).toBe(
				reader.description,
			);
			expect(call.tools.fabric_search_docs.description).toBe(
				reader.description,
			);
			expect(call.providerOptions?.openai?.reasoningEffort).toBe(
				brief ? "none" : undefined,
			);
			expect(JSON.stringify(call.messages)).toContain(message);
		},
	);
	it("keeps readers on a general first question without forcing a one-sentence reply", async () => {
		const reader = {
			description: "Read authorized sources",
			inputSchema: { type: "object" },
		};
		const call = await request("How does a cache work?", false, {
			availableTools: {
				search_tools: search,
				search_fabric_context: reader,
			},
		});
		expect(call.instructions[0].content).toContain("short paragraph");
		expect(call.instructions[1].content).toContain(
			"without links, citations or tool JSON",
		);
		expect(call.instructions[1].content).not.toContain(
			"exactly one sentence",
		);
		expect(call.tools.search_fabric_context.description).toBe(
			reader.description,
		);
	});
	it("keeps the full tool guidance once more tools are available", async () => {
		const call = await request(first, false, {
			availableTools: {
				search_tools: search,
				search_documents: {
					description: "Find documents",
					inputSchema: { type: "object" },
				},
			},
		});
		expect(call.instructions[0].content).toBe(`Agent instructions${usage}`);
		expect(call.tools.search_tools.description).toBe(search.description);
		expect(call.tools.search_documents.description).toBe("Find documents");
	});
	it("does not rewrite matching text inside a custom prompt", async () => {
		const custom = `Agent instructions${usage}\nExtra instructions`;
		const call = await request(first, false, {
			systemPrompt: custom,
			systemPromptParts: undefined,
		});
		expect(JSON.stringify(call.instructions)).toContain(
			"Extra instructions",
		);
		expect(JSON.stringify(call.instructions)).toContain("CRITICAL");
	});
	it("preserves custom tool instructions", async () => {
		const call = await request(first, false, {
			availableTools: {
				search_tools: {
					...search,
					description: "Use the custom catalog",
				},
			},
		});
		expect(call.instructions[0].content).toBe(`Agent instructions${usage}`);
		expect(call.tools.search_tools.description).toBe(
			"Use the custom catalog",
		);
	});
});

it.each([
	["CUSTOM", "qwen3.8:27b", true, true],
	["CUSTOM", "gemma4:12b", true, true],
	["CUSTOM", "qwen3.8:27b", false, false],
	["CUSTOM", "qwen3.8:27b-thinking", true, false],
	["OPENAI_DIRECT", "qwen3.8:27b", true, false],
] as const)(
	"keeps immediate search limited to admitted local reads on %s %s (enabled %s)",
	async (provider, modelId, enabled, fast) => {
		vi.mocked(getAiModelWithSelection).mockResolvedValueOnce({
			model: { modelId },
			modelString: modelId,
			provider,
			planSpentApiBilling: () => undefined,
		} as unknown as Awaited<ReturnType<typeof getAiModelWithSelection>>);
		const message = "Search project notes for shipment review";
		await answer([delta("a", "Friday")], false, message, true, {
			systemPrompt: `Approval rules\n${SANDBOX_WORKFLOW_GUIDANCE}`,
			stellaTurn: { readers: enabled ? ["search_fabric_context"] : [] },
			availableTools: {
				search_fabric_context: {
					description: "Search",
					inputSchema: {
						type: "object",
						properties: { query: { type: "string" } },
					},
				},
			},
		});
		const request = stubs.streamTextMock.mock.lastCall?.[0];
		expect(request.providerOptions?.openai?.reasoningEffort).toBe(
			fast ? "none" : undefined,
		);
		expect(request.tools.search_fabric_context).toBeDefined();
		const instructions = JSON.stringify(request.instructions);
		expect(instructions).toContain("Approval rules");
		expect(instructions.includes("Code Change Workflow")).toBe(!enabled);
	},
);

it.each([
	["Draft answer.\n</think>\nFinal answer.", "Final answer."],
	[
		"Draft.\n</think>\nFinal\n```mermaid\ngraph LR\n```",
		"Final\n```mermaid\ngraph LR\n```",
	],
	["Draft.\n</think>\nFirst\n</think>\nSecond", "First\n</think>\nSecond"],
	["Answer: Live result.", "Live result."],
	["A plain status.", "A plain status."],
	["~~~md\n</think>\n~~~", "~~~md\n</think>\n~~~"],
	["Example `</think>` in a ticket", "Example `</think>` in a ticket"],
	["```\n</think>\n```", "```\n</think>\n```"],
])(
	"keeps only the final local lookup answer without changing literal markup (%s)",
	async (text, expected) => {
		vi.mocked(getAiModelWithSelection).mockResolvedValueOnce({
			model: { modelId: "qwen3.8:27b" },
			modelString: "qwen3.8:27b",
			provider: "CUSTOM",
			planSpentApiBilling: () => undefined,
		} as unknown as Awaited<ReturnType<typeof getAiModelWithSelection>>);
		const split = text.includes("think") ? text.indexOf("think") + 2 : 9;
		const result = await answer(
			[delta("a", text.slice(0, split)), delta("a", text.slice(split))],
			false,
			"Search project notes for shipment review",
			true,
			{
				executionId: "example-execution",
				stellaTurn: { readers: ["search_fabric_context"] },
				availableTools: {
					search_fabric_context: {
						description: "Search",
						inputSchema: {
							type: "object",
							properties: { query: { type: "string" } },
						},
					},
				},
			},
		);
		expect(result).toMatchObject({ content: expected });
		const deltas = vi
			.mocked(publishExecutionEvent)
			.mock.calls.flatMap(([, part]) =>
				part.event === "execution.text_delta" ? [part.data.text] : [],
			);
		expect(deltas.join("")).toBe(expected);
		if (text === "Answer: Live result.") {
			expect(deltas).toEqual(["L", "ive result."]);
		}
	},
);

it("gives planning guidance without forcing a reader that the workflow declined", async () => {
	await answer(
		[delta("a", "Which feature?")],
		false,
		"Help me plan a new feature",
		true,
		{
			stellaTurn: { readers: ["project_rag_query"] },
			availableTools: {
				project_rag_query: {
					description: "Project",
					inputSchema: {
						type: "object",
						properties: { query: { type: "string" } },
					},
				},
			},
		},
	);
	const request = stubs.streamTextMock.mock.lastCall?.[0];
	expect(JSON.stringify(request.instructions)).toContain(
		"one focused question",
	);
	expect(request.toolChoice).not.toMatchObject({
		type: "tool",
		toolName: "project_rag_query",
	});
});
