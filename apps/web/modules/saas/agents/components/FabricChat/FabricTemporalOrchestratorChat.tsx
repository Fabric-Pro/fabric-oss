"use client";

import { LiveAnnouncerRegion } from "@saas/shared/components/LiveAnnouncer";
import { sharedDocumentChat } from "./orchestrator/shared-document-chat";
import { chatStarters } from "./shared/ChatWelcome";
import { chatSelectionOptions } from "./shared/chat-model-options";
import { StellaPrompt, StellaReplyLabel } from "./shared/StellaPrompt";
import { useComposerGlide } from "./shared/use-composer-glide";
import { useStellaDraft } from "./shared/use-stella-draft";

/**
 * FabricTemporalOrchestratorChat - Temporal-based orchestrator chat component
 *
 * This component uses the durable Temporal orchestrator workflow for:
 * - Multi-agent task execution
 * - HITL approval flows
 * - Task plan visualization
 * - Progress tracking
 *
 * Based on CUGA architecture with Fabric-specific enhancements.
 */

import type { TaskPlan } from "@repo/temporal";
import {
	AI_CHAT_IMAGE_MIME_TYPES,
	AI_CHAT_SERVER_ALLOWED_EXTENSIONS,
	AI_CHAT_SERVER_ONLY_MIME_TYPES,
	buildAiChatAcceptAttribute,
	buildAiChatAttachmentEntry,
	DEFAULT_AI_CHAT_MAX_FILE_BYTES,
	DEFAULT_AI_CHAT_MIME_ALLOWLIST,
	isClientRenderableAiChatImage,
} from "@repo/utils/ai-chat-attachment";
import { hasTutorQuestion } from "@repo/utils/socratic-tutor";
import { guideActions, guideCheckpoint } from "@repo/utils/stella-guide";
import { useOptionalFabricAgentLauncher } from "@saas/agents/components/FabricAgentLauncher";
import { AgentVersionIdentity } from "@saas/agents/components/FabricChat/shared/AgentVersionIdentity";
import {
	chatPlanModel,
	getSelectedAgentInstanceId,
	planModelPick,
	selectionForConversation,
} from "@saas/agents/components/FabricChat/shared/agent-selection";
import { StoppedIndicator } from "@saas/agents/components/StoppedIndicator";
import { useMultiAgentChat } from "@saas/agents/hooks/useMultiAgentChat";
import { useStableHandlers } from "@saas/agents/hooks/useStableHandlers";
import { getConversationPlanModel } from "@saas/agents/lib/direct-chat-tools";
import { multiAgentExecutionFields } from "@saas/agents/lib/multi-agent-turn";
import { LimitBanner } from "@saas/ai/components/shared/LimitBanner";
import { useSession } from "@saas/auth/hooks/use-session";
import type { FrameToolResult } from "@saas/frames/lib/frame-result";
import { useActiveOrganization } from "@saas/organizations/hooks/use-active-organization";
// F2 (spec § 8.1 / § 22.1) — chat → editor auto-insert button. Rendered
// as a sibling below each `<McpAppFrame>` for successful Excalidraw
// `create_view` tool results. Loom has no on-page editor, so the
// resolver falls to the picker path (spec FR-7) — that's handled by
// `ChatMessageInsertDiagramButton` itself; we only need to wire the
// chat-scope and per-tool-call envelope here.
import { ChatMessageInsertDiagramButton } from "@saas/projects/components/excalidraw-auto-insert/ChatMessageInsertDiagramButton";
import { deriveDiagramTitle } from "@saas/projects/components/excalidraw-auto-insert/deriveDiagramTitle";
import { useActiveTipTapEditor } from "@saas/projects/components/excalidraw-auto-insert/useActiveTipTapEditor";
import {
	type ChatScope,
	useChatScopedProjectFromOrchestratorStream,
} from "@saas/projects/components/excalidraw-auto-insert/useChatScopedProject";
import type { InsertDiagramToolResult } from "@saas/projects/components/excalidraw-auto-insert/useInsertDiagramAction";
import { prepareImageForAi } from "@saas/projects/lib/image-upload-utils";
import { ClarifyingQuestionCard } from "@saas/shared/components/copilot/ClarifyingQuestionCard";
import { CopilotSidebarAttachments } from "@saas/shared/components/copilot/CopilotSidebarAttachments";
import type { AttachedFile as CopilotAttachedFile } from "@saas/shared/components/copilot/use-copilot-document-upload";
import { RobotIcon } from "@saas/shared/components/icons/RobotIcon";
import { orpcClient } from "@shared/lib/orpc-client";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@ui/components/badge";
import { Button } from "@ui/components/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@ui/components/collapsible";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@ui/components/tooltip";
import { cn } from "@ui/lib";
import { formatDistanceToNow } from "date-fns";
import {
	AlertCircle,
	CheckCircle2,
	ChevronLeft,
	ChevronRight,
	Loader2,
	NotebookPen,
	ScrollText,
	Search,
	SquareCheckBig,
	Wrench,
	XIcon,
} from "lucide-react";
import Image from "next/image";
import { useTranslations } from "next-intl";
import {
	type ChangeEvent,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import { aiUsageLimitPausedText } from "../../../../../app/api/agents/fabric-ai/stream/ai-usage-limit-paused-message";
// AI Elements for consistent UI rendering
import {
	Conversation,
	ConversationContent,
	ConversationScrollButton,
} from "../../../../../components/ai-elements/conversation";
import {
	McpAppFrame,
	prefetchMcpAppHtml,
} from "../../../../../components/ai-elements/McpAppFrame";
import { extractCheckpointId } from "../../../../../components/ai-elements/mcp-scene-utils";
import {
	Message,
	MessageContent,
} from "../../../../../components/ai-elements/message";
import {
	Plan,
	type PlanStep,
	type PlanStepStatus,
} from "../../../../../components/ai-elements/plan";
import {
	Reasoning,
	ReasoningContent,
	ReasoningTrigger,
} from "../../../../../components/ai-elements/reasoning";
import { generateMessageId } from "../../hooks/useConversationHistory";
import { useEscToStopOrClose } from "../../hooks/useEscToStopOrClose";
import { useOrchestratorChatStream } from "../../hooks/useOrchestratorChatStream";
import {
	createExecutionRecord,
	type OrchestratorExecution,
	useOrchestratorConversation,
} from "../../hooks/useOrchestratorConversation";
import { useRemoveConversationProject } from "../../hooks/useRemoveConversationProject";
import {
	describeImageUploadFailure,
	ImageUploadError,
	shapePastedImageForAi,
} from "../../lib/chat-image-upload";
import { parseTurnTruncation } from "../../lib/chat-turn-truncation";
import { parseChatGptPlanApiBilling } from "../../lib/chatgpt-plan-api-billing";
import {
	clarificationOf,
	formatClarificationTurn,
	parseClarificationTurn,
} from "../../lib/clarification-turns";
import { readPersistedModel } from "../../lib/direct-chat-history";
import { getSelectedOrchestratorToolIds } from "../../lib/orchestrator-conversation-tools";
import { refreshAfterAgentWrites } from "../../lib/refresh-after-agent-writes";
import {
	budgetStopToShow,
	parseTurnBudgetStop,
} from "../../lib/turn-budget-stop";
// CUGA-specific components
import { type CugaExecutionState, CugaExecutionView } from "../cuga";
import { buildArtifactSources } from "./artifact-sources";
import { CarriedOverContextBanner } from "./CarriedOverContextBanner";
import { ContextCompactionNotice } from "./ContextCompactionNotice";
import { ConversationHandoffCard } from "./ConversationHandoffCard";
import { ConversationToolPicker } from "./ConversationToolPicker";
import { isChartArtifact } from "./cards/chart-artifact";
import { DeferredChartCard as ChartCard } from "./cards/DeferredChartCard";
import {
	MultiAgentPickBadges,
	MultiAgentTurnRow,
} from "./multi-agent/MultiAgentTurnRow";
// Extracted orchestrator components
import {
	ActiveContextIndicator,
	AGENT_DISPLAY_INFO,
	// Artifacts panel
	ArtifactsPanel,
	ArtifactsPanelTrigger,
	type CompletedExecution,
	// Connection dialog for MCP servers
	ConnectionRequiredDialog,
	type DocumentArtifact,
	type FabricTemporalOrchestratorChatProps,
	getToolInputSummary,
	hasDocumentArtifacts,
	// Memory panel
	MemoryPanel,
	MemoryPanelTrigger,
	// Phase indicator for sticky status display
	PhaseIndicator,
	// Planning transparency & visualization
	REASONING_TO_EXECUTION,
	type TemporalOrchestratorActivityState,
} from "./orchestrator";
import { ApprovalPanel } from "./orchestrator/ApprovalPanel";
import {
	selectLiveStoppedAssistantMessages,
	selectLiveUserMessages,
	selectUnpersistedHistory,
	stoppedAnswerText,
	turnQuestionMessageId,
} from "./orchestrator/live-user-messages";
import {
	latestGeneratedImagePath,
	selectTurnImagePaths,
	uploadTurnImagesAsDocuments,
} from "./orchestrator/turn-images";
import {
	AgentModelPicker,
	ChatInput,
	ChatWelcome,
	getLatestSuccessfulFrameFromGroups,
	getLatestSuccessfulFrameToolResult,
	InteractiveContentPanel,
	type SelectedAgent,
	type ToolCallItem,
	ToolCallList,
} from "./shared";
import { AnsweredClarification } from "./shared/AnsweredClarification";
import { ApiBillingNotice } from "./shared/ApiBillingNotice";
import { hasActiveContext } from "./shared/active-context";
import { ChatComposerHeader } from "./shared/ChatComposerHeader";
import { ChatFailureNotice } from "./shared/ChatFailureNotice";
import { ChatRestoreLoading } from "./shared/ChatRestoreLoading";
import { DrawerSuggestions } from "./shared/DrawerWelcome";
import { MemoizedRow } from "./shared/MemoizedRow";
import { StellaReplyFooter } from "./shared/StellaReplyFooter";
import { StellaResponse as Response } from "./shared/StellaResponse";
import { StellaSources } from "./shared/StellaSources";
import { TruncationNotice } from "./shared/TruncationNotice";
import { toToolCallItems } from "./shared/tool-call-items";
import { useProviderPickStatus } from "./shared/use-provider-pick-status";

// Re-export types for external consumers
export type { TemporalOrchestratorActivityState };

/** Convert a storage path to a proxy URL, or pass through if already a URL.
 *  Includes orgId for XOR tenant isolation when in organization context. */
function storagePathToProxyUrl(
	pathOrUrl: string,
	organizationId?: string | null,
): string {
	if (pathOrUrl.startsWith("http://") || pathOrUrl.startsWith("https://")) {
		return pathOrUrl;
	}
	const orgParam = organizationId
		? `&orgId=${encodeURIComponent(organizationId)}`
		: "";
	return `/api/storage/image?path=${encodeURIComponent(pathOrUrl)}${orgParam}`;
}

const ASSISTANT_RESPONSE_SHELL_CLASSNAME = "text-sm leading-6 text-foreground";

function sameToolSelection(
	stored: string[] | null,
	selected: string[] | null,
): boolean {
	if (stored === null || selected === null) {
		return stored === selected;
	}
	if (stored.length !== selected.length) {
		return false;
	}
	const storedIds = new Set(stored);
	return selected.every((id) => storedIds.has(id));
}

// Only expose a saved answer to the clipboard when it also appears in
// the transcript. A tool-only step can contain internal intermediate text.
function showsSavedAnswer(execution: CompletedExecution) {
	return Boolean(
		(!execution.error || execution.terminalStatus) &&
			execution.response &&
			!execution.stepResults.some(
				(step) => step.response === execution.response,
			) &&
			(execution.terminalStatus ||
				execution.recoveredFromTurn ||
				(execution.additionalResponses?.length ?? 0) > 0 ||
				(!execution.stepResults.some((s) => s.response) &&
					!hasDocumentArtifacts(execution.stepResults))),
	);
}

function stripPersistedAssistantLabelPrefix(content?: string): string {
	if (!content) {
		return "";
	}

	return content.replace(/^\[[^\]]+\]:\s*/, "");
}

/**
 * Composer-collected document record. The shared `CopilotAttachedFile` carries
 * the upload status + extraction outcome (so a chip can show a truncated or
 * unreadable read); `contextEntry` is the one local addition — the finished
 * attachment envelope for this file (built by the shared builder), held on the
 * record so removing the chip removes its content too. Mirrors Loom Direct's
 * `AttachedFile`.
 */
type AttachedFile = CopilotAttachedFile & {
	contextEntry?: string;
};

/**
 * What the Orchestrator paperclip advertises — documents plus the full image
 * set including TIFF, derived from the shared vocabulary rather than written
 * out (the accept vs. validate rule: one source for both). Identical to Loom
 * Direct's `LOOM_FILE_ACCEPT`; Loom runs no canvas compression step, so it
 * advertises the server-only image types too.
 */
const LOOM_ORCHESTRATOR_FILE_ACCEPT = buildAiChatAcceptAttribute([
	...AI_CHAT_IMAGE_MIME_TYPES,
	...AI_CHAT_SERVER_ONLY_MIME_TYPES,
]);

/** Stable, so the memoized tool rows are not re-rendered by a new lambda. */
function orchestratorToolInputSummary(args: unknown): string | undefined {
	return getToolInputSummary(args as Record<string, unknown>);
}

