/**
 * One per project: transcribes the MP4 meeting recordings found in its
 * connected transcript folders (Fizzy #3634).
 *
 * Woken, or started, by the folder sync's read of a folder whenever recordings
 * are waiting there. It takes them oldest first, one at a time, so a folder of
 * fifty old recordings is worked through in turn rather than all at once, and
 * ends when none is left. Each transcript goes through the upload's own ingest
 * workflow, as a child, exactly like a transcript file of the same folder.
 *
 * The transcription itself runs on its own activity queue with few slots: it
 * holds a slot for as long as a three-hour recording takes.
 *
 * IMPORTANT: This file runs in Temporal's sandboxed V8 isolate. It may only
 * import from `@temporalio/workflow` and TYPE-ONLY from activity modules.
 */

import { WorkflowExecutionAlreadyStartedError } from "@temporalio/common";
import {
	ActivityFailure,
	ChildWorkflowFailure,
	continueAsNew,
	defineSignal,
	executeChild,
	proxyActivities,
	setHandler,
	workflowInfo,
} from "@temporalio/workflow";
import type * as activities from "../activities";
import { TRANSCRIBE_RECORDINGS_NOW_SIGNAL } from "../lib/transcript-recordings-contract";
import {
	PROJECT_OPERATIONS_ACTIVITY_TASK_QUEUE,
	TRANSCRIPT_RECORDINGS_ACTIVITY_TASK_QUEUE,
} from "../task-queues";
import { uploadedTranscriptIngestWorkflow } from "./uploaded-transcript-ingest";

const {
	listTranscriptRecordingsToTranscribe,
	markTranscriptRecordingFailed,
	recordTranscriptFolderFileOutcome,
} = proxyActivities<typeof activities>({
	taskQueue: PROJECT_OPERATIONS_ACTIVITY_TASK_QUEUE,
	startToCloseTimeout: "5 minutes",
	retry: {
		initialInterval: "10s",
		backoffCoefficient: 2,
		maximumInterval: "2m",
		maximumAttempts: 5,
		nonRetryableErrorTypes: ["ValidationError", "TenantViolation"],
	},
});

const { transcribeTranscriptRecording } = proxyActivities<typeof activities>({
	taskQueue: TRANSCRIPT_RECORDINGS_ACTIVITY_TASK_QUEUE,
	// A three-hour recording: reading its audio, then eighteen ten-minute
	// pieces through the provider, one after another.
	startToCloseTimeout: "90 minutes",
	// ffmpeg reports every 20 seconds while it runs, and every piece is a
	// heartbeat of its own.
	heartbeatTimeout: "2 minutes",
	retry: {
		initialInterval: "30s",
		backoffCoefficient: 2,
		maximumInterval: "5m",
		maximumAttempts: 3,
		nonRetryableErrorTypes: [
			"ValidationError",
			"TenantViolation",
			// This worker has no ffmpeg; another attempt here would not either.
			"MediaToolMissing",
		],
	},
});

/** Recordings listed per pass; each is transcribed before the next. */
export const TRANSCRIPT_RECORDINGS_BATCH = 5;

/** Wakes the workflow: a folder read found recordings waiting. */
export const transcribeRecordingsNowSignal = defineSignal(
	TRANSCRIBE_RECORDINGS_NOW_SIGNAL,
);

export interface TranscriptRecordingsWorkflowInput {
	projectId: string;
}

/** Transcribe one recording. False when it is still waiting, so it settled nothing. */
async function transcribeRecording(fileId: string): Promise<boolean> {
	let transcribed: Awaited<ReturnType<typeof transcribeTranscriptRecording>>;
	try {
		transcribed = await transcribeTranscriptRecording({ fileId });
	} catch (error) {
		if (!(error instanceof ActivityFailure)) {
			throw error;
		}
		// Transcribing kept failing, on our side or the provider's. The file
		// says so and stops here; reconnecting the folder tries it again. A
		// refused key or recording never gets here: the activity marks the
		// file with what to repair.
		await markTranscriptRecordingFailed({ fileId });
		return true;
	}
	if (transcribed.outcome === "waiting") {
		return false;
	}
	if (transcribed.outcome === "ingest") {
		try {
			await executeChild(uploadedTranscriptIngestWorkflow, {
				// The upload's own id, so a transcript can never be ingested twice.
				workflowId: `uploaded-transcript-ingest-${transcribed.contextId}`,
				args: [
					{
						contextId: transcribed.contextId,
						projectId: transcribed.projectId,
						userId: transcribed.userId,
						organizationId: transcribed.organizationId,
					},
				],
			});
		} catch (error) {
			// Started by an earlier run of this step, or failed: either way the
			// context row now says what happened, and that is what is recorded.
			if (
				!(error instanceof WorkflowExecutionAlreadyStartedError) &&
				!(error instanceof ChildWorkflowFailure)
			) {
				throw error;
			}
		}
	}
	await recordTranscriptFolderFileOutcome({ fileId });
	return true;
}

export async function transcriptRecordingsWorkflow(
	input: TranscriptRecordingsWorkflowInput,
): Promise<void> {
	let wakeRequested = false;
	setHandler(transcribeRecordingsNowSignal, () => {
		wakeRequested = true;
	});

	// Passes in a row that settled nothing. A recording waiting on a reconnect
	// marks its folder, and the next list leaves that folder out, so one more
	// pass reaches the project's other folders; a second idle pass ends the run
	// rather than spin, unless a folder read woke it meanwhile. The next folder
	// read wakes it again.
	let idlePasses = 0;
	for (;;) {
		wakeRequested = false;
		const { fileIds } = await listTranscriptRecordingsToTranscribe({
			projectId: input.projectId,
			limit: TRANSCRIPT_RECORDINGS_BATCH,
		});
		if (fileIds.length === 0) {
			// Woken while the list was read: look again rather than end with a
			// recording the wake was about left unread.
			if (wakeRequested) {
				continue;
			}
			return;
		}

		let settled = 0;
		for (const fileId of fileIds) {
			if (await transcribeRecording(fileId)) {
				settled += 1;
			}
		}
		idlePasses = settled > 0 ? 0 : idlePasses + 1;
		if (idlePasses >= 2 && !wakeRequested) {
			return;
		}

		if (workflowInfo().continueAsNewSuggested) {
			await continueAsNew<typeof transcriptRecordingsWorkflow>(input);
		}
	}
}
