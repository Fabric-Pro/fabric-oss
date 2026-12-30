import { throwIfDispatchDeadlinePassed } from "@repo/utils/dispatch-deadline";
import {
	contextRequest,
	directContextMode,
} from "../../workflows/orchestrator/stella-context";
import { planStellaTurn } from "../shared/stella-turn";

import { readStellaSession, runStellaSession } from "../stella-session";
import { threadTools } from "./stella-recall";
import { discoveryTools } from "./stella-search";
/**
 * AI Execution Activity
 *
 * Handles the main AI chat execution with tools.
 *
 * LAZY MCP LOADING:
 * This activity implements smart MCP tool loading:
 * 1. Analyzes the user's message to determine if MCP tools are likely needed
 * 2. If not needed, skips MCP connections entirely (fast path)
 * 3. If needed, only connects to servers that match the user's intent
 *
 * This dramatically reduces latency for simple queries.
 */

import {
	closeMcpClientSafe,
	getMcpClientResult,
} from "@repo/agent-core/backend";
import { getAgentImplementationAvailability } from "@repo/agent-types/agent-implementation";
import { guardToolsAgainstRepeatedCalls } from "@repo/agent-types/repeated-tool-call-guard";
import type { AggregateUsageRecord } from "@repo/ai";
import {
	convertToModelMessages,
	type DynamicTaskComplexity,
	enhancePromptWithFabric,
	getAIModelWithMetadata,
	getCurrentDateContext,
	isStepCount,
	selectAggregateUsageForLogging,
	streamText,
	tool,
} from "@repo/ai";
import {
	DEFAULT_MODEL_CAPABILITIES,
	getModelCapabilities,
} from "@repo/ai/capabilities";
import { AI_CALL_PURPOSES } from "@repo/ai/lib/call-purpose";
import { runWithAiCallPurpose } from "@repo/ai/lib/call-purpose-context";
import { findAiUsageLimitError } from "@repo/ai/lib/find-usage-limit-error";
import { providerFailureMessage } from "@repo/ai/lib/provider-failure-message";
import { classifyLimitError } from "@repo/ai/limits";
import {
	makeAppendedStepCacheBreakpoint,
	supportsAnthropicMidConversationSystem,
} from "@repo/ai/prompt-cache";
import {
	buildSkillsSystemBlock,
	createSkillTools,
	listAvailableSkills,
	type SkillSummary,
} from "@repo/ai/skills";
import {
	ensureSensitiveOperationAuthority,
	getAgentTemplateInstanceForExecution,
	getWorkflowById,
	isWorkflowLive,
	listWorkflows,
	loadProjectDatabricksKnowledgeBinding,
} from "@repo/database";
import {
	getDispatchGuard,
	runWithDispatchGuard,
} from "@repo/utils/dispatch-guard";
import { activityInfo, heartbeat } from "@temporalio/activity";
import { NoOutputGeneratedError } from "ai";
import { z } from "zod";
import { chatAnswerModelInfo } from "../../answer-model-info";
import { resolveCompanyContextChatAccess } from "../../lib/company-context-chat-access";
import { companyContextHintLine } from "../../lib/company-context-hint";
import { directApprovalRefusal } from "../../lib/direct-approval-policy";
import type {
	ActivityHeartbeatDetails,
	DirectChatToolCall,
	DirectChatWorkflowInput,
	DirectChatWorkflowOutput,
} from "../../types";
import { DIAGRAM_RENDERING_GUIDANCE } from "../../workflows/orchestrator/diagram-rendering";
import {
	continuesGeneralExplanation,
	isGeneralOpening,
} from "../../workflows/orchestrator/stella-explanation";
import {
	activityCancellationSignal,
	inActivityContext,
} from "../lib/activity-liveness";
import {
	fitRetrievedText,
	planningWindow,
	promptSpace,
	toolFootprint,
} from "../lib/chat-context-budget";
import {
	explanationOptions,
	isExplanatoryQuestion,
} from "../lib/definition-question";
import { resolveFabricSelfKnowledgeHint } from "../lib/fabric-self-knowledge";
import { resolveDirectChatMemoryPrompt } from "../lib/memory-context-prompt";
import {
	classifyToolAccessLevel,
	resolveProviderKey,
} from "../orchestrator/execution/authority-gate";
import { parsePartialJson } from "../orchestrator/execution/context/partial-json";
import {
	DEFAULT_MCP_TOOL_TIMEOUT_MS,
	runWithTimeout,
} from "../orchestrator/execution/mcp-call-timeout";
import {
	budgetImageAttachments,
	omittedImagesNote,
	spliceImagePartsIntoLastUserMessage,
} from "../orchestrator/execution/vision-image-attachments";
import { jsonSchemaToZod } from "../orchestrator/utils";
import {
	agentToolAbortSignal,
	hasExactAgentToolApproval,
	observeAgentText,
	prepareAgentTools,
} from "../shared/agent-tool-runtime";
import { executeApprovedWorkflow } from "../shared/confirmed-workflow";
import {
	buildDatabricksKnowledgeToolDefinition,
	databricksKnowledgeToolName,
	executeDatabricksKnowledgeSearchSafe,
	loadAgentDatabricksBindings,
	mergeDatabricksBindings,
} from "../shared/databricks-knowledge";
import { guardToolWriteForReadOnly } from "../shared/read-only-gate";
import { toolFailure } from "../shared/tool-failure";
import {
	recordTurnUsage,
	recordTurnValue,
	recordTurnValueOnce,
	timeTurnStep,
} from "../shared/turn-timing";
import { isVoiceTurn } from "../shared/voice-turn-policy";
import { createAdvisorTools } from "./advisor-tools";
import { createDirectChatAggregateUsageTracker } from "./aggregate-usage";
import {
	type BackgroundHeartbeat,
	startBackgroundHeartbeat,
} from "./background-heartbeat";
import {
	buildProviderOptions,
	fitThinkingToOutputBudget,
	isAnthropicProvider,
	resolveOutputTokenBudget,
} from "./build-provider-options";
import { createBuiltInTools } from "./built-in-tools";
import { createCompanyContextTools } from "./company-context-tool";
import { withUnbackedClaimNotice } from "./completion-claim-notice";
import {
	decideForcedToolChoice,
	modelRejectsForcedToolChoice,
} from "./decide-forced-tool-choice";
import {
	confirmationFromToolOutput,
	fabricToolSources,
	loadFabricToolsForTurn,
	runApprovedAction,
} from "./fabric-turn-tools";
import {
	fitHistoryToContext,
	omittedHistoryNote,
	reserveHistory,
	resolveContextWindow,
} from "./history-budget";
import type { McpToolInfo } from "./mcp-tools";
import {
	buildDirectChatPromptCacheRequest,
	buildLegacyDirectChatSystemInstructions,
	DIRECT_CHAT_CACHEABLE_SYSTEM_PROMPT,
} from "./prompt-cache";
import { extractReasoningText } from "./reasoning-stream";
import { extractStreamErrorMessage } from "./stream-error";
import { resolveStreamOutcome } from "./stream-outcome";
import { describeToolAvailability } from "./tool-availability-line";
import {
	buildMcpToolName,
	capToolSet,
	summarizeOmittedTools,
	validateMcpToolSet,
} from "./tool-payload-safety";
import {
	cancellationError,
	guardToolsAgainstCancellation,
	throwIfTurnCancelled,
	turnCancellationGuard,
} from "./turn-cancellation";
import { planToolDiscovery } from "./turn-tool-discovery";
import { createTurnToolPolicy } from "./turn-tool-policy";
import { collectUntrustedContextSections } from "./untrusted-context";
import { toUsageLimitRefusal } from "./usage-limit-refusal";

const logger = {
	info: (message: string, data?: Record<string, unknown>) =>
		console.log(`[DirectChat AI] ${message}`, data || ""),
	error: (message: string, error?: unknown) =>
		console.error(`[DirectChat AI] ${message}`, error),
	warn: (message: string, data?: Record<string, unknown>) =>
		console.warn(`[DirectChat AI] ${message}`, data || ""),
};

function isExecutableToolDefinition(toolDef: unknown): toolDef is {
	description?: string;
	inputSchema: Parameters<typeof tool>[0]["inputSchema"];
	execute: (
		args: Record<string, unknown>,
		options?: { abortSignal?: AbortSignal },
	) => Promise<unknown>;
} {
	return !!(
		toolDef &&
		typeof toolDef === "object" &&
		"inputSchema" in toolDef &&
		"execute" in toolDef &&
		typeof (toolDef as { execute?: unknown }).execute === "function"
	);
}

function buildAuthorityRequiredResult(params: {
	providerKey: string;
	accessLevel: "READ" | "WRITE";
	serverName?: string;
	action?: "request_authority" | "approve_pending" | "upgrade_access_level";
	pendingSessionId?: string;
	reason?: string;
}) {
	const {
		providerKey,
		accessLevel,
		serverName,
		action,
		pendingSessionId,
		reason,
	} = params;
	return {
		error:
			`Runtime authority required for ${serverName || providerKey}. ` +
			(reason || "Approve the pending authority request and retry."),
		authorityRequired: true,
		providerKey,
		requiredAccessLevel: accessLevel,
		action,
		pendingSessionId,
		hint:
			action === "approve_pending"
				? `Approve pending runtime authority${pendingSessionId ? ` (session ${pendingSessionId})` : ""} in the Fabric UI, then retry.`
				: `Approve runtime authority for ${providerKey} (${accessLevel}) in the Fabric UI, then retry.`,
	};
}

// =============================================================================
// MCP Tool Loading Intelligence
// =============================================================================

/**
 * Keywords that suggest the user wants to use external tools/services
 */
const TOOL_INTENT_KEYWORDS = [
	// Action verbs suggesting tool use
	"search",
	"find",
	"get",
	"fetch",
	"list",
	"show",
	"create",
	"add",
	"update",
	"delete",
	"remove",
	"send",
	"post",
	"scrape",
	"crawl",
	"query",
	// Visual / diagram creation
	"draw",
	"diagram",
	"visualize",
	"visualise",
	"sketch",
	"canvas",
	"chart",
	"graph",
	"render",
	"design",
	"wireframe",
	"flowchart",
	"architecture",
	// Service-specific keywords
	"web",
	"website",
	"url",
	"page",
	"firecrawl",
	"fizzy",
	"kanban",
	"board",
	"card",
	"task",
	"project",
	"slack",
	"email",
	"calendar",
	"document",
	"file",
	"database",
	"api",
	"data",
	// Explicit tool requests
	"tool",
	"tools",
	"use",
	"using",
	"via",
	"through",
	"with",
];

/**
 * Keywords that suggest a conversational/knowledge query (no tools needed)
 */
const CONVERSATIONAL_KEYWORDS = [
	"what is",
	"what are",
	"how do",
	"how does",
	"why",
	"explain",
	"tell me about",
	"describe",
	"define",
	"meaning",
	"difference between",
	"compare",
	"help me understand",
	"can you explain",
	"i don't understand",
];

/**
 * Analyze if the user's message likely needs MCP tools
 * Returns a score from 0-100 indicating tool need likelihood
 */
function analyzeToolNeed(
	message: string,
	mcpToolInfo: McpToolInfo[],
): {
	needsTools: boolean;
	confidence: number;
	matchedServers: McpToolInfo[];
	reason: string;
} {
	const messageLower = message.toLowerCase();
	const words = messageLower.split(/\s+/);

	// Check for conversational patterns first (strong negative signal)
	for (const pattern of CONVERSATIONAL_KEYWORDS) {
		if (messageLower.includes(pattern)) {
			return {
				needsTools: false,
				confidence: 80,
				matchedServers: [],
				reason: `Conversational query detected: "${pattern}"`,
			};
		}
	}

	// Check for tool intent keywords
	let toolScore = 0;
	const matchedKeywords: string[] = [];

	for (const keyword of TOOL_INTENT_KEYWORDS) {
		if (messageLower.includes(keyword)) {
			toolScore += 15;
			matchedKeywords.push(keyword);
		}
	}

	// Check for server name matches
	const matchedServers: McpToolInfo[] = [];

	for (const server of mcpToolInfo) {
		const serverNameLower = server.serverName.toLowerCase();
		const configNameLower = server.configName.toLowerCase();

		// Check if server name appears in message
		if (
			messageLower.includes(serverNameLower) ||
			messageLower.includes(configNameLower)
		) {
			matchedServers.push(server);
			toolScore += 40; // Strong signal
			continue;
		}

		// Check for keyword overlap with server name parts
		const serverParts = serverNameLower
			.split(/[\s_-]+/)
			.filter((p) => p.length > 2);
		for (const part of serverParts) {
			if (words.includes(part)) {
				matchedServers.push(server);
				toolScore += 25;
				break;
			}
		}
	}

	// Cap the score at 100
	const confidence = Math.min(toolScore, 100);
	const needsTools = confidence >= 30; // Threshold for tool loading

	let reason: string;
	if (matchedServers.length > 0) {
		reason = `Matched servers: ${matchedServers.map((s) => s.serverName).join(", ")}`;
	} else if (matchedKeywords.length > 0) {
		reason = `Tool keywords detected: ${matchedKeywords.slice(0, 3).join(", ")}`;
	} else {
		reason = "No tool intent detected";
	}

	return { needsTools, confidence, matchedServers, reason };
}

