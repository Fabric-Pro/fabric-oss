/**
 * Starting a work item's pre-investigation and reading it: the one
 * implementation behind the oRPC procedures, the v1 routes and the MCP tools.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	findStory: vi.fn(),
	updateStory: vi.fn(),
	start: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	db: {
		userStory: { findFirst: mocks.findStory, update: mocks.updateStory },
	},
}));
vi.mock("@repo/temporal", () => ({
	getTemporalClient: async () => ({ workflow: { start: mocks.start } }),
}));
vi.mock("../../../../lib/temporal-correlation", () => ({
	withCorrelationMemo: (options: unknown) => options,
}));

const {
	getStoryPreInvestigation,
	startStoryPreInvestigation,
	storyPreInvestigationWorkflowId,
} = await import("../story-pre-investigation");

const DONE = {
	status: "done",
	checkedAt: "2026-12-04T10:00:00.000Z",
	snapshots: [],
	changes: [],
	assessments: [{ ref: { index: 0 }, score: 40, reason: "r", questions: [] }],
};
const STORY = {
	id: "s1",
	preInvestigation: DONE,
	project: { organizationId: "org-1" },
};
const input = {
	projectId: "p1",
	organizationId: "org-1",
	userId: "u1",
	storyId: "s1",
};

beforeEach(() => {
	vi.clearAllMocks();
	mocks.findStory.mockResolvedValue(STORY);
	mocks.start.mockResolvedValue({ firstExecutionRunId: "run-1" });
});

describe("startStoryPreInvestigation", () => {
	it("keeps the earlier score visible as running, then starts one run per item", async () => {
		const result = await startStoryPreInvestigation(input);

		expect(result.workflowId).toBe(storyPreInvestigationWorkflowId("s1"));
		expect(
			mocks.updateStory.mock.calls[0][0].data.preInvestigation,
		).toMatchObject({
			status: "running",
			assessments: DONE.assessments,
		});
		expect(mocks.start).toHaveBeenCalledWith(
			"preInvestigateStoryWorkflow",
			expect.objectContaining({
				taskQueue: "ai-chat",
				workflowId: "story-pre-investigation-s1",
				workflowIdConflictPolicy: "FAIL",
				args: [
					{
						storyId: "s1",
						projectId: "p1",
						organizationId: "org-1",
						userId: "u1",
						force: true,
						planEligible: true,
					},
				],
			}),
		);
	});

	it("passes force false for the spec update's threshold run", async () => {
		await startStoryPreInvestigation({ ...input, force: false });

		expect(mocks.start.mock.calls[0][1].args[0].force).toBe(false);
	});

	it("refuses an item of another project or organization", async () => {
		for (const story of [
			null,
			{ ...STORY, project: { organizationId: "org-2" } },
		]) {
			mocks.findStory.mockResolvedValueOnce(story);
			await expect(
				startStoryPreInvestigation(input),
			).rejects.toMatchObject({
				code: "NOT_FOUND",
			});
		}
		expect(mocks.start).not.toHaveBeenCalled();
	});

	it("answers CONFLICT while a run is going and restores the result when it cannot start", async () => {
		const busy = new Error("already started");
		busy.name = "WorkflowExecutionAlreadyStartedError";
		mocks.start.mockRejectedValueOnce(busy);
		await expect(startStoryPreInvestigation(input)).rejects.toMatchObject({
			code: "CONFLICT",
		});

		mocks.start.mockRejectedValueOnce(new Error("temporal down"));
		await expect(startStoryPreInvestigation(input)).rejects.toThrow(
			"temporal down",
		);
		expect(
			mocks.updateStory.mock.calls.at(-1)?.[0].data.preInvestigation,
		).toEqual(DONE);
	});
});

describe("getStoryPreInvestigation", () => {
	it("returns the stored result, or null", async () => {
		expect(await getStoryPreInvestigation(input)).toEqual({
			investigation: DONE,
		});
		mocks.findStory.mockResolvedValueOnce({
			...STORY,
			preInvestigation: null,
		});
		expect(await getStoryPreInvestigation(input)).toEqual({
			investigation: null,
		});
	});
});
