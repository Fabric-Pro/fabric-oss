import { CALL_TOOL_PATCH } from "./advisor-call-tool";
import {
	advisorResultReadsEnabled,
	recordedResultForPresentation,
} from "./advisor-result-read";
import { advisorResultReuseEnabled } from "./advisor-result-reuse";
import {
	CONTEXT_READ_PATCH,
	openingContextRead,
	unscopedPlanning,
} from "./stella-context";
import {
	canOfferDiscovery,
	DECISION_READ_PATCH,
	decisionRead,
	explicitFabricLookup,
	TICKET_STATUS_PATCH,
	ticketStatusRequest,
} from "./stella-discovery";
import {
	isPlainDefinitionTurn,
	STELLA_EXPLANATION_PATCH,
} from "./stella-explanation";
/**
 * Orchestrator Workflow - Modular Implementation
 *
 * A durable, extensible multi-agent orchestration workflow that provides:
 * - Task decomposition and planning
 * - Multi-agent routing and execution
 * - HITL approval for high-risk operations
 * - Cross-agent variable management
 * - Full context propagation between steps
 * - Trajectory capture for reuse
 * - Policy enforcement
 *
 * This is the refactored modular version that splits the monolithic
 * workflow into phases for better maintainability and code organization.
 */

import { ActivityCancellationType } from "@temporalio/common";
import {
	CancellationScope,
	condition,
	defineQuery,
	defineSignal,
	log,
	patched,
	proxyActivities,
	setHandler,
	workflowInfo,
} from "@temporalio/workflow";
import type * as allActivities from "../../activities";
import type * as orchestratorActivities from "../../activities/orchestrator";
import { AI_NON_RETRYABLE_ERROR_TYPES } from "../ai-non-retryable-errors";
import { installChatRunContext } from "../chat-run-context";
import { advisorDeadline } from "./advisor-deadline";
import {
	BOUNDED_HISTORY_PATCH,
	BOUNDED_HISTORY_V2_PATCH,
	boundedHistoryEnabled,
	WEIGHTED_ALLOWANCE_PATCH,
} from "./advisor-history-retention";
import { recordAdvisorTurnSummary } from "./advisor-request-log";
import { installApprovalController } from "./approval-controller";
import {
	buildClarityUserMessage,
	GROUNDED_ATTACHMENT_FASTPATH_PATCH,
	isPlainChatTurn,
	isSimpleGroundedAttachmentQa,
	resolveIntentUserMessage,
} from "./attachment-fast-path";
import { buildConversationSummary } from "./conversation-summary";
import {
	buildWorkflowOutput,
	executeCompletionPhase,
	executeExecutionPhase,
	executeInitializationPhase,
	executeIterativePhase,
	executePlanningPhase,
} from "./phases";
import {
	executeTimeLimitExit,
	summarizeAccomplishments,
} from "./phases/iterative-execution";
import {
	LEDGER_SIGNAL_MESSAGE,
	ledgerSnapshotFromRefusal,
	recordTurnBudgetStop,
} from "./turn-budget";
import {
	type IterativeTurnOptions,
	isCancellationFailure,
	isTurnBudgetExhausted,
	PLANNER_TURN_PATCH,
	rethrowTurnStop,
	settleAllForTurn,
	TURN_BUDGET_PATCH,
	TURN_CANCELLATION_PATCH,
	type TurnStopReason,
	turnNotDispatchableReason,
	turnScopeField,
} from "./turn-contract";
import {
	type AgentVariable,
	type ClarificationDecision,
	createInitialState,
	DEFAULT_ALTK_CONFIG,
	ORCHESTRATOR_TURN_BUDGET_CONTRACT_VERSION,
	type OrchestratorWorkflowInput,
	type OrchestratorWorkflowOutput,
	type PendingClarificationInfo,
	type PendingModification,
	type TaskPlan,
	usesIterativeExecution,
	type WorkflowState,
} from "./types";
import {
	executionModeConfig,
	MAIN_ROUND_BUDGET_PATCH,
} from "./types/execution-mode.types";
import { orchestratorErrorMessage } from "./usage-limit";
import { usageOriginFields } from "./workflow-usage-attribution";

// =============================================================================
// Signals
// =============================================================================

export {
	approvalSignal,
	autoApproveAllSignal,
	decideApprovalUpdate,
	pendingApprovalQuery,
	revokeAutoApproveSignal,
} from "./approval-controller";
export const retryFromStepSignal =
	defineSignal<[{ stepId: string }]>("retryFromStep");
export const cancelSignal = defineSignal("cancel");
export const updateVariableSignal =
	defineSignal<[{ name: string; value: unknown }]>("updateVariable");
export const followUpSignal =
	defineSignal<
		[
			{
				message: string;
				isModification: boolean;
			},
		]
	>("followUp");
/** The user's answer to a pending clarifying question (HITL sibling of approval). */
export const clarificationSignal =
	defineSignal<[ClarificationDecision]>("clarification");

// =============================================================================
// Queries
// =============================================================================

export const progressQuery =
	defineQuery<WorkflowState["currentProgress"]>("progress");
export const planQuery = defineQuery<TaskPlan | null>("plan");
export const variablesQuery =
	defineQuery<Record<string, AgentVariable>>("variables");
export const statusQuery = defineQuery<WorkflowState["status"]>("status");
export const pendingClarificationQuery =
	defineQuery<PendingClarificationInfo | null>("pendingClarification");
export const journeyStateQuery = defineQuery<{
	journeyId: string;
	phase: string;
	turnCount: number;
	decisions: Array<{ category: string; decision: string; reasoning: string }>;
	assumptions: Array<{ description: string; isValid?: boolean }>;
	blockers: Array<{ description: string; resolved: boolean }>;
	modifications: Array<{
		type: string;
		description: string;
		timestamp: string;
	}>;
} | null>("journeyState");
export const pendingModificationQuery = defineQuery<PendingModification | null>(
	"pendingModification",
);

// =============================================================================
// Long-Running Activities (for trajectory replay)
// =============================================================================

const longRunningActivities = proxyActivities<typeof orchestratorActivities>({
	startToCloseTimeout: "10 minutes",
	heartbeatTimeout: "30s",
	retry: {
		nonRetryableErrorTypes: [...AI_NON_RETRYABLE_ERROR_TYPES],
		initialInterval: "2s",
		backoffCoefficient: 2,
		maximumInterval: "60s",
		maximumAttempts: 3,
	},
});

// The same calls for a chat turn's trajectory replay. Used only when the run
// has a turn, so a run without one keeps the proxy above and its recorded
// commands. `executeMcpTool` heartbeats every few seconds in a turn, which is
// what delivers a Stop to it; the cancellation type waits for it to abort.
const turnLongRunningActivities = proxyActivities<
	typeof orchestratorActivities
>({
	startToCloseTimeout: "10 minutes",
	heartbeatTimeout: "30s",
	cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
	retry: {
		nonRetryableErrorTypes: [...AI_NON_RETRYABLE_ERROR_TYPES],
		initialInterval: "2s",
		backoffCoefficient: 2,
		maximumInterval: "60s",
		maximumAttempts: 3,
	},
});

// Quick LLM intent-clarity check (HITL clarifying question before planning).
// Short timeout + few retries — it is fail-safe (returns "no clarification" on
// error), so it must never stall the orchestration. The activity heartbeats
// every few seconds while it waits on the provider; the heartbeat timeout is
// what lets a Stop reach it (an activity with none is never told it was
// cancelled), and the cancellation type waits for it to abort its request.
const { analyzeIntentClarityActivity } = proxyActivities<
	typeof orchestratorActivities
