/**
 * Shared types for Temporal workflows and activities
 */

import type { AiFeatureKey } from "@repo/ai";
import type { LimitSignal } from "@repo/ai/limits";
import type { ActingSurface } from "./lib/fabric-mcp-service-headers";

/**
 * Workflow status enum matching Prisma schema
 */
export type WorkflowStatus =
	| "NONE"
	| "RUNNING"
	| "COMPLETED"
	| "FAILED"
	| "RETRYING"
	| "CANCELLED";

/**
 * Input for ChatTitleGenerationWorkflow
 */
export interface ChatTitleGenerationInput {
	chatId: string;
	firstMessage: string;
	userId: string;
	organizationId?: string;
	/**
	 * Set by the chat-title procedure a person's own chat triggers, so the
	 * title may run on their ChatGPT plan (Fizzy #2770).
	 */
	planEligible?: boolean;
}

/**
 * Output for ChatTitleGenerationWorkflow
 */
export interface ChatTitleGenerationOutput {
	success: boolean;
	title?: string;
	error?: string;
}

/**
 * Temporal client configuration
 */
export interface TemporalConfig {
	address: string;
	namespace: string;
	apiKey?: string; // For Temporal Cloud
	tls?: boolean;
}

/**
 * Input for DocumentProcessingWorkflow
 */
export interface DocumentProcessingInput {
	documentId: string;
	chatId: string;
	userId: string;
	organizationId?: string;
	extractionStrategy?:
		| "local-only"
		| "prefer-external"
		| "external-only"
		| "cost-optimized"
		| "quality-optimized";
}

/**
 * Output for DocumentProcessingWorkflow
 */
export interface DocumentProcessingOutput {
	success: boolean;
	documentId: string;
	chunkCount?: number;
	extractorUsed?: string;
	error?: string;
}

/**
 * Worker configuration
 */
export interface WorkerConfig {
	taskQueue: string;
	maxConcurrentActivityExecutionSize?: number;
	maxConcurrentWorkflowTaskExecutionSize?: number;
}

/**
 * Input for ChatMessageWorkflow
 */
export interface ChatMessageInput {
	chatId: string;
	userId: string;
	userMessage: string;
	model?: string;
	organizationId?: string;
	/** All messages in the chat including the new user message */
	allMessages: Array<{
		id?: string;
		role: "user" | "assistant" | "system";
		parts: Array<{ type: string; text: string }>;
	}>;
	/**
	 * Set when a person retries their own failed message, so the turn may run
	 * on their ChatGPT plan (Fizzy #2770).
	 */
	planEligible?: boolean;
}

/**
 * Output for ChatMessageWorkflow
 */
export interface ChatMessageOutput {
	success: boolean;
	/** The AI assistant's response text */
	assistantMessage?: string;
	/** Generated title if this was the first message */
	title?: string;
	error?: string;
}

/**
 * Input for RagContextRetrievalWorkflow
 *
 * SECURITY: Credentials are fetched internally by activities.
 * API keys are NOT passed in workflow inputs to avoid storing them in Temporal history.
 */
export interface RagContextRetrievalInput {
	/** Conversation served by this query, supplied after caller verification. */
	usageConversationId?: string;
	chatId: string;
	userId: string;
	organizationId?: string;
	query: string;
	topK?: number;
	minSimilarity?: number;
	/** Optional: Specific document IDs to retrieve context from (if not provided, searches all documents in chat) */
	documentIds?: string[];
}

/**
 * Output for RagContextRetrievalWorkflow
 */
export interface RagContextRetrievalOutput {
	success: boolean;
	/** Formatted RAG context string ready to inject as system message */
	context: string;
	/** Number of relevant chunks found */
	chunkCount: number;
	/** Whether documents were ready or timed out */
	documentsReady: boolean;
	error?: string;
}

/**
 * Input for ProjectDocumentGenerationWorkflow
 */
