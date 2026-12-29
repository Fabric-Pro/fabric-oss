/**
 * Orchestrator Activity Types
 *
 * Type definitions for all orchestrator activities.
 * Extracted from orchestrator-activities.ts for better organization.
 */

import type {
	AgentVariable,
	ALTKConfig,
	ExecutionMode,
	OrchestratorWorkspace,
	PolicyContext,
	RoutingDecision,
	TaskStep,
	TrajectoryStep,
} from "../../workflows/orchestrator/types";
import type { SecondaryUsageInput } from "../../workflows/orchestrator/usage-attribution";
import type { AdvisorResultStoreContext } from "../advisor-result-store";
import type { TurnScope } from "./turn-dispatch";

// =============================================================================
// Activity Input/Output Types
// =============================================================================

export interface AnalyzeAndRouteInput {
	message: string;
	history: Array<{ role: "user" | "assistant"; content: string }>;
	userId: string;
	organizationId?: string;
	/**
	 * The chat conversation this call serves, when there is one. Recorded on
	 * the usage-log row for cost attribution only.
	 */
	conversationId?: string;
	frameId?: string;
	projectId?: string;
	// SECURITY: Credentials are fetched internally by activities
	// API keys are NOT passed in workflow inputs to avoid storing them in Temporal history
	enabledMcpConfigIds?: string[] | null;
	enabledAgentIds?: string[] | null;
	enabledFabricToolIds?: string[] | null;
	/** Enabled workflow integration IDs (null = all) */
	enabledIntegrationIds?: string[] | null;
	/** Prioritized tool IDs - these get boosted confidence in semantic search */
	prioritizedToolIds?: string[];
	/** Prioritized agent IDs - these get boosted confidence in agent selection */
	prioritizedAgentIds?: string[];
	/** Prioritized MCP server config IDs - tools from these servers get boosted */
	prioritizedMcpConfigIds?: string[];
	/** Prioritized workflow integration IDs - these get boosted confidence */
	prioritizedIntegrationIds?: string[];
	/** Memory context including learned patterns from past interactions */
	memoryContext?: string;
	/** Attached image URLs for image editing/generation */
	attachedImageUrls?: string[];
	/**
	 * The chat turn (a Planner chat) this activity serves. When set, the
	 * worker's turn-dispatch interceptor runs the activity inside the turn's
	 * dispatch guard: every factory model and embedding request is checked
	 * against the turn record and aborted by the activity's cancellation, the
	 * activity heartbeats so a Stop reaches it, and a stop is rethrown instead
	 * of being turned into a fallback result. Absent for runs without a turn.
	 */
	turnScope?: TurnScope;
}

export interface CreateTaskPlanInput {
	message: string;
	routingDecision: RoutingDecision;
	userId: string;
	organizationId?: string;
	/**
	 * The chat conversation this call serves, when there is one. Recorded on
	 * the usage-log row for cost attribution only.
	 */
	conversationId?: string;
	frameId?: string;
	projectId?: string;
	enabledMcpConfigIds?: string[] | null;
	enabledAgentIds?: string[] | null;
	executionMode: ExecutionMode;
	/** User-starred tool IDs - these should be prioritized in planning */
	prioritizedToolIds?: string[];
	/** User-starred MCP server config IDs - tools from these should be prioritized */
	prioritizedMcpConfigIds?: string[];
	/** Conversation history for context in planning */
	history?: Array<{ role: "user" | "assistant"; content: string }>;
	/** Attached image URLs for image editing/generation */
	attachedImageUrls?: string[];
	/**
	 * The chat turn (a Planner chat) this activity serves. When set, the
	 * worker's turn-dispatch interceptor runs the activity inside the turn's
	 * dispatch guard: every factory model and embedding request is checked
	 * against the turn record and aborted by the activity's cancellation, the
	 * activity heartbeats so a Stop reaches it, and a stop is rethrown instead
	 * of being turned into a fallback result. Absent for runs without a turn.
	 */
	turnScope?: TurnScope;
}