>({
	startToCloseTimeout: "2 minutes",
	heartbeatTimeout: "30 seconds",
	cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
	retry: {
		nonRetryableErrorTypes: [...AI_NON_RETRYABLE_ERROR_TYPES],
		initialInterval: "1s",
		backoffCoefficient: 2,
		maximumInterval: "10s",
		maximumAttempts: 2,
	},
});

// Writes the chat turn's terminal state. Runs from the workflow's finally
// block inside `CancellationScope.nonCancellable`, so it runs on every exit
// path of a run that has a turn — cancelled ones included. The write is a
// conditional transition, so retries are idempotent.
const { finalizeConversationTurnActivity } = proxyActivities<
	typeof orchestratorActivities
>({
	startToCloseTimeout: "1 minute",
	retry: {
		nonRetryableErrorTypes: [...AI_NON_RETRYABLE_ERROR_TYPES],
		initialInterval: "1s",
		backoffCoefficient: 2,
		maximumInterval: "10s",
		maximumAttempts: 5,
	},
});

/**
 * The turn's terminal status for a run's domain result. A turn ends LIMITED
 * when its answer is the budget-exhaustion summary or a provider limit cut
 * it short; a run that ended waiting on approval or OAuth has no answer, so
 * its turn is FAILED.
 */
function turnOutcomeFor(
	output: OrchestratorWorkflowOutput | undefined,
): "COMPLETED" | "FAILED" | "LIMITED" | "CANCELLED" {
	switch (output?.status) {
		case "cancelled":
			return "CANCELLED";
		case "completed":
			return output.handoffRecommended ||
				output.budgetStop ||
				(output.limitSignals?.length ?? 0) > 0
				? "LIMITED"
				: "COMPLETED";
		default:
			return "FAILED";
	}
}

// Session lifecycle cleanup. Runs from the workflow's finally block
// inside `CancellationScope.nonCancellable` so it fires on every exit
// path — including cancel, timeout, and exception.
const { cleanupWeaveResourcesActivity } = proxyActivities<typeof allActivities>(
	{
		startToCloseTimeout: "2 minutes",
		retry: {
			nonRetryableErrorTypes: [...AI_NON_RETRYABLE_ERROR_TYPES],
			initialInterval: "1s",
			backoffCoefficient: 2,
			maximumInterval: "10s",
			maximumAttempts: 3,
		},
	},
);

// =============================================================================
// Workflow Implementation
// =============================================================================

/**
 * Orchestrator Execution Workflow
 *
 * This workflow orchestrates multi-agent task execution with full context
 * propagation between steps, following industry best practices.
 *
 * Refactored into modular phases for better maintainability:
 * - Initialization: Memory setup, workspace context
 * - Planning: Routing, plan creation, validation, approval
 * - Execution: Step execution with full context propagation
 * - Completion: Trajectory saving, memory recording
 */
export async function orchestratorExecutionWorkflow(
	input: OrchestratorWorkflowInput,
): Promise<OrchestratorWorkflowOutput> {
	// Recorded first on every new run, whatever path it takes, so a history
	// from before the turn contract (no marker) replays all of the legacy
	// behaviour below. See ./turn-contract.ts.
	const turnContract = patched(TURN_CANCELLATION_PATCH);
	// Recorded on every new run, whatever its mode; consulted only for the
	// Planner (see PLANNER_TURN_PATCH for why it exists).
	const plannerTurnContract = patched(PLANNER_TURN_PATCH);
	// Recorded on every new run; consulted only for a run with a turn. A
	// history without it replays the turn unledgered (see TURN_BUDGET_PATCH
	// for the rollout rules).
	const turnBudgetContract = patched(TURN_BUDGET_PATCH);
	// A chat turn's scope. Only a run with a turn changes behaviour: the
	// non-chat starters (story automations, Weave, project setup) send no
	// turnId and keep their legacy cancellation handling. The turn contract
	// covers the iterative modes and the Planner (`save_reuse`). Weave is
	// started without a conversation and stopped by its own `cancel` signal:
	// the chat starters create no turn for it, and a turnId that arrives with
	// a Weave run anyway is ignored, so Weave stays legacy end to end.
	//
	// Replay: every behaviour the turn adds is keyed on this scope, which
	// needs the marker and a turnId, and for the Planner also its own marker.
	// A history recorded before the turn marker has none. A Planner history
	// recorded by a worker that predates Planner turns lacks
	// PLANNER_TURN_PATCH, even when the web app already sent it a turnId, so
	// it replays as the legacy run it was.
	const turnScope =
		turnContract &&
		input.turnId &&
		input.executionMode !== "weave" &&
		(input.executionMode !== "save_reuse" || plannerTurnContract)
			? {
					turnId: input.turnId,
					// The workflow's own id, not a value from its input: the
					// dispatch check compares it with the turn's executionId.
					executionId: workflowInfo().workflowId,
					userId: input.userId,
					// A turn always has an organization; an empty one can match
					// no turn row, so every dispatch check fails closed.
					organizationId: input.organizationId ?? "",
					// The token ledger contract, and the generation it fences
					// on (null for a turn with no conversation). Only under
					// the budget marker, so an older history replays with the
					// scope it sent; a starter that sends no generation leaves
					// it uncompared.
					...(turnBudgetContract
						? {
								...(input.turnGeneration !== undefined
									? { generation: input.turnGeneration }
									: {}),
								budgetContractVersion:
									ORCHESTRATOR_TURN_BUDGET_CONTRACT_VERSION,
							}
						: {}),
				}
			: undefined;
	const turn: TurnRuntime = {
		scope: turnScope,
		// The root scope: a Temporal cancel of this run cancels it.
		rootScope: CancellationScope.current(),
		stop: null,
	};

	let output: OrchestratorWorkflowOutput | undefined;
	let continuedAsNew = false;
	let persisted: PersistedTurnState = { status: null };
	try {
		output = await runOrchestratorExecution(input, turn);
	} catch (error) {
		// The run is not over when it continues as new (the next run writes
		// the terminal state). The body does not continue as new today; this
		// keeps a future one from ending the turn early.
		continuedAsNew =
			error instanceof Error && error.name === "ContinueAsNew";
		throw error;
	} finally {
		if (turnScope && !continuedAsNew) {
			persisted = await writeTurnTerminalState(
				turnScope,
				output,
				turn.stop,
			);
		}
	}
	// The turn record is authoritative: a Stop recorded after the body
	// finished but before the terminal write ends the turn CANCELLED
	// (the ordering rule), and the run must report what was persisted, or
	// the live stream and a later reattach would disagree.
	return normalizeToPersistedStatus(
		withPersistedBudgetStop(output, persisted.budgetStop),
		persisted.status,
		turnBudgetContract,
	);
}

/** What the terminal write reports it persisted. */
interface PersistedTurnState {
	status: string | null;
	/**
	 * The token-allowance stop exactly as the turn row stores it (absent
	 * when it stores none, or when the write could not be made).
	 */
	budgetStop?: OrchestratorWorkflowOutput["budgetStop"];
}

