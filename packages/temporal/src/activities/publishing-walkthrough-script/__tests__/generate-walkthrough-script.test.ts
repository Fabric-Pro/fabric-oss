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
	signal: vi.fn(),
	deadline: vi.fn(),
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
vi.mock("../../lib/activity-liveness", () => ({
	requestAbortSignal: mocks.signal,
	currentActivityAttemptDeadline: mocks.deadline,
	withHeartbeatTicker: (run: () => Promise<unknown>) => run(),
}));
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
	mocks.signal.mockReturnValue(new AbortController().signal);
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
		sourceRefs: {
			documents: ["document-1"],
			unresolved: { transcriptIds: [] },
		},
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
	it("withholds stale Planning prose when a linked transcript is no longer readable", async () => {
		mocks.collect.mockResolvedValue({
			context: {
				stories: [],
				documents: [],
				transcripts: [],
				repoPrs: [],
			},
			sourceRefs: {
				unresolved: { transcriptIds: ["withheld-transcript"] },
			},
		});
		await generateWalkthroughScriptActivity(request);
		expect(mocks.generateText).not.toHaveBeenCalled();
		expect(mocks.complete).toHaveBeenCalledWith(
			expect.objectContaining({
				content: { body: WALKTHROUGH_SCRIPT_SCAFFOLD },
			}),
		);
	});

	it("replaces incomplete model output with the safe structured scaffold", async () => {
		mocks.generateText.mockResolvedValue({
			text: "A paragraph with no scenes.",
			finishReason: "stop",
		});
		await generateWalkthroughScriptActivity(request);
		expect(mocks.complete).toHaveBeenCalledWith(
			expect.objectContaining({
				content: { body: WALKTHROUGH_SCRIPT_SCAFFOLD },
			}),
		);
	});

	it("does not commit a provider result after cancellation", async () => {
		const controller = new AbortController();
		mocks.signal.mockReturnValue(controller.signal);
		mocks.generateText.mockImplementation(async () => {
			controller.abort();
			return { text: WALKTHROUGH_SCRIPT_SCAFFOLD, finishReason: "stop" };
		});
		await expect(
			generateWalkthroughScriptActivity(request),
		).rejects.toThrow();
		expect(mocks.generateText).toHaveBeenCalledWith(
			expect.objectContaining({ abortSignal: controller.signal }),
		);
		expect(mocks.complete).not.toHaveBeenCalled();
		expect(mocks.seed).not.toHaveBeenCalled();
	});

	it("passes the activity deadline to the durable completion fence", async () => {
		const deadline = new Date(Date.now() + 60_000);
		mocks.deadline.mockReturnValue(deadline);
		await generateWalkthroughScriptActivity(request);
		expect(mocks.complete).toHaveBeenCalledWith(
			expect.objectContaining({ notAfter: deadline }),
		);
	});

	it("uses a scaffold for an unresolved visual blocker", async () => {
		mocks.decisions.mockResolvedValue([
			{
				root: {
					kind: "BLOCKER",
					status: "OPEN",
					decisionKind: "MISSING_ASSET",
					subject: "Queue screenshot",
				},
				replies: [],
			},
		]);
		await generateWalkthroughScriptActivity(request);
		expect(mocks.generateText).not.toHaveBeenCalled();
		expect(mocks.complete).toHaveBeenCalledWith(
			expect.objectContaining({
				content: { body: WALKTHROUGH_SCRIPT_SCAFFOLD },
			}),
		);
	});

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