export interface ExecuteStepInput {
	step: TaskStep;
	message: string;
	systemPrompt: string;
	variables: Record<string, AgentVariable>;
	userId: string;
	organizationId?: string;
	/** Execution ID for real-time PartyKit updates */
	executionId?: string;
	/** Real conversation ID for linking persisted artifacts to the chat */
	conversationId?: string;
	frameId?: string;
	enabledMcpConfigIds?: string[] | null;
	enabledAgentIds?: string[] | null;
	executionMode: ExecutionMode;
	/** Workspace IDs for RAG queries (passed from workflow input) */
	workspaceIds?: string[];
	/** Project ID for project-specific RAG queries (passed from workflow input) */
	projectId?: string;
	altkConfig?: ALTKConfig;
	/** Total number of steps in the plan */
	totalSteps: number;
	/** Current step index (1-based) */
	stepIndex: number;
	/** Results from previous steps for context */
	previousStepResults: Array<{
		stepId: string;
		stepDescription: string;
		response?: string;
		/** Key outputs extracted from tool calls (IDs, counts, names) */
		keyOutputs?: Record<string, unknown>;
	}>;
	/** Letta agent ID for semantic memory and tool result caching */
	lettaAgentId?: string | null;
	/** Conversation history for context in follow-up questions */
	conversationHistory?: Array<{
		role: "user" | "assistant" | "system";
		content: string;
	}>;
	/**
	 * Preloaded MCP tools - pass this to skip per-step tool loading.
	 * These are loaded ONCE at workflow start and reused for all steps.
	 */
	preloadedTools?: {
		toolMap: Record<
			string,
			{
				configId: string;
				serverName: string;
				definition: {
					name: string;
					description: string;
					inputSchema: Record<string, unknown>;
				};
			}
		>;
	};
	/**
	 * Matched MCP tools from routing semantic search.
	 * Used to filter tools sent to LLM for better focus and reduced tokens.
	 */
	matchedMcpTools?: Array<{
		toolName: string;
		configId: string;
		description?: string;
		confidence: number;
		/** Input schema for the tool - CRITICAL for LLM to know parameter names */
		inputSchema?: Record<string, unknown>;
	}>;
	/** Attached image URLs for image editing/generation */
	attachedImageUrls?: string[];
	/**
	 * Matched integrations from routing semantic search.
	 * Used to determine if an integration can handle the step.
	 */
	matchedIntegrations?: Array<{
		integrationId: string;
		name: string;
		provider: string;
		description: string;
		confidence: number;
		reason: string;
		capabilities: string[];
	}>;
	/**
	 * The chat turn (a Planner chat) this activity serves. When set, the
	 * worker's turn-dispatch interceptor runs the activity inside the turn's
	 * dispatch guard: every factory model and embedding request is checked
	 * against the turn record and aborted by the activity's cancellation, the
	 * activity heartbeats so a Stop reaches it, and a stop is rethrown instead
	 * of being turned into a fallback result. Absent for runs without a turn.
	 */
	turnScope?: TurnScope;
}

export interface ExecuteStepOutput {
	/** Step ID this output corresponds to */
	stepId?: string;
	/** Status of the step execution */
	status?: "completed" | "failed" | "partial" | "pending" | "auth_required";
	outputs?: Record<string, unknown>;
	variables?: Record<string, AgentVariable>;
	toolCalls?: Array<{
		id: string;
		name: string;
		args: unknown;
		result: unknown;
		status: "success" | "error";
		durationMs: number;
	}>;
	response?: string;
	/** Artifacts generated by this step (documents, code, data, charts) */
	artifacts?: Array<{
		id: string;
		type:
			| "document"
			| "code"
			| "data"
			| "tool_result"
			| "file"
			| "error"
			| "chart";
		name?: string;
		content?: string;
		metadata?: Record<string, unknown>;
	}>;
	/**
	 * OAuth authorization is required for an MCP server used by this step.
	 * When set, the workflow should pause and signal the UI to show the connection dialog.
	 */
	authRequired?: {
		configId: string;
		serverName: string;
	};
}

