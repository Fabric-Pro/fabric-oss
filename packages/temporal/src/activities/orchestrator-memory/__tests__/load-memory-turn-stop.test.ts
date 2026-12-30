import { meetingInstructions } from "@repo/agent-prompts/meeting-decisions";
/**
 * Advisor Stop while the orchestrator loads its memory context.
 *
 * Both the episodic search and the load caught every failure and degraded to
 * an empty memory context, so a stopped chat turn's refused or aborted query
 * embedding was swallowed and initialization went on. In a chat turn
 * (`turnScope`, run inside the turn's dispatch guard the way the worker's
 * interceptor runs it) a stop leaves the activity; with no turn the empty
 * context is unchanged.
 */

import { getAIEmbeddingModel } from "@repo/ai";
import {
	buildOrchestratorMemoryContext,
	createEpisodicMemory,
	hasStoredEpisodes,
} from "@repo/database";
import { ApplicationFailure } from "@temporalio/common";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	embed: vi.fn(),
}));

vi.mock("@repo/ai", () => ({
	embed: mocks.embed,
	getAIModel: vi.fn(async () => ({})),
	generateText: vi.fn(async () => ({ text: "{}" })),
	getAIEmbeddingModel: vi.fn().mockResolvedValue({ id: "embedding-model" }),
}));

vi.mock("@repo/database", () => ({
	checkConversationTurnDispatchable: vi.fn(),
	hasStoredEpisodes: vi.fn().mockResolvedValue(true),
	buildOrchestratorMemoryContext: vi.fn().mockResolvedValue({
		preferences: {
			preferences: {},
			recentProjectIds: [],
			recentWorkspaceIds: [],
		},
		recentEpisodes: [],
		projectEpisodes: [],
		workspaceEpisodes: [],
		relevantEpisodes: [],
	}),
	createEpisodicMemory: vi
		.fn()
		.mockImplementation(async (data: Record<string, unknown>) => ({
			...data,
			id: "episode-example",
		})),
	renderOrchestratorMemoryContext: vi.fn(async (context: unknown) => ({
		text: "",
		context,
	})),
	learnPattern: vi.fn(),
	updateOrchestratorMemoryPreferences: vi.fn(),
	updateRecentActivity: vi.fn(),
}));

vi.mock("../../lib/memory-context-prompt", () => ({
	loadOrchestratorMemoryPrompt: vi.fn().mockResolvedValue(async () => ""),
}));

vi.mock("@repo/logs", () => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@repo/rag/lib/vector-store", () => ({
	hasEpisodeSearchCandidate: vi.fn().mockResolvedValue(true),
	searchSimilarEpisodes: vi.fn().mockResolvedValue([]),
	storeEpisodeEmbedding: vi.fn(),
}));

import {
	hasEpisodeSearchCandidate,
	searchSimilarEpisodes,
} from "@repo/rag/lib/vector-store";
import { runWithTurnDispatch } from "../../orchestrator/turn-dispatch";
import {
	createEpisodeFromExecutionActivity,
	loadOrchestratorMemoryActivity,
} from "../index";

const TURN_SCOPE = {
	turnId: "turn-example-1",
	executionId: "orch-example-1",
	userId: "user-example-1",
	organizationId: "org-example-1",
};

const INPUT = {
	userId: TURN_SCOPE.userId,
	organizationId: TURN_SCOPE.organizationId,
	currentQuery: "what did we decide about the launch date",
};

