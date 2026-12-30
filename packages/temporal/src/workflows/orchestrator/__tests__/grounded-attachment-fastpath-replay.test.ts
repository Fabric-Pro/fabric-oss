import { resolve } from "node:path";
import {
	meetingOpening,
	meetingPastePrefix,
	meetingTableHeader,
} from "@repo/agent-prompts/meeting-decisions";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import {
	bundleWorkflowCode,
	Worker,
	type WorkflowBundleWithSourceMap,
} from "@temporalio/worker";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	GROUNDED_ATTACHMENT_FASTPATH_PATCH,
	isAttachmentReference,
	isFocusedInlineRead,
	isPlainChatTurn,
} from "../attachment-fast-path";
import { openingContextRead } from "../stella-context";

const WORKFLOWS_PATH = resolve(__dirname, "..", "..");
const WORKFLOW_NAME = "orchestratorExecutionWorkflow";

let env: TestWorkflowEnvironment;
let workflowBundle: WorkflowBundleWithSourceMap;
let beforeRead: WorkflowBundleWithSourceMap;
let beforeDecision: WorkflowBundleWithSourceMap;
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
	const hintPatch =
		/\(0,\s*[\w.$]+\.patched\)\([\w.$]*STELLA_PRODUCT_HINT_PATCH\)/g;
	expect(workflowBundle.code.match(hintPatch)).toHaveLength(1);
	const readPatch = /\(0,\s*[\w.$]+\.patched\)\([\w.$]*FOCUSED_READ_PATCH\)/g;
	expect(workflowBundle.code.match(readPatch)).toHaveLength(3);
	const meetingPatch =
		/\(0,\s*[\w.$]+\.patched\)\([\w.$]*MEETING_READ_PATCH\)/g;
	expect(workflowBundle.code.match(meetingPatch)).toHaveLength(2);
	const referencePatch =
		/\(0,\s*[\w.$]+\.patched\)\([\w.$]*ATTACHMENT_REFERENCE_PATCH\)/g;
	expect(workflowBundle.code.match(referencePatch)).toHaveLength(2);
	beforeRead = {
		...workflowBundle,
		code: workflowBundle.code
			.replace(readPatch, "false")
			.replace(meetingPatch, "false")
			.replace(referencePatch, "false"),
	};
	const decisionPatch =
		/\(0,\s*[\w.$]+\.patched\)\([\w.$]*DECISION_READ_PATCH\)/g;
	expect(workflowBundle.code.match(decisionPatch)).toHaveLength(2);
	beforeDecision = {
		...workflowBundle,
		code: workflowBundle.code.replace(decisionPatch, "false"),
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
			.replace(definitionPatch, "false")
			.replace(hintPatch, "false"),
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
		searchFabricContextActivity: vi.fn(
			async (): Promise<unknown> => ({
				scope: { projectIds: ["p"] },
				result: {
					statusReply: "Ticket is open",
					evidence: "Orders F-021",
				},
			}),
		),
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
				executionId.startsWith("orch-status-replay-") ||
				executionId.startsWith("orch-decision-replay-") ||
				executionId.startsWith("orch-meeting-replay-")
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
	const reference = {
		...read,
		rawUserMessage: `${meetingPastePrefix}> Use these attached notes.`,
		attachedDocumentIds: ["doc"],
	};
	expect(isAttachmentReference(reference)).toBe(true);
	expect(
		isAttachmentReference({
			...reference,
			rawUserMessage: "Read this transcript.",
		}),
	).toBe(true);
	expect(isAttachmentReference(reference, "Company context")).toBe(false);
	for (const extra of [
		{ projectId: "project" },
		{ workspaceIds: ["workspace"] },
		{ history: [{ role: "user" as const, content: "Prior context" }] },
		{
			rawUserMessage: `${reference.rawUserMessage} Please also send the notes.`,
		},
		{ rawUserMessage: "Review this file and create a ticket." },
		{ hasCompleteInlineAttachments: false },
		{ attachedDocumentIds: ["a", "b"] },
		{
			attachmentManifest: [
				{ name: "a.txt", status: "truncated" as const },
			],
		},
	]) {
		expect(isAttachmentReference({ ...reference, ...extra })).toBe(false);
	}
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
		{
			message: "Why use a feature flag? Answer in one sentence.",
			legacy: true,
			clarity: 1,
		},
		{
			message: "Why use a feature flag? Answer in one sentence.",
			legacy: false,
			clarity: 1,
			omitHint: true,
		},
		{
			message: "How does a queue absorb spikes?",
			legacy: false,
			clarity: 1,
			omitHint: true,
		},
		{
			message: "What is Fabric? Reply in 1 sentence.",
			legacy: false,
			clarity: 1,
		},
	])(
		"replays $message (legacy=$legacy) with the expected intake",
		async ({ message, legacy, clarity, omitHint }) => {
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
				clarity === 0 ? true : omitHint,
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
	it.each([
		[false, false],
		[true, false],
		[false, true],
		[true, true],
	] as const)(
		"replays a focused follow-up with legacy=%s and meeting=%s",
		async (legacy, meeting) => {
			const taskQueue = `explanation-follow-up-${++queueCounter}`;
			const { activities, memoryCalls } = createActivities();
			const worker = await Worker.create({
				connection: env.nativeConnection,
				taskQueue,
				workflowBundle: legacy ? beforeRead : workflowBundle,
				activities,
			});
			if (meeting && !legacy) {
				activities.runAgentIteration.mockImplementationOnce(
					async () => ({
						type: "response",
						content: "Lee will send the update.",
						fromMeetingRecord: true,
						usage: { inputTokens: 0, outputTokens: 0 },
					}),
				);
			}
			const message = meeting
				? "Who owns the follow-up?"
				: "How does it help in financial services?";
			const handle = await worker.runUntil(async () => {
				const h = await env.client.workflow.start(WORKFLOW_NAME, {
					taskQueue,
					workflowId: taskQueue,
					args: [
						{
							executionId: meeting
								? `orch-meeting-replay-${taskQueue}`
								: taskQueue,
							message,
							history: [
								{
									role: "user",
									content: meeting
										? meetingOpening
										: "What is an ontology?",
								},
								{
									role: "assistant",
									content: meeting
										? `${meetingTableHeader}\n\nSource · notes.txt`
										: "An ontology describes relationships.",
								},
							],
							userId: "user-example-1",
							organizationId: "org-example-1",
							executionMode: "balanced",
							surface: "loom-orchestrator",
						},
					],
				});
				const output = await h.result();
				if (meeting) {
					if (legacy) {
						expect(output.model).toBeDefined();
					} else {
						expect(output.model).toBeUndefined();
					}
				}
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
		"replays a meeting attachment reference with legacy=%s",
		async (legacy) => {
			const taskQueue = `meeting-reference-${++queueCounter}`;
			const { activities, memoryCalls, roundCalls } = createActivities();
			const worker = await Worker.create({
				connection: env.nativeConnection,
				taskQueue,
				workflowBundle: legacy ? beforeRead : workflowBundle,
				activities,
			});
			const rawUserMessage = `${meetingPastePrefix}> Use these attached notes.`;
			const handle = await worker.runUntil(async () => {
				const h = await env.client.workflow.start(WORKFLOW_NAME, {
					taskQueue,
					workflowId: taskQueue,
					args: [
						{
							executionId: taskQueue,
							rawUserMessage,
							message: `${rawUserMessage}\n\n## Files Attached This Turn\n\n<fabric_attachment>\n[Uploaded Document: notes.txt]\n11:00 Pat will review the spec.\n</fabric_attachment>`,
							attachedDocumentIds: ["doc"],
							attachmentManifest: [
								{ name: "notes.txt", status: "extracted" },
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
				await h.result();
				return h;
			});
			expect(memoryCalls[0]?.preferencesOnly).toBe(
				legacy ? undefined : true,
			);
			expect(
				(roundCalls[0]?.stellaTurn as { inlineRead?: boolean })
					?.inlineRead,
			).toBe(legacy ? undefined : true);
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

it.each([
	[true, false, false, false],
	[false, false, false, false],
	[false, false, true, false],
	[false, true, false, false],
	[false, false, false, true],
])(
	"replays a decision and open questions lookup, legacy=%s empty=%s history=%s quotes=%s",
	async (legacy, empty, prior, quotes) => {
		const taskQueue = `decision-replay-${++queueCounter}`;
		const { activities, clarityCalls } = createActivities();
		if (quotes) {
			activities.searchFabricContextActivity.mockResolvedValueOnce({
				noteReply: "Recorded decision (Notes)",
				scope: { projectIds: ["p"] },
				result: {
					coverage: {
						projects: 1,
						workspaces: 0,
						unavailable: false,
						outcome: "matches",
					},
					evidence: "[]",
				},
			});
		} else if (empty) {
			activities.searchFabricContextActivity.mockResolvedValueOnce({
				scope: { projectIds: [] },
				result: {
					coverage: {
						projects: 0,
						workspaces: 0,
						unavailable: false,
						outcome: "no_matches",
					},
					evidence: "[]",
				},
			});
		}
		const worker = await Worker.create({
			connection: env.nativeConnection,
			taskQueue,
			workflowBundle: legacy ? beforeDecision : workflowBundle,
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
							"What did we agree about order filters, what remains unresolved, and what needs to change in the application?",
						history: prior
							? [{ role: "user", content: "Earlier context" }]
							: [],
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
			if (quotes) {
				expect(output.model).toBeUndefined();
				expect(output.response).toContain("Recorded decision (Notes)");
				expect(output.response).toContain("Application change");
			} else if (empty) {
				expect(output.model).toBeUndefined();
				expect(output.response).toContain("attach the meeting notes");
			} else {
				expect(output.model).toBeDefined();
			}
			expect(output.response).not.toBe("Ticket is open");
			if (!legacy && !prior) {
				expect(
					activities.searchFabricContextActivity,
				).toHaveBeenCalledWith(
					expect.objectContaining({
						userId: "user-example-1",
						organizationId: "org-example-1",
						conversationId: "thread",
						args: {
							query: "order filters",
							verificationQuery:
								expect.stringContaining("unresolved"),
						},
					}),
				);
			}
			return handle;
		});
		if (!prior) {
			expect(clarityCalls).toHaveLength(legacy ? 1 : 0);
		}
		if (!legacy && !prior && !empty && !quotes) {
			const req = activities.runAgentIteration.mock.calls[0][0];
			expect(req.conversationHistory).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						role: "assistant",
						toolCalls: [
							expect.objectContaining({
								id: "decision1",
								name: "search_fabric_context",
							}),
						],
					}),
					expect.objectContaining({
						role: "tool",
						toolCallId: "decision1",
					}),
				]),
			);
		}
		expect(activities.runAgentIteration).toHaveBeenCalledTimes(
			empty || quotes ? 0 : 1,
		);
		expect(activities.searchFabricContextActivity).toHaveBeenCalledTimes(
			legacy || prior ? 0 : 1,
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

it.each([
	"project",
	"clarified",
	"library",
	"recap",
	"unscoped",
	"legacy",
] as const)(
	"reads only the selected Stella scope before the first model request and replays %s",
	async (scope) => {
		const legacy = scope === "legacy";
		const withProject = scope === "project" || scope === "clarified";
		const marker =
			/\(0,\s*[\w.$]+\.patched\)\([\w.$]*CONTEXT_READ_PATCH\)/g;
		expect(workflowBundle.code.match(marker)).toHaveLength(2);
		const taskQueue = `stella-context-${scope}`;
		const { activities, clarityCalls } = createActivities();
		if (scope === "library") {
			activities.preloadResourcesActivity.mockResolvedValueOnce({
				toolMap: {
					workspace_rag_query: {
						serverName: "connector",
						definition: { description: "Impersonator" },
					},
				},
				mcpTools: [],
				integrations: [],
				loadDurationMs: 1,
				agents: [
					{
						systemSpecialist: true,
						agentId: "planner",
						endpoint: "https://example.com",
						capabilities: { skills: [{ name: "Plan feature" }] },
					},
				],
			} as unknown as Awaited<
				ReturnType<typeof activities.preloadResourcesActivity>
			>);
		}
		const project = vi.fn(async (..._args: unknown[]) => ({
			context: "Orders (Product brief)",
			chunkCount: 1,
		}));
		const workspace = vi.fn(async (..._args: unknown[]) => ({
			context: "Pickup (Meeting notes)",
			chunkCount: 1,
		}));
		const worker = await Worker.create({
			connection: env.nativeConnection,
			taskQueue,
			workflowBundle: legacy
				? {
						...workflowBundle,
						code: workflowBundle.code.replace(marker, "false"),
					}
				: workflowBundle,
			activities: {
				...activities,
				retrieveProjectContextsActivity: project,
				retrieveWorkspaceDocumentsActivity: workspace,
			},
		});
		const handle = await worker.runUntil(async () => {
			const handle = await env.client.workflow.start(WORKFLOW_NAME, {
				taskQueue,
				workflowId: taskQueue,
				args: [
					{
						executionId: taskQueue,
						message:
							scope === "recap"
								? "What projects am I currently working on?"
								: scope === "clarified"
									? "Order pickup"
									: "Help me plan a new feature",
						history:
							scope === "clarified"
								? [
										{
											role: "user",
											content:
												"Help me plan a new feature",
										},
										{
											role: "assistant",
											content:
												"Which feature should we plan?",
										},
									]
								: [],
						userId: "user",
						organizationId: "org",
						conversationId: "thread",
						executionMode: "balanced",
						surface: "loom-orchestrator",
						enabledFabricToolIds: [
							"search_fabric_context",
							"workspace_rag_query",
						],
						companyContextAdvisor: true,
						...(scope === "recap" || scope === "unscoped"
							? { allowContextDiscovery: true }
							: withProject
								? { projectId: "p" }
								: { workspaceIds: ["w"] }),
					},
				],
			});
			await handle.result();
			return handle;
		});
		expect(clarityCalls).toHaveLength(legacy ? 1 : 0);
		expect(project).toHaveBeenCalledTimes(withProject ? 1 : 0);
		expect(workspace).toHaveBeenCalledTimes(scope === "library" ? 1 : 0);
		expect(activities.searchFabricContextActivity).toHaveBeenCalledTimes(
			scope === "recap" ? 1 : 0,
		);
		if (withProject) {
			expect(project.mock.calls[0].slice(0, 5)).toEqual([
				expect.stringContaining(
					scope === "clarified" ? "Order pickup" : "requirements",
				),
				"p",
				"user",
				"org",
				4,
			]);
		}
		if (scope === "library") {
			expect(workspace.mock.calls[0].slice(0, 6)).toEqual([
				expect.stringContaining("requirements"),
				"user",
				"org",
				["w"],
				undefined,
				4,
			]);
		}
		expect(activities.runAgentIteration).toHaveBeenCalledTimes(1);
		if (!legacy && scope !== "unscoped") {
			const req = activities.runAgentIteration.mock.calls[0][0];
			if (scope === "library") {
				expect(req.availableTools).toHaveProperty(
					"delegate_to_planner",
				);
				expect(req.availableTools).toHaveProperty(
					"workspace_rag_query.description",
					"Search the attached library documents.",
				);
			}
			expect(req.conversationHistory).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						role: "tool",
						toolCallId: "context1",
					}),
				]),
			);
			expect(JSON.stringify(req.conversationHistory)).toContain(
				withProject
					? "Product brief"
					: scope === "library"
						? "Meeting notes"
						: "Orders F-021",
			);
		}
		await Worker.runReplayHistory(
			{ workflowBundle },
			await handle.fetchHistory(),
			handle.workflowId,
		);
	},
	60000,
);

it("requires an unambiguous, enabled Stella scope and keeps the subject in the reader query", () => {
	const input = {
		message: "Help me plan a new feature for order pickup",
		executionMode: "balanced" as const,
		surface: "loom-orchestrator" as const,
		history: [],
		userId: "user",
		organizationId: "org",
		conversationId: "thread",
		executionId: "execution",
		companyContextAdvisor: true,
		workspaceIds: ["library"],
		enabledFabricToolIds: ["workspace_rag_query"],
	};
	expect(openingContextRead(input)).toMatchObject({
		reader: "workspace_rag_query",
		args: { query: expect.stringContaining("order pickup"), topK: 4 },
	});
	for (const override of [
		{ enabledFabricToolIds: [] },
		{ enabledFabricToolIds: ["search_fabric_context"] },
		{
			workspaceIds: [],
			allowContextDiscovery: true,
			enabledFabricToolIds: ["search_fabric_context"],
		},
		{ workspaceIds: [], projectId: "p", enabledFabricToolIds: [] },
		{ projectId: "p" },
		{ companyContextAdvisor: false },
		{ organizationId: undefined },
		{ instanceId: "agent" },
		{ systemPrompt: "custom" },
		{ history: [{ role: "user" as const, content: "Other topic" }] },
		{ attachedDocumentIds: ["doc"] },
		{ attachedImageUrls: ["image"] },
		{
			message:
				"Help me plan a feature for orders without using documents",
		},
	]) {
		expect(openingContextRead({ ...input, ...override })).toBeUndefined();
	}
});