export interface ExecuteMcpToolInput {
	advisorResultStore?: AdvisorResultStoreContext;
	toolName: string;
	args: Record<string, unknown>;
	userId: string;
	organizationId?: string;
	/** Project ID for per-project AI usage attribution on Fabric AI tools */
	projectId?: string;
	mcpConfigId?: string;
	/**
	 * Orchestrator execution ID. Binds runtime authority checks to this run so a
	 * grant approved for one chat session cannot authorize another.
	 */
	executionId?: string;
	/**
	 * Chat conversation the run belongs to. When set, runtime authority binds
	 * to the conversation instead of the turn's `executionId`, so a grant the
	 * user approved keeps working on the next message.
	 */
	conversationId?: string;
	/**
	 * Ask for runtime authority before a WRITE runs: on a miss the tool does
	 * not run, a PENDING authority session is raised, and the result carries
	 * `authorityRequired` for the caller to put in front of the user. Covers
	 * generic MCP tools and the OAuth executors; integration tools always
	 * check, and with this set they raise the session too.
	 */
	requestRuntimeAuthority?: boolean;
	/**
	 * Proof from the turn's web route that the run acts for `userId` in
	 * `organizationId`, which the Fabric MCP gateway requires of the agent
	 * runtime for the workflow and frame tools. Minted by the route; carried
	 * unread (`OrchestratorWorkflowInput.actingGrant`).
	 */
	actingGrant?: string;
	/** The page the chat was opened from (`OrchestratorWorkflowInput`), for where a new page lands. */
	launchWorkspaceId?: string;
	launchSurface?: "artifact" | "workspace";
	/** Letta agent ID for tool result caching */
	lettaAgentId?: string | null;
	/** Attached image URLs (fallback for image tools when not in args) */
	attachedImageUrls?: string[];
	/**
	 * The Advisor's company-context opt-in
	 * (`OrchestratorWorkflowInput.companyContextAdvisor`), sent only by a turn
	 * that pre-registered the company context search. The catalog adapter
	 * hands it to the tool's builder, which builds nothing without it.
	 */
	companyContextAdvisor?: boolean;
	/**
	 * The Advisor chat turn the call belongs to. Carried into the image tool
	 * (`fabric_generate_image`), whose provider requests are checked against
	 * the turn record and whose stop is rethrown, not reported as a tool
	 * error. Absent for runs without a turn.
	 */
	turnScope?: TurnScope;
	/**
	 * Opt-in hard cap for a single tool execution (ms). When set, the call is
	 * raced against a timer and returns a `success:false` timeout result if it
	 * has not settled — bounding a hung MCP call so it cannot block the caller
	 * (or leak the heartbeat interval). Default `undefined` = no timeout.
	 */
	timeoutMs?: number;
	/**
	 * Failure-log owner. Defaults to the executor; callers that classify a
	 * failure themselves can opt in to avoid duplicate generic MCP logs.
	 */
	failureLogging?: "executor" | "caller";
	/**
	 * Set by a caller acting on a project's PM container, with the
	 * `additionalContext` that came with it. The container id names a project
	 * on one GitLab instance only (`recordedGitLabPmOrigin`), so the client
	 * that runs the tool must be bound to that instance: a GitLab personal
	 * server on any other one (the config or connection moved since the
	 * caller checked) is refused non-retryably as `GitLabPmOriginMismatch`
	 * before anything is sent, cached client or not. Other servers ignore it.
	 */
	pmTarget?: { additionalContext?: unknown };
	/**
	 * The call must not reach the tool twice (a PM create). Without it, a
	 * connection that closes during the call is reopened and the call sent
	 * again; with it, a call that was already sent is not resent and comes
	 * back as an `indeterminate` failure instead.
	 */
	sendAtMostOnce?: boolean;
	/**
	 * The latest the call may be sent, on this process's monotonic clock
	 * (`@repo/utils/dispatch-deadline`; a PM create's
	 * `startPmCreateSendDeadline`). Compared with the clock immediately
	 * before the tool is called and, on the MCP transports, immediately
	 * before the tool-call request is handed to `fetch`; past it nothing is
	 * sent and the call fails as `deadline_passed`. The call's timer also
	 * ends at it (or at `timeoutMs`, whichever comes first): Fabric stops
	 * waiting for a request in flight, which fails as `indeterminate`. The
	 * abort reaches a STDIO request; on the HTTP and SSE transports the
	 * request already handed to fetch is abandoned on Fabric's side, not
	 * torn down. The check when the
	 * call starts and the timer apply on every route; the checks before the
	 * tool is called and before its request is sent run on the generic MCP
	 * server route (the one PM tools use) only.
	 */
	dispatchDeadline?: number;
}

