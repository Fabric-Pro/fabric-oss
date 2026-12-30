/**
 * Qdrant Collection Manager
 *
 * Implements collection-per-organization multi-tenancy for complete
 * physical isolation between organization data.
 *
 * Architecture:
 * - Personal data (organizationId = null): Shared collections with userId filtering
 * - Organization data: Dedicated collections named {base}-org-{orgId}
 */

import { logger } from "@repo/logs";
import { runOutsideDispatchGuard } from "@repo/utils/dispatch-guard";
import {
	DISTANCE_METRIC,
	qdrantClient,
	VECTOR_SIZE,
} from "../vector-store/client";
import type {
	BaseCollectionName,
	CollectionCacheEntry,
	CollectionConfig,
	CollectionLayout,
	DistanceMetric,
} from "./types";

// Re-export types
export * from "./types";

// Cache TTL for collection existence checks (5 minutes)
const CACHE_TTL_MS = 5 * 60 * 1000;

// In-memory cache for collection existence
const collectionExistsCache = new Map<string, CollectionCacheEntry>();

// Track collections being created to prevent race conditions
const collectionsBeingCreated = new Map<string, Promise<void>>();
const SPARSE_ENABLE_RETRY_INTERVAL_MS = 5 * 60 * 1000;
const collectionLayoutCache = new Map<string, CollectionLayout>();
type CollectionInfo = Awaited<ReturnType<typeof qdrantClient.getCollection>>;
const sparseEnableFailures = new Map<string, number>();
const sparseEnableAttempts = new Map<
	string,
	Promise<CollectionInfo | undefined>
>();
const compatibilityChecks = new Map<string, Promise<CollectionLayout>>();
// Independent of the layout cache: index retries must not repeat this warning.
const sparseEnableWarnings = new Set<string>();
const sparseEnableSuccesses = new Set<string>();

// Default distance metric cast to proper type
const DEFAULT_DISTANCE_METRIC: DistanceMetric =
	DISTANCE_METRIC as DistanceMetric;

/**
 * Collection configurations for each base collection type
 */
export const COLLECTION_CONFIGS: Record<
	BaseCollectionName,
	Omit<CollectionConfig, "baseCollection">
