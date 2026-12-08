/**
 * Pre-investigate Story Workflow
 *
 * Runs the pre-investigation of one work item: on a person's request (the
 * item page, the API, SDK, CLI and MCP) or when its spec is updated. Thin
 * and deterministic: the activity does the AI and database work and stores
 * every outcome on the item.
 */

import { proxyActivities } from "@temporalio/workflow";
import type {
	preInvestigateStoryActivity as PreInvestigateStoryActivityFn,
	PreInvestigateStoryInput,
	PreInvestigateStoryOutput,
} from "../activities/backlog-context/pre-investigate-story";

const { preInvestigateStoryActivity } = proxyActivities<{
	preInvestigateStoryActivity: typeof PreInvestigateStoryActivityFn;
}>({
	startToCloseTimeout: "15 minutes",
	heartbeatTimeout: "5 minutes",
	retry: { maximumAttempts: 1 },
});

export interface PreInvestigateStoryWorkflowInput
	extends PreInvestigateStoryInput {
	/**
	 * A person asked and waits: the run may use their own ChatGPT plan
	 * (Fizzy #2770). Read by the client interceptor.
	 */
	planEligible?: boolean;
}

export async function preInvestigateStoryWorkflow(
	input: PreInvestigateStoryWorkflowInput,
): Promise<PreInvestigateStoryOutput> {
	const { planEligible: _planEligible, ...activityInput } = input;
	return preInvestigateStoryActivity(activityInput);
}