export interface ProjectDocumentGenerationInput {
	projectId: string;
	documentId: string;
	documentType: string;
	userId: string;
	organizationId?: string;
	aiToken: string; // Pre-issued AI token from API layer (where AI_TOKEN_SECRET is available)
	prompt: string;
	promptId?: string; // Optional custom prompt ID from Prompt Library
	promptVersionId?: string; // Specific prompt version ID for attribution tracking
	currentDocument?: string; // Current document content for regeneration (ensures fresh output)
	/**
	 * Source text the user supplied in the create flow, delivered straight to
	 * this run instead of being left to retrieval.
	 *
	 * Retrieval is similarity-scoped and, for content stored moments earlier,
	 * may not be indexed yet — so a run could silently ignore the very material
	 * the user just pasted. It arrives already neutralized, bounded, and wrapped
	 * in the shared attachment envelope by the API (`supplied-context.ts`); the
	 * workflow adds no escaping of its own and only joins it into the context
	 * array alongside what retrieval returns.
	 */
	suppliedContext?: string;
	/**
	 * The project context row created for this run, filtered out of this run's
	 * retrieval so the same words are not delivered twice — once directly and
	 * once through the corpus. Resolved server-side from the document, never
	 * accepted from a client.
	 */
	excludeContextId?: string;
	/**
	 * A person started this run from the editor or the Documents tab, so it
	 * may run on their own ChatGPT plan (Fizzy #2939). Every other starter
	 * leaves it unset and stays on the organization's provider.
	 */
	planEligible?: boolean;
	/**
	 * The person's web research answer for this one action (create or
	 * regenerate): `true` allowed; `false` offered and not allowed; absent
	 * when no choice was offered (background, bulk and API runs). Only `true`
	 * turns research on; `false` and absent differ only in whether the
	 * document may say research was not authorized.
	 */
	allowWebResearch?: boolean;
	/**
	 * This attempt's identity — the `generationStartedAt` the queue write
	 * returned — as an ISO-8601 string.
	 *
	 * The run flips its own row QUEUED → GENERATING once the dependency wait
	 * clears, and that write is scoped to this exact value. A wait can outlive
	 * its row (the user cancelled and re-ran, the watchdog swept it, a second
	 * dispatch took over), and without the identity a late-resolving probe would
	 * drag a newer attempt's row back into GENERATING.
	 *
	 * A string and not a `Date` because a `Date` does not survive the payload
	 * converter as one — it arrives on the other side as an ISO string anyway,
	 * and saying so here keeps the two ends agreeing.
	 *
	 * Absent on a run whose dispatcher still marks the row GENERATING up front:
	 * there is no queued row to flip, and the run does not try.
	 */
	generationStartedAt?: string;
	/**
	 * Generate immediately, without waiting for the project's outstanding
	 * context work.
	 *
	 * Settable only by in-process Temporal callers, and never to be accepted
	 * from an API input schema — a client able to set it would walk straight
	 * past the queue this exists to enforce.
	 *
	 * The one caller is `project-context-processing`, which starts a generation
	 * as a child of the ingestion that produced its source. That run would
	 * otherwise wait on the very extraction that spawned it: a deadlock, not a
	 * queue.
	 */
	skipDependencyWait?: boolean;
}

/**
 * Output for ProjectDocumentGenerationWorkflow
 */
export interface ProjectDocumentGenerationOutput {
	success: boolean;
	documentId: string;
	documentContent?: string;
	error?: string;
	/** Evaluation result (if golden reference evaluation was run) */
	evaluation?: {
		passed: boolean;
		score: number;
		evalId?: string;
	};
}

// =============================================================================
// Direct Chat Workflow Types
// =============================================================================

/**
 * Tool call information for streaming
 */
export interface DirectChatToolCall {
	id: string;
	name: string;
	serverName?: string;
	args: Record<string, unknown>;
	result?: unknown;
	status: "pending" | "running" | "complete" | "error";
	error?: string;
	/** MCP App: ui:// resource URI for the interactive HTML UI (if tool has MCP App support) */
	mcpAppResourceUri?: string;
	/** MCP App: MCP config ID for proxying tool calls back to the server */
	mcpAppConfigId?: string;
}