> = {
	"chat-documents": {
		vectorSize: VECTOR_SIZE,
		distanceMetric: DEFAULT_DISTANCE_METRIC,
		enableHybrid: true,
		payloadIndexes: [
			{ fieldName: "chatId", fieldSchema: "keyword" },
			{ fieldName: "userId", fieldSchema: "keyword" },
			{ fieldName: "organizationId", fieldSchema: "keyword" },
			{ fieldName: "documentId", fieldSchema: "keyword" },
		],
		optimizersConfig: { indexingThreshold: 10000 },
	},
	"workspace-documents": {
		vectorSize: VECTOR_SIZE,
		distanceMetric: DEFAULT_DISTANCE_METRIC,
		enableHybrid: true,
		payloadIndexes: [
			{ fieldName: "workspaceId", fieldSchema: "keyword" },
			{ fieldName: "documentId", fieldSchema: "keyword" },
			{ fieldName: "userId", fieldSchema: "keyword" },
			{ fieldName: "organizationId", fieldSchema: "keyword" },
			{ fieldName: "chunkId", fieldSchema: "keyword" },
		],
		optimizersConfig: { indexingThreshold: 10000 },
	},
	"project-contexts": {
		addSparseInPlace: true,
		vectorSize: VECTOR_SIZE,
		distanceMetric: DEFAULT_DISTANCE_METRIC,
		enableHybrid: true,
		payloadIndexes: [
			{ fieldName: "projectId", fieldSchema: "keyword" },
			{ fieldName: "userId", fieldSchema: "keyword" },
			{ fieldName: "organizationId", fieldSchema: "keyword" },
			{ fieldName: "documentId", fieldSchema: "keyword" },
			{ fieldName: "repositoryIntegrationId", fieldSchema: "keyword" },
			{ fieldName: "parentContextId", fieldSchema: "keyword" },
			{ fieldName: "contextId", fieldSchema: "keyword" },
			// Required for filter-based deletion of chunked contexts — every
			// stored chunk carries originalContextId pointing back to the base
			// context, and deleteProjectContext filters on it. Without the
			// index Qdrant returns 400 Bad Request on the delete filter.
			{ fieldName: "originalContextId", fieldSchema: "keyword" },
			// Integer range filter used by the zombie-sweep workflow to
			// find and delete chunks whose documentVersion has fallen
			// behind the source ProjectDocument's current version (i.e.
			// stragglers from a superseded embed run).
			{ fieldName: "documentVersion", fieldSchema: "integer" },
			{ fieldName: "sessionId", fieldSchema: "keyword" }, // For wizard context isolation
			{ fieldName: "isWizardContext", fieldSchema: "bool" }, // To distinguish wizard from project contexts
			// Code indexing payload indexes (Phase 2)
			{ fieldName: "contextType", fieldSchema: "keyword" }, // CODE_FILE, CODE_FILE_SUMMARY, etc.
			{ fieldName: "filePath", fieldSchema: "keyword" }, // Filter by file path
			{ fieldName: "language", fieldSchema: "keyword" }, // Filter by programming language
			{ fieldName: "symbolName", fieldSchema: "keyword" }, // Filter by function/class name
			{ fieldName: "symbolType", fieldSchema: "keyword" }, // Filter by symbol type (function, class, etc.)
		],
		optimizersConfig: { indexingThreshold: 10000 },
	},
	// Company context (Fizzy #2719): an organization's own sources, apart
	// from every project's vectors so no project search can open them.
	// Organization-only — see `requiresOrganization` below.
	"company-contexts": {
		vectorSize: VECTOR_SIZE,
		distanceMetric: DEFAULT_DISTANCE_METRIC,
		enableHybrid: true,
		payloadIndexes: [
			{ fieldName: "organizationId", fieldSchema: "keyword" },
			{ fieldName: "contextId", fieldSchema: "keyword" },
			// The chunk deleter filters on it, and Qdrant rejects a delete
			// filter on an unindexed key with 400 Bad Request.
			{ fieldName: "originalContextId", fieldSchema: "keyword" },
			// Crawled pages' chunks carry their parent source's id, which lets
			// a source delete remove every page's points in one filter.
			{ fieldName: "parentContextId", fieldSchema: "keyword" },
			{ fieldName: "contextType", fieldSchema: "keyword" },
			// Lets retrieval filter to points written by the organization's
			// current embedding model.
			{ fieldName: "embeddingModel", fieldSchema: "keyword" },
		],
		optimizersConfig: { indexingThreshold: 10000 },
		requiresOrganization: true,
	},
	fabric_orchestrator_memory: {
		vectorSize: VECTOR_SIZE,
		distanceMetric: DEFAULT_DISTANCE_METRIC,
		payloadIndexes: [
			{ fieldName: "accessScopeVersion", fieldSchema: "integer" },
			{ fieldName: "userId", fieldSchema: "keyword" },
			{ fieldName: "organizationId", fieldSchema: "keyword" },
			{ fieldName: "outcome", fieldSchema: "keyword" },
			{ fieldName: "timestamp", fieldSchema: "datetime" },
		],
		optimizersConfig: { indexingThreshold: 10000 },
	},
	fabric_episodic_memory: {
		vectorSize: VECTOR_SIZE,
		distanceMetric: DEFAULT_DISTANCE_METRIC,
		payloadIndexes: [
			{ fieldName: "userId", fieldSchema: "keyword" },
			{ fieldName: "organizationId", fieldSchema: "keyword" },
			{ fieldName: "projectId", fieldSchema: "keyword" },
			{ fieldName: "workspaceId", fieldSchema: "keyword" },
			{ fieldName: "agentId", fieldSchema: "keyword" },
			{ fieldName: "conversationId", fieldSchema: "keyword" },
			{ fieldName: "outcome", fieldSchema: "keyword" },
			{ fieldName: "conversationEndedAt", fieldSchema: "datetime" },
		],
		optimizersConfig: { indexingThreshold: 10000 },
	},
	fabric_capabilities: {
		vectorSize: VECTOR_SIZE,
		distanceMetric: DEFAULT_DISTANCE_METRIC,
		payloadIndexes: [
			{ fieldName: "userId", fieldSchema: "keyword" },
			{ fieldName: "organizationId", fieldSchema: "keyword" },
			{ fieldName: "type", fieldSchema: "keyword" },
			{ fieldName: "metadata.category", fieldSchema: "keyword" },
			{ fieldName: "metadata.serverName", fieldSchema: "keyword" },
		],
		optimizersConfig: { indexingThreshold: 10000 },
	},
};

