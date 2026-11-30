import { ORPCError } from "@orpc/client";
import {
	failTopicDraft,
	listTopicDrafts,
	logDraftRefusal,
	saveWorkingDraft,
	startTopicDraftAttempt,
} from "@repo/database";
import {
	walkthroughScriptBodySchema,
	walkthroughScriptDraftSchema,
} from "@repo/utils/publishing-walkthrough-script";
import { z } from "zod";
import { peekAuthorizedProject } from "../../../../lib/authorized-project-binding";
import { withCorrelationMemo } from "../../../../lib/temporal-correlation";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import {
	auditPublishingCommand,
	type PublishingCommandActor,
	publishingPortalActor,
} from "../../lib/publishing-command-actor";
import { assertPublishingSuiteFeatureEnabled } from "../../lib/publishing-suite-feature";
import { requireEligibleProjectForTopic } from "../../lib/publishing-topic-project";
import { saveWorkingDraftWithSupportingAssetReferences } from "../../lib/publishing-supporting-asset-access";

const postType = "VIDEO_WALKTHROUGH_SCRIPT";
const path =
	"/projects/{projectId}/publishing-topics/{topicId}/walkthrough-script";
const scope = z.object({
	projectId: z.string(),
	topicId: z.string(),
	organizationId: z.string().min(1).nullable().optional(),
});

const writeProcedure = tenantProtectedProcedure.use(
	requireProjectPermission(Permissions.PUBLISHING_TOPIC_UPDATE),
);

async function requireTopicProject(input: z.infer<typeof scope>) {
	await assertPublishingSuiteFeatureEnabled(input.projectId);
	return requireEligibleProjectForTopic({
		projectId: input.projectId,
		clientOrganizationId: input.organizationId,
	});
}

export const generateWalkthroughScriptInput = scope.extend({
	guidance: z.string().trim().max(2000).nullable().optional(),
});

export async function executeGenerateWalkthroughScript(
	input: z.infer<typeof generateWalkthroughScriptInput>,
	actor: PublishingCommandActor,
) {
	const project = await requireTopicProject(input);
	const scopeInput = { ...input, organizationId: project.organizationId };
	const { getTemporalClient, isTemporalAvailable } = await import(
		"@repo/temporal"
	);
	if (!(await isTemporalAvailable())) {
		return { started: false as const, reason: "unavailable" as const };
	}
	const client = await getTemporalClient();
	const guidance = input.guidance || null;
	const attempt = await startTopicDraftAttempt({
		topicId: input.topicId,
		projectId: project.id,
		postType,
		requestedById: actor.userId,
		guidance,
	});
	if (
		attempt.status === "project_ineligible" ||
		attempt.status === "not_found"
	) {
		throw new ORPCError("NOT_FOUND", { message: "Topic not found" });
	}
	if (attempt.status === "in_flight") {
		return { started: false as const, reason: "in-progress" as const };
	}
	try {
		await client.workflow.start(
			"generatePublishingWalkthroughScriptWorkflow",
			withCorrelationMemo({
				taskQueue: "fabric-worker",
				workflowId: `publishing-topic-vws:${attempt.draftId}`,
				workflowExecutionTimeout: "10m",
				workflowIdConflictPolicy: "FAIL",
				args: [
					{
						topicId: input.topicId,
						projectId: project.id,
						organizationId: project.organizationId ?? null,
						draftId: attempt.draftId,
						actorUserId: actor.userId,
						planEligible: actor.interactive,
						planUserId: actor.interactive
							? actor.userId
							: undefined,
						guidance,
					},
				],
			}),
		);
	} catch (error) {
		if (
			error instanceof Error &&
			error.name === "WorkflowExecutionAlreadyStartedError"
		) {
			return { started: false as const, reason: "in-progress" as const };
		}
		const failed = await failTopicDraft({
			id: attempt.draftId,
			projectId: project.id,
			error: "Could not start the walkthrough script",
		});
		if (!failed.persisted) {
			logDraftRefusal(
				"[publishing-walkthrough-script] start rollback skipped",
				failed.reason,
				{
					draftId: attempt.draftId,
					projectId: project.id,
				},
			);
		}
		throw new ORPCError("INTERNAL_SERVER_ERROR", {
			message: "Could not start the walkthrough script",
			cause: error,
		});
	}
	auditPublishingCommand(
		actor,
		scopeInput,
		"generateWalkthroughScript",
		attempt.draftId,
	);
	return {
		started: true as const,
		draftId: attempt.draftId,
		version: attempt.version,
	};
}

