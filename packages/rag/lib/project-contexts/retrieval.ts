import { currentChatPassages } from "./chat-passages";
import { compactProjectContextPassages } from "./project-context-passages";
import { projectContextSourceName } from "./source-name";
/**
 * Project Context Retrieval with RAG Settings
 *
 * This module handles retrieving relevant project contexts for document generation
 * using the project's configured RAG settings (topK, similarity threshold, reranking, etc.)
 *
 * Security Model:
 * - Access is verified at the API layer via hasProjectAccess()
 * - Qdrant filtering uses projectId (not userId) since access was already verified
 * - For org projects: any org member with project access can retrieve
 * - For personal projects: only the owner can retrieve
 */

import { AI_CALL_PURPOSES } from "@repo/ai/lib/call-purpose";
import { runWithAiCallPurpose } from "@repo/ai/lib/call-purpose-context";
import { db, getProjectRagSettings } from "@repo/database";
import { logger } from "@repo/logs";
import { rethrowIfDispatchStopped } from "@repo/utils/dispatch-guard";
import { generateQueryEmbedding } from "../embedding";
import type { TenantContext } from "../embedding/types";
import { withDefaultFeature } from "../embedding/usage";
import { selectProjectContexts } from "../reranking/select-project-contexts";
import type { RerankerProviderType } from "../reranking/types";
import {
	hydrateProjectContextHits,
	searchProjectContextHits,
	withoutConfidentialTranscripts,
} from "./search-hits";
import { applyContextSummary } from "./summary-injection";

/**
 * Default cap on the number of distinct documents returned when `diversify` is
 * enabled. Bounds the injected context (no token/perf blow-up) while ensuring
 * several distinct documents surface instead of a single one.
 */
const DEFAULT_DIVERSE_MAX_CONTEXTS = 8;

/**
 * When diversifying, fetch this many candidate chunks (a generous, bounded
 * pool) before dedup-by-`contextId`, so chunks from multiple distinct documents
 * are present even when one document contributes many chunks. Sized to see past
 * a long, multi-chunk document (e.g. a meeting transcript of tens of chunks). A
 * single document with more chunks than this would still dominate — which is no
 * worse than the non-diversified default.
 */
const DIVERSE_CANDIDATE_CHUNKS = 120;

export interface ProjectContextRetrievalOptions {
	/** Retain matching chunk text and scores alongside the full body (opt-in). */
	includeMatchedPassages?: boolean;
	/** Include trusted SQL identities for chat freshness checks only. */
	chatSources?: boolean;
	/** Recheck SQL project and tenant scope before loading vector hit bodies. */
	scopeHydratedContext?: boolean;
	conversationId?: string;
	usageOrigin?: Pick<
		TenantContext,
		| "projectId"
		| "conversationId"
		| "frameId"
		| "featureKey"
		| "workflowExecutionId"
	>;
	projectId: string;
	query: string;
	userId: string;
	organizationId?: string;
	/** Override topK from RAG settings */
	topK?: number;
	/** Override similarity threshold from RAG settings */
	similarityThreshold?: number;
	/** Project source IDs, including their children. Omit for all, [] for none. */
	contextIds?: string[];
	/**
	 * Diversify results across distinct documents (opt-in; default `false`).
	 *
	 * The default path asks the vector store for `topK` *chunks* and dedupes by
	 * `contextId` afterwards. When one document is split into many chunks it can
	 * occupy every one of those `topK` slots, so dedup collapses the result to
	 * that single document and other relevant documents never surface — e.g. a
	 * long meeting transcript crowding out a PRD on an agent query.
	 *
	 * When `true`, the chunk candidate pool is over-fetched so chunks from
	 * multiple documents are present, deduped to distinct documents, and the top
	 * `maxContexts` of them are returned. Opt-in, so every existing caller's
	 * behaviour is unchanged.
	 */
	diversify?: boolean;
	/**
	 * Skip reranking on either retrieval path, even when the project enables it.
	 * The source limit still applies: `rerankTopK` on the default path and
	 * `maxContexts` on the diversified path.
	 *
	 * Diversification and reranking are independent — one restores
	 * cross-document variety, the other orders what survives — and a caller that
	 * cares about relevance wants both. The skip exists for latency: an agent
	 * answering a user in-line cannot afford an extra rerank model call. A
	 * background analysis can, and should not silently lose reranking just
	 * because it asked for diversity.
	 */
	skipRerank?: boolean;
	/**
	 * Maximum distinct documents to return when `diversify` is `true`. Ignored
	 * otherwise. Defaults to {@link DEFAULT_DIVERSE_MAX_CONTEXTS}.
	 */
	maxContexts?: number;
}

