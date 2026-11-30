import {
	ScheduleAlreadyRunning,
	type ScheduleClient,
} from "@temporalio/client";

const IMPLEMENTATION_CANDIDATE_SCHEDULE = {
	id: "implementation-candidate-scan",
	workflowType: "implementationCandidateScanWorkflow",
	cron: "20 3 * * *",
} as const;

export async function ensureImplementationCandidateSchedule(
	client: Pick<ScheduleClient, "create">,
) {
	const config = IMPLEMENTATION_CANDIDATE_SCHEDULE;
	try {
		await client.create({
			scheduleId: config.id,
			spec: { cronExpressions: [config.cron] },
			action: {
				type: "startWorkflow",
				workflowType: config.workflowType,
				taskQueue: "fabric-worker",
				args: [],
			},
			policies: { overlap: "SKIP", catchupWindow: "1 hour" },
			state: {
				paused: false,
				note: "Daily at 03:20 UTC, checks up to 50 recent whole-work-item GitHub implementation runs and flags qualifying merges for human review.",
			},
		});
	} catch (error) {
		if (!(error instanceof ScheduleAlreadyRunning)) {
			throw error;
		}
	}
}
