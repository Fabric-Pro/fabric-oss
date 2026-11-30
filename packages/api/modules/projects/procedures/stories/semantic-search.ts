import { ORPCError } from "@orpc/client";
import {
	getProjectTenantId,
	hasProjectAccess,
	listSearchableStories,
} from "@repo/database";
import { z } from "zod";
import { RATE_LIMIT_PRESETS } from "../../../../lib/rate-limit";
import {
	enforceAiRateLimit,
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import {
	rankStoriesBySimilarity,
	SIMILARITY_QUERY_MAX_CHARS,
} from "../../lib/rank-stories-by-similarity";

/**
 * Roadmap AI search (Fizzy #1937): rank the project's work items against a
 * natural-language query by EMBEDDING similarity rather than keyword presence.
 *
 * Tenant auth (STORY_READ + project access) — searching is a read. The ranking
 * itself, with its embedding cache and inline back-fill cap, lives in
 * `rankStoriesBySimilarity`, which the search thread shares.
 */
export const semanticSearchProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.STORY_READ))
	// A search spends provider money (query embedding, plus up to
	// MAX_INLINE_EMBEDS back-fill texts on a cold backlog), and read-only
	// members can reach it — cap request rate per user like the other AI-cost
	// endpoints do.
	.use(async ({ context, next, path }) => {
		// A typing session legitimately produces one request per debounced
		// pause (each distinct query is its own cache key), so this surface
		// gets the wider aiSearch budget — a warm-path call embeds only the
		// query, far cheaper than the LLM calls the 20/min `ai` preset sizes.
		await enforceAiRateLimit(
			context.user.id,
			path,
			RATE_LIMIT_PRESETS.aiSearch,
		);
		return await next();
	})
	.route({
		method: "POST",
		path: "/projects/{projectId}/stories/semantic-search",
		tags: ["Projects", "Stories"],
		summary: "Semantic search over roadmap work items",
		description:
			"Rank the project's non-declined work items (including hidden/closed) against a natural-language query using embedding similarity. Reuses the shared story embedding cache; stale entries are re-embedded inline within a per-request cap.",
	})
	.input(
		z.object({
			projectId: z.string(),
			// `.trim()` runs BEFORE `min(1)`, so a whitespace-only query never
			// reaches the embedder.
			query: z.string().trim().min(1).max(SIMILARITY_QUERY_MAX_CHARS),
		}),
	)
	.handler(async ({ input, context }) => {
		const user = context.user;
		// The tenant is derived from the ACCESS-CHECKED project row, never from
		// `input.organizationId`: that field arrives caller-controlled, and
		// model/credit resolution looks its tenant up by bare organization id —
		// trusting the input would let a caller spend another org's provider
		// key or quota. hasProjectAccess's third parameter is dead by design
		// (access is decided by ownership/membership rows alone), so passing
		// the input there guards nothing.
		const projectTenant = await getProjectTenantId(input.projectId);
		const canAccess =
			projectTenant !== null &&
			(await hasProjectAccess(input.projectId, user.id));
		if (!canAccess) {
			throw new ORPCError("FORBIDDEN", {
				message: "You don't have access to this project",
			});
		}
		const organizationId = projectTenant?.organizationId ?? undefined;

		const stories = await listSearchableStories(input.projectId);
		return await rankStoriesBySimilarity({
			projectId: input.projectId,
			query: input.query,
			userId: user.id,
			organizationId,
			stories,
		});
	});
