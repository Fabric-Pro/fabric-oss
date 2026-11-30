import { proxyActivities } from "@temporalio/workflow";
import type * as activities from "../activities";

const { scanImplementationCandidates } = proxyActivities<typeof activities>({
	startToCloseTimeout: "15 minutes",
	retry: { maximumAttempts: 1 },
});

export async function implementationCandidateScanWorkflow() {
	return scanImplementationCandidates();
}
