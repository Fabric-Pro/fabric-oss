"use client";

import { LiveAnnouncerRegion } from "@saas/shared/components/LiveAnnouncer";
import { sharedDocumentChat } from "./orchestrator/shared-document-chat";

/**
 * FabricDirectChat - Direct chat component with streaming MCP tool execution
 *
 * This component uses SSE streaming for real-time response and tool call
 * visualization. It directly executes MCP tools via the Fabric AI API.
 *
 * Features:
 * - Real-time text streaming
 * - Progressive tool call visualization
 * - Semantic memory integration
 * - Workflow execution with confirmation
 * - Conversation persistence
 */

import {
	AI_CHAT_IMAGE_MIME_TYPES,
	AI_CHAT_SERVER_ALLOWED_EXTENSIONS,
	AI_CHAT_SERVER_ONLY_MIME_TYPES,
	buildAiChatAcceptAttribute,
	buildAiChatAttachmentEntry,
	DEFAULT_AI_CHAT_MAX_FILE_BYTES,
	DEFAULT_AI_CHAT_MIME_ALLOWLIST,
} from "@repo/utils/ai-chat-attachment";
import { FABRIC_AGENT_ID } from "@repo/utils/page-limits";
import { withoutUnbackedClaimNotice } from "@repo/utils/unbacked-claim-notice";
import { useFabricAgentLauncher } from "@saas/agents/components/FabricAgentLauncher";
import { AgentVersionIdentity } from "@saas/agents/components/FabricChat/shared/AgentVersionIdentity";
import { StoppedIndicator } from "@saas/agents/components/StoppedIndicator";
import type { FrameLaunchContext } from "@saas/agents/lib/expand-handoff";
import { LimitBanner } from "@saas/ai/components/shared/LimitBanner";
import { useSession } from "@saas/auth/hooks/use-session";
import type { FrameToolResult } from "@saas/frames/lib/frame-result";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { ChatMessageInsertDiagramButton } from "@saas/projects/components/excalidraw-auto-insert/ChatMessageInsertDiagramButton";
import { deriveDiagramTitle } from "@saas/projects/components/excalidraw-auto-insert/deriveDiagramTitle";
import { useActiveTipTapEditor } from "@saas/projects/components/excalidraw-auto-insert/useActiveTipTapEditor";
import { useChatScopedProjectFromLauncher } from "@saas/projects/components/excalidraw-auto-insert/useChatScopedProject";
import { prepareImageForAi } from "@saas/projects/lib/image-upload-utils";
import { CopilotSidebarAttachments } from "@saas/shared/components/copilot/CopilotSidebarAttachments";
import type { AttachedFile as CopilotAttachedFile } from "@saas/shared/components/copilot/use-copilot-document-upload";
import { RobotIcon } from "@saas/shared/components/icons/RobotIcon";
import { SparklesIcon as GenieSparklesIcon } from "@saas/shared/components/icons/SparklesIcon";
import { orpcClient } from "@shared/lib/orpc-client";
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
	TooltipProvider,
	TooltipTrigger,
} from "@ui/components/tooltip";
import { cn } from "@ui/lib";
import { formatDistanceToNow } from "date-fns";
import {
	BookmarkIcon,
	CheckCircle2,
	ChevronDown,
	ChevronLeft,
	CircleAlert,
	DownloadIcon,
	FileCode2,
	File as FileIcon,
	FilePenLineIcon,
	GitBranch,
	GitPullRequest,
	ListChecksIcon,
	ListFilter,
	Loader2,
	NotebookPen,
	Paperclip,
	ScrollText,
	SlidersHorizontal,
	Sparkles,
	SquareTerminal,
	Workflow,
	Wrench,
	XCircle,
	XIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import {
	Fragment,
	forwardRef,
	useCallback,
	useEffect,
	useImperativeHandle,
	useMemo,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import {
	CheckpointCreateButton,
	type CheckpointData,
	CheckpointHistory,
	CheckpointProvider,
	createCheckpoint,
} from "../../../../../components/ai-elements/checkpoint";
import {
	Confirmation,
	ConfirmationAction,
	ConfirmationActions,
	ConfirmationDescription,
	ConfirmationIcon,
	ConfirmationRequest,
	ConfirmationTitle,
} from "../../../../../components/ai-elements/confirmation";
import {
	Conversation,
	ConversationContent,
	ConversationScrollButton,
} from "../../../../../components/ai-elements/conversation";
import { DeferredResponse as Response } from "../../../../../components/ai-elements/deferred-response";
import { McpAppFrame } from "../../../../../components/ai-elements/McpAppFrame";
import { extractCheckpointId } from "../../../../../components/ai-elements/mcp-scene-utils";
import {
	Message,
	MessageContent,
} from "../../../../../components/ai-elements/message";
import { Sources } from "../../../../../components/ai-elements/sources";
import { useChatConfirmation } from "../../hooks/useChatConfirmation";
import { useDirectChatStream } from "../../hooks/useDirectChatStream";
import type { DirectStreamMessage } from "../../hooks/useDirectStream";
import { useEscToStopOrClose } from "../../hooks/useEscToStopOrClose";
import { useRemoveConversationProject } from "../../hooks/useRemoveConversationProject";
import { useSkillSlashCommand } from "../../hooks/useSkillSlashCommand";
import { useSkillSuggestions } from "../../hooks/useSkillSuggestions";
import { useStableHandlers } from "../../hooks/useStableHandlers";
import { useToolSuggestions } from "../../hooks/useToolSuggestions";
import { useWorkflowConfirmation } from "../../hooks/useWorkflowConfirmation";
import { attachmentNamesMetadata } from "../../lib/attachment-names";
import { shapePastedImageForAi } from "../../lib/chat-image-upload";
import {
	buildComprehensiveFileContext,
	type CodeReference,
	deduplicateCodeReferences,
	extractCodeReferences,
	formatCodeReference,
	hasCodeReferences,
	identifyRelatedFiles,
} from "../../lib/code-references";
import { deriveTrajectorySteps } from "../../lib/derive-trajectory";
import { loadedDirectMessages } from "../../lib/direct-chat-history";
import {
	getConversationPlanModel,
	getSelectedConversationToolIds,
	mergeDirectConversationMetadata,
} from "../../lib/direct-chat-tools";
import { isConversationSwitch } from "../../lib/direct-chat-turns";
import { loadInstanceAgentConfig } from "../../lib/load-instance-agent-config";
import { refreshAfterAgentWrites } from "../../lib/refresh-after-agent-writes";
import { toolCallToPersistedStatus } from "../../lib/tool-call-status";
import { ChatConfirmationCard } from "./ChatConfirmationCard";
import { ConversationToolPicker } from "./ConversationToolPicker";
import {
	ActiveContextIndicator,
	AgentModelPicker,
	ChatInput,
	ChatWelcome,
	getLatestSuccessfulFrameFromGroups,
	InteractiveContentPanel,
	type QuickSuggestion,
	type SelectedAgent,
	type ToolCallItem,
	ToolCallList,
	useTypewriterPlaceholder,
} from "./shared";
import { AnsweredByModel } from "./shared/AnsweredByModel";
import { ApiBillingNotice } from "./shared/ApiBillingNotice";
import { hasActiveContext } from "./shared/active-context";
import {
	chatPlanModel,
	getSelectedAgentInstanceId,
	selectionForConversation,
	shouldPersistAgentSelection,
} from "./shared/agent-selection";
import { shouldShowAssistantActionCards } from "./shared/assistant-action-cards";
import { ChatComposerHeader } from "./shared/ChatComposerHeader";
import { ChatRestoreLoading } from "./shared/ChatRestoreLoading";
import { MemoizedRow } from "./shared/MemoizedRow";
import { SkillAutocomplete } from "./shared/SkillAutocomplete";
import { SkillSuggestionChips } from "./shared/SkillSuggestionChips";
import { TruncationNotice } from "./shared/TruncationNotice";
import { toToolCallItems } from "./shared/tool-call-items";
import { useProviderPickStatus } from "./shared/use-provider-pick-status";
import { TrajectorySteps } from "./TrajectorySteps";
import { WorkflowConfirmationCard } from "./WorkflowConfirmationCard";

interface ProposedTaskDraft {
	id: string;
	title: string;
	description?: string;
}

interface PendingTaskDraft {
	messageId: string;
	tasks: ProposedTaskDraft[];
}

interface PendingProjectUpdateDraft {
	messageId: string;
	title: string;
	content: string;
}

interface PendingImplementationSession {
	messageId: string;
	summary: string;
}

interface PendingSkillDraft {
	messageId: string;
	name: string;
	slug: string;
	description: string;
	content: string;
	tags: string[];
	scope: "USER" | "ORGANIZATION";
}

interface SavedSkillAutomationPrompt {
	skillId: string;
	skillName: string;
	existingTags: string[];
	columnTag: string;
}

interface ResolvedCodeReferencePreview {
	ref: CodeReference;
	branch?: string | null;
	relatedFiles: string[];
}

/**
 * Attached file for document upload.
 *
 * This was a hand-maintained duplicate of the copilot hook's record, JSDoc and
 * all, which is how the two surfaces drifted: the hook grew an extraction
 * outcome and this copy did not, so a password-protected workbook uploaded
 * perfectly here and rendered a clean chip carrying nothing. Taking the shared
 * type means the next field arrives on both surfaces at once.
 *
 * `contextEntry` is the one genuinely local addition: the finished envelope for
 * this file, held on the record rather than assembled at send time so removing
 * a chip removes its content too.
 */
type AttachedFile = CopilotAttachedFile & {
	contextEntry?: string;
};

/**
 * What the picker advertises, derived rather than written out.
 *
 * The hand-kept string it replaces had gone stale twice over: it offered
 * neither `.xlsx` — which this surface has accepted since the Excel work — nor
 * `.csv`. Both were admitted by the server and by this surface's own
 * validation, so a user could only discover they worked by dragging one in.
 *
 * Loom runs no canvas compression step, so it advertises the full image set
 * including TIFF; see `AI_CHAT_SERVER_ONLY_MIME_TYPES` for why the Feature
 * Assistant's is narrower.
 */
const LOOM_FILE_ACCEPT = buildAiChatAcceptAttribute([
	...AI_CHAT_IMAGE_MIME_TYPES,
	...AI_CHAT_SERVER_ONLY_MIME_TYPES,
]);

interface ConversationDetail {
	id: string;
	messages: Array<{
		id: string;
		role: "user" | "assistant" | "system";
		content: string;
		timestamp: string;
		toolCalls?: Array<{
			id: string;
			name: string;
			args: Record<string, unknown>;
			result?: string;
			status?: "pending" | "running" | "success" | "error";
		}>;
		/**
		 * Stream lifecycle persisted alongside the message body so a
		 * page reload still surfaces the inline `Stopped` caption on
		 * cancelled turns (spec § 5.1 / AC-5). Optional for backwards
		 * compat with older persisted entries.
		 */
		streamStatus?: "streaming" | "completed" | "error" | "cancelled";
		cancelledAt?: string;
		/** Reasoning trace emitted before the model's answer (F-1171). */
		reasoningText?: string;
		/** Duration of the reasoning phase in milliseconds (F-1171). */
		reasoningDurationMs?: number;
	}>;
	metadata?: Record<string, unknown> | null;
}

/** Token usage info exported for parent components */
export interface DirectChatTokenUsage {
	inputTokens: number;
	outputTokens: number;
	totalTokens: number;
	reasoningTokens?: number;
	cachedInputTokens?: number;
	maxTokens: number;
	/** Provider model string of the model that answered, when known. */
	modelId?: string;
	/** Display name for that model. */
	modelLabel?: string;
}

/**
 * Advisor starters. Same shape as the Cosmos advisor's list: a label, a
 * one-line description, an icon in its own colour, and the prompt the row
 * puts in the composer. Clicking fills the composer; the user sends.
 */
const ADVISOR_STARTERS: QuickSuggestion[] = [
	{
		label: "Fabric introduction",
		description: "Learn what you can do with Fabric.",
		icon: <Sparkles />,
		color: "#3c83f6",
		value: "What can I do with Fabric?",
	},
	{
		label: "Software factory",
		description:
			"Get merge-ready PRs that have been automatically reviewed, fixed, and analyzed.",
		icon: <Workflow />,
		color: "#208858",
		value: "Set up a software factory: review every open PR, fix what the review finds, and hand me merge-ready PRs with an analysis of each.",
	},
	{
		label: "Feedback triage",
		description:
			"Classify Slack feedback and file or update issues without duplicates.",
		icon: <ListFilter />,
		color: "#cf8b17",
		value: "Triage the feedback in our Slack channels: classify each message, file a new issue or update the existing one, and never create a duplicate.",
	},
	{
		label: "PR Digest",
		description: "Overview of open PRs, review requests, and blocked PRs.",
		icon: <GitPullRequest />,
		color: "#7c3bed",
		value: "Give me a digest of our open PRs: what is waiting on review, who is requested, and which PRs are blocked and why.",
	},
	{
		label: "Improve Fabric",
		description:
			"Review the last 7 days of sessions and suggest configuration changes.",
		icon: <SlidersHorizontal />,
		color: "#dc2828",
		value: "Review my Advisor sessions from the last 7 days and suggest configuration changes: agents, connections, skills and workflows we should add or adjust.",
	},
];

/** Example prompts the idle composer types out, one after another. */
const ADVISOR_PLACEHOLDERS = [
	"Set up a daily digest of open PRs for my team",
	"Deploy the right agent for code review on every PR",
	"Triage Slack feedback into features without duplicates",
	"Wire GitHub and Linear into a software factory",
];

interface FabricDirectChatProps {
	organizationId?: string;
	/** Undefined uses the drawer context; null explicitly clears a full-page origin. */
	frameLaunchContext?: FrameLaunchContext | null;
	reasoningMode: "lite" | "balanced" | "deep" | "planner";
	activeConversation?: ConversationDetail | null;
	activeConversationId?: string | null;
	onConversationSaved?: () => void;
	onConversationCreated?: (conversationId: string) => void;
	/**
	 * Fires when a turn starts and finishes streaming.
	 *
	 * The drawer needs it to know when expanding to the full page would lose
	 * work: this surface persists a turn on completion, so a turn still in
	 * flight exists only in this component's state and would not survive the
	 * navigation (#2040).
	 */
	onStreamingChange?: (isStreaming: boolean) => void;
	/** Enabled MCP config IDs - if provided, only these MCP servers will be used */
	enabledMcpConfigIds?: string[] | null;
	/** Enabled Fabric tool IDs - if provided, only these built-in tools will be used */
	enabledFabricToolIds?: string[] | null;
	/** Callback when documents are uploaded - provides the AiChat ID where documents are stored */
	onDocumentChatCreated?: (chatId: string) => void;
	/** Document chat ID where uploaded documents are stored (for RAG retrieval) */
	documentChatId?: string | null;
	/** Callback when token usage changes */
	onUsageChange?: (usage: DirectChatTokenUsage) => void;
	/** Attached workspace IDs for RAG context retrieval */
	attachedWorkspaceIds?: string[];
	/** Restrict workspace retrieval to these document IDs when provided */
	attachedDocumentIds?: string[];
	/** Attached project ID for visible context and conversation attachment */
	attachedProjectId?: string | null;
	/**
	 * Removes the project from this chat. The pill offers its × only when
	 * set: the project is the parent's prop here, so the parent has to drop
	 * it. With a conversation open the attachment is detached first (#2040).
	 */
	onProjectRemove?: () => void;
	/** Attached feature/story ID for approved task creation and implementation actions */
	attachedStoryId?: string | null;
	/** Attached task ID for task-scoped implementation actions */
	attachedTaskId?: string | null;
	/** Explicit attached code context from contextual launches */
	attachedCodeContext?: {
		filePath?: string | null;
		lineStart?: number | null;
		lineEnd?: number | null;
		repoName?: string | null;
		branch?: string | null;
		snippet?: string | null;
	} | null;
	/** GitHub repository URL for resolving file:line references */
	repositoryUrl?: string | null;
	/**
	 * Whether to offer the agent and model picker in the composer header.
	 *
	 * The simple interface mode hides it (#2040). Defaults to `true` so
	 * surfaces with no interface-mode concept of their own — the floating
	 * launcher, the document assistant — keep the picker until they grow one.
	 */
	showAgentPicker?: boolean;
	/**
	 * What the picker lists — see `InterfaceModeChrome.agentPickerCatalog`.
	 * Defaults to the full catalog.
	 */
	agentPickerCatalog?: "all" | "models";
	/**
	 * Whether to offer the chat-tools (MCP) picker in the composer.
	 *
	 * Simple mode hides it (#2040), same as the agent picker. Defaults to
	 * `true` so surfaces with no interface-mode concept keep it.
	 */
	showToolPicker?: boolean;
	/** System prompt / instructions for agent template instances */
	systemPrompt?: string;
	/** Agent template instance ID for metadata persistence */
	instanceId?: string;
	/** Optional initial draft text for contextual launches */
	initialInput?: string;
	/** A first message sent once on mount, e.g. a global search query. */
	autoSendPrompt?: string;
	/** Called when `autoSendPrompt` is sent, so the owner can clear it. */
	onAutoSendConsumed?: () => void;
	/**
	 * Files already in the composer when the chat mounts — the drawer's
	 * attachments carried over by Expand (#2040).
	 */
	initialAttachedFiles?: CopilotAttachedFile[];
	/** Reports the unsent composer text, so Expand can carry it (#2040). */
	onDraftChange?: (draft: string) => void;
	/** Reports the composer's attached files, so Expand can carry them. */
	onAttachmentsChange?: (attachments: CopilotAttachedFile[]) => void;
	/** Use a compact welcome layout for constrained surfaces like side sheets */
	compactMode?: boolean;
	/**
	 * The most recent conversation, shown under the composer on the landing
	 * with a Resume link. The page passes it only while no conversation is
	 * open.
	 */
	recentConversation?: {
		id: string;
		title: string | null;
		updatedAt: string;
	} | null;
	/** Opens `recentConversation`. */
	onResumeConversation?: (id: string) => void;
	/**
	 * Surface that mounts this component — threaded into the
	 * `useDirectStream` hook so the cancel telemetry event reports the
	 * right `surface` tag (spec § 10.1, task 3.3 wiring). The launcher
	 * passes `"fabric-agent-launcher"`; the standalone Loom Direct page
	 * leaves it unset so the hook default (`"loom-direct"`) takes over.
	 */
	surface?: "fabric-agent-launcher" | "loom-direct";
	/**
	 * Optional handler for the Esc key while the chat is idle. The
	 * component mounts a shared `useEscToStopOrClose` binding so Esc
	 * stops streaming when a turn is in-flight. When idle, this handler
	 * (if provided) is invoked — the launcher passes
	 * `() => setIsOpen(false)` so the panel closes; the standalone Loom
	 * Direct page leaves it unset so idle Esc is a no-op (AC-7 / spec
	 * § 8.8 / decision 9).
	 */
	onEscClose?: () => void;
	/**
	 * When false, suppresses the outer `<TrajectorySteps>` "Reasoning Trace"
	 * container above each assistant message. Individual tool/skill cards
	 * rendered by `<ToolCallList>` below are unaffected — they continue to
	 * surface skill execution status to the user.
	 *
	 * The Loom launcher passes `false` because:
	 *   1. `reasoningMode` is hardcoded to `"balanced"` in the launcher (see
	 *      FabricAgentLauncher.tsx history of PRs #1093/#1098/#1102/#1105),
	 *      so the AI SDK never emits `reasoning-delta` chunks and the
	 *      "thinking" step never materialises. Only tool/skill steps remain.
	 *   2. Showing only tool/skill steps inside a box titled
	 *      "Reasoning Trace" is misleading — users on staging reported it
	 *      reads as a broken reasoning surface rather than a tool log.
	 *   3. The individual tool/skill chips below the assistant message
	 *      already convey "which skill ran and finished" — the outer box
	 *      is redundant in the quick-page-copilot UX.
	 *
	 * Surfaces that DO want the reasoning-trace panel (full Fabric AI page
	 * at `/app/agents/fabric-ai` where users can pick `"deep"` mode and
	 * Anthropic thinking actually fires) leave this prop unset and get the
	 * default `true`.
	 */
	showTrajectorySteps?: boolean;
}

/**
 * Imperative handle for FabricDirectChat
 */
export interface FabricDirectChatHandle {
	setInput: (value: string) => void;
}

function formatLineRangeLabel(
	lineStart?: number | null,
	lineEnd?: number | null,
) {
	if (!lineStart) {
		return "";
	}
	if (lineEnd && lineEnd !== lineStart) {
		return `:${lineStart}-${lineEnd}`;
	}
	return `:${lineStart}`;
}

/**
 * Extract the original MCP tool name from a prefixed name
 * Returns the actual tool name as defined by the MCP server
 */
// Keep writes ordered across chat remounts without blocking other conversations.
// Entries are released after the last pending write settles.
const pendingConversationMetadataWrites = new Map<string, Promise<void>>();

function getOriginalToolName(toolName: string | undefined | null): string {
	// Guard against undefined/null tool names
	if (!toolName) {
		return "unknown_tool";
	}

	// For MCP tools, extract the original name after the server prefix
	// Pattern: "server-key_original_tool_name" or "server-key-uuid_original_tool_name"
	// e.g., "fizzy-mcp-yl2fue_fizzy_get_boards" -> "fizzy_get_boards"
	// The prefix must contain a hyphen: server keys always do, while
	// Fabric-native names such as `list_workflows` or `get_session` do
	// not, and were being clipped to "workflows" and "session".
	const match = toolName.match(/^[a-z0-9]+(?:-[a-z0-9]+)+_(.+)$/i);
	if (match) {
		return match[1];
	}

	return toolName;
}

export const FabricDirectChat = forwardRef<
	FabricDirectChatHandle,
	FabricDirectChatProps
>(function FabricDirectChat(
	{
		organizationId,
		frameLaunchContext,
		reasoningMode,
		activeConversation,
		activeConversationId: externalConversationId,
		onConversationSaved,
		onConversationCreated,
		onStreamingChange,
		enabledMcpConfigIds,
		enabledFabricToolIds,
		onDocumentChatCreated,
		documentChatId: externalDocumentChatId,
		onUsageChange,
		attachedWorkspaceIds,
		attachedDocumentIds,
		attachedProjectId: providedAttachedProjectId,
		onProjectRemove,
		attachedStoryId,
		attachedTaskId,
		attachedCodeContext,
		repositoryUrl,
		showAgentPicker = true,
		agentPickerCatalog = "all",
		showToolPicker = true,
		systemPrompt,
		instanceId,
		initialInput,
		autoSendPrompt,
		onAutoSendConsumed,
		initialAttachedFiles,
		onDraftChange,
		onAttachmentsChange,
		compactMode = false,
		recentConversation = null,
		onResumeConversation,
		surface,
		onEscClose,
		showTrajectorySteps = true,
	},
	ref,
) {
	const { user } = useSession();
	const tooltipT = useTranslations("tooltips.agents");
	const userAvatarSrc = user?.image ?? "";
	const userDisplayName = user?.name ?? user?.email ?? "Me";

	// Document editor bridge — available when StoryWorkspace has registered its editor
	const { applyToDocument, launchContext } = useFabricAgentLauncher();
	const effectiveFrameLaunchContext =
		frameLaunchContext === undefined ? launchContext : frameLaunchContext;

	// Excalidraw chat -> editor auto-insert (spec § 8.1 wiring F3).
	// The in-feature AI Assistant is the canonical happy path — the
	// launcher carries projectId + storyId, and the active-editor
	// registry resolves the story editor on the same page so the button
	// can insert without opening the picker. We compose the launcher
	// adapter's chat scope with the active org context (the adapter
	// returns `organizationId: null` by design and leaves the merge to
	// the wiring site, per `useChatScopedProject.ts:130-133`). All
	// downstream render-decision branches live inside the button
	// component itself — we only forward inputs from here.
	const launcherChatScope = useChatScopedProjectFromLauncher();
	const {
		organizationId: activeOrgId,
		organizationSlug: activeOrgSlug,
		isOrganizationAdmin,
	} = useOrganizationContext();
	const composedChatScope = useMemo(
		() => ({
			projectId: launcherChatScope.projectId,
			organizationId: activeOrgId,
			lastUserPromptForMessage:
				launcherChatScope.lastUserPromptForMessage,
		}),
		[
			launcherChatScope.projectId,
			launcherChatScope.lastUserPromptForMessage,
			activeOrgId,
		],
	);
	const excalidrawResolverOptions = useMemo(
		() => ({
			chatContext: {
				projectId: composedChatScope.projectId,
				organizationId: composedChatScope.organizationId,
				surface: "in-feature" as const,
			},
			launcherContext: launchContext,
		}),
		[
			composedChatScope.projectId,
			composedChatScope.organizationId,
			launchContext,
		],
	);
	const excalidrawResolverTarget = useActiveTipTapEditor(
		excalidrawResolverOptions,
	);

	// Local state for UI
	const [pendingSend, setPendingSend] = useState<string | null>(null);
	const preparingSendRef = useRef(false);
	const queryClient = useQueryClient();
	const [input, setInput] = useState(initialInput ?? "");
	const [conversationId, setConversationId] = useState<string | null>(null);
	const [pendingTaskDraft, setPendingTaskDraft] =
		useState<PendingTaskDraft | null>(null);
	const [pendingProjectUpdateDraft, setPendingProjectUpdateDraft] =
		useState<PendingProjectUpdateDraft | null>(null);
	const [pendingImplementationSession, setPendingImplementationSession] =
		useState<PendingImplementationSession | null>(null);
	const [pendingSkillDraft, setPendingSkillDraft] =
		useState<PendingSkillDraft | null>(null);
	const [savedSkillAutomationPrompt, setSavedSkillAutomationPrompt] =
		useState<SavedSkillAutomationPrompt | null>(null);
	const [isCreatingTasks, setIsCreatingTasks] = useState(false);
	const [isSavingProjectUpdateDraft, setIsSavingProjectUpdateDraft] =
		useState(false);
	const [
		isStartingImplementationSession,
		setIsStartingImplementationSession,
	] = useState(false);
	const [isSavingSkillDraft, setIsSavingSkillDraft] = useState(false);
	const [isSavingAutomationTag, setIsSavingAutomationTag] = useState(false);
	// Track loaded messages from history (separate from streaming)
	const [loadedMessages, setLoadedMessages] = useState<DirectStreamMessage[]>(
		[],
	);
	// Document attachments state
	const [attachedFiles, setAttachedFiles] = useState<AttachedFile[]>(
		() => initialAttachedFiles ?? [],
	);
	const [selectedAgent, setSelectedAgent] = useState<SelectedAgent | null>(
		null,
	);
	const { getInactiveNote } = useProviderPickStatus(
		organizationId,
		selectedAgent ? [selectedAgent] : [],
	);
	const inactiveProviderNote = getInactiveNote(selectedAgent);
	// Saved in the conversation's settings, so a reload keeps it in this chat.
	const keptPlanModel = useMemo(
		() => chatPlanModel(selectedAgent),
		[selectedAgent],
	);
	const [removedAgentProjectId, setRemovedAgentProjectId] = useState<
		string | null
	>(null);
	// A new token on every context change also invalidates an A → B → A
	// removal completion. The detach hook invokes this callback after awaiting I/O.
	const projectRemovalContext = useMemo(
		() => ({
			conversationId,
			externalConversationId,
			agentId: selectedAgent?.agentId ?? null,
			organizationId: organizationId ?? activeOrgId,
		}),
		[
			conversationId,
			externalConversationId,
			selectedAgent?.agentId,
			organizationId,
			activeOrgId,
		],
	);
	const currentProjectRemovalContextRef = useRef(projectRemovalContext);
	currentProjectRemovalContextRef.current = projectRemovalContext;
	const handleProjectRemoved = useCallback(() => {
		if (currentProjectRemovalContextRef.current !== projectRemovalContext) {
			return;
		}
		setRemovedAgentProjectId(projectRemovalContext.agentId);
		onProjectRemove?.();
	}, [onProjectRemove, projectRemovalContext]);
	const { removeProject, isRemoving: isRemovingProject } =
		useRemoveConversationProject({
			conversationId,
			organizationId,
			onRemoved: handleProjectRemoved,
		});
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
		onAttachmentsChangeRef.current?.(attachedFiles);
	}, [attachedFiles]);
	// Track current document chat ID (from uploads or loaded from history)
	const [currentDocumentChatId, setCurrentDocumentChatId] = useState<
		string | null
	>(externalDocumentChatId || null);
	const [conversationToolPickerOpen, setConversationToolPickerOpen] =
		useState(false);
	// `null` means "no per-conversation override" — the live sidebar selection
	// (`enabledMcpConfigIds`) is used instead. Seeding this from the prop froze
	// the value at mount: the prop starts `[]`, `[]` is non-null so it won the
	// `??` chain below forever, and `[]` means "no MCP at all" downstream — so
	// every server the user later enabled in the control deck was dropped.
	const [selectedConversationMcpIds, setSelectedConversationMcpIds] =
		useState<string[] | null>(null);
	// Checkpoints state
	const [checkpoints, setCheckpoints] = useState<CheckpointData[]>([]);
	// Track if component has mounted (for hydration-safe rendering)
	const [hasMounted, setHasMounted] = useState(false);
	const [activeFrame, setActiveFrame] = useState<FrameToolResult | null>(
		null,
	);
	const [lastFrame, setLastFrame] = useState<FrameToolResult | null>(null);

	// Expose imperative handle for parent component
	useImperativeHandle(ref, () => ({
		setInput: (value: string) => {
			setInput(value);
		},
	}));

	// Skill slash-command hook
	const skillSlash = useSkillSlashCommand({ organizationId });

	// Handle input change with slash-command detection
	const handleInputChange = useCallback(
		(value: string) => {
			// Check for slash command
			if (value.startsWith("/")) {
				skillSlash.open(value.slice(1));
			} else {
				skillSlash.close();
			}
			setInput(value);
		},
		[setInput, skillSlash],
	);

	// Handle skill selection — fetch full content and prepend to input
	const handleSelectSkill = useCallback(
		async (skill: { id: string; name: string; description: string }) => {
			skillSlash.selectSkill(skill as any);
			try {
				const result = await orpcClient.skills.execute({
					id: skill.id,
					organizationId: organizationId ?? null,
				});
				const skillPrompt = `Using the "${result.name}" skill:\n\n${result.description}\n\n${result.content}\n\n`;
				setInput(skillPrompt);
				inputRef.current?.focus();
			} catch (error) {
				toast.error("Failed to load skill", {
					description:
						error instanceof Error
							? error.message
							: "Unknown error",
				});
			}
		},
		[organizationId, skillSlash, setInput],
	);

	// Handle keyboard events for skill autocomplete
	const handleInputAreaKeyDown = useCallback(
		(e: React.KeyboardEvent) => {
			if (skillSlash.isOpen && skillSlash.results.length > 0) {
				if (e.key === "Enter" || e.key === "Tab") {
					const selectedSkill =
						skillSlash.results[skillSlash.selectedIndex];
					if (selectedSkill) {
						e.preventDefault();
						e.stopPropagation();
						void handleSelectSkill(selectedSkill);
						return;
					}
				}
				const handled = skillSlash.handleKeyDown(e);
				if (handled) {
					e.stopPropagation();
				}
			}
		},
		[handleSelectSkill, skillSlash],
	);

	const [resolvedCodeReferences, setResolvedCodeReferences] = useState<
		CodeReference[]
	>([]);
	const [resolvedCodeReferencePreviews, setResolvedCodeReferencePreviews] =
		useState<ResolvedCodeReferencePreview[]>([]);

	const openFrame = (frame: FrameToolResult | null) => {
		setActiveFrame(frame);
		if (frame) {
			setLastFrame(frame);
		}
	};
	const fileInputRef = useRef<HTMLInputElement>(null);
	const inputRef = useRef<HTMLTextAreaElement>(null);
	const lastPersistedRef = useRef<string | null>(null);
	// The conversation this mount created itself (set before its id is
	// written back through the URL), so that write is not mistaken for the
	// user opening a different conversation.
	const savedConversationIdRef = useRef<string | null>(null);
	// Bumped when the user switches conversation. A create still in flight
	// from the previous thread must not pull the view back to it.
	const conversationEpochRef = useRef(0);
	// `persistConversation` is declared below the load effect that needs it.
	const persistConversationRef = useRef<
		| ((
				userMsg: DirectStreamMessage,
				assistantMsg: DirectStreamMessage,
		  ) => Promise<void>)
		| null
	>(null);
	const lastAutoOpenedFrameIdRef = useRef<string | null>(null);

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

	// Agent or model picked in the composer header.
	//
	// Single-select for now, deliberately. The turn projection that renders
	// several responses against one user message still lives in `CopilotPage`;
	// until it is shared, a multi-select here would look like it worked and
	// silently drop every response after the first (#2040).

	// Last-used agent is persisted server-side per (user × org). This reuses
	// the store Nexus already writes to rather than standing up a second one,
	// so the selection follows the user across surfaces — which is the point
	// of consolidating them (#2040).
	//
	// A dedicated launch or restored conversation supplies its own concrete
	// instance. Global preferences must not replace that version; explicit
	// picker choices in this chat can still override it.
	// Gated on `showAgentPicker`: a surface that cannot show the picker must
	// neither hydrate a chip the user has no way to clear, nor overwrite the
	// stored selection on their behalf.
	const agentSelectionQuery = useQuery({
		queryKey: ["chat-agent-selection", user?.id, organizationId ?? null],
		queryFn: async () =>
			orpcClient.users.chatAgentSelection.get({
				organizationId: organizationId ?? undefined,
			}),
		staleTime: Number.POSITIVE_INFINITY,
		refetchOnMount: false,
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
		retry: 1,
		enabled:
			Boolean(user?.id) &&
			Boolean(organizationId) &&
			showAgentPicker &&
			!instanceId,
	});

	const persistAgentSelection = useMutation({
		mutationFn: async (agents: SelectedAgent[]) => {
			if (!organizationId) {
				return;
			}
			return orpcClient.users.chatAgentSelection.set({
				organizationId,
				// The persisted schema is a strict subset of SelectedAgent —
				// instance configuration is resolved from its current authorized
				// record when restored and before dispatch.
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
		onError: (err) => {
			// eslint-disable-next-line no-console -- intentional dev signal
			console.warn(
				"[FabricDirectChat] Agent selection persist failed",
				err,
			);
			toast.message("Couldn't save your agent choice.", {
				description:
					"It applies to this chat, but may not be here next time.",
			});
		},
	});

	// Hydrate once. The surface is single-select while the turn projection
	// still lives in CopilotPage, so a stored multi-agent selection collapses
	// to its first entry rather than being dropped.
	const agentSelectionHydratedRef = useRef(false);
	/** The member's saved selection: what a chat without a plan model shows. */
	const savedSelectionRef = useRef<SelectedAgent | null>(null);
	useEffect(() => {
		if (
			agentSelectionHydratedRef.current ||
			!showAgentPicker ||
			instanceId
		) {
			return;
		}
		const data = agentSelectionQuery.data;
		if (!data) {
			return;
		}
		agentSelectionHydratedRef.current = true;
		// The server supplies a default only when there is nothing saved, and
		// only when this tenant can actually run it — so it is null for an
		// organization without the provider, and no chip appears rather than
		// one that would fail on first use.
		const [first] = data.selectedAgents;
		const initial = (first ??
			data.defaultAgent ??
			null) as SelectedAgent | null;
		savedSelectionRef.current = initial;
		// A plan model the open conversation keeps stays its selection.
		if (initial) {
			setSelectedAgent((current) =>
				current?.chatOnly ? current : initial,
			);
		}
		// The FR13 "no longer available" notice is the surface's, not this
		// engine's — see `useSavedAgentUnavailableNotice`.
	}, [agentSelectionQuery.data, showAgentPicker, instanceId]);

	const handleToggleAgent = useCallback(
		(agent: SelectedAgent) => {
			setRemovedAgentProjectId(null);
			setSelectedAgent((current) => {
				const next = current?.agentId === agent.agentId ? null : agent;
				if (shouldPersistAgentSelection(current, next)) {
					savedSelectionRef.current = next;
					persistAgentSelection.mutate(next ? [next] : []);
				}
				return next;
			});
		},
		[persistAgentSelection],
	);

	// A picked entry overrides this surface's configured defaults for the turn.
	// A model only redirects which model runs; a registered agent also brings
	// its own instructions, tools and knowledge base. Every fallback keeps the
	// unpicked surface behaving exactly as it did before the picker existed.
	//
	// `enabledMcpConfigIds` is coalesced with `??` on purpose: the agent's
	// `null` means "fall back to user preferences" while `[]` means "no MCP at
	// all", and that distinction has to survive.
	// Saved selections contain identity, not the complete instance config. Resolve
	// the current default for the context chip; the stream also resolves it before
	// dispatch so sending while this query is pending still uses the binding.
	const selectedInstanceId = selectedAgent
		? getSelectedAgentInstanceId(selectedAgent)
		: undefined;
	const selectedInstanceConfigQuery = useQuery({
		queryKey: [
			"chat-agent-instance-config",
			organizationId ?? activeOrgId,
			selectedInstanceId,
		],
		queryFn: () => {
			if (!selectedInstanceId) {
				throw new Error("No agent instance selected.");
			}
			return loadInstanceAgentConfig(
				selectedInstanceId,
				organizationId ?? activeOrgId ?? undefined,
			);
		},
		enabled: Boolean(selectedInstanceId && (organizationId ?? activeOrgId)),
		retry: false,
	});
	const selectedInstanceConfig = selectedInstanceConfigQuery.data;
	// An attached conversation project wins over the agent default. Removing the
	// agent's default is explicit for this selection, so it is sent as null.
	const attachedProjectId =
		providedAttachedProjectId ??
		(selectedInstanceId && selectedAgent
			? removedAgentProjectId === selectedAgent.agentId
				? null
				: selectedInstanceConfig
					? selectedInstanceConfig.boundProjectId
					: selectedAgent.boundProjectId
			: providedAttachedProjectId);
	// The full-page chat has no launcher project, so the insert picker falls
	// back to the project attached to the conversation.
	const insertChatScope = useMemo(
		() => ({
			...composedChatScope,
			projectId: composedChatScope.projectId ?? attachedProjectId ?? null,
		}),
		[composedChatScope, attachedProjectId],
	);
	const requestProjectId =
		selectedInstanceId && selectedAgent
			? (providedAttachedProjectId ??
				(removedAgentProjectId === selectedAgent.agentId
					? null
					: undefined))
			: providedAttachedProjectId;
	const activeFabricToolIds =
		selectedInstanceConfig?.enabledFabricToolIds ??
		selectedAgent?.enabledFabricToolIds ??
		enabledFabricToolIds;
	const activeModelOverride = selectedAgent?.modelOverride;
	const activeInstanceId = selectedInstanceId ?? instanceId;
	const activeSystemPrompt =
		selectedInstanceConfig?.instructions ??
		selectedAgent?.instructions ??
		systemPrompt;
	const activeMcpConfigIds =
		selectedInstanceConfig?.enabledMcpConfigIds ??
		selectedAgent?.enabledMcpConfigIds ??
		selectedConversationMcpIds ??
		enabledMcpConfigIds;
	// Union rather than override: the agent's knowledge base is additive to the
	// workspaces the user attached to this conversation, and dropping those
	// would silently narrow retrieval on a setting the user can see.
	const activeWorkspaceIds = useMemo(
		() =>
			Array.from(
				new Set([
					...(attachedWorkspaceIds ?? []),
					...(selectedInstanceConfig?.workspaceIds ??
						selectedAgent?.workspaceIds ??
						[]),
				]),
			),
		[attachedWorkspaceIds, selectedAgent, selectedInstanceConfig],
	);

	// On the agent runtime the server creates the conversation under the
	// chat's thread id and saves every turn; this adopts it as the chat's own
	// once its first run started, as `ensureConversation` does for a create.
	const handleRuntimeConversationStarted = useCallback(
		(startedId: string) => {
			savedConversationIdRef.current = startedId;
			setConversationId(startedId);
			void queryClient.invalidateQueries({
				queryKey: ["agents", "conversations"],
			});
			onConversationCreated?.(startedId);
			if (attachedProjectId) {
				orpcClient.projects.conversations
					.attach({
						conversationId: startedId,
						projectId: attachedProjectId,
						organizationId,
					})
					.catch((error: unknown) => {
						console.error(
							"[FabricDirectChat] Failed to attach the project to the conversation:",
							error,
						);
					});
			}
		},
		[attachedProjectId, onConversationCreated, organizationId, queryClient],
	);

	// Use the streaming hook for real-time responses
	const {
		messages: streamMessages,
		isLoading,
		sendMessage: streamSendMessage,
		reset: resetStream,
		contextInfo,
		restoreContextUsage,
		stop: stopStream,
		transport,
	} = useDirectChatStream({
		onConversationStarted: handleRuntimeConversationStarted,
		// What the runtime's reattach compares its saved messages against.
		shownMessages: loadedMessages,
		// The launcher passes `undefined` when it has no organization prop;
		// fall back to the active organization so the stream route binds the
		// turn to the tenant the user is actually working in instead of a
		// personal scope that no longer exists in this deployment.
		organizationId: organizationId ?? activeOrgId ?? undefined,
		reasoningMode,
		modelOverride: activeModelOverride,
		enabledMcpConfigIds: activeMcpConfigIds,
		restrictInstanceMcpScope: Boolean(selectedInstanceId),
		enabledFabricToolIds: activeFabricToolIds,
		instanceId: activeInstanceId,
		workspaceIds: activeWorkspaceIds,
		workspaceDocumentIds: attachedDocumentIds,
		projectId: requestProjectId,
		repositoryUrl,
		// Focused entity the user is viewing (the page the agent was opened on),
		// so the backend can ground on its FULL content — sections, acceptance
		// criteria, document body — not a truncated project list.
		storyId: launchContext?.storyId,
		documentId: launchContext?.documentId,
		taskId: launchContext?.taskId,
		// Where the agent was opened, for the tools that place what they create.
		launchWorkspaceId: effectiveFrameLaunchContext?.workspaceId,
		launchFrameId: effectiveFrameLaunchContext?.launchFrameId,
		launchSurface: effectiveFrameLaunchContext?.surface,
		// Pass conversation ID so backend can fetch attached workspaces if frontend didn't load them yet
		conversationId: externalConversationId,
		systemPrompt: activeSystemPrompt,
		// Surface tag for cancel telemetry (spec § 10.1, task 3.3 wiring).
		// `surface` is undefined on the standalone Loom Direct page, so the
		// hook default (`"loom-direct"`) applies; the launcher passes
		// `"fabric-agent-launcher"`.
		...(surface ? { surface } : {}),
		onStopFailed: handleStopFailed,
	});

	const {
		confirmation: workflowConfirmation,
		confirm: handleConfirmExecution,
		decline: handleDeclineExecution,
		disabled: workflowConfirmationDisabled,
	} = useWorkflowConfirmation({
		messages: streamMessages,
		organizationId: organizationId ?? activeOrgId ?? undefined,
		isLoading,
	});

	useEffect(() => {
		onStreamingChange?.(isLoading || pendingSend !== null);
	}, [isLoading, onStreamingChange, pendingSend]);

	// Stable `onStop` for ChatInput — wraps the hook's `stop()` with the
	// `"button"` trigger tag so cancel telemetry distinguishes the morph
	// click from the Esc keybinding.
	const handleStopFromButton = useCallback(() => {
		stopStream("button");
	}, [stopStream]);

	// Stable `onStop` for the shared Esc binding — wraps `stop()` with
	// the `"esc"` trigger tag so cancel telemetry distinguishes the
	// keypress from the morph click (spec § 10.1, decision 9 / AC-7).
	const handleStopFromEsc = useCallback(() => {
		stopStream("esc");
	}, [stopStream]);

	// Esc-context binding. While a turn is in-flight, Esc
	// stops generation. While idle, Esc invokes `onEscClose` if the
	// host passed one — the launcher uses this to close its panel; the
	// standalone Loom Direct page omits it so Esc-while-idle is a
	// no-op (AC-7).
	useEscToStopOrClose({
		isInFlight: isLoading,
		onStop: handleStopFromEsc,
		onClose: onEscClose,
	});

	// Set mounted state after hydration
	useEffect(() => {
		setHasMounted(true);
	}, []);

	// Tool suggestions - only show when not loading and input has content
	const { suggestions: toolSuggestions, isLoading: suggestionsLoading } =
		useToolSuggestions(input, {
			organizationId,
			enabledMcpConfigIds:
				selectedConversationMcpIds ?? enabledMcpConfigIds,
			enabled: !isLoading && input.trim().length >= 5,
			debounceMs: 400,
			minLength: 5,
		});

	// Report usage changes to parent
	useEffect(() => {
		if (onUsageChange && contextInfo.usage) {
			onUsageChange({
				inputTokens: contextInfo.usage.inputTokens || 0,
				outputTokens: contextInfo.usage.outputTokens || 0,
				totalTokens: contextInfo.usage.totalTokens || 0,
				reasoningTokens: contextInfo.usage.reasoningTokens,
				cachedInputTokens: contextInfo.usage.cachedInputTokens,
				maxTokens: contextInfo.maxTokens,
				modelId: contextInfo.modelId,
				modelLabel: contextInfo.modelLabel,
			});
		}
	}, [
		contextInfo.usage,
		contextInfo.maxTokens,
		contextInfo.modelId,
		contextInfo.modelLabel,
		onUsageChange,
	]);

	// Resolve code references (file:line) from input
	const resolveCodeReferences = useCallback(
		async (
			text: string,
		): Promise<{
			resolvedText: string;
			refs: CodeReference[];
			unresolvedRefs: CodeReference[];
		}> => {
			const refs = extractCodeReferences(text);
			if (refs.length === 0 || !repositoryUrl) {
				return { resolvedText: text, refs: [], unresolvedRefs: [] };
			}

			const uniqueRefs = deduplicateCodeReferences(refs);
			const snippets: string[] = [];
			const resolvedRefs: CodeReference[] = [];
			const previewRefs: ResolvedCodeReferencePreview[] = [];

			for (const ref of uniqueRefs) {
				try {
					const result = await orpcClient.github.fetchFileContent({
						repositoryUrl,
						filePath: ref.filePath,
						ref: attachedCodeContext?.branch ?? undefined,
					});

					if (result.success && result.content) {
						const relatedFiles: Array<{
							path: string;
							content: string;
						}> = [];
						const candidatePaths = identifyRelatedFiles(
							ref.filePath,
							result.content,
							ref.lineStart,
							ref.lineEnd,
						).slice(0, 2);

						for (const candidatePath of candidatePaths) {
							try {
								const relatedResult =
									await orpcClient.github.fetchFileContent({
										repositoryUrl,
										filePath: candidatePath,
										ref:
											attachedCodeContext?.branch ??
											undefined,
									});

								if (
									relatedResult.success &&
									relatedResult.content
								) {
									relatedFiles.push({
										path: candidatePath,
										content: relatedResult.content,
									});
								}
							} catch (error) {
								console.warn(
									`Failed to fetch related file ${candidatePath}:`,
									error,
								);
							}
						}

						snippets.push(
							buildComprehensiveFileContext(
								ref.filePath,
								result.content,
								ref.lineStart,
								ref.lineEnd,
								relatedFiles,
								{
									surroundingLines: 8,
									includeImports: true,
									includeModuleSummary: true,
									maxRelatedFiles: 2,
								},
							),
						);
						resolvedRefs.push(ref);
						previewRefs.push({
							ref,
							branch: attachedCodeContext?.branch ?? undefined,
							relatedFiles: relatedFiles.map((file) => file.path),
						});
					}
				} catch (error) {
					// Silently skip files that can't be fetched
					console.warn(`Failed to fetch ${ref.filePath}:`, error);
				}
			}

			if (snippets.length === 0) {
				setResolvedCodeReferencePreviews([]);
				return {
					resolvedText: text,
					refs: [],
					unresolvedRefs: uniqueRefs,
				};
			}

			setResolvedCodeReferencePreviews(previewRefs);
			const resolvedText = `${text}\n\n---\nReferenced code:${snippets.join("\n")}`;
			const unresolvedRefs = uniqueRefs.filter(
				(ref) =>
					!resolvedRefs.some(
						(resolved) => resolved.fullMatch === ref.fullMatch,
					),
			);
			return { resolvedText, refs: resolvedRefs, unresolvedRefs };
		},
		[repositoryUrl],
	);

	// Combine loaded messages with streaming messages
	const messages: DirectStreamMessage[] =
		streamMessages.length > 0 ? streamMessages : loadedMessages;

	// The person's yes or no to a tool that asked for it.
	const {
		pending: pendingConfirmation,
		offer: offerConfirmation,
		approve: approveConfirmation,
		decline: declineConfirmation,
	} = useChatConfirmation({ messages, sendMessage: streamSendMessage });

	// Skill suggestions - based on last user message in conversation
	let lastUserMessage = "";
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i];
		if (m.role === "user" && m.content) {
			lastUserMessage = m.content;
			break;
		}
	}

	const {
		suggestions: skillSuggestions,
		isLoading: skillSuggestionsLoading,
		clear: clearSkillSuggestions,
	} = useSkillSuggestions(lastUserMessage, {
		organizationId,
		conversationId: conversationId ?? null,
		enabled:
			!isLoading &&
			messages.length > 0 &&
			lastUserMessage.trim().length >= 5,
		debounceMs: 400,
		minLength: 5,
	});

	// Clear skill suggestions when user starts typing
	useEffect(() => {
		if (input.trim().length > 0 && skillSuggestions.length > 0) {
			clearSkillSuggestions();
		}
	}, [input, skillSuggestions.length, clearSkillSuggestions]);

	const handleApplyToDocument = useCallback(() => {
		if (!applyToDocument) {
			return;
		}
		let lastAssistantContent: string | undefined;
		for (let i = messages.length - 1; i >= 0; i--) {
			const m = messages[i];
			if (m.role === "assistant" && m.content) {
				// The notice under a reply is said to the user about it; it is
				// not part of what the assistant wrote for the document.
				lastAssistantContent = withoutUnbackedClaimNotice(m.content);
				break;
			}
		}
		if (!lastAssistantContent) {
			toast.error("No assistant response to apply");
			return;
		}
		applyToDocument(lastAssistantContent);
		toast.success("Applied to document");
	}, [applyToDocument, messages]);

	useEffect(() => {
		const latestFrame = getLatestSuccessfulFrameFromGroups(
			messages.map((message) => message.toolCalls),
		);
		if (!latestFrame) {
			return;
		}
		if (lastAutoOpenedFrameIdRef.current === latestFrame.frameId) {
			return;
		}
		lastAutoOpenedFrameIdRef.current = latestFrame.frameId;
		openFrame(latestFrame);
	}, [messages]);

	// Load conversation when selected from history
	// IMPORTANT: Don't reset if we already have streaming messages from this session
	// This prevents clearing the conversation when URL is updated after first message
	useEffect(() => {
		if (
			activeConversation &&
			externalConversationId &&
			activeConversation.id !== externalConversationId
		) {
			return;
		}
		if (activeConversation && externalConversationId) {
			const selectedIds = getSelectedConversationToolIds(
				activeConversation.metadata,
			);
			setSelectedConversationMcpIds(selectedIds ?? null);
			// Streaming messages mean an active session. Our own create being
			// written back into the URL must not reset them (the state update
			// may not have landed yet) — but the user opening a different
			// conversation must: skipping that left thread A on screen while
			// saves and the next send went to B (review F27).
			const switchedConversation = isConversationSwitch({
				externalConversationId,
				currentConversationId: conversationId,
				ownCreatedConversationId: savedConversationIdRef.current,
			});
			if (switchedConversation) {
				setRemovedAgentProjectId(null);
			}
			const switched = streamMessages.length > 0 && switchedConversation;
			if (switched) {
				conversationEpochRef.current += 1;
				savedConversationIdRef.current = null;
				if (isLoading) {
					// Stop the running turn (this also cancels the workflow)
					// and keep what it produced in ITS conversation. The
					// persist call resolves its target synchronously, from
					// state and the in-flight create, before the reset below.
					stopStream("button");
					const lastUser = [...streamMessages]
						.reverse()
						.find((m) => m.role === "user");
					const lastAssistant = [...streamMessages]
						.reverse()
						.find((m) => m.role === "assistant");
					if (lastUser && lastAssistant) {
						void persistConversationRef.current?.(lastUser, {
							...lastAssistant,
							isStreaming: false,
							streamStatus: "cancelled",
							cancelledAt: new Date().toISOString(),
						});
					}
				}
			} else if (streamMessages.length > 0) {
				console.log(
					"[FabricDirectChat] Skipping reload - have active streaming messages",
					{
						streamCount: streamMessages.length,
						externalId: externalConversationId,
					},
				);
				// Still update conversationId if needed to stay in sync
				if (conversationId !== externalConversationId) {
					setConversationId(externalConversationId);
				}
				return;
			}

			if (
				switched ||
				externalConversationId !== conversationId ||
				loadedMessages.length === 0
			) {
				console.log(
					"[FabricDirectChat] Loading conversation:",
					activeConversation.id,
				);
				const loaded = loadedDirectMessages(
					activeConversation.messages,
				);
				setLoadedMessages(loaded);
				setConversationId(activeConversation.id);
				// A plan model picked here is kept in this conversation
				// only: restore it, and drop one another conversation kept.
				if (showAgentPicker && !instanceId) {
					const kept = getConversationPlanModel(
						activeConversation.metadata,
					);
					setSelectedAgent((current) =>
						selectionForConversation({
							kept,
							current,
							saved: savedSelectionRef.current,
						}),
					);
				}
				resetStream(); // Clear any streaming state
				// Seed the context meter from the last answered turn, so a
				// reopened conversation does not start at 0%.
				const lastAnswered = [...loaded]
					.reverse()
					.find((m) => m.role === "assistant" && m.usage);
				restoreContextUsage(lastAnswered?.usage, lastAnswered?.model);
			}
		}
	}, [
		externalConversationId,
		activeConversation,
		conversationId,
		loadedMessages.length,
		streamMessages.length,
		isLoading,
		stopStream,
		resetStream,
		enabledMcpConfigIds,
		showAgentPicker,
		instanceId,
	]);

	// Reset when user explicitly starts a new chat (clicks New Chat button)
	// This should NOT trigger when we save the current conversation
	useEffect(() => {
		// Only reset if:
		// 1. externalConversationId is null (user wants new chat or default state)
		// 2. conversationId is not null (we have a saved conversation)
		// 3. The conversationId is NOT one we just saved (it's from a previous session)
		if (
			externalConversationId === null &&
			conversationId !== null &&
			savedConversationIdRef.current !== conversationId
		) {
			console.log(
				"[FabricDirectChat] Starting new chat (external deselection)",
			);
			setLoadedMessages([]);
			setConversationId(null);
			setRemovedAgentProjectId(null);
			setCurrentDocumentChatId(null);
			setSelectedConversationMcpIds(null);
			setSelectedAgent((current) =>
				selectionForConversation({
					kept: null,
					current,
					saved: savedSelectionRef.current,
				}),
			);
			resetStream();
		}
	}, [
		externalConversationId,
		conversationId,
		resetStream,
		enabledMcpConfigIds,
	]);

	// Sync documentChatId when external prop changes (e.g., loading from history)
	useEffect(() => {
		if (
			externalDocumentChatId &&
			externalDocumentChatId !== currentDocumentChatId
		) {
			setCurrentDocumentChatId(externalDocumentChatId);
		}
	}, [externalDocumentChatId, currentDocumentChatId]);

	// Focus input on mount
	useEffect(() => {
		inputRef.current?.focus();
	}, []);

	// Persist conversation to database
	// The conversation has to carry an id before the turn finishes, or the
	// drawer's expand-to-full-page control has nothing to navigate to while a
	// reply is still streaming (#2040). Creating on send rather than on
	// completion also means a turn that dies mid-flight keeps the user's
	// question instead of discarding it.
	const eagerCreateRef = useRef<Promise<string | null> | null>(null);
	const eagerUserMessageIdRef = useRef<string | null>(null);

	// Cleared on every path that drops back to "no conversation" — explicit
	// new chat, external deselection, loading a different thread — so the next
	// turn creates its own row rather than appending to the previous one.
	useEffect(() => {
		if (conversationId === null) {
			eagerCreateRef.current = null;
			eagerUserMessageIdRef.current = null;
		}
	}, [conversationId]);

	const ensureConversation = useCallback(
		(userMsg: DirectStreamMessage): Promise<string | null> => {
			if (eagerCreateRef.current) {
				return eagerCreateRef.current;
			}
			const epoch = conversationEpochRef.current;
			const created = (async () => {
				try {
					const result = await orpcClient.agents.conversations.create(
						{
							organizationId,
							// Canonical RegisteredAgent.agentId from
							// seed-system-agents.ts — not the "fabric-ai" URL-slug
							// form, which drifted from the catalog.
							agentId: FABRIC_AGENT_ID,
							title:
								userMsg.content.slice(0, 50) +
								(userMsg.content.length > 50 ? "..." : ""),
							messages: [
								{
									id: userMsg.id,
									role: "user" as const,
									content: userMsg.content,
									timestamp: userMsg.timestamp.toISOString(),
									...attachmentNamesMetadata(
										userMsg.attachmentNames,
									),
								},
							],
							metadata: mergeDirectConversationMetadata({
								documentChatId: currentDocumentChatId,
								instanceId: activeInstanceId ?? null,
								selectedMcpConfigIds:
									selectedConversationMcpIds ?? undefined,
								planModel: keptPlanModel,
							}),
						},
					);
					if (attachedProjectId) {
						await orpcClient.projects.conversations.attach({
							conversationId: result.id,
							projectId: attachedProjectId,
							organizationId,
						});
					}
					eagerUserMessageIdRef.current = userMsg.id;
					// The user moved to another conversation while this was in
					// flight: the row exists (the stopped turn is saved into
					// it), but it must not become the open conversation.
					if (epoch !== conversationEpochRef.current) {
						return result.id;
					}
					// Set before `setConversationId` so the new-chat reset
					// effect recognises this as our own write and leaves it be.
					savedConversationIdRef.current = result.id;
					setConversationId(result.id);
					void queryClient.invalidateQueries({
						queryKey: ["agents", "conversations"],
					});
					onConversationCreated?.(result.id);
					return result.id;
				} catch (error) {
					console.error(
						"[FabricDirectChat] Failed to create conversation:",
						error,
					);
					// Dropped so the completion path retries rather than
					// inheriting a permanently failed promise.
					eagerCreateRef.current = null;
					return null;
				}
			})();
			eagerCreateRef.current = created;
			return created;
		},
		[
			organizationId,
			currentDocumentChatId,
			activeInstanceId,
			selectedConversationMcpIds,
			keptPlanModel,
			attachedProjectId,
			onConversationCreated,
			queryClient,
		],
	);

	// Fires when the user's message enters the stream, not when the reply
	// lands — that gap is exactly the window the expand control was blocked in.
	// The agent runtime creates its own (`handleRuntimeConversationStarted`).
	useEffect(() => {
		if (
			transport === "runtime" ||
			conversationId ||
			!isLoading ||
			eagerCreateRef.current
		) {
			return;
		}
		const lastUser = [...streamMessages]
			.reverse()
			.find((m) => m.role === "user");
		if (!lastUser) {
			return;
		}
		void ensureConversation(lastUser);
	}, [
		transport,
		streamMessages,
		isLoading,
		conversationId,
		ensureConversation,
	]);

	const persistConversation = useCallback(
		async (
			userMsg: DirectStreamMessage,
			assistantMsg: DirectStreamMessage,
		) => {
			// Avoid duplicate persistence
			const persistKey = `${userMsg.id}-${assistantMsg.id}`;
			if (lastPersistedRef.current === persistKey) {
				return;
			}
			lastPersistedRef.current = persistKey;

			// The agent runtime saved the turn before its run finished.
			if (transport === "runtime") {
				onConversationSaved?.();
				return;
			}

			console.log("[FabricDirectChat] Persisting conversation...", {
				conversationId,
				organizationId,
			});

			try {
				const userPayload = {
					id: userMsg.id,
					role: "user" as const,
					content: userMsg.content,
					timestamp: userMsg.timestamp.toISOString(),
					...attachmentNamesMetadata(userMsg.attachmentNames),
				};
				const assistantPayload = {
					id: assistantMsg.id,
					role: "assistant" as const,
					// A failure with nothing streamed still needs a body.
					content:
						assistantMsg.content ||
						(assistantMsg.errorMessage
							? `Error: ${assistantMsg.errorMessage}`
							: (assistantMsg.pendingConfirmation?.message ??
								"")),
					timestamp: assistantMsg.timestamp.toISOString(),
					toolCalls: assistantMsg.toolCalls?.map((tc) => ({
						id: tc.id,
						name: tc.name,
						args: tc.args as Record<string, unknown>,
						result:
							typeof tc.result === "string"
								? tc.result
								: JSON.stringify(tc.result),
						status: toolCallToPersistedStatus(tc.status),
					})),
					// Authoritative gate is server-side in the update-conversation
					// handler (FABRIC_PERSIST_REASONING_TRACE flag); the client
					// unconditionally forwards the fields and trusts the server to
					// strip them when the flag is disabled (F-1171).
					...(assistantMsg.reasoningText !== undefined
						? {
								reasoningText: assistantMsg.reasoningText,
								reasoningDurationMs:
									assistantMsg.reasoningDurationMs,
							}
						: {}),
					// Persist stream lifecycle so a page reload still
					// surfaces the inline `Stopped` caption (spec § 5.1
					// / AC-5).
					streamStatus: assistantMsg.streamStatus,
					cancelledAt: assistantMsg.cancelledAt,
					// Usage and model of the turn, so the context meter can be
					// restored when the conversation is reopened.
					...(assistantMsg.usage ||
					assistantMsg.model ||
					assistantMsg.errorMessage ||
					assistantMsg.toolsFailed ||
					assistantMsg.truncated ||
					assistantMsg.apiBilling
						? {
								metadata: {
									...(assistantMsg.usage
										? { usage: assistantMsg.usage }
										: {}),
									...(assistantMsg.model
										? { model: assistantMsg.model }
										: {}),
									// So a reload still shows why the turn
									// failed, not a bare partial answer.
									...(assistantMsg.errorMessage
										? {
												errorMessage:
													assistantMsg.errorMessage,
											}
										: {}),
									...(assistantMsg.limit
										? { limit: assistantMsg.limit }
										: {}),
									...(assistantMsg.toolsFailed
										? {
												toolsFailed:
													assistantMsg.toolsFailed,
											}
										: {}),
									// So a reload still says the answer
									// stopped on a limit (review F25).
									...(assistantMsg.truncated
										? {
												truncated:
													assistantMsg.truncated,
											}
										: {}),
									// So a reload still says it was billed
									// to the organization (Fizzy #3048).
									...(assistantMsg.apiBilling
										? {
												apiBilling:
													assistantMsg.apiBilling,
											}
										: {}),
								},
							}
						: {}),
				};

				// The turn normally created the row on send. Awaiting the same
				// promise rather than testing `conversationId` closes the race
				// where a fast reply lands before that state update commits —
				// which would otherwise write the turn to a second row.
				const targetConversationId =
					conversationId ?? (await ensureConversation(userMsg));

				if (!targetConversationId) {
					// Creation failed and already logged. Bail rather than
					// call addMessage with a null id.
					return;
				}

				console.log(
					"[FabricDirectChat] Adding messages to conversation:",
					targetConversationId,
				);
				// Skipped when the eager create already wrote it, which is the
				// usual path — re-adding would duplicate the question.
				if (eagerUserMessageIdRef.current !== userMsg.id) {
					await orpcClient.agents.conversations.addMessage({
						conversationId: targetConversationId,
						organizationId: organizationId ?? undefined,
						message: userPayload,
					});
				}
				await orpcClient.agents.conversations.addMessage({
					conversationId: targetConversationId,
					organizationId: organizationId ?? undefined,
					message: assistantPayload,
				});
				onConversationSaved?.();
			} catch (error) {
				console.error(
					"[FabricDirectChat] Failed to persist conversation:",
					error,
				);
			}
		},
		[
			transport,
			conversationId,
			organizationId,
			ensureConversation,
			onConversationSaved,
			enabledFabricToolIds,
		],
	);

	persistConversationRef.current = persistConversation;
	/** The answer whose tool writes last refreshed the page's data. */
	const refreshedAnswerRef = useRef<string | null>(null);

	// Persist when streaming completes
	useEffect(() => {
		if (streamMessages.length >= 2 && !isLoading) {
			// Find the last user and assistant message pair
			const lastAssistant = [...streamMessages]
				.reverse()
				.find((m) => m.role === "assistant" && !m.isStreaming);
			const lastUser = [...streamMessages]
				.reverse()
				.find((m) => m.role === "user");

			// Persist when there's user-visible content OR when the user
			// stopped the response before any deltas arrived. Without the
			// streamStatus check an early Stop would lose the "Stopped"
			// caption on reload (spec AC-5).
			if (
				lastUser &&
				lastAssistant &&
				(lastAssistant.content ||
					lastAssistant.streamStatus === "cancelled" ||
					lastAssistant.streamStatus === "error" ||
					lastAssistant.truncated ||
					lastAssistant.pendingConfirmation)
			) {
				persistConversation(lastUser, lastAssistant);
			}

			if (lastAssistant) {
				offerConfirmation(lastAssistant);
				// Once per answer: the page underneath shows what the
				// agent just changed.
				if (refreshedAnswerRef.current !== lastAssistant.id) {
					refreshedAnswerRef.current = lastAssistant.id;
					refreshAfterAgentWrites(
						queryClient,
						lastAssistant.toolCalls,
					);
				}
			}
		}
	}, [
		streamMessages,
		isLoading,
		persistConversation,
		offerConfirmation,
		queryClient,
	]);

	// Checkpoint handlers
	const handleCreateCheckpoint = useCallback(
		(label?: string) => {
			const messageIndex = messages.length - 1;
			const checkpoint = createCheckpoint(
				messageIndex,
				messages.length,
				label,
				{
					tokenUsage: contextInfo.usage,
					conversationId,
				},
			);
			setCheckpoints((prev) => [...prev, checkpoint]);
			toast.success("Checkpoint created", {
				description: label || `After message ${messageIndex + 1}`,
			});
		},
		[messages.length, contextInfo.usage, conversationId],
	);

	const handleRestoreCheckpoint = useCallback(
		(checkpoint: CheckpointData) => {
			// Restore to checkpoint by truncating messages
			const restoredMessages = messages.slice(0, checkpoint.messageCount);
			// For now, we reset and use loaded messages approach
			// In a full implementation, this would also restore the stream state
			setLoadedMessages(restoredMessages);
			resetStream();
			toast.info("Restored to checkpoint", {
				description:
					checkpoint.label || `${checkpoint.messageCount} messages`,
			});
		},
		[messages, resetStream],
	);

	const handleDeleteCheckpoint = useCallback((checkpointId: string) => {
		setCheckpoints((prev) => prev.filter((cp) => cp.id !== checkpointId));
		toast.success("Checkpoint deleted");
	}, []);

	// Save conversation as a reusable Skill
	const handleSaveAsSkill = useCallback(async () => {
		if (messages.length < 2) {
			toast.error("Have a conversation first before saving as a Skill");
			return;
		}

		// Extract the conversation summary for the skill
		const userMessages = messages.filter((m) => m.role === "user");
		const assistantMessages = messages.filter(
			(m) => m.role === "assistant" && m.content,
		);

		if (userMessages.length === 0 || assistantMessages.length === 0) {
			toast.error(
				"Need both user and assistant messages to save as Skill",
			);
			return;
		}

		const firstUserMsg = userMessages[0].content;
		const skillName =
			firstUserMsg.slice(0, 60) + (firstUserMsg.length > 60 ? "..." : "");
		const skillSlug = firstUserMsg
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-|-$/g, "")
			.slice(0, 40);

		// Build skill content from the conversation
		const skillContent = messages
			.filter((m) => m.content)
			.map(
				(m) =>
					`**${m.role === "user" ? "User" : "Assistant"}:**\n${m.content}`,
			)
			.join("\n\n---\n\n");

		try {
			await orpcClient.skills.create({
				organizationId: organizationId ?? null,
				name: skillName,
				slug: skillSlug || `skill-${Date.now()}`,
				description: `Saved from conversation: ${firstUserMsg.slice(0, 120)}`,
				content: skillContent,
			});
			toast.success("Conversation saved as Skill", {
				description: `"${skillName}" is now available via /slash-commands`,
			});
		} catch (error) {
			toast.error("Failed to save Skill", {
				description:
					error instanceof Error ? error.message : "Unknown error",
			});
		}
	}, [messages, organizationId]);

	// Export conversation as Markdown file download
	const handleExportConversation = useCallback(() => {
		if (messages.length === 0) {
			toast.error("No conversation to export");
			return;
		}

		const timestamp = new Date().toISOString().slice(0, 10);
		const lines = [`# Fabric Agent Conversation — ${timestamp}`, ""];

		for (const msg of messages) {
			if (!msg.content) {
				continue;
			}
			const role = msg.role === "user" ? "You" : "Fabric Agent";
			lines.push(`## ${role}`);
			lines.push("");
			lines.push(msg.content);
			lines.push("");

			if (msg.toolCalls && msg.toolCalls.length > 0) {
				lines.push("**Tools used:**");
				for (const tc of msg.toolCalls) {
					const status =
						tc.status === "complete" ? "done" : tc.status;
					lines.push(`- \`${tc.name}\` (${status})`);
				}
				lines.push("");
			}
			lines.push("---");
			lines.push("");
		}

		const markdown = lines.join("\n");
		const blob = new Blob([markdown], {
			type: "text/markdown;charset=utf-8",
		});
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = `fabric-conversation-${timestamp}.md`;
		document.body.appendChild(a);
		a.click();
		document.body.removeChild(a);
		URL.revokeObjectURL(url);

		toast.success("Conversation exported as Markdown");
	}, [messages]);

	const lastSentConversationSettings = useRef(
		new Map<string, Record<string, unknown>>(),
	);

	useEffect(() => {
		if (
			!conversationId ||
			(savedConversationIdRef.current !== conversationId &&
				activeConversation?.id !== conversationId)
		) {
			return;
		}
		const stored =
			lastSentConversationSettings.current.get(conversationId) ??
			(activeConversation?.id === conversationId
				? (activeConversation.metadata as Record<
						string,
						unknown
					> | null)
				: null);
		const storedTools = getSelectedConversationToolIds(stored);
		const selected = selectedConversationMcpIds;
		const sameTools =
			storedTools === null || selected === null
				? storedTools === selected
				: storedTools.length === selected.length &&
					selected.every((id) => new Set(storedTools).has(id));
		const storedPlanModel = getConversationPlanModel(stored);
		const samePlanModel =
			storedPlanModel?.canonicalName === keptPlanModel?.canonicalName &&
			storedPlanModel?.name === keptPlanModel?.name;
		// Compare with the last queued settings, including completed writes (Fizzy #3472).
		if (
			stored !== null &&
			sameTools &&
			samePlanModel &&
			(stored?.instanceId ?? null) === (activeInstanceId ?? null) &&
			(!currentDocumentChatId ||
				stored?.documentChatId === currentDocumentChatId)
		) {
			return;
		}
		const updateInput = {
			conversationId,
			organizationId: organizationId ?? undefined,
			engine: "direct" as const,
			settings: {
				...(currentDocumentChatId
					? { documentChatId: currentDocumentChatId }
					: {}),
				instanceId: activeInstanceId ?? null,
				selectedMcpConfigIds: selectedConversationMcpIds ?? null,
				// Null removes a stored plan model; with neither, there is
				// nothing to change.
				...(keptPlanModel || storedPlanModel
					? { planModel: keptPlanModel }
					: {}),
			},
		};
		lastSentConversationSettings.current.set(
			conversationId,
			updateInput.settings,
		);
		const persistSelection = async () => {
			try {
				await orpcClient.agents.conversations.updateSettings(
					updateInput,
				);
			} catch (error) {
				console.error(
					"[FabricDirectChat] Failed to persist conversation tool selection:",
					error,
				);
			}
		};

		const previous = pendingConversationMetadataWrites.get(conversationId);
		const pending = (previous ?? Promise.resolve()).then(
			persistSelection,
			persistSelection,
		);
		pendingConversationMetadataWrites.set(conversationId, pending);
		const release = () => {
			if (
				pendingConversationMetadataWrites.get(conversationId) ===
				pending
			) {
				pendingConversationMetadataWrites.delete(conversationId);
			}
		};
		void pending.then(release, release);
	}, [
		conversationId,
		organizationId,
		activeConversation,
		currentDocumentChatId,
		activeInstanceId,
		selectedConversationMcpIds,
		keptPlanModel,
	]);

	// File attachment handlers
	const handleFileSelect = useCallback(
		async (event: React.ChangeEvent<HTMLInputElement>) => {
			const files = event.target.files;
			if (!files || files.length === 0) {
				return;
			}

			const maxFileSize = DEFAULT_AI_CHAT_MAX_FILE_BYTES;

			for (const file of Array.from(files)) {
				// Validate file size
				if (file.size > maxFileSize) {
					toast.error(
						`File "${file.name}" exceeds the ${Math.round(maxFileSize / (1024 * 1024))}MB limit (${(file.size / (1024 * 1024)).toFixed(2)}MB)`,
					);
					continue;
				}

				// Validate file type against the shared vocabulary, not a
				// hand-rolled list. The `accept` attribute is derived from that
				// same vocabulary (LOOM_FILE_ACCEPT), so a local list here that
				// omitted a format — as it did for `.xlsx` and `.csv` — let the
				// picker offer a file this gate then refused. The extension is
				// the fallback: paste and drop routinely deliver files with an
				// empty `type`. Server-allowed set because Loom runs no canvas
				// step and accepts TIFF.
				if (
					!DEFAULT_AI_CHAT_MIME_ALLOWLIST.includes(file.type) &&
					!AI_CHAT_SERVER_ALLOWED_EXTENSIONS.test(file.name)
				) {
					toast.error(`File type not supported: ${file.name}`);
					continue;
				}

				// Images reach the model base64-encoded, which costs a third
				// more than the file on disk — so a file inside the raw cap
				// above can still be refused by the provider, surfacing much
				// later as a failed request with nothing actionable in it.
				// Shrink toward the byte budget, or say why it cannot be sent.
				let prepared = file;
				if (file.type.startsWith("image/")) {
					const shaped = await prepareImageForAi(file);
					if (!shaped.ok) {
						toast.error(shaped.error);
						continue;
					}
					prepared = shaped.file;
				}
				const fileId = `file-${Date.now()}-${Math.random().toString(36).slice(2)}`;
				const attachedFile: AttachedFile = {
					id: fileId,
					file: prepared,
					name: file.name,
					type: prepared.type,
					size: prepared.size,
					documentId: null,
					status: "pending",
				};

				setAttachedFiles((prev) => [...prev, attachedFile]);
			}

			// Reset file input
			if (fileInputRef.current) {
				fileInputRef.current.value = "";
			}
		},
		[],
	);

	const removeAttachment = useCallback((fileId: string) => {
		setAttachedFiles((prev) => prev.filter((f) => f.id !== fileId));
	}, []);

	/**
	 * Pasted/dropped image enqueuer — enqueue only, identical to the paperclip
	 * `handleFileSelect` path. The actual three-step upload
	 * (`ai.documents.createUploadUrl` → upload → `process`) runs at
	 * **send-time** inside `uploadAttachments`, so paste and paperclip share a
	 * single upload pipeline with one source of truth for status transitions,
	 * error toasts, and chat-id assignment.
	 *
	 * Stable across renders so `ChatInput` does not reattach `onPaste`
	 * (decisions §6.2 — Loom is on a hot path).
	 */
	const pastedImageUploader = useCallback(
		async (pasted: File, _signal: AbortSignal): Promise<void> => {
			// Same shaping as the paperclip: a raw screenshot can exceed the
			// provider's per-image cap and fail the whole turn (review F37).
			const file = await shapePastedImageForAi(pasted);
			if (!file) {
				return;
			}
			const fileId = `paste-${Date.now()}-${Math.random().toString(36).slice(2)}`;
			setAttachedFiles((prev) => [
				...prev,
				{
					id: fileId,
					file,
					name: pasted.name || "pasted-image",
					type: file.type || "application/octet-stream",
					size: file.size,
					documentId: null,
					status: "pending",
				},
			]);
		},
		[],
	);

	/**
	 * Mixed paste/drop — non-image files are routed to the existing file
	 * picker queue.
	 *
	 * The clipboard splitter sorts by `file.type.startsWith("image/")`, so a
	 * well-typed image never arrives here. A *badly*-typed one does: a `.png`
	 * whose `type` is empty (common for drags out of some apps and archives)
	 * fails the prefix test and lands in this queue. The list below therefore
	 * has to carry the image formats too — otherwise the same file is accepted
	 * through the paperclip and refused on paste, which is the divergence the
	 * previous comment here claimed did not exist.
	 */
	const onPasteNonImageFiles = useCallback((files: File[]): void => {
		const maxFileSize = DEFAULT_AI_CHAT_MAX_FILE_BYTES;

		for (const file of files) {
			if (file.size > maxFileSize) {
				toast.error(
					`File "${file.name}" exceeds the ${Math.round(maxFileSize / (1024 * 1024))}MB limit (${(file.size / (1024 * 1024)).toFixed(2)}MB)`,
				);
				continue;
			}
			// Same shared-vocabulary gate as the picker path above, so paste
			// and paperclip admit exactly the same formats. Server-allowed
			// extension set: Loom runs no canvas step and accepts TIFF.
			if (
				!DEFAULT_AI_CHAT_MIME_ALLOWLIST.includes(file.type) &&
				!AI_CHAT_SERVER_ALLOWED_EXTENSIONS.test(file.name)
			) {
				toast.error(`File type not supported: ${file.name}`);
				continue;
			}
			const fileId = `file-${Date.now()}-${Math.random().toString(36).slice(2)}`;
			setAttachedFiles((prev) => [
				...prev,
				{
					id: fileId,
					file,
					name: file.name,
					type: file.type,
					size: file.size,
					documentId: null,
					status: "pending",
				},
			]);
		}
	}, []);

	/**
	 * Upload attachments to S3 and trigger document processing
	 * Returns both document IDs and the chat ID where documents are stored
	 */
	const uploadAttachments = useCallback(async (): Promise<{
		documentIds: string[];
		inlineContexts: string[];
		chatId: string | undefined;
	}> => {
		const pendingFiles = attachedFiles.filter(
			(f) => f.status === "pending",
		);
		if (pendingFiles.length === 0) {
			return { documentIds: [], inlineContexts: [], chatId: undefined };
		}

		const documentIds: string[] = [];
		const inlineContexts: string[] = [];

		// Track the AiChat ID for documents (separate from AgentConversation)
		// This is critical for RAG context retrieval - documents are stored with this chatId
		// IMPORTANT: Start with existing chatId to add new documents to the same chat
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
			pendingFiles.map(async (attachedFile, index) => {
				try {
					// Update status to uploading
					setAttachedFiles((prev) =>
						prev.map((f) =>
							f.id === attachedFile.id
								? { ...f, status: "uploading" as const }
								: f,
						),
					);

					// Request signed upload URL - API auto-creates chat if needed
					const {
						documentId,
						signedUploadUrl,
						useServerUpload,
						chatId: returnedChatId,
					} = await createUploadUrl({
						chatId: aiChatId, // Reuse the same chat for all documents
						organizationId: organizationId || undefined,
						filename: attachedFile.name,
						mimeType:
							attachedFile.type || "application/octet-stream",
						size: attachedFile.size,
					});

					// Store the chat ID for subsequent uploads and RAG retrieval
					if (!aiChatId && returnedChatId) {
						aiChatId = returnedChatId;
						console.log(
							"[FabricDirectChat] Got chatId for documents:",
							aiChatId,
						);
						// Store locally for persistence in conversation metadata
						setCurrentDocumentChatId(returnedChatId);
						// Notify parent component so it can display documents in sidebar
						onDocumentChatCreated?.(returnedChatId);
					}

					// Upload file - use presigned URL if available, otherwise server-side upload
					if (signedUploadUrl) {
						// Direct upload to S3 using presigned URL.
						//
						// `fetch` rejects only on a network-level failure: a 403 from
						// an expired signature or a 500 from storage resolves
						// normally. Without this check the catch below never fires,
						// the chip advances to `ready`, and `toast.success` tells the
						// user the file arrived when nothing was stored. The Feature
						// Assistant and Nexus have both checked this all along — Loom
						// was the one surface that did not.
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
						// Server-side upload for providers like Vercel Blob
						// Convert file to base64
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

					// Update status to processing and store chatId for RAG retrieval
					setAttachedFiles((prev) =>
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

					// Trigger document processing.
					//
					// The return value was previously discarded. It carries both
					// halves of what this surface was missing: the extracted text
					// (which becomes the inline envelope) and the outcome (which is
					// the only way the user learns a file was truncated, carried no
					// readable text, or could not be read at all).
					const processed = await orpcClient.ai.documents.process({
						documentId,
					});
					// No budget applied here: `process` already bounds what it
					// returns, and re-cutting client-side would report a second
					// truncation the user was never subject to.
					const contextEntry = buildAiChatAttachmentEntry(
						attachedFile.name,
						processed?.extractedContent ?? "",
					);

					// Update status to ready, carrying what was read
					setAttachedFiles((prev) =>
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
					console.error("File upload error:", error);
					setAttachedFiles((prev) =>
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
					toast.error(`Failed to upload ${attachedFile.name}`);
				}
			}),
		);

		return {
			documentIds: documentIds.filter(Boolean),
			inlineContexts: inlineContexts.filter(Boolean),
			chatId: aiChatId,
		};
	}, [
		attachedFiles,
		organizationId,
		onDocumentChatCreated,
		currentDocumentChatId,
	]);

	// `prompt` is set by an in-thread action such as Continue; the composer's
	// Send passes its click event, which is not a string.
	const sendMessage = async (prompt?: unknown) => {
		const text = typeof prompt === "string" ? prompt : input;
		if (!text.trim() || isLoading || preparingSendRef.current) {
			return;
		}
		preparingSendRef.current = true;
		setPendingSend(text.trim());
		let handedOff = false;
		const endPreparation = () => {
			handedOff = true;
			preparingSendRef.current = false;
			setPendingSend(null);
		};
		try {
			await performSendMessage(prompt, endPreparation);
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
	};

	const autoSentRef = useRef(false);
	useEffect(() => {
		if (!autoSendPrompt || autoSentRef.current) {
			return;
		}
		autoSentRef.current = true;
		onAutoSendConsumed?.();
		void sendMessage(autoSendPrompt);
	}, [autoSendPrompt]);

	const performSendMessage = async (
		prompt: unknown,
		endPreparation: () => void,
	) => {
		const text = typeof prompt === "string" ? prompt : input;
		if (!text.trim() || isLoading) {
			return;
		}

		let messageContent = text.trim();
		// Continue must not wipe a draft the user is still writing.
		if (typeof prompt !== "string") {
			setInput("");
		}

		// Resolve file:line references if repository is connected
		if (hasCodeReferences(messageContent) && !repositoryUrl) {
			toast.info(
				"Connect a repository to resolve file:line references in launcher chat.",
			);
		}
		const { resolvedText, refs, unresolvedRefs } =
			await resolveCodeReferences(messageContent);
		if (refs.length > 0) {
			messageContent = resolvedText;
			setResolvedCodeReferences(refs);
			toast.success(
				unresolvedRefs.length > 0
					? `Resolved ${refs.length} code reference${refs.length > 1 ? "s" : ""}. ${unresolvedRefs.length} could not be loaded.`
					: `Resolved ${refs.length} code reference${refs.length > 1 ? "s" : ""}`,
			);
		} else if (unresolvedRefs.length > 0) {
			setResolvedCodeReferences([]);
			setResolvedCodeReferencePreviews([]);
			toast.info(
				`Found ${unresolvedRefs.length} code reference${unresolvedRefs.length > 1 ? "s" : ""}, but Fabric Agent could not load them from the connected repository.`,
			);
		} else if (!hasCodeReferences(messageContent)) {
			setResolvedCodeReferences([]);
			setResolvedCodeReferencePreviews([]);
		}

		// Capture filenames BEFORE we clear `attachedFiles` so the bubble
		// caption can render the names on the user message that's about to
		// be added by `streamSendMessage`. Filenames-only — never IDs,
		// never extracted content — to keep the wire payload predictable
		// and avoid leaking content paths into UI state.
		const attachmentNames = attachedFiles
			.map((f) => f.name)
			.filter((name): name is string => Boolean(name));

		// Upload any pending attachments first and get the chatId for RAG
		let attachedDocumentIds: string[] = [];
		let inlineAttachmentContexts: string[] = [];
		let documentsChatId: string | undefined;

		if (attachedFiles.some((f) => f.status === "pending")) {
			const uploadResult = await uploadAttachments();
			attachedDocumentIds = uploadResult.documentIds;
			inlineAttachmentContexts = uploadResult.inlineContexts;
			documentsChatId = uploadResult.chatId;
			console.log("[FabricDirectChat] Upload result:", {
				documentIds: attachedDocumentIds,
				chatId: documentsChatId,
			});
		} else {
			// Get document IDs and chatId from already uploaded files
			const readyFiles = attachedFiles.filter(
				(f) => f.status === "ready" && f.documentId,
			);
			attachedDocumentIds = readyFiles.map((f) => f.documentId as string);
			// The envelope was built when the file finished processing, so a
			// re-send of an already-uploaded attachment delivers the same text
			// rather than silently degrading to retrieval-only.
			inlineAttachmentContexts = readyFiles
				.map((f) => f.contextEntry)
				.filter((entry): entry is string => Boolean(entry));
			// Get chatId from the first file that has it (all files in same upload share the same chatId)
			documentsChatId = readyFiles.find((f) => f.chatId)?.chatId;
		}

		// IMPORTANT: For follow-up messages, use currentDocumentChatId even if no new files attached
		// This ensures RAG can find all documents uploaded in this conversation session
		if (!documentsChatId && currentDocumentChatId) {
			documentsChatId = currentDocumentChatId;
			console.log(
				"[FabricDirectChat] Using existing documentChatId for RAG:",
				documentsChatId,
			);
		}

		// Clear attachments after getting IDs
		setAttachedFiles([]);

		// Build history from current messages
		const history = messages.map((m) => ({
			role: m.role,
			content: m.content,
		}));

		// Determine if this is the first message or a follow-up
		const isFirstMessage = messages.length === 0;

		// CRITICAL FIX: If we have messages from loaded history but streamMessages is empty,
		// we need to pass the existing messages to the hook so it can include them.
		// This avoids React batching issues where seedMessages + setMessages in the same
		// render cycle causes stale state.
		const existingMessagesToInclude =
			!isFirstMessage &&
			streamMessages.length === 0 &&
			messages.length > 0
				? messages
				: undefined;

		if (existingMessagesToInclude) {
			console.log(
				"[FabricDirectChat] Including existing messages in stream:",
				existingMessagesToInclude.length,
			);
		}

		// Use streaming hook to send message with document IDs and chatId for RAG
		// The chatId is critical - it tells the RAG system where to find the document chunks
		// The transport installs its turn UI synchronously in this batch.
		endPreparation();
		await streamSendMessage(messageContent, history, {
			forceNewChat: isFirstMessage,
			attachedDocumentIds:
				attachedDocumentIds.length > 0
					? attachedDocumentIds
					: undefined,
			messageChatId: documentsChatId, // The chatId where documents are stored
			existingMessages: existingMessagesToInclude, // Avoids React batching issues
			attachmentNames:
				attachmentNames.length > 0 ? attachmentNames : undefined,
			inlineAttachmentContexts:
				inlineAttachmentContexts.length > 0
					? inlineAttachmentContexts
					: undefined,
		});
	};

	// Starters for the welcome screen. The Advisor gets the five Cosmos-style
	// rows (icon in its own colour, label, one-line description); an agent
	// instance keeps the three generic chips, since its purpose is its own.
	const quickSuggestions: QuickSuggestion[] = instanceId
		? [
				{
					label: "Plan",
					icon: <NotebookPen className="h-4 w-4" />,
					value: "Help me plan a new feature",
				},
				{
					label: "Code",
					icon: <SquareTerminal className="h-4 w-4" />,
					value: "Write code to implement this",
				},
				{
					label: "Document",
					icon: <ScrollText className="h-4 w-4" />,
					value: "Generate documentation",
				},
			]
		: ADVISOR_STARTERS;

	// The landing is the empty, full-size chat: heading, composer, starters.
	const isWelcome =
		pendingSend === null && messages.length === 0 && !compactMode;
	const [composerFocused, setComposerFocused] = useState(false);
	const typedPlaceholder = useTypewriterPlaceholder(
		ADVISOR_PLACEHOLDERS,
		isWelcome && !composerFocused && input.length === 0,
	);

	const handleSuggestionClick = (value: string) => {
		setInput(value);
		inputRef.current?.focus();
	};

	const handleActionPrompt = (value: string) => {
		setInput(value);
		inputRef.current?.focus();
	};

	const extractTaskDrafts = (content: string): ProposedTaskDraft[] => {
		const seen = new Set<string>();
		return content
			.split("\n")
			.map((line) =>
				line
					.trim()
					.replace(/^[-*]\s+/, "")
					.replace(/^\d+[.)]\s+/, "")
					.replace(/^\[[ xX]]\s+/, "")
					.replace(/^#+\s+/, ""),
			)
			.filter((line) => line.length >= 8 && line.length <= 180)
			.filter((line) => {
				const lower = line.toLowerCase();
				return ![
					"summary",
					"risks",
					"sources",
					"next steps",
					"implementation plan",
				].some(
					(heading) =>
						lower === heading || lower.startsWith(`${heading}:`),
				);
			})
			.map((line) => {
				const [title, ...rest] = line.split(/\s+[—–-]\s+|:\s+/);
				return {
					id: `task-${Math.random().toString(36).slice(2)}`,
					title: title.trim().slice(0, 120),
					description: rest.join(": ").trim() || undefined,
				};
			})
			.filter((task) => {
				const key = task.title.toLowerCase();
				if (seen.has(key)) {
					return false;
				}
				seen.add(key);
				return true;
			})
			.slice(0, 8);
	};

	const handlePreviewTasks = (message: DirectStreamMessage) => {
		const tasks = extractTaskDrafts(message.content);
		if (tasks.length === 0) {
			toast.info("No clear task list found", {
				description:
					"Ask Fabric to create an implementation checklist first, then preview tasks again.",
			});
			return;
		}
		setPendingTaskDraft({ messageId: message.id, tasks });
	};

	const handleCreateApprovedTasks = async () => {
		if (!pendingTaskDraft || !attachedProjectId || !attachedStoryId) {
			return;
		}

		setIsCreatingTasks(true);
		try {
			for (const task of pendingTaskDraft.tasks) {
				await orpcClient.projects.stories.tasks.create({
					projectId: attachedProjectId,
					storyId: attachedStoryId,
					organizationId: organizationId ?? null,
					title: task.title,
					description: task.description,
				});
			}
			toast.success("Tasks created", {
				description: `${pendingTaskDraft.tasks.length} task${pendingTaskDraft.tasks.length === 1 ? "" : "s"} added to the feature.`,
			});
			setPendingTaskDraft(null);
		} catch (error) {
			toast.error("Failed to create tasks", {
				description:
					error instanceof Error ? error.message : "Unknown error",
			});
		} finally {
			setIsCreatingTasks(false);
		}
	};

	const buildProjectUpdateTitle = () => {
		const date = new Date().toLocaleDateString(undefined, {
			month: "short",
			day: "numeric",
			year: "numeric",
		});
		return `Project update draft — ${date}`;
	};

	const slugifySkillName = (value: string) =>
		value
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-|-$/g, "")
			.slice(0, 48) || `skill-${Date.now()}`;

	const buildSkillNameFromMessage = (message: DirectStreamMessage) => {
		const firstHeading = message.content
			.split("\n")
			.map((line) => line.trim().replace(/^#+\s+/, ""))
			.find((line) => line.length >= 8 && line.length <= 80);
		return firstHeading ?? "Reusable Fabric workflow";
	};

	const handlePreviewProjectUpdate = (message: DirectStreamMessage) => {
		setPendingProjectUpdateDraft({
			messageId: message.id,
			title: buildProjectUpdateTitle(),
			content: message.content.trim(),
		});
	};

	const handleSaveProjectUpdateDraft = async () => {
		if (!pendingProjectUpdateDraft || !attachedProjectId) {
			return;
		}

		setIsSavingProjectUpdateDraft(true);
		try {
			await orpcClient.artifacts.create({
				organizationId: organizationId ?? null,
				conversationId: conversationId ?? undefined,
				instanceId,
				projectId: attachedProjectId,
				type: "SUMMARY",
				title: pendingProjectUpdateDraft.title,
				description:
					"Draft project update created from a Fabric Agent response.",
				content: pendingProjectUpdateDraft.content,
				mimeType: "text/markdown",
				metadata: {
					kind: "project_update_draft",
					source: "fabric_agent_action_card",
					messageId: pendingProjectUpdateDraft.messageId,
				},
			});
			toast.success("Project update draft saved", {
				description:
					"Saved as a project artifact. You can review and edit it before sharing.",
			});
			setPendingProjectUpdateDraft(null);
		} catch (error) {
			toast.error("Failed to save draft", {
				description:
					error instanceof Error ? error.message : "Unknown error",
			});
		} finally {
			setIsSavingProjectUpdateDraft(false);
		}
	};

	const handlePreviewImplementationSession = (
		message: DirectStreamMessage,
	) => {
		setPendingImplementationSession({
			messageId: message.id,
			summary: message.content.trim().slice(0, 1200),
		});
	};

	const handlePreviewSkillDraft = (message: DirectStreamMessage) => {
		const name = buildSkillNameFromMessage(message);
		const tags = ["fabric-agent"];
		if (attachedProjectId) {
			tags.push("project-workflow");
		}
		setPendingSkillDraft({
			messageId: message.id,
			name,
			slug: slugifySkillName(name),
			description: `Reusable workflow saved from Fabric Agent: ${message.content
				.replace(/\s+/g, " ")
				.trim()
				.slice(0, 160)}`,
			content: [
				"# Saved Fabric Agent Skill",
				"",
				"Use this workflow when the user asks for a similar outcome. Keep outputs advisory, cite sources where available, and ask for approval before making changes.",
				"",
				"## Workflow captured from conversation",
				message.content.trim(),
			].join("\n"),
			tags,
			scope: organizationId ? "ORGANIZATION" : "USER",
		});
	};

	const handleSaveApprovedSkill = async () => {
		if (!pendingSkillDraft) {
			return;
		}

		setIsSavingSkillDraft(true);
		try {
			const { skill } = await orpcClient.skills.create({
				organizationId: organizationId ?? null,
				name: pendingSkillDraft.name,
				slug: pendingSkillDraft.slug,
				description: pendingSkillDraft.description,
				content: pendingSkillDraft.content,
				tags: pendingSkillDraft.tags,
				scope: pendingSkillDraft.scope,
				isPublished: true,
			});
			toast.success("Skill saved", {
				description: `"${pendingSkillDraft.name}" is now available from the skills menu.`,
			});
			setSavedSkillAutomationPrompt({
				skillId: skill.id,
				skillName: skill.name,
				existingTags: skill.tags ?? pendingSkillDraft.tags,
				columnTag: "triage",
			});
			setPendingSkillDraft(null);
		} catch (error) {
			toast.error("Failed to save Skill", {
				description:
					error instanceof Error ? error.message : "Unknown error",
			});
		} finally {
			setIsSavingSkillDraft(false);
		}
	};

	const handleSaveAutomationTag = async () => {
		if (!savedSkillAutomationPrompt) {
			return;
		}

		const columnTag = savedSkillAutomationPrompt.columnTag
			.trim()
			.toLowerCase();
		if (!columnTag) {
			toast.error("Enter a column tag first");
			return;
		}

		setIsSavingAutomationTag(true);
		try {
			const tags = Array.from(
				new Set([
					...savedSkillAutomationPrompt.existingTags,
					columnTag,
				]),
			);
			await orpcClient.skills.update({
				id: savedSkillAutomationPrompt.skillId,
				organizationId: organizationId ?? null,
				tags,
			});
			toast.success("Automation trigger saved", {
				description: `Skill will run when a feature enters a column tagged "${columnTag}".`,
			});
			setSavedSkillAutomationPrompt(null);
		} catch (error) {
			toast.error("Failed to save automation trigger", {
				description:
					error instanceof Error ? error.message : "Unknown error",
			});
		} finally {
			setIsSavingAutomationTag(false);
		}
	};

	const handleStartImplementationSession = async () => {
		if (
			!pendingImplementationSession ||
			!attachedProjectId ||
			!attachedStoryId
		) {
			return;
		}

		setIsStartingImplementationSession(true);
		try {
			const result = await orpcClient.codingRuns.start({
				projectId: attachedProjectId,
				storyId: attachedStoryId,
				taskId: attachedTaskId ?? undefined,
				organizationId: organizationId ?? null,
				executionChannel: "BACKGROUND_AGENTS",
				provider: "BACKGROUND_AGENTS",
			});
			toast.success("Implementation session started", {
				description: `Coding run ${result.codingRunId} is queued.`,
			});
			setPendingImplementationSession(null);
		} catch (error) {
			toast.error("Failed to start implementation session", {
				description:
					error instanceof Error ? error.message : "Unknown error",
			});
		} finally {
			setIsStartingImplementationSession(false);
		}
	};

	const buildAssistantActionCards = (message: DirectStreamMessage) => {
		if (!shouldShowAssistantActionCards(message, attachedProjectId)) {
			return [];
		}

		return [
			...(attachedStoryId
				? [
						{
							label: "Preview tasks",
							description:
								"Review extracted tasks, then approve creation.",
							icon: <ListChecksIcon className="size-3.5" />,
							onClick: () => rowActions.previewTasks(message),
						},
					]
				: []),
			{
				label: "Preview update draft",
				description:
					"Review this answer as a project update draft before saving.",
				icon: <FilePenLineIcon className="size-3.5" />,
				onClick: () => rowActions.previewProjectUpdate(message),
			},
			{
				label: "Draft project update",
				description: "Ask Fabric to rewrite this as an update first.",
				icon: <ScrollText className="size-3.5" />,
				onClick: () =>
					rowActions.actionPrompt(
						"Using your previous response and the active project context, draft a concise project update. Keep it editable, cite source records, and do not publish it.",
					),
			},
			{
				label: "Create checklist",
				description:
					"Convert the recommendation into reviewable tasks/checks.",
				icon: <CheckCircle2 className="size-3.5" />,
				onClick: () =>
					rowActions.actionPrompt(
						"Using your previous response and the active project context, turn this into a concise implementation checklist with validation steps. Do not create or update tasks unless I explicitly approve it. Put each proposed task on its own bullet line.",
					),
			},
			...(attachedStoryId
				? [
						{
							label: "Preview implementation handoff",
							description:
								"Review before starting a background implementation session.",
							icon: <SquareTerminal className="size-3.5" />,
							onClick: () =>
								rowActions.previewImplementationSession(
									message,
								),
						},
					]
				: []),
			{
				label: "Save workflow as Skill",
				description: "Preview reusable Skill metadata before saving.",
				icon: <BookmarkIcon className="size-3.5" />,
				onClick: () => rowActions.previewSkillDraft(message),
			},
			{
				label: "Plan implementation",
				description:
					"Prepare a safe implementation plan before any handoff.",
				icon: <GitBranch className="size-3.5" />,
				onClick: () =>
					rowActions.actionPrompt(
						"Using your previous response and the active project context, propose an implementation plan. Recommend whether planning, local agents, workspace agents, or background agents fit best, and ask for approval before starting anything.",
					),
			},
		];
	};

	// Message rows render only when their own message or the shared state
	// below changes, so a streamed token re-renders the streaming row alone
	// (Fizzy #2430). Every handler a row calls goes through `rowActions`,
	// whose identities are stable, so a skipped row never holds a stale one.
	const rowActions = useStableHandlers({
		confirmExecution: approveConfirmation,
		declineExecution: declineConfirmation,
		confirmWorkflowExecution: handleConfirmExecution,
		declineWorkflowExecution: handleDeclineExecution,
		createApprovedTasks: handleCreateApprovedTasks,
		saveProjectUpdateDraft: handleSaveProjectUpdateDraft,
		startImplementationSession: handleStartImplementationSession,
		saveApprovedSkill: handleSaveApprovedSkill,
		saveAutomationTag: handleSaveAutomationTag,
		previewSkillDraft: handlePreviewSkillDraft,
		previewTasks: handlePreviewTasks,
		previewProjectUpdate: handlePreviewProjectUpdate,
		previewImplementationSession: handlePreviewImplementationSession,
		actionPrompt: handleActionPrompt,
		openFrame,
		sendMessage,
	});
	const lastMessageId = messages.at(-1)?.id;
	const messageRowDeps = [
		isLoading,
		pendingConfirmation,
		workflowConfirmation,
		pendingTaskDraft,
		pendingProjectUpdateDraft,
		pendingImplementationSession,
		pendingSkillDraft,
		savedSkillAutomationPrompt,
		isCreatingTasks,
		isSavingProjectUpdateDraft,
		isStartingImplementationSession,
		isSavingSkillDraft,
		isSavingAutomationTag,
		workflowConfirmationDisabled,
		activeFrame?.frameId,
		showTrajectorySteps,
		userAvatarSrc,
		userDisplayName,
		isOrganizationAdmin,
		activeOrgSlug,
		organizationId,
		attachedProjectId,
		attachedStoryId,
		attachedTaskId,
		composedChatScope,
		insertChatScope,
		excalidrawResolverOptions,
		excalidrawResolverTarget,
	];

	// The composer. Docked under the conversation once there are messages;
	// on the landing it sits under the heading inside ChatWelcome, so it is
	// built once here and placed by `isWelcome`.
	const composerContext = {
		workspaceIds: attachedWorkspaceIds,
		projectId: attachedProjectId,
		mcpConfigIds:
			selectedConversationMcpIds ?? enabledMcpConfigIds ?? undefined,
	};
	const showComposerActions =
		showToolPicker ||
		hasActiveContext(composerContext) ||
		Boolean(attachedCodeContext?.filePath) ||
		resolvedCodeReferences.length > 0;
	const composer = (
		<div className={cn(isWelcome ? "p-0" : "bg-background px-4 pt-2 pb-3")}>
			<div
				className={cn(
					"space-y-2",
					isWelcome ? "w-full" : "mx-auto max-w-3xl",
				)}
			>
				{/*
				 * Attached Files Preview — the shared chip row, not a
				 * local copy of it.
				 *
				 * The block that stood here rendered filename, status,
				 * and removal and nothing else, so everything the
				 * server reports about what it actually read — a
				 * truncated file, a workbook with no readable text, the
				 * sheet list with hidden tabs marked — had no way to
				 * reach the user on this surface. The shared component
				 * already renders all of it from the record's
				 * `extraction` field.
				 */}
				<CopilotSidebarAttachments
					files={attachedFiles}
					onRemove={removeAttachment}
				/>

				{/* Tool Suggestions */}
				{toolSuggestions.length > 0 && !isLoading && (
					<div className="flex flex-wrap gap-2 items-center">
						<span className="text-xs text-muted-foreground flex items-center gap-1">
							<Wrench className="h-3 w-3" />
							Suggested tools:
						</span>
						<TooltipProvider>
							{toolSuggestions.map((suggestion, idx) => (
								<Tooltip key={`${suggestion.toolName}-${idx}`}>
									<TooltipTrigger asChild>
										<Badge
											variant="secondary"
											className="text-xs cursor-help rounded-full"
										>
											{suggestion.toolName}
										</Badge>
									</TooltipTrigger>
									<TooltipContent
										side="top"
										className="max-w-xs"
									>
										<div className="space-y-1">
											<p className="font-medium">
												{suggestion.configName}
											</p>
											{suggestion.description && (
												<p className="text-xs text-muted-foreground">
													{suggestion.description}
												</p>
											)}
											<p className="text-xs italic">
												{suggestion.reason}
											</p>
										</div>
									</TooltipContent>
								</Tooltip>
							))}
						</TooltipProvider>
						{suggestionsLoading && (
							<Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
						)}
					</div>
				)}

				{/*
				 * Off-screen (`sr-only`), not display:none.
				 * Chromium 124+ blocks the OS file picker on
				 * programmatic clicks targeting `display:none`
				 * file inputs.
				 */}
				<input
					ref={fileInputRef}
					type="file"
					multiple
					accept={LOOM_FILE_ACCEPT}
					onChange={handleFileSelect}
					className="sr-only"
					aria-hidden="true"
					tabIndex={-1}
				/>

				{/* Skill slash-command suggestions */}
				{skillSlash.isOpen && (
					<SkillAutocomplete
						results={skillSlash.results}
						isLoading={skillSlash.isLoading}
						selectedIndex={skillSlash.selectedIndex}
						onSelect={handleSelectSkill}
						onHover={(index) => skillSlash.setSelectedIndex(index)}
						query={skillSlash.query}
					/>
				)}

				{/* Main Input - Using shared ChatInput component */}
				{/* biome-ignore lint/a11y/noStaticElementInteractions: event delegation for slash-command keyboard nav */}
				<div onKeyDown={handleInputAreaKeyDown}>
					<ChatInput
						ref={inputRef}
						value={input}
						onChange={handleInputChange}
						onSend={sendMessage}
						onStop={isLoading ? handleStopFromButton : undefined}
						isLoading={isLoading || pendingSend !== null}
						projectId={attachedProjectId ?? undefined}
						enableFileMentions={!!attachedProjectId}
						enableStoryMentions={!!attachedProjectId}
						enableUserMentions={!!organizationId}
						organizationId={organizationId}
						enableTemplateMentions={true}
						variant={isWelcome ? "hero" : "default"}
						onFocusChange={setComposerFocused}
						placeholder={
							attachedFiles.length > 0
								? "Ask about your documents..."
								: isWelcome
									? composerFocused
										? "Ask Advisor..."
										: typedPlaceholder
									: repositoryUrl
										? "Ask Fabric anything... Type / for skills or mention file.ts:42"
										: "Ask Fabric anything... Type / for skills"
						}
						onAttachClick={() => fileInputRef.current?.click()}
						attachTooltip="Attach documents or images"
						enableImagePaste={true}
						imageUploader={pastedImageUploader}
						onPasteNonImageFiles={onPasteNonImageFiles}
						topSlot={
							(skillSuggestions.length > 0 ||
								skillSuggestionsLoading) && (
								<SkillSuggestionChips
									suggestions={skillSuggestions}
									organizationId={organizationId}
									onSuggestionClick={(skillContent) => {
										setInput(skillContent);
										inputRef.current?.focus();
									}}
								/>
							)
						}
						headerSlot={
							<div className="flex w-full min-w-0 flex-col gap-2">
								<ChatComposerHeader
									showSelection={
										showAgentPicker ||
										Boolean(activeInstanceId)
									}
									showActions={showComposerActions}
									selection={
										hasMounted && (
											<>
												{showAgentPicker ? (
													<AgentModelPicker
														selectedAgents={
															selectedAgent
																? [
																		selectedAgent,
																	]
																: []
														}
														onToggleAgent={
															handleToggleAgent
														}
														organizationId={
															organizationId
														}
														catalog={
															agentPickerCatalog
														}
													/>
												) : null}
												{/* The picker's own trigger is a
										    static label, so without this
										    the only way to see what is
										    picked is to reopen the
										    popover. */}
												{activeInstanceId ||
												(showAgentPicker &&
													selectedAgent) ? (
													<Badge
														variant="secondary"
														className="gap-1 rounded-full"
													>
														<RobotIcon className="h-3 w-3" />
														<AgentVersionIdentity
															name={
																selectedInstanceId ||
																!activeInstanceId
																	? selectedAgent?.name
																	: undefined
															}
															instanceId={
																activeInstanceId
															}
															organizationId={
																organizationId
															}
														/>
														{inactiveProviderNote && (
															<span
																title={
																	inactiveProviderNote
																}
																className="text-highlight-ink"
															>
																not applied
															</span>
														)}
														{selectedAgent && (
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
														)}
													</Badge>
												) : null}
											</>
										)
									}
								>
									{hasMounted && (
										<>
											<ActiveContextIndicator
												className="flex-nowrap"
												{...composerContext}
												onProjectRemove={
													onProjectRemove ||
													selectedInstanceId
														? removeProject
														: undefined
												}
												projectRemoveDisabled={
													isRemovingProject
												}
												organizationId={organizationId}
											/>
											{attachedCodeContext?.filePath ? (
												<Badge
													variant="secondary"
													className="gap-1 rounded-full"
												>
													<FileIcon className="h-3 w-3" />
													{
														attachedCodeContext.filePath
													}
													{formatLineRangeLabel(
														attachedCodeContext.lineStart,
														attachedCodeContext.lineEnd,
													)}
												</Badge>
											) : null}
											{resolvedCodeReferences.map(
												(ref) => (
													<Badge
														key={ref.fullMatch}
														variant="outline"
														className="rounded-full"
													>
														{formatCodeReference(
															ref,
														)}
													</Badge>
												),
											)}
											{showToolPicker ? (
												<Button
													type="button"
													variant="ghost"
													size="sm"
													className="h-6 gap-1.5 rounded-full border border-border/80 bg-muted/40 px-2.5 text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
													onClick={() =>
														setConversationToolPickerOpen(
															true,
														)
													}
												>
													<Wrench className="h-3 w-3" />
													Chat tools
												</Button>
											) : null}
										</>
									)}
								</ChatComposerHeader>
								{attachedCodeContext?.filePath ||
								resolvedCodeReferencePreviews.length > 0 ? (
									<div className="space-y-2 rounded-lg border border-border/70 bg-muted/25 p-3">
										<div className="flex items-center justify-between gap-3">
											<div>
												<p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
													Code context preview
												</p>
												<p className="text-xs text-muted-foreground">
													Fabric Agent will use this
													code context in the next
													reply.
												</p>
											</div>
											<Badge
												variant="secondary"
												className="rounded-full"
											>
												{resolvedCodeReferencePreviews.length >
												0
													? `${resolvedCodeReferencePreviews.length} resolved ref${resolvedCodeReferencePreviews.length > 1 ? "s" : ""}`
													: "Attached code"}
											</Badge>
										</div>
										{attachedCodeContext?.filePath ? (
											<Collapsible defaultOpen>
												<CollapsibleTrigger asChild>
													<Button
														variant="ghost"
														size="sm"
														className="flex h-auto w-full items-start justify-between px-0 py-1 text-left hover:bg-transparent"
													>
														<div className="space-y-1">
															<div className="flex items-center gap-2 text-sm font-medium">
																<FileCode2 className="size-4 text-primary" />
																<span>
																	Attached
																	code
																</span>
															</div>
															<p className="text-xs text-muted-foreground">
																{
																	attachedCodeContext.filePath
																}
																{formatLineRangeLabel(
																	attachedCodeContext.lineStart,
																	attachedCodeContext.lineEnd,
																)}
															</p>
														</div>
														<ChevronDown className="size-4 text-muted-foreground" />
													</Button>
												</CollapsibleTrigger>
												<CollapsibleContent className="space-y-2 pt-1">
													<div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
														{attachedCodeContext.branch ? (
															<Badge
																variant="outline"
																className="gap-1 rounded-full"
															>
																<GitBranch className="size-3" />
																{
																	attachedCodeContext.branch
																}
															</Badge>
														) : null}
														{attachedCodeContext.repoName ? (
															<Badge
																variant="outline"
																className="rounded-full"
															>
																{
																	attachedCodeContext.repoName
																}
															</Badge>
														) : null}
													</div>
													{attachedCodeContext.snippet ? (
														<pre className="overflow-x-auto rounded-lg border border-border/70 bg-background px-3 py-2 text-xs text-foreground">
															<code>
																{
																	attachedCodeContext.snippet
																}
															</code>
														</pre>
													) : (
														<p className="text-xs text-muted-foreground">
															This attached file
															range will be
															included with your
															next message.
														</p>
													)}
												</CollapsibleContent>
											</Collapsible>
										) : null}
										{resolvedCodeReferencePreviews.map(
											(preview) => (
												<Collapsible
													key={preview.ref.fullMatch}
												>
													<CollapsibleTrigger asChild>
														<Button
															variant="ghost"
															size="sm"
															className="flex h-auto w-full items-start justify-between px-0 py-1 text-left hover:bg-transparent"
														>
															<div className="space-y-1">
																<div className="flex items-center gap-2 text-sm font-medium">
																	<FileCode2 className="size-4 text-primary" />
																	<span>
																		{formatCodeReference(
																			preview.ref,
																		)}
																	</span>
																</div>
																<p className="text-xs text-muted-foreground">
																	Resolved
																	from the
																	connected
																	repository
																	{preview.branch
																		? ` on ${preview.branch}`
																		: ""}
																	{preview
																		.relatedFiles
																		.length >
																	0
																		? ` with ${preview.relatedFiles.length} related file${preview.relatedFiles.length > 1 ? "s" : ""}`
																		: ""}
																	.
																</p>
															</div>
															<ChevronDown className="size-4 text-muted-foreground" />
														</Button>
													</CollapsibleTrigger>
													<CollapsibleContent className="space-y-2 pt-1">
														<div className="flex flex-wrap gap-2">
															{preview.branch ? (
																<Badge
																	variant="outline"
																	className="gap-1 rounded-full"
																>
																	<GitBranch className="size-3" />
																	{
																		preview.branch
																	}
																</Badge>
															) : null}
															<Badge
																variant="secondary"
																className="rounded-full"
															>
																{preview
																	.relatedFiles
																	.length > 0
																	? `${preview.relatedFiles.length} related file${preview.relatedFiles.length > 1 ? "s" : ""}`
																	: "Primary file only"}
															</Badge>
														</div>
														{preview.relatedFiles
															.length > 0 ? (
															<div className="space-y-1">
																<p className="text-xs font-medium text-muted-foreground">
																	Included
																	related
																	files
																</p>
																<div className="flex flex-wrap gap-2">
																	{preview.relatedFiles.map(
																		(
																			filePath,
																		) => (
																			<Badge
																				key={
																					filePath
																				}
																				variant="outline"
																				className="gap-1 rounded-full"
																			>
																				<FileIcon className="size-3" />
																				{
																					filePath
																				}
																			</Badge>
																		),
																	)}
																</div>
															</div>
														) : (
															<p className="text-xs text-muted-foreground">
																No
																high-confidence
																related local
																files were added
																for this
																reference.
															</p>
														)}
													</CollapsibleContent>
												</Collapsible>
											),
										)}
									</div>
								) : null}
							</div>
						}
					/>
				</div>
				{!isWelcome && !compactMode && (
					<p className="mt-1.5 text-center text-xs text-muted-foreground">
						Always review the accuracy of responses.
					</p>
				)}
			</div>
		</div>
	);

	if (externalConversationId && !hasMounted) {
		return <ChatRestoreLoading />;
	}
	return (
		<div className="flex h-full overflow-hidden">
			<div className="flex min-w-0 flex-1 flex-col">
				<LiveAnnouncerRegion
					data-testid="send-preparation-status"
					announcement={
						pendingSend !== null ? "Preparing message…" : ""
					}
				/>

				{/* Messages Area */}
				{messages.length === 0 && pendingSend === null ? (
					compactMode ? (
						/* The launcher's empty state: Databricks Genie style
						   centered hero + structured starter rows, sized for a drawer. */
						<div className="flex h-full flex-col overflow-y-auto px-4 py-6 sm:px-6">
							<div className="mx-auto my-auto flex w-full max-w-2xl flex-col gap-6">
								<div className="flex flex-col items-center gap-2 text-center">
									<GenieSparklesIcon
										className="size-9"
										aria-hidden="true"
									/>
									<h2 className="mt-1 text-[20px] font-semibold leading-7 tracking-[-0.015em] text-foreground">
										{instanceId
											? "What should this agent do?"
											: "What can I help you with?"}
									</h2>
									<p className="text-[13px] text-muted-foreground">
										{instanceId
											? "This chat uses the agent's own instructions and attached tools"
											: "Ask questions, analyze workspace data, or run multi-step tasks"}
									</p>
								</div>
								<div className="flex flex-col gap-2">
									<div className="px-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
										Suggested prompts
									</div>
									<ul className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border bg-card shadow-2xs">
										{quickSuggestions.map((suggestion) => (
											<li key={suggestion.label}>
												<button
													type="button"
													onClick={() =>
														handleSuggestionClick(
															suggestion.value,
														)
													}
													className="flex w-full items-start gap-3 px-3.5 py-3 text-left text-[13px] leading-5 text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
												>
													<span
														className="mt-0.5 flex size-4 shrink-0 items-center justify-center [&_svg]:size-4"
														style={{
															color:
																suggestion.color ??
																"var(--fab-accent)",
														}}
													>
														{suggestion.icon}
													</span>
													<span className="min-w-0">
														<span className="font-medium text-foreground">
															{suggestion.label}
														</span>{" "}
														&mdash;{" "}
														{suggestion.description ??
															suggestion.value}
													</span>
												</button>
											</li>
										))}
									</ul>
								</div>
							</div>
						</div>
					) : (
						<ChatWelcome
							title={
								instanceId
									? "What should this agent do?"
									: "What's on the agenda today?"
							}
							subtitle={
								instanceId
									? "This chat uses the agent's own instructions and attached tools."
									: undefined
							}
							suggestions={quickSuggestions}
							categories={[]} // No categories for direct mode - keep it simple
							onSuggestionClick={handleSuggestionClick}
							composer={composer}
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
					<Conversation className="flex-1 relative">
						<ConversationContent className="space-y-3 max-w-3xl mx-auto px-4 py-5">
							{messages.map((message) => (
								<MemoizedRow
									key={message.id}
									deps={[
										message,
										message.id === lastMessageId,
										...messageRowDeps,
									]}
									render={() => {
										const actionCards =
											buildAssistantActionCards(message);
										// Caption rendered OUTSIDE the bubble for parity
										// with the AI Feature Assistant (PR #727):
										// paperclip + 11px filename, right-aligned,
										// no border / no background. Skipped on
										// assistant messages and on legacy
										// persisted user messages without
										// `attachmentNames`.
										const captionNames =
											message.role === "user" &&
											message.attachmentNames
												? message.attachmentNames
												: [];
										const trajectorySteps =
											message.role === "assistant"
												? deriveTrajectorySteps(message)
												: [];
										return (
											<Fragment key={message.id}>
												<Message from={message.role}>
													{/* Message Content */}
													<MessageContent
														variant="flat"
														className={cn(
															message.role ===
																"assistant" &&
																"space-y-3",
														)}
													>
														{message.role ===
															"assistant" &&
															!(
																showTrajectorySteps &&
																trajectorySteps.length >
																	0
															) && (
																<div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
																	<Sparkles className="size-3.5 shrink-0 text-primary" />
																	<span>
																		Genie
																	</span>
																</div>
															)}
														{showTrajectorySteps &&
															trajectorySteps.length >
																0 && (
																<TrajectorySteps
																	steps={
																		trajectorySteps
																	}
																	isRunning={
																		message.isStreaming ===
																		true
																	}
																	defaultExpanded={
																		message.isStreaming ===
																		true
																	}
																	// `stepsExpandable={false}` mirrors the
																	// `expandable={false}` we pass to ToolCallList
																	// below. Without this, the inline trajectory
																	// steps inside the "Reasoning Trace" box still
																	// expand to raw Tool/Input/Output JSON — the
																	// user reported this on staging after PR 1093:
																	// the bottom "skill · Completed" card no longer
																	// expanded but the in-trace step did. Both
																	// surfaces now consistently render as static
																	// rows in Fabric Loom.
																	stepsExpandable={
																		false
																	}
																/>
															)}

														{/* Tool Calls - using shared ToolCallList component.
														 *
														 * `expandable={false}` collapses each tool/skill card
														 * to a static pill — no chevron, no click, no
														 * Parameters/Result JSON dump. The Fabric Loom launcher
														 * is a quick page copilot; users want to know WHICH
														 * tool ran (e.g., "skill · visual-generate-plan ·
														 * Completed") without seeing the raw envelope.
														 * Surfaces that need inspection (Orchestrator chat,
														 * agent runs) keep the default expandable=true.
														 */}
														{message.toolCalls &&
															message.toolCalls
																.length > 0 &&
															(showTrajectorySteps &&
															trajectorySteps.length >
																0 ? (
																/* The trace above already names every step, so the cards fold
		   into one line: count, failures, and a chevron to inspect. */
																<Collapsible className="group/tools">
																	<CollapsibleTrigger
																		asChild
																	>
																		<button
																			type="button"
																			className="flex items-center gap-1.5 rounded-[4px] px-2 py-1 font-mono text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
																		>
																			<Wrench className="size-3.5" />
																			<span>
																				{
																					message
																						.toolCalls
																						.length
																				}{" "}
																				{message
																					.toolCalls
																					.length ===
																				1
																					? "tool call"
																					: "tool calls"}
																			</span>
																			{message.toolCalls.some(
																				(
																					tc,
																				) =>
																					tc.status ===
																					"error",
																			) && (
																				<span className="text-destructive">
																					·{" "}
																					{
																						message.toolCalls.filter(
																							(
																								tc,
																							) =>
																								tc.status ===
																								"error",
																						)
																							.length
																					}{" "}
																					failed
																				</span>
																			)}
																			<ChevronDown className="size-3.5 transition-transform group-data-[state=open]/tools:rotate-180" />
																		</button>
																	</CollapsibleTrigger>
																	<CollapsibleContent className="mt-2">
																		<ToolCallList
																			toolCalls={toToolCallItems(
																				message.toolCalls,
																				message.id,
																				(
																					tc,
																					idx,
																				): ToolCallItem => ({
																					id: `${message.id}-${idx}`,
																					name: tc.name,
																					serverName:
																						tc.serverName,
																					args: tc.args,
																					result: tc.result,
																					status: tc.status,
																				}),
																			)}
																			defaultOpen={
																				false
																			}
																			expandable={
																				false
																			}
																			getDisplayName={
																				getOriginalToolName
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
															) : (
																<ToolCallList
																	toolCalls={toToolCallItems(
																		message.toolCalls,
																		message.id,
																		(
																			tc,
																			idx,
																		): ToolCallItem => ({
																			id: `${message.id}-${idx}`,
																			name: tc.name,
																			serverName:
																				tc.serverName,
																			args: tc.args,
																			result: tc.result,
																			status: tc.status,
																		}),
																	)}
																	defaultOpen={
																		false
																	}
																	expandable={
																		false
																	}
																	getDisplayName={
																		getOriginalToolName
																	}
																	activeFrameId={
																		activeFrame?.frameId
																	}
																	onOpenFrame={
																		rowActions.openFrame
																	}
																/>
															))}

														{/* MCP App interactive UIs */}
														{message.toolCalls
															?.filter(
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

																// Excalidraw chat -> editor auto-insert (spec § 8.1 wiring
																// F3). The button is rendered as a sibling BELOW each
																// `<McpAppFrame>` ONLY for successful Excalidraw
																// `create_view` results — McpAppFrame itself is not
																// modified. Non-Excalidraw MCP resources
																// (calendar widgets, etc.) skip the button entirely.
																const isExcalidrawCreateView =
																	tc.mcpAppResourceUri.includes(
																		"excalidraw",
																	) &&
																	tc.status ===
																		"complete";
																const excalidrawArgs =
																	isExcalidrawCreateView &&
																	tc.args &&
																	typeof tc.args ===
																		"object"
																		? (tc.args as Record<
																				string,
																				unknown
																			>)
																		: null;
																// The Excalidraw server returns the id under
																// `structuredContent`; the shared reader
																// checks every place a result can carry it.
																const excalidrawCheckpointId =
																	isExcalidrawCreateView
																		? (extractCheckpointId(
																				tc.result,
																			) ??
																			"")
																		: "";
																const derivedTitle =
																	deriveDiagramTitle(
																		{
																			userPromptText:
																				composedChatScope.lastUserPromptForMessage(
																					message.id,
																				),
																		},
																	);

																return (
																	<Fragment
																		key={
																			tc.id
																		}
																	>
																		<McpAppFrame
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
																			className="mt-2"
																			onUpdateModelContext={(
																				content,
																			) => {
																				const text =
																					content
																						.filter(
																							(
																								c: any,
																							) =>
																								c?.type ===
																									"text" &&
																								c?.text,
																						)
																						.map(
																							(
																								c: any,
																							) =>
																								c.text,
																						)
																						.join(
																							"\n",
																						);
																				if (
																					text
																				) {
																					console.info(
																						"[DirectChat] Diagram edit context:",
																						text,
																					);
																				}
																			}}
																		/>
																		{isExcalidrawCreateView ? (
																			<ChatMessageInsertDiagramButton
																				surface="in-feature"
																				chatMessageId={
																					message.id
																				}
																				toolResult={{
																					elements:
																						excalidrawArgs?.elements,
																					appState:
																						excalidrawArgs?.appState,
																					checkpointId:
																						excalidrawCheckpointId,
																					mcpConfigId:
																						tc.mcpAppConfigId,
																					resourceUri:
																						tc.mcpAppResourceUri,
																				}}
																				organizationSlug={
																					activeOrgSlug
																				}
																				chatScope={
																					insertChatScope
																				}
																				resolverOptions={
																					excalidrawResolverOptions
																				}
																				resolverTarget={
																					excalidrawResolverTarget
																				}
																				title={
																					derivedTitle
																				}
																			/>
																		) : null}
																	</Fragment>
																);
															})}

														{/* Message Content - using ai-elements Response for proper markdown.
												    Errors get their own card: one quiet panel, an icon,
												    a title and the message with its "Error:" prefix
												    dropped, instead of a bordered box inside a tinted
												    bubble. */}
														{message.content ? (
															<Response
																streaming={
																	message.isStreaming
																}
															>
																{
																	message.content
																}
															</Response>
														) : (
															/* Show "AI is thinking..." for streaming assistant with no content yet */
															message.role ===
																"assistant" &&
															message.isStreaming &&
															!(
																message
																	.toolCalls
																	?.length ??
																0
															) && (
																<div className="flex items-center gap-2">
																	<Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
																	<span className="text-sm text-muted-foreground">
																		{message.statusLabel ||
																			"AI is thinking..."}
																	</span>
																</div>
															)
														)}

														{/* Failure: its own card, below whatever part of
												    the answer streamed first, so neither the text
												    nor the cause is lost. A provider limit gets
												    the shared limit banner instead. */}
														{message.isError &&
															(message.limit ? (
																<LimitBanner
																	signal={
																		message.limit
																	}
																	canManageBilling={
																		isOrganizationAdmin
																	}
																	organizationSlug={
																		activeOrgSlug
																	}
																/>
															) : (
																<div
																	role="alert"
																	className={cn(
																		"flex items-start gap-2.5 rounded-[6px] border border-destructive/30 bg-destructive/5 px-3.5 py-3 text-sm leading-6",
																		message.content &&
																			"mt-3",
																	)}
																>
																	<CircleAlert className="mt-1 size-4 shrink-0 text-destructive" />
																	<div className="min-w-0 space-y-0.5">
																		<p className="font-medium text-foreground">
																			{message.content
																				? "The answer stopped early"
																				: "The request did not go through"}
																		</p>
																		<p className="break-words text-muted-foreground">
																			{message.errorMessage ??
																				"Unknown error"}
																		</p>
																	</div>
																</div>
															))}

														{message.role ===
															"assistant" && (
															<AnsweredByModel
																model={
																	message.model
																}
															/>
														)}
														{message.role ===
															"assistant" &&
															message.apiBilling && (
																<ApiBillingNotice
																	apiBilling={
																		message.apiBilling
																	}
																/>
															)}

														{message.role ===
															"assistant" &&
															message.toolsFailed && (
																<p
																	className="mt-2 flex items-center gap-1.5 text-muted-foreground text-xs"
																	title={
																		message
																			.toolsFailed
																			.summary
																	}
																>
																	<Wrench className="size-3 shrink-0" />
																	Tools failed
																	on this turn
																	— answered
																	without
																	them.
																</p>
															)}

														{/* The answer stopped on the output ceiling or
												    the step cap — say so, and let the latest
												    turn pick up where it stopped (review F25). */}
														{message.role ===
															"assistant" &&
															message.truncated &&
															!message.isStreaming && (
																<TruncationNotice
																	truncated={
																		message.truncated
																	}
																	onContinue={
																		message.id ===
																		lastMessageId
																			? (
																					prompt,
																				) =>
																					void rowActions.sendMessage(
																						prompt,
																					)
																			: undefined
																	}
																	disabled={
																		isLoading
																	}
																/>
															)}

														{/* Editorial "Stopped" chip — rendered at the
														 * end of the assistant turn when the user
														 * halted it (spec § 4.2 / 8.9). */}
														{message.role ===
															"assistant" &&
															message.streamStatus ===
																"cancelled" && (
																<StoppedIndicator />
															)}

														{/* RAG Sources - show document citations when available */}
														{message.sources &&
															message.sources
																.length > 0 && (
																<div className="mt-3 pt-3 border-t border-muted">
																	<Sources
																		sources={
																			message.sources
																		}
																		defaultOpen={
																			false
																		}
																	/>
																</div>
															)}

														{actionCards.length >
															0 && (
															<div className="mt-3 rounded-lg border border-border/70 bg-muted/25 p-3">
																<div className="mb-2 flex items-center justify-between gap-2">
																	<div>
																		<p className="text-xs font-semibold text-foreground">
																			Suggested
																			next
																			actions
																		</p>
																		<p className="text-[11px] text-muted-foreground">
																			Draft-only.
																			Nothing
																			changes
																			until
																			you
																			approve
																			it.
																		</p>
																	</div>
																	<Badge
																		variant="secondary"
																		className="text-[10px]"
																	>
																		Preview
																	</Badge>
																</div>
																<div className="grid gap-2 sm:grid-cols-3">
																	{actionCards.map(
																		(
																			action,
																		) => (
																			<button
																				key={
																					action.label
																				}
																				type="button"
																				onClick={
																					action.onClick
																				}
																				className="rounded-lg border border-border/70 bg-background/70 p-2 text-left transition-colors hover:border-primary/35 hover:bg-accent/40 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
																			>
																				<div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-foreground">
																					<span className="text-primary">
																						{
																							action.icon
																						}
																					</span>
																					{
																						action.label
																					}
																				</div>
																				<p className="text-[11px] leading-4 text-muted-foreground">
																					{
																						action.description
																					}
																				</p>
																			</button>
																		),
																	)}
																</div>
																<div className="mt-2 flex justify-end">
																	<Button
																		type="button"
																		variant="ghost"
																		size="sm"
																		className="h-7 px-2 text-[11px]"
																		onClick={() =>
																			rowActions.previewSkillDraft(
																				message,
																			)
																		}
																	>
																		<BookmarkIcon className="mr-1 size-3" />
																		Save as
																		Skill
																	</Button>
																</div>
															</div>
														)}

														{pendingTaskDraft?.messageId ===
															message.id && (
															<Confirmation
																approvalState="requested"
																className="mt-3"
															>
																<ConfirmationTitle>
																	<ConfirmationIcon />
																	Create
																	feature
																	tasks
																</ConfirmationTitle>
																<ConfirmationDescription>
																	Review the
																	proposed
																	tasks below.
																	Fabric will
																	only add
																	them after
																	you approve.
																</ConfirmationDescription>
																<div className="mt-3 space-y-2">
																	{pendingTaskDraft.tasks.map(
																		(
																			task,
																		) => (
																			<div
																				key={
																					task.id
																				}
																				className="rounded-lg border border-border/70 bg-background/70 px-3 py-2"
																			>
																				<p className="text-sm font-medium text-foreground">
																					{
																						task.title
																					}
																				</p>
																				{task.description && (
																					<p className="mt-1 text-xs text-muted-foreground">
																						{
																							task.description
																						}
																					</p>
																				)}
																			</div>
																		),
																	)}
																</div>
																<ConfirmationRequest>
																	<ConfirmationActions>
																		<ConfirmationAction
																			onClick={
																				rowActions.createApprovedTasks
																			}
																			disabled={
																				isLoading ||
																				isCreatingTasks
																			}
																			className="bg-green-600 text-white hover:bg-green-700"
																		>
																			<CheckCircle2 className="mr-2 h-4 w-4" />
																			Create
																			tasks
																		</ConfirmationAction>
																		<ConfirmationAction
																			onClick={() =>
																				setPendingTaskDraft(
																					null,
																				)
																			}
																			disabled={
																				isLoading ||
																				isCreatingTasks
																			}
																			variant="outline"
																			className="border-red-300 text-destructive hover:bg-red-50 hover:text-red-700 dark:hover:bg-red-950 dark:hover:text-red-300"
																		>
																			<XCircle className="mr-2 h-4 w-4" />
																			Cancel
																		</ConfirmationAction>
																	</ConfirmationActions>
																</ConfirmationRequest>
															</Confirmation>
														)}

														{pendingProjectUpdateDraft?.messageId ===
															message.id && (
															<Confirmation
																approvalState="requested"
																className="mt-3"
															>
																<ConfirmationTitle>
																	<ConfirmationIcon />
																	Save project
																	update draft
																</ConfirmationTitle>
																<ConfirmationDescription>
																	Fabric will
																	save this as
																	a project
																	artifact
																	only after
																	you approve.
																	You can
																	review and
																	edit it
																	before
																	sharing.
																</ConfirmationDescription>
																<div className="mt-3 rounded-lg border border-border/70 bg-background/70 p-3">
																	<p className="text-sm font-medium text-foreground">
																		{
																			pendingProjectUpdateDraft.title
																		}
																	</p>
																	<div className="mt-2 max-h-48 overflow-y-auto rounded border border-border/50 bg-muted/20 p-2 text-xs leading-5 text-muted-foreground whitespace-pre-wrap">
																		{
																			pendingProjectUpdateDraft.content
																		}
																	</div>
																</div>
																<ConfirmationRequest>
																	<ConfirmationActions>
																		<ConfirmationAction
																			onClick={
																				rowActions.saveProjectUpdateDraft
																			}
																			disabled={
																				isLoading ||
																				isSavingProjectUpdateDraft
																			}
																			className="bg-green-600 text-white hover:bg-green-700"
																		>
																			<CheckCircle2 className="mr-2 h-4 w-4" />
																			Save
																			draft
																		</ConfirmationAction>
																		<ConfirmationAction
																			onClick={() =>
																				setPendingProjectUpdateDraft(
																					null,
																				)
																			}
																			disabled={
																				isLoading ||
																				isSavingProjectUpdateDraft
																			}
																			variant="outline"
																			className="border-red-300 text-destructive hover:bg-red-50 hover:text-red-700 dark:hover:bg-red-950 dark:hover:text-red-300"
																		>
																			<XCircle className="mr-2 h-4 w-4" />
																			Cancel
																		</ConfirmationAction>
																	</ConfirmationActions>
																</ConfirmationRequest>
															</Confirmation>
														)}

														{pendingImplementationSession?.messageId ===
															message.id && (
															<Confirmation
																approvalState="requested"
																className="mt-3"
															>
																<ConfirmationTitle>
																	<ConfirmationIcon />
																	Start
																	implementation
																	session
																</ConfirmationTitle>
																<ConfirmationDescription>
																	Fabric will
																	start a
																	Background
																	Agents
																	implementation
																	session for
																	this feature
																	only after
																	you approve.
																</ConfirmationDescription>
																<div className="mt-3 space-y-2 rounded-lg border border-border/70 bg-background/70 p-3 text-xs">
																	<div className="grid gap-2 sm:grid-cols-2">
																		<div>
																			<p className="font-medium text-foreground">
																				Provider
																			</p>
																			<p className="text-muted-foreground">
																				Background
																				Agents
																			</p>
																		</div>
																		<div>
																			<p className="font-medium text-foreground">
																				Scope
																			</p>
																			<p className="text-muted-foreground">
																				{attachedTaskId
																					? "Current task"
																					: "Current feature"}
																			</p>
																		</div>
																	</div>
																	<div>
																		<p className="font-medium text-foreground">
																			Agent
																			context
																			preview
																		</p>
																		<div className="mt-1 max-h-36 overflow-y-auto whitespace-pre-wrap rounded border border-border/50 bg-muted/20 p-2 text-muted-foreground">
																			{
																				pendingImplementationSession.summary
																			}
																		</div>
																	</div>
																</div>
																<ConfirmationRequest>
																	<ConfirmationActions>
																		<ConfirmationAction
																			onClick={
																				rowActions.startImplementationSession
																			}
																			disabled={
																				isLoading ||
																				isStartingImplementationSession
																			}
																			className="bg-green-600 text-white hover:bg-green-700"
																		>
																			<CheckCircle2 className="mr-2 h-4 w-4" />
																			Start
																			session
																		</ConfirmationAction>
																		<ConfirmationAction
																			onClick={() =>
																				setPendingImplementationSession(
																					null,
																				)
																			}
																			disabled={
																				isLoading ||
																				isStartingImplementationSession
																			}
																			variant="outline"
																			className="border-red-300 text-destructive hover:bg-red-50 hover:text-red-700 dark:hover:bg-red-950 dark:hover:text-red-300"
																		>
																			<XCircle className="mr-2 h-4 w-4" />
																			Cancel
																		</ConfirmationAction>
																	</ConfirmationActions>
																</ConfirmationRequest>
															</Confirmation>
														)}

														{pendingSkillDraft?.messageId ===
															message.id && (
															<Confirmation
																approvalState="requested"
																className="mt-3"
															>
																<ConfirmationTitle>
																	<ConfirmationIcon />
																	Save
																	reusable
																	Skill
																</ConfirmationTitle>
																<ConfirmationDescription>
																	Review the
																	Skill
																	metadata
																	before
																	saving.
																	Fabric will
																	not add
																	automation
																	triggers
																	unless you
																	choose to
																	after
																	saving.
																</ConfirmationDescription>
																<div className="mt-3 space-y-3 rounded-lg border border-border/70 bg-background/70 p-3 text-xs">
																	<div className="grid gap-2 sm:grid-cols-2">
																		<div>
																			<p className="font-medium text-foreground">
																				Name
																			</p>
																			<p className="text-muted-foreground">
																				{
																					pendingSkillDraft.name
																				}
																			</p>
																		</div>
																		<div>
																			<p className="font-medium text-foreground">
																				Scope
																			</p>
																			<p className="text-muted-foreground">
																				{pendingSkillDraft.scope ===
																				"ORGANIZATION"
																					? "Organization"
																					: "Personal"}
																			</p>
																		</div>
																	</div>
																	<div>
																		<p className="font-medium text-foreground">
																			Description
																		</p>
																		<p className="text-muted-foreground">
																			{
																				pendingSkillDraft.description
																			}
																		</p>
																	</div>
																	<div>
																		<p className="font-medium text-foreground">
																			Tags
																		</p>
																		<div className="mt-1 flex flex-wrap gap-1">
																			{pendingSkillDraft.tags.map(
																				(
																					tag,
																				) => (
																					<Badge
																						key={
																							tag
																						}
																						variant="secondary"
																						className="text-[10px]"
																					>
																						{
																							tag
																						}
																					</Badge>
																				),
																			)}
																		</div>
																	</div>
																</div>
																<ConfirmationRequest>
																	<ConfirmationActions>
																		<ConfirmationAction
																			onClick={
																				rowActions.saveApprovedSkill
																			}
																			disabled={
																				isLoading ||
																				isSavingSkillDraft
																			}
																			className="bg-green-600 text-white hover:bg-green-700"
																		>
																			<CheckCircle2 className="mr-2 h-4 w-4" />
																			Save
																			Skill
																		</ConfirmationAction>
																		<ConfirmationAction
																			onClick={() =>
																				setPendingSkillDraft(
																					null,
																				)
																			}
																			disabled={
																				isLoading ||
																				isSavingSkillDraft
																			}
																			variant="outline"
																			className="border-red-300 text-destructive hover:bg-red-50 hover:text-red-700 dark:hover:bg-red-950 dark:hover:text-red-300"
																		>
																			<XCircle className="mr-2 h-4 w-4" />
																			Cancel
																		</ConfirmationAction>
																	</ConfirmationActions>
																</ConfirmationRequest>
															</Confirmation>
														)}

														{savedSkillAutomationPrompt && (
															<Confirmation
																approvalState="requested"
																className="mt-3"
															>
																<ConfirmationTitle>
																	<ConfirmationIcon />
																	Add triage
																	automation
																	trigger
																</ConfirmationTitle>
																<ConfirmationDescription>
																	Fabric can
																	tag this
																	Skill so the
																	existing
																	column
																	automation
																	runs it when
																	a feature
																	enters a
																	matching
																	column.
																</ConfirmationDescription>
																<div className="mt-3 rounded-lg border border-border/70 bg-background/70 p-3 text-xs">
																	<p className="font-medium text-foreground">
																		{
																			savedSkillAutomationPrompt.skillName
																		}
																	</p>
																	<label className="mt-3 block text-[11px] font-medium text-muted-foreground">
																		Column/tag
																		to
																		trigger
																		on
																		<input
																			value={
																				savedSkillAutomationPrompt.columnTag
																			}
																			onChange={(
																				event,
																			) =>
																				setSavedSkillAutomationPrompt(
																					(
																						prev,
																					) =>
																						prev
																							? {
																									...prev,
																									columnTag:
																										event
																											.target
																											.value,
																								}
																							: prev,
																				)
																			}
																			className="mt-1 h-8 w-full rounded-md border border-input bg-card px-2 text-sm text-foreground hover:border-muted-foreground focus-visible:border-ring focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
																			placeholder="triage"
																		/>
																	</label>
																</div>
																<ConfirmationRequest>
																	<ConfirmationActions>
																		<ConfirmationAction
																			onClick={
																				rowActions.saveAutomationTag
																			}
																			disabled={
																				isLoading ||
																				isSavingAutomationTag
																			}
																			className="bg-green-600 text-white hover:bg-green-700"
																		>
																			<CheckCircle2 className="mr-2 h-4 w-4" />
																			Save
																			trigger
																		</ConfirmationAction>
																		<ConfirmationAction
																			onClick={() =>
																				setSavedSkillAutomationPrompt(
																					null,
																				)
																			}
																			disabled={
																				isLoading ||
																				isSavingAutomationTag
																			}
																			variant="outline"
																		>
																			Skip
																		</ConfirmationAction>
																	</ConfirmationActions>
																</ConfirmationRequest>
															</Confirmation>
														)}

														{/* A tool that needs the person's yes (create, edit, publish, pause or run a workflow, give a page tools, any other): the draft or the arguments are the card's body */}
														{pendingConfirmation &&
															pendingConfirmation.messageId ===
																message.id && (
																<ChatConfirmationCard
																	request={
																		pendingConfirmation
																	}
																	busy={
																		isLoading
																	}
																	onApprove={
																		rowActions.confirmExecution
																	}
																	onDecline={
																		rowActions.declineExecution
																	}
																/>
															)}
														{workflowConfirmation?.messageId ===
															message.id && (
															<WorkflowConfirmationCard
																confirmation={
																	workflowConfirmation
																}
																disabled={
																	workflowConfirmationDisabled
																}
																onConfirm={
																	rowActions.confirmWorkflowExecution
																}
																onDecline={
																	rowActions.declineWorkflowExecution
																}
															/>
														)}
													</MessageContent>
												</Message>
												{captionNames.length > 0 && (
													<div className="-mt-1 mb-2 flex flex-wrap justify-end gap-x-3 gap-y-0.5 px-1 text-[11px] text-muted-foreground">
														{captionNames.map(
															(name) => (
																<span
																	key={name}
																	className="inline-flex items-center gap-1"
																>
																	<Paperclip
																		className="h-2.5 w-2.5"
																		aria-hidden="true"
																	/>
																	<span className="max-w-[220px] truncate">
																		{name}
																	</span>
																</span>
															),
														)}
													</div>
												)}
											</Fragment>
										);
									}}
								/>
							))}

							{/* Loading indicator - "AI is thinking..." message */}
							{/* Only show if loading AND no streaming assistant message exists */}
							{isLoading &&
								!messages.some(
									(m) =>
										m.role === "assistant" && m.isStreaming,
								) && (
									<Message from="assistant" className="py-2">
										<MessageContent variant="flat">
											<div className="flex items-center gap-2">
												<Sparkles className="size-3.5 shrink-0 text-primary animate-pulse" />
												<span className="text-sm text-muted-foreground">
													AI is thinking...
												</span>
											</div>
										</MessageContent>
									</Message>
								)}
							{pendingSend !== null && !isLoading && (
								<div className="space-y-2 p-4">
									<p className="whitespace-pre-wrap text-sm">
										{pendingSend}
									</p>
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

						{/* Checkpoint controls - floating on right side */}
						<CheckpointProvider
							checkpoints={checkpoints}
							currentMessageIndex={messages.length - 1}
							onCreateCheckpoint={handleCreateCheckpoint}
							onRestoreCheckpoint={handleRestoreCheckpoint}
							onDeleteCheckpoint={handleDeleteCheckpoint}
						>
							<div className="absolute bottom-4 right-4 flex items-center gap-1 z-10">
								{!isLoading && messages.length >= 2 && (
									<>
										{applyToDocument && (
											<Tooltip>
												<TooltipTrigger asChild>
													<Button
														variant="ghost"
														size="sm"
														onClick={
															handleApplyToDocument
														}
														className="h-8 w-8 p-0"
													>
														<FilePenLineIcon className="h-4 w-4" />
													</Button>
												</TooltipTrigger>
												<TooltipContent>
													Apply last response to
													document
												</TooltipContent>
											</Tooltip>
										)}
										<Tooltip>
											<TooltipTrigger asChild>
												<Button
													variant="ghost"
													size="sm"
													onClick={
														handleExportConversation
													}
													className="h-8 w-8 p-0"
												>
													<DownloadIcon className="h-4 w-4" />
												</Button>
											</TooltipTrigger>
											<TooltipContent>
												Export conversation as Markdown
											</TooltipContent>
										</Tooltip>
										<Tooltip>
											<TooltipTrigger asChild>
												<Button
													variant="ghost"
													size="sm"
													onClick={handleSaveAsSkill}
													className="h-8 w-8 p-0"
												>
													<BookmarkIcon className="h-4 w-4" />
												</Button>
											</TooltipTrigger>
											<TooltipContent>
												Save conversation as reusable
												Skill
											</TooltipContent>
										</Tooltip>
									</>
								)}
								{!isLoading && <CheckpointCreateButton />}
								{checkpoints.length > 0 && (
									<CheckpointHistory />
								)}
							</div>
						</CheckpointProvider>
					</Conversation>
				)}

				{isWelcome ? null : composer}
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
				onOpenChange={setConversationToolPickerOpen}
				organizationId={organizationId}
				// With no per-conversation override the chat runs on the
				// sidebar selection, so that is what the dialog must show —
				// otherwise enabled servers render unchecked.
				selectedIds={
					selectedConversationMcpIds ?? enabledMcpConfigIds ?? null
				}
				onChange={setSelectedConversationMcpIds}
			/>
		</div>
	);
});

FabricDirectChat.displayName = "FabricDirectChat";