export function FabricTemporalOrchestratorChat({
	organizationId,
	frameLaunchContext,
	reasoningMode,
	executionModeOverride,
	welcomeMode = "default",
	lockConversationToolPicker = false,
	activeConversation,
	activeConversationId,
	onConversationSaved,
	onConversationCreated,
	enabledToolIds = null,
	enabledAgentIds = null,
	enabledFabricToolIds = null,
	enabledIntegrationIds = null,
	prioritizedToolIds,
	prioritizedAgentIds,
	prioritizedMcpConfigIds,
	prioritizedIntegrationIds,
	onToolPrioritize,
	onAgentPrioritize,
	onMcpPrioritize,
	onIntegrationPrioritize,
	onActivityChange,
	onUsageChange: _onUsageChange, // TODO: Implement usage tracking for Temporal orchestrator
	agentId: _agentId = "fabric-ai",
	agentName: _agentName = "Stella",
	agentDescription:
		_agentDescription = "Durable multi-agent orchestration powered by Temporal.",
	attachedWorkspaceIds,
	attachedDocumentIds,
	attachedProjectId: propAttachedProjectId,
	onProjectRemove,
	systemPrompt,
	instanceId,
	showAgentPicker = false,
	agentPickerCatalog = "models",
	multiAgentOffered = false,
	starterMessages: agentStarterMessages,
	initialInput,
	autoSendPrompt,
	onAutoSendConsumed,
	initialAttachedDocuments,
	onDraftChange,
	onAttachmentsChange,
	sessionTemplates,
	onSessionTemplatesChange,
	onEscClose,
	onStreamingChange,
	compactMode = false,
	drawerStart,
	showToolPicker = true,
	telemetrySurface,
	recentConversation = null,
	onResumeConversation,
	documentChatId: externalDocumentChatId,
	onDocumentChatCreated,
	advisorOrigin = false,
}: FabricTemporalOrchestratorChatProps) {
	const { user } = useSession();
	const tooltipT = useTranslations("tooltips.agents");
	const briefT = useTranslations("contextBrief");
	const userAvatarSrc = user?.image ?? "";
	const userDisplayName = user?.name ?? user?.email ?? "Me";
	const { activeOrganization, isOrganizationAdmin } = useActiveOrganization();
	const canManageBilling = activeOrganization ? isOrganizationAdmin : true;
	const organizationSlug = activeOrganization?.slug ?? null;

	const localImagePreviews = useRef(new Map<string, string>());
	const ownedPreviewUrls = useRef(new Set<string>());
	const previewGeneration = useRef(0);
	const [pendingImagePreviews, setPendingImagePreviews] = useState<string[]>(
		[],
	);
	const releaseImagePreviews = useCallback(() => {
		previewGeneration.current += 1;
		for (const url of ownedPreviewUrls.current) {
			URL.revokeObjectURL(url);
		}
		ownedPreviewUrls.current.clear();
		localImagePreviews.current.clear();
	}, []);
	useEffect(() => releaseImagePreviews, [releaseImagePreviews]);
	const createImagePreview = useCallback((file: File) => {
		const url = URL.createObjectURL(file);
		ownedPreviewUrls.current.add(url);
		return url;
	}, []);
	const thumbnailUrl = (path: string, orgId?: string) =>
		localImagePreviews.current.get(path) ??
		storagePathToProxyUrl(path, orgId);
	const [pendingSend, setPendingSend] = useState<string | null>(null);
	const preparingSendRef = useRef(false);
	const queryClient = useQueryClient();
	const {
		input,
		setInput,
		notes,
		editNotes,
		starter,
		evidence,
		isMeetingStarter,
	} = useStellaDraft(initialInput, activeConversationId);
	const [completedExecutions, setCompletedExecutions] = useState<
		CompletedExecution[]
	>([]);
	// Template mention state
	const [templateInstructions, setTemplateInstructions] = useState<
		string | null
	>(null);
	const [templateIntegrationIds, setTemplateIntegrationIds] = useState<
		string[]
	>([]);
	const [templateMcpConfigIds, setTemplateMcpConfigIds] = useState<string[]>(
		[],
	);
	const [templateFabricToolIds, setTemplateFabricToolIds] = useState<
		string[]
	>([]);
	const [conversationId, setConversationId] = useState<string | null>(
		activeConversationId || null,
	);
	// Track attached project ID for project context retrieval
	const [attachedProjectId, setAttachedProjectId] = useState<string | null>(
		propAttachedProjectId ?? null,
	);
	// Track if component has mounted (for hydration-safe rendering)
	const [hasMounted, setHasMounted] = useState(false);
	const [activeFrame, setActiveFrame] = useState<FrameToolResult | null>(
		null,
	);
	const [lastFrame, setLastFrame] = useState<FrameToolResult | null>(null);
	const lastAutoOpenedFrameIdRef = useRef<string | null>(null);

	const openFrame = useCallback((frame: FrameToolResult | null) => {
		setActiveFrame(frame);
		if (frame) {
			setLastFrame(frame);
		}
	}, []);
	// Artifacts panel state
	const [isArtifactsPanelOpen, setIsArtifactsPanelOpen] = useState(false);
	// Memory panel state
	const [isMemoryPanelOpen, setIsMemoryPanelOpen] = useState(false);
	// Connection required dialog state
	const [isConnectionDialogOpen, setIsConnectionDialogOpen] = useState(false);
	const [conversationToolPickerOpen, setConversationToolPickerOpen] =
		useState(false);
	const [selectedConversationMcpIds, setSelectedConversationMcpIds] =
		useState<string[] | null>(null);
	// Store pending message to retry after connection
	const pendingMessageRef = useRef<string | null>(null);
	const lastStepRef = useRef<HTMLDivElement>(null);
	const inputRef = useRef<HTMLTextAreaElement>(null);

	// Image lightbox state
	const [lightboxImageUrl, setLightboxImageUrl] = useState<string | null>(
		null,
	);
	useEffect(() => {
		if (!lightboxImageUrl) {
			return;
		}
		const handler = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				setLightboxImageUrl(null);
			}
		};
		document.addEventListener("keydown", handler);
		return () => document.removeEventListener("keydown", handler);
	}, [lightboxImageUrl]);

	// Image attachment state
	const [attachedImages, setAttachedImages] = useState<
		Array<{
			id: string;
			file: File;
			name: string;
			previewUrl: string;
			uploadedUrl?: string;
			/** S3 storage path - used for stable proxy URLs and passed to workflows */
			storagePath?: string;
			status: "pending" | "uploading" | "ready" | "error";
		}>
	>([]);
	// Document attachment state — a separate queue from images. Images feed the
	// multimodal-vision pipeline (upload-image → storagePath); documents feed
	// RAG + inline extracted text (createUploadUrl → process). One paperclip
	// fills both, split by MIME on selection.
	const [attachedDocuments, setAttachedDocuments] = useState<AttachedFile[]>(
		() => initialAttachedDocuments ?? [],
	);
	// Lifted for Expand (#2040): the drawer keeps the latest values in refs
	// and hands them to the full page only when the user expands.
	const onDraftChangeRef = useRef(onDraftChange);
	onDraftChangeRef.current = onDraftChange;
	const onAttachmentsChangeRef = useRef(onAttachmentsChange);
	onAttachmentsChangeRef.current = onAttachmentsChange;
	useEffect(() => {
		onDraftChangeRef.current?.(input);
	}, [input]);
	useEffect(() => {
		onAttachmentsChangeRef.current?.(attachedDocuments);
	}, [attachedDocuments]);
	// Chat ID that documents are stored under, for RAG retrieval across
	// follow-ups. Assigned by `createUploadUrl` on the first upload.
	const [currentDocumentChatId, setCurrentDocumentChatId] = useState<
		string | null
	>(null);
	// One hidden input behind the paperclip; `accept` offers images + documents.
	const fileInputRef = useRef<HTMLInputElement>(null);

	// Adopt the document chat a restored conversation was saved with, so
	// follow-up uploads land beside the earlier ones.
	useEffect(() => {
		if (
			externalDocumentChatId &&
			externalDocumentChatId !== currentDocumentChatId
		) {
			setCurrentDocumentChatId(externalDocumentChatId);
		}
	}, [externalDocumentChatId, currentDocumentChatId]);

	// A first upload creates the document chat; the page shows its files.
	const onDocumentChatCreatedRef = useRef(onDocumentChatCreated);
	onDocumentChatCreatedRef.current = onDocumentChatCreated;
	const adoptDocumentChat = useCallback((chatId: string) => {
		setCurrentDocumentChatId(chatId);
		onDocumentChatCreatedRef.current?.(chatId);
	}, []);

	// Set mounted state after hydration
	useEffect(() => {
		setHasMounted(true);
	}, []);

	// Track previous conversation ID to detect actual changes vs. refetches
	const prevConversationIdRef = useRef<string | null>(null);
	// Track which conversation has been hydrated to avoid re-hydrating on refetch
	const hydratedConversationRef = useRef<string | null>(null);
	// Track if we created a conversation in the current session (since activeConversationId was cleared)
	// This helps distinguish "parent cleared for new chat" from "parent hasn't updated prop yet"
	const createdConversationInSessionRef = useRef<boolean>(false);
	// The conversation this instance created for its own first turn. Its
	// state is local and authoritative, so it is never re-hydrated from the
	// half-written record the page loads mid-turn (#2040).
	const selfCreatedConversationIdRef = useRef<string | null>(null);
	// The user message a conversation was created with, before its turn ran.
	// The turn's save replaces it rather than appending a second copy.
	const eagerFirstMessageRef = useRef<{
		conversationId: string;
		messageId: string;
	} | null>(null);
	// A first message the server refused after the conversation was created
	// holding it (Fizzy #2958). Its removal runs in the background and can
	// fail, so the next turn's save in that conversation drops any copy still
	// stored under this id. Like `eagerFirstMessageRef`, it is matched by
	// conversation, so a switch to another conversation needs no reset.
	const refusedSeedRef = useRef<{
		conversationId: string;
		messageId: string;
	} | null>(null);
	// How many stored executions the last hydration saw. A record that grows
	// while this instance is idle was written by another surface — the drawer
	// finishing a turn after Expand — and is hydrated again.
	const hydratedExecutionCountRef = useRef(0);
	// A later browser save can replace a projected result without adding a turn.
	const hydratedExecutionsRef = useRef<any[]>([]);

	// Orchestrator conversation hook for full execution history persistence
	const {
		createConversation: createOrchestratorConversation,
		saveExecution,
		convertStepResults,
	} = useOrchestratorConversation({
		organizationId,
		executionMode: reasoningMode,
		instanceId,
	});

	// Track current execution record for updates
	const currentExecutionRef = useRef<OrchestratorExecution | null>(null);
	const approvalHistoryRef = useRef<OrchestratorExecution["approvalHistory"]>(
		[],
	);
	// The running turn this chat attached to when the conversation was
	// opened, and the stored message its question came from: its save reuses
	// that message rather than adding the question again.
	const attachedTurnRef = useRef<{
		executionId: string;
		questionMessageId?: string;
	} | null>(null);

	// Use ref for onActivityChange to avoid infinite loops when parent doesn't memoize the callback
	const onActivityChangeRef = useRef(onActivityChange);
	onActivityChangeRef.current = onActivityChange;

	// Stop-failure toast — fires when the fire-and-forget cancel POST
	// returns a non-2xx response. Visual state is NOT reverted (decision
	// 11 / AC-10); the user keeps the optimistic "Stopped" view and we
	// only surface a non-blocking note that trailing tokens may arrive.
	// Copy audited against fabric/standards/ai/ai-copy-tone.md — task 4.1.
	const handleStopFailed = useCallback(() => {
		toast.message(
			"Couldn't fully stop the response. Trailing tokens may still arrive.",
		);
	}, []);

	// Agent runtime only: the runtime created this new chat's conversation
	// with its first turn. Adopted as `ensureConversation` adopts one, the
	// project attached before `setConversationId` (see there).
	const handleConversationStarted = useCallback(
		async (startedConversationId: string) => {
			void queryClient.invalidateQueries({
				queryKey: ["agents", "conversations"],
			});
			if (attachedProjectId) {
				try {
					await orpcClient.projects.conversations.attach({
						conversationId: startedConversationId,
						projectId: attachedProjectId,
						organizationId: organizationId ?? null,
					});
				} catch (err) {
					console.warn(
						"[OrchestratorChat] Failed to persist project attachment:",
						err,
					);
				}
			}
			selfCreatedConversationIdRef.current = startedConversationId;
			createdConversationInSessionRef.current = true;
			setConversationId(startedConversationId);
			onConversationCreated?.(startedConversationId);
		},
		[attachedProjectId, organizationId, onConversationCreated, queryClient],
	);

	// The send in flight: whether it carried images or documents from the
	// composer, and the conversation it created with its question already
	// saved in it, if it created one. Set just before `sendMessage` and
	// cleared when it returns — by the send that set it only: preparations
	// can overlap (uploads run before the hook reports loading), and one
	// send's cleanup must not clear another's.
	const sendInFlightRef = useRef<{
		send: object;
		carried: boolean;
		createdConversation: {
			conversationId: string;
			messageId: string;
		} | null;
	} | null>(null);

	// The server refused the message because another one is already being
	// answered in this conversation (another tab). The hook has removed it
	// from the thread and set the notice; put the text back so the user can
	// send it when that answer finishes — unless they have started a new
	// draft since. Its attachments are not put back: the returned sentence
	// is added to the notice so the user knows to attach them again.
	//
	// When this send created the conversation, the conversation was saved
	// already holding the question (#2040), and the refusal leaves that
	// question unanswered in it: a reload would show it and later turns would
	// carry it in their history. Take it back out (Fizzy #2958), retrying
	// once. The server removes only that message, so whatever the other turn
	// saved meanwhile stays. A send into an existing conversation saved
	// nothing yet, and removes nothing — even when `eagerFirstMessageRef`
	// still holds an earlier send's question because that turn's save failed.
	//
	// The seed's id is never given to another message. The removal is not
	// awaited, so it can land after the user has sent and saved a new
	// question; it deletes only a user message with the seed's id, and the
	// next question always gets a fresh id, so a late removal can only ever
	// match the seed. That is why `eagerFirstMessageRef` stops pointing at
	// the seed here. The seed is recorded in `refusedSeedRef` instead, and the
	// next turn's save drops any copy of it a failed removal left behind, so
	// the question is saved exactly once whether the removal succeeded or
	// failed.
	const handleTurnRefused = useCallback(
		(content: string) => {
			setInput((current) => (current.trim() ? current : content));
			const refusedSend = sendInFlightRef.current;
			const created = refusedSend?.createdConversation;
			if (created) {
				const eager = eagerFirstMessageRef.current;
				if (
					eager?.conversationId === created.conversationId &&
					eager.messageId === created.messageId
				) {
					eagerFirstMessageRef.current = null;
				}
				refusedSeedRef.current = created;
				// No explicit null: the server refuses a request that names no
				// organization, and an absent one resolves to the session's.
				const removeSeed = () =>
					orpcClient.agents.conversations.removeMessage({
						conversationId: created.conversationId,
						messageId: created.messageId,
						organizationId: organizationId ?? undefined,
					});
				removeSeed()
					.catch(() => removeSeed())
					.catch((error: unknown) => {
						console.warn(
							"[OrchestratorChat] Failed to remove the refused first message:",
							error,
						);
					});
			}
			return refusedSend?.carried
				? "Its attachments were not sent either: attach them again before you send it."
				: undefined;
		},
		[organizationId],
	);

	// Model selection for the orchestrator's own reasoning (#2040).
	//
	// Shares the store `FabricDirectChat` writes to, so a choice made on either
	// engine follows the user to the other — the point of consolidating the
	// surfaces. Only `modelOverride` is applied here: a registered agent also
	// carries `instructions`, and letting those replace the orchestrator's
	// system prompt would disable the planning, delegation and clarification
	// that make it an orchestrator rather than a direct chat.
	const [selectedAgent, setSelectedAgent] = useState<SelectedAgent | null>(
		null,
	);
	const { getInactiveNote } = useProviderPickStatus(
		organizationId,
		selectedAgent ? [selectedAgent] : [],
	);
	const inactiveProviderNote = getInactiveNote(selectedAgent);

	const modelSendGuard = useRef<(() => boolean) | null>(null);
	const agentSelectionQuery = useQuery({
		...chatSelectionOptions(user?.id, organizationId),
		enabled:
			Boolean(user?.id) && Boolean(organizationId) && showAgentPicker,
	});

	const savedAgent = useRef<SelectedAgent | null>(null);
	const persistAgentSelection = useMutation({
		mutationFn: async (agents: SelectedAgent[]) => {
			if (!organizationId) {
				return;
			}
			savedAgent.current = agents[0] ?? null;
			return orpcClient.users.chatAgentSelection.set({
				organizationId,
				selectedAgents: agents.map((agent) => ({
					agentId: agent.agentId,
					name: agent.name,
					vendor: agent.vendor,
					modelOverride: agent.modelOverride,
					instanceId: agent.instanceId,
					description: agent.description,
					workspaceIds: agent.workspaceIds,
					enabledMcpConfigIds: agent.enabledMcpConfigIds,
					enabledIntegrationIds: agent.enabledIntegrationIds,
				})),
			});
		},
		onSuccess: () => {
			void queryClient.invalidateQueries({
				queryKey: chatSelectionOptions(user?.id, organizationId)
					.queryKey,
				exact: true,
			});
		},
		onError: () => {
			toast.message("Couldn't save your model choice.", {
				description:
					"It applies to this chat, but may not be here next time.",
			});
		},
	});

	const multiAgent = useMultiAgentChat({
		offered: multiAgentOffered,
		organizationId,
		conversationId: conversationId ?? null,
		latest: completedExecutions.at(-1),
		first: selectedAgent,
		setFirst: setSelectedAgent,
		persist: persistAgentSelection.mutate,
		onConversationStarted: (startedConversationId) =>
			void handleConversationStarted(startedConversationId),
	});
	const restoreSavedAgents = multiAgent.restoreSaved;

	// Hydrate once. The FR13 "agent no longer available" notice belongs to the
	// surface (page or drawer), not to either engine — see
	// `useSavedAgentUnavailableNotice`.
	const agentSelectionHydratedRef = useRef(false);
	useEffect(() => {
		if (agentSelectionHydratedRef.current || !showAgentPicker) {
			return;
		}
		const data = agentSelectionQuery.data;
		if (!data) {
			return;
		}
		agentSelectionHydratedRef.current = true;
		const [first, ...rest] = data.selectedAgents;
		const initial = first ?? data.defaultAgent;
		savedAgent.current = (initial as SelectedAgent | undefined) ?? null;
		restoreSavedAgents(
			initial ? (initial as SelectedAgent) : undefined,
			rest as SelectedAgent[],
		);
	}, [agentSelectionQuery.data, showAgentPicker, restoreSavedAgents]);

	// The picks: the first is the orchestrator's model; with multi-agent
	// turns (`COPILOTKIT_MULTI_AGENT_CHAT`) agents picked after it send the
	// next message to each of them.
	const restoredModelThread = useRef<string | null>(null);
	const handleToggleAgent = useCallback(
		(agent: SelectedAgent) => {
			// A slow preferences request must never replace an explicit selection.
			if (!agent.chatOnly) {
				agentSelectionHydratedRef.current = true;
			}
			restoredModelThread.current = activeConversationId ?? null;
			multiAgent.toggle(agent);
		},
		[multiAgent.toggle, activeConversationId],
	);
	// Reuse the conversation's chat-only selection, never the account preference.

	const storedPick = getConversationPlanModel(activeConversation?.metadata);
	useEffect(() => {
		if (!showAgentPicker) {
			return;
		}
		const id = activeConversationId ?? null;
		if (restoredModelThread.current === id) {
			return;
		}
		if (id && activeConversation?.id !== id) {
			return;
		}
		restoredModelThread.current = id;
		if (id && id === selfCreatedConversationIdRef.current) {
			return;
		}
		if (id && storedPick) {
			multiAgent.restoreChatModel(planModelPick(storedPick));
		} else {
			const saved = savedAgent.current;
			setSelectedAgent((current) =>
				selectionForConversation({ current, kept: null, saved }),
			);
		}
	}, [
		showAgentPicker,
		activeConversationId,
		activeConversation?.id,
		storedPick,
		multiAgent.restoreChatModel,
	]);
	const conversationModel = useMemo(
		() =>
			selectedAgent?.chatOnly
				? chatPlanModel(selectedAgent)
				: storedPick
					? null
					: undefined,
		[selectedAgent, storedPick?.canonicalName],
	);

	// Undefined for a registered agent, which carries no model of its own. The
	// run then resolves the workspace default exactly as it did before the
	// picker existed.
	const activeModelOverride = selectedAgent?.modelOverride;

	// Expanded chats supply their own origin; drawer chats use the launcher.
	const launchContext = useOptionalFabricAgentLauncher()?.launchContext;
	const effectiveFrameLaunchContext =
		frameLaunchContext === undefined ? launchContext : frameLaunchContext;

	// Use the streaming orchestrator hook
	const {
		messages,
		isLoading: isStreamLoading,
		state,
		sendMessage,
		attach,
		sendApproval,
		sendClarification,
		sendFollowUp,
		reset,
		isRunning,
		isAwaitingApproval,
		isComplete,
		isFollowUpEnabled,
		currentPhase,
		progressMessage,
		currentStep,
		completedSteps,
		totalSteps,
		stepResults,
		streamingToolCalls,
		planningAudit,
		artifacts,
		partykitStepProgress,
		stop: stopStream,
		transport,
	} = useOrchestratorChatStream({
		organizationId,
		executionMode:
			executionModeOverride ??
			REASONING_TO_EXECUTION[reasoningMode] ??
			"balanced",
		enabledMcpConfigIds: selectedConversationMcpIds ?? enabledToolIds,
		enabledAgentIds: enabledAgentIds,
		enabledFabricToolIds: enabledFabricToolIds,
		enabledIntegrationIds: enabledIntegrationIds,
		prioritizedToolIds,
		prioritizedAgentIds,
		prioritizedMcpConfigIds,
		prioritizedIntegrationIds,
		workspaceIds: attachedWorkspaceIds,
		attachedDocumentIds,
		projectId: attachedProjectId,
		// Use the effective local conversation ID so embedded consumers like the
		// MCP try dialog keep follow-ups in the same thread even without a parent-
		// managed activeConversationId prop.
		conversationId,
		systemPrompt,
		instanceId,
		modelOverride: activeModelOverride,
		advisorOrigin,
		// Where the agent was opened, for the tools that place what they
		// create: the Workspace the user has open, or the kind of page.
		launchWorkspaceId: effectiveFrameLaunchContext?.workspaceId,
		launchFrameId: effectiveFrameLaunchContext?.launchFrameId,
		launchSurface: effectiveFrameLaunchContext?.surface,
		// Surface tag for the cancel telemetry event (spec § 10.1 /
		// task 3.3). Only consumer of `useOrchestratorStream` is the
		// standalone Loom Orchestrator chat, so the default applies.
		surface: "loom-orchestrator",
		telemetrySurface,
		onStopFailed: handleStopFailed,
		onTurnRefused: handleTurnRefused,
		// Two picks or more: the prepared message goes to every picked agent.
		multiAgentSend: multiAgent.sendRun,
		// Agent runtime only: the runtime creates and saves the conversation.
		onConversationStarted: (startedConversationId) =>
			void handleConversationStarted(startedConversationId),
		conversationSettings: {
			executionMode: reasoningMode,
			instanceId,
			selectedMcpConfigIds: selectedConversationMcpIds ?? undefined,
			documentChatId: currentDocumentChatId ?? undefined,
		},
	});
	// A multi-agent turn keeps the chat busy until every agent has ended.
	const isLoading = isStreamLoading || multiAgent.isRunning;
	const liveMultiAgentView = multiAgent.liveView(completedExecutions);
	// The live and saved cards below are scoped to the latest terminal turn.

	// F2 — chat scope for the Excalidraw auto-insert
	// button. The Loom orchestrator carries `attachedProjectId` +
	// `organizationId` directly; the adapter walks the linear `messages`
	// array to derive `lastUserPromptForMessage`. The orchestrator's
	// surface tag is `"loom-orchestrator"` but the
	// telemetry / UI surface is `"loom"` — we pass the latter when
	// rendering the button.
	// The adapter reads message positions and user text, not streamed answers.
	const diagramHistoryKey = JSON.stringify(
		messages.map((message) => ({
			id: message.id,
			role: message.role,
			content: message.role === "user" ? message.content : "",
		})),
	);
	const diagramHistory = useMemo(
		() => JSON.parse(diagramHistoryKey) as typeof messages,
		[diagramHistoryKey],
	);
	const excalidrawAutoInsertChatScope =
		useChatScopedProjectFromOrchestratorStream({
			projectId: attachedProjectId,
			organizationId: organizationId ?? null,
			messages: diagramHistory,
		});

	// Stable `onStop` for ChatInput — wraps `stop()` with the `"button"`
	// trigger tag so cancel telemetry distinguishes the morph click from
	// the Esc keybinding.
	const stopMultiAgent = multiAgent.stop;
	const handleStopFromButton = useCallback(() => {
		if (!stopMultiAgent("button")) {
			stopStream("button");
		}
	}, [stopStream, stopMultiAgent]);

	// Stable `onStop` for the shared Esc binding — tags telemetry as
	// `"esc"` so we can distinguish keypresses from morph clicks
	// (spec § 10.1, decision 9 / AC-7).
	const handleStopFromEsc = useCallback(() => {
		if (!stopMultiAgent("esc")) {
			stopStream("esc");
		}
	}, [stopStream, stopMultiAgent]);

	// Esc-context binding. While a turn is in-flight or
	// paused on `pendingApproval`, Esc stops generation (AC-9 /
	// decision 20). While idle, Esc invokes `onEscClose` if the host
	// passed one — the standalone Loom Orchestrator page omits it so
	// Esc-while-idle is a no-op (AC-7).
	useEscToStopOrClose({
		isInFlight: isLoading || isAwaitingApproval,
		onStop: handleStopFromEsc,
		onClose: onEscClose,
		enabled: !compactMode || Boolean(onEscClose),
	});

	// Pre-fetch MCP App HTML when streaming tool calls arrive with a resourceUri.
	// This caches the widget HTML so the iframe loads instantly on mount,
	// enabling progressive streaming animations instead of a blank loading state.
	useEffect(() => {
		for (const tc of streamingToolCalls) {
			if (tc.mcpAppResourceUri && tc.mcpAppConfigId) {
				prefetchMcpAppHtml(
					tc.mcpAppConfigId,
					tc.mcpAppResourceUri,
					organizationId,
				);
			}
		}
	}, [streamingToolCalls, organizationId]);

	// Reset the active frame panel when the conversation changes (e.g. "+ New")
	useEffect(() => {
		setActiveFrame(null);
		setLastFrame(null);
		lastAutoOpenedFrameIdRef.current = null;
	}, [conversationId]);

	useEffect(() => {
		const latestStreamingFrame =
			getLatestSuccessfulFrameToolResult(streamingToolCalls);
		const latestCompletedFrame = getLatestSuccessfulFrameFromGroups(
			completedExecutions.flatMap((execution) =>
				execution.stepResults.map((result) => result.toolCalls),
			),
		);
		// Also check the live stepResults from the current execution —
		// completedExecutions is only updated on the NEXT message send, so
		// the current execution's results must be read from stepResults directly.
		const latestStepFrame = getLatestSuccessfulFrameFromGroups(
			stepResults.map((sr) => sr.toolCalls),
		);
		const latestFrame =
			latestStreamingFrame ?? latestStepFrame ?? latestCompletedFrame;
		if (!latestFrame) {
			return;
		}
		if (lastAutoOpenedFrameIdRef.current === latestFrame.frameId) {
			return;
		}
		lastAutoOpenedFrameIdRef.current = latestFrame.frameId;
		// The drawer has no room for a side panel beside the chat, so a
		// frame waits behind its reopen button there.
		if (compactMode) {
			setLastFrame(latestFrame);
			return;
		}
		openFrame(latestFrame);
	}, [completedExecutions, streamingToolCalls, stepResults, compactMode]);

	const liveUserMessages = useMemo(
		() => selectLiveUserMessages(messages, completedExecutions),
		[messages, completedExecutions],
	);

	// A follow-up or clarification can leave several messages live. Wait for
	// the completed turn's question before assigning numbers in that case.
	const liveProjectPrompt =
		liveUserMessages.length === 1
			? liveUserMessages[0]?.content
			: undefined;

	// The live turn's stopped answer, rendered by the Stopped block. When it
	// has text, that block owns the answer and the direct-response branch
	// stays hidden: a cancellation reported by the stream sets both the
	// message text and `state.result.response`.
	const liveStoppedMessages = useMemo(
		() =>
			completedExecutions.some(
				(e) =>
					e != null &&
					e.userMessage != null &&
					e.id === state.executionId,
			)
				? []
				: selectLiveStoppedAssistantMessages(
						messages,
						completedExecutions,
					),
		[messages, completedExecutions, state.executionId],
	);
	const liveStoppedHasText = liveStoppedMessages.some(
		(m) => m.content.trim() !== "",
	);

	// Fetch attached project when conversationId changes
	const { data: conversationProjectData } = useQuery({
		...orpc.projects.conversations.getProject.queryOptions({
			input: {
				conversationId: conversationId || "",
				organizationId: organizationId ?? null,
			},
		}),
		enabled: !!conversationId,
	});

	// Fetch full conversation row to read carriedOverSummary for the
	// "continued from" banner. Cheap — already paginated by id.
	const { data: conversationData } = useQuery({
		queryKey: [
			"orchestrator-conversation-meta",
			conversationId,
			organizationId,
		],
		queryFn: async () => {
			if (!conversationId) {
				return null;
			}
			return await orpcClient.agents.conversations.get({
				id: conversationId,
				organizationId: organizationId ?? null,
			});
		},
		enabled: !!conversationId,
		staleTime: 30_000,
	});

	useEffect(() => {
		if (
			conversationId &&
			["completed", "failed", "cancelled"].includes(state.status)
		) {
			void queryClient.invalidateQueries({
				queryKey: [
					"orchestrator-conversation-meta",
					conversationId,
					organizationId,
				],
			});
		}
	}, [
		conversationId,
		organizationId,
		queryClient,
		state.status,
		state.executionId,
	]);

	const savedLatestTurn = (
		(conversationData ?? activeConversation)?.metadata as
			| {
					latestTurn?: {
						id: string;
						executionId: string;
						status: string;
						generation?: number;
						budgetStop: unknown;
						responseText?: string;
					};
			  }
			| undefined
	)?.latestTurn;
	const liveTurnIsLatest =
		Boolean(state.executionId) &&
		(!savedLatestTurn ||
			state.executionId === savedLatestTurn.executionId ||
			(state.turnGeneration != null &&
				savedLatestTurn.generation != null &&
				state.turnGeneration > savedLatestTurn.generation));
	const canShowSavedStop =
		!isLoading &&
		!isRunning &&
		(state.status === "idle" ||
			(state.turnGeneration != null &&
				savedLatestTurn?.generation != null &&
				savedLatestTurn.generation > state.turnGeneration));
	const shownBudgetStop = liveTurnIsLatest
		? budgetStopToShow(state.status, state.budgetStop)
		: canShowSavedStop &&
				savedLatestTurn &&
				["COMPLETED", "LIMITED", "FAILED", "CANCELLED"].includes(
					savedLatestTurn.status,
				)
			? parseTurnBudgetStop(savedLatestTurn.budgetStop)
			: undefined;
	const stoppedTurnId = liveTurnIsLatest ? state.turnId : savedLatestTurn?.id;
	const stopSummary = liveTurnIsLatest
		? (state.result?.response ?? state.handoffRecommended?.summary ?? "")
		: (savedLatestTurn?.responseText ?? "");

	const handleProjectRemoved = useCallback(() => {
		setAttachedProjectId(null);
		onProjectRemove?.();
	}, [onProjectRemove]);
	const { removeProject, isRemoving: isRemovingProject } =
		useRemoveConversationProject({
			conversationId,
			organizationId,
			onRemoved: handleProjectRemoved,
		});

	// Sync attached project from parent prop (pre-conversation selection)
	useEffect(() => {
		if (propAttachedProjectId !== undefined) {
			setAttachedProjectId(propAttachedProjectId ?? null);
		}
	}, [propAttachedProjectId]);

	// Sync attached project from conversation data (DB-persisted)
	// Only override if there's no parent prop selection (parent prop takes priority)
	useEffect(() => {
		if (
			propAttachedProjectId !== undefined &&
			propAttachedProjectId !== null
		) {
			// Parent prop is set — don't let DB query override it
			return;
		}
		if (conversationProjectData?.project) {
			setAttachedProjectId(conversationProjectData.project.id);
		} else if (
			conversationProjectData &&
			!conversationProjectData.project
		) {
			setAttachedProjectId(null);
		}
	}, [conversationProjectData, propAttachedProjectId]);

	// Combine SSE currentStep with PartyKit step progress for real-time updates
	// PartyKit often sends step info before SSE catches up, so use it as fallback
	const effectiveCurrentStep = useMemo(() => {
		// If SSE has a current step, prefer it (more structured)
		if (currentStep) {
			return currentStep;
		}

		// Fall back to PartyKit step progress when SSE hasn't caught up yet
		if (partykitStepProgress && isRunning) {
			return {
				id: partykitStepProgress.stepId,
				description:
					partykitStepProgress.stepDescription ||
					partykitStepProgress.message ||
					"Processing...",
				type: "agent" as const,
				order: partykitStepProgress.stepIndex ?? 0,
				status: "in_progress" as const,
			};
		}

		return null;
	}, [currentStep, partykitStepProgress, isRunning]);

	// Convert planning audit sources to SourceReference format for ArtifactsPanel
	const artifactSources = useMemo(
		() =>
			buildArtifactSources(
				planningAudit?.sourcesUsed || [],
				completedExecutions,
			),
		[planningAudit, completedExecutions],
	);

	// Convert workflow artifacts to DocumentArtifact format for ArtifactsPanel
	const documentArtifacts = useMemo((): DocumentArtifact[] => {
		// Combine current execution artifacts with completed execution artifacts
		const allArtifacts = [
			...(artifacts || []),
			// Include artifacts from completed executions (for persistence across refresh)
			...completedExecutions.flatMap((exec) => exec.artifacts || []),
		];

		if (allArtifacts.length === 0) {
			return [];
		}

		// Filter to document-like artifacts (documents, code, data, tool_result)
		// Only include artifacts with substantial content
		// Use a Set to dedupe by ID
		const seen = new Set<string>();
		return allArtifacts
			.filter((a) => {
				if (seen.has(a.id)) {
					return false;
				}
				seen.add(a.id);
				return (
					(a.type === "document" ||
						a.type === "code" ||
						a.type === "data" ||
						a.type === "tool_result") &&
					a.content &&
					a.content.length > 100
				);
			})
			.map((a) => {
				// Detect document type from content and metadata
				let docType: "markdown" | "html" | "code" | "json" | "text" =
					"text";
				const content = a.content || "";
				const format = a.metadata?.format as string | undefined;

				if (a.type === "code" || a.metadata?.language) {
					docType = "code";
				} else if (
					format === "markdown" ||
					content.includes("##") ||
					content.includes("**") ||
					content.startsWith("#")
				) {
					docType = "markdown";
				} else if (
					format === "html" ||
					content.trim().startsWith("<")
				) {
					docType = "html";
				} else if (format === "json" || a.type === "data") {
					// Check if content is actually JSON
					try {
						JSON.parse(content);
						docType = "json";
					} catch {
						docType = "markdown"; // Default to markdown for non-JSON data
					}
				} else if (a.type === "document") {
					docType = "markdown";
				}

				return {
					id: a.id,
					title: a.name || `${a.type} artifact`,
					type: docType,
					content,
					language: a.metadata?.language as string | undefined,
					createdAt: a.createdAt,
					metadata: a.metadata,
				};
			});
	}, [artifacts, completedExecutions]);

	// Read by the conversation-change effect below without re-running it.
	const propAttachedProjectIdRef = useRef(propAttachedProjectId);
	propAttachedProjectIdRef.current = propAttachedProjectId;

	// Sync internal conversationId with prop (for when user selects different conversation or starts new chat)
	useEffect(() => {
		const prevId = prevConversationIdRef.current;
		const newId = activeConversationId || null;
		const parentProvidedConversation =
			activeConversationId !== null && activeConversationId !== undefined;
		const shouldPreserveLocalConversation =
			!parentProvidedConversation &&
			createdConversationInSessionRef.current &&
			conversationId !== null;

		if (!shouldPreserveLocalConversation) {
			setConversationId(newId);
		}

		if (
			newId !== prevId &&
			!(newId && newId === selfCreatedConversationIdRef.current)
		) {
			releaseImagePreviews();
			setAttachedImages([]);
			setPendingImagePreviews([]);
		}

		// Only reset state when conversation actually changes
		if (newId !== prevId) {
			// Clear state when:
			// 1. Starting new chat (newId is null and prevId was something)
			// 2. Switching to a different conversation (both exist but different)
			if (
				(!newId && prevId !== null) ||
				(newId && prevId && newId !== prevId)
			) {
				setCompletedExecutions([]);
				// The project shown is the host's again: one filled in from the
				// conversation being left must not linger on a new chat, where
				// the host — and Direct, after an engine switch — holds none
				// (review F45).
				setAttachedProjectId(propAttachedProjectIdRef.current ?? null);
				// Reset hydration tracking
				hydratedConversationRef.current = null;
				// Clear the last plan reference so sidebar doesn't show stale plan
				lastPlanRef.current = null;
				// Reset the streaming hook state to clear messages, stepResults, etc.
				reset();
				// Reset session tracking - parent explicitly changed/cleared the conversation
				createdConversationInSessionRef.current = false;
				selfCreatedConversationIdRef.current = null;
				// Notify parent to clear the plan display
				onActivityChangeRef.current?.({
					isActive: false,
					currentPhase: "idle",
					plan: undefined,
					routingDecision: undefined,
					completedSteps: 0,
					totalSteps: 0,
					currentStep: null,
					pendingApproval: undefined,
				});
			}
			// If parent acknowledges our conversation (sets activeConversationId to match),
			// we can also reset the session flag since they're now in sync
			if (newId && newId === conversationId) {
				createdConversationInSessionRef.current = false;
			}
			prevConversationIdRef.current = newId;
		}
	}, [activeConversationId, conversationId, reset, releaseImagePreviews]);

	// Track last known plan to preserve it after completion
	const lastPlanRef = useRef<TaskPlan | null>(null);
	if (state.plan) {
		lastPlanRef.current = state.plan;
	}

	// Track last execution ID to detect new completions
	const lastExecutionIdRef = useRef<string | null>(null);
	const lastUserMessageRef = useRef<string>("");
	const lastUserImageUrlsRef = useRef<string[] | undefined>(undefined);

	// Hydrate orchestrator metadata when loading a saved conversation
	useEffect(() => {
		if (!activeConversationId) {
			setSelectedConversationMcpIds(null);
			return;
		}

		setSelectedConversationMcpIds(
			getSelectedOrchestratorToolIds(activeConversation?.metadata),
		);
	}, [activeConversation?.metadata, activeConversationId]);

	useEffect(() => {
		const storedExecutions: any[] = Array.isArray(
			(activeConversation?.metadata as any)?.executions,
		)
			? (activeConversation?.metadata as any).executions
			: [];
		const storedExecutionCount = storedExecutions.length;
		const grewWhileIdle =
			hydratedConversationRef.current === activeConversationId &&
			storedExecutionCount > hydratedExecutionCountRef.current &&
			!isLoading;
		const changedRecoveredWhileIdle =
			hydratedConversationRef.current === activeConversationId &&
			storedExecutionCount === hydratedExecutionCountRef.current &&
			storedExecutions !== hydratedExecutionsRef.current &&
			(storedExecutions.some(
				(execution) => execution?.recoveredFromTurn === true,
			) ||
				hydratedExecutionsRef.current.some(
					(execution) => execution?.recoveredFromTurn === true,
				)) &&
			!isLoading &&
			!isRunning &&
			!isAwaitingApproval;
		// Hydrate the first load, then new or replaced recovered results while idle.
		if (
			activeConversation &&
			activeConversationId &&
			activeConversationId !== selfCreatedConversationIdRef.current &&
			(hydratedConversationRef.current !== activeConversationId ||
				grewWhileIdle ||
				changedRecoveredWhileIdle)
		) {
			// Check if this conversation has orchestrator metadata
			const metadata = (activeConversation as any).metadata as any;
			const isOrchestratorConversation =
				metadata?.mode === "orchestrator";

			if (isOrchestratorConversation) {
				const currentExecutionId = state.executionId;
				const rawExecutions: any[] = Array.isArray(metadata?.executions)
					? metadata.executions
					: [];

				// The server can project message-only history as message-result records.
				// Join by message id so structured display survives that projection.
				const savedMessages = activeConversation.messages ?? [];
				const projectedClarifications = new Map(
					savedMessages.map((message) => [
						`message-result-${message.id}`,
						clarificationOf(message),
					]),
				);

				// Build completedExecutions from persisted execution records
				let restoredExecutions: CompletedExecution[] = rawExecutions
					.filter(
						(exec: any) =>
							exec?.id &&
							(exec.userMessage ||
								exec.recoveredFromTurn === true) &&
							exec.id !== currentExecutionId,
					)
					.map((exec: any) => ({
						id: exec.id,
						userMessage: exec.userMessage,
						userMessageClarification: projectedClarifications.get(
							exec.id,
						),
						imageUrls: exec.imageUrls,
						stepResults: exec.stepResults || [],
						response: exec.finalResponse,
						additionalResponses: Array.isArray(
							exec.additionalResponses,
						)
							? [
									...new Set<string>(
										exec.additionalResponses.filter(
											(response: unknown) =>
												typeof response === "string" &&
												response.length > 0 &&
												response !== exec.finalResponse,
										),
									),
								]
							: [],
						recoveredFromTurn: exec.recoveredFromTurn === true,
						inProgress: exec.inProgress === true,
						questionMessageId:
							typeof exec.questionMessageId === "string"
								? exec.questionMessageId
								: undefined,
						terminalReason:
							typeof exec.terminalReason === "string"
								? exec.terminalReason
								: undefined,
						terminalStatus: [
							"COMPLETED",
							"FAILED",
							"LIMITED",
							"CANCELLED",
						].includes(exec.terminalStatus)
							? exec.terminalStatus
							: undefined,
						limitSignals: Array.isArray(exec.limitSignals)
							? exec.limitSignals.filter(
									(signal: any) =>
										signal &&
										typeof signal.kind === "string" &&
										typeof signal.message === "string",
								)
							: [],
						error:
							typeof exec.error === "string"
								? exec.error
								: undefined,
						// Rehydrate answered clarifications: after a reload the
						// execution records — not the message array — are what
						// rebuild `history`, so dropping these here would
						// silently reintroduce the re-ask (Fizzy #2406).
						clarifications: Array.isArray(exec.clarifications)
							? exec.clarifications.flatMap((value: unknown) => {
									const turn = parseClarificationTurn(value);
									return turn ? [turn] : [];
								})
							: undefined,
						truncated: parseTurnTruncation(exec.truncated),
						model: readPersistedModel(exec),
						apiBilling: parseChatGptPlanApiBilling(exec.apiBilling),
						completedAt: new Date(
							exec.completedAt || exec.startedAt,
						),
						plan: exec.plan
							? {
									id: exec.plan.id,
									description: exec.plan.description || "",
									riskLevel: exec.plan.riskLevel || "low",
									steps: (exec.plan.steps || []).map(
										(s: any) => ({
											id: s.id,
											description: s.description,
											status: s.status,
											order: s.order,
											executor: s.executor,
											riskLevel: s.riskLevel,
											requiresApproval:
												s.requiresApproval,
										}),
									),
								}
							: undefined,
						artifacts: exec.artifacts || [],
						sourcesUsed: exec.sourcesUsed || [],
						...multiAgentExecutionFields(exec),
					}));

				// Fallback: if metadata.executions is missing or empty (e.g. due
				// to a prior race condition), reconstruct from the persisted
				// messages array so the conversation content is still visible.
				// Skip if there is an active live execution (state.executionId
				// is set) — in that case the live view already handles
				// rendering and we must not create a duplicate completed
				// execution entry that would cause the same response to appear
				// twice (once from completedExecutions, once from the live
				// stepResults section).
				if (restoredExecutions.length === 0 && !state.executionId) {
					const msgs: Array<{
						role: string;
						content: string;
						metadata?: Record<string, unknown>;
					}> = Array.isArray((activeConversation as any).messages)
						? (activeConversation as any).messages
						: [];

					const fallbackExecutions: CompletedExecution[] = [];
					for (let i = 0; i < msgs.length; i++) {
						const msg = msgs[i];
						if (msg.role === "user") {
							const next = msgs[i + 1];
							const assistantContent =
								next?.role === "assistant" ? next.content : "";
							fallbackExecutions.push({
								id: `msg-fallback-${i}`,
								userMessage: msg.content,
								userMessageClarification: clarificationOf(msg),
								stepResults: [],
								response: assistantContent,
								completedAt: new Date(
									(activeConversation as any).updatedAt ||
										Date.now(),
								),
								artifacts: [],
								sourcesUsed: [],
							});
							if (next?.role === "assistant") {
								i++; // skip assistant message we already consumed
							}
						}
					}
					restoredExecutions = fallbackExecutions;
				}

				// Keep the live-message link of turns that ran in this session,
				// or their user bubbles would render a second time.
				setCompletedExecutions((prev) => {
					const liveIds = new Map(
						prev.map((e) => [e.id, e.userMessageId]),
					);
					const previous = new Map(prev.map((e) => [e.id, e]));
					return restoredExecutions.map((e) => {
						const next = { ...e, userMessageId: liveIds.get(e.id) };
						const old = previous.get(e.id);
						// Rehydration runs while idle; retain unchanged JSON records
						// so a newly recovered turn does not redraw its siblings.
						return old &&
							JSON.stringify(old) === JSON.stringify(next)
							? old
							: next;
					});
				});

				// Report the last execution's plan to the parent for sidebar display
				const lastExecution = rawExecutions[rawExecutions.length - 1];
				if (lastExecution?.plan && onActivityChangeRef.current) {
					onActivityChangeRef.current({
						isActive: false,
						currentPhase: "complete",
						routingDecision: lastExecution.routingDecision,
						plan: lastExecution.plan,
						completedSteps: lastExecution.plan.steps.length,
						totalSteps: lastExecution.plan.steps.length,
						currentStep: null,
						pendingApproval: undefined,
					});
				}

				// Mark this conversation as hydrated
				hydratedConversationRef.current = activeConversationId;
				hydratedExecutionCountRef.current = storedExecutionCount;
				hydratedExecutionsRef.current = storedExecutions;
			}
		}

		// Reset hydration tracking when conversation ID changes
		if (
			!activeConversationId ||
			(hydratedConversationRef.current &&
				activeConversationId !== hydratedConversationRef.current)
		) {
			hydratedConversationRef.current = null;
		}
	}, [
		activeConversation,
		activeConversationId,
		state.executionId,
		isLoading,
		isRunning,
		isAwaitingApproval,
		// Note: stepResults.length removed - we always exclude current execution now,
		// so we don't need to re-run based on stepResults changes
	]);

	useEffect(() => {
		if (!conversationId) {
			return;
		}

		// Skip if activeConversation hasn't loaded yet: a new conversation is
		// created with its selection, and the turn's save carries it too, so
		// this effect is only for later changes on a loaded conversation.
		const existingMetadata =
			(activeConversation?.metadata as Record<string, unknown> | null) ??
			null;
		if (!existingMetadata) {
			return;
		}
		// Only write to this engine's own thread (Fizzy #2040). Opening a
		// Direct thread from history can hand this component the thread's
		// detail for a render before the page swaps engines; persisting then
		// would rewrite the Direct thread's settings. Every Orchestrator
		// thread is created with `mode: "orchestrator"`, so a thread without
		// it is a legacy Direct one.
		if (
			activeConversation?.id !== conversationId ||
			existingMetadata.mode !== "orchestrator"
		) {
			return;
		}
		// Nothing to write when the stored settings already match. The write
		// below no longer carries `executions` (#2040, Fizzy #2949), so this
		// only saves a request.
		if (
			sameToolSelection(
				getSelectedOrchestratorToolIds(existingMetadata),
				selectedConversationMcpIds,
			) &&
			existingMetadata.executionMode === reasoningMode &&
			(!instanceId || existingMetadata.instanceId === instanceId)
		) {
			return;
		}

		// Only these keys are sent; the server merges them onto the stored
		// metadata under a row lock, so an execution another tab saved after
		// this snapshot was loaded is kept (Fizzy #2949).
		void orpcClient.agents.conversations
			.updateSettings({
				conversationId,
				// No explicit null: the server refuses a request that names
				// no organization, and an absent one resolves to the session's.
				organizationId: organizationId ?? undefined,
				settings: {
					executionMode: reasoningMode,
					instanceId,
					selectedMcpConfigIds: selectedConversationMcpIds,
				},
			})
			.catch((error) => {
				console.error(
					"[Orchestrator] Failed to persist conversation tool selection:",
					error,
				);
			});
	}, [
		conversationId,
		organizationId,
		instanceId,
		reasoningMode,
		selectedConversationMcpIds,
		activeConversation,
	]);

	// A turn is "in flight" for the host from the send until its save lands:
	// this component persists client-side after the stream ends, so a host
	// that navigates on the stream's end would drop the save (#2040).
	const [isPreparingSend, setIsPreparingSend] = useState(false);
	const [landedExecutionId, setLandedExecutionId] = useState<string | null>(
		null,
	);
	const isTurnLanding =
		isComplete &&
		!!state.executionId &&
		landedExecutionId !== state.executionId;
	const isTurnInFlight =
		pendingSend !== null ||
		isPreparingSend ||
		isLoading ||
		isAwaitingApproval ||
		isTurnLanding;
	const onStreamingChangeRef = useRef(onStreamingChange);
	onStreamingChangeRef.current = onStreamingChange;
	useEffect(() => {
		onStreamingChangeRef.current?.(isTurnInFlight);
	}, [isTurnInFlight]);

	/**
	 * Creates the conversation before the first stream call, so the turn
	 * runs under its id (#2040). A runtime-authority approval binds to the
	 * conversation; created after the turn, the approval bound to that turn's
	 * execution and the next turn asked again. It also gives the drawer's
	 * Expand a conversation to open mid-reply. Returns the conversation and
	 * the id of the question saved in it, or `null` on failure — the turn
	 * still runs, and its save creates the conversation as before.
	 */
	const ensureConversation = useCallback(
		async (
			content: string,
			documentChatId: string | undefined,
		): Promise<{ conversationId: string; messageId: string } | null> => {
			const messageId = generateMessageId();
			try {
				const result = await createOrchestratorConversation({
					initialMessage: content,
					...(conversationModel
						? { planModel: conversationModel }
						: {}),
					initialMessageId: messageId,
					documentChatId,
					selectedMcpConfigIds:
						selectedConversationMcpIds ?? undefined,
				});
				// Attach before `setConversationId`, which enables the
				// getProject query; querying first would race the attach and
				// clear `attachedProjectId` via the sync effect.
				if (attachedProjectId) {
					try {
						await orpcClient.projects.conversations.attach({
							conversationId: result.id,
							projectId: attachedProjectId,
							organizationId: organizationId ?? null,
						});
					} catch (err) {
						console.warn(
							"[OrchestratorChat] Failed to persist project attachment:",
							err,
						);
					}
				}
				eagerFirstMessageRef.current = {
					conversationId: result.id,
					messageId,
				};
				selfCreatedConversationIdRef.current = result.id;
				createdConversationInSessionRef.current = true;
				setConversationId(result.id);
				onConversationCreated?.(result.id);
				return { conversationId: result.id, messageId };
			} catch (error) {
				console.error(
					"[OrchestratorChat] Failed to create conversation:",
					error,
				);
				return null;
			}
		},
		[
			createOrchestratorConversation,
			conversationModel,
			attachedProjectId,
			organizationId,
			onConversationCreated,
			selectedConversationMcpIds,
		],
	);

	// Persist conversation with full execution metadata to database
	const persistConversation = useCallback(
		async (
			userContent: string,
			assistantContent: string,
			_toolCalls?: Array<{
				id: string;
				name: string;
				args: unknown;
				result?: unknown;
				status: string;
			}>,
		) => {
			try {
				if (transport === "runtime") {
					// The agent runtime saved this turn into its conversation
					// before it reported the turn's end.
					currentExecutionRef.current = null;
					approvalHistoryRef.current = [];
					if (
						attachedTurnRef.current?.executionId ===
						state.executionId
					) {
						attachedTurnRef.current = null;
					}
					onConversationSaved?.();
					return;
				}
				// Determine execution status and any errors
				const hasError = state.status === "failed";
				const wasCancelled = state.status === "cancelled";
				// Detect rejection from response message or approval history
				const _wasRejected =
					approvalHistoryRef.current.some((a) => !a.approved) ||
					assistantContent?.includes("rejected") ||
					assistantContent?.includes("stopped");

				// Map to execution record status
				let executionStatus:
					| "running"
					| "complete"
					| "error"
					| "cancelled" = "complete";
				if (hasError) {
					executionStatus = "error";
				} else if (wasCancelled) {
					executionStatus = "cancelled";
				}
				// Rejections still count as "complete" since they finished normally

				const errorMessage =
					state.result?.error ||
					(hasError ? "Execution failed" : undefined);

				// Build complete execution record
				const execution: OrchestratorExecution = {
					id: state.executionId || `exec-${Date.now()}`,
					workflowId: state.executionId || undefined, // Use executionId as workflowId for now
					userMessage: userContent,
					imageUrls: lastUserImageUrlsRef.current,
					routingDecision: state.result?.routingDecision
						? {
								primaryAgent:
									state.result.routingDecision.primaryAgent,
								agentName:
									AGENT_DISPLAY_INFO[
										state.result.routingDecision
											.primaryAgent
									]?.name ||
									state.result.routingDecision.primaryAgent,
								confidence:
									state.result.routingDecision.confidence,
								riskLevel:
									state.result.routingDecision.riskLevel ||
									"low",
							}
						: undefined,
					plan: state.plan
						? {
								id: state.plan.id,
								description: state.plan.description || "",
								riskLevel: state.plan.riskLevel,
								steps: state.plan.steps.map((s) => ({
									id: s.id,
									description: s.description,
									status: s.status,
									order: s.order,
									riskLevel: s.riskLevel,
									requiresApproval: s.requiresApproval,
								})),
							}
						: undefined,
					stepResults: convertStepResults(stepResults),
					approvalHistory:
						state.approvalHistory ?? approvalHistoryRef.current,
					variables: {},
					status: executionStatus,
					startedAt:
						currentExecutionRef.current?.startedAt ||
						new Date().toISOString(),
					completedAt: new Date().toISOString(),
					finalResponse: assistantContent,
					error: errorMessage,
					// Clarifying questions answered mid-run. Persisted with the
					// execution so they reach the next turn's `history` and the
					// clarity gate stops re-asking them (Fizzy #2406).
					clarifications:
						state.answeredClarifications.length > 0
							? state.answeredClarifications
							: undefined,
					// So a reload still says the answer stopped at the
					// output ceiling (review F25).
					truncated: state.result?.truncated,
					// ...and that it was billed to the organization (Fizzy #3048).
					model: state.model,
					apiBilling: state.apiBilling,
					// Include artifacts for persistence
					artifacts: artifacts?.filter(
						(a) => a.content && a.content.length > 100,
					),
					// Include sources used for ArtifactsPanel persistence
					sourcesUsed: planningAudit?.sourcesUsed || [],
				};

				// The user message this conversation was created with, when it
				// was created for this turn: the save below removes it and
				// saves the question with the rest of the turn.
				const eagerFirstMessage =
					eagerFirstMessageRef.current?.conversationId ===
					conversationId
						? eagerFirstMessageRef.current
						: null;

				// Build messages for this execution. The question always gets
				// a fresh id and the seeded copy is removed by id in the same
				// save: a late removal request for the seed's id can then never
				// delete the saved question. A turn attached to after a reload
				// has no seed to remove: its question keeps the stored id, so
				// the save takes that message over in place.
				const attachedTurn =
					attachedTurnRef.current?.executionId === state.executionId
						? attachedTurnRef.current
						: null;
				const userMsg = {
					id: attachedTurn?.questionMessageId ?? generateMessageId(),
					role: "user" as const,
					content: userContent,
					timestamp: execution.startedAt,
				};

				// Clarifying questions answered during this run, recorded as
				// their own user-role turns between the request and the reply.
				// Their structured display data belongs in the transcript, and
				// persisting them is what lets the next turn's clarity gate see
				// that the question is already settled (Fizzy #2406). The
				// wording matches what the workflow writes into its own journey
				// transcript, so both sides read identically.
				const clarificationMsgs = state.answeredClarifications.map(
					(c) => ({
						id: generateMessageId(),
						role: "user" as const,
						content: formatClarificationTurn(c),
						metadata: { clarification: c },
						timestamp: execution.startedAt,
					}),
				);

				// Stream lifecycle metadata persisted alongside the message
				// body so a page reload still surfaces the inline `Stopped`
				// caption on cancelled turns (spec § 5.1 / AC-5). The
				// orchestrator hook stamps `cancelledAt` on the in-flight
				// assistant message in `messages`; pull it through so the
				// rehydrated copy carries the same instant.
				const cancelledAssistant = wasCancelled
					? [...messages]
							.reverse()
							.find(
								(m) =>
									m.role === "assistant" &&
									m.streamStatus === "cancelled",
							)
					: undefined;

				const assistantMsg = {
					id: generateMessageId(),
					role: "assistant" as const,
					content: assistantContent,
					timestamp: new Date().toISOString(),
					streamStatus: wasCancelled
						? ("cancelled" as const)
						: hasError
							? ("error" as const)
							: ("completed" as const),
					cancelledAt: cancelledAssistant?.cancelledAt,
				};

				if (!conversationId) {
					// Create new conversation with first execution. Its first
					// message is this turn's question under the same id, so the
					// save below finds it stored and does not add it twice.
					const result = await createOrchestratorConversation({
						initialMessage: userContent,
						initialMessageId: userMsg.id,
						documentChatId: currentDocumentChatId,
						selectedMcpConfigIds:
							selectedConversationMcpIds ?? undefined,
					});

					// Persist project attachment BEFORE setting conversationId.
					// setConversationId enables the getProject query — if we set it
					// first, the query races with the attach call and returns null,
					// which clears attachedProjectId via the sync effect.
					if (attachedProjectId) {
						try {
							await orpcClient.projects.conversations.attach({
								conversationId: result.id,
								projectId: attachedProjectId,
								organizationId: organizationId ?? null,
							});
						} catch (err) {
							console.warn(
								"[OrchestratorChat] Failed to persist project attachment:",
								err,
							);
						}
					}

					setConversationId(result.id);
					// Mark that we created this conversation in the current session
					// This helps distinguish "parent hasn't updated" from "parent cleared for new chat"
					createdConversationInSessionRef.current = true;
					onConversationCreated?.(result.id);

					// Save the execution to the new conversation.
					// Pass selectedConversationMcpIds so it is saved atomically
					// with the execution, preventing a race where the metadata
					// update effect fires first and corrupts the metadata.
					await saveExecution({
						...(conversationModel !== undefined
							? { planModel: conversationModel }
							: {}),
						conversationId: result.id,
						execution,
						messages: [userMsg, ...clarificationMsgs, assistantMsg],
						selectedMcpConfigIds: selectedConversationMcpIds,
						documentChatId: currentDocumentChatId,
					});
				} else {
					// Only this turn is sent; the server adds it to the
					// conversation as stored when the save lands, so messages
					// the workflow appended mid-turn (an operation result) and
					// turns another tab saved are kept (Fizzy #2949). Removed
					// in the same write: the eager copy of the question, and a
					// refused first message that a failed removal left in the
					// record (Fizzy #2958).
					const refusedSeed =
						refusedSeedRef.current?.conversationId ===
						conversationId
							? refusedSeedRef.current
							: null;
					const removeMessageIds = [
						eagerFirstMessage?.messageId,
						refusedSeed?.messageId,
					].filter((id): id is string => typeof id === "string");

					await saveExecution({
						...(conversationModel !== undefined
							? { planModel: conversationModel }
							: {}),
						conversationId,
						execution,
						messages: [userMsg, ...clarificationMsgs, assistantMsg],
						removeMessageIds,
						selectedMcpConfigIds: selectedConversationMcpIds,
						documentChatId: currentDocumentChatId,
					});
					if (eagerFirstMessage) {
						eagerFirstMessageRef.current = null;
					}
					if (refusedSeed && refusedSeedRef.current === refusedSeed) {
						refusedSeedRef.current = null;
					}
				}

				// Reset tracking for next execution
				currentExecutionRef.current = null;
				approvalHistoryRef.current = [];
				if (attachedTurn && attachedTurnRef.current === attachedTurn) {
					attachedTurnRef.current = null;
				}

				onConversationSaved?.();
			} catch (error) {
				console.error(
					"[Orchestrator] Failed to persist conversation:",
					error,
				);
			} finally {
				setLandedExecutionId(state.executionId);
			}
		},
		[
			conversationId,
			currentDocumentChatId,
			state.executionId,
			state.status,
			state.result,
			state.model,
			state.plan,
			state.answeredClarifications,
			state.approvalHistory,
			stepResults,
			artifacts,
			messages,
			convertStepResults,
			createOrchestratorConversation,
			conversationModel,
			saveExecution,
			onConversationCreated,
			onConversationSaved,
			selectedConversationMcpIds,
			planningAudit,
			transport,
		],
	);

	// Track last completed execution for moving to collapsed panel when new message sent
	const lastCompletedExecutionRef = useRef<CompletedExecution | null>(null);

	// Track when an execution completes - DON'T add to collapsible panel yet, keep visible
	// Also handles rejections/cancellations where stepResults might be empty
	useEffect(() => {
		if (
			isComplete &&
			state.executionId &&
			state.executionId !== lastExecutionIdRef.current
		) {
			// Determine if this was a rejection/cancellation (check for various decline keywords)
			const wasRejected =
				state.status === "cancelled" ||
				state.result?.response?.toLowerCase().includes("rejected") ||
				state.result?.response?.toLowerCase().includes("declined") ||
				state.result?.response?.toLowerCase().includes("stopped") ||
				state.result?.error?.toLowerCase().includes("rejected") ||
				state.result?.error?.toLowerCase().includes("declined");
			const wasCancelled = state.status === "cancelled";
			const hasFailed = state.status === "failed";

			// Build response message - use state response, or create one for rejections/cancellations
			// A stopped turn keeps the text it had streamed: that is what the
			// user saw, so the completed entry and the save show it too.
			let responseMessage =
				state.result?.response ||
				(wasCancelled ? stoppedAnswerText(messages) : undefined) ||
				"";
			if (!responseMessage) {
				if (wasCancelled) {
					responseMessage = "Workflow was cancelled by user.";
				} else if (wasRejected) {
					const completedCount = stepResults.filter(
						(sr) => sr.status === "complete",
					).length;
					responseMessage =
						completedCount > 0
							? `Workflow stopped. Completed ${completedCount} step(s) before stopping.`
							: "Workflow stopped before any steps were completed.";
				} else if (hasFailed) {
					responseMessage =
						messages.at(-1)?.role === "assistant"
							? messages.at(-1)?.content ||
								state.result?.error ||
								"Execution failed."
							: state.result?.error || "Execution failed.";
				} else {
					responseMessage = "Execution completed.";
				}
			}

			// Store the completed execution for later (will move to collapsible panel when new message sent)
			lastCompletedExecutionRef.current = {
				id: state.executionId,
				userMessage: lastUserMessageRef.current,
				userMessageId: turnQuestionMessageId(
					messages,
					lastUserMessageRef.current,
				),
				imageUrls: lastUserImageUrlsRef.current,
				stepResults: [...stepResults],
				response: responseMessage,
				error: hasFailed ? state.result?.error : undefined,
				completedAt: new Date(),
				// The in-session path: the next message in this same tab builds
				// its history from `completedExecutions`, which comes from here.
				// Omitting this would leave the reported case — the question
				// repeating minutes later in the same chat — unfixed even
				// though the persisted copy is correct (Fizzy #2406).
				clarifications:
					state.answeredClarifications.length > 0
						? [...state.answeredClarifications]
						: undefined,
				truncated: state.result?.truncated,
				model: state.model,
				apiBilling: state.apiBilling,
				// The completed entry shows the Stopped mark the live turn had.
				terminalStatus: wasCancelled ? "CANCELLED" : undefined,
				plan: state.plan
					? {
							id: state.plan.id,
							description: state.plan.description || "",
							riskLevel: state.plan.riskLevel,
							steps: state.plan.steps.map((s) => ({
								id: s.id,
								description: s.description,
								status: s.status,
								order: s.order,
								executor: s.executor,
								riskLevel: s.riskLevel,
								requiresApproval: s.requiresApproval,
							})),
						}
					: undefined,
			};

			lastExecutionIdRef.current = state.executionId;

			// Persist to database - even for rejections with empty stepResults
			const toolCalls = stepResults.flatMap((sr) =>
				sr.toolCalls.map((tc) => ({
					...tc,
					status: tc.status,
				})),
			);
			persistConversation(
				lastUserMessageRef.current,
				responseMessage,
				toolCalls,
			);
			// The page underneath shows what the agent just changed.
			refreshAfterAgentWrites(queryClient, toolCalls);
		}
	}, [
		isComplete,
		state.executionId,
		state.status,
		stepResults,
		state.result?.response,
		state.result?.error,
		state.model,
		state.answeredClarifications,
		messages,
		persistConversation,
		queryClient,
	]);

	// A turn still running when the conversation was opened becomes the live
	// turn: its progress and any pending approval stream in again, Stop and
	// approvals reach it, and it is saved from here when it ends, like a turn
	// sent here. Never while this tab is sending or streaming one itself.
	// A multi-agent turn is followed by `useMultiAgentChat` instead.
	const runningTurn = completedExecutions.find(
		(execution) => execution.inProgress && !execution.multiAgent,
	);
	useEffect(() => {
		if (
			!runningTurn ||
			isLoading ||
			isPreparingSend ||
			runningTurn.id === state.executionId
		) {
			return;
		}
		const { id, userMessage, questionMessageId } = runningTurn;
		attachedTurnRef.current = { executionId: id, questionMessageId };
		lastUserMessageRef.current = userMessage;
		lastUserImageUrlsRef.current = undefined;
		currentExecutionRef.current = {
			...createExecutionRecord(id, userMessage, reasoningMode),
			// A running record's `completedAt` is when the turn started.
			startedAt: runningTurn.completedAt.toISOString(),
		};
		approvalHistoryRef.current = [];
		// The live view takes the turn over from its restored record, and a
		// turn that finished here before it moves into the list, as a send
		// would move it.
		const finished = lastCompletedExecutionRef.current;
		lastCompletedExecutionRef.current = null;
		setCompletedExecutions((prev) => {
			const rest = prev.filter((execution) => execution.id !== id);
			return finished && !rest.some((e) => e.id === finished.id)
				? [...rest, finished]
				: rest;
		});
		void attach(id, userMessage, activeConversationId ?? undefined);
	}, [
		runningTurn,
		isLoading,
		isPreparingSend,
		state.executionId,
		attach,
		activeConversationId,
		reasoningMode,
	]);

	// Report activity changes to parent
	useEffect(() => {
		const routingDecision = state.result?.routingDecision;
		const agentInfo = routingDecision
			? AGENT_DISPLAY_INFO[routingDecision.primaryAgent]
			: undefined;

		// Use the current plan or fall back to last known plan (preserves plan after completion)
		const planToUse = state.plan || lastPlanRef.current;

		// Use ref to avoid re-triggering when parent doesn't memoize callback
		onActivityChangeRef.current?.({
			isActive: isRunning || isAwaitingApproval,
			currentPhase,
			routingDecision: routingDecision
				? {
						primaryAgent: routingDecision.primaryAgent,
						agentName:
							agentInfo?.name || routingDecision.primaryAgent,
						confidence: routingDecision.confidence,
						riskLevel: routingDecision.riskLevel,
					}
				: undefined,
			plan: planToUse || undefined,
			completedSteps,
			totalSteps,
			currentStep,
			pendingApproval: state.pendingApproval || undefined,
		});
	}, [
		isRunning,
		isAwaitingApproval,
		currentPhase,
		state.plan,
		state.result?.routingDecision,
		state.pendingApproval,
		completedSteps,
		totalSteps,
		currentStep,
		// Note: onActivityChange removed from deps - we use ref pattern to avoid infinite loops
	]);

	// Show connection dialog when routing detects blocked connections (pre-flight)
	// or when mid-session OAuth authorization is required
	useEffect(() => {
		const routingDecision = state.result?.routingDecision;
		const blockedOnAuth = state.result?.blockedOnAuth;

		// Pre-flight connection requirement
		if (
			routingDecision?.blockedOnConnections &&
			routingDecision.requiredConnections &&
			routingDecision.requiredConnections.length > 0
		) {
			setIsConnectionDialogOpen(true);
			return;
		}

		// Mid-session OAuth authorization required
		if (blockedOnAuth?.configId && blockedOnAuth?.serverName) {
			console.log(
				"[Orchestrator] Mid-session OAuth required:",
				blockedOnAuth.serverName,
			);
			setIsConnectionDialogOpen(true);
		}
	}, [state.result?.routingDecision, state.result?.blockedOnAuth]);

	// Handle connection completion - retry the pending message
	const handleConnectionComplete = useCallback(() => {
		setIsConnectionDialogOpen(false);
		if (pendingMessageRef.current) {
			const message = pendingMessageRef.current;
			pendingMessageRef.current = null;
			// Small delay to allow dialog to close
			setTimeout(() => {
				setInput(message);
				toast.success(
					"Integration connected! You can now retry your request.",
				);
			}, 300);
		}
	}, []);

	// Handle skip connection
	const handleSkipConnection = useCallback(() => {
		setIsConnectionDialogOpen(false);
		pendingMessageRef.current = null;
		toast.info(
			"Continuing without connecting integrations. Some features may be limited.",
		);
	}, []);

	// Auto-scroll to last step when step results change (new step completed)
	useEffect(() => {
		if (stepResults.length > 0 && lastStepRef.current) {
			const timer = setTimeout(() => {
				lastStepRef.current?.scrollIntoView({
					behavior: "smooth",
					block: "end",
				});
			}, 100);
			return () => clearTimeout(timer);
		}
	}, [stepResults.length]);

	// Focus input on mount
	useEffect(() => {
		inputRef.current?.focus();
	}, []);

	// Helper to detect modification indicators in message
	const hasModificationIndicators = (message: string): boolean => {
		const indicators = [
			"actually",
			"instead",
			"change",
			"modify",
			"update",
			"also add",
			"don't forget",
			"include",
			"skip",
			"remove",
			"wait",
			"stop",
			"cancel",
			"hold on",
			"pause",
		];
		const messageLower = message.toLowerCase();
		return indicators.some((ind) => messageLower.includes(ind));
	};

	// Attachment handlers
	const handleAttachClick = useCallback(() => {
		fileInputRef.current?.click();
	}, []);

	/**
	 * Enqueue a document into the RAG/inline queue after validating it against
	 * the shared vocabulary — the same gate the paperclip's `accept` is derived
	 * from, so the picker never offers a file this then refuses. The extension
	 * fallback catches paste/drop files that arrive with an empty `type`. Loom
	 * runs no canvas step, so it uses the server-allowed extension set.
	 */
	const enqueueDocument = useCallback((file: File): void => {
		if (file.size > DEFAULT_AI_CHAT_MAX_FILE_BYTES) {
			toast.error(
				`File "${file.name}" exceeds the ${Math.round(DEFAULT_AI_CHAT_MAX_FILE_BYTES / (1024 * 1024))}MB limit (${(file.size / (1024 * 1024)).toFixed(2)}MB)`,
			);
			return;
		}
		if (
			!DEFAULT_AI_CHAT_MIME_ALLOWLIST.includes(file.type) &&
			!AI_CHAT_SERVER_ALLOWED_EXTENSIONS.test(file.name)
		) {
			toast.error(`File type not supported: ${file.name}`);
			return;
		}
		setAttachedDocuments((prev) => [
			...prev,
			{
				id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
				file,
				name: file.name,
				type: file.type,
				size: file.size,
				documentId: null,
				status: "pending",
			},
		]);
	}, []);

	/**
	 * Single paperclip / picker for images and documents. Each file is routed
	 * by MIME: a client-renderable image (png/jpeg/webp/gif) feeds the existing
	 * multimodal-vision queue; everything else — documents and TIFF, which is
	 * not client-renderable — feeds the document queue, the same split Loom
	 * Direct makes. The image branch validates through the shared helper and
	 * the shared size cap rather than a hand-rolled list.
	 */
	const handleFileSelect = useCallback(
		async (e: ChangeEvent<HTMLInputElement>) => {
			const files = Array.from(e.target.files ?? []);
			// Snapshot before resetting: shaping may finish after a conversation switch.
			e.target.value = "";
			const generation = previewGeneration.current;
			if (files.length === 0) {
				return;
			}

			const newImages: typeof attachedImages = [];
			for (const file of files) {
				if (isClientRenderableAiChatImage(file.type)) {
					if (file.size > DEFAULT_AI_CHAT_MAX_FILE_BYTES) {
						toast.error(
							`File too large (max ${Math.round(DEFAULT_AI_CHAT_MAX_FILE_BYTES / (1024 * 1024))}MB): ${file.name}`,
						);
						continue;
					}
					// Base64 adds a third on the wire, so a file inside the
					// raw cap above can still exceed what the model accepts —
					// failing later with nothing the user can act on.
					const shaped = await prepareImageForAi(file);
					if (generation !== previewGeneration.current) {
						return;
					}
					if (!shaped.ok) {
						toast.error(shaped.error);
						continue;
					}
					newImages.push({
						id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
						file: shaped.file,
						name: file.name,
						previewUrl: createImagePreview(shaped.file),
						status: "pending",
					});
					continue;
				}
				enqueueDocument(file);
			}

			if (newImages.length > 0) {
				setAttachedImages((prev) => [...prev, ...newImages]);
			}
		},
		[enqueueDocument, createImagePreview],
	);

	const removeAttachedImage = useCallback((id: string) => {
		setAttachedImages((prev) => {
			const img = prev.find((i) => i.id === id);
			if (img && ownedPreviewUrls.current.delete(img.previewUrl)) {
				URL.revokeObjectURL(img.previewUrl);
				for (const [path, url] of localImagePreviews.current) {
					if (url === img.previewUrl) {
						localImagePreviews.current.delete(path);
					}
				}
			}
			return prev.filter((i) => i.id !== id);
		});
	}, []);

	const removeDocument = useCallback((fileId: string) => {
		setAttachedDocuments((prev) => prev.filter((f) => f.id !== fileId));
	}, []);

	/**
	 * Mixed paste/drop — the image half is handled by `imageUploader` /
	 * `enableImagePaste` (ChatInput's clipboard splitter routes `image/*` there);
	 * non-image files land here and go to the document queue via the same shared
	 * gate the picker uses.
	 */
	const onPasteNonImageFiles = useCallback(
		(files: File[]): void => {
			for (const file of files) {
				enqueueDocument(file);
			}
		},
		[enqueueDocument],
	);

	/**
	 * Pasted/dropped image enqueuer — enqueue only, identical to the paperclip
	 * `handleFileSelect` path. The actual upload (`POST
	 * /api/agents/fabric-ai/upload-image`) runs at **send-time** inside
	 * `uploadAttachedImages`, so paste and paperclip share a single upload
	 * pipeline with one source of truth for status transitions and the
	 * eventual `storagePath` returned to the orchestrator.
	 */
	const pastedImageUploader = useCallback(
		async (pasted: File, _signal: AbortSignal): Promise<void> => {
			// Same shaping as the paperclip: a raw screenshot can exceed the
			// provider's per-image cap, or the upload route's body limit
			// (review F37).
			const generation = previewGeneration.current;
			const file = await shapePastedImageForAi(pasted);
			if (generation !== previewGeneration.current) {
				return;
			}
			if (!file) {
				return;
			}
			const id = `paste-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
			const previewUrl = createImagePreview(file);
			setAttachedImages((prev) => [
				...prev,
				{
					id,
					file,
					name: pasted.name || "pasted-image",
					previewUrl,
					status: "pending" as const,
				},
			]);
		},
		[createImagePreview],
	);

	/**
	 * Upload attached images and return their S3 storage paths.
	 * Storage paths (not signed URLs) are passed to workflows so images
	 * can be resolved via the proxy route (/api/storage/image?path=...)
	 * which generates fresh signed URLs on-demand.
	 */
	const uploadAttachedImages = useCallback(async (): Promise<string[]> => {
		const pendingImages = attachedImages.filter(
			(img) => img.status === "pending",
		);
		if (pendingImages.length === 0) {
			// Return storage paths from already-uploaded images
			return attachedImages
				.filter((img) => img.storagePath && img.status === "ready")
				.map((img) => img.storagePath as string);
		}

		const uploadedPaths: string[] = [];

		await Promise.allSettled(
			pendingImages.map(async (img, index) => {
				setAttachedImages((prev) =>
					prev.map((i) =>
						i.id === img.id ? { ...i, status: "uploading" } : i,
					),
				);

				try {
					const formData = new FormData();
					formData.append("file", img.file);
					// Pass organizationId so upload uses the correct tenant prefix
					// (session.activeOrganizationId can be stale in personal context)
					if (organizationId) {
						formData.append("organizationId", organizationId);
					}

					const response = await fetch(
						"/api/agents/fabric-ai/upload-image",
						{
							method: "POST",
							body: formData,
						},
					);

					if (!response.ok) {
						// The platform's own 413 is not JSON; reading it as JSON
						// threw and hid why the upload failed (review F37).
						const body = await response.json().catch(() => null);
						throw new ImageUploadError(
							describeImageUploadFailure(
								response.status,
								body,
								img.name,
							),
						);
					}

					const result = await response.json();
					// Use storagePath (stable) instead of url (signed, expires in 1 hour)
					uploadedPaths[index] = result.storagePath;
					if (ownedPreviewUrls.current.has(img.previewUrl)) {
						localImagePreviews.current.set(
							result.storagePath,
							img.previewUrl,
						);
					}

					setAttachedImages((prev) =>
						prev.map((i) =>
							i.id === img.id
								? {
										...i,
										status: "ready",
										uploadedUrl: result.url,
										storagePath: result.storagePath,
									}
								: i,
						),
					);
				} catch (error) {
					console.error("[ImageUpload] Failed:", error);
					setPendingImagePreviews((prev) =>
						prev.filter((url) => url !== img.previewUrl),
					);
					setAttachedImages((prev) =>
						prev.map((i) =>
							i.id === img.id ? { ...i, status: "error" } : i,
						),
					);
					toast.error(
						error instanceof ImageUploadError
							? error.message
							: `Failed to upload ${img.name}`,
					);
				}
			}),
		);

		return attachedImages.flatMap((image) => {
			const path =
				image.status === "ready"
					? image.storagePath
					: uploadedPaths[
							pendingImages.findIndex(
								(pending) => pending.id === image.id,
							)
						];
			return path ? [path] : [];
		});
	}, [attachedImages, organizationId]);

	/**
	 * Upload pending documents (createUploadUrl → PUT/serverUpload → process),
	 * building the inline envelope for each via the shared `buildAiChatAttachmentEntry`
	 * so the surface carries the filename/body neutralizer with it. Returns the
	 * document IDs (for RAG retrieval) and the inline contexts (extracted text
	 * delivered directly to the model). Mirrors Loom Direct's `uploadAttachments`,
	 * including the `uploadResponse.ok` check — a 403/500 on the presigned PUT
	 * resolves normally, so without it the chip would advance to `ready` on a file
	 * that never stored.
	 */
	const uploadDocuments = useCallback(async (): Promise<{
		documentIds: string[];
		inlineContexts: string[];
		chatId: string | undefined;
	}> => {
		const documentIds: string[] = [];
		const inlineContexts: string[] = [];
		let aiChatId: string | undefined = currentDocumentChatId || undefined;

		const createUploadUrl = sharedDocumentChat(
			(
				input: Parameters<
					typeof orpcClient.ai.documents.createUploadUrl
				>[0],
			) => orpcClient.ai.documents.createUploadUrl(input),
			aiChatId,
		);
		await Promise.allSettled(
			attachedDocuments.map(async (attachedFile, index) => {
				// A retry keeps successful uploads in their original positions.
				if (
					attachedFile.status === "ready" &&
					attachedFile.documentId
				) {
					documentIds[index] = attachedFile.documentId;
					if (attachedFile.contextEntry) {
						inlineContexts[index] = attachedFile.contextEntry;
					}
					return;
				}
				try {
					setAttachedDocuments((prev) =>
						prev.map((f) =>
							f.id === attachedFile.id
								? {
										...f,
										status: "uploading" as const,
										error: undefined,
									}
								: f,
						),
					);

					const {
						documentId,
						signedUploadUrl,
						useServerUpload,
						chatId: returnedChatId,
					} = await createUploadUrl({
						chatId: aiChatId,
						organizationId: organizationId || undefined,
						filename: attachedFile.name,
						mimeType:
							attachedFile.type || "application/octet-stream",
						size: attachedFile.size,
					});

					if (!aiChatId && returnedChatId) {
						aiChatId = returnedChatId;
						adoptDocumentChat(returnedChatId);
					}

					if (signedUploadUrl) {
						const uploadResponse = await fetch(signedUploadUrl, {
							method: "PUT",
							body: attachedFile.file,
							headers: {
								"Content-Type":
									attachedFile.type ||
									"application/octet-stream",
							},
						});
						if (!uploadResponse.ok) {
							throw new Error(
								`Upload failed with status ${uploadResponse.status}`,
							);
						}
					} else if (useServerUpload) {
						const arrayBuffer =
							await attachedFile.file.arrayBuffer();
						const base64 = btoa(
							new Uint8Array(arrayBuffer).reduce(
								(data, byte) =>
									data + String.fromCharCode(byte),
								"",
							),
						);
						await orpcClient.ai.documents.upload({
							documentId,
							fileData: base64,
							mimeType:
								attachedFile.type || "application/octet-stream",
						});
					} else {
						throw new Error("No upload method available");
					}

					setAttachedDocuments((prev) =>
						prev.map((f) =>
							f.id === attachedFile.id
								? {
										...f,
										status: "processing" as const,
										documentId,
										chatId: aiChatId,
									}
								: f,
						),
					);

					// `process` already bounds what it returns, so no client-side
					// budget is applied here (a second cut would report a truncation
					// the user was never subject to).
					const processed = await orpcClient.ai.documents.process({
						documentId,
					});
					const contextEntry = buildAiChatAttachmentEntry(
						attachedFile.name,
						processed?.extractedContent ?? "",
					);

					setAttachedDocuments((prev) =>
						prev.map((f) =>
							f.id === attachedFile.id
								? {
										...f,
										status: "ready" as const,
										extraction: processed?.extraction,
										contextEntry,
									}
								: f,
						),
					);

					documentIds[index] = documentId;
					inlineContexts[index] = contextEntry;
					toast.success(`Uploaded ${attachedFile.name}`);
				} catch (error) {
					console.error("Document upload error:", error);
					setAttachedDocuments((prev) =>
						prev.map((f) =>
							f.id === attachedFile.id
								? {
										...f,
										status: "error" as const,
										error:
											error instanceof Error
												? error.message
												: "Upload failed",
									}
								: f,
						),
					);
					toast.error(
						`Couldn’t upload ${attachedFile.name}. Send again to retry or remove the file.`,
					);
				}
			}),
		);

		return {
			documentIds: documentIds.filter(Boolean),
			inlineContexts: inlineContexts.filter(Boolean),
			chatId: aiChatId,
		};
	}, [
		attachedDocuments,
		currentDocumentChatId,
		organizationId,
		adoptDocumentChat,
	]);

	// `prompt` is set by an in-thread action such as Continue; the composer's
	// Send passes its click event, which is not a string.
	const handleSendMessage = async (
		prompt?: unknown,
		continueFromTurnId?: string,
	) => {
		const text = typeof prompt === "string" ? prompt : input;
		if (!text.trim() || isLoading || preparingSendRef.current) {
			return false;
		}
		if (modelSendGuard.current?.() === false) {
			if (typeof prompt === "string" && !input.trim()) {
				setInput(text);
			}
			return false;
		}
		preparingSendRef.current = true;
		setPendingSend(text.trim());
		setPendingImagePreviews(
			attachedImages
				.filter((image) => image.status !== "error")
				.map((image) => image.previewUrl),
		);
		let handedOff = false;
		const endPreparation = () => {
			handedOff = true;
			preparingSendRef.current = false;
			setPendingSend(null);
		};
		try {
			await performSendMessage(
				prompt,
				continueFromTurnId,
				endPreparation,
			);
		} catch (error) {
			if (handedOff) {
				throw error;
			}
			if (typeof prompt !== "string") {
				setInput(text);
			}
			toast.error("Failed to prepare message");
			console.error("Message preparation failed:", error);
		} finally {
			if (!handedOff) {
				preparingSendRef.current = false;
				setPendingSend(null);
			}
		}
		return handedOff;
	};

	const autoSentRef = useRef(false);
	useEffect(() => {
		if (!autoSendPrompt || autoSentRef.current) {
			return;
		}
		autoSentRef.current = true;
		onAutoSendConsumed?.();
		void handleSendMessage(autoSendPrompt);
	}, [autoSendPrompt]);

	const performSendMessage = async (
		prompt: unknown,
		continueFromTurnId: string | undefined,
		endPreparation: () => void,
	) => {
		const text = typeof prompt === "string" ? prompt : input;
		if (!text.trim() || isLoading) {
			return;
		}

		const content = text.trim();
		// Continue must not wipe a draft the user is still writing.
		if (typeof prompt !== "string") {
			setInput("");
		}

		// Store the message in case we need to retry after connection
		pendingMessageRef.current = content;

		// Check if this should be sent as a follow-up to an in-progress execution
		if (!continueFromTurnId && isFollowUpEnabled && !isComplete) {
			const isModification = hasModificationIndicators(content);
			const success = await sendFollowUp(content, isModification);
			if (success) {
				endPreparation();
				toast.info(
					isModification
						? "Modification request sent"
						: "Follow-up sent",
				);
				return;
			}
			// Follow-up failed — fall through to send as a new execution.
			// Do NOT restore input here: the fallback send below will use `content`
			// directly, and leaving text in the composer would invite duplicate sends.
			toast.info("Follow-up unavailable, starting new execution");
		}

		// Determine if this is a new chat
		// The parent's activeConversationId is the source of truth for intent:
		// - null/undefined = parent wants a new chat
		// - set to a value = parent wants to continue that conversation
		//
		// EXCEPTION: If we created a conversation in this session but parent hasn't
		// updated the prop yet, we should continue that conversation, not start a new one.
		// This handles the race condition where:
		// 1. User sends first message, we create conversation
		// 2. User sends second message before parent receives onConversationCreated callback
		// 3. Without this check, we'd incorrectly treat it as a new chat
		const parentWantsNewChat =
			activeConversationId === null || activeConversationId === undefined;
		const createdInSession = createdConversationInSessionRef.current;
		const isNewChat = parentWantsNewChat && !createdInSession;

		// CRITICAL: If this is a new chat, ensure state is clean
		// This handles the race condition where user sends message before useEffect reset completes
		if (isNewChat) {
			// Clear local component state immediately (don't wait for useEffect)
			if (conversationId) {
				setConversationId(null);
			}
			// Reset session tracking since we're starting fresh
			createdConversationInSessionRef.current = false;
			setCompletedExecutions([]);
			hydratedConversationRef.current = null;
			lastPlanRef.current = null;
			lastCompletedExecutionRef.current = null;
		}

		// Track the user message for the execution record
		lastUserMessageRef.current = content;

		// Initialize execution tracking
		currentExecutionRef.current = createExecutionRecord(
			`exec-${Date.now()}`,
			content,
			reasoningMode,
		);
		approvalHistoryRef.current = [];

		// Move the last completed execution to the collapsible panel (if any)
		// Only do this for follow-up messages in an existing conversation
		if (!isNewChat && lastCompletedExecutionRef.current) {
			// Capture the ref value before the state setter callback to avoid race conditions
			const executionToAdd = lastCompletedExecutionRef.current;
			setCompletedExecutions((prev) => {
				// Only add if not already in the list
				if (
					!prev.some((e) => e != null && e.id === executionToAdd.id)
				) {
					return [...prev, executionToAdd];
				}
				return prev;
			});
			lastCompletedExecutionRef.current = null;
		}

		// For follow-ups, include the full persisted thread context:
		// - completedExecutions contains earlier completed runs
		// - messages contains the latest visible run in the active thread
		const history = isNewChat
			? []
			: [
					...completedExecutions.flatMap((execution) => {
						const threadMessages: Array<{
							role: "user" | "assistant";
							content: string;
						}> = [];

						// A turn still running when the conversation was read
						// has no answer here yet: sent as a bare question, the
						// model would take it as one still to answer.
						if (execution.inProgress) {
							return threadMessages;
						}

						if (execution.userMessage?.trim()) {
							threadMessages.push({
								role: "user",
								content: execution.userMessage,
							});
						}

						// Answers the user gave to clarifying questions in that
						// turn. Without these the clarity gate on the NEXT turn
						// cannot tell it already asked, and asks again — the
						// reported bug (Fizzy #2406).
						for (const c of execution.clarifications ?? []) {
							threadMessages.push({
								role: "user",
								content: formatClarificationTurn(c),
							});
						}

						for (const response of new Set([
							execution.response,
							...(execution.additionalResponses ?? []),
						])) {
							if (!response?.trim()) {
								continue;
							}
							threadMessages.push({
								role: "assistant",
								content:
									stripPersistedAssistantLabelPrefix(
										response,
									),
							});
						}

						return threadMessages;
					}),
					...selectUnpersistedHistory(messages, completedExecutions)
						.filter(
							(m) =>
								!m.isStreaming &&
								!m.isError &&
								(m.role === "user" || m.role === "assistant"),
						)
						.map((m) => ({
							role: m.role,
							content: m.content,
						})),
				];

		// Finish documents before consuming image previews. Never answer from
		// a partial set of sources or discard successful uploads on retry.
		const uploadResult = await uploadDocuments();
		if (uploadResult.documentIds.length !== attachedDocuments.length) {
			if (typeof prompt !== "string") {
				setInput(text);
			}
			return;
		}
		let sessionDocumentIds = uploadResult.documentIds;
		let inlineAttachmentContexts = uploadResult.inlineContexts;
		let documentChatId = uploadResult.chatId;

		// Upload attached images if any. The storage paths feed image
		// editing (`fabric_generate_image`'s input image) and the thumbnails;
		// the chat documents created below are what a vision model sees.
		let newlyAttachedImageUrls: string[] | undefined;
		const turnImages = attachedImages.filter(
			(img) => img.status !== "error",
		);
		if (attachedImages.length > 0) {
			try {
				newlyAttachedImageUrls = await uploadAttachedImages();
				setAttachedImages([]);
			} catch (error) {
				console.error("[ImageUpload] Upload failed:", error);
				toast.error("Failed to upload images");
				if (typeof prompt !== "string") {
					setInput(text);
				}
				return;
			}
		}

		if (attachedDocuments.length) {
			setAttachedDocuments([]);
		}

		// This turn's images also become chat documents, so a vision model
		// receives their pixels (`attachedDocumentIds` is the only channel
		// that carries them). Best-effort: a failed one still leaves the
		// storage path for image editing.
		if (turnImages.length > 0) {
			const imageDocuments = await uploadTurnImagesAsDocuments({
				images: turnImages,
				chatId: documentChatId,
				organizationId: organizationId || undefined,
				documents: orpcClient.ai.documents,
				onUploadError: (name, error) => {
					console.error(
						"[ImageUpload] Vision document failed:",
						error,
					);
					toast.error(`The assistant may not be able to see ${name}`);
				},
			});
			if (imageDocuments.chatId && !documentChatId) {
				documentChatId = imageDocuments.chatId;
				adoptDocumentChat(imageDocuments.chatId);
			}
			sessionDocumentIds = [
				...sessionDocumentIds,
				...imageDocuments.documentIds,
			];
			inlineAttachmentContexts = [
				...inlineAttachmentContexts,
				...imageDocuments.inlineContexts,
			];
		}

		// Thumbnails show only this turn's uploads; the workflow also gets the
		// latest generated image as an edit target (never as a vision document).
		const turnImageUrls = selectTurnImagePaths(newlyAttachedImageUrls);
		const workflowImageUrls = selectTurnImagePaths(
			newlyAttachedImageUrls,
			isNewChat ? undefined : latestGeneratedImagePath(messages),
		);
		lastUserImageUrlsRef.current = turnImageUrls;

		// Create the conversation after attachment preparation. From here the
		// host stays attached until the transport finishes, including a Stop drain.
		setIsPreparingSend(true);
		const thisSend = {};
		try {
			const existingConversationId = isNewChat ? null : conversationId;
			// Only a send that created the conversation saved its question
			// before the turn was admitted; see `handleTurnRefused`. On the
			// agent runtime the run creates it (`handleConversationStarted`).
			const createdConversation =
				existingConversationId === null && transport === "legacy"
					? await ensureConversation(content, documentChatId)
					: null;
			const turnConversationId =
				existingConversationId ?? createdConversation?.conversationId;

			// Only what this send took out of the composer: uploaded images
			// and documents (an image also becomes a vision document). Project
			// or workspace documents attached to the chat stay attached. Set
			// after the last await before `sendMessage`, so an overlapping
			// send still preparing cannot replace it before this one is sent.
			sendInFlightRef.current = {
				send: thisSend,
				carried:
					(newlyAttachedImageUrls?.length ?? 0) > 0 ||
					sessionDocumentIds.length > 0 ||
					inlineAttachmentContexts.length > 0,
				createdConversation,
			};

			// Pass forceNewChat flag and template instructions to ensure hook starts fresh for new chats
			// Template instructions are per-message scope (cleared after sending by ChatInput)
			// Template integration/MCP IDs are merged with enabled IDs for this message only
			// The transport installs its turn UI synchronously in this batch.
			endPreparation();
			await sendMessage(
				content,
				history,
				isNewChat,
				templateInstructions,
				templateIntegrationIds,
				templateMcpConfigIds,
				templateFabricToolIds,
				workflowImageUrls,
				turnImageUrls,
				sessionDocumentIds.length > 0 ? sessionDocumentIds : undefined,
				inlineAttachmentContexts.length > 0
					? inlineAttachmentContexts
					: undefined,
				turnConversationId
					? {
							conversationId: turnConversationId,
							...(continueFromTurnId
								? { continueFromTurnId }
								: {}),
						}
					: transport === "runtime" && documentChatId
						? { documentChatId }
						: undefined,
			);
		} finally {
			setIsPreparingSend(false);
			if (sendInFlightRef.current?.send === thisSend) {
				sendInFlightRef.current = null;
			}
		}
	};

	const handleSuggestionClick = (value: string) => {
		setInput(value);
		inputRef.current?.focus();
	};

	const focusedAgentSuggestions = [
		{
			label: "Capabilities",
			icon: <Search className="h-4 w-4" />,
			value: `Show me what ${_agentName} can help with`,
		},
		{
			label: "Best Input",
			icon: <NotebookPen className="h-4 w-4" />,
			value: `What is the best way to prompt ${_agentName}?`,
		},
		{
			label: "Example",
			icon: <ScrollText className="h-4 w-4" />,
			value: `Give me an example task for ${_agentName}`,
		},
		{
			label: "Try Task",
			icon: <SquareCheckBig className="h-4 w-4" />,
			value: `Use ${_agentName} to help me with this task`,
		},
	];

	const composerContext = {
		workspaceIds: attachedWorkspaceIds,
		mcpConfigIds: selectedConversationMcpIds ?? enabledToolIds ?? undefined,
		agentIds: prioritizedAgentIds?.length
			? (enabledAgentIds ?? undefined)
			: undefined,
		fabricToolIds: prioritizedToolIds?.length
			? (enabledFabricToolIds ?? undefined)
			: undefined,
		integrationIds: enabledIntegrationIds || undefined,
		projectId: attachedProjectId,
	};
	const showComposerActions =
		!compactMode ||
		(showToolPicker && !lockConversationToolPicker) ||
		hasActiveContext(composerContext);
	const welcomeTitle =
		welcomeMode === "focused-agent"
			? `Work with ${_agentName}`
			: "What do you want to get done?";
	const welcomeSubtitle =
		welcomeMode === "focused-agent"
			? _agentDescription ||
				"Fabric will keep this run focused on the selected external agent and its capabilities."
			: "";
	// Use agent-configured starter messages if available, otherwise defaults.
	// Legacy emoji strings (🤖, 🔍, ⚖️, ✍️, etc.) are mapped to crisp modern vector icons.
	const renderStarterIcon = (emoji?: string, label?: string) => {
		const lower = (label ?? "").toLowerCase();
		if (emoji === "🤖" || lower.includes("agent")) {
			return <RobotIcon className="h-4 w-4 text-primary" />;
		}
		if (
			emoji === "🔍" ||
			lower.includes("search") ||
			lower.includes("rag") ||
			lower.includes("query")
		) {
			return (
				<Search className="h-4 w-4 text-blue-600 dark:text-blue-400" />
			);
		}
		if (
			emoji === "✍️" ||
			emoji === "📝" ||
			lower.includes("prompt") ||
			lower.includes("write") ||
			lower.includes("doc")
		) {
			return (
				<NotebookPen className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
			);
		}
		if (
			emoji === "📋" ||
			emoji === "🎯" ||
			lower.includes("task") ||
			lower.includes("plan")
		) {
			return (
				<SquareCheckBig className="h-4 w-4 text-amber-600 dark:text-amber-400" />
			);
		}
		return <ScrollText className="h-4 w-4 text-primary" />;
	};

	const agentSuggestions =
		agentStarterMessages && agentStarterMessages.length > 0
			? agentStarterMessages.map((msg) => ({
					label: msg.label,
					icon: renderStarterIcon(msg.emoji, msg.label),
					value: msg.prompt,
				}))
			: null;

	const welcomeSuggestions =
		agentSuggestions ??
		(welcomeMode === "focused-agent"
			? focusedAgentSuggestions
			: chatStarters);
	const welcomeTips =
		welcomeMode === "focused-agent"
			? [
					{
						text: "Only the selected agent can receive work from this chat.",
					},
				]
			: [];
	// Completed turns sit still during streamed updates unless their data or
	// shared render inputs change (Fizzy #3443). Row events use the latest
	// handlers through useStableHandlers, including after a skipped render.
	const rowActions = useStableHandlers({
		// A widget must never consume a draft or piggyback on pending uploads.
		sendAppMessage: async (text: string) => {
			if (
				input.trim() ||
				attachedImages.length ||
				attachedDocuments.length ||
				templateInstructions ||
				templateIntegrationIds.length ||
				templateMcpConfigIds.length ||
				templateFabricToolIds.length ||
				isLoading ||
				preparingSendRef.current
			) {
				toast.info(
					"Finish your current message before sending from an app.",
				);
				return false;
			}
			return handleSendMessage(text);
		},
		openFrame,
		continue: (prompt: string) => void handleSendMessage(prompt),
		setLightboxImageUrl,
	});
	const completedTurnDeps = [
		attachedProjectId,
		organizationId,
		organizationSlug,
		userAvatarSrc,
		userDisplayName,
		activeFrame?.frameId,
		excalidrawAutoInsertChatScope,
		messages.length === 0,
		isLoading,
	];

	const isEmptyThread =
		pendingSend === null &&
		messages.length === 0 &&
		completedExecutions.length === 0 &&
		!liveMultiAgentView &&
		!(state.status === "failed" && state.result?.error);
	const isWelcome = isEmptyThread && !compactMode;
	// The picker itself displays a single model. Keep a separate badge for
	// an agent, an inactive choice or a multi-agent comparison.
	const showPickBadge = Boolean(
		selectedAgent &&
			(!selectedAgent.modelOverride ||
				inactiveProviderNote ||
				multiAgent.extraAgents.length),
	);
	const hasHeaderSelection =
		showAgentPicker &&
		(compactMode || showPickBadge || multiAgent.extraAgents.length > 0);
	const modelPicker =
		hasMounted && showAgentPicker ? (
			<AgentModelPicker
				sendGuard={modelSendGuard}
				onLocalDefault={
					persistAgentSelection.isIdle &&
					isWelcome &&
					!conversationId &&
					!activeConversationId &&
					agentSelectionQuery.isSuccess &&
					agentSelectionQuery.data != null &&
					!agentSelectionQuery.data.selectedAgents.length &&
					!agentSelectionQuery.data.defaultAgent
						? setSelectedAgent
						: undefined
				}
				selectedAgents={[
					...(selectedAgent ? [selectedAgent] : []),
					...multiAgent.extraAgents,
				]}
				onToggleAgent={handleToggleAgent}
				organizationId={organizationId}
				catalog={agentPickerCatalog}
			/>
		) : null;
	const isDrawerStart = isEmptyThread && compactMode;

	const latestSessionReply =
		messages.at(-1)?.role === "assistant"
			? messages.at(-1)?.content
			: completedExecutions.at(-1)?.response;
	const guide = latestSessionReply
		? guideCheckpoint(latestSessionReply)
		: null;
	const showSessionActions =
		!input.trim() &&
		!isLoading &&
		!isPreparingSend &&
		!pendingSend &&
		!attachedImages.length &&
		!attachedDocuments.length &&
		!templateInstructions &&
		!!latestSessionReply &&
		!templateIntegrationIds.length &&
		!templateMcpConfigIds.length &&
		!templateFabricToolIds.length &&
		(guide || hasTutorQuestion(latestSessionReply));
	const glideRef = useComposerGlide(isWelcome, pendingSend !== null);
	const composer = (
		<div
			ref={compactMode ? undefined : glideRef}
			data-stella-dock={!isWelcome && !compactMode ? "" : undefined}
			className={cn(
				isWelcome ? "w-full" : "bg-background px-3 sm:px-4 pt-2 pb-3",
			)}
		>
			<div className={cn("min-w-0", !isWelcome && "max-w-3xl mx-auto")}>
				{(shownBudgetStop ||
					(liveTurnIsLatest && state.handoffRecommended)) &&
					!isLoading &&
					(shownBudgetStop || state.status !== "cancelled") &&
					conversationId && (
						<ConversationHandoffCard
							parentConversationId={conversationId}
							reason={state.handoffRecommended?.reason ?? ""}
							summary={stopSummary}
							budgetStop={shownBudgetStop}
							organizationId={organizationId}
							busy={isPreparingSend || isLoading}
							onContinueInChat={
								shownBudgetStop && stoppedTurnId
									? async () => {
											await handleSendMessage(
												"Continue",
												stoppedTurnId,
											);
										}
									: undefined
							}
							onContinue={(newConversationId) => {
								void queryClient.invalidateQueries({
									queryKey: ["agents", "conversations"],
								});
								onConversationCreated?.(newConversationId);
							}}
						/>
					)}
				{showSessionActions && (
					<fieldset
						aria-label={
							guide ? "Guide controls" : "Answer the tutor"
						}
						className="mb-2 flex flex-wrap items-center gap-1"
					>
						{(guide
							? guideActions(guide.step)
							: [
									"A",
									"B",
									"C",
									latestSessionReply.includes("· Try again")
										? "Show answer"
										: "Hint",
									"Wrap up",
								]
						).map((answer) => (
							<Button
								key={answer}
								size="sm"
								variant={
									answer.length === 1 ? "outline" : "ghost"
								}
								aria-label={
									answer.length === 1
										? `Choose ${answer}`
										: answer
								}
								onClick={() =>
									void rowActions.sendAppMessage(answer)
								}
							>
								{answer}
							</Button>
						))}
					</fieldset>
				)}
				<ChatInput
					ref={inputRef}
					value={notes}
					starter={starter}
					evidence={evidence}
					needsMeetingNotes={
						isMeetingStarter &&
						isWelcome &&
						!conversationId &&
						!attachedProjectId &&
						!attachedWorkspaceIds?.length &&
						!attachedImages.length &&
						!attachedDocuments.length
					}
					pinHeader={Boolean(
						hasActiveContext(composerContext) ||
							showPickBadge ||
							multiAgent.extraAgents.length ||
							lockConversationToolPicker,
					)}
					onChange={editNotes}
					onSend={handleSendMessage}
					onStop={
						isLoading || isAwaitingApproval
							? handleStopFromButton
							: undefined
					}
					// Stop is visible while the workflow is paused on
					// `pendingApproval` (AC-9 / decision 20) — cancel
					// implicitly rejects the proposed step.
					pendingApproval={isAwaitingApproval}
					isLoading={isLoading || pendingSend !== null}
					variant={compactMode ? "default" : "hero"}
					modelPickerSlot={
						compactMode || isWelcome ? undefined : modelPicker
					}
					hasHeaderContent={hasHeaderSelection || showComposerActions}
					placeholder={
						(isDrawerStart && drawerStart?.placeholder) ||
						"Message Stella…"
					}
					attachTooltip="Attach files"
					attachDisabled={false}
					onAttachClick={handleAttachClick}
					enableImagePaste={true}
					imageUploader={pastedImageUploader}
					onPasteNonImageFiles={onPasteNonImageFiles}
					topSlot={
						attachedImages.length > 0 ||
						attachedDocuments.length > 0 ? (
							<div className="space-y-2">
								{attachedImages.length > 0 && (
									<div className="flex flex-wrap gap-2 p-2">
										{attachedImages.map((img) => (
											<div
												key={img.id}
												className="relative group rounded-lg overflow-hidden border border-border bg-muted/50"
												style={{
													width: 72,
													height: 72,
												}}
											>
												{/* biome-ignore lint/performance/noImgElement: existing preview UI */}
												<img
													src={img.previewUrl}
													alt={img.name}
													className="w-full h-full object-cover"
												/>
												{img.status === "uploading" && (
													<div className="absolute inset-0 bg-black/40 flex items-center justify-center">
														<Loader2 className="h-4 w-4 animate-spin text-white" />
													</div>
												)}
												{img.status === "error" && (
													<div className="absolute inset-0 bg-red-500/40 flex items-center justify-center">
														<AlertCircle className="h-4 w-4 text-white" />
													</div>
												)}
												<button
													type="button"
													onClick={() =>
														removeAttachedImage(
															img.id,
														)
													}
													className="absolute top-0.5 right-0.5 bg-black/60 text-white rounded-full w-5 h-5 flex items-center justify-center text-xs opacity-0 group-hover:opacity-100 transition-opacity"
												>
													&times;
												</button>
											</div>
										))}
									</div>
								)}
								{attachedDocuments.length > 0 && (
									<CopilotSidebarAttachments
										files={attachedDocuments}
										onRemove={removeDocument}
										textareaRef={inputRef}
									/>
								)}
							</div>
						) : undefined
					}
					projectId={attachedProjectId ?? undefined}
					enableFileMentions={!!attachedProjectId}
					enableStoryMentions={!!attachedProjectId}
					enableUserMentions={!!organizationId}
					organizationId={organizationId}
					enableTemplateMentions={true}
					initialSelectedTemplates={sessionTemplates}
					onSelectedTemplatesChange={onSessionTemplatesChange}
					onMergedInstructionsChange={setTemplateInstructions}
					onMergedIntegrationIdsChange={setTemplateIntegrationIds}
					onMergedMcpConfigIdsChange={setTemplateMcpConfigIds}
					onMergedFabricToolIdsChange={setTemplateFabricToolIds}
					headerSlot={
						<ChatComposerHeader
							compact={compactMode}
							showSelection={hasHeaderSelection}
							showActions={showComposerActions}
							selection={
								hasMounted &&
								showAgentPicker && (
									<div className="flex items-center gap-2">
										{compactMode && modelPicker}
										{selectedAgent && showPickBadge ? (
											<Badge
												variant="secondary"
												className="gap-1 rounded-full"
												title={
													inactiveProviderNote ??
													(activeModelOverride
														? undefined
														: "Chosen on Direct. An agent doesn't set the orchestrator's model — pick a model to change it.")
												}
											>
												<RobotIcon className="h-3 w-3" />
												<AgentVersionIdentity
													name={selectedAgent.name}
													instanceId={getSelectedAgentInstanceId(
														selectedAgent,
													)}
													organizationId={
														organizationId
													}
												/>
												{/* An agent carries no
												    model of its own, so
												    it cannot drive this
												    engine. Labelled
												    rather than dropped:
												    vanishing reads as
												    the selection having
												    been lost. */}
												{(!activeModelOverride ||
													inactiveProviderNote) && (
													<span className="text-highlight-ink">
														not applied
													</span>
												)}
												<button
													type="button"
													onClick={() =>
														handleToggleAgent(
															selectedAgent,
														)
													}
													aria-label={`Clear ${selectedAgent.name}`}
													className="ml-0.5 text-muted-foreground hover:text-foreground transition-colors"
												>
													<XIcon className="h-3 w-3" />
												</button>
											</Badge>
										) : null}
										<MultiAgentPickBadges
											agents={multiAgent.extraAgents}
											organizationId={organizationId}
											onRemove={handleToggleAgent}
										/>
									</div>
								)
							}
						>
							{hasMounted && (
								<>
									<ActiveContextIndicator
										className={
											compactMode
												? undefined
												: "flex-nowrap"
										}
										{...composerContext}
										onProjectRemove={removeProject}
										projectRemoveDisabled={
											isRemovingProject
										}
										prioritizedToolIds={prioritizedToolIds}
										prioritizedAgentIds={
											prioritizedAgentIds
										}
										prioritizedMcpConfigIds={
											prioritizedMcpConfigIds
										}
										prioritizedIntegrationIds={
											prioritizedIntegrationIds
										}
										onToolPrioritize={onToolPrioritize}
										onAgentPrioritize={onAgentPrioritize}
										onMcpPrioritize={onMcpPrioritize}
										onIntegrationPrioritize={
											onIntegrationPrioritize
										}
										organizationId={organizationId}
									/>
									{showToolPicker &&
										!lockConversationToolPicker && (
											<Button
												type="button"
												variant="ghost"
												size="sm"
												className="h-7 gap-1.5 px-2 text-xs text-muted-foreground"
												onClick={() =>
													setConversationToolPickerOpen(
														true,
													)
												}
											>
												<Wrench className="size-3.5" />
												Chat tools
											</Button>
										)}
									{!compactMode &&
										(state.plan ||
											artifactSources.length > 0 ||
											documentArtifacts.length > 0) && (
											<ArtifactsPanelTrigger
												onClick={() =>
													setIsArtifactsPanelOpen(
														true,
													)
												}
												planSteps={
													state.plan?.steps.length ||
													0
												}
												completedSteps={completedSteps}
												documentsCount={
													documentArtifacts.length
												}
												sourcesCount={
													artifactSources.length
												}
												isActive={isArtifactsPanelOpen}
											/>
										)}
									{!compactMode && (
										<MemoryPanelTrigger
											onClick={() =>
												setIsMemoryPanelOpen(true)
											}
											isActive={isMemoryPanelOpen}
										/>
									)}
								</>
							)}
						</ChatComposerHeader>
					}
				/>
			</div>
		</div>
	);

	if (activeConversationId && !hasMounted) {
		return <ChatRestoreLoading />;
	}
	return (
		<div className="flex h-full overflow-hidden">
			<div
				className={cn(
					"flex min-w-0 flex-1 flex-col",
					isDrawerStart &&
						"overflow-y-auto pt-[clamp(1rem,15dvh,8rem)] pb-4 [&>*]:shrink-0",
				)}
			>
				<LiveAnnouncerRegion
					data-testid="send-preparation-status"
					announcement={
						pendingSend !== null ? "Preparing message…" : ""
					}
				/>
				{/* Messages Area. A failed turn with nothing else in the
				    thread (a message refused before it ran, in a chat with
				    no earlier turns) still needs the thread, where its
				    notice renders, rather than the landing. */}

				{isEmptyThread ? (
					compactMode ? (
						<h2 className="mx-auto w-full max-w-3xl px-4 text-portal-section font-medium text-foreground">
							{evidence
								? briefT("askSources")
								: (drawerStart?.title ??
									"What can I help you with?")}
						</h2>
					) : (
						<ChatWelcome
							modelPicker={modelPicker}
							drafting={Boolean(input.trim())}
							title={
								evidence ? briefT("askSources") : welcomeTitle
							}
							subtitle={welcomeSubtitle}
							suggestions={welcomeSuggestions}
							categories={[]} // No categories for orchestrator - keep it focused
							onSuggestionClick={handleSuggestionClick}
							composer={composer}
							tips={welcomeTips}
							resume={
								recentConversation && onResumeConversation
									? {
											title: recentConversation.title,
											lastActiveLabel: `Last active ${formatDistanceToNow(
												new Date(
													recentConversation.updatedAt,
												),
												{ addSuffix: true },
											)}`,
											onResume: () =>
												onResumeConversation(
													recentConversation.id,
												),
										}
									: null
							}
						/>
					)
				) : (
					<Conversation
						initial="instant"
						resize="instant"
						className="flex-1"
					>
						<ConversationContent className="stella-transcript space-y-4 max-w-3xl mx-auto px-3 sm:px-4 py-5 overflow-x-hidden">
							{/* Carried-over context banner (shown for conversations created
								via "Continue in new chat" handoff). Renders the parent's
								exhaustion-synthesis summary as a collapsed banner so the
								message list itself stays clean. */}
							{conversationData?.carriedOverSummary && (
								<CarriedOverContextBanner
									summary={
										conversationData.carriedOverSummary
									}
									carriedOverAt={
										conversationData.carriedOverAt ?? null
									}
								/>
							)}
							{state.contextCompactions.length > 0 && (
								<ContextCompactionNotice
									compactions={state.contextCompactions}
								/>
							)}
							{/* Completed executions - each with its user message followed by step-by-step results */}
							{completedExecutions
								.filter(
									(e) =>
										e != null &&
										e.userMessage != null &&
										!multiAgent.showsLive(e),
								)
								.map((execution, index, shown) => (
									<MemoizedRow
										key={execution.id}
										deps={[
											execution,
											index === shown.length - 1,
											...completedTurnDeps,
										]}
										render={() =>
											execution.multiAgent ? (
												<MultiAgentTurnRow
													question={
														execution.userMessage
													}
													record={
														execution.multiAgent
													}
													organizationId={
														organizationId
													}
													organizationSlug={
														organizationSlug
													}
													chatScope={
														excalidrawAutoInsertChatScope
													}
												/>
											) : (
												<div className="space-y-4">
													{/* User's question */}
													{execution.userMessageClarification ? (
														<AnsweredClarification
															turn={
																execution.userMessageClarification
															}
														/>
													) : (
														execution.userMessage && (
															<Message
																from="user"
																className="py-2"
															>
																<MessageContent variant="flat">
																	{execution.imageUrls &&
																		execution
																			.imageUrls
																			.length >
																			0 && (
																			<div className="flex gap-2 mb-2 flex-wrap">
																				{execution.imageUrls.map(
																					(
																						url,
																					) => (
																						<button
																							key={
																								url
																							}
																							type="button"
																							onClick={() =>
																								rowActions.setLightboxImageUrl(
																									storagePathToProxyUrl(
																										url,
																										organizationId,
																									),
																								)
																							}
																							className="cursor-pointer"
																						>
																							<Image
																								src={thumbnailUrl(
																									url,
																									organizationId,
																								)}
																								alt="Attached"
																								width={
																									80
																								}
																								height={
																									80
																								}
																								unoptimized
																								className="h-20 w-20 rounded-md border object-cover transition-shadow hover:ring-2 hover:ring-primary"
																							/>
																						</button>
																					),
																				)}
																			</div>
																		)}
																	<StellaPrompt>
																		{
																			execution.userMessage
																		}
																	</StellaPrompt>
																</MessageContent>
															</Message>
														)
													)}

													{execution.clarifications?.map(
														(turn, index) => (
															<AnsweredClarification
																key={`${execution.id}-clarification-${index}`}
																turn={turn}
															/>
														),
													)}

													<StellaReplyLabel />
													{/* Execution Plan (if available) */}
													{execution.plan &&
														execution.plan.steps
															.length > 0 && (
															<div className="w-full min-w-0">
																<Plan
																	title="Execution Plan"
																	description={
																		execution
																			.plan
																			.description ||
																		undefined
																	}
																	defaultCollapsed={
																		true
																	}
																	steps={execution.plan.steps.map(
																		(
																			step,
																		): PlanStep => ({
																			id: step.id,
																			title: step.description,
																			description:
																				step.executor
																					? `Assigned to: ${
																							AGENT_DISPLAY_INFO[
																								step.executor as keyof typeof AGENT_DISPLAY_INFO
																							]
																								?.name ||
																							step.executor
																						}`
																					: undefined,
																			status: "completed" as PlanStepStatus,
																		}),
																	)}
																/>
															</div>
														)}

													{/* Step-by-step execution results */}
													<div className="w-full min-w-0 space-y-4 overflow-hidden">
														<div className="flex-1 min-w-0 space-y-4 overflow-hidden">
															{execution.stepResults.map(
																(
																	result,
																	resultIdx,
																) => {
																	const isLastStep =
																		resultIdx ===
																		execution
																			.stepResults
																			.length -
																			1;

																	return (
																		<div
																			key={
																				result.stepId
																			}
																			className="space-y-3"
																		>
																			{/* Step description header */}
																			{execution
																				.stepResults
																				.length >
																				1 && (
																				<div className="flex items-center gap-2 text-xs text-muted-foreground flex-wrap">
																					{result.status ===
																					"error" ? (
																						<AlertCircle className="h-3.5 w-3.5 text-destructive" />
																					) : (
																						<CheckCircle2 className="h-3.5 w-3.5 text-success" />
																					)}
																					<span className="font-medium">
																						Step{" "}
																						{resultIdx +
																							1}
																						:
																					</span>
																					<span>
																						{
																							result.stepDescription
																						}
																					</span>
																				</div>
																			)}

																			{/* Tool calls - collapsible section */}
																			{result
																				.toolCalls
																				.length >
																				0 && (
																				<Collapsible
																					defaultOpen={
																						false
																					}
																				>
																					<CollapsibleTrigger className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors cursor-pointer py-1 group">
																						<ChevronRight className="h-3 w-3 transition-transform group-data-[state=open]:rotate-90" />
																						<Wrench className="h-3 w-3" />
																						<span>
																							{
																								result
																									.toolCalls
																									.length
																							}{" "}
																							tool
																							call
																							{result
																								.toolCalls
																								.length !==
																							1
																								? "s"
																								: ""}
																						</span>
																					</CollapsibleTrigger>
																					<CollapsibleContent>
																						<ToolCallList
																							toolCalls={toToolCallItems(
																								result.toolCalls,
																								`${execution.id}-${result.stepId}`,
																								(
																									tc,
																									idx,
																								): ToolCallItem => ({
																									id: `${execution.id}-${result.stepId}-${idx}`,
																									name: tc.name,
																									args: tc.args,
																									result: tc.result,
																									status: tc.status,
																									error:
																										tc.status ===
																										"error"
																											? String(
																													tc.result,
																												)
																											: undefined,
																								}),
																							)}
																							defaultOpen={
																								false
																							}
																							getInputSummary={
																								orchestratorToolInputSummary
																							}
																							activeFrameId={
																								activeFrame?.frameId
																							}
																							onOpenFrame={
																								rowActions.openFrame
																							}
																						/>
																					</CollapsibleContent>
																				</Collapsible>
																			)}

																			{/* MCP App interactive UIs — persisted tool calls rendered after page refresh */}
																			{result.toolCalls
																				.filter(
																					(
																						tc,
																					) =>
																						(
																							tc as any
																						)
																							.mcpAppResourceUri &&
																						(
																							tc as any
																						)
																							.mcpAppConfigId &&
																						tc.status ===
																							"success",
																				)
																				.map(
																					(
																						tc,
																					) => (
																						<div
																							key={`completed-${execution.id}-${result.stepId}-${tc.id}`}
																						>
																							<McpAppFrame
																								onSendMessage={
																									rowActions.sendAppMessage
																								}
																								resourceUri={
																									(
																										tc as any
																									)
																										.mcpAppResourceUri
																								}
																								configId={
																									(
																										tc as any
																									)
																										.mcpAppConfigId
																								}
																								organizationId={
																									organizationId
																								}
																								toolArgs={
																									tc.args as Record<
																										string,
																										unknown
																									>
																								}
																								toolResult={
																									tc.result
																								}
																								className="mt-3"
																							/>
																							<ExcalidrawAutoInsertSlot
																								toolCall={{
																									id: tc.id,
																									mcpAppResourceUri:
																										(
																											tc as any
																										)
																											.mcpAppResourceUri,
																									mcpAppConfigId:
																										(
																											tc as any
																										)
																											.mcpAppConfigId,
																									args: tc.args,
																									result: tc.result,
																								}}
																								chatMessageId={`${execution.id}-${result.stepId}-${tc.id}`}
																								chatScope={
																									excalidrawAutoInsertChatScope
																								}
																								organizationSlug={
																									organizationSlug
																								}
																							/>
																						</div>
																					),
																				)}

																			{/* Step response: last step shows prominently, others in collapsed Reasoning */}
																			{result.response && (
																				<div>
																					{isLastStep ? (
																						// Final answer - show prominently
																						<Response
																							projectPrompt={
																								execution.userMessage
																							}
																							organizationId={
																								organizationId
																							}
																							projectId={
																								attachedProjectId
																							}
																							evidence={{
																								steps: execution.stepResults,
																							}}
																							className={
																								ASSISTANT_RESPONSE_SHELL_CLASSNAME
																							}
																						>
																							{stripPersistedAssistantLabelPrefix(
																								result.response,
																							)}
																						</Response>
																					) : (
																						// Intermediate step - show in collapsed Reasoning
																						<Reasoning
																							isStreaming={
																								false
																							}
																							duration={
																								result.durationMs
																									? Math.ceil(
																											result.durationMs /
																												1000,
																										)
																									: undefined
																							}
																						>
																							<ReasoningTrigger />
																							<ReasoningContent>
																								{stripPersistedAssistantLabelPrefix(
																									result.response,
																								)}
																							</ReasoningContent>
																						</Reasoning>
																					)}
																				</div>
																			)}
																		</div>
																	);
																},
															)}

															{/* Chart artifacts from execution.artifacts (fallback for persisted charts) */}
															{execution.artifacts
																?.filter(
																	(a) =>
																		a.type ===
																			"chart" &&
																		a.content,
																)
																.map(
																	(
																		artifact,
																	) => {
																		try {
																			const chartData =
																				JSON.parse(
																					artifact.content ||
																						"{}",
																				);
																			if (
																				isChartArtifact(
																					chartData,
																				)
																			) {
																				return (
																					<ChartCard
																						key={
																							artifact.id
																						}
																						artifact={
																							chartData
																						}
																					/>
																				);
																			}
																		} catch (e) {
																			console.error(
																				"[FabricChat] Failed to parse chart artifact:",
																				e,
																			);
																		}
																		return null;
																	},
																)}

															{/* A recovered final answer stays visible beside partial browser steps.
												    A step already showing that exact answer is not repeated. */}
															{execution.error &&
																!execution.terminalStatus && (
																	<ChatFailureNotice
																		content={
																			execution.response
																		}
																		error={
																			execution.error
																		}
																	/>
																)}
															{showsSavedAnswer(
																execution,
															) && (
																<Response
																	projectPrompt={
																		execution.userMessage
																	}
																	organizationId={
																		organizationId
																	}
																	projectId={
																		attachedProjectId
																	}
																	evidence={{
																		steps: execution.stepResults,
																	}}
																	className={
																		ASSISTANT_RESPONSE_SHELL_CLASSNAME
																	}
																>
																	{stripPersistedAssistantLabelPrefix(
																		execution.response,
																	)}
																</Response>
															)}

															{execution.additionalResponses
																?.filter(
																	(
																		response,
																	) =>
																		!execution.stepResults.some(
																			(
																				step,
																			) =>
																				step.response ===
																				response,
																		),
																)
																.map(
																	(
																		response,
																	) => (
																		<div
																			key={
																				response
																			}
																		>
																			<p className="text-sm text-muted-foreground">
																				Saved
																				response
																			</p>
																			<Response
																				projectPrompt={
																					execution.userMessage
																				}
																				organizationId={
																					organizationId
																				}
																				projectId={
																					attachedProjectId
																				}
																				evidence={{
																					steps: execution.stepResults,
																				}}
																				className={
																					ASSISTANT_RESPONSE_SHELL_CLASSNAME
																				}
																			>
																				{stripPersistedAssistantLabelPrefix(
																					response,
																				)}
																			</Response>
																		</div>
																	),
																)}

															{execution.terminalStatus ===
																"CANCELLED" && (
																<StoppedIndicator />
															)}
															{execution.inProgress && (
																<output
																	className="block text-sm text-muted-foreground"
																	aria-live="polite"
																>
																	Still
																	running when
																	this
																	conversation
																	was opened
																</output>
															)}
															{(execution.terminalStatus ===
																"FAILED" ||
																execution.terminalStatus ===
																	"LIMITED") && (
																<div className="flex items-start gap-2.5 rounded-xl border border-destructive/30 bg-destructive/[0.06] px-4 py-3 text-sm leading-5">
																	<AlertCircle
																		className="mt-0.5 size-4 shrink-0 text-destructive"
																		aria-hidden="true"
																	/>
																	<div className="min-w-0 space-y-0.5">
																		<output
																			className="block font-medium text-foreground"
																			aria-live="polite"
																		>
																			{execution.terminalStatus ===
																			"FAILED"
																				? "The request did not go through"
																				: "Answer may be incomplete"}
																		</output>
																		{execution.terminalReason && (
																			<p className="text-xs text-muted-foreground">
																				{aiUsageLimitPausedText(
																					execution.terminalReason,
																				) ??
																					execution.terminalReason}
																			</p>
																		)}
																	</div>
																</div>
															)}
															{execution.terminalReason &&
																execution.terminalStatus !==
																	"COMPLETED" &&
																execution.terminalStatus !==
																	"FAILED" &&
																execution.terminalStatus !==
																	"LIMITED" && (
																	<p className="text-sm text-muted-foreground">
																		{
																			execution.terminalReason
																		}
																	</p>
																)}
															{execution.limitSignals?.map(
																(
																	signal,
																	signalIndex,
																) => (
																	<p
																		key={`${signal.kind}-${signalIndex}`}
																		className="text-sm text-muted-foreground"
																	>
																		{
																			signal.message
																		}
																	</p>
																),
															)}

															<StellaSources
																steps={
																	execution.stepResults
																}
															/>
															<StellaReplyFooter
																answer={stripPersistedAssistantLabelPrefix(
																	showsSavedAnswer(
																		execution,
																	)
																		? execution.response
																		: execution.stepResults.at(
																				-1,
																			)
																				?.response,
																)}
																assistantName={
																	selectedAgent?.instanceId
																		? undefined
																		: _agentName
																}
																model={
																	execution.model
																}
															/>
															{execution.apiBilling && (
																<ApiBillingNotice
																	apiBilling={
																		execution.apiBilling
																	}
																/>
															)}

															{/* The answer stopped at the output ceiling
												    (review F25). Continue is offered only on
												    the latest turn of a reloaded thread. */}
															{execution.truncated && (
																<TruncationNotice
																	truncated={
																		execution.truncated
																	}
																	onContinue={
																		index ===
																			shown.length -
																				1 &&
																		messages.length ===
																			0
																			? rowActions.continue
																			: undefined
																	}
																	disabled={
																		isLoading
																	}
																/>
															)}
														</div>
													</div>
												</div>
											)
										}
									/>
								))}
							{liveMultiAgentView && (
								<MultiAgentTurnRow
									question={liveMultiAgentView.question}
									view={liveMultiAgentView}
									organizationId={organizationId}
									organizationSlug={organizationSlug}
									chatScope={excalidrawAutoInsertChatScope}
									onAnswer={multiAgent.answer}
								/>
							)}

							{/* Current user message (only if not in completedExecutions) */}
							{liveUserMessages.map((message) => (
								<MemoizedRow
									key={message.id}
									deps={[
										message,
										organizationId,
										userAvatarSrc,
										userDisplayName,
									]}
									render={() => {
										const clarification =
											clarificationOf(message);
										if (clarification) {
											return (
												<AnsweredClarification
													key={message.id}
													turn={clarification}
												/>
											);
										}
										return (
											<Message
												key={message.id}
												from="user"
												className="py-2"
											>
												<MessageContent variant="flat">
													{message.imageUrls &&
														message.imageUrls
															.length > 0 && (
															<div className="flex gap-2 mb-2 flex-wrap">
																{message.imageUrls.map(
																	(url) => (
																		<button
																			key={
																				url
																			}
																			type="button"
																			onClick={() =>
																				rowActions.setLightboxImageUrl(
																					storagePathToProxyUrl(
																						url,
																						organizationId,
																					),
																				)
																			}
																			className="cursor-pointer"
																		>
																			<Image
																				src={thumbnailUrl(
																					url,
																					organizationId,
																				)}
																				alt="Attached"
																				width={
																					80
																				}
																				height={
																					80
																				}
																				unoptimized
																				className="h-20 w-20 rounded-md border object-cover transition-shadow hover:ring-2 hover:ring-primary"
																			/>
																		</button>
																	),
																)}
															</div>
														)}
													{message.clarification && (
														<p className="mb-1 text-muted-foreground text-xs">
															{
																message
																	.clarification
																	.question
															}
														</p>
													)}
													<StellaPrompt>
														{message.clarification
															? message
																	.clarification
																	.answer
															: message.content}
													</StellaPrompt>
												</MessageContent>
											</Message>
										);
									}}
								/>
							))}

							{/* Execution Plan - Show when plan is available and not yet completed */}
							{state.plan &&
								state.plan.steps.length > 0 &&
								!completedExecutions.some(
									(e) =>
										e != null && e.id === state.executionId,
								) && (
									<div className="w-full min-w-0 space-y-4">
										<Plan
											title="Execution Plan"
											description={
												state.plan.description ||
												undefined
											}
											defaultCollapsed={
												!state.plan.steps.some(
													(s) =>
														s.status ===
															"in_progress" ||
														s.status ===
															"awaiting_approval",
												)
											}
											steps={state.plan.steps.map(
												(step): PlanStep => ({
													id: step.id,
													title: step.description,
													description: step.executor
														? `Assigned to: ${
																AGENT_DISPLAY_INFO[
																	step.executor as keyof typeof AGENT_DISPLAY_INFO
																]?.name ||
																step.executor
															}`
														: undefined,
													status: (step.status ===
													"complete"
														? "completed"
														: step.status ===
																	"in_progress" ||
																step.status ===
																	"awaiting_approval"
															? "in-progress"
															: step.status ===
																		"error" ||
																	step.status ===
																		"skipped"
																? "failed"
																: "pending") as PlanStepStatus,
												}),
											)}
										/>
									</div>
								)}

							{/* Step Results - Sequential: each step shows tool calls then response */}
							{/* Don't render if execution is complete AND already in completedExecutions (to avoid duplication) */}
							{(stepResults.length > 0 ||
								streamingToolCalls.length > 0 ||
								effectiveCurrentStep) &&
								!completedExecutions.some(
									(e) =>
										e != null && e.id === state.executionId,
								) && (
									<div className="w-full min-w-0 space-y-4 overflow-hidden">
										<div className="flex-1 min-w-0 space-y-4 overflow-hidden">
											{/* Completed steps - each with its tool calls then response */}
											{stepResults.map(
												(result, resultIdx) => {
													// Look up executor from the plan
													const planStep =
														state.plan?.steps.find(
															(s) =>
																s.id ===
																result.stepId,
														);
													let executor =
														planStep?.executor;

													// If no executor from plan, try to extract from delegate tool call
													if (!executor) {
														const delegateCall =
															result.toolCalls.find(
																(tc) =>
																	tc.name.startsWith(
																		"delegate:",
																	),
															);
														if (delegateCall) {
															executor =
																delegateCall.name.replace(
																	"delegate:",
																	"",
																);
														}
													}

													// Check if there was a delegation error
													const delegationError =
														result.toolCalls.find(
															(tc) =>
																tc.name.startsWith(
																	"delegate:",
																) &&
																tc.status ===
																	"error",
														);

													// Is this the last step?
													const isLastStep =
														resultIdx ===
														stepResults.length - 1;

													return (
														<div
															key={result.stepId}
															className="space-y-3"
														>
															{/* Step description header */}
															{stepResults.length >
																1 && (
																<div className="flex items-center gap-2 text-xs text-muted-foreground flex-wrap">
																	{result.status ===
																	"error" ? (
																		<AlertCircle className="h-3.5 w-3.5 text-destructive" />
																	) : (
																		<CheckCircle2 className="h-3.5 w-3.5 text-success" />
																	)}
																	<span className="font-medium">
																		Step{" "}
																		{resultIdx +
																			1}
																		:
																	</span>
																	<span>
																		{
																			result.stepDescription
																		}
																	</span>
																	{executor && (
																		<span
																			className={cn(
																				"px-1.5 py-0.5 rounded text-[10px] font-medium",
																				delegationError
																					? "bg-red-100 dark:bg-red-900/30 text-destructive"
																					: "bg-primary/10 text-primary-ink",
																			)}
																		>
																			{delegationError
																				? `${executor} (fallback)`
																				: executor}
																		</span>
																	)}
																</div>
															)}

															{/* CUGA-specific execution view */}
															{executor ===
																"cuga_generalist" &&
																result.toolCalls.some(
																	(tc) =>
																		tc.name.includes(
																			"cuga",
																		) ||
																		tc.name.includes(
																			"browser",
																		),
																) && (
																	<CugaExecutionView
																		state={
																			{
																				status:
																					result.status ===
																					"complete"
																						? "complete"
																						: result.status ===
																								"error"
																							? "failed"
																							: "executing",
																				subtasks:
																					[],
																				variables:
																					{},
																				codeExecutions:
																					[],
																				hitlRequests:
																					[],
																				// Don't pass finalAnswer - the orchestrator shows the response in its own format below
																				finalAnswer:
																					undefined,
																				error:
																					result.status ===
																					"error"
																						? result.response
																						: undefined,
																			} satisfies CugaExecutionState
																		}
																		onHitlRespond={async () => {}}
																		className="mt-2"
																	/>
																)}

															{/* Tool calls - collapsible section */}
															{result.toolCalls
																.length > 0 && (
																<Collapsible
																	defaultOpen={
																		false
																	}
																>
																	<CollapsibleTrigger className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors cursor-pointer py-1 group">
																		<ChevronRight className="h-3 w-3 transition-transform group-data-[state=open]:rotate-90" />
																		<Wrench className="h-3 w-3" />
																		<span>
																			{
																				result
																					.toolCalls
																					.length
																			}{" "}
																			tool
																			call
																			{result
																				.toolCalls
																				.length !==
																			1
																				? "s"
																				: ""}
																		</span>
																	</CollapsibleTrigger>
																	<CollapsibleContent>
																		<ToolCallList
																			toolCalls={toToolCallItems(
																				result.toolCalls,
																				result.stepId,
																				(
																					tc,
																					idx,
																				): ToolCallItem => ({
																					id: `${result.stepId}-${idx}`,
																					name: tc.name,
																					args: tc.args,
																					result: tc.result,
																					status: tc.status,
																					error:
																						tc.status ===
																						"error"
																							? String(
																									tc.result,
																								)
																							: undefined,
																				}),
																			)}
																			defaultOpen={
																				false
																			}
																			getInputSummary={
																				orchestratorToolInputSummary
																			}
																			activeFrameId={
																				activeFrame?.frameId
																			}
																			onOpenFrame={
																				openFrame
																			}
																		/>
																	</CollapsibleContent>
																</Collapsible>
															)}

															{/* MCP App interactive UIs — rendered inline for tool calls with ui:// resource URIs */}
															{result.toolCalls
																.filter(
																	(tc) =>
																		tc.mcpAppResourceUri &&
																		tc.mcpAppConfigId &&
																		tc.status !==
																			"error",
																)
																.map((tc) => {
																	if (
																		!tc.mcpAppResourceUri ||
																		!tc.mcpAppConfigId
																	) {
																		return null;
																	}

																	return (
																		<div
																			key={
																				tc.id
																			}
																		>
																			<McpAppFrame
																				onSendMessage={
																					rowActions.sendAppMessage
																				}
																				resourceUri={
																					tc.mcpAppResourceUri
																				}
																				configId={
																					tc.mcpAppConfigId
																				}
																				organizationId={
																					organizationId
																				}
																				toolArgs={
																					tc.args as Record<
																						string,
																						unknown
																					>
																				}
																				toolResult={
																					tc.result
																				}
																				className="mt-3"
																			/>
																			<ExcalidrawAutoInsertSlot
																				toolCall={{
																					id: tc.id,
																					mcpAppResourceUri:
																						tc.mcpAppResourceUri,
																					mcpAppConfigId:
																						tc.mcpAppConfigId,
																					args: tc.args,
																					result: tc.result,
																				}}
																				chatMessageId={`${state.executionId ?? "active"}-${result.stepId}-${tc.id}`}
																				chatScope={
																					excalidrawAutoInsertChatScope
																				}
																				organizationSlug={
																					organizationSlug
																				}
																			/>
																		</div>
																	);
																})}

															{/* Step response:
											    - For last step when complete: show prominently as the final answer
											    - For other steps: show in collapsed Reasoning component */}
															{result.response && (
																<div
																	ref={
																		isLastStep
																			? lastStepRef
																			: undefined
																	}
																>
																	{isLastStep &&
																	isComplete ? (
																		// Final answer - show prominently
																		<Response
																			projectPrompt={
																				liveProjectPrompt
																			}
																			organizationId={
																				organizationId
																			}
																			projectId={
																				attachedProjectId
																			}
																			evidence={{
																				steps: stepResults,
																			}}
																			className={
																				ASSISTANT_RESPONSE_SHELL_CLASSNAME
																			}
																		>
																			{
																				result.response
																			}
																		</Response>
																	) : (
																		// Intermediate step - show in collapsed Reasoning
																		<Reasoning
																			isStreaming={
																				false
																			}
																			duration={
																				result.durationMs
																					? Math.ceil(
																							result.durationMs /
																								1000,
																						)
																					: undefined
																			}
																		>
																			<ReasoningTrigger />
																			<ReasoningContent>
																				{
																					result.response
																				}
																			</ReasoningContent>
																		</Reasoning>
																	)}
																</div>
															)}
														</div>
													);
												},
											)}

											{/* Loading indicator between steps - show when running but no current step */}
											{isRunning &&
												!effectiveCurrentStep &&
												stepResults.length > 0 &&
												completedSteps < totalSteps && (
													<div className="flex items-center gap-2 text-xs text-muted-foreground pl-6 py-2">
														<Loader2
															aria-hidden
															className="size-3.5 motion-safe:animate-spin"
														/>
														<span>
															Preparing next step…
														</span>
													</div>
												)}

											{/* Current step being executed - show streaming tool calls */}
											{effectiveCurrentStep && (
												<div className="space-y-3">
													{/* Current step header */}
													<div className="flex items-center gap-2 text-xs text-muted-foreground">
														<Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
														<span className="font-medium">
															Step{" "}
															{completedSteps + 1}
															:
														</span>
														<span>
															{
																effectiveCurrentStep.description
															}
														</span>
													</div>

													{/* Streaming tool calls - collapsible section */}
													{streamingToolCalls.length >
														0 && (
														<Collapsible
															defaultOpen={false}
														>
															<CollapsibleTrigger className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors cursor-pointer py-1 group">
																<ChevronRight className="h-3 w-3 transition-transform group-data-[state=open]:rotate-90" />
																<Wrench className="h-3 w-3" />
																<span>
																	{
																		streamingToolCalls.length
																	}{" "}
																	tool call
																	{streamingToolCalls.length !==
																	1
																		? "s"
																		: ""}
																</span>
															</CollapsibleTrigger>
															<CollapsibleContent>
																<ToolCallList
																	toolCalls={toToolCallItems(
																		streamingToolCalls,
																		"streaming",
																		(
																			tc,
																			idx,
																		): ToolCallItem => ({
																			id: `streaming-tool-${idx}-${tc.id}`,
																			name: tc.name,
																			args: tc.args,
																			result: tc.result,
																			status: tc.status,
																			error:
																				tc.status ===
																				"error"
																					? String(
																							tc.result,
																						)
																					: undefined,
																		}),
																	)}
																	defaultOpen={
																		false
																	}
																	getInputSummary={
																		orchestratorToolInputSummary
																	}
																	activeFrameId={
																		activeFrame?.frameId
																	}
																	onOpenFrame={
																		openFrame
																	}
																/>
															</CollapsibleContent>
														</Collapsible>
													)}

													{/* MCP App interactive UIs — rendered during streaming for immediate feedback */}
													{streamingToolCalls
														.filter(
															(tc) =>
																tc.mcpAppResourceUri &&
																tc.mcpAppConfigId &&
																tc.status !==
																	"error",
														)
														.map((tc) => {
															if (
																!tc.mcpAppResourceUri ||
																!tc.mcpAppConfigId
															) {
																return null;
															}

															return (
																<div
																	key={`streaming-${tc.id}`}
																>
																	<McpAppFrame
																		onSendMessage={
																			rowActions.sendAppMessage
																		}
																		resourceUri={
																			tc.mcpAppResourceUri
																		}
																		configId={
																			tc.mcpAppConfigId
																		}
																		organizationId={
																			organizationId
																		}
																		toolArgs={
																			tc.args as Record<
																				string,
																				unknown
																			>
																		}
																		toolResult={
																			tc.result
																		}
																		className="mt-3"
																	/>
																	<ExcalidrawAutoInsertSlot
																		toolCall={{
																			id: tc.id,
																			mcpAppResourceUri:
																				tc.mcpAppResourceUri,
																			mcpAppConfigId:
																				tc.mcpAppConfigId,
																			args: tc.args,
																			result: tc.result,
																		}}
																		chatMessageId={`streaming-${tc.id}`}
																		chatScope={
																			excalidrawAutoInsertChatScope
																		}
																		organizationSlug={
																			organizationSlug
																		}
																	/>
																</div>
															);
														})}

													{/* Show Reasoning component with thinking state while step is executing */}
													<Reasoning
														isStreaming={true}
													>
														<ReasoningTrigger />
														<ReasoningContent>{`Processing step: ${effectiveCurrentStep.description}`}</ReasoningContent>
													</Reasoning>
												</div>
											)}

											{/* Note: Final response is shown in the last step's Reasoning component above.
									    We don't show a separate final response section to avoid duplication. */}
										</div>
									</div>
								)}

							{/* MCP App UIs that persist beyond step completion.
						     Streaming tool calls with mcpAppResourceUri are kept alive after
						     step_complete to avoid unmount/remount of the iframe.
						     This section renders them when effectiveCurrentStep is null
						     (step completed but streaming McpAppFrame should stay visible). */}
							{!effectiveCurrentStep &&
								streamingToolCalls.filter(
									(tc) =>
										tc.mcpAppResourceUri &&
										tc.mcpAppConfigId &&
										tc.status !== "error",
								).length > 0 && (
									<div className="space-y-3">
										{streamingToolCalls
											.filter(
												(tc) =>
													tc.mcpAppResourceUri &&
													tc.mcpAppConfigId &&
													tc.status !== "error",
											)
											.map((tc) => {
												if (
													!tc.mcpAppResourceUri ||
													!tc.mcpAppConfigId
												) {
													return null;
												}
												return (
													<div
														key={`persist-${tc.id}`}
													>
														<McpAppFrame
															onSendMessage={
																rowActions.sendAppMessage
															}
															resourceUri={
																tc.mcpAppResourceUri
															}
															configId={
																tc.mcpAppConfigId
															}
															organizationId={
																organizationId
															}
															toolArgs={
																tc.args as Record<
																	string,
																	unknown
																>
															}
															toolResult={
																tc.result
															}
															className="mt-3"
														/>
														<ExcalidrawAutoInsertSlot
															toolCall={{
																id: tc.id,
																mcpAppResourceUri:
																	tc.mcpAppResourceUri,
																mcpAppConfigId:
																	tc.mcpAppConfigId,
																args: tc.args,
																result: tc.result,
															}}
															chatMessageId={`persist-${tc.id}`}
															chatScope={
																excalidrawAutoInsertChatScope
															}
															organizationSlug={
																organizationSlug
															}
														/>
													</div>
												);
											})}
									</div>
								)}

							{/* Streaming text + sticky phase indicator below */}
							{isRunning &&
								(() => {
									const streamingMsg = messages.find(
										(m) =>
											m.role === "assistant" &&
											m.isStreaming &&
											m.content,
									);
									const hasStreamingText =
										!!streamingMsg?.content;
									const showPhaseIndicator =
										(!hasStreamingText || totalSteps > 0) &&
										currentPhase &&
										currentPhase !== "complete" &&
										currentPhase !== "error" &&
										// Hide phase indicator once all planned steps are complete
										!(
											totalSteps > 0 &&
											completedSteps >= totalSteps
										);
									// Show this section when there's streaming text or an active phase indicator
									if (
										!hasStreamingText &&
										!showPhaseIndicator
									) {
										return null;
									}
									return (
										<div className="w-full min-w-0 space-y-2">
											{/* Streaming LLM response text */}
											{hasStreamingText && (
												<Response
													projectPrompt={
														liveProjectPrompt
													}
													organizationId={
														organizationId
													}
													projectId={
														attachedProjectId
													}
													evidence={{
														steps: stepResults,
														liveCalls:
															streamingToolCalls,
													}}
													className={
														ASSISTANT_RESPONSE_SHELL_CLASSNAME
													}
													streaming
												>
													{streamingMsg.content}
												</Response>
											)}
											{/* Show the current phase below the response. */}
											{showPhaseIndicator && (
												<div className="flex items-center gap-3">
													<PhaseIndicator
														phase={currentPhase}
														message={
															progressMessage
														}
													/>
													{totalSteps > 0 && (
														<span className="text-xs text-muted-foreground">
															{completedSteps} /{" "}
															{totalSteps} steps
														</span>
													)}
												</div>
											)}
										</div>
									);
								})()}

							{/* Fizzy #962: Surface AI token-budget / provider-limit exhaustion
							    events so the user knows when a run was truncated or soft-degraded. */}
							{state.limitSignals.length > 0 &&
								Array.from(
									new Map(
										state.limitSignals.map((s) => [
											s.kind,
											s,
										]),
									).values(),
								).map((signal) => (
									<div
										key={signal.kind}
										className="w-full min-w-0"
									>
										<LimitBanner
											signal={signal}
											canManageBilling={canManageBilling}
											organizationSlug={organizationSlug}
										/>
									</div>
								))}

							{/* Direct response without tool calls - Show when LLM returns a response directly
						    (e.g., clarifying questions, simple answers) without executing any tools */}
							{isComplete &&
								stepResults.length === 0 &&
								state.result?.response &&
								!liveStoppedHasText &&
								!completedExecutions.some(
									(e) =>
										e != null && e.id === state.executionId,
								) && (
									<div className="w-full min-w-0">
										<Response
											projectPrompt={liveProjectPrompt}
											organizationId={organizationId}
											projectId={attachedProjectId}
											evidence={{ steps: stepResults }}
											className={
												ASSISTANT_RESPONSE_SHELL_CLASSNAME
											}
										>
											{state.result.response}
										</Response>
									</div>
								)}

							{/* Stopped assistant message — rendered when the
							 * user halted the active turn (spec § 4.2 / 8.9).
							 * The streaming-text branch above hides once
							 * `isRunning` flips to false, so the cancelled
							 * partial would otherwise vanish. We re-surface
							 * the stopped assistant message of a turn that
							 * hasn't been moved into `completedExecutions`
							 * yet; a moved turn's entry shows it, under its
							 * own question. */}
							{liveStoppedMessages.map((cancelledMessage) => (
								<div
									key={`cancelled-${cancelledMessage.id}`}
									className="w-full min-w-0"
								>
									{cancelledMessage.content && (
										<Response
											projectPrompt={liveProjectPrompt}
											organizationId={organizationId}
											projectId={attachedProjectId}
											className={
												ASSISTANT_RESPONSE_SHELL_CLASSNAME
											}
										>
											{cancelledMessage.content}
										</Response>
									)}
									{/* Editorial "Stopped" chip — rendered at
									 * the end of the cancelled turn
									 * (spec § 4.2 / 8.9). */}
									<StoppedIndicator />
								</div>
							))}

							{/* Failed turn — the run ended with an error. The
							 * streaming branch hides once `isRunning` flips to
							 * false and the direct-response branch needs a
							 * `response`, which a failed run does not have, so
							 * the error reached the page and was saved but only
							 * showed after a reload (Fizzy #2578). Until the
							 * turn moves into `completedExecutions`, show it
							 * here. */}
							{!isRunning &&
								state.status === "failed" &&
								state.result?.error &&
								!completedExecutions.some(
									(e) =>
										e != null && e.id === state.executionId,
								) && (
									<div
										className="w-full min-w-0"
										data-testid="failed-turn"
									>
										<ChatFailureNotice
											content={
												messages.at(-1)?.role ===
												"assistant"
													? messages.at(-1)?.content
													: undefined
											}
											error={state.result.error}
										/>
									</div>
								)}

							{/* The model that answered the live turn. Once it
							    moves into the completed list, that entry
							    shows it instead. */}
							{(state.model ||
								(isComplete &&
									state.result?.response &&
									!liveStoppedHasText) ||
								(state.executionId &&
									stepResults.length > 0)) &&
								!completedExecutions.some(
									(execution) =>
										execution?.id === state.executionId,
								) && (
									<div className="w-full min-w-0">
										<StellaSources steps={stepResults} />
										<StellaReplyFooter
											answer={
												isComplete
													? stepResults.length
														? stepResults.at(-1)
																?.response
														: state.result?.response
													: undefined
											}
											assistantName={
												selectedAgent?.instanceId
													? undefined
													: _agentName
											}
											model={state.model}
										/>
									</div>
								)}
							{/* The live turn runs on API billing (Fizzy
							    #3048). Once it moves into the completed
							    list, that entry shows it instead. */}
							{state.apiBilling &&
								!completedExecutions.some(
									(e) =>
										e != null && e.id === state.executionId,
								) && (
									<div className="w-full min-w-0">
										<ApiBillingNotice
											apiBilling={state.apiBilling}
										/>
									</div>
								)}

							{/* The live answer stopped at the output ceiling
							    (review F25). Once the turn moves into the
							    completed list, that entry shows it instead. */}
							{isComplete &&
								state.result?.truncated &&
								!completedExecutions.some(
									(e) =>
										e != null && e.id === state.executionId,
								) && (
									<div className="w-full min-w-0">
										<TruncationNotice
											truncated={state.result.truncated}
											onContinue={(prompt) =>
												void handleSendMessage(prompt)
											}
											disabled={isLoading}
										/>
									</div>
								)}

							{isAwaitingApproval && state.pendingApproval && (
								<ApprovalPanel
									key={state.pendingApproval.approvalId}
									executionId={state.executionId}
									pending={state.pendingApproval}
									plan={state.plan}
									currentStepId={effectiveCurrentStep?.id}
									sendApproval={sendApproval}
									onDecision={(decision) =>
										approvalHistoryRef.current.push({
											...decision,
											stepDescription:
												state.pendingApproval?.reason ??
												"Approval",
											riskLevel:
												state.plan?.riskLevel ??
												"medium",
											requestedAt:
												new Date().toISOString(),
											decidedAt: new Date().toISOString(),
										})
									}
								/>
							)}

							{/* Clarifying question (HITL) — sibling of the
							 * approval request above. The orchestrator pauses
							 * before planning when the request is materially
							 * ambiguous. Reuses the same ClarifyingQuestionCard the
							 * document agents use; answering or dismissing signals
							 * the workflow via `sendClarification`, resuming the
							 * paused orchestration. Gated on `pendingClarification`
							 * alone (mutually exclusive with `pendingApproval` —
							 * both set the `awaiting_approval` status). The
							 * `clarificationId` key re-mounts the card for a fresh
							 * question so its internal resolved state resets. */}
							{state.pendingClarification && (
								<div className="w-full">
									<div className="flex-1">
										<ClarifyingQuestionCard
											key={
												state.pendingClarification
													.clarificationId
											}
											question={
												state.pendingClarification
													.question
											}
											options={
												state.pendingClarification
													.options
											}
											onAnswer={({ answer }) => {
												void sendClarification(
													answer,
													false,
												);
											}}
											onDismiss={() => {
												void sendClarification(
													"",
													true,
												);
											}}
										/>
									</div>
								</div>
							)}
							{pendingSend !== null && !isLoading && (
								<div className="space-y-4">
									<Message from="user" className="py-2">
										<MessageContent variant="flat">
											{pendingImagePreviews.length >
												0 && (
												<div className="flex gap-2 mb-2 flex-wrap">
													{pendingImagePreviews.map(
														(url) => (
															<Image
																key={url}
																src={url}
																alt="Attached"
																width={80}
																height={80}
																unoptimized
																className="h-20 w-20 rounded-md border object-cover"
															/>
														),
													)}
												</div>
											)}
											<StellaPrompt pending>
												{pendingSend}
											</StellaPrompt>
										</MessageContent>
									</Message>
									<div
										aria-hidden="true"
										className="flex items-center gap-2 text-sm text-muted-foreground"
									>
										<Loader2
											className="h-4 w-4 animate-spin"
											aria-hidden="true"
										/>
										Preparing message…
									</div>
								</div>
							)}
						</ConversationContent>
						<ConversationScrollButton />
					</Conversation>
				)}

				{/* Input Area - Using shared ChatInput component */}
				{isWelcome ? null : composer}
				{isDrawerStart && !input.trim() && !autoSendPrompt && (
					<DrawerSuggestions
						suggestions={
							drawerStart?.suggestions ?? welcomeSuggestions
						}
						onChoose={handleSuggestionClick}
					/>
				)}
			</div>
			{activeFrame ? (
				<InteractiveContentPanel
					frame={activeFrame}
					onClose={() => setActiveFrame(null)}
					organizationId={organizationId}
				/>
			) : lastFrame ? (
				<div className="flex shrink-0 items-center border-l border-border/70 bg-background/95 px-2">
					{/* The frame title is the button's visible label, so no
						`aria-label` here — one would replace that name. */}
					<Tooltip>
						<TooltipTrigger asChild>
							<button
								type="button"
								onClick={() => setActiveFrame(lastFrame)}
								className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
							>
								<ChevronLeft className="h-3.5 w-3.5" />
								<span className="max-w-[120px] truncate">
									{lastFrame.title || "Frame"}
								</span>
							</button>
						</TooltipTrigger>
						<TooltipContent>
							{tooltipT("reopenFramePanel")}
						</TooltipContent>
					</Tooltip>
				</div>
			) : null}
			<ConversationToolPicker
				open={conversationToolPickerOpen}
				onOpenChange={
					lockConversationToolPicker
						? () => undefined
						: setConversationToolPickerOpen
				}
				organizationId={organizationId}
				selectedIds={selectedConversationMcpIds}
				onChange={
					lockConversationToolPicker
						? () => undefined
						: setSelectedConversationMcpIds
				}
			/>

			{/* Artifacts Panel */}
			<ArtifactsPanel
				isOpen={isArtifactsPanelOpen}
				onClose={() => setIsArtifactsPanelOpen(false)}
				plan={
					state.plan
						? {
								id: state.plan.id,
								description: state.plan.description,
								riskLevel: state.plan.riskLevel,
								steps: state.plan.steps.map((step) => ({
									id: step.id,
									description: step.description,
									status: step.status,
									order: step.order,
									executor: step.executor,
									riskLevel: step.riskLevel,
									requiresApproval: step.requiresApproval,
									durationMs: step.durationMs,
								})),
							}
						: (() => {
								// Restore plan from completed executions for persistence
								const lastExec =
									completedExecutions[
										completedExecutions.length - 1
									];
								const lastPlan = lastExec?.plan;
								if (!lastPlan) {
									return null;
								}
								return {
									id: lastPlan.id,
									description: lastPlan.description,
									riskLevel: lastPlan.riskLevel as
										| "low"
										| "medium"
										| "high"
										| "critical",
									steps: lastPlan.steps.map((s) => ({
										id: s.id,
										description: s.description,
										status: s.status as
											| "pending"
											| "in_progress"
											| "complete"
											| "error"
											| "skipped"
											| "awaiting_approval",
										order: s.order,
										executor: s.executor,
										riskLevel: s.riskLevel as
											| "low"
											| "medium"
											| "high"
											| "critical"
											| undefined,
										requiresApproval: s.requiresApproval,
										durationMs: undefined,
									})),
								};
							})()
				}
				currentStepId={effectiveCurrentStep?.id}
				completedSteps={
					state.plan
						? completedSteps
						: completedExecutions[completedExecutions.length - 1]
								?.plan?.steps.length || 0
				}
				totalSteps={
					state.plan
						? totalSteps
						: completedExecutions[completedExecutions.length - 1]
								?.plan?.steps.length || 0
				}
				documents={documentArtifacts}
				sources={artifactSources}
				defaultTab="plan"
			/>

			{/* Memory Panel */}
			<MemoryPanel
				isOpen={isMemoryPanelOpen}
				onClose={() => setIsMemoryPanelOpen(false)}
				organizationId={organizationId}
			/>

			{/* Connection Required Dialog */}
			<ConnectionRequiredDialog
				open={isConnectionDialogOpen}
				onOpenChange={setIsConnectionDialogOpen}
				connections={
					// Mid-session OAuth auth required takes precedence
					state.result?.blockedOnAuth
						? [
								{
									serverId:
										state.result.blockedOnAuth.configId,
									serverName:
										state.result.blockedOnAuth.serverName,
									reason: "Authorization expired or required. Please reconnect to continue.",
									authType: "OAUTH2" as const,
									isSystemProvided: false,
									confidence: 1.0,
								},
							]
						: state.result?.routingDecision?.requiredConnections ||
							[]
				}
				missingIntegrations={
					// Don't show missing integrations when blocked on OAuth
					state.result?.blockedOnAuth
						? []
						: state.result?.routingDecision?.missingIntegrations ||
							[]
				}
				organizationId={organizationId}
				onConnectionComplete={handleConnectionComplete}
				onSkip={handleSkipConnection}
			/>

			{/*
			 * Off-screen (`sr-only`), not display:none. Chromium 124+ blocks
			 * the OS file picker on programmatic clicks targeting
			 * `display:none` inputs.
			 */}
			<input
				ref={fileInputRef}
				type="file"
				accept={LOOM_ORCHESTRATOR_FILE_ACCEPT}
				multiple
				onChange={handleFileSelect}
				className="sr-only"
				aria-hidden="true"
				tabIndex={-1}
			/>

			{/* Image lightbox overlay */}
			{lightboxImageUrl && (
				<button
					type="button"
					className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 cursor-pointer border-none p-0 m-0"
					onClick={() => setLightboxImageUrl(null)}
					onKeyDown={(e) => {
						if (e.key === "Escape" || e.key === "Enter") {
							setLightboxImageUrl(null);
						}
					}}
				>
					{/* biome-ignore lint/a11y/useKeyWithClickEvents: keyboard handled by parent button */}
					{/* biome-ignore lint/performance/noImgElement: existing lightbox UI */}
					<img
						src={lightboxImageUrl}
						alt="Full size"
						className="max-h-[90vh] max-w-[90vw] object-contain rounded-lg"
						onClick={(e) => e.stopPropagation()}
					/>
				</button>
			)}
		</div>
	);
}

// ---------------------------------------------------------------------------
// F2 — Excalidraw auto-insert button slot.
//
// Rendered as a sibling below each `<McpAppFrame>` invocation in this
// file. Hides for non-Excalidraw tool results so non-canvas MCP UIs
// (forms, dashboards, etc.) don't grow an inappropriate "Insert"
// button. Extracts `checkpointId` from `tc.result` using the canonical
// probe locations (`McpAppFrame.tsx` line 229) so we accept the same
// shape variations the canvas does.
//
// Loom carries the chat scope's `projectId` + `organizationId` directly
// from the page (`attachedProjectId` + the `organizationId` prop) — the
// resolver will fall to the picker path (spec FR-7) because Loom has
// no on-page editor, which is the intended behavior.
//
// Exported as a named (non-default) export so the F2 unit test can
// mount it directly without spinning up the entire orchestrator chat
// (3.7k LOC, dozens of dependencies). The wiring inside
// `FabricTemporalOrchestratorChat` above is the only production
// consumer.
// ---------------------------------------------------------------------------

/**
 * The minimum shape this slot reads from each tool call. Each McpAppFrame
 * call site already filters on `tc.mcpAppResourceUri && tc.mcpAppConfigId
 * && status !== "error"` — we mirror the same precondition before
 * touching the result.
 */
export interface OrchestratorExcalidrawToolCall {
	id: string;
	mcpAppResourceUri?: string;
	mcpAppConfigId?: string;
	args?: unknown;
	result?: unknown;
}

/**
 * Read `elements` and `appState` from the tool args. The
 * MCP `create_view` shape is `{ elements: ExcalidrawElement[],
 * appState?: ExcalidrawState }`; we tolerate `appState` being absent.
 */
function extractElementsAndAppState(toolArgs: unknown): {
	elements: unknown;
	appState: unknown;
} {
	if (!toolArgs || typeof toolArgs !== "object") {
		return { elements: [], appState: undefined };
	}
	const args = toolArgs as Record<string, unknown>;
	return {
		elements: args.elements ?? [],
		appState: args.appState,
	};
}

export interface ExcalidrawAutoInsertSlotProps {
	/** Tool call envelope from `result.toolCalls` / `streamingToolCalls`. */
	toolCall: OrchestratorExcalidrawToolCall;
	/**
	 * Stable chat-message id for this row. The slot composes the
	 * orchestrator's `execution.id` + step + tool-call id so the
	 * button memo key and idempotency key are stable across re-renders.
	 */
	chatMessageId: string;
	/** Chat scope produced by `useChatScopedProjectFromOrchestratorStream`. */
	chatScope: ChatScope;
	/** Org slug for the client-side flag short-circuit. */
	organizationSlug: string | null;
}

/**
 * F2 slot. Renders nothing for:
 *   - non-Excalidraw resources (`mcpAppResourceUri` doesn't include
 *     "excalidraw"),
 *   - missing MCP handles,
 *   - missing checkpointId on the tool result.
 *
 * The button itself owns the additional render-decision branches (flag
 * off, personal scope) — we only short-circuit the cases that aren't
 * relevant to Excalidraw at all so non-canvas MCP frames don't pay the
 * cost of mounting the button.
 */
export function ExcalidrawAutoInsertSlot({
	toolCall,
	chatMessageId,
	chatScope,
	organizationSlug,
}: ExcalidrawAutoInsertSlotProps): JSX.Element | null {
	const { mcpAppResourceUri, mcpAppConfigId } = toolCall;
	if (!mcpAppResourceUri || !mcpAppConfigId) {
		return null;
	}
	if (!mcpAppResourceUri.includes("excalidraw")) {
		return null;
	}
	const checkpointId = extractCheckpointId(toolCall.result);
	if (!checkpointId) {
		return null;
	}
	const { elements, appState } = extractElementsAndAppState(toolCall.args);
	const toolResult: InsertDiagramToolResult = {
		elements,
		appState,
		checkpointId,
		mcpConfigId: mcpAppConfigId,
		resourceUri: mcpAppResourceUri,
	};

	// Title derivation (spec § 6.3 / FR-3). The adapter's
	// `lastUserPromptForMessage` walks the orchestrator messages
	// backward from `chatMessageId`; the helper trims + caps + applies
	// the "Untitled diagram from chat" fallback.
	const userPromptText = chatScope.lastUserPromptForMessage(chatMessageId);
	const title = deriveDiagramTitle({ userPromptText });

	return (
		<ExcalidrawAutoInsertSlotInner
			surface="loom"
			chatMessageId={chatMessageId}
			toolResult={toolResult}
			organizationSlug={organizationSlug}
			chatScope={chatScope}
			title={title}
		/>
	);
}

interface ExcalidrawAutoInsertSlotInnerProps {
	surface: "loom";
	chatMessageId: string;
	toolResult: InsertDiagramToolResult;
	organizationSlug: string | null;
	chatScope: ChatScope;
	title: string;
}

/**
 * Inner slot. Calls `useActiveTipTapEditor` (a hook) and renders the
 * button. Split out so the outer slot can early-return without hooks
 * before paying the cost of subscribing to the TipTap editor registry.
 */
function ExcalidrawAutoInsertSlotInner({
	surface,
	chatMessageId,
	toolResult,
	organizationSlug,
	chatScope,
	title,
}: ExcalidrawAutoInsertSlotInnerProps): JSX.Element {
	// Spec § 9 — the resolver walks the registry for an editor in the
	// chat-scope project. Loom has no on-page editor, so the resolver
	// will fall to step 3 (defensive cross-tab) then step 4 (null) → the
	// button switches to the "Open a document to insert" picker variant.
	const resolverOptions = {
		chatContext: {
			projectId: chatScope.projectId,
			organizationId: chatScope.organizationId,
			surface,
		},
		launcherContext: null,
	} as const;
	const resolverTarget = useActiveTipTapEditor(resolverOptions);

	return (
		<div className="mt-2">
			<ChatMessageInsertDiagramButton
				surface={surface}
				chatMessageId={chatMessageId}
				toolResult={toolResult}
				organizationSlug={organizationSlug}
				chatScope={chatScope}
				resolverOptions={resolverOptions}
				resolverTarget={resolverTarget}
				title={title}
			/>
		</div>
	);
}
