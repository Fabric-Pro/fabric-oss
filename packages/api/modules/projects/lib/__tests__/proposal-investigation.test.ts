/**
 * Starting a proposal investigation and reading it: the one implementation
 * behind the oRPC procedures, the v1 routes and the MCP tools.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	getProposal: vi.fn(),
	setInvestigation: vi.fn(),
	start: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	getPendingBacklogProposal: mocks.getProposal,
	setPendingBacklogProposalInvestigation: mocks.setInvestigation,
}));
vi.mock("@repo/temporal", () => ({
	getTemporalClient: async () => ({ workflow: { start: mocks.start } }),
}));
vi.mock("../../../../lib/temporal-correlation", () => ({
	withCorrelationMemo: (options: unknown) => options,
}));

const {
	getProposalInvestigation,
	proposalInvestigationWorkflowId,
	startProposalInvestigation,
} = await import("../proposal-investigation");

const DONE = {
	status: "done",
	checkedAt: "2026-12-04T10:00:00.000Z",
	snapshots: [],
	changes: [],
};
const ROW = {
	id: "pbp-1",
	projectId: "p1",
	organizationId: "org-1",
	status: "PENDING",
	sourceMetadata: { investigation: DONE },
};
const input = {
	projectId: "p1",
	organizationId: "org-1",
	userId: "u1",
	proposalId: "pbp-1",
};

beforeEach(() => {
	vi.clearAllMocks();
	mocks.getProposal.mockResolvedValue(ROW);
	mocks.start.mockResolvedValue({ firstExecutionRunId: "run-1" });
});

describe("startProposalInvestigation", () => {
	it("stores running first, then starts one run per proposal", async () => {
		const result = await startProposalInvestigation(input);

		expect(result.workflowId).toBe(
			proposalInvestigationWorkflowId("pbp-1"),
		);
		expect(result.investigation.status).toBe("running");
		expect(mocks.setInvestigation).toHaveBeenCalledWith(
			"pbp-1",
			expect.objectContaining({ status: "running" }),
		);
		expect(mocks.setInvestigation.mock.invocationCallOrder[0]).toBeLessThan(
			mocks.start.mock.invocationCallOrder[0],
		);
		expect(mocks.start).toHaveBeenCalledWith(
			"investigateProposalWorkflow",
			expect.objectContaining({
				taskQueue: "ai-chat",
				workflowId: "proposal-investigation-pbp-1",
				workflowIdConflictPolicy: "FAIL",
				args: [
					{
						pendingProposalId: "pbp-1",
						projectId: "p1",
						organizationId: "org-1",
						userId: "u1",
						planEligible: true,
					},
				],
			}),
		);
	});

	it("refuses a proposal of another project or organization", async () => {
		for (const row of [
			null,
			{ ...ROW, projectId: "p2" },
			{ ...ROW, organizationId: "org-2" },
		]) {
			mocks.getProposal.mockResolvedValueOnce(row);
			await expect(
				startProposalInvestigation(input),
			).rejects.toMatchObject({
				code: "NOT_FOUND",
			});
		}
		expect(mocks.start).not.toHaveBeenCalled();
		expect(mocks.setInvestigation).not.toHaveBeenCalled();
	});

	it("refuses a proposal no longer waiting for review", async () => {
		mocks.getProposal.mockResolvedValueOnce({ ...ROW, status: "APPLIED" });

		await expect(startProposalInvestigation(input)).rejects.toMatchObject({
			code: "PRECONDITION_FAILED",
		});
		expect(mocks.start).not.toHaveBeenCalled();
	});

	it("answers CONFLICT while a run is going", async () => {
		const error = new Error("already started");
		error.name = "WorkflowExecutionAlreadyStartedError";
		mocks.start.mockRejectedValueOnce(error);

		await expect(startProposalInvestigation(input)).rejects.toMatchObject({
			code: "CONFLICT",
		});
	});

	it("puts the previous result back when the run cannot start", async () => {
		mocks.start.mockRejectedValueOnce(new Error("temporal down"));

		await expect(startProposalInvestigation(input)).rejects.toThrow(
			"temporal down",
		);
		expect(mocks.setInvestigation).toHaveBeenLastCalledWith("pbp-1", DONE);
	});
});

describe("getProposalInvestigation", () => {
	it("returns the stored investigation", async () => {
		expect(
			await getProposalInvestigation({
				projectId: "p1",
				organizationId: "org-1",
				proposalId: "pbp-1",
			}),
		).toEqual({ investigation: DONE });
	});

	it("returns null when none ran and refuses other tenants", async () => {
		mocks.getProposal.mockResolvedValueOnce({ ...ROW, sourceMetadata: {} });
		expect(
			await getProposalInvestigation({
				projectId: "p1",
				organizationId: "org-1",
				proposalId: "pbp-1",
			}),
		).toEqual({ investigation: null });

		await expect(
			getProposalInvestigation({
				projectId: "p1",
				organizationId: "org-2",
				proposalId: "pbp-1",
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
	});
});