/**
 * A tool waiting for the person's yes (`requiresConfirmation`): the tool and
 * the exact arguments it would run with, and the draft of what it would do
 * when the tool can say.
 */
interface DirectChatToolConfirmation {
	message: string;
	toolName: string;
	args: Record<string, unknown>;
	draft?: unknown;
}

/**
 * The older confirmation of the in-process workflow tools that non-interactive
 * callers keep: it carries only the workflow it would start.
 */
interface DirectChatWorkflowStartConfirmation {
	message: string;
	workflowId: string;
	workflowName?: string;
	description?: string;
}

/** What a turn asks the person to approve; told apart by `toolName` or `workflowId`. */
export type DirectChatWorkflowConfirmation =
	| DirectChatToolConfirmation
	| DirectChatWorkflowStartConfirmation;

/**
 * Progress event emitted during workflow execution
 */
export interface DirectChatProgressEvent {
	type:
		| "started"
		| "text"
		| "tool_start"
		| "tool_result"
		| "workflow_confirmation"
		| "error"
		| "done";
	content?: string;
	toolCall?: DirectChatToolCall;
	confirmation?: DirectChatWorkflowConfirmation;
	error?: string;
}

/**
 * Input for DirectChatWorkflow
 *
 * SECURITY: API keys are NOT passed in workflow inputs to avoid storing
 * them in Temporal's workflow history. Activities fetch credentials
 * internally using getAIModelWithMetadata() or getSystemRAGProviderConfig().
 */
