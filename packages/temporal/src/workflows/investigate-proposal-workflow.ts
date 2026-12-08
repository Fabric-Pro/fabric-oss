/**
 * Investigate Proposal Workflow
 *
 * Runs the investigation of one pending backlog proposal on request ("Re-run
 * investigation" in the inbox, the API, SDK, CLI and MCP). The automatic run
 * after a meeting analysis calls the same activity from its own workflow.
 *
 * Thin and deterministic: the agent, database and AI work is in the activity,
 * which stores every outcome on the proposal itself.
 */

import { proxyActivities } from "@temporalio/workflow";
import type {
	investigateBacklogProposalActivity as InvestigateBacklogProposalActivityFn,
	InvestigateBacklogProposalInput,
	InvestigateBacklogProposalOutput,
} from "../activities/backlog-context/investigate-proposal";

const { investigateBacklogProposalActivity } = proxyActivities<{
	investigateBacklogProposalActivity: typeof InvestigateBacklogProposalActivityFn;
}>({
	startToCloseTimeout: "20 minutes",
	heartbeatTimeout: "5 minutes",
	retry: { maximumAttempts: 1 },
});

export interface InvestigateProposalWorkflowInput
	extends InvestigateBacklogProposalInput {
	/**
	 * A person asked and waits: the run may use their own ChatGPT plan
	 * (Fizzy #2770). Read by the client interceptor.
	 */
	planEligible?: boolean;
}

export async function investigateProposalWorkflow(
	input: InvestigateProposalWorkflowInput,
): Promise<InvestigateBacklogProposalOutput> {
	const { planEligible: _planEligible, ...activityInput } = input;
	return investigateBacklogProposalActivity(activityInput);
}
