import { z } from "zod";
import {
	getOrganizationIdFromContext,
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";
import { readPrototypeRun } from "../lib/prototype-runs";

/** A prototype run's state for the watcher that polls it (Fizzy #2611). */
export const getPrototypeRunProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.STORY_READ))
	.route({
		method: "GET",
		path: "/projects/{projectId}/prototypes/runs/{runId}",
		tags: ["Prototypes"],
		summary: "Get a prototype run",
	})
	.input(z.object({ projectId: z.string(), runId: z.string() }))
	.handler(async ({ input, context }) =>
		readPrototypeRun(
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
