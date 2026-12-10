/**
 * Context-quality recovery restarts an unfinished evaluation under the run's
 * own recorded workflow id, never a new one. A finished run whose cleanup is
 * settled is left alone, a run that is already live is not counted as
 * started, and any other start failure stops the sweep.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	updateMany: vi.fn(),
	findRuns: vi.fn(),
	getRun: vi.fn(),
	purge: vi.fn(),
	getClient: vi.fn(),
	start: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	db: { projectContextQualityRun: { updateMany: mocks.updateMany } },
}));
vi.mock("@repo/database/prisma/queries/projects/context-quality-runs", () => ({
	findContextQualityRunsForRecovery: mocks.findRuns,
	getContextQualityRunForWorker: mocks.getRun,
	purgeContextQualityRunSnapshot: mocks.purge,
}));
vi.mock("../../client", () => ({ getTemporalClient: mocks.getClient }));

import { CONTEXT_QUALITY_TASK_QUEUE } from "../../task-queues";
import { recoverContextQualityEvaluations } from "../context-quality-recovery";

function row(id: string) {
	return { id, organizationId: "org-1", projectId: "project-1" };
}

function run(
	id: string,
	status: string,
	cleanupStatus: string,
	workflowId = `context-quality-${id}`,
) {
	return {
		id,
		organizationId: "org-1",
		projectId: "project-1",
		requestedBy: "user-1",
		status,
		cleanupStatus,
		workflowId,
	};
}

function alreadyStarted(): Error {
	const error = new Error("Workflow execution already started");
	error.name = "WorkflowExecutionAlreadyStartedError";
	return error;
}

beforeEach(() => {
	vi.resetAllMocks();
	mocks.getClient.mockResolvedValue({ workflow: { start: mocks.start } });
	mocks.updateMany.mockResolvedValue({ count: 1 });
	mocks.purge.mockResolvedValue(0);
	mocks.start.mockResolvedValue(undefined);
});

describe("recoverContextQualityEvaluations", () => {
	it("restarts an unfinished run under its recorded workflow id and counts it", async () => {
		mocks.findRuns.mockResolvedValue([row("run-1")]);
		mocks.getRun.mockResolvedValue(
			run("run-1", "RUNNING", "PENDING", "context-quality-recorded-id"),
		);

		const result = await recoverContextQualityEvaluations();

		expect(result).toEqual({ visited: 1, started: 1, purged: 0 });
		expect(mocks.start).toHaveBeenCalledExactlyOnceWith(
			"contextQualityEvaluationWorkflow",
			{
				workflowId: "context-quality-recorded-id",
				taskQueue: CONTEXT_QUALITY_TASK_QUEUE,
				workflowExecutionTimeout: "1 hour",
				args: [
					{
						evaluationRunId: "run-1",
						organizationId: "org-1",
						projectId: "project-1",
						requesterUserId: "user-1",
					},
				],
			},
		);
		expect(mocks.getRun).toHaveBeenCalledWith({
			organizationId: "org-1",
			projectId: "project-1",
			runId: "run-1",
		});
	});

	it.each([
		["SUCCEEDED", "CONFIRMED"],
		["FAILED", "NOT_REQUIRED"],
		["CANCELLED", "CONFIRMED"],
	])("skips a %s run whose cleanup is %s", async (status, cleanupStatus) => {
		mocks.findRuns.mockResolvedValue([row("run-1")]);
		mocks.getRun.mockResolvedValue(run("run-1", status, cleanupStatus));

		const result = await recoverContextQualityEvaluations();

		expect(result).toEqual({ visited: 1, started: 0, purged: 0 });
		expect(mocks.start).not.toHaveBeenCalled();
	});

	it("restarts a finished run whose cleanup is still outstanding", async () => {
		mocks.findRuns.mockResolvedValue([row("run-1")]);
		mocks.getRun.mockResolvedValue(run("run-1", "SUCCEEDED", "PENDING"));

		const result = await recoverContextQualityEvaluations();

		expect(result.started).toBe(1);
		expect(mocks.start).toHaveBeenCalledTimes(1);
	});

	it("skips a row whose run is no longer readable", async () => {
		mocks.findRuns.mockResolvedValue([row("run-1")]);
		mocks.getRun.mockResolvedValue(null);

		const result = await recoverContextQualityEvaluations();

		expect(result).toEqual({ visited: 1, started: 0, purged: 0 });
		expect(mocks.start).not.toHaveBeenCalled();
	});

	it("treats a run that is already live as not started and continues", async () => {
		mocks.findRuns.mockResolvedValue([row("run-1"), row("run-2")]);
		mocks.getRun.mockImplementation(async ({ runId }: { runId: string }) =>
			run(runId, "RUNNING", "PENDING"),
		);
		mocks.start
			.mockRejectedValueOnce(alreadyStarted())
			.mockResolvedValueOnce(undefined);

		const result = await recoverContextQualityEvaluations();

		expect(result).toEqual({ visited: 2, started: 1, purged: 0 });
		expect(mocks.start).toHaveBeenCalledTimes(2);
	});

	it("stops the sweep on any other start failure", async () => {
		mocks.findRuns.mockResolvedValue([row("run-1"), row("run-2")]);
		mocks.getRun.mockImplementation(async ({ runId }: { runId: string }) =>
			run(runId, "RUNNING", "PENDING"),
		);
		mocks.start.mockRejectedValue(new Error("Temporal unreachable"));

		await expect(recoverContextQualityEvaluations()).rejects.toThrow(
			"Evaluation recovery could not start its existing workflow.",
		);
		expect(mocks.start).toHaveBeenCalledTimes(1);
	});

	it("touches each row's scan position and sums the purged snapshots", async () => {
		mocks.findRuns.mockResolvedValue([row("run-1"), row("run-2")]);
		mocks.getRun.mockResolvedValue(null);
		mocks.purge.mockResolvedValueOnce(2).mockResolvedValueOnce(3);

		const result = await recoverContextQualityEvaluations();

		expect(result).toEqual({ visited: 2, started: 0, purged: 5 });
		expect(mocks.updateMany).toHaveBeenCalledWith({
			where: {
				id: "run-1",
				organizationId: "org-1",
				projectId: "project-1",
			},
			data: { updatedAt: expect.any(Date) },
		});
		expect(mocks.updateMany).toHaveBeenCalledTimes(2);
	});
});