/**
 * How a failed call failed, where `executeMcpTool` can tell (generic MCP
 * servers; unset on the other routes and on success):
 * - `rejected`: the call was refused before it was sent, so it did not run:
 *   tool not found, Read-only mode, runtime authority, OAuth authorization
 *   required, the `create_view` argument check, or a failure to connect to
 *   the server or list its tools.
 * - `error_result`: the call was sent and the server answered with an error
 *   result. That says the server reports a failure, not that nothing took
 *   effect: a wrapper can report an upstream timeout or 5xx this way.
 * - `indeterminate`: the call was sent and no answer came back (a timeout, a
 *   thrown transport error, a closed connection), so it may have taken effect.
 * - `deadline_passed`: the call was not sent because its `dispatchDeadline`
 *   had passed before the request was handed to `fetch`, so it did not run.
 * Only `rejected` and `deadline_passed` are evidence that the call did not
 * run. A caller that must not repeat a write treats every other value, and
 * unset, as possibly done.
 */
export type McpToolFailureKind =
	| "rejected"
	| "error_result"
	| "indeterminate"
	| "deadline_passed";

export interface ExecuteMcpToolOutput {
	/** Positive execution-time server/registry declaration; absent on old or unclassified results. */
	readOnly?: true;
	output: unknown;
	durationMs: number;
	success: boolean;
	/** Whether the result was retrieved from cache */
	cached?: boolean;
	/** Number of times this cached result has been used */
	cacheHitCount?: number;
	/**
	 * OAuth authorization is required for this MCP server.
	 * When true, the workflow should pause and signal the UI to show the connection dialog.
	 */
	authRequired?: boolean;
	/** MCP config ID that needs authorization */
	authRequiredConfigId?: string;
	/** Server name for display */
	authRequiredServerName?: string;
	/** MCP App: ui:// resource URI for the interactive HTML UI (if tool has MCP App support) */
	mcpAppResourceUri?: string;
	/** MCP App: MCP config ID for proxying tool calls back to the server */
	mcpAppConfigId?: string;
	/**
	 * The tool did not run: it needs runtime authority the run does not hold.
	 * Only returned when the caller set `requestRuntimeAuthority`.
	 */
	authorityRequired?: RuntimeAuthorityRequest;
	/** Set on some failures; see {@link McpToolFailureKind}. */
	failureKind?: McpToolFailureKind;
	/** A Fabric database error occurred while making this call; not ticket-level evidence. */
	localDatabaseError?: true;
}

export interface RuntimeAuthorityRequest {
	/** PENDING session to approve; absent when none could be raised */
	pendingSessionId?: string;
	providerKey: string;
	/** Human name of the provider, for the approval prompt */
	providerDisplayName: string;
	accessLevel: "READ" | "WRITE";
	toolName: string;
	/**
	 * How far the approval reaches, so the prompt says what the person is
	 * allowing: this one call (`call`), this one tool for the conversation
	 * (`tool`), or, when absent, access to the whole provider for the
	 * conversation.
	 */
	grantScope?: "call" | "tool";
	/** For a `call`, its plain arguments in a line, so the person sees what runs. */
	callSummary?: string;
	/** For a workflow create or update, every step it would save, one per line. */
	callDetails?: string;
}

export interface ExecuteAgentAsToolInput extends SecondaryUsageInput {
	/** Model selected for the Advisor delegation. */
	modelOverride?: string;
	/** An automatically offered specialist must still resolve to the exact system agent. */
	systemSpecialist?: boolean;
	agentId: string;
	input: Record<string, unknown>;
	userId: string;
	organizationId?: string;
	projectId?: string;
	parentExecutionId?: string;
	inheritedVariables?: Record<string, AgentVariable>;
	/**
	 * The chat turn this delegation belongs to. When set, the turn record is
	 * consulted before the delegated agent is launched (see turn-dispatch.ts).
	 */
	turnScope?: TurnScope;
}

