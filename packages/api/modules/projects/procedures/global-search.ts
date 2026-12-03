import { ORPCError } from "@orpc/server";
import {
	countHiddenRoadmapItems,
	findAccessibleRecent,
	searchProjects,
	searchRoadmapItems,
} from "@repo/database/prisma/queries/projects/global-search";
import {
	isProjectTabAllowedByPreferences,
	normalizeProjectTabConfig,
	normalizeProjectTabPrefs,
} from "@repo/database/src/project-tabs";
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

const PROJECT_RESULT_LIMIT = 5;
// Enough recent projects to order every work-item group by the user's visits.
const RECENT_PROJECT_LIMIT = 20;

type ProjectRow = Awaited<ReturnType<typeof searchProjects>>[number];

function toProjectResult(project: ProjectRow) {
	return {
		id: project.id,
		name: project.name,
		// Match the project tab bar's admin and personal visibility settings so
		// a Roadmap deep link opens a tab the user can see.
		roadmapVisible:
			project.canReadRoadmap &&
			isProjectTabAllowedByPreferences(
				"stories",
				normalizeProjectTabConfig(project.projectTabConfig),
				normalizeProjectTabPrefs(project.projectTabPrefs),
			),
	};
}

/** AUTHORIZATION: Verify the caller's organization tie, then filter every result by its project grant. */
export const globalSearchProcedure = tenantProtectedProcedure
	.meta({ auditActivity: "never" })
	.route({
		method: "POST",
		path: "/projects/global-search",
		tags: ["Projects"],
		summary:
			"Search projects and roadmap work items in accessible projects",
	})
	.input(
		z.object({
			organizationId: searchText.nullable().optional(),
			currentProjectId: searchText.optional(),
			scopeProjectId: searchText.optional(),
			includeHidden: z.boolean().optional(),
			query: z.string().trim().pipe(searchText),
		}),
	)
	.handler(async ({ input, context }) => {
		const empty = {
			results: [],
			hiddenCount: 0,
			projects: [],
			recentProjects: [],
		};
		if (input.organizationId === null) {
			return empty;
		}

		const organizationId = await resolveOrganizationIdForCaller(
			input.organizationId,
			context.session,
			context.user.id,
		);
		if (!organizationId) {
			return empty;
		}

		const userId = context.user.id;
		const storySearch = {
			organizationId,
			userId,
			query: input.query,
			currentProjectId: input.currentProjectId,
			scopeProjectId: input.scopeProjectId,
		};
		// A scoped search names only that project's destinations.
		const unscoped = !input.scopeProjectId;
		const search = Promise.all([
			searchRoadmapItems({
				...storySearch,
				includeHidden: input.includeHidden,
			}),
			input.includeHidden ? 0 : countHiddenRoadmapItems(storySearch),
			unscoped
				? searchProjects({
						organizationId,
						userId,
						query: input.query,
						limit: PROJECT_RESULT_LIMIT,
					})
				: Promise.resolve([]),
			unscoped
				? searchProjects({
						organizationId,
						userId,
						limit: RECENT_PROJECT_LIMIT,
					})
				: Promise.resolve([]),
		]);
		const [results, hiddenCount, projects, recentProjects] =
			await search.catch(() => {
				// Driver failures can contain query parameters and are captured by audit.
				throw new ORPCError("INTERNAL_SERVER_ERROR", {
					message: "Search is temporarily unavailable.",
				});
			});
		logger.debug("Global search completed", {
			queryLength: input.query.length,
			resultCount: results.length,
			projectCount: projects.length,
		});
		return {
			results,
			hiddenCount,
			projects: projects.map(toProjectResult),
			recentProjects: recentProjects.map(toProjectResult),
		};
	});

const MAX_RECENT_IDS = 20;
const recentIds = z.array(searchText).max(MAX_RECENT_IDS).default([]);

/** AUTHORIZATION: Verify the caller's organization tie, then keep only projects and work items the caller can still open. */
export const resolveRecentSearchLocationsProcedure = tenantProtectedProcedure
	.meta({ auditActivity: "never" })
	.route({
		method: "POST",
		path: "/projects/global-search/recent",
		tags: ["Projects"],
		summary: "Resolve recently visited projects and work items",
	})
	.input(
		z.object({
			organizationId: searchText.nullable().optional(),
			projectIds: recentIds,
			storyIds: recentIds,
		}),
	)
	.handler(async ({ input, context }) => {
		const empty = { projects: [], stories: [] };
		if (input.organizationId === null) {
			return empty;
		}
		const organizationId = await resolveOrganizationIdForCaller(
			input.organizationId,
			context.session,
			context.user.id,
		);
		if (!organizationId) {
			return empty;
		}
		return findAccessibleRecent({
			organizationId,
			userId: context.user.id,
			projectIds: input.projectIds,
			storyIds: input.storyIds,
		}).catch(() => {
			throw new ORPCError("INTERNAL_SERVER_ERROR", {
				message: "Recent locations are temporarily unavailable.",
			});
		});
	});
