/**
 * Vector store operations for project contexts using Qdrant
 * Handles storing and retrieving project context embeddings
 *
 * Multi-tenancy:
 * - Personal data (organizationId = null): Shared collection with userId filtering
 * - Organization data: Dedicated collections per organization for physical isolation
 */

import { logger } from "@repo/logs";
import {
	type CollectionLayout,
	collectionExistsUncached,
	ensureCollection,
	getCollectionLayout,
	getCollectionName,
	PROJECT_CONTEXTS_BASE_COLLECTION,
} from "../collection-manager";
import { generateSparseVector } from "../embedding/sparse";
import { generatePointId } from "../utils";
import { extractChunkIndex } from "../utils/chunk-id";
import { qdrantClient } from "./client";
import type {
	ProjectContextSearchOptions,
	ProjectContextStoreOptions,
	ProjectRetrievalResult,
} from "./types";

/**
 * The point types the Phase-2 code index writes. They
 * have no `ProjectContext` row, so context retrieval can never resolve them;
 * code is searched on its own through `code-search.ts`.
 */
const CODE_INDEX_CONTEXT_TYPES = ["CODE_FILE", "CODE_FILE_SUMMARY"];

/**
 * Get the collection name for project contexts based on organization
 */
async function getProjectCollection(
	organizationId?: string | null,
): Promise<string> {
	return ensureCollection("project-contexts", organizationId);
}

/**
 * Qdrant point IDs must be either unsigned integers or UUIDs. Reject any
 * other string format (raw CUIDs, prefixed ids like "doc-…", etc.) before
 * sending to Qdrant — the entire request is rejected with 400 Bad Request
 * if any one ID in the list is malformed.
 */
const UUID_REGEX =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isValidQdrantPointId(id: string): boolean {
	if (UUID_REGEX.test(id)) {
		return true;
	}
	// Unsigned integer (no sign, no decimal)
	return /^[0-9]+$/.test(id);
}

function buildProjectPointVector(
	layout: CollectionLayout,
	embedding: number[],
	content: string,
	sparseVector?: { indices: number[]; values: number[] },
):
	| number[]
	| Record<string, number[] | { indices: number[]; values: number[] }> {
	if (!layout.supportsHybrid) {
		return embedding;
	}

	const sparse = sparseVector ?? generateSparseVector(content);
	if (layout.denseVectorName) {
		return {
			[layout.denseVectorName]: embedding,
			[layout.sparseVectorName ?? "sparse"]: sparse,
		};
	}

	return {
		"": embedding,
		[layout.sparseVectorName ?? "sparse"]: sparse,
	};
}

/**
 * Store a project context chunk with its embedding in Qdrant
 *
 * @param options - Store options
 * @returns Qdrant point ID
 */
export async function storeProjectContext(
	options: ProjectContextStoreOptions,
): Promise<string> {
	const [id] = await storeProjectContexts([options]);
	return id;
}

// Bound the number of dense and sparse vectors serialized at once. Keep the
// writes sequential so a failed upsert never leaves a sibling request running.
const POINTS_PER_WRITE = 32;

export async function storeProjectContexts(
	rows: readonly ProjectContextStoreOptions[],
): Promise<string[]> {
	if (!rows.length) {
		return [];
	}
	const { projectId, organizationId, userId } = rows[0];
	if (
		rows.some(
			(row) =>
				row.organizationId !== organizationId ||
				row.projectId !== projectId ||
				row.userId !== userId,
		)
	) {
		throw new Error("A context write must belong to one project and actor");
	}
	logger.info(
		`[ProjectContextStore] Storing context for project ${projectId}`,
	);

	try {
		// Get collection name (creates org-specific collection if needed)
		const collectionName = await getProjectCollection(organizationId);
		const layout = await getCollectionLayout(
			"project-contexts",
			organizationId,
		);

		const ids: string[] = [];
		for (let start = 0; start < rows.length; start += POINTS_PER_WRITE) {
			const points = rows
				.slice(start, start + POINTS_PER_WRITE)
				.map((row) => buildProjectPoint(layout, row));
			await qdrantClient.upsert(collectionName, { wait: true, points });
			ids.push(...points.map((point) => point.id));
		}
		return ids;
	} catch (error) {
		logger.error(`[ProjectContextStore] Failed to store context: ${error}`);
		throw new Error(
			`Failed to store project context: ${error instanceof Error ? error.message : "Unknown error"}`,
		);
	}
}

