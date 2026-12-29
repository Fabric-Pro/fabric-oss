/**
 * Episodic Memory Vector Store
 *
 * Qdrant collection for semantic search of past conversations.
 * Enables the Orchestrator to find relevant past discussions based on
 * semantic similarity to the current query.
 *
 * Features:
 * - Store conversation summaries as vector embeddings
 * - Semantic search for similar past conversations
 * - Multi-tenant isolation (userId, organizationId, projectId, workspaceId)
 * - Physical isolation: Organization data in separate collections
 * - Graceful degradation if Qdrant unavailable
 */

import type { Schemas } from "@qdrant/js-client-rest";
import { logger } from "@repo/logs";
import {
	collectionExistsUncached,
	ensureCollection,
	getCollectionName,
} from "../collection-manager";
import { generatePointId } from "../utils";
import { qdrantClient } from "./client";

// Collection configuration
const EPISODIC_MEMORY_COLLECTION_PREFIX = "fabric_episodic_memory";

/**
 * Get the collection name for episodic memory based on organization
 */
export async function getEpisodicMemoryCollection(
	organizationId?: string | null,
): Promise<string> {
	return ensureCollection(EPISODIC_MEMORY_COLLECTION_PREFIX, organizationId);
}

// ============================================================================
// Types
// ============================================================================

export interface EpisodeEmbedding {
	/** Unique episode ID (from EpisodicMemory table) */
	id: string;
	/** Conversation ID */
	conversationId: string;
	/** Episode title */
	title: string;
	/** Episode summary (used for embedding) */
	summary: string;
	/** Key topics for filtering */
	keyTopics: string[];
	/** User intents for filtering */
	userIntents: string[];
	/** Outcome of the conversation */
	outcome: string;
	/** User ID for multi-tenancy */
	userId: string;
	/** Organization ID for multi-tenancy */
	organizationId?: string | null;
	/** Project ID for scoping */
	projectId?: string | null;
	/** Workspace ID for scoping */
	workspaceId?: string | null;
	/** Agent ID (fabric-ai for orchestrator) */
	agentId?: string | null;
	/** Conversation end timestamp */
	conversationEndedAt: string;
}

export interface EpisodeSearchResult {
	/** Episode ID */
	id: string;
	/** Conversation ID */
	conversationId: string;
	/** Episode title */
	title: string;
	/** Episode summary */
	summary: string;
	/** Key topics */
	keyTopics: string[];
	/** Similarity score (0-1) */
	similarity: number;
	/** Project ID */
	projectId?: string | null;
	/** Workspace ID */
	workspaceId?: string | null;
}

export interface StoreEpisodeOptions {
	episode: EpisodeEmbedding;
	embedding: number[];
}

export interface SearchEpisodesOptions {
	queryEmbedding: number[];
	userId: string;
	organizationId?: string | null;
	projectId?: string | null;
	workspaceId?: string | null;
	agentId?: string | null;
	topK?: number;
	minSimilarity?: number;
	excludeConversationIds?: string[];
}

// ============================================================================
// Store Operations
// ============================================================================

/**
 * Check if an episode already exists in the collection
 */
export async function episodeExists(
	episodeId: string,
	organizationId?: string | null,
): Promise<boolean> {
	try {
		const collectionName =
			await getEpisodicMemoryCollection(organizationId);
		const pointId = generatePointId(episodeId);

		const result = await qdrantClient.retrieve(collectionName, {
			ids: [pointId],
			with_payload: false,
			with_vector: false,
		});

		return result.length > 0;
	} catch (error) {
		logger.warn(
			`[EpisodicMemory] Failed to check episode existence: ${error}`,
		);
		return false;
	}
}

/**
 * Store an episode summary with its embedding
 * Physical isolation: Organization data is stored in separate collections
 */
export async function storeEpisodeEmbedding(
	options: StoreEpisodeOptions,
): Promise<
	| { success: true; pointId: string; collectionName: string }
	| { success: false; pointId: null; collectionName: null }
> {
	const { episode, embedding } = options;

	try {
		const collectionName = await getEpisodicMemoryCollection(
			episode.organizationId,
		);
		const pointId = generatePointId(episode.id);

		// Build payload
		const payload: Record<string, unknown> = {
			episodeId: episode.id,
			conversationId: episode.conversationId,
			title: episode.title,
			summary: episode.summary,
			keyTopics: episode.keyTopics,
			userIntents: episode.userIntents,
			outcome: episode.outcome,
			userId: episode.userId,
			conversationEndedAt: episode.conversationEndedAt,
		};

		if (episode.organizationId) {
			payload.organizationId = episode.organizationId;
		}
		if (episode.projectId) {
			payload.projectId = episode.projectId;
		}
		if (episode.workspaceId) {
			payload.workspaceId = episode.workspaceId;
		}
		if (episode.agentId) {
			payload.agentId = episode.agentId;
		}

		await qdrantClient.upsert(collectionName, {
			wait: true,
			points: [
				{
					id: pointId,
					vector: embedding,
					payload,
				},
			],
		});

		logger.info(
			`[EpisodicMemory] Stored episode ${episode.id} (${episode.title})`,
		);
		return { success: true, pointId, collectionName };
	} catch (error) {
		logger.error(`[EpisodicMemory] Failed to store episode: ${error}`);
		return { success: false, pointId: null, collectionName: null };
	}
}

type EpisodeScope = Omit<
	SearchEpisodesOptions,
	"queryEmbedding" | "topK" | "minSimilarity"
>;

