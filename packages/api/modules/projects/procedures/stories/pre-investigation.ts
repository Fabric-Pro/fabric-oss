/**
 * Pre-investigate a work item, and read the stored result: the API transport.
 * See `lib/story-pre-investigation.ts` for what a run does.
 *
 * AUTHORIZATION: starting needs story-update rights, as re-evaluating a bug
 * does; reading needs story-read rights. Both resolve the project's own
 * organization, never the caller's claim.
 */
import { z } from "zod";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import { resolveProjectOrganizationId } from "../../lib/project-organization";
import {
	getStoryPreInvestigation,
	startStoryPreInvestigation,
} from "../../lib/story-pre-investigation";

const storyInput = z.object({
	projectId: z.string(),
	organizationId: z.string().nullable().optional(),
	storyId: z.string(),
});

export const preInvestigateStoryProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.STORY_UPDATE))
	.route({
		method: "POST",
		path: "/projects/{projectId}/stories/{storyId}/pre-investigation",
		tags: ["Projects", "Stories"],
		summary: "Pre-investigate a work item",
		description:
			"Starts a background pre-investigation of the work item against the project's code, Living Memory, decisions, documents and backlog. Its findings are stored on the item.",
	})
	.input(
		storyInput.extend({
			/** false: investigate only when the score reaches the project's threshold. */
			force: z.boolean().optional(),
		}),
	)
	.handler(async ({ input, context }) =>
		startStoryPreInvestigation({
			projectId: input.projectId,
			organizationId: await resolveProjectOrganizationId(
				input.organizationId,
				input.projectId,
			),
			userId: context.user.id,
			storyId: input.storyId,
			force: input.force,
		}),
	);

export const getStoryPreInvestigationProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.STORY_READ))
	.route({
		method: "GET",
		path: "/projects/{projectId}/stories/{storyId}/pre-investigation",
		tags: ["Projects", "Stories"],
		summary: "Get a work item's pre-investigation",
		description:
			"Returns the stored pre-investigation of the work item, or null when none ran.",
	})
	.input(storyInput)
	.handler(async ({ input }) =>
		getStoryPreInvestigation({
			projectId: input.projectId,
			organizationId: await resolveProjectOrganizationId(
				input.organizationId,
				input.projectId,
			),
			storyId: input.storyId,
		}),
	);
