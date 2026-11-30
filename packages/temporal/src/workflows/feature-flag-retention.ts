import { proxyActivities } from "@temporalio/workflow";
import type * as activities from "../activities";

const { checkFeatureFlagRetention } = proxyActivities<typeof activities>({
	startToCloseTimeout: "1 minute",
	retry: { maximumAttempts: 3 },
});

export async function featureFlagRetentionWorkflow(): Promise<{
	count: number;
}> {
	return checkFeatureFlagRetention();
}
