import { log, proxyActivities } from "@temporalio/workflow";
import type * as activities from "../activities";
import type { GenerateWalkthroughScriptInput } from "../activities/publishing-walkthrough-script/generate-walkthrough-script";
import { AI_NON_RETRYABLE_ERROR_TYPES } from "./ai-non-retryable-errors";
import { publishingFailureDetail } from "./publishing-failure-message";

const { generateWalkthroughScriptActivity } = proxyActivities<
	typeof activities
>({
	startToCloseTimeout: "8 minutes",
	heartbeatTimeout: "2 minutes",
	retry: {
		maximumAttempts: 3,
		nonRetryableErrorTypes: [...AI_NON_RETRYABLE_ERROR_TYPES],
	},
});
const { markWalkthroughScriptFailedActivity } = proxyActivities<
	typeof activities
>({
	startToCloseTimeout: "30 seconds",
	retry: { maximumAttempts: 3 },
});

export async function generatePublishingWalkthroughScriptWorkflow(
	input: GenerateWalkthroughScriptInput,
) {
	try {
		await generateWalkthroughScriptActivity(input);
	} catch (error) {
		const { message, errorClass } = publishingFailureDetail(error);
		log.error("Walkthrough script generation failed", {
			draftId: input.draftId,
			errorClass,
		});
		await markWalkthroughScriptFailedActivity({
			draftId: input.draftId,
			projectId: input.projectId,
			message,
		});
	}
}
