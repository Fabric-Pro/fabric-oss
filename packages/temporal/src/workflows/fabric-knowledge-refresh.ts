import { proxyActivities } from "@temporalio/workflow";
import type * as activities from "../activities";

// A few attempts for network and database errors, none for a file that cannot
// load; then the run fails and the schedule shows it. The last good index
// keeps serving until the next run.
const { loadFabricKnowledgeActivity } = proxyActivities<typeof activities>({
	startToCloseTimeout: "15 minutes",
	retry: { maximumAttempts: 3, initialInterval: "1 minute" },
});

/** Loads the Fabric knowledge index; the activity decides the source and the flag. */
export async function fabricKnowledgeRefreshWorkflow(): Promise<
	Awaited<ReturnType<typeof activities.loadFabricKnowledgeActivity>>
> {
	return loadFabricKnowledgeActivity();
}