/**
 * The output carrying the token-allowance stop exactly as the turn row
 * stores it, so the live stream and a reconnect show the same payload: the
 * stored one replaces the run's own, on the first write and on a retry, and
 * when the row stores none (or the write failed) the run's own is dropped
 * rather than shown. The ledger's `internal_budget` signal then reports the
 * stored measured totals. A run that recorded no stop is returned as it is,
 * so nothing changes for a run without the budget marker.
 */
function withPersistedBudgetStop(
	output: OrchestratorWorkflowOutput,
	budgetStop: OrchestratorWorkflowOutput["budgetStop"],
): OrchestratorWorkflowOutput {
	if (!output.budgetStop) {
		return output;
	}
	if (!budgetStop) {
		const { budgetStop: _local, ...withoutStop } = output;
		return withoutStop;
	}
	if (budgetStop.kind !== "token_allowance") {
		return { ...output, budgetStop };
	}
	const budget = {
		used: budgetStop.measured,
		total: budgetStop.allowance,
		usagePercentage:
			budgetStop.allowance > 0
				? Math.min(budgetStop.measured / budgetStop.allowance, 1)
				: 1,
	};
	return {
		...output,
		budgetStop,
		...(output.limitSignals
			? {
					limitSignals: output.limitSignals.map((signal) =>
						signal.kind === "internal_budget" &&
						signal.budgetLimit === "tokens" &&
						signal.message === LEDGER_SIGNAL_MESSAGE
							? { ...signal, budget }
							: signal,
					),
				}
			: {}),
	};
}

/**
 * Align the domain result with the terminal status the turn record holds.
 * Keeps the response as the turn's partial text and clears the legacy handoff
 * on cancelled or failed outcomes. A structured budget stop remains available
 * for the latest terminal turn's continuation card.
 *
 * The token-allowance stop is the row's own stored value by now
 * (`withPersistedBudgetStop`), and it is kept whatever the status, so the
 * result, the live stream and a reconnect carry exactly what the row stores
 * — a turn whose budget finalization finished just before a recorded Stop
 * won stores its stop with CANCELLED. Whether the chat shows a budget card
 * is decided by the status, not by dropping the payload.
 *
 * Replay: before this, the payload was dropped here. A run's output carries
 * a `budgetStop` only when the run recorded one, which only happens under
 * the budget marker (TURN_BUDGET_PATCH), so keeping it changes the output
 * of marker runs only; `budgetContract` makes that explicit. Only the
 * returned value changes — no command, activity or timer — and Temporal
 * does not compare a workflow's result on replay, so recorded histories
 * replay unchanged.
 */
function normalizeToPersistedStatus(
	output: OrchestratorWorkflowOutput,
	persistedStatus: string | null,
	budgetContract: boolean,
): OrchestratorWorkflowOutput {
	const budgetStop = budgetContract ? output.budgetStop : undefined;
	if (persistedStatus === "CANCELLED" && output.status !== "cancelled") {
		return {
			...output,
			status: "cancelled",
			error: "Execution cancelled",
			handoffRecommended: undefined,
			budgetStop,
		};
	}
	if (persistedStatus === "FAILED" && output.status === "completed") {
		return {
			...output,
			status: "failed",
			error: output.error ?? "The turn had already ended",
			handoffRecommended: undefined,
			budgetStop,
		};
	}
	return output;
}

/**
 * What the run body needs to honour the turn contract. `stop` records a
 * dispatch refusal the body observed.
 */
interface TurnRuntime {
	scope: IterativeTurnOptions["turnScope"];
	rootScope: CancellationScope;
	stop: TurnStopReason | null;
}

/**
 * The run's last step when it serves a chat turn: write the turn's terminal
 * state. Non-cancellable so it runs after a Temporal cancel too; a failure is
 * logged rather than thrown, because the run's own result must still be
 * returned — the starter reconciles a turn left non-terminal from Temporal
 * the next time anyone touches it.
 */
async function writeTurnTerminalState(
	turnScope: NonNullable<IterativeTurnOptions["turnScope"]>,
	output: OrchestratorWorkflowOutput | undefined,
	stop: TurnStopReason | null,
): Promise<PersistedTurnState> {
	const outcome = turnOutcomeFor(output);
	const terminalReason =
		outcome === "CANCELLED"
			? "cancelled"
			: outcome === "FAILED"
				? (output?.error ??
					(stop ? `turn not dispatchable (${stop})` : undefined) ??
					output?.status ??
					"failed")
				: outcome === "LIMITED"
					? output?.budgetStop
						? output.budgetStop.kind === "token_allowance"
							? "token allowance used"
							: output.budgetStop.kind === "time_limit"
								? "time limit reached"
								: output.budgetStop.kind === "round_limit"
									? "round limit reached"
									: "token budget reached"
						: (output?.handoffRecommended?.reason ??
							"limit reached")
					: "completed";
	try {
		const written = await CancellationScope.nonCancellable(() =>
			finalizeConversationTurnActivity({
				turnScope,
				outcome,
				terminalReason,
				...(output?.response ? { responseText: output.response } : {}),
				...(output?.limitSignals?.length
					? {
							limitSignalSummary: output.limitSignals.map(
								(signal) => ({
									kind: signal.kind,
									...(signal.provider
										? { provider: signal.provider }
										: {}),
									message: signal.message,
								}),
							),
						}
					: {}),
				...(output?.budgetStop
					? { budgetStop: output.budgetStop }
					: {}),
			}),
		);
		return {
			status: written.status,
			...(written.budgetStop ? { budgetStop: written.budgetStop } : {}),
		};
	} catch (error) {
		log.error("Failed to write the chat turn's terminal state", {
			turnId: turnScope.turnId,
			outcome,
			error: orchestratorErrorMessage(error, String(error)),
		});
		return { status: null };
	}
}

/**
 * The run itself. Split from `orchestratorExecutionWorkflow` only so the
 * wrapper can write the turn's terminal state from the result on every
 * exit path; the body is unchanged apart from the turn contract.
 */