export interface TriggerWorkflowInput {
	workflowId: string;
	userId: string;
	organizationId?: string;
	variables?: Record<string, unknown>;
}

export interface ApplyPolicyEnrichmentInput {
	message: string;
	userId: string;
	organizationId?: string;
	policyContext: PolicyContext;
}

export interface ApplyPolicyEnrichmentOutput {
	enrichedMessage?: string;
	systemPromptAdditions?: string;
	blocked: boolean;
	blockReason?: string;
}

export interface ValidateWithALTKInput {
	input: unknown;
	output: unknown;
	config: ALTKConfig;
}

export interface ReflectOnOutputInput {
	stepDescription: string;
	output: unknown;
	expectedOutcome: string;
}

export interface ReflectOnOutputOutput {
	satisfactory: boolean;
	reason?: string;
	suggestions?: string[];
}

export interface SaveTrajectoryInput {
	taskDescription: string;
	steps: TrajectoryStep[];
	outcome: "success" | "partial" | "failure";
	totalDurationMs: number;
	userId: string;
	organizationId?: string;
	/** Final workspace state for replay */
	finalWorkspace?: OrchestratorWorkspace;
}

export interface FindSimilarTrajectoryInput {
	taskDescription: string;
	userId: string;
	organizationId?: string;
}

/**
 * Represents an item that will be affected by a destructive operation
 */
export interface AffectedItem {
	/** Unique identifier for the item */
	id: string;
	/** Display name or title of the item */
	name: string;
	/** Type of item (e.g., "board", "card", "file") */
	type: string;
	/** Additional metadata about the item */
	metadata?: Record<string, unknown>;
}

export interface CreateApprovalRequestInput {
	executionId: string;
	stepId: string;
	stepDescription: string;
	stepType: string;
	userId: string;
	organizationId?: string;
	riskScore?: number;
	riskLevel?: string;
	riskFactors?: string[];
	weaveExecutionId?: string;
	weavePlanId?: string;
	weaveContext?: Record<string, unknown>;
	/**
	 * Items that will be affected by this destructive operation.
	 * Used to show per-item approval for bulk operations like delete/create.
	 */
	affectedItems?: AffectedItem[];
}

export interface UpdateExecutionProgressInput {
	executionId: string;
	phase: string;
	message: string;
	currentStep?: TaskStep;
	completedSteps: number;
	totalSteps: number;
}

// =============================================================================
// Agent Resolution Types
// =============================================================================

export interface ResolvedAgent {
	agentId: string;
	name: string;
	deploymentUrl: string;
	/** All agents MUST support A2A protocol for orchestrator communication */
	protocol: "a2a";
	skills: Array<{ id: string; name: string; description: string }>;
	supportsStreaming: boolean;
	isExternal: boolean;
}

// =============================================================================
// Agent Capability Types
// =============================================================================

/**
 * Agent capability category for filtering and matching.
 */
export type AgentCategory =
	| "document_generation"
	| "task_planning"
	| "code_execution"
	| "browser_automation"
	| "api_integration"
	| "research"
	| "general";

/**
 * Capabilities extracted from agent card.
 * Used to determine if an agent is a generalist that can handle complete tasks.
 */
export interface AgentCardCapabilities {
	// Core autonomy capabilities
	autonomousExecution?: boolean;
	taskDecomposition?: boolean;
	contextPreservation?: boolean;
	maxAutonomyLevel?: "step" | "subtask" | "task" | "session";

	// Execution capabilities
	codeExecution?: boolean;
	browserAutomation?: boolean;
	apiOrchestration?: boolean;
	fileOperations?: boolean;

	// Memory and learning
	memoryEnabled?: boolean;
	learningEnabled?: boolean;

	// Planning capabilities
	multiStepPlanning?: boolean;

	// Streaming support
	streaming?: boolean;

	// Push notifications
	pushNotifications?: boolean;

