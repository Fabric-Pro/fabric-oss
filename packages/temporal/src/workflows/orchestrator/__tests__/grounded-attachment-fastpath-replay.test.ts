import { resolve } from "node:path";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import {
	bundleWorkflowCode,
	Worker,
	type WorkflowBundleWithSourceMap,
} from "@temporalio/worker";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	GROUNDED_ATTACHMENT_FASTPATH_PATCH,
	isFocusedInlineRead,
	isPlainChatTurn,
} from "../attachment-fast-path";

const WORKFLOWS_PATH = resolve(__dirname, "..", "..");
const WORKFLOW_NAME = "orchestratorExecutionWorkflow";

let env: TestWorkflowEnvironment;
let workflowBundle: WorkflowBundleWithSourceMap;
let beforeRead: WorkflowBundleWithSourceMap;
let beforeStatus: WorkflowBundleWithSourceMap;
let prePatchBundle: WorkflowBundleWithSourceMap;

beforeAll(async () => {
	env = await TestWorkflowEnvironment.createTimeSkipping();
	workflowBundle = await bundleWorkflowCode({
		workflowsPath: WORKFLOWS_PATH,
	});
	const patchCall =
		/\(0,\s*[\w.$]+\.patched\)\([\w.$]*GROUNDED_ATTACHMENT_FASTPATH_PATCH\)/g;
	const matches = workflowBundle.code.match(patchCall) ?? [];
	if (matches.length !== 2) {
		throw new Error(
			`Expected 2 ${GROUNDED_ATTACHMENT_FASTPATH_PATCH} patch calls in workflow bundle, found ${matches.length}`,
		);
	}
	const stellaPatch =
		/\(0,\s*[\w.$]+\.patched\)\([\w.$]*STELLA_TURN_PATCH\)/g;
	expect(workflowBundle.code.match(stellaPatch)).toHaveLength(1);
	const definitionPatch =
		/\(0,\s*[\w.$]+\.patched\)\([\w.$]*STELLA_EXPLANATION_PATCH\)/g;
	expect(workflowBundle.code.match(definitionPatch)).toHaveLength(3);
	const readPatch = /\(0,\s*[\w.$]+\.patched\)\([\w.$]*FOCUSED_READ_PATCH\)/g;
	expect(workflowBundle.code.match(readPatch)).toHaveLength(3);
	beforeRead = {
		...workflowBundle,
		code: workflowBundle.code.replace(readPatch, "false"),
	};
	const statusPatch =
		/\(0,\s*[\w.$]+\.patched\)\([\w.$]*TICKET_STATUS_PATCH\)/g;
	expect(workflowBundle.code.match(statusPatch)).toHaveLength(2);
	beforeStatus = {
		...workflowBundle,
		code: workflowBundle.code.replace(statusPatch, "false"),
	};
	prePatchBundle = {
		...workflowBundle,
		code: workflowBundle.code
			.replace(patchCall, "false")
			.replace(stellaPatch, "false")
			.replace(definitionPatch, "false"),
	};
}, 240_000);

afterAll(async () => {
	await env?.teardown();
});

