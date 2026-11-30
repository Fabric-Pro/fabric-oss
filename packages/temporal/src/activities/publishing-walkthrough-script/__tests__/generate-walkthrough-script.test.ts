import {
	PUBLISHING_WALKTHROUGH_SCRIPT_AGENT_KEY,
	WALKTHROUGH_SCRIPT_SCAFFOLD,
} from "@repo/utils/publishing-walkthrough-script";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { generateWalkthroughScriptActivity } from "../generate-walkthrough-script";

const mocks = vi.hoisted(() => ({
	topic: vi.fn(),
	promptBinding: vi.fn(),
	planning: vi.fn(),
	decisions: vi.fn(),
	complete: vi.fn(),
	collect: vi.fn(),
	getModel: vi.fn(),
	generateText: vi.fn(),
	seed: vi.fn(),
}));

vi.mock("@repo/ai", () => ({
	generateText: mocks.generateText,
	getAIModelWithMetadata: mocks.getModel,
}));
vi.mock("@repo/ai/lib/output-token-budget", () => ({
	computeMaxOutputTokenBudget: () => undefined,
}));
vi.mock("@repo/database", () => ({
	db: { publishingTopic: { findFirst: mocks.topic } },
	effectiveContributorUserIds: () => [],
	completeTopicDraft: mocks.complete,
	failTopicDraft: vi.fn(),
	getBoundPromptForAgent: mocks.promptBinding,
	getEffectivePlanningAnalysis: mocks.planning,
	listTopicDecisions: mocks.decisions,
	logDraftRefusal: vi.fn(),
}));
vi.mock("@temporalio/activity", () => ({ heartbeat: vi.fn() }));
vi.mock("../../publishing-planning/collect-planning-context", () => ({
	collectPlanningContext: mocks.collect,
}));
vi.mock("../../publishing-shared", () => ({
	assertGenerationActorAuthorized: vi.fn(),
	resolveContributorNames: async () => [],
	seedWorkingDraftAfterCommit: mocks.seed,
}));

const request = {
	draftId: "draft-1",
	topicId: "topic-1",
	projectId: "project-1",
	organizationId: "org-1",
	actorUserId: "member-1",
	guidance: "Close with a fictional blue-queue example.",
};

function answer(decisionKind: string, subject: string, content: string) {
	const createdAt = new Date("2026-11-28T10:00:00Z");
	return {
		root: {
			id: `question-${decisionKind}`,
			kind: "QUESTION",
			status: "RESOLVED",
			decisionKind,
			subject,
			summary: `What should the draft say about ${subject}?`,
			createdAt,
		},
		replies: [
			{
				id: `reply-${decisionKind}`,
				authorType: "USER",
				status: "RESOLVED",
				content,
				createdAt,
			},
		],
	};
}

beforeEach(() => {
	vi.resetAllMocks();
	mocks.topic.mockResolvedValue({
		title: "Synthetic queue review",
		pitch: null,
		angle: null,
		subject: null,
		relevantFunctionTags: [],
		postTypeRecommendations: [],
		provenance: { docIds: ["document-1"] },
	});
	mocks.promptBinding.mockResolvedValue({
		id: "prompt-1",
		format: "HANDLEBARS",
		version: { version: 3, content: "Write a fictional walkthrough." },
	});
	mocks.planning.mockResolvedValue({
		effective: {
			prose: "Planning worksheet says to show the orange queue first.",
			data: {},
		},
	});
	mocks.decisions.mockResolvedValue([
		answer("OTHER", "Review flow", "Show the synthetic green queue label."),
		answer(
			"AUDIENCE_SCOPE",
			"Audience",
			"For fictional dispatch trainers.",
		),
	]);
	mocks.collect.mockResolvedValue({
		context: {
			stories: [],
			documents: [
				{
					title: "Sample queue notes",
					excerpt: "The violet queue is empty.",
				},
			],
			transcripts: [],
			repoPrs: [],
		},
		sourceRefs: { documents: ["document-1"] },
	});
	mocks.getModel.mockResolvedValue({
		model: "test-model",
		metadata: { modelString: "test-model" },
		trackUsage: vi.fn(),
	});
	mocks.generateText.mockResolvedValue({
		text: WALKTHROUGH_SCRIPT_SCAFFOLD,
		finishReason: "stop",
	});
	mocks.complete.mockResolvedValue({ persisted: true });
});

describe("Video Walkthrough Script generation", () => {
	it("passes the bound prompt and each reviewed input to the model invocation", async () => {
		await generateWalkthroughScriptActivity(request);

		expect(mocks.promptBinding).toHaveBeenCalledWith(
			expect.objectContaining({
				agentName: PUBLISHING_WALKTHROUGH_SCRIPT_AGENT_KEY,
				projectId: request.projectId,
				organizationId: request.organizationId,
			}),
		);
		expect(mocks.collect).toHaveBeenCalledWith(
			expect.objectContaining({
				userId: request.actorUserId,
				provenance: { docIds: ["document-1"] },
			}),
		);
		expect(mocks.generateText).toHaveBeenCalledTimes(1);
		const prompt = mocks.generateText.mock.calls[0]?.[0]?.prompt;
		expect(prompt).toContain("Write a fictional walkthrough.");
		expect(prompt).toContain(
			"Planning worksheet says to show the orange queue first.",
		);
		expect(prompt).toContain("Show the synthetic green queue label.");
		expect(prompt).toContain("For fictional dispatch trainers.");
		expect(prompt).toContain("The violet queue is empty.");
		expect(prompt).toContain(request.guidance);
		expect(mocks.complete).toHaveBeenCalledWith(
			expect.objectContaining({
				id: request.draftId,
				model: "test-model",
				promptSource: "BOUND",
				promptId: "prompt-1",
				promptVersion: 3,
			}),
		);
	});

	it("uses the scaffold before model resolution when a formal visual approval is refused", async () => {
		mocks.decisions.mockResolvedValue([
			answer(
				"ASSET_APPROVAL",
				"Sample queue screenshot",
				"Not confirmed — leave it out.",
			),
		]);

		await generateWalkthroughScriptActivity(request);

		expect(mocks.getModel).not.toHaveBeenCalled();
		expect(mocks.generateText).not.toHaveBeenCalled();
		expect(mocks.complete).toHaveBeenCalledWith(
			expect.objectContaining({
				id: request.draftId,
				model: null,
				content: { body: WALKTHROUGH_SCRIPT_SCAFFOLD },
			}),
		);
	});
});