function buildProjectPoint(
	layout: CollectionLayout,
	options: ProjectContextStoreOptions,
) {
	const {
		contextId,
		projectId,
		userId,
		organizationId,
		content,
		embedding,
		metadata,
	} = options;

	// Generate deterministic point ID from contextId
	const pointId = generatePointId(contextId);

	const payload = {
		contextId,
		projectId,
		userId,
		organizationId: organizationId || null,
		type: metadata?.type || "unknown",
		filename: metadata?.filename,
		originalContextId: metadata?.originalContextId,
		provider: metadata?.provider || null,
		sourceUrl: metadata?.sourceUrl || null,
		sourceTitle: metadata?.sourceTitle || null,
		documentId: metadata?.documentId || null,
		documentType: metadata?.documentType || null,
		// OpenAPI spec chunks (Fizzy #2236). Present only on API_SPEC
		// contexts; every other point carries nulls here, so existing
		// points and existing filters are unaffected. These make an
		// endpoint chunk identifiable without re-reading its text --
		// which is what lets a multi-spec project tell "the legacy
		// system exposes X" apart from "the new API needs Y".
		specTitle: metadata?.specTitle || null,
		specVersion: metadata?.specVersion || null,
		specChunkKind: metadata?.specChunkKind || null,
		httpMethod: metadata?.httpMethod || null,
		path: metadata?.path || null,
		operationId: metadata?.operationId || null,
		operationTags: metadata?.operationTags || null,
		// Captured conversation bundles (Fizzy #2228). A monitored channel's
		// messages live in `ProjectContextConversationBundle`, not in the
		// channel's `ProjectContext` pointer row, so a hit on one of these
		// points has to be refetched from a different table — and the point
		// is the only thing that knows which. Null on every other point, so
		// existing points and existing filters are unaffected.
		//
		// Deliberately NOT declared as a payload index: it is read off the
		// search result and never filtered on. Only indexed keys may appear
		// in a delete-by-filter (Qdrant answers 400 otherwise), and the
		// channel-unlink delete reaches these same points through the
		// already-indexed `contextId` / `originalContextId` instead.
		conversationBundleId: metadata?.conversationBundleId || null,
		// Indexed grouping key for retrieval by the channel or crawl parent.
		parentContextId: metadata?.parentContextId || null,
		// Store the chunk text in the payload so retrieval can return the
		// actual matched passage (via searchSimilarProjectContexts) instead
		// of re-fetching the entire parent document from Postgres. Adds ~1
		// KB per chunk; Qdrant storage is dominated by vectors, not payload.
		content,
		// Version of the source ProjectDocument at the time of embedding.
		// Used by the zombie-sweep workflow to find and delete chunks
		// that were upserted by a superseded embed run (their version
		// will be < the document's current version). See
		// projectDocumentEmbeddingSweepWorkflow.
		documentVersion:
			typeof metadata?.documentVersion === "number"
				? metadata.documentVersion
				: null,
		// Content-type chunking (spec 2026-10-28): the profile that cut
		// this chunk, why, and where it sits. Only on points written with
		// content-type chunking on, so every other point keeps exactly
		// the payload it had.
		...(typeof metadata?.profile === "string"
			? {
					profile: metadata.profile,
					profileReason: metadata.profileReason ?? null,
					section: metadata.section ?? null,
					itemKey: metadata.itemKey ?? null,
					date: metadata.date ?? null,
					chunkingVersion:
						typeof metadata.chunkingVersion === "number"
							? metadata.chunkingVersion
							: null,
				}
			: {}),
		createdAt: new Date().toISOString(),
	};

	return {
		id: pointId,
		vector: buildProjectPointVector(
			layout,
			embedding,
			content,
			options.sparseVector,
		),
		payload,
	};
}

/**
 * Search for similar contexts using vector similarity
 * Searches Qdrant with project-level filtering
 *
 * Security Model:
 * - Physical isolation: Organization data is in separate collections
 * - Access is verified at the API layer via hasProjectAccess() BEFORE calling this function
 * - Qdrant filtering uses projectId as the primary isolation key within the collection
 * - For organization projects: any org member with project access can retrieve
 * - For personal projects: only the owner can retrieve (enforced at API layer)
 * - userId is stored for tracking who added content, not for filtering
 *
 * @param options - Search options
 * @returns Array of retrieval results
 */
