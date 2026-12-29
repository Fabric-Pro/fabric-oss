"use client";

import { BUILT_IN_TO_FABRIC_TOOLS } from "../../lib/builtin-tool-map";
import type { ContinuedChat } from "./components/SharedSessionView";

/**
 * Fabric Loom Agent Page
 *
 * Fullscreen dedicated page with:
 * - Breadcrumb navigation back to agents list
 * - Left sidebar for history/settings/tools
 * - Stella chat and saved conversations
 * - Direct MCP tool execution (no CopilotKit dependency)
 *
 * This page completely removes CopilotKit and uses custom streaming
 * implementations for both direct and orchestrator modes.
 *
 * Performance optimizations:
 * - Deferred rich output and on-demand secondary panels
 * - CSS containment for sidebar to prevent CLS
 * - Fixed minimum widths to prevent layout shifts
 */

import { FABRIC_AGENT_ID } from "@repo/utils/page-limits";
import { AgentErrorBoundary } from "@saas/agents/components/AgentErrorBoundary";
import { useOptionalFabricAgentLauncher } from "@saas/agents/components/FabricAgentLauncher";
import { FabricDirectChat } from "@saas/agents/components/FabricChat/FabricDirectChat";
import {
	FabricTemporalOrchestratorChat,
	type TemporalOrchestratorActivityState,
} from "@saas/agents/components/FabricChat/FabricTemporalOrchestratorChat";
import { useOrchestratorConfig } from "@saas/agents/components/OrchestratorConfigPanel";
import type { MentionableTemplate } from "@saas/agents/hooks/useTemplateMention";
import { restoreFromConversationMetadata } from "@saas/agents/lib/conversation-restore";
import {
	type ExpandHandoff,
	expandedFrameContextFor,
	expandedFrameOriginReducer,
	isExpandHandoffFor,
} from "@saas/agents/lib/expand-handoff";
import {
	type ChatEngine,
	resolveChatEngine,
	stellaExecutionMode,
} from "@saas/agents/lib/interface-mode-engine";
import { orchestratorPreferencesQueryKey } from "@saas/agents/lib/interface-mode-preference";
import {
	pendingProjectOnNewChat,
	pendingProjectOnOpen,
} from "@saas/agents/lib/pending-project";
import dynamic from "next/dynamic";
import { isInitialChatRestorePending } from "../../lib/initial-chat-restore";
import { ChatRestoreLoading } from "../FabricChat/shared/ChatRestoreLoading";

const SharedSessionView = dynamic(
	() =>
		import("./components/SharedSessionView").then((mod) => ({
			default: mod.SharedSessionView,
		})),
	{
		loading: () => <ChatLoadingSkeleton />,
		ssr: false,
	},
);

const OrchestratorConfigPanel = dynamic(
	() =>
		import("@saas/agents/components/OrchestratorConfigPanel").then(
			(mod) => ({ default: mod.OrchestratorConfigPanel }),
		),
	{
		loading: () => <ConfigPanelSkeleton />,
		ssr: false,
	},
);

import { buildInstanceSystemPrompt } from "@saas/agent-templates/lib/build-instance-system-prompt";
import {
	CrossProjectAttachmentPicker,
	CrossProjectDraftInput,
	CrossProjectDraftResult,
	useCrossProjectDraftSession,
} from "@saas/agents/components/FabricChat/CrossProjectDraft";
import { ProjectAttachmentPanel } from "@saas/agents/components/FabricChat/ProjectAttachmentPanel";
import { StellaChatOptions } from "@saas/agents/components/StellaChatOptions";
import {
	type WorkspaceFile,
	WorkspacePanel,
} from "@saas/agents/components/WorkspacePanel";
import { useConversationHistory } from "@saas/agents/hooks/useConversationHistory";

import { useMultiAgentOffered } from "@saas/agents/hooks/useMultiAgentChat";
import { useResearchRunStream } from "@saas/agents/hooks/useResearchRunStream";
import { useSavedAgentUnavailableNotice } from "@saas/agents/hooks/useSavedAgentUnavailableNotice";
import { useUrlConversationSync } from "@saas/agents/hooks/useUrlConversationSync";
import { useWorkspaceFiles } from "@saas/agents/hooks/useWorkspaceFiles";
import { useSession } from "@saas/auth/hooks/use-session";
import {
	useContextPath,
	useEffectiveOrganizationId,
	useOrganizationContext,
} from "@saas/organizations/hooks/use-organization-context";
import { SparklesIcon } from "@saas/shared/components/icons/SparklesIcon";
import { PageBreadcrumbs } from "@saas/shared/components/PageBreadcrumbs";
import { SidebarEdgeHandle } from "@saas/shared/components/SidebarEdgeHandle";
import { useFullscreen } from "@saas/shared/contexts/FullscreenContext";
import { useSidebarCollapse } from "@saas/shared/contexts/SidebarCollapseContext";
import { shellDockOffsetClass } from "@saas/shared/lib/shell-layout";
import { orpcClient } from "@shared/lib/orpc-client";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Badge } from "@ui/components/badge";
import { Button } from "@ui/components/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@ui/components/select";
import { Switch } from "@ui/components/switch";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@ui/components/tooltip";
import { cn } from "@ui/lib";
import type { LucideIcon } from "lucide-react";
import {
	CheckCircle2,
	ChevronLeft,
	File as FileIcon,
	FolderKanban,
	FolderOpen,
	GripVertical,
	History,
	LayoutGrid,
	Maximize2,
	Minimize2,
	PanelLeft,
	Plus,
	Settings2,
	Wrench,
} from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
	type CSSProperties,
	useCallback,
	useEffect,
	useMemo,
	useReducer,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import type { ModelId } from "tokenlens";
import {
	Context,
	ContextContent,
	ContextContentBody,
	ContextContentFooter,
	ContextContentHeader,
	ContextInputUsage,
	ContextOutputUsage,
	ContextReasoningUsage,
	ContextTrigger,
} from "../../../../../components/ai-elements/context";
import { ConversationHistoryPanel, FramesPanel } from "./components";
import deckLayout from "./control-deck-layout.module.css";
import { DeepResearchInlineChat } from "./DeepResearchInlineChat";

// Loading skeleton for chat components - prevents CLS during dynamic import
function ChatLoadingSkeleton() {
	return (
		<div className="flex-1 flex flex-col items-center justify-center p-8 animate-pulse">
			<div className="w-16 h-16 rounded-full bg-muted mb-4" />
			<div className="h-6 w-48 bg-muted rounded mb-2" />
			<div className="h-4 w-64 bg-muted/70 rounded" />
			<div className="mt-8 w-full max-w-2xl space-y-3">
				<div className="h-12 bg-muted rounded-lg" />
				<div className="h-12 bg-muted/70 rounded-lg" />
				<div className="h-12 bg-muted/50 rounded-lg" />
			</div>
		</div>
	);
}

// Loading skeleton for config panel - matches panel structure
function ConfigPanelSkeleton() {
	return (
		<div className="p-4 space-y-4 animate-pulse">
			<div className="h-5 w-32 bg-muted rounded" />
			<div className="space-y-2">
				{[1, 2, 3, 4].map((i) => (
					<div key={i} className="h-10 bg-muted/60 rounded-md" />
				))}
			</div>
			<div className="h-5 w-24 bg-muted rounded mt-6" />
			<div className="space-y-2">
				{[1, 2].map((i) => (
					<div key={i} className="h-10 bg-muted/60 rounded-md" />
				))}
			</div>
		</div>
	);
}

type ReasoningMode = "lite" | "balanced" | "deep" | "planner";
type TabType =
	| "history"
	| "agents"
	| "tools"
	| "workspace"
	| "projects"
	| "frames";

// Task step for plan display
interface TaskStepDisplay {
	id: string;
	description: string;
	status:
		| "pending"
		| "in_progress"
		| "complete"
		| "error"
		| "skipped"
		| "awaiting_approval";
	order: number;
	riskLevel?: string;
}

// Task plan for plan display
interface TaskPlanDisplay {
	id: string;
	description: string;
	steps: TaskStepDisplay[];
	riskLevel: string;
}

// Orchestrator state for sidebar display
interface OrchestratorActivityState {
	isActive: boolean;
	currentStage: string;
	routingDecision?: {
		primaryAgent: string;
		agentName: string;
		confidence: number;
		riskLevel?: string;
	};
	plan?: TaskPlanDisplay;
	completedSteps?: number;
	totalSteps?: number;
	currentStep?: TaskStepDisplay;
	toolCalls: Array<{
		id: string;
		name: string;
		displayName?: string;
		serverName?: string;
		status: "pending" | "running" | "complete" | "error";
		timestamp: Date;
	}>;
	pendingApproval?: {
		stepId: string;
		reason: string;
	};
}

// Completed plan for history display
interface CompletedPlanDisplay {
	id: string;
	description: string;
	plan: TaskPlanDisplay;
	routingDecision?: OrchestratorActivityState["routingDecision"];
	completedAt: Date;
}

/**
 * SSR `initialData` for the Loom orchestrator-preferences query. Same shape
 * as the GET endpoint returns. Passed from the wrapping server component
 * (`page.tsx`) so the mode tabs render the user's saved mode + reasoning on
 * the very first paint instead of flashing the default → persisted value.
 *
 * `null` means SSR couldn't fetch (unauthenticated render path) — the
 * client falls back to the existing query path.
 */
interface FabricAIClientProps {
	initialOrganizationId?: string;
	initialUserId?: string;
	initialPreferences: {
		exists: boolean;
		enabledMcpConfigIds: string[];
		enabledAgentIds: string[];
		enabledWorkspaceIds: string[];
		autonomyLevel: "CONSERVATIVE" | "BALANCED" | "AUTONOMOUS";
		chatMode: "direct" | "orchestrator" | "research";
		reasoningMode: "lite" | "balanced" | "deep" | "planner";
		uiMode: "simple" | "advanced";
	} | null;
}

export default function FabricAIPage(props: FabricAIClientProps) {
	const { user } = useSession();
	const { organizationId } = useOrganizationContext();
	return (
		<WorkspaceChat
			key={JSON.stringify([user?.id, organizationId])}
			initialPreferences={
				organizationId &&
				organizationId === props.initialOrganizationId &&
				user?.id === props.initialUserId
					? props.initialPreferences
					: null
			}
		/>
	);
}