function createActivities() {
	const clarityCalls: Array<Record<string, unknown>> = [];
	const fabricCalls: Array<Record<string, unknown>> = [];
	const memoryCalls: Array<Record<string, unknown>> = [];
	const mcpRoutingCalls: Array<unknown> = [];
	const roundCalls: Array<Record<string, unknown>> = [];

	const activities = {
		preloadResourcesActivity: vi.fn(
			async (_input: Record<string, unknown>) => ({
				toolMap: {},
				mcpTools: [],
				agents: [],
				integrations: [],
				loadDurationMs: 1,
			}),
		),
		loadOrchestratorMemoryActivity: vi.fn(
			async (req: Record<string, unknown>) => {
				memoryCalls.push(req);
				return {
					memoryContextPrompt: "",
					preferences: {},
					recentEpisodes: [],
					relevantEpisodes: [],
				};
			},
		),
		updateRecentActivityActivity: vi.fn(async () => undefined),
		initializeLettaMemory: vi.fn(async () => null),
		getHybridRoutingSuggestions: vi.fn(async () => ({
			suggestions: [],
			warnings: [],
			fromCache: false,
		})),
		applyPolicyEnrichment: vi.fn(async () => ({ blocked: false })),
		applyFabricPatternEnrichment: vi.fn(
			async (req: Record<string, unknown>) => {
				fabricCalls.push(req);
				return {
					composedPrompt: "",
					components: {
						strategy: null,
						context: null,
						pattern: null,
					},
					fabricAvailable: false,
					cacheHits: {
						strategy: false,
						context: false,
						pattern: false,
					},
				};
			},
		),
		loadInstanceMemoryActivity: vi.fn(async () => ({
			fileCount: 0,
			memoryPrompt: "",
		})),
		getProjectMetadataActivity: vi.fn(async () => null),
		listDefaultEnabledMcpServersActivity: vi.fn(async () => {
			mcpRoutingCalls.push("listDefaultEnabledMcpServersActivity");
			return [
				{
					key: "excalidraw",
					name: "Excalidraw",
					eagerKeywords: ["excalidraw", "diagram"],
					eagerToolName: "create_view",
					suppressOnEager: ["fabric_create_frame"],
				},
			];
		}),
		findDefaultMcpConfigActivity: vi.fn(async () => {
			mcpRoutingCalls.push("findDefaultMcpConfigActivity");
			return null;
		}),
		publishMcpDefaultToolSignalActivity: vi.fn(async () => undefined),
		preloadMcpToolsForConfigsActivity: vi.fn(async () => []),
		analyzeIntentClarityActivity: vi.fn(
			async (req: Record<string, unknown>) => {
				clarityCalls.push(req);
				return { needsClarification: false };
			},
		),
		searchFabricContextActivity: vi.fn(async () => ({
			scope: { projectIds: ["p"] },
			result: { statusReply: "Ticket is open", evidence: "Orders F-021" },
		})),
		runAgentIteration: vi.fn(async (req: Record<string, unknown>) => {
			roundCalls.push(req);
			return {
				type: "response",
				content:
					"According to the attached architecture-notes.pdf, launch is scheduled for Q4.",
				usage: { inputTokens: 120, outputTokens: 24 },
			};
		}),
		checkCompletionClaimActivity: vi.fn(async () => ({
			unbackedClaim: false,
			judgedBy: "decision",
			usage: { inputTokens: 0, outputTokens: 0 },
		})),
		reflectOnOutput: vi.fn(async () => ({ satisfactory: true })),
		embedAndStoreTrajectory: vi.fn(async () => undefined),
		recordExecution: vi.fn(async () => undefined),
		createEpisodeFromExecutionActivity: vi.fn(async () => undefined),
		extractAndLearnPatternsActivity: vi.fn(async () => ({ count: 0 })),
		snapshotAdvisorAnswerActivity: vi.fn(
			async ({ executionId }: { executionId: string }) =>
				executionId.startsWith("orch-status-replay-")
					? {
							snapshot: {
								version: 1,
								skills: {
									status: "loaded",
									descriptors: [],
									systemBlock: null,
									tools: {},
								},
								model: {
									provider: "OPENAI_DIRECT",
									modelString: "example-model",
									canonicalName: "example-model",
									configId: "example-config",
									configSource: "organization",
									routeHash: "example-route",
								},
							},
						}
					: undefined,
		),
		finalizeConversationTurnActivity: vi.fn(
			async (req: Record<string, unknown>) => ({
				status: req.outcome,
				wrote: true,
			}),
		),
	};

	return {
		activities,
		clarityCalls,
		fabricCalls,
		memoryCalls,
		mcpRoutingCalls,
		roundCalls,
	};
}