export interface DirectChatWorkflowInput {
	/** Unique execution ID for tracking */
	executionId: string;
	/** Launch frame authorized by the request boundary; absent in old histories. */
	usageFrameId?: string;
	/**
	 * Usage attribution for the model calls of this turn. Chat surfaces leave
	 * it unset ("chat-agent"); Parlume runs the same built-in agent from a
	 * meeting and must not be counted as chat.
	 */
	featureKey?: AiFeatureKey;
	/**
	 * Groups this turn's usage rows with the rest of its meeting or thread.
	 * Distinct from `conversationId`, which also selects the authority run and
	 * the operation-result message and so cannot double as a usage label.
	 */
	usageConversationId?: string;
	/** Agent template instance ID when the chat is bound to a specific instance */
	instanceId?: string;
	/** User's message */
	message: string;
	/** Conversation history */
	history: Array<{ role: "user" | "assistant"; content: string }>;
	/** User ID */
	userId: string;
	/** Organization ID (optional) */
	organizationId?: string;
	/** Reasoning mode: lite, balanced, pro */
	reasoningMode?: "lite" | "balanced" | "pro";
	/** Enabled MCP config IDs (optional filter) */
	enabledMcpConfigIds?: string[];
	/** Enabled Fabric built-in tool IDs (optional filter) */
	enabledFabricToolIds?: string[];
	/**
	 * Fabric tool IDs added to whatever the turn would otherwise offer, whether
	 * that is the default set or an explicit `enabledFabricToolIds` list. For a
	 * caller that keeps the default set and needs a capability on top of it.
	 */
	additionalFabricToolIds?: string[];
	/** RAG context (pre-fetched if documents attached) */
	ragContext?: string;
	/**
	 * Full text of files the user attached in *this* turn, one finished
	 * envelope entry per file, built by `buildAiChatAttachmentEntry`.
	 *
	 * Separate from `ragContext` and from `attachedDocumentIds` because it
	 * answers a different question. `attachedDocumentIds` says "these documents
	 * exist, go retrieve from them"; retrieval then returns whichever chunks
	 * happen to rank. This says "here is every word, the user just shared it".
	 * Tab-joined spreadsheet rows embed poorly, so retrieval alone is least
	 * reliable for exactly the format this was built for.
	 *
	 * Additive, never a replacement: the retrieval path still runs, and it is
	 * what covers a file too large to deliver whole.
	 */
	inlineAttachmentContexts?: string[];
	/** Chat ID for RAG context retrieval */
	chatId?: string;
	/**
	 * AgentConversation ID for persistent operation-result message.
	 * When set, the workflow's completion step appends a
	 * `role: "system"` system message via `postOperationResultActivity`.
	 * When undefined, the activity is skipped (non-`AgentConversation`
	 * surfaces — e.g. Nexus `AiChat` — retain today's transient
	 * behaviour). Distinct from `chatId` which references `AiChat`.
	 */
	conversationId?: string;
	/** Attached document IDs for RAG context retrieval */
	attachedDocumentIds?: string[];
	/** Custom system prompt to prepend/replace the default system instructions */
	systemPrompt?: string;
	/**
	 * Route-derived project summary and focused-entity content (the story,
	 * document or task the user is viewing). Authored by whoever wrote those
	 * records, not by the operator, so the activity wraps it as retrieved,
	 * untrusted context; it is never part of the trusted system instructions.
	 */
	projectContext?: string;
	/** Workspace IDs for workspace document RAG retrieval */
	workspaceIds?: string[];
	/** Optional document IDs to scope workspace retrieval to */
	workspaceDocumentIds?: string[];
	/** Attached project ID for project metadata injection and project RAG */
	projectId?: string;
	/**
	 * Repository the chat was launched from (the drawer's code context). The
	 * default scope of `code_search` when it names one of the project's
	 * indexed repositories; ignored otherwise.
	 */
	preferredRepositoryUrl?: string;
	/** Model override — canonical model name to use instead of user's default (e.g. "gpt-4o", "claude-3-5-sonnet") */
	modelOverride?: string;
	/**
	 * Set only by the Advisor's stream route, where a person is typing the
	 * turn: it may then run on their own ChatGPT plan (Fizzy #2939). Mention
	 * replies, meetings and every other starter leave it unset, so they stay
	 * on the organization's provider.
	 */
	planEligible?: boolean;
	/**
	 * Set only by the Advisor's stream route (the Fabric AI page, the Fabric
	 * Agent drawer, and a custom agent chosen in either). It lets the turn
	 * tell the model which organization it works for and search that
	 * organization's company context, for its members only; the membership
	 * and the feature gate are still checked on every use. Every other caller
	 * leaves it unset: a project comment reply is read by project guests, and
	 * the meeting agent is not the Advisor. Absent in histories recorded
	 * before it existed, which is the same as unset.
	 */
	companyContextAdvisor?: boolean;
	/** Server opt-in before inaccessible attachments are discarded. */
	allowContextDiscovery?: boolean;
	/**
	 * When true, the activity skips all tool-calling (built-in + MCP). Used by
	 * the workflow's degraded retry after a tools-related failure (#1644).
	 */
	forceDisableTools?: boolean;
	/**
	 * Why the tools-bound attempt of this turn failed, set by the workflow's
	 * degraded retry alongside `forceDisableTools`. The retry prompt tells the
	 * model the tools failed on this turn — not that none are connected, which
	 * sent users to Settings for tools that were connected all along.
	 */
	toolFailureSummary?: string;
	/**
	 * Set only by the Advisor's stream route, where a person is chatting: the
	 * turn takes the workflow tools and the frame tools from Fabric MCP, as an
	 * external coding agent does, instead of carrying its own copies. Every
	 * other caller leaves it unset and keeps the tools it always had.
	 */
	fabricPlatformTools?: boolean;
	/**
	 * The acting grant is limited to one project and carries the Fabric portal
	 * scopes (a Parlume meeting turn). The turn lists the portal tools, and
	 * offers their schemas to the model only when the request asks for something
	 * they do: see `needsFabricPortalTools`.
	 */
	fabricPortalTools?: boolean;
	/**
	 * Proof from the stream route that this turn acts for this user in this
	 * organization, which Fabric MCP requires of the agent runtime. Minted by the
	 * route; the worker only carries it. Without it the turn has no Fabric tools.
	 */
	actingGrant?: string;
	/**
	 * Whom the acting grant was minted for, when that is not `userId`: a
	 * Parlume turn reads with the access of the participant who asked, while
	 * the agent, its model and its spend stay the inviter's.
	 */
	actingUserId?: string;
	/**
	 * Where the chat was opened: the workspace the page belongs to and whether
	 * the page is itself an artifact or workspace surface. Tools read it as
	 * the default placement for what they create; it never widens access.
	 * `parlume` marks a meeting turn, which places nothing.
	 */
	workspaceId?: string;
	surface?: ActingSurface;
	/**
	 * A call the person approved in the chat card, with exactly the arguments
	 * the card showed. The turn runs it first and tells the model the result,
	 * so the approval is one decision and not a request to repeat itself.
	 */
	approvedToolCall?: {
		toolName: string;
		args: Record<string, unknown>;
	};
}