export async function searchSimilarProjectContexts(
	options: ProjectContextSearchOptions,
): Promise<ProjectRetrievalResult[]> {
	const {
		projectId,
		userId: _userId, // Kept for logging/tracking but not used in filter
		organizationId,
		queryEmbedding,
		topK = 5,
		minSimilarity = 0.5,
		contextIds,
		excludeDocumentChunks = false,
	} = options;

	if (contextIds?.length === 0) {
		return [];
	}

	logger.info(
		`[ProjectContextStore] Searching for similar contexts in project ${projectId} (topK=${topK}, minSimilarity=${minSimilarity})`,
	);

	try {
		// Get collection name (org data is in separate collection = physical isolation)
		const collectionName = await getProjectCollection(organizationId);
		const layout = await getCollectionLayout(
			"project-contexts",
			organizationId,
		);

		// Build filter with defense-in-depth tenant isolation
		// Physical isolation (separate collections) provides primary protection
		// projectId provides secondary isolation within the collection
		// Access control is enforced at the API layer via hasProjectAccess()
		const filter: any = {
			must: [
				{
					key: "projectId",
					match: { value: projectId },
				},
			],
		};

		// For org projects, scope to org (additional safety layer)
		// For personal projects, add explicit is_null check to prevent cross-context leakage
		if (organizationId) {
			filter.must.push({
				key: "organizationId",
				match: { value: organizationId },
			});
		} else {
			// Personal context: ensure organizationId is null
			filter.must.push({
				is_null: { key: "organizationId" },
			});
		}

		// A project source can own inline points, split chunks, crawled
		// pages or channel bundles. Keep this OR inside the tenant filter.
		if (contextIds) {
			filter.must.push({
				should: [
					"contextId",
					"originalContextId",
					"parentContextId",
				].map((key) => ({ key, match: { any: contextIds } })),
			});
		}

		// Source-only retrieval: keep only points that did NOT come from a
		// ProjectDocument. Document chunks always carry a string `documentId`
		// (project-documents/embed.ts). Source points carry null
		// (`storeProjectContext` writes `documentId || null`) or no key at all:
		// `storeContextsInQdrant` (temporal project-context-embedding.ts) and
		// wizard points (wizard-contexts/store.ts) never set it. `is_empty`
		// matches missing, null and `[]`; `is_null` would match only an
		// explicit null and silently drop those sources.
		//
		// Filtering on the `DOCUMENT_*` payload `type` prefix would be wrong: it
		// cannot tell an AI-generated document from a user-uploaded one (both are
		// ProjectDocument rows), so it would discard imported source documents.
		if (excludeDocumentChunks) {
			filter.must.push({
				is_empty: { key: "documentId" },
			});
		}

		// Code-index points never hydrate into a context (no row to read), yet
		// on an indexed repository they are nearly every point in the project
		// and would fill all `topK` slots, leaving the caller with nothing.
		filter.must_not = [
			{
				key: "contextType",
				match: { any: CODE_INDEX_CONTEXT_TYPES },
			},
		];

		// Hybrid search: use prefetch + RRF if sparse vector available
		let searchResult: Array<{
			id: string | number;
			score: number;
			payload?: Record<string, unknown> | null;
		}>;

		if (options.querySparseVector && layout.supportsHybrid) {
			try {
				// Query API takes a bare VectorInput in prefetch.query; named-vector selection is via `using`.
				const densePrefetch = layout.denseVectorName
					? {
							query: queryEmbedding,
							using: layout.denseVectorName,
						}
					: {
							query: queryEmbedding,
						};

				const hybridResults = await qdrantClient.query(collectionName, {
					prefetch: [
						{
							...densePrefetch,
							score_threshold: minSimilarity,
							limit: topK * 2,
							filter,
						},
						{
							query: options.querySparseVector,
							using: layout.sparseVectorName ?? "sparse",
							limit: topK * 2,
							filter,
						},
					],
					query: { fusion: "rrf" },
					limit: topK,
					with_payload: true,
				});
				searchResult = hybridResults.points;
			} catch (hybridError) {
				console.warn(
					`[ProjectContextStore] Hybrid search failed, falling back to dense-only: ${hybridError}`,
				);
				const vector = layout.denseVectorName
					? { name: layout.denseVectorName, vector: queryEmbedding }
					: queryEmbedding;
				searchResult = await qdrantClient.search(collectionName, {
					vector,
					limit: topK,
					score_threshold: minSimilarity,
					filter,
				});
			}
		} else {
			// Dense-only search (try named vector, fall back to unnamed)
			try {
				const vector = layout.denseVectorName
					? { name: layout.denseVectorName, vector: queryEmbedding }
					: queryEmbedding;
				searchResult = await qdrantClient.search(collectionName, {
					vector,
					limit: topK,
					score_threshold: minSimilarity,
					filter,
				});
			} catch {
				searchResult = await qdrantClient.search(collectionName, {
					vector: queryEmbedding,
					limit: topK,
					score_threshold: minSimilarity,
					filter,
				});
			}
		}

		if (searchResult.length === 0) {
			logger.info("[ProjectContextStore] No similar contexts found");
			return [];
		}

		// Map results to retrieval format
		// Use originalContextId (base context ID) for DB lookup when available,
		// since chunked contexts have IDs like "contextId-chunk-0" which won't
		// match the ProjectContext table's primary key
		const results: ProjectRetrievalResult[] = searchResult.map(
			(result) => ({
				contextId:
					(result.payload?.originalContextId as string) ||
					(result.payload?.contextId as string),
				chunkIndex:
					result.payload?.originalContextId !==
					result.payload?.contextId
						? extractChunkIndex(
								(result.payload?.contextId as string) ?? "",
							)
						: undefined,
				projectId: result.payload?.projectId as string,
				score: result.score,
				type: result.payload?.type as string,
				filename: result.payload?.filename as string | undefined,
				content: result.payload?.content as string | undefined,
				// Present only on captured-conversation points; tells the
				// refetch to look in the bundle table rather than in
				// `ProjectContext`.
				conversationBundleId:
					(result.payload?.conversationBundleId as
						| string
						| null
						| undefined) ?? undefined,
			}),
		);

		logger.info(
			`[ProjectContextStore] Found ${results.length} similar contexts`,
		);

		return results;
	} catch (error) {
		logger.error(
			`[ProjectContextStore] Failed to search contexts: ${error}`,
		);
		throw new Error(
			`Failed to search project contexts: ${error instanceof Error ? error.message : "Unknown error"}`,
		);
	}
}

