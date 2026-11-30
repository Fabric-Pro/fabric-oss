import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import {
	dismissImplementationCandidate,
	dismissImplementationCandidateSchema,
	implementationCandidateProjectSchema,
	listImplementationCandidates,
} from "../../lib/implementation-candidates";
import { resolveProjectOrganizationId } from "../../lib/project-organization";

/** AUTHORIZATION: STORY_READ authorizes the project's current member or invited guest. */
export const listImplementationCandidatesProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.STORY_READ))
	.route({
		method: "GET",
		path: "/projects/{projectId}/stories/implementation-candidates",
		tags: ["Projects", "Stories"],
		summary: "Review possibly implemented work items",
	})
	.input(implementationCandidateProjectSchema)
	.handler(async ({ input, context }) => {
		const organizationId = await resolveProjectOrganizationId(
			input.organizationId,
			input.projectId,
		);
		return listImplementationCandidates(
			{ ...input, organizationId },
			context.user.id,
		);
	});

/** AUTHORIZATION: STORY_UPDATE; dismissal affects only this exact advisory evidence. */
export const dismissImplementationCandidateProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.STORY_UPDATE))
	.route({
		method: "POST",
		path: "/projects/{projectId}/stories/implementation-candidates/dismiss",
		tags: ["Projects", "Stories"],
		summary: "Dismiss implementation evidence",
	})
	.input(dismissImplementationCandidateSchema)
	.handler(async ({ input, context }) => {
		const organizationId = await resolveProjectOrganizationId(
			input.organizationId,
			input.projectId,
		);
		return dismissImplementationCandidate(
			{ ...input, organizationId },
			context.user.id,
			{ request: context },
		);
	});
