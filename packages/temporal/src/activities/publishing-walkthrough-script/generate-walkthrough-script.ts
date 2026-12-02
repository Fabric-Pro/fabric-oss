import { generateText, getAIModelWithMetadata } from "@repo/ai";
import { computeMaxOutputTokenBudget } from "@repo/ai/lib/output-token-budget";
import {
	completeTopicDraft,
	db,
	effectiveContributorUserIds,
	failTopicDraft,
	getBoundPromptForAgent,
	getEffectivePlanningAnalysis,
	listTopicDecisions,
	logDraftRefusal,
} from "@repo/database";
import { renderTemplate } from "@repo/utils";
import {
	restrictsPostType,
	settledDecision,
} from "@repo/utils/publishing-restrictions";
import { neutralizeSourceDataMarkers } from "@repo/utils/publishing-source-data-markers";
import {
	generatedWalkthroughScriptBodySchema,
	isWalkthroughBlockingDecision,
	PUBLISHING_WALKTHROUGH_SCRIPT_AGENT_KEY,
	PUBLISHING_WALKTHROUGH_SCRIPT_FALLBACK,
	WALKTHROUGH_SCRIPT_RULES,
	WALKTHROUGH_SCRIPT_SCAFFOLD,
} from "@repo/utils/publishing-walkthrough-script";
import { ApplicationFailure } from "@temporalio/common";
import {
	currentActivityAttemptDeadline,
	requestAbortSignal,
	withHeartbeatTicker,
} from "../lib/activity-liveness";
import { buildPlanningAnalysisVariables } from "../publishing-planning/build-planning-analysis-prompt";
import { collectPlanningContext } from "../publishing-planning/collect-planning-context";
import {
	assertGenerationActorAuthorized,
	resolveContributorNames,
	seedWorkingDraftAfterCommit,
} from "../publishing-shared";
import { refusedAssetSubjects } from "../publishing-shared/asset-confirmations";
import { recoverBoundBody } from "../publishing-shared/recover-bound-body";
import {
	renderSettledDecisionsBlock,
	selectSettledApprovals,
} from "../publishing-shared/settled-approvals";
import { buildShortPostVariables } from "../publishing-short-post/build-short-post-prompt";

const postType = "VIDEO_WALKTHROUGH_SCRIPT";
const subject = "publishing-walkthrough-script";

export interface GenerateWalkthroughScriptInput {
	draftId: string;
	topicId: string;
	projectId: string;
	organizationId: string | null;
	actorUserId: string;
	guidance: string | null;
	planEligible?: boolean;
	planUserId?: string;
}

export async function generateWalkthroughScriptActivity(
	input: GenerateWalkthroughScriptInput,
) {
	return withHeartbeatTicker(() => generateWalkthroughScript(input), {
		details: input.draftId,
	});
}

