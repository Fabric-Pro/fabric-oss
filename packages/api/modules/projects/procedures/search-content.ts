import { ORPCError } from "@orpc/server";
import {
	db,
	getKnowledgeProjectTenancy,
	searchProjectKnowledge,
} from "@repo/database";
import {
	isProjectTabAllowedByPreferences,
	normalizeProjectTabConfig,
	normalizeProjectTabPrefs,
} from "@repo/database/src/project-tabs";
import { logger } from "@repo/logs";
import { z } from "zod";
import { INPUT_BOUNDS } from "../../../lib/zod-bounds";
import { projectNotFoundUnlessVisible } from "../../../orpc/middleware/project-visibility";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";
import { contentSearchSnippet } from "../lib/content-search-snippet";

const CONTENT_RESULT_LIMIT = 8;

const searchText = z
	.string()
	.min(1)
	.max(INPUT_BOUNDS.name)
	.refine((value) => !value.includes("\u0000"));

/** Documents live on the Documents tab; search shows none the tab bar hides. */
async function documentsTabVisible(projectId: string, userId: string) {
	const [project, preference] = await Promise.all([
		db.project.findUnique({
			where: { id: projectId },
			select: { projectTabConfig: true },
		}),
		db.projectUserPreference.findUnique({
			where: { projectId_userId: { projectId, userId } },
			select: { projectTabPrefs: true },
		}),
	]);
	return isProjectTabAllowedByPreferences(
		"documents",
		normalizeProjectTabConfig(project?.projectTabConfig),
		normalizeProjectTabPrefs(preference?.projectTabPrefs),
	);
}

/**
 * Global search's Content group: the active project's documents whose title
 * or body contains the query, with a plain-text excerpt around the match.
 *
 * AUTHORIZATION: the project must be visible to the caller and the caller
 * needs DOCUMENT_READ on it. The project must also belong to the workspace the
 * search runs in, so a personal-workspace search never returns organization
 * content. Opening a result goes through the document page's own checks.
 */
export const searchProjectContentProcedure = tenantProtectedProcedure
	.meta({ auditActivity: "never" })
	.use(projectNotFoundUnlessVisible)
	.use(requireProjectPermission(Permissions.DOCUMENT_READ))
	.route({
		method: "POST",
		path: "/projects/:projectId/search-content",
		tags: ["Projects"],
		summary: "Search the content of a project's documents",
	})
	.input(
		z.object({
			projectId: searchText,
			organizationId: searchText.nullable(),
			query: z.string().trim().pipe(searchText),
		}),
	)
	.handler(async ({ input, context }) => {
		const tenancy = await getKnowledgeProjectTenancy(input.projectId);
		if (
			!tenancy?.organizationId ||
			tenancy.organizationId !== input.organizationId
		) {
			return { results: [] };
		}
		if (!(await documentsTabVisible(input.projectId, context.user.id))) {
			return { results: [] };
		}
		const hits = await searchProjectKnowledge({
			projectId: input.projectId,
			organizationId: tenancy.organizationId,
			query: input.query,
			limit: CONTENT_RESULT_LIMIT,
			sourceKinds: ["document"],
		}).catch(() => {
			// Driver failures can contain query parameters and are captured by audit.
			throw new ORPCError("INTERNAL_SERVER_ERROR", {
				message: "Search is temporarily unavailable.",
			});
		});
		// The query fetches one extra row to signal a next page; search shows one page.
		// The body is matched as stored, so a query can hit only markup such as
		// `data-type`; such a hit has no visible match and is left out.
		const query = input.query.trim().toLowerCase();
		const results = hits
			.slice(0, CONTENT_RESULT_LIMIT)
			.map((hit) => ({
				id: hit.sourceId,
				title: hit.title,
				sourceType: hit.sourceType,
				snippet: contentSearchSnippet(hit.excerpt),
			}))
			.filter(
				({ title, snippet }) =>
					title.toLowerCase().includes(query) ||
					snippet.toLowerCase().includes(query),
			);
		logger.debug("Content search completed", {
			queryLength: input.query.length,
			resultCount: results.length,
		});
		return { results };
	});