function WorkspaceChat({
	initialPreferences,
}: Pick<FabricAIClientProps, "initialPreferences">) {
	const { user } = useSession();
	const { isCollapsed: sidebarCollapsed } = useSidebarCollapse();
	// Full-screen chat: the rail folds to its icon strip, the breadcrumb bar
	// goes, and the chat takes the viewport. Esc or the same button brings
	// it back. Reset on unmount so other pages never inherit it.
	const { isFullscreen, setIsFullscreen, isRailExpanded } = useFullscreen();
	const toggleFullscreen = useCallback(
		() => setIsFullscreen(!isFullscreen),
		[isFullscreen, setIsFullscreen],
	);
	useEffect(() => {
		if (!isFullscreen) {
			return;
		}
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape" && !event.defaultPrevented) {
				setIsFullscreen(false);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [isFullscreen, setIsFullscreen]);
	useEffect(() => () => setIsFullscreen(false), [setIsFullscreen]);
	const { organizationId, organizationSlug, organizationName, basePath } =
		useOrganizationContext();

	// URL state — declared early so initial useState calls can read search params
	const searchParams = useSearchParams();
	const conversationIdFromUrl = searchParams.get("c");
	const instanceIdFromUrl = searchParams.get("instanceId");
	const modeFromUrl = searchParams.get("mode");

	const [reasoningMode, setReasoningMode] =
		useState<ReasoningMode>("balanced");
	const [deepResearchEnabled, setDeepResearchEnabled] = useState(
		modeFromUrl === "research",
	);
	const [sidebarOpen, setSidebarOpen] = useState(false);
	const [activeTab, setActiveTab] = useState<TabType>("history");
	const contextProjectId = searchParams.get("projectId");
	const contextProjectName = searchParams.get("projectName");
	const contextStoryId = searchParams.get("storyId");
	const contextStoryIdentifier = searchParams.get("storyIdentifier");
	const contextStoryTitle = searchParams.get("storyTitle");
	const contextTaskId = searchParams.get("taskId");
	const contextTaskIdentifier = searchParams.get("taskIdentifier");
	const contextTaskTitle = searchParams.get("taskTitle");
	const contextPrompt = searchParams.get("prompt");

	// Restored instanceId from conversation metadata (when loading an existing conversation
	// that was originally created from an agent template instance)
	const [restoredInstanceId, setRestoredInstanceId] = useState<string | null>(
		null,
	);

	// Effective instanceId: URL param takes precedence, then restored from conversation metadata
	const effectiveInstanceId = instanceIdFromUrl || restoredInstanceId;

	// Fetch agent template instance when instanceId is provided (from URL or restored from conversation)
	const { data: instanceData, isLoading: isInstanceLoading } = useQuery({
		queryKey: [
			"agentTemplates",
			"instances",
			"get",
			effectiveInstanceId,
			organizationId,
		],
		queryFn: async () => {
			if (!effectiveInstanceId) {
				return null;
			}
			return await orpcClient.agentTemplates.instances.get({
				id: effectiveInstanceId,
				organizationId: organizationId ?? undefined,
			});
		},
		enabled: !!effectiveInstanceId,
	});

	// Extract instance details for display and system prompt
	const agentInstance = instanceData?.instance;
	// The template is included via the API query with include: { template: true }
	const agentTemplate = (agentInstance as any)?.template as
		| {
				instructionSections?: unknown;
				description?: string;
		  }
		| undefined;
	const agentCustomInstructions = ((agentInstance as any)
		?.customInstructions ?? {}) as Record<string, unknown>;
	const _agentStarterMessages = useMemo(() => {
		const value = agentCustomInstructions.starterMessages;
		return Array.isArray(value)
			? (value as Array<{
					label: string;
					emoji: string;
					prompt: string;
				}>)
			: [];
	}, [agentCustomInstructions]);
	const agentKnowledgeFilters = useMemo(() => {
		const value = agentCustomInstructions.knowledgeFilters;
		return Array.isArray(value)
			? (value as Array<{
					workspaceId: string;
					documentIds?: string[];
				}>)
			: [];
	}, [agentCustomInstructions]);
	const _agentWorkspaceIds = useMemo(
		() =>
			Array.isArray((agentInstance as any)?.workspaceIds)
				? (((agentInstance as any)?.workspaceIds as string[]) ?? [])
				: [],
		[agentInstance],
	);
	const _agentDocumentIds = useMemo(
		() =>
			Array.from(
				new Set(
					agentKnowledgeFilters.flatMap((filter) =>
						Array.isArray(filter.documentIds)
							? filter.documentIds
							: [],
					),
				),
			),
		[agentKnowledgeFilters],
	);

	// Build system prompt from template + instance customizations
	const instanceSystemPrompt = useMemo(() => {
		if (!agentInstance) {
			return undefined;
		}
		return buildInstanceSystemPrompt(
			{
				customInstructions: (agentInstance as any)?.customInstructions,
				goal: (agentInstance as any)?.goal,
				description: (agentInstance as any)?.description,
				memoryFiles: (agentInstance as any)?.memoryFiles,
			},
			agentTemplate,
		);
	}, [agentInstance, agentTemplate]);

	// Extract MCP config IDs and built-in tool IDs from agent instance's toolConnections
	const instanceToolConfig = useMemo(() => {
		if (!agentInstance) {
			return undefined;
		}
		const toolConnections = (agentInstance as any)?.toolConnections as
			| Record<string, unknown>
			| undefined;
		if (
			!toolConnections ||
			typeof toolConnections !== "object" ||
			Object.keys(toolConnections).length === 0
		) {
			return undefined;
		}

		const mcpConfigIds: string[] = [];
		const enabledFabricToolIds: string[] = [];
		let boundProjectId: string | null = null;

		for (const [key, value] of Object.entries(toolConnections)) {
			// Check if entry is enabled
			const isEnabled =
				value &&
				typeof value === "object" &&
				(value as Record<string, unknown>).enabled !== false;
			if (!isEnabled) {
				continue;
			}

			if (key.startsWith("mcp:")) {
				// New format: "mcp:<configId>" key with { enabled: true }
				mcpConfigIds.push(key.slice(4));
			} else if (
				value &&
				typeof value === "object" &&
				"connectionId" in value
			) {
				// Legacy format: { "tool-name": { connectionId: "<mcp-config-id>" } }
				const connectionId = (value as { connectionId: unknown })
					.connectionId;
				if (
					typeof connectionId === "string" &&
					connectionId.length > 0
				) {
					mcpConfigIds.push(connectionId);
				}
			} else {
				const mappedToolIds = BUILT_IN_TO_FABRIC_TOOLS[key];
				if (mappedToolIds) {
					enabledFabricToolIds.push(...mappedToolIds);
				}
				if (key === "project-context") {
					const pid = (value as Record<string, unknown>).projectId;
					if (typeof pid === "string" && pid.length > 0) {
						boundProjectId = pid;
					}
				}
			}
		}

		return {
			mcpConfigIds,
			enabledFabricToolIds: [...new Set(enabledFabricToolIds)],
			boundProjectId,
		};
	}, [agentInstance]);

	// Research is a task for this chat only. A saved transport preference
	// must never silently turn a new question into a research job.
	useEffect(() => {
		setDeepResearchEnabled(
			modeFromUrl === "research" && !instanceIdFromUrl,
		);
	}, [modeFromUrl, instanceIdFromUrl]);

	// Share one request across the page, drawer and panel. Deep links and
	// instance-backed chats take precedence over saved choices.
	const queryClient = useQueryClient();
	const persistedPrefsQuery = useQuery({
		// Shared cache key with `OrchestratorConfigPanel` (the Loom settings
		// drawer) — both observers want the SAME procedure response, so they
		// must share one cache entry. Without this, the panel's `useQuery`
		// fires its own `orchestratorPreferences.get` request on mount even
		// though the SSR `initialData` below already has the value. With a
		// shared key, the SSR-seeded entry is fresh for both observers and
		// no client-side fetch fires.
		// org in the key: preferences are per (user × org). Must match the
		// OrchestratorConfigPanel key exactly so both observers still share one
		// cache entry within an org, while a workspace switch (org changes) no
		// longer serves the previous org's settings.
		queryKey: orchestratorPreferencesQueryKey(organizationId),
		enabled: Boolean(organizationId),
		queryFn: async () =>
			orpcClient.users.orchestratorPreferences.get({
				organizationId: organizationId ?? undefined,
			}),
		// Share server-loaded preferences with the drawer and workspace panel.
		initialData: initialPreferences ?? undefined,
		staleTime: Number.POSITIVE_INFINITY,
		refetchOnMount: false,
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
		retry: 1,
	});

	const loomPrefsHydratedRef = useRef(false);
	const [loomPrefsHydrated, setLoomPrefsHydrated] = useState(false);
	useEffect(() => {
		if (loomPrefsHydratedRef.current) {
			return;
		}
		const data = persistedPrefsQuery.data;
		if (!data) {
			if (persistedPrefsQuery.isError) {
				loomPrefsHydratedRef.current = true;
				setLoomPrefsHydrated(true);
			}
			return;
		}
		// Deep link / instance-backed chat overrides persisted prefs — see
		// the comment block above and the matching useEffect below.
		const hasModeOverride =
			Boolean(conversationIdFromUrl) ||
			modeFromUrl === "research" ||
			(modeFromUrl === "agent" && Boolean(instanceIdFromUrl));
		if (!hasModeOverride && data.exists) {
			// Closed-set check — coercion already happened in the query
			// layer, but defending against a future schema drift here is
			// cheap and keeps the picker from landing on `undefined`.
			if (
				data.reasoningMode === "lite" ||
				data.reasoningMode === "balanced" ||
				data.reasoningMode === "deep" ||
				data.reasoningMode === "planner"
			) {
				setReasoningMode(data.reasoningMode);
			}
		}
		loomPrefsHydratedRef.current = true;
		setLoomPrefsHydrated(true);
	}, [
		persistedPrefsQuery.data,
		persistedPrefsQuery.isError,
		conversationIdFromUrl,
		modeFromUrl,
		instanceIdFromUrl,
	]);

	const persistLoomPrefsMutation = useMutation({
		scope: { id: `stella-options-${organizationId}` },
		mutationFn: async (input: {
			organizationId: string;
			reasoningMode: ReasoningMode;
		}) => orpcClient.users.orchestratorPreferences.update(input),
		// A failed initial read has no cached settings to update optimistically.
		// Populate that entry only, without reverting any subsequent selection.
		onSuccess: (saved, { organizationId: owner }) => {
			if (!saved) {
				return;
			}
			const key = orchestratorPreferencesQueryKey(owner);
			if (queryClient.getQueryData(key) === undefined) {
				queryClient.setQueryData(key, { ...saved, exists: true });
			}
		},
		// Fire-and-forget — write failures must NEVER surface to the user
		// (matches Nexus chat-agent-selection persistence in CopilotPage and
		// the existing `OrchestratorConfigPanel` sync behavior). The user's
		// click already updated the local React state; if the server write
		// fails, the next reload simply rehydrates the previous persisted
		// value.
		onError: (err) => {
			// eslint-disable-next-line no-console -- intentional dev signal
			console.warn("[FabricAI] Loom prefs persist failed", err);
		},
	});

	// Orchestrator activity state for sidebar display
	const [orchestratorActivity, setOrchestratorActivity] =
		useState<OrchestratorActivityState>({
			isActive: false,
			currentStage: "idle",
			toolCalls: [],
		});

	// Persist only explicit choices. Opening history, following a link and
	// hydrating preferences must never change a user's default.
	const saveReasoning = (reasoningMode: ReasoningMode) => {
		if (!organizationId || effectiveInstanceId) {
			return;
		}
		queryClient.setQueryData(
			orchestratorPreferencesQueryKey(organizationId),
			(previous: typeof persistedPrefsQuery.data) =>
				previous && { ...previous, reasoningMode, exists: true },
		);
		persistLoomPrefsMutation.mutate({ reasoningMode, organizationId });
	};
	const resetChatOptions = () => {
		setDeepResearchEnabled(false);
		setReasoningMode(persistedPrefsQuery.data?.reasoningMode ?? "balanced");
	};

	// Update URL when conversation changes
	const updateUrlWithConversation = useCallback(
		(convId: string | null, task?: "research") => {
			// Chat selection is client state. Commit it before the composer
			// changes so an immediate reload cannot reopen the previous task.
			const url = new URL(window.location.href);
			const params = url.searchParams;
			if (convId) {
				params.set("c", convId);
			} else {
				params.delete("c");
				if (task === "research") {
					params.set("mode", "research");
				} else if (params.get("mode") === "research") {
					params.delete("mode");
				}
			}
			window.history.replaceState(null, "", url.href);
		},
		[],
	);

	const breadcrumbItems = [
		...(organizationSlug
			? [
					{
						label: organizationName ?? "Organization",
						href: basePath,
					},
				]
			: []),
		{
			label: "AI Agents",
			href: `${basePath}/agents`,
		},
		...(agentInstance
			? [
					{
						label: "My Agents",
						href: `${basePath}/agent-templates/agents`,
					},
					{ label: agentInstance.name },
				]
			: [{ label: "Stella" }]),
	];

	return (
		<div
			className={cn(
				"fixed inset-y-0 right-0 top-16 left-0 md:top-0",
				shellDockOffsetClass(
					isFullscreen ? !isRailExpanded : sidebarCollapsed,
				),
				"bg-background flex flex-col",
			)}
		>
			{/* Breadcrumbs - hidden on mobile, shown from sm up */}
			<div
				className={cn(
					"hidden h-12 shrink-0 items-center justify-between border-b bg-transparent px-4 md:px-6",
					!isFullscreen && "sm:flex",
				)}
			>
				<PageBreadcrumbs items={breadcrumbItems} />
			</div>

			{/* Content - Full height */}
			<div className="min-h-0 flex-1 max-xl:[main:has([data-stella-setup])_&]:pb-14">
				<AgentErrorBoundary>
					<FabricChatContent
						key={JSON.stringify([
							user?.id ?? null,
							organizationId ?? null,
						])}
						organizationId={organizationId ?? undefined}
						userId={user?.id}
						basePath={basePath}
						reasoningMode={reasoningMode}
						setReasoningMode={setReasoningMode}
						deepResearchEnabled={deepResearchEnabled}
						onResearchChange={(enabled) => {
							setDeepResearchEnabled(enabled);
							if (!conversationIdFromUrl) {
								updateUrlWithConversation(
									null,
									enabled ? "research" : undefined,
								);
							}
						}}
						sidebarOpen={sidebarOpen}
						isFullscreen={isFullscreen}
						onToggleFullscreen={toggleFullscreen}
						setSidebarOpen={setSidebarOpen}
						activeTab={activeTab}
						setActiveTab={setActiveTab}
						loomPrefsHydrated={loomPrefsHydrated}
						saveReasoning={saveReasoning}
						resetChatOptions={resetChatOptions}
						conversationIdFromUrl={conversationIdFromUrl}
						onConversationChange={updateUrlWithConversation}
						orchestratorActivity={orchestratorActivity}
						setOrchestratorActivity={setOrchestratorActivity}
						systemPrompt={instanceSystemPrompt}
						instanceId={effectiveInstanceId ?? undefined}
						agentInstanceName={agentInstance?.name}
						agentInstanceDescription={
							agentInstance?.description ?? undefined
						}
						instanceToolConfig={instanceToolConfig}
						isInstanceLoading={
							Boolean(effectiveInstanceId) && isInstanceLoading
						}
						contextLaunch={{
							projectId: contextProjectId,
							projectName: contextProjectName,
							storyId: contextStoryId,
							storyIdentifier: contextStoryIdentifier,
							storyTitle: contextStoryTitle,
							taskId: contextTaskId,
							taskIdentifier: contextTaskIdentifier,
							taskTitle: contextTaskTitle,
							prompt: contextPrompt,
						}}
						onInstanceIdRestored={setRestoredInstanceId}
					/>
				</AgentErrorBoundary>
			</div>
		</div>
	);
}

interface FabricChatContentProps {
	userId?: string;
	organizationId?: string;
	basePath: string;
	reasoningMode: ReasoningMode;
	setReasoningMode: (mode: ReasoningMode) => void;
	deepResearchEnabled: boolean;
	onResearchChange: (enabled: boolean) => void;
	sidebarOpen: boolean;
	/** Whether the chat currently fills the viewport. */
	isFullscreen: boolean;
	/** Enter or leave full-screen chat. */
	onToggleFullscreen: () => void;
	setSidebarOpen: (open: boolean) => void;
	activeTab: TabType;
	setActiveTab: (tab: TabType) => void;
	loomPrefsHydrated: boolean;
	saveReasoning: (reasoning: ReasoningMode) => void;
	resetChatOptions: () => void;
	conversationIdFromUrl: string | null;
	onConversationChange: (convId: string | null, task?: "research") => void;
	orchestratorActivity: OrchestratorActivityState;
	setOrchestratorActivity: (activity: OrchestratorActivityState) => void;
	// Agent template instance props
	systemPrompt?: string;
	instanceId?: string;
	agentInstanceName?: string;
	agentInstanceDescription?: string;
	isInstanceLoading: boolean;
	instanceToolConfig?: {
		mcpConfigIds: string[];
		enabledFabricToolIds: string[];
		boundProjectId?: string | null;
	};
	contextLaunch?: {
		projectId: string | null;
		projectName: string | null;
		storyId: string | null;
		storyIdentifier: string | null;
		storyTitle: string | null;
		taskId: string | null;
		taskIdentifier: string | null;
		taskTitle: string | null;
		prompt: string | null;
	};
	/** Callback to restore instanceId from conversation metadata */
	onInstanceIdRestored?: (instanceId: string | null) => void;
}

function FabricChatContent({
	userId,
	organizationId,
	basePath,
	reasoningMode,
	setReasoningMode,
	deepResearchEnabled: deepResearchTabSelected,
	onResearchChange,
	sidebarOpen,
	isFullscreen,
	onToggleFullscreen,
	setSidebarOpen,
	activeTab,
	setActiveTab,
	loomPrefsHydrated,
	saveReasoning,
	resetChatOptions,
	conversationIdFromUrl,
	onConversationChange,
	orchestratorActivity: _orchestratorActivity,
	setOrchestratorActivity,
	systemPrompt,
	instanceId,
	agentInstanceName,
	agentInstanceDescription,
	instanceToolConfig,
	isInstanceLoading,
	contextLaunch,
	onInstanceIdRestored,
}: FabricChatContentProps) {
	const [initialConversationId] = useState(conversationIdFromUrl);
	// Key to force remount of chat component when starting new chat
	// This ensures all state is completely reset
	const [chatInstanceKey, setChatInstanceKey] = useState(0);
	const [expandedFrameOrigin, dispatchFrameOrigin] = useReducer(
		expandedFrameOriginReducer,
		null,
	);
	const isAgentInstanceMode = Boolean(instanceId);
	// The engine the open conversation was created on — `null` for a new chat.
	// Recorded by the restore effect below and cleared with the conversation.
	const [conversationEngine, setConversationEngine] =
		useState<ChatEngine | null>(null);
	const chatEngine = resolveChatEngine({
		deepResearch: deepResearchTabSelected,
		conversationEngine,
		isAgentInstance: isAgentInstanceMode,
	});
	// The engine a chat of the reader's own starts on now, whatever conversation
	// is open: a chat continued from a shared conversation opens on this one.
	const readerEngine = resolveChatEngine({
		deepResearch: false,
		conversationEngine: null,
		isAgentInstance: isAgentInstanceMode,
	});
	// The chat last continued from a shared conversation. It records no engine
	// until its first turn, so it opens on the one it was continued on.
	const continuedChat = useRef<ContinuedChat | null>(null);
	const useOrchestrator = chatEngine === "orchestrator";
	const deepResearchEnabled = chatEngine === "research";
	// Whether the mounted Direct / Orchestrator chat has a turn in flight.
	// Changing chat options is blocked during a turn because it can change
	// which engine is mounted, and the reply would go with it (#2040).
	const [isChatStreaming, setIsChatStreaming] = useState(false);
	// A remount starts idle; an unmounting chat never reports its own stop.
	useEffect(() => {
		setIsChatStreaming(false);
	}, [chatInstanceKey, chatEngine]);

	// Map UI reasoning mode to workflow reasoning effort
	const researchReasoningEffort = useMemo(():
		| "none"
		| "light"
		| "medium"
		| "high" => {
		switch (reasoningMode) {
			case "lite":
				return "none";
			case "balanced":
				return "medium";
			case "deep":
			case "planner":
				return "high";
		}
	}, [reasoningMode]);

	// Session-level selected templates that persist across new conversations (remounts)
	const [sessionTemplates, setSessionTemplates] = useState<
		MentionableTemplate[]
	>([]);

	// Token usage state for Context component in header
	const [tokenUsage, setTokenUsage] = useState<{
		inputTokens: number;
		outputTokens: number;
		totalTokens: number;
		reasoningTokens?: number;
		cachedInputTokens?: number;
		maxTokens: number;
		modelId?: string;
		modelLabel?: string;
	}>({
		inputTokens: 0,
		outputTokens: 0,
		totalTokens: 0,
		maxTokens: 128000,
	});

	// State for completed plans (shown collapsed in sidebar)
	const [_completedPlans, setCompletedPlans] = useState<
		CompletedPlanDisplay[]
	>([]);
	const [_collapsedPlans, setCollapsedPlans] = useState<Set<string>>(
		new Set(),
	);
	const lastActivityStateRef = useRef<{
		wasActive: boolean;
		planId?: string;
	}>({ wasActive: false });

	// Toggle plan collapse state
	const _togglePlanCollapse = useCallback((planId: string) => {
		setCollapsedPlans((prev) => {
			const next = new Set(prev);
			if (next.has(planId)) {
				next.delete(planId);
			} else {
				next.add(planId);
			}
			return next;
		});
	}, []);

	// Memoized callback for activity changes from Temporal orchestrator
	const handleTemporalActivityChange = useCallback(
		(activity: TemporalOrchestratorActivityState) => {
			const wasActive = lastActivityStateRef.current.wasActive;
			const lastPlanId = lastActivityStateRef.current.planId;

			// Convert TemporalOrchestratorActivityState to OrchestratorActivityState
			const planDisplay = activity.plan
				? {
						id: activity.plan.id,
						description: activity.plan.description,
						riskLevel: activity.plan.riskLevel,
						steps: activity.plan.steps.map((step) => ({
							id: step.id,
							description: step.description,
							status: step.status,
							order: step.order,
							riskLevel: step.riskLevel,
						})),
					}
				: undefined;

			// Detect transition from active to inactive (execution completed)
			// Save the completed plan to the history
			if (
				wasActive &&
				!activity.isActive &&
				planDisplay &&
				planDisplay.id !== lastPlanId
			) {
				const completedPlan: CompletedPlanDisplay = {
					id: planDisplay.id,
					description: planDisplay.description,
					plan: planDisplay,
					routingDecision: activity.routingDecision,
					completedAt: new Date(),
				};

				setCompletedPlans((prev) => {
					// Don't add duplicates
					if (prev.some((p) => p.id === planDisplay.id)) {
						return prev;
					}
					return [...prev, completedPlan];
				});

				// Auto-collapse the completed plan
				setCollapsedPlans((prev) => new Set([...prev, planDisplay.id]));
			}

			// Update tracking state
			lastActivityStateRef.current = {
				wasActive: activity.isActive,
				planId: planDisplay?.id,
			};

			setOrchestratorActivity({
				isActive: activity.isActive,
				currentStage: activity.currentPhase,
				routingDecision: activity.routingDecision,
				plan: planDisplay,
				completedSteps: activity.completedSteps,
				totalSteps: activity.totalSteps,
				currentStep: activity.currentStep
					? {
							id: activity.currentStep.id,
							description: activity.currentStep.description,
							status: activity.currentStep.status,
							order: activity.currentStep.order,
							riskLevel: activity.currentStep.riskLevel,
						}
					: undefined,
				toolCalls: [], // Temporal component manages tool calls internally
				pendingApproval: activity.pendingApproval,
			});
		},
		[setOrchestratorActivity, useOrchestrator],
	);

	// Conversation history
	const {
		conversations,
		isLoadingDetail,
		activeConversationId,
		activeConversation,
		selectConversation: selectConversationInternal,
		refetchList,
	} = useConversationHistory({
		organizationId,
		// Canonical RegisteredAgent.agentId. Migrated from legacy
		// "fabric-ai" alias — the Prisma migration in this PR also
		// updates existing AgentConversation rows so the filter
		// continues to surface the same history.
		agentId: FABRIC_AGENT_ID,
	});

	// Restore reasoning once per selection. A background metadata refresh
	// must not undo a choice the reader made during this chat.
	const restoredConversationIdRef = useRef<string | null>(null);
	useUrlConversationSync({
		urlConversationId: conversationIdFromUrl,
		activeConversationId,
		activeConversation,
		isLoadingDetail,
		selectConversation: selectConversationInternal,
		onConversationChange,
	});

	// Auto-switch mode based on conversation metadata when loading from history
	// Also restore documentChatId for uploaded documents
	useEffect(() => {
		if (
			activeConversation?.isOwn &&
			activeConversation.id === activeConversationId
		) {
			const restored = restoreFromConversationMetadata(
				activeConversation.metadata,
				continuedChat.current?.id === activeConversation.id
					? continuedChat.current.engine
					: undefined,
			);
			setConversationEngine(restored.engine);
			if (restoredConversationIdRef.current !== activeConversation.id) {
				restoredConversationIdRef.current = activeConversation.id;
				if (restored.reasoningMode) {
					setReasoningMode(restored.reasoningMode);
				}
			}
			// Restore documentChatId if it was saved with the conversation
			if (restored.documentChatId) {
				setDocumentChatId(restored.documentChatId);
			}
			// Restore or clear instanceId based on conversation metadata.
			// Always sync so switching between conversations (including two
			// different instance-backed ones) never leaves a stale value.
			// Safe to call unconditionally: onInstanceIdRestored sets
			// restoredInstanceId, and effectiveInstanceId = instanceIdFromUrl ||
			// restoredInstanceId, so a URL param always takes precedence.
			onInstanceIdRestored?.(restored.instanceId);
		} else {
			restoredConversationIdRef.current = null;
			onInstanceIdRestored?.(null);
		}
	}, [
		activeConversation,
		activeConversationId,
		setReasoningMode,
		onInstanceIdRestored,
	]);

	// Wrapper that also updates URL
	const selectConversation = useCallback(
		(convId: string | null, task?: "research") => {
			dispatchFrameOrigin({ type: "clear" });
			selectConversationInternal(convId);
			onConversationChange(convId, task);
		},
		[selectConversationInternal, onConversationChange],
	);

	// Pending project ID — selected before or after conversation creation
	// Works like workspace IDs: stored client-side and passed to the stream request.
	// Falls back to the agent's bound project (toolConnections["project-context"])
	// so opening an agent with a configured project pre-attaches it.
	const [pendingProjectId, setPendingProjectId] = useState<string | null>(
		contextLaunch?.projectId ?? instanceToolConfig?.boundProjectId ?? null,
	);

	// Deep Research. On the agent runtime a run is saved as a Research
	// conversation: opening one of the reader's own on the Research surface
	// shows its saved result (or its run, while it still goes).
	const researchConversationId =
		deepResearchEnabled &&
		activeConversation?.isOwn &&
		activeConversation.id === activeConversationId &&
		restoreFromConversationMetadata(activeConversation.metadata).mode ===
			"research"
			? activeConversation.id
			: null;
	const handleResearchConversationStarted = useCallback(
		(threadId: string) => {
			// Lock the engine now, not when the fetched conversation arrives.
			setConversationEngine("research");
			onConversationChange(threadId);
			refetchList();
		},
		[onConversationChange, refetchList],
	);
	const deepResearchStream = useResearchRunStream({
		templateSlug: "deep-researcher",
		organizationId: organizationId ?? undefined,
		reasoningEffort: researchReasoningEffort,
		executionMode: reasoningMode,
		projectId: pendingProjectId,
		conversationId: researchConversationId,
		onConversationStarted: handleResearchConversationStarted,
		onStopFailed: () => toast.message("Couldn't stop the research."),
	});

	// "New Research": leave the reopened conversation, if any, and start over.
	const handleNewResearch = useCallback(() => {
		selectConversation(null, "research");
		onResearchChange(true);
		deepResearchStream.reset();
	}, [selectConversation, onResearchChange, deepResearchStream.reset]);

	const handleContinuedChat = useCallback(
		(chat: ContinuedChat) => {
			continuedChat.current = chat;
			selectConversation(chat.id);
		},
		[selectConversation],
	);

	// A conversation deleted from the history lets go of the one that is open.
	const handleConversationDeleted = useCallback(
		(deletedId: string) => {
			if (deletedId === activeConversationId) {
				selectConversation(null);
			}
		},
		[activeConversationId, selectConversation],
	);

	useSavedAgentUnavailableNotice({
		organizationId,
		enabled: true,
	});
	// Multi-agent turns are offered on this page only (not the drawer).
	const multiAgentOffered = useMultiAgentOffered(organizationId);

	// The landing offers the last conversation with a Resume link, but only
	// while nothing is open: once a conversation is active the landing is gone.
	const recentConversation = useMemo(() => {
		if (activeConversationId || conversations.length === 0) {
			return null;
		}
		const latest = conversations.reduce((best, conv) =>
			new Date(conv.updatedAt) > new Date(best.updatedAt) ? conv : best,
		);
		return {
			id: latest.id,
			title: latest.title,
			updatedAt: latest.updatedAt,
		};
	}, [activeConversationId, conversations]);

	const engineLockedToConversation =
		Boolean(activeConversationId) || isAgentInstanceMode;

	// The Agents tab configures which specialists the orchestrator may plan
	// with and delegate to, so Direct has nothing to put in it — and the panel
	// rendered a blank deck there rather than saying so. Offer the tab only
	// where it means something.
	const tabs: { id: TabType; icon: LucideIcon; label: string }[] = [
		{ id: "history", icon: History, label: "History" },
		...(useOrchestrator
			? [
					{
						id: "agents" as TabType,
						icon: Settings2,
						label: "Agents",
					},
				]
			: []),
		{ id: "tools", icon: Wrench, label: "Tools" },
		{ id: "workspace", icon: FolderOpen, label: "Files" },
		{ id: "projects", icon: FolderKanban, label: "Projects" },
		{ id: "frames", icon: LayoutGrid, label: "Frames" },
	];

	// Leaving Orchestrator while the (now hidden) Agents tab is active would
	// otherwise leave the deck showing nothing at all.
	useEffect(() => {
		if (!useOrchestrator && activeTab === "agents") {
			setActiveTab("tools");
		}
	}, [useOrchestrator, activeTab]);

	// Workspace files hook
	const {
		files: workspaceFiles,
		isLoading: isLoadingWorkspace,
		refetch: refetchWorkspace,
		createFile: createWorkspaceFile,
		deleteFile: deleteWorkspaceFile,
	} = useWorkspaceFiles({
		conversationId: activeConversationId,
		organizationId,
	});

	// Orchestrator config hook - for agent, MCP, workspace, Fabric tool, and integration toggles
	const {
		enabledAgentIds,
		enabledMcpConfigIds,
		enabledWorkspaceIds,
		enabledFabricToolIds,
		enabledIntegrationIds,
		prioritizedToolIds,
		prioritizedAgentIds,
		prioritizedMcpConfigIds,
		prioritizedIntegrationIds,
		handleAgentToggle,
		handleMcpToggle,
		handleWorkspaceToggle,
		handleFabricToolToggle,
		handleIntegrationToggle,
		handleAgentPrioritize,
		handleMcpPrioritize,
		handleToolPrioritize,
		handleIntegrationPrioritize,
		handleEnableAllAgents,
		handleDisableAllAgents,
		handleEnableAllMcp,
		handleDisableAllMcp,
		handleEnableAllFabricTools,
		handleDisableAllFabricTools,
		handleEnableAllIntegrations,
		handleDisableAllIntegrations,
		handleClearAllPrioritized,
	} = useOrchestratorConfig(organizationId, userId);

	// When an agent template instance has toolConnections with MCP configs,
	// override the orchestrator's MCP config IDs with the instance's configured MCP servers.
	// IMPORTANT: Only override if the instance actually has MCP configs.
	// An empty array [] means "explicitly disabled" downstream, so we must fall through
	// to the user's sidebar selection (null = all tools) when the template has none.
	const effectiveMcpConfigIds =
		instanceToolConfig && instanceToolConfig.mcpConfigIds.length > 0
			? instanceToolConfig.mcpConfigIds
			: enabledMcpConfigIds;
	const effectivePrioritizedMcpConfigIds =
		instanceToolConfig && instanceToolConfig.mcpConfigIds.length > 0
			? instanceToolConfig.mcpConfigIds
			: prioritizedMcpConfigIds;
	const effectiveFabricToolIds =
		instanceToolConfig && instanceToolConfig.enabledFabricToolIds.length > 0
			? instanceToolConfig.enabledFabricToolIds
			: enabledFabricToolIds;

	const prioritizableTools = useMemo(
		() => prioritizedToolIds.filter((id) => id !== "search_fabric_context"),
		[prioritizedToolIds],
	);

	const [selectedWorkspaceFile, setSelectedWorkspaceFile] =
		useState<WorkspaceFile | null>(null);

	// Document chat ID state - tracks the AiChat where uploaded documents are stored
	// This is separate from the AgentConversation ID
	const [documentChatId, setDocumentChatId] = useState<string | null>(null);

	// Apply the agent's bound project once it loads — agentInstance is fetched
	// async, so the useState initializer above usually misses it on first render.
	// Only fill in when the user hasn't selected a project and there's no URL override.
	const boundProjectId = instanceToolConfig?.boundProjectId ?? null;
	useEffect(() => {
		if (boundProjectId && !contextLaunch?.projectId && !pendingProjectId) {
			setPendingProjectId(boundProjectId);
		}
		// Intentionally only react to boundProjectId changes — re-running on
		// pendingProjectId would clobber the user's own project selection.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [boundProjectId]);

	// Expand from the ⌘J drawer (#2040): take the draft, files and project it
	// left for this page, once, when this page opened the conversation it was
	// written for. The chat reads its draft and files only on mount, so it
	// is remounted to receive them.
	const launcher = useOptionalFabricAgentLauncher();
	const pendingExpandHandoff = launcher?.pendingExpandHandoff ?? null;
	const clearExpandHandoff = launcher?.clearExpandHandoff;
	const [expandHandoff, setExpandHandoff] = useState<ExpandHandoff | null>(
		null,
	);
	useEffect(() => {
		if (
			!isExpandHandoffFor(
				pendingExpandHandoff,
				conversationIdFromUrl,
				Date.now(),
			)
		) {
			return;
		}
		clearExpandHandoff?.();
		setExpandHandoff(pendingExpandHandoff);
		dispatchFrameOrigin({ type: "handoff", handoff: pendingExpandHandoff });
		if (
			pendingExpandHandoff.projectId ||
			pendingExpandHandoff.frameLaunchContext
		) {
			setPendingProjectId(pendingExpandHandoff.projectId);
		}
		setChatInstanceKey((prev) => prev + 1);
	}, [pendingExpandHandoff, conversationIdFromUrl, clearExpandHandoff]);
	// Delivered to the one chat it was taken for: dropped as soon as the page
	// moves to another conversation (or a new one), which then starts empty.
	const handoffForChat =
		expandHandoff &&
		expandHandoff.conversationId === (conversationIdFromUrl ?? null)
			? expandHandoff
			: null;
	useEffect(() => {
		if (
			expandHandoff &&
			expandHandoff.conversationId !== (conversationIdFromUrl ?? null)
		) {
			setExpandHandoff(null);
		}
	}, [expandHandoff, conversationIdFromUrl]);
	const frameLaunchContext = expandedFrameContextFor(
		expandedFrameOrigin,
		conversationIdFromUrl,
		pendingProjectId,
	);
	useEffect(() => {
		if (expandedFrameOrigin) {
			dispatchFrameOrigin({
				type: "location",
				conversationId: conversationIdFromUrl,
				projectId: pendingProjectId,
			});
		}
	}, [expandedFrameOrigin, conversationIdFromUrl, pendingProjectId]);

	// The pill reads `pendingProjectId`, which a Direct thread never fills
	// from its stored attachment. Restore it from the open conversation's
	// project — once per conversation, so removing the project afterwards
	// (#2040) is not undone by the refetch. A restored project belongs to
	// its conversation: moving to another one, or to a new chat, drops it
	// again, while a project the user picked stays selected as before.
	const { data: activeConversationProject } = useQuery({
		...orpc.projects.conversations.getProject.queryOptions({
			input: {
				conversationId: activeConversationId ?? "",
				organizationId: organizationId ?? null,
			},
		}),
		enabled: Boolean(activeConversationId),
	});
	const handleProjectRemove = useCallback(() => {
		dispatchFrameOrigin({ type: "clear" });
		setPendingProjectId(null);
	}, []);
	const pendingProjectIdRef = useRef(pendingProjectId);
	pendingProjectIdRef.current = pendingProjectId;
	const restoredProjectIdRef = useRef<string | null>(null);
	const projectRestoredForConversationRef = useRef<string | null>(null);
	const applyPendingProject = useCallback(
		(next: { pending: string | null; restored: string | null }) => {
			restoredProjectIdRef.current = next.restored;
			if (next.pending !== pendingProjectIdRef.current) {
				setPendingProjectId(next.pending);
			}
		},
		[],
	);
	useEffect(() => {
		if (!activeConversationId || !activeConversationProject) {
			return;
		}
		if (
			projectRestoredForConversationRef.current === activeConversationId
		) {
			return;
		}
		projectRestoredForConversationRef.current = activeConversationId;
		applyPendingProject(
			pendingProjectOnOpen(
				{
					pending: pendingProjectIdRef.current,
					restored: restoredProjectIdRef.current,
				},
				activeConversationProject.project?.id ?? null,
			),
		);
	}, [activeConversationId, activeConversationProject, applyPendingProject]);
	const defaultProjectId =
		contextLaunch?.projectId ?? instanceToolConfig?.boundProjectId ?? null;
	useEffect(() => {
		if (activeConversationId) {
			return;
		}
		projectRestoredForConversationRef.current = null;
		applyPendingProject(
			pendingProjectOnNewChat(
				{
					pending: pendingProjectIdRef.current,
					restored: restoredProjectIdRef.current,
				},
				defaultProjectId,
			),
		);
		// Keyed on leaving a conversation only; the default is read as it
		// stands at that moment.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [activeConversationId, applyPendingProject]);

	// Convert enabledWorkspaceIds array to Set for compatibility with existing components
	const pendingWorkspaceIds = useMemo(
		() => new Set(enabledWorkspaceIds),
		[enabledWorkspaceIds],
	);
	const setPendingWorkspaceIds = useCallback(
		(idsOrUpdater: Set<string> | ((prev: Set<string>) => Set<string>)) => {
			// Handle both direct Set and updater function
			const newIds =
				typeof idsOrUpdater === "function"
					? idsOrUpdater(new Set(enabledWorkspaceIds))
					: idsOrUpdater;

			// Sync changes with the persisted hook
			const currentSet = new Set(enabledWorkspaceIds);

			// Find added IDs
			for (const id of newIds) {
				if (!currentSet.has(id)) {
					handleWorkspaceToggle(id, true);
				}
			}

			// Find removed IDs
			for (const id of currentSet) {
				if (!newIds.has(id)) {
					handleWorkspaceToggle(id, false);
				}
			}
		},
		[enabledWorkspaceIds, handleWorkspaceToggle],
	);

	const queryClient = useQueryClient();
	const instanceIdForWorkspaceContext =
		typeof window !== "undefined"
			? new URLSearchParams(window.location.search).get("instanceId")
			: null;
	const { data: currentInstanceData } = useQuery({
		queryKey: [
			"agentTemplates",
			"instances",
			"get",
			instanceIdForWorkspaceContext,
			organizationId,
			"workspace-context",
		],
		queryFn: async () => {
			if (!instanceIdForWorkspaceContext) {
				return null;
			}
			return await orpcClient.agentTemplates.instances.get({
				id: instanceIdForWorkspaceContext,
				organizationId: organizationId ?? undefined,
			});
		},
		enabled: !!instanceIdForWorkspaceContext,
	});
	const resolvedAgentStarterMessages = useMemo(() => {
		const value = (currentInstanceData?.instance as any)?.customInstructions
			?.starterMessages;
		return Array.isArray(value)
			? (
					value as Array<{
						label: string;
						emoji?: string;
						prompt: string;
					}>
				).map((message) => ({
					...message,
					emoji: message.emoji ?? "",
				}))
			: [];
	}, [currentInstanceData]);
	const resolvedAgentWorkspaceIds = useMemo(
		() =>
			Array.isArray((currentInstanceData?.instance as any)?.workspaceIds)
				? (((currentInstanceData?.instance as any)
						?.workspaceIds as string[]) ?? [])
				: [],
		[currentInstanceData],
	);
	const resolvedAgentDocumentIds = useMemo(() => {
		const filters = (
			(currentInstanceData?.instance as any)?.customInstructions as
				| Record<string, unknown>
				| undefined
		)?.knowledgeFilters;
		if (!Array.isArray(filters)) {
			return [];
		}
		return Array.from(
			new Set(
				filters.flatMap((filter) =>
					Array.isArray(
						(filter as { documentIds?: unknown }).documentIds,
					)
						? ((filter as { documentIds: string[] }).documentIds ??
							[])
						: [],
				),
			),
		);
	}, [currentInstanceData]);

	// Compute effective workspace IDs for RAG retrieval
	// Always use user's global workspace preferences (like MCP/agents/tools)
	// This ensures workspace settings persist across all threads consistently
	const effectiveWorkspaceIds = useMemo(() => {
		if (resolvedAgentWorkspaceIds.length > 0) {
			return resolvedAgentWorkspaceIds;
		}
		return Array.from(pendingWorkspaceIds);
	}, [resolvedAgentWorkspaceIds, pendingWorkspaceIds]);

	// Query for uploaded documents with optimized polling
	// Uses exponential backoff: 2s -> 3s -> 5s to reduce network overhead
	const documentsQuery = useQuery({
		queryKey: ["ai", "documents", "list", { chatId: documentChatId }],
		queryFn: async () => {
			if (!documentChatId) {
				return { documents: [] };
			}
			return await orpcClient.ai.documents.list({
				chatId: documentChatId,
			});
		},
		enabled: !!documentChatId,
		// Optimized polling with backoff based on fetch count
		refetchInterval: (query) => {
			const data = query.state.data;
			if (!data?.documents) {
				return false;
			}
			const hasPending = data.documents.some(
				(d) => d.status === "PENDING" || d.status === "PROCESSING",
			);
			if (!hasPending) {
				return false;
			}
			// Exponential backoff: 2s for first 3 polls, then 5s
			const fetchCount = query.state.dataUpdateCount;
			return fetchCount < 3 ? 2000 : 5000;
		},
	});

	// Convert uploaded documents to WorkspaceFile format and combine with workspace files
	// This makes documents appear as a folder INSIDE the workspace, not as a separate section above it
	const combinedWorkspaceFiles = useMemo((): WorkspaceFile[] => {
		const documents = documentsQuery.data?.documents || [];

		// If there are no documents, just return workspace files
		if (documents.length === 0) {
			return workspaceFiles;
		}

		// Convert documents to WorkspaceFile format
		const documentFiles: WorkspaceFile[] = documents.map((doc) => ({
			id: `doc-${doc.id}`,
			name: doc.filename,
			path: `uploads/${doc.filename}`,
			type: "file" as const,
			extension: doc.filename.split(".").pop() || "",
			fileType: "DOCUMENT",
			size: doc.size,
			// Add status indicator to the name if processing
			...(doc.status !== "READY" && {
				name: `${doc.filename} (${doc.status === "PROCESSING" ? "Processing..." : doc.status === "PENDING" ? "Queued" : "Failed"})`,
			}),
		}));

		// Create an "Uploaded Documents" folder containing the documents
		const uploadsFolder: WorkspaceFile = {
			id: "uploads-folder",
			name: "Uploaded Documents",
			path: "uploads",
			type: "folder",
			children: documentFiles,
		};

		// Return uploads folder first, then workspace files
		return [uploadsFolder, ...workspaceFiles];
	}, [documentsQuery.data?.documents, workspaceFiles]);

	// Handle document chat creation - auto-switch to Files tab
	const handleDocumentChatCreated = useCallback(
		(chatId: string) => {
			setDocumentChatId(chatId);
			setActiveTab("workspace"); // Switch to Files tab
			// Invalidate documents query to refresh
			queryClient.invalidateQueries({
				queryKey: ["ai", "documents", "list", { chatId }],
			});
		},
		[setActiveTab, queryClient],
	);

	// Reset document chat ID and deep research state when starting a new conversation
	useEffect(() => {
		if (activeConversationId === null) {
			setDocumentChatId(null);
			setConversationEngine(null);
			deepResearchStream.reset();
		}
	}, [activeConversationId, deepResearchStream.reset]);

	// Note: We no longer attach workspaces per-conversation.
	// Workspace settings are now global user preferences (like MCP/agents/tools)
	// that persist across all threads.

	// Resizable sidebar state
	const MIN_SIDEBAR_WIDTH = 240;
	const MAX_SIDEBAR_WIDTH = 440;
	const DEFAULT_SIDEBAR_WIDTH = 304;

	// Start with default width to avoid hydration mismatch
	const [sidebarWidth, setSidebarWidth] = useState(DEFAULT_SIDEBAR_WIDTH);
	const [isResizing, setIsResizing] = useState(false);
	const [viewportWidth, setViewportWidth] = useState(1440);
	const sidebarRef = useRef<HTMLDivElement>(null);

	// Load saved width from localStorage after hydration
	useEffect(() => {
		setViewportWidth(window.innerWidth);

		const saved = localStorage.getItem("fabric-ai-sidebar-width");
		if (saved) {
			const width = Number.parseInt(saved, 10);
			if (width >= MIN_SIDEBAR_WIDTH && width <= MAX_SIDEBAR_WIDTH) {
				setSidebarWidth(Math.max(width, DEFAULT_SIDEBAR_WIDTH));
			}
		}
	}, []);

	useEffect(() => {
		const handleResize = () => {
			setViewportWidth(window.innerWidth);
		};

		window.addEventListener("resize", handleResize);
		return () => {
			window.removeEventListener("resize", handleResize);
		};
	}, []);

	const isCompactViewport = viewportWidth < 1180;
	const isMobileViewport = viewportWidth < 768;
	const effectiveSidebarWidth = useMemo(() => {
		if (!sidebarOpen) {
			return 40;
		}

		if (isMobileViewport) {
			return Math.min(
				sidebarWidth,
				Math.max(MIN_SIDEBAR_WIDTH, viewportWidth - 24),
			);
		}

		if (isCompactViewport) {
			return Math.min(
				sidebarWidth,
				Math.max(340, Math.floor(viewportWidth * 0.43)),
			);
		}

		return sidebarWidth;
	}, [
		isCompactViewport,
		isMobileViewport,
		sidebarOpen,
		sidebarWidth,
		viewportWidth,
	]);
	const deckStyle: CSSProperties & { "--control-deck-width": string } = {
		"--control-deck-width": `${effectiveSidebarWidth}px`,
	};

	// Handle resize drag
	const handleMouseDown = useCallback(
		(e: React.MouseEvent) => {
			e.preventDefault();
			if (isCompactViewport) {
				return;
			}
			setIsResizing(true);
		},
		[isCompactViewport],
	);

	useEffect(() => {
		const handleMouseMove = (e: MouseEvent) => {
			if (!isResizing) {
				return;
			}

			const newWidth = e.clientX;
			const resizeMaxWidth = Math.min(
				MAX_SIDEBAR_WIDTH,
				Math.max(MIN_SIDEBAR_WIDTH, viewportWidth - 320),
			);
			if (newWidth >= MIN_SIDEBAR_WIDTH && newWidth <= resizeMaxWidth) {
				setSidebarWidth(newWidth);
			}
		};

		const handleMouseUp = () => {
			if (isResizing) {
				setIsResizing(false);
				// Save to localStorage
				localStorage.setItem(
					"fabric-ai-sidebar-width",
					sidebarWidth.toString(),
				);
			}
		};

		if (isResizing) {
			document.addEventListener("mousemove", handleMouseMove);
			document.addEventListener("mouseup", handleMouseUp);
			// Prevent text selection while dragging
			document.body.style.userSelect = "none";
			document.body.style.cursor = "col-resize";
		}

		return () => {
			document.removeEventListener("mousemove", handleMouseMove);
			document.removeEventListener("mouseup", handleMouseUp);
			document.body.style.userSelect = "";
			document.body.style.cursor = "";
		};
	}, [isResizing, sidebarWidth, viewportWidth]);

	// Start a fresh conversation.
	const handleNewChat = () => {
		selectConversation(null);
		setOrchestratorActivity({
			isActive: false,
			currentStage: "idle",
			toolCalls: [],
		});
		setCompletedPlans([]);
		setCollapsedPlans(new Set());
		resetChatOptions();
		setConversationEngine(null);
		setExpandHandoff(null);
		dispatchFrameOrigin({ type: "clear" });
		deepResearchStream.reset();
		setActiveTab("history");
		handleClearAllPrioritized();
		setChatInstanceKey((prev) => prev + 1);
	};

	const crossProject = useCrossProjectDraftSession(
		organizationId ?? null,
		JSON.stringify([
			conversationIdFromUrl,
			activeConversationId,
			chatInstanceKey,
			instanceId,
		]),
	);
	const crossProjectScope = useRef(crossProject.scope);
	crossProjectScope.current = crossProject.scope;
	const restorePending =
		isInstanceLoading ||
		isInitialChatRestorePending({
			initialId: initialConversationId,
			requestedId: conversationIdFromUrl,
			conversation: activeConversation,
			engineReady: conversationEngine !== null,
		});
	const canAttachCrossProject =
		!restorePending &&
		(!activeConversationId || activeConversation?.isOwn === true) &&
		!instanceToolConfig?.boundProjectId;
	const showCrossProjectInPanel = sidebarOpen && activeTab === "projects";
	const picker = canAttachCrossProject && (
		<CrossProjectAttachmentPicker
			session={crossProject}
			disabled={isChatStreaming || deepResearchStream.isLoading}
			onUseSingleProject={async (projectId) => {
				if (activeConversationId) {
					await orpcClient.projects.conversations.attach({
						conversationId: activeConversationId,
						projectId,
						organizationId: organizationId ?? null,
					});
					void queryClient.invalidateQueries({
						queryKey: ["projects", "conversations", "getProject"],
					});
				}
				if (crossProjectScope.current === crossProject.scope) {
					dispatchFrameOrigin({ type: "clear" });
					setPendingProjectId(projectId);
				}
			}}
		/>
	);

	return (
		<div className="flex h-full bg-background">
			{sidebarOpen && isCompactViewport && (
				<button
					type="button"
					aria-label="Close workspace panel"
					className="absolute inset-0 z-10 bg-background/55 backdrop-blur-[2px]"
					onClick={() => setSidebarOpen(false)}
				/>
			)}

			{sidebarOpen && (
				<div
					ref={sidebarRef}
					style={deckStyle}
					className={cn(
						deckLayout.deck,
						sidebarOpen && deckLayout.open,
						sidebarOpen &&
							isMobileViewport &&
							deckLayout.mobileOpen,
						sidebarOpen ? "overflow-visible" : "overflow-hidden",
						!isCompactViewport && !sidebarOpen && "border-r-0",
						"transition-[width,min-width,max-width] duration-200 ease-out",
					)}
				>
					<div
						className={cn(
							deckLayout.panel,
							"h-full min-w-0 flex-1 flex-col border-r border-border bg-sidebar",
						)}
					>
						<div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border px-3">
							<Select
								value={activeTab}
								onValueChange={(value) =>
									setActiveTab(value as TabType)
								}
							>
								<SelectTrigger
									aria-label="Workspace section"
									className="h-8 w-auto gap-2 border-0 bg-transparent px-1 font-medium shadow-none"
								>
									<SelectValue />
								</SelectTrigger>
								<SelectContent align="start">
									{tabs.map((tab) => (
										<SelectItem key={tab.id} value={tab.id}>
											<span className="flex items-center gap-2">
												<tab.icon
													className="size-4 text-muted-foreground"
													aria-hidden
												/>
												{tab.label}
											</span>
										</SelectItem>
									))}
								</SelectContent>
							</Select>
							<Button
								variant="ghost"
								size="icon"
								aria-label="Collapse workspace panel"
								className="h-7 w-7 rounded text-muted-foreground hover:text-foreground"
								onClick={() => setSidebarOpen(false)}
							>
								<ChevronLeft className="h-3.5 w-3.5" />
							</Button>
						</div>

						{/* Tab Content */}
						<div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
							{activeTab === "history" && (
								<ConversationHistoryPanel
									className="h-full"
									organizationId={organizationId ?? null}
									activeConversationId={activeConversationId}
									onSelect={(conversation) => {
										selectConversation(conversation.id);
										if (isCompactViewport) {
											setSidebarOpen(false);
										}
									}}
									onDeleted={handleConversationDeleted}
								/>
							)}

							{(activeTab === "agents" ||
								activeTab === "tools") && (
								<div className="p-2">
									<OrchestratorConfigPanel
										key={activeTab}
										organizationId={organizationId}
										enabledAgentIds={enabledAgentIds}
										enabledMcpConfigIds={
											enabledMcpConfigIds
										}
										enabledFabricToolIds={
											enabledFabricToolIds
										}
										enabledIntegrationIds={
											enabledIntegrationIds
										}
										prioritizedToolIds={prioritizableTools}
										prioritizedAgentIds={
											prioritizedAgentIds
										}
										prioritizedMcpConfigIds={
											prioritizedMcpConfigIds
										}
										prioritizedIntegrationIds={
											prioritizedIntegrationIds
										}
										onAgentToggle={handleAgentToggle}
										onMcpToggle={handleMcpToggle}
										onFabricToolToggle={
											handleFabricToolToggle
										}
										onIntegrationToggle={
											handleIntegrationToggle
										}
										onAgentPrioritize={
											handleAgentPrioritize
										}
										onMcpPrioritize={handleMcpPrioritize}
										onToolPrioritize={handleToolPrioritize}
										onIntegrationPrioritize={
											handleIntegrationPrioritize
										}
										onEnableAllAgents={
											handleEnableAllAgents
										}
										onDisableAllAgents={
											handleDisableAllAgents
										}
										onEnableAllMcp={handleEnableAllMcp}
										onDisableAllMcp={handleDisableAllMcp}
										onEnableAllFabricTools={
											handleEnableAllFabricTools
										}
										onDisableAllFabricTools={
											handleDisableAllFabricTools
										}
										onEnableAllIntegrations={
											handleEnableAllIntegrations
										}
										onDisableAllIntegrations={
											handleDisableAllIntegrations
										}
										showAgents={useOrchestrator}
										sectionMode={activeTab}
									/>
								</div>
							)}

							{activeTab === "workspace" && (
								<div className="h-full flex flex-col">
									{/* Document Workspaces Section */}
									<DocumentWorkspacesSection
										conversationId={activeConversationId}
										organizationId={organizationId}
										pendingWorkspaceIds={
											pendingWorkspaceIds
										}
										onPendingChange={setPendingWorkspaceIds}
									/>

									{/* Divider */}
									<div className="border-t mx-3" />

									{/* Workspace Panel with uploaded documents integrated as a folder */}
									<div className="flex-1 min-h-0">
										<WorkspacePanel
											files={combinedWorkspaceFiles}
											isLoading={isLoadingWorkspace}
											selectedFileId={
												selectedWorkspaceFile?.id
											}
											onSelectFile={
												setSelectedWorkspaceFile
											}
											onCreateFile={(
												parentPath,
												name,
											) => {
												createWorkspaceFile({
													path: parentPath
														? `${parentPath}/${name}`
														: name,
													name,
													content: "",
													fileType: "DOCUMENT",
												});
											}}
											onDeleteFile={(fileId) => {
												// Don't allow deleting uploaded documents from workspace
												if (fileId.startsWith("doc-")) {
													return;
												}
												deleteWorkspaceFile(fileId);
												if (
													selectedWorkspaceFile?.id ===
													fileId
												) {
													setSelectedWorkspaceFile(
														null,
													);
												}
											}}
											onRefresh={refetchWorkspace}
											className="h-full border-0 rounded-none"
										/>
									</div>
								</div>
							)}

							{activeTab === "projects" &&
								(crossProject.active ? (
									<div className="p-3">{picker}</div>
								) : (
									<ProjectAttachmentPanel
										conversationId={
											activeConversationId || null
										}
										organizationId={organizationId}
										onProjectChange={setPendingProjectId}
										selectedProjectId={pendingProjectId}
										crossProjectPicker={picker}
									/>
								))}

							{activeTab === "frames" && (
								<FramesPanel
									organizationId={organizationId}
									conversationId={
										activeConversationId || null
									}
								/>
							)}
						</div>
					</div>
					{!isMobileViewport ? (
						<SidebarEdgeHandle
							isExpanded={sidebarOpen}
							onClick={() => setSidebarOpen(!sidebarOpen)}
							expandLabel="Expand workspace panel"
							collapseLabel="Collapse workspace panel"
							// The rail's handle sits at the viewport's middle. This
							// column starts under the 48px (h-12) breadcrumb bar, so its
							// own middle is 24px lower; lift the handle to match.
							style={{
								top: isFullscreen ? "50%" : "calc(50% - 24px)",
							}}
						/>
					) : null}

					{/* Resize Handle - only when sidebar is open */}
					{sidebarOpen && !isCompactViewport && (
						<button
							type="button"
							aria-label="Resize sidebar"
							className={cn(
								"absolute right-0 top-0 bottom-0 w-1 cursor-col-resize group",
								"hover:bg-primary/20 transition-colors",
								isResizing && "bg-primary/30",
							)}
							onMouseDown={handleMouseDown}
						>
							{/* Visual grip indicator */}
							<div
								className={cn(
									"absolute top-1/2 -translate-y-1/2 -right-1.5 w-4 h-8 flex items-center justify-center",
									"rounded-md opacity-0 group-hover:opacity-100 transition-opacity",
									"bg-muted border shadow-sm",
									isResizing && "opacity-100",
								)}
							>
								<GripVertical className="h-3 w-3 text-muted-foreground" />
							</div>
						</button>
					)}
				</div>
			)}

			{/* Main Chat Area */}
			<div className="flex-1 flex flex-col min-w-0 min-[1180px]:min-w-[400px]">
				{/* Header */}
				<header className="no-scrollbar flex items-center gap-2 border-b border-border bg-background px-3 py-1.5 sm:px-4 md:px-5 lg:h-11 lg:py-0 overflow-x-auto overflow-y-hidden">
					<div className="flex min-w-0 items-center gap-2">
						<Tooltip>
							<TooltipTrigger asChild>
								<Button
									variant="ghost"
									size="icon-sm"
									aria-label={
										sidebarOpen
											? "Hide workspace panel"
											: "Show workspace panel"
									}
									aria-pressed={sidebarOpen}
									onClick={() => setSidebarOpen(!sidebarOpen)}
									className={cn(
										"h-7 w-7 text-muted-foreground hover:text-foreground",
										sidebarOpen &&
											"bg-accent text-foreground",
									)}
								>
									<PanelLeft className="h-3.5 w-3.5" />
								</Button>
							</TooltipTrigger>
							<TooltipContent side="bottom">
								{sidebarOpen
									? "Hide workspace panel"
									: "Show workspace panel"}
							</TooltipContent>
						</Tooltip>
						<SparklesIcon className="h-4 w-4 shrink-0 text-primary" />
						<h1 className="truncate text-sm font-medium text-foreground">
							{agentInstanceName ||
								activeConversation?.title?.trim() ||
								"Stella"}
						</h1>
						{!showCrossProjectInPanel && picker}
					</div>
					<div className="ml-auto flex shrink-0 items-center gap-1.5">
						{/* New run button */}
						<Button
							variant="outline"
							size="sm"
							className="h-7 px-2 text-xs"
							title="New chat"
							aria-label="New chat"
							onClick={handleNewChat}
						>
							<Plus className="h-3.5 w-3.5" />
							<span className="hidden lg:inline ml-1">New</span>
						</Button>

						{/* Past conversations. */}
						<Tooltip>
							<TooltipTrigger asChild>
								<Button
									variant="outline"
									size="sm"
									className="h-7 w-7 px-0"
									aria-label="Conversation history"
									onClick={() => {
										setActiveTab("history");
										setSidebarOpen(true);
									}}
								>
									<History className="h-3.5 w-3.5" />
								</Button>
							</TooltipTrigger>
							<TooltipContent side="bottom">
								History
							</TooltipContent>
						</Tooltip>

						{/* Full-screen chat and back. */}
						<Tooltip>
							<TooltipTrigger asChild>
								<Button
									variant="outline"
									size="sm"
									className="h-7 w-7 px-0"
									aria-pressed={isFullscreen}
									aria-label={
										isFullscreen
											? "Exit full screen"
											: "Expand chat to full screen"
									}
									onClick={onToggleFullscreen}
								>
									{isFullscreen ? (
										<Minimize2 className="h-3.5 w-3.5" />
									) : (
										<Maximize2 className="h-3.5 w-3.5" />
									)}
								</Button>
							</TooltipTrigger>
							<TooltipContent side="bottom">
								{isFullscreen
									? "Exit full screen · Esc"
									: "Expand chat to full screen"}
							</TooltipContent>
						</Tooltip>

						{!crossProject.active && (
							<StellaChatOptions
								engine={chatEngine}
								locked={engineLockedToConversation}
								busy={
									!loomPrefsHydrated ||
									isChatStreaming ||
									deepResearchStream.isLoading
								}
								reasoning={reasoningMode}
								onResearchChange={onResearchChange}
								onReasoningChange={(next) => {
									setReasoningMode(next);
									saveReasoning(next);
								}}
							/>
						)}
						{/* Context Usage Indicator — hidden below md */}
						{tokenUsage.totalTokens > 0 && (
							<div className="hidden md:block">
								<Context
									maxTokens={tokenUsage.maxTokens}
									usedTokens={tokenUsage.totalTokens}
									usage={
										tokenUsage.totalTokens > 0
											? {
													inputTokens:
														tokenUsage.inputTokens,
													outputTokens:
														tokenUsage.outputTokens,
													totalTokens:
														tokenUsage.totalTokens,
													reasoningTokens:
														tokenUsage.reasoningTokens,
													cachedInputTokens:
														tokenUsage.cachedInputTokens,
												}
											: undefined
									}
									// The model that actually answered. Cost shows only
									// when the pricing table knows it.
									modelId={
										tokenUsage.modelId
											? (tokenUsage.modelId as ModelId)
											: undefined
									}
								>
									<ContextTrigger />
									<ContextContent>
										<ContextContentHeader />
										<ContextContentBody>
											<ContextInputUsage />
											<ContextOutputUsage />
											<ContextReasoningUsage />
										</ContextContentBody>
										<ContextContentFooter />
									</ContextContent>
								</Context>
							</div>
						)}
					</div>
				</header>

				{contextLaunch?.projectId && !activeConversationId && (
					<div className="border-b border-border/60 bg-primary/[0.04] px-4 py-3">
						<div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
							<div className="space-y-1">
								<p className="text-sm font-medium text-foreground">
									Context ready for Stella
								</p>
								<p className="text-sm text-muted-foreground">
									{contextLaunch.taskIdentifier
										? `Task ${contextLaunch.taskIdentifier} · ${contextLaunch.taskTitle}`
										: contextLaunch.storyIdentifier
											? `Feature ${contextLaunch.storyIdentifier} · ${contextLaunch.storyTitle}`
											: (contextLaunch.projectName ??
												"Project context")}
									{contextLaunch.projectName
										? ` from ${contextLaunch.projectName}`
										: ""}
									. The suggested prompt is loaded into the
									draft below.
								</p>
							</div>
							<div className="flex flex-wrap items-center gap-2">
								<Button variant="outline" size="sm" asChild>
									<Link
										href={
											contextLaunch.storyId
												? `${basePath}/projects/${contextLaunch.projectId}/stories/${contextLaunch.storyId}`
												: `${basePath}/projects/${contextLaunch.projectId}`
										}
									>
										Open source context
									</Link>
								</Button>
								<Button variant="ghost" size="sm" asChild>
									<Link href={`${basePath}/agents/fabric-ai`}>
										Clear context
									</Link>
								</Button>
							</div>
						</div>
					</div>
				)}
				{/* Chat Area */}
				<div className="flex-1 min-h-0">
					{restorePending ? (
						<ChatRestoreLoading />
					) : activeConversation && !activeConversation.isOwn ? (
						/* A conversation another person shared: read-only, with
						   one way on, a chat of the reader's own. */
						<SharedSessionView
							conversation={activeConversation}
							organizationId={organizationId ?? null}
							engine={readerEngine}
							onContinue={handleContinuedChat}
						/>
					) : crossProject.active ? (
						<div className="flex h-full flex-col">
							<div className="min-h-0 flex-1 overflow-y-auto">
								<CrossProjectDraftResult
									session={crossProject}
								/>
							</div>
							{canAttachCrossProject ? (
								<div className="px-4 pb-4">
									<CrossProjectDraftInput
										key={crossProject.scope}
										session={crossProject}
									/>
								</div>
							) : (
								<output className="block px-4 pb-4 text-sm">
									Multi-project context is unavailable for
									this chat.
								</output>
							)}
						</div>
					) : deepResearchEnabled ? (
						/* Deep Research Mode: Temporal workflow with parallel sub-agents
						   - Decomposes query into sub-tasks
						   - Runs sub-agents in parallel
						   - Aggregates findings into structured report
						*/
						<DeepResearchInlineChat
							stream={deepResearchStream}
							onSend={deepResearchStream.sendQuery}
							onReset={handleNewResearch}
							organizationId={organizationId}
							reasoningMode={reasoningMode}
						/>
					) : isAgentInstanceMode ? (
						/* Agent Instance Mode: single-agent direct execution
						   - Agent instance instructions are the top-level system prompt
						   - Uses the instance's attached MCP servers directly
						   - Avoids generic orchestrator routing/planning
						*/
						<FabricDirectChat
							key={`agent-direct-${instanceId}-${chatInstanceKey}`}
							frameLaunchContext={frameLaunchContext}
							organizationId={organizationId}
							reasoningMode={reasoningMode}
							activeConversation={activeConversation}
							activeConversationId={activeConversationId}
							onConversationSaved={refetchList}
							onConversationCreated={(convId) => {
								// Lock the engine now, not when the fetched
								// conversation arrives: a mode switch in
								// between would otherwise remount (#2040).
								setConversationEngine("direct");
								dispatchFrameOrigin({
									type: "created",
									conversationId: convId,
								});
								onConversationChange(convId);
								refetchList();
							}}
							onStreamingChange={setIsChatStreaming}
							onUsageChange={setTokenUsage}
							enabledMcpConfigIds={effectiveMcpConfigIds}
							enabledFabricToolIds={effectiveFabricToolIds}
							showAgentPicker
							agentPickerCatalog="all"
							showToolPicker
							onDocumentChatCreated={handleDocumentChatCreated}
							documentChatId={documentChatId}
							attachedWorkspaceIds={effectiveWorkspaceIds}
							attachedDocumentIds={resolvedAgentDocumentIds}
							attachedProjectId={
								pendingProjectId ??
								(instanceToolConfig ? null : undefined)
							}
							onProjectRemove={handleProjectRemove}
							systemPrompt={systemPrompt}
							instanceId={instanceId}
							recentConversation={recentConversation}
							onResumeConversation={selectConversation}
							initialInput={
								handoffForChat?.draft ||
								(!activeConversationId
									? (contextLaunch?.prompt ?? undefined)
									: undefined)
							}
							initialAttachedFiles={handoffForChat?.attachments}
						/>
					) : useOrchestrator ? (
						/* Orchestrator Mode: Temporal-based durable orchestration
						   - Multi-agent routing with CUGA-inspired architecture
						   - HITL approval for high-risk operations
						   - Task plan visualization with progress tracking
						   - Durable execution via Temporal workflows

						   Key uses chatInstanceKey to force remount when "New Chat" is clicked,
						   ensuring all state is completely reset
						*/
						<FabricTemporalOrchestratorChat
							key={`orchestrator-${chatInstanceKey}`}
							frameLaunchContext={frameLaunchContext}
							advisorOrigin
							organizationId={organizationId}
							reasoningMode={reasoningMode}
							executionModeOverride={stellaExecutionMode(
								reasoningMode,
							)}
							activeConversation={activeConversation}
							activeConversationId={activeConversationId}
							onConversationSaved={refetchList}
							onConversationCreated={(convId) => {
								setConversationEngine("orchestrator");
								dispatchFrameOrigin({
									type: "created",
									conversationId: convId,
								});
								onConversationChange(convId);
								refetchList();
							}}
							onStreamingChange={setIsChatStreaming}
							onActivityChange={handleTemporalActivityChange}
							onUsageChange={setTokenUsage}
							showAgentPicker
							agentPickerCatalog="all"
							// The page only: the launcher drawer keeps one pick.
							multiAgentOffered={multiAgentOffered}
							showToolPicker
							onDocumentChatCreated={handleDocumentChatCreated}
							documentChatId={documentChatId}
							recentConversation={recentConversation}
							onResumeConversation={selectConversation}
							// Pass empty array when all disabled to explicitly disable all MCP/agents
							// null means "no filter, use all" whereas [] means "use none"
							enabledToolIds={effectiveMcpConfigIds}
							enabledAgentIds={enabledAgentIds}
							enabledFabricToolIds={effectiveFabricToolIds}
							prioritizedToolIds={prioritizableTools}
							prioritizedAgentIds={prioritizedAgentIds}
							prioritizedMcpConfigIds={
								effectivePrioritizedMcpConfigIds
							}
							onToolPrioritize={handleToolPrioritize}
							onAgentPrioritize={handleAgentPrioritize}
							onMcpPrioritize={handleMcpPrioritize}
							enabledIntegrationIds={enabledIntegrationIds}
							prioritizedIntegrationIds={
								prioritizedIntegrationIds
							}
							onIntegrationPrioritize={
								handleIntegrationPrioritize
							}
							attachedWorkspaceIds={effectiveWorkspaceIds}
							attachedDocumentIds={resolvedAgentDocumentIds}
							attachedProjectId={pendingProjectId}
							onProjectRemove={handleProjectRemove}
							// Agent template instance props
							systemPrompt={systemPrompt}
							instanceId={instanceId}
							starterMessages={resolvedAgentStarterMessages}
							agentName={agentInstanceName || "Stella"}
							agentDescription={
								agentInstanceDescription ||
								"Durable multi-agent orchestration powered by Temporal."
							}
							sessionTemplates={sessionTemplates}
							onSessionTemplatesChange={setSessionTemplates}
							initialInput={
								handoffForChat?.draft ||
								(!activeConversationId
									? (contextLaunch?.prompt ?? undefined)
									: undefined)
							}
							initialAttachedDocuments={
								handoffForChat?.attachments
							}
						/>
					) : (
						/* Direct MCP Mode: Custom streaming implementation
						   - Direct access to MCP tools
						   - Real-time tool call visualization
						   - Streaming responses with tool results

						   Key uses chatInstanceKey to force remount when "New Chat" is clicked,
						   ensuring all state is completely reset
						*/
						<FabricDirectChat
							key={`direct-${chatInstanceKey}`}
							frameLaunchContext={frameLaunchContext}
							organizationId={organizationId}
							reasoningMode={reasoningMode}
							activeConversation={activeConversation}
							activeConversationId={activeConversationId}
							onConversationSaved={refetchList}
							onConversationCreated={(convId) => {
								// Lock the engine now, not when the fetched
								// conversation arrives: a mode switch in
								// between would otherwise remount (#2040).
								setConversationEngine("direct");
								dispatchFrameOrigin({
									type: "created",
									conversationId: convId,
								});
								onConversationChange(convId);
								refetchList();
							}}
							onStreamingChange={setIsChatStreaming}
							onUsageChange={setTokenUsage}
							// Pass empty array when all disabled to explicitly disable all MCP servers
							enabledMcpConfigIds={effectiveMcpConfigIds}
							enabledFabricToolIds={effectiveFabricToolIds}
							showAgentPicker
							agentPickerCatalog="all"
							showToolPicker
							onDocumentChatCreated={handleDocumentChatCreated}
							documentChatId={documentChatId}
							attachedWorkspaceIds={effectiveWorkspaceIds}
							attachedDocumentIds={resolvedAgentDocumentIds}
							attachedProjectId={pendingProjectId}
							onProjectRemove={handleProjectRemove}
							recentConversation={recentConversation}
							onResumeConversation={selectConversation}
							initialInput={
								handoffForChat?.draft ||
								(!activeConversationId
									? (contextLaunch?.prompt ?? undefined)
									: undefined)
							}
							initialAttachedFiles={handoffForChat?.attachments}
						/>
					)}
				</div>
			</div>
		</div>
	);
}

/**
 * DocumentWorkspacesSection - Section for attaching document workspaces to conversations
 *
 * Supports pre-selecting workspaces before conversation exists:
 * - pendingWorkspaceIds: IDs of workspaces selected before conversation created
 * - onPendingChange: Callback when pending selection changes
 */
interface DocumentWorkspacesSectionProps {
	conversationId: string | null;
	/**
	 * Organization ID for filtering workspaces.
	 * - `string`: Show workspaces for this organization
	 * - `null`: Show personal workspaces only (explicit personal context)
	 * - `undefined`: Use the current organization context
	 */
	organizationId?: string | null;
	/** Pre-selected workspace IDs (before conversation exists) */
	pendingWorkspaceIds: Set<string>;
	/** Callback when pending selection changes */
	onPendingChange: (workspaceIds: Set<string>) => void;
}

function DocumentWorkspacesSection({
	conversationId: _conversationId,
	organizationId: propOrgId,
	pendingWorkspaceIds,
	onPendingChange,
}: DocumentWorkspacesSectionProps) {
	const organizationId = useEffectiveOrganizationId(propOrgId);
	// Was built from the organization ID in a segment that resolves by SLUG,
	// so this link 404'd inside an organization. The hook builds it from the
	// slug the URL already carries. Kept with the other hooks rather than
	// beside its use: the loading branch below returns early, and a hook after
	// an early return changes hook order between renders.
	const librariesUrl = useContextPath("libraries");

	// Fetch available workspaces
	const { data: workspaces, isLoading: isLoadingWorkspaces } = useQuery(
		orpc.documentWorkspaces.list.queryOptions({
			input: { organizationId, status: "ACTIVE" },
		}),
	);

	// Note: We no longer use per-conversation workspace attachments.
	// Workspace settings are now global user preferences (like MCP/agents/tools)
	// that persist across all threads for consistent behavior.

	if (isLoadingWorkspaces) {
		return (
			<div className="p-3">
				<div className="flex items-center gap-2 mb-2">
					<FolderOpen className="h-4 w-4 text-muted-foreground" />
					<span className="text-xs font-medium">
						Document Workspaces
					</span>
				</div>
				<div className="space-y-2">
					{[1, 2].map((i) => (
						<div
							key={i}
							className="h-10 bg-muted/50 rounded-md animate-pulse"
						/>
					))}
				</div>
			</div>
		);
	}

	// Use user's global workspace preferences (consistent with MCP/agents/tools)
	const workspaceItems = (workspaces?.workspaces || []).map(
		(w: {
			id: string;
			name: string;
			type: string;
			documentCount?: number;
		}) => ({
			id: w.id,
			name: w.name,
			type: w.type,
			documentCount: w.documentCount || 0,
			// Always use global user preferences for consistency
			isSelected: pendingWorkspaceIds.has(w.id),
		}),
	);

	const handleToggleWorkspace = (workspace: {
		id: string;
		name: string;
		type: string;
		documentCount: number;
		isSelected: boolean;
	}) => {
		// Always update global user preferences (like MCP/agents/tools)
		const newPending = new Set(pendingWorkspaceIds);
		if (workspace.isSelected) {
			newPending.delete(workspace.id);
		} else {
			newPending.add(workspace.id);
		}
		onPendingChange(newPending);
	};

	return (
		<div className="p-3 space-y-3">
			<div className="flex items-center justify-between">
				<div className="flex items-center gap-2">
					<FolderOpen className="h-4 w-4 text-muted-foreground" />
					<span className="text-xs font-medium">
						Document Workspaces
					</span>
				</div>
				<Link
					href={librariesUrl}
					className="text-xs text-primary hover:underline"
				>
					Manage
				</Link>
			</div>

			{workspaceItems.length === 0 ? (
				<div className="text-center py-3">
					<p className="text-xs text-muted-foreground">
						No libraries yet
					</p>
					<Link href={librariesUrl}>
						<Button
							variant="outline"
							size="sm"
							className="mt-2 h-7 text-xs"
						>
							<Plus className="h-3 w-3 mr-1" />
							Create Library
						</Button>
					</Link>
				</div>
			) : (
				<div className="space-y-1.5">
					{workspaceItems.map((workspace) => (
						<div
							key={workspace.id}
							className={cn(
								"flex items-center justify-between p-2 rounded-md transition-colors",
								workspace.isSelected
									? "bg-primary/5 ring-1 ring-primary/20"
									: "bg-muted/30",
								workspace.documentCount === 0 && "opacity-60",
							)}
						>
							<div className="min-w-0 flex-1 pr-2">
								<div className="flex items-center gap-1.5">
									<FolderOpen className="h-3 w-3 text-muted-foreground flex-shrink-0" />
									<span className="text-xs font-medium truncate">
										{workspace.name}
									</span>
									{workspace.type === "PERSONAL" && (
										<Badge
											variant="secondary"
											className="text-[8px] px-1 py-0 h-3"
										>
											Personal
										</Badge>
									)}
								</div>
								<div className="flex items-center gap-2 mt-0.5">
									<span className="text-[10px] text-muted-foreground flex items-center gap-1">
										<FileIcon className="h-2.5 w-2.5" />
										{workspace.documentCount} docs
									</span>
								</div>
							</div>
							<Switch
								checked={workspace.isSelected}
								onCheckedChange={() =>
									handleToggleWorkspace(workspace)
								}
								disabled={workspace.documentCount === 0}
								className="scale-75"
							/>
						</div>
					))}
				</div>
			)}

			{/* Summary of enabled workspaces */}
			{pendingWorkspaceIds.size > 0 && (
				<div className="pt-1">
					<p className="text-[10px] text-muted-foreground flex items-center gap-1">
						<CheckCircle2 className="h-3 w-3 text-green-500" />
						{pendingWorkspaceIds.size} workspace
						{pendingWorkspaceIds.size > 1 ? "s" : ""} enabled
					</p>
				</div>
			)}
		</div>
	);
}

/** Hook to get pending workspace IDs for attachment */
function _usePendingWorkspaces() {
	const [pendingWorkspaceIds, setPendingWorkspaceIds] = useState<Set<string>>(
		new Set(),
	);
	return { pendingWorkspaceIds, setPendingWorkspaceIds };
}