it("limits expedited intake and model options to plain Stella conversations", () => {
	const turn = {
		executionId: "example-turn",
		userId: "example-user",
		history: [],
		surface: "loom-orchestrator" as const,
		executionMode: "balanced" as const,
		message: "What is an ontology?",
	};
	const read = {
		...turn,
		rawUserMessage: "What day is the review in the attached document?",
		message: "Question and extracted text",
		hasCompleteInlineAttachments: true,
		attachmentManifest: [
			{ name: "brief.txt", status: "extracted" as const },
		],
	};
	expect(isFocusedInlineRead(read)).toBe(true);
	expect(isFocusedInlineRead(read, "Company hint")).toBe(false);
	for (const other of [
		{ hasCompleteInlineAttachments: false },
		{ attachmentManifest: [] },
		{ projectId: "p" },
		{ systemPrompt: "Custom" },
		{ workspaceIds: ["w"] },
		{ rawUserMessage: "Compare this file with earlier chats" },
		{ rawUserMessage: "Summarize this document and email the team" },
		{ rawUserMessage: "What does this file say about Fabric?" },
		{ rawUserMessage: "Summarize this document with charts" },
		{ rawUserMessage: "Describe the attached diagram in Mermaid" },
		{ rawUserMessage: "Describe this file step by step" },
		{ rawUserMessage: "Extract a timeline from the attached file" },
		{ rawUserMessage: "List the pie breakdown in this report" },
	]) {
		expect(isFocusedInlineRead({ ...read, ...other })).toBe(false);
	}
	expect(isPlainChatTurn(turn)).toBe(true);
	expect(
		isPlainChatTurn({
			...turn,
			history: [{ role: "user", content: "What is a service catalog?" }],
		}),
	).toBe(true);
	expect(isPlainChatTurn(turn, "Company context")).toBe(false);
	expect(isPlainChatTurn({ ...turn, executionMode: "accurate" })).toBe(false);
	expect(isPlainChatTurn({ ...turn, surface: "document-editor" })).toBe(
		false,
	);
	expect(
		isPlainChatTurn({
			...turn,
			attachmentManifest: [{ name: "notes.txt", status: "extracted" }],
		}),
	).toBe(false);
	for (const scope of [
		{ workspaceIds: ["example"] },
		{ projectId: "example" },
		{ instanceId: "example" },
		{ attachedDocumentIds: ["example"] },
		{ usageFrameId: "example" },
		{ attachedImageUrls: ["https://example.com/image"] },
		{ systemPrompt: "Custom instructions" },
	]) {
		expect(isPlainChatTurn({ ...turn, ...scope })).toBe(false);
	}
});

let queueCounter = 0;