/**
 * Load MCP tools from specific servers only
 */
async function loadMcpToolsFromServers(
	servers: McpToolInfo[],
	userId: string,
	organizationId: string | undefined,
	cancellation: AbortSignal | undefined,
	cleanups: Array<() => Promise<void>>,
): Promise<{
	tools: Record<string, unknown>;
	toolToServerMap: Record<
		string,
		{
			configId: string;
			serverName: string;
			resourceUri?: string;
			originalName: string;
		}
	>;
	failures: string[];
}> {
	const tools: Record<string, unknown> = {};
	const toolToServerMap: Record<
		string,
		{
			configId: string;
			serverName: string;
			resourceUri?: string;
			originalName: string;
		}
	> = {};
	// Shared across every server: the names key `tools` and `toolToServerMap`,
	// so a name repaired into one another server already holds must not silently
	// replace it (see `buildMcpToolName`).
	const takenNames = new Set<string>();

	const failures: string[] = [];
	// Fetch a bounded batch concurrently. Register in selection order so
	// colliding names never depend on which connection responded first.
	const batchSize = 4;
	for (let start = 0; start < servers.length; start += batchSize) {
		throwIfTurnCancelled(cancellation);
		const batch = servers.slice(start, start + batchSize);
		const results = await Promise.all(
			batch.map(async (server) => {
				try {
					const result = await getMcpClientResult(
						server.configId,
						userId,
						organizationId,
					);
					if (!result.ok) {
						return { code: result.error.code };
					}
					cleanups.push(() => closeMcpClientSafe(result.client));
					if (cancellation?.aborted) {
						return { code: "CANCELLED" };
					}
					return { tools: await result.client.tools() };
				} catch {
					return { code: "UNKNOWN" };
				}
			}),
		);
		throwIfTurnCancelled(cancellation);
		for (const [index, result] of results.entries()) {
			const server = batch[index];
			const serverTools = result.tools;
			if (!serverTools) {
				const label = JSON.stringify(server.serverName.slice(0, 80));
				logger.warn("MCP connection setup failed", {
					code: result.code,
				});
				switch (result.code) {
					case "CONFIG_DISABLED":
						failures.push(
							`${label} is disabled. Enable it under Connections.`,
						);
						break;
					case "API_KEY_MISSING":
					case "AUTH_ERROR":
						failures.push(
							`${label} needs credentials under Connections.`,
						);
						break;
					case "OAUTH_ERROR":
					case "OAUTH_REFRESH_FAILED":
					case "OAUTH_AUTH_REQUIRED":
					case "AUTH_FAILED":
						failures.push(
							`${label} needs a new sign-in under Connections.`,
						);
						break;
					case "MCP_PERMISSION_DENIED":
					case "ORGANIZATION_MEMBERSHIP_REQUIRED":
						failures.push(
							"A requested connection is unavailable with your current permissions.",
						);
						break;
					case "RATE_LIMIT":
						failures.push(`${label} is rate limited. Try later.`);
						break;
					default:
						failures.push(
							`${label} could not be reached. Check Connections.`,
						);
				}
				continue;
			}
			for (const [toolName, toolDef] of Object.entries(serverTools)) {
				const prefixedName = buildMcpToolName(
					server.serverName,
					toolName,
					takenNames,
				);
				tools[prefixedName] = toolDef;
				// Capture MCP App resourceUri from tool _meta if present
				const resourceUri = (
					toolDef as { _meta?: { ui?: { resourceUri?: string } } }
				)._meta?.ui?.resourceUri;
				toolToServerMap[prefixedName] = {
					configId: server.configId,
					serverName: server.serverName,
					resourceUri,
					originalName: toolName,
				};
			}
		}
	}
	return { tools, toolToServerMap, failures };
}

/**
 * Map reasoning mode to task type for dynamic model selection
 */
function mapReasoningModeToTaskType(
	reasoningMode: "lite" | "balanced" | "pro",
	hasTools: boolean,
): "SIMPLE" | "COMPLEX" | "REASONING" | "TOOL_CALLING" {
	if (hasTools) {
		return "TOOL_CALLING";
	}
	switch (reasoningMode) {
		case "lite":
			return "SIMPLE";
		case "balanced":
			return "COMPLEX";
		case "pro":
			return "REASONING";
		default:
			return "COMPLEX";
	}
}

/**
 * Map reasoning mode to complexity for dynamic model selection
 */
function mapReasoningModeToComplexity(
	reasoningMode: "lite" | "balanced" | "pro",
): DynamicTaskComplexity {
	switch (reasoningMode) {
		case "lite":
			return "simple";
		case "balanced":
			return "medium";
		case "pro":
			return "complex";
		default:
			return "medium";
	}
}

/**
 * Create workflow tools for AI interaction
 */
function createWorkflowTools(
	userId: string,
	organizationId?: string,
): Record<string, unknown> {
	const listWorkflowsSchema = z.object({
		query: z
			.string()
			.optional()
			.describe("Optional search query to filter workflows by name."),
	});

	const getWorkflowDetailsSchema = z.object({
		workflowId: z
			.string()
			.describe("The ID of the workflow to get details for"),
	});

	const executeWorkflowSchema = z.object({
		workflowId: z.string().describe("The ID of the workflow to execute"),
	});

	return {
		list_workflows: tool({
			description:
				"List the user's own workflows in the current workspace, most recently updated first, at most 100. The optional query matches workflow names and descriptions (case-insensitive). Returns each workflow's id, name, description, status and triggerType; use the id with get_workflow_details or execute_workflow.",
			inputSchema: listWorkflowsSchema as any,
			execute: async (params: { query?: string }) => {
				try {
					const result = await listWorkflows({
						userId,
						organizationId,
						search: params.query,
						limit: 100,
						offset: 0,
					});

					if (result.workflows.length === 0) {
						return {
							message: "No workflows found.",
							workflows: [],
						};
					}

					return {
						count: result.workflows.length,
						workflows: result.workflows.map((w) => ({
							id: w.id,
							name: w.name,
							description: w.description,
							status: w.status,
							triggerType: w.triggerType,
						})),
					};
				} catch (error) {
					return {
						error: `Failed to list workflows: ${error instanceof Error ? error.message : "Unknown error"}`,
					};
				}
			},
		}),
		get_workflow_details: tool({
			description:
				"Get one of the user's workflows by id (from list_workflows): name, description, status, triggerType, its nodes, edges and variables, and when it was created and last updated. Returns an error when no workflow with that id belongs to the user in this workspace.",
			inputSchema: getWorkflowDetailsSchema as any,
			execute: async (params: { workflowId: string }) => {
				try {
					const workflow = await getWorkflowById(
						params.workflowId,
						userId,
						organizationId,
					);

					if (!workflow) {
						return {
							error: `Workflow with ID ${params.workflowId} not found.`,
						};
					}

					return {
						id: workflow.id,
						name: workflow.name,
						description: workflow.description,
						status: workflow.status,
						triggerType: workflow.triggerType,
						nodes: workflow.nodes,
						edges: workflow.edges,
						variables: workflow.variables,
						createdAt: workflow.createdAt,
						updatedAt: workflow.updatedAt,
					};
				} catch (error) {
					return {
						error: `Failed to get workflow: ${error instanceof Error ? error.message : "Unknown error"}`,
					};
				}
			},
		}),
		execute_workflow: tool({
			description:
				"Start one of the user's published workflows by id, whatever its trigger. Until the user has approved this start, the call returns requiresConfirmation: true and starts nothing; with the user's approval it starts the workflow and returns the start result. Returns an error when the workflow does not exist or is not published.",
			inputSchema: executeWorkflowSchema as any,
			execute: async (params: { workflowId: string }) => {
				try {
					const confirmed = await executeApprovedWorkflow({
						args: params,
						userId,
						organizationId,
					});
					if (confirmed) {
						return confirmed;
					}
					const workflow = await getWorkflowById(
						params.workflowId,
						userId,
						organizationId,
					);

					if (!workflow) {
						return {
							error: `Workflow with ID ${params.workflowId} not found.`,
						};
					}

					if (!isWorkflowLive(workflow.status)) {
						return {
							error: `Workflow "${workflow.name}" is ${workflow.status}; only a published workflow can be run.`,
							status: workflow.status,
						};
					}

					return {
						requiresConfirmation: true,
						workflowId: workflow.id,
						workflowName: workflow.name,
						description: workflow.description,
						message: `Ready to execute workflow "${workflow.name}". Please confirm to proceed.`,
					};
				} catch (error) {
					return {
						error: `Failed to execute workflow: ${error instanceof Error ? error.message : "Unknown error"}`,
					};
				}
			},
		}),
	};
}

/** The catalog's context window for a model id, or undefined if it is unknown. */
function catalogContextWindow(modelId: string): number | undefined {
	const capabilities = getModelCapabilities(modelId);
	return capabilities === DEFAULT_MODEL_CAPABILITIES
		? undefined
		: capabilities.contextWindow;
}

/**
 * Execute the AI interaction with tools
 */
function limitSignalFor(
	error: unknown,
): Pick<DirectChatWorkflowOutput, "limitSignal"> {
	const limitSignal = error ? classifyLimitError(error) : null;
	return limitSignal ? { limitSignal } : {};
}

export async function executeDirectChatActivity(
	input: DirectChatWorkflowInput,
	mcpToolInfo: McpToolInfo[],
	memoryContext: string,
	toolSuggestionContext: string,
): Promise<DirectChatWorkflowOutput> {
	// A raw tool payload is not a server-issued single-use approval checkpoint.
	// Refuse before connections, the model or tools so retries cannot dispatch it.
	const approvalRefusal = directApprovalRefusal(input.approvedToolCall);
	if (approvalRefusal) {
		return {
			success: false,
			responseText: approvalRefusal.message,
			error: approvalRefusal.message,
			durationMs: 0,
		};
	}

	const startTime = Date.now();
	// Fires when the workflow cancels this attempt (Stop, or the client went
	// away). Temporal delivers it on a heartbeat, which the ticker below and
	// the stream loop send. Undefined outside an activity context.
	const cancellation = activityCancellationSignal();
	// Started before anything else and stopped in `finally`, so MCP loading,
	// retrieval, a slow tool and a silent reasoning step are all covered —
	// and a setup-phase throw never leaks the interval into the worker.
	const backgroundHeartbeat = startBackgroundHeartbeat({
		// Same caption the workflow's progress query reports for this step,
		// so the two sources do not alternate on screen.
		phase: "executing_ai",
		message: "Executing AI interaction...",
		progress: 60,
		toolCalls: [],
		timestamp: Date.now(),
	});
	try {
		const run = () =>
			runWithAiCallPurpose(undefined, () =>
				runDirectChatTurn({
					input,
					mcpToolInfo,
					memoryContext,
					toolSuggestionContext,
					backgroundHeartbeat,
					cancellation,
				}),
			);
		// Under the turn's dispatch guard, a cancel also refuses the model
		// requests, MCP sends and writes made anywhere inside the turn (see
		// `turn-cancellation.ts`). A guard the caller already installed is
		// kept, not replaced.
		return await (cancellation && !getDispatchGuard()
			? runWithDispatchGuard(
					turnCancellationGuard(
						`direct-chat:${input.executionId}`,
						cancellation,
					),
					run,
				)
			: run());
	} catch (error) {
		// Whatever broke after a cancel broke because of it: report the
		// cancellation, so Temporal neither retries the turn nor records it as
		// failed.
		if (cancellation?.aborted) {
			throw cancellationError(cancellation);
		}
		// Covers setup/model resolution and errors rethrown by the stream
		// handler. Return the same refusal data as a mid-stream limit so the
		// workflow can skip its tools-off rerun and the route keeps the URL.
		const limitError = findAiUsageLimitError(error);
		if (limitError) {
			return {
				success: false,
				error: limitError.message,
				durationMs: Date.now() - startTime,
				usageLimit: toUsageLimitRefusal(limitError),
			};
		}
		throw error;
	} finally {
		backgroundHeartbeat.stop();
	}
}

