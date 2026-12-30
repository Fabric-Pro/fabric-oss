"use client";
import { stellaConversationTitle } from "@saas/prompts/lib/prompt-starters";

/**
 * Orchestrator Conversation Hook
 * Extends conversation history with orchestrator-specific features:
 * - Step results persistence
 * - Plan and routing decision storage
 * - Approval history tracking
 * - Full conversation rehydration
 */

import type { StepResult } from "@repo/temporal";
import { FABRIC_AGENT_ID } from "@repo/utils/page-limits";
import { orpcClient } from "@shared/lib/orpc-client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import type { ChatTurnTruncation } from "../lib/chat-turn-truncation";
import type { ChatGptPlanApiBilling } from "../lib/chatgpt-plan-api-billing";
import { mergeOrchestratorConversationMetadata } from "../lib/orchestrator-conversation-tools";
import {
	type AgentTrajectory,
	type ConversationMessage,
	generateMessageId,
} from "./useConversationHistory";

/**
 * Orchestrator-specific metadata stored in conversation
 */
interface OrchestratorMetadata {
	mode: "orchestrator";
	executionMode: "lite" | "balanced" | "deep" | "planner";
	executions: OrchestratorExecution[];
	lastUpdated: string;
	selectedMcpConfigIds?: string[];
}

/**
 * A single orchestrator execution (can have multiple per conversation)
 */
export interface OrchestratorExecution {
	id: string;
	workflowId?: string;
	userMessage: string;
	imageUrls?: string[];
	/**
	 * Clarifying questions answered during this execution, oldest first.
	 * Persisted so the exchange survives a reload and reaches the next turn's
	 * `history` — the clarity gate re-asks anything it cannot see (Fizzy #2406).
	 */
	clarifications?: Array<{ question: string; answer: string }>;
	/**
	 * The final answer stopped at the output-token ceiling (review F25).
	 * Persisted so a reload still says so.
	 */
	truncated?: ChatTurnTruncation;
	/** The model that served this answer. */
	model?: import("@saas/agents/hooks/useDirectStream").StreamModelInfo;
	/** The turn ran on the organization's API billing (Fizzy #3048). */
	apiBilling?: ChatGptPlanApiBilling;
	routingDecision?: {
		primaryAgent: string;
		agentName: string;
		confidence: number;
		riskLevel: string;
	};
	plan?: {
		id: string;
		description: string;
		riskLevel: string;
		steps: Array<{
			id: string;
			description: string;
			status: string;
			order: number;
			riskLevel?: string;
			requiresApproval?: boolean;
		}>;
	};
	stepResults: Array<{
		stepId: string;
		stepDescription: string;
		status: "complete" | "error" | "skipped";
		response?: string;
		toolCalls: Array<{
			id: string;
			name: string;
			args: unknown;
			result: unknown;
			status: "success" | "error";
			durationMs: number;
			/** MCP App: ui:// resource URI for interactive HTML UI */
			mcpAppResourceUri?: string;
			/** MCP App: MCP config ID for proxying iframe tool calls */
			mcpAppConfigId?: string;
		}>;
		durationMs?: number;
	}>;
	approvalHistory: Array<{
		approvalId: string;
		stepId: string;
		stepDescription: string;
		riskLevel: string;
		requestedAt: string;
		decidedAt?: string;
		approved: boolean;
		feedback?: string;
	}>;
	variables: Record<string, unknown>;
	status: "running" | "complete" | "error" | "cancelled";
	startedAt: string;
	completedAt?: string;
	finalResponse?: string;
	error?: string;
	/** Artifacts generated during execution (documents, code, data, charts) */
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
		stepId?: string;
		createdAt?: string;
		metadata?: Record<string, unknown>;
	}>;
	/** Sources used during planning (for ArtifactsPanel persistence) */
	sourcesUsed?: string[];
}

/**
 * Full orchestrator conversation detail
 */
export interface OrchestratorConversationDetail {
	id: string;
	agentId: string;
	title: string | null;
	messages: ConversationMessage[];
	trajectory: AgentTrajectory | null;
	orchestratorMetadata: OrchestratorMetadata | null;
	pinned: boolean;
	status: "ACTIVE" | "ARCHIVED";
	createdAt: string;
	updatedAt: string;
}

interface CreateConversationInput {
	/** Keep the model when a member refreshes during the first response. */
	planModel?: { canonicalName: string; name: string };
	/** The user's first message; also titles the conversation. */
	initialMessage?: string;
	/** Id for that message, so a later save can recognise it. */
	initialMessageId?: string;
	/** The AiChat that uploaded documents are stored under (Files tab). */
	documentChatId?: string | null;
	/**
	 * The conversation's Chat-tools selection. Stored at creation, or the
	 * page — which loads the new conversation mid-turn — reads "no
	 * selection" back and the turn's save erases the user's choice.
	 */
	selectedMcpConfigIds?: string[];
}

