import type { AiJobKey } from "@repo/ai";
import { FABRIC_AGENT_ID } from "@repo/utils/page-limits";
import { executeChild, log, proxyActivities } from "@temporalio/workflow";
import type * as fabricMentionActivities from "../activities/fabric-mention-comments";
import type { DirectChatWorkflowInput } from "../types";
import { directChatWorkflow } from "./direct-chat";

export interface FabricMentionReplyWorkflowInput {
	workflowId: string;
	targetType: "story" | "task";
	previousExchange?: { question: string; answer: string };
	targetId: string;
	commentId: string;
	userId: string;
	organizationId?: string;
	/** Read by the AI job-type interceptor; every model call of the run is this job's. */
	jobType?: AiJobKey;
}

export interface FabricMentionReplyWorkflowOutput {
	success: boolean;
	replyCommentId?: string;
	responseText?: string;
	error?: string;
}

const { loadFabricMentionContextActivity, persistFabricMentionReplyActivity } =
	proxyActivities<typeof fabricMentionActivities>({
		startToCloseTimeout: "1 minute",
		retry: { maximumAttempts: 3 },
	});

/**
 * The visible text of a failed reply. Any project reader, invited guests
 * included, gets the comment and its metadata, so neither carries the raw
 * error: provider text, or a usage limit's id and counters (Fizzy #3193). That
 * detail goes to the workflow log and result. The prefix is what the comments
 * panel matches on older replies that predate `metadata.status`.
 */
function failedReplyContent(failureReason: "usage_limit" | "error") {
	return failureReason === "usage_limit"
		? "I couldn't generate a reply: an AI usage limit was reached."
		: "I couldn't generate a reply: Stella ran into an error.";
}

export async function fabricMentionReplyWorkflow(
	input: FabricMentionReplyWorkflowInput,
): Promise<FabricMentionReplyWorkflowOutput> {
	try {
		const context = await loadFabricMentionContextActivity({
			targetType: input.targetType,
			commentId: input.commentId,
			organizationId: input.organizationId,
		});

		const userPrompt = context.commentContent
			.replace(/(^|\s)@fabric(?=$|\s|[:,.!?])[:,]?\s*/i, "$1")
			.trim();
		const message =
			userPrompt.length > 0 ? userPrompt : context.commentContent;

		const targetBlock =
			input.targetType === "task"
				? `Task: ${context.taskIdentifier} ${context.taskTitle}\nFeature: ${context.storyIdentifier} ${context.storyTitle}`
				: `Feature: ${context.storyIdentifier} ${context.storyTitle}`;

		const systemPrompt = `You are Stella replying inside a project comment thread.\n\nProject: ${context.projectName}\n${targetBlock}\n\nReply directly to the user's comment. Keep the response concise, grounded in the project context, and do not claim to have changed data unless a tool/action actually did so.`;

		const directChatInput: DirectChatWorkflowInput = {
			executionId: `${input.workflowId}-direct-chat`,
			message,
			history: input.previousExchange
				? [
						{
							role: "user",
							content: input.previousExchange.question,
						},
						{
							role: "assistant",
							content: input.previousExchange.answer,
						},
					]
				: [],
			userId: input.userId,
			organizationId: input.organizationId,
			reasoningMode: "balanced",
			projectId: context.projectId,
			systemPrompt,
		};

		const result = await executeChild(directChatWorkflow, {
			workflowId: `${input.workflowId}-direct-chat`,
			args: [directChatInput],
		});

		if (!result.success || !result.responseText) {
			const errorMessage =
				result.error ?? "Stella did not return a response.";
			const failureReason = result.usageLimit ? "usage_limit" : "error";
			log.warn("Fabric mention reply failed", {
				workflowId: input.workflowId,
				error: errorMessage,
				usageLimit: result.usageLimit,
			});
			const failureReply = await persistFabricMentionReplyActivity({
				targetType: input.targetType,
				targetId: input.targetId,
				sourceCommentId: input.commentId,
				authorId: input.userId,
				organizationId: input.organizationId,
				workflowId: input.workflowId,
				content: failedReplyContent(failureReason),
				metadata: {
					agentId: FABRIC_AGENT_ID,
					agentDisplayName: "Stella",
					directChatWorkflowId: `${input.workflowId}-direct-chat`,
					targetType: input.targetType,
					status: "failed",
					failureReason,
				},
			});
			return {
				success: false,
				replyCommentId: failureReply.id,
				error: errorMessage,
			};
		}

		const reply = await persistFabricMentionReplyActivity({
			targetType: input.targetType,
			targetId: input.targetId,
			sourceCommentId: input.commentId,
			authorId: input.userId,
			organizationId: input.organizationId,
			workflowId: input.workflowId,
			content: result.responseText,
			metadata: {
				agentId: FABRIC_AGENT_ID,
				agentDisplayName: "Stella",
				directChatWorkflowId: `${input.workflowId}-direct-chat`,
				targetType: input.targetType,
			},
		});

		return {
			success: true,
			replyCommentId: reply.id,
			responseText: result.responseText,
		};
	} catch (error) {
		const errorMessage =
			error instanceof Error ? error.message : String(error);
		log.error("Fabric mention reply failed", {
			workflowId: input.workflowId,
			error: errorMessage,
		});
		try {
			const failureReply = await persistFabricMentionReplyActivity({
				targetType: input.targetType,
				targetId: input.targetId,
				sourceCommentId: input.commentId,
				authorId: input.userId,
				organizationId: input.organizationId,
				workflowId: input.workflowId,
				content: failedReplyContent("error"),
				metadata: {
					agentId: FABRIC_AGENT_ID,
					agentDisplayName: "Stella",
					targetType: input.targetType,
					status: "failed",
					failureReason: "error",
				},
			});
			return {
				success: false,
				replyCommentId: failureReply.id,
				error: errorMessage,
			};
		} catch {
			return {
				success: false,
				error: errorMessage,
			};
		}
	}
}