export interface RetrievedContext {
	/** Time of ingestion, not necessarily the source event or approval. */
	ingestedAt?: string;
	chatSource?: { id: string; updatedAt?: string; child?: "bundle" | "page" };
	/** Matching chunks in source order, followed by unpositioned matches in relevance order; absent unless requested. */
	matchedPassages?: Array<{
		content: string;
		score: number;
		chunkIndex?: number;
	}>;
	id: string;
	type: string;
	content: string;
	score: number;
	metadata?: Record<string, unknown>;
	filename?: string;
	sourceUrl?: string;
	sourceTitle?: string;
	/** A synced file's repository path, e.g. `docs/architecture.md`. */
	sourcePath?: string;
	/**
	 * User-declared type label + AI guidance (Fizzy #1888). Present only
	 * when the source carries them, so every downstream formatter renders
	 * unannotated contexts exactly as before.
	 */
	sourceType?: string;
	aiInstructions?: string;
}

/**
 * Map a stored context to its effective source-type label for LLM awareness.
 * Integrations are stored with `type: "INTEGRATION"` and a provider in metadata;
 * we surface a provider-specific label (TEAMS_CHAT, SLACK_CHANNEL,
 * NOTION_DOCUMENT, CONFLUENCE_DOCUMENT) so the model knows the source. Provider
 * matching is exact (note Notion/Confluence are lowercase, matching the stored
 * `metadata.provider`).
 */
export function resolveEffectiveContextType(
	type: string,
	meta: Record<string, unknown> | null | undefined,
): string {
	if (meta?.provider === "CODE_ANALYSIS") {
		return "CODE_ANALYSIS";
	}
	if (type === "INTEGRATION") {
		switch (meta?.provider) {
			case "MICROSOFT_TEAMS":
				return "TEAMS_CHAT";
			case "SLACK":
				return "SLACK_CHANNEL";
			case "notion":
				return "NOTION_DOCUMENT";
			case "confluence":
				return "CONFLUENCE_DOCUMENT";
		}
	}
	return type;
}

/**
 * Retrieve relevant project contexts using configured RAG settings
 *
 * This is the main entry point for RAG retrieval in document generation.
 * It uses the project's RAG settings (if configured) or sensible defaults.
 *
 * @param options - Retrieval options
 * @returns Array of relevant contexts with their content
 */
