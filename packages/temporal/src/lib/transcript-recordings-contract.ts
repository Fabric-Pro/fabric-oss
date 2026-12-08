/**
 * Names the recordings workflow (Fizzy #3634) is started and woken by, shared
 * by the workflow and the activity that wakes it. Free of imports, so the
 * workflow bundle can include it.
 */

export const TRANSCRIPT_RECORDINGS_WORKFLOW_TYPE =
	"transcriptRecordingsWorkflow" as const;

export const TRANSCRIBE_RECORDINGS_NOW_SIGNAL =
	"transcribeRecordingsNow" as const;

/** One recordings workflow per project. */
export function transcriptRecordingsWorkflowId(projectId: string): string {
	return `transcript-recordings-${projectId}`;
}