/**
 * Token usage information from AI SDK
 */
export interface TokenUsage {
	/** Input/prompt tokens */
	inputTokens?: number;
	/** Output/completion tokens */
	outputTokens?: number;
	/** Total tokens (input + output) */
	totalTokens?: number;
	/** Reasoning tokens (for reasoning models like o1) */
	reasoningTokens?: number;
	/** Cached input tokens */
	cachedInputTokens?: number;
}

/**
 * RAG source information for citations
 */
export interface DirectChatSource {
	/** Unique source ID */
	id: string;
	/** Document filename */
	title: string;
	/** Source type */
	type: "document" | "web" | "other";
	/** Relevant excerpt from the source */
	excerpt?: string;
	/** Similarity score (0-1) */
	similarity?: number;
	/** Additional metadata */
	metadata?: Record<string, unknown>;
}

/**
 * Output for DirectChatWorkflow
 */
export interface DirectChatModelInfo {
	viaPlan?: boolean;
	/** Provider model string, e.g. "claude-sonnet-4-5" */
	id: string;
	/** Display name from the catalog */
	canonicalName?: string;
	/** Provider key, e.g. "ANTHROPIC_DIRECT" */
	provider?: string;
	/** Catalog context window in tokens, when known */
	contextWindow?: number;
}

export interface DirectChatWorkflowOutput {
	success: boolean;
	/** Final assistant response text */
	responseText?: string;
	/** Final reasoning / thinking text emitted by the model before answering. */
	reasoningText?: string;
	/** Duration of the reasoning phase in milliseconds (from first reasoning delta to first answer delta). */
	reasoningDurationMs?: number;
	/** All tool calls made during execution */
	toolCalls?: DirectChatToolCall[];
	/** Pending workflow confirmation (if any) */
	pendingConfirmation?: DirectChatWorkflowConfirmation;
	/** Error message if failed */
	error?: string;
	/** Execution duration in milliseconds */
	durationMs?: number;
	/** Token usage from AI model */
	usage?: TokenUsage;
	/**
	 * The model that answered, so the client can size its context meter
	 * against the right window and label it honestly.
	 */
	model?: DirectChatModelInfo;
	/** RAG sources used to generate the response */
	sources?: DirectChatSource[];
	/**
	 * Set when this answer came from the tools-disabled retry: the tools failed
	 * earlier in the turn. Carries the first failure's summary so the client
	 * can say "Tools failed on this turn — answered without them".
	 */
	toolsFailedThisTurn?: { summary?: string };
	/**
	 * The provider failed, or a tool's AI usage limit refused it, after part
	 * of the answer had already streamed. The turn still returns its partial
	 * text (`success: true`, so the tools-off retry does not restart it from
	 * scratch), and this says why it stopped. It can come with `truncated`.
	 */
	partialError?: string;
	/** Provider limit behind `error` / `partialError`, when it was one. */
	limitSignal?: LimitSignal;
	/**
	 * A HARD AI usage limit refused one of the turn's model requests once the
	 * turn had started (the model checks the limits before each request). Set
	 * with `partialError` when part of the answer had streamed (the answer
	 * stays), or with `error` on a failed turn, which the workflow then does
	 * not rerun without tools. The route sends it as the same
	 * `AI_USAGE_LIMIT_EXCEEDED` event a refusal at model resolution gets.
	 */
	usageLimit?: DirectChatUsageLimitRefusal;
	/**
	 * The answer stopped on a limit, not because it was finished — the
	 * output-token ceiling or the step cap. The client says so and offers
	 * to continue (review F25, Fizzy #2166).
	 */
	truncated?: ChatTurnTruncation;
	/**
	 * Every ChatGPT plan ran out during the turn and the organization's
	 * "Use API billing" policy finished it on its provider (Fizzy #3048), and
	 * when the plans reset, if known. The chat says so under the reply.
	 */
	apiBilling?: { resetAt: string | null };
}