export async function retrieveProjectContexts(
	options: ProjectContextRetrievalOptions,
): Promise<RetrievedContext[]> {
	const { projectId, query, userId, contextIds } = options;
	if (contextIds?.length === 0) {
		return [];
	}
	const selected = contextIds && new Set(contextIds);
	let organizationId = options.organizationId;

	logger.info(
		`[Retrieval] Starting context retrieval for project ${projectId}`,
	);

	try {
		// Resolve the tenant from the PROJECT when the caller didn't supply it
		// (e.g. the agent/orchestrator execution path can arrive with a null
		// organizationId). The project is the tenant boundary, so the embedding
		// provider must follow the project's org — otherwise resolution falls
		// back to the calling user's personal default provider (wrong tenant, and
		// possibly an unconfigured/expired provider). This is how org-project
		// RAG queries were silently dropping onto a personal Azure endpoint
		// instead of the org's configured embedding gateway.
		if (organizationId == null) {
			const project = await db.project.findUnique({
				where: { id: projectId },
				select: { organizationId: true },
			});
			organizationId = project?.organizationId ?? undefined;
		}

		// Every successful exit funnels through here: when Context Summarization
		// is on and a summary exists, the covered raw context is swapped for the
		// prepended summary block; otherwise the list passes through unchanged.
		const applySummary = (list: RetrievedContext[]) =>
			// Aggregate summaries cannot prove each contributing source is still readable.
			options.chatSources || selected
				? list
				: applyContextSummary(list, {
						projectId,
						userId,
						organizationId,
					});

		// Get project's RAG settings (or defaults)
		const ragSettings = await getProjectRagSettings(projectId);

		// Use provided values or fall back to RAG settings
		const topK = options.topK ?? ragSettings.topK;
		const similarityThreshold =
			options.similarityThreshold ?? ragSettings.similarityThreshold;

		// Opt-in diversification (see ProjectContextRetrievalOptions.diversify):
		// over-fetch the chunk candidate pool so that, after dedup-by-contextId,
		// several distinct documents survive instead of one multi-chunk document
		// monopolising the top results. No effect when disabled (searchTopK == topK).
		const diversify = options.diversify === true;
		const maxContexts = options.maxContexts ?? DEFAULT_DIVERSE_MAX_CONTEXTS;
		const searchTopK = diversify
			? Math.max(topK, DIVERSE_CANDIDATE_CHUNKS)
			: topK;

		logger.info(
			`[Retrieval] Using settings: topK=${topK}, threshold=${similarityThreshold}${
				diversify
					? ` (diversify: candidateChunks=${searchTopK}, maxContexts=${maxContexts})`
					: ""
			}`,
		);

		const allSearchResults = await searchProjectContextHits({
			query,
			embedQuery: async (boundedQuery) => {
				const result = await runWithAiCallPurpose(
					AI_CALL_PURPOSES.projectRetrievalEmbedding,
					() =>
						generateQueryEmbedding(
							boundedQuery,
							withDefaultFeature(
								{
									conversationId: options.conversationId,
									userId,
									organizationId,
									projectId,
									tags: ["rag-query", "project-context"],
									...options.usageOrigin,
								},
								"knowledge-search",
							),
						),
				);
				if (!result?.embedding?.length) {
					logger.warn(
						"[Retrieval] Failed to generate query embedding",
					);
				}
				return result?.embedding ?? [];
			},
			fallbackOnSparseFailure: false,
			projectId,
			userId,
			organizationId,
			topK: searchTopK,
			excludeDocumentChunks: true,
			minSimilarity: similarityThreshold,
			contextIds,
		});
		const searchResults = await withoutConfidentialTranscripts(
			allSearchResults,
			projectId,
		);

		if (searchResults.length === 0) {
			logger.info("[Retrieval] No similar contexts found");
			return applySummary([]);
		}

		logger.info(
			`[Retrieval] Found ${searchResults.length} similar contexts`,
		);

		const hydrated = await hydrateProjectContextHits({
			hits: searchResults,
			projectId,
			userId,
			organizationId,
			...(options.scopeHydratedContext || options.chatSources || selected
				? { lookup: "project-scoped-batch" }
				: {}),
		});
		// Never send superseded index text to the reranker, even when
		// the caller did not request excerpts in the final response.
		const rerank = ragSettings.enableReranking && !options.skipRerank;
		const verifiedHits:
			| Array<{ contextId: string; content: string }>
			| undefined =
			rerank && (options.chatSources || selected) ? [] : undefined;
		const passagesById = new Map<
			string,
			Array<{ content: string; score: number; chunkIndex?: number }>
		>();
		for (const result of searchResults) {
			if (
				(options.includeMatchedPassages || verifiedHits) &&
				result.content?.trim()
			) {
				const passages = passagesById.get(result.contextId) ?? [];
				if (!passages.some((p) => p.content === result.content)) {
					passages.push({
						content: result.content,
						score: result.score,
						...(result.chunkIndex !== undefined
							? { chunkIndex: result.chunkIndex }
							: {}),
					});
				}
				passagesById.set(result.contextId, passages);
			}
		}

		for (const passages of passagesById.values()) {
			passages.sort(
				(a, b) =>
					(a.chunkIndex ?? Number.POSITIVE_INFINITY) -
					(b.chunkIndex ?? Number.POSITIVE_INFINITY),
			);
		}

		const contexts: RetrievedContext[] = [];
		for (const { hit, context } of hydrated) {
			if (!context) {
				continue;
			}

			// Vector payloads nominate candidates, never source membership.
			// Both child keys below come from the scoped relational reads.
			const parent = hit.conversationBundleId
				? (context.metadata as Record<string, unknown> | null)
						?.parentContextId
				: context.pageParent;
			if (
				selected &&
				!selected.has(context.id) &&
				!(typeof parent === "string" && selected.has(parent))
			) {
				continue;
			}

			// Effective type labels for LLM awareness:
			// - Code analysis stored as TEXT → label as CODE_ANALYSIS
			// - Teams/Slack/Notion/Confluence integrations stored as INTEGRATION → label with provider
			const meta = context.metadata as Record<string, unknown> | null;
			const effectiveType = resolveEffectiveContextType(
				context.type,
				meta,
			);

			const candidates = passagesById.get(hit.contextId) ?? [];
			const matchedPassages =
				candidates.length && (options.chatSources || selected)
					? await currentChatPassages(
							context.content,
							candidates,
							hit.type,
							context.originalFilename ||
								hit.filename ||
								context.id,
						)
					: candidates;
			for (const { content } of matchedPassages) {
				verifiedHits?.push({ contextId: context.id, content });
			}
			contexts.push({
				id: context.id,
				...(options.chatSources
					? {
							chatSource: hit.conversationBundleId
								? // The bundle reader overwrites parentContextId with its relational FK.
									typeof meta?.parentContextId === "string"
									? {
											id: meta.parentContextId,
											child: "bundle" as const,
										}
									: undefined
								: context.pageParent
									? {
											id: context.pageParent,
											child: "page" as const,
										}
									: {
											id: context.id,
											updatedAt:
												context.updatedAt?.toISOString(),
										},
						}
					: {}),
				...(options.includeMatchedPassages ? { matchedPassages } : {}),
				type: effectiveType,
				content: context.content,
				score: hit.score,
				metadata: meta ?? undefined,
				filename: context.originalFilename || undefined,
				sourceUrl: context.sourceUrl || undefined,
				sourceTitle: context.sourceTitle || undefined,
				sourcePath: context.sourcePath || undefined,
				sourceType: context.sourceType ?? undefined,
				aiInstructions: context.aiInstructions ?? undefined,
			});
		}

		// Enrich code contexts with live repository role tags
		const enrichedContexts = await enrichContextsWithRoleTags(
			contexts,
			projectId,
		);

		const rerankTopK = ragSettings.rerankTopK ?? 10;
		const resultLimit = diversify
			? options.skipRerank
				? maxContexts
				: Math.min(maxContexts, rerankTopK)
			: rerankTopK;
		const finalContexts = await selectProjectContexts({
			contexts: enrichedContexts,
			hits: verifiedHits ?? searchResults,
			query,
			limit: resultLimit,
			enabled: rerank,
			provider: ragSettings.rerankerProvider as RerankerProviderType,
			tenant: { userId, organizationId, projectId },
		});

		logger.info(
			`[Retrieval] Returning ${finalContexts.length} contexts for project ${projectId}`,
		);

		return applySummary(finalContexts);
	} catch (error) {
		// A stop from the caller's dispatch guard (a stopped chat turn)
		// leaves as it is; anything else keeps its cause, so a stop the guard
		// cannot recognise here is still findable on it.
		rethrowIfDispatchStopped(error);
		logger.error(`[Retrieval] Failed to retrieve contexts: ${error}`);
		throw new Error(
			`Failed to retrieve project contexts: ${error instanceof Error ? error.message : "Unknown error"}`,
			{ cause: error },
		);
	}
}

