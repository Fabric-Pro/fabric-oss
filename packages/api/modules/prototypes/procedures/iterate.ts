import { z } from "zod";
import {
	enforceAiRateLimit,
	getOrganizationIdFromContext,
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";
import {
	MAX_PROTOTYPE_FEEDBACK_COMMENTS,
	MAX_PROTOTYPE_IDEA_CHARS,
} from "../lib/prototype-idea";
import { requestPrototypeIteration } from "../lib/prototype-runs";

/**
 * Start a background run that makes the next version of a prototype page from
 * the comments left on it (Fizzy #2611). The page keeps its URL, sharing and
 * comments; the version it replaces stays in its history. Owner only, like
 * every page edit. Returns the run to poll.
 */
export const iteratePrototypeProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.STORY_UPDATE))
	// Each call can start two billed generations.
	.use(async ({ context, next, path }) => {
		await enforceAiRateLimit(context.user.id, path);
		return await next();
	})
	.route({
		method: "POST",
		path: "/projects/{projectId}/prototypes/{frameId}/versions",
		tags: ["Prototypes"],
		summary: "Start a new version of a prototype page from its comments",
	})
	.input(
		z.object({
			projectId: z.string(),
			frameId: z.string(),
			commentIds: z
				.array(z.string().min(1))
				.max(MAX_PROTOTYPE_FEEDBACK_COMMENTS),
			note: z.string().trim().max(MAX_PROTOTYPE_IDEA_CHARS).optional(),
			mode: z.enum(["edit", "rebuild"]),
			acknowledgeStyleDisclosure: z.boolean(),
		}),
	)
	.handler(async ({ input, context }) =>
		requestPrototypeIteration(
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