/**
 * Validate organization ID to prevent collection name injection
 */
function validateOrganizationId(orgId: string): boolean {
	// Only allow alphanumeric, underscores, and hyphens
	return /^[a-zA-Z0-9_-]+$/.test(orgId);
}

/**
 * Get the collection name for a given base collection and optional organization
 *
 * @param baseCollection - The base collection name
 * @param organizationId - Optional organization ID for org-specific collections
 * @returns The resolved collection name
 */
export function getCollectionName(
	baseCollection: BaseCollectionName,
	organizationId?: string | null,
): string {
	if (!organizationId) {
		// An organization-only collection has no shared personal twin: the
		// base name would pool every organization's vectors in one place.
		if (COLLECTION_CONFIGS[baseCollection].requiresOrganization) {
			throw new Error(
				`Collection ${baseCollection} requires an organization ID`,
			);
		}
		// Personal data uses shared collection
		return baseCollection;
	}

	if (!validateOrganizationId(organizationId)) {
		throw new Error(`Invalid organization ID format: ${organizationId}`);
	}

	// Organization data uses dedicated collection
	return `${baseCollection}-org-${organizationId}`;
}

/**
 * Base name of the collection holding project-context vectors.
 *
 * The name on the wire is tenant-dependent and MUST be resolved through
 * `getCollectionName`: personal data lives in this shared collection, an
 * organization's in `project-contexts-org-<orgId>`. Every writer resolves it
 * the same way, so a hardcoded literal that does not match turns a delete into
 * a no-op that leaves every vector behind, and turns a clear-then-re-embed
 * into a pile-up of stale points under the new ones. Exported so the delete
 * and reprocess paths that resolve it cannot drift from the writers.
 */
export const PROJECT_CONTEXTS_BASE_COLLECTION = "project-contexts" as const;

/**
 * Base name of the collection holding company-context vectors (Fizzy #2719).
 * Organization-only: the name on the wire is always
 * `company-contexts-org-<orgId>`, resolved through `getCollectionName`, which
 * throws without an organization.
 */
export const COMPANY_CONTEXTS_BASE_COLLECTION = "company-contexts" as const;

/**
 * Whether the resolved collection exists in Qdrant RIGHT NOW.
 *
 * Deliberately UNCACHED, and deliberately separate from the private
 * `checkCollectionExists` below, which memoizes for five minutes. The callers
 * of this function are delete and clear paths that treat "no such collection"
 * as success — a tenant that never embedded anything legitimately has none —
 * so a stale `false` would skip a real delete and report it as done, leaving
 * vectors searchable that the caller has just told the user are gone. That is
 * precisely the failure these call sites exist to distinguish, so they must
 * ask Qdrant every time.
 *
 * Deliberately a plain existence check and NOT `ensureCollection`, which
 * *creates* the collection it resolves — that would make "this tenant never
 * embedded anything" permanently indistinguishable from "the delete failed",
 * and would have a cleanup path conjuring collections into existence as a side
 * effect. `deleteOrganizationCollections` uses it before dropping each
 * collection.
 *
 * A Qdrant failure PROPAGATES rather than degrading to `false`, so an
 * unreachable vector store cannot masquerade as an empty one.
 */
export async function collectionExistsUncached(
	collectionName: string,
): Promise<boolean> {
	const { collections } = await qdrantClient.getCollections();
	return collections.some((collection) => collection.name === collectionName);
}

/**
 * Check if a collection exists (with caching)
 */