const PROJECT_CONTEXT_HEADER = `<project_context>
The following context was retrieved from the project's knowledge base. Use this information to inform your response.

It is a similarity-ranked SAMPLE, not a complete or date-ordered listing: retrieval has
no date dimension, so absence from this set is not evidence that a document does not
exist, and the newest item here is not necessarily the most recent one on record
(Fizzy #2473). For "what happened on <date>" questions, use a date-filtered tool.`;

/**
 * Format retrieved contexts for injection into LLM prompts
 *
 * @param contexts - Retrieved contexts
 * @returns Formatted string for prompt injection
 */
export function formatContextsForPrompt(contexts: RetrievedContext[]): string {
	if (contexts.length === 0) {
		return "";
	}
	const formattedContexts = contexts.map((ctx, index) => {
		const source = projectContextSourceName(ctx, index);
		const roleTag = ctx.metadata?.roleTag as string | undefined;
		const tagPrefix = roleTag ? `${roleTag}: ` : "";
		// User-declared type label (Fizzy #1888) leads the parenthetical so
		// the model reads the source's ROLE before its system type. The
		// system type stays for downstream type-aware behaviour.
		const typePart = ctx.sourceType
			? `${ctx.sourceType}, ${ctx.type}`
			: ctx.type;
		// AI guidance renders as a quoted directive directly under the
		// header — adjacent to the content it governs, visually distinct
		// from it. Absent when unset, so headers stay byte-identical.
		const guidance = ctx.aiInstructions
			? `\n> Source guidance: ${ctx.aiInstructions}`
			: "";
		return `--- ${tagPrefix}${source} (${typePart}, relevance: ${(ctx.score * 100).toFixed(1)}%) ---${guidance}\n${ctx.content}`;
	});

	return `${PROJECT_CONTEXT_HEADER}

${formattedContexts.join("\n\n")}
</project_context>
`.trim();
}

