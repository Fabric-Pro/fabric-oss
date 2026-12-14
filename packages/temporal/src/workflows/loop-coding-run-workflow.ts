/**
 * Fabric Loop coding run (provider LOOP).
 *
 * One run is one Loop item on the project's Fabric Loop server. The workflow
 * submits it, then watches it until it is done or cancelled, answering its
 * plan checkpoint when a person decides and cancelling it on request or at
 * the deadline. The Loop holds the gate; Temporal owns the wait. Signed
 * notifications from the Loop only nudge a read.
 *
 * Each turn of the watch checks, in order: cancel, pending decisions, the
 * deadline, then a read. No Loop text enters history: the activities write
 * the item to the run and return a small summary.
 */

import {
	ActivityFailure,
	ApplicationFailure,
	allHandlersFinished,
	condition,
	continueAsNew,
	defineQuery,
	defineSignal,
	log,
	proxyActivities,
	setHandler,
	sleep,
	workflowInfo,
} from "@temporalio/workflow";
import type * as loopActivities from "../activities/coding-run/loop";

const activities = proxyActivities<typeof loopActivities>({
	startToCloseTimeout: "2 minutes",
	retry: {
		initialInterval: "2s",
		backoffCoefficient: 2,
		maximumInterval: "30s",
		maximumAttempts: 3,
	},
});

const reads = proxyActivities<typeof loopActivities>({
	startToCloseTimeout: "1 minute",
	retry: {
		initialInterval: "2s",
		backoffCoefficient: 2,
		maximumInterval: "20s",
		maximumAttempts: 3,
	},
});

// An answer is retried within the 15 minutes a decision stays valid.
const answers = proxyActivities<typeof loopActivities>({
	startToCloseTimeout: "1 minute",
	scheduleToCloseTimeout: "14 minutes",
	retry: {
		initialInterval: "5s",
		backoffCoefficient: 2,
		maximumInterval: "1 minute",
	},
});

const cancels = proxyActivities<typeof loopActivities>({
	startToCloseTimeout: "1 minute",
	retry: {
		initialInterval: "2s",
		backoffCoefficient: 2,
		maximumInterval: "30s",
		maximumAttempts: 5,
	},
});

export const loopCancelSignal = defineSignal("cancelCodingRun");
export const loopNudgeSignal = defineSignal("loopNudge");
export const loopDecisionSignal =
	defineSignal<[{ decisionId: string }]>("loopDecision");
export const loopStatusQuery =
	defineQuery<LoopWorkflowStatus>("codingRunStatus");

const BUILDING_INTERVAL_MS = 30_000;
const WAITING_INTERVAL_MS = 5 * 60_000;
const READS_BEFORE_CONTINUE_AS_NEW = 200;

export interface LoopResumeState {
	itemId: string | null;
	revision: number | null;
	pendingDecisionIds: string[];
	cancelRequested: boolean;
	nudged: boolean;
	/** Read errors so far, for the poll_error events' unique ids. */
	pollErrors: number;
	waitingForPerson: boolean;
	/** The Loop refused a cancel because it is finishing the item. */
	finishing: boolean;
}

export interface LoopCodingRunWorkflowInput {
	codingRunId: string;
	organizationId: string;
	projectId: string;
	storyId: string;
	userId: string;
	gates: "plan"[];
	/** Set once at start; carried unchanged across continue-as-new. */
	deadlineMs: number;
	/** Days, for the deadline's message. */
	maxDays: number;
	resume?: LoopResumeState;
}

export interface LoopWorkflowStatus {
	codingRunId: string;
	itemId: string | null;
	revision: number | null;
	waitingForPerson: boolean;
	cancelRequested: boolean;
}

export interface LoopCodingRunWorkflowOutput {
	codingRunId: string;
	result: "completed" | "cancelled" | "failed" | "recovery" | "continued";
}

function errorMessage(error: unknown): string {
	if (error && typeof error === "object") {
		const cause = (error as { cause?: unknown }).cause;
		if (cause instanceof Error && cause.message) {
			return cause.message;
		}
		if (error instanceof Error && error.message) {
			return error.message;
		}
	}
	return "The Loop server failed";
}

