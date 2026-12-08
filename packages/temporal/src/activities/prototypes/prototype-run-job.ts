/**
 * The cheap, retryable bookends of a prototype run (Fizzy #2611): flipping the
 * run to RUNNING and landing its terminal state. Both are compare-and-set on
 * the status they expect, so a retry or a cancel in between is harmless.
 */

import {
	cancelPrototypeRun as cancelPrototypeRunQuery,
	completePrototypeRun,
	markPrototypeRunRunning,
} from "@repo/database";

export interface BeginPrototypeRunInput {
	runId: string;
}

/** PENDING → RUNNING. False when the run was cancelled before a worker picked it up. */
export async function beginPrototypeRun(
	input: BeginPrototypeRunInput,
): Promise<boolean> {
	return await markPrototypeRunRunning(input.runId);
}

export interface FinalizePrototypeRunInput {
	runId: string;
	status: "SUCCEEDED" | "FAILED";
	/** Authored by the workflow; shown to the requester as is. */
	error?: string;
}

export async function finalizePrototypeRun(
	input: FinalizePrototypeRunInput,
): Promise<boolean> {
	return await completePrototypeRun({
		runId: input.runId,
		status: input.status,
		error: input.error ?? null,
	});
}

export interface CancelPrototypeRunInput {
	runId: string;
}

/** Lands CANCELLED when the run's workflow is cancelled, so the row never stays RUNNING. */
export async function cancelPrototypeRun(
	input: CancelPrototypeRunInput,
): Promise<boolean> {
	return await cancelPrototypeRunQuery(input.runId);
}