async function checkCollectionExists(collectionName: string): Promise<boolean> {
	// Check cache first
	const cached = collectionExistsCache.get(collectionName);
	if (cached && Date.now() - cached.checkedAt < CACHE_TTL_MS) {
		return cached.exists;
	}

	try {
		const collections = await qdrantClient.getCollections();
		const exists = collections.collections.some(
			(col) => col.name === collectionName,
		);

		// Update cache
		collectionExistsCache.set(collectionName, {
			exists,
			checkedAt: Date.now(),
		});

		return exists;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		// 403 Forbidden means the API key is missing or lacks permissions.
		// Re-throw immediately — treating it as "collection doesn't exist" would
		// trigger a createCollection call that also fails, masking the root cause.
		if (
			message.includes("Forbidden") ||
			message.includes("403") ||
			message.includes("Unauthorized") ||
			message.includes("401")
		) {
			throw new Error(
				`Qdrant authentication failed — check QDRANT_API_KEY is set and has manage permissions: ${message}`,
			);
		}
		logger.error(
			`[CollectionManager] Failed to check collection existence: ${error}`,
		);
		// An unanswered check is not "missing": returning false here sent
		// callers on to create a collection that already existed while Qdrant
		// was restarting. Rethrow, uncached, so the caller fails and retries.
		throw error;
	}
}

/**
 * Create a collection with the specified configuration
 */
async function createCollection(
	collectionName: string,
	config: Omit<CollectionConfig, "baseCollection">,
): Promise<void> {
	logger.info(`[CollectionManager] Creating collection: ${collectionName}`);

	try {
		// Build vectors config — hybrid mode uses named vectors (dense + sparse)
		const collectionParams: any = {
			optimizers_config: config.optimizersConfig
				? {
						indexing_threshold:
							config.optimizersConfig.indexingThreshold,
					}
				: undefined,
		};

		if (config.enableHybrid) {
			// Named vectors: "dense" for embeddings, "sparse" for BM25 keywords
			collectionParams.vectors = {
				dense: {
					size: config.vectorSize,
					distance: config.distanceMetric,
				},
			};
			collectionParams.sparse_vectors = {
				sparse: {},
			};

			logger.info(
				`[CollectionManager] Creating hybrid collection with dense + sparse vectors: ${collectionName}`,
			);
		} else {
			// Single unnamed vector (backward compatible)
			collectionParams.vectors = {
				size: config.vectorSize,
				distance: config.distanceMetric,
			};
		}

		await qdrantClient.createCollection(collectionName, collectionParams);

		logger.info(
			`[CollectionManager] Collection created: ${collectionName}`,
		);

		// Create payload indexes
		for (const index of config.payloadIndexes) {
			try {
				await qdrantClient.createPayloadIndex(collectionName, {
					field_name: index.fieldName,
					field_schema: index.fieldSchema,
				});
				logger.debug(
					`[CollectionManager] Created index ${index.fieldName} on ${collectionName}`,
				);
			} catch (indexError) {
				logger.warn(
					`[CollectionManager] Failed to create index ${index.fieldName} on ${collectionName}: ${indexError}`,
				);
				// Continue with other indexes
			}
		}

		// Update cache
		collectionExistsCache.set(collectionName, {
			exists: true,
			checkedAt: Date.now(),
		});

		logger.info(
			`[CollectionManager] Collection ${collectionName} fully initialized`,
		);

		collectionLayoutCache.delete(collectionName);
	} catch (error) {
		// The creation may have gone through before the failure (a create
		// that timed out after Qdrant applied it, or a 409 because another
		// worker created it first). Drop the cached "does not exist" from the
		// check before it, so the next call asks Qdrant again instead of
		// trying to create the collection for the rest of the cache's TTL.
		collectionExistsCache.delete(collectionName);
		collectionLayoutCache.delete(collectionName);
		logger.error(
			`[CollectionManager] Failed to create collection ${collectionName}: ${error}`,
		);
		throw new Error(
			`Failed to create collection ${collectionName}: ${error instanceof Error ? error.message : "Unknown error"}`,
		);
	}
}

