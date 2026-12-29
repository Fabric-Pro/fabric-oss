import {
	db,
	findConfidentialTranscriptContextIds,
	getRetrievableContextById,
	getRetrievableConversationBundleById,
	withInheritedSourceGuidance,
} from "@repo/database";
import { logger } from "@repo/logs";
import { rethrowIfDispatchStopped } from "@repo/utils/dispatch-guard";
import { boundQueryForEmbedding } from "../embedding/query-bound";
import { generateSparseVector } from "../embedding/sparse";
import { extractBaseContextId } from "../utils/chunk-id";
import { searchSimilarProjectContexts } from "./store";
import type {
	ProjectContextSearchOptions,
	ProjectRetrievalResult,
} from "./types";

type ContextRow = { updatedAt?: Date; pageParent?: string } & NonNullable<
	Awaited<ReturnType<typeof getRetrievableContextById>>
>;

/** Search with shared keyword encoding and a caller-controlled dense fallback. */
export async function searchProjectContextHits(
	options: Omit<
		ProjectContextSearchOptions,
		"querySparseVector" | "queryEmbedding"
	> & {
		query: string;
		embedQuery: (query: string) => Promise<number[]>;
		/** Keep the main retrieval caller's existing encoder-error contract. */
		fallbackOnSparseFailure?: boolean;
	},
): Promise<ProjectRetrievalResult[]> {
	const {
		query,
		embedQuery,
		fallbackOnSparseFailure = true,
		...searchOptions
	} = options;
	const boundedQuery = boundQueryForEmbedding(query);
	const queryEmbedding = await embedQuery(boundedQuery);
	if (queryEmbedding.length === 0) {
		return [];
	}
	let querySparseVector: ProjectContextSearchOptions["querySparseVector"];
	try {
		querySparseVector = generateSparseVector(boundedQuery);
	} catch (error) {
		rethrowIfDispatchStopped(error);
		if (!fallbackOnSparseFailure) {
			throw error;
		}
		logger.warn("[Retrieval] Sparse encoding failed; using dense search");
	}
	return searchSimilarProjectContexts({
		...searchOptions,
		queryEmbedding,
		querySparseVector,
	});
}

/** Drop hits on a transcript of one of the project's confidential series. */
export async function withoutConfidentialTranscripts(
	hits: ProjectRetrievalResult[],
	projectId: string,
): Promise<ProjectRetrievalResult[]> {
	const contextIds = [
		...new Set(hits.map((hit) => extractBaseContextId(hit.contextId))),
	];
	const confidential = await findConfidentialTranscriptContextIds({
		projectId,
		contextIds,
	});
	return confidential.size === 0
		? hits
		: hits.filter(
				(hit) => !confidential.has(extractBaseContextId(hit.contextId)),
			);
}

/**
 * Resolve distinct hits in relevance order through context, URL-page and bundle bodies.
 * A document-folder file without guidance of its own takes its folder's description,
 * resolved once for the whole batch.
 * All lookups verify the project and tenant. The scoped batch path also
 * prefilters page ids before fetching their content.
 * Callers normalize legacy chunk ids before calling when their contract requires it.
 */
export async function hydrateProjectContextHits(options: {
	hits: ProjectRetrievalResult[];
	projectId: string;
	userId: string;
	organizationId?: string;
	lookup?: "individual" | "batch" | "project-scoped-batch";
}): Promise<
	Array<{ hit: ProjectRetrievalResult; context: ContextRow | null }>
> {
	const {
		projectId,
		userId,
		organizationId,
		lookup = "individual",
	} = options;
	const seen = new Set<string>();
	const hits = options.hits.filter((hit) => {
		if (seen.has(hit.contextId)) {
			return false;
		}
		seen.add(hit.contextId);
		return true;
	});
	const project = {
		id: projectId,
		...(organizationId
			? { organizationId }
			: { userId, organizationId: null }),
	};
	const parents = new Map<string, string>();
	const rowsById = new Map<string, ContextRow>();
	if (lookup !== "individual") {
		const rowIds = hits
			.filter((hit) => !hit.conversationBundleId)
			.map((hit) => hit.contextId);
		if (rowIds.length > 0) {
			const rows = await db.projectContext.findMany({
				where: {
					id: { in: rowIds },
					project,
					...(lookup === "project-scoped-batch"
						? { indexingExcluded: false }
						: {}),
				},
				select: {
					id: true,
					content: true,
					type: true,
					createdAt: true,
					...(lookup === "project-scoped-batch"
						? { updatedAt: true }
						: {}),
					metadata: true,
					originalFilename: true,
					sourceUrl: true,
					sourceTitle: true,
					sourcePath: true,
					sourceType: true,
					aiInstructions: true,
				},
			});
			for (const row of rows) {
				rowsById.set(row.id, row);
			}
			let missingIds = rowIds.filter((id) => !rowsById.has(id));
			if (lookup === "project-scoped-batch" && missingIds.length > 0) {
				// Check candidate pages against the activity's existing project boundary.
				const pages = await db.projectContextUrlPage.findMany({
					where: {
						id: { in: missingIds },
						parentContext: { project, indexingExcluded: false },
					},
					select: { id: true, parentContextId: true },
				});
				for (const page of pages) {
					parents.set(page.id, page.parentContextId);
				}
				missingIds = pages.map((page) => page.id);
			}
			const pages = await Promise.all(
				missingIds.map((id) =>
					getRetrievableContextById(id, {
						inheritFolderGuidance: false,
						project,
					}),
				),
			);
			pages.forEach((page, i) => {
				if (page) {
					const parent = parents.get(missingIds[i]);
					rowsById.set(
						missingIds[i],
						parent ? { ...page, pageParent: parent } : page,
					);
				}
			});
		}
	}
	const hydrated = await Promise.all(
		hits.map(async (hit) => ({
			hit,
			context: hit.conversationBundleId
				? await getRetrievableConversationBundleById({
						bundleId: hit.conversationBundleId,
						projectId,
						tenant: { userId, organizationId },
					})
				: lookup === "individual"
					? await getRetrievableContextById(hit.contextId, {
							inheritFolderGuidance: false,
							project,
						})
					: (rowsById.get(hit.contextId) ?? null),
		})),
	);
	const rows = hydrated.flatMap(({ hit, context }) =>
		context && !hit.conversationBundleId ? [context] : [],
	);
	const withGuidance = new Map(
		(await withInheritedSourceGuidance({ projectId, rows })).map(
			(row, i) => [rows[i], row],
		),
	);
	return hydrated.map(({ hit, context }) => ({
		hit,
		context: context ? (withGuidance.get(context) ?? context) : null,
	}));
}