describe("grounded attachment fast-path workflow & Temporal replay", () => {
	it.each([
		{ message: "what does this document say?", legacy: true, clarity: 1 },
		{ message: "What is an ontology?", legacy: true, clarity: 1 },
		{ message: "What is an ontology?", legacy: false, clarity: 0 },
		{ message: "What is the last decision?", legacy: false, clarity: 1 },
	])(
		"replays $message (legacy=$legacy) with the expected intake",
		async ({ message, legacy, clarity }) => {
			const taskQueue = `grounded-replay-${++queueCounter}`;
			const { activities, clarityCalls } = createActivities();

			const worker = await Worker.create({
				connection: env.nativeConnection,
				taskQueue,
				workflowBundle: legacy ? prePatchBundle : workflowBundle,
				activities,
			});

			const handle = await worker.runUntil(async () => {
				const h = await env.client.workflow.start(WORKFLOW_NAME, {
					taskQueue,
					workflowId: `orch-replay-prepatch-${queueCounter}`,
					args: [
						{
							executionId: `orch-replay-prepatch-${queueCounter}`,
							message,
							history: [],
							userId: "user-example-1",
							organizationId: "org-example-1",
							executionMode: "balanced",
							surface: "loom-orchestrator",
						},
					],
				});
				await h.result();
				return h;
			});

			expect(clarityCalls).toHaveLength(clarity);
			expect(activities.runAgentIteration).toHaveBeenCalledOnce();
			const [preload] = activities.preloadResourcesActivity.mock.calls[0];
			expect(preload.omitStockProductHint).toBe(
				clarity === 0 ? true : undefined,
			);
			expect(
				String(
					activities.runAgentIteration.mock.calls[0][0].systemPrompt,
				).includes("DIAGRAMS:"),
			).toBe(clarity !== 0);
			const history = await handle.fetchHistory();

			await expect(
				Worker.runReplayHistory(
					{ workflowBundle },
					history,
					handle.workflowId,
				),
			).resolves.toBeUndefined();
		},
		60_000,
	);

	it.each([
		["Search project notes for shipment review", true, 0],
		["Search project notes for shipment review", false, 1],
		["Search project notes for that", true, 1],
		[
			"Search project notes for shipment review and update the ticket",
			true,
			1,
		],
	] as const)(
		"checks clarity only when needed for %s, search enabled %s",
		async (message, enabled, expected) => {
			const taskQueue = `discovery-${++queueCounter}`;
			const { activities, clarityCalls } = createActivities();
			const worker = await Worker.create({
				connection: env.nativeConnection,
				taskQueue,
				workflowBundle,
				activities,
			});
			await worker.runUntil(async () => {
				const handle = await env.client.workflow.start(WORKFLOW_NAME, {
					taskQueue,
					workflowId: `orch-${taskQueue}`,
					args: [
						{
							executionId: `orch-${taskQueue}`,
							message,
							history: [],
							userId: "user-example-1",
							organizationId: "org-example-1",
							conversationId: "thread",
							executionMode: "balanced",
							surface: "loom-orchestrator",
							enabledFabricToolIds: enabled
								? ["search_fabric_context"]
								: [],
							companyContextAdvisor: true,
							allowContextDiscovery: enabled,
						},
					],
				});
				await handle.result();
			});
			expect(clarityCalls).toHaveLength(expected);
			expect(activities.runAgentIteration).toHaveBeenCalledOnce();
		},
	);
	it.each([false, true])(
		"replays a short explanation follow-up with legacy=%s",
		async (legacy) => {
			const taskQueue = `explanation-follow-up-${++queueCounter}`;
			const { activities, memoryCalls } = createActivities();
			const worker = await Worker.create({
				connection: env.nativeConnection,
				taskQueue,
				workflowBundle: legacy ? beforeRead : workflowBundle,
				activities,
			});
			const message = "How does it help in financial services?";
			const handle = await worker.runUntil(async () => {
				const h = await env.client.workflow.start(WORKFLOW_NAME, {
					taskQueue,
					workflowId: taskQueue,
					args: [
						{
							executionId: taskQueue,
							message,
							history: [
								{
									role: "user",
									content: "What is an ontology?",
								},
								{
									role: "assistant",
									content:
										"An ontology describes relationships.",
								},
							],
							userId: "user-example-1",
							organizationId: "org-example-1",
							executionMode: "balanced",
							surface: "loom-orchestrator",
						},
					],
				});
				await h.result();
				return h;
			});
			expect(memoryCalls).toHaveLength(1);
			expect(memoryCalls[0].preferencesOnly).toBe(
				legacy ? undefined : true,
			);
			expect(memoryCalls[0].currentQuery).toBe(
				legacy ? message : undefined,
			);
			await Worker.runReplayHistory(
				{ workflowBundle },
				await handle.fetchHistory(),
				handle.workflowId,
			);
		},
		60_000,
	);
	it.each([false, true])(
		"legacy=%s skips clarity and shields pattern/memory/MCP routing from attachment text on simple grounded Q&A",
		async (legacy) => {
			const taskQueue = `grounded-live-${++queueCounter}`;
			const {
				activities,
				clarityCalls,
				fabricCalls,
				memoryCalls,
				mcpRoutingCalls,
				roundCalls,
			} = createActivities();

			const worker = await Worker.create({
				connection: env.nativeConnection,
				taskQueue,
				workflowBundle: legacy ? beforeRead : workflowBundle,
				activities,
			});

			const groundedMessage = [
				"what does this document say?",
				"",
				"## Files Attached This Turn",
				"",
				"<fabric_attachment>",
				"[Uploaded Document: architecture-notes.pdf]",
				"This internal design plan mentions excalidraw diagrams and security vulnerability checklists for Q4.",
				"</fabric_attachment>",
			].join("\n");

			const output = await worker.runUntil(async () => {
				const h = await env.client.workflow.start(WORKFLOW_NAME, {
					taskQueue,
					workflowId: `orch-live-grounded-${queueCounter}`,
					args: [
						{
							executionId: `orch-live-grounded-${queueCounter}`,
							message: groundedMessage,
							rawUserMessage: "what does this document say?",
							attachmentManifest: [
								{
									name: "architecture-notes.pdf",
									status: "extracted",
								},
							],
							hasCompleteInlineAttachments: true,
							history: [],
							userId: "user-example-1",
							organizationId: "org-example-1",
							executionMode: "balanced",
							surface: "loom-orchestrator",
						},
					],
				});
				const result = await h.result();
				await Worker.runReplayHistory(
					{ workflowBundle },
					await h.fetchHistory(),
					h.workflowId,
				);
				return result;
			});

			expect(output.status).toBe("completed");
			expect(clarityCalls).toHaveLength(0);
			expect(roundCalls[0]).not.toHaveProperty("plainChat");
			expect(fabricCalls).toHaveLength(1);
			expect(fabricCalls[0]?.message).toBe(
				"what does this document say?",
			);
			expect(memoryCalls).toHaveLength(1);
			expect(memoryCalls[0]?.currentQuery).toBeUndefined();
			expect(memoryCalls[0]?.preferencesOnly).toBe(
				legacy ? undefined : true,
			);
			expect(
				(roundCalls[0]?.stellaTurn as { inlineRead?: boolean })
					?.inlineRead,
			).toBe(legacy ? undefined : true);
			expect(
				activities.preloadResourcesActivity.mock.calls[0][0]
					.omitStockProductHint,
			).toBe(legacy ? undefined : true);
			expect(mcpRoutingCalls).not.toContain(
				"findDefaultMcpConfigActivity",
			);
			expect(roundCalls).toHaveLength(1);
			const historySent = JSON.stringify(
				roundCalls[0]?.conversationHistory ?? roundCalls[0] ?? {},
			);
			expect(historySent).toContain("architecture-notes.pdf");
		},
		60_000,
	);

	it("retains clarity checks with compact attachment manifest for advanced/action queries", async () => {
		const taskQueue = `grounded-advanced-${++queueCounter}`;
		const { activities, clarityCalls, memoryCalls } = createActivities();

		const worker = await Worker.create({
			connection: env.nativeConnection,
			taskQueue,
			workflowBundle,
			activities,
		});

		const hugePdfBody = `Section 1\n${"Detailed specification paragraph. ".repeat(400)}`;

		await worker.runUntil(async () => {
			const h = await env.client.workflow.start(WORKFLOW_NAME, {
				taskQueue,
				workflowId: `orch-live-advanced-${queueCounter}`,
				args: [
					{
						executionId: `orch-live-advanced-${queueCounter}`,
						message: `create Jira stories from this spec\n\n<fabric_attachment>\n[Uploaded Document: spec.pdf]\n${hugePdfBody}\n</fabric_attachment>`,
						rawUserMessage: "create Jira stories from this spec",
						attachmentManifest: [
							{ name: "spec.pdf", status: "extracted" },
						],
						hasCompleteInlineAttachments: true,
						history: [],
						userId: "user-example-1",
						organizationId: "org-example-1",
						executionMode: "balanced",
						surface: "loom-orchestrator",
					},
				],
			});
			return h.result();
		});

		expect(clarityCalls).toHaveLength(1);
		expect(memoryCalls).toHaveLength(1);
		expect(memoryCalls[0]?.currentQuery).toBe(
			"create Jira stories from this spec\n[Attached files: spec.pdf]",
		);
		expect(clarityCalls[0]).not.toHaveProperty("plainChat");
		const sentClarityMsg = String(clarityCalls[0]?.message ?? "");
		expect(sentClarityMsg).toContain("create Jira stories from this spec");
		expect(sentClarityMsg).toContain(
			"spec.pdf (full text attached inline)",
		);
		expect(sentClarityMsg).not.toContain(
			"Detailed specification paragraph.",
		);
	}, 60_000);
});