interface PassagePromptOptions {
	maxChars: number;
	fullSourceNote?: (sourceId: string) => string;
	sourceNotes?: ReadonlyMap<string, string>;
}

/** Return the rendered prefix of sources so tool citations match the prompt. */
export function packContextPassagesForPrompt(
	contexts: RetrievedContext[],
	options: PassagePromptOptions,
) {
	if (contexts.length === 0) {
		return { context: "", chunkCount: 0 };
	}
	const closing = "\n</project_context>";
	const packed = compactProjectContextPassages(
		contexts,
		PROJECT_CONTEXT_HEADER,
		(row) =>
			contextMetaHeader(row) + (options.sourceNotes?.get(row.id) ?? ""),
		{
			maxChars: options.maxChars - closing.length,
			fullSourceNote: options.fullSourceNote ?? (() => "Excerpts only."),
		},
	);
	return {
		context: packed.context.startsWith("<project_context>")
			? packed.context + closing
			: packed.context,
		chunkCount: packed.chunkCount,
	};
}

/** Format matched passages within a prompt character budget. */
export function formatContextPassagesForPrompt(
	contexts: RetrievedContext[],
	options: PassagePromptOptions,
): string {
	return packContextPassagesForPrompt(contexts, options).context;
}

/**
 * Per-item metadata header for callers that render retrieved contexts with
 * their own templates instead of {@link formatContextsForPrompt} (Fizzy
 * #1888) — direct-chat RAG, weave delegations, editor-side document
 * generation, unified search. Returns "" when the context carries no
 * label/guidance so those templates stay byte-identical for unannotated
 * sources.
 */
