/**
 * The context-summarization dispatcher allows at most one live run per
 * project: an in-progress summary row or a duplicate start under the
 * project's deterministic workflow id is "not started", while any other start
 * failure is surfaced. Cancelling flips the row even when the workflow handle
 * cannot be cancelled.
 */
import { WorkflowExecutionAlreadyStartedError } from "@temporalio/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	getInProgressContextSummary: vi.fn(),
	cancelContextSummary: vi.fn(),
	getClient: vi.fn(),
	start: vi.fn(),
	getHandle: vi.fn(),
	cancel: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	getInProgressContextSummary: mocks.getInProgressContextSummary,
	cancelContextSummary: mocks.cancelContextSummary,
}));
vi.mock("../../client", () => ({ getTemporalClient: mocks.getClient }));

import {
	cancelContextSummarizationWorkflow,
	startContextSummarizationWorkflow,
} from "../start-context-summarization";

const PROJECT = "project-1";
const WORKFLOW_ID = `context-summarization-${PROJECT}`;
const input = {
	projectId: PROJECT,
	userId: "user-1",
	organizationId: "org-1",
	trigger: "MANUAL" as const,
};
const tenant = {
	projectId: PROJECT,
	userId: "user-1",
	organizationId: "org-1",
};

beforeEach(() => {
	vi.resetAllMocks();
	mocks.getClient.mockResolvedValue({
		workflow: { start: mocks.start, getHandle: mocks.getHandle },
	});
	mocks.getHandle.mockReturnValue({ cancel: mocks.cancel });
	mocks.getInProgressContextSummary.mockResolvedValue(null);
});

describe("startContextSummarizationWorkflow", () => {
	it("starts one run under the project's deterministic id with the FAIL conflict policy", async () => {
		mocks.start.mockResolvedValue(undefined);

		const result = await startContextSummarizationWorkflow(input);

		expect(result).toEqual({ workflowId: WORKFLOW_ID, started: true });
		expect(mocks.getInProgressContextSummary).toHaveBeenCalledWith(tenant);
		expect(mocks.start).toHaveBeenCalledExactlyOnceWith(
			"contextSummarizationWorkflow",
			{
				taskQueue: "fabric-worker",
				workflowId: WORKFLOW_ID,
				workflowIdConflictPolicy: "FAIL",
				args: [input],
			},
		);
	});

	it("does not start when a summary is already in progress", async () => {
		mocks.getInProgressContextSummary.mockResolvedValue({
			id: "summary-1",
		});

		const result = await startContextSummarizationWorkflow(input);

		expect(result).toEqual({ workflowId: WORKFLOW_ID, started: false });
		expect(mocks.getClient).not.toHaveBeenCalled();
		expect(mocks.start).not.toHaveBeenCalled();
	});

	it("reports a duplicate start as not started", async () => {
		mocks.start.mockRejectedValue(
			new WorkflowExecutionAlreadyStartedError(
				"Workflow execution already started",
				WORKFLOW_ID,
				"contextSummarizationWorkflow",
			),
		);

		const result = await startContextSummarizationWorkflow(input);

		expect(result).toEqual({ workflowId: WORKFLOW_ID, started: false });
	});

	it("rethrows any other start failure", async () => {
		const failure = new Error("Temporal unreachable");
		mocks.start.mockRejectedValue(failure);

		await expect(startContextSummarizationWorkflow(input)).rejects.toBe(
			failure,
		);
	});
});

describe("cancelContextSummarizationWorkflow", () => {
	it("cancels nothing when no summary is in progress", async () => {
		const result = await cancelContextSummarizationWorkflow(tenant);

		expect(result).toEqual({ cancelled: false });
		expect(mocks.getInProgressContextSummary).toHaveBeenCalledWith(tenant);
		expect(mocks.getHandle).not.toHaveBeenCalled();
		expect(mocks.cancel).not.toHaveBeenCalled();
		expect(mocks.cancelContextSummary).not.toHaveBeenCalled();
	});

	it("cancels the run and flips the in-progress row", async () => {
		mocks.getInProgressContextSummary.mockResolvedValue({
			id: "summary-1",
		});
		mocks.cancel.mockResolvedValue(undefined);

		const result = await cancelContextSummarizationWorkflow(tenant);

		expect(result).toEqual({ cancelled: true });
		expect(mocks.getHandle).toHaveBeenCalledWith(WORKFLOW_ID);
		expect(mocks.cancel).toHaveBeenCalledTimes(1);
		expect(mocks.cancelContextSummary).toHaveBeenCalledWith("summary-1");
	});

	it("still flips the row when the workflow handle cannot be cancelled", async () => {
		mocks.getInProgressContextSummary.mockResolvedValue({
			id: "summary-1",
		});
		mocks.cancel.mockRejectedValue(new Error("workflow not found"));

		const result = await cancelContextSummarizationWorkflow(tenant);

		expect(result).toEqual({ cancelled: true });
		expect(mocks.cancelContextSummary).toHaveBeenCalledWith("summary-1");
	});
});