	// State transition history tracking
	stateTransitionHistory?: boolean;

	// MCP tool access - list of MCP tools this agent can directly use
	// If undefined or empty, agent cannot use MCP tools and orchestrator must handle them
	mcpToolAccess?: string[];

	// Indicates if agent can use any/all MCP tools (vs specific ones)
	hasMcpAccess?: boolean;

	// Security and isolation
	multiTenancyAware?: boolean;
	sandboxed?: boolean;

	// Agent skills (from agent card)
	skills?: Array<{
		id: string;
		name: string;
		description?: string;
		tags?: string[];
	}>;

	// Agent tags for capability matching
	tags?: string[];

	// ==========================================================================
	// NEW: Dynamic Discovery Fields
	// ==========================================================================

	/**
	 * What this agent CANNOT do.
	 * Used for suitability filtering during step assignment.
	 *
	 * Examples:
	 * - "Cannot access MCP tools"
	 * - "Cannot access Fabric workspaces"
	 * - "Cannot delegate to other agents"
	 * - "Cannot trigger workflows"
	 */
	limitations?: string[];

	/**
	 * Categories this agent belongs to.
	 * Used for faster filtering during capability discovery.
	 */
	categories?: AgentCategory[];

	/**
	 * Pre-computed embedding for semantic matching.
	 * Generated from name + description + skills.
	 */
	descriptionEmbedding?: number[];

	/**
	 * When the embedding was last computed.
	 */
	embeddingComputedAt?: Date;

	/**
	 * Whether this agent has Fabric workspace access.
	 * If false, agent cannot read/write workspace documents.
	 */
	hasWorkspaceAccess?: boolean;

	/**
	 * Whether this agent can delegate tasks to other agents.
	 */
	canDelegateToAgents?: boolean;

	/**
	 * Whether this agent has access to Fabric resources (RAG, embeddings, etc).
	 */
	hasFabricResourceAccess?: boolean;
}

// =============================================================================
// Delegation Types
// =============================================================================

export interface DelegateToAgentInput extends SecondaryUsageInput {
	/** Model selected for the Advisor delegation. */
	modelOverride?: string;
	/** An automatically offered specialist must still resolve to the exact system agent. */
	systemSpecialist?: boolean;
	agentId: string;
	message: string;
	/**
	 * The Advisor chat turn the delegation belongs to. When set, the turn
	 * record is checked immediately before the outbound A2A send (and each of
	 * the client's own retries of it), the send and the polling carry the
	 * activity's cancellation signal, and a stop is rethrown rather than
	 * reported as a failed delegation.
	 */
	turnScope?: TurnScope;
	context?: Record<string, unknown>;
	userId: string;
	organizationId?: string;
	/** Project scope for per-project AI usage attribution */
	projectId?: string;
	/** Timeout in milliseconds */
	timeout?: number;
	/** Whether to stream results */
	stream?: boolean;

	// Generalist Agent Delegation Context
	delegationMode?: "complete-task" | "single-step";
	preserveContext?: boolean;
	inheritedVariables?: Record<string, unknown>;
	originalTaskDescription?: string;
	expectedArtifacts?: Array<
		"code" | "browser-state" | "subtasks" | "variables" | "file"
	>;

	/** Workspace inherited from orchestrator */
	inheritedWorkspace?: {
		files?: Array<{
			id: string;
			path: string;
			name: string;
			content: string;
			fileType: string;
		}>;
		codeExecutions?: Array<{
			id: string;
			code: string;
			language: string;
			output?: string;
			error?: string;
		}>;
		browserStates?: Array<{
			id: string;
			url: string;
			title?: string;
			screenshot?: string;
		}>;
		completedSubtasks?: Array<{
			id: string;
			description: string;
			result: string;
		}>;
	};

	/** Conversation history for context in follow-up questions */
	conversationHistory?: Array<{
		role: "user" | "assistant" | "system";
		content: string;
	}>;

	/** Execution ID for PartyKit real-time updates */
	executionId?: string;
	/** Step ID for PartyKit real-time updates */
	stepId?: string;
}

