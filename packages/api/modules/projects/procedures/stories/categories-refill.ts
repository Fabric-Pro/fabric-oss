/**
 * Refill work item categories with AI over a project's existing items: the
 * API transport. See `lib/story-category-refill.ts` for what a refill does.
 *
 * AUTHORIZATION: starting needs story-update rights, as filling one item does;
 * the status needs story-read rights. Both resolve the project's own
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
	latestStoryCategoryRefill,
	refillJobSchema,
	startStoryCategoryRefill,
} from "../../lib/story-category-refill";

const projectInput = {
	projectId: z.string(),
	organizationId: z.string().nullable().optional(),
};

export const refillStoryCategoriesProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.STORY_UPDATE))
	.route({
		method: "POST",
		path: "/projects/{projectId}/categories/refill",
		tags: ["Projects", "Stories", "Categories"],
		summary:
			"Fill the categories of the project's existing work items again with AI",
	})
	.input(
		z.object({
			...projectInput,
			/** Only these categories; default every category with an instruction. */
			categoryKeys: z.array(z.string().min(1).max(20)).max(20).optional(),
			/** Also closed and declined items (default: open items only). */
			includeClosed: z.boolean().optional(),
		}),
	)
	.output(
		z.object({
			workflowId: z.string(),
			job: refillJobSchema.nullable(),
		}),
	)
	.handler(async ({ input, context }) =>
		startStoryCategoryRefill({
			projectId: input.projectId,
			organizationId: await resolveProjectOrganizationId(
				input.organizationId,
				input.projectId,
			),
			userId: context.user.id,
			categoryKeys: input.categoryKeys,
			includeClosed: input.includeClosed,
		}),
	);

export const getStoryCategoryRefillProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.STORY_READ))
	.route({
		method: "GET",
		path: "/projects/{projectId}/categories/refill",
		tags: ["Projects", "Stories", "Categories"],
		summary: "The latest AI refill of the project's work item categories",
	})
	.input(z.object(projectInput))
	.output(z.object({ job: refillJobSchema.nullable() }))
	.handler(async ({ input }) => {
		await resolveProjectOrganizationId(
			input.organizationId,
			input.projectId,
		);
		return { job: await latestStoryCategoryRefill(input.projectId) };
	});