export function getDenseVectorName(vectorsConfig: unknown): string | null {
	if (!vectorsConfig || typeof vectorsConfig !== "object") {
		return null;
	}

	if ("size" in (vectorsConfig as Record<string, unknown>)) {
		return null;
	}

	if ("dense" in (vectorsConfig as Record<string, unknown>)) {
		return "dense";
	}

	const vectorNames = Object.keys(vectorsConfig as Record<string, unknown>);
	return vectorNames[0] ?? null;
}

async function ensureHybridCompatibility(
	collectionName: string,
	config: Omit<CollectionConfig, "baseCollection">,
): Promise<CollectionLayout> {
	const cached = collectionLayoutCache.get(collectionName);
	if (cached) {
		return cached;
	}

	// A dense-only in-place layout needs a schema read in this request. Share
	// only the enable attempt below, not another caller's degraded inspection.
	if (config.addSparseInPlace) {
		return inspectHybridCompatibility(collectionName, config);
	}

	const existingCheck = compatibilityChecks.get(collectionName);
	if (existingCheck) {
		return existingCheck;
	}
	const check = inspectHybridCompatibility(collectionName, config);
	compatibilityChecks.set(collectionName, check);
	try {
		return await check;
	} finally {
		compatibilityChecks.delete(collectionName);
	}
}

async function enableSparseVectors(
	collectionName: string,
): Promise<CollectionInfo | undefined> {
	const existingAttempt = sparseEnableAttempts.get(collectionName);
	if (existingAttempt) {
		return existingAttempt;
	}
	const attempt = attemptSparseEnablement(collectionName);
	sparseEnableAttempts.set(collectionName, attempt);
	try {
		return await attempt;
	} finally {
		sparseEnableAttempts.delete(collectionName);
	}
}

function logSparseEnabled(collectionName: string): void {
	if (sparseEnableSuccesses.has(collectionName)) {
		return;
	}
	sparseEnableSuccesses.add(collectionName);
	logger.info(
		`[CollectionManager] Enabled sparse vectors for existing collection: ${collectionName}`,
	);
}

async function attemptSparseEnablement(
	collectionName: string,
): Promise<CollectionInfo | undefined> {
	let failure: unknown = "Sparse schema was not confirmed";
	try {
		await qdrantClient.createVectorName(collectionName, "sparse", {
			sparse: {},
		});
	} catch (error) {
		// The server may have applied the change before a lost response or
		// timeout. Duplicate creates can complete successfully; re-read the schema
		// even after an error to discover whether this attempt took effect.
		failure = error;
	}

	let info: CollectionInfo | undefined;
	try {
		info = await qdrantClient.getCollection(collectionName);
	} catch (error) {
		failure = error;
	}
	if (info?.config.params.sparse_vectors?.sparse) {
		sparseEnableFailures.delete(collectionName);
		logSparseEnabled(collectionName);
	} else {
		sparseEnableFailures.set(collectionName, Date.now());
		if (!sparseEnableWarnings.has(collectionName)) {
			sparseEnableWarnings.add(collectionName);
			logger.warn(
				`[CollectionManager] Failed to enable sparse vectors for ${collectionName}: ${failure}`,
			);
		}
	}
	return info;
}