function turnStopped() {
	return ApplicationFailure.create({
		type: "TurnNotDispatchable",
		message: "Turn turn-example-1 may not make another model request",
		nonRetryable: true,
		details: [{ reason: "cancelled" }],
	});
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe("loadOrchestratorMemoryActivity", () => {
	const followUp = {
		...INPUT,
		currentQuery: "How does this work?",
		plainChatHistory: "included" as const,
		usageConversationId: "example-live",
	};

	it("keeps preferences without retrieving past chats when the answer source is complete", async () => {
		await loadOrchestratorMemoryActivity({
			...followUp,
			currentQuery: undefined,
			preferencesOnly: true,
		});
		expect(mocks.embed).not.toHaveBeenCalled();
		expect(hasStoredEpisodes).not.toHaveBeenCalled();
		expect(buildOrchestratorMemoryContext).toHaveBeenCalledWith(
			expect.objectContaining({
				skipRecent: true,
				relevantEpisodeIds: [],
			}),
		);
	});
	it("avoids embedding when the only episode is already in live history", async () => {
		vi.mocked(hasStoredEpisodes).mockResolvedValueOnce(false);
		await loadOrchestratorMemoryActivity(followUp);
		expect(hasStoredEpisodes).toHaveBeenCalledWith(
			INPUT.userId,
			INPUT.organizationId,
			"example-live",
		);
		expect(mocks.embed).not.toHaveBeenCalled();
		expect(buildOrchestratorMemoryContext).toHaveBeenCalledWith(
			expect.objectContaining({ skipRecent: true }),
		);
	});

	it("avoids embedding stored but unindexed history on a plain follow-up", async () => {
		vi.mocked(hasEpisodeSearchCandidate).mockResolvedValueOnce(false);
		await loadOrchestratorMemoryActivity(followUp);
		expect(hasEpisodeSearchCandidate).toHaveBeenCalledWith(
			expect.objectContaining({
				userId: INPUT.userId,
				organizationId: INPUT.organizationId,
				excludeConversationIds: ["example-live"],
			}),
		);
		expect(getAIEmbeddingModel).not.toHaveBeenCalled();
		expect(mocks.embed).not.toHaveBeenCalled();
		expect(buildOrchestratorMemoryContext).toHaveBeenCalledWith(
			expect.objectContaining({
				skipRecent: true,
				relevantEpisodeIds: [],
			}),
		);
	});

	it("keeps semantic matches from other threads for plain follow-ups", async () => {
		mocks.embed.mockResolvedValue({ embedding: [0.1] });
		await loadOrchestratorMemoryActivity(followUp);
		expect(searchSimilarEpisodes).toHaveBeenCalledWith(
			expect.objectContaining({
				excludeConversationIds: ["example-live"],
			}),
		);
	});

	it.each([
		"In the Orders project roadmap, search for shipment review and verify any delay.",
		"What is the status of F-021 in the Orders project?",
		"In Orders project, status of F-021",
		"In the Équipe project roadmap, search for F-021. What is its current status?",
		"In the History project, status of F-021",
	])(
		"skips unrelated episodes and embeddings for %s",
		async (currentQuery) => {
			await loadOrchestratorMemoryActivity({
				...followUp,
				currentQuery,
			});
			expect(hasStoredEpisodes).not.toHaveBeenCalled();
			expect(mocks.embed).not.toHaveBeenCalled();
			expect(buildOrchestratorMemoryContext).toHaveBeenCalledWith(
				expect.objectContaining({
					skipRecent: true,
					relevantEpisodeIds: [],
				}),
			);
		},
	);
	it.each([
		[
			`${meetingInstructions}\n\nMy input (reference only):\n> Lee agreed to send the update.`,
			true,
		],
		[meetingInstructions, false],
		["What is a database index? Answer in one sentence.", true],
		["What was our last decision? Answer in one sentence.", false],
		[
			"What is a database index? Answer in one sentence. Check my notes.",
			false,
		],
	] as const)("scopes history for %s", async (currentQuery, focused) => {
		await loadOrchestratorMemoryActivity({
			...followUp,
			plainChatHistory: "empty",
			currentQuery,
		});
		const options = vi.mocked(buildOrchestratorMemoryContext).mock
			.calls[0][0];
		expect(Boolean(options.skipRecent)).toBe(focused);
		if (focused) {
			expect(mocks.embed).not.toHaveBeenCalled();
			expect(searchSimilarEpisodes).not.toHaveBeenCalled();
		}
	});
	it.each(["empty", "included"] as const)(
		"keeps preferences without searching other chats for a definition (%s)",
		async (plainChatHistory) => {
			await loadOrchestratorMemoryActivity({
				...followUp,
				plainChatHistory,
				currentQuery: "What is a service catalog?",
			});
			expect(hasStoredEpisodes).not.toHaveBeenCalled();
			expect(mocks.embed).not.toHaveBeenCalled();
			expect(searchSimilarEpisodes).not.toHaveBeenCalled();
			expect(buildOrchestratorMemoryContext).toHaveBeenCalledWith(
				expect.objectContaining({
					skipRecent: true,
					relevantEpisodeIds: [],
					userId: INPUT.userId,
					organizationId: INPUT.organizationId,
				}),
			);
		},
	);
	it.each([
		{
			plainChatHistory: "empty" as const,
			currentQuery:
				"Show a bar chart of receipts in May (4) and June (5)",
		},
		{ currentQuery: "Show a chart of previous decisions" },
		{ currentQuery: "What is the decision from earlier?" },
		{
			currentQuery:
				"Search project notes for the launch we discussed yesterday",
		},
		{ projectId: "example-project" },
		{ workspaceId: "example-workspace" },
		{ plainChatHistory: undefined },
		{
			projectId: "example-project",
			currentQuery: "What is a service catalog?",
		},
		{ currentQuery: "What is the last decision?" },
	])(
		"does not exclude the live thread from recall for %o",
		async (overrides) => {
			mocks.embed.mockResolvedValue({ embedding: [0.1] });
			await loadOrchestratorMemoryActivity({ ...followUp, ...overrides });
			expect(hasStoredEpisodes).toHaveBeenCalledWith(
				INPUT.userId,
				INPUT.organizationId,
				undefined,
			);
			expect(
				vi.mocked(buildOrchestratorMemoryContext).mock.calls[0][0]
					.skipRecent,
			).toBe(overrides.plainChatHistory === "empty" ? true : undefined);
			expect(searchSimilarEpisodes).toHaveBeenCalledWith(
				expect.objectContaining({ excludeConversationIds: [] }),
			);
		},
	);
	it("carries execution origin through episode creation without using its binding", async () => {
		mocks.embed.mockResolvedValue({ embedding: [0.1] });
		const usageOrigin = {
			conversationId: "turn-conversation",
			frameId: "turn-frame",
			projectId: "origin-project",
			featureKey: "chat-agent" as const,
		};
		await createEpisodeFromExecutionActivity({
			...INPUT,
			usageOrigin,
			projectId: "episode-project",
			conversationId: "execution-binding",
			executionId: "execution-example",
			taskDescription: "Plan launch",
			steps: [],
			toolsUsed: [],
			agentsUsed: [],
			outcome: "success",
			conversationStartedAt: new Date(0),
		});
		expect(getAIEmbeddingModel).toHaveBeenCalledWith({
			callPurpose: "memory-storage-embedding",
			userId: INPUT.userId,
			organizationId: INPUT.organizationId,
			...usageOrigin,
		});
		expect(createEpisodicMemory).toHaveBeenCalledWith(
			expect.objectContaining({
				conversationId: "execution-binding",
				projectId: "episode-project",
			}),
		);
	});

	it("keeps accounting origin separate from memory retrieval scope", async () => {
		mocks.embed.mockResolvedValue({ embedding: [0.1] });
		const usageOrigin = {
			conversationId: "turn-conversation",
			frameId: "turn-frame",
			projectId: "origin-project",
			featureKey: "chat-agent" as const,
		};
		await loadOrchestratorMemoryActivity({
			...INPUT,
			projectId: "retrieval-project",
			usageOrigin,
		});
		expect(getAIEmbeddingModel).toHaveBeenCalledWith({
			callPurpose: "memory-search-embedding",
			userId: INPUT.userId,
			organizationId: INPUT.organizationId,
			...usageOrigin,
		});
		expect(searchSimilarEpisodes).toHaveBeenCalledWith(
			expect.objectContaining({ projectId: "retrieval-project" }),
		);
	});
	it("rethrows a stop from the episodic search embedding in a chat turn", async () => {
		const stop = turnStopped();
		mocks.embed.mockRejectedValue(stop);

		await expect(
			runWithTurnDispatch(TURN_SCOPE, () =>
				loadOrchestratorMemoryActivity({
					...INPUT,
					turnScope: TURN_SCOPE,
				}),
			),
		).rejects.toBe(stop);
	});

	it("keeps the empty memory context with no turn", async () => {
		mocks.embed.mockRejectedValue(turnStopped());

		const result = await loadOrchestratorMemoryActivity(INPUT);

		expect(result.memoryContextPrompt).toBe("");
		expect(result.relevantEpisodes).toEqual([]);
	});
});

it.each(["conversation-example", undefined])(
	"uses only the supplied memory-recall conversation (%s)",
	async (usageConversationId) => {
		const { getAIEmbeddingModel } = await import("@repo/ai");
		mocks.embed.mockResolvedValue({ embedding: [0.1] });
		await loadOrchestratorMemoryActivity({ ...INPUT, usageConversationId });
		expect(
			vi.mocked(getAIEmbeddingModel).mock.calls[0][0].conversationId,
		).toBe(usageConversationId);
	},
);

it.each(["conversation-example", undefined])(
	"keeps summary binding ids out of usage (%s)",
	async (usageConversationId) => {
		const { getAIModel } = await import("@repo/ai");
		const { summarizeConversationActivity } = await import("../index");
		await summarizeConversationActivity({
			userId: "user-example",
			conversationId: "binding-example",
			usageConversationId,
			messages: [
				{ role: "user", content: "question" },
				{ role: "user", content: "follow-up" },
			],
			conversationStartedAt: new Date(0),
		});
		expect(vi.mocked(getAIModel).mock.calls[0][1]?.callPurpose).toBe(
			"memory-summary",
		);
		expect(vi.mocked(getAIModel).mock.calls[0][1]?.conversationId).toBe(
			usageConversationId,
		);
	},
);

it.each(["conversation-example", undefined])(
	"keeps episode binding ids out of usage (%s)",
	async (usageConversationId) => {
		const { createEpisodicMemory } = await import("@repo/database");
		const { getAIEmbeddingModel } = await import("@repo/ai");
		const { createEpisodicMemoryActivity } = await import("../index");
		vi.mocked(createEpisodicMemory).mockResolvedValue({
			id: "episode-example",
			title: "summary",
			summary: "text",
			keyTopics: [],
		} as never);
		mocks.embed.mockResolvedValue({ embedding: [0.1] });
		await createEpisodicMemoryActivity({
			executionId: "execution-example",
			userId: "user-example",
			conversationId: "execution-binding-example",
			usageConversationId,
			toolsUsed: [],
			agentsUsed: [],
			title: "summary",
			summary: "text",
			keyTopics: [],
			userIntents: [],
			outcome: "success",
			messageCount: 1,
			turnCount: 1,
			conversationStartedAt: new Date(0),
		});
		expect(
			vi.mocked(getAIEmbeddingModel).mock.calls[0][0].conversationId,
		).toBe(usageConversationId);
	},
);
