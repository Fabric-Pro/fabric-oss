/**
 * investigateBacklogProposalActivity: guards the proposal's tenant and the
 * person's access, stores "running" first, then the result; reads the
 * proposal's changes as the investigation needs them.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockGet, mockSet, mockProjectFind, mockCanRead, mockRun } = vi.hoisted(
	() => ({
		mockGet: vi.fn(),
		mockSet: vi.fn(),
		mockProjectFind: vi.fn(),
		mockCanRead: vi.fn(),
		mockRun: vi.fn(),
	}),
);

vi.mock("@repo/database", () => ({
	db: { project: { findUnique: mockProjectFind } },
	getPendingBacklogProposal: mockGet,
	setPendingBacklogProposalInvestigation: mockSet,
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

import {
	investigateBacklogProposalActivity,
	readInvestigationChanges,
} from "../investigate-proposal";

const INPUT = {
	pendingProposalId: "pbp-1",
	projectId: "proj-1",
	userId: "user-1",
	organizationId: "org-1",
};

const ROW = {
	id: "pbp-1",
	projectId: "proj-1",
	organizationId: "org-1",
	status: "PENDING",
	proposal: {
		changes: [
			{
				type: "bug",
				action: "create",
				title: { to: "Export fails" },
				description: { to: "Nothing happens." },
				reasoning: "Said in the sync.",
			},
		],
	},
	sourceMetadata: { transcript: "We saw export fail." },
};

beforeEach(() => {
	vi.clearAllMocks();
	mockGet.mockResolvedValue(ROW);
	mockCanRead.mockResolvedValue(true);
	mockProjectFind.mockResolvedValue({ name: "Example" });
	mockRun.mockResolvedValue({
		status: "done",
		checkedAt: "2026-12-04T10:00:00.000Z",
		snapshots: [],
		changes: [],
	});
});

describe("investigateBacklogProposalActivity", () => {
	it("stores running, then the result", async () => {
		const result = await investigateBacklogProposalActivity(INPUT);

		expect(result).toEqual({ status: "done", investigatedChanges: 0 });
		expect(mockSet).toHaveBeenCalledTimes(2);
		expect(mockSet.mock.calls[0][1]).toMatchObject({ status: "running" });
		expect(mockSet.mock.calls[1][1]).toMatchObject({ status: "done" });
		expect(mockRun).toHaveBeenCalledWith(
			expect.objectContaining({
				projectId: "proj-1",
				organizationId: "org-1",
				projectName: "Example",
				sourceText: "We saw export fail.",
				changes: [
					expect.objectContaining({
						index: 0,
						type: "bug",
						title: "Export fails",
						description: "Nothing happens.",
					}),
				],
			}),
		);
	});

	it("only scores the items after a meeting when the automatic run is off", async () => {
		mockProjectFind.mockResolvedValue({
			name: "Example",
			preInvestigateThreshold: 60,
			preInvestigateAuto: false,
		});

		await investigateBacklogProposalActivity({ ...INPUT, automatic: true });

		expect(mockRun.mock.calls[0][0].threshold).toBe(101);
	});

	it("keeps the threshold for a person's request when the automatic run is off", async () => {
		mockProjectFind.mockResolvedValue({
			name: "Example",
			preInvestigateThreshold: 60,
			preInvestigateAuto: false,
		});

		await investigateBacklogProposalActivity(INPUT);

		expect(mockRun.mock.calls[0][0].threshold).toBe(60);
	});

	it("skips a proposal of another project, tenant or state", async () => {
		for (const row of [
			null,
			{ ...ROW, projectId: "other" },
			{ ...ROW, organizationId: "other-org" },
			{ ...ROW, status: "APPLIED" },
		]) {
			mockGet.mockResolvedValueOnce(row);
			expect(await investigateBacklogProposalActivity(INPUT)).toEqual({
				status: "skipped",
				investigatedChanges: 0,
			});
		}
		expect(mockSet).not.toHaveBeenCalled();
		expect(mockRun).not.toHaveBeenCalled();
	});

	it("stores failed without investigating when the person cannot read the project", async () => {
		mockCanRead.mockResolvedValue(false);

		const result = await investigateBacklogProposalActivity(INPUT);

		expect(result.status).toBe("failed");
		expect(mockSet).toHaveBeenCalledTimes(1);
		expect(mockSet.mock.calls[0][1]).toMatchObject({ status: "failed" });
		expect(mockRun).not.toHaveBeenCalled();
	});
});

describe("readInvestigationChanges", () => {
	it("keeps the proposal index and skips changes without a title", () => {
		expect(
			readInvestigationChanges({
				changes: [
					{ type: "feature", title: { to: "" } },
					{
						title: { to: "Second" },
						acceptanceCriteria: { to: "AC" },
					},
				],
			}),
		).toEqual([
			{
				index: 1,
				type: "feature",
				action: "create",
				title: "Second",
				description: null,
				acceptanceCriteria: "AC",
				reasoning: null,
			},
		]);
		expect(readInvestigationChanges(null)).toEqual([]);
	});
});