export interface DelegateToAgentOutput {
	response: string;
	artifacts: Array<{
		id: string;
		name: string;
		mimeType: string;
		content: unknown;
	}>;
	status: "completed" | "failed" | "input-required";
	taskId?: string;
	durationMs: number;
}

// Re-export workflow types for convenience
export type {
	AgentVariable,
	ALTKConfig,
	ExecutionMode,
	OrchestratorWorkspace,
	PolicyContext,
	RoutingDecision,
	TaskPlan,
	TaskStep,
	Trajectory,
	TrajectoryStep,
} from "../../workflows/orchestrator/types";

// =============================================================================
// Context Analysis Types
// =============================================================================

/**
 * Information need identified during context analysis.
 */
export interface InformationNeed {
	type:
		| "market_data"
		| "competitors"
		| "best_practices"
		| "technical_docs"
		| "user_data"
		| "domain_knowledge";
	description: string;
	sources: ("web" | "workspace" | "mcp_tool" | "agent")[];
	priority: "required" | "helpful" | "optional";
}

/**
 * Result of analyzing what context/research is needed for a task.
 */
export interface ContextRequirements {
	/** Whether pre-planning research is needed */
	requiresResearch: boolean;
	/** Specific search queries to execute */
	researchQueries: string[];
	/** Categorized information needs */
	informationNeeds: InformationNeed[];
	/** Tools that can help gather this context */
	suggestedTools: string[];
	/** Agents that can help gather this context */
	suggestedAgents: string[];
	/** Estimated number of research steps */
	estimatedResearchSteps: number;
}

/**
 * A single finding from research.
 */
export interface ResearchFinding {
	source: string;
	content: string;
	relevance: number;
	type: "web" | "workspace" | "tool" | "agent";
}

/**
 * Result of a single research query.
 */
export interface ResearchResult {
	query: string;
	findings: ResearchFinding[];
	synthesizedContext: string;
	keyFacts: string[];
	confidence: number;
}

/**
 * Artifact produced during execution.
 */
export interface ExecutionArtifact {
	id: string;
	name: string;
	content: unknown;
	stepId: string;
	type?: "draft" | "review" | "output";
}

/**
 * Synthesized context from research, ready for agent consumption.
 */
export interface SynthesizedContext {
	summary: string;
	keyFacts: string[];
	requirements: string[];
	constraints: string[];
	recommendations: string[];
	openQuestions: string[];
}

/**
 * ContextBag accumulates context throughout execution.
 * This replaces the flat variables approach with a structured context flow.
 */
export interface ContextBag {
	/** Raw research data */
	research: {
		webSearchResults: ResearchResult[];
		workspaceExtracts: Array<{
			query: string;
			content: string;
			source: string;
		}>;
		agentResponses: Array<{
			agentId: string;
			query: string;
			response: string;
		}>;
		toolOutputs: Array<{
			toolName: string;
			args: unknown;
			output: unknown;
		}>;
	};
	/** Synthesized context (ready for agent consumption) */
	synthesized: SynthesizedContext;
	/** Execution artifacts */
	artifacts: {
		drafts: ExecutionArtifact[];
		reviews: ExecutionArtifact[];
		outputs: ExecutionArtifact[];
	};
	/** Cross-step variables (existing pattern) */
	variables: Record<string, AgentVariable>;
}

// =============================================================================
// Context Activity Input/Output Types
// =============================================================================

export interface AnalyzeContextRequirementsInput {
	message: string;
	userId: string;
	organizationId?: string;
	availableAgents: Array<{ id: string; name: string; description: string }>;
	availableMcpTools: string[];
	workspaceIds?: string[];
}

export interface ExecuteResearchAgentInput {
	researchQueries: string[];
	informationNeeds: InformationNeed[];
	originalTask: string;
	userId: string;
	organizationId?: string;
	workspaceIds?: string[];
	availableTools: string[];
	availableAgents: string[];
	maxSteps?: number;
	/** Enabled MCP config IDs for tool access */
	enabledMcpConfigIds?: string[] | null;
}