async function inspectHybridCompatibility(
	collectionName: string,
	config: Omit<CollectionConfig, "baseCollection">,
): Promise<CollectionLayout> {
	let info = await qdrantClient.getCollection(collectionName);
	const params = (info?.config?.params ?? {}) as Record<string, unknown>;
	const denseVectorName = getDenseVectorName(params.vectors);
	const sparseVectors = params.sparse_vectors as
		| Record<string, unknown>
		| null
		| undefined;
	let supportsHybrid = !!sparseVectors?.sparse;

	if (config.addSparseInPlace) {
		if (supportsHybrid) {
			if (sparseEnableFailures.delete(collectionName)) {
				logSparseEnabled(collectionName);
			}
		} else {
			const lastFailure = sparseEnableFailures.get(collectionName);
			if (
				sparseEnableAttempts.has(collectionName) ||
				lastFailure === undefined ||
				Date.now() - lastFailure >= SPARSE_ENABLE_RETRY_INTERVAL_MS
			) {
				const confirmedInfo = await enableSparseVectors(collectionName);
				if (confirmedInfo) {
					info = confirmedInfo;
					supportsHybrid =
						!!info.config.params.sparse_vectors?.sparse;
				}
			}
		}
	}

	// Backfill payload indexes on existing collections. New fields added to
	// COLLECTION_CONFIGS (e.g. originalContextId) won't exist on collections
	// created before the change, and Qdrant rejects delete-by-filter on
	// unindexed fields with 400 Bad Request.
	const indexesFullyBackfilled = await ensurePayloadIndexes(
		collectionName,
		info,
		config,
	);

	const layout: CollectionLayout = {
		collectionName,
		denseVectorName,
		sparseVectorName: supportsHybrid ? "sparse" : null,
		supportsHybrid,
	};
	// Only cache a layout once every required payload index is known
	// to exist. If a transient Qdrant error (e.g. 503, missing manage perm)
	// caused a backfill to fail, leave the cache empty so the next call
	// retries instead of locking in a broken state where deleteProjectContext
	// would keep returning 400 Bad Request until the worker restarts.
	if (
		indexesFullyBackfilled &&
		(!config.addSparseInPlace || layout.supportsHybrid)
	) {
		collectionLayoutCache.set(collectionName, layout);
	}
	return layout;
}

/**
 * Ensure all payload indexes in `config` exist on the collection. Missing
 * indexes are created; existing ones are skipped. Returns `true` iff every
 * required index is confirmed present at the end of the call.
 *
 * A persistent failure here leaves the caller free to skip caching so that
 * the backfill is retried on the next access — important because Qdrant
 * rejects delete-by-filter on unindexed fields with 400 Bad Request, and a
 * sticky failed-success cache would silently break re-embed flows for the
 * whole worker lifetime.
 */
async function ensurePayloadIndexes(
	collectionName: string,
	collectionInfo: unknown,
	config: Omit<CollectionConfig, "baseCollection">,
): Promise<boolean> {
	const existingIndexes = new Set<string>();
	const payloadSchema = (
		collectionInfo as { payload_schema?: Record<string, unknown> } | null
	)?.payload_schema;
	if (payloadSchema && typeof payloadSchema === "object") {
		for (const fieldName of Object.keys(payloadSchema)) {
			existingIndexes.add(fieldName);
		}
	}

	let allSucceeded = true;
	for (const index of config.payloadIndexes) {
		if (existingIndexes.has(index.fieldName)) {
			continue;
		}
		try {
			await qdrantClient.createPayloadIndex(collectionName, {
				field_name: index.fieldName,
				field_schema: index.fieldSchema,
				// Project filters may run immediately after this backfill.
				...(config === COLLECTION_CONFIGS["project-contexts"]
					? { wait: true }
					: {}),
			});
			logger.info(
				`[CollectionManager] Backfilled payload index ${index.fieldName} on ${collectionName}`,
			);
		} catch (indexError) {
			logger.warn(
				`[CollectionManager] Failed to backfill payload index ${index.fieldName} on ${collectionName}: ${indexError}`,
			);
			allSucceeded = false;
		}
	}
	return allSucceeded;
}

/**
 * Ensure a collection exists, creating it if necessary
 *
 * Provisioning — creating the collection, its payload indexes, enabling
 * sparse vectors — runs outside the caller's dispatch guard
 * (`runOutsideDispatchGuard`). It carries none of the caller's content, and
 * concurrent callers share one in-flight creation (`collectionsBeingCreated`),
 * so a stop belonging to one caller (an Advisor chat turn that was stopped)
 * must neither refuse it nor reach the others through that shared promise.
 * A stopped turn's own content write after this (its point upsert or
 * delete) is still refused by the Qdrant client's check
 * (`vector-store/client.ts`).
 *
 * @param baseCollection - The base collection name
 * @param organizationId - Optional organization ID for org-specific collections
 * @returns The collection name (created if necessary)
 */
export function ensureCollection(
	baseCollection: BaseCollectionName,
	organizationId?: string | null,
): Promise<string> {
	return runOutsideDispatchGuard(() =>
		provisionCollection(baseCollection, organizationId),
	);
}

