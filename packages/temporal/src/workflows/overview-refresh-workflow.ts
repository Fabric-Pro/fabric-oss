/**
 * Overview refresh workflow (Fizzy #2188).
 *
 * Started by `projects.overview.startRefresh` after the run's claim commits,
 * on the `ai-chat` task queue, with the deterministic per-project id
 * `overview-refresh-${projectId}` and ids only as input.
 *
 *   1. generateOverviewRefresh — re-checks the rollout flag and the
 *      starter's access, then runs the refresh engine; heartbeats, owns its
 *      deadline, writes nothing, returns the bounded result.
 *   2. completeOverviewRefresh — re-checks the rollout flag and the starter's
 *      access, then stores the result and marks the run COMPLETED in one
 *      transaction.
 *
 * On any failure, cancellation included, `failOverviewRefresh` ends the run
 * FAILED with a fixed error code, guarded on RUNNING, and the workflow ends. No signals, no queries, no
 * flags read here: the page polls the run row.
 */

import type { OverviewRefreshRunErrorCode } from "@repo/database";
import {
	ActivityFailure,
	ApplicationFailure,
	CancellationScope,
	isCancellation,
	proxyActivities,
	TimeoutFailure,
} from "@temporalio/workflow";
import type {
	completeOverviewRefresh as CompleteOverviewRefreshFn,
	CompleteOverviewRefreshOutput,
	failOverviewRefresh as FailOverviewRefreshFn,
	generateOverviewRefresh as GenerateOverviewRefreshFn,
	OverviewRefreshWorkflowInput,
} from "../activities/overview-refresh";
import { OVERVIEW_REFRESH_ENGINE_ERROR_CODES } from "../lib/overview-refresh/errors";
import { AI_NON_RETRYABLE_ERROR_TYPES } from "./ai-non-retryable-errors";
import {
	OVERVIEW_REFRESH_COMPLETE,
	OVERVIEW_REFRESH_FAIL,
	OVERVIEW_REFRESH_GENERATE,
} from "./overview-refresh-timing";

export type { OverviewRefreshWorkflowInput } from "../activities/overview-refresh";

export type OverviewRefreshWorkflowOutput =
	| CompleteOverviewRefreshOutput
	| { outcome: "FAILED"; errorCode: OverviewRefreshRunErrorCode };

const { generateOverviewRefresh } = proxyActivities<{
	generateOverviewRefresh: typeof GenerateOverviewRefreshFn;
}>({
	startToCloseTimeout: OVERVIEW_REFRESH_GENERATE.startToCloseMs,
	heartbeatTimeout: OVERVIEW_REFRESH_GENERATE.heartbeatMs,
	retry: {
		initialInterval: OVERVIEW_REFRESH_GENERATE.initialIntervalMs,
		backoffCoefficient: 2,
		maximumAttempts: OVERVIEW_REFRESH_GENERATE.maximumAttempts,
		nonRetryableErrorTypes: [
			...AI_NON_RETRYABLE_ERROR_TYPES,
			"PROJECT_UNAVAILABLE",
			"PROVIDER_REFUSED",
			"SECTION_OUTPUT_UNUSABLE",
			"TIMED_OUT",
		],
	},
});

const { completeOverviewRefresh } = proxyActivities<{
	completeOverviewRefresh: typeof CompleteOverviewRefreshFn;
}>({
	startToCloseTimeout: OVERVIEW_REFRESH_COMPLETE.startToCloseMs,
	retry: {
		initialInterval: OVERVIEW_REFRESH_COMPLETE.initialIntervalMs,
		backoffCoefficient: 2,
		maximumInterval: OVERVIEW_REFRESH_COMPLETE.maximumIntervalMs,
		maximumAttempts: OVERVIEW_REFRESH_COMPLETE.maximumAttempts,
	},
});

const { failOverviewRefresh } = proxyActivities<{
	failOverviewRefresh: typeof FailOverviewRefreshFn;
}>({
	startToCloseTimeout: OVERVIEW_REFRESH_FAIL.startToCloseMs,
	retry: {
		initialInterval: OVERVIEW_REFRESH_FAIL.initialIntervalMs,
		backoffCoefficient: 2,
		maximumAttempts: OVERVIEW_REFRESH_FAIL.maximumAttempts,
	},
});

const ENGINE_CODES: readonly string[] = OVERVIEW_REFRESH_ENGINE_ERROR_CODES;
/**
 * Why an activity refused to go on: the rollout flag is off for the project's
 * organization, or the starter can no longer edit the project. Literal, so
 * workflow code imports nothing at runtime from `@repo/database`.
 */
const REFUSAL_CODES: readonly OverviewRefreshRunErrorCode[] = [
	"FEATURE_DISABLED",
	"STARTER_ACCESS_LOST",
];
/** What `completeOverviewRefresh` throws while the project lock is held. */
const BUSY_TYPE = "OVERVIEW_BUSY";
const GENERATE_ACTIVITY = "generateOverviewRefresh";
const AI_CONFIGURATION_TYPES: readonly string[] = AI_NON_RETRYABLE_ERROR_TYPES;

/** The fixed code a failure records; never its message. */
export function overviewRefreshFailureCode(
	error: unknown,
): OverviewRefreshRunErrorCode {
	if (isCancellation(error)) {
		return "CANCELLED";
	}
	const cause = error instanceof ActivityFailure ? error.cause : error;
	// Only the generation has a budget a run can outlast; a completion that
	// timed out is a database failure.
	if (
		cause instanceof TimeoutFailure &&
		error instanceof ActivityFailure &&
		error.activityType === GENERATE_ACTIVITY
	) {
		return "TIMED_OUT";
	}
	if (cause instanceof ApplicationFailure && cause.type) {
		if (ENGINE_CODES.includes(cause.type)) {
			return cause.type as OverviewRefreshRunErrorCode;
		}
		const refusal = REFUSAL_CODES.find((code) => code === cause.type);
		if (refusal) {
			return refusal;
		}
		if (cause.type === BUSY_TYPE) {
			return "PROJECT_BUSY";
		}
		if (AI_CONFIGURATION_TYPES.includes(cause.type)) {
			return "AI_CONFIGURATION";
		}
		if (cause.type === "TIMED_OUT") {
			return "TIMED_OUT";
		}
	}
	return "INTERNAL_ERROR";
}

export async function overviewRefreshWorkflow(
	input: OverviewRefreshWorkflowInput,
): Promise<OverviewRefreshWorkflowOutput> {
	const ids: OverviewRefreshWorkflowInput = {
		runId: input.runId,
		projectId: input.projectId,
		organizationId: input.organizationId,
		userId: input.userId,
		mode: input.mode,
	};
	try {
		const result = await generateOverviewRefresh(ids);
		return await completeOverviewRefresh({ ...ids, result });
	} catch (error) {
		const errorCode = overviewRefreshFailureCode(error);
		// Not cancellable: a cancelled workflow must still end its run, or the
		// run would hold the project until its lease expires.
		await CancellationScope.nonCancellable(() =>
			failOverviewRefresh({
				runId: ids.runId,
				projectId: ids.projectId,
				errorCode,
			}),
		);
		throw error;
	}
}
