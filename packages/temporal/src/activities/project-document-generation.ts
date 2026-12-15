/**
 * Activities for Project Document Generation Workflow
 *
 * These activities handle the actual work of document generation:
 * - RAG context retrieval from Qdrant
 * - Document generation via LangGraph agent
 * - Database operations
 * - Version management
 */

import { randomUUID } from "node:crypto";
import { Client, type StreamMode } from "@langchain/langgraph-sdk";
import {
	type DocumentSection,
	getDocumentSections,
	getMarkdownFormattingRulesPrompt,
	getProposalForbiddenSections,
	getProposalVendorSectionInstructions,
	getProposalVendorSectionReminder,
	PRD_FORBIDDEN_SECTIONS,
	validateDocument,
} from "@repo/agent-prompts";
import {
	type DocumentType,
	defuseVendorContextMarker,
	hasProjectContextEntries,
	hasVendorContextEntries,
} from "@repo/agent-types";
import {
	DEFAULT_BASE_URLS,
	embed,
	getAIEmbeddingModelWithMetadata,
	getAIModelWithMetadata,
	getSystemEmbeddingRAGProviderConfig,
	logEmbeddingUsageAsync,
	logModelUsageAsync,
	readTokenCount,
	streamText,
} from "@repo/ai";
import { AI_CALL_PURPOSES } from "@repo/ai/lib/call-purpose";
import { runWithAiCallPurpose } from "@repo/ai/lib/call-purpose-context";
import { chatGptPlanExhaustedError } from "@repo/ai/lib/chatgpt-plan/exhaustion-breaker";
import { isAiImpersonatedRequest } from "@repo/ai/lib/chatgpt-plan/interactive-context";
import {
	aiApiFallbackApproved,
	currentAiJobType,
} from "@repo/ai/lib/job-context";
import {
	computeMaxOutputTokenBudget,
	computeScaledOutputTokenBudget,
	DOCUMENT_GENERATION_FALLBACK_CEILING,
} from "@repo/ai/lib/output-token-budget";
import {
	isTextContentType,
	loadSkillBundle,
	readSkillFile,
	type SkillContext,
} from "@repo/ai/skills";
import {
	type BulkRunKind,
	type BulkRunResumeOf,
	bulkRunApiResumeWorkflowId,
	bulkRunResumeWorkflowId,
	claimLiveAttempt,
	clearLiveContent,
	type DocumentGenerationOutcome,
	db,
	emitDocumentGenerationNotification,
	type GenerationDependencies,
	GenerationDependencyProjectNotFoundError,
	type GenerationRunStartOutcome,
	getProjectRagSettings,
	hasProjectAccess,
	isFeatureEnabled,
	listEmbeddedDocumentsForSweep,
	markDocumentGenerationFailed,
	markDocumentGenerationRunning,
	markLivePreviewStopped,
	markPlannedOverviewFieldsForPrompt,
	type Prisma,
	type ProjectDocumentType,
	recordAuditDurable,
	resolveGenerationDependencies,
	resolveProjectAccess,
	setDocumentGenerationQueueReason,
	writeLiveSections,
} from "@repo/database";
import { stripOverviewPlannedMarker } from "@repo/database/src/project-overview-prompt-marking";
import {
	applyContextSummary,
	buildDocumentRetrievalQuery,
	deleteStaleDocumentEmbeddingChunks,
	embedProjectDocument,
	enrichContextsWithRoleTags,
	extractBaseContextId,
	generateContentHash,
	listCodebaseOverviewForSpec,
	type RerankerProviderType,
	type RetrievedContext,
	reembedProjectDocument,
	SUMMARY_CONTEXT_TYPE,
	searchDesignSystemCode,
	selectProjectContexts,
} from "@repo/rag";
import {
	hydrateProjectContextHits,
	searchProjectContextHits,
	withoutConfidentialTranscripts,
} from "@repo/rag/lib/project-contexts/search-hits";
import { documentTypeLabel } from "@repo/utils/document-type-catalog";
import { countDocumentWords } from "@repo/utils/document-word-count";
import {
	hasVisualSlots,
	preserveVisualSlots,
} from "@repo/utils/glossy/visual-slots";
import {
	findPromptAgentTarget,
	PROPOSAL_CLIENT_MAIN_AGENT_KEY,
} from "@repo/utils/prompt-action-catalog";
import { completedSections } from "@repo/utils/proposal-artifact/live-sections";
import { preserveVisualMarkers } from "@repo/utils/proposal-artifact/visual-identity";
import { normalizeQuoteArtifacts } from "@repo/utils/quote-artifacts";
import { emitDocumentChange } from "@repo/utils/realtime-emit";
import { fenceUntrusted } from "@repo/utils/untrusted-fence";
import { ApplicationFailure, Context, heartbeat } from "@temporalio/activity";
import {
	retrieveCompanyContextEntries,
	retrieveCompanyContextSourcedEntries,
} from "../lib/company-context-retrieval";
import { runDecisionPrecheck } from "../lib/decision-precheck";
import { contentIdentity } from "../lib/proposal-artifact/content-identity";
import {
	buildEchoGuard,
	buildSettledDecisionsBlock,
	checkEcho,
	echoedStableKeys,
	joinSettledDecisions,
	RESPONSE_ECHOED_MESSAGE,
	type ResponseEchoGuard,
	type ResponseEchoResult,
	type SettledDecisionsBlock,
} from "../lib/proposal-artifact/settled-decisions";
import {
	type CreatedDocumentVersion,
	DOCUMENT_GENERATION_STALE,
	PROPOSAL_PROMPT_NOT_BOUND,
	type ProjectContextsWithManifest,
	type ProposalArtifactGenerationOptions,
	type ProposalLiveRunGuard,
	type ProposalRetrievalSource,
	proposalSourceFingerprint,
	RESPONSE_ECHOED,
} from "../lib/proposal-artifact/types";
import { buildRetrievedContextBlock } from "../lib/retrieved-context-block";
import {
	documentsHeldByBulkRunWhere,
	nextBulkRunResumeWorkflowId,
} from "./bulk-run-pause";
import { withHeartbeatTicker } from "./lib/activity-liveness";
import { activityLogger } from "./lib/activity-logger";
import { findPlanExhausted } from "./lib/chatgpt-plan-refusal";
import { sharedPlansSpentError } from "./lib/chatgpt-plan-shared-spent";
import { withFallbackResearchNotice } from "./lib/fallback-research-notice";
import {
	type BackgroundJobStepStatus,
	JOB_STEPS,
	jobComplete,
	jobEnsure,
	jobFail,
	jobStep,
	seedJobSteps,
} from "./lib/job-progress";
import {
	assertFallbackTimeLeft,
	collectText,
	FALLBACK_CANCELLED_MESSAGE,
	FallbackBound,
	type ProposalAttemptBudget,
	ProposalStreamLimits,
	proposalAttemptBudget,
} from "./lib/proposal-generation-bounds";
import { ResearchProgressKeepalive } from "./lib/research-progress-keepalive";

// =============================================================================
// Agent Skills resolution
// =============================================================================

/**
 * Map document types (lowercase, agent-side) to the skill slug that should be
 * eager-inlined into the prompt and have its tools (write_document_asset)
 * bound on the agent. Empty map entries are fine — documents without a bound
 * skill behave exactly as before.
 */
const DOCUMENT_TYPE_SKILL_SLUGS: Record<string, string> = {
	architecture: "architecture-diagram",
};

/** Max size of a text asset that we eager-inline into the prompt. */
const EAGER_SKILL_FILE_MAX_BYTES = 32 * 1024;

async function resolveActiveSkillForDocumentType(
	documentType: string,
	ctx: SkillContext,
): Promise<
	| {
			slug: string;
			skillMd: string;
			files: Array<{
				path: string;
				contentType: string;
				body: string;
			}>;
	  }
	| undefined
> {
	const slug = DOCUMENT_TYPE_SKILL_SLUGS[documentType];
	if (!slug) {
		return undefined;
	}

	try {
		const bundle = await loadSkillBundle(slug, ctx);

		const inlineCandidates = bundle.files.filter(
			(f) =>
				f.sizeBytes <= EAGER_SKILL_FILE_MAX_BYTES &&
				isTextContentType(f.contentType),
		);

		const files = await Promise.all(
			inlineCandidates.map(async (f) => {
				const content = await readSkillFile(slug, f.path, ctx);
				return {
					path: f.path,
					contentType: f.contentType,
					body: content.data,
				};
			}),
		);

		return {
			slug: bundle.slug,
			skillMd: bundle.skillMd,
			files,
		};
	} catch (error) {
		activityLogger.warn(
			`[Skills] Failed to load active skill "${slug}" for documentType "${documentType}"; falling back to prompt without skill`,
			{ error },
		);
		return undefined;
	}
}

/**
 * Safe heartbeat wrapper that handles non-activity contexts gracefully
 *
 * Unlike direct heartbeat() calls, this won't throw when invoked outside
 * a Temporal activity context (e.g., during unit tests).
 */
function safeHeartbeat(details?: unknown): void {
	try {
		heartbeat(details);
	} catch (_error) {
		// Not in an activity context (e.g., during testing)
		// Silently ignore - this is expected behavior for non-activity contexts
	}
}

// Document retrieval intent queries and normalization are shared across
// Temporal activities and API procedures. See @repo/rag for the canonical source.
// Import: buildDocumentRetrievalQuery (combines intent + user prompt)

interface RetrieveProjectContextsParams {
	projectId: string;
	userId: string;
	organizationId?: string;
	documentType: string;
	userCustomPrompt?: string;
	limit?: number;
	/**
	 * A project context row to leave out of this run's results.
	 *
	 * Used when the caller is already delivering that row's text to the model
	 * directly — source content the user supplied moments before the run — so
	 * the same words must not also arrive through similarity search (R29).
	 *
	 * The filter lives inside this activity because the strings it returns
	 * carry no identifiers, so a caller has nothing to post-filter on.
	 */
	excludeContextId?: string;
	/**
	 * Also report where each string came from (Fizzy #2946): the result is
	 * then `{ contexts, manifest }`, the same strings plus one manifest entry
	 * per string, in order. Only a coordinated Proposal asks; every other
	 * caller gets `string[]` exactly as before.
	 */
	includeSourceManifest?: boolean;
}

/** Where one retrieval string came from, before it is fingerprinted. */
type RetrievalSourceDescription = Omit<ProposalRetrievalSource, "fingerprint">;

/**
 * One retrieval string beside where it came from. Described on demand: only
 * a caller that asked for the manifest reads it, so every other caller does
 * exactly the work it did before.
 */
interface SourcedContext {
	text: string;
	describe: () => RetrievalSourceDescription;
}

/** A string no row stands for. */
const OTHER_SOURCE: RetrievalSourceDescription = {
	kind: "other",
	id: null,
	contextType: null,
	title: null,
	sourceName: null,
};

/**
 * Where a retrieved context came from: the injected project summary, a
 * conversation bundle (whose id is not a context row's), or a project
 * context row with its type.
 */
function describeRetrievedContext(
	context: RetrievedContext,
	bundleIds: ReadonlySet<string>,
): RetrievalSourceDescription {
	const title =
		context.sourceTitle || context.filename || context.sourcePath || null;
	if (
		context.type === SUMMARY_CONTEXT_TYPE &&
		context.metadata?.isSummary === true
	) {
		return { ...OTHER_SOURCE, kind: "summary", title };
	}
	if (bundleIds.has(context.id)) {
		return { ...OTHER_SOURCE, title };
	}
	const parentContextId = context.metadata?.parentContextId;
	return {
		kind: "projectContext",
		// URL-page evidence belongs to the parent context source in the manifest.
		id: typeof parentContextId === "string" ? parentContextId : context.id,
		contextType: context.type,
		title,
		sourceName: null,
	};
}

/**
 * The style material a DESIGN_SYSTEM document is written from (Fizzy #2611):
 * targeted code-index excerpts of theme, token, CSS-variable, Tailwind and font
 * files, fenced as untrusted repository code. Only while the prototype sandbox
 * is on for the organization; every other document type, and DESIGN_SYSTEM
 * with the flag off, retrieves exactly what it did before.
 */
