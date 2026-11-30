import { ORPCError } from "@orpc/client";
import {
	db,
	dismissStoryImplementationCandidate,
	hasProjectAccess,
	listStoryImplementationCandidates,
} from "@repo/database";
import { hasPermission, type Permission, Permissions } from "@repo/permissions";
import { runWithProjectContext } from "@repo/utils/project-context";
import { z } from "zod";
import {
	type AuditRequestContext,
	type RecordAuditFromRequestInput,
	recordAuditFromRequest,
} from "../../../lib/audit";
import { resolveEffectiveProjectPermissions } from "../../../lib/effective-project-permissions";

export const implementationCandidateProjectSchema = z.object({
	projectId: z.string().min(1),
	organizationId: z.string().min(1),
});

export const dismissImplementationCandidateSchema =
	implementationCandidateProjectSchema.extend({
		candidateId: z.string().min(1),
		mergeCommitSha: z.string().regex(/^[a-f0-9]{40,64}$/i),
		mergedAt: z.date(),
	});

async function authorize(
	input: z.infer<typeof implementationCandidateProjectSchema>,
	userId: string,
	permission: Permission,
) {
	const access = await resolveEffectiveProjectPermissions(
		input.projectId,
		userId,
	);
	if (
		!access ||
		access.source === "none" ||
		access.isVisible === false ||
		!access.organizationId ||
		access.organizationDeleted ||
		access.organizationId !== input.organizationId ||
		!(await hasProjectAccess(input.projectId, userId, input.organizationId))
	) {
		throw new ORPCError("NOT_FOUND", { message: "Project not found" });
	}
	if (!hasPermission(access.permissions, permission)) {
		throw new ORPCError("FORBIDDEN", {
			message: "Missing required project permission",
		});
	}
	const project = await db.project.findFirst({
		where: {
			id: input.projectId,
			organizationId: input.organizationId,
			deletedAt: null,
		},
		select: { id: true },
	});
	if (!project) {
		throw new ORPCError("NOT_FOUND", { message: "Project not found" });
	}
}

export async function listImplementationCandidates(
	input: z.infer<typeof implementationCandidateProjectSchema>,
	userId: string,
) {
	const validated = implementationCandidateProjectSchema.safeParse(input);
	if (!validated.success) {
		throw new ORPCError("BAD_REQUEST");
	}
	return runWithProjectContext(input.projectId, async () => {
		await authorize(validated.data, userId, Permissions.STORY_READ);
		return {
			candidates: await listStoryImplementationCandidates(
				input.projectId,
				input.organizationId,
			),
		};
	});
}

export async function dismissImplementationCandidate(
	input: z.infer<typeof dismissImplementationCandidateSchema>,
	userId: string,
	audit: {
		request: AuditRequestContext;
		actor?: RecordAuditFromRequestInput["actor"];
	},
) {
	const validated = dismissImplementationCandidateSchema.safeParse(input);
	if (!validated.success) {
		throw new ORPCError("BAD_REQUEST");
	}
	return runWithProjectContext(input.projectId, async () => {
		await authorize(validated.data, userId, Permissions.STORY_UPDATE);
		const candidates = await listStoryImplementationCandidates(
			input.projectId,
			input.organizationId,
		);
		const candidate = candidates.find(
			(row) =>
				row.id === input.candidateId &&
				row.mergeCommitSha === input.mergeCommitSha &&
				row.mergedAt.getTime() === input.mergedAt.getTime(),
		);
		if (!candidate) {
			return { dismissed: false };
		}
		const result = await dismissStoryImplementationCandidate(input);
		if (result.dismissed) {
			recordAuditFromRequest(audit.request, {
				action: "story.updated",
				organizationId: input.organizationId,
				projectId: input.projectId,
				resource: {
					type: "story",
					id: candidate.storyId,
					name: candidate.story.title,
				},
				actor: audit.actor,
				metadata: {
					implementationCandidateDismissed: candidate.id,
					mergeCommitSha: input.mergeCommitSha,
					mergedAt: input.mergedAt.toISOString(),
				},
			});
		}
		return result;
	});
}