it.each([true, false])(
	"replays a named status lookup, legacy=%s",
	async (legacy) => {
		const taskQueue = `status-replay-${++queueCounter}`;
		const { activities, clarityCalls } = createActivities();
		const worker = await Worker.create({
			connection: env.nativeConnection,
			taskQueue,
			workflowBundle: legacy ? beforeStatus : workflowBundle,
			activities,
		});
		const handle = await worker.runUntil(async () => {
			const handle = await env.client.workflow.start(WORKFLOW_NAME, {
				taskQueue,
				workflowId: `orch-${taskQueue}`,
				args: [
					{
						executionId: `orch-${taskQueue}`,
						message:
							"What is the status of F-021 in the Orders project?",
						history: [],
						userId: "user-example-1",
						organizationId: "org-example-1",
						conversationId: "thread",
						executionMode: "balanced",
						surface: "loom-orchestrator",
						enabledFabricToolIds: ["search_fabric_context"],
						companyContextAdvisor: true,
						allowContextDiscovery: true,
					},
				],
			});
			const output = await handle.result();
			if (legacy) {
				expect(output.model).toBeDefined();
			} else {
				expect(output.response).toBe("Ticket is open");
				expect(output.model).toBeUndefined();
			}
			return handle;
		});
		expect(clarityCalls).toHaveLength(legacy ? 1 : 0);
		expect(activities.runAgentIteration).toHaveBeenCalledTimes(
			legacy ? 1 : 0,
		);
		expect(activities.searchFabricContextActivity).toHaveBeenCalledTimes(
			legacy ? 0 : 1,
		);
		await Worker.runReplayHistory(
			{ workflowBundle },
			await handle.fetchHistory(),
			handle.workflowId,
		);
	},
	60000,
);

