import {
	ScheduleAlreadyRunning,
	type ScheduleClient,
} from "@temporalio/client";

export async function ensureFeatureFlagRetentionSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: "feature-flag-retention",
			spec: { cronExpressions: ["25 4 * * *"] },
			action: {
				type: "startWorkflow",
				workflowType: "featureFlagRetentionWorkflow",
				taskQueue: "fabric-worker",
				args: [],
			},
			policies: { overlap: "SKIP", catchupWindow: "1 hour" },
			state: {
				paused: false,
				note: "Check deployment-wide feature flags for cleanup review.",
			},
		});
	} catch (error) {
		if (!(error instanceof ScheduleAlreadyRunning)) {
			throw error;
		}
	}
}