async function provisionCollection(
	baseCollection: BaseCollectionName,
	organizationId?: string | null,
	checkCompatibility = true,
): Promise<string> {
	const collectionName = getCollectionName(baseCollection, organizationId);
	const config = COLLECTION_CONFIGS[baseCollection];

	// Check if collection exists
	const exists = await checkCollectionExists(collectionName);
	if (exists) {
		if (checkCompatibility) {
			await ensureHybridCompatibility(collectionName, config);
		}
		return collectionName;
	}

	// Check if collection is already being created (prevent race conditions)
	const existingCreation = collectionsBeingCreated.get(collectionName);
	if (existingCreation) {
		await existingCreation;
		return collectionName;
	}

	// Create the collection
	const creationPromise = createCollection(collectionName, config);
	collectionsBeingCreated.set(collectionName, creationPromise);

	try {
		await creationPromise;
	} finally {
		collectionsBeingCreated.delete(collectionName);
	}

	return collectionName;
}

/**
 * The collection's layout, provisioning it first. Runs outside the caller's
 * dispatch guard, as `ensureCollection` does and for the same reason.
 */
export function getCollectionLayout(
	baseCollection: BaseCollectionName,
	organizationId?: string | null,
): Promise<CollectionLayout> {
	return runOutsideDispatchGuard(async () => {
		const collectionName = await provisionCollection(
			baseCollection,
			organizationId,
			false,
		);
		return ensureHybridCompatibility(
			collectionName,
			COLLECTION_CONFIGS[baseCollection],
		);
	});
}

/**
 * Delete all collections for an organization
 * Called when an organization is deleted
 *
 * Covers every base collection in `COLLECTION_CONFIGS`, whose type forces an
 * entry per `BaseCollectionName`, so a new collection type cannot be left
 * behind by a hand-maintained list. Each collection is attempted even if an
 * earlier one fails; any failure is then thrown so the caller can report the
 * orphaned vectors instead of treating the teardown as done.
 *
 * @param organizationId - The organization ID
 */
export async function deleteOrganizationCollections(
	organizationId: string,
): Promise<void> {
	if (!validateOrganizationId(organizationId)) {
		throw new Error(`Invalid organization ID format: ${organizationId}`);
	}

	const baseCollections = Object.keys(
		COLLECTION_CONFIGS,
	) as BaseCollectionName[];

	logger.info(
		`[CollectionManager] Deleting all collections for organization: ${organizationId}`,
	);

	const failed: string[] = [];

	for (const baseCollection of baseCollections) {
		const collectionName = getCollectionName(
			baseCollection,
			organizationId,
		);

		try {
			// Uncached: a stale "missing" answer would skip a real delete.
			const exists = await collectionExistsUncached(collectionName);
			if (exists) {
				const deleted =
					await qdrantClient.deleteCollection(collectionName);
				if (!deleted) {
					throw new Error("Qdrant did not confirm the deletion");
				}
				logger.info(
					`[CollectionManager] Deleted collection: ${collectionName}`,
				);
			}
			collectionExistsCache.delete(collectionName);
			collectionLayoutCache.delete(collectionName);
		} catch (error) {
			logger.error(
				`[CollectionManager] Failed to delete collection ${collectionName}: ${error}`,
			);
			failed.push(collectionName);
		}
	}

	if (failed.length > 0) {
		throw new Error(
			`Failed to delete ${failed.length} collection(s) for organization ${organizationId}: ${failed.join(", ")}`,
		);
	}

	logger.info(
		`[CollectionManager] Completed deletion for organization: ${organizationId}`,
	);
}

/**
 * Invalidate the cache for a specific collection
 */
export function invalidateCollectionCache(collectionName: string): void {
	collectionExistsCache.delete(collectionName);
}

/**
 * Clear the entire collection existence cache
 */
export function clearCollectionCache(): void {
	collectionExistsCache.clear();
}

/**
 * Get cache statistics (for debugging/monitoring)
 */
export function getCacheStats(): { size: number; entries: string[] } {
	return {
		size: collectionExistsCache.size,
		entries: Array.from(collectionExistsCache.keys()),
	};
}