function episodeFilter({
	userId,
	organizationId,
	projectId,
	workspaceId,
	agentId,
	excludeConversationIds = [],
}: EpisodeScope): Schemas["Filter"] {
	// Scope recall to the requesting user within the resolved tenant.
	const mustConditions: NonNullable<Schemas["Filter"]["must"]> = [
		{ key: "userId", match: { value: userId } },
		organizationId
			? { key: "organizationId", match: { value: organizationId } }
			: { is_empty: { key: "organizationId" } },
	];

	// Each resource scope accepts that resource or an unscoped episode.
	for (const [key, value] of [
		["projectId", projectId],
		["workspaceId", workspaceId],
	] as const) {
		if (value) {
			mustConditions.push({
				should: [{ key, match: { value } }, { is_empty: { key } }],
			});
		}
	}
	if (agentId) {
		mustConditions.push({
			key: "agentId",
			match: { value: agentId },
		});
	}

	const filter: Schemas["Filter"] = { must: mustConditions };
	if (excludeConversationIds.length > 0) {
		filter.must_not = [
			{
				key: "conversationId",
				match: { any: excludeConversationIds },
			},
		];
	}

	return filter;
}

// A saved summary can be waiting for indexing. Conversely a vector can
// exist even if saving its database reference failed. Only a successful,
// empty read of the same scope can rule out a match.
export async function hasEpisodeSearchCandidate(
	scope: EpisodeScope,
): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const collection = getCollectionName(
			EPISODIC_MEMORY_COLLECTION_PREFIX,
			scope.organizationId,
		);
		const probe = qdrantClient.scroll(collection, {
			filter: episodeFilter(scope),
			limit: 1,
			with_payload: false,
			with_vector: false,
			timeout: 1,
		});
		return await Promise.race([
			probe.then(({ points }) => points.length > 0),
			new Promise<boolean>((resolve) => {
				timer = setTimeout(() => resolve(true), 100);
			}),
		]);
	} catch {
		return true;
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Search for similar past episodes using semantic similarity
 */
export async function searchSimilarEpisodes(
	options: SearchEpisodesOptions,
): Promise<EpisodeSearchResult[]> {
	const {
		queryEmbedding,
		organizationId,
		topK = 5,
		minSimilarity = 0.5,
	} = options;
	try {
		const collectionName =
			await getEpisodicMemoryCollection(organizationId);
		const searchResult = await qdrantClient.search(collectionName, {
			vector: queryEmbedding,
			limit: topK,
			score_threshold: minSimilarity,
			filter: episodeFilter(options),
		});

		if (searchResult.length === 0) {
			logger.info("[EpisodicMemory] No similar episodes found");
			return [];
		}

		const results: EpisodeSearchResult[] = searchResult.map((result) => ({
			id: result.payload?.episodeId as string,
			conversationId: result.payload?.conversationId as string,
			title: result.payload?.title as string,
			summary: result.payload?.summary as string,
			keyTopics: (result.payload?.keyTopics as string[]) || [],
			similarity: result.score,
			projectId: result.payload?.projectId as string | null,
			workspaceId: result.payload?.workspaceId as string | null,
		}));

		logger.info(
			`[EpisodicMemory] Found ${results.length} similar episodes (top: ${results[0]?.similarity.toFixed(3)})`,
		);

		return results;
	} catch (error) {
		logger.error(`[EpisodicMemory] Failed to search episodes: ${error}`);
		return [];
	}
}

/**
 * Delete an episode from the vector store
 */
export async function deleteEpisodeEmbedding(
	episodeId: string,
	organizationId?: string | null,
): Promise<boolean> {
	try {
		const collectionName = getCollectionName(
			EPISODIC_MEMORY_COLLECTION_PREFIX,
			organizationId,
		);
		if (!(await collectionExistsUncached(collectionName))) {
			return true;
		}
		const pointId = generatePointId(episodeId);

		await qdrantClient.delete(collectionName, {
			wait: true,
			points: [pointId],
		});

		logger.info(`[EpisodicMemory] Deleted episode ${episodeId}`);
		return true;
	} catch (error) {
		logger.error(`[EpisodicMemory] Failed to delete episode: ${error}`);
		return false;
	}
}

/**
 * Delete all episodes for a conversation
 */
export async function deleteConversationEpisodes(
	conversationId: string,
	organizationId?: string | null,
): Promise<boolean> {
	try {
		const collectionName = getCollectionName(
			EPISODIC_MEMORY_COLLECTION_PREFIX,
			organizationId,
		);
		if (!(await collectionExistsUncached(collectionName))) {
			return true;
		}

		await qdrantClient.delete(collectionName, {
			wait: true,
			filter: {
				must: [
					{
						key: "conversationId",
						match: { value: conversationId },
					},
				],
			},
		});

		logger.info(
			`[EpisodicMemory] Deleted episodes for conversation ${conversationId}`,
		);
		return true;
	} catch (error) {
		logger.error(
			`[EpisodicMemory] Failed to delete conversation episodes: ${error}`,
		);
		return false;
	}
}

/**
 * Delete all episodes for a user (GDPR compliance)
 */
export async function deleteUserEpisodes(userId: string): Promise<boolean> {
	try {
		const collectionName = await getEpisodicMemoryCollection(null);

		await qdrantClient.delete(collectionName, {
			wait: true,
			filter: {
				must: [
					{
						key: "userId",
						match: { value: userId },
					},
				],
			},
		});

		logger.info(`[EpisodicMemory] Deleted all episodes for user ${userId}`);
		return true;
	} catch (error) {
		logger.error(
			`[EpisodicMemory] Failed to delete user episodes: ${error}`,
		);
		return false;
	}
}

/**
 * Get episode IDs from search results
 * Helper for integrating with PostgreSQL queries
 */
export function getEpisodeIdsFromSearchResults(
	results: EpisodeSearchResult[],
): string[] {
	return results.map((r) => r.id);
}
