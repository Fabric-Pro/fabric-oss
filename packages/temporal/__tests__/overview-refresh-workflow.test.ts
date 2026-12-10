/**
 * Behavioral (TestWorkflowEnvironment) tests for `overviewRefreshWorkflow`
 * (Fizzy #2188). Bundles the REAL workflow from the workflows barrel, so the
 * export is proven by executing it by name, and injects mocked activities.
 *
 * Offline note: `TestWorkflowEnvironment.createTimeSkipping()` downloads a
 * Temporal test-server binary on first use.
 *
 * Run with:
 *   pnpm --filter @repo/temporal test __tests__/overview-refresh-workflow.test.ts
 */

import { resolve } from "node:path";
import { Context } from "@temporalio/activity";
import { WorkflowFailedError } from "@temporalio/client";
import {
	ActivityFailure,
	ApplicationFailure,
	RetryState,
	TimeoutFailure,
	TimeoutType,
} from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import {
	bundleWorkflowCode,
	Worker,
	type WorkflowBundleWithSourceMap,
} from "@temporalio/worker";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { OVERVIEW_REFRESH_COMPLETE } from "../src/workflows/overview-refresh-timing";
import {
	type OverviewRefreshWorkflowInput,
	overviewRefreshFailureCode,
} from "../src/workflows/overview-refresh-workflow";

const WORKFLOWS_PATH = resolve(__dirname, "..", "src", "workflows");
const WORKFLOW_NAME = "overviewRefreshWorkflow";

const INPUT: OverviewRefreshWorkflowInput = {
	runId: "run-1",
	projectId: "project-1",
	organizationId: "org-1",
	userId: "user-1",
	mode: "DO_BOTH",
};

const RESULT = {
	sectionOutcomes: {
		brief: { outcome: "DETERMINED" },
		goals: { outcome: "DETERMINED" },
		featureSnapshot: { outcome: "DETERMINED" },
		techStack: { outcome: "DETERMINED" },
		projectTypes: { outcome: "DETERMINED" },
	},
	sourceCategories: ["CONTEXT_SOURCE"],
	recommendations: [],
	verdicts: [],
};

let env: TestWorkflowEnvironment;
let workflowBundle: WorkflowBundleWithSourceMap;

beforeAll(async () => {
	env = await TestWorkflowEnvironment.createTimeSkipping();
	workflowBundle = await bundleWorkflowCode({
		workflowsPath: WORKFLOWS_PATH,
	});
}, 120_000);

afterAll(async () => {
	await env?.teardown();
});

let taskQueueSeq = 0;

type Mocks = {
	generateOverviewRefresh: ReturnType<typeof vi.fn>;
	completeOverviewRefresh: ReturnType<typeof vi.fn>;
	failOverviewRefresh: ReturnType<typeof vi.fn>;
};

function activities(overrides: Partial<Mocks> = {}): Mocks {
	return {
		generateOverviewRefresh: vi.fn().mockResolvedValue(RESULT),
		completeOverviewRefresh: vi
			.fn()
			.mockResolvedValue({ outcome: "COMPLETED" }),
		failOverviewRefresh: vi.fn().mockResolvedValue({ changed: true }),
		...overrides,
	};
}

async function runWorkflow(mocks: Mocks): Promise<unknown> {
	const taskQueue = `overview-refresh-${taskQueueSeq++}`;
	const worker = await Worker.create({
		connection: env.nativeConnection,
		taskQueue,
		workflowBundle,
		activities: mocks,
	});
	return await worker.runUntil(
		env.client.workflow.execute(WORKFLOW_NAME, {
			args: [INPUT],
			taskQueue,
			workflowId: `${taskQueue}-wf`,
		}),
	);
}