export function contextMetaHeader(ctx: {
	sourceType?: string | null;
	aiInstructions?: string | null;
	metadata?: Record<string, unknown> | null;
}): string {
	const role =
		typeof ctx.metadata?.roleTag === "string" &&
		ctx.metadata.roleTag.trim().length > 0
			? ctx.metadata.roleTag.trim()
			: null;

	const lines = [
		role ? `[Repository role: ${role}]` : null,
		ctx.sourceType ? `[Source type: ${ctx.sourceType}]` : null,
		ctx.aiInstructions ? `[Source guidance: ${ctx.aiInstructions}]` : null,
	].filter((line): line is string => line !== null);
	return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

export interface RoleTagMaps {
	byIntegrationId: Map<string, string>;
	byRepoKey: Map<string, string>;
}

/**
 * Resolve the role tag for a single chunk candidate from precomputed role tag maps.
 */
export function resolveRoleTag(
	maps: RoleTagMaps,
	target: {
		repositoryIntegrationId?: string | null;
		repo?: string | null;
	},
): string | undefined {
	if (target.repositoryIntegrationId) {
		const tag = maps.byIntegrationId.get(target.repositoryIntegrationId);
		if (tag) {
			return tag;
		}
	}
	if (target.repo) {
		return maps.byRepoKey.get(target.repo.toLowerCase());
	}
	return undefined;
}

/**
 * Fetch repository integrations for a project and build lookup maps for role tags.
 * Includes all connections regardless of temporary health status so attribution remains stable.
 */
export async function getProjectRoleTagMaps(
	projectId: string,
): Promise<RoleTagMaps> {
	const repoIntegrations = await db.projectRepositoryIntegration.findMany({
		where: { projectId },
		select: {
			id: true,
			repositoryOwner: true,
			repositoryName: true,
			roleTag: true,
		},
	});

	const byIntegrationId = new Map<string, string>();
	const byRepoKey = new Map<string, string>();
	for (const integ of repoIntegrations) {
		if (integ.roleTag) {
			byIntegrationId.set(integ.id, integ.roleTag);
			const repoKey = `${integ.repositoryOwner.toLowerCase()}/${integ.repositoryName.toLowerCase()}`;
			byRepoKey.set(repoKey, integ.roleTag);
		}
	}

	return { byIntegrationId, byRepoKey };
}

function isCodeContext(ctx: {
	type: string;
	metadata?: Record<string, unknown> | null;
}): boolean {
	return (
		ctx.type === "CODE_FILE" ||
		ctx.type === "CODE_FILE_SUMMARY" ||
		ctx.metadata?.provider === "CODE_ANALYSIS"
	);
}

/**
 * Enrich retrieved contexts with live repository role tags (scoped by projectId).
 *
 * Live database lookup (byIntegrationId primary, byRepoKey fallback) takes
 * precedence over static metadata snapshots. Non-code searches skip DB lookups ($0 overhead).
 */
export async function enrichContextsWithRoleTags(
	contexts: RetrievedContext[],
	projectId: string,
): Promise<RetrievedContext[]> {
	if (contexts.length === 0) {
		return contexts;
	}

	// Defer querying repo integrations until we confirm candidate chunks include code resources.
	// NON-code searches (PRDs, transcripts, notes) skip this query to avoid unnecessary DB lookups.
	if (!contexts.some(isCodeContext)) {
		return contexts;
	}

	const roleTagMaps = await getProjectRoleTagMaps(projectId);

	return contexts.map((ctx) => {
		if (!isCodeContext(ctx)) {
			return ctx;
		}
		const meta = (ctx.metadata as Record<string, unknown> | null) ?? {};
		const resolvedRoleTag = resolveRoleTag(roleTagMaps, {
			repositoryIntegrationId: meta.repositoryIntegrationId as
				| string
				| undefined,
			repo: meta.repo as string | undefined,
		});

		if (!resolvedRoleTag) {
			return ctx;
		}

		return {
			...ctx,
			metadata: {
				...meta,
				roleTag: resolvedRoleTag,
			},
		};
	});
}