interface DirectChatTurnParams {
	input: DirectChatWorkflowInput;
	mcpToolInfo: McpToolInfo[];
	memoryContext: string;
	toolSuggestionContext: string;
	backgroundHeartbeat: BackgroundHeartbeat;
	cancellation: AbortSignal | undefined;
}

async function runDirectChatTurn(
	params: DirectChatTurnParams,
): Promise<DirectChatWorkflowOutput> {
	// Everything the turn opens that has to be closed on every way out: each
	// MCP client, then the Fabric gateway connection. Closed here, around the
	// whole turn, so a setup step that throws — model resolution refusing a
	// usage limit or finding no provider, say — closes them too (Fizzy #3192).
	const cleanups: Array<() => Promise<void>> = [];
	try {
		return await runDirectChatTurnBody(params, cleanups);
	} finally {
		for (const cleanup of cleanups) {
			await cleanup();
		}
	}
}

async function runDirectChatTurnBody(
	{
		input,
		mcpToolInfo,
		memoryContext,
		toolSuggestionContext,
		backgroundHeartbeat,
		cancellation,
	}: DirectChatTurnParams,
	cleanups: Array<() => Promise<void>>,
): Promise<DirectChatWorkflowOutput> {
	const startTime = Date.now();
	let streamErrorMessage: string | undefined;
	// The raw error part, kept for limit classification: its status code and
	// headers are what tell a 429 from a context overflow.
	let streamErrorRaw: unknown;
	let toolLimitError: ReturnType<typeof findAiUsageLimitError>;
	let streamFinishReason: string | undefined;
	let aggregateUsageRecorded = false;
	let recordAggregateUsage:
		| ((record: AggregateUsageRecord) => void)
		| undefined;
	const aggregateUsage = createDirectChatAggregateUsageTracker();
	const {
		executionId,
		message,
		history: requestHistory,
		instanceId,
		userId,
		organizationId,
		reasoningMode,
		ragContext,
		enabledFabricToolIds,
		enabledMcpConfigIds,
		workspaceIds,
		projectId,
		conversationId,
	} = input;
	if (instanceId) {
		const scoped = organizationId
			? await getAgentTemplateInstanceForExecution({
					instanceId,
					userId,
					organizationId,
				})
			: null;
		if (
			!scoped ||
			!getAgentImplementationAvailability(
				scoped.instance.customInstructions,
			).available ||
			(scoped.projectId && scoped.projectId !== projectId)
		) {
			const message =
				"Agent implementation is unavailable or access was revoked";
			return {
				success: false,
				responseText: message,
				error: message,
				durationMs: 0,
			};
		}
	}
	const resolveModel = async (toolsEnabled: boolean) => {
		// Dynamic model selection with centralized AI model access
		const taskType = mapReasoningModeToTaskType(
			reasoningMode as "lite" | "balanced" | "pro",
			toolsEnabled,
		);
		const complexity = mapReasoningModeToComplexity(
			reasoningMode as "lite" | "balanced" | "pro",
		);

		// Use centralized single entry point for AI model access.
		// `executeDirectChatActivity` is what `directChatWorkflow` runs, so THIS is
		// the model the user's chat answer is generated with — traced from
		// /api/agents/fabric-ai/stream rather than assumed (Fizzy #2230).
		const modelResolveStartedAt = Date.now();
		const { model, metadata, trackUsage, recordAggregateUsage } =
			await getAIModelWithMetadata(
				{
					taskType: taskType as any,
					complexity,
					requiresToolCalling: toolsEnabled,
					modelOverride: input.modelOverride,
					usageLogging: "aggregate",
				},
				{
					userId,
					organizationId,
					projectId,
					featureKey: input.featureKey ?? "chat-agent",
					callPurpose: AI_CALL_PURPOSES.directMain,
					conversationId: input.usageConversationId ?? conversationId,
					...(input.usageFrameId
						? { frameId: input.usageFrameId }
						: {}),
					// Unset, not false: inside a run a person started, the run's own
					// marker decides (Fizzy #2939).
					planEligible:
						input.planEligible === true ? true : undefined,
				},
			);

		recordTurnValue(
			"direct.modelResolveMs",
			Date.now() - modelResolveStartedAt,
		);

		logger.info("Dynamic model selected for direct chat", {
			modelName: metadata.modelString,
			selectionSource: metadata.selectionSource,
			provider: metadata.provider,
			taskType,
			reasoningMode,
			hasTools: toolsEnabled,
		});

		// Track usage (fire-and-forget)
		trackUsage();

		return { model, metadata, recordAggregateUsage };
	};
	// Guides and tutoring have their own tool-free model loop. Keep approvals
	// on the ordinary execution path, even if their text looks like a guide.
	const stellaSession = input.approvedToolCall
		? null
		: readStellaSession(
				[...(requestHistory ?? []), { role: "user", content: message }],
				!instanceId &&
					!projectId &&
					!input.systemPrompt &&
					!input.attachedDocumentIds?.length &&
					!workspaceIds?.length &&
					!enabledMcpConfigIds?.length &&
					!input.forceDisableTools &&
					!isVoiceTurn(input.featureKey)
					? input.modelOverride
					: undefined,
			);
	if (stellaSession) {
		const { model, metadata, recordAggregateUsage } =
			await resolveModel(false);
		const reply = await runStellaSession(
			stellaSession,
			model,
			input.systemPrompt ?? "",
			agentToolAbortSignal(cancellation),
		);
		const durationMs = Date.now() - startTime;
		recordAggregateUsage({
			usage: reply.usage,
			latencyMs: durationMs,
			success: true,
		});

		return {
			success: true,
			responseText: reply.content,
			durationMs,
			usage: reply.usage,
			model: chatAnswerModelInfo(metadata.answerSnapshot ?? metadata),
		};
	}

	// A grant approved in this chat binds to the conversation, not the turn,
	// so "approve, then ask again" does not prompt a second time.
	const authorityRunId = conversationId ?? executionId;

	logger.info("Executing direct chat", {
		userId,
		reasoningMode,
		mcpServerCount: mcpToolInfo.length,
	});

	// Company context (Fizzy #2719): asked once for this turn, while the
	// tools below load, and only when the Advisor opted the turn in and tools
	// can run. It never throws. The search tool asks again on every call.
	const companyContextAccessPromise =
		input.companyContextAdvisor === true && !input.forceDisableTools
			? resolveCompanyContextChatAccess({
					userId,
					requestOrganizationId: organizationId,
					projectId,
				})
			: Promise.resolve(null);

	// ==========================================================================
	// SMART MCP TOOL LOADING: Only connect to servers that are likely needed
	// ==========================================================================
	const toolPolicy = createTurnToolPolicy(
		inActivityContext() && activityInfo().attempt > 1,
		(name) => logger.warn("MCP dispatch failed", { toolName: name }),
	);
	let connectionFailures: string[] = [];
	let mcpTools: Record<string, unknown> = {};
	let toolToServerMap: Record<
		string,
		{
			configId: string;
			serverName: string;
			resourceUri?: string;
			originalName: string;
		}
	> = {};

	// Analyze if the user's message needs MCP tools
	const toolAnalysis = analyzeToolNeed(message, mcpToolInfo);

	logger.info("Tool need analysis", {
		needsTools: toolAnalysis.needsTools,
		confidence: toolAnalysis.confidence,
		matchedServers: toolAnalysis.matchedServers.map((s) => s.serverName),
		reason: toolAnalysis.reason,
	});

	// `analyzeToolNeed` is a keyword heuristic, and it decides on the wording of
	// the message alone — "explain…", "what is…" and friends return
	// `needsTools: false` outright, and a single tool-intent keyword scores
	// below its threshold. When the user has explicitly attached servers for
	// this conversation, that guess must not overrule them: the request said
	// which servers to use, the deck showed them as active, and the model was
	// then told "No tools connected. Suggest the user connect tools in
	// Settings." — which is exactly what it went on to tell the user.
	const shouldForceLoadAttachedMcpTools =
		Boolean(instanceId) ||
		(Array.isArray(enabledMcpConfigIds) && enabledMcpConfigIds.length > 0);

	if (
		!input.forceDisableTools &&
		mcpToolInfo.length > 0 &&
		(shouldForceLoadAttachedMcpTools || toolAnalysis.needsTools)
	) {
		// Determine which servers to load
		const serversToLoad =
			!shouldForceLoadAttachedMcpTools &&
			toolAnalysis.matchedServers.length > 0
				? toolAnalysis.matchedServers
				: mcpToolInfo; // Fallback to all if keywords matched but no specific server

		logger.info("Loading MCP tools from selected servers", {
			serverCount: serversToLoad.length,
			servers: serversToLoad.map((s) => s.serverName),
			totalAvailable: mcpToolInfo.length,
		});

		const mcpResult = await timeTurnStep("direct.mcpLoadMs", () =>
			loadMcpToolsFromServers(
				serversToLoad,
				userId,
				organizationId,
				cancellation,
				cleanups,
			),
		);
		connectionFailures = mcpResult.failures;
		mcpTools = mcpResult.tools;
		toolToServerMap = mcpResult.toolToServerMap;

		logger.info("MCP tools loaded (smart selection)", {
			toolCount: Object.keys(mcpTools).length,
			serverCount: serversToLoad.length,
		});

		// Wrap external tools so read-only calls stay autonomous, while the first
		// sensitive write creates a pending authority request for this execution.
		mcpTools = Object.fromEntries(
			Object.entries(mcpTools).map(([toolName, toolDef]) => {
				const serverInfo = toolToServerMap[toolName];
				if (!serverInfo || !isExecutableToolDefinition(toolDef)) {
					return [toolName, toolDef];
				}

				const providerKey = resolveProviderKey(
					serverInfo.serverName || serverInfo.configId,
				);
				const accessLevel = classifyToolAccessLevel(
					serverInfo.originalName,
				);

				return [
					toolName,
					tool({
						description: toolDef.description || toolName,
						inputSchema: toolDef.inputSchema,
						execute: toolPolicy.protectMcp(
							toolName,
							accessLevel,
							async (args, options, abort) => {
								// The ceiling covers the WHOLE call, not just
								// `toolDef.execute`: the read-only guard and the
								// authority check below both await the database,
								// and a hang in either leaves the tool card on
								// `Running` with nothing rendered — the same dead
								// turn, from a different await. A tool result (not
								// a throw) keeps the turn alive so the assistant
								// can say what happened.
								const call = (async () => {
									// Read-only mode: block external
									// write tools before the authority flow — the
									// structured error is relayed by the assistant in
									// its reply (no toast; this is the chat surface).
									const readOnlyBlock =
										await guardToolWriteForReadOnly(
											projectId,
											serverInfo.originalName,
										);
									throwIfTurnCancelled(
										options.abortSignal,
										cancellation,
									);
									if (readOnlyBlock) {
										logger.info(
											"Direct chat: write tool blocked — project in Read-only mode",
											{ toolName, projectId },
										);
										return readOnlyBlock;
									}
									const authority = hasExactAgentToolApproval(
										{
											userId,
											organizationId,
											configId: serverInfo.configId,
											originalName:
												serverInfo.originalName,
											args,
										},
									)
										? { authorized: true }
										: await ensureSensitiveOperationAuthority(
												{
													userId,
													organizationId,
													providerKey,
													accessLevel,
													providerType: "MCP",
													providerRefId:
														serverInfo.configId,
													providerDisplayName:
														serverInfo.serverName,
													runType: "AGENT_INSTANCE",
													runId: authorityRunId,
													toolName:
														serverInfo.originalName,
												},
											);

									if (!authority.authorized) {
										logger.info(
											"Direct chat: sensitive tool blocked pending authority",
											{
												toolName,
												providerKey,
												action: authority.action,
												pendingSessionId:
													authority.pendingSessionId,
											},
										);
										return buildAuthorityRequiredResult({
											providerKey,
											accessLevel,
											serverName: serverInfo.serverName,
											action: authority.action,
											pendingSessionId:
												authority.pendingSessionId,
											reason: authority.reason,
										});
									}

									// Immediately before the dispatch: the turn may
									// have been cancelled while the guards above
									// were awaited. The SDK's options carry the
									// call's abort signal on to the MCP request.
									throwIfTurnCancelled(
										options?.abortSignal,
										cancellation,
									);
									throwIfDispatchDeadlinePassed();
									return toolDef.execute(args, options);
								})();

								return runWithTimeout<unknown>(
									call,
									DEFAULT_MCP_TOOL_TIMEOUT_MS,
									() => {
										abort();
										logger.warn(
											"Direct chat: MCP tool timed out",
											{
												toolName,
												serverName:
													serverInfo.serverName,
												timeoutMs:
													DEFAULT_MCP_TOOL_TIMEOUT_MS,
											},
										);
										return {
											error: `MCP tool "${serverInfo.originalName}" did not respond within ${
												DEFAULT_MCP_TOOL_TIMEOUT_MS /
												1000
											}s. ${accessLevel === "WRITE" ? "The change may have gone through. Check the destination before trying again." : "Report the missing data and continue with available sources."}`,
										};
									},
								);
							},
						),
					}),
				];
			}),
		);
	} else {
		logger.info("Skipping MCP tool loading (not needed for this query)", {
			reason: toolAnalysis.reason,
			availableServers: mcpToolInfo.length,
		});
	}

	// Workflows and frames come from Fabric MCP for the interactive chat, on
	// every turn: the same tools an external coding agent calls, held to the same
	// rules. A turn that loads them carries no in-process copy of the workflow
	// tools, and when the load fails the turn goes on without them. Every other
	// caller keeps the tools it always had.
	const fabricPlatform = await timeTurnStep("direct.fabricToolsMs", () =>
		loadFabricToolsForTurn(input),
	);
	if (fabricPlatform) {
		cleanups.push(() => fabricPlatform.close());
	}
	const workflowTools = input.fabricPlatformTools
		? {}
		: createWorkflowTools(userId, organizationId);
	// The Advisor's view of itself and the workspace: recent sessions,
	// agents, connections. Backs the "Improve Fabric" starter. They list what
	// belongs to the user alone, so a meeting, where anyone who speaks asks
	// with the inviter's access, does not get them.
	const advisorTools = isVoiceTurn(input.featureKey)
		? {}
		: createAdvisorTools(userId, organizationId);

	// Create built-in tools (web search, etc.)
	const contextMode = directContextMode(input);
	const openingContext =
		contextMode === "read"
			? contextRequest(message, requestHistory)
			: undefined;
	const inProcessBuiltInTools = await timeTurnStep(
		"direct.builtInToolsMs",
		() =>
			createBuiltInTools({
				usageConversationId:
					input.usageConversationId ?? conversationId,
				userId,
				organizationId,
				enabledFabricToolIds,
				projectOpeningQuery: projectId
					? openingContext?.query
					: undefined,
				additionalFabricToolIds:
					openingContext &&
					projectId &&
					enabledFabricToolIds?.includes("search_fabric_context")
						? [
								...(input.additionalFabricToolIds ?? []),
								"project_rag_query",
							]
						: input.additionalFabricToolIds,
				workspaceIds,
				projectId,
				// The interactive chat: the project is the one the user attached.
				includeProjectFeatureReads: true,
				preferredRepositoryUrl: input.preferredRepositoryUrl,
			}),
	);
	// A tool Fabric MCP offers replaces the in-process one of the same name.
	const builtInTools = {
		...inProcessBuiltInTools,
		...fabricPlatform?.tools,
	};
	const hasBuiltInWebSearch =
		"webSearch" in builtInTools || "fabric_web_search" in builtInTools;
	// An explicit Fabric tool list registers web search as `fabric_web_search`;
	// the prompt has to name the tool the model was actually given.
	const webSearchToolName =
		"webSearch" in builtInTools ? "webSearch" : "fabric_web_search";

	// What the model is told about Fabric itself (FABRIC_SELF_KNOWLEDGE):
	// asked here, once the docs tool is known, and read when the prompt is
	// assembled. Null when the feature is off; it never throws.
	const plainConversation =
		!workspaceIds?.length &&
		!input.workspaceDocumentIds?.length &&
		!input.inlineAttachmentContexts?.length &&
		!ragContext?.trim() &&
		!input.projectContext?.trim() &&
		!input.workspaceId &&
		!input.usageFrameId &&
		!projectId &&
		!instanceId &&
		!input.systemPrompt &&
		!input.attachedDocumentIds?.length &&
		!input.approvedToolCall &&
		!isVoiceTurn(input.featureKey);
	const fabricSelfKnowledgeHintPromise = resolveFabricSelfKnowledgeHint({
		omitStockHint:
			// Prioritize retrieved evidence over the generic product overview.
			// Explicit product questions and custom prompt bindings retain it.
			(Boolean(ragContext?.trim()) && !/\bfabric\b/i.test(message)) ||
			(plainConversation &&
				((!requestHistory?.length && isGeneralOpening(message)) ||
					continuesGeneralExplanation(message, requestHistory))),
		userId,
		organizationId: organizationId ?? undefined,
		projectId: projectId ?? undefined,
		docsToolAvailable:
			!input.forceDisableTools && "fabric_search_docs" in builtInTools,
	});
	const approvedAction = await runApprovedAction(input, fabricPlatform);

	if (hasBuiltInWebSearch) {
		logger.info("Built-in web search tool enabled", { userId });
	}

	// Load in-scope skills (Anthropic Agent Skills) + their tools.
	// The skill system prompt block is injected below into fullSystemContext;
	// the three tools (list_skills, load_skill, read_skill_file) are merged
	// into allTools so the model can progressively disclose skill content.
	let availableSkills: SkillSummary[] = [];
	let skillTools: Record<string, unknown> = {};
	try {
		availableSkills = await timeTurnStep("direct.skillsMs", () =>
			listAvailableSkills({ userId, organizationId }),
		);
		if (availableSkills.length > 0) {
			skillTools = createSkillTools({ userId, organizationId });
			logger.info(`Skills in scope: ${availableSkills.length}`, {
				slugs: availableSkills.map((s) => s.slug).slice(0, 10),
			});
		}
	} catch (error) {
		logger.warn("Skill registry load failed", { error });
	}

	// Databricks knowledge tools come from TWO sources: the bound agent
	// instance's per-agent bindings (when an instanceId is present) AND the
	// project-level binding (when the chat operates in a project — with or
	// without a bound agent). Merged per integration so duplicate tool names
	// can't overwrite each other.
	let databricksKnowledgeTools: Record<string, unknown> = {};
	if (instanceId || projectId) {
		const [agentBindings, projectBinding] = await Promise.all([
			instanceId
				? loadAgentDatabricksBindings({
						instanceId,
						userId,
						organizationId,
					})
				: Promise.resolve([]),
			projectId
				? loadProjectDatabricksKnowledgeBinding({
						projectId,
						userId,
						organizationId,
					})
				: Promise.resolve(null),
		]);
		const bindings = mergeDatabricksBindings([
			...agentBindings,
			...(projectBinding ? [projectBinding] : []),
		]);
		databricksKnowledgeTools = Object.fromEntries(
			bindings.map((binding, index) => {
				const definition =
					buildDatabricksKnowledgeToolDefinition(binding);
				const toolName = databricksKnowledgeToolName(index);
				return [
					toolName,
					tool({
						description: definition.description,
						inputSchema: jsonSchemaToZod(definition.inputSchema),
						execute: async (args: Record<string, unknown>) =>
							executeDatabricksKnowledgeSearchSafe(
								binding,
								args,
								{ userId, organizationId },
							),
					} as unknown as Parameters<typeof tool>[0]),
				];
			}),
		);

		if (bindings.length > 0) {
			logger.info("Injected Databricks knowledge tools", {
				instanceId,
				projectId,
				hasProjectBinding: !!projectBinding,
				toolNames: Object.keys(databricksKnowledgeTools),
			});
		}
	}

	// Defensive (#1644): drop provider-incompatible MCP tool schemas and cap the
	// combined MCP payload so a large/invalid tool set can't fail the model call.
	// Built-in / workflow / skill tools are merged separately below and are not
	// subject to this cap.
	// The count cap is about the model's ability to choose well from a long
	// list, not payload size; with the round-robin split below it works out at
	// a dozen tools per server for a four-server selection.
	const MAX_MCP_TOOLS = 48;
	// 16_000 was the original conservative guess and it was far too tight: a
	// single server's schemas average ~800 bytes per tool, so four selected
	// servers lost two of them outright (Fizzy #2040). The orchestrator engine
	// runs the same provider with no byte cap at all and has been observed
	// carrying 142 MCP tools, so a ceiling four times higher is still well
	// inside what the provider takes, while keeping #1644's guard against a
	// runaway payload. Invalid schemas — #1644's other half — are dropped by
	// `validateMcpToolSet` regardless of this number.
	const MAX_MCP_SCHEMA_BYTES = 64_000;
	const mcpValidation = validateMcpToolSet(mcpTools);
	if (mcpValidation.dropped.length > 0) {
		logger.warn("Dropped invalid MCP tool schemas", {
			dropped: mcpValidation.dropped,
		});
	}
	const serverOf = (toolName: string) =>
		toolToServerMap[toolName]?.serverName ?? "Unknown server";
	const mcpCapped = capToolSet(mcpValidation.tools, {
		maxTools: MAX_MCP_TOOLS,
		maxTotalSchemaBytes: MAX_MCP_SCHEMA_BYTES,
		precomputedBytes: mcpValidation.sizes,
		// Share the budget between the servers the user selected. Spending it
		// in iteration order let the oldest config take all of it and left
		// later servers with nothing, while the deck still showed them as
		// active (Fizzy #2040).
		groupOf: serverOf,
	});
	// A server the user selected that reaches the model with none — or only
	// some — of its tools has to be named in the prompt below, or the model
	// reports the truncated list as its full capability and tells the user the
	// server isn't connected at all.
	const omittedServerSummary = summarizeOmittedTools(
		[...mcpValidation.dropped, ...mcpCapped.dropped],
		Object.keys(mcpCapped.tools),
		serverOf,
	);
	if (mcpCapped.dropped.length > 0) {
		logger.warn("Capped MCP tool payload over budget", {
			droppedCount: mcpCapped.dropped.length,
			dropped: mcpCapped.dropped,
			keptCount: Object.keys(mcpCapped.tools).length,
			budgetBytes: MAX_MCP_SCHEMA_BYTES,
			requestedBytes: Object.values(mcpValidation.sizes).reduce(
				(total, size) => total + size,
				0,
			),
			affectedServers: omittedServerSummary,
		});
	}
	mcpTools = mcpCapped.tools;

	// The organization's company context, for a member: outside the chat's
	// tool list like the Advisor tools, so an explicit (even empty) list
	// cannot drop it, and never in a tool picker. An organization with
	// nothing ready to search gets neither the tool nor the hint, and the
	// turn stays exactly what it was.
	const companyContextAccess = await companyContextAccessPromise;
	const companyContextTools =
		companyContextAccess && companyContextAccess.readySourceCount > 0
			? createCompanyContextTools({
					companyContextAdvisor: input.companyContextAdvisor,
					userId,
					organizationId,
					projectId,
				})
			: {};

	// Combine all tools
	const researchTools = isVoiceTurn(input.featureKey)
		? {}
		: discoveryTools(
				input,
				requestHistory?.length ? undefined : message,
				openingContext?.kind === "recap"
					? openingContext.query
					: undefined,
			);
	const allTools = {
		...builtInTools,
		...mcpTools,
		...workflowTools,
		...advisorTools,
		...(isVoiceTurn(input.featureKey)
			? {}
			: { ...threadTools(input), ...researchTools }),
		...companyContextTools,
		...skillTools,
		...databricksKnowledgeTools,
	};
	// Check the merged tool before cancellation/approval wrappers replace it.
	// A similarly named connector is never a preferred internal reader.
	const readers: Record<string, unknown> = {
		...builtInTools,
		...companyContextTools,
		...researchTools,
	};
	const turnPlan = planStellaTurn({
		contextMode:
			contextMode === "read" &&
			(workspaceIds?.length || input.workspaceDocumentIds?.length)
				? "guide"
				: contextMode,
		question: message,
		prior: requestHistory,
		readers,
		tools: input.forceDisableTools ? {} : allTools,
		hasHistory: Boolean(requestHistory?.some((row) => row.role === "user")),
		hasEvidence: Boolean(
			ragContext?.trim() ||
				input.inlineAttachmentContexts?.length ||
				input.attachedDocumentIds?.length,
		),
		visuals: input.fabricPlatformTools
			? "interactive"
			: !instanceId && !input.systemPrompt
				? "inline"
				: "off",
	});
	const { artifact: requestedFrameOutput, frameTool } = turnPlan;
	const forcedFrameToolName =
		frameTool &&
		Object.hasOwn(builtInTools, frameTool) &&
		(allTools as Record<string, unknown>)[frameTool] === readers[frameTool]
			? frameTool
			: undefined;
	const discovery =
		input.forceDisableTools ||
		isVoiceTurn(input.featureKey) ||
		input.approvedToolCall
			? undefined
			: planToolDiscovery(
					allTools,
					Object.keys(mcpTools),
					!instanceId &&
						!input.systemPrompt &&
						!requestedFrameOutput &&
						(Boolean(
							projectId ||
								input.projectContext ||
								ragContext ||
								requestHistory?.length,
						) ||
							isExplanatoryQuestion(message, false)),
					message,
					toolPolicy.writes,
					toolPolicy.unavailable,
				);
	// Before the runtime wraps them (Parlume), so its own checks run first and
	// the cancellation check sits closest to each tool's dispatch.
	guardToolsAgainstCancellation(allTools, cancellation);
	// Tell the model about unchanged results without changing tools or UI output.
	guardToolsAgainstRepeatedCalls(allTools, {
		onRepeat: (toolName, count) => {
			logger.warn("Direct chat tool returned a repeated result", {
				toolName,
				count,
			});
		},
	});
	const preparedResponse = await timeTurnStep("direct.prepareToolsMs", () =>
		prepareAgentTools(allTools, {
			...toolToServerMap,
			...fabricToolSources(fabricPlatform),
		}),
	);
	if (preparedResponse !== undefined) {
		return {
			success: true,
			responseText: preparedResponse,
			durationMs: Date.now() - startTime,
		};
	}
	const mcpToolNames = Object.keys(mcpTools);
	const hasTools = Object.keys(allTools).length > 0;
	const toolsEnabled = hasTools && !input.forceDisableTools;
	const hasMcpTools = mcpToolNames.length > 0;
	const mcpToolsEnabled = hasMcpTools && !input.forceDisableTools;
	const hasWorkflowTools =
		Object.keys(workflowTools).length > 0 ||
		"fabric_list_workflows" in allTools;
	const workflowListToolName =
		"fabric_list_workflows" in allTools
			? "fabric_list_workflows"
			: "list_workflows";

	const {
		model,
		metadata,
		recordAggregateUsage: recordResolvedAggregateUsage,
	} = await resolveModel(toolsEnabled);
	recordAggregateUsage = recordResolvedAggregateUsage;

	// Appended to the Advisor tools' line rather than given its own, so a
	// turn without it renders exactly the bytes it did before.
	const companyContextHint =
		toolsEnabled &&
		companyContextAccess &&
		Object.keys(companyContextTools).length > 0
			? `\n${companyContextHintLine(companyContextAccess.organizationName)}`
			: "";

	const capabilitiesInstructions = `CAPABILITIES:
${discovery ? "For listed tools without a definition, call load_chat_tools first, then call the loaded tool. Loading alone performs no action.\n" : ""}${toolsEnabled && "search_fabric_context" in allTools ? "For questions about our internal work, search_fabric_context before asking for an attachment. Use short terms and a separate verificationQuery for comparisons. If coverage is limited or unavailable, explain what you checked and ask for a specific project or file. Do not send private search terms or evidence to web search." : ""}
${toolsEnabled && "recall_thread_questions" in allTools ? "Use recall_thread_questions only if recent messages are insufficient. Recheck current sources before reporting facts." : ""}${!isVoiceTurn(input.featureKey) ? turnPlan.guidance : ""}
${describeToolAvailability({
	toolsEnabled,
	connectionFailures,
	forceDisableTools: input.forceDisableTools,
	toolFailureSummary: input.toolFailureSummary,
})}
${
	mcpToolsEnabled
		? `- Use connected tools for the user's request. Verify prerequisites before dependent actions. If a tool fails, continue independent work. Report what succeeded and what remains unverified. Never repeat an uncertain change through another tool or claim it succeeded. Respect approval requests.

AVAILABLE MCP TOOLS:
${mcpToolNames.map((name) => `  • ${name}`).join("\n")}

Drawing tools (Excalidraw and similar) are the exception: call one only when the user explicitly asks for a hand-drawn, whiteboard or Excalidraw diagram. A plain diagram request is answered inline — see DIAGRAMS below.`
		: ""
}
${
	// Deliberately outside the `mcpToolsEnabled` branch: when the budget drops
	// EVERY MCP tool that branch renders nothing, and the worst case — the one
	// where the user is most sure their servers are connected — would be the
	// one turn that says nothing about them.
	omittedServerSummary.length > 0
		? `- SOME CONNECTED TOOLS ARE NOT AVAILABLE THIS TURN. These servers are connected, but some or all of their tools could not be included:
${omittedServerSummary.map((entry) => `  • ${entry}`).join("\n")}
If the user asks for something one of them does, say those tools were left out of this turn because too many servers are enabled at once, and suggest they turn some off in the chat's tool selector. Never tell them the server is not connected — it is.`
		: ""
}
${toolsEnabled && hasWorkflowTools ? "- User workflows can be listed and run." : ""}
${toolsEnabled ? `- Your own recent sessions, the workspace's agents and its connections can be reviewed with list_recent_sessions, get_session, list_agents and list_connections. When asked to review usage or to suggest configuration changes (agents, connections, skills, workflows), call these, plus ${workflowListToolName}${"list_skills" in skillTools ? " and list_skills" : ""}, and base the suggestions on what they return. Never use workspace document tools for that.` : ""}${companyContextHint}