export const generateWalkthroughScriptProcedure = writeProcedure
	.route({
		method: "POST",
		path,
		tags: ["Projects", "Publishing Suite"],
		summary: "Generate a video walkthrough script draft",
	})
	.meta({ auditActivity: "never" })
	.input(generateWalkthroughScriptInput)
	.handler(({ input, context }) =>
		executeGenerateWalkthroughScript(
			{
				...input,
				organizationId: peekAuthorizedProject()?.organizationId,
			},
			publishingPortalActor(context),
		),
	);

export const adoptWalkthroughScriptInput = scope.extend({
	draftId: z.string(),
	expectedUpdatedAt: z.coerce.date().nullable(),
});

export async function executeAdoptWalkthroughScript(
	input: z.infer<typeof adoptWalkthroughScriptInput>,
	actor: PublishingCommandActor,
) {
	const project = await requireTopicProject(input);
	const scopeInput = { ...input, organizationId: project.organizationId };
	const { drafts } = await listTopicDrafts({
		topicId: input.topicId,
		projectId: project.id,
	});
	const candidate = drafts
		.find((draft) => draft.postType === postType)
		?.versions.find((version) => version.id === input.draftId);
	if (!candidate) {
		throw new ORPCError("NOT_FOUND", { message: "Draft not found" });
	}
	const document = walkthroughScriptDraftSchema.safeParse(candidate.content);
	if (!document.success) {
		throw new ORPCError("INTERNAL_SERVER_ERROR", {
			message: "This walkthrough script could not be read.",
		});
	}
	const saved = await saveWorkingDraft({
		topicId: input.topicId,
		projectId: project.id,
		postType,
		sourceDraftId: candidate.id,
		sourceOptionLabel: null,
		body: document.data.body,
		updatedById: actor.userId,
		expectedUpdatedAt: input.expectedUpdatedAt,
	});
	if (saved.status === "project_ineligible") {
		throw new ORPCError("NOT_FOUND", { message: "Topic not found" });
	}
	if (saved.status !== "saved") {
		throw new ORPCError("CONFLICT", {
			message: "The draft changed. Refresh before replacing it.",
		});
	}
	auditPublishingCommand(
		actor,
		scopeInput,
		"adoptWalkthroughScriptDraft",
		candidate.id,
	);
	return { updatedAt: saved.updatedAt };
}

export const adoptWalkthroughScriptDraftProcedure = writeProcedure
	.route({
		method: "POST",
		path: `${path}/adopt`,
		tags: ["Projects", "Publishing Suite"],
		summary: "Adopt a generated walkthrough script",
	})
	.meta({ auditActivity: "never" })
	.input(adoptWalkthroughScriptInput)
	.handler(({ input, context }) =>
		executeAdoptWalkthroughScript(
			{
				...input,
				organizationId: peekAuthorizedProject()?.organizationId,
			},
			publishingPortalActor(context),
		),
	);

export const saveWalkthroughScriptInput = scope.extend({
	body: walkthroughScriptBodySchema,
	expectedUpdatedAt: z.coerce.date(),
});

export async function executeSaveWalkthroughScript(
	input: z.infer<typeof saveWalkthroughScriptInput>,
	actor: PublishingCommandActor,
) {
	const project = await requireTopicProject(input);
	const scopeInput = { ...input, organizationId: project.organizationId };
	const saved = await saveWorkingDraftWithSupportingAssetReferences({
		topicId: input.topicId,
		projectId: project.id,
		organizationId: project.organizationId,
		postType,
		body: input.body,
		updatedById: actor.userId,
		expectedUpdatedAt: input.expectedUpdatedAt,
	});
	if (saved.status === "project_ineligible" || saved.status === "not_found") {
		throw new ORPCError("NOT_FOUND", { message: "Draft not found" });
	}
	if (saved.status === "stale") {
		throw new ORPCError("CONFLICT", {
			message: "The draft changed. Refresh before saving.",
		});
	}
	auditPublishingCommand(actor, scopeInput, "saveWalkthroughScriptBody");
	return { updatedAt: saved.updatedAt };
}

export const saveWalkthroughScriptBodyProcedure = writeProcedure
	.route({
		method: "POST",
		path: `${path}/body`,
		tags: ["Projects", "Publishing Suite"],
		summary: "Save an edit to the working walkthrough script",
	})
	.meta({ auditActivity: "never" })
	.input(saveWalkthroughScriptInput)
	.handler(({ input, context }) =>
		executeSaveWalkthroughScript(
			{
				...input,
				organizationId: peekAuthorizedProject()?.organizationId,
			},
			publishingPortalActor(context),
		),
	);