interface SaveExecutionInput {
	planModel?: { canonicalName: string; name: string } | null;
	conversationId: string;
	execution: OrchestratorExecution;
	/**
	 * This turn's messages only: the question, any answered clarifications
	 * and the reply. The server adds them to the conversation as it is when
	 * the save lands; never send the rest of the conversation.
	 */
	messages: ConversationMessage[];
	/**
	 * User messages to take out of the conversation in the same write: the
	 * question the conversation was created with before its turn ran, and a
	 * refused first message a failed removal left behind (Fizzy #2958).
	 */
	removeMessageIds?: string[];
	/** Absent keeps the stored selection, `null` clears it. */
	selectedMcpConfigIds?: string[] | null;
	documentChatId?: string | null;
}

interface UseOrchestratorConversationOptions {
	organizationId?: string;
	executionMode?: "lite" | "balanced" | "deep" | "planner";
	/** Agent template instance ID - stored in conversation metadata for context restoration */
	instanceId?: string;
}

/**
 * Hook for managing orchestrator conversations with full execution history
 */
export function useOrchestratorConversation(
	options: UseOrchestratorConversationOptions = {},
) {
	const queryClient = useQueryClient();
	const [activeConversationId, setActiveConversationId] = useState<
		string | null
	>(null);

	const { organizationId, executionMode = "balanced", instanceId } = options;
	// Canonical RegisteredAgent.agentId from seed-system-agents.ts.
	// The legacy "fabric-ai" value (URL-slug form) was a historical
	// drift between the catalog and AgentConversation rows; cleanup
	// PR migrated it and removed the compat alias seeded in PR #1236.
	// The instanceId discriminator stays in `metadata` as before — the
	// catalog id only identifies the agent, not the chat instance.
	// NOTE: this is the AgentConversation.agentId only. The orchestrator
	// subsystem identifies its agents with its own separate key, and that
	// is intentionally NOT migrated here — a different concern with its
	// own blast radius.
	const agentId = FABRIC_AGENT_ID;

	// Query keys
	const listKey = [
		"orchestrator",
		"conversations",
		"list",
		{ organizationId },
	];
	const detailKey = (id: string) => [
		"orchestrator",
		"conversations",
		"detail",
		id,
	];

	// List orchestrator conversations
	const {
		data: conversationsData,
		isLoading: isLoadingList,
		refetch: refetchList,
	} = useQuery({
		queryKey: listKey,
		queryFn: async () => {
			try {
				const result = await orpcClient.agents.conversations.list({
					organizationId,
					agentId,
					status: "ACTIVE",
					limit: 50,
				});
				return result;
			} catch (error) {
				console.warn(
					"[useOrchestratorConversation] Failed to fetch:",
					error,
				);
				return { conversations: [], hasMore: false };
			}
		},
		retry: false,
		staleTime: 10000,
	});

	// Get active conversation with orchestrator metadata
	const { data: activeConversation, isLoading: isLoadingDetail } = useQuery({
		queryKey: detailKey(activeConversationId || ""),
		queryFn: async (): Promise<OrchestratorConversationDetail | null> => {
			if (!activeConversationId) {
				return null;
			}

			const result = await orpcClient.agents.conversations.get({
				id: activeConversationId,
			});

			// Transform metadata to typed orchestrator metadata
			const metadata = result.metadata as Record<string, unknown> | null;
			const orchestratorMetadata: OrchestratorMetadata | null =
				metadata?.mode === "orchestrator"
					? (metadata as unknown as OrchestratorMetadata)
					: null;

			return {
				id: result.id,
				agentId: result.agentId,
				title: result.title,
				messages: result.messages as unknown as ConversationMessage[],
				trajectory:
					result.trajectory as unknown as AgentTrajectory | null,
				orchestratorMetadata,
				pinned: result.pinned,
				status: result.status,
				createdAt: result.createdAt,
				updatedAt: result.updatedAt,
			};
		},
		enabled: !!activeConversationId,
	});

	// Create conversation mutation
	const createMutation = useMutation({
		mutationFn: async (input: {
			title?: string;
			initialMessage?: ConversationMessage;
			planModel?: CreateConversationInput["planModel"];
			documentChatId?: string | null;
			selectedMcpConfigIds?: string[];
		}) => {
			const messages = input.initialMessage ? [input.initialMessage] : [];
			const metadata = mergeOrchestratorConversationMetadata({
				executionMode,
				executions: [],
				instanceId,
				documentChatId: input.documentChatId,
				selectedMcpConfigIds: input.selectedMcpConfigIds,
			});

			const result = await orpcClient.agents.conversations.create({
				organizationId,
				agentId,
				title: input.title,
				messages,
				metadata: input.planModel
					? { ...metadata, planModel: input.planModel }
					: metadata,
			});

			return result;
		},
		onSuccess: (data) => {
			void queryClient.invalidateQueries({
				queryKey: ["agents", "conversations"],
			});
			queryClient.invalidateQueries({ queryKey: listKey });
			setActiveConversationId(data.id);
		},
	});

	// Save one finished turn. The server adds the turn to the conversation
	// under a row lock (Fizzy #2949): the client never writes back a
	// conversation it read earlier, so a turn another tab saved in between
	// is kept.
	const saveExecutionMutation = useMutation({
		mutationFn: async (input: SaveExecutionInput) => {
			const removeMessageIds = input.removeMessageIds?.filter(
				(id) => id.length > 0,
			);
			return await orpcClient.agents.conversations.saveTurn({
				conversationId: input.conversationId,
				organizationId,
				messages: input.messages,
				execution: { ...input.execution },
				removeMessageIds:
					removeMessageIds && removeMessageIds.length > 0
						? removeMessageIds
						: undefined,
				settings: {
					...(input.planModel !== undefined
						? { planModel: input.planModel }
						: {}),
					// Used only when the conversation has none stored.
					executionMode,
					instanceId,
					selectedMcpConfigIds: input.selectedMcpConfigIds,
					documentChatId: input.documentChatId ?? undefined,
				},
			});
		},
		onSuccess: (data) => {
			queryClient.invalidateQueries({ queryKey: listKey });
			queryClient.invalidateQueries({ queryKey: detailKey(data.id) });
		},
	});

	// Helper functions
	const createConversation = useCallback(
		async (input: CreateConversationInput = {}) => {
			const content = input.initialMessage;
			const message = content
				? {
						id: input.initialMessageId ?? generateMessageId(),
						role: "user" as const,
						content,
						timestamp: new Date().toISOString(),
					}
				: undefined;

			// Generate title from initial message
			const title = content
				? stellaConversationTitle(content)
				: undefined;

			return createMutation.mutateAsync({
				title,
				initialMessage: message,
				planModel: input.planModel,
				documentChatId: input.documentChatId,
				selectedMcpConfigIds: input.selectedMcpConfigIds,
			});
		},
		[createMutation],
	);

	const selectConversation = useCallback((id: string | null) => {
		setActiveConversationId(id);
	}, []);

	const saveExecution = useCallback(
		async (input: SaveExecutionInput) => {
			return saveExecutionMutation.mutateAsync(input);
		},
		[saveExecutionMutation],
	);

	/**
	 * Rehydrate a conversation - get all executions with their step results
	 */
	const rehydrateConversation = useCallback(
		async (
			conversationId: string,
		): Promise<OrchestratorConversationDetail | null> => {
			const result = await orpcClient.agents.conversations.get({
				id: conversationId,
			});

			const metadata = result.metadata as Record<string, unknown> | null;
			const orchestratorMetadata: OrchestratorMetadata | null =
				metadata?.mode === "orchestrator"
					? (metadata as unknown as OrchestratorMetadata)
					: null;

			return {
				id: result.id,
				agentId: result.agentId,
				title: result.title,
				messages: result.messages as unknown as ConversationMessage[],
				trajectory:
					result.trajectory as unknown as AgentTrajectory | null,
				orchestratorMetadata,
				pinned: result.pinned,
				status: result.status,
				createdAt: result.createdAt,
				updatedAt: result.updatedAt,
			};
		},
		[],
	);

	/**
	 * Get the last execution from a conversation
	 */
	const getLastExecution = useCallback((): OrchestratorExecution | null => {
		if (!activeConversation?.orchestratorMetadata) {
			return null;
		}
		const executions = activeConversation.orchestratorMetadata.executions;
		return executions.length > 0 ? executions[executions.length - 1] : null;
	}, [activeConversation]);

	/**
	 * Convert step results from Temporal to storage format
	 */
	const convertStepResults = useCallback(
		(results: StepResult[]): OrchestratorExecution["stepResults"] => {
			return results.map((r) => ({
				stepId: r.stepId,
				stepDescription: r.stepDescription,
				status: r.status,
				response: r.response,
				toolCalls: r.toolCalls.map((tc) => ({
					id: tc.id,
					name: tc.name,
					args: tc.args,
					result: tc.result,
					status: tc.status,
					durationMs: tc.durationMs,
					mcpAppResourceUri: tc.mcpAppResourceUri,
					mcpAppConfigId: tc.mcpAppConfigId,
				})),
				durationMs: r.durationMs,
			}));
		},
		[],
	);

	return {
		// State
		conversations: conversationsData?.conversations ?? [],
		activeConversationId,
		activeConversation,

		// Loading states
		isLoadingList,
		isLoadingDetail,
		isSaving: saveExecutionMutation.isPending,

		// Actions
		createConversation,
		selectConversation,
		saveExecution,
		rehydrateConversation,
		getLastExecution,
		convertStepResults,
		refetchList,
	};
}

/**
 * Create an execution record from orchestrator state
 */
export function createExecutionRecord(
	id: string,
	userMessage: string,
	_executionMode: "lite" | "balanced" | "deep" | "planner",
): OrchestratorExecution {
	return {
		id,
		userMessage,
		stepResults: [],
		approvalHistory: [],
		variables: {},
		status: "running",
		startedAt: new Date().toISOString(),
	};
}