export interface SynthesizeContextInput {
	researchResults: ResearchResult[];
	originalTask: string;
	previousStepResults: Array<{
		stepId: string;
		stepDescription: string;
		response?: string;
	}>;
	userId: string;
	organizationId?: string;
}

// =============================================================================
// Enhanced Planning Types
// =============================================================================

/**
 * Execution strategy determines the overall flow pattern.
 */
export type ExecutionStrategy =
	| "research-then-generate" // Research → Synthesize → Generate (for PRDs, reports)
	| "iterative-refinement" // Draft → Review → Refine loop (quality-critical)
	| "parallel-gather" // Multiple parallel research → Merge
	| "hierarchical-delegation" // Delegate to sub-orchestrator
	| "direct-execution"; // Single step, no research needed

/**
 * A phase in the enhanced task plan.
 */
export interface TaskPhase {
	id: string;
	name: string;
	description?: string;
	type?: "research" | "synthesis" | "generation" | "review" | "execution";
	order?: number;
	steps: TaskStep[];
	/** Context keys this phase requires from previous phases */
	requiredContext?: string[];
	/** Context keys this phase produces for later phases */
	producesContext?: string[];
	/** Whether steps in this phase can run in parallel */
	parallelizable?: boolean;
	/** Status of the phase */
	status?: "pending" | "in_progress" | "completed" | "failed";
}

/**
 * Risk assessment for a plan.
 */
export interface PlanRiskAssessment {
	level?: "low" | "medium" | "high" | "critical";
	factors?: string[];
	/** Overall risk level (alias for level) */
	overallRisk?: "low" | "medium" | "high" | "critical";
	/** Risk factors (alias for factors) */
	riskFactors?: string[];
	/** Whether approval is required */
	requiresApproval?: boolean;
	/** Count of critical risk steps */
	criticalStepCount?: number;
	/** Count of high risk steps */
	highRiskStepCount?: number;
}

/**
 * Enhanced task plan with strategy and phases.
 */
export interface EnhancedTaskPlan {
	id: string;
	/** Execution strategy */
	strategy: ExecutionStrategy;
	/** Phases of execution */
	phases: TaskPhase[];
	/** Context flow configuration */
	contextFlow: Record<string, string[]>;
	/** Groups of step IDs that can run in parallel */
	parallelizableGroups: string[][];
	/** Total estimated steps */
	estimatedSteps: number;
	/** Risk assessment */
	riskAssessment: PlanRiskAssessment;
}

export interface CreateEnhancedTaskPlanInput extends CreateTaskPlanInput {
	contextRequirements: ContextRequirements;
	synthesizedContext?: SynthesizedContext;
	availableAgents: Array<{
		id: string;
		name: string;
		description: string;
		skills?: string[];
	}>;
	availableMcpTools: string[];
}

// =============================================================================
// Capability Registry Types
// =============================================================================

/**
 * A capability represents something the orchestrator can use (agent, tool, workflow).
 */
export interface Capability {
	id: string;
	type: "agent" | "mcp_tool" | "workflow" | "integration";
	name: string;
	description: string;
	/** What this capability can do */
	skills: string[];
	/** Input types it accepts */
	inputTypes: string[];
	/** Output types it produces */
	outputTypes: string[];
	/** Risk level */
	riskLevel: "low" | "medium" | "high" | "critical";
	/** Whether approval is needed */
	requiresApproval: boolean;
	/** Runtime availability */
	isAvailable: boolean;
	/** Health status */
	healthStatus: "healthy" | "degraded" | "unhealthy";
	/** For tools: parameter schema */
	parameters?: Record<string, unknown>;
	/** For agents: detailed capabilities */
	agentCapabilities?: AgentCardCapabilities;
}

/**
 * Result of matching capabilities to a task.
 */
export interface CapabilityMatch {
	capability: Capability;
	score: number;
	matchedNeeds: string[];
	suggestedUse: string;
}

export interface DiscoverCapabilitiesInput {
	userId: string;
	organizationId?: string;
	enabledMcpConfigIds?: string[] | null;
	enabledAgentIds?: string[] | null;
}

// Re-export heartbeat types from root types
export type { OrchestratorHeartbeatDetails } from "../../types";