async function designSystemCodeContexts(input: {
	documentType: string;
	projectId: string;
	userId: string;
	organizationId?: string;
}): Promise<SourcedContext[]> {
	if (
		input.documentType !== "DESIGN_SYSTEM" ||
		!input.organizationId ||
		!(await isFeatureEnabled("PROTOTYPE_SANDBOX", input.organizationId))
	) {
		return [];
	}
	const excerpts = await searchDesignSystemCode({
		projectId: input.projectId,
		userId: input.userId,
		organizationId: input.organizationId,
	});
	return excerpts.map((excerpt) => ({
		text: fenceUntrusted(
			"repository_code",
			{ path: excerpt.filePath.replace(/"/g, "") },
			excerpt.content,
		),
		describe: () => ({ ...OTHER_SOURCE, title: excerpt.filePath }),
	}));
}

/**
 * Retrieve relevant project contexts from Qdrant using Hybrid Query Expansion
 *
 * Combines enterprise-grade intent queries with user custom instructions
 * to maximize RAG retrieval accuracy.
 *
 * For Proposal and Business Case, the organization's company context follows
 * the project's entries, each marked as vendor material (Fizzy #2719). It is
 * appended here, once the project retrieval returns, so it follows every exit
 * that returns — the no-hits early return included — and every workflow that
 * generates these documents picks it up without a new activity command. The
 * two retrievals run side by side: the company half reads nothing the
 * project half returns. See `retrieveCompanyContextEntries` for who gets it
 * and whose. A project retrieval that throws still fails the activity; a
 * company-side failure never does. The strings carry no other label, so the
 * marker is the only one: a project entry carrying it is defused before it
 * leaves.
 *
 * With `includeSourceManifest` the result is `{ contexts, manifest }`: the
 * same strings, plus where each came from (Fizzy #2946), fingerprinted on the
 * final string so a reader can check an entry still describes the string at
 * its position. Without it, `string[]`, exactly as before.
 */
export function retrieveProjectContexts(
	params: RetrieveProjectContextsParams & { includeSourceManifest: true },
): Promise<ProjectContextsWithManifest>;
export function retrieveProjectContexts(
	params: RetrieveProjectContextsParams & { includeSourceManifest?: false },
): Promise<string[]>;
export function retrieveProjectContexts(
	params: RetrieveProjectContextsParams,
): Promise<string[] | ProjectContextsWithManifest>;
export async function retrieveProjectContexts(
	params: RetrieveProjectContextsParams,
): Promise<string[] | ProjectContextsWithManifest> {
	const withManifest = params.includeSourceManifest === true;
	const company = {
		projectId: params.projectId,
		userId: params.userId,
		documentType: params.documentType,
	};
	const [projectEntries, vendorEntries] = await Promise.all([
		// Only company entries may carry the vendor marker: an exact copy in
		// the project's own text is rewritten, so it cannot pass for vendor
		// material.
		retrieveProjectContextEntries(params).then((entries) =>
			entries.map((entry) => ({
				...entry,
				text: defuseVendorContextMarker(entry.text),
			})),
		),
		// Never rejects: a company-side failure yields no entries. The
		// source ids are read only for a caller that asked for them.
		withManifest
			? retrieveCompanyContextSourcedEntries(company).then((entries) =>
					entries.map(
						(entry): SourcedContext => ({
							text: entry.text,
							describe: () => ({
								kind: "company",
								id: entry.sourceId,
								contextType: null,
								title: entry.sourceName,
								sourceName: entry.sourceName,
							}),
						}),
					),
				)
			: retrieveCompanyContextEntries(company).then((texts) =>
					texts.map(
						(text): SourcedContext => ({
							text,
							describe: () => OTHER_SOURCE,
						}),
					),
				),
	]);
	const entries =
		vendorEntries.length > 0
			? [...projectEntries, ...vendorEntries]
			: projectEntries;
	const contexts = entries.map((entry) => entry.text);
	if (!withManifest) {
		return contexts;
	}
	return {
		contexts,
		manifest: entries.map((entry) => ({
			...entry.describe(),
			fingerprint: proposalSourceFingerprint(entry.text),
		})),
	};
}

async function retrieveProjectContextEntries(
	params: RetrieveProjectContextsParams,
): Promise<SourcedContext[]> {
	const {
		projectId,
		userId,
		organizationId,
		documentType,
		userCustomPrompt,
		limit,
		excludeContextId,
	} = params;

	const startTime = Date.now();

	// Get project-specific RAG settings for retrieval configuration
	const ragSettings = await getProjectRagSettings(projectId);
	const retrieveCount = limit ?? ragSettings.topK ?? 10;
	const similarityThreshold = ragSettings.similarityThreshold ?? 0.5;
	const enableReranking = ragSettings.enableReranking ?? true;
	const rerankTopK = ragSettings.rerankTopK ?? 10;
	const rerankerProvider = (ragSettings.rerankerProvider ??
		"cross-encoder") as RerankerProviderType;

	activityLogger.info("Retrieving project contexts", {
		projectId,
		documentType,
		hasCustomPrompt: !!userCustomPrompt,
		retrieveCount,
		similarityThreshold,
	});

	try {
		// Send initial heartbeat to indicate activity has started
		safeHeartbeat({
			phase: "retrieving_contexts",
			message: "Retrieving relevant project contexts from RAG",
			progress: 10,
		});

		// Use centralized single entry point for embedding model access
		const {
			model: embeddingModel,
			metadata,
			trackUsage,
		} = await getAIEmbeddingModelWithMetadata({
			userId,
			organizationId,
			projectId,
			featureKey: "document-generation",
		});

		activityLogger.info("Resolved embedding model for RAG query", {
			modelName: metadata.modelString,
			modelProvider: metadata.provider,
		});

		// Track usage (fire-and-forget)
		trackUsage();

		// Build the search query using shared intent map + user prompt
		const finalSearchQuery = buildDocumentRetrievalQuery(
			documentType,
			userCustomPrompt,
		);

		activityLogger.debug("Using hybrid query expansion for RAG retrieval", {
			documentType,
			customPromptLength: userCustomPrompt?.length || 0,
			finalQueryLength: finalSearchQuery.length,
		});

		let queryEmbedding: number[] = [];
		const hits = await searchProjectContextHits({
			query: finalSearchQuery,
			embedQuery: async (boundedQuery) => {
				// Generate embedding for the query using configured model
				const embeddingStart = Date.now();
				const { embedding, usage } = await runWithAiCallPurpose(
					AI_CALL_PURPOSES.projectRetrievalEmbedding,
					() =>
						embed({
							model: embeddingModel,
							value: boundedQuery,
						}),
				);
				logEmbeddingUsageAsync({
					context: { userId, organizationId },
					metadata,
					usageTokens: usage.tokens,
					latencyMs: Date.now() - embeddingStart,
				});

				// Send heartbeat after embedding generation
				safeHeartbeat({
					phase: "embedding_query",
					message: "Generated embedding for RAG query",
					progress: 15,
				});

				queryEmbedding = embedding;
				return embedding;
			},
			projectId,
			userId,
			organizationId,
			topK: retrieveCount,
			excludeDocumentChunks: true,
			minSimilarity: similarityThreshold,
		});
		// A confidential series' transcript and every Parlume transcript stay
		// out of a generated document, as they do in the main retrieval path.
		const results = await withoutConfidentialTranscripts(hits, projectId);

		// Diagnostic: pin down WHY retrieval can return nothing for a context
		// that is embedded (Business Case QA, AC-4). The query vector dimension
		// vs. the stored vectors, the tenant scope, and the raw hit count
		// together distinguish a dimension/collection mismatch from a threshold
		// miss from an empty collection — the signals that were missing when
		// triaging the "context not incorporated" report.
		activityLogger.info("RAG retrieval result", {
			projectId,
			organizationId: organizationId ?? null,
			queryEmbeddingDimensions: queryEmbedding.length,
			minimumSemanticSimilarity: similarityThreshold,
			scoreKind: "hybrid RRF ranks or dense similarity after fallback",
			rawResultCount: hits.length,
			confidentialTranscriptHits: hits.length - results.length,
			topScores: results.slice(0, 5).map((r) => r.score),
		});

		// Fetch actual content from database using contextIds
		// Note: Qdrant stores chunk IDs like "contextId-chunk-0" but DB has original "contextId"
		// Get unique base context IDs for database query (uses extractBaseContextId from @repo/rag)
		const rawContextIds = results.map((r) => r.contextId);
		// Drop the caller-excluded row here, on the BASE id, and nowhere else.
		//
		// This is the last point at which identifiers exist at all: below, the
		// contexts collapse to content strings and the function returns
		// `string[]`. It is also the only point at which the id is in a form
		// that can match — Qdrant payloads carry the CHUNK id
		// (`<contextId>-chunk-N`, written by auto-embed), so an exact-match
		// exclusion pushed down into the vector query would filter an unchunked
		// row and silently miss every chunk of a chunked one, which is the
		// common case for a long paste. `extractBaseContextId` has already
		// normalized that away here.
		const baseContextIds = [
			...new Set(rawContextIds.map(extractBaseContextId)),
		].filter((id) => id !== excludeContextId);

		if (excludeContextId) {
			activityLogger.debug(
				"Excluding a context from this run's retrieval",
				{
					projectId,
					excludeContextId,
					remainingContextIds: baseContextIds.length,
				},
			);
		}

		if (baseContextIds.length === 0) {
			activityLogger.info("No contexts found for RAG retrieval", {
				projectId,
			});
			const summaryOnly = await applyContextSummary([], {
				projectId,
				userId,
				organizationId,
			});
			return summaryOnly.map((c) => ({
				text: c.content,
				describe: () => describeRetrievedContext(c, new Set()),
			}));
		}

		activityLogger.debug("Fetching contexts from database", {
			rawContextIdsCount: rawContextIds.length,
			uniqueBaseContextIdsCount: baseContextIds.length,
			sampleRawIds: rawContextIds.slice(0, 3),
			sampleBaseIds: baseContextIds.slice(0, 3),
		});

		const normalizedHits = results
			.map((hit) => ({
				...hit,
				contextId: extractBaseContextId(hit.contextId),
			}))
			.filter((hit) => hit.contextId !== excludeContextId);
		const hydrated = await hydrateProjectContextHits({
			hits: normalizedHits,
			projectId,
			userId,
			organizationId,
			lookup: "batch",
		});
		const bundleIds = new Set(
			normalizedHits.flatMap((hit) =>
				hit.conversationBundleId ? [hit.conversationBundleId] : [],
			),
		);
		const resolved = hydrated.filter((item) => item.context !== null);
		activityLogger.debug("Database query results", {
			requestedCount: baseContextIds.length,
			foundCount: resolved.length,
			bundleCount: bundleIds.size,
		});
		if (resolved.length < baseContextIds.length) {
			activityLogger.warn("RAG hits with no context row were dropped", {
				projectId,
				hitCount: baseContextIds.length,
				resolvedCount: resolved.length,
				sampleDroppedIds: hydrated
					.filter((item) => !item.context)
					.map(({ hit }) => hit.contextId)
					.slice(0, 3),
			});
		}
		const retrievedContexts: RetrievedContext[] = [];
		for (const { hit, context: ctx } of resolved) {
			if (!ctx) {
				continue;
			}
			retrievedContexts.push({
				id: ctx.id,
				type: ctx.type,
				content: ctx.content,
				score: hit.score,
				metadata: ctx.metadata as Record<string, unknown> | undefined,
				filename: ctx.originalFilename || undefined,
				sourceUrl: ctx.sourceUrl || undefined,
				sourceTitle: ctx.sourceTitle || undefined,
				sourceType: ctx.sourceType ?? undefined,
				aiInstructions: ctx.aiInstructions ?? undefined,
			});
		}

		const finalContexts = await selectProjectContexts({
			contexts: retrievedContexts,
			hits: results.map((hit) => ({
				...hit,
				contextId: extractBaseContextId(hit.contextId),
			})),
			query: finalSearchQuery,
			limit: rerankTopK,
			enabled: enableReranking,
			provider: rerankerProvider,
			tenant: { userId, organizationId, projectId },
		});

		// Enrich code contexts with live repository role tags
		const enrichedContexts = await enrichContextsWithRoleTags(
			finalContexts,
			projectId,
		);

		// When Context Summarization is on, the compressed summary replaces the
		// older raw context it covers and is prepended as background.
		const withSummary = await applyContextSummary(enrichedContexts, {
			projectId,
			userId,
			organizationId,
		});

		// A bundle's envelope carries the bundle's own id, never a context
		// row's: what tells a conversation from a row in the manifest.
		const sourcedContents = withSummary.map((c): SourcedContext => {
			let content = c.content;
			if (c.sourceType || c.aiInstructions) {
				const header = [
					c.sourceType ? `[Source type: ${c.sourceType}]` : null,
					c.aiInstructions
						? `[Source guidance: ${c.aiInstructions}]`
						: null,
				]
					.filter((line): line is string => line !== null)
					.join("\n");
				content = `${header}\n${content}`;
			}
			const roleTag = c.metadata?.roleTag as string | undefined;
			if (roleTag) {
				const source =
					c.sourcePath ||
					c.sourceTitle ||
					c.filename ||
					c.sourceUrl ||
					"Codebase";
				content = `--- ${roleTag}: ${source} ---\n${content}`;
			}
			return {
				text: content,
				describe: () => describeRetrievedContext(c, bundleIds),
			};
		});

		sourcedContents.push(
			...(await designSystemCodeContexts({
				documentType,
				projectId,
				userId,
				organizationId,
			})),
		);

		const repoOverview = await listCodebaseOverviewForSpec(
			projectId,
			userId,
		);
		if (repoOverview) {
			sourcedContents.unshift({
				text: repoOverview,
				describe: () => OTHER_SOURCE,
			});
		}
		const contextContents = sourcedContents.map((entry) => entry.text);
		const duration = Date.now() - startTime;
		const totalContextLength = contextContents.reduce(
			(sum, c) => sum + c.length,
			0,
		);

		activityLogger.info("Project contexts retrieved successfully", {
			projectId,
			contextCount: contextContents.length,
			totalContextLength,
			avgContextLength:
				contextContents.length > 0
					? Math.round(totalContextLength / contextContents.length)
					: 0,
			durationMs: duration,
			durationSeconds: (duration / 1000).toFixed(2),
		});

		return sourcedContents;
	} catch (error) {
		const duration = Date.now() - startTime;
		activityLogger.error("Failed to retrieve project contexts", error, {
			projectId,
			documentType,
			durationMs: duration,
		});
		throw error;
	}
}

// =============================================================================
// Proposal artifact: pinned prompt and live sections (Fizzy #2801)
// =============================================================================

/**
 * The stream modes an artifact-mode run asks for: the final document from
 * `values`, as always, and the agent's cumulative previews from `updates`.
 */
const LIVE_SECTIONS_STREAM_MODES: StreamMode[] = ["values", "updates"];

/**
 * At most one live write per this many milliseconds. The agent takes seconds
 * to write a section, so each one still reaches the page within a few seconds
 * of the next heading starting.
 */
const LIVE_SECTIONS_WRITE_INTERVAL_MS = 1_500;

/**
 * `userName` of the `document_change` nudge a live write sends. The schema
 * requires one and no person made the change; the page only refetches on the
 * event, so the nudge reads like any other document update.
 */
const LIVE_SECTIONS_NUDGE_USER_NAME = "Fabric";

/**
 * How long the run waits for its live preview to settle (a write in flight,
 * the clear, the final write) or for a nudge, before carrying on without it:
 * the bound the agent-stream fallback gives its audit write. The preview is a
 * courtesy to the page, so a stalled database or realtime call must not hold
 * up the fallback or the result. A wait that runs out is abandoned, not
 * cancelled; anything it still writes is guarded by the run, the attempt and
 * GENERATING like every live write.
 */
const LIVE_SECTIONS_SETTLE_TIMEOUT_MS = 10_000;

/**
 * Heartbeat details while the run waits for its live preview: the stream's
 * own heartbeat has stopped by then.
 */
const LIVE_SECTIONS_SETTLE_HEARTBEAT = {
	phase: "live_sections",
	message: "Settling the live preview",
};

/**
 * How often, at most, the gateway fallback writes the "preview stopped"
 * milestone again as its sign of life (Fizzy #2946): well inside the three
 * minutes after which the page calls a silent run stalled.
 */
const LIVE_PREVIEW_SIGN_OF_LIFE_INTERVAL_MS = 60_000;

/**
 * Whether `work` settled within {@link LIVE_SECTIONS_SETTLE_TIMEOUT_MS}.
 * `work` must never reject; when it runs out of time it carries on
 * unawaited.
 */
async function settlesInTime(work: Promise<void>): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			work.then(() => true),
			new Promise<boolean>((resolve) => {
				timer = setTimeout(
					() => resolve(false),
					LIVE_SECTIONS_SETTLE_TIMEOUT_MS,
				);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * A content-free name for an error, for the artifact-mode logs: a Prisma or
 * system code when it has one, else its class. Never the message, which can
 * quote prompt or model text.
 */
function errorCode(error: unknown): string {
	if (error && typeof error === "object") {
		const { code, name } = error as { code?: unknown; name?: unknown };
		if (typeof code === "string" && code) {
			return code;
		}
		if (typeof name === "string" && name) {
			return name;
		}
	}
	return "UNKNOWN";
}

/**
 * The failure of an artifact-mode run whose pinned Main prompt cannot be
 * rendered. Non-retryable: the same version renders the same way on every
 * attempt, and no other prompt may stand in for it.
 */
function pinnedProposalPromptFailure(): ApplicationFailure {
	const label =
		findPromptAgentTarget(PROPOSAL_CLIENT_MAIN_AGENT_KEY)?.label ??
		PROPOSAL_CLIENT_MAIN_AGENT_KEY;
	return ApplicationFailure.nonRetryable(
		`The prompt bound to the "${label}" action could not be rendered, so this Proposal cannot be generated. An organization admin can check that prompt in the Prompt Library under Project Documents.`,
		PROPOSAL_PROMPT_NOT_BOUND,
	);
}

/**
 * The failure of an artifact-mode run whose Main, or a live preview of it,
 * repeats a settled decision's wording (Fizzy #2946). Non-retryable, and its
 * fixed message names no answer, title or document text.
 */
function responseEchoedFailure(): ApplicationFailure {
	return ApplicationFailure.nonRetryable(
		RESPONSE_ECHOED_MESSAGE,
		RESPONSE_ECHOED,
	);
}

/**
 * The fields an echo refusal is logged with, after the caller's ids: counts,
 * the echoed answers' stable keys and the code. Never any text.
 */
function echoLogFields(guard: ResponseEchoGuard, echo: ResponseEchoResult) {
	return {
		echoedResponses: echo.responseIndexes.length,
		echoedTitles: echo.titleIndexes.length,
		echoedKeys: echoedStableKeys(guard.carried, echo),
		error: RESPONSE_ECHOED,
	};
}

/** Whether `error` is {@link responseEchoedFailure}'s. */
function isResponseEchoed(error: unknown): boolean {
	return (
		error instanceof ApplicationFailure && error.type === RESPONSE_ECHOED
	);
}

/**
 * The project information an artifact-mode prompt carries besides the
 * supplied context (Fizzy #2946): the pinned prompt's project block, as
 * `renderPromptWithContext` renders it, and the user message's project
 * summary. Both hold the name, description, goals and tech stack; the block
 * also holds the project types, and the features when no project context was
 * supplied (the rule that block applies). Wording Main repeats from here is
 * the project's, not an answer's, so the echo check allows it. One entry per
 * field, each on a line of its own in the prompt. Never logged.
 *
 * The prompt carries the fields with accepted To Be Overview entries marked
 * as planned (Fizzy #2188), and other parts of it, such as a carried answer,
 * may hold the unmarked wording. So the allowlist is the stored fields'
 * entries, in today's order, followed by each marked entry not already among
 * them: never narrower than before, and unchanged when nothing is marked.
 */
function promptProjectInformation(
	project: PromptProjectFields,
	contexts: readonly string[],
	marked: PromptProjectFields = project,
): string[] {
	const stored = projectInformationEntries(project, contexts);
	if (marked === project) {
		return stored;
	}
	return [
		...stored,
		...projectInformationEntries(marked, contexts).filter(
			(text) => !stored.includes(text),
		),
	];
}

interface PromptProjectFields {
	name: string;
	description: string | null;
	goals: string | null;
	techStack: readonly string[];
	features: readonly string[];
	projectTypes: readonly string[];
}

function projectInformationEntries(
	project: PromptProjectFields,
	contexts: readonly string[],
): string[] {
	return [
		project.name,
		project.description ?? "",
		project.goals ?? "",
		project.techStack.join(", "),
		hasProjectContextEntries(contexts) ? "" : project.features.join(", "),
		project.projectTypes.join(", "),
	].filter((text) => text.length > 0);
}

/**
 * What `renderPromptWithContext` (`./prompt-activities`) throws when the
 * pinned prompt itself is the problem: the prompt is gone or no longer
 * visible to the run, or its pinned version is. Every attempt would read the
 * same answer. A template that fails to render throws nothing there:
 * `renderTemplate` hands back the raw template instead.
 */
const PINNED_PROMPT_REFUSAL = /^Prompt (version )?not found: /;

/**
 * Whether a render error is the pinned prompt's refusal, so the run fails
 * for good. Anything else — a database or network fault while loading the
 * prompt — is transient and left to the activity's retry policy.
 */
function isPinnedPromptRefusal(error: unknown): boolean {
	return error instanceof Error && PINNED_PROMPT_REFUSAL.test(error.message);
}

/**
 * The cumulative partial document an `updates` chunk carries. The agent sends
 * `{ [nodeName]: state }`, and the node that is writing puts the whole
 * document so far in `state.document`.
 */
function documentFromUpdate(data: unknown): string | undefined {
	if (!data || typeof data !== "object") {
		return undefined;
	}
	for (const update of Object.values(data)) {
		const document = (update as { document?: unknown } | null)?.document;
		if (typeof document === "string" && document) {
			return document;
		}
	}
	return undefined;
}

interface LiveSectionsRun {
	projectId: string;
	documentId: string;
	/** The triggering member; the nudge names them as its `userId`. */
	userId: string;
	/** As stored, e.g. `"PROPOSAL"`. */
	documentType: string;
	liveRunId: string;
}

/**
 * The live preview of one artifact-mode generation attempt: the finished
 * sections of the streaming document, saved to the document's live columns so
 * the page can show them before the run ends.
 *
 * It writes what `completedSections` calls finished, normalized as the final
 * save will store it, only when that changed and at most once per
 * {@link LIVE_SECTIONS_WRITE_INTERVAL_MS}, and nudges the page after each
 * write. Every write is guarded in the database by the run token and this
 * attempt's number: `superseded` means a newer run or a later attempt owns
 * the preview, so this attempt stops writing and carries on generating.
 *
 * A live write never fails the generation. An error is logged with ids and a
 * code, and the next preview tries again. Writes are awaited one at a time in
 * the stream loop, so {@link LiveSections.clear} can wait for the one in
 * flight and nothing lands after it. Once the stream has ended
 * {@link LiveSections.finish} writes the whole document, whose last section
 * no next heading completes.
 *
 * The one exception is a preview that repeats a settled decision's wording
 * (Fizzy #2946). When the run's prompt carried settled decisions, every
 * preview is checked as Main is before it is saved, because everyone who can
 * open the page reads the preview, project guests included. One that repeats
 * an answer or a finding title is never written: the preview is cleared and
 * the generation fails with {@link RESPONSE_ECHOED}. With nothing carried no
 * preview is checked.
 *
 * It also owns the stream's abort signal: on a cut or a cancellation the
 * stream is aborted and live writing stops at the same moment.
 *
 * When the gateway fallback takes over (Fizzy #2946), the preview is kept,
 * not cleared: {@link LiveSections.markStopped} gives the document the fixed
 * "preview stopped" progress milestone, so the page keeps the sections with a
 * notice that the result may differ instead of falling back to the previous
 * body, and {@link LiveSections.signOfLife} writes it again about once a
 * minute while the fallback runs, so a healthy fallback does not look
 * stalled. A superseded attempt writes neither.
 *
 * Every wait after the stream (finish, clear, stop, the milestone and its
 * sign of life) and every nudge is bounded by
 * {@link LIVE_SECTIONS_SETTLE_TIMEOUT_MS}, so a stalled database or realtime
 * call delays neither the fallback nor the result.
 */
class LiveSections {
	private readonly streamAbort = new AbortController();
	private state: "open" | "stopped" | "superseded";
	private lastWritten = "";
	private lastWriteAt = Number.NEGATIVE_INFINITY;
	private inFlight: Promise<void> | null = null;
	private cleared = false;
	/** What every preview is checked against; null when nothing was carried. */
	private echoGuard: ResponseEchoGuard | null = null;
	/** When this attempt last started a "preview stopped" milestone write. */
	private milestoneAt = Number.NEGATIVE_INFINITY;
	/** The milestone write in flight, the first one or a sign of life. */
	private milestoneInFlight: Promise<void> | null = null;
	/** A sign-of-life write in flight, which the fallback waits for. */
	private signOfLifeInFlight: Promise<void> | null = null;

	private constructor(
		private readonly run: LiveSectionsRun,
		private readonly attempt: number | undefined,
		private readonly cancellationSignal: AbortSignal | undefined,
		/** The workflow this attempt runs in, recorded with the claim. */
		private readonly workflowId: string | undefined,
	) {
		this.state = attempt === undefined ? "stopped" : "open";
		cancellationSignal?.addEventListener("abort", () => this.abort(), {
			once: true,
		});
	}

	/**
	 * Open this attempt's preview and claim the run for it. A later attempt's
	 * claim turns every write of an earlier one into `superseded`, so an
	 * attempt Temporal gave up on stops writing as soon as its replacement
	 * starts. A refused or failed claim disables live writes for this attempt;
	 * it never fails the generation.
	 */
	static async open(run: LiveSectionsRun): Promise<LiveSections> {
		let attempt: number | undefined;
		let cancellationSignal: AbortSignal | undefined;
		let workflowId: string | undefined;
		try {
			const context = Context.current();
			attempt = context.info.attempt;
			cancellationSignal = context.cancellationSignal;
			workflowId = context.info.workflowExecution?.workflowId;
		} catch {
			// Outside an activity there is no attempt to claim with, and a
			// guessed one could overwrite a real attempt's preview: generate
			// without one.
		}
		const live = new LiveSections(
			run,
			attempt,
			cancellationSignal,
			workflowId,
		);
		await live.claim();
		return live;
	}

	/** The signal the agent stream is aborted with. */
	get signal(): AbortSignal {
		return this.streamAbort.signal;
	}

	/** Temporal cancelled this attempt (a cancellation or a lost heartbeat). */
	get cancelled(): boolean {
		return this.cancellationSignal?.aborted ?? false;
	}

	/** The activity's cancellation signal; absent outside an activity. */
	get cancellation(): AbortSignal | undefined {
		return this.cancellationSignal;
	}

	/**
	 * A wait that rejects as soon as Temporal cancels this attempt, at once
	 * when it already has, so a stream that ignores its abort cannot hold a
	 * cancelled attempt until a limit fires. `dispose` removes the listener.
	 */
	whenCancelled(): { promise: Promise<never>; dispose: () => void } {
		const signal = this.cancellationSignal;
		let onAbort: (() => void) | undefined;
		const promise = new Promise<never>((_, reject) => {
			onAbort = () => reject(new Error("Agent stream cancelled"));
			if (signal?.aborted) {
				onAbort();
			} else {
				signal?.addEventListener("abort", onAbort, { once: true });
			}
		});
		// The loser of a race may reject after it has been decided.
		promise.catch(() => {});
		return {
			promise,
			dispose: () => {
				if (onAbort) {
					signal?.removeEventListener("abort", onAbort);
				}
			},
		};
	}

	private async claim(): Promise<void> {
		if (this.attempt === undefined) {
			return;
		}
		try {
			// The claim also records the running workflow on the document, so a
			// request to generate it again asks Temporal about this run, also
			// when no dispatch started it (a wizard, batch or setup run).
			const outcome = await claimLiveAttempt({
				documentId: this.run.documentId,
				runId: this.run.liveRunId,
				attempt: this.attempt,
				...(this.workflowId && { workflowId: this.workflowId }),
			});
			if (outcome === "superseded") {
				this.state = "superseded";
				activityLogger.info(
					"Live sections not claimed: a newer run or a later attempt owns them",
					this.logIds(),
				);
			}
		} catch (error) {
			this.state = "stopped";
			activityLogger.warn(
				"Could not claim live sections; generating without them",
				{
					...this.logIds(),
					error: errorCode(error),
				},
			);
		}
	}

	/**
	 * Check every later preview against the settled decisions the run's
	 * prompt carried, before it is written (Fizzy #2946).
	 */
	guardEchoes(guard: ResponseEchoGuard): void {
		this.echoGuard = guard;
	}

	/**
	 * Offer the agent's latest cumulative partial document. Throws
	 * {@link RESPONSE_ECHOED}, after clearing the preview, when the preview
	 * it would write repeats a settled decision's wording.
	 */
	async offer(partial: string): Promise<void> {
		if (this.state !== "open") {
			return;
		}
		const sections = contentAsSaved(completedSections(partial));
		if (!sections || sections === this.lastWritten) {
			return;
		}
		const now = Date.now();
		if (now - this.lastWriteAt < LIVE_SECTIONS_WRITE_INTERVAL_MS) {
			return;
		}
		this.lastWriteAt = now;
		if (this.echoes(sections, "offer")) {
			await this.clear();
			throw responseEchoedFailure();
		}
		await this.writeTracked(sections);
	}

	/**
	 * Write the whole document once the stream has ended. Its last section
	 * has no next heading to complete it, so without this the page would not
	 * show it until the final save, after the visuals step. The throttle does
	 * not apply; the guards do (run, attempt, GENERATING). Waits for a write
	 * in flight first, then stops writing. Bounded. Throws only
	 * {@link RESPONSE_ECHOED}, after clearing the preview, when the document
	 * repeats a settled decision's wording; if the wait runs out first, the
	 * late check still writes nothing and the final check refuses the Main.
	 */
	async finish(document: string): Promise<void> {
		let echoed = false;
		await this.settle("finish", async () => {
			await this.inFlight;
			if (this.state !== "open") {
				return;
			}
			const sections = contentAsSaved(
				completedSections(document, { ended: true }),
			);
			if (sections && sections !== this.lastWritten) {
				if (this.echoes(sections, "finish")) {
					echoed = true;
					this.state = "stopped";
					return;
				}
				await this.writeTracked(sections);
			}
			if (this.state === "open") {
				this.state = "stopped";
			}
		});
		if (echoed) {
			await this.clear();
			throw responseEchoedFailure();
		}
	}

	/**
	 * Whether the preview about to be written repeats a settled decision's
	 * wording. False at once when nothing was carried. An echo is logged with
	 * ids, counts and the code only.
	 */
	private echoes(sections: string, step: "offer" | "finish"): boolean {
		if (!this.echoGuard) {
			return false;
		}
		const echo = checkEcho(this.echoGuard, sections);
		if (!echo.echoed) {
			return false;
		}
		activityLogger.warn(
			"Live preview repeated a settled answer's wording; not writing it",
			{
				...this.logIds(),
				step,
				...echoLogFields(this.echoGuard, echo),
			},
		);
		return true;
	}

	/** Write, tracked so clear, stop and finish can wait for it. */
	private async writeTracked(sections: string): Promise<void> {
		this.inFlight = this.write(sections);
		try {
			await this.inFlight;
		} finally {
			this.inFlight = null;
		}
	}

	private async write(sections: string): Promise<void> {
		if (this.attempt === undefined) {
			return;
		}
		try {
			const outcome = await writeLiveSections({
				documentId: this.run.documentId,
				runId: this.run.liveRunId,
				attempt: this.attempt,
				content: sections,
			});
			if (outcome === "superseded") {
				this.state = "superseded";
				activityLogger.info(
					"Live sections superseded: this attempt stops writing them",
					this.logIds(),
				);
				return;
			}
			this.lastWritten = sections;
			await this.nudge();
		} catch (error) {
			activityLogger.warn("Could not write live sections", {
				...this.logIds(),
				error: errorCode(error),
			});
		}
	}

	/**
	 * Stop writing and abort the stream, at once. A write already in flight
	 * still settles; {@link LiveSections.clear} waits for it.
	 */
	abort(): void {
		if (this.state === "open") {
			this.state = "stopped";
		}
		this.streamAbort.abort();
	}

	/**
	 * Abort, wait for any write in flight, then drop this run's preview, when
	 * a preview repeated a settled decision's wording and the run fails. Left
	 * alone when a newer run or a later attempt owns the preview. Bounded;
	 * never throws; clears at most once.
	 */
	async clear(): Promise<void> {
		this.abort();
		await this.settle("clear", async () => {
			await this.inFlight;
			if (this.cleared || this.state === "superseded") {
				return;
			}
			if (this.attempt === undefined) {
				return;
			}
			this.cleared = true;
			try {
				const outcome = await clearLiveContent({
					documentId: this.run.documentId,
					runId: this.run.liveRunId,
					attempt: this.attempt,
				});
				if (outcome === "written") {
					await this.nudge();
				}
			} catch (error) {
				activityLogger.warn("Could not clear live sections", {
					...this.logIds(),
					error: errorCode(error),
				});
			}
		});
	}

	/**
	 * Stop writing and wait for any write in flight, without clearing.
	 * Bounded; never throws.
	 */
	async stop(): Promise<void> {
		this.abort();
		await this.settle("stop", async () => {
			await this.inFlight;
		});
	}

	/**
	 * Say the preview stopped while the run carries on without it (Fizzy
	 * #2946), once {@link LiveSections.stop} has settled: the gateway
	 * fallback writes the Main with no preview. The sections written so far
	 * stay; the document takes the "preview stopped" milestone, guarded by
	 * the run, this attempt and GENERATING, and the page is nudged. Nothing
	 * is written when a newer run or a later attempt owns the preview.
	 * Bounded; never throws.
	 */
	async markStopped(): Promise<void> {
		if (!this.mayMarkStopped()) {
			return;
		}
		await this.settle("mark", async () => {
			await this.writeMilestone("mark");
		});
	}

	/**
	 * The fallback's sign of life, from its heartbeat loop: write the
	 * milestone again when the last write started at least
	 * {@link LIVE_PREVIEW_SIGN_OF_LIFE_INTERVAL_MS} ago and none is in
	 * flight, so the page's stall check sees a fallback that is still
	 * working. Not awaited here; {@link LiveSections.settleSignOfLife} waits
	 * for it. Never throws.
	 */
	signOfLife(): void {
		if (
			!this.mayMarkStopped() ||
			this.milestoneInFlight ||
			Date.now() - this.milestoneAt <
				LIVE_PREVIEW_SIGN_OF_LIFE_INTERVAL_MS
		) {
			return;
		}
		const write = this.writeMilestone("signOfLife");
		this.signOfLifeInFlight = write;
		void write.finally(() => {
			if (this.signOfLifeInFlight === write) {
				this.signOfLifeInFlight = null;
			}
		});
	}

	/**
	 * Wait for a sign-of-life write in flight once the fallback has ended,
	 * so it lands before the activity returns and the workflow reports the
	 * stream's end. Bounded; never throws.
	 */
	async settleSignOfLife(): Promise<void> {
		const write = this.signOfLifeInFlight;
		if (!write) {
			return;
		}
		await this.settle("signOfLife", async () => {
			await write;
		});
	}

	/** A milestone write is allowed: an attempt that still owns the preview. */
	private mayMarkStopped(): boolean {
		return (
			this.attempt !== undefined &&
			this.state !== "superseded" &&
			!this.cleared
		);
	}

	/**
	 * Write the "preview stopped" milestone, tracked so the sign of life
	 * never overlaps it. Never rejects; nudges the page after the first one.
	 */
	private async writeMilestone(step: "mark" | "signOfLife"): Promise<void> {
		const attempt = this.attempt;
		if (attempt === undefined) {
			return;
		}
		this.milestoneAt = Date.now();
		const write = (async () => {
			try {
				const outcome = await markLivePreviewStopped({
					documentId: this.run.documentId,
					runId: this.run.liveRunId,
					attempt,
				});
				if (outcome === "superseded") {
					this.state = "superseded";
					activityLogger.info(
						"Live preview not marked stopped: a newer run or a later attempt owns it",
						{ ...this.logIds(), step },
					);
					return;
				}
				if (step === "mark") {
					await this.nudge();
				}
			} catch (error) {
				activityLogger.warn("Could not mark the live preview stopped", {
					...this.logIds(),
					step,
					error: errorCode(error),
				});
			}
		})();
		this.milestoneInFlight = write;
		try {
			await write;
		} finally {
			if (this.milestoneInFlight === write) {
				this.milestoneInFlight = null;
			}
		}
	}

	/**
	 * Run `work` (which never rejects) with the heartbeat ticking, for at most
	 * {@link LIVE_SECTIONS_SETTLE_TIMEOUT_MS}.
	 */
	private async settle(
		step: "finish" | "clear" | "stop" | "mark" | "signOfLife",
		work: () => Promise<void>,
	): Promise<void> {
		const settled = await withHeartbeatTicker(() => settlesInTime(work()), {
			details: LIVE_SECTIONS_SETTLE_HEARTBEAT,
		});
		if (!settled) {
			activityLogger.warn(
				"Live sections did not settle in time; carrying on without them",
				{ ...this.logIds(), step, error: "TIMEOUT" },
			);
		}
	}

	/** Tell the page to refetch. Bounded; never throws. */
	private async nudge(): Promise<void> {
		let failure: string | undefined;
		const emitted = emitDocumentChange({
			projectId: this.run.projectId,
			documentId: this.run.documentId,
			action: "updated",
			userId: this.run.userId,
			userName: LIVE_SECTIONS_NUDGE_USER_NAME,
			documentType: this.run.documentType,
		}).catch((error: unknown) => {
			failure = errorCode(error);
		});
		if (!(await settlesInTime(emitted))) {
			failure = "TIMEOUT";
		}
		if (failure) {
			activityLogger.warn(
				"Could not nudge the page about live sections",
				{
					...this.logIds(),
					error: failure,
				},
			);
		}
	}

	/** The ids every artifact-mode log line of this attempt carries. */
	logIds() {
		return {
			projectId: this.run.projectId,
			documentId: this.run.documentId,
			liveRunId: this.run.liveRunId,
			attempt: this.attempt,
		};
	}
}

/** How often a running gateway fallback heartbeats. */
const FALLBACK_HEARTBEAT_INTERVAL_MS = 10_000;

/** The heartbeat of the fallback that replaces a failed agent stream. */
const AGENT_FALLBACK_HEARTBEAT = {
	phase: "fallback_generation",
	message: "Generating document via fallback model",
	progress: 50,
};

/** The heartbeat of the fallback for an agent that wrote no document. */
const DIRECT_FALLBACK_HEARTBEAT = {
	phase: "direct_fallback_generation",
	message: "Generating document via direct fallback",
	progress: 55,
};

/**
 * Write the whole document on the gateway fallback model and return it
 * trimmed. With a live run (artifact mode) the call is bounded by the
 * attempt's deadline and tied to the activity's cancellation (Fizzy #2946);
 * every other run's fallback is today's.
 */
async function runBoundedFallback(input: {
	model: Parameters<typeof streamText>[0]["model"];
	modelMetadata: Parameters<typeof computeMaxOutputTokenBudget>[0];
	systemPrompt: string | undefined;
	fullPrompt: string;
	documentType: string;
	primaryStreamFailure: string | undefined;
	heartbeat: typeof AGENT_FALLBACK_HEARTBEAT;
	live: LiveSections | undefined;
	attemptBudget: ProposalAttemptBudget | undefined;
	/**
	 * The run's web research answer: `true` allowed, `false` offered and not
	 * allowed, absent when no choice was offered.
	 */
	allowWebResearch: boolean | undefined;
}): Promise<string> {
	const { live } = input;
	// The agent writes the research notice itself. This stand-in has no tools
	// and no research outcome, so it is told which notice applies; without it
	// the notice would vanish exactly when the agent failed. A run that
	// offered no choice keeps its system prompt exactly as it was.
	const instructions = withFallbackResearchNotice(
		input.systemPrompt,
		input.allowWebResearch,
	);
	// Whole-document generation from a short prompt — maximal mode. Without
	// an explicit budget Databricks/Anthropic-direct cap the document at
	// their injected defaults (8,192 / 4,096) and silently truncate it.
	//
	// The ceiling matches what the agent allows ITSELF. This path stands in
	// for the agent, and a stand-in that asks for less output than the thing
	// it replaces turns an outage into a truncated document (Fizzy #2210).
	const maxOutputTokens = computeMaxOutputTokenBudget(input.modelMetadata, {
		promptChars: (instructions?.length ?? 0) + input.fullPrompt.length,
		ceilingTokens: DOCUMENT_GENERATION_FALLBACK_CEILING,
	});
	const bound = live
		? new FallbackBound(input.attemptBudget, live.cancellation)
		: undefined;
	try {
		// Use streamText instead of generateText to keep the gateway connection alive
		// and prevent idle timeout errors on long-running generations
		const stream = streamText({
			model: input.model,
			instructions,
			prompt: input.fullPrompt,
			...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
			...(bound ? { abortSignal: bound.signal } : {}),
		});
		let text = "";
		safeHeartbeat(input.heartbeat);
		const heartbeatLoop = setInterval(() => {
			safeHeartbeat(input.heartbeat);
			// The stopped preview's sign of life, at most once a minute.
			live?.signOfLife();
		}, FALLBACK_HEARTBEAT_INTERVAL_MS);
		try {
			text = bound
				? await bound.collect(stream.textStream)
				: await collectText(stream.textStream);
		} finally {
			clearInterval(heartbeatLoop);
			// No sign of life may land after the activity returns.
			await live?.settleSignOfLife();
		}
		// A provider that ignored the abort may answer after a
		// cancellation; a cancelled attempt never returns a document.
		if (live?.cancelled) {
			throw new Error(FALLBACK_CANCELLED_MESSAGE);
		}
		// Fail loudly: a document cut off at the output-token limit is not a
		// success. Throw rather than save a truncated document (workflows must
		// fail loudly — same rule as ContextUpdateTruncatedError).
		const finishReason = await stream.finishReason;
		// Every ending but "stop" fails below. A dead Responses stream ends as
		// "other" with no raw reason, and so does an OpenAI-compatible gateway
		// that omits finish_reason: the provider's raw reason is how an
		// operator tells them apart. The partial text's length only, never
		// the text.
		if (finishReason !== "stop") {
			activityLogger.warn("Gateway fallback ended without stopping", {
				documentType: input.documentType,
				finishReason,
				rawFinishReason: await stream.rawFinishReason,
				partialLength: text.length,
			});
		}
		if (finishReason === "length") {
			throw new Error(
				describeTruncation({
					documentType: input.documentType,
					requestedBudget: maxOutputTokens,
					observedOutputTokens: await readOutputTokens(stream.usage),
					primaryStreamFailure: input.primaryStreamFailure,
				}),
			);
		}
		// Only a model that stopped by itself finished the document. The text
		// stream drops error parts, so a stream that died part-way ends quietly
		// with "error"; that text, like a filtered or unexplained ending, is
		// partial and is never saved (Fizzy #2946).
		if (finishReason !== "stop") {
			throw new Error(
				describeUnfinished({
					documentType: input.documentType,
					finishReason,
					primaryStreamFailure: input.primaryStreamFailure,
				}),
			);
		}
		return text.trim();
	} finally {
		bound?.dispose();
	}
}

/** The agent stream's limit when `AGENT_STREAM_TIMEOUT_MS` is unset. */
const DEFAULT_AGENT_STREAM_TIMEOUT_MS = 300_000;

// These mirror the agent's per-generation research limits (at most this many
// searches and page reads) and the client abort it puts on each such call.
const WEB_RESEARCH_MAX_SEARCHES = 5;
const WEB_RESEARCH_MAX_READS = 8;
const WEB_RESEARCH_CALL_MS = 25_000;

/** Extra stream time a run with web research allowed may spend on it. */
const WEB_RESEARCH_STREAM_ALLOWANCE_MS =
	(WEB_RESEARCH_MAX_SEARCHES + WEB_RESEARCH_MAX_READS) * WEB_RESEARCH_CALL_MS;

/**
 * The progress a research run's keepalive writes: the value the child wrote
 * just before this activity, so the bar never moves back; only the row's
 * last write moves.
 */
const RESEARCH_RUN_PROGRESS = 35;

/**
 * The longest a research run's stream may take. Ten of the child's fifteen
 * minutes per attempt, so a failed stream still leaves the gateway fallback
 * time to write the document. With the default five-minute limit the plain
 * sum (625 s) is past it, so by default a research run gets exactly this cap.
 */
const MAX_WEB_RESEARCH_STREAM_TIMEOUT_MS = 10 * 60_000;

/**
 * How long a non-artifact run waits on the agent stream. Without web research
 * this is exactly the limit it always was; with it, research time is added on
 * top, never past {@link MAX_WEB_RESEARCH_STREAM_TIMEOUT_MS} — and never below
 * the plain limit, so an operator's longer `AGENT_STREAM_TIMEOUT_MS` does not
 * cut short the runs that need more time, not less.
 */
export function agentStreamTimeoutMs(input: {
	allowWebResearch?: boolean;
	envValue?: string;
}): number {
	const base = Number(input.envValue ?? DEFAULT_AGENT_STREAM_TIMEOUT_MS);
	if (input.allowWebResearch !== true) {
		return base;
	}
	return Math.max(
		base,
		Math.min(
			base + WEB_RESEARCH_STREAM_ALLOWANCE_MS,
			MAX_WEB_RESEARCH_STREAM_TIMEOUT_MS,
		),
	);
}

/**
 * How long a token re-issued for a retried research attempt stays valid: the
 * attempt's fifteen-minute start-to-close with margin, the same window the
 * child workflow mints for after a wait.
 */
const RESEARCH_RETRY_TOKEN_EXPIRY_SECONDS = 1800;

/** This activity's attempt number, or undefined outside an activity. */
function currentActivityAttempt(): number | undefined {
	try {
		return Context.current().info.attempt;
	} catch {
		return undefined;
	}
}

/**
 * The agent token for this attempt of a research run.
 *
 * The first attempt uses the token it was handed. A retry starts after the
 * earlier attempt's fifteen minutes, when the dispatch token may have
 * expired, so it re-establishes that the requester may still generate the
 * document and mints a fresh token with the same research permission, bound
 * to the same project and the same research grant: the endpoint's call budget
 * then spans every attempt of the action instead of starting over. A refusal
 * is the same non-retryable failure the workflow's own re-check raises.
 *
 * Every other run, and a run with no document to re-authorize against, keeps
 * the token it was handed.
 */
async function agentTokenForAttempt(input: {
	aiToken: string;
	allowWebResearch: boolean | undefined;
	projectId: string;
	documentId: string | undefined;
	userId: string;
	organizationId: string | undefined;
	planEligible: boolean;
}): Promise<string> {
	if (input.allowWebResearch !== true) {
		return input.aiToken;
	}
	const attempt = currentActivityAttempt();
	if (attempt === undefined || attempt <= 1) {
		return input.aiToken;
	}
	if (!input.documentId) {
		activityLogger.warn(
			"A retried research attempt has no document to re-authorize against; keeping its token",
			{ projectId: input.projectId, attempt },
		);
		return input.aiToken;
	}

	await assertRequesterMayGenerate({
		documentId: input.documentId,
		userId: input.userId,
		organizationId: input.organizationId,
	});

	// Only the grant id is carried over, so the action's call budget spans
	// both tokens; it is read without verification, and every privilege of
	// the minted token comes from this activity's input. A grant id the
	// handed token does not carry in a usable form starts a fresh grant.
	const { readResearchGrantId } = await import("@repo/ai-token");
	const grantId = readResearchGrantId(input.aiToken) ?? randomUUID();

	const { aiToken } = await issueGenerationToken({
		userId: input.userId,
		organizationId: input.organizationId,
		expirySeconds: RESEARCH_RETRY_TOKEN_EXPIRY_SECONDS,
		planEligible: input.planEligible,
		webResearch: true,
		webResearchProjectId: input.projectId,
		webResearchGrantId: grantId,
	});
	activityLogger.info(
		"Re-issued the agent token for a retried research attempt",
		{
			documentId: input.documentId,
			projectId: input.projectId,
			attempt,
		},
	);
	return aiToken;
}

/**
 * Generate document using LangGraph agent
 */
export async function generateDocumentWithAgent(params: {
	projectId: string;
	/**
	 * ProjectDocument id the generated content will be saved to. Optional so
	 * a caller can generate content without persisting it to a
	 * ProjectDocument. When absent, the agent will not receive `documentId`
	 * or an `activeSkill` and the write_document_asset tool won't be bound.
	 */
	documentId?: string;
	documentType: string;
	prompt: string;
	contexts: string[];
	userId: string;
	organizationId?: string;
	aiToken: string; // Pre-issued AI token from API layer
	promptId?: string; // Optional custom prompt ID
	currentDocument?: string; // Current document state for regeneration
	/** Explicit flag: true if contexts are from RAG (vector search), false if fallback content */
	hasRagContexts?: boolean;
	/** Whether the project has Teams integration - enables search_teams_messages tool in agent */
	hasTeamsIntegration?: boolean;
	/** Whether the project has Slack integration - enables search_slack_messages tool in agent */
	hasSlackIntegration?: boolean;
	/** The clicking member's own ChatGPT plan may serve this run (Fizzy #2939). */
	planEligible?: boolean;
	/**
	 * The person's web research answer for this one action: `true` allowed;
	 * `false` offered and not allowed; absent when no choice was offered
	 * (background, bulk and API runs). The agent reads it only from its input
	 * and takes a boolean as "the choice was offered"; only `true` opens its
	 * research tools, and a research run gets more stream time to use them.
	 */
	allowWebResearch?: boolean;
	/**
	 * The attempt's identity (ISO-8601 `generationStartedAt`), handed over
	 * only for a run allowed to research. Its long agent stream then keeps the
	 * row's last write recent with the same attempt-scoped progress write the
	 * child makes, so the page does not take the run for stalled.
	 */
	generationStartedAt?: string;
	/**
	 * A bulk run that waits for a shared ChatGPT plan's reset (Fizzy #2770):
	 * a failure while every shared plan is spent leaves as the plan's own
	 * error, so the workflow's wait fires.
	 */
	waitForPlanReset?: boolean;
	/**
	 * Artifact mode, for a coordinated Proposal run (Fizzy #2801). The run
	 * renders exactly this prompt version, ignores `promptId`, never falls
	 * back to another prompt, and saves finished sections to the document's
	 * live columns while the agent streams. Absent, every path is today's.
	 */
	artifact?: ProposalArtifactGenerationOptions;
}): Promise<{
	content: string;
	/**
	 * The prompt version this run rendered, or `null` when none did (no bound
	 * prompt, or a custom prompt that failed to render and fell back to the
	 * built-in instructions). Always set by this activity; optional only
	 * because results recorded by workers before Fizzy #2807 lack the key, and
	 * the workflow tells those apart by its absence.
	 */
	resolvedPromptVersionId?: string | null;
	/**
	 * The document version `content`'s visual slots are right for. Present only
	 * when a slot is involved; the workflow hands it to `saveProjectDocument`,
	 * which then writes only if the document is still at this version. See
	 * {@link bindRegenerationBaseline}.
	 */
	baselineVersion?: number;
}> {
	const {
		projectId,
		documentId,
		documentType: rawDocumentType,
		prompt,
		contexts,
		userId,
		organizationId,
		aiToken: handedAiToken,
		promptId,
		currentDocument,
		hasRagContexts: explicitHasRagContexts,
		hasTeamsIntegration = false,
		hasSlackIntegration = false,
		planEligible = false,
		allowWebResearch: rawAllowWebResearch,
		generationStartedAt,
		waitForPlanReset = false,
		artifact,
	} = params;

	// Track the resolved prompt version ID for attribution. `null`, never
	// undefined: the result must carry the key even when no prompt version ran.
	let resolvedPromptVersionId: string | null = null;

	// Only a boolean is an answer to an offered choice; anything else, from a
	// caller that offered none, is no answer at all. Only `true` allows it.
	const allowWebResearch =
		typeof rawAllowWebResearch === "boolean"
			? rawAllowWebResearch
			: undefined;

	// Normalize document type from database format (uppercase) to agent format (lowercase)
	// Use direct function instead of import to avoid module resolution issues in Temporal worker
	const documentType = rawDocumentType.toLowerCase();
	const startTime = Date.now();
	// Artifact mode bounds its agent stream and its fallback by this attempt's
	// deadline, read once, on entry (Fizzy #2946). Every other run keeps
	// today's stream limit and never reads the activity context here.
	const attemptBudget =
		artifact && documentId ? proposalAttemptBudget() : undefined;

	// Determine if this is a regeneration (existing content being replaced, not first generation)
	const isRegeneration =
		!!currentDocument && currentDocument.trim().length > 0;

	activityLogger.info("Starting document generation with LangGraph agent", {
		projectId,
		documentType,
		rawDocumentType,
		contextCount: contexts.length,
		totalContextLength: contexts.reduce((sum, c) => sum + c.length, 0),
		hasCustomPrompt: !!promptId,
		hasCurrentDocument: !!currentDocument,
		isRegeneration,
	});

	// Before the try below: its catch may replace an error with a plan error,
	// and a refused re-authorization must leave exactly as it was raised.
	const aiToken = await agentTokenForAttempt({
		aiToken: handedAiToken,
		allowWebResearch,
		projectId,
		documentId,
		userId,
		organizationId,
		planEligible,
	});

	try {
		// Send initial heartbeat to indicate activity has started
		safeHeartbeat({
			phase: "initializing",
			message: "Connecting to LangGraph agent",
			progress: 10,
		});

		// Defense-in-depth access check. Mirrors the procedure-layer guard
		// (`hasProjectAccess`) so invited collaborators on personal projects
		// and project-scoped guests on org projects are recognized — a plain
		// XOR `{ userId, organizationId: null }` filter excludes them and
		// surfaces as "Project not found or access denied".
		const allowed = await hasProjectAccess(
			projectId,
			userId,
			organizationId,
		);
		if (!allowed) {
			throw ApplicationFailure.nonRetryable(
				`Project not found or access denied: ${projectId}`,
				"PROJECT_ACCESS_DENIED",
			);
		}

		// Artifact mode claims the run's live preview for this attempt first,
		// so an earlier attempt that is still streaming stops writing at once.
		const live =
			artifact && documentId
				? await LiveSections.open({
						projectId,
						documentId,
						userId,
						documentType: rawDocumentType,
						liveRunId: artifact.liveRunId,
					})
				: undefined;

		const projectRow = await db.project.findUnique({
			where: { id: projectId },
			select: {
				name: true,
				description: true,
				goals: true,
				techStack: true,
				features: true,
				projectTypes: true,
				qaStrategyLevel: true,
				// The owning organization, for artifact mode's settled
				// decisions: read from the project row, never the caller.
				organizationId: true,
			},
		});

		if (!projectRow) {
			throw ApplicationFailure.nonRetryable(
				`Project not found: ${projectId}`,
				"PROJECT_NOT_FOUND",
			);
		}

		// Accepted To Be Overview entries are marked as planned once, here, so
		// every prompt below reads them that way (Fizzy #2188): the built-in
		// instructions, the user message's summary, the agent's
		// `projectContext` and the prompt activities' project block. With the
		// flag off the loader returns this same row. The organization is the
		// row's own. The stored row is kept for the echo check's allowlist.
		const project = await markPlannedOverviewFieldsForPrompt(projectRow, {
			projectId,
			organizationId: projectRow.organizationId,
		});

		// Send heartbeat after project fetch
		safeHeartbeat({
			phase: "loading_project",
			message: "Project context loaded",
			progress: 15,
		});

		// Log project context for debugging
		activityLogger.debug("Project context loaded for document generation", {
			projectId,
			projectName: project.name,
			hasDescription: !!project.description,
			descriptionLength: project.description?.length || 0,
			hasGoals: !!project.goals,
			goalsLength: project.goals?.length || 0,
			techStackCount: project.techStack?.length || 0,
			techStack: project.techStack?.slice(0, 5), // First 5 items
			featuresCount: project.features?.length || 0,
			features: project.features?.slice(0, 5), // First 5 items
			projectTypes: project.projectTypes,
		});

		// QA Strategy depth → boolean flags for the Handlebars template.
		// No custom Handlebars helpers exist in this repo, so branch on booleans.
		const qaDepthVariables = computeQaDepthFlags(project.qaStrategyLevel);

		// NEW: Fetch and render custom prompt if promptId provided
		let systemPrompt: string | undefined;
		// Artifact mode only: the answers members gave to the document's
		// Internal Analysis, carried into the prompt as settled decisions
		// (Fizzy #2946). Null for every other run, so their prompts are
		// today's.
		let settled: SettledDecisionsBlock | null = null;
		// The echo check of every live preview and of the final Main, built
		// once the prompt carried settled decisions. Null for every other run,
		// so nothing is checked. Artifact mode only.
		let echoGuard: ResponseEchoGuard | null = null;
		// The finding titles alone, each also counted when Main holds it
		// whole. Never refuses: a generation cannot retry, so a whole title
		// in the final Main is only logged, by key.
		let wholeTitleGuard: ResponseEchoGuard | null = null;
		if (artifact) {
			// Artifact mode: the client-only Main prompt at exactly the version
			// the run was planned with, on every attempt. The request's
			// `promptId` is ignored, and a prompt that cannot be rendered fails
			// the run: the built-in instructions below must never write a
			// client document.
			safeHeartbeat({
				phase: "loading_prompt",
				message: "Rendering the bound Proposal prompt",
				progress: 18,
			});

			const { renderPromptWithContext } = await import(
				"./prompt-activities"
			);

			let rendered: Awaited<ReturnType<typeof renderPromptWithContext>>;
			try {
				rendered = await renderPromptWithContext({
					promptId: artifact.promptId,
					versionNumber: artifact.promptVersionNumber,
					variables: qaDepthVariables,
					projectContext: {
						name: project.name,
						description: project.description ?? undefined,
						goals: project.goals ?? undefined,
						techStack: project.techStack,
						features: project.features,
						projectTypes:
							project.projectTypes.length > 0
								? project.projectTypes
								: undefined,
					},
					ragContexts: contexts,
					currentDocument: isRegeneration
						? undefined
						: currentDocument,
					userId,
					organizationId,
					documentType,
				});
			} catch (error) {
				if (!isPinnedPromptRefusal(error)) {
					// Transient: rethrown as it is, so the activity retries.
					throw error;
				}
				activityLogger.warn(
					"The bound Proposal prompt could not be rendered",
					{
						projectId,
						documentId,
						promptId: artifact.promptId,
						versionNumber: artifact.promptVersionNumber,
						error: errorCode(error),
					},
				);
				throw pinnedProposalPromptFailure();
			}
			if (
				rendered.version !== artifact.promptVersionNumber ||
				rendered.rendered.trim().length === 0
			) {
				activityLogger.warn(
					"The bound Proposal prompt rendered no usable text at its version",
					{
						projectId,
						documentId,
						promptId: artifact.promptId,
						versionNumber: artifact.promptVersionNumber,
						renderedVersion: rendered.version,
					},
				);
				throw pinnedProposalPromptFailure();
			}

			systemPrompt = rendered.rendered;
			resolvedPromptVersionId = rendered.versionId;
			activityLogger.info("Bound Proposal prompt rendered", {
				projectId,
				documentId,
				promptId: artifact.promptId,
				promptVersion: rendered.version,
				promptLength: systemPrompt.length,
			});

			safeHeartbeat({
				phase: "prompt_loaded",
				message: "Bound Proposal prompt rendered",
				progress: 22,
			});

			// Built once per attempt, for the person who started the run, in
			// the project's owning organization. The builder clears that
			// person as a member with access to the project itself: a project
			// guest, a closed gate, a document with no standing answer and
			// any error all yield null, which leaves the prompt as it was.
			if (documentId) {
				settled = await buildSettledDecisionsBlock({
					projectId,
					documentId,
					starterUserId: userId,
					organizationId: project.organizationId,
				});
			}
			// Everyone who can open the page reads the live preview, project
			// guests included, so each preview is checked as Main is before
			// it is saved. With nothing carried, nothing is checked. Main may
			// repeat, besides the document before this run, everything the
			// prompt carried outside the settled block: the supplied context,
			// the project information and the run's own instructions (its
			// ADDITIONAL USER INSTRUCTIONS, carried when not blank), which the
			// member who started it wrote (Fizzy #2946). One guard serves both
			// the live previews and the final check, and checks titles by the
			// long runs only, as answers are: a refusal here fails the run.
			// Its texts are never logged.
			if (settled) {
				const sourceContext = [
					...contexts,
					...promptProjectInformation(projectRow, contexts, project),
					...(prompt && prompt.trim().length > 0 ? [prompt] : []),
				];
				const previousMain = currentDocument ?? null;
				echoGuard = buildEchoGuard({
					carried: settled.carried,
					sourceContext,
					previousMain,
					wholeTitles: false,
				});
				wholeTitleGuard = buildEchoGuard({
					carried: {
						...settled.carried,
						responseTexts: [],
						responseKeys: [],
					},
					sourceContext,
					previousMain,
				});
				live?.guardEchoes(echoGuard);
			}
		} else if (promptId) {
			activityLogger.info(
				"Fetching custom prompt for document generation",
				{
					promptId,
					projectId,
				},
			);

			// Send heartbeat before prompt fetching
			safeHeartbeat({
				phase: "loading_prompt",
				message: "Fetching custom prompt",
				progress: 18,
			});

			const { renderPromptWithContext } = await import(
				"./prompt-activities"
			);

			try {
				const rendered = await renderPromptWithContext({
					promptId,
					variables: qaDepthVariables,
					projectContext: {
						name: project.name,
						description: project.description ?? undefined,
						goals: project.goals ?? undefined,
						techStack: project.techStack,
						features: project.features,
						projectTypes:
							project.projectTypes.length > 0
								? project.projectTypes
								: undefined,
					},
					ragContexts: contexts,
					// CRITICAL: Don't embed old document in custom prompt during regeneration.
					// Embedding it triggers editing/preservation mode which overrides the custom template.
					currentDocument: isRegeneration
						? undefined
						: currentDocument,
					// SECURITY: Pass tenant context for proper prompt access control
					userId,
					organizationId,
					// CRITICAL: Pass documentType for template-specific override instructions
					documentType,
				});

				systemPrompt = rendered.rendered;
				// The version that actually ran. Left unset, the workflow
				// attributes the run to the client's promptVersionId — a stale
				// pin when the prompt is bound at several tiers (Fizzy #2807).
				resolvedPromptVersionId = rendered.versionId;
				activityLogger.info("Custom prompt rendered successfully", {
					promptId,
					promptVersion: rendered.version,
					promptLength: systemPrompt.length,
				});

				// Send heartbeat after prompt rendering
				safeHeartbeat({
					phase: "prompt_loaded",
					message: "Custom prompt rendered",
					progress: 22,
				});
			} catch (error) {
				activityLogger.warn(
					"Failed to render custom prompt, using default",
					{
						promptId,
						error:
							error instanceof Error
								? error.message
								: "Unknown error",
					},
				);
				// Fall through to use default prompt building below
			}
		} else {
			// NEW: Try to fetch bound prompt for agent
			// IMPORTANT: Use rawDocumentType (uppercase) for database query, not normalized lowercase version
			activityLogger.debug("Fetching bound prompt for agent", {
				agentName: "project_document_generator",
				documentType: rawDocumentType, // Use raw (uppercase) for database query
			});

			// Send heartbeat before prompt fetching
			safeHeartbeat({
				phase: "loading_prompt",
				message: "Fetching bound prompt",
				progress: 18,
			});

			const { fetchAndRenderPrompt } = await import(
				"./prompt-activities"
			);

			try {
				const result = await fetchAndRenderPrompt({
					agentName: "project_document_generator",
					userId,
					organizationId,
					projectId,
					documentType: rawDocumentType, // Use raw (uppercase) for database query
					variables: qaDepthVariables,
					projectContext: {
						name: project.name,
						description: project.description ?? undefined,
						goals: project.goals ?? undefined,
						techStack: project.techStack,
						features: project.features,
						projectTypes:
							project.projectTypes.length > 0
								? project.projectTypes
								: undefined,
					},
					ragContexts: contexts,
					// CRITICAL: Don't embed old document in bound prompt during regeneration.
					currentDocument: isRegeneration
						? undefined
						: currentDocument,
				});

				if (result) {
					systemPrompt = result.rendered;
					resolvedPromptVersionId = result.promptVersionId;
					activityLogger.info("Bound prompt fetched and rendered", {
						promptId: result.promptId,
						promptName: result.promptName,
						scope: result.scope,
						promptLength: systemPrompt.length,
						promptPreview:
							systemPrompt.substring(0, 500) +
							(systemPrompt.length > 500 ? "..." : ""),
					});

					// Send heartbeat after prompt rendering
					safeHeartbeat({
						phase: "prompt_loaded",
						message: "Bound prompt rendered",
						progress: 22,
					});
				} else {
					activityLogger.debug(
						"No bound prompt found, using default prompt",
					);
				}
			} catch (error) {
				activityLogger.warn(
					"Failed to fetch bound prompt, using default",
					{
						error:
							error instanceof Error
								? error.message
								: "Unknown error",
					},
				);
			}
		}

		// Send heartbeat before model resolution
		safeHeartbeat({
			phase: "resolving_model",
			message: "Resolving AI model configuration",
			progress: 25,
		});

		// Get AI model using centralized single entry point
		// This handles all API key resolution, provider selection, and model creation
		const {
			model: fallbackModel,
			metadata: modelMetadata,
			trackUsage: trackModelUsage,
		} = await getAIModelWithMetadata(
			{ taskType: "COMPLEX" },
			{
				userId,
				organizationId,
				featureKey: "document-generation",
				promptVersionId: resolvedPromptVersionId ?? undefined,
				// Unset, not false: inside a run a person started, the run's own
				// marker decides (Fizzy #2939).
				planEligible: planEligible ? true : undefined,
			},
		);

		// Extract model info for agent headers
		const aiModel = modelMetadata.modelString;
		const aiProvider = modelMetadata.provider;
		// Use provider-specific base URL
		const aiGatewayUrl = DEFAULT_BASE_URLS[aiProvider] || undefined;

		activityLogger.info(
			"Using pre-issued AI token for document generation",
			{
				provider: aiProvider,
				model: aiModel,
				source: modelMetadata.selectionSource,
			},
		);

		// Track usage (fire-and-forget)
		trackModelUsage();

		// Send heartbeat after model resolution
		safeHeartbeat({
			phase: "model_resolved",
			message: `AI model resolved: ${aiProvider}/${aiModel}`,
			progress: 28,
		});

		// Connect to LangGraph agent with AI config headers
		// Agent receives token and exchanges it for API key via Fabric's exchange endpoint
		const agentUrl =
			process.env.PROJECT_DOCUMENT_GENERATOR_URL ||
			"http://localhost:8125";
		// Service-to-service auth — agent-core auth middleware verifies this
		// against the AGENT_API_KEY secret each agent container has.
		// Companion to PR #751, which added the same header to the
		// CopilotKit-driven path in apps/web/app/api/copilotkit/route.ts.
		const agentApiKey = process.env.AGENT_API_KEY?.trim();
		if (!agentApiKey) {
			activityLogger.error(
				"AGENT_API_KEY is not set — LangGraph agent will reject requests with 401",
			);
		}
		const client = new Client({
			apiUrl: agentUrl,
			defaultHeaders: {
				...(agentApiKey && {
					Authorization: `Bearer ${agentApiKey}`,
				}),
				"X-AI-Token": aiToken,
				"X-AI-Model": aiModel,
				...(aiGatewayUrl && { "X-AI-Base-URL": aiGatewayUrl }),
				"X-AI-Provider": aiProvider,
				"X-Tenant-User-ID": userId,
				...(organizationId && {
					"X-Tenant-Organization-ID": organizationId,
				}),
			},
		});

		// Send heartbeat before preflight check
		safeHeartbeat({
			phase: "preflight_check",
			message: "Checking agent availability",
			progress: 30,
		});

		// Brief preflight: wait for agent to be ready to avoid immediate ECONNREFUSED
		const preflightTimeout = Number(
			process.env.AGENT_PREFLIGHT_TIMEOUT_MS ?? 5000,
		);
		const preflightInterval = 300;
		let preflightOk = false;
		const deadline = Date.now() + preflightTimeout;
		let preflightAttempts = 0;
		while (Date.now() < deadline) {
			try {
				// Non-mutating call; confirms server is up and graph is registered
				await client.assistants.getSchemas(
					"project_document_generator",
				);
				preflightOk = true;
				break;
			} catch (_) {
				preflightAttempts++;
				// Send heartbeat every 2 seconds during preflight retries
				if (preflightAttempts % 7 === 0) {
					// ~2 seconds (7 * 300ms)
					safeHeartbeat({
						phase: "preflight_check",
						message: `Agent preflight retry ${preflightAttempts}`,
						progress: 30,
					});
				}
				await new Promise((r) => setTimeout(r, preflightInterval));
			}
		}
		if (!preflightOk) {
			activityLogger.warn(
				"Agent preflight did not succeed within timeout; proceeding with stream/fallback",
				{
					projectId,
					agentUrl,
				},
			);
			// Send heartbeat even if preflight failed
			safeHeartbeat({
				phase: "preflight_failed",
				message: "Agent preflight timeout, proceeding anyway",
				progress: 32,
			});
		} else {
			// Send heartbeat after successful preflight check
			safeHeartbeat({
				phase: "connecting",
				message: "Agent preflight check completed",
				progress: 32,
			});
		}

		// Default prompts for each document type when user doesn't provide custom instructions
		// When regenerating (currentDocument exists), add instructions for fresh content
		const regenerationPrefix = isRegeneration
			? "REGENERATE with a completely fresh approach. Do NOT repeat the same content - create an entirely NEW version with different structure, perspectives, and details. "
			: "";

		// CRITICAL: When RAG contexts exist (from vector search), they define the product scope
		// Don't inject wizard features as they override the actual product content from RAG
		// Use explicit flag if provided, otherwise fall back to checking for the project's own contexts
		// This distinction is important: fallback contexts (project description) should NOT suppress features,
		// and neither does vendor-marked company context (Fizzy #2719)
		const hasRagContexts =
			explicitHasRagContexts ?? hasProjectContextEntries(contexts);
		const featuresLine =
			!hasRagContexts && project.features.length > 0
				? `Features to cover: ${project.features.join(", ")}`
				: "";

		// Company context (Fizzy #2719): with vendor-marked entries present the
		// default Proposal permits one vendor section, so its lists below drop
		// the entries that section replaces and say where it goes. The agent's
		// system prompt says the same; the two must not disagree. Without
		// vendor entries every line is unchanged.
		const proposalHasVendorContext =
			documentType === "proposal" && hasVendorContextEntries(contexts);
		const proposalForbiddenSections = getProposalForbiddenSections({
			hasVendorContext: proposalHasVendorContext,
		}).join(", ");

		const DEFAULT_PROMPTS: Record<string, string> = {
			prd: `${regenerationPrefix}Create a PRD following the PM Standard v2 format for ${project.name}.

🚫 CRITICAL: Use this EXACT structure:
1. ## **PRD** - Title: ${project.name}, Owner, Status: Draft, Target Release, Links
2. ### **Benefit Hypothesis** - "If we [build X] for [who], then [measurable outcome] because [reason]"
3. ### **Overview** - Problem, Why now, Goal (max 3 goals), Non-goals
4. ### **Users / Personas** - Primary user, Secondary user, Internal user
5. ### **Success Metrics** - Table format with Goal | Metric columns + "How we'll measure"
6. ### **Scope** - ## **In Scope** and ## **Out of Scope** subsections
7. ### **Requirements** - ## **Must Have**, ## **Nice to Have**, **Non-Functional** (Performance, Security, Reliability)
8. ### **Key Flows / Use Cases** - 1. Happy path, 2. Edge cases, 3. Failure/recovery
9. ### **Dependencies / Risks** - Dependencies with owners/timing, Risks with mitigations
10. ### **Open Questions**, ### **Work Breakdown** (Epics, Features, Stories, Spikes)
11. ### **Stakeholders** (all roles), ### **Release Notes**

${featuresLine}
Tech Stack: ${project.techStack.join(", ")}

❌ DO NOT use these forbidden sections: ${PRD_FORBIDDEN_SECTIONS.join(", ")}`,
			proposal: `${regenerationPrefix}🛑 YOUR FIRST LINE MUST BE EXACTLY: ### **Project Proposal**

Create a project proposal for ${project.name} following the PM Standard v2 format.

## MANDATORY OUTPUT FORMAT

Your response MUST start with this EXACT header (each field on its own line):

### **Project Proposal**

**Title:** ${project.name}

**Client/Team:** [Client/Team Name]

**Sponsor:** [Sponsor Name]

**Owner:** [Owner Name]

**Date:** [Date]

**Version:** 1.0

**Links:** PRD · Timeline · Budget (if any) · Architecture (if any)

---

## MANDATORY SECTIONS (in this exact order):

### **Benefit Hypothesis** - "If we deliver [solution], then [impact] improves by [metric] because [reason]"
### **Overview** - Current state, Proposed solution, Outcome (bullet points)
### **Scope** - with ### **In Scope** and ### **Out of Scope** subsections
### **Deliverables** - Product, Engineering, Quality, Ops categories
### **Plan (Phases)** - Discovery, Build, Test & Launch, Post-launch (each with outputs + decision gate)
### **Success Metrics** - TABLE with Goal | Metric columns
### **Dependencies / Risks** - Dependencies with owners/timing, Risks with mitigations
### **Stakeholders** - All roles with names
### **Open Questions** - Unresolved items
### **Release Notes** - Plain language summary${proposalHasVendorContext ? `\n\n${getProposalVendorSectionInstructions()}` : ""}

## 🚫 FORBIDDEN (INSTANT FAILURE):

DO NOT create ANY of these sections:
- Executive Summary, Table of Contents, Problem Statement
- Objectives and Success Metrics (use Success Metrics table only)
- System Architecture, Data Models, Core Modules, Features and Modules
- Timeline, Roadmap, Milestones (use Plan/Phases instead)
- Budget, Resources, Financial Model, ROI Analysis
- Appendix, Terminology, Glossary, Sign-off, Approvals
- ANY numbered sections like "1. Overview", "2. Goals"
- "Prepared for:" / "Prepared by:" format

${featuresLine}
Tech Stack: ${project.techStack.join(", ")}

❌ FULL FORBIDDEN LIST: ${proposalForbiddenSections}

🚨 START YOUR RESPONSE WITH: ### **Project Proposal**`,
			design_system: `${regenerationPrefix}Create or update a complete Design System Markdown document (design.md) for ${project.name} using only the supplied project context.

Return Markdown only and include the required sections from Visual Theme & Atmosphere through Assets / Source References. Preserve relevant assets, links, repository paths, code examples, Mermaid diagrams, and source references. Never guess design values: write TBD for unsupported colors, typography, spacing, breakpoints, component states, or implementation details. Put missing decisions and contradictions in Design Gaps and Open Questions rather than silently resolving them. Validate consistency across tokens, components, responsive behavior, accessibility guidance, and implementation notes before returning the full document.

${featuresLine}
Tech Stack: ${project.techStack.join(", ")}`,
			business_case: `${regenerationPrefix}Create a decision-oriented Business Case for ${project.name}. This is NOT a PRD — stay at a decision-making altitude and focus on whether to fund/approve and what to do next.

Use this structure:
1. ## **Business Case** — Title: ${project.name}, Owner, Status, Decision Needed By, Links
2. ### **Executive Summary** — Decision ask (Approve / Reject / Approve Discovery / Approve Pilot), what we're solving, proposed approach, expected value, key risks
3. ### **Context & Case for Change** — Problem/opportunity, who is impacted and why now, goals (max 5) and non-goals
4. ### **Options Considered** — 2–4 options (Build / Buy / Partner / Extend existing / Do nothing) with pros/cons, rough cost/effort band, and time-to-value
5. ### **Recommended Option** — the recommendation and why it wins; what we are explicitly NOT doing now
6. ### **Scope (Business-Case Level)** — high-level in/out of scope and key dependencies
7. ### **Value Hypothesis & Success Metrics** — expected benefits plus a 3–7 row metrics table
8. ### **Risks, Constraints, and Mitigations**
9. ### **Delivery Approach** — lightweight phased plan with go/no-go gates
10. ### **Open Questions** — only decision-blocking questions
11. ### **Recommendation & Next Step** — recommended decision and immediate next steps

Use ONLY the provided project context. Do not invent facts, budgets, timelines, or ROI numbers — label anything unsupported as TBD or Assumed and add it to Open Questions. Tag non-trivial claims with a confidence level (Confirmed / Directionally Confirmed / Assumed / TBD).

${featuresLine}
Tech Stack: ${project.techStack.join(", ")}`,
			architecture: `${regenerationPrefix}Design a detailed technical architecture document for ${project.name} covering system components, data flow, technology choices (${project.techStack.join(", ")}), scalability considerations, and deployment strategy.`,
			technical_spec: `${regenerationPrefix}Write a detailed technical specification for ${project.name} including API designs, database schemas, component specifications, and implementation details for the tech stack: ${project.techStack.join(", ")}.`,
			user_story: `${regenerationPrefix}🛑 YOUR FIRST LINE OF OUTPUT MUST BE EXACTLY: # EPIC-001: [Title]

You are generating features for ACTUAL APP FUNCTIONALITY organized in Epic → Feature → Feature Item hierarchy.

❌ FORBIDDEN - DO NOT OUTPUT ANY OF THESE:
- Introduction or overview text
- "User Personas and Goals" section
- "Feature Format Template" section
- "Acceptance Criteria Patterns" section
- "Feature Sizing Guidelines" section
- "Example Stories" section
- ANY numbered section like "1. User Personas"
- ANY explanatory text before the first epic
- ANY feature about "defining personas", "creating templates", or "establishing guidelines"
- ANY meta-feature about documentation, specifications, or story formats
- Features where the role is "product team member" or "documentation writer"
- Flat list of feature items without Epic/Feature grouping
- Bold markers (**) around keywords like GIVEN, WHEN, THEN, roles

✅ YOUR EXACT OUTPUT FORMAT (start immediately with # EPIC-001:):

# EPIC-001: [Epic Title]

[1-2 sentence epic description]

## FEAT-001: [Feature Title]

[1-2 sentence feature description]

### F-001: [Feature Item Title]

Description

As a [role],
I want [goal],
So that [benefit].

Acceptance Criteria

GIVEN [context]
WHEN [action]
THEN [result]
AND [additional result]

GIVEN [edge case context]
WHEN [action]
THEN [expected result]

Notes / Links

Designs:
API:
Test data:

Release Notes

[1-2 sentence plain language summary]

---

### F-002: [Next Feature Item Title]

[Same structure...]

---

## FEAT-002: [Next Feature Title]

[Feature description]

### F-003: [Feature Item Title]

[Same structure...]

---

# EPIC-002: [Next Epic Title]

[Epic description]

## FEAT-003: [Feature Title]

[Continue with more features and feature items...]

RULES:
- 2-5 Epics grouping related features
- 2-4 Features per Epic
- Group related feature items under the same Feature
- Sequential numbering: EPIC-001/002, FEAT-001/002/003, F-001/002/003
- NO bold markers (**) around keywords - use plain text
- Each feature item MUST have all four sections: Description, Acceptance Criteria, Notes / Links, Release Notes
- Separate each feature item with --- horizontal rule

Generate 15-30 feature items for ${project.name}${!hasRagContexts && project.features.length > 0 ? ` covering: ${project.features.join(", ")}` : " based on the provided context documents"}

🚨 CRITICAL: The very first characters of your response must be: # EPIC-001:`,
			api_spec: `${regenerationPrefix}Generate a complete API specification document for ${project.name} including endpoints, request/response schemas, authentication, error handling, and usage examples.`,
			general: `${regenerationPrefix}Create comprehensive documentation for ${project.name} covering its purpose, features, and technical details.`,
		};

		// Build user prompt (fallback if no custom prompt)
		let fullPrompt: string;
		if (systemPrompt) {
			// Custom/bound prompt is set as systemPrompt and passed to the agent.
			// The user message (fullPrompt) should instruct the agent to follow
			// the custom system prompt rather than overriding it with defaults.
			const parts: string[] = [];

			if (isRegeneration) {
				parts.push(
					"REGENERATE this document from scratch following the instructions in the system prompt. " +
						"Create a completely NEW version — do NOT preserve the previous document's structure or content. " +
						"The system prompt contains the custom template and formatting requirements. " +
						"Adhere to its structure and guidelines precisely.",
				);
			} else {
				parts.push(
					"Generate the document following the instructions provided in the system prompt. " +
						"The system prompt contains the complete custom template and formatting requirements. " +
						"Adhere to its structure and guidelines precisely.",
				);
			}

			// Include project context summary for the user message
			parts.push(
				`\nProject: ${project.name}` +
					(project.description
						? `\nDescription: ${project.description}`
						: "") +
					(project.goals ? `\nGoals: ${project.goals}` : "") +
					(project.techStack.length > 0
						? `\nTech Stack: ${project.techStack.join(", ")}`
						: ""),
			);

			// Append any additional user-provided instructions
			if (prompt && prompt.trim().length > 0) {
				parts.push(`\n---\n\nADDITIONAL USER INSTRUCTIONS:\n${prompt}`);
			}

			// Settled decisions join after everything above, never in place
			// of it, and never through `contexts`: those become the numbered
			// references, the analysis's source material and its manifest.
			// Without a block this is `parts.join("\n")`, byte for byte.
			fullPrompt = joinSettledDecisions(parts.join("\n"), settled?.block);
		} else {
			// Build context string for fallback prompt with CRITICAL template enforcement instructions
			const contextString = buildRetrievedContextBlock(
				contexts,
				`## 🛑 FINAL REMINDER: TEMPLATE STRUCTURE IS MANDATORY

The contexts above are for CONTENT EXTRACTION ONLY. You MUST use the PM Standard v2 template structure:

For PRD documents:
- START with ## **PRD** header (Title, Owner, Status, Target Release, Links)
- THEN ## **Benefit Hypothesis** ("If we [build X] for [who], then [outcome] because [reason]")
- THEN ## **Overview** (Problem, Why now, Goal, Non-goals)
- Continue with Users/Personas, Success Metrics, Scope, Requirements, Key Flows, Dependencies/Risks, etc.

For Proposal documents:
- START with ### **Project Proposal** header block (Title, Client/Team, Sponsor, Owner, Date, Version, Links)
- THEN ### **Benefit Hypothesis** ("If we deliver [solution], then [impact] improves by [metric] because [reason]")
- THEN ### **Overview** (Current state, Proposed solution, Outcome)
- Continue with Scope (In/Out), Deliverables, Plan (Phases), Success Metrics, Dependencies/Risks, Stakeholders, Open Questions, Release Notes${proposalHasVendorContext ? `\n- ${getProposalVendorSectionReminder()}` : ""}

❌ PRD FORBIDDEN SECTIONS (NEVER USE): ${PRD_FORBIDDEN_SECTIONS.join(", ")}

❌ PROPOSAL FORBIDDEN SECTIONS (NEVER USE): ${proposalForbiddenSections}

For Feature documents:
- START with # EPIC-001: [Epic Title] (Epic → Feature → Feature Item hierarchy)
- Use ## FEAT-001: for Features, ### F-001: for Feature Items
- Each feature item has 4 sections: Description, Acceptance Criteria, Notes / Links, Release Notes
- NO bold markers (**) around keywords - use plain text
- NO flat feature item lists - must be grouped under Features and Epics

Extract CONTENT from the contexts above but output using the EXACT template structure.`,
			);

			// Add regeneration instructions if this is a regeneration
			const regenerationInstructions = isRegeneration
				? `\n\nIMPORTANT: This is a REGENERATION request. You MUST create completely NEW content with:
- Different structure and organization
- Fresh perspectives and insights
- New examples and details
- Alternative approaches where applicable
DO NOT simply rephrase or repeat the existing content.\n`
				: "";

			// CRITICAL: Include markdown formatting rules for proper GFM table syntax
			const formattingRules = getMarkdownFormattingRulesPrompt();

			// Get document-type-specific instructions from DEFAULT_PROMPTS (includes PM Standard v2 for PRD)
			const typeSpecificInstructions =
				DEFAULT_PROMPTS[documentType] || DEFAULT_PROMPTS.general;

			// Fallback: Combine document-type-specific instructions with project details
			// CRITICAL: When RAG contexts exist, they define the product - don't inject wizard features
			fullPrompt = `${typeSpecificInstructions}

Project Details:
- Name: ${project.name}
- Description: ${project.description || "N/A"}
- Goals: ${project.goals || "N/A"}
- Tech Stack: ${project.techStack.join(", ")}
${!hasRagContexts && project.features.length > 0 ? `- Features: ${project.features.join(", ")}` : ""}
- Project Types: ${project.projectTypes.join(", ") || "N/A"}

${prompt ? `Additional Instructions: ${prompt}` : ""}${contextString}${regenerationInstructions}

${formattingRules}`;
		}

		activityLogger.info(
			"Invoking LangGraph agent for document generation",
			{
				projectId,
				documentType,
				promptLength: fullPrompt.length,
				hasSystemPrompt: !!systemPrompt,
				systemPromptLength: systemPrompt?.length || 0,
				systemPromptPreview: systemPrompt?.substring(0, 200),
				isRegeneration,
				currentDocumentLength: currentDocument?.length || 0,
				contextCount: contexts.length,
			},
		);

		// Send heartbeat before starting stream
		safeHeartbeat({
			phase: "streaming",
			message: "Starting document generation stream",
			progress: 35,
		});

		// Stream document generation
		// Use null for thread_id to create a new thread for each document
		let documentContent = "";
		let chunkCount = 0; // Declare outside try block for use in catch
		// Set when the primary agent stream fails and the fallback takes over.
		// Read by both truncation branches so the surfaced error names the FIRST
		// failure rather than the fallback's symptom (Fizzy #2210).
		let primaryStreamFailure: string | undefined;
		// Hoist heartbeat state so the catch block can clean up on stream init failure
		const HEARTBEAT_INTERVAL_MS = 10000; // Send heartbeat every 10 seconds (well under 2m timeout)
		let streamComplete = false;
		let heartbeatLoop: ReturnType<typeof setInterval> | undefined;
		// Artifact mode's stream limits; every other run keeps today's race.
		let streamLimits: ProposalStreamLimits | undefined;
		// A research run without live sections keeps the row's last write
		// recent: its stream alone may outlast the page's silence ceiling.
		// Only with the attempt's identity, so the write is the child's own
		// attempt-scoped one; never the unscoped write a run without it makes.
		const researchProgress =
			!live &&
			allowWebResearch === true &&
			documentId &&
			generationStartedAt
				? new ResearchProgressKeepalive(
						() =>
							updateProjectDocumentStatus({
								documentId,
								status: "GENERATING",
								progress: RESEARCH_RUN_PROGRESS,
								generationStartedAt,
							}),
						{ projectId, documentId },
					)
				: undefined;
		try {
			// CRITICAL: Start background heartbeat loop BEFORE stream initialization.
			// The stream call can take a long time for complex documents (architecture, tech specs)
			// as the agent processes context before returning the first chunk.
			// Without early heartbeats, Temporal thinks the activity is dead and kills it.

			heartbeatLoop = setInterval(() => {
				if (!streamComplete) {
					safeHeartbeat({
						phase: "streaming",
						message:
							chunkCount > 0
								? `Processing document (${chunkCount} chunks received, ${documentContent.length} chars)`
								: "Waiting for agent to start generating...",
						progress:
							chunkCount > 0
								? Math.min(40 + chunkCount * 2, 90)
								: 36,
					});
					activityLogger.debug("Background heartbeat sent", {
						chunkCount,
						documentLength: documentContent.length,
					});
					// At most once a minute; stops with this loop on every
					// exit from the stream.
					researchProgress?.tick();
				}
			}, HEARTBEAT_INTERVAL_MS);

			// Resolve the per-document-type skill (Anthropic Agent Skills):
			// currently architecture docs get the "architecture-diagram" skill
			// eager-inlined into the prompt + the write_document_asset tool.
			// Only runs when a concrete documentId is provided (callers that
			// don't persist to a ProjectDocument skip this).
			const activeSkill = documentId
				? await resolveActiveSkillForDocumentType(documentType, {
						userId,
						organizationId,
					})
				: undefined;
			if (activeSkill) {
				activityLogger.info("Active skill loaded for document", {
					documentType,
					slug: activeSkill.slug,
					fileCount: activeSkill.files.length,
				});
			}

			// Artifact mode: the stream is cut by silence, not by the clock
			// (Fizzy #2946). A cut stops the heartbeat and live writing and
			// aborts the stream at once, as today's timeout does.
			if (live && attemptBudget) {
				streamLimits = new ProposalStreamLimits(
					attemptBudget,
					() => {
						clearInterval(heartbeatLoop);
						streamComplete = true;
						live.abort();
					},
					live.logIds(),
					// A run allowed to research may do it before its first
					// section, so its first chunk gets the research time on
					// top. The wall cap still bounds the whole stream.
					allowWebResearch === true
						? {
								extraFirstChunkMs:
									WEB_RESEARCH_STREAM_ALLOWANCE_MS,
							}
						: undefined,
				);
			}

			const stream = client.runs.stream(
				null, // thread_id - null creates a new thread
				"project_document_generator", // assistant_id (graph_id)
				{
					input: {
						messages: [
							{
								role: "user",
								content: fullPrompt,
							},
						],
						documentType,
						systemPrompt, // Pass system prompt to agent
						projectContext: {
							name: project.name,
							description: project.description ?? undefined,
							goals: project.goals ?? undefined,
							techStack: project.techStack,
							// CRITICAL: When RAG contexts exist, they define the product
							// Don't pass wizard features as they override RAG content
							features: hasRagContexts ? [] : project.features,
							projectTypes:
								project.projectTypes.length > 0
									? project.projectTypes
									: undefined,
						},
						// CRITICAL: Only pass ragContexts if NOT already embedded in systemPrompt
						// When systemPrompt comes from fetchAndRenderPrompt, it already includes RAG contexts
						// Passing them again causes double-RAG which confuses the AI
						ragContexts: systemPrompt ? [] : contexts,
						tools: [],
						// CRITICAL: Don't pass old document during regeneration.
						// The old document triggers editing/preservation mode in the agent's prompt builder,
						// which tells the model to preserve the old format instead of following the custom template.
						document: isRegeneration ? undefined : currentDocument,
						isRegeneration, // Flag to indicate this is a regeneration request
						// Teams integration state for server-side tool execution
						hasTeamsIntegration,
						// Only where a choice was offered: the agent opens its
						// web research tools only on `true`, and writes the
						// not-authorized notice only on `false`. A run that
						// offered none sends no key, and no notice is written.
						...(allowWebResearch !== undefined && {
							allowWebResearch,
						}),
						hasSlackIntegration,
						projectId,
						documentId,
						userId,
						organizationId,
						activeSkill,
					},
					// Artifact mode reads the agent's previews from `updates`
					// and can abort the stream; every other run sends exactly
					// today's payload.
					...(live
						? {
								streamMode: LIVE_SECTIONS_STREAM_MODES,
								signal: live.signal,
							}
						: {}),
				},
			);

			const collectPromise = (async () => {
				try {
					for await (const chunk of stream) {
						chunkCount++;
						// Counted as received, before any live write it causes.
						streamLimits?.observe(chunk.event);

						if (chunk.event === "values" && chunk.data) {
							const data = chunk.data as {
								document?: string;
								error?: unknown;
							};
							// The agent ended the run in an error, so it wrote no
							// document: the `document` beside it is at most the
							// last preview of a write that never completed
							// (Fizzy #2946). The run fails over as for a failed
							// stream.
							if (typeof data.error === "string" && data.error) {
								throw new Error(
									`Agent run ended with an error: ${data.error}`,
								);
							}
							if (data.document) {
								documentContent = data.document;
								// Log progress (heartbeat is handled by background loop)
								activityLogger.debug(
									"Document content received",
									{
										chunkCount,
										documentLength: documentContent.length,
									},
								);
							}
						} else if (live && chunk.event === "updates") {
							const partial = documentFromUpdate(chunk.data);
							if (partial) {
								await live.offer(partial);
							}
						}
					}
					return documentContent;
				} finally {
					// Ensure heartbeat loop is cleared
					clearInterval(heartbeatLoop);
					streamComplete = true;
				}
			})();
			if (live && streamLimits) {
				// The stream ends, a limit cuts it, or Temporal cancels the
				// attempt: a stream that ignores its abort holds neither of
				// the last two. Every timer goes on every exit.
				const cancelled = live.whenCancelled();
				try {
					const cutReason = await Promise.race([
						collectPromise.then(() => undefined),
						streamLimits.cut,
						cancelled.promise,
					]);
					if (cutReason !== undefined) {
						throw new Error(
							`Agent stream timeout after ${streamLimits.limitMs(cutReason)}ms (${cutReason})`,
						);
					}
				} finally {
					cancelled.dispose();
					streamLimits.dispose();
				}
			} else {
				// 5 minutes for longer documents, plus research time when a
				// person allowed it.
				const timeoutMs = agentStreamTimeoutMs({
					allowWebResearch,
					envValue: process.env.AGENT_STREAM_TIMEOUT_MS,
				});
				const timedOut = new Promise<string>((resolve) =>
					setTimeout(() => {
						clearInterval(heartbeatLoop); // Clear heartbeat loop on timeout
						streamComplete = true;
						// Nothing is written live once the run gives up on the stream.
						live?.abort();
						resolve("__TIMED_OUT__");
					}, timeoutMs),
				);
				const result = await Promise.race([collectPromise, timedOut]);
				if (result === "__TIMED_OUT__") {
					throw new Error(
						`Agent stream timeout after ${timeoutMs}ms`,
					);
				}
			}
			if (live?.cancelled) {
				// An aborted stream can end quietly instead of throwing.
				throw new Error("Agent stream cancelled");
			}
			const streamDuration = Date.now() - startTime;
			activityLogger.info("Document stream completed successfully", {
				projectId,
				documentType,
				documentLength: documentContent.length,
				chunkCount,
				streamDurationMs: streamDuration,
				streamDurationSeconds: (streamDuration / 1000).toFixed(2),
				...(streamLimits && {
					largestChunkGapMs: streamLimits.largestGapMs,
				}),
			});
			// The agent has finished the whole document: show its last
			// section now rather than after the visuals step. An empty
			// document is left to the direct fallback below.
			if (live && documentContent) {
				await live.finish(documentContent);
			}
		} catch (err) {
			// Clear the stream heartbeat loop — if stream() threw synchronously,
			// the collectPromise finally block never runs and the interval leaks.
			if (heartbeatLoop) {
				clearInterval(heartbeatLoop);
			}
			streamComplete = true;
			streamLimits?.dispose();

			// A preview repeated a settled decision's wording: the preview is
			// already cleared, and no fallback may stand in for this run.
			if (isResponseEchoed(err)) {
				throw err;
			}

			if (live) {
				if (live.cancelled) {
					// Temporal has given up on this attempt: nothing is left to
					// fall back for, and nothing may be written live after this.
					await live.stop();
					throw err;
				}
				// The gateway fallback below writes nothing live. The sections
				// written so far stay, marked as a stopped preview, so the page
				// never shows the previous body as current (Fizzy #2946); a
				// fallback that could not finish fails the attempt instead.
				await live.stop();
				assertFallbackTimeLeft(
					attemptBudget,
					live.logIds(),
					streamLimits?.cutReason,
				);
				await live.markStopped();
			}

			const streamDuration = Date.now() - startTime;
			// The primary failure is the CAUSE of everything that follows. Before
			// Fizzy #2210 it lived only in this warn line, so a user whose fallback
			// then truncated was told the document was too large — a claim about
			// their content, for a dependency that was never reached. Keep it.
			primaryStreamFailure =
				err instanceof Error ? err.message : String(err);
			activityLogger.warn(
				"Agent stream failed; falling back to Gateway generation",
				{
					projectId,
					documentType,
					chunkCount,
					streamDurationMs: streamDuration,
					error: err instanceof Error ? err.message : String(err),
					...(err instanceof Error && { stack: err.stack }),
					...(streamLimits && {
						cutReason: streamLimits.cutReason ?? null,
						largestChunkGapMs: streamLimits.largestGapMs,
					}),
				},
			);
			// Durable, and AWAITED. The fire-and-forget variant returns before the
			// insert lands and turns a write failure into a log line — which is the
			// same disappearing act this whole change exists to stop. The activity
			// must not complete before this settles, including when the fallback
			// below then SUCCEEDS: a generation that quietly ran on the degraded
			// path is exactly what nobody could see for two weeks.
			//
			// `organizationId` is deliberately omitted rather than guessed: the
			// recorder derives it from the project, and a project-scoped row written
			// without one is invisible in the organization's audit view.
			if (documentId) {
				// Heartbeat across the ledger write. The primary stream's own
				// interval was cleared just above, and the next beat is not sent
				// until the fallback starts — so a stalled INSERT (pool exhaustion,
				// a DB blip) could outlast the activity's heartbeat timeout and let
				// the server start a SECOND attempt while this one keeps running.
				// This is the branch that runs when infrastructure is already
				// degraded, which is exactly when that stall is plausible.
				const auditHeartbeatLoop = setInterval(() => {
					safeHeartbeat({
						phase: "recording_generation_failure",
						message: "Recording the generation failure",
						progress: 45,
					});
				}, 10_000);
				// Bounded. Heartbeating keeps Temporal from declaring the activity
				// dead, but it does not get the USER their document: until this
				// settles the fallback has not started. Observability must not
				// become a hard dependency of generation — least of all on the
				// branch that runs when the database may itself be the degraded
				// thing. Time out, log, and fall back.
				const AUDIT_WRITE_TIMEOUT_MS = 10_000;
				try {
					await Promise.race([
						recordAuditDurable({
							action: "project.document_generation.failed",
							severity: "warning",
							outcome: "failure",
							actor: {
								type: "system",
								nameSnapshot: "document-generation",
							},
							projectId,
							resource: {
								type: "project_document",
								id: documentId,
							},
							metadata: {
								documentType,
								phase: "agent_stream",
								error: primaryStreamFailure,
								streamDurationMs: streamDuration,
								chunkCount,
							},
						}),
						new Promise((_, reject) =>
							setTimeout(
								() =>
									reject(
										new Error(
											"audit write timed out; continuing to the fallback",
										),
									),
								AUDIT_WRITE_TIMEOUT_MS,
							),
						),
					]);
				} catch (auditError) {
					// Never let the ledger write replace the failure it describes.
					activityLogger.error(
						"Failed to record generation-failure audit row",
						{
							projectId,
							documentType,
							error:
								auditError instanceof Error
									? auditError.message
									: String(auditError),
						},
					);
				} finally {
					clearInterval(auditHeartbeatLoop);
				}
			}
			// Temporal cancelled the attempt during the handover: nothing is
			// left to fall back for.
			if (live?.cancelled) {
				throw err;
			}
			// A research run's stream may have used most of the page's
			// silence ceiling: the fallback starts from a fresh last write.
			researchProgress?.writeNow();
			documentContent = await runBoundedFallback({
				model: fallbackModel,
				modelMetadata,
				systemPrompt,
				fullPrompt,
				documentType,
				primaryStreamFailure,
				heartbeat: AGENT_FALLBACK_HEARTBEAT,
				live,
				attemptBudget,
				allowWebResearch,
			});
		}

		if (!documentContent) {
			activityLogger.warn(
				"No document content from agent; falling back to direct generation",
				{
					projectId,
					documentType,
				},
			);
			// As for the agent-stream fallback: the sections written so far
			// stay, marked as a stopped preview (Fizzy #2946).
			if (live) {
				if (live.cancelled) {
					await live.stop();
					throw new Error("Agent stream cancelled");
				}
				await live.stop();
				assertFallbackTimeLeft(
					attemptBudget,
					live.logIds(),
					streamLimits?.cutReason,
				);
				await live.markStopped();
			}
			researchProgress?.writeNow();
			documentContent = await runBoundedFallback({
				model: fallbackModel,
				modelMetadata,
				systemPrompt,
				fullPrompt,
				documentType,
				primaryStreamFailure,
				heartbeat: DIRECT_FALLBACK_HEARTBEAT,
				live,
				attemptBudget,
				allowWebResearch,
			});
			if (!documentContent) {
				throw new Error("Fallback generation produced empty content");
			}
		}

		// DEBUG: Check if AI output contains GFM table syntax
		// NOTE: contentPreview moved to debug level to avoid leaking user content in logs
		const hasTablePipes = documentContent.includes("|");
		const hasTableSeparator = /\|[-:]+\|/.test(documentContent);
		activityLogger.debug("Document content table check", {
			projectId,
			hasPipes: hasTablePipes,
			hasTableSeparator: hasTableSeparator,
			contentPreview: documentContent.slice(0, 500),
		});

		// Post-stream validation
		try {
			// documentType is already normalized to lowercase
			const requiredSections = getDocumentSections(
				documentType as DocumentType,
			)
				.filter((s: DocumentSection) => s.required)
				.map((s: DocumentSection) => s.name);

			// Pass original document for content preservation validation
			const validation = validateDocument(
				documentContent,
				documentType as DocumentType,
				requiredSections.length > 0 ? requiredSections : undefined,
				contexts,
				currentDocument, // Original document for content preservation checks
			);

			if (!validation.isValid && validation.errors.length > 0) {
				activityLogger.warn(
					"Document validation failed after generation",
					{
						projectId,
						documentType,
						documentLength: documentContent.length,
						errors: validation.errors,
						errorCount: validation.errors.length,
						score: validation.score,
						summary: validation.summary,
					},
				);
			} else {
				activityLogger.info("Document validation passed", {
					projectId,
					documentType,
					documentLength: documentContent.length,
					score: validation.score,
					warnings: validation.warnings.length,
					summary: validation.summary,
				});
			}

			// Log warnings
			if (validation.warnings.length > 0) {
				activityLogger.warn("Document validation warnings", {
					projectId,
					warnings: validation.warnings,
				});
			}
		} catch (validationError) {
			// Don't fail document generation if validation fails
			activityLogger.warn("Validation error (non-fatal):", {
				projectId,
				error:
					validationError instanceof Error
						? validationError.message
						: String(validationError),
			});
		}

		// Normalize HERE, at the single point the content leaves this activity,
		// rather than only inside `saveProjectDocument`. The workflow hands this
		// same string to BOTH the document write and `createDocumentVersion`, so
		// normalizing at the save seam alone left the version row holding text
		// that differs from the document at the same version number — and
		// restoring that version would put the artifacts back. `saveProjectDocument`
		// still normalizes defensively; the transform is a fixed point, so running
		// it twice costs nothing.
		//
		// Visual slots are spliced back first, at the same seam and for the same
		// reason (KTD17): a regeneration rewrites the whole body and the model may
		// drop, move, or echo a slot tag, so only the slots of the body this run
		// started from come back, under the same heading. With no slot on either
		// side this is `documentContent` unchanged.
		//
		// The planned marker the prompt carried (Fizzy #2188) is prompt-only:
		// a reply that copies it loses it here, before the echo check and
		// before the document and version writes.
		const content = normalizeQuoteArtifacts(
			preserveVisualMarkers(
				currentDocument,
				preserveVisualSlots(
					currentDocument,
					stripOverviewPlannedMarker(documentContent),
				),
			),
		);
		// A Main whose prompt carried settled decisions must not repeat an
		// answer's or a finding's wording: that text is internal, and Main
		// goes to the client. Runs that also appear in the source context, the
		// project information the prompt carried, the run's own instructions,
		// or the document before this run are theirs, not the answer's. Only
		// counts are logged, and the failure names no text.
		if (echoGuard) {
			const echo = checkEcho(echoGuard, content);
			if (echo.echoed) {
				activityLogger.warn(
					"Generated Main repeated a settled answer's wording; not saving it",
					{
						projectId,
						documentId,
						liveRunId: artifact?.liveRunId,
						...echoLogFields(echoGuard, echo),
					},
				);
				// Drop the preview now rather than leave it to the workflow's
				// failure handling.
				await live?.clear();
				throw responseEchoedFailure();
			}
		}
		if (wholeTitleGuard) {
			const titles = checkEcho(wholeTitleGuard, content);
			if (titles.echoed) {
				activityLogger.warn(
					"Generated Main holds a finding title whole; saving it",
					{
						projectId,
						documentId,
						liveRunId: artifact?.liveRunId,
						echoedTitles: titles.titleIndexes.length,
						echoedKeys: echoedStableKeys(
							wholeTitleGuard.carried,
							titles,
						),
					},
				);
			}
		}
		// Those slots are right only for the version they were lifted from, so
		// when one is involved the save must not land on a newer version. With
		// no slot on either side this reads nothing and returns undefined, and
		// the result below has exactly the two keys it always had.
		const baselineVersion = await bindRegenerationBaseline({
			documentId,
			currentDocument,
			generatedContent: documentContent,
		});
		// Logged only once nothing can refuse the result any more: an echo
		// refusal above never reads as a success first.
		const totalDuration = Date.now() - startTime;
		activityLogger.info("Document generation completed successfully", {
			projectId,
			documentType,
			documentLength: documentContent.length,
			wordCount: documentContent.split(/\s+/).length,
			totalDurationMs: totalDuration,
			totalDurationSeconds: (totalDuration / 1000).toFixed(2),
			// Artifact mode: how the stream ended, to tune its limits.
			...(streamLimits && {
				streamCutReason: streamLimits.cutReason ?? null,
				largestChunkGapMs: streamLimits.largestGapMs,
			}),
		});
		return {
			content,
			resolvedPromptVersionId,
			...(baselineVersion !== undefined ? { baselineVersion } : {}),
		};
	} catch (error) {
		const totalDuration = Date.now() - startTime;
		activityLogger.error("Failed to generate document", error, {
			projectId,
			documentType,
			contextCount: contexts.length,
			totalDurationMs: totalDuration,
			totalDurationSeconds: (totalDuration / 1000).toFixed(2),
		});
		// The member's plan ran out somewhere in this run — in the agent or the
		// fallback, whose error shapes differ. Surface the one non-retryable
		// type rather than whichever symptom arrived last (Fizzy #2939).
		// A bulk run on the shared plans: the agent's refusal reaches here in
		// whatever shape its stream ended with, so when the error does not
		// carry the plan's own, the shared plans are asked directly (Fizzy
		// #2770).
		const planExhausted = planEligible
			? chatGptPlanExhaustedError(userId)
			: waitForPlanReset
				? (findPlanExhausted(error) ??
					(await sharedPlansSpentError({ userId, organizationId })))
				: null;
		throw planExhausted ?? error;
	}
}

/**
 * Mermaid diagram language identifiers used to detect diagram code fences.
 */
const MERMAID_FENCE_LANGUAGES = new Set([
	"mermaid",
	"c4context",
	"c4container",
	"c4component",
	"c4deployment",
	"c4dynamic",
	"flowchart",
	"sequencediagram",
	"classdiagram",
	"statediagram",
	"erdiagram",
	"gantt",
	"pie",
	"mindmap",
	"timeline",
	"gitgraph",
	"journey",
	"quadrantchart",
	"sankey",
	"xychart",
	"block",
]);

const MERMAID_LANGUAGE_PATTERN =
	/^(mermaid|c4context|c4container|c4component|c4deployment|c4dynamic|flowchart|sequencediagram|classdiagram|statediagram|erdiagram|gantt|pie|mindmap|timeline|gitgraph|journey|quadrantchart|sankey|xychart|block|graph\s+[TL][BDRB])/i;

/**
 * Repair AI-generated markdown where mermaid code fences are left unclosed.
 *
 * A common AI failure mode is forgetting to close a mermaid fence before
 * continuing with headings or prose.  This causes the downstream TipTap
 * parser to swallow the entire remainder of the document into one code block.
 *
 * The repair walks line-by-line:
 *  - Inside a mermaid/diagram fence, a markdown heading (`## …`) signals
 *    the AI forgot to close the fence → auto-close before the heading.
 *  - A bare ` ``` ` (no language) followed by structured markdown is treated
 *    as a stray marker and discarded instead of opening a code block.
 */
/**
 * Read the output-token count a finished stream actually produced.
 *
 * Reported alongside the requested budget so a truncation says which of two very
 * different things happened: the provider clamped BELOW what we asked for (the
 * numbers disagree), or the model genuinely generated to the ceiling and was
 * still going (they match). Before Fizzy #2210 only the requested number was
 * printed, so those two cases were indistinguishable and the message blamed the
 * document for both.
 *
 * Never throws: a usage figure is diagnostic detail on an error path, and losing
 * it must not replace the truncation error with a different one.
 */
async function readOutputTokens(
	usage: PromiseLike<unknown>,
): Promise<number | undefined> {
	try {
		const resolved = await usage;
		if (
			typeof resolved === "object" &&
			resolved !== null &&
			"outputTokens" in resolved
		) {
			// Not always a plain number: since the AI SDK v6 provider interface
			// some providers report a `{ total, … }` breakdown instead, and a
			// bare typeof check drops the count on exactly those.
			// `readTokenCount` is the repo's reader for both shapes.
			const raw = (resolved as { outputTokens?: unknown }).outputTokens;
			// A reported ZERO is the most diagnostic value there is on this path:
			// the provider admitted the request and produced nothing. Collapsing it
			// into "unreported" would hide exactly the case the two numbers exist
			// to separate, so only an ABSENT field returns undefined.
			if (raw === undefined || raw === null) {
				return undefined;
			}
			return readTokenCount(raw);
		}
		return undefined;
	} catch {
		return undefined;
	}
}

/**
 * The sentence a fallback's failure ends with when the primary agent stream
 * failed first. That failure may be a service that could not be reached, a
 * stream that was cut, or an error the agent itself ended its run with, so
 * the sentence names no cause and quotes nothing, for the reasons
 * {@link describeTruncation} gives; it points the reader to the audit log.
 */
const FALLBACK_CAUSE_NOTE =
	" This ran as a fallback because the primary document generation did not complete; an administrator can find the underlying error in the audit log.";

/**
 * Build the user-facing message for a generation that stopped on the model's
 * output-token limit.
 *
 * Deliberately does NOT claim the document is too large. That claim was in the
 * old message unconditionally, and it was usually false: this branch is only
 * reachable after the primary agent already failed, and the document that
 * produced the original report needed roughly a third of the budget the message
 * accused it of exceeding. State the numbers, name the first failure, and let
 * the reader draw the conclusion the evidence supports.
 */
function describeTruncation(input: {
	documentType: string;
	requestedBudget: number | undefined;
	observedOutputTokens: number | undefined;
	primaryStreamFailure: string | undefined;
}): string {
	const budget = input.requestedBudget ?? "provider default";
	const produced =
		input.observedOutputTokens === undefined
			? "an unreported number of"
			: `${input.observedOutputTokens}`;

	// Points at the FIRST failure without naming or quoting it.
	// `primaryStreamFailure` is the generation client's own error text — an HTTP
	// body from the internal service, a socket error carrying its host and port,
	// or the error the agent ended its run with — and this string is rendered
	// verbatim to every project member through `generationError`. The raw cause
	// belongs in the audit ledger, which is admin-gated; here it would be both
	// unusable to the reader and an internal-topology leak.
	const cause = input.primaryStreamFailure ? FALLBACK_CAUSE_NOTE : "";

	return `Document generation for "${input.documentType}" stopped at the model's output-token limit after producing ${produced} tokens against a requested budget of ${budget}.${cause}`;
}

/**
 * The failure of a fallback that ended for any reason but stopping by itself
 * or the output-token limit: a stream that died part-way, a content filter, or
 * an ending the provider does not explain (Fizzy #2946). Rendered to every
 * project member like {@link describeTruncation}, so it names the finish
 * reason and quotes nothing.
 */
function describeUnfinished(input: {
	documentType: string;
	finishReason: string | undefined;
	primaryStreamFailure: string | undefined;
}): string {
	const cause = input.primaryStreamFailure ? FALLBACK_CAUSE_NOTE : "";

	return `Document generation for "${input.documentType}" ended before the document was finished (finish reason: ${input.finishReason ?? "none reported"}), so the partial document was not saved.${cause}`;
}

export function repairMalformedMermaidFences(source: string): string {
	const lines = source.split("\n");
	const output: string[] = [];
	let inFence = false;
	let fenceLanguage = "";
	let fenceBody: string[] = [];

	const flushFence = () => {
		if (!inFence) {
			return;
		}
		output.push(`\`\`\`${fenceLanguage}`.trimEnd());
		output.push(...fenceBody);
		output.push("```");
		inFence = false;
		fenceLanguage = "";
		fenceBody = [];
	};

	for (const line of lines) {
		const trimmed = line.trim();

		// Detect fence opening
		if (!inFence && trimmed.startsWith("```")) {
			const lang = trimmed.slice(3).trim().toLowerCase();

			// A bare ``` with no language — check if the next non-empty content
			// is structured markdown.  If so, skip it (stray marker).
			if (!lang) {
				inFence = true;
				fenceLanguage = "";
				fenceBody = [];
				continue;
			}

			inFence = true;
			fenceLanguage = lang;
			fenceBody = [];
			continue;
		}

		// Detect fence closing
		if (inFence && trimmed === "```") {
			flushFence();
			continue;
		}

		if (inFence) {
			// Detect language on first non-empty line for bare fences
			if (
				!fenceLanguage &&
				fenceBody.length === 0 &&
				trimmed &&
				/^[a-z0-9_+-]+$/i.test(trimmed)
			) {
				fenceLanguage = trimmed.toLowerCase();
				continue;
			}

			// Auto-close mermaid fences when a heading is encountered
			const isMermaid =
				MERMAID_FENCE_LANGUAGES.has(fenceLanguage) ||
				MERMAID_LANGUAGE_PATTERN.test(fenceLanguage);

			if (isMermaid && /^#{1,6}\s/.test(trimmed)) {
				flushFence();
				output.push(line);
				continue;
			}

			// A bare ``` (no language) with structured markdown → discard fence,
			// emit accumulated body as regular markdown
			if (!fenceLanguage && /^#{1,6}\s/.test(trimmed)) {
				for (const bodyLine of fenceBody) {
					output.push(bodyLine);
				}
				inFence = false;
				fenceLanguage = "";
				fenceBody = [];
				output.push(line);
				continue;
			}

			fenceBody.push(line);
			continue;
		}

		// Detect bare mermaid keyword on its own line (no ``` prefix).
		// AI sometimes outputs just "mermaid" followed by diagram content
		// instead of "```mermaid".  Only treat as a fence if the NEXT
		// non-empty line starts with a known diagram type declaration,
		// so we don't accidentally swallow the word "mermaid" in prose.
		if (
			trimmed.toLowerCase() === "mermaid" &&
			trimmed.length === 7 // exact match, not "mermaid-like-word"
		) {
			// Look ahead for a diagram type declaration
			const remaining = lines.slice(lines.indexOf(line) + 1);
			const nextNonEmpty = remaining.find((l) => l.trim().length > 0);
			const diagramStarters =
				/^(C4Context|C4Container|C4Component|C4Deployment|C4Dynamic|flowchart|graph\s|sequenceDiagram|classDiagram|stateDiagram|erDiagram|gantt|pie|mindmap|timeline|gitGraph|journey|quadrantChart|sankey|xychart|block-beta)/i;
			if (nextNonEmpty && diagramStarters.test(nextNonEmpty.trim())) {
				inFence = true;
				fenceLanguage = "mermaid";
				fenceBody = [];
				continue;
			}
		}

		output.push(line);
	}

	// Flush any remaining unclosed fence at end of document
	flushFence();

	return output.join("\n");
}

// =============================================================================
// Stale regeneration guards (visual slots, and the Proposal artifact run)
// =============================================================================

// A regeneration whose document moved on is abandoned with the failure type
// `DOCUMENT_GENERATION_STALE`, imported from the shared contracts rather than
// declared here: what crosses the activity boundary is the serialized type
// STRING, and a non-function export of this module would be registered
// alongside the activities. Non-retryable: a moved document stays moved, and
// retrying would only race whoever moved it.

/**
 * Written for the person who opens the document: the workflow's existing
 * failure path stores it as the row's `generationError`.
 */
const STALE_REGENERATION_MESSAGE =
	"This document changed while it was being regenerated, so the regenerated text was discarded and the newer version was kept. Regenerate again to start from the current version.";

function staleRegenerationFailure(details: {
	documentId: string;
	phase: "generation" | "save" | "version";
	baselineVersion?: number;
	actualVersion?: number;
}): ApplicationFailure {
	activityLogger.warn(
		"Abandoning a stale regeneration: the document moved past the version its visual slots were lifted from",
		details,
	);
	return ApplicationFailure.nonRetryable(
		STALE_REGENERATION_MESSAGE,
		DOCUMENT_GENERATION_STALE,
	);
}

/**
 * Written for the same reader. Rarely seen: the FAILED write it leads to is
 * guarded by the same run, so on a document a newer run owns it is a no-op.
 */
const SUPERSEDED_RUN_MESSAGE =
	"A newer generation of this document started, so this run's text was discarded and the newer generation was left to finish.";

/**
 * A Proposal artifact run (Fizzy #2801) whose document a newer run has taken
 * over: planning a run points the document's `liveRunId` at it, so a run that
 * no longer matches must not save, version or fail the newer run's Main. The
 * same failure type as a stale regeneration, so the workflow takes the path it
 * already takes for one.
 */
function supersededRunFailure(details: {
	documentId: string;
	liveRunId: string;
	phase: "save" | "version";
}): ApplicationFailure {
	activityLogger.warn(
		"Abandoning a superseded Proposal run: a newer run owns the document",
		details,
	);
	return ApplicationFailure.nonRetryable(
		SUPERSEDED_RUN_MESSAGE,
		DOCUMENT_GENERATION_STALE,
	);
}

/**
 * A legacy (non-artifact) attempt of a batch, setup or single dispatch whose
 * document no longer belongs to it (Fizzy #2946): a newer run restamped the
 * attempt's identity, or the row left the running statuses — a person's save
 * over a stalled Proposal run completed it, or the stale-generation sweep
 * failed it. The same failure type as a stale regeneration, so the workflow
 * takes the path it already takes for one; the message the FAILED write would
 * store is rarely seen, as that write is scoped to the same attempt.
 */
function endedAttemptFailure(details: {
	documentId: string;
	generationStartedAt: string;
	phase: "save";
	actualStartedAt: Date | null | undefined;
	actualStatus: string | undefined;
}): ApplicationFailure {
	activityLogger.warn(
		"Abandoning a generation attempt that no longer holds its document",
		details,
	);
	const superseded =
		details.actualStartedAt != null &&
		details.actualStartedAt.getTime() !==
			new Date(details.generationStartedAt).getTime();
	return ApplicationFailure.nonRetryable(
		superseded ? SUPERSEDED_RUN_MESSAGE : STALE_REGENERATION_MESSAGE,
		DOCUMENT_GENERATION_STALE,
	);
}

/**
 * The statuses a legacy attempt's writes require: the run is still writing
 * the document.
 */
const ATTEMPT_RUNNING_STATUSES = ["QUEUED", "GENERATING"] as const;

function isAttemptRunning(status: string | undefined): boolean {
	return (ATTEMPT_RUNNING_STATUSES as readonly string[]).includes(
		status ?? "",
	);
}

/**
 * The version a regeneration's spliced body is right for, when a visual slot
 * is involved (Fizzy #2589, KTD17).
 *
 * `preserveVisualSlots(currentDocument, generated)` puts back the slots of
 * `currentDocument` — the body the API read when the run was dispatched,
 * possibly an hour ago behind the dependency queue. Writing that body over a
 * document a person has since changed restores the OLD slot layout: a slot
 * they added disappears, one they deleted comes back, one they moved jumps
 * back. So this binds the stored version to that body: the stored document
 * must still hold exactly `currentDocument`, and its version then becomes the
 * baseline `saveProjectDocument` writes against. A document that no longer
 * holds it has already moved, and the run is abandoned here, before a write
 * is ever attempted.
 *
 * Slot-conditional — the same rule the v1 API route applies: only when the
 * body the slots were lifted from, or the generated body, holds a slot. With
 * no slot on either side this returns undefined WITHOUT reading anything, so
 * a slot-free regeneration's queries and writes are exactly today's. (The
 * spliced result can only hold slots `currentDocument` held, since the splice
 * strips every tag the model wrote, so these two tests cover it.)
 *
 * With no `currentDocument` at all nothing was lifted, so there is no body to
 * bind: the read itself is the baseline, and the save still refuses a write
 * that lands between it and the save.
 */
async function bindRegenerationBaseline(params: {
	documentId: string | undefined;
	currentDocument: string | undefined;
	generatedContent: string;
}): Promise<number | undefined> {
	const { documentId, currentDocument, generatedContent } = params;
	if (!documentId) {
		return undefined;
	}
	if (!hasVisualSlots(currentDocument) && !hasVisualSlots(generatedContent)) {
		return undefined;
	}

	const stored = await db.projectDocument.findUnique({
		where: { id: documentId },
		select: { content: true, version: true },
	});
	if (!stored) {
		// The save reports a missing document the way it always has.
		return undefined;
	}
	if (currentDocument !== undefined && stored.content !== currentDocument) {
		throw staleRegenerationFailure({
			documentId,
			phase: "generation",
			actualVersion: stored.version,
		});
	}
	return stored.version;
}

/**
 * The statuses a save moves to COMPLETE; it leaves any other status as it is.
 */
const SAVE_COMPLETES_STATUSES: ReadonlySet<string> = new Set([
	"DRAFT",
	"GENERATING",
]);

/**
 * Write a regeneration only while the guards it was given still hold. Each
 * guard is optional and joins the WHERE clause only when given:
 *
 * - `baselineVersion` (visual slots, Fizzy #2589): the document is still at
 *   the version its slots were lifted from.
 * - `liveRunId` (Proposal artifact run, Fizzy #2801): the document's live run
 *   is still this one, so a run a newer one superseded cannot overwrite the
 *   newer Main. This write also drops the run's live preview and keeps
 *   `liveRunId`, so a retry can recognize its own commit.
 * - `baselineContentHash` (Proposal artifact run): the body is still the one
 *   the run was planned against. A rejected regeneration rewinds the version,
 *   and its fallback rewrites the body without moving it, so the version
 *   alone cannot see those edits. The body read here joins the WHERE clause,
 *   so one landing after the read is caught as well.
 * - `generationStartedAt` (a legacy attempt of a batch, setup or single
 *   dispatch, Fizzy #2946): the document is still this attempt's and still
 *   running — QUEUED or GENERATING at exactly that `generationStartedAt`. A
 *   newer run restamps it, and a person's save over a stalled run or the
 *   stale-generation sweep moves the status on; either way the run no longer
 *   owns the body. As under the run guard, a retry after a lost result finds
 *   the row already completed with exactly this body and writes nothing.
 *
 * The same writes as the unguarded save — the pre-regeneration snapshot, then
 * content, word count and status — but in ONE transaction, and the update is
 * conditional (`updateMany` with each guard in its WHERE, the shape of
 * `updateDocument`'s `expectedVersion` path). A write that lands between the
 * read and the update makes it match no row, and the throw rolls the snapshot
 * back with it: on a conflict nothing at all is written.
 *
 * The snapshot is therefore not best-effort here as it is on the unguarded
 * path: a failed statement aborts a Postgres transaction, so it cannot be
 * swallowed and carried past. A snapshot failure fails the attempt, which
 * retries like any database error. The version is not bumped here — as on the
 * unguarded path, `createDocumentVersion` does that, against the same guards
 * (see {@link createVersionWithGuards}). A retried attempt after a lost result
 * under the version guard alone finds the same version and rewrites the same
 * body; under the run guard it writes nothing when the row already holds
 * exactly what this save writes.
 *
 * Resolves with the project id and type of the row it wrote, for the nudge
 * that announces the write once it has committed, and with nothing when it
 * wrote nothing.
 */
async function saveWithGuards(params: {
	documentId: string;
	content: string;
	baselineVersion?: number;
	liveRunId?: string;
	baselineContentHash?: string;
	generationStartedAt?: string;
}): Promise<RunNudgeTarget | undefined> {
	const {
		documentId,
		content,
		baselineVersion,
		liveRunId,
		baselineContentHash,
		generationStartedAt,
	} = params;
	const attemptStartedAt =
		generationStartedAt !== undefined
			? new Date(generationStartedAt)
			: undefined;
	const wordCount = countDocumentWords(content);

	return await db.$transaction(async (tx) => {
		const currentDoc = await tx.projectDocument.findUnique({
			where: { id: documentId },
			select: {
				status: true,
				content: true,
				version: true,
				lastEditedBy: true,
				projectId: true,
				type: true,
				...(liveRunId !== undefined && {
					liveRunId: true,
					liveContent: true,
				}),
				...(attemptStartedAt !== undefined && {
					generationStartedAt: true,
				}),
			},
		});
		if (!currentDoc) {
			throw new Error(`Document not found: ${documentId}`);
		}
		if (generationStartedAt !== undefined) {
			const sameAttempt =
				currentDoc.generationStartedAt?.getTime() ===
				new Date(generationStartedAt).getTime();
			// An earlier attempt of this activity committed exactly this save:
			// the attempt's identity, this body, and the status the save moved
			// it to. Writing again could only overwrite an edit made since.
			if (
				sameAttempt &&
				currentDoc.content === content &&
				currentDoc.status === "COMPLETE"
			) {
				activityLogger.info(
					"Project document already saved by an earlier attempt of this run",
					{ documentId, generationStartedAt },
				);
				return;
			}
			if (!sameAttempt || !isAttemptRunning(currentDoc.status)) {
				throw endedAttemptFailure({
					documentId,
					generationStartedAt,
					phase: "save",
					actualStartedAt: currentDoc.generationStartedAt,
					actualStatus: currentDoc.status,
				});
			}
		}
		if (liveRunId !== undefined) {
			if (currentDoc.liveRunId !== liveRunId) {
				throw supersededRunFailure({
					documentId,
					liveRunId,
					phase: "save",
				});
			}
			// The row already holds exactly what this save writes — the body,
			// no preview, and a status the save would leave as it is — so an
			// earlier attempt of this run committed it, and writing again could
			// only overwrite an edit made since. Not the body alone: a
			// regeneration can reproduce the text it replaces, and its first
			// save must still complete the document.
			if (
				currentDoc.content === content &&
				currentDoc.liveContent === null &&
				!SAVE_COMPLETES_STATUSES.has(currentDoc.status)
			) {
				activityLogger.info(
					"Project document already saved by an earlier attempt of this run",
					{ documentId, liveRunId },
				);
				return;
			}
		}
		if (
			(baselineVersion !== undefined &&
				currentDoc.version !== baselineVersion) ||
			(baselineContentHash !== undefined &&
				contentIdentity(currentDoc.content) !== baselineContentHash)
		) {
			throw staleRegenerationFailure({
				documentId,
				phase: "save",
				baselineVersion,
				actualVersion: currentDoc.version,
			});
		}

		if (currentDoc.content && currentDoc.content.trim().length > 0) {
			const existingVersion = await tx.documentVersion.findFirst({
				where: { documentId, version: currentDoc.version },
			});
			if (!existingVersion) {
				await tx.documentVersion.create({
					data: {
						documentId,
						version: currentDoc.version,
						content: currentDoc.content,
						changeDescription: "Pre-regeneration snapshot (auto)",
						// The snapshot holds the body being replaced, so its
						// author is whoever wrote that body, as in
						// `updateDocument`; the description names the
						// regeneration replacing it (Fizzy #2946).
						changedBy: currentDoc.lastEditedBy,
					},
				});
			}
		}

		// The unguarded save's status rule, unchanged.
		const newStatus = SAVE_COMPLETES_STATUSES.has(currentDoc.status)
			? "COMPLETE"
			: currentDoc.status;
		const { count } = await tx.projectDocument.updateMany({
			where: {
				id: documentId,
				...(baselineVersion !== undefined && {
					version: baselineVersion,
				}),
				...(liveRunId !== undefined && { liveRunId }),
				...(baselineContentHash !== undefined && {
					content: currentDoc.content,
				}),
				...(attemptStartedAt !== undefined && {
					generationStartedAt: attemptStartedAt,
					status: { in: [...ATTEMPT_RUNNING_STATUSES] },
				}),
			},
			data: {
				content,
				wordCount,
				status: newStatus,
				...(liveRunId !== undefined && { liveContent: null }),
				updatedAt: new Date(),
			},
		});
		if (count !== 1) {
			const actual = await tx.projectDocument.findUnique({
				where: { id: documentId },
				select: {
					version: true,
					...(liveRunId !== undefined && { liveRunId: true }),
					...(attemptStartedAt !== undefined && {
						generationStartedAt: true,
						status: true,
					}),
				},
			});
			if (liveRunId !== undefined && actual?.liveRunId !== liveRunId) {
				throw supersededRunFailure({
					documentId,
					liveRunId,
					phase: "save",
				});
			}
			if (
				generationStartedAt !== undefined &&
				(actual?.generationStartedAt?.getTime() !==
					new Date(generationStartedAt).getTime() ||
					!isAttemptRunning(actual?.status))
			) {
				throw endedAttemptFailure({
					documentId,
					generationStartedAt,
					phase: "save",
					actualStartedAt: actual?.generationStartedAt,
					actualStatus: actual?.status,
				});
			}
			throw staleRegenerationFailure({
				documentId,
				phase: "save",
				baselineVersion,
				actualVersion: actual?.version,
			});
		}

		activityLogger.info("Project document saved against its guards", {
			documentId,
			wordCount,
			status: newStatus,
			baselineVersion,
			liveRunId,
			generationStartedAt,
		});
		return { projectId: currentDoc.projectId, type: currentDoc.type };
	});
}

/**
 * The body `saveProjectDocument` writes for a generated string.
 *
 * Normalize malformed mermaid code fences before persisting. AI models
 * sometimes forget to close a mermaid fence before continuing with markdown
 * headings, causing all subsequent content to be swallowed into one giant
 * code block. We repair this at save-time so the stored document is always
 * well-formed.
 *
 * The guarded version step recomputes it from the same string to tell
 * whether the regenerated body is still the live one, and an artifact run's
 * live preview is normalized with it so it shows what the save will store.
 */
function contentAsSaved(rawContent: string): string {
	// The planned marker is prompt-only (Fizzy #2188): the live preview and
	// the save never store it.
	return normalizeQuoteArtifacts(
		repairMalformedMermaidFences(stripOverviewPlannedMarker(rawContent)),
	);
}

/**
 * Save generated document to database
 * Preserves existing status unless document is new (DRAFT)
 *
 * When the document already has content (regeneration), a version snapshot
 * of the previous content is created first. This ensures the user can
 * recover the old content from version history even if they close the page
 * before accepting/rejecting the regeneration.
 *
 * `options.baselineVersion` comes from `generateDocumentWithAgent`, only when
 * a visual slot is involved. With it the write is conditional on the
 * document still being at that version. `options.liveRunId` is a Proposal
 * artifact run's guard (Fizzy #2801): with it the write is conditional on the
 * document's live run still being this one, clears the live preview, and a
 * superseded run's save is refused as stale. `options.generationStartedAt`
 * is a legacy attempt's identity (Fizzy #2946), ignored under the run guard:
 * with it the write is conditional on the document still being that attempt's
 * and still running, so a batch, setup or single dispatch reaching it late
 * cannot overwrite a person's save or a newer run's body. Any of them selects
 * {@link saveWithGuards}; without all — every slot-free regeneration outside
 * an artifact run that names no attempt, and any run whose generation
 * finished before the fields existed — the save below is unchanged.
 *
 * A save that wrote is announced to the project's open pages once it has
 * committed (Fizzy #2946; see {@link nudgeRun}): it is the write that ends
 * the run. A refused save, and a retry that finds its earlier attempt's
 * commit, announce nothing, as a retried start does not.
 */
export async function saveProjectDocument(
	documentId: string,
	rawContent: string,
	// Kept in the activity's call shape, which running workflows pass by
	// position. The regenerating user is no longer stored: the snapshot of
	// the replaced body is credited to whoever wrote it (Fizzy #2946).
	_userId?: string,
	options?: {
		baselineVersion?: number;
		baselineContentHash?: string;
		generationStartedAt?: string;
	} & Partial<ProposalLiveRunGuard>,
): Promise<void> {
	activityLogger.info("Saving project document", { documentId });

	const content = contentAsSaved(rawContent);

	const baselineVersion = options?.baselineVersion;
	const liveRunId = options?.liveRunId;
	const baselineContentHash = options?.baselineContentHash;
	const generationStartedAt =
		liveRunId === undefined ? options?.generationStartedAt : undefined;
	if (
		baselineVersion !== undefined ||
		liveRunId !== undefined ||
		baselineContentHash !== undefined ||
		generationStartedAt !== undefined
	) {
		try {
			const written = await saveWithGuards({
				documentId,
				content,
				baselineVersion,
				liveRunId,
				baselineContentHash,
				...(generationStartedAt !== undefined && {
					generationStartedAt,
				}),
			});
			if (written) {
				await nudgeRun("saved", documentId, written);
			}
		} catch (error) {
			// A stale refusal was already logged as the warning it is.
			const isStale =
				error instanceof ApplicationFailure &&
				error.type === DOCUMENT_GENERATION_STALE;
			if (!isStale) {
				activityLogger.error("Failed to save project document", error, {
					documentId,
				});
			}
			throw error;
		}
		return;
	}

	try {
		// Get current document to preserve status and snapshot existing content
		const currentDoc = await db.projectDocument.findUnique({
			where: { id: documentId },
			select: {
				status: true,
				content: true,
				version: true,
				lastEditedBy: true,
				projectId: true,
				type: true,
			},
		});

		if (!currentDoc) {
			throw new Error(`Document not found: ${documentId}`);
		}

		// Snapshot the previous content before overwriting (regeneration safety net).
		// If the user closes the page before accepting/rejecting, this version
		// record lets them recover the old content from version history.
		const hasExistingContent =
			currentDoc.content && currentDoc.content.trim().length > 0;
		if (hasExistingContent) {
			try {
				// Check if a version for the current version number already exists
				const existingVersion = await db.documentVersion.findFirst({
					where: {
						documentId,
						version: currentDoc.version,
					},
				});

				if (!existingVersion) {
					await db.documentVersion.create({
						data: {
							documentId,
							version: currentDoc.version,
							content: currentDoc.content,
							changeDescription:
								"Pre-regeneration snapshot (auto)",
							// The body's author, as in the guarded save.
							changedBy: currentDoc.lastEditedBy,
						},
					});

					activityLogger.info(
						"Created pre-regeneration version snapshot",
						{
							documentId,
							version: currentDoc.version,
						},
					);
				}
			} catch (snapshotError) {
				// Non-fatal — saving the new content is more important
				activityLogger.warn(
					"Failed to create pre-regeneration snapshot",
					{
						documentId,
						error:
							snapshotError instanceof Error
								? snapshotError.message
								: "Unknown error",
					},
				);
			}
		}

		// Calculate word count
		const wordCount = countDocumentWords(content);

		// Set to COMPLETE if document was DRAFT or GENERATING (code-based setup)
		const newStatus =
			currentDoc.status === "DRAFT" || currentDoc.status === "GENERATING"
				? "COMPLETE"
				: currentDoc.status;

		await db.projectDocument.update({
			where: { id: documentId },
			data: {
				content,
				wordCount,
				status: newStatus,
				updatedAt: new Date(),
			},
		});

		activityLogger.info("Project document saved", {
			documentId,
			wordCount,
			status: newStatus,
		});
		await nudgeRun("saved", documentId, currentDoc);
	} catch (error) {
		activityLogger.error("Failed to save project document", error, {
			documentId,
		});
		throw error;
	}
}

/**
 * Async decision pre-check for a freshly generated document.
 *
 * Runs AFTER the document is saved: reads the persisted content, checks it
 * against the project's ACCEPTED/REJECTED architecture decisions, and stores any
 * findings on `ProjectDocument.decisionPrecheck` so the editor can flag a
 * contradiction before the reviewer accepts the generated content.
 *
 * Strictly additive and fully self-contained: the calling workflow stays
 * deterministic and always schedules this call under its `patched()` gate, and
 * every failure is swallowed to a `warn`. It never throws, so any error leaves
 * the generated document exactly as it was.
 *
 * `checkedContentHash` is computed from the judged content with the same
 * `generateContentHash` the document read path recomputes for the banner's
 * freshness gate, so the editor can tell whether the findings still describe the
 * current content (a later edit/regeneration changes the hash and marks them
 * stale). Freshness is deliberately NOT tied to the embed-owned `contentHash`
 * column: the banner compares `checkedContentHash` against a hash freshly
 * computed from the live content on read (`getDocumentById.currentContentHash`),
 * so a failed, skipped, or not-yet-run embed no longer hides the warning.
 */
export async function runDocumentDecisionPrecheckActivity(params: {
	documentId: string;
	projectId: string;
	userId: string;
	organizationId?: string;
}): Promise<void> {
	const { documentId, projectId, userId, organizationId } = params;

	try {
		const document = await db.projectDocument.findUnique({
			where: { id: documentId },
			select: { content: true },
		});
		const content = document?.content;
		if (!content || content.trim().length === 0) {
			return;
		}

		const result = await runDecisionPrecheck({
			projectId,
			userId,
			organizationId,
			artifact: {
				surface: "document",
				items: [{ text: content }],
			},
		});

		const checkedContentHash = generateContentHash(content);

		// Superseded-run guard. This activity is single-attempt, does not
		// heartbeat, and never observes cancellation, so when a newer generation
		// TERMINATE_EXISTINGs the older workflow the older run's pre-check keeps
		// running to completion and its write still lands. Persisting
		// unconditionally would let a stale run overwrite a newer run's findings
		// with a verdict judged over now-replaced content — and stamp a
		// `checkedContentHash` that no longer matches the live content, which the
		// banner reads as "stale" and hides, permanently suppressing a real
		// conflict. Condition the write on the content still being exactly what
		// was judged (the same superseded-run hazard the embed step guards with
		// `expectedVersion: document.version`); a superseded run then matches 0
		// rows and no-ops instead of clobbering the live findings.
		const { count } = await db.projectDocument.updateMany({
			where: { id: documentId, content },
			data: {
				decisionPrecheck: {
					...result,
					checkedContentHash,
				} as unknown as Prisma.InputJsonValue,
			},
		});

		if (count === 0) {
			activityLogger.info(
				"Decision pre-check result discarded: document content changed since it was judged (superseded run)",
				{ documentId, projectId },
			);
		}
	} catch (error) {
		activityLogger.warn(
			"Decision pre-check failed; leaving document without warnings",
			{
				documentId,
				projectId,
				error: error instanceof Error ? error.message : "Unknown error",
			},
		);
	}
}

/**
 * The id of the version row a Proposal artifact run writes (Fizzy #2801). A
 * run writes at most one, and its token is unique to it, so the row's id
 * names the run: a retry recognizes its own commit by this id, and no other
 * row — however alike — can pass for it.
 */
function versionRowIdForRun(liveRunId: string): string {
	return `proposal-run-${liveRunId}`;
}

/**
 * Rolls back a run-guarded version transaction whose document no longer
 * holds the body the run saved. {@link createVersionWithGuards} catches it
 * and skips the version; it never reaches the run.
 */
class ContentChangedSinceSave extends Error {
	constructor() {
		super("The document changed after this run's save");
		this.name = "ContentChangedSinceSave";
	}
}

/**
 * Rolls back an attempt-guarded version transaction whose document is no
 * longer the attempt's (Fizzy #2946): a newer run restamped it. Caught like
 * {@link ContentChangedSinceSave}: the version is skipped, not failed.
 */
class AttemptEndedSinceSave extends Error {
	constructor() {
		super("The document belongs to a newer attempt than this run's save");
		this.name = "AttemptEndedSinceSave";
	}
}

/**
 * Version a regeneration only while the guards it was given still hold: its
 * body is still the live one at `baselineVersion` (visual slots), and the
 * document's live run is still `liveRunId` with the body that run saved
 * (Proposal artifact run, Fizzy #2801). Each guard is optional and joins the
 * checks and the WHERE clause only when given.
 *
 * The guarded save writes the regenerated body but leaves the version where
 * it was; this step then numbers it. A person's save landing in between
 * moves the document on, and the unguarded step would still create a row of
 * the stale body under the next number and point the document's version at
 * it, labelling their content with this run's version. So here, in ONE
 * transaction: the live document must still hold exactly what the save
 * wrote (and, under the baseline, still be at it); the row is numbered from
 * the history maximum, as the unguarded step does; and the version advances
 * with those guards in the WHERE clause, so a write committing after the read
 * makes the update match no row and the throw rolls the row back. The row
 * holds the body as saved, not the raw generation: it is the version of what
 * the document now shows, and restoring it must not bring back the malformed
 * fences the save repaired.
 *
 * On a mismatch nothing is written. Under the baseline alone the run is
 * abandoned as stale, like the save. Under the run guard the save has
 * already completed the document, so an edit made since (a person's save, a
 * rejected regeneration) is not a failure of the run: the version is
 * skipped, the step resolves with nothing, and history never calls the
 * edited body the generated one. A newer run owning the document is still
 * refused as stale.
 *
 * A retry must not call its own committed attempt stale. Under the run guard
 * the row carries an id derived from the run ({@link versionRowIdForRun}),
 * so the retry finds exactly its own commit, even if a person has saved over
 * it since or a newer run has taken over: they did so after this step had
 * succeeded. Matching on the body instead could take an older row with the
 * same text, author and prompt for this run's, and skip the version this
 * run owes. Under the baseline alone, a row carrying exactly what this step
 * writes (same body, author, prompt version and description), numbered from
 * the baseline up to the live version, can only be that attempt's.
 *
 * `generationStartedAt` is a legacy attempt's identity (Fizzy #2946): the
 * document must still carry it and still hold the body this attempt saved,
 * at the read and in the bump's WHERE. A mismatch skips the version, as under
 * the run guard: this step runs only once the attempt's save landed, and
 * history must not call a person's edit, or a newer run's body, this run's
 * version. A newer attempt is a skip even under a baseline, whatever it has
 * done to the body since: failing the run would fail a document whose save
 * already succeeded, and the document is the newer run's to finish. A changed
 * body or version while the attempt is still this one's is the baseline's
 * refusal, stale as before. A retry finds its earlier attempt's row as under
 * the baseline alone, and only among rows created since the attempt started,
 * so an older row with the same text cannot pass for it.
 *
 * Only the run guard's result names the row; under the baseline or the
 * attempt alone the step resolves with nothing, as `createDocumentVersion`
 * does. Apart from that result, it says whether this call bumped the version
 * itself (see {@link GuardedVersionOutcome}).
 */
async function createVersionWithGuards(params: {
	documentId: string;
	content: string;
	userId: string;
	promptVersionId: string | undefined;
	baselineVersion?: number;
	liveRunId?: string;
	generationStartedAt?: string;
}): Promise<GuardedVersionOutcome> {
	const {
		documentId,
		content,
		userId,
		promptVersionId,
		baselineVersion,
		liveRunId,
		generationStartedAt,
	} = params;
	const savedContent = contentAsSaved(content);
	const runRowId =
		liveRunId !== undefined ? versionRowIdForRun(liveRunId) : undefined;
	const attemptStartedAt =
		generationStartedAt !== undefined
			? new Date(generationStartedAt)
			: undefined;
	const attemptMoved = (startedAt: Date | null | undefined): boolean =>
		attemptStartedAt !== undefined &&
		startedAt?.getTime() !== attemptStartedAt.getTime();

	try {
		return await db.$transaction(async (tx) => {
			const liveDoc = await tx.projectDocument.findUnique({
				where: { id: documentId },
				select: {
					content: true,
					version: true,
					projectId: true,
					type: true,
					...(liveRunId !== undefined && { liveRunId: true }),
					...(attemptStartedAt !== undefined && {
						generationStartedAt: true,
					}),
				},
			});
			if (!liveDoc) {
				throw new Error(`Document not found: ${documentId}`);
			}

			if (runRowId !== undefined) {
				const committedRow = await tx.documentVersion.findUnique({
					where: { id: runRowId },
					select: { version: true },
				});
				if (committedRow) {
					activityLogger.info(
						"Document version already created by an earlier attempt",
						{
							documentId,
							version: committedRow.version,
							baselineVersion,
							liveRunId,
						},
					);
					return {
						created: {
							version: committedRow.version,
							versionId: runRowId,
						},
					};
				}
			} else {
				const committedRow = await tx.documentVersion.findFirst({
					where: {
						documentId,
						version: {
							...(baselineVersion !== undefined && {
								gte: baselineVersion,
							}),
							lte: liveDoc.version,
						},
						...(attemptStartedAt !== undefined && {
							createdAt: { gte: attemptStartedAt },
						}),
						content: savedContent,
						changedBy: userId,
						promptVersionId: promptVersionId ?? null,
						changeDescription: {
							in: ["Initial version", "Regenerated version"],
						},
					},
					select: { version: true },
				});
				if (committedRow) {
					activityLogger.info(
						"Document version already created by an earlier attempt",
						{
							documentId,
							version: committedRow.version,
							baselineVersion,
							liveRunId,
						},
					);
					return { created: undefined };
				}
			}

			if (liveRunId !== undefined && liveDoc.liveRunId !== liveRunId) {
				throw supersededRunFailure({
					documentId,
					liveRunId,
					phase: "version",
				});
			}
			if (liveRunId !== undefined && liveDoc.content !== savedContent) {
				throw new ContentChangedSinceSave();
			}
			// Before the baseline: a newer attempt explains whatever moved.
			if (attemptMoved(liveDoc.generationStartedAt)) {
				throw new AttemptEndedSinceSave();
			}
			if (
				baselineVersion !== undefined &&
				(liveDoc.version !== baselineVersion ||
					liveDoc.content !== savedContent)
			) {
				throw staleRegenerationFailure({
					documentId,
					phase: "version",
					baselineVersion,
					actualVersion: liveDoc.version,
				});
			}
			if (
				attemptStartedAt !== undefined &&
				liveDoc.content !== savedContent
			) {
				throw new ContentChangedSinceSave();
			}

			const maxVersion = await tx.documentVersion.findFirst({
				where: { documentId },
				orderBy: { version: "desc" },
				select: { version: true },
			});
			const nextVersion = maxVersion ? maxVersion.version + 1 : 1;

			// Under the run guard a second attempt racing this one fails here
			// on the row id, an ordinary error the retry policy takes; the
			// retry then finds the row the other attempt committed.
			const row = await tx.documentVersion.create({
				data: {
					...(runRowId !== undefined && { id: runRowId }),
					documentId,
					content: savedContent,
					version: nextVersion,
					changeDescription:
						nextVersion <= 1
							? "Initial version"
							: "Regenerated version",
					changedBy: userId,
					promptVersionId,
				},
			});

			const { count } = await tx.projectDocument.updateMany({
				where: {
					id: documentId,
					...(baselineVersion !== undefined && {
						version: baselineVersion,
						content: savedContent,
					}),
					...(liveRunId !== undefined && {
						content: savedContent,
						liveRunId,
					}),
					...(attemptStartedAt !== undefined && {
						content: savedContent,
						generationStartedAt: attemptStartedAt,
					}),
				},
				data: { version: nextVersion },
			});
			if (count !== 1) {
				const actual = await tx.projectDocument.findUnique({
					where: { id: documentId },
					select: {
						version: true,
						...((liveRunId !== undefined ||
							attemptStartedAt !== undefined) && {
							content: true,
						}),
						...(liveRunId !== undefined && { liveRunId: true }),
						...(attemptStartedAt !== undefined && {
							generationStartedAt: true,
						}),
					},
				});
				if (
					liveRunId !== undefined &&
					actual?.liveRunId !== liveRunId
				) {
					throw supersededRunFailure({
						documentId,
						liveRunId,
						phase: "version",
					});
				}
				if (
					liveRunId !== undefined &&
					actual?.content !== savedContent
				) {
					throw new ContentChangedSinceSave();
				}
				if (attemptMoved(actual?.generationStartedAt)) {
					throw new AttemptEndedSinceSave();
				}
				if (
					baselineVersion === undefined &&
					attemptStartedAt !== undefined
				) {
					throw new ContentChangedSinceSave();
				}
				throw staleRegenerationFailure({
					documentId,
					phase: "version",
					baselineVersion,
					actualVersion: actual?.version,
				});
			}

			activityLogger.info("Document version created against its guards", {
				documentId,
				version: nextVersion,
				baselineVersion,
				liveRunId,
				generationStartedAt,
			});
			return {
				created: { version: nextVersion, versionId: row.id },
				written: {
					projectId: liveDoc.projectId,
					type: liveDoc.type,
				},
			};
		});
	} catch (error) {
		if (error instanceof ContentChangedSinceSave) {
			activityLogger.info(
				"Document version skipped: the document changed after this run's save",
				{
					documentId,
					liveRunId,
					generationStartedAt,
					code: "VERSION_SKIPPED_CONTENT_CHANGED",
				},
			);
			return { created: undefined };
		}
		if (error instanceof AttemptEndedSinceSave) {
			activityLogger.info(
				"Document version skipped: a newer attempt owns the document",
				{
					documentId,
					generationStartedAt,
					code: "VERSION_SKIPPED_ATTEMPT_ENDED",
				},
			);
			return { created: undefined };
		}
		throw error;
	}
}

/**
 * What {@link createVersionWithGuards} did. `created` is what
 * `createDocumentVersion` reports for it; `written` carries the row's ids
 * only when this call bumped the version itself, for the nudge that
 * announces it, and is absent when a retry found its earlier attempt's row
 * or the step was skipped.
 */
type GuardedVersionOutcome = {
	created: CreatedDocumentVersion | undefined;
	written?: RunNudgeTarget;
};

/**
 * Create document version record for the generated content.
 * Determines the correct version number based on existing versions.
 * For initial generation, creates version 1.
 * For regeneration, creates the next version after the current one.
 *
 * `options.baselineVersion` is the same baseline the save was given, passed
 * only when a visual slot is involved; `options.liveRunId` is the same run
 * guard, passed by a Proposal artifact run (Fizzy #2801);
 * `options.generationStartedAt` is the legacy attempt the save was scoped to
 * (Fizzy #2946), ignored under the run guard. With any of them, the row and
 * the version bump happen only while those guards hold (see
 * {@link createVersionWithGuards}); without all — every slot-free run outside
 * an artifact run that names no attempt — the step below is unchanged.
 *
 * Only the run-guarded step reports the row it wrote (or found, on a retry),
 * and resolves with nothing when it skipped the row because the document
 * changed after the run's save; every other call resolves with nothing, as
 * it always has.
 *
 * A version bump is announced to the project's open pages once it has
 * committed, like the save before it (Fizzy #2946; see {@link nudgeRun}):
 * a page that refetched on the save still holds the version before it. A
 * skipped or refused step, and a retry that finds its earlier attempt's row,
 * announce nothing.
 */
export async function createDocumentVersion(
	documentId: string,
	content: string,
	userId: string,
	promptVersionId: string | undefined,
	options: {
		baselineVersion?: number;
		generationStartedAt?: string;
	} & ProposalLiveRunGuard,
): Promise<CreatedDocumentVersion | undefined>;
export async function createDocumentVersion(
	documentId: string,
	content: string,
	userId: string,
	promptVersionId?: string,
	options?: { baselineVersion?: number; generationStartedAt?: string },
): Promise<undefined>;
export async function createDocumentVersion(
	documentId: string,
	content: string,
	userId: string,
	promptVersionId?: string,
	options?: {
		baselineVersion?: number;
		generationStartedAt?: string;
	} & Partial<ProposalLiveRunGuard>,
): Promise<CreatedDocumentVersion | undefined> {
	activityLogger.info("Creating document version", { documentId });

	const baselineVersion = options?.baselineVersion;
	const liveRunId = options?.liveRunId;
	const generationStartedAt =
		liveRunId === undefined ? options?.generationStartedAt : undefined;
	if (
		baselineVersion !== undefined ||
		liveRunId !== undefined ||
		generationStartedAt !== undefined
	) {
		try {
			const { created, written } = await createVersionWithGuards({
				documentId,
				content,
				userId,
				promptVersionId,
				baselineVersion,
				liveRunId,
				...(generationStartedAt !== undefined && {
					generationStartedAt,
				}),
			});
			if (written) {
				await nudgeRun("versioned", documentId, written);
			}
			return liveRunId !== undefined ? created : undefined;
		} catch (error) {
			// A stale refusal was already logged as the warning it is.
			const isStale =
				error instanceof ApplicationFailure &&
				error.type === DOCUMENT_GENERATION_STALE;
			if (!isStale) {
				activityLogger.error(
					"Failed to create document version",
					error,
					{
						documentId,
					},
				);
			}
			throw error;
		}
	}

	try {
		// Use the highest existing version record to determine the next version number.
		// This avoids slot collisions when the editor's pre-edit snapshot already occupies
		// the document's current version number.
		const maxVersion = await db.documentVersion.findFirst({
			where: { documentId },
			orderBy: { version: "desc" },
			select: { version: true },
		});

		const nextVersion = maxVersion ? maxVersion.version + 1 : 1;
		const isInitial = nextVersion <= 1;

		await db.documentVersion.create({
			data: {
				documentId,
				content,
				version: nextVersion,
				changeDescription: isInitial
					? "Initial version"
					: "Regenerated version",
				changedBy: userId,
				promptVersionId,
			},
		});

		// Keep the document's version field in sync
		const versioned = await db.projectDocument.update({
			where: { id: documentId },
			data: { version: nextVersion },
			select: { projectId: true, type: true },
		});

		activityLogger.info("Document version created", {
			documentId,
			version: nextVersion,
		});
		await nudgeRun("versioned", documentId, versioned);
	} catch (error) {
		activityLogger.error("Failed to create document version", error, {
			documentId,
		});
		throw error;
	}
}

/**
 * Compute boolean flags for the QA Strategy depth tier.
 * Defaults to STANDARD when the level is null or undefined.
 * Exactly one flag is true; the Handlebars template branches on these
 * because the repo does not register custom Handlebars helpers.
 */
export function computeQaDepthFlags(
	qaStrategyLevel: "LIGHT" | "STANDARD" | "STRICT" | null | undefined,
): { isLightQA: boolean; isStandardQA: boolean; isStrictQA: boolean } {
	const level = qaStrategyLevel ?? "STANDARD";
	return {
		isLightQA: level === "LIGHT",
		isStandardQA: level === "STANDARD",
		isStrictQA: level === "STRICT",
	};
}

/**
 * Document types that should be embedded for RAG
 * All document types are embedded so they can serve as cross-document context
 * (e.g., TECHNICAL_SPEC as context for API_SPEC generation, imported docs as RAG context)
 */
export const EMBEDDABLE_DOCUMENT_TYPES = [
	"BUSINESS_CASE",
	"DESIGN_SYSTEM",
	"PRD",
	"PROPOSAL",
	"TECHNICAL_SPEC",
	"API_SPEC",
	"ARCHITECTURE",
	"USER_STORY",
	"QA_STRATEGY",
	"SRS",
];

/**
 * Embed a project document for RAG retrieval
 * Called after document generation to make PRD/Proposal available as context
 */
export async function embedProjectDocumentActivity(params: {
	documentId: string;
	userId: string;
	organizationId?: string;
}): Promise<{ success: boolean; error?: string }> {
	const { documentId, userId, organizationId } = params;

	activityLogger.info("Embedding project document", { documentId });

	// Grab the cancellation signal so the embed loop can bail out quickly when
	// the workflow is terminated (e.g. TERMINATE_EXISTING on rapid save).
	// The SDK flips `cancellationSignal.aborted` inside `cancel()` as soon as
	// the heartbeat response carries a cancellation, so as long as we keep
	// heartbeating the signal stays accurate. The heartbeat interval is kept
	// aggressively short (1 s) so even single-chunk embeds (which can finish
	// in under a second) have a chance to see cancellation before they
	// complete their Qdrant upsert.
	let cancellationSignal: AbortSignal | undefined;
	try {
		cancellationSignal = Context.current().cancellationSignal;
	} catch {
		// Not running inside a Temporal activity context (e.g. unit tests).
		// Leave cancellationSignal undefined; the embed loop treats absence
		// as "cancellation never occurs" and behaves exactly as before.
	}

	// Embedding a large chunked document can easily exceed the 30s heartbeat
	// timeout (many sequential embedding + Qdrant upsert calls). Fire a
	// periodic heartbeat so Temporal knows the worker is alive until the
	// embed + store loop finishes. See docs/bugs — previously surfaced as
	// TIMEOUT_TYPE_HEARTBEAT on documentEmbeddingWorkflow.
	safeHeartbeat({ stage: "started", documentId });
	const heartbeatInterval = setInterval(() => {
		safeHeartbeat({ stage: "embedding", documentId });
	}, 1_000);

	try {
		// Get document with all required fields.
		// `version` is threaded through as a race guard: the final
		// markDocumentAsEmbedded step is gated on the row still being at
		// this version, which prevents a superseded run (started before a
		// newer save that TERMINATE_EXISTING-d its workflow but whose
		// activity kept running) from overwriting the DB with stale state.
		const document = await db.projectDocument.findUnique({
			where: { id: documentId },
			select: {
				id: true,
				projectId: true,
				type: true,
				title: true,
				content: true,
				contentHash: true,
				status: true,
				isActive: true,
				userId: true,
				organizationId: true,
				version: true,
			},
		});

		if (!document) {
			throw new Error(`Document not found: ${documentId}`);
		}

		// Only embed supported document types
		if (!EMBEDDABLE_DOCUMENT_TYPES.includes(document.type)) {
			activityLogger.info(
				`Skipping embedding for document type ${document.type}`,
				{ documentId },
			);
			return { success: true };
		}

		// Only embed completed documents
		if (document.status !== "COMPLETE") {
			activityLogger.info(
				`Skipping embedding for non-complete document (status: ${document.status})`,
				{ documentId },
			);
			return { success: true };
		}

		// Only embed active documents (inactive docs should not be in RAG)
		if (!document.isActive) {
			activityLogger.info("Skipping embedding for inactive document", {
				documentId,
			});
			return { success: true };
		}

		// Get provider config for embedding
		const providerConfig = await getSystemEmbeddingRAGProviderConfig({
			userId,
			organizationId,
		});

		// Check if we need to re-embed (content changed)
		const hasExistingEmbedding = !!document.contentHash;

		const embedOptions = {
			documentId: document.id,
			projectId: document.projectId,
			userId: document.userId || userId,
			organizationId: document.organizationId || organizationId,
			content: document.content,
			documentType: document.type,
			title: document.title,
			apiKey: {
				apiKey: providerConfig.apiKey,
				provider: providerConfig.provider,
				baseUrl: providerConfig.baseUrl,
			},
			// Race guard: the mark step will only succeed if the DB row is
			// still at this version when the embedding finishes. A newer
			// save bumps `version`, so if this run is superseded the
			// conditional mark becomes a no-op.
			expectedVersion: document.version,
			// Cancellation hook: the embed loop checks this between each
			// batch and each upsert window, so a superseded run stops
			// calling storeProjectContext as soon as Temporal propagates
			// termination through the next heartbeat. Without this a stale
			// run could keep upserting Qdrant point IDs after a newer run
			// had already landed, leaving retrieval stale.
			abortSignal: cancellationSignal,
		};

		let result:
			| Awaited<ReturnType<typeof reembedProjectDocument>>
			| undefined;
		if (hasExistingEmbedding) {
			// Re-embed (will check content hash and skip if unchanged)
			result = await reembedProjectDocument(
				embedOptions,
				document.contentHash || undefined,
			);
		} else {
			// First-time embedding
			result = await embedProjectDocument(embedOptions);
		}

		if (result.success) {
			activityLogger.info("Project document embedded successfully", {
				documentId,
				chunksCreated: result.chunksCreated,
				contentHash: result.contentHash,
			});
		} else {
			activityLogger.warn("Project document embedding failed", {
				documentId,
				error: result.error,
			});
		}

		return { success: result.success, error: result.error };
	} catch (error) {
		const errorMessage =
			error instanceof Error ? error.message : "Unknown error";
		activityLogger.error("Failed to embed project document", error, {
			documentId,
		});
		// Don't throw - embedding failure shouldn't fail the workflow
		return { success: false, error: errorMessage };
	} finally {
		clearInterval(heartbeatInterval);
	}
}

/**
 * Update project workflow status in database
 */
export async function updateProjectWorkflowStatus(
	projectId: string,
	workflowId: string,
	runId: string,
	status: "RUNNING" | "COMPLETED" | "FAILED",
): Promise<void> {
	activityLogger.info("Updating project workflow status", {
		projectId,
		workflowId,
		runId,
		status,
	});

	try {
		// Store workflow status in project metadata
		await db.project.update({
			where: { id: projectId },
			data: {
				updatedAt: new Date(),
			},
		});

		activityLogger.info("Project workflow status updated", {
			projectId,
			status,
		});
	} catch (err) {
		activityLogger.error("Failed to update project workflow status", err, {
			projectId,
		});
		// Don't throw - this is not critical
	}
}

/**
 * What {@link updateProjectDocumentStatus} answers: the attempt it started,
 * `{ held: false }` when a bulk run's start matched no document it holds, or
 * nothing. Histories recorded before Fizzy #2801 carry `undefined` for a
 * start, so a caller must branch on `held === false`, never on `undefined`.
 */
export type UpdateProjectDocumentStatusResult =
	| { generationStartedAt: string; held?: undefined }
	| { held: false; generationStartedAt?: undefined }
	| undefined;

/**
 * The workflow that scheduled this activity, or undefined outside an
 * activity (unit tests): then only the documents no run recorded itself on
 * count as the run's.
 */
function ownWorkflowId(): string | undefined {
	try {
		return Context.current().info.workflowExecution?.workflowId;
	} catch {
		return undefined;
	}
}

/**
 * The documents a batch or setup may start (Fizzy #2946), by id.
 *
 * A first run holds a document while it is DRAFT (a batch creates its
 * documents DRAFT), QUEUED (a setup creates them QUEUED under its own id) or
 * GENERATING (a setup that created them before that), under no workflow id or
 * its own. A resume holds only the documents the pause queued for it, under
 * its scheduled id or the Run now id: Run now starts its resume before it
 * moves the documents across, so a resume that starts at once can reach one
 * still queued under the scheduled id.
 *
 * And only while the body is still empty. Both create their documents with no
 * content, and a run writes the body only when it saves at the end (a live
 * preview goes to `liveContent`), so a document held for a run that has not
 * reached it yet is always empty; one with a body is a person's, typed into
 * it while it waited, and the run must not write over it.
 *
 * A setup's first run also takes back an empty document the stale-generation
 * sweep failed with no workflow id on it. A setup that created its documents
 * before they were queued under its id left them GENERATING with none, and the
 * sweep fails those by age without asking whether the setup still runs: a
 * setup row in that state can only be that false positive, since a dispatch
 * stamps its own workflow id and the row is still empty. Such a setup's own
 * unguarded start always took these back. A batch, whose documents wait DRAFT
 * and are never swept, and a resume, whose documents carry its id, never take
 * a failed one.
 *
 * Either way, a document already GENERATING (or QUEUED) under this very child
 * is this write's own: a retry after a lost result, which must start the same
 * document again rather than skip it, whatever its body.
 */
function heldByStartWhere(args: {
	documentId: string;
	kind: BulkRunKind;
	childWorkflowId: string;
	resumeOf: BulkRunResumeOf | undefined;
}): Prisma.ProjectDocumentWhereInput {
	const ownRetry: Prisma.ProjectDocumentWhereInput = {
		status: { in: ["QUEUED", "GENERATING"] },
		workflowId: args.childWorkflowId,
	};
	if (args.resumeOf) {
		const { workflowIdBase, pauseCount } = args.resumeOf;
		return {
			id: args.documentId,
			OR: [
				{
					status: "QUEUED",
					content: "",
					workflowId: {
						in: [
							bulkRunResumeWorkflowId(workflowIdBase, pauseCount),
							bulkRunApiResumeWorkflowId(
								workflowIdBase,
								pauseCount,
							),
						],
					},
				},
				ownRetry,
			],
		};
	}
	const own = ownWorkflowId();
	return {
		id: args.documentId,
		OR: [
			{
				status: { in: ["DRAFT", "QUEUED", "GENERATING"] },
				content: "",
				OR: [
					{ workflowId: null },
					...(own ? [{ workflowId: own }] : []),
				],
			},
			...(args.kind === "PROJECT_SETUP"
				? [
						{
							status: "FAILED" as const,
							workflowId: null,
							content: "",
						},
					]
				: []),
			ownRetry,
		],
	};
}

/**
 * Update project document generation status
 *
 * `liveRunId` is a Proposal artifact run's guard (Fizzy #2801): with it the
 * write lands only while the document's live run is still this one, so a run
 * a newer one superseded can neither mark the newer run's document FAILED nor
 * move its status at all; for such a run the write is a no-op, not an error.
 * A guarded GENERATING (a progress report) lands only while the document is
 * still QUEUED or GENERATING: the save keeps the run's token, so a progress
 * attempt that commits after it must not reopen the finished document. A
 * guarded FAILED write also drops the run's live preview.
 *
 * Without the guard the write is today's, except when it starts a new
 * attempt: an unguarded GENERATING at 0, or with `startsAttempt` (a parent
 * that starts its attempts elsewhere on the bar). That write stamps the
 * attempt's identity, `generationStartedAt`, and returns it so the parent can
 * scope its child's plan to it; and it ends a previous coordinated run's
 * ownership of the document, as the dispatcher's queue mark does, so that
 * run's late guarded writes match nothing.
 *
 * A bulk run's writes are scoped to the documents it still holds (Fizzy
 * #2946): a person's save over a stalled run completes a document, and a
 * newer generation stamps its own identity, and neither may be overwritten by
 * a batch or setup that reaches the document late. Each scope is a new
 * optional field, so a caller that sends none writes exactly as before.
 * `liveRunId` wins over all of them; then, in this order:
 *
 * - `heldBy`: a batch or setup starting a document. The write lands only
 *   while the run still holds the row (see {@link heldByStartWhere}), starts
 *   the attempt and records the child's workflow id on the row, so the
 *   stale-generation sweep asks Temporal about that child before it fails the
 *   row. It answers `{ held: false }` when it matched nothing, and the run
 *   skips the document.
 * - `heldByPause`: a batch or setup failing its pending documents after its
 *   pause was refused (the cap, or the run was cancelled meanwhile). Only the
 *   documents it still holds, or queued for the resume that never starts.
 * - `generationStartedAt`: a legacy (non-artifact) write of the attempt a
 *   parent started. It lands only while the row is still that attempt, and
 *   never starts one.
 */
export async function updateProjectDocumentStatus(params: {
	documentId: string;
	status:
		| "DRAFT"
		| "GENERATING"
		| "IN_PROGRESS"
		| "REVIEW"
		| "COMPLETE"
		| "FAILED";
	progress: number;
	error?: string;
	liveRunId?: ProposalLiveRunGuard["liveRunId"];
	/** This unguarded GENERATING starts a new attempt at any progress. */
	startsAttempt?: boolean;
	/** A bulk parent starting a document (status GENERATING). */
	heldBy?: {
		kind: BulkRunKind;
		/** The child the parent is about to start for this document. */
		childWorkflowId: string;
		/** Set when the parent is a resume. */
		resumeOf?: BulkRunResumeOf;
	};
	/** A bulk parent failing its pending documents after its pause failed. */
	heldByPause?: { kind: BulkRunKind; resumeOf?: BulkRunResumeOf };
	/** The attempt a legacy (non-artifact) write belongs to (ISO). */
	generationStartedAt?: string;
}): Promise<UpdateProjectDocumentStatusResult> {
	const { documentId, status, progress, error, liveRunId } = params;

	activityLogger.info("Updating project document status", {
		documentId,
		status,
		progress,
	});

	try {
		const updateData: any = {
			status,
			generationProgress: progress,
			updatedAt: new Date(),
		};

		const startsAttempt =
			liveRunId === undefined &&
			status === "GENERATING" &&
			(progress === 0 || params.startsAttempt === true);
		const attemptStartedAt = new Date();
		if ((status === "GENERATING" && progress === 0) || startsAttempt) {
			updateData.generationStartedAt = attemptStartedAt;
		}

		if (status === "COMPLETE") {
			updateData.generationCompletedAt = new Date();
		}

		if (status === "FAILED" && error) {
			updateData.generationError = error;
		}

		if (liveRunId === undefined && params.heldBy) {
			const { count } = await db.projectDocument.updateMany({
				where: heldByStartWhere({
					documentId,
					kind: params.heldBy.kind,
					childWorkflowId: params.heldBy.childWorkflowId,
					resumeOf: params.heldBy.resumeOf,
				}),
				data: {
					status,
					generationProgress: progress,
					updatedAt: attemptStartedAt,
					generationStartedAt: attemptStartedAt,
					workflowId: params.heldBy.childWorkflowId,
					liveRunId: null,
					liveAttempt: null,
					liveContent: null,
					// The QUEUED → GENERATING flip clears the reason, as the
					// dispatch's own flip does: the row no longer waits.
					generationQueueReason: null,
					// A setup takes back a row the stale-generation sweep
					// failed: the new attempt starts without that error.
					generationError: null,
				},
			});
			if (count === 0) {
				activityLogger.info(
					"Skipped a document the bulk run no longer holds",
					{
						documentId,
						kind: params.heldBy.kind,
						childWorkflowId: params.heldBy.childWorkflowId,
						resumeOf: params.heldBy.resumeOf,
					},
				);
				return { held: false };
			}
			activityLogger.info("Project document status updated", {
				documentId,
				status,
			});
			return { generationStartedAt: attemptStartedAt.toISOString() };
		}

		if (liveRunId === undefined && params.heldByPause) {
			const own = ownWorkflowId();
			const workflowIdBase =
				params.heldByPause.resumeOf?.workflowIdBase ?? own;
			const { count } = await db.projectDocument.updateMany({
				where: {
					id: documentId,
					...documentsHeldByBulkRunWhere({
						kind: params.heldByPause.kind,
						workflowId: own,
						// The resume the refused pause queued them for, named
						// as the pause names it.
						...(workflowIdBase && {
							queuedFor: nextBulkRunResumeWorkflowId({
								workflowIdBase,
								pauseCount:
									params.heldByPause.resumeOf?.pauseCount ??
									0,
							}),
						}),
					}),
				},
				data: updateData,
			});
			activityLogger.info(
				count === 0
					? "Skipped a document the paused bulk run no longer holds"
					: "Project document status updated",
				{ documentId, status, kind: params.heldByPause.kind },
			);
			return undefined;
		}

		if (liveRunId === undefined && params.generationStartedAt) {
			// Never `updateData`'s attempt stamp: this write belongs to an
			// attempt, it does not start one.
			const { generationStartedAt: _restamp, ...attemptData } =
				updateData;
			const { count } = await db.projectDocument.updateMany({
				where: {
					id: documentId,
					generationStartedAt: new Date(params.generationStartedAt),
					// The child's legacy save already completed the document,
					// so the parent's COMPLETE bookkeeping must still land on
					// it; every other write only while the attempt runs, so a
					// progress report cannot reopen a finished document.
					status: {
						in:
							status === "COMPLETE"
								? ["GENERATING", "COMPLETE"]
								: ["QUEUED", "GENERATING"],
					},
				},
				data: attemptData,
			});
			activityLogger.info(
				count === 0
					? "Skipped the status write of an attempt that no longer holds the document"
					: "Project document status updated",
				{
					documentId,
					status,
					generationStartedAt: params.generationStartedAt,
				},
			);
			return undefined;
		}

		if (liveRunId !== undefined) {
			const { count } = await db.projectDocument.updateMany({
				where: {
					id: documentId,
					liveRunId,
					...(status === "GENERATING" && {
						status: { in: ["QUEUED", "GENERATING"] },
					}),
				},
				data: {
					...updateData,
					...(status === "FAILED" && { liveContent: null }),
				},
			});
			if (count === 0) {
				activityLogger.info(
					"Skipped the status write of a superseded or finished Proposal run",
					{ documentId, liveRunId, status },
				);
				return undefined;
			}
		} else {
			await db.projectDocument.update({
				where: { id: documentId },
				data: {
					...updateData,
					...(startsAttempt && {
						liveRunId: null,
						liveAttempt: null,
						liveContent: null,
					}),
				},
			});
		}

		activityLogger.info("Project document status updated", {
			documentId,
			status,
		});
		return startsAttempt
			? { generationStartedAt: attemptStartedAt.toISOString() }
			: undefined;
	} catch (err) {
		activityLogger.error("Failed to update project document status", err, {
			documentId,
		});
		throw err;
	}
}

/**
 * Kept only so pre-patch histories replay. Shared documents do not recall
 * private conversation summaries, including when this legacy command retries.
 */
export async function retrieveAndFormatEpisodicMemory(_params: {
	projectId: string;
	userId: string;
	organizationId?: string;
	query: string;
	limit?: number;
}): Promise<{ formattedContext: string; episodeCount: number }> {
	return { formattedContext: "", episodeCount: 0 };
}

// ============================================================================
// Document Import from Tagged Contexts
// ============================================================================

/**
 * Clean up raw extracted text into well-structured markdown.
 *
 * PDF/DOCX extraction produces unformatted text. This activity uses a fast
 * AI model (SIMPLE task type) to add proper markdown formatting — headers,
 * lists, tables, code blocks — without adding, removing, or modifying content.
 *
 * Cost: ~$0.01-0.02 per document (SIMPLE model, input-heavy).
 */
export async function cleanupImportedContent(params: {
	rawContent: string;
	documentType: string;
	documentTitle?: string;
	userId: string;
	organizationId?: string;
	projectId?: string;
}): Promise<string> {
	const {
		rawContent,
		documentType,
		documentTitle,
		userId,
		organizationId,
		projectId,
	} = params;

	// Skip cleanup for very short content or already-markdown content
	if (rawContent.length < 100) {
		return rawContent;
	}

	// If content already looks like markdown (has headers), skip cleanup
	const markdownHeaderCount = (rawContent.match(/^#{1,3}\s/gm) || []).length;
	if (markdownHeaderCount >= 3) {
		activityLogger.info(
			"Content already has markdown headers, skipping cleanup",
			{ headerCount: markdownHeaderCount, documentType },
		);
		return rawContent;
	}

	try {
		const {
			model,
			metadata: modelMetadata,
			trackUsage,
		} = await getAIModelWithMetadata(
			{ taskType: "SIMPLE" },
			{ userId, organizationId, featureKey: "document-generation" },
		);

		activityLogger.info("Cleaning up imported content", {
			documentType,
			contentLength: rawContent.length,
			model: modelMetadata.modelString,
		});

		// Truncate very long content to avoid token limits on SIMPLE models
		// Only the first portion is sent to the LLM; the remainder is appended raw afterwards
		const maxInputChars = 60000;
		const truncated = rawContent.slice(0, maxInputChars);

		const generationStart = Date.now();
		const cleanupSystem = `You are a document formatter. Convert raw extracted text into clean, well-structured markdown.

Rules:
- Preserve ALL original content exactly — do not add, remove, or modify any information
- Add proper markdown headers (#, ##, ###) based on document structure
- Format lists as bullet points or numbered lists where appropriate
- Format tables using markdown table syntax if tabular data is detected
- Wrap code snippets in code blocks
- Add paragraph breaks for readability
- Do NOT add a title header if the document already starts with one
- Do NOT add any commentary, summaries, or notes of your own`;
		const cleanupPrompt = `Document type: ${documentType}${documentTitle ? `\nDocument title: ${documentTitle}` : ""}

Convert this extracted text to clean markdown:

${truncated}`;

		// The reformat returns the cleaned markdown of the (truncated) input, so
		// output tracks the content actually sent — scaled mode on truncated.length,
		// not rawContent.length. Without an explicit budget Databricks/Anthropic-
		// direct truncate the reformat at their injected defaults (8,192 / 4,096).
		const cleanupMaxOutputTokens = computeScaledOutputTokenBudget(
			modelMetadata,
			{
				inputChars: truncated.length,
				promptChars: cleanupSystem.length + cleanupPrompt.length,
			},
		);

		// Use streamText instead of generateText to keep the gateway connection alive
		// and prevent idle timeout errors on long-running generations
		const cleanupStream = streamText({
			model,
			instructions: cleanupSystem,
			prompt: cleanupPrompt,
			...(cleanupMaxOutputTokens !== undefined
				? { maxOutputTokens: cleanupMaxOutputTokens }
				: {}),
		});
		let cleanupText = "";
		for await (const chunk of cleanupStream.textStream) {
			cleanupText += chunk;
		}
		const usage = await cleanupStream.usage;

		trackUsage();
		logModelUsageAsync({
			context: { userId, organizationId },
			metadata: modelMetadata,
			taskType: "SIMPLE",
			usage,
			latencyMs: Date.now() - generationStart,
			projectId,
		});

		const cleaned = cleanupText.trim();
		if (!cleaned || cleaned.length < rawContent.length * 0.3) {
			// If cleanup produced significantly less content, use original
			activityLogger.warn(
				"Cleanup produced too little content, using original",
				{
					originalLength: rawContent.length,
					cleanedLength: cleaned?.length ?? 0,
				},
			);
			return rawContent;
		}

		// If content was truncated, append the remaining raw content
		if (rawContent.length > maxInputChars) {
			const remainder = rawContent.slice(maxInputChars);
			return `${cleaned}\n\n${remainder}`;
		}

		activityLogger.info("Content cleanup complete", {
			originalLength: rawContent.length,
			cleanedLength: cleaned.length,
		});

		return cleaned;
	} catch (error) {
		// Cleanup is best-effort — return raw content on failure
		const errMsg = error instanceof Error ? error.message : "Unknown error";
		activityLogger.warn("Content cleanup failed, using raw content", {
			error: errMsg,
			documentType,
		});
		return rawContent;
	}
}

/**
 * Create a ProjectDocument from extracted context content.
 *
 * Called by the context processing workflow when a context has a documentTag
 * in its metadata (set during upload in the wizard).
 *
 * If an active document of the same type already exists, the new one becomes
 * inactive (the user can activate it from the Documents tab).
 */
/**
 * Write an extracted file's text into a document created before the upload.
 *
 * The sibling of `createImportedDocument`, for the path where the row already
 * exists. The create flow writes it GENERATING so the documents list can show
 * the file arriving; this fills it in. Its id is already in the URL the dialog
 * navigated to, so creating a second row here would strand the user on an empty
 * one.
 *
 * Returns whether the write applied. It does not when the row has left
 * GENERATING — a user edited it, or a second attempt finished first — and the
 * caller treats that as done rather than as an error, because something else
 * has already produced a better answer than this late extraction would.
 */
/**
 * Issue an AI token for a run this worker is about to start on its own.
 *
 * Generation is normally dispatched from the API, which issues the token and
 * passes it in — the type on `ProjectDocumentGenerationInput` still says the
 * secret only lives there. It does not: the worker already issues tokens for
 * delegated scrapes, and needs to here for the same reason. A file used as
 * context has no text at the moment the user submits, so the run cannot be
 * started until extraction finishes, by which point the API request is long
 * gone and there is nobody left to hand a token over.
 */
export async function issueGenerationToken(params: {
	userId: string;
	organizationId?: string;
	/**
	 * How long the token stays valid, in seconds.
	 *
	 * Passed by the caller rather than defaulted here, because the lifetime is
	 * a property of the RUN the token is for and only the caller knows that.
	 * Omitting it takes `issueAIToken`'s own default, which is minutes — far
	 * shorter than a document generation, whose child activity alone allows
	 * fifteen minutes per attempt and retries. A caller feeding a generation
	 * should hand over the same window the API's dispatch mints for.
	 */
	expirySeconds?: number;
	/** Carried over from the run, so a reissued token keeps its eligibility. */
	planEligible?: boolean;
	/**
	 * Carried over from the run, so a reissued token keeps the same action's
	 * web research permission. Anything but `true` leaves it off.
	 */
	webResearch?: boolean;
	/**
	 * The run's project, which the research permission is bound to. Read only
	 * when `webResearch` is `true`, and required then: without it the token
	 * is issued with no research at all.
	 */
	webResearchProjectId?: string;
	/**
	 * The research grant the token belongs to, written as `wrg` only when the
	 * token carries research. The research endpoint counts its per-action
	 * call budget by it, so a retry of the same attempt's action hands over
	 * the grant it already had. Absent, a research token gets a fresh grant:
	 * the workflow re-issues after a dependency wait or a plan reset that may
	 * have lasted hours, and a fresh budget after such a wait is acceptable.
	 */
	webResearchGrantId?: string;
}): Promise<{ aiToken: string }> {
	const { issueAIToken } = await import("@repo/ai-token");
	const projectBinding =
		typeof params.webResearchProjectId === "string" &&
		params.webResearchProjectId.length > 0
			? params.webResearchProjectId
			: undefined;
	// No research rather than research bound to no project.
	const webResearch =
		params.webResearch === true && projectBinding !== undefined;
	if (params.webResearch === true && !webResearch) {
		activityLogger.warn(
			"Web research was asked for a token with no project; issuing it without research",
			{ userId: params.userId, organizationId: params.organizationId },
		);
	}
	const aiToken = await issueAIToken({
		userId: params.userId,
		organizationId: params.organizationId,
		impersonated: isAiImpersonatedRequest(),
		source: "project-document-generation",
		expirySeconds: params.expirySeconds,
		planEligible: params.planEligible,
		webResearch,
		// The research endpoint refuses the token for any other project.
		...(webResearch && { webResearchProjectId: projectBinding }),
		...(webResearch && {
			webResearchGrantId:
				typeof params.webResearchGrantId === "string" &&
				params.webResearchGrantId.length > 0
					? params.webResearchGrantId
					: randomUUID(),
		}),
		// A run started as a job (a batch generation) keeps it, so the
		// reissued token still resolves on the shared plans.
		jobType: currentAiJobType(),
		// A run a person let bill the organization's provider ("Run now on
		// API billing") hands that to the agents it starts.
		apiFallbackApproved: aiApiFallbackApproved(),
	});
	return { aiToken };
}

/**
 * Ask, once, whether anything this generation reads is still on its way.
 *
 * A thin wrapper on `resolveGenerationDependencies` and deliberately nothing
 * more: the workflow polls this for as long as the wait lasts, so the answer
 * crosses the activity boundary on every cycle and has to stay JSON-safe. The
 * decision of what counts as outstanding — and of which failures are fatal
 * rather than merely inconvenient — lives in the query, beside the rows it
 * reads.
 */
/**
 * The probe's own permanent refusal, kept distinct from the run's other
 * failures so a reader can tell "the wait ended badly" from "the wait could
 * never have started".
 *
 * Deliberately absent from the workflow's self-written message list: the
 * underlying text names a project and an organization, which is internal
 * topology, so the surfaces show the generic line instead.
 */
const DEPENDENCY_PROBE_REFUSED_FAILURE_TYPE =
	"DOCUMENT_GENERATION_PROBE_REFUSED";

export async function probeGenerationDependencies(params: {
	projectId: string;
	/**
	 * The organization the run was authorized under, from the workflow input.
	 *
	 * Load-bearing, not decoration: it is the query's fail-closed scope, so a
	 * project the organization does not own yields no verdict at all rather
	 * than a clear one. Dropping it here would quietly turn every probe into
	 * "nothing to wait for".
	 */
	organizationId?: string | null;
	documentType: string;
	excludeDocumentId?: string | null;
	excludeContextId?: string | null;
	/**
	 * When this attempt was accepted, as the ISO string the workflow carries.
	 *
	 * Bounds the arms that can REFUSE the run rather than merely delay it. A
	 * source that failed months ago is not something this run waited on, and
	 * left unbounded a single such row refuses every generation the project
	 * would ever ask for. Omitted, the query falls back to a liveness window,
	 * which is safe but blunter than the truth the workflow already holds.
	 */
	generationStartedAt?: string | null;
}): Promise<GenerationDependencies> {
	try {
		return await resolveGenerationDependencies({
			projectId: params.projectId,
			organizationId: params.organizationId ?? null,
			documentType: params.documentType,
			excludeDocumentId: params.excludeDocumentId,
			excludeContextId: params.excludeContextId,
			generationStartedAt: params.generationStartedAt,
		});
	} catch (error) {
		// A project the organization does not own is a permanent answer, not a
		// blip, so it must not spend the proxy's retry budget arriving at the
		// same refusal five times. `@repo/database` cannot raise a Temporal
		// failure itself — it does not depend on the SDK — so it marks the
		// condition and this boundary translates it, the same shape
		// `assertRequesterMayGenerate` below uses for its own permanent refusal.
		if (
			error instanceof GenerationDependencyProjectNotFoundError ||
			(error as { nonRetryable?: boolean })?.nonRetryable === true
		) {
			throw ApplicationFailure.nonRetryable(
				error instanceof Error ? error.message : String(error),
				DEPENDENCY_PROBE_REFUSED_FAILURE_TYPE,
			);
		}
		throw error;
	}
}

/**
 * The permission `generate-document.ts` checks at dispatch, written out as its
 * literal.
 *
 * This package deliberately does not depend on `@repo/permissions` — see
 * `checkPublishingGenerationActor` in `@repo/database`, which says why the
 * permission vocabulary is not something a workflow worker should be able to
 * reinterpret. The literal is still checked at compile time: `permissions` is
 * `readonly Permission[]`, so a string that has left the vocabulary fails
 * type-check here instead of silently never matching.
 */
const DOCUMENT_UPDATE_PERMISSION = "document:update";

/**
 * Re-establish that the person who asked for this document may still have it,
 * at the moment the run is finally allowed to start.
 *
 * The dispatch authorized them; the dependency wait then ran for an unbounded
 * time, and the run's next act is to mint a FRESH AI token. `issueAIToken`
 * signs whatever it is handed, so a requester removed from the organization —
 * or demoted to a role without DOCUMENT_UPDATE — while they waited would
 * otherwise be issued a new key to that organization's provider on the strength
 * of an authorization that has since lapsed.
 *
 * Asks the gate's own question by the gate's own ladder: `resolveProjectAccess`
 * is the background-caller copy of `resolveEffectiveProjectPermissions`
 * (owner → active ProjectMember → org role), and the owner short-circuit is
 * that function's documented caller contract, not an optimization.
 *
 * The tenant comparison is defence in depth. Nothing moves a project between
 * organizations today, but the token about to be minted is minted for the
 * organization in the WORKFLOW INPUT, so a project that had moved would hand
 * this run a key to an organization it no longer belongs to.
 */
export async function assertRequesterMayGenerate(params: {
	documentId: string;
	userId: string;
	organizationId?: string | null;
}): Promise<void> {
	const document = await db.projectDocument.findUnique({
		where: { id: params.documentId },
		select: { projectId: true },
	});
	if (!document) {
		throw ApplicationFailure.nonRetryable(
			"The document this run was generating no longer exists.",
			"DOCUMENT_GENERATION_NOT_AUTHORIZED",
		);
	}

	const access = await resolveProjectAccess(
		document.projectId,
		params.userId,
	);
	// A project that is gone leaves nothing to be authorized against. Saying
	// "you are not allowed" about a deleted row would be a false statement
	// about a person, so it is reported as the absence it is.
	if (!access) {
		throw ApplicationFailure.nonRetryable(
			"The project this run was generating for no longer exists.",
			"DOCUMENT_GENERATION_NOT_AUTHORIZED",
		);
	}

	const authorizedOrganizationId = params.organizationId ?? null;
	if (access.organizationId !== authorizedOrganizationId) {
		activityLogger.warn(
			"Refusing a queued generation whose project changed organization",
			{
				documentId: params.documentId,
				projectId: document.projectId,
				authorizedOrganizationId,
				currentOrganizationId: access.organizationId,
			},
		);
		throw ApplicationFailure.nonRetryable(
			"This project is no longer in the organization the run was started for.",
			"DOCUMENT_GENERATION_NOT_AUTHORIZED",
		);
	}

	const authorized =
		access.source === "owner" ||
		access.permissions.includes(DOCUMENT_UPDATE_PERMISSION);
	if (!authorized) {
		activityLogger.warn(
			"Refusing a queued generation whose requester lost access while it waited",
			{
				documentId: params.documentId,
				projectId: document.projectId,
				source: access.source,
			},
		);
		throw ApplicationFailure.nonRetryable(
			"The person who requested this document no longer has permission to generate it.",
			"DOCUMENT_GENERATION_NOT_AUTHORIZED",
		);
	}
}

/**
 * Record the coarse category the run is waiting on, so the document can tell
 * its reader why it has not started.
 *
 * The category vocabulary crosses this boundary verbatim — it is the same six
 * buckets the probe returns, and the reason a bucket carries no name, path or
 * title is that whoever reads it may not be allowed to see one.
 */
export async function recordGenerationQueueReason(params: {
	documentId: string;
	reason: string;
}): Promise<void> {
	await setDocumentGenerationQueueReason(params.documentId, params.reason);
}

/**
 * Flip this run's row from QUEUED to GENERATING, now that the wait has cleared
 * and the model call is about to happen.
 *
 * `startedAt` is this attempt's identity, not merely a timestamp: the write
 * applies only to a row still QUEUED at exactly that `generationStartedAt`, so
 * a run whose row was cancelled, swept or re-dispatched while it waited cannot
 * resurrect somebody else's attempt as GENERATING. `applied: false` is that
 * outcome, and it is information rather than an error.
 *
 * A flip that landed is announced to the project's open pages (Fizzy #2946);
 * see {@link nudgeRun}. A retry that finds this attempt's own flip
 * already landed (its first answer was lost) answers `started` too, without
 * announcing it again.
 */
export async function startGenerationRun(params: {
	documentId: string;
	/** ISO-8601 — a `Date` does not survive the payload converter as one. */
	startedAt: string;
}): Promise<{ outcome: GenerationRunStartOutcome }> {
	const startedAt = new Date(params.startedAt);
	if (Number.isNaN(startedAt.getTime())) {
		// Not thrown: an unparseable identity means nobody can prove this row
		// belongs to this attempt, and a guessed write is worse than none.
		// Reported as superseded rather than not-yet-visible because waiting
		// cannot make an unparseable value parse.
		activityLogger.warn(
			"Skipping the queued→generating write: unparseable attempt identity",
			{ documentId: params.documentId, startedAt: params.startedAt },
		);
		return { outcome: "superseded" };
	}
	const outcome = await markDocumentGenerationRunning(
		params.documentId,
		startedAt,
	);
	if (outcome === "already-started") {
		// This attempt's own flip, landed by an earlier try whose answer was
		// lost: the row is this run's. Not announced again; the try that
		// flipped it sent the nudge unless it died first, and then an open
		// page learns of the run from its first live section.
		return { outcome: "started" };
	}
	if (outcome === "started") {
		// Nothing after the flip may fail this activity: a retry answers
		// from the flip already made and does not send the nudge again.
		await nudgeRun("started", params.documentId).catch(() => {});
	}
	return { outcome };
}

/**
 * `userId` of the nudges a run sends (see {@link nudgeRun}). The page reads
 * `userId` only to skip the echo of its own save, and none of these writes is
 * a person's save: the save and version steps are handed the requester, but
 * the requester's own tab would skip a nudge carrying their id as its own
 * echo. So the nudge carries an id no member has.
 */
const RUN_NUDGE_USER_ID = "fabric-generation-run";

/** The moments of a run its nudge announces, with the warning each logs. */
const RUN_NUDGE_FAILURE_MESSAGES = {
	started: "Could not nudge the page about the run starting",
	saved: "Could not nudge the page about the run's save",
	versioned: "Could not nudge the page about the run's version",
} as const;

/** The row's ids a run's nudge carries besides the document's own. */
type RunNudgeTarget = { projectId: string; type: string };

/**
 * Tell the project's open pages that a run moved the document on, ids only
 * (Fizzy #2946): the document is now GENERATING, the run's save completed it,
 * or its version step numbered it. Nothing else announces these writes. A
 * page already open on the document would otherwise learn of the start only
 * from its first live section, and of the end only from its own poll, so two
 * tabs learn of it up to a poll apart, and a background tab, which does not
 * poll, only once it is shown.
 *
 * `document` is what the write already read. Without it (the start, which is
 * handed no project id) the row is read for it. Bounded like the live-section
 * nudge and never throws; a nudge that fails or runs out of time is logged
 * and the run carries on.
 */
async function nudgeRun(
	moment: keyof typeof RUN_NUDGE_FAILURE_MESSAGES,
	documentId: string,
	document?: RunNudgeTarget,
): Promise<void> {
	let failure: string | undefined;
	const nudged = (async () => {
		const target =
			document ??
			(await db.projectDocument.findUnique({
				where: { id: documentId },
				select: { projectId: true, type: true },
			}));
		if (!target) {
			return;
		}
		await emitDocumentChange({
			projectId: target.projectId,
			documentId,
			action: "updated",
			userId: RUN_NUDGE_USER_ID,
			userName: LIVE_SECTIONS_NUDGE_USER_NAME,
			documentType: target.type,
		});
	})().catch((error: unknown) => {
		failure = errorCode(error);
	});
	if (!(await settlesInTime(nudged))) {
		failure = "TIMEOUT";
	}
	if (failure) {
		activityLogger.warn(RUN_NUDGE_FAILURE_MESSAGES[moment], {
			documentId,
			error: failure,
		});
	}
}

/**
 * Write this attempt's terminal FAILED onto the document row.
 *
 * The other half of `startGenerationRun`, for the run that never reaches its
 * model call. The generation child writes its own FAILED, so every failure that
 * happens INSIDE it is already accounted for — but a run refused before the
 * child starts (a dependency that will not arrive, a requester who lost access
 * while they waited) has no child to write anything, and its row would sit
 * QUEUED until the stale sweep noticed, showing "waiting" for a run that has
 * already given up.
 *
 * Attempt-scoped by the same identity `startGenerationRun` uses, and that is
 * what makes the call safe to make unconditionally on the failure path:
 * `markDocumentGenerationFailed` applies only to a row still QUEUED or
 * GENERATING at exactly this `generationStartedAt`, so a row the child already
 * failed, one a user has since completed, and one a newer attempt owns are all
 * left alone.
 *
 * `reason` is rendered to the person who opens the document, so the caller is
 * responsible for handing over a sentence written for them rather than a raw
 * error.
 */
export async function failGenerationRun(params: {
	documentId: string;
	/** ISO-8601 — a `Date` does not survive the payload converter as one. */
	startedAt: string;
	reason: string;
}): Promise<void> {
	const startedAt = new Date(params.startedAt);
	if (Number.isNaN(startedAt.getTime())) {
		// Not thrown, for the reason `startGenerationRun` gives: an identity
		// nobody can parse cannot prove this row belongs to this attempt, and a
		// terminal write on a guess is worse than none.
		activityLogger.warn(
			"Skipping the terminal failure write: unparseable attempt identity",
			{ documentId: params.documentId, startedAt: params.startedAt },
		);
		return;
	}
	await markDocumentGenerationFailed(
		params.documentId,
		startedAt,
		params.reason,
	);
}

/**
 * Open (or adopt) this run's Job Hub row.
 *
 * An ACTIVITY rather than a call from the workflow body, and that is not a
 * style preference: `job-progress` resolves the row from the ACTIVITY context,
 * so the identical call made from workflow code takes its "outside an activity"
 * branch and writes nothing at all — a job that never appears, with every
 * mocked test still green. See that module's header for the whole rule.
 *
 * The title is the document's own. A list of rows all reading "Product
 * Requirements Document" is not something a user can act on, and the type label
 * is only the fallback for a lookup that could not answer.
 */
export async function reportGenerationJobOpened(params: {
	projectId: string;
	documentId: string;
	documentType: string;
	userId: string;
	organizationId?: string | null;
}): Promise<void> {
	let title = documentTypeLabel(params.documentType);
	try {
		const document = await db.projectDocument.findUnique({
			where: { id: params.documentId },
			select: { title: true },
		});
		const documentTitle = document?.title?.trim();
		if (documentTitle) {
			title = documentTitle;
		}
	} catch (error) {
		// Swallowed, not rethrown. A row named by its type is worse than one
		// named by its document and far better than no row at all — and this
		// activity failing would put a generation through its retry budget for
		// the sake of a caption.
		activityLogger.warn(
			"Could not read the document title for its Job Hub row",
			{
				documentId: params.documentId,
				error: error instanceof Error ? error.message : "Unknown error",
			},
		);
	}

	await jobEnsure({
		kind: "DOCUMENT_GENERATION",
		title,
		projectId: params.projectId,
		userId: params.userId,
		organizationId: params.organizationId,
		// Scoped to the document rather than left workflow-wide: two documents
		// generating at once are two rows, and every later write below names
		// the same `sourceId` so neither can close the other's.
		sourceId: params.documentId,
		steps: seedJobSteps([...JOB_STEPS.documentGeneration]),
	});
}

/**
 * Move one step of this run's row and, on the workflow's terminal paths, close
 * the row along with it.
 *
 * Closing rides on the step transition rather than living in a third activity
 * so that the two cannot disagree: a row closed COMPLETED whose last step still
 * reads `running` is a state the Job Hub has no way to explain, and it is
 * exactly what two separate calls produce when the second one is lost.
 */
export async function reportGenerationJobStep(params: {
	documentId: string;
	step: string;
	status: BackgroundJobStepStatus;
	/** Also terminalize the row — for the workflow's success and failure exits. */
	closesJob?: boolean;
	error?: string;
}): Promise<void> {
	const sourceId = params.documentId;
	await jobStep(params.step, params.status, {
		sourceId,
		error: params.error,
	});

	if (!params.closesJob) {
		return;
	}
	if (params.status === "failed") {
		await jobFail(params.error ?? "Document generation failed", {
			sourceId,
		});
		return;
	}
	await jobComplete({ sourceId });
}

/**
 * Tell the requester how their generation ended.
 *
 * A thin wrapper on `emitDocumentGenerationNotification`, and deliberately
 * nothing more: the decision of who is notified, whether this run is the one
 * that gets to notify, and what the row is allowed to say all live in the
 * writer, beside the claim column it competes on. The writer is in
 * `@repo/database` rather than behind `fanOut.*` in `@repo/api` because
 * `@repo/api` depends on this package — see that file's header.
 *
 * The outcome is a discriminator, not a message. Nothing about the run's error
 * crosses this boundary, because nothing about it belongs in the bell.
 */
export async function notifyGenerationOutcome(params: {
	documentId: string;
	/** The person who asked for the document, from the workflow input. */
	userId: string;
	outcome: DocumentGenerationOutcome;
	/**
	 * Which attempt is reporting. Scopes the claim so a run superseded while it
	 * waited cannot spend the claim its replacement needs.
	 */
	generationStartedAt?: string | null;
}): Promise<void> {
	await emitDocumentGenerationNotification({
		documentId: params.documentId,
		userId: params.userId,
		outcome: params.outcome,
		generationStartedAt: params.generationStartedAt,
	});
}

export async function fillTargetDocument(params: {
	documentId: string;
	contextId: string;
	content: string;
	userId: string;
	organizationId?: string;
}): Promise<{ applied: boolean }> {
	const { fillGeneratingDocument } = await import(
		"@repo/database/prisma/queries/projects/documents"
	);
	const count = await fillGeneratingDocument({
		documentId: params.documentId,
		content: params.content,
		contextId: params.contextId,
	});
	return { applied: count > 0 };
}

/**
 * Mark a pre-created document failed, with a reason written for its reader.
 *
 * Reached when extraction produced nothing usable. Before the row existed up
 * front this outcome was silent — no document appeared and nothing said why —
 * which is the case the ticket's "warn the user on unreadable or corrupted
 * source" requirement names.
 */
export async function failTargetDocument(params: {
	documentId: string;
	reason: string;
}): Promise<{ applied: boolean }> {
	const { failGeneratingDocument } = await import(
		"@repo/database/prisma/queries/projects/documents"
	);
	const count = await failGeneratingDocument({
		documentId: params.documentId,
		reason: params.reason,
	});
	return { applied: count > 0 };
}

export async function createImportedDocument(params: {
	projectId: string;
	contextId: string;
	documentType: string;
	title?: string;
	content: string;
	userId: string;
	organizationId?: string;
}): Promise<{ documentId: string }> {
	const {
		projectId,
		contextId,
		documentType,
		title,
		content,
		userId,
		organizationId,
	} = params;

	activityLogger.info("Creating imported document from context", {
		projectId,
		contextId,
		documentType,
	});

	const wordCount = countDocumentWords(content);

	// Validate documentType against known enum values before casting
	const VALID_DOCUMENT_TYPES: readonly string[] = [
		"GENERAL",
		"PRD",
		"PROPOSAL",
		"BUSINESS_CASE",
		"DESIGN_SYSTEM",
		"ARCHITECTURE",
		"TECHNICAL_SPEC",
		"USER_STORY",
		"API_SPEC",
		"SRS",
	];
	const normalizedType = documentType.toUpperCase();
	if (!VALID_DOCUMENT_TYPES.includes(normalizedType)) {
		activityLogger.warn("Unknown document type, defaulting to GENERAL", {
			documentType,
			normalizedType,
		});
	}
	const docType = (
		VALID_DOCUMENT_TYPES.includes(normalizedType)
			? normalizedType
			: "GENERAL"
	) as ProjectDocumentType;
	const existingActive = await db.projectDocument.findFirst({
		where: {
			projectId,
			type: docType,
			isActive: true,
		},
	});

	// Use transaction to ensure document + initial version are created atomically
	const doc = await db.$transaction(async (tx) => {
		const created = await tx.projectDocument.create({
			data: {
				projectId,
				type: docType,
				// One catalog, so an imported document and one created from the
				// Documents tab do not end up with different names for the same
				// type. The local map this replaced had drifted on exactly that:
				// ARCHITECTURE read "Architecture Document" here and "Technical
				// Architecture" everywhere else.
				title: title || documentTypeLabel(documentType),
				content,
				status: "COMPLETE",
				source: "IMPORTED",
				sourceContextId: contextId,
				isActive: !existingActive, // Only active if no existing active doc
				wordCount,
				version: 1,
				userId,
				organizationId: organizationId ?? null,
			},
		});

		// Create initial version record for version history
		await tx.documentVersion.create({
			data: {
				documentId: created.id,
				version: 1,
				content,
				changeDescription: "Initial version from imported document",
				changedBy: userId,
				userId,
				organizationId: organizationId ?? null,
			},
		});

		return created;
	});

	activityLogger.info("Imported document created", {
		documentId: doc.id,
		documentType,
		isActive: !existingActive,
		wordCount,
	});

	return { documentId: doc.id };
}

/**
 * Zombie-sweep activity for project-document embeddings.
 *
 * Lists a batch of currently-embedded documents and, for each one, issues
 * a Qdrant filter-based delete that targets points whose `documentVersion`
 * payload is older than the document's current `version`. Those points
 * are stragglers from embed runs that were superseded (e.g. the workflow
 * was TERMINATE_EXISTING-d mid-run but the activity kept running long
 * enough to finish its upserts).
 *
 * Heartbeats between documents so the scheduler can cancel a long batch
 * gracefully, and returns the cursor for the next page so the workflow
 * can loop until exhausted.
 */
export async function sweepStaleDocumentEmbeddingsActivity(params: {
	batchSize?: number;
	cursor?: string;
}): Promise<{
	scanned: number;
	sweptDocuments: number;
	nextCursor?: string;
}> {
	const batchSize = params.batchSize ?? 100;

	activityLogger.info("Sweeping stale document embeddings", {
		batchSize,
		cursor: params.cursor,
	});

	const documents = await listEmbeddedDocumentsForSweep({
		limit: batchSize,
		cursor: params.cursor,
	});

	if (documents.length === 0) {
		return { scanned: 0, sweptDocuments: 0 };
	}

	let sweptDocuments = 0;
	for (const doc of documents) {
		safeHeartbeat({ stage: "sweeping", documentId: doc.id });
		try {
			await deleteStaleDocumentEmbeddingChunks({
				documentId: doc.id,
				currentVersion: doc.version,
				organizationId: doc.organizationId ?? undefined,
			});
			sweptDocuments += 1;
		} catch (error) {
			// `deleteStaleDocumentEmbeddingChunks` already logs + swallows
			// per-document failures, but guard here too so one broken org
			// can't stop the rest of the batch from sweeping.
			activityLogger.warn("Failed to sweep document embeddings", {
				documentId: doc.id,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	const nextCursor =
		documents.length === batchSize
			? documents[documents.length - 1]?.id
			: undefined;

	activityLogger.info("Stale document embedding sweep batch complete", {
		scanned: documents.length,
		sweptDocuments,
		nextCursor,
	});

	return {
		scanned: documents.length,
		sweptDocuments,
		nextCursor,
	};
}
