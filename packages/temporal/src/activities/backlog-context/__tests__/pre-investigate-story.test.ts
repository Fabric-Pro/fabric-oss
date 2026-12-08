/**
 * preInvestigateStoryActivity: one work item through the investigation
 * engine, with the project's threshold, a person's force, and the item's
 * earlier findings as the starting point.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockFind, mockUpdate, mockCanRead, mockRun } = vi.hoisted(() => ({
	mockFind: vi.fn(),
	mockUpdate: vi.fn(),
	mockCanRead: vi.fn(),
	mockRun: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	db: { userStory: { findFirst: mockFind, update: mockUpdate } },
}));
vi.mock("@repo/logs", () => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@temporalio/activity", () => ({
	Context: {
		current: () => {
			throw new Error("not in an activity");
		},
	},
}));
vi.mock("../../shared/chat-project-access", () => ({
	canReadChatProject: mockCanRead,
}));
vi.mock("../../../lib/proposal-investigation", () => ({
	runProposalInvestigation: mockRun,
}));

import { preInvestigateStoryActivity } from "../pre-investigate-story";

const PREVIOUS = {
	status: "done",
	checkedAt: "2026-12-01T10:00:00.000Z",
	snapshots: [],
	changes: [
		{
			ref: { index: 0, title: "Export fails" },
			summary: "Earlier finding.",
			answers: [],
			affected: [],
			conflicts: [],
			blockers: [],
			openQuestions: [],
		},
	],
};
const STORY = {
	id: "s1",
	kind: "BUG",
	title: "Export fails",
	description: "Nothing happens.",
	acceptanceCriteria: null,
	preInvestigation: PREVIOUS,
	project: {
		name: "Example",
		organizationId: "org-1",
		preInvestigateThreshold: 70,
	},
};
const INPUT = {
	storyId: "s1",
	projectId: "p1",
	userId: "u1",
	organizationId: "org-1",
};

beforeEach(() => {
	vi.clearAllMocks();
	mockFind.mockResolvedValue(STORY);
	mockCanRead.mockResolvedValue(true);
	mockRun.mockResolvedValue({
		status: "done",
		checkedAt: "2026-12-07T10:00:00.000Z",
		snapshots: [],
		changes: [PREVIOUS.changes[0]],
		assessments: [
			{ ref: { index: 0 }, score: 85, reason: "r", questions: [] },
		],
	});
});

describe("preInvestigateStoryActivity", () => {
	it("runs the item with the threshold and its earlier findings, keeping them visible while it runs", async () => {
		const result = await preInvestigateStoryActivity(INPUT);

		expect(result).toEqual({
			status: "done",
			investigated: true,
			score: 85,
		});
		expect(mockUpdate.mock.calls[0][0].data.preInvestigation).toMatchObject(
			{
				status: "running",
				changes: PREVIOUS.changes,
			},
		);
		const run = mockRun.mock.calls[0][0];
		expect(run).toMatchObject({
			threshold: 70,
			previous: PREVIOUS,
			changes: [
				{
					index: 0,
					type: "bug",
					action: "update",
					title: "Export fails",
				},
			],
		});
		expect(run.only).toBeUndefined();
	});

	it("investigates whatever the score when a person asked", async () => {
		await preInvestigateStoryActivity({ ...INPUT, force: true });

		expect(mockRun.mock.calls[0][0].only).toEqual([0]);
	});

	it("only scores the item on the spec update when the automatic run is off", async () => {
		mockFind.mockResolvedValueOnce({
			...STORY,
			project: { ...STORY.project, preInvestigateAuto: false },
		});

		await preInvestigateStoryActivity(INPUT);

		expect(mockRun.mock.calls[0][0].threshold).toBe(101);
	});

	it("still investigates a person's request when the automatic run is off", async () => {
		mockFind.mockResolvedValueOnce({
			...STORY,
			project: { ...STORY.project, preInvestigateAuto: false },
		});

		await preInvestigateStoryActivity({ ...INPUT, force: true });

		const run = mockRun.mock.calls[0][0];
		expect(run.only).toEqual([0]);
		expect(run.threshold).toBe(70);
	});

	it("skips an item of another organization", async () => {
		mockFind.mockResolvedValueOnce({
			...STORY,
			project: { ...STORY.project, organizationId: "org-2" },
		});

		expect(await preInvestigateStoryActivity(INPUT)).toEqual({
			status: "skipped",
			investigated: false,
			score: null,
		});
		expect(mockUpdate).not.toHaveBeenCalled();
		expect(mockRun).not.toHaveBeenCalled();
	});

	it("stores failed without running when the person cannot read the project", async () => {
		mockCanRead.mockResolvedValue(false);

		const result = await preInvestigateStoryActivity(INPUT);

		expect(result.status).toBe("failed");
		expect(mockRun).not.toHaveBeenCalled();
		expect(mockUpdate.mock.calls[0][0].data.preInvestigation).toMatchObject(
			{
				status: "failed",
				changes: PREVIOUS.changes,
			},
		);
	});
});