describe("overviewRefreshWorkflow", () => {
	it("generates, then completes with the ids and the result, and never fails the run", async () => {
		const mocks = activities();

		expect(await runWorkflow(mocks)).toEqual({ outcome: "COMPLETED" });
		expect(mocks.generateOverviewRefresh).toHaveBeenCalledWith(INPUT);
		expect(mocks.completeOverviewRefresh).toHaveBeenCalledWith({
			...INPUT,
			result: RESULT,
		});
		expect(mocks.failOverviewRefresh).not.toHaveBeenCalled();
	});

	it("returns a completion that ended the run FAILED without failing it again", async () => {
		const mocks = activities({
			completeOverviewRefresh: vi.fn().mockResolvedValue({
				outcome: "FAILED",
				errorCode: "FEATURE_DISABLED",
			}),
		});

		expect(await runWorkflow(mocks)).toEqual({
			outcome: "FAILED",
			errorCode: "FEATURE_DISABLED",
		});
		expect(mocks.failOverviewRefresh).not.toHaveBeenCalled();
	});

	it("fails the run with the engine's code and never completes it", async () => {
		const mocks = activities({
			generateOverviewRefresh: vi
				.fn()
				.mockRejectedValue(
					ApplicationFailure.nonRetryable(
						"refused",
						"PROVIDER_REFUSED",
					),
				),
		});

		await expect(runWorkflow(mocks)).rejects.toBeInstanceOf(
			WorkflowFailedError,
		);
		expect(mocks.completeOverviewRefresh).not.toHaveBeenCalled();
		expect(mocks.failOverviewRefresh).toHaveBeenCalledWith({
			runId: "run-1",
			projectId: "project-1",
			errorCode: "PROVIDER_REFUSED",
		});
	});

	it("retries a retryable provider error once, then fails the run with its code", async () => {
		const mocks = activities({
			generateOverviewRefresh: vi
				.fn()
				.mockRejectedValue(
					ApplicationFailure.retryable("flaky", "PROVIDER_ERROR"),
				),
		});

		await expect(runWorkflow(mocks)).rejects.toBeInstanceOf(
			WorkflowFailedError,
		);
		expect(mocks.generateOverviewRefresh).toHaveBeenCalledTimes(2);
		expect(mocks.failOverviewRefresh).toHaveBeenCalledWith(
			expect.objectContaining({ errorCode: "PROVIDER_ERROR" }),
		);
	});

	it("does not retry an AI configuration error, and records it by a fixed code", async () => {
		const mocks = activities({
			generateOverviewRefresh: vi
				.fn()
				.mockRejectedValue(
					ApplicationFailure.retryable(
						"No AI provider",
						"AIProviderNotConfiguredError",
					),
				),
		});

		await expect(runWorkflow(mocks)).rejects.toBeInstanceOf(
			WorkflowFailedError,
		);
		expect(mocks.generateOverviewRefresh).toHaveBeenCalledTimes(1);
		expect(mocks.failOverviewRefresh).toHaveBeenCalledWith(
			expect.objectContaining({ errorCode: "AI_CONFIGURATION" }),
		);
	});

	it("fails the run with a fixed code when the completion keeps failing", async () => {
		const mocks = activities({
			completeOverviewRefresh: vi
				.fn()
				.mockRejectedValue(
					ApplicationFailure.nonRetryable(
						"database said no",
						"Error",
					),
				),
		});

		await expect(runWorkflow(mocks)).rejects.toBeInstanceOf(
			WorkflowFailedError,
		);
		expect(mocks.failOverviewRefresh).toHaveBeenCalledWith(
			expect.objectContaining({ errorCode: "INTERNAL_ERROR" }),
		);
	});

	it("retries a completion that keeps finding the project busy through its whole budget, then fails the run as busy", async () => {
		const mocks = activities({
			completeOverviewRefresh: vi
				.fn()
				.mockRejectedValue(
					ApplicationFailure.retryable("busy", "OVERVIEW_BUSY"),
				),
		});

		await expect(runWorkflow(mocks)).rejects.toBeInstanceOf(
			WorkflowFailedError,
		);
		expect(mocks.completeOverviewRefresh).toHaveBeenCalledTimes(
			OVERVIEW_REFRESH_COMPLETE.maximumAttempts,
		);
		expect(
			OVERVIEW_REFRESH_COMPLETE.maximumAttempts,
		).toBeGreaterThanOrEqual(8);
		expect(mocks.failOverviewRefresh).toHaveBeenCalledWith(
			expect.objectContaining({ errorCode: "PROJECT_BUSY" }),
		);
	});

	it("fails the run with the refusal code when generation is refused for the flag or the starter's access, never completing it", async () => {
		for (const code of ["FEATURE_DISABLED", "STARTER_ACCESS_LOST"]) {
			const mocks = activities({
				generateOverviewRefresh: vi
					.fn()
					.mockRejectedValue(
						ApplicationFailure.nonRetryable("refused", code),
					),
			});

			await expect(runWorkflow(mocks)).rejects.toBeInstanceOf(
				WorkflowFailedError,
			);
			expect(mocks.generateOverviewRefresh).toHaveBeenCalledTimes(1);
			expect(mocks.completeOverviewRefresh).not.toHaveBeenCalled();
			expect(mocks.failOverviewRefresh).toHaveBeenCalledWith(
				expect.objectContaining({ errorCode: code }),
			);
		}
	});

	it("records a timeout as timed out only for the generation, not for the completion", () => {
		const timedOut = (activityType: string) =>
			new ActivityFailure(
				"timed out",
				activityType,
				"1",
				RetryState.TIMEOUT,
				"worker",
				new TimeoutFailure(
					"timed out",
					undefined,
					TimeoutType.START_TO_CLOSE,
				),
			);
		expect(
			overviewRefreshFailureCode(timedOut("generateOverviewRefresh")),
		).toBe("TIMED_OUT");
		expect(
			overviewRefreshFailureCode(timedOut("completeOverviewRefresh")),
		).toBe("INTERNAL_ERROR");
	});

	it("still ends the run FAILED when the workflow is cancelled mid-generation", async () => {
		let generating: () => void = () => {};
		const started = new Promise<void>((resolve) => {
			generating = resolve;
		});
		const mocks = activities({
			generateOverviewRefresh: vi.fn(async () => {
				generating();
				const context = Context.current();
				for (;;) {
					context.heartbeat();
					await context.sleep(50);
				}
			}),
		});
		const taskQueue = `overview-refresh-${taskQueueSeq++}`;
		const worker = await Worker.create({
			connection: env.nativeConnection,
			taskQueue,
			workflowBundle,
			activities: mocks,
		});

		await worker.runUntil(async () => {
			const handle = await env.client.workflow.start(WORKFLOW_NAME, {
				args: [INPUT],
				taskQueue,
				workflowId: `${taskQueue}-wf`,
			});
			await started;
			await handle.cancel();
			await expect(handle.result()).rejects.toBeInstanceOf(
				WorkflowFailedError,
			);
		});

		expect(mocks.completeOverviewRefresh).not.toHaveBeenCalled();
		expect(mocks.failOverviewRefresh).toHaveBeenCalledWith({
			runId: "run-1",
			projectId: "project-1",
			errorCode: "CANCELLED",
		});
	});
});
