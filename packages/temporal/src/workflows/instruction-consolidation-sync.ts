/**
 * One-way sync of a COPY consolidation (specs/2026-12-01-copy-ai-files):
 * the files the copy recorded, from the code repository's default branch into
 * the instructions repository, as one commit. The code repository is only
 * read.
 *
 * Id `instruction-consolidation-sync-<consolidationId>-<n>`, on
 * `project-instructions`; its activity runs on `fabric-worker` with the other
 * instruction git work. The API claims the sync on the run's row (one at a
 * time) before it starts this workflow; the activity records the outcome, and
 * a failure is recorded here.
 *
 * Imports only the SDK, the task-queue constant and type-only activity
 * signatures, as the workflow sandbox requires.
 */
import {
	ApplicationFailure,
	isCancellation,
	proxyActivities,
	workflowInfo,
} from "@temporalio/workflow";
import type * as consolidation from "../activities/instruction-consolidation";
import { INSTRUCTION_SYNC_ACTIVITY_TASK_QUEUE } from "../task-queues";

const git = proxyActivities<typeof consolidation>({
	taskQueue: INSTRUCTION_SYNC_ACTIVITY_TASK_QUEUE,
	startToCloseTimeout: "10 minutes",
	retry: {
		maximumAttempts: 4,
		initialInterval: "15 seconds",
		backoffCoefficient: 2,
	},
});

const record = proxyActivities<typeof consolidation>({
	taskQueue: INSTRUCTION_SYNC_ACTIVITY_TASK_QUEUE,
	startToCloseTimeout: "30 seconds",
	retry: { maximumAttempts: 20, initialInterval: "5 seconds" },
});

function messageOf(error: unknown): string {
	let current: unknown = error;
	while (current instanceof Error) {
		if (current instanceof ApplicationFailure) {
			return current.message;
		}
		current = (current as { cause?: unknown }).cause;
	}
	return "The sync stopped because of an internal error. Try again.";
}

export async function instructionConsolidationSyncWorkflow(
	input: consolidation.InstructionConsolidationSyncWorkflowInput,
): Promise<{
	syncedCommitSha: string | null;
	changed: number;
	deleted: number;
}> {
	// The run's start time, whole seconds: the same commit on every retry and replay.
	const date = `${workflowInfo().startTime.toISOString().slice(0, 19)}Z`;
	try {
		return await git.syncConsolidationCopyActivity({ ...input, date });
	} catch (error) {
		if (isCancellation(error)) {
			throw error;
		}
		await record.failConsolidationSyncActivity({
			consolidationId: input.consolidationId,
			projectId: input.projectId,
			error: messageOf(error),
		});
		throw error;
	}
}