${DIAGRAM_RENDERING_GUIDANCE}`;

	const fabricDocsInstructions =
		toolsEnabled && "fabric_search_docs" in builtInTools
			? `FABRIC PRODUCT QUESTIONS:
- When the user asks how to use Fabric itself (a feature, setting or page), call fabric_search_docs before any web search and answer from the sections it returns
- Cite the docs section you used inline as [Title](URL), with the URL exactly as returned
- Search the web for a Fabric question only when the docs return nothing`
			: "";
	const webSearchGuidelines =
		toolsEnabled && hasBuiltInWebSearch
			? `WEB SEARCH GUIDELINES:
- Use ${webSearchToolName} for questions about current events, recent information, or facts you're uncertain about
- Include the current year or "latest" in queries for up-to-date information
- After searching, cite sources using [Title](URL) format inline with the text
- Never put citations at the end - cite immediately after the relevant information`
			: "";
	const webSearchInstructions = [fabricDocsInstructions, webSearchGuidelines]
		.filter(Boolean)
		.join("\n\n");

	const frameOutputInstructions =
		toolsEnabled && forcedFrameToolName && requestedFrameOutput
			? `FRAME OUTPUT REQUIREMENT:
- The user explicitly asked for a ${requestedFrameOutput}.
- You MUST call ${forcedFrameToolName} instead of answering with plain-text slide/frame content.
- Do not outline the ${requestedFrameOutput} in prose first. Produce the first-class Fabric artifact directly.`
			: "";
	const currentDateContext = getCurrentDateContext();
	const promptCacheEnabled = isAnthropicProvider(
		metadata.provider,
		metadata.modelString,
	);
	const rollingHistoryEnabled = supportsAnthropicMidConversationSystem(
		metadata.provider,
		metadata.modelString,
	);

	// A caller that brings its own persona (the Fabric Agent drawer, a
	// mention reply, a voice session) keeps it as the only identity, as
	// `orchestratorBasePrompt` does on the other engine.
	const callerHasPersona = Boolean(input.systemPrompt?.trim());

	// Anthropic gets an invariant system prefix. Other providers retain the
	// prior full-string ordering and content.
	const defaultSystemInstructions = promptCacheEnabled
		? [
				capabilitiesInstructions,
				webSearchInstructions,
				frameOutputInstructions,
				currentDateContext,
			]
				.filter(Boolean)
				.join("\n\n")
		: buildLegacyDirectChatSystemInstructions({
				capabilitiesInstructions,
				webSearchInstructions,
				frameOutputInstructions,
				currentDateContext,
				includeIdentity: !callerHasPersona,
			});

	// Caller instructions retain their leading position inside the variable
	// system context. Cache-aware assembly keeps that context outside the stable
	// checkpoint and, where supported, outside the rolling-history checkpoint.
	// The Fabric product hint is its own part after the default instructions,
	// so a caller persona, which replaces the identity, keeps it, on both the
	// cache-aware and the legacy ordering. Off, the bytes are today's.
	const fabricSelfKnowledgeHint = await fabricSelfKnowledgeHintPromise;
	const instructionsWithProductKnowledge = fabricSelfKnowledgeHint
		? `${defaultSystemInstructions}\n\n${fabricSelfKnowledgeHint}`
		: defaultSystemInstructions;
	const systemInstructions = input.systemPrompt
		? `${input.systemPrompt}\n\n---\n\n${instructionsWithProductKnowledge}`
		: instructionsWithProductKnowledge;

	// Build context sections. Everything retrieved — the activity's own
	// project block, the route's project summary and focused entity, RAG hits
	// and session memory — is wrapped as untrusted; only `systemInstructions`
	// above carries authority.
	let projectBlock: string | null = null;
	if (projectId) {
		const projectBlockStartedAt = Date.now();
		const { buildProjectContextBlock } = await import(
			"../shared/project-context-block"
		);
		projectBlock = await buildProjectContextBlock(projectId, {
			userId,
			organizationId: organizationId ?? null,
		});
		recordTurnValue(
			"direct.projectBlockMs",
			Date.now() - projectBlockStartedAt,
		);
	}
	const contextWindow = planningWindow(
		metadata.provider,
		metadata.modelString,
		metadata.answerSnapshot?.deploymentName ??
			(typeof model === "string" ? model : model.modelId),
		resolveContextWindow(metadata, catalogContextWindow),
	);
	const fixedBytes =
		Buffer.byteLength(message) +
		(promptCacheEnabled
			? Buffer.byteLength(DIRECT_CHAT_CACHEABLE_SYSTEM_PROMPT)
			: 0) +
		(toolsEnabled ? toolFootprint(allTools, discovery?.activeTools()) : 0);
	const skillsBlock = buildSkillsSystemBlock(availableSkills);
	const memoryInstructions = memoryContext
		? await resolveDirectChatMemoryPrompt({
				userId,
				organizationId: organizationId ?? undefined,
				projectId: projectId ?? undefined,
			})
		: "";
	// Reserve room for fencing, memory instructions and recent history.
	const availableSpace = Math.max(
		0,
		promptSpace(contextWindow) -
			fixedBytes -
			Buffer.byteLength(systemInstructions) -
			Buffer.byteLength(skillsBlock ?? "") -
			Buffer.byteLength(approvedAction ?? "") -
			Buffer.byteLength(toolSuggestionContext ?? "") -
			Buffer.byteLength(memoryInstructions) -
			1200,
	);
	const historyReserve = reserveHistory(requestHistory ?? [], availableSpace);
	const retrievalSpace = availableSpace - historyReserve;
	const sources = [
		projectBlock,
		input.projectContext,
		ragContext,
		memoryContext,
	];
	const excerpts = fitRetrievedText(sources, retrievalSpace);
	const [project, focused, documents, memory] = excerpts;
	const { sections: contextSections } = collectUntrustedContextSections({
		projectBlock: project,
		projectContext: focused,
		ragContext: documents,
		memoryContext: memory,
	});
	if (sources.some((source, i) => source && !excerpts[i])) {
		contextSections.push(
			"Some sources did not fit this request. Mention missing evidence when relevant and ask for a smaller excerpt instead of guessing.",
		);
	}
	// How to read recalled executions is an instruction, so it sits outside
	// the untrusted session_memory block it governs.
	if (memory) {
		contextSections.push(memoryInstructions);
	}
	if (toolSuggestionContext && toolSuggestionContext.length > 0) {
		contextSections.push(`## Suggested Tools:\n${toolSuggestionContext}`);
	}

	if (skillsBlock) {
		contextSections.push(skillsBlock);
	}
	if (approvedAction) {
		contextSections.push(approvedAction);
	}

	const baseSystemContext = [systemInstructions, ...contextSections]
		.filter(Boolean)
		.join("\n\n");

	// Apply Fabric AI prompt enhancement
	// This auto-detects appropriate patterns, contexts, and strategies based on the user's message
	let fullSystemContext = baseSystemContext;
	// A spoken turn skips the enhancer: its pattern, context and strategy
	// lookups are network calls made before the model is even asked, and a
	// one-or-two-sentence answer gains nothing from them.
	const enhanceWithFabric = !isVoiceTurn(input.featureKey);
	const enhancerStartedAt = Date.now();
	try {
		const fabricEnhancement = enhanceWithFabric
			? await enhancePromptWithFabric({
					userMessage: message,
					basePrompt: baseSystemContext,
				})
			: { fabricUsed: false as const };

		if (
			fabricEnhancement.fabricUsed &&
			(fabricEnhancement.components.pattern ||
				fabricEnhancement.components.context ||
				fabricEnhancement.components.strategy) &&
			// Enrichment is optional and must not displace recent messages.
			Buffer.byteLength(fabricEnhancement.systemPrompt) +
				fixedBytes +
				historyReserve <=
				promptSpace(contextWindow)
		) {
			fullSystemContext = fabricEnhancement.systemPrompt;
			logger.info("Fabric AI prompt enhancement applied", {
				pattern: fabricEnhancement.components.pattern,
				context: fabricEnhancement.components.context,
				strategy: fabricEnhancement.components.strategy,
				cacheHits: fabricEnhancement.cacheHits,
			});
		}
	} catch (error) {
		logger.warn("Fabric AI enhancement failed, using base prompt", {
			error,
		});
	}
	recordTurnValue(
		"direct.enhancerMs",
		enhanceWithFabric ? Date.now() - enhancerStartedAt : 0,
	);

	// Build messages. UIMessage `parts` only carry text here; image
	// attachments are spliced into the converted CoreMessages BELOW.
	//
	// We intentionally do NOT use the UI-message `FileUIPart` shape
	// (`{ type: "file", mediaType, url }`) for this — the SDK's
	// `convertToLanguageModelPrompt` calls `downloadAssets()` on every
	// FileUIPart URL, and `validateDownloadUrl()` rejects the `data:`
	// scheme with `URL scheme must be http or https, got data:`. Hosted
	// HTTPS URLs would work, but we cannot route signed S3 URLs through
	// the LLM's HTTP fetcher (private bucket, short TTL).
	//
	// Instead we follow the same pattern as the agent-executor activity:
	// build the user ModelMessage with `{ role: "user", content: [...] }`
	// where each entry is either `{ type: "text", text }` or the model-side
	// `FilePart` `{ type: "file", data: <bytes|data url>, mediaType }` (AI
	// SDK 7 replaced the deprecated `image` part with this one). A FilePart
	// carries its bytes inline, so it never goes through downloadAssets();
	// the provider adapters (OpenAI / Anthropic / Bedrock / Azure) accept it
	// without an extra HTTP round trip, which is what we want.
	const uiMessages: Array<{
		id: string;
		role: "user" | "assistant";
		parts: Array<{ type: "text"; text: string }>;
	}> = [];

	// Fit the replayed transcript to the model's window before it is sent:
	// an unbounded one made every later turn of a long thread fail at the
	// provider (review F38). Newest turns win; the model is told what went.
	const fittedHistory = fitHistoryToContext({
		history: requestHistory ?? [],
		contextWindow,
		fixedPromptChars: fixedBytes + Buffer.byteLength(fullSystemContext),
	});
	const history = fittedHistory.history;
	const historyNote = omittedHistoryNote(fittedHistory);
	if (historyNote) {
		fullSystemContext = `${fullSystemContext}\n\n${historyNote}`;
		logger.warn("Direct chat history trimmed to fit the context window", {
			contextWindow,
			requestedEntries: requestHistory?.length ?? 0,
			omittedCount: fittedHistory.omittedCount,
			truncatedNewest: fittedHistory.truncatedNewest,
		});
	}

	history.forEach((h: { role: string; content: string }, i: number) => {
		uiMessages.push({
			id: `history_${i}`,
			role: h.role as "user" | "assistant",
			parts: [{ type: "text", text: h.content }],
		});
	});

	uiMessages.push({
		id: `user_${Date.now()}`,
		role: "user",
		parts: [{ type: "text", text: message }],
	});

	// Resolve image attachments for the current turn. Restricted to the
	// `attachedDocumentIds` the API explicitly forwarded for THIS message
	// — older attachments from the same chat are intentionally not
	// re-uploaded so we don't pay vision-token costs on every follow-up
	// turn. Downloads run in parallel; individual failures log a warning
	// and are dropped so a bad blob never aborts the whole response.
	//
	// Storing as raw Uint8Array (NOT a `data:` URL string): Vercel AI
	// SDK 5's `convertToLanguageModelPrompt` runs `downloadAssets` over
	// every string-typed `image` part, and `validateDownloadUrl` rejects
	// the `data:` scheme with `URL scheme must be http or https`. Passing
	// the raw bytes skips the URL fetcher entirely — the provider
	// adapters base64-encode the buffer themselves before sending to
	// OpenAI / Anthropic / Azure.
	type ImageAttachment = {
		filename: string | null;
		mediaType: string;
		bytes: Uint8Array;
	};
	const imageAttachments: ImageAttachment[] = [];
	const attachedDocumentIds = input.attachedDocumentIds ?? [];
	if (attachedDocumentIds.length > 0) {
		try {
			const { db } = await import("@repo/database");
			const docs = await db.chatDocument.findMany({
				where: {
					id: { in: attachedDocumentIds },
					userId,
					organizationId: organizationId ?? null,
					mimeType: { startsWith: "image/" },
				},
				select: {
					id: true,
					filename: true,
					mimeType: true,
					s3Path: true,
				},
			});

			if (docs.length > 0) {
				const { downloadFile } = await import("@repo/storage");
				const { config } = await import("@repo/config");
				const bucket = config.storage.bucketNames.chatDocuments;

				const settled = await Promise.all(
					docs.map(async (doc) => {
						if (!doc.s3Path || !doc.mimeType) {
							return null;
						}
						try {
							const { data } = await downloadFile(doc.s3Path, {
								bucket,
							});
							const bytes = new Uint8Array(
								data.buffer,
								data.byteOffset,
								data.byteLength,
							);
							return {
								filename: doc.filename,
								mediaType: doc.mimeType,
								bytes,
							} satisfies ImageAttachment;
						} catch (err) {
							logger.warn(
								"Failed to download image attachment for vision input — model will not see this image",
								{
									documentId: doc.id,
									filename: doc.filename,
									error:
										err instanceof Error
											? err.message
											: String(err),
								},
							);
							return null;
						}
					}),
				);

				for (const att of settled) {
					if (att) {
						imageAttachments.push(att);
					}
				}

				logger.info("Resolved image attachments for vision input", {
					requestedDocumentIds: attachedDocumentIds.length,
					imageDocumentsFound: docs.length,
					imageAttachmentsResolved: imageAttachments.length,
				});
			}
		} catch (err) {
			logger.warn(
				"Image vision lookup failed — falling back to text-only message",
				{ error: err instanceof Error ? err.message : String(err) },
			);
		}
	}

	const maxSteps =
		reasoningMode === "pro" ? 15 : reasoningMode === "balanced" ? 10 : 5;

	const fullSystemContextLength =
		(promptCacheEnabled ? DIRECT_CHAT_CACHEABLE_SYSTEM_PROMPT.length : 0) +
		fullSystemContext.length;

	// Where a turn's input goes, in characters; tool schemas are counted by
	// tool, as they are sent separately from the prompt.
	logger.info("System context constructed", {
		featureKey: input.featureKey,
		systemContextLength: fullSystemContextLength,
		systemInstructionsLength: systemInstructions.length,
		contextSectionLengths: contextSections.map((section) => section.length),
		hasRagContext: !!ragContext && ragContext.length > 0,
		ragContextLength: ragContext?.length ?? 0,
		memoryContextLength: memoryContext.length,
		historyLength: history.reduce(
			(sum, entry) => sum + entry.content.length,
			0,
		),
		toolCount: Object.keys(allTools).length,
		messageCount: uiMessages.length,
	});

	try {
		const toolCalls: DirectChatToolCall[] = [];
		let responseText = "";
		// Text resuming after a tool step starts a new paragraph, or the steps'
		// sentences run together ("Let me check.There are two").
		let stepBreakPending = false;
		let pendingConfirmation: DirectChatWorkflowOutput["pendingConfirmation"];

		const convertedMessages = await convertToModelMessages(
			uiMessages as any,
		);

		// Splice resolved image bytes onto the last user CoreMessage's
		// content array. The provider adapters (OpenAI / Anthropic /
		// Azure) accept Uint8Array `image` parts directly and base64-
		// encode them at the wire boundary; we cannot use `data:` URL
		// strings here because Vercel AI SDK 5's
		// `convertToLanguageModelPrompt` runs all string-typed `image`
		// parts through `downloadAssets`, which calls
		// `validateDownloadUrl` and rejects the `data:` scheme.
		// Over-budget images are left out, and the model told which, rather
		// than failing the whole turn at the provider (review F37).
		const imageBudget = budgetImageAttachments(imageAttachments);
		if (imageBudget.omitted.length > 0) {
			logger.warn(
				"Image attachments over the per-request budget left out",
				{
					omitted: imageBudget.omitted,
				},
			);
		}
		const imageNote = omittedImagesNote(imageBudget.omitted);
		if (imageBudget.kept.length > 0 || imageNote) {
			const attached = spliceImagePartsIntoLastUserMessage(
				convertedMessages as Array<{
					role?: string;
					content?: unknown;
				}>,
				imageBudget.kept,
				imageNote,
			);
			logger.info("Spliced image content parts into user message", {
				images: attached,
				omitted: imageBudget.omitted.length,
			});
		}

		logger.info("Calling streamText", {
			maxSteps,
			hasTools,
			messageCount: uiMessages.length,
			convertedMessageCount: convertedMessages.length,
			imageAttachmentsAttached: imageBudget.kept.length,
		});

		const shouldUseTools = toolsEnabled;

		// Compute providerOptions FIRST so the forcedToolChoice decision
		// below can see whether Anthropic extended thinking will be
		// enabled on this request. Order matters: see PR #1177 (excalidraw
		// chat-node fix) — Anthropic rejects `thinking: enabled` paired
		// with `tool_choice: {type:"tool"}` with HTTP 400.
		const requestedProviderOptions = buildProviderOptions(
			metadata.provider,
			metadata.modelString,
			reasoningMode as "lite" | "balanced" | "pro" | undefined,
			input.featureKey,
		);
		// Resolve the catalog-capped output budget, then fit fixed thinking
		// below it with answer room before choosing tools and sending the request.
		const maxOutputTokens = resolveOutputTokenBudget({
			providerOptions: requestedProviderOptions,
			metadata,
			promptChars:
				fullSystemContextLength +
				message.length +
				(history
					?.map((entry: { content: string }) => entry.content)
					.join("").length ?? 0),
		});

		const providerOptions = fitThinkingToOutputBudget(
			requestedProviderOptions,
			maxOutputTokens,
		);

		// The forced tool_choice is demoted to "auto" when thinking is on,
		// even if the prompt heuristic matched. Tested by
		// `decide-forced-tool-choice.test.ts`. The demotion is logged so
		// operators can see in traces when the heuristic was suppressed.
		// The force is also dropped for models that reject ANY forced
		// tool_choice (see `modelRejectsForcedToolChoice`), on every route.
		const thinkingEnabled =
			providerOptions?.anthropic?.thinking !== undefined;
		const forcedToolChoiceModelNames = [
			metadata.canonicalName,
			metadata.modelString,
		];
		const researchTool =
			shouldUseTools &&
			!forcedFrameToolName &&
			!input.approvedToolCall &&
			!instanceId &&
			!input.systemPrompt &&
			!isVoiceTurn(input.featureKey)
				? turnPlan.openingTool
				: undefined;
		const forcedToolChoice = decideForcedToolChoice({
			forcedToolName: shouldUseTools
				? (forcedFrameToolName ?? researchTool)
				: undefined,
			availableTools: shouldUseTools
				? (allTools as Record<string, unknown>)
				: {},
			thinkingEnabled,
			modelNames: forcedToolChoiceModelNames,
		});
		if (
			forcedFrameToolName &&
			forcedFrameToolName in allTools &&
			forcedToolChoice === "auto"
		) {
			const modelRejectsForce = modelRejectsForcedToolChoice(
				forcedToolChoiceModelNames,
			);
			logger.info(
				modelRejectsForce
					? "Demoted forced tool_choice to 'auto' because this model rejects a forced tool_choice. Relying on prompt routing."
					: "Demoted forced tool_choice to 'auto' because Anthropic thinking is enabled (incompatible per Anthropic API). Relying on prompt routing.",
				{
					forcedFrameToolName,
					provider: metadata.provider,
					model: metadata.modelString,
					reason: modelRejectsForce
						? "model-rejects-forced-tool-choice"
						: "anthropic-thinking-vs-tool-choice-incompat",
				},
			);
		}

		const promptCacheRequest = buildDirectChatPromptCacheRequest({
			promptCacheEnabled,
			rollingHistoryEnabled,
			systemPrompt: fullSystemContext,
			messages: convertedMessages,
			includeIdentity: !callerHasPersona,
		});

		// Each tool round resends the history and every earlier round. The
		// history marker placed above serves the next turn, so the rolling
		// per-step marker keeps it and moves only over this turn's rounds.
		const prepareStep = makeAppendedStepCacheBreakpoint({
			provider: metadata.provider,
			modelString: metadata.modelString,
			hasTools: shouldUseTools,
		});

		const llmStartedAt = Date.now();
		recordTurnValue("direct.preLlmMs", llmStartedAt - startTime);
		const quickExplanation =
			!providerOptions &&
			plainConversation &&
			!companyContextHint &&
			!imageBudget.kept.length &&
			reasoningMode !== "pro"
				? explanationOptions(
						metadata.provider,
						metadata.answerSnapshot?.deploymentName ??
							(typeof model === "string" ? model : model.modelId),
						message,
						Boolean(requestHistory?.length),
					)
				: undefined;
		const result = streamText({
			model: model as Parameters<typeof streamText>[0]["model"],
			instructions: promptCacheRequest.system,
			stopWhen: isStepCount(maxSteps),
			messages: promptCacheRequest.messages,
			...(shouldUseTools
				? {
						prepareStep: (step) => {
							const cached = prepareStep?.(step);
							return {
								...cached,
								...toolPolicy.step(
									step.stepNumber,
									maxSteps,
									allTools,
									discovery?.activeTools(),
									promptCacheEnabled
										? (cached?.messages ?? step.messages)
										: undefined,
								),
							};
						},
					}
				: prepareStep
					? { prepareStep }
					: {}),
			// Anthropic's mid-conversation-system rolling-history path (only
			// active when both prompt caching and the mid-conversation-system
			// beta are supported) appends the variable system context as the
			// last `messages` entry instead of the `system` option — that
			// intentional row is the only one allowed to carry `role: "system"`.
			...(promptCacheEnabled && rollingHistoryEnabled
				? { allowSystemInMessages: true }
				: {}),
			...(shouldUseTools ? { tools: allTools as any } : {}),
			// The activity's cancellation stops the provider call and, through
			// the SDK's per-call signal, the tool it is running. A runtime the
			// caller installed (Parlume) adds its own signal to it.
			abortSignal: agentToolAbortSignal(cancellation),
			...(forcedToolChoice ? { toolChoice: forcedToolChoice } : {}),
			...(providerOptions || quickExplanation
				? { providerOptions: providerOptions ?? quickExplanation }
				: {}),
			...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
			// Allow multi-tool workflows - AI will chain tools as needed
			// isStepCount(maxSteps) provides the safety limit
		});

		let partCount = 0;
		let textPartCount = 0;
		let reasoningText = "";
		let reasoningStartedAt: number | undefined;
		let reasoningCompletedAt: number | undefined;
		let reasoningDurationMs: number | undefined;
		let tokenUsage:
			| {
					inputTokens?: number;
					outputTokens?: number;
					totalTokens?: number;
					reasoningTokens?: number;
					cachedInputTokens?: number;
					cacheCreationInputTokens?: number;
			  }
			| undefined;

		// Send the first visible text immediately, then batch cumulative
		// snapshots at the dedicated chat worker’s heartbeat cadence.
		let lastHeartbeatTime = Date.now();
		const HEARTBEAT_INTERVAL_MS = 200;
		let sentText = false;

		let currentPhase = {
			phase: "streaming",
			message: "Processing AI response...",
			progress: 65,
		};
		const sendHeartbeat = (
			phase: string,
			message: string,
			progress: number,
			visibleText = false,
		) => {
			const now = Date.now();
			currentPhase = { phase, message, progress };
			if (
				(!sentText && visibleText) ||
				now - lastHeartbeatTime >= HEARTBEAT_INTERVAL_MS
			) {
				sentText ||= visibleText;
				const details: ActivityHeartbeatDetails = {
					phase,
					message,
					progress,
					toolCalls: [...toolCalls],
					responseText,
					reasoningText,
					reasoningDurationMs,
					timestamp: now,
				};
				heartbeat(details);
				lastHeartbeatTime = now;
			}
		};

		// Between stream parts the background ticker re-sends this, so a
		// tool that runs for a minute keeps the activity alive and the cards
		// and text on screen stay as they were.
		backgroundHeartbeat.track(() => ({
			...currentPhase,
			toolCalls: [...toolCalls],
			responseText,
			reasoningText,
			reasoningDurationMs,
			timestamp: Date.now(),
		}));

		// Send initial heartbeat
		sendHeartbeat("streaming", "Processing AI response...", 65);

		const partialToolInputs = new Map<string, string>();

		for await (const part of result.stream) {
			partCount++;

			// Cast once for the type check; part is a discriminated union in SDK 6.
			const partType =
				typeof part === "object" && part !== null
					? (part as { type?: string }).type
					: undefined;

			// Begin-of-block: explicit `reasoning-start` event from native reasoning models.
			if (
				partType === "reasoning-start" &&
				reasoningStartedAt === undefined
			) {
				reasoningStartedAt = Date.now();
				continue;
			}

			// Content chunk: `reasoning-delta` with non-empty `delta` field.
			const reasoningChunk = extractReasoningText(part);
			if (reasoningChunk !== null) {
				// Fallback: capture start on first delta when no `reasoning-start` was emitted
				// (e.g., extractReasoningMiddleware-wrapped DeepSeek R1 emits only deltas).
				if (reasoningStartedAt === undefined) {
					reasoningStartedAt = Date.now();
				}
				reasoningText += reasoningChunk;
				sendHeartbeat("streaming", "Model is thinking…", 68);
				continue;
			}

			// End-of-block: explicit `reasoning-end` event. Capture the end timestamp once.
			if (
				partType === "reasoning-end" &&
				reasoningStartedAt !== undefined &&
				reasoningCompletedAt === undefined
			) {
				reasoningCompletedAt = Date.now();
				reasoningDurationMs = reasoningCompletedAt - reasoningStartedAt;
				continue;
			}

			// Fallback: first non-reasoning part after at least one reasoning part means
			// the model switched from thinking to answering. Cover providers that omit
			// `reasoning-end`.
			if (
				reasoningStartedAt !== undefined &&
				reasoningCompletedAt === undefined
			) {
				reasoningCompletedAt = Date.now();
				reasoningDurationMs = reasoningCompletedAt - reasoningStartedAt;
			}

			if (part.type === "text-delta") {
				if (part.text) {
					recordTurnValueOnce(
						"llm.firstTextMs",
						Date.now() - llmStartedAt,
					);
					if (stepBreakPending && /\S$/.test(responseText)) {
						responseText += "\n\n";
						observeAgentText("\n\n");
					}
					stepBreakPending = false;
				}
				observeAgentText(part.text || "");
				textPartCount++;
				responseText += part.text || "";
				// Send heartbeat periodically during text streaming
				sendHeartbeat(
					"streaming",
					"Generating response...",
					70,
					!sentText && /\S/.test(part.text || ""),
				);
			} else if (part.type === "tool-input-start") {
				const serverInfo = toolToServerMap[part.toolName];
				partialToolInputs.set(part.id, "");

				if (!toolCalls.find((tc) => tc.id === part.id)) {
					toolCalls.push({
						id: part.id,
						name: part.toolName,
						serverName: serverInfo?.serverName,
						args: {},
						status: "pending",
					});
				}

				lastHeartbeatTime = 0;
				sendHeartbeat(
					"tool_input",
					`Preparing tool input: ${part.toolName}`,
					72,
				);
			} else if (part.type === "tool-input-delta") {
				const nextInput =
					(partialToolInputs.get(part.id) ?? "") + part.delta;
				partialToolInputs.set(part.id, nextInput);

				const parsed = parsePartialJson(nextInput);
				if (
					parsed.value &&
					typeof parsed.value === "object" &&
					!Array.isArray(parsed.value)
				) {
					const toolCall = toolCalls.find((tc) => tc.id === part.id);
					if (toolCall) {
						toolCall.args = parsed.value as Record<string, unknown>;
					}
				}

				lastHeartbeatTime = 0;
				sendHeartbeat("tool_input", "Updating tool input...", 74);
			} else if (part.type === "tool-call") {
				logger.info("Tool call received", { toolName: part.toolName });
				const serverInfo = toolToServerMap[part.toolName];
				const existingToolCall = toolCalls.find(
					(tc) => tc.id === part.toolCallId,
				);
				if (existingToolCall) {
					existingToolCall.name = part.toolName;
					existingToolCall.serverName = serverInfo?.serverName;
					existingToolCall.args = part.input as Record<
						string,
						unknown
					>;
					existingToolCall.status = "running";
				} else {
					toolCalls.push({
						id: part.toolCallId,
						name: part.toolName,
						serverName: serverInfo?.serverName,
						args: part.input as Record<string, unknown>,
						status: "running",
					});
				}
				// Send immediate heartbeat for tool call start
				lastHeartbeatTime = 0; // Force heartbeat
				sendHeartbeat(
					"tool_calling",
					`Calling tool: ${part.toolName}`,
					75,
				);
			} else if (part.type === "tool-error") {
				// A tool that threw, or a call whose input failed schema
				// validation. Without this branch the call stayed "running"
				// and the client later showed an error with no details.
				const errorPart = part as {
					toolCallId: string;
					toolName: string;
					input?: unknown;
					error?: unknown;
				};
				// A tool can exhaust COMPLEX while the CHAT model remains available.
				toolLimitError ??= findAiUsageLimitError(errorPart.error);
				const errorText =
					errorPart.error instanceof Error
						? errorPart.error.message
						: typeof errorPart.error === "string"
							? errorPart.error
							: JSON.stringify(
									errorPart.error ?? "Unknown tool error",
								);
				const toolCall = toolCalls.find(
					(tc) => tc.id === errorPart.toolCallId,
				);
				if (toolCall) {
					toolCall.status = "error";
					toolCall.error = errorText;
				} else {
					toolCalls.push({
						id: errorPart.toolCallId,
						name: errorPart.toolName,
						args: errorPart.input as Record<string, unknown>,
						status: "error",
						error: errorText,
					});
				}
				logger.warn("Tool call failed", {
					toolName: errorPart.toolName,
					error: errorText,
				});
				lastHeartbeatTime = 0;
				sendHeartbeat(
					"tool_complete",
					`Tool failed: ${errorPart.toolName}`,
					78,
				);
			} else if (part.type === "tool-result") {
				const toolCall = toolCalls.find(
					(tc) => tc.id === part.toolCallId,
				);
				if (toolCall) {
					toolCall.result = part.output;
					const outputError = toolFailure(part.output);
					if (outputError) {
						toolCall.status = "error";
						toolCall.error = outputError;
					} else {
						toolCall.status = "complete";
					}
					// Attach MCP App metadata if this tool has an interactive UI resource
					const serverInfo = toolToServerMap[part.toolName];
					if (!outputError && serverInfo?.resourceUri) {
						toolCall.mcpAppResourceUri = serverInfo.resourceUri;
						toolCall.mcpAppConfigId = serverInfo.configId;
						logger.info(
							`MCP App UI detected for tool ${part.toolName}`,
							{
								resourceUri: serverInfo.resourceUri,
							},
						);
					}
					// Send immediate heartbeat for tool completion
					lastHeartbeatTime = 0; // Force heartbeat
					sendHeartbeat(
						"tool_complete",
						outputError
							? `Tool failed: ${toolCall.name}`
							: `Tool completed: ${toolCall.name}`,
						80,
					);

					pendingConfirmation =
						confirmationFromToolOutput(part.output) ??
						pendingConfirmation;
				}
			} else if (part.type === "error") {
				streamErrorMessage ??= extractStreamErrorMessage(part);
				streamErrorRaw ??= (part as { error?: unknown }).error;
				logger.error("Stream error", {
					error: part,
					partCount,
					streamErrorMessage,
				});
			} else if (part.type === "start-step") {
				aggregateUsage.startStep();
				stepBreakPending = true;
			} else if (part.type === "custom") {
				aggregateUsage.addStreamStartUsage(part);
			} else if (part.type === "finish-step") {
				aggregateUsage.addCompletedStep(part);
			} else if (part.type === "finish") {
				streamFinishReason = part.finishReason;
				logger.info("Stream finish event", {
					finishReason: part.finishReason,
				});
			} else {
				// Other v7 TextStreamParts (start, text-start/-end, reasoning-file,
				// source, file, tool-input-end, tool-output-denied,
				// tool-approval-request/-response, abort, raw) carries nothing
				// this SSE bridge forwards. Ignore it explicitly so a new part
				// type cannot change this loop's behaviour.
			}
		}

		// On abort the SDK ends the stream with an `abort` part instead of
		// throwing, so what streamed so far would otherwise be returned as a
		// finished answer. The catch below records the partial usage.
		if (cancellation?.aborted) {
			throw cancellationError(cancellation);
		}

		recordTurnValue("llm.totalMs", Date.now() - llmStartedAt);
		recordTurnValue("llm.toolCalls", toolCalls.length);

		// Send final heartbeat
		lastHeartbeatTime = 0;
		sendHeartbeat("completing", "Finalizing response...", 95);

		// The model checks the HARD usage limits before each step's request,
		// so a limit reached mid-turn ends the stream with an error part
		// carrying the refusal (inside the SDK's RetryError when it refused a
		// retry). Its own message replaces the wrapper's below.
		const streamLimitError = findAiUsageLimitError(streamErrorRaw);
		const usageLimitError = streamLimitError ?? toolLimitError;
		// CHAT's stream failure explains the interrupted answer. A tool refusal
		// supplies that explanation only when CHAT completed without an error.
		const refusalMessage =
			streamLimitError?.message ??
			(!streamErrorMessage ? toolLimitError?.message : undefined);

		// Get token usage.
		//
		// AI SDK 7: `result.usage` is the TOTAL across every step of the turn
		// (v6's final-step-only number moved to `result.finalStep.usage`). The
		// SSE usage event and the AiUsageLog row it feeds are cost accounting,
		// so the per-turn total is the number we want — a multi-step tool turn
		// previously under-reported everything but the last step.
		//
		// v7 also removed the flat `cachedInputTokens`/`reasoningTokens` fields
		// from LanguageModelUsage; they live under inputTokenDetails /
		// outputTokenDetails now.
		const reportedUsage = await result.usage;
		// A stream error can leave SDK totals without completed steps, or with
		// null usage for an errored step. The tracker retains finished counts
		// and Anthropic stream-start counts missing from those SDK totals.
		const completedSteps =
			streamErrorRaw !== undefined || streamErrorMessage !== undefined
				? aggregateUsage.partialAggregate()
				: undefined;
		const usage =
			completedSteps?.usage?.totalTokens &&
			(completedSteps.usageReportedAt || !reportedUsage?.totalTokens)
				? completedSteps.usage
				: reportedUsage;
		recordTurnUsage("llm", usage);
		if (usage?.totalTokens) {
			tokenUsage = {
				inputTokens: usage.inputTokens,
				outputTokens: usage.outputTokens,
				totalTokens: usage.totalTokens,
				reasoningTokens: usage.outputTokenDetails?.reasoningTokens,
				cachedInputTokens: usage.inputTokenDetails?.cacheReadTokens,
				cacheCreationInputTokens:
					usage.inputTokenDetails?.cacheWriteTokens,
			};
			logger.info("Token usage from model", { tokenUsage });
		} else {
			const inputText =
				(promptCacheEnabled
					? DIRECT_CHAT_CACHEABLE_SYSTEM_PROMPT
					: "") +
				fullSystemContext +
				message +
				(history
					?.map((h: { role: string; content: string }) => h.content)
					.join("") || "");
			const estimatedInputTokens = Math.ceil(inputText.length / 4);
			const estimatedOutputTokens = Math.ceil(responseText.length / 4);
			tokenUsage = {
				inputTokens: estimatedInputTokens,
				outputTokens: estimatedOutputTokens,
				totalTokens: estimatedInputTokens + estimatedOutputTokens,
			};
			logger.info("Token usage estimated", { tokenUsage });
		}

		logger.info("Stream processing complete", {
			totalParts: partCount,
			textParts: textPartCount,
			responseLength: responseText.length,
			toolCallCount: toolCalls.length,
			tokenUsage,
		});

		// A stream that ended without producing a turn must not report
		// success: the workflow branches on this to persist a failure
		// outcome and to fire the tools-disabled retry, and the client
		// renders an unsettled tool call as an indefinite spinner. See
		// `stream-outcome.ts` for the failure this was written against.
		const steps = await result.steps;
		const streamOutcome = resolveStreamOutcome({
			responseText,
			toolCalls,
			// The provider's own text can carry its URL or a key fragment:
			// the person reads the shared provider-failure message instead,
			// and the log below keeps the original.
			streamErrorMessage:
				refusalMessage ??
				(streamErrorMessage === undefined
					? undefined
					: providerFailureMessage(
							streamErrorRaw ?? streamErrorMessage,
						)),
			pendingConfirmation,
			finishReason: streamFinishReason,
			stepCount: steps.length,
			maxSteps,
		});
		if (streamOutcome.truncated) {
			logger.warn("Direct chat turn stopped on a limit", {
				truncated: streamOutcome.truncated,
				finishReason: streamFinishReason,
				stepCount: steps.length,
				maxSteps,
			});
		}
		const durationMs = Date.now() - startTime;
		recordAggregateUsage({
			// A success with no provider usage would otherwise be dropped by the
			// shared writer. Direct Chat already calculated this fallback for its
			// response payload, so use it for the same whole-turn ledger row.
			// Failed turns keep provider/partial usage only.
			usage:
				streamOutcome.error || streamOutcome.partialError
					? usage
					: selectAggregateUsageForLogging(usage, tokenUsage),
			latencyMs: durationMs,
			success: !streamOutcome.error && !streamOutcome.partialError,
			errorMessage: streamOutcome.error ?? streamOutcome.partialError,
			errorDetails:
				usage === completedSteps?.usage &&
				completedSteps?.usageReportedAt
					? { usageReportedAt: completedSteps.usageReportedAt }
					: undefined,
			// With the tracker's usage, its steps too, so the row's steps
			// match its usage. They include any step that started and did
			// not finish; a request refused before its stream opened never
			// started one.
			steps: usage === reportedUsage ? steps : completedSteps?.steps,
		});
		aggregateUsageRecorded = true;

		if (streamOutcome.error) {
			logger.error("Stream produced no answer", {
				error: streamOutcome.error,
				streamErrorMessage,
				finishReason: streamFinishReason,
				partCount,
				toolCallCount: toolCalls.length,
			});
			return {
				success: false,
				responseText: "",
				reasoningText,
				reasoningDurationMs,
				toolCalls: streamOutcome.toolCalls,
				durationMs,
				usage: tokenUsage,
				// A limit refusal before any answer fails the turn with the
				// limit itself: the workflow does not rerun it without tools,
				// and the route sends the structured limit event.
				...(usageLimitError
					? {
							error: refusalMessage ?? streamOutcome.error,
							usageLimit: toUsageLimitRefusal(usageLimitError),
						}
					: {
							error: streamOutcome.error,
							...limitSignalFor(
								streamErrorRaw ?? streamErrorMessage,
							),
						}),
			};
		}

		// Fallback for empty response with attached documents. Deliberately
		// after the check above: when the stream actually errored, that
		// message is the truth and must not be replaced by a guess about
		// document processing.
		if (!responseText && input.attachedDocumentIds?.length) {
			logger.warn(
				"AI returned empty response despite attached documents",
				{
					documentCount: input.attachedDocumentIds.length,
					hasRagContext: !!ragContext && ragContext.length > 0,
					toolCallCount: toolCalls.length,
				},
			);

			if (
				ragContext &&
				(ragContext.includes("Document Processing Status") ||
					ragContext.includes("Document Processing Error") ||
					ragContext.includes("no relevant content"))
			) {
				responseText = ragContext.replace(/^[\n\s]*##\s*/, "").trim();
			} else if (!ragContext || ragContext.length === 0) {
				responseText =
					"I couldn't retrieve the content from the attached document(s). The document may still be processing. Please wait and try again.";
			} else {
				responseText =
					"I received the document context but wasn't able to generate a response. Please try rephrasing your question.";
			}
		}

		// A reply that claims an action no tool call backs is corrected
		// beneath itself; Direct's stream cannot replace what it has shown.
		if (!streamOutcome.partialError && !pendingConfirmation) {
			responseText = await withUnbackedClaimNotice({
				reply: responseText,
				userRequest: message,
				// Loading schemas cannot substantiate an action claim.
				toolCallCount: streamOutcome.toolCalls.filter(
					(call) => call.name !== discovery?.name,
				).length,
				toolsEnabled,
				voiceTurn: isVoiceTurn(input.featureKey),
				userId,
				organizationId: organizationId ?? undefined,
				projectId: projectId ?? undefined,
				conversationId: conversationId ?? undefined,
			});
		}

		return {
			success: true,
			responseText,
			reasoningText,
			reasoningDurationMs,
			toolCalls: streamOutcome.toolCalls,
			pendingConfirmation,
			durationMs,
			usage: tokenUsage,
			...(streamOutcome.partialError
				? {
						partialError: streamOutcome.partialError,
						// A limit refusal after some text keeps the text (a
						// success, so no tools-off rerun) and carries the
						// limit, for the same event a refusal at resolution
						// gets.
						...(usageLimitError
							? {
									usageLimit:
										toUsageLimitRefusal(usageLimitError),
								}
							: limitSignalFor(
									streamErrorRaw ?? streamErrorMessage,
								)),
					}
				: {}),
			...(streamOutcome.truncated
				? { truncated: streamOutcome.truncated }
				: {}),
			...(input.forceDisableTools
				? {
						toolsFailedThisTurn: {
							summary: input.toolFailureSummary,
						},
					}
				: {}),
			model: chatAnswerModelInfo(metadata.answerSnapshot ?? metadata),
			...(metadata.planSpentApiBilling && {
				apiBilling: {
					resetAt:
						metadata.planSpentApiBilling.resetAt?.toISOString() ??
						null,
				},
			}),
		};
	} catch (error) {
		// Keep thrown refusals and the SDK's "No output generated" envelope
		// on the failure-accounting path, retaining the CHAT error separately
		// from a tool's structured usage-limit outcome.
		const thrownLimitError = findAiUsageLimitError(error);
		const streamLimitError = findAiUsageLimitError(streamErrorRaw);
		const limitError =
			thrownLimitError ?? streamLimitError ?? toolLimitError;
		const rawMessage =
			error instanceof Error ? error.message : "Unknown error";
		const streamFailureMessage =
			streamLimitError?.message ?? streamErrorMessage;
		// The SDK can throw its no-output envelope after emitting an error part.
		// A concrete CHAT failure keeps its message even when a tool was refused.
		const surfacedError =
			thrownLimitError?.message ??
			(NoOutputGeneratedError.isInstance(error)
				? (streamFailureMessage ??
					toolLimitError?.message ??
					rawMessage)
				: rawMessage);
		// What the person reads: a limit's own message, otherwise the shared
		// provider-failure message (the ledger and the log keep the original).
		const userError =
			thrownLimitError?.message ??
			streamLimitError?.message ??
			(NoOutputGeneratedError.isInstance(error) &&
			streamErrorMessage === undefined &&
			toolLimitError
				? toolLimitError.message
				: providerFailureMessage(
						NoOutputGeneratedError.isInstance(error) &&
							streamErrorRaw !== undefined
							? streamErrorRaw
							: error,
					));

		if (recordAggregateUsage && !aggregateUsageRecorded) {
			const partialAggregate = aggregateUsage.partialAggregate();
			// Do not create an empty usage row for a limit refusal. Keep
			// measured usage and started-step evidence. Known gap: an attempt
			// that reached the provider and failed before streaming, followed
			// by an SDK retry the limit refused, leaves neither, so it is not
			// recorded (as before this check existed).
			if (
				!limitError ||
				partialAggregate.usage ||
				partialAggregate.steps.length > 0
			) {
				recordAggregateUsage({
					usage: partialAggregate.usage,
					latencyMs: Date.now() - startTime,
					success: false,
					errorMessage: surfacedError,
					errorDetails: partialAggregate.usageReportedAt
						? { usageReportedAt: partialAggregate.usageReportedAt }
						: undefined,
					steps: partialAggregate.steps,
				});
				aggregateUsageRecorded = true;
			}
		}
		// A cancelled turn is not a failed one: rethrow so the activity ends
		// as cancelled instead of returning `success: false`, which the
		// workflow would answer with a tools-off rerun.
		if (cancellation?.aborted) {
			logger.info("Direct chat turn cancelled", { executionId });
			throw cancellationError(cancellation);
		}
		logger.error("Failed to execute direct chat", {
			error,
			surfacedError,
			streamErrorMessage,
			mcpToolCount: Object.keys(mcpTools).length,
		});
		return {
			success: false,
			error: userError,
			durationMs: Date.now() - startTime,
			...(limitError
				? { usageLimit: toUsageLimitRefusal(limitError) }
				: {}),
			...limitSignalFor(
				rawMessage.includes("No output generated") && streamErrorRaw
					? streamErrorRaw
					: error,
			),
		};
	}
}
