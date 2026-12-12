/**
 * Overview refresh activities (Fizzy #2188).
 *
 *   - `generateOverviewRefresh` re-reads the rollout flag and the starter's
 *     access, then runs the refresh engine for the run's project,
 *     organization, starter and mode, heartbeating while it works and bounded
 *     by its own deadline, and returns what it produced. It writes nothing;
 *     the result travels through workflow history, bounded by the engine's
 *     caps.
 *   - `completeOverviewRefresh` re-reads the rollout flag for the project's
 *     owning organization and the starter's access, then stores the result in
 *     the one completion transaction (`completeOverviewRefreshRun`).
 *   - `failOverviewRefresh` ends the run FAILED with a fixed code, only while
 *     it is still RUNNING.
 *
 * Errors become `ApplicationFailure`s whose type is the run's error code, so
 * the workflow records a fixed code and Temporal's retry decision follows the
 * engine's. AI configuration errors keep their own type, which the proxy lists
 * as non-retryable.
 */

import {
	completeOverviewRefreshRun,
	type FailOverviewRefreshRunInput,
	failOverviewRefreshRun,
	hasPermission,
	isFeatureEnabled,
	type OverviewRefreshRunErrorCode,
	Permissions,
	resolveProjectTenant,
} from "@repo/database";
import type { OverviewRefreshResult } from "@repo/database/src/project-overview-rules";
import { logger } from "@repo/logs";
import { resolveEffectiveProjectPermissions } from "@repo/rag/lib/context-quality/project-access";
import type { OverviewRefreshMode } from "@repo/utils/project-overview";
import { ApplicationFailure } from "@temporalio/common";
import { runOverviewRefreshEngine } from "../../lib/overview-refresh/engine";
import { OverviewRefreshEngineError } from "../../lib/overview-refresh/errors";
import { OVERVIEW_REFRESH_GENERATE } from "../../workflows/overview-refresh-timing";
import {
	activityCancellationSignal,
	safeHeartbeat,
	withHeartbeatTicker,
} from "../lib/activity-liveness";

/** What the workflow carries: ids and the mode, nothing else. */
export interface OverviewRefreshWorkflowInput {
	runId: string;
	projectId: string;
	/** The organization that owns the project, read from the locked row at the claim. */
	organizationId: string;
	/** Who started the refresh. */
	userId: string;
	mode: OverviewRefreshMode;
	/**
	 * Set by the start: the starter waits for the run, so its model calls may
	 * use their ChatGPT plan. Read by the client and activity interceptors
	 * (`lib/ai-interactive-interceptor.ts`), not by the run itself.
	 */
	planEligible?: boolean;
}

export type CompleteOverviewRefreshInput = OverviewRefreshWorkflowInput & {
	result: OverviewRefreshResult;
};

export type CompleteOverviewRefreshOutput =
	| { outcome: "COMPLETED" }
	/** The run had already ended; nothing was written. */
	| { outcome: "ALREADY_ENDED" }
	| { outcome: "FAILED"; errorCode: OverviewRefreshRunErrorCode };

/** Engine codes that a retry of the whole generation would not fix. */
function isRetryable(error: OverviewRefreshEngineError): boolean {
	// The engine already retried each section's call: a retry of the activity
	// would run every section again for the same unusable answer.
	return error.retryable && error.code !== "SECTION_OUTPUT_UNUSABLE";
}

/**
 * Run the refresh engine and return its result (Fizzy #2188). Heartbeats on a
 * ticker and between steps; a run past its deadline fails as `TIMED_OUT`
 * rather than waiting for Temporal to kill it.
 */