async function runOrchestratorExecution(
	input: OrchestratorWorkflowInput,
	turn: TurnRuntime,
): Promise<OrchestratorWorkflowOutput> {
	const turnOptions: IterativeTurnOptions | undefined = turn.scope
		? { cancellationAware: true, turnScope: turn.scope }
		: undefined;

	installChatRunContext(input);
	// Initialize workflow state — restore from continueAsNew carry-forward if present
	const state = createInitialState(input);
	const isResuming = !!input.resumeState;
	if (input.resumeState) {
		// Issue #6: Restore the full set of state fields from continueAsNew
		Object.assign(state, input.resumeState);
		log.info("Resumed from continueAsNew — skipping initialization", {
			executionId: state.executionId,
			hasPreloadedResources: !!state.preloadedResources,
			hasEnrichedPrompt: !!state.enrichedSystemPrompt,
			circuitBreakerAgents: Object.keys(state.agentCircuitBreakers)
				.length,
		});
	}
	const { executionId } = state;

	// Get execution mode config
	// Only the chat starters set turnId. Decide once before initialization;
	// helpers consume the stored decision instead of recording a later marker.
	const mainRoundBudget =
		patched(MAIN_ROUND_BUDGET_PATCH) &&
		Boolean(input.turnId) &&
		usesIterativeExecution(input.executionMode);
	state.advisorBudgetEnabled = mainRoundBudget;
	if (input.toolLoadingMode === "call_tool" && patched(CALL_TOOL_PATCH)) {
		state.advisorCallToolMode = true;
	}
	state.advisorResultReadsEnabled =
		usesIterativeExecution(input.executionMode) &&
		advisorResultReadsEnabled(input, patched);
	state.advisorResultReuseEnabled = advisorResultReuseEnabled(
		input,
		state.advisorResultReadsEnabled,
		patched,
	);
	const boundedHistoryMarker = patched(BOUNDED_HISTORY_PATCH);
	state.advisorBoundedHistoryEnabled =
		usesIterativeExecution(input.executionMode) &&
		boundedHistoryEnabled(input, boundedHistoryMarker);
	const boundedHistoryV2Marker = patched(BOUNDED_HISTORY_V2_PATCH);
	state.advisorBoundedHistoryV2Enabled =
		state.advisorBoundedHistoryEnabled && boundedHistoryV2Marker;
	const weightedAllowanceMarker = patched(WEIGHTED_ALLOWANCE_PATCH);
	state.advisorWeightedAllowanceEnabled =
		mainRoundBudget && weightedAllowanceMarker;
	const modeConfig = executionModeConfig(
		input.executionMode,
		mainRoundBudget,
		input.turnTokenAllowance,
	);
	const altkConfig = input.altkConfig || DEFAULT_ALTK_CONFIG;
	const deadline =
		mainRoundBudget && usesIterativeExecution(input.executionMode)
			? advisorDeadline()
			: undefined;
	const waitTimeoutMs = () =>
		deadline
			? Math.min(
					modeConfig.workflowTimeoutMs,
					Math.max(0, deadline.stopAt - Date.now()),
				)
			: modeConfig.workflowTimeoutMs;

	// ==========================================================================
	// Signal Handlers
	// ==========================================================================

	const { waitForApproval } = installApprovalController(
		state,
		input,
		waitTimeoutMs,
	);

	setHandler(retryFromStepSignal, (data) => {
		log.info("Received retry-from-step signal", { stepId: data.stepId });
		if (state.taskPlan) {
			const target = state.taskPlan.steps.find(
				(s) => s.id === data.stepId,
			);
			if (target) {
				// Reset the failed step and all subsequent steps to pending
				let found = false;
				for (const step of state.taskPlan.steps) {
					if (step.id === data.stepId) {
						found = true;
					}
					if (
						found &&
						(step.status === "error" || step.status === "skipped")
					) {
						step.status = "pending";
					}
				}
				// Remove step results for re-executed steps
				state.stepResults = state.stepResults.filter((r) => {
					const step = state.taskPlan?.steps.find(
						(s) => s.id === r.stepId,
					);
					return step?.status !== "pending";
				});
			}
		}
	});

	setHandler(cancelSignal, () => {
		log.info("Received cancel signal");
		state.cancelled = true;
	});

	setHandler(updateVariableSignal, (data) => {
		log.info("Received variable update", {
			name: data.name,
			value: data.value,
		});
		if (!data.name.startsWith("sys.")) {
			state.variables[data.name] = {
				name: data.name,
				value: data.value,
				setBy: "signal",
				setAt: new Date().toISOString(),
				scope: "workflow",
			};
		}
	});

	setHandler(followUpSignal, (data) => {
		log.info("Received follow-up signal", {
			message: data.message.slice(0, 100),
			isModification: data.isModification,
		});

		state.followUpMessages.push({
			message: data.message,
			isModification: data.isModification,
			receivedAt: new Date().toISOString(),
		});

		state.journeyState.conversationHistory.push({
			role: "user",
			content: data.message,
			timestamp: new Date().toISOString(),
		});
		state.journeyState.turnCount++;
	});

	setHandler(clarificationSignal, (data) => {
		log.info("Received clarification signal", {
			answerPreview: data.answer?.slice(0, 100),
			dismissed: !!data.dismissed,
		});
		state.clarificationDecision = data;
	});

	// ==========================================================================
	// Query Handlers
	// ==========================================================================

	setHandler(progressQuery, () => ({
		...state.currentProgress,
		routingDecision: state.routingDecision
			? {
					primaryAgent: state.routingDecision.primaryAgent,
					confidence: state.routingDecision.confidence,
					riskLevel: state.routingDecision.riskLevel,
					requiredConnections:
						state.routingDecision.requiredConnections,
					missingIntegrations:
						state.routingDecision.missingIntegrations,
					blockedOnConnections:
						state.routingDecision.blockedOnConnections,
				}
			: undefined,
	}));
	setHandler(planQuery, () => state.taskPlan);
	setHandler(variablesQuery, () => state.variables);
	setHandler(statusQuery, () => state.status);
	setHandler(pendingClarificationQuery, () => state.pendingClarification);
	setHandler(journeyStateQuery, () => ({
		journeyId: state.journeyState.journeyId,
		phase: state.journeyState.phase,
		turnCount: state.journeyState.turnCount,
		decisions: state.journeyState.decisions,
		assumptions: state.journeyState.assumptions,
		blockers: state.journeyState.blockers,
		modifications: state.journeyState.modifications,
	}));
	setHandler(pendingModificationQuery, () => state.pendingModification);

	// ==========================================================================
	// Helper Functions
	// ==========================================================================

	function updateProgress(
		phase: string,
		message: string,
		currentStep?: unknown,
	) {
		state.currentProgress = {
			executionId,
			currentStep: currentStep as any,
			completedSteps:
				state.taskPlan?.steps.filter((s) => s.status === "complete")
					.length || 0,
			totalSteps: state.taskPlan?.steps.length || 0,
			phase: phase as any,
			message,
			timestamp: new Date().toISOString(),
			stepResults: [...state.stepResults],
		};
		state.journeyState.phase = phase;
	}

	/**
	 * Block until the user answers the pending clarifying question (via the
	 * `clarification` signal) or the workflow is cancelled. HITL sibling of
	 * waitForApproval. The caller sets `state.pendingClarification` before
	 * calling and clears it afterward.
	 */
	async function waitForClarification(): Promise<ClarificationDecision | null> {
		await condition(
			() => state.clarificationDecision !== null || state.cancelled,
			waitTimeoutMs(),
		);

		if (state.cancelled) {
			return null;
		}

		const decision = state.clarificationDecision;
		state.clarificationDecision = null;
		return decision;
	}

	/**
	 * The legacy `cancel` signal; and, for a chat turn, a Temporal cancel of
	 * the run (the root scope is then considered cancelled) or a dispatch
	 * refusal for a recorded cancel.
	 */
	function isCancelled(): boolean {
		if (state.cancelled) {
			return true;
		}
		return (
			turnOptions !== undefined &&
			(turn.rootScope.consideredCancelled || turn.stop === "cancelled")
		);
	}

	// ==========================================================================
	// Main Execution Flow
	// ==========================================================================

	// `Date.now()` is replay-safe under SDK 1.16 + reuseV8Context (no
	// `unsafe.now()` allowed). Captured once at top so every exit path
	// (including the finally) reports the same total duration.
	const workflowStartedAtMs = Date.now();
	// Set to the actual exit reason at each early-return site below; if
	// nothing assigns it the body threw and the catch / finally fall back
	// to "exception".
	let exitReason:
		| "success"
		| "failure"
		| "cancelled"
		| "timeout"
		| "exception"
		| "oauth_blocked" = "exception";
	// Captured alongside exitReason at each failure site (plain local
	// assignment — deterministic, replay-safe) so the cleanup activity in
	// the finally block can persist the failure message onto the
	// WeaveExecution row.
	let exitErrorMessage: string | undefined;

	try {
		log.info("Starting orchestrator workflow", {
			executionId,
			userId: input.userId,
			mode: input.executionMode,
		});

		// Issue #2182 defense-in-depth: the web routes now union
		// prioritized MCP config ids into the enabled set, but older
		// clients can still send a prioritized id absent from a non-null
		// enabled list — the planner is then biased toward a server whose
		// tools the ToolIndex excludes as "config not enabled".
		if (
			Array.isArray(input.enabledMcpConfigIds) &&
			Array.isArray(input.prioritizedMcpConfigIds)
		) {
			const enabledSet = new Set(input.enabledMcpConfigIds);
			const inertPrioritizedIds = input.prioritizedMcpConfigIds.filter(
				(id) => !enabledSet.has(id),
			);
			if (inertPrioritizedIds.length > 0) {
				log.warn(
					"Prioritized MCP configs missing from enabled set — their tools will be excluded from the tool index",
					{ inertPrioritizedIds },
				);
			}
		}

		// Initialization sets this for both clarity gates; a continueAsNew
		// resume skips those gates and leaves it unset.
		let attachedProjectContext: string | undefined;
		async function prepareExecution(): Promise<
			OrchestratorWorkflowOutput | undefined
		> {
			// Check for cancellation
			if (isCancelled()) {
				state.status = "cancelled";
				exitReason = "cancelled";
				return buildWorkflowOutput(
					state,
					"cancelled",
					"Execution cancelled by user",
				);
			}

			// ======================================================================
			// Phase 1: Initialization (skipped on continueAsNew resume — Issue #6)
			// ======================================================================
			if (!isResuming) {
				const initResult = await executeInitializationPhase(
					state,
					input,
					updateProgress,
					turnOptions,
				);

				// A Stop during initialization is a cancelled turn, not a failed
				// one: checked before the phase's failure is reported.
				if (turnOptions && isCancelled()) {
					state.status = "cancelled";
					exitReason = "cancelled";
					return buildWorkflowOutput(
						state,
						"cancelled",
						"Execution cancelled",
					);
				}
				if (!initResult.success || !initResult.shouldContinue) {
					state.status = "failed";
					exitReason = "failure";
					exitErrorMessage = initResult.error;
					return buildWorkflowOutput(
						state,
						"failed",
						initResult.error,
					);
				}

				// Update state with initialization results
				// biome-ignore lint/style/noNonNullAssertion: initResult.success guarantees data is defined
				state.workspaceContext = initResult.data!.workspaceContext;
				// biome-ignore lint/style/noNonNullAssertion: initResult.success guarantees data is defined
				state.lettaAgentId = initResult.data!.lettaAgentId;
				// biome-ignore lint/style/noNonNullAssertion: initResult.success guarantees data is defined
				state.enrichedMessage = initResult.data!.enrichedMessage;
				state.enrichedSystemPrompt =
					// biome-ignore lint/style/noNonNullAssertion: successful initialization returns data
					initResult.data!.enrichedSystemPrompt;
				state.systemPromptParts = initResult.data?.systemPromptParts;
				attachedProjectContext = initResult.data?.clarityProjectContext;
			}

			// ======================================================================
			// Up-front intent clarification (HITL). Before committing to an
			// (expensive) multi-agent plan, ask ONE clarifying question when the
			// request is materially ambiguous. Ordinary clarity failures fall back
			// to no clarification; stops propagate. The replay-safe pause mirrors
			// waitForApproval; the synthetic id is
			// derived from the stable executionId. The answer is folded into the
			// enriched message so planning uses it. Skipped on continueAsNew resume.
			//
			// Scoped to the standalone Loom Orchestrator chat
			// (`surface === "loom-orchestrator"`) — a SINGLE-execution surface that
			// renders the clarifying card. It must NOT fire on Nexus, which runs one
			// orchestrator execution PER selected agent (`useMultiAgentStream`):
			// per-agent clarification would surface N competing cards and, without a
			// card renderer there, would hang the run. `input.surface` is immutable
			// per execution, so gating on it stays deterministic across replays.
			//
			// `patched()` is REQUIRED: this block adds a new activity call + a
			// `condition()` pause to the workflow's command stream. In-flight
			// executions started under the prior worker did not record those
			// commands, so replaying them on the new code without the gate throws a
			// non-determinism error. The marker makes old histories skip the block
			// (false) while new executions run it (true). Called FIRST (before the
			// surface check) so patched() records the marker regardless of surface
			// (matches the `pm-flag-missing-producer-v1`
			// convention).
			// ======================================================================
			const upfrontClarificationEnabled =
				patched("orchestrator-upfront-clarification-v1") &&
				input.surface === "loom-orchestrator";
			const fastAttachmentClarityGate =
				upfrontClarificationEnabled &&
				!isResuming &&
				!state.cancelled &&
				patched(GROUNDED_ATTACHMENT_FASTPATH_PATCH);
			const skipClarityForGroundedAttachment =
				fastAttachmentClarityGate &&
				isSimpleGroundedAttachmentQa({
					rawMessage: resolveIntentUserMessage(input),
					hasCompleteInlineAttachments:
						input.hasCompleteInlineAttachments,
					executionMode: input.executionMode,
				});
			if (
				upfrontClarificationEnabled &&
				!isResuming &&
				!state.cancelled &&
				!skipClarityForGroundedAttachment &&
				// Let the answer model ask for missing details after the scoped read.
				!(
					(openingContextRead(input) || unscopedPlanning(input)) &&
					patched(CONTEXT_READ_PATCH)
				) &&
				!(
					input.allowContextDiscovery &&
					isPlainChatTurn(
						input,
						state.preloadedResources?.companyContext?.hint,
					) &&
					!input.policyContext &&
					canOfferDiscovery(input) &&
					((explicitFabricLookup(resolveIntentUserMessage(input)) &&
						patched("orch-stella-lookup-intake-v1")) ||
						(ticketStatusRequest(resolveIntentUserMessage(input)) &&
							patched(TICKET_STATUS_PATCH)) ||
						(!input.history?.length &&
							decisionRead(resolveIntentUserMessage(input)) &&
							patched(DECISION_READ_PATCH)))
				) &&
				// The activity would return immediately for this question. Preserve
				// its schedule when replaying a run started before this optimization.
				!(
					isPlainDefinitionTurn(
						input,
						state.preloadedResources?.companyContext?.hint,
					) && patched(STELLA_EXPLANATION_PATCH)
				)
			) {
				updateProgress("routing", "Checking request details...");
				// The prior turns MUST travel with the message. Each completed turn
				// ends its execution, so without them this gate re-evaluates from a
				// blank slate on later turns and re-asks what the user already answered
				// (Fizzy #2406). `input.history` is the same history planning and
				// iterative execution already consume — it was not handed
				// to the clarity check.
				// Without the attached project the gate read "this project" as
				// unresolved and asked which one (Fizzy #2040, F41).
				const clarityProjectContext = patched(
					"orchestrator-clarity-project-context-v1",
				)
					? attachedProjectContext
					: undefined;
				// Without the organization the gate read "our company" as
				// unresolved and asked which one, although the Advisor can search
				// the organization's company context (Fizzy #2719). The preload
				// built this line only for a member it offers company context to,
				// and only a run through the loop can search, as initialization's
				// hint requires too; the marker is asked only then, so other turns
				// record none. The line goes as the Advisor gets it, header and all.
				const companyContextHint =
					state.preloadedResources?.companyContext?.hint;
				const clarityOrganizationContext =
					companyContextHint &&
					usesIterativeExecution(input.executionMode) &&
					patched("orchestrator-clarity-organization-context-v1")
						? companyContextHint
						: undefined;
				const clarityMessage = fastAttachmentClarityGate
					? buildClarityUserMessage(input, state.enrichedMessage)
					: state.enrichedMessage || input.message;
				const clarity = await analyzeIntentClarityActivity({
					message: clarityMessage,
					...(isPlainChatTurn(input, companyContextHint)
						? { plainChat: true }
						: {}),
					conversationSummary: buildConversationSummary(
						input.history,
					),
					...(clarityOrganizationContext
						? { organizationContext: clarityOrganizationContext }
						: {}),
					...(clarityProjectContext
						? { projectContext: clarityProjectContext }
						: {}),
					userId: input.userId,
					organizationId: input.organizationId,
					...usageOriginFields(input),
					...turnScopeField(turnOptions),
				});
				if (
					clarity.needsClarification &&
					clarity.question &&
					!isCancelled()
				) {
					log.info("Up-front clarifying question raised", {
						executionId,
						optionCount: clarity.options?.length || 0,
					});
					state.pendingClarification = {
						clarificationId: `clarify-upfront-${executionId}`,
						question: clarity.question,
						options: clarity.options,
					};
					updateProgress(
						"planning",
						"Waiting for your answer to a clarifying question…",
					);
					const decision = await waitForClarification();
					state.pendingClarification = null;
					if (decision && !decision.dismissed && decision.answer) {
						const note = `\n\n[User clarification — ${clarity.question} → ${decision.answer}]`;
						state.enrichedMessage =
							(state.enrichedMessage || input.message) + note;
						state.journeyState.conversationHistory.push({
							role: "user",
							content: `Clarification — ${clarity.question}: ${decision.answer}`,
							timestamp: new Date().toISOString(),
						});
						state.journeyState.turnCount++;
					}
				}
			}
		}

		// ======================================================================
		// ITERATIVE EXECUTION: Use agent loop for most modes.
		// save_reuse requires upfront planning for trajectory replay.
		// weave requires upfront planning to load WeavePlan checkboxes,
		// execute steps in waves with Loom routing, and propagate Tapestry context.
		// ======================================================================
		const useIterativeExecution = usesIterativeExecution(
			input.executionMode,
		);

		if (useIterativeExecution) {
			log.info("Using iterative execution mode", {
				executionId,
				requestedMode: input.executionMode,
				maxIterations: modeConfig.maxIterations || 15,
				maxTotalTokens: modeConfig.maxTotalTokens || 100000,
			});

			const work = async () => {
				const early = await prepareExecution();
				if (early) {
					return { early };
				}
				const iterativeResult = await executeIterativePhase(
					state,
					input,
					modeConfig,
					altkConfig,
					updateProgress,
					waitForApproval,
					isCancelled,
					turnOptions,
				);
				return { iterativeResult };
			};
			const deadlineScope = deadline
				? new CancellationScope({
						cancellable: true,
						timeout: Math.max(1, deadline.stopAt - Date.now()),
					})
				: undefined;
			let result: Awaited<ReturnType<typeof work>>;
			try {
				result = await (deadlineScope
					? deadlineScope.run(work)
					: work());
			} catch (error) {
				// The root scope remains authoritative for Stop, including a Stop
				// received while deadline cancellation is being acknowledged.
				if (
					!deadlineScope?.consideredCancelled ||
					!deadline ||
					Date.now() < deadline.stopAt ||
					isCancelled() ||
					!isCancellationFailure(error)
				) {
					throw error;
				}
				result = {
					iterativeResult: await executeTimeLimitExit(
						state,
						input,
						updateProgress,
						isCancelled,
						turnOptions,
					),
				};
			}
			if (result.early) {
				return result.early;
			}
			const iterativeResult = result.iterativeResult;
			if (!iterativeResult) {
				throw new Error("Missing iterative result");
			}

			if (!iterativeResult.success) {
				if (isCancelled()) {
					state.status = "cancelled";
					exitReason = "cancelled";
					// A chat turn keeps whatever answer the phase had when the
					// cancel landed, as the turn's partial result.
					return buildWorkflowOutput(
						state,
						"cancelled",
						"Execution cancelled",
						turnOptions
							? iterativeResult.data?.finalResponse
							: undefined,
					);
				}
				state.status = "failed";
				exitReason = "failure";
				exitErrorMessage = iterativeResult.error;
				return buildWorkflowOutput(
					state,
					"failed",
					iterativeResult.error,
					undefined,
					iterativeResult.usageLimit,
				);
			}

			const finalResponse = iterativeResult.data?.finalResponse || "";

			// A stopped turn starts no further work — the completion phase
			// records memory and trajectories in a child workflow — and is
			// reported cancelled, not completed. Checked again after the
			// phase, which swallows its own failures (a cancel included).
			if (turnOptions && isCancelled()) {
				state.status = "cancelled";
				exitReason = "cancelled";
				return buildWorkflowOutput(
					state,
					"cancelled",
					"Execution cancelled",
					finalResponse,
				);
			}

			// Run completion phase for iterative mode (fire-and-forget child workflow)
			await executeCompletionPhase(
				state,
				input,
				modeConfig,
				altkConfig,
				finalResponse,
				updateProgress,
			);

			if (turnOptions && isCancelled()) {
				state.status = "cancelled";
				exitReason = "cancelled";
				return buildWorkflowOutput(
					state,
					"cancelled",
					"Execution cancelled",
					finalResponse,
				);
			}

			state.status = "completed";
			updateProgress("complete", "Execution completed successfully");
			exitReason = "success";

			return buildWorkflowOutput(
				state,
				"completed",
				undefined,
				finalResponse,
			);
		}

		const early = await prepareExecution();
		if (early) {
			return early;
		}

		// ======================================================================
		// UPFRONT MODE: Phase 2 - Planning (skipped on continueAsNew resume)
		// ======================================================================
		if (!isResuming) {
			const planResult = await executePlanningPhase(
				state,
				input,
				modeConfig,
				updateProgress,
				waitForApproval,
				turnOptions,
			);

			// A Stop during planning is a cancelled turn, not a failed one:
			// checked before the phase's failure is reported.
			if (turnOptions && isCancelled()) {
				state.status = "cancelled";
				exitReason = "cancelled";
				return buildWorkflowOutput(
					state,
					"cancelled",
					"Execution cancelled",
				);
			}
			if (!planResult.success) {
				state.status = "failed";
				exitReason = "failure";
				exitErrorMessage = planResult.error;
				return buildWorkflowOutput(state, "failed", planResult.error);
			}

			// Check for trajectory replay
			if (
				planResult.data?.replayTrajectory &&
				!planResult.shouldContinue
			) {
				exitReason = "success";
				const replayed = await replayTrajectory(
					state,
					input,
					planResult.data.replayTrajectory,
					turnOptions,
				);
				if (turnOptions && isCancelled()) {
					state.status = "cancelled";
					exitReason = "cancelled";
					return buildWorkflowOutput(
						state,
						"cancelled",
						"Execution cancelled",
						replayed.response,
					);
				}
				return replayed;
			}

			// Update state with planning results
			// biome-ignore lint/style/noNonNullAssertion: planResult.success guarantees data is defined
			state.taskPlan = planResult.data!.taskPlan;
			// biome-ignore lint/style/noNonNullAssertion: planResult.success guarantees data is defined
			state.routingDecision = planResult.data!.routingDecision;
		} else {
			log.info("Resumed from continueAsNew — skipping planning phase", {
				executionId: state.executionId,
				taskPlanSteps: state.taskPlan?.steps?.length ?? 0,
				completedSteps: state.stepResults?.length ?? 0,
			});
		}

		// ======================================================================
		// UPFRONT MODE: Per-step intent clarification (HITL). After planning,
		// before execution, ask ONE clarifying question for each plan step whose
		// intent is materially ambiguous — the answer is folded into that step's
		// instruction so it executes correctly. Sibling of the up-front (pre-planning)
		// clarification: same fail-safe activity, same pause machinery, same card
		// (stepId-scoped; the frontend already renders pendingClarification with a
		// stepId). Only the upfront-planning modes (save_reuse / weave) reach here
		// — iterative modes returned above, where the agent asks inline instead.
		//
		// Replay/cost notes:
		//   • `patched()` REQUIRED (adds activity calls + condition() pauses to the
		//     command stream) — called FIRST so the marker records uniformly even
		//     when the surface check is false. In-flight pre-patch executions skip
		//     the whole block and replay deterministically.
		//   • Scoped to the Loom surface; skipped on continueAsNew resume (steps
		//     were already clarified on the first run, with answers carried in the
		//     plan).
		//   • Clarity checks run in PARALLEL (each independently fail-safe, never
		//     throws/blocks) so latency is one round-trip, not N; only genuinely
		//     ambiguous steps then pause serially. Each check sees the up-front
		//     answer via `enrichedMessage`, so it won't re-ask what was settled.
		// ======================================================================
		const perStepClarificationEnabled =
			patched("orchestrator-per-step-clarification-v1") &&
			input.surface === "loom-orchestrator";
		if (
			perStepClarificationEnabled &&
			!isResuming &&
			!state.cancelled &&
			state.taskPlan?.steps &&
			state.taskPlan.steps.length > 0
		) {
			const steps = state.taskPlan.steps;
			// Prior turns + the current (already clarification-enriched)
			// request, rendered once and shared by every step's check — same
			// blindness as the up-front gate, same fix (Fizzy #2406). Hoisted
			// out of the map so a plan with N steps renders it once, not N
			// times.
			const stepConversationSummary = buildConversationSummary([
				...(input.history ?? []),
				{
					role: "user",
					content: state.enrichedMessage || input.message,
				},
			]);
			const stepProjectContext = patched(
				"orchestrator-clarity-project-context-v1",
			)
				? attachedProjectContext
				: undefined;
			// A chat turn's checks carry its scope (their model requests are
			// checked against the turn record), a stop is rethrown rather than
			// read as "no clarification needed", and the fan-out settles
			// before a stop leaves it. Without a turn: exactly as before.
			const clarities = await settleAllForTurn(
				steps.map(async (step) => {
					try {
						return await analyzeIntentClarityActivity({
							message: step.description,
							conversationSummary: stepConversationSummary,
							...(stepProjectContext
								? { projectContext: stepProjectContext }
								: {}),
							userId: input.userId,
							organizationId: input.organizationId,
							...usageOriginFields(input),
							...turnScopeField(turnOptions),
						});
					} catch (error) {
						rethrowTurnStop(error, turnOptions);
						// Fail-open: a clarity-check failure must never block or
						// fail the run. (The activity is already fail-safe; this
						// also catches a proxy-level activity timeout.)
						return { needsClarification: false as const };
					}
				}),
				turnOptions,
			);
			for (let i = 0; i < steps.length; i++) {
				if (isCancelled()) {
					break;
				}
				const clarity = clarities[i];
				const step = steps[i];
				if (!clarity?.needsClarification || !clarity.question) {
					continue;
				}
				log.info("Per-step clarifying question raised", {
					executionId,
					stepId: step.id,
					optionCount: clarity.options?.length || 0,
				});
				state.pendingClarification = {
					clarificationId: `clarify-step-${step.id}`,
					stepId: step.id,
					question: clarity.question,
					options: clarity.options,
				};
				updateProgress(
					"planning",
					`Waiting for your answer about: ${step.description}`,
				);
				const decision = await waitForClarification();
				state.pendingClarification = null;
				if (decision && !decision.dismissed && decision.answer) {
					// Record in the journey transcript first (with the original
					// step text), then fold the answer into the step's
					// instruction so its executor acts on it. Appending to
					// `description` is the channel every handler type tolerates:
					// agent handlers build their prompt from it; tool/MCP
					// handlers act on `inputs` and simply ignore the extra note
					// (no spurious tool args). Low pollution risk — the
					// description is an instruction, not a literal output.
					state.journeyState.conversationHistory.push({
						role: "user",
						content: `Clarification for step "${step.description}" — ${clarity.question}: ${decision.answer}`,
						timestamp: new Date().toISOString(),
					});
					state.journeyState.turnCount++;
					step.description = `${step.description}\n\nUser clarification — ${clarity.question}: ${decision.answer}`;
				}
			}
		}

		// ======================================================================
		// UPFRONT MODE: Phase 3 - Execution
		// ======================================================================
		const execResult = await executeExecutionPhase(
			state,
			input,
			modeConfig,
			altkConfig,
			updateProgress,
			waitForApproval,
			isCancelled,
			turnOptions,
		);

		// A stopped chat turn is reported cancelled, whatever the phase made
		// of it (a declined-step summary, an abort, an answer it finished as
		// the Stop landed), and starts no completion work.
		if (turnOptions && isCancelled()) {
			state.status = "cancelled";
			exitReason = "cancelled";
			return buildWorkflowOutput(
				state,
				"cancelled",
				"Execution cancelled",
			);
		}

		// Handle auth required case - workflow pauses waiting for user authorization
		const execData = execResult.data as
			| {
					finalResponse: string;
					authRequired?: { configId: string; serverName: string };
			  }
			| undefined;

		if (execData?.authRequired) {
			log.info("Workflow paused - OAuth authorization required", {
				configId: execData.authRequired.configId,
				serverName: execData.authRequired.serverName,
			});
			state.status = "awaiting_approval"; // Use existing status for consistency
			exitReason = "oauth_blocked";

			return {
				executionId: state.executionId,
				status: "awaiting_auth",
				response: execData.finalResponse,
				taskPlan: state.taskPlan ?? undefined,
				routingDecision: state.routingDecision ?? undefined,
				toolCalls: state.toolCalls.map((call) => ({
					...call,
					result: recordedResultForPresentation(
						call.name,
						call.result,
						state.advisorResultReadsEnabled,
					),
				})),
				variables: state.variables,
				totalDurationMs: Date.now() - state.startTime,
				stepResults: state.stepResults,
				blockedOnAuth: {
					configId: execData.authRequired.configId,
					serverName: execData.authRequired.serverName,
					stepId: state.currentProgress?.currentStep?.id,
				},
			};
		}

		if (!execResult.success && !execData) {
			// `isCancelled()` is `state.cancelled` for a run with no turn.
			if (isCancelled()) {
				state.status = "cancelled";
				exitReason = "cancelled";
				return buildWorkflowOutput(
					state,
					"cancelled",
					"Execution cancelled",
				);
			}
			state.status = "failed";
			exitReason = "failure";
			exitErrorMessage = execResult.error;
			return buildWorkflowOutput(state, "failed", execResult.error);
		}

		const finalResponse = execData?.finalResponse || "";

		// ======================================================================
		// Phase 4: Completion
		// ======================================================================
		// Run completion phase (fire-and-forget child workflow)
		await executeCompletionPhase(
			state,
			input,
			modeConfig,
			altkConfig,
			finalResponse,
			updateProgress,
		);

		if (turnOptions && isCancelled()) {
			state.status = "cancelled";
			exitReason = "cancelled";
			return buildWorkflowOutput(
				state,
				"cancelled",
				"Execution cancelled",
				finalResponse,
			);
		}

		// ======================================================================
		// Build Final Output
		// ======================================================================
		state.status = "completed";
		updateProgress("complete", "Execution completed successfully");
		exitReason = "success";

		return buildWorkflowOutput(
			state,
			"completed",
			undefined,
			finalResponse,
		);
	} catch (error) {
		// A chat turn that was stopped ends with a domain result of status
		// "cancelled", and the Temporal execution COMPLETES: the workflow
		// returns normally after a cancel rather than rethrowing it, so the
		// stream route and the turn record both read the outcome from the
		// result. This is the contract the starters rely on.
		if (turnOptions) {
			const refusal = turnNotDispatchableReason(error);
			if (refusal) {
				turn.stop = refusal;
			}
			if (isCancellationFailure(error) || isCancelled()) {
				state.status = "cancelled";
				exitReason = "cancelled";
				log.info("Orchestrator turn stopped", {
					executionId,
					refusal,
				});
				return buildWorkflowOutput(
					state,
					"cancelled",
					"Execution cancelled",
				);
			}
			if (refusal) {
				// scope_mismatch / terminal: the turn record says this run
				// may not continue. A failure, not a user stop.
				state.status = "failed";
				exitReason = "failure";
				exitErrorMessage = `The turn could not continue (${refusal})`;
				log.error("Orchestrator turn refused dispatch", {
					executionId,
					refusal,
				});
				return buildWorkflowOutput(state, "failed", exitErrorMessage);
			}
			if (
				turnOptions.turnScope?.budgetContractVersion !== undefined &&
				isTurnBudgetExhausted(error)
			) {
				// The token ledger refused a request outside the iterative
				// loop's own budget exit (initialization, the Planner): no
				// conversation to synthesize from, so the turn answers with
				// the static summary of what it did, and ends LIMITED.
				recordTurnBudgetStop(
					state,
					ledgerSnapshotFromRefusal(error),
					"finalization_unavailable",
				);
				state.status = "completed";
				exitReason = "success";
				log.warn("Orchestrator turn used its token allowance", {
					executionId,
				});
				return buildWorkflowOutput(
					state,
					"completed",
					undefined,
					summarizeAccomplishments(state, {
						includeFindings: true,
						tokenAllowance: true,
					}),
				);
			}
		}
		state.status = "failed";
		// `exitReason` stays `"exception"` (its default) for unhandled
		// throws — gives operators a visible signal in the audit log
		// distinct from the deliberate `"failure"` returns.
		const errorMessage = orchestratorErrorMessage(error);
		exitErrorMessage = errorMessage;
		log.error("Orchestrator workflow failed", { error: errorMessage });
		return buildWorkflowOutput(state, "failed", errorMessage);
	} finally {
		if (input.turnId && usesIterativeExecution(input.executionMode)) {
			recordAdvisorTurnSummary(state);
		}
		// Only Weave-mode runs create a Background Agent sandbox — every
		// other executionMode (direct-chat, code-gen, retrieval, etc.)
		// would just emit an empty `terminated_on_exit` audit row, which
		// is pure noise at scale. Gate the cleanup activity on the mode
		// that actually owns a session.
		// `patched()` is required because the cleanup activity was added in
		// PR #1243 — pre-#1243 histories don't have the ActivityTaskScheduled
		// event in this position, so replaying them under post-#1243 code
		// produces a nondeterminism error
		// ("Activity machine does not handle this event:
		// HistoryEvent(id: N, WorkflowExecutionCompleted)"). The patch
		// marker is recorded in NEW histories only — pre-#1243 histories
		// replay deterministically by skipping the cleanup branch, while
		// new runs always execute it. Patch id is intentionally workflow-
		// scoped: never reuse or rename.
		if (
			input.executionMode === "weave" &&
			patched("weave-cleanup-on-exit-v1")
		) {
			// Always tear down the Weave control-plane session. Wrapped in
			// `CancellationScope.nonCancellable` so the activity still
			// runs when the workflow itself was cancelled — Temporal
			// otherwise rejects new activity calls in a cancelled scope.
			const sandboxSessionId =
				(state.variables["weave.sandboxSessionId"]?.value as
					| string
					| null
					| undefined) ?? null;
			await CancellationScope.nonCancellable(async () => {
				await cleanupWeaveResourcesActivity({
					sessionId: sandboxSessionId,
					provider:
						input.weaveImplementationProvider ??
						"BACKGROUND_AGENTS",
					userId: input.userId,
					organizationId: input.organizationId ?? null,
					weaveExecutionId: input.weaveExecutionId ?? null,
					exitReason,
					errorMessage: exitErrorMessage ?? null,
					workflowId: workflowInfo().workflowId,
					runDurationMs: Date.now() - workflowStartedAtMs,
				});
			});
		}
	}
}

