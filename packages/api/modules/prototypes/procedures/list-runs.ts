import { z } from "zod";
import {
	getOrganizationIdFromContext,
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";
import { listStoryPrototypeRuns } from "../lib/prototype-runs";

/**
 * The caller's own prototype runs on one feature, latest first (Fizzy #2611),
 * so the watcher picks a run in flight up again after a reload.
 */
export const listPrototypeRunsProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.STORY_READ))
	.route({
		method: "GET",
		path: "/projects/{projectId}/prototypes/runs",
		tags: ["Prototypes"],
		summary: "List your prototype runs for a feature",
	})
	.input(z.object({ projectId: z.string(), storyId: z.string() }))
	.handler(async ({ input, context }) =>
		listStoryPrototypeRuns(
			{
				organizationId: getOrganizationIdFromContext(
					context.tenantContext,
				),
				userId: context.user.id,
				userEmail: context.user.email,
			},
			input,
		),
	);
