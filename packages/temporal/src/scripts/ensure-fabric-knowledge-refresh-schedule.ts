/**
 * Fabric knowledge index refresh schedule bootstrap.
 *
 *   - fabric-knowledge-refresh: daily, overlap SKIP
 *
 * Also runs it once now, at every worker start: on create through
 * `triggerImmediately`, afterwards through `trigger`. So a self-hosted
 * installation loads its bundled index at first start and after each upgrade,
 * without waiting a day. A run for the release already loaded is a no-op.
 *
 * Called from `packages/temporal/src/schedules.ts:registerSystemSchedules()`.
 */
import {
	ScheduleAlreadyRunning,
	type ScheduleClient,
} from "@temporalio/client";

export const FABRIC_KNOWLEDGE_REFRESH_SCHEDULE_ID = "fabric-knowledge-refresh";

export async function ensureFabricKnowledgeRefreshSchedule(
	scheduleClient: ScheduleClient,
): Promise<void> {
	try {
		await scheduleClient.create({
			scheduleId: FABRIC_KNOWLEDGE_REFRESH_SCHEDULE_ID,
			spec: { cronExpressions: ["35 3 * * *"] },
			action: {
				type: "startWorkflow",
				workflowType: "fabricKnowledgeRefreshWorkflow",
				taskQueue: "fabric-worker",
				args: [],
			},
			policies: { overlap: "SKIP", catchupWindow: "1 hour" },
			state: {
				paused: false,
				triggerImmediately: true,
				note: "Loads the index of Fabric's own public repository that the assistant searches for implementation questions.",
			},
		});
	} catch (error) {
		if (!(error instanceof ScheduleAlreadyRunning)) {
			throw error;
		}
		await scheduleClient
			.getHandle(FABRIC_KNOWLEDGE_REFRESH_SCHEDULE_ID)
			.trigger("SKIP");
	}
}