/**
 * An `AiUsageLimitExceededError` as plain data that survives the workflow
 * result's JSON round trip: the BigInt counters are decimal strings, the
 * shape the client's limit toast reads.
 */
export interface DirectChatUsageLimitRefusal {
	message: string;
	limitId: string;
	dimension: "TOKENS" | "SPEND_USD";
	window: "HOURLY" | "DAILY" | "WEEKLY" | "MONTHLY";
	used: string;
	max: string;
	manageLimitsUrl: string;
}

/**
 * Why a chat answer stopped before it was finished. Shared by both chat
 * engines: `output_limit` when the output-token ceiling cut the text,
 * `step_limit` when the step/iteration cap ended the loop while the model
 * still wanted tools.
 */
export type ChatTurnTruncation = "output_limit" | "step_limit";

/**
 * Progress update for DirectChatWorkflow (queryable state)
 */
export interface DirectChatProgressUpdate {
	/** Current phase of execution */
	phase:
		| "initializing"
		| "collecting_tools"
		| "generating_memory"
		| "retrieving_rag"
		| "generating_suggestions"
		| "executing_ai"
		| "completed"
		| "failed";
	/** Human-readable message about current status */
	message: string;
	/** Progress percentage (0-100) */
	progress: number;
	/** Current activity being executed */
	currentActivity?: string;
	/** Tool calls collected so far */
	toolCalls: DirectChatToolCall[];
	/** Response text generated so far */
	responseText?: string;
	/** Final reasoning / thinking text emitted by the model before answering. */
	reasoningText?: string;
	/** Duration of the reasoning phase in milliseconds (from first reasoning delta to first answer delta). */
	reasoningDurationMs?: number;
	/** Error message if failed */
	error?: string;
	/** Pending confirmation if any */
	pendingConfirmation?: DirectChatWorkflowConfirmation;
}

// =============================================================================
// Activity Heartbeat Types (for real-time progress streaming)
// =============================================================================

/**
 * Heartbeat details sent from activities for real-time progress updates.
 * These are sent every few seconds during long-running activities.
 */
export interface ActivityHeartbeatDetails {
	/** Current phase of execution */
	phase: string;
	/** Human-readable status message */
	message: string;
	/** Progress percentage (0-100) */
	progress: number;
	/** Tool calls in progress or completed */
	toolCalls: DirectChatToolCall[];
	/** Partial response text generated so far */
	responseText?: string;
	/** Final reasoning / thinking text emitted by the model before answering. */
	reasoningText?: string;
	/** Duration of the reasoning phase in milliseconds (from first reasoning delta to first answer delta). */
	reasoningDurationMs?: number;
	/** Timestamp of this heartbeat */
	timestamp: number;
}

/**
 * Orchestrator step heartbeat details for real-time step execution updates.
 */
export interface OrchestratorHeartbeatDetails {
	/** Current step ID being executed */
	stepId: string;
	/** Step description */
	stepDescription: string;
	/** Current phase within step execution */
	phase:
		| "loading_tools"
		| "building_context"
		| "executing"
		| "processing_results";
	/** Tool calls made during this step */
	toolCalls: Array<{
		id: string;
		name: string;
		serverName?: string;
		status: "pending" | "running" | "complete" | "error";
		args?: Record<string, unknown>;
		result?: unknown;
		error?: string;
		mcpAppResourceUri?: string;
		mcpAppConfigId?: string;
	}>;
	/** Partial response generated so far */
	partialResponse?: string;
	/** Timestamp of this heartbeat */
	timestamp: number;
}
