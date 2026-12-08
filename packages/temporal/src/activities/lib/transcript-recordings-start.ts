/**
 * Wake a project's recordings workflow (Fizzy #3634), starting it when none is
 * running. Called from the folder sync's read of a folder whenever recordings
 * are waiting, so a run that ended or was reset is simply started again on
 * the next read, and the folder sync workflow's own history does not change.
 *
 * Lives in ./lib so the activities barrel never exposes it as an activity.
 */

import { getTemporalClient } from "../../client";
import {
	TRANSCRIBE_RECORDINGS_NOW_SIGNAL,
	TRANSCRIPT_RECORDINGS_WORKFLOW_TYPE,
	transcriptRecordingsWorkflowId,
} from "../../lib/transcript-recordings-contract";

/** Where the workflow runs; its heavy activities have their own queue. */
const TRANSCRIPT_RECORDINGS_WORKFLOW_TASK_QUEUE = "project-documents";

export async function wakeTranscriptRecordings(
	projectId: string,
): Promise<void> {
	const client = await getTemporalClient();
	await client.workflow.signalWithStart(TRANSCRIPT_RECORDINGS_WORKFLOW_TYPE, {
		taskQueue: TRANSCRIPT_RECORDINGS_WORKFLOW_TASK_QUEUE,
		workflowId: transcriptRecordingsWorkflowId(projectId),
		args: [{ projectId }],
		signal: TRANSCRIBE_RECORDINGS_NOW_SIGNAL,
		signalArgs: [],
	});
}