async function generateWalkthroughScript(
	input: GenerateWalkthroughScriptInput,
) {
	const attemptDeadline = currentActivityAttemptDeadline();
	const abortSignal = requestAbortSignal(
		Math.max(
			1,
			Math.min(
				7.5 * 60_000,
				(attemptDeadline?.getTime() ?? Number.POSITIVE_INFINITY) -
					Date.now() -
					15_000,
			),
		),
	);
	const { topicId, projectId, draftId, organizationId, actorUserId } = input;
	await assertGenerationActorAuthorized({
		projectId,
		organizationId,
		actorUserId,
		activity: "generateWalkthroughScriptActivity",
	});
	const topic = await db.publishingTopic.findFirst({
		where: { id: topicId, projectId },
		select: {
			id: true,
			title: true,
			pitch: true,
			angle: true,
			subject: true,
			relevantFunctionTags: true,
			postTypeRecommendations: true,
			provenance: true,
			contributorUserIds: true,
			contributorsOverridden: true,
			userContributorUserIds: true,
		},
	});
	if (!topic) {
		throw ApplicationFailure.nonRetryable(
			"Topic not found",
			"PUBLISHING_TENANT_MISMATCH",
		);
	}

	const [binding, { context, sourceRefs }, analysis, threads, contributors] =
		await Promise.all([
			getBoundPromptForAgent({
				agentName: PUBLISHING_WALKTHROUGH_SCRIPT_AGENT_KEY,
				documentType: "GENERAL",
				storyKind: null,
				userId: actorUserId,
				organizationId: organizationId ?? undefined,
				projectId,
			}),
			collectPlanningContext({
				projectId,
				organizationId,
				userId: actorUserId,
				topicId,
				provenance: topic.provenance,
			}),
			getEffectivePlanningAnalysis({ topicId, projectId }),
			listTopicDecisions({ topicId, projectId }),
			resolveContributorNames({
				projectId,
				contributorUserIds: effectiveContributorUserIds(topic),
			}),
		]);
	abortSignal.throwIfAborted();

	const source = buildPlanningAnalysisVariables({
		topic: { ...topic, contributors },
		context,
	});
	const planning = buildShortPostVariables({
		analysisProse: analysis.effective?.prose ?? "",
		analysisData: analysis.effective?.data ?? {},
		decisions: threads.flatMap((thread) => {
			const decision = settledDecision(thread);
			return decision ? [decision] : [];
		}),
		guidance: input.guidance,
	});
	const variables = Object.fromEntries(
		Object.entries({ ...source, ...planning }).map(([key, value]) => [
			key,
			typeof value === "string"
				? neutralizeSourceDataMarkers(value)
				: value,
		]),
	);
	const boundFormat = binding?.format;
	const format =
		!boundFormat ||
		boundFormat === "MARKDOWN" ||
		boundFormat === "PLAIN_TEXT"
			? "HANDLEBARS"
			: boundFormat;
	const rendered = await renderTemplate({
		format,
		template:
			binding?.version?.content ?? PUBLISHING_WALKTHROUGH_SCRIPT_FALLBACK,
		variables,
	});
	const { body: instructions, bodyRecovered } = await recoverBoundBody({
		subject,
		rendered,
		format,
		fallbackTemplate: PUBLISHING_WALKTHROUGH_SCRIPT_FALLBACK,
		variables,
	});
	const promptSource = !binding
		? "DEFAULT_UNBOUND"
		: bodyRecovered
			? "DEFAULT_RENDER_FAILED"
			: "BOUND";

	let body = WALKTHROUGH_SCRIPT_SCAFFOLD;
	let modelName: string | null = null;
	const hasRestrictions =
		sourceRefs.unresolved.transcriptIds.length > 0 ||
		threads.some(
			(thread) =>
				restrictsPostType(thread, postType) ||
				isWalkthroughBlockingDecision(thread),
		) ||
		refusedAssetSubjects(threads).length > 0;
	if (
		!hasRestrictions &&
		(source.has_any_source_context || planning.has_planning_analysis)
	) {
		const sourceBrief = Object.entries(variables)
			.filter(([, value]) => typeof value === "string" && value)
			.map(([key, value]) => `${key}\n${value}`)
			.join("\n\n");
		const approvals = renderSettledDecisionsBlock(
			selectSettledApprovals(threads, postType),
		);
		const prompt = [
			instructions,
			`<<<SOURCE DATA: Reviewed context>>>\n${sourceBrief}\n<<<END SOURCE DATA>>>`,
			`<<<SOURCE DATA: Unsettled context>>>\n${threads
				.filter(
					({ root }) =>
						root.kind === "BLOCKER" &&
						(root.status === "OPEN" ||
							root.status === "POSSIBLY_RESOLVED"),
				)
				.map(({ root }) =>
					neutralizeSourceDataMarkers(
						root.summary ?? root.subject ?? "",
					),
				)
				.join("\n")}\n<<<END SOURCE DATA>>>`,
			WALKTHROUGH_SCRIPT_RULES,
			approvals,
		].join("\n\n");
		const { model, metadata, trackUsage } = await getAIModelWithMetadata(
			{ taskType: "COMPLEX" },
			{
				userId: actorUserId,
				organizationId: organizationId ?? undefined,
				projectId,
				jobType: subject,
				planEligible: input.planEligible,
			},
		);
		const maxOutputTokens = computeMaxOutputTokenBudget(metadata, {
			promptChars: prompt.length,
		});
		const result = await generateText({
			model,
			prompt,
			abortSignal,
			...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
		});
		trackUsage();
		abortSignal.throwIfAborted();
		const parsed = generatedWalkthroughScriptBodySchema.safeParse(
			result.text,
		);
		if (parsed.success && result.finishReason !== "length") {
			body = parsed.data;
		}
		modelName = metadata?.modelString ?? null;
	}

	abortSignal.throwIfAborted();
	const commit = await completeTopicDraft({
		id: draftId,
		projectId,
		content: { body },
		sourceRefs,
		model: modelName,
		promptSource,
		promptId: binding?.id ?? null,
		promptVersion: binding?.version?.version ?? null,
		...(attemptDeadline ? { notAfter: attemptDeadline } : {}),
	});
	if (!commit.persisted) {
		logDraftRefusal(`[${subject}] draft not committed`, commit.reason, {
			projectId,
			draftId,
			topicId,
		});
		return;
	}

	await seedWorkingDraftAfterCommit(`[${subject}]`, {
		projectId,
		topicId,
		postType,
		sourceDraftId: draftId,
		body,
		updatedById: actorUserId,
	});
}

export async function markWalkthroughScriptFailedActivity(input: {
	draftId: string;
	projectId: string;
	message: string;
}) {
	const outcome = await failTopicDraft({
		id: input.draftId,
		projectId: input.projectId,
		error: input.message,
	});
	if (!outcome.persisted) {
		logDraftRefusal(`[${subject}] failure marker skipped`, outcome.reason, {
			projectId: input.projectId,
			draftId: input.draftId,
		});
	}
}