/**
 * Delete a project context from Qdrant
 *
 * Uses filter-based deletion to handle any number of chunks:
 * - Deletes by originalContextId payload field (catches all chunks)
 * - Also deletes by contextId for single-chunk contexts
 * - Falls back to point ID deletion for legacy formats
 *
 * By default a failed filter delete is tolerated (older points may lack the
 * filtered payload fields) and only the point-id deletion runs. Pass
 * `{ strict: true }` when the delete must be complete before anything else
 * happens — a re-embed (Fizzy #2616), where the filter delete is the only
 * thing that removes `<contextId>-chunk-N` points and a swallowed failure
 * would leave the previous version's tail answering searches. Strict, the
 * filter failure rejects and the point-id fallback is not attempted.
 *
 * @param contextId - Context ID (used for filter-based deletion)
 * @param organizationId - Organization ID for routing to correct collection
 * @param qdrantId - Optional: The stored Qdrant point ID (for legacy support)
 * @param options.strict - Reject when the filter delete fails
 */
export async function deleteProjectContext(
	contextId: string,
	organizationId?: string | null,
	qdrantId?: string,
	options: { strict?: boolean } = {},
): Promise<void> {
	logger.info(`[ProjectContextStore] Deleting context: ${contextId}`);

	try {
		// Get collection name (org data is in separate collection)
		const collectionName = await getProjectCollection(organizationId);

		// Step 1: Delete by filter using originalContextId (handles all chunks regardless of count)
		// Chunks are stored with originalContextId in payload pointing to the base contextId
		try {
			await qdrantClient.delete(collectionName, {
				wait: true,
				filter: {
					should: [
						{
							key: "originalContextId",
							match: { value: contextId },
						},
						{
							key: "contextId",
							match: { value: contextId },
						},
					],
				},
			});
			logger.info(
				`[ProjectContextStore] Filter-based deletion completed for context: ${contextId}`,
			);
		} catch (filterError) {
			if (options.strict) {
				throw filterError;
			}
			// Filter deletion may fail if fields don't exist in older data
			// Continue to point-based deletion as fallback
			logger.warn(
				`[ProjectContextStore] Filter deletion failed, falling back to point IDs: ${filterError}`,
			);
		}

		// Step 2: Also try point ID deletion for legacy formats (UUID hash)
		// This handles points that may not have originalContextId field.
		//
		// Qdrant only accepts point IDs that are unsigned integers or UUIDs —
		// any other string (e.g. a raw CUID like "doc-cmmnnugls…") causes the
		// entire delete request to fail with 400 Bad Request. Only push IDs
		// that match those formats.
		const pointIds: string[] = [];

		// If a stored qdrantId was provided and looks valid, use it.
		if (qdrantId && isValidQdrantPointId(qdrantId)) {
			pointIds.push(qdrantId);
		}

		// Always include the deterministic UUID hash derived from the contextId.
		const generatedId = generatePointId(contextId);
		if (!pointIds.includes(generatedId)) {
			pointIds.push(generatedId);
		}

		// Delete legacy format points (Qdrant ignores non-existent IDs)
		if (pointIds.length > 0) {
			await qdrantClient.delete(collectionName, {
				wait: true,
				points: pointIds,
			});
		}

		logger.info(
			`[ProjectContextStore] Context deleted successfully: ${contextId}`,
		);
	} catch (error) {
		logger.error(
			`[ProjectContextStore] Failed to delete context: ${error}`,
		);
		throw new Error(
			`Failed to delete project context: ${error instanceof Error ? error.message : "Unknown error"}`,
		);
	}
}

