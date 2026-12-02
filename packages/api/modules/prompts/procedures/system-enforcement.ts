import { z } from "zod";
import { markCuratedAuditWritten } from "../../../orpc/middleware/audit-timing-middleware";
import { adminProcedure } from "../../../orpc/procedures";
import {
	systemPromptEnforcementCommand,
	systemPromptEnforcementQuery,
	systemPromptEnforcementSchema,
} from "../lib/system-enforcement";

export const systemEnforcementProcedures = {
	list: adminProcedure
		.route({
			method: "GET",
			path: "/prompts/bind/system-enforcement",
			tags: ["Prompts"],
			summary: "Inspect current System default enforcement and freshness",
		})
		.input(z.object({}))
		.handler(({ context }) =>
			systemPromptEnforcementQuery(context.user.id),
		),
	/** AUTHORIZATION: current platform admin; shared command rechecks the live actor. */
	set: adminProcedure
		.route({
			method: "POST",
			path: "/prompts/bind/system-enforcement",
			tags: ["Prompts"],
			summary:
				"Enable or disable enforcement of one current System prompt binding",
		})
		.input(systemPromptEnforcementSchema)
		.output(
			z.object({
				enabled: z.boolean(),
				changed: z.boolean(),
				clearedOrganizationBindings: z.number().int().nonnegative(),
				updatedAt: z.date(),
			}),
		)
		.handler(async ({ input, context }) => {
			const result = await systemPromptEnforcementCommand(input, {
				userId: context.user.id,
				type: "user",
			});
			markCuratedAuditWritten();
			return result;
		}),
};
