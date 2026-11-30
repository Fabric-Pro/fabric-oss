import { beforeEach, describe, expect, it, vi } from "vitest";

const activityStubs = vi.hoisted(() => ({
	preloadResourcesActivity: vi.fn(),
	loadOrchestratorMemoryActivity: vi.fn(),
	updateRecentActivityActivity: vi.fn(),
	initializeLettaMemory: vi.fn(),
	getHybridRoutingSuggestions: vi.fn(),
	applyPolicyEnrichment: vi.fn(),
	applyFabricPatternEnrichment: vi.fn(),
	loadInstanceMemoryActivity: vi.fn(),
	createSandboxActivity: vi.fn(),
	updateWeaveExecutionActivity: vi.fn(),
	getProjectMetadataActivity: vi.fn(),
}));

vi.mock("@temporalio/workflow", () => ({
	log: {
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		debug: vi.fn(),
	},
	proxyActivities: vi.fn(() => activityStubs),
	patched: vi.fn(() => true),
	workflowInfo: vi.fn(() => ({ unsafe: { isReplaying: false } })),
}));

import { patched } from "@temporalio/workflow";
import { executeInitializationPhase } from "../src/workflows/orchestrator/phases/initialization";
import { createInitialState } from "../src/workflows/orchestrator/types";

describe("orchestrator initialization repository description patch", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		activityStubs.preloadResourcesActivity.mockResolvedValue({
			mcpTools: [],
			toolMap: {},
			agents: [],
			loadDurationMs: 5,
			workflowGuidance: "",
		});
		activityStubs.loadOrchestratorMemoryActivity.mockResolvedValue({
			preferences: {
				preferences: {},
				recentProjectIds: [],
				recentWorkspaceIds: [],
			},
			memoryContextPrompt: "",
			relevantEpisodes: [],
			recentEpisodes: [],
		});
		activityStubs.updateRecentActivityActivity.mockResolvedValue(undefined);
		activityStubs.initializeLettaMemory.mockResolvedValue(null);
		activityStubs.getHybridRoutingSuggestions.mockResolvedValue({
			suggestions: [],
			warnings: [],
			stats: {},
		});
		activityStubs.applyPolicyEnrichment.mockResolvedValue({
			blocked: false,
			enrichedMessage: "Inspect repo",
			systemPromptAdditions: "",
		});
		activityStubs.applyFabricPatternEnrichment.mockResolvedValue({
			fabricAvailable: false,
			composedPrompt: "",
			cacheHits: 0,
			components: {},
		});
		activityStubs.loadInstanceMemoryActivity.mockResolvedValue({
			fileCount: 0,
			memoryPrompt: "",
		});
		activityStubs.getProjectMetadataActivity.mockResolvedValue({
			id: "proj-1",
			name: "Example Project",
			repositoryRoles: [
				{
					url: "https://github.com/example-org/checkout",
					provider: "GITHUB",
					roleTag: "Checkout",
					description: "Cart and payment flows",
				},
			],
		});
	});

	async function runInit() {
		const input = {
			executionId: "exec-1",
			message: "Inspect repo",
			userId: "user-1",
			organizationId: "org-1",
			projectId: "proj-1",
			executionMode: "default",
			history: [],
			systemPrompt: "Base prompt",
		} as any;
		const state = createInitialState(input);
		const result = await executeInitializationPhase(state, input, vi.fn());
		expect(result.success).toBe(true);
		return result.data?.enrichedSystemPrompt ?? "";
	}

	it("omits repository descriptions when replaying before orchestrator-repository-description-v1", async () => {
		vi.mocked(patched).mockImplementation(
			(id: string) => id !== "orchestrator-repository-description-v1",
		);

		const prompt = await runInit();

		expect(prompt).toContain(
			"- https://github.com/example-org/checkout [Role: Checkout]",
		);
		expect(prompt).not.toContain("Cart and payment flows");
	});

	it("includes repository descriptions when orchestrator-repository-description-v1 is patched", async () => {
		vi.mocked(patched).mockReturnValue(true);

		const prompt = await runInit();

		expect(prompt).toContain(
			'- https://github.com/example-org/checkout [Role: Checkout]: "Cart and payment flows"',
		);
	});
});
