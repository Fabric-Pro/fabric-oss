import { patched, proxyActivities } from "@temporalio/workflow";
import type * as activities from "../activities";

const { checkFeatureFlagRetention } = proxyActivities<typeof activities>({
	startToCloseTimeout: "1 minute",
	retry: { maximumAttempts: 3 },
});

const { fileFeatureFlagCleanupProposals } = proxyActivities<typeof activities>({
	startToCloseTimeout: "15 minutes",
	retry: { maximumAttempts: 3 },
});

export async function featureFlagRetentionWorkflow(): Promise<{
	count: number;
}> {
	const { count } = await checkFeatureFlagRetention();
	// Gated so a run started before cleanup proposals replays without the new activity.
	if (patched("feature-flag-cleanup-proposals-2026-12")) {
		await fileFeatureFlagCleanupProposals();
	}
	return { count };
}