export async function generateOverviewRefresh(
	input: OverviewRefreshWorkflowInput,
): Promise<OverviewRefreshResult> {
	// No project material reaches the model once the flag is off or the
	// starter lost access: the run ends FAILED by the refusal's code.
	const refusal = await refusalOf(input);
	if (refusal) {
		logger.warn("[OverviewRefresh] Generation refused", {
			runId: input.runId,
			projectId: input.projectId,
			errorCode: refusal,
		});
		throw ApplicationFailure.nonRetryable(
			"The Overview refresh may no longer run",
			refusal,
		);
	}
	const deadline = AbortSignal.timeout(OVERVIEW_REFRESH_GENERATE.deadlineMs);
	const cancellation = activityCancellationSignal();
	const abortSignal = cancellation
		? AbortSignal.any([deadline, cancellation])
		: deadline;
	try {
		return await withHeartbeatTicker(() =>
			runOverviewRefreshEngine(
				{
					projectId: input.projectId,
					organizationId: input.organizationId,
					userId: input.userId,
					mode: input.mode,
				},
				{ onProgress: () => safeHeartbeat(), abortSignal },
			),
		);
	} catch (error) {
		if (deadline.aborted) {
			throw ApplicationFailure.nonRetryable(
				"The Overview refresh ran past its deadline",
				"TIMED_OUT",
			);
		}
		if (error instanceof OverviewRefreshEngineError) {
			logger.warn("[OverviewRefresh] Generation failed", {
				runId: input.runId,
				projectId: input.projectId,
				code: error.code,
				section: error.section,
				// Which provider and model failed, and what it answered: the
				// code alone does not say whether it was credits, a rate limit
				// or an outage.
				...(error.providerDetail
					? { provider: error.providerDetail }
					: {}),
			});
			throw ApplicationFailure.create({
				message: error.message,
				type: error.code,
				nonRetryable: !isRetryable(error),
				// No cause: Temporal records the whole chain in the workflow's
				// history, and a provider's own error can echo the request, its
				// URL or a key fragment. The workflow reads only the type.
			});
		}
		throw error;
	}
}

/**
 * The person who started the run still edits the project in the
 * organization that owns it: the rule `canDecideOverview` applies in the API
 * (`PROJECT_UPDATE` by the project-authoritative precedence, the project's
 * creator included), over the same resolver.
 */
async function starterMayStillDecide(
	input: OverviewRefreshWorkflowInput,
): Promise<boolean> {
	const access = await resolveEffectiveProjectPermissions(
		input.projectId,
		input.userId,
	);
	return (
		access !== null &&
		access.source !== "none" &&
		access.isVisible !== false &&
		!access.organizationDeleted &&
		access.organizationId === input.organizationId &&
		(access.source === "owner" ||
			hasPermission(access.permissions, Permissions.PROJECT_UPDATE))
	);
}

/**
 * Why the run may not go on, or null when it may: the project has no owning
 * organization, the rollout flag is off for that organization, or the
 * starter can no longer edit the project. The flag is resolved here, never in
 * workflow code. Both activities check it before reading or writing project
 * material.
 */
async function refusalOf(
	input: OverviewRefreshWorkflowInput,
): Promise<OverviewRefreshRunErrorCode | null> {
	const tenant = await resolveProjectTenant(input.projectId);
	const owningOrganizationId = tenant?.organizationId;
	if (!owningOrganizationId) {
		return "PROJECT_UNAVAILABLE";
	}
	if (
		!(await isFeatureEnabled(
			"PROJECT_OVERVIEW_REFRESH",
			owningOrganizationId,
		))
	) {
		return "FEATURE_DISABLED";
	}
	if (!(await starterMayStillDecide(input))) {
		return "STARTER_ACCESS_LOST";
	}
	return null;
}

async function failRun(
	input: OverviewRefreshWorkflowInput,
	errorCode: OverviewRefreshRunErrorCode,
): Promise<CompleteOverviewRefreshOutput> {
	await failOverviewRefreshRun({
		runId: input.runId,
		projectId: input.projectId,
		errorCode,
	});
	logger.warn("[OverviewRefresh] Run not completed", {
		runId: input.runId,
		projectId: input.projectId,
		errorCode,
	});
	return { outcome: "FAILED", errorCode };
}

/**
 * Store a run's result and mark it COMPLETED (Fizzy #2188), unless the
 * rollout flag is now off for the organization that owns the project or the
 * starter can no longer edit it: then the run ends FAILED and nothing else is
 * written.
 */
export async function completeOverviewRefresh(
	input: CompleteOverviewRefreshInput,
): Promise<CompleteOverviewRefreshOutput> {
	const refusal = await refusalOf(input);
	if (refusal) {
		return failRun(input, refusal);
	}

	const completion = await completeOverviewRefreshRun({
		runId: input.runId,
		projectId: input.projectId,
		organizationId: input.organizationId,
		result: input.result,
	});
	switch (completion.status) {
		case "completed":
			return { outcome: "COMPLETED" };
		case "not_running":
			return { outcome: "ALREADY_ENDED" };
		case "failed":
			return { outcome: "FAILED", errorCode: completion.errorCode };
		case "busy":
			throw ApplicationFailure.retryable(
				"The project is busy; the completion will be retried",
				"OVERVIEW_BUSY",
			);
		default: {
			const unreachable: never = completion;
			return unreachable;
		}
	}
}

/** End the run FAILED with a fixed code, only while it is RUNNING. */
export async function failOverviewRefresh(
	input: Omit<FailOverviewRefreshRunInput, "now">,
): Promise<{ changed: boolean }> {
	return failOverviewRefreshRun(input);
}
