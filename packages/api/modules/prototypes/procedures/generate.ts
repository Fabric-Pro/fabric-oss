import { z } from "zod";
import {
	enforceAiRateLimit,
	getOrganizationIdFromContext,
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";
import { MAX_PROTOTYPE_IDEA_CHARS } from "../lib/prototype-idea";
import { requestPrototype } from "../lib/prototype-runs";

/**
 * Start a background run that generates a clickable prototype of one feature
 * (Fizzy #2611). Returns the run to poll; the page is written by the worker.
 *
 * STORY_UPDATE, the permission story editing uses, because the run adds a page
 * to the feature's evidence. The organization comes from the session, and the
 * run's ids from the records checked here, so the worker never acts on an id
 * the caller supplied unchecked.
 */
export const generatePrototypeProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.STORY_UPDATE))
	// Each call can start two billed generations.
	.use(async ({ context, next, path }) => {
		await enforceAiRateLimit(context.user.id, path);
		return await next();
	})
	.route({
		method: "POST",
		path: "/projects/{projectId}/prototypes",
		tags: ["Prototypes"],
		summary: "Start generating a prototype of a feature",
	})
	.input(
		z.object({
			projectId: z.string(),
			storyId: z.string(),
			idea: z.string().trim().max(MAX_PROTOTYPE_IDEA_CHARS).optional(),
			acknowledgeStyleDisclosure: z.boolean(),
		}),
	)
	.handler(async ({ input, context }) =>
		requestPrototype(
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