/**
 * List the ids of every point a context currently holds — the same set
 * `deleteProjectContext` would remove: points matched by `originalContextId`
 * or `contextId`, plus the deterministic base-id point legacy writes used.
 *
 * Throws on any vector-store failure: a caller that snapshots ids to replace
 * them must not proceed on a partial or missing snapshot.
 */
export async function listProjectContextPointIds(
	contextId: string,
	organizationId?: string | null,
): Promise<string[]> {
	const collectionName = await getProjectCollection(organizationId);
	const ids = new Set<string>([generatePointId(contextId)]);

	let offset: string | number | undefined;
	do {
		const page = await qdrantClient.scroll(collectionName, {
			filter: {
				should: [
					{ key: "originalContextId", match: { value: contextId } },
					{ key: "contextId", match: { value: contextId } },
				],
			},
			limit: 256,
			with_payload: false,
			with_vector: false,
			...(offset !== undefined ? { offset } : {}),
		});
		for (const point of page.points) {
			ids.add(String(point.id));
		}
		const next = page.next_page_offset;
		offset =
			typeof next === "string" || typeof next === "number"
				? next
				: undefined;
	} while (offset !== undefined);

	return [...ids];
}

/**
 * Delete specific project-context points by id. Qdrant ignores ids that do
 * not exist; failures propagate.
 */
export async function deleteProjectContextPoints(
	pointIds: string[],
	organizationId?: string | null,
): Promise<void> {
	const ids = pointIds.filter(isValidQdrantPointId);
	if (ids.length === 0) {
		return;
	}
	const collectionName = await getProjectCollection(organizationId);
	await qdrantClient.delete(collectionName, { wait: true, points: ids });
}

/**
 * Delete stale project-document chunks in Qdrant whose `documentVersion`
 * payload has fallen behind the source `ProjectDocument.version`.
 *
 * Called by the zombie-sweep workflow to reap stragglers that were
 * upserted by a superseded embed run (e.g. an activity that was still
 * in flight when the workflow got TERMINATE_EXISTING-d on a rapid save).
 * Those stragglers share the same `originalContextId` as the current
 * chunks but hold a lower `documentVersion`; this helper builds a
 * filter-based delete that matches exactly that set.
 *
 * Returns the number of operation requests issued (for observability).
 */
export async function deleteStaleDocumentEmbeddingChunks(params: {
	documentId: string;
	currentVersion: number;
	organizationId?: string | null;
}): Promise<void> {
	const { documentId, currentVersion, organizationId } = params;
	const originalContextId = `doc-${documentId}`;

	logger.info(
		`[ProjectContextStore] Sweeping stale document chunks for ${documentId} (currentVersion=${currentVersion})`,
	);

	try {
		const collectionName = await getProjectCollection(organizationId);
		await qdrantClient.delete(collectionName, {
			wait: true,
			filter: {
				must: [
					{
						key: "originalContextId",
						match: { value: originalContextId },
					},
					{
						key: "documentVersion",
						range: { lt: currentVersion },
					},
				],
			},
		});
		logger.info(
			`[ProjectContextStore] Stale chunk sweep completed for ${documentId}`,
		);
	} catch (error) {
		// Best-effort cleanup. A failure here leaves zombie points in
		// Qdrant until the next sweep cycle, but doesn't break anything
		// else — the version-guarded DB mark still points at the correct
		// content, and retrieval-time scoring is unaffected for the new
		// version's chunks.
		logger.warn(
			`[ProjectContextStore] Failed to sweep stale document chunks for ${documentId}: ${error}`,
		);
	}
}

/**
 * Qdrant filter term that scopes a code-index delete to one repository:
 * - `undefined` -> no scoping (all of the project's repos)
 * - `null`      -> the legacy/default-repo vectors (field null or absent)
 * - a string    -> that specific repository integration's vectors
 */
