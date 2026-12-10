/**
 * The Orchestrator's Fabric self-knowledge: a run that goes through the loop
 * asks the preload what to tell the model about Fabric itself; when
 * FABRIC_SELF_KNOWLEDGE is on the preload returns the hint, initialization
 * appends it as its own part, and the loop pre-registers `fabric_search_docs`
 * behind `orch-fabric-self-knowledge-v1`, routed as a search_tools hit of it
 * is. Runs the real `executeInitializationPhase` and `executeIterativePhase`
 * with a scripted model.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
	const activities = new Map<string, ReturnType<typeof vi.fn>>();
	const stub = (name: string) => {
		let fn = activities.get(name);
		if (!fn) {
			fn = vi.fn();
			activities.set(name, fn);
		}
		return fn;
	};
	return {
		stub,
		resetAll: () => {
			for (const fn of activities.values()) {
				fn.mockReset();
			}
		},
		off: new Set<string>(),
	};
});

vi.mock("@temporalio/workflow", () => ({
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
	patched: vi.fn((id: string) => !mocks.off.has(id)),
	proxyActivities: vi.fn(
		() =>
			new Proxy({}, { get: (_target, name) => mocks.stub(String(name)) }),
	),
	workflowInfo: vi.fn(() => ({
		startTime: new Date(Date.now()),
		runId: "test-run-id",
		unsafe: { isReplaying: false },
	})),
	startChild: vi.fn(),
	ParentClosePolicy: { ABANDON: "ABANDON" },
}));

import { FABRIC_SEARCH_DOCS_CATALOG_TOOL } from "../../../../activities/orchestrator/tools/fabric-gateway-catalog-tools";
import { FABRIC_SEARCH_DOCS_TOOL_DEFINITION } from "../../../../lib/fabric-docs-tool-definitions";
import { createInitialState } from "../../types";
import { executeInitializationPhase } from "../initialization";
import { installDefaultStubs, runTurn } from "./advisor-scenario-harness";

const MARKER = "orch-fabric-self-knowledge-v1";
const TOOL = "fabric_search_docs";
const HINT =
	"FABRIC PRODUCT KNOWLEDGE:\nYou run inside Fabric. Never ask which Fabric is meant.\n\nFor how to use Fabric, call fabric_search_docs.";

function preloadWith(fabricSelfKnowledge?: Record<string, unknown>) {
	return {
		userPreferences: null,
		mcpTools: [],
		toolMap: {},
		agents: [],
		loadedAt: "2026-12-09T00:00:00.000Z",
		loadDurationMs: 1,
		...(fabricSelfKnowledge ? { fabricSelfKnowledge } : {}),
	};
}
const OFFERED = preloadWith({ hint: HINT });

const DOCS_RESULT = {
	source: "Fabric public product docs",
	results: [
		{
			title: "Intro to Fabric",
			section: null,
			url: "https://docs.example.com/en/docs/",
			excerpt: "Fabric is where a software team delivers with agents.",
		},
	],
	overview: true,
};

beforeEach(() => {
	mocks.off.clear();
	installDefaultStubs(mocks);
	mocks.stub("executeMcpTool").mockResolvedValue({
		output: DOCS_RESULT,
		success: true,
		durationMs: 1,
		cached: false,
	});
});

// ---------------------------------------------------------------------------
// Initialization: the preload request and the hint
// ---------------------------------------------------------------------------

const PERSONA = "You are Fabric Agent, the workspace's drawer assistant.";

function stubInitialization(fabricSelfKnowledge?: Record<string, unknown>) {
	mocks.stub("preloadResourcesActivity").mockResolvedValue({
		...preloadWith(fabricSelfKnowledge),
		workflowGuidance: "",
	});
	mocks.stub("loadOrchestratorMemoryActivity").mockResolvedValue({
		preferences: {
			preferences: {},
			recentProjectIds: [],
			recentWorkspaceIds: [],
		},
		memoryContextPrompt: "Past preferences.",
		relevantEpisodes: [],
		recentEpisodes: [],
	});
	mocks.stub("updateRecentActivityActivity").mockResolvedValue(undefined);
	mocks.stub("initializeLettaMemory").mockResolvedValue(null);
	mocks.stub("getHybridRoutingSuggestions").mockResolvedValue({
		suggestions: [],
		warnings: [],
		stats: {},
	});
	mocks.stub("applyFabricPatternEnrichment").mockResolvedValue({
		fabricAvailable: false,
		composedPrompt: "",
		cacheHits: 0,
		components: {},
	});
	mocks.stub("getProjectMetadataActivity").mockResolvedValue(null);
}

async function initialize(extraInput: Record<string, unknown> = {}) {
	const input = {
		executionId: "exec-1",
		message: "In one short sentence, what can Fabric do?",
		userId: "user-1",
		organizationId: "org-1",
		executionMode: "balanced",
		history: [],
		systemPrompt: PERSONA,
		...extraInput,
	};
	const state = createInitialState(input as never);
	const result = await executeInitializationPhase(
		state,
		input as never,
		vi.fn(),
	);
	expect(result.success).toBe(true);
	return {
		prompt: result.data?.enrichedSystemPrompt ?? "",
		preloadInput: mocks.stub("preloadResourcesActivity").mock.calls[0]?.[0],
		state,
	};
}

describe("initialization", () => {
	it.each(["fast", "balanced", "accurate", "iterative"])(
		"asks the preload and appends the hint after a caller persona in a %s run",
		async (executionMode) => {
			stubInitialization({ hint: HINT });
			const { prompt, preloadInput, state } = await initialize({
				executionMode,
			});

			expect(preloadInput).toMatchObject({
				runsIterativeLoop: true,
				userId: "user-1",
				organizationId: "org-1",
			});
			expect(prompt.startsWith(PERSONA)).toBe(true);
			expect(prompt).toContain(HINT);
			expect(prompt.indexOf(HINT)).toBeGreaterThan(
				prompt.indexOf(PERSONA),
			);
			expect(prompt.split("\n\n").at(-1)).toMatch(/^Today is /);
			expect(state.preloadedResources?.fabricSelfKnowledge).toEqual({
				hint: HINT,
			});
		},
	);

	it("appends the hint to Advisor's identity when the caller brings no persona", async () => {
		stubInitialization({ hint: HINT });
		const { prompt } = await initialize({ systemPrompt: undefined });

		expect(prompt.startsWith("You are Advisor")).toBe(true);
		expect(prompt).toContain(HINT);
	});

	// The preload resolves no hint without `runsIterativeLoop`, so these runs
	// never get one (the preload's side is covered by its own test).
	it.each(["save_reuse", "weave"])(
		"does not ask for the hint in a %s run, which never reaches the loop",
		async (executionMode) => {
			stubInitialization();
			const { prompt, preloadInput } = await initialize({
				executionMode,
			});

			expect(preloadInput).not.toHaveProperty("runsIterativeLoop");
			expect(prompt).not.toContain("FABRIC PRODUCT KNOWLEDGE");
		},
	);

	it("adds nothing when the preload sends no hint (the flag is off)", async () => {
		stubInitialization();
		const { prompt, state } = await initialize();

		expect(prompt).not.toContain("FABRIC PRODUCT KNOWLEDGE");
		expect(state.preloadedResources).not.toHaveProperty(
			"fabricSelfKnowledge",
		);
	});
});

// ---------------------------------------------------------------------------
// The loop: registration and routing
// ---------------------------------------------------------------------------

describe("the loop, for a turn the preload told about Fabric", () => {
	it("attaches fabric_search_docs from the first call and routes it to the Fabric catalog", async () => {
		const { seen } = await runTurn(mocks, {
			message: "In one short sentence, what can Fabric do?",
			projectId: null,
			preloadedResources: OFFERED,
			steps: [
				{
					calls: [
						{ name: TOOL, args: { query: "what can Fabric do" } },
					],
				},
				{
					answer: "Fabric is where a software team delivers with agents.",
				},
			],
		});

		expect(seen[0].tools).toContain(TOOL);
		expect(mocks.stub("searchAvailableTools")).not.toHaveBeenCalled();
		expect(mocks.stub("executeMcpTool")).toHaveBeenCalledWith(
			expect.objectContaining({
				toolName: TOOL,
				args: { query: "what can Fabric do" },
				mcpConfigId: "fabric-ai-server",
			}),
		);
		expect(
			mocks.stub("createOrchestratorApprovalRequest"),
		).not.toHaveBeenCalled();
	});

	it("describes it as the catalogue does", () => {
		expect(FABRIC_SEARCH_DOCS_CATALOG_TOOL.name).toBe(TOOL);
		expect(FABRIC_SEARCH_DOCS_CATALOG_TOOL.description).toContain(
			"what Fabric itself is or can do",
		);
		expect(FABRIC_SEARCH_DOCS_CATALOG_TOOL.inputSchema).toEqual(
			FABRIC_SEARCH_DOCS_TOOL_DEFINITION.inputSchema,
		);
	});

	it("is attached even when the chat's Fabric tool list is empty", async () => {
		const { seen } = await runTurn(mocks, {
			message: "What is Fabric?",
			projectId: null,
			enabledFabricToolIds: [],
			preloadedResources: OFFERED,
			steps: [{ answer: "Done." }],
		});

		expect(seen[0].tools).toContain(TOOL);
	});
});

describe("the loop, for any other turn", () => {
	it("registers nothing, and sees the same tools and prompt as a turn from before it", async () => {
		const withoutField = await runTurn(mocks, {
			message: "What is Fabric?",
			projectId: null,
			preloadedResources: preloadWith(),
			steps: [{ answer: "Done." }],
		});
		installDefaultStubs(mocks);
		const before = await runTurn(mocks, {
			message: "What is Fabric?",
			projectId: null,
			steps: [{ answer: "Done." }],
		});

		expect(withoutField.seen[0].tools).not.toContain(TOOL);
		expect(withoutField.seen[0].tools).toEqual(before.seen[0].tools);
		expect(withoutField.seen[0].systemPrompt).toBe(
			before.seen[0].systemPrompt,
		);
	});

	it("registers nothing on a history recorded before the marker, even with the field", async () => {
		mocks.off.add(MARKER);
		const { seen } = await runTurn(mocks, {
			message: "What is Fabric?",
			projectId: null,
			preloadedResources: OFFERED,
			steps: [{ answer: "Done." }],
		});

		expect(seen[0].tools).not.toContain(TOOL);
	});

	it("never asks the marker when the preload sent no hint", async () => {
		const { patched } = await import("@temporalio/workflow");
		vi.mocked(patched).mockClear();
		await runTurn(mocks, {
			message: "What is Fabric?",
			projectId: null,
			steps: [{ answer: "Done." }],
		});

		expect(vi.mocked(patched).mock.calls.map(([id]) => id)).not.toContain(
			MARKER,
		);
	});

	it("asks the marker when the preload sent the hint", async () => {
		const { patched } = await import("@temporalio/workflow");
		vi.mocked(patched).mockClear();
		await runTurn(mocks, {
			message: "What is Fabric?",
			projectId: null,
			preloadedResources: OFFERED,
			steps: [{ answer: "Done." }],
		});

		expect(vi.mocked(patched).mock.calls.map(([id]) => id)).toContain(
			MARKER,
		);
	});
});