export async function loopCodingRunWorkflow(
	input: LoopCodingRunWorkflowInput,
): Promise<LoopCodingRunWorkflowOutput> {
	const ref = {
		codingRunId: input.codingRunId,
		workflowId: workflowInfo().workflowId,
		proofRetries: true,
	};
	const state: LoopResumeState = input.resume ?? {
		itemId: null,
		revision: null,
		pendingDecisionIds: [],
		cancelRequested: false,
		nudged: false,
		pollErrors: 0,
		waitingForPerson: false,
		finishing: false,
	};

	setHandler(loopCancelSignal, () => {
		state.cancelRequested = true;
	});
	setHandler(loopNudgeSignal, () => {
		state.nudged = true;
	});
	setHandler(loopDecisionSignal, ({ decisionId }) => {
		if (
			typeof decisionId === "string" &&
			decisionId.length > 0 &&
			decisionId.length <= 100 &&
			!state.pendingDecisionIds.includes(decisionId)
		) {
			state.pendingDecisionIds.push(decisionId);
		}
	});
	setHandler(loopStatusQuery, () => ({
		codingRunId: input.codingRunId,
		itemId: state.itemId,
		revision: state.revision,
		waitingForPerson: state.waitingForPerson,
		cancelRequested: state.cancelRequested,
	}));

	const track = (summary: loopActivities.LoopItemSummary) => {
		state.itemId = summary.itemId;
		state.revision = summary.revision;
		state.waitingForPerson =
			summary.checkpointId !== null || summary.state === "needs_human";
	};
	const finished = async (
		summary: loopActivities.LoopItemSummary,
	): Promise<LoopCodingRunWorkflowOutput> => {
		// Only new activity results can enter this branch. Old histories retain
		// the original terminal path and never schedule additional commands.
		if (summary.deliveryPending) {
			for (const delay of [2_000, 10_000]) {
				await sleep(delay);
				try {
					const read = await reads.readLoopItem(ref);
					if (
						!("unreachable" in read) &&
						read.itemId === summary.itemId &&
						read.state === "done" &&
						!read.deliveryPending
					) {
						return {
							codingRunId: input.codingRunId,
							result: "completed",
						};
					}
				} catch {
					// The remote item already finished. Only its delivery proof is missing.
				}
			}
			await activities.failLoopRun({
				...ref,
				lastError:
					"The Loop finished, but Fabric could not verify the pull request and acceptance checks for this revision. Review the remote item before starting again.",
			});
			return { codingRunId: input.codingRunId, result: "failed" };
		}
		return {
			codingRunId: input.codingRunId,
			result: summary.state === "done" ? "completed" : "cancelled",
		};
	};

	/** Cancel (a person, or the deadline). Returns an output when the run ended. */
	const cancel = async (
		outcome: loopActivities.LoopCancelOutcome,
	): Promise<LoopCodingRunWorkflowOutput | null> => {
		try {
			const result = await cancels.cancelLoopItem({ ...ref, outcome });
			if (result.result === "refused") {
				if (result.summary) {
					track(result.summary);
					if (result.summary.terminal) {
						return await finished(result.summary);
					}
				}
				// The Loop is finishing the item (merging): watch it end. Past
				// the deadline the cancel is sent again each interval, so a
				// merge that falls back is still stopped.
				state.finishing = true;
				state.cancelRequested = false;
				return null;
			}
			if (result.result === "unknown") {
				return { codingRunId: input.codingRunId, result: "recovery" };
			}
			return {
				codingRunId: input.codingRunId,
				result: outcome.status === "CANCELLED" ? "cancelled" : "failed",
			};
		} catch (error) {
			await activities.recordLoopCancellationUnknown(
				ref,
				errorMessage(error),
			);
			return { codingRunId: input.codingRunId, result: "recovery" };
		}
	};

	// 1. Submit.
	if (!state.itemId) {
		if (state.cancelRequested) {
			return (
				(await cancel({ status: "CANCELLED" })) ?? {
					codingRunId: input.codingRunId,
					result: "cancelled",
				}
			);
		}
		await activities.markLoopRunStarting(ref);
		if (state.cancelRequested) {
			return (
				(await cancel({ status: "CANCELLED" })) ?? {
					codingRunId: input.codingRunId,
					result: "cancelled",
				}
			);
		}
		let submitted: loopActivities.LoopItemSummary;
		try {
			submitted = await activities.submitLoopItem({
				...ref,
				gates: input.gates,
			});
		} catch (error) {
			const message = errorMessage(error);
			log.warn("Loop submit failed", { codingRunId: input.codingRunId });
			const refused =
				error instanceof ActivityFailure &&
				error.cause instanceof ApplicationFailure &&
				error.cause.nonRetryable;
			if (refused) {
				await activities.failLoopRun({ ...ref, lastError: message });
				return { codingRunId: input.codingRunId, result: "failed" };
			}
			// The Loop may have taken the item before the answer was lost: the
			// run waits in recovery rather than freeing the story for another.
			await activities.recordLoopCancellationUnknown(
				ref,
				`the submit got no answer: ${message}`,
			);
			return { codingRunId: input.codingRunId, result: "recovery" };
		}
		track(submitted);
		// A retried submit can find the item already finished.
		if (submitted.terminal) {
			return finished(submitted);
		}
	}

	// 2. Watch.
	let readsThisRun = 0;
	for (;;) {
		if (state.cancelRequested) {
			const ended = await cancel({ status: "CANCELLED" });
			if (ended) {
				return ended;
			}
			continue;
		}

		const decisionId = state.pendingDecisionIds.shift();
		if (decisionId !== undefined) {
			try {
				const answered = await answers.answerLoopCheckpoint({
					...ref,
					decisionId,
				});
				if (answered.summary) {
					track(answered.summary);
					if (answered.summary.terminal) {
						return finished(answered.summary);
					}
				}
			} catch {
				// The Loop didn't answer within the decision's window. Settle it
				// so the card is enabled again, and read in case it took it.
				await activities.settleLoopDecision({
					codingRunId: input.codingRunId,
					decisionId,
					outcome: "refused",
					reason: "The Loop server didn't answer; read the plan again and resend",
				});
				state.nudged = true;
			}
			continue;
		}

		state.nudged = false;
		if (Date.now() >= input.deadlineMs) {
			// Past the deadline: cancel. A cancel the Loop refused while it
			// finishes the item has read the item already; it is sent again
			// after the wait below, never straight away.
			const ended = await cancel({
				status: "FAILED",
				lastError: `The Loop run took longer than ${input.maxDays} days`,
			});
			if (ended) {
				return ended;
			}
		} else {
			try {
				const read = await reads.readLoopItem(ref);
				if ("unreachable" in read) {
					state.waitingForPerson = true;
				} else {
					track(read);
					if (read.terminal) {
						return finished(read);
					}
				}
			} catch (error) {
				state.pollErrors += 1;
				await activities.recordLoopPollError({
					...ref,
					n: state.pollErrors,
					message: errorMessage(error),
				});
			}
		}
		readsThisRun += 1;

		if (
			readsThisRun >= READS_BEFORE_CONTINUE_AS_NEW ||
			workflowInfo().continueAsNewSuggested
		) {
			await condition(allHandlersFinished);
			await continueAsNew<typeof loopCodingRunWorkflow>({
				...input,
				resume: { ...state },
			});
		}

		const interval = state.waitingForPerson
			? WAITING_INTERVAL_MS
			: BUILDING_INTERVAL_MS;
		const untilDeadline = input.deadlineMs - Date.now();
		await condition(
			() =>
				state.nudged ||
				state.cancelRequested ||
				state.pendingDecisionIds.length > 0,
			Math.max(
				1_000,
				state.finishing ? interval : Math.min(interval, untilDeadline),
			),
		);
	}
}