function repoScopeTerms(
	repositoryIntegrationId: string | null | undefined,
): Array<Record<string, unknown>> {
	if (repositoryIntegrationId === undefined) {
		return [];
	}
	if (repositoryIntegrationId === null) {
		return [{ is_empty: { key: "repositoryIntegrationId" } }];
	}
	return [
		{
			key: "repositoryIntegrationId",
			match: { value: repositoryIntegrationId },
		},
	];
}

/**
 * Delete all code index vectors (CODE_FILE + CODE_FILE_SUMMARY) for a project.
 * Used during repo unlink cleanup to remove Phase 2 AST-aware code chunks. Pass
 * a repositoryIntegrationId to scope the delete to a single repo (per-repo
 * persistence); omit it to purge every repo (project delete).
 *
 * @param projectId - Project ID
 * @param organizationId - Organization ID (routes to correct collection)
 * @param repositoryIntegrationId - Optional: scope to one repo
 */
export async function deleteProjectCodeIndexVectors(
	projectId: string,
	organizationId?: string | null,
	repositoryIntegrationId?: string | null,
): Promise<void> {
	logger.info(
		`[ProjectContextStore] Deleting code index vectors for project: ${projectId}`,
	);

	try {
		const collectionName = await getProjectCollection(organizationId);

		await qdrantClient.delete(collectionName, {
			wait: true,
			filter: {
				must: [
					{ key: "projectId", match: { value: projectId } },
					{
						key: "contextType",
						match: { any: CODE_INDEX_CONTEXT_TYPES },
					},
					...repoScopeTerms(repositoryIntegrationId),
				],
			},
		});

		logger.info(
			`[ProjectContextStore] Code index vectors deleted for project: ${projectId}`,
		);
	} catch (error) {
		logger.warn(
			`[ProjectContextStore] Failed to delete code index vectors: ${error}`,
		);
		// Don't throw — this is best-effort cleanup
	}
}

/**
 * Delete code index vectors (CODE_FILE + CODE_FILE_SUMMARY) for specific files
 * within a project. Used by incremental indexing to drop stale chunks for
 * changed/removed files before the changed ones are re-embedded — so a modified
 * file that shrank, or a deleted file, does not leave orphaned chunks behind.
 *
 * @param projectId - Project ID
 * @param organizationId - Organization ID (routes to correct collection)
 * @param filePaths - Repository-relative paths to purge
 * @param repositoryIntegrationId - Optional: scope to one repo (null = default repo)
 */
export async function deleteProjectCodeIndexVectorsForPaths(
	projectId: string,
	organizationId: string | null | undefined,
	filePaths: string[],
	repositoryIntegrationId?: string | null,
): Promise<void> {
	if (filePaths.length === 0) {
		return;
	}
	logger.info(
		`[ProjectContextStore] Deleting code index vectors for ${filePaths.length} changed file(s) in project: ${projectId}`,
	);

	try {
		const collectionName = await getProjectCollection(organizationId);

		await qdrantClient.delete(collectionName, {
			wait: true,
			filter: {
				must: [
					{ key: "projectId", match: { value: projectId } },
					{
						key: "contextType",
						match: { any: CODE_INDEX_CONTEXT_TYPES },
					},
					{ key: "filePath", match: { any: filePaths } },
					...repoScopeTerms(repositoryIntegrationId),
				],
			},
		});
	} catch (error) {
		logger.warn(
			`[ProjectContextStore] Failed to delete code index vectors for paths: ${error}`,
		);
		// Surface the failure (unlike the whole-project cleanup above): this
		// path-scoped purge is the ONLY routine orphan cleanup for incremental
		// indexing — a full reindex only upserts, it never deletes — so the
		// caller should retry rather than silently leave stale chunks.
		throw error;
	}
}

/**
 * Delete all contexts for a project
 *
 * Security Model:
 * - Physical isolation: Organization data is in separate collections
 * - Access is verified at the API layer via hasProjectAccess() BEFORE calling this function
 * - Deletion uses projectId as the primary isolation key within the collection
 *
 * @param projectId - Project ID
 * @param organizationId - Organization ID (routes to correct collection + additional scoping)
 */
/**
 * Delete every Qdrant point that belongs to a URL Context Source's
 * per-page chunks.
 *
 * URL Context Sources (LINK + PATH_PREFIX) store one Qdrant point per
 * scraped page; each chunk's payload carries `parentContextId` pointing
 * at the parent `ProjectContext`. The standard `deleteProjectContext`
 * helper filters by `originalContextId` / `contextId` — for top-level
 * contexts that matches the parent contextId and cleans all chunks. For
 * URL sources the per-page chunks store the per-page id in those fields,
 * so the parent-contextId filter MISSES them and the points become
 * orphans after the Postgres cascade-delete fires.
 *
 * This helper closes that gap: a single filter-delete keyed on the
 * `parentContextId` payload field cleans every per-page chunk for the
 * given LINK context in one round-trip.
 *
 * Safe to call for non-LINK contexts — the filter just matches zero
 * points and the call is a no-op.
 */