/**
 * Replay a saved trajectory
 */
async function replayTrajectory(
	state: WorkflowState,
	input: OrchestratorWorkflowInput,
	trajectory: any,
	turn?: IterativeTurnOptions,
): Promise<OrchestratorWorkflowOutput> {
	log.info("Replaying trajectory", { trajectoryId: trajectory.id });

	const replayToolCalls: OrchestratorWorkflowOutput["toolCalls"] = [];
	let replayResponse = "";

	for (const step of trajectory.steps) {
		if (state.cancelled) {
			return buildWorkflowOutput(
				state,
				"cancelled",
				"Execution cancelled",
			);
		}

		try {
			const toolInput = {
				toolName: step.toolName || "unknown",
				args: step.input as Record<string, unknown>,
				userId: input.userId,
				organizationId: input.organizationId,
				projectId: input.projectId,
			};
			// A chat turn's replayed tool call carries its scope and waits for
			// a cancelled call to acknowledge; a run with no turn schedules
			// exactly the call it always did.
			const result = turn?.turnScope
				? await turnLongRunningActivities.executeMcpTool({
						...toolInput,
						...turnScopeField(turn),
					})
				: await longRunningActivities.executeMcpTool(toolInput);

			replayToolCalls.push({
				id: `replay-${step.stepId}`,
				name: step.toolName || "unknown",
				args: step.input,
				result: result.output,
				status: "success",
				durationMs: result.durationMs,
			});

			if (typeof result.output === "string") {
				replayResponse += `${result.output}\n`;
			}
		} catch (error) {
			// A stop ends the replay; it is not a failed step to skip.
			rethrowTurnStop(error, turn);
			log.warn("Trajectory replay step failed, continuing", {
				stepId: step.stepId,
				error: error instanceof Error ? error.message : "Unknown",
			});
		}
	}

	return {
		executionId: state.executionId,
		status: "completed",
		response: replayResponse.trim() || "Trajectory replayed successfully",
		toolCalls: replayToolCalls,
		variables: state.variables,
		trajectory,
		totalDurationMs: Date.now() - state.startTime,
	};
}

export * from "./context-manager";
export * from "./orchestrator-config";
export * from "./risk-assessment";
// Re-export types and utilities
export * from "./types";