it.each([true, false])(
	"passes scoped project excerpts only to the tool-free brief request and replays it (legacy=%s)",
	async (legacy) => {
		const marker =
			/\(0,\s*[\w.$]+\.patched\)\(["']stella-brief-tool-free-v1["']\)/g;
		expect(workflowBundle.code.match(marker)).toHaveLength(1);
		const taskQueue = `project-brief-replay-${legacy}`;
		const { activities, clarityCalls, memoryCalls, roundCalls } =
			createActivities();
		const worker = await Worker.create({
			connection: env.nativeConnection,
			taskQueue,
			workflowBundle: legacy
				? {
						...workflowBundle,
						code: workflowBundle.code.replace(marker, "false"),
					}
				: workflowBundle,
			activities,
		});
		const excerpt = "Release notes for Blue Lantern";
		const handle = await worker.runUntil(async () => {
			const h = await env.client.workflow.start(WORKFLOW_NAME, {
				taskQueue,
				workflowId: `orch-project-brief-replay-${legacy}`,
				args: [
					{
						executionId: `orch-project-brief-replay-${legacy}`,
						message: "Summarize this project",
						history: [],
						projectBriefEvidence: excerpt,
						projectBriefSources: ["Release notes"],
						...(legacy
							? {}
							: { projectBriefNotes: ["Sync paused"] }),
						projectId: "example-project",
						userId: "example-user",
						organizationId: "example-org",
						executionMode: "iterative",
						surface: "loom-orchestrator",
						companyContextAdvisor: true,
						enabledFabricToolIds: ["search_fabric_context"],
					},
				],
			});
			const result = await h.result();
			expect(result.response).toContain(
				legacy
					? "[1] `Release notes`"
					: "[1] `Release notes` — Sync paused",
			);
			return h;
		});
		expect(activities.checkCompletionClaimActivity).toHaveBeenCalledTimes(
			legacy ? 1 : 0,
		);
		expect(roundCalls).toHaveLength(1);
		expect(roundCalls[0]).toMatchObject({
			conversationHistory: [
				{ role: "user", content: expect.stringContaining(excerpt) },
			],
		});
		expect(roundCalls[0].availableTools).toEqual({});
		expect(JSON.stringify([clarityCalls, memoryCalls])).not.toContain(
			excerpt,
		);
		await Worker.runReplayHistory(
			{ workflowBundle },
			await handle.fetchHistory(),
			handle.workflowId,
		);
	},
	60000,
);