export async function deleteUrlSourceChunks(
	parentContextId: string,
	organizationId?: string | null,
): Promise<void> {
	logger.info(
		`[ProjectContextStore] Deleting URL-source per-page chunks for parent: ${parentContextId}`,
	);

	try {
		const collectionName = await getProjectCollection(organizationId);

		// Defense-in-depth tenant scope identical to deleteAllProjectContexts.
		// Physical isolation (separate collection per org) is the primary
		// barrier; this filter is the secondary one.
		const filter: {
			must: Array<Record<string, unknown>>;
		} = {
			must: [
				{
					key: "parentContextId",
					match: { value: parentContextId },
				},
			],
		};

		if (organizationId) {
			filter.must.push({
				key: "organizationId",
				match: { value: organizationId },
			});
		} else {
			filter.must.push({
				is_null: { key: "organizationId" },
			});
		}

		await qdrantClient.delete(collectionName, { wait: true, filter });

		logger.info(
			`[ProjectContextStore] URL-source per-page chunks deleted for parent: ${parentContextId}`,
		);
	} catch (error) {
		// Mirror the rest of the deletion code: log + swallow. The parent
		// deletion path treats Qdrant cleanup as best-effort because the
		// DB rows have already been cascaded; orphan vectors are filtered
		// out at retrieval time (per `getRetrievableContextById` returning
		// null for missing rows), so a transient failure here doesn't
		// pollute AI output.
		logger.error(
			`[ProjectContextStore] Failed to delete URL-source chunks for ${parentContextId}: ${error instanceof Error ? error.message : String(error)}`,
		);
		throw error;
	}
}

export async function deleteAllProjectContexts(
	projectId: string,
	organizationId?: string,
): Promise<void> {
	logger.info(
		`[ProjectContextStore] Deleting all contexts for project: ${projectId}`,
	);

	try {
		// Get collection name (org data is in separate collection = physical isolation)
		const collectionName = await getProjectCollection(organizationId);

		// Build filter with defense-in-depth tenant isolation
		// Access control is enforced at the API layer
		const filter: any = {
			must: [
				{
					key: "projectId",
					match: { value: projectId },
				},
			],
		};

		// For org projects, scope to org (additional safety layer)
		// For personal projects, add explicit is_null check
		if (organizationId) {
			filter.must.push({
				key: "organizationId",
				match: { value: organizationId },
			});
		} else {
			// Personal context: ensure organizationId is null
			filter.must.push({
				is_null: { key: "organizationId" },
			});
		}

		// Delete from Qdrant (organization data is in separate collection)
		await qdrantClient.delete(collectionName, {
			wait: true,
			filter,
		});

		logger.info(
			`[ProjectContextStore] All contexts deleted for project: ${projectId}`,
		);
	} catch (error) {
		logger.error(
			`[ProjectContextStore] Failed to delete project contexts: ${error}`,
		);
		throw new Error(
			`Failed to delete project contexts: ${error instanceof Error ? error.message : "Unknown error"}`,
		);
	}
}

/**
 * Point types a `ProjectContext` row's own embed writes. Everything else in
 * the collection — code-index chunks, context summaries, crawled URL pages,
 * wizard contexts, document chunks, conversation bundles — has an owner in
 * another table or none at all, and is never a candidate.
 */
const PROJECT_CONTEXT_POINT_TYPES: ReadonlySet<string> = new Set([
	"FILE",
	"LINK",
	"TEXT",
	"DOCUMENT",
	"TECH_STACK",
	"FEATURES",
	"GOALS",
	"DESCRIPTION",
	"IMAGE",
	"SPREADSHEET",
	"MEETING_TRANSCRIPT",
	"SLACK_HUDDLE_NOTES",
	"ARCHITECTURE_DECISION",
	"TEST_CASE",
	"API_SPEC",
]);

function isProjectContextRowPoint(payload: Record<string, unknown>): boolean {
	return (
		typeof payload.type === "string" &&
		PROJECT_CONTEXT_POINT_TYPES.has(payload.type) &&
		!payload.documentId &&
		!payload.conversationBundleId &&
		!payload.parentContextId &&
		!payload.isWizardContext
	);
}

