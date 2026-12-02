import { ORPCError } from "@orpc/server";
import { searchRoadmapItems } from "@repo/database/prisma/queries/projects/global-search";
import { logger } from "@repo/logs";
import { z } from "zod";
import { INPUT_BOUNDS } from "../../../lib/zod-bounds";
import {
	resolveOrganizationIdForCaller,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";

const searchText = z
	.string()
	.min(1)
	.max(INPUT_BOUNDS.name)
	.refine((value) => !value.includes("\u0000"));

/** AUTHORIZATION: Verify the caller's organization tie, then filter every result by its project grant. */
export const globalSearchProcedure = tenantProtectedProcedure
	.meta({ auditActivity: "never" })
	.route({
		method: "POST",
		path: "/projects/global-search",
		tags: ["Projects"],
		summary: "Search roadmap work items in accessible projects",
	})
	.input(
		z.object({
			organizationId: searchText.nullable().optional(),
			currentProjectId: searchText.optional(),
			query: z.string().trim().pipe(searchText),
		}),
	)
	.handler(async ({ input, context }) => {
		if (input.organizationId === null) {
			return { results: [] };
		}

		const organizationId = await resolveOrganizationIdForCaller(
			input.organizationId,
			context.session,
			context.user.id,
		);
		if (!organizationId) {
			return { results: [] };
		}

		const results = await searchRoadmapItems({
			organizationId,
			userId: context.user.id,
			query: input.query,
			currentProjectId: input.currentProjectId,
		}).catch(() => {
			// Driver failures can contain query parameters and are captured by audit.
			throw new ORPCError("INTERNAL_SERVER_ERROR", {
				message: "Search is temporarily unavailable.",
			});
		});
		logger.debug("Roadmap search completed", {
			queryLength: input.query.length,
			resultCount: results.length,
		});
		return { results };
	});