/**
 * Deletes the points of `ProjectContext` rows that no longer exist, so a
 * deleted context stops turning up in search. Only points a context row's own
 * embed writes are candidates (see `PROJECT_CONTEXT_POINT_TYPES`), and only
 * when their owner is not among `liveIds` — which the caller fills with every
 * id a point of this project may be written under: contexts, URL pages,
 * summaries and conversation bundles. An empty `liveIds` deletes nothing: a
 * project with points has rows, so an empty read is a fault, not a fact.
 * Returns how many points went.
 */
export async function deleteOrphanProjectContextPoints(params: {
	projectId: string;
	organizationId?: string | null;
	liveIds: ReadonlySet<string>;
}): Promise<number> {
	const { projectId, organizationId, liveIds } = params;
	if (liveIds.size === 0) {
		return 0;
	}
	// Created lazily on first write: no collection, nothing to clean.
	const collectionName = getCollectionName(
		PROJECT_CONTEXTS_BASE_COLLECTION,
		organizationId,
	);
	if (!(await collectionExistsUncached(collectionName))) {
		return 0;
	}
	const orphans: string[] = [];
	let offset: string | number | undefined;
	do {
		const page = await qdrantClient.scroll(collectionName, {
			filter: {
				must: [
					{ key: "projectId", match: { value: projectId } },
					...(organizationId
						? [
								{
									key: "organizationId",
									match: { value: organizationId },
								},
							]
						: []),
				],
			},
			limit: 256,
			with_payload: [
				"type",
				"contextId",
				"originalContextId",
				"documentId",
				"conversationBundleId",
				"parentContextId",
				"isWizardContext",
			],
			with_vector: false,
			...(offset !== undefined ? { offset } : {}),
		});
		for (const point of page.points) {
			const payload = (point.payload ?? {}) as Record<string, unknown>;
			if (!isProjectContextRowPoint(payload)) {
				continue;
			}
			const owner = payload.originalContextId ?? payload.contextId;
			if (typeof owner === "string" && !liveIds.has(owner)) {
				orphans.push(String(point.id));
			}
		}
		const next = page.next_page_offset;
		offset =
			typeof next === "string" || typeof next === "number"
				? next
				: undefined;
	} while (offset !== undefined);

	await deleteProjectContextPoints(orphans, organizationId);
	return orphans.length;
}

/** One stored chunk of a project source, as the quality panel reads it. */
export interface StoredProjectChunk {
	/** The source: a context id, or `doc-<documentId>` for a document. */
	sourceId: string;
	chunkIndex: number;
	type: string | null;
	profile: string | null;
	/** Heading path a profile put in front of the chunk, when it did. */
	section: string | null;
	content: string;
}

/**
 * Read back the chunks a project has in the index, payload only, for the
 * chunking quality panel (spec 2026-10-28 §8b). Bounded by `maxPoints`; the
 * caller says whether the read was cut short.
 */
export async function scrollProjectChunks(params: {
	projectId: string;
	organizationId?: string | null;
	maxPoints: number;
}): Promise<{ chunks: StoredProjectChunk[]; truncated: boolean }> {
	const { projectId, organizationId, maxPoints } = params;
	const collectionName = await getProjectCollection(organizationId);
	const chunks: StoredProjectChunk[] = [];
	let offset: string | number | undefined;
	do {
		const page = await qdrantClient.scroll(collectionName, {
			filter: {
				must: [{ key: "projectId", match: { value: projectId } }],
			},
			limit: 256,
			with_payload: [
				"contextId",
				"originalContextId",
				"chunkIndex",
				"type",
				"profile",
				"section",
				"content",
			],
			with_vector: false,
			...(offset !== undefined ? { offset } : {}),
		});
		for (const point of page.points) {
			const payload = (point.payload ?? {}) as Record<string, unknown>;
			const sourceId =
				(payload.originalContextId as string | undefined) ??
				(payload.contextId as string | undefined);
			if (!sourceId) {
				continue;
			}
			chunks.push({
				sourceId,
				chunkIndex:
					typeof payload.chunkIndex === "number"
						? payload.chunkIndex
						: (extractChunkIndex(
								(payload.contextId as string) ?? "",
							) ?? 0),
				type: (payload.type as string | undefined) ?? null,
				profile: (payload.profile as string | undefined) ?? null,
				section:
					typeof payload.section === "string"
						? payload.section
						: null,
				content:
					typeof payload.content === "string" ? payload.content : "",
			});
		}
		offset = (page.next_page_offset ?? undefined) as
			| string
			| number
			| undefined;
	} while (offset !== undefined && chunks.length < maxPoints);
	return { chunks, truncated: offset !== undefined };
}
