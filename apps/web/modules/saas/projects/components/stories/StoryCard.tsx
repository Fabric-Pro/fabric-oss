"use client";

import { useAnalytics } from "@analytics";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
	detectPMTypeFromUrl,
	normalizeAdoWebUrl,
	pmDetectedTypeDisplayName,
} from "@repo/utils";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@ui/components/alert-dialog";
import { Badge } from "@ui/components/badge";
import { Button } from "@ui/components/button";
import { Checkbox } from "@ui/components/checkbox";
import { ContextMenu, ContextMenuTrigger } from "@ui/components/context-menu";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "@ui/components/dropdown-menu";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@ui/components/tooltip";
import { cn } from "@ui/lib";
import { formatDistanceToNowStrict } from "date-fns";
import { de } from "date-fns/locale/de";
import { enUS } from "date-fns/locale/en-US";
import {
	ArrowDownIcon,
	ArrowLeftRightIcon,
	ArrowUpIcon,
	CheckIcon,
	ChevronDownIcon,
	ChevronRightIcon,
	CircleCheckBigIcon,
	CircleSlashIcon,
	CodeIcon,
	DownloadIcon,
	ExternalLink,
	ExternalLinkIcon,
	FileCodeIcon,
	FileTextIcon,
	FlagIcon,
	FolderKanbanIcon,
	GitPullRequestArrowIcon,
	GripVerticalIcon,
	Loader2Icon,
	MoreHorizontalIcon,
	PauseIcon,
	PencilIcon,
	RotateCcwIcon,
	SparklesIcon,
	Trash2Icon,
	XIcon,
} from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { Fragment, memo, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import {
	BACKLOG_CONTEXT_MENU_EVENT,
	type BacklogContextMenuPayload,
} from "../../../../analytics/events/backlog-context-menu";
import { orpcClient } from "../../../../shared/lib/orpc-client";
import {
	DEFAULT_ROADMAP_COLUMN_ORDER,
	type RoadmapColumnKey,
	type RoadmapFieldKey,
} from "../../hooks/useRoadmapView";
import {
	ACTIVE_CODING_RUN_STATUSES,
	hasActiveCodingRunOnStory,
	hasActiveStoryLevelCodingRun,
} from "../../lib/coding-run-visibility";
import {
	formatPrimaryTaskLabel,
	getImplementationSessionLinks,
	summarizeTaskSessionVisibility,
} from "../../lib/implementation-session-runtime";
import { formatLastEditSource } from "../../lib/last-edit-source-copy";
import { STORY_KIND_LABELS, storyKindNoun } from "../../lib/roadmap-filters";
import {
	getPendingStageRequest,
	getReadinessErrorGaps,
} from "../../lib/stories/readiness";
import {
	buildProjectSettingsRoute,
	buildStoryDetailsRoute,
} from "../../lib/stories/routes";
import type {
	LatestCodingRun,
	MaturationStatus,
	StoryTask,
	UserStory,
} from "../../lib/stories/types";
import {
	DELIVERY_TRACK_META,
	DRAFTING_STAGE_META,
	ESTIMATE_CONFIDENCE_META,
	getMaturationStatus,
	getSizeLabel,
	MATURATION_STATUS_META,
	PRIORITY_OPTIONS,
} from "../../lib/stories/types";
import { CodingRunStatusBadge } from "../coding-runs/CodingRunStatusBadge";
import { BlockedBadge } from "./BlockedBadge";
import {
	type ConflictPreview,
	ConflictResolveDialog,
} from "./ConflictResolveDialog";
import { ConvertKindConfirmDialog } from "./ConvertKindConfirmDialog";
import { DeclinedDuplicateBadge } from "./DeclinedDuplicateBadge";
import { DuplicateBadge } from "./DuplicateBadge";
import { isConvertKindBlockedByDefer } from "./lib/convert-kind-availability";
import { NeedsMoreInfoBadge } from "./NeedsMoreInfoBadge";
import { GatedSyncMenuItem } from "./pm-sync/GatedSyncMenuItem";
import { PmSyncCloudToggle } from "./pm-sync/PmSyncCloudToggle";
import { PmSyncConflictBadge } from "./pm-sync/PmSyncConflictBadge";
import { PmSyncFailureBadge } from "./pm-sync/PmSyncFailureBadge";
import { PmSyncFailureSidePanel } from "./pm-sync/PmSyncFailureSidePanel";
import { PmSyncPendingIndicator } from "./pm-sync/PmSyncPendingIndicator";
import { useInvalidatePmSyncState } from "./pm-sync/use-invalidate-pm-sync-state";
import { useLinkStoryPmItem } from "./pm-sync/use-link-story-pm-item";
import { PriorityBand } from "./priority/PriorityBand";
import { useAiReassessEligibility } from "./priority/useAiReassessEligibility";
import { useAiReprioritizeStory } from "./priority/useAiReprioritizeStory";
import { SourceChip } from "./SourceChip";
import { StoryContextActions } from "./StoryContextActions";
import { useStoryDownloadActions } from "./StoryDownloadDropdown";
import { StoryKindIcon } from "./StoryKindIcon";
import { StoryKindRegenerationBadge } from "./StoryKindRegenerationBadge";
import { STORY_LIST_GRID } from "./StoryList";
import { StoryQuickPreview } from "./StoryQuickPreview";
import {
	type SecondaryKind,
	selectSecondaryMetadata,
} from "./secondary-overflow";
import { useDetailLoadFeedback } from "./use-detail-load-feedback";
import {
	useInvalidateStoryAfterRegeneration,
	useStoryKindRegeneration,
	watchStoryKindRegeneration,
} from "./useStoryKindRegeneration";

const ACTIVE_AGENT_STATUSES = new Set(["running", "working", "executing"]);

const AWAITING_AGENT_STATUSES = new Set([
	"paused",
	"checkpoint",
	"awaiting_approval",
]);

function shouldShowCodingRun(run: LatestCodingRun | null | undefined): boolean {
	if (!run) {
		return false;
	}
	if (ACTIVE_CODING_RUN_STATUSES.has(run.status)) {
		return true;
	}
	// Show terminal statuses only if recent (within 24h)
	const ageMs = Date.now() - new Date(run.createdAt).getTime();
	return ageMs < 24 * 60 * 60 * 1000;
}

/**
 * Validate that a URL is a valid external URL (absolute http/https).
 * Returns undefined for invalid URLs to prevent 404s from relative paths.
 *
 * Also rewrites legacy Azure DevOps REST-API URLs
 * (`/_apis/wit/workItems/<id>`) to their web-UI equivalent
 * (`/_workitems/edit/<id>`) so rows synced before the extractor fix
 * still open in a browser instead of dumping JSON.
 */
function getValidExternalUrl(
	url: string | null | undefined,
): string | undefined {
	if (!url) {
		return undefined;
	}
	const trimmed = url.trim();
	if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
		return normalizeAdoWebUrl(trimmed);
	}
	// Invalid URL - don't render it
	return undefined;
}

function buildProjectKanbanRoute(pathname: string, storyId: string): string {
	const normalizedPath = pathname.replace(/\/+$/, "");
	const route = `${normalizedPath}/kanban`;
	const params = new URLSearchParams({ storyId });
	return `${route}?${params.toString()}`;
}

type Props = {
	story: UserStory;
	/**
	 * Relative match strength for the active search (best result = 100).
	 * Rendered as a small badge by the title; absent outside search results.
	 */
	matchPercent?: number;
	projectId: string;
	/**
	 * Org-or-personal route base (e.g., "/app/acme" or "/app"). Passed by
	 * the parent (`StoriesRoadmap` / `StoryWorkspacePage`) which reads it from
	 * `useOrganizationContext()`. Used to build the story-details URL
	 * for the right-click "Open in new tab" action — see spec
	 * `2026-05-25-backlog-context-menu-open-in-new-tab` §7.4. Optional
	 * with a `"/app"` fallback so callers that have not been updated
	 * yet continue to behave correctly (the menu just opens the
	 * personal-context URL).
	 */
	basePath?: string;
	/** Project display name. Used by the Download submenu for the export footer. */
	projectName?: string;
	organizationId?: string | null;
	onSelect: (storyId: string) => void;
	onDelete: (storyId: string) => void;
	onSync?: (storyId: string, direction: "push" | "pull") => void;
	onTaskToggle?: (storyId: string, taskId: string) => void;
	hasPMIntegration?: boolean;
	pmToolName?: string;
	/** Map assigneeId -> display name for showing assignee on card */
	assigneeNames?: Record<string, string>;
	/** Card selection for bulk actions (UI state only) */
	isSelected?: boolean;
	onSelectionChange?: (storyId: string, checked: boolean) => void;
	/** Number of rows currently selected — drives the right-click menu's
	 * single-vs-bulk mode (bulk when this card is part of a multi-selection). */
	selectedCount?: number;
	/** Bulk operations on the CURRENT selection, invoked from the right-click
	 * menu when this card is one of several selected rows. */
	bulkActions?: {
		setPriority: (
			priority: "P0_CRITICAL" | "P1_HIGH" | "P2_MEDIUM" | "P3_LOW",
		) => void;
		setStage: (stage: MaturationStatus) => void;
		hide: () => void;
		show: () => void;
		requestDelete: () => void;
	};
	/** When true, clicking the title or card body opens details (onSelect) instead of inline rename */
	disableInlineRename?: boolean;
	/** When provided, the "Open details" dropdown item calls this instead of onSelect */
	onOpenDetails?: (storyId: string) => void;
	/** Callback to execute this feature with Weave multi-agent orchestration */
	onExecuteWithWeave?: (storyId: string) => void;
	/** Callback to start an implementation session for this feature or a specific task */
	onStartImplementationSession?: (storyId: string, taskId?: string) => void;
	/** Whether the project has a GitHub repository configured */
	hasRepository?: boolean;
	/** Whether the current user has AGENT_EXECUTE permission */
	canExecuteAgents?: boolean;
	/** Whether the project is in read-only mode (e.g. billing / capability gate) */
	readOnlyMode?: boolean;
	/** Callback when the coding run indicator is clicked */
	onCodingRunClick?: (codingRunId: string) => void;
	/** Potential-duplicate info from the roadmap scan. When present, a
	 * "possible duplicate" chip is shown; clicking it opens the resolve dialog.
	 * `overlapOnly` = every link is an OVERLAP (overlapping scope, not a true
	 * duplicate) — the chip label reflects the softer relationship. */
	duplicateInfo?: {
		count: number;
		partnerTitles: string[];
		overlapOnly?: boolean;
		onResolve: () => void;
	};
	/** Identifier of the survivor a declined-duplicate was merged into (e.g.
	 * "F-098"), for the "Declined duplicate" chip tooltip. Resolved by the
	 * roadmap from the loaded stories; omitted → a generic tooltip. */
	mergedIntoIdentifier?: string | null;
	/** Resolved workflow status (ProjectStoryStatus) for the status badge.
	 * The roadmap resolves it from `statusId`; omit to hide the badge. */
	status?: { name: string; color: string } | null;
	/** Display name of the story's author (`createdById`), resolved by the parent. */
	creatorName?: string | null;
	/** When true, the row shows author+created / editor+updated provenance instead
	 * of the assignee (the roadmap opts in; the Kanban keeps the assignee). */
	showProvenance?: boolean;
	/** Apply the zebra (alternating-row) background tint. */
	zebra?: boolean;
	/** Drag-to-reorder is only enabled in manual Roadmap-order sort. */
	canReorder?: boolean;
	/** Optional per-column visibility (roadmap settings gear). Omitted columns
	 * default to visible; only gates roadmap-specific columns. */
	columns?: {
		stage?: boolean;
		sync?: boolean;
		size?: boolean;
		source?: boolean;
		tags?: boolean;
		flags?: boolean;
	};
	/** Saved card-field order arranges secondary metadata. Primary columns
	 * remain fixed; Title positions track and estimate in the secondary line. */
	columnOrder?: RoadmapFieldKey[];
	/** Maturation V2: render the dummy maturation status label (To Do /
	 * Discovery / Done) in place of the five-stage StageProgress. Only passed
	 * true outside the stage-grouped roadmap view, where the stage lanes still
	 * carry the five-stage vocabulary (the 5→3 lane collapse ships later with
	 * the kanban swim-lane work). */
	maturationV2?: boolean;
};

function StoryCardImpl({
	story,
	matchPercent,
	projectId,
	projectName,
	organizationId,
	basePath = "/app",
	onSelect,
	onDelete,
	onSync,
	onTaskToggle,
	hasPMIntegration,
	pmToolName = "your PM tool",
	isSelected = false,
	onSelectionChange,
	selectedCount = 0,
	bulkActions,
	disableInlineRename = false,
	onOpenDetails,
	onExecuteWithWeave,
	onStartImplementationSession,
	hasRepository = false,
	canExecuteAgents = false,
	readOnlyMode = false,
	onCodingRunClick,
	duplicateInfo,
	mergedIntoIdentifier,
	creatorName,
	showProvenance = false,
	zebra = false,
	canReorder = false,
	columns,
	columnOrder,
	maturationV2 = false,
}: Props) {
	const router = useRouter();
	const pathname = usePathname();
	const analytics = useAnalytics();
	const locale = useLocale();
	const tRow = useTranslations("projects.stories.listRow");
	const tStories = useTranslations("tooltips.stories");
	const quickPreviewId = useId();
	const tCommon = useTranslations("tooltips.common");
	const tDownload = useTranslations("projects.stories.download");
	const tDuplicates = useTranslations("projects.stories.duplicates");
	const tConvert = useTranslations("projects.stories.convertKind");
	const tReadiness = useTranslations("projects.stories.readiness");
	const queryClient = useQueryClient();
	const lastActivityAt = story.lastEditedAt ?? story.createdAt;
	// Per-format download actions for the kebab Download submenu. The hook
	// is the same one `StoryDownloadDropdown` consumes, so the kebab and the
	// in-context dropdowns both use useStoryDownloadActions.
	const downloadActions = useStoryDownloadActions(story, {
		id: projectId,
		name: projectName ?? story.identifier,
	});
	const [tasksExpanded, setTasksExpanded] = useState(false);
	const storyHasActiveRun = hasActiveCodingRunOnStory(story);
	const storyHasActiveStoryLevelRun = hasActiveStoryLevelCodingRun(story);
	const canStartImplementationBase =
		Boolean(onStartImplementationSession) &&
		canExecuteAgents &&
		!readOnlyMode &&
		story.draftingStage === "PUBLISHED" &&
		story.deliveryTrack !== "DEFER";
	const canStartImplementation =
		canStartImplementationBase && !storyHasActiveRun;
	const canImplementTask =
		canStartImplementationBase && !storyHasActiveStoryLevelRun;
	const startImplementationDisabledReason = !canExecuteAgents
		? "You do not have permission to execute coding runs on this project."
		: readOnlyMode
			? "Project is in read-only mode."
			: story.draftingStage !== "PUBLISHED"
				? tReadiness("startWork.blockedNotPublished")
				: story.deliveryTrack === "DEFER"
					? "Deferred items cannot start an implementation session."
					: storyHasActiveRun
						? "An implementation session is already active on this feature."
						: null;
	const [isRenaming, setIsRenaming] = useState(false);
	const [renameValue, setRenameValue] = useState(story.title);
	const [isOpeningDetails, setIsOpeningDetails] = useState(false);
	const [syncConfirm, setSyncConfirm] = useState<{
		direction: "push" | "pull";
	} | null>(null);
	const [pmFailurePanelOpen, setPmFailurePanelOpen] = useState(false);
	const tDetailLoad = useTranslations("projects.stories.roadmapUi");
	const [conflictDialogOpen, setConflictDialogOpen] = useState(false);
	const conflictDetail = useQuery({
		...orpc.projects.stories.get.queryOptions({
			input: { projectId, storyId: story.id, organizationId },
		}),
		enabled: conflictDialogOpen,
	});

	useDetailLoadFeedback(
		conflictDialogOpen,
		conflictDetail,
		() => {
			setConflictDialogOpen(false);
			setPmConflictPreview(null);
		},
		tDetailLoad("detailLoadFailed"),
	);

	const [pmConflictPreview, setPmConflictPreview] =
		useState<ConflictPreview | null>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const secondaryRef = useRef<HTMLDivElement>(null);
	const [hiddenMetadata, setHiddenMetadata] = useState<string[]>([]);

	// Kanban integration — queue the story then navigate (auto-pull fires on kanban:ready)
	const { mutateAsync: queueForKanban, isPending: isQueuingForKanban } =
		useMutation(orpc.projects.stories.queueForKanban.mutationOptions());

	const handleOpenInKanban = async (): Promise<void> => {
		try {
			await queueForKanban({
				projectId,
				storyId: story.id,
				organizationId: organizationId ?? null,
			});
		} catch {
			// Queue failure is non-fatal — still open kanban, pull will retry next time
		}
		router.push(buildProjectKanbanRoute(pathname, story.id));
	};

	const completedTasks = story.tasks.filter((t) => t.isCompleted).length;
	const totalTasks = story.tasks.length;
	const taskSessionSummary = summarizeTaskSessionVisibility(story.tasks);
	const storyRunLinks = story.latestCodingRun
		? getImplementationSessionLinks({
				provider: story.latestCodingRun.provider,
				externalUrl: story.latestCodingRun.externalUrl,
				providerMetadata: story.latestCodingRun.providerMetadata,
			})
		: null;
	const primaryTaskLabel = formatPrimaryTaskLabel(
		story.latestCodingRun?.storyTask,
	);
	const {
		attributes,
		listeners,
		setNodeRef,
		transform,
		transition,
		isDragging,
	} = useSortable({
		id: story.id,
		disabled: !canReorder,
		data: { type: "story" },
	});
	const dragStyle = {
		transform: CSS.Transform.toString(transform),
		transition,
	};

	const prefetchStoryDetails = () => {
		if (!projectId || !story.id) {
			return;
		}
		router.prefetch?.(
			buildStoryDetailsRoute(basePath, projectId, story.id),
		);
	};

	const openStoryDetails = () => {
		if (isOpeningDetails) {
			return;
		}
		setIsOpeningDetails(true);
		// Safety: if we're still mounted after 4s (e.g. navigation was blocked
		// by codingRunPendingRef guard or aborted), unlock the card.
		setTimeout(() => setIsOpeningDetails(false), 4000);
		if (onOpenDetails) {
			onOpenDetails(story.id);
			return;
		}
		onSelect(story.id);
	};

	// Right-click / middle-click / keyboard "Open in new tab" handler. Uses the
	// shared `buildStoryDetailsRoute` helper so the destination is guaranteed
	// to match the row's left-click navigation (FR-14). Silent no-op when the
	// inputs are not yet resolved (FR-13).
	//
	// When fabric.pro is installed as a PWA, modern Chrome routes any in-scope
	// navigation — declarative `<a target="_blank">`, programmatic anchor
	// clicks, and `window.open(url, '_blank', ...)` — into the standalone
	// Fabric PWA window. The only reliable source-side bypass is to open
	// `about:blank` first (a same-origin `about:` window not in any PWA
	// scope) and then assign `w.location.href` to navigate the new tab to
	// the target URL. `w.opener = null` severs the backref so the opened
	// tab cannot manipulate this one via `window.opener`, preserving the
	// security guarantee normally provided by `rel="noopener"`. Early-return
	// when the initial `window.open` returns `null` so popup-blocked clicks
	// stay silent instead of leaving a stuck-on-about:blank tab.
	const openInNewTab = (trigger: BacklogContextMenuPayload["trigger"]) => {
		if (!projectId || !story.id) {
			return;
		}
		const url = buildStoryDetailsRoute(basePath, projectId, story.id);
		const w = window.open("about:blank", "_blank");
		if (!w) {
			return;
		}
		w.opener = null;
		w.location.href = url;
		analytics.trackEvent(BACKLOG_CONTEXT_MENU_EVENT, { trigger });
	};

	// Focus input when rename mode starts
	useEffect(() => {
		if (isRenaming) {
			inputRef.current?.focus();
		}
	}, [isRenaming]);

	// Reset transient opening state when this component is showing a different story.
	useEffect(() => {
		setIsOpeningDetails(false);
	}, [story.id]);

	const renameMutation = useMutation({
		mutationFn: async (title: string) => {
			return await orpcClient.projects.stories.update({
				projectId,
				storyId: story.id,
				title,
				organizationId: organizationId ?? null,
			});
		},
		onSuccess: () => {
			queryClient.invalidateQueries({
				queryKey: orpc.projects.stories.board.queryKey({
					input: {
						projectId,
						organizationId: organizationId ?? null,
					},
				}),
			});
		},
		onError: (error) => {
			toast.error(`Failed to rename ${storyKindNoun(story.kind)}`, {
				description:
					error instanceof Error ? error.message : String(error),
			});
		},
	});

	const handleRenameCommit = () => {
		const trimmed = renameValue.trim();
		if (!trimmed || trimmed === story.title) {
			setIsRenaming(false);
			setRenameValue(story.title);
			return;
		}
		setIsRenaming(false);
		renameMutation.mutate(trimmed);
	};

	const handleRenameKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
		if (e.key === "Enter") {
			handleRenameCommit();
		} else if (e.key === "Escape") {
			setIsRenaming(false);
			setRenameValue(story.title);
		}
	};

	const isClosed = story.draftingStage === "CLOSED";
	// Right-click acts on the whole selection when this row is part of a
	// multi-selection; otherwise it acts on just this card.
	const bulkMode = isSelected && selectedCount > 1 && bulkActions != null;
	const storiesListQueryKey = orpc.projects.stories.board.queryKey({
		input: {
			projectId,
			organizationId: organizationId ?? null,
		},
	});
	const invalidatePmSyncState = useInvalidatePmSyncState(projectId);

	// F-171 convert-type action (REQ-11, AC10). Flips kind via a dedicated
	// procedure that snaps draftingStage to DRAFT.
	//
	// Fizzy #2048: that procedure now also starts a redraft of the body through
	// the new type's template, asynchronously — so the flip resolving is NOT
	// the conversion finishing. The card follows the redraft through the
	// persisted job row (`useStoryKindRegeneration`), never a local flag: this
	// row unmounts and remounts freely as the roadmap re-renders and filters.
	const [convertDialogOpen, setConvertDialogOpen] = useState(false);
	const convertBlockedByDefer = isConvertKindBlockedByDefer(story);
	const targetKind: "BUG" | "FEATURE" =
		story.kind === "BUG" ? "FEATURE" : "BUG";
	const invalidateAfterRegeneration = useInvalidateStoryAfterRegeneration(
		projectId,
		story.id,
		organizationId ?? null,
	);
	const regeneration = useStoryKindRegeneration({
		projectId,
		storyId: story.id,
		organizationId: organizationId ?? null,
		onCompleted: invalidateAfterRegeneration,
		onFailed: invalidateAfterRegeneration,
	});
	const convertKindMutation = useMutation({
		mutationFn: async () => {
			return await orpcClient.projects.stories.convertKind({
				projectId,
				storyId: story.id,
				organizationId: organizationId ?? null,
				targetKind,
			});
		},
		onSuccess: (result) => {
			// The type has changed; the rewrite has not run. The previous copy
			// ("Converted to bug") claimed a finished conversion.
			toast.success(
				targetKind === "BUG"
					? tConvert("startedBug")
					: tConvert("startedFeature"),
				{ description: tConvert("startedDescription") },
			);
			setConvertDialogOpen(false);
			if (result?.regeneration?.workflowId) {
				watchStoryKindRegeneration(story.id);
			}
			queryClient.invalidateQueries({ queryKey: storiesListQueryKey });
		},
		onError: (error) => {
			toast.error(
				error instanceof Error ? error.message : "Failed to convert",
			);
		},
	});

	const changePriorityMutation = useMutation({
		mutationFn: async (
			newPriority: "P0_CRITICAL" | "P1_HIGH" | "P2_MEDIUM" | "P3_LOW",
		) => {
			return await orpcClient.projects.stories.update({
				projectId,
				storyId: story.id,
				organizationId: organizationId ?? null,
				priority: newPriority,
			});
		},
		onSuccess: (_data, newPriority) => {
			const label =
				PRIORITY_OPTIONS.find((p) => p.value === newPriority)?.label ??
				newPriority;
			toast.success(`Priority changed to ${label}`);
			queryClient.invalidateQueries({ queryKey: storiesListQueryKey });
		},
		onError: (error) => {
			toast.error("Failed to change priority", {
				description: (error as Error).message,
			});
		},
	});

	// The per-item AI pass — shared hook, so the toast (band move + rationale)
	// and history-cache refresh match the Priority view's sparkle exactly.
	const aiReassessEligible = useAiReassessEligibility({
		projectId,
		organizationId: organizationId ?? null,
		draftingStage: story.draftingStage,
		statusId: story.statusId,
	});
	const aiReprioritizeMutation = useAiReprioritizeStory({
		projectId,
		organizationId: organizationId ?? null,
		onApplied: () => {
			queryClient.invalidateQueries({ queryKey: storiesListQueryKey });
		},
	});

	const closeReopenMutation = useMutation({
		mutationFn: async (targetStage: "CLOSED" | "DRAFT") => {
			return await orpcClient.projects.stories.updateDraftingStage({
				projectId,
				storyId: story.id,
				organizationId: organizationId ?? null,
				targetStage,
			});
		},
		onMutate: async (targetStage) => {
			await queryClient.cancelQueries({ queryKey: storiesListQueryKey });
			const previousList = queryClient.getQueryData(storiesListQueryKey);
			queryClient.setQueryData<{ stories: UserStory[] } | undefined>(
				storiesListQueryKey,
				(old) => {
					if (!old || !Array.isArray(old.stories)) {
						return old;
					}
					return {
						...old,
						stories: old.stories.map((s) =>
							s.id === story.id
								? { ...s, draftingStage: targetStage }
								: s,
						),
					};
				},
			);
			return { previousList };
		},
		onError: (error, _vars, context) => {
			if (context?.previousList !== undefined) {
				queryClient.setQueryData(
					storiesListQueryKey,
					context.previousList,
				);
			}
			// Readiness gate (plan Slice 5): show the gap list, not a generic error.
			const gaps = getReadinessErrorGaps(error);
			if (gaps) {
				toast.error(tReadiness("toasts.notReadyTitle"), {
					description:
						gaps.missing.length > 0
							? gaps.missing
									.map((gap) => tReadiness(`gaps.${gap}`))
									.join(", ")
							: error instanceof Error
								? error.message
								: undefined,
				});
				return;
			}
			toast.error(
				error instanceof Error
					? error.message
					: `Failed to update ${storyKindNoun(story.kind)}`,
			);
		},
		onSuccess: (data, targetStage) => {
			// GOVERNED review: recorded as a request, not applied yet.
			if (getPendingStageRequest(data)) {
				toast.info(tReadiness("toasts.sentForApproval"), {
					description: tReadiness(
						"toasts.sentForApprovalDescription",
					),
				});
				return;
			}
			toast.success(
				targetStage === "CLOSED"
					? `${STORY_KIND_LABELS[story.kind]} hidden`
					: `${STORY_KIND_LABELS[story.kind]} unhidden`,
			);
		},
		onSettled: () => {
			queryClient.invalidateQueries({ queryKey: storiesListQueryKey });
		},
	});

	const retryPmSyncMutation = useMutation({
		mutationFn: async (pushAnyway: boolean) => {
			return await orpcClient.projects.stories.retryPmSync({
				projectId,
				storyId: story.id,
				pushAnyway,
				organizationId: organizationId ?? null,
			});
		},
		onSuccess: () => {
			toast.success("Sync queued");
			invalidatePmSyncState();
		},
		onError: (error) => {
			toast.error("Failed to queue sync", {
				description:
					error instanceof Error ? error.message : String(error),
			});
		},
	});

	// "Unlink & re-create" for a deleted PM card: severs the dead link then
	// re-syncs, so the push takes the CREATE path and makes a fresh card. A
	// deliberate user action (the failure panel's primary CTA for a missing card).
	const unlinkRecreateMutation = useMutation({
		mutationFn: async () => {
			return await orpcClient.projects.stories.retryPmSync({
				projectId,
				storyId: story.id,
				unlinkFirst: true,
				organizationId: organizationId ?? null,
			});
		},
		onSuccess: () => {
			toast.success("Unlinked — re-creating in your PM tool");
			invalidatePmSyncState();
		},
		onError: (error) => {
			toast.error("Failed to unlink & re-create", {
				description:
					error instanceof Error ? error.message : String(error),
			});
		},
	});

	// Link to existing item: link the unlinked story to the PM item an
	// unconfirmed create made, instead of creating another.
	const linkPmItemMutation = useLinkStoryPmItem({
		projectId,
		storyId: story.id,
		organizationId: organizationId ?? null,
		pmToolName,
	});

	// Relink: an override push that drops the link to the OTHER PM tool and
	// creates a fresh card in the project's current tool. The failure panel's
	// primary CTA for a "synced to a different PM tool" (PM_TOOL_MISMATCH) error,
	// where a plain retry does not clear the mismatch. Mirrors the roadmap's
	// migrate-confirm flow so the editor chip + roadmap card behave the same.
	const relinkMutation = useMutation({
		mutationFn: async () => {
			return await orpcClient.projects.stories.sync({
				projectId,
				storyId: story.id,
				organizationId: organizationId ?? null,
				direction: "push",
				overrideMismatch: true,
			});
		},
		onSuccess: () => {
			toast.success(`Re-linking to ${pmToolName}…`);
			invalidatePmSyncState();
		},
		onError: (error) => {
			// The push may have stamped the row FAILED (e.g. a legacy link to
			// another PM tool); refetch so the failure panel shows it.
			invalidatePmSyncState();
			toast.error("Failed to relink", {
				description:
					error instanceof Error ? error.message : String(error),
			});
		},
	});

	const previewConflictMutation = useMutation({
		mutationFn: async () => {
			return await orpcClient.projects.stories.checkPmSyncConflicts({
				projectId,
				items: [{ id: story.id, itemType: "story" }],
				organizationId: organizationId ?? null,
			});
		},
		onSuccess: async (data) => {
			const result = data.results[0];
			// The current user's PM connection couldn't load the PM side
			// (credentials missing/expired, no board access, …). Do NOT
			// auto-dismiss the conflict below — that would silently clear an
			// unresolved conflict for a teammate who simply hasn't connected
			// their own PM account. Open the dialog with an actionable error.
			if (result?.pmError) {
				setPmConflictPreview({
					pmTool: result.pmTool ?? null,
					pmError: result.pmError,
				});
				setConflictDialogOpen(true);
				return;
			}
			if (result?.hasConflict && result.pmCurrent) {
				setPmConflictPreview({
					pmCurrent: result.pmCurrent,
					pmUrl: result.pmUrl,
					pmTool: result.pmTool,
				});
				setConflictDialogOpen(true);
				return;
			}
			// Preview just verified PM matches the Fabric baseline, so the
			// stored CONFLICT flag is stale. Auto-clear it so the badge does
			// not persist as a dead-end the user cannot dismiss.
			try {
				await orpcClient.projects.stories.dismissPmSyncConflict({
					projectId,
					storyId: story.id,
					organizationId: organizationId ?? null,
				});
			} catch {
				// Best-effort: if the dismiss call fails, fall through to the
				// refetch — the badge stays but the user is no worse off.
			}
			toast.info("No conflict detected", {
				description:
					"PM ticket matches Fabric — clearing the conflict.",
			});
			// Clearing a conflict must also refresh the Review Center count,
			// not just the roadmap list — same contract as a dialog resolve.
			invalidatePmSyncState();
		},
		onError: (error) => {
			toast.error("Failed to load PM ticket", {
				description:
					error instanceof Error ? error.message : String(error),
			});
		},
	});

	// "Synced to {X}" must describe the tool that this specific row was
	// actually synced to, not the project's currently configured PM tool.
	// When a project switches integrations (e.g. Fizzy → ADO) historical
	// rows keep their externalUrl pointing at the old tool; showing the
	// new tool's name above a link that opens the old tool is the bug.
	// Falls back to the project-level pmToolName when the URL host is
	// unknown or the story isn't synced.
	const linkedPmToolName =
		pmDetectedTypeDisplayName(detectPMTypeFromUrl(story.externalUrl)) ??
		pmToolName;

	// PM terminal-status checkmark (card #1360 Phase A). Reuse the friendlier
	// `linkedPmToolName` (with its project-level fallback) rather than a weaker
	// "PM tool" default.
	const pmTerminalTooltip = story.pmTicketTerminalStatus
		? `Marked ${story.pmTicketTerminalStatus} in ${linkedPmToolName}`
		: `Reached a terminal status in ${linkedPmToolName}`;
	const pmTicketStatusLabel = story.pmTicketStatus
		? tRow("pmTicketStatus", {
				tool: linkedPmToolName,
				status: story.pmTicketStatus,
			})
		: null;

	// Primary columns stay fixed. Saved card-field order arranges the secondary
	// metadata, including track/estimate in the Title field's slot.
	const fieldOrder = columnOrder ?? DEFAULT_ROADMAP_COLUMN_ORDER;
	const orderOf = (key: RoadmapFieldKey) => fieldOrder.indexOf(key) + 1;

	const pointsSignal =
		story.storyPoints != null ? (
			<span
				data-secondary-kind="points"
				style={{ order: orderOf("size") }}
			>
				{tRow("points", { count: story.storyPoints })}
			</span>
		) : null;

	const renderColumnCell = (key: RoadmapColumnKey) => {
		switch (key) {
			case "source":
				return (
					<span
						key={key}
						data-secondary-kind="source"
						style={{ order: orderOf(key) }}
					>
						<SourceChip source={story.source} variant="list" />
					</span>
				);
			case "size":
				return (
					<span
						key={key}
						data-secondary-kind="size"
						style={{ order: orderOf(key) }}
						className="inline-flex items-center gap-2"
					>
						{story.size && (
							<span>
								{tRow("size")}: {getSizeLabel(story.size)}
							</span>
						)}
					</span>
				);
			case "tags":
				if (!story.tags?.length) {
					return null;
				}
				return (
					<span
						key={key}
						data-secondary-kind="tags"
						data-secondary-label={story.tags
							?.map((tag) => tag.value)
							.join(", ")}
						style={{ order: orderOf(key) }}
						className="inline-flex items-center gap-2"
					>
						<span
							data-tags-full
							className="inline-flex items-center gap-2"
						>
							{(story.tags ?? []).slice(0, 2).map((tag) => (
								<Badge
									key={tag.id}
									variant="outline"
									className="bg-muted/50 px-1 py-0 text-xs font-sans"
								>
									{tag.value}
								</Badge>
							))}
							{(story.tags?.length ?? 0) > 2 && (
								<Tooltip>
									<TooltipTrigger asChild>
										<button
											type="button"
											className="shrink-0 font-sans"
											onClick={(event) =>
												event.stopPropagation()
											}
											aria-label={story.tags
												?.map((tag) => tag.value)
												.join(", ")}
										>
											{tRow("moreTags", {
												count:
													(story.tags?.length ?? 0) -
													2,
											})}
										</button>
									</TooltipTrigger>
									<TooltipContent>
										{story.tags
											?.map((tag) => tag.value)
											.join(", ")}
									</TooltipContent>
								</Tooltip>
							)}
						</span>
						<button
							type="button"
							data-tags-compact
							style={{ display: "none" }}
							className="hidden shrink-0 rounded border border-border/50 bg-muted/50 px-1 font-sans"
							aria-label={story.tags
								?.map((tag) => tag.value)
								.join(", ")}
							title={story.tags
								?.map((tag) => tag.value)
								.join(", ")}
							onClick={(event) => event.stopPropagation()}
						>
							{tRow("tagCount", {
								count: story.tags?.length ?? 0,
							})}
						</button>
					</span>
				);
			default:
				return null;
		}
	};
	const stageMeta = maturationV2
		? MATURATION_STATUS_META[getMaturationStatus(story)]
		: DRAFTING_STAGE_META[story.draftingStage];

	const trackSignals = (
		<Fragment>
			{/* Delivery track chip (hidden while unclassified) */}
			{story.deliveryTrack && story.deliveryTrack !== "UNCLASSIFIED" && (
				<Tooltip>
					<TooltipTrigger asChild>
						<span
							data-testid="delivery-track-chip"
							data-secondary-kind="track"
							style={{ order: orderOf("title") }}
							className={cn(
								"inline-flex items-center gap-1 text-xs text-muted-foreground",
								// Deferred reads as struck through, not faded: a
								// 60% fade took the label to 2.7:1 (Fizzy #1444).
								story.deliveryTrack === "DEFER" &&
									"line-through",
							)}
						>
							{tRow("track")}: {tRow(story.deliveryTrack)}
						</span>
					</TooltipTrigger>
					<TooltipContent className="max-w-xs">
						<p className="font-medium">
							{DELIVERY_TRACK_META[story.deliveryTrack].label}
							{story.trackSetBy
								? ` · ${story.trackSetBy === "AI" ? "AI" : "Human"}`
								: ""}
						</p>
						<p className="mt-1 text-xs text-muted-foreground">
							{story.trackRationale?.trim() ||
								DELIVERY_TRACK_META[story.deliveryTrack]
									.description}
						</p>
						<p className="mt-1 text-xs text-muted-foreground">
							{tStories(`track.${story.deliveryTrack}`)}
						</p>
					</TooltipContent>
				</Tooltip>
			)}

			{/* Estimate confidence (inverted-loop Slice 7) */}
			{story.estimateConfidence && (
				<Tooltip>
					<TooltipTrigger asChild>
						<span
							data-testid="estimate-confidence-chip"
							data-secondary-kind="estimate"
							style={{ order: orderOf("title") }}
							className="text-xs text-muted-foreground"
						>
							{tRow("estimate")}: {tRow(story.estimateConfidence)}
						</span>
					</TooltipTrigger>
					<TooltipContent className="max-w-xs">
						<p className="font-medium">
							{
								ESTIMATE_CONFIDENCE_META[
									story.estimateConfidence
								].label
							}
						</p>
						<p className="mt-1 text-xs text-muted-foreground">
							{
								ESTIMATE_CONFIDENCE_META[
									story.estimateConfidence
								].description
							}
						</p>
						<p className="mt-1 text-xs text-muted-foreground">
							{tStories(`confidence.${story.estimateConfidence}`)}
							{story.deliveryTrack === "SPIKE"
								? ` ${tStories("confidenceSpikeLock")}`
								: ""}
						</p>
					</TooltipContent>
				</Tooltip>
			)}
		</Fragment>
	);
	const statusSignals = (
		<div
			data-secondary-kind="flags"
			className="flex shrink-0 items-center gap-1 overflow-hidden [&>span]:px-1 [&>button]:px-1 [&>span]:text-[10.5px] [&>button]:text-[10.5px] [&>output]:text-[10.5px] [&>span]:rounded [&>button]:rounded [&>output]:rounded"
			style={{ order: orderOf("flags") }}
		>
			{isOpeningDetails && (
				<Loader2Icon
					data-loading-spinner
					className="size-3.5 shrink-0 animate-spin text-primary"
				/>
			)}

			{/* Fizzy #2048 — the body redraft a type change
								    started. Ungated by `columns.flags`: this is
								    transient state about work happening right
								    now, not a display preference, and a refused
								    redraft is the only signal that the content
								    on this card is still the old type's. */}
			<StoryKindRegenerationBadge state={regeneration} />

			{columns?.flags !== false && story.blocked && (
				<BlockedBadge
					tooltip={
						story.blockedReason ?? "This work item is blocked."
					}
				/>
			)}

			{columns?.flags !== false &&
				story.kind === "BUG" &&
				story.needsMoreInfo && (
					<NeedsMoreInfoBadge
						tooltip={
							<>
								The AI couldn't act on this report yet. Edit the
								description and click "Re-evaluate Bug".
							</>
						}
					/>
				)}

			{/* Possible-duplicate chip (from the roadmap duplicate scan) */}
			{columns?.flags !== false &&
				duplicateInfo &&
				duplicateInfo.count > 0 && (
					<DuplicateBadge
						count={duplicateInfo.count}
						variant={
							duplicateInfo.overlapOnly ? "overlap" : "duplicate"
						}
						tooltip={
							duplicateInfo.partnerTitles.length > 0
								? tDuplicates(
										duplicateInfo.overlapOnly
											? "chipTooltipOverlapKnown"
											: "chipTooltipKnown",
										{
											titles: duplicateInfo.partnerTitles.join(
												"; ",
											),
										},
									)
								: tDuplicates(
										duplicateInfo.overlapOnly
											? "chipTooltipOverlapGeneric"
											: "chipTooltipGeneric",
									)
						}
						onClick={duplicateInfo.onResolve}
					/>
				)}

			{/* Declined-duplicate chip — this item was merged into a
								    survivor and moved to the closed stage. */}
			{columns?.flags !== false && story.mergedIntoStoryId && (
				<DeclinedDuplicateBadge
					mergedIntoIdentifier={mergedIntoIdentifier}
				/>
			)}

			{/* PM terminal-status checkmark (card #1360). Shown whenever the
							    linked ticket is terminal — independent of draftingStage, so
							    it appears on hidden items under "Show Closed" too. */}
			{story.pmTicketTerminal && (
				<Tooltip>
					<TooltipTrigger asChild>
						<span
							className="flex shrink-0 items-center text-success"
							role="img"
							aria-label={pmTerminalTooltip}
						>
							<CircleCheckBigIcon className="size-3.5" />
						</span>
					</TooltipTrigger>
					<TooltipContent>{pmTerminalTooltip}</TooltipContent>
				</Tooltip>
			)}

			{/* Task count toggle */}
			{totalTasks > 0 && (
				<button
					type="button"
					onClick={(e) => {
						e.stopPropagation();
						setTasksExpanded(!tasksExpanded);
					}}
					className="flex shrink-0 items-center gap-0.5 rounded-md px-1 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-background/70 hover:text-foreground"
				>
					{tasksExpanded ? (
						<ChevronDownIcon className="size-3" />
					) : (
						<ChevronRightIcon className="size-3" />
					)}
					<span>
						{completedTasks}/{totalTasks}
					</span>{" "}
					<span>{tRow("tasks")}</span>
				</button>
			)}

			{/* Aggregated agent status across tasks */}
			{(() => {
				const workingCount = story.tasks.filter((t) =>
					ACTIVE_AGENT_STATUSES.has(t.agentStatus ?? ""),
				).length;
				const awaitingCount = story.tasks.filter((t) =>
					AWAITING_AGENT_STATUSES.has(t.agentStatus ?? ""),
				).length;
				if (workingCount > 0) {
					return (
						<Tooltip>
							<TooltipTrigger asChild>
								<button
									type="button"
									onClick={(e) => {
										e.stopPropagation();
										setTasksExpanded(true);
									}}
									className="flex shrink-0 items-center gap-1 rounded-full border border-primary/20 bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary-active transition-colors hover:bg-primary/15"
								>
									<Loader2Icon className="size-3 animate-spin" />
									{workingCount} agent
									{workingCount > 1 ? "s" : ""} working
								</button>
							</TooltipTrigger>
							<TooltipContent>
								{workingCount} task
								{workingCount > 1 ? "s" : ""} being worked on by
								agents
							</TooltipContent>
						</Tooltip>
					);
				}
				if (awaitingCount > 0) {
					return (
						<Tooltip>
							<TooltipTrigger asChild>
								<button
									type="button"
									onClick={(e) => {
										e.stopPropagation();
										setTasksExpanded(true);
									}}
									className="flex shrink-0 items-center gap-1 rounded-full border border-highlight/20 bg-highlight/10 px-1.5 py-0.5 text-xs font-medium text-highlight transition-colors hover:bg-highlight/15"
								>
									<PauseIcon className="size-3" />
									{awaitingCount} awaiting
								</button>
							</TooltipTrigger>
							<TooltipContent>
								{awaitingCount} task
								{awaitingCount > 1 ? "s" : ""} waiting for
								approval
							</TooltipContent>
						</Tooltip>
					);
				}
				return null;
			})()}

			{taskSessionSummary.activeCount > 0 && (
				<button
					type="button"
					onClick={(e) => {
						e.stopPropagation();
						setTasksExpanded(true);
					}}
					className="shrink-0 rounded-full border border-primary/20 bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary-active transition-colors hover:bg-primary/15"
				>
					{taskSessionSummary.activeCount} task session
					{taskSessionSummary.activeCount === 1 ? "" : "s"}
				</button>
			)}

			{taskSessionSummary.reviewCount > 0 && (
				<button
					type="button"
					onClick={(e) => {
						e.stopPropagation();
						setTasksExpanded(true);
					}}
					className="shrink-0 rounded-full border border-highlight/20 bg-highlight/10 px-1.5 py-0.5 text-xs font-medium text-highlight transition-colors hover:bg-highlight/15"
				>
					{taskSessionSummary.reviewCount} need review
				</button>
			)}

			{/* Coding run status — clicking opens the timeline dialog;
				    session/PR links are available inside that dialog,
				    so the badge here is kept as a pure status indicator
				    to avoid nesting <a> inside <button>. */}
			{primaryTaskLabel && (
				<button
					type="button"
					onClick={(e) => {
						e.stopPropagation();
						onCodingRunClick?.(story.latestCodingRun?.id ?? "");
					}}
					className="shrink-0 rounded-full border border-highlight/20 bg-highlight/10 px-1.5 py-0.5 text-xs font-medium text-highlight transition-colors hover:bg-highlight/15"
				>
					Primary task: {story.latestCodingRun?.storyTask?.identifier}
				</button>
			)}

			{shouldShowCodingRun(story.latestCodingRun) &&
				story.latestCodingRun && (
					<div className="flex items-center gap-1 shrink-0">
						<Tooltip>
							<TooltipTrigger asChild>
								<button
									type="button"
									onClick={(e) => {
										e.stopPropagation();
										onCodingRunClick?.(
											story.latestCodingRun?.id ?? "",
										);
									}}
									className="shrink-0"
								>
									<CodingRunStatusBadge
										status={
											story.latestCodingRun
												.status as Parameters<
												typeof CodingRunStatusBadge
											>[0]["status"]
										}
										provider={
											story.latestCodingRun.provider
										}
										externalStatus={
											story.latestCodingRun.externalStatus
										}
										providerMetadata={
											story.latestCodingRun
												.providerMetadata
										}
									/>
								</button>
							</TooltipTrigger>
							<TooltipContent>
								View coding run details
							</TooltipContent>
						</Tooltip>

						{storyRunLinks?.projectUrl && (
							<Tooltip>
								<TooltipTrigger asChild>
									<a
										href={storyRunLinks.projectUrl}
										target="_blank"
										rel="noopener noreferrer"
										aria-label="Open linked Vibe project"
										onClick={(e) => e.stopPropagation()}
										className="text-muted-foreground hover:text-foreground"
									>
										<FolderKanbanIcon className="size-3" />
									</a>
								</TooltipTrigger>
								<TooltipContent>
									Open linked Vibe project
								</TooltipContent>
							</Tooltip>
						)}
						{storyRunLinks?.issueUrl && (
							<Tooltip>
								<TooltipTrigger asChild>
									<a
										href={storyRunLinks.issueUrl}
										target="_blank"
										rel="noopener noreferrer"
										aria-label="Open linked Vibe issue"
										onClick={(e) => e.stopPropagation()}
										className="text-muted-foreground hover:text-foreground"
									>
										<GitPullRequestArrowIcon className="size-3" />
									</a>
								</TooltipTrigger>
								<TooltipContent>
									Open linked Vibe issue
								</TooltipContent>
							</Tooltip>
						)}
					</div>
				)}
		</div>
	);
	const activitySignal = (
		<span data-secondary-kind="activity" className="order-last">
			{showProvenance && (
				<Tooltip>
					<TooltipTrigger asChild>
						<span className="text-xs text-muted-foreground tabular-nums">
							{tRow(story.lastEditedAt ? "edited" : "created", {
								age: formatDistanceToNowStrict(
									new Date(lastActivityAt),
									{
										addSuffix: true,
										locale: locale.startsWith("de")
											? de
											: enUS,
									},
								),
							})}
						</span>
					</TooltipTrigger>
					<TooltipContent>
						<div className="space-y-1.5 text-[11px] leading-snug">
							<p>
								<span className="font-medium">Created</span>
								{creatorName ? ` by ${creatorName}` : ""}
								<br />
								{new Date(story.createdAt).toLocaleString()}
								<br />
								<span className="text-muted-foreground">
									{new Date(story.createdAt).toUTCString()}
								</span>
							</p>
							{story.lastEditedAt ? (
								<p>
									<span className="font-medium">Updated</span>
									{story.lastEditedByName
										? ` by ${story.lastEditedByName}`
										: ""}
									<br />
									{new Date(
										story.lastEditedAt,
									).toLocaleString()}
									<br />
									<span className="text-muted-foreground">
										{new Date(
											story.lastEditedAt,
										).toUTCString()}
									</span>
									<br />
									<span className="text-muted-foreground">
										{formatLastEditSource(
											story.lastEditedSource,
											pmToolName ?? null,
										)}
									</span>
								</p>
							) : (
								<p className="text-muted-foreground">
									No edit recorded yet
								</p>
							)}
						</div>
					</TooltipContent>
				</Tooltip>
			)}
		</span>
	);

	useEffect(() => {
		const line = secondaryRef.current;
		if (!line || typeof ResizeObserver === "undefined") {
			return;
		}
		const fitSecondaryGroups = () => {
			const budget = line.clientWidth;
			if (budget <= 0) {
				return;
			}
			const groups = Array.from(
				line.querySelectorAll<HTMLElement>("[data-secondary-kind]"),
			);
			const tags = line.querySelector<HTMLElement>(
				'[data-secondary-kind="tags"]',
			);
			const fullTags =
				tags?.querySelector<HTMLElement>("[data-tags-full]");
			const compactTags = tags?.querySelector<HTMLElement>(
				"[data-tags-compact]",
			);
			for (const group of groups) {
				group.style.display = "";
				group.style.maxWidth = "";
				for (const chip of Array.from(
					group.children,
				) as HTMLElement[]) {
					chip.style.visibility = "";
				}
			}
			if (fullTags) {
				fullTags.style.display = "none";
			}
			if (compactTags) {
				compactTags.style.display = "inline-flex";
			}
			const compactWidth = compactTags?.getBoundingClientRect().width;
			if (fullTags) {
				fullTags.style.display = "";
			}
			if (compactTags) {
				compactTags.style.display = "none";
			}
			const measurements = groups
				.map((group) => ({
					kind: group.dataset.secondaryKind as SecondaryKind,
					width: group.getBoundingClientRect().width,
					compactWidth: group === tags ? compactWidth : undefined,
				}))
				.filter((item) => item.width > 0);
			const { hidden, compactTags: collapseTags } =
				selectSecondaryMetadata(measurements, budget);
			const labels: string[] = [];
			for (const group of groups) {
				const kind = group.dataset.secondaryKind as SecondaryKind;
				if (hidden.has(kind)) {
					labels.push(
						group.dataset.secondaryLabel ||
							group.textContent?.trim() ||
							"",
					);
				}
				group.style.display = hidden.has(kind) ? "none" : "";
			}
			if (fullTags) {
				fullTags.style.display = collapseTags ? "none" : "";
			}
			if (compactTags) {
				compactTags.style.display = collapseTags
					? "inline-flex"
					: "none";
			}
			const flags = groups.find(
				(group) => group.dataset.secondaryKind === "flags",
			);
			if (flags) {
				const chips = (
					Array.from(flags.children) as HTMLElement[]
				).filter((chip) => !chip.hasAttribute("data-loading-spinner"));
				const clippedAt = (reserveSummary: boolean) => {
					flags.style.maxWidth = `${Math.max(0, budget - (reserveSummary ? 32 : 0))}px`;
					const edge = flags.getBoundingClientRect().right;
					return chips.filter(
						(chip) => chip.getBoundingClientRect().right > edge + 1,
					);
				};
				let clipped = clippedAt(labels.length > 0);
				if (labels.length === 0 && clipped.length > 0) {
					clipped = clippedAt(true);
				}
				// Policy selection protects flags; clipping reserves the final
				// affordance before collecting names of chips outside the line.
				for (const chip of clipped) {
					chip.style.visibility = "hidden";
					labels.push(
						chip.getAttribute("aria-label") ||
							chip.textContent?.trim() ||
							"",
					);
				}
			}
			const summary = line.querySelector<HTMLElement>(
				"[data-overflow-summary]",
			);
			if (summary) {
				summary.style.display = labels.length ? "inline-flex" : "none";
			}
			setHiddenMetadata((previous) =>
				previous.join("; ") === labels.join("; ") ? previous : labels,
			);
		};
		const observer = new ResizeObserver(fitSecondaryGroups);
		observer.observe(line);
		for (const group of line.querySelectorAll("[data-secondary-kind]")) {
			observer.observe(group);
		}
		fitSecondaryGroups();
		return () => observer.disconnect();
	}, [
		story,
		columns,
		columnOrder,
		locale,
		duplicateInfo,
		mergedIntoIdentifier,
		isOpeningDetails,
		regeneration.isRunning,
		regeneration.hasRecentFailure,
		tasksExpanded,
		showProvenance,
		creatorName,
		pmToolName,
	]);

	return (
		<div
			ref={setNodeRef}
			id={`story-${story.id}`}
			data-story-id={story.id}
			style={dragStyle}
			// content-visibility lets the browser skip layout/paint for rows
			// scrolled out of view (native render virtualization) — the main
			// fix for scroll jank on large backlogs. The intrinsic-size hint
			// keeps the scrollbar stable; `auto` remembers each row's last
			// rendered height. dnd-kit is unaffected: the actively dragged row
			// keeps its real geometry and keyboard activator mounted (no containment).
			className={cn(
				"group scroll-mt-32 [&:last-child_[data-row-layout]]:border-b-0",
				isDragging
					? "opacity-40"
					: "[content-visibility:auto] [contain-intrinsic-size:auto_64px]",
			)}
		>
			{/* Main row */}
			<ContextMenu>
				<ContextMenuTrigger asChild>
					{/* biome-ignore lint/a11y/noStaticElementInteractions: Radix context trigger; row keyboard activation is conditional and child controls stay independent. */}
					<div
						className={cn(
							STORY_LIST_GRID,
							"border-b border-border/50 h-16 grid-rows-[1.5rem_1.5rem] gap-y-1 py-1 transition-colors cursor-pointer",
							// Zebra striping: alternate rows get a subtle tint so
							// the dense list scans row-by-row.
							zebra ? "bg-muted/25" : "bg-background/35",
							"hover:border-border/70 hover:bg-background/60",
							isSelected &&
								"border-primary/20 bg-primary/[0.08] hover:bg-primary/[0.1]",
							isOpeningDetails &&
								"pointer-events-none opacity-70",
						)}
						data-row-layout
						onMouseEnter={prefetchStoryDetails}
						onFocus={prefetchStoryDetails}
						onMouseDown={(e) => {
							// FR-9: middle-click (button 1) opens the same destination in
							// a new tab. Listening on `mousedown` instead of `auxclick`
							// because Chromium does not reliably fire `auxclick` on
							// non-anchor elements (<div role="button">); mousedown fires
							// universally. `preventDefault()` suppresses the browser's
							// middle-click autoscroll default.
							if (e.button !== 1) {
								return;
							}
							e.preventDefault();
							openInNewTab("middle-click");
						}}
						// FR-10: `tabIndex={0}` is kept on both rename-enabled and
						// rename-disabled branches so the keyboard context-menu
						// trigger (Shift+F10 / application key, handled by Radix)
						// works regardless of `disableInlineRename`. `role="button"`
						// stays ONLY on the rename-disabled branch where the row
						// itself acts as the open-details affordance — adding it
						// elsewhere would break `getAllByRole("button")` filtering in
						// the existing `StoryCard.kebab.test.tsx` (which picks the
						// kebab via a descendant SVG selector and would otherwise
						// resolve to the row first).
						{...(disableInlineRename
							? {
									onClick: openStoryDetails,
									onKeyDown: (
										e: React.KeyboardEvent<HTMLDivElement>,
									) => {
										if (
											e.target === e.currentTarget &&
											(e.key === "Enter" || e.key === " ")
										) {
											e.preventDefault();
											openStoryDetails();
										}
									},
									role: "button" as const,
									tabIndex: 0,
								}
							: { tabIndex: 0 })}
					>
						<div
							data-column="selection"
							className="col-start-1 row-start-1 flex items-center gap-2"
						>
							{/* Drag handle — active only in manual Roadmap order. */}
							{canReorder ? (
								<button
									type="button"
									data-testid="story-card-drag-handle"
									aria-label="Drag to reorder"
									className="shrink-0 cursor-grab rounded-md p-0.5 text-muted-foreground opacity-50 transition-opacity hover:bg-background/70 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
									{...attributes}
									{...listeners}
									onClick={(e) => e.stopPropagation()}
									onMouseDown={(e) => {
										if (e.button === 1) {
											e.stopPropagation();
										}
									}}
								>
									<GripVerticalIcon className="size-3.5" />
								</button>
							) : (
								<Tooltip>
									<TooltipTrigger asChild>
										<span className="flex shrink-0 cursor-not-allowed items-center p-0.5 text-muted-foreground/50">
											<GripVerticalIcon className="size-3.5" />
										</span>
									</TooltipTrigger>
									<TooltipContent>
										Switch sort to “Roadmap order” to
										drag-reorder.
									</TooltipContent>
								</Tooltip>
							)}

							{/* Checkbox */}
							{/* biome-ignore lint/a11y/noStaticElementInteractions: Stops auxiliary clicks from reaching the row; Checkbox provides keyboard interaction. */}
							<div
								className="shrink-0"
								onMouseDown={(e) => {
									if (e.button === 1) {
										e.stopPropagation();
									}
								}}
							>
								<Checkbox
									checked={isSelected}
									onCheckedChange={(checked) =>
										onSelectionChange?.(
											story.id,
											checked === true,
										)
									}
									onClick={(e) => e.stopPropagation()}
									className={cn(
										"size-3.5 transition-opacity",
										!isSelected &&
											"opacity-50 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100",
									)}
									aria-label={`Select ${story.identifier}`}
								/>
							</div>
						</div>
						<div
							data-column="item"
							className="col-start-2 row-start-1 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
						>
							<StoryKindIcon
								kind={story.kind}
								priority={story.priority}
								className="size-3.5 shrink-0"
							/>
							<span className="sr-only">
								{tRow(storyKindNoun(story.kind))}
							</span>
							<span className="shrink-0 whitespace-nowrap tabular-nums">
								<span aria-hidden>#</span>
								<span>{story.identifier}</span>
							</span>
						</div>

						{/* Title */}
						<div
							data-column="title"
							className="col-start-3 row-start-1 min-w-0"
						>
							{isRenaming && !disableInlineRename ? (
								<input
									ref={inputRef}
									value={renameValue}
									onChange={(e) =>
										setRenameValue(e.target.value)
									}
									onKeyDown={handleRenameKeyDown}
									onBlur={handleRenameCommit}
									className="w-full rounded border border-primary/40 bg-background px-1 py-0.5 text-sm text-foreground outline-none focus:ring-1 focus:ring-primary/50"
									onClick={(e) => e.stopPropagation()}
									onMouseDown={(e) => {
										if (e.button === 1) {
											e.stopPropagation();
										}
									}}
									onPointerDown={(e) => e.stopPropagation()}
								/>
							) : (
								<span className="group/title flex min-w-0 items-center gap-1">
									<button
										type="button"
										onClick={(e) => {
											e.stopPropagation();
											openStoryDetails();
										}}
										className="block min-w-0 rounded-sm text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
										aria-label={`Open details for ${story.title}`}
									>
										<span
											data-testid="story-card-title"
											title={story.title}
											className="text-sm text-foreground truncate leading-none hover:text-primary transition-colors block"
										>
											{story.title}
										</span>
									</button>
									{typeof matchPercent === "number" && (
										<span
											data-testid="story-match-percent"
											title="Relevance relative to the best match for this search"
											className="shrink-0 rounded-sm bg-muted px-1 py-px text-[10px] text-muted-foreground tabular-nums"
										>
											{matchPercent}%
										</span>
									)}
									{!disableInlineRename && (
										<Tooltip>
											<TooltipTrigger asChild>
												<button
													type="button"
													onClick={(e) => {
														e.stopPropagation();
														setIsRenaming(true);
														setRenameValue(
															story.title,
														);
													}}
													onPointerDown={(e) =>
														e.stopPropagation()
													}
													className="shrink-0 rounded p-0.5 opacity-0 group-hover/title:opacity-50 hover:!opacity-100 transition-opacity cursor-pointer text-muted-foreground"
													aria-label={`Rename ${storyKindNoun(story.kind)}`}
												>
													<PencilIcon className="size-3" />
												</button>
											</TooltipTrigger>
											<TooltipContent>
												{tCommon("clickToRename", {
													subject: storyKindNoun(
														story.kind,
													),
												})}
											</TooltipContent>
										</Tooltip>
									)}
								</span>
							)}
						</div>

						{/* Status-badge group (Needs more info, duplicates, story
						    points, tasks, agent status). Positioned by the reorderable
						    "flags" field — defaults to right after the title. */}
						<div
							data-row-secondary
							ref={secondaryRef}
							className="col-start-3 col-end-4 row-start-2 flex min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap text-xs text-muted-foreground [&>:empty]:hidden [&>*]:shrink-0 [&_[data-slot=badge]]:text-xs [&_[data-slot=badge]]:font-sans"
						>
							{fieldOrder.map((key) => {
								if (key === "title") {
									return (
										<Fragment key={key}>
											{trackSignals}
										</Fragment>
									);
								}
								if (key === "flags") {
									return (
										<Fragment key={key}>
											{statusSignals}
										</Fragment>
									);
								}
								if (key === "size") {
									return (
										<Fragment key={key}>
											{columns?.size !== false &&
												renderColumnCell(key)}
											{pointsSignal}
										</Fragment>
									);
								}
								if (columns?.[key] === false) {
									return null;
								}
								return renderColumnCell(key);
							})}
							{!fieldOrder.includes("size") && pointsSignal}
							{activitySignal}
							<Tooltip>
								<TooltipTrigger asChild>
									<button
										type="button"
										data-overflow-summary
										style={{
											order: 10000,
											display: "none",
										}}
										className="w-6 shrink-0 items-center justify-center rounded border border-border/50 bg-muted/50 text-xs"
										aria-label={tRow("hiddenMetadata", {
											items: hiddenMetadata.join("; "),
										})}
										onClick={(event) =>
											event.stopPropagation()
										}
									>
										+{hiddenMetadata.length}
									</button>
								</TooltipTrigger>
								<TooltipContent>
									{tRow("hiddenMetadata", {
										items: hiddenMetadata.join("; "),
									})}
								</TooltipContent>
							</Tooltip>
						</div>
						<div
							data-column="priority"
							className="col-start-4 row-start-1"
						>
							<PriorityBand
								priority={story.priority}
								className="text-xs normal-case tracking-normal"
							/>
						</div>
						<div
							data-column="stage"
							className="col-start-5 row-start-1 min-w-0 text-xs"
						>
							{columns?.stage !== false && (
								<span className="flex items-center gap-1.5">
									<span
										aria-hidden
										className={cn(
											"size-2 shrink-0 rounded-full",
											getMaturationStatus(story) ===
												"DISCOVERY"
												? "bg-highlight"
												: getMaturationStatus(story) ===
														"DONE"
													? "bg-success"
													: "bg-muted-foreground",
										)}
									/>
									<span
										className="truncate"
										title={stageMeta?.label}
									>
										{stageMeta?.label}
									</span>
								</span>
							)}
						</div>
						<div
							data-column="pm"
							className="col-start-6 row-start-1 flex min-w-0 items-center gap-1"
						>
							<PmSyncCloudToggle
								storyId={story.id}
								projectId={projectId}
								organizationId={organizationId ?? null}
								pmAutoSyncEnabled={story.pmAutoSyncEnabled}
								externalId={story.externalId ?? null}
								externalUrl={story.externalUrl ?? null}
								hasPmIntegration={hasPMIntegration}
								pmToolName={linkedPmToolName}
								lastPmSyncStatus={
									story.lastPmSyncStatus ?? null
								}
								lastPmSyncError={story.lastPmSyncError ?? null}
								lastSyncedAt={story.lastSyncedAt ?? null}
								source="card"
								className="shrink-0"
								size="sm"
								interactive={false}
							/>
							{/* Linked ticket's native PM status (Fizzy #3088):
							    read-only text, kept apart from the sync chips. */}
							{story.pmTicketStatus && (
								<Tooltip>
									<TooltipTrigger asChild>
										{/* Focusable so a keyboard user can open the
										    tooltip and read a truncated status. */}
										<span
											data-testid="pm-ticket-status"
											// biome-ignore lint/a11y/noNoninteractiveTabindex: tooltip trigger for truncated text
											tabIndex={0}
											className="min-w-0 truncate rounded-sm text-[11px] text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
										>
											<span aria-hidden>
												{story.pmTicketStatus}
											</span>
											<span className="sr-only">
												{pmTicketStatusLabel}
											</span>
										</span>
									</TooltipTrigger>
									<TooltipContent>
										{pmTicketStatusLabel}
									</TooltipContent>
								</Tooltip>
							)}
							{columns?.sync !== false && (
								<>
									{story.lastPmSyncStatus === "FAILED" && (
										<PmSyncFailureBadge
											compactLabel={tRow("syncFailed")}
											className="shrink-0 text-[11px] normal-case tracking-normal px-1 whitespace-nowrap"
											pmToolName={pmToolName}
											onClick={() =>
												setPmFailurePanelOpen(true)
											}
										/>
									)}
									{story.lastPmSyncStatus === "CONFLICT" && (
										<PmSyncConflictBadge
											compactLabel={tRow("syncConflict")}
											className="shrink-0 text-[11px] normal-case tracking-normal px-1 whitespace-nowrap"
											pmToolName={pmToolName}
											loading={
												previewConflictMutation.isPending
											}
											onClick={() =>
												setConflictDialogOpen(true)
											}
										/>
									)}
									{story.lastPmSyncStatus === "PENDING" && (
										<PmSyncPendingIndicator
											className="shrink-0 whitespace-nowrap text-[11px] normal-case tracking-normal px-1"
											compactLabel={tRow("syncing")}
											pmToolName={pmToolName}
										/>
									)}
								</>
							)}
						</div>

						<div
							data-column="actions"
							className="col-start-7 row-start-1"
						>
							{/* Kebab menu */}
							<DropdownMenu>
								<Tooltip>
									<TooltipTrigger asChild>
										<DropdownMenuTrigger asChild>
											<Button
												variant="ghost"
												size="icon"
												className="size-6 shrink-0 rounded-md opacity-50 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 hover:bg-background/70"
												onClick={(e) =>
													e.stopPropagation()
												}
												onMouseDown={(e) => {
													if (e.button === 1) {
														e.stopPropagation();
													}
												}}
												aria-label="Story actions"
											>
												<MoreHorizontalIcon
													strokeWidth={2.5}
													className="size-3.5"
												/>
											</Button>
										</DropdownMenuTrigger>
									</TooltipTrigger>
									<TooltipContent>
										{tStories("storyMoreActions")}
									</TooltipContent>
								</Tooltip>
								<DropdownMenuContent
									align="end"
									aria-describedby={quickPreviewId}
								>
									<StoryQuickPreview
										id={quickPreviewId}
										story={story}
										projectId={projectId}
										organizationId={organizationId ?? null}
									/>
									<DropdownMenuSeparator />
									<DropdownMenuItem
										onClick={openStoryDetails}
									>
										<ExternalLink className="size-4 mr-2" />
										Open details
									</DropdownMenuItem>

									<DropdownMenuSub>
										<DropdownMenuSubTrigger
											onClick={(e) => e.stopPropagation()}
										>
											<DownloadIcon className="size-4 mr-2" />
											{tDownload("action")}
										</DropdownMenuSubTrigger>
										<DropdownMenuSubContent>
											<DropdownMenuItem
												onClick={(e) => {
													e.stopPropagation();
													void downloadActions.downloadMarkdown();
												}}
											>
												<FileCodeIcon className="size-4 mr-2" />
												{tDownload("format.markdown")}
											</DropdownMenuItem>
											<DropdownMenuItem
												onClick={(e) => {
													e.stopPropagation();
													void downloadActions.downloadPdf();
												}}
											>
												<FileTextIcon className="size-4 mr-2" />
												{tDownload("format.pdf")}
											</DropdownMenuItem>
											<DropdownMenuItem
												onClick={(e) => {
													e.stopPropagation();
													void downloadActions.downloadDocx();
												}}
											>
												<FileTextIcon className="size-4 mr-2" />
												{tDownload("format.docx")}
											</DropdownMenuItem>
										</DropdownMenuSubContent>
									</DropdownMenuSub>

									<Tooltip>
										<TooltipTrigger asChild>
											<DropdownMenuItem
												disabled={
													isQueuingForKanban ||
													!hasRepository
												}
												onClick={(e) => {
													e.stopPropagation();
													void handleOpenInKanban();
												}}
											>
												{isQueuingForKanban ? (
													<Loader2Icon className="size-4 mr-2 animate-spin" />
												) : (
													<FolderKanbanIcon className="size-4 mr-2" />
												)}
												Open Fabric Agents Desktop
											</DropdownMenuItem>
										</TooltipTrigger>
										{!hasRepository && (
											<TooltipContent side="left">
												Configure a repository in
												project settings to enable
												Fabric Agents Desktop
											</TooltipContent>
										)}
									</Tooltip>

									{(onStartImplementationSession ||
										onExecuteWithWeave) && (
										<>
											<DropdownMenuSeparator />
											{onStartImplementationSession && (
												<Tooltip>
													<TooltipTrigger asChild>
														<span className="block">
															<DropdownMenuItem
																onClick={() =>
																	onStartImplementationSession(
																		story.id,
																	)
																}
																disabled={
																	!canStartImplementation
																}
															>
																<CodeIcon className="size-4 mr-2" />
																Start
																Implementation
																Session
															</DropdownMenuItem>
														</span>
													</TooltipTrigger>
													{!canStartImplementation &&
														startImplementationDisabledReason && (
															<TooltipContent
																side="left"
																className="max-w-xs"
															>
																{
																	startImplementationDisabledReason
																}
															</TooltipContent>
														)}
												</Tooltip>
											)}
											{onExecuteWithWeave && (
												<DropdownMenuItem
													onClick={() =>
														onExecuteWithWeave(
															story.id,
														)
													}
												>
													<CodeIcon className="size-4 mr-2" />
													Execute with Weave
												</DropdownMenuItem>
											)}
										</>
									)}

									{hasPMIntegration && onSync && (
										<>
											<DropdownMenuSeparator />
											<GatedSyncMenuItem
												direction="push"
												icon={ArrowUpIcon}
												onActivate={(e) => {
													e.stopPropagation();
													if (story.externalId) {
														setSyncConfirm({
															direction: "push",
														});
													} else {
														onSync(
															story.id,
															"push",
														);
													}
												}}
											>
												Push to {pmToolName}
											</GatedSyncMenuItem>
											{story.externalId && (
												<>
													<GatedSyncMenuItem
														direction="pull"
														icon={ArrowDownIcon}
														onActivate={(e) => {
															e.stopPropagation();
															setSyncConfirm({
																direction:
																	"pull",
															});
														}}
													>
														Pull from {pmToolName}
													</GatedSyncMenuItem>
													{getValidExternalUrl(
														story.externalUrl,
													) && (
														<DropdownMenuItem
															onClick={(e) => {
																e.preventDefault();
																e.stopPropagation();
																const url =
																	getValidExternalUrl(
																		story.externalUrl,
																	);
																if (!url) {
																	return;
																}
																// Open `about:blank` first (same-origin,
																// not captured by cross-origin PWAs like
																// Fizzy.io) then navigate to the ticket
																// URL. Reset opener for security.
																const w =
																	window.open(
																		"about:blank",
																		"_blank",
																	);
																if (!w) {
																	return;
																}
																w.opener = null;
																w.location.href =
																	url;
															}}
														>
															<ExternalLinkIcon className="size-4 mr-2" />
															View in{" "}
															{linkedPmToolName}
														</DropdownMenuItem>
													)}
												</>
											)}
										</>
									)}

									<DropdownMenuSub>
										<DropdownMenuSubTrigger
											onClick={(e) => e.stopPropagation()}
										>
											<FlagIcon className="size-4 mr-2" />
											Change priority
										</DropdownMenuSubTrigger>
										<DropdownMenuSubContent>
											{PRIORITY_OPTIONS.map((opt) => {
												const isCurrent =
													story.priority ===
													opt.value;
												return (
													<DropdownMenuItem
														key={opt.value}
														disabled={
															isCurrent ||
															changePriorityMutation.isPending
														}
														onClick={(e) => {
															e.stopPropagation();
															changePriorityMutation.mutate(
																opt.value,
															);
														}}
													>
														<span
															className="size-2 rounded-full mr-2 shrink-0"
															style={{
																backgroundColor:
																	opt.color,
															}}
														/>
														<span>{opt.label}</span>
														{isCurrent ? (
															<CheckIcon
																data-testid="priority-check"
																className="size-4 ml-auto"
															/>
														) : null}
													</DropdownMenuItem>
												);
											})}
											{/* The per-item AI pass — this item only
											    (run independently of the list;
											    that is the roadmap's Re-prioritize
											    button). Hidden, declined and
											    completed items can't be re-assessed
											    (the server refuses them), so no
											    dead entry. */}
											{aiReassessEligible && (
												<>
													<DropdownMenuSeparator />
													<DropdownMenuItem
														disabled={
															aiReprioritizeMutation.isPending
														}
														onClick={(e) => {
															e.stopPropagation();
															aiReprioritizeMutation.mutate(
																{
																	storyId:
																		story.id,
																	withListContext: false,
																},
															);
														}}
													>
														<SparklesIcon className="size-4 mr-2 text-success" />
														<span>
															Re-assess priority
															with AI
														</span>
													</DropdownMenuItem>
												</>
											)}
										</DropdownMenuSubContent>
									</DropdownMenuSub>

									<DropdownMenuSeparator />
									{/* F-171: convert-type — flip BUG ↔ FEATURE */}
									{story.kind !== "INITIATIVE" && (
										<DropdownMenuItem
											disabled={convertBlockedByDefer}
											onClick={(e) => {
												e.stopPropagation();
												setConvertDialogOpen(true);
											}}
										>
											<ArrowLeftRightIcon className="size-4 mr-2" />
											<span className="flex flex-col">
												<span>
													{story.kind === "BUG"
														? "Change to feature"
														: "Change to bug"}
												</span>
												{convertBlockedByDefer ? (
													<span className="max-w-56 text-muted-foreground text-xs">
														{tConvert(
															"deferredBlocked",
														)}
													</span>
												) : null}
											</span>
										</DropdownMenuItem>
									)}
									<DropdownMenuItem
										disabled={closeReopenMutation.isPending}
										onClick={(e) => {
											e.stopPropagation();
											closeReopenMutation.mutate(
												isClosed ? "DRAFT" : "CLOSED",
											);
										}}
									>
										{isClosed ? (
											<RotateCcwIcon className="size-4 mr-2" />
										) : (
											<CircleSlashIcon className="size-4 mr-2" />
										)}
										{isClosed
											? `Unhide ${storyKindNoun(story.kind)}`
											: `Hide ${storyKindNoun(story.kind)}`}
									</DropdownMenuItem>
									<DropdownMenuItem
										onClick={(e) => {
											e.stopPropagation();
											onDelete(story.id);
										}}
										className="text-destructive"
									>
										<Trash2Icon className="size-4 mr-2" />
										Delete
									</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>
						</div>
					</div>
				</ContextMenuTrigger>
				<StoryContextActions
					story={story}
					projectId={projectId}
					organizationId={organizationId}
					basePath={basePath}
					onDelete={onDelete}
					bulkMode={bulkMode}
					selectedCount={selectedCount}
					bulkActions={bulkActions}
				/>
			</ContextMenu>

			{/* Expandable Tasks List */}
			{tasksExpanded && totalTasks > 0 && (
				<div className="space-y-1.5 border-t border-border/50 bg-background/25 py-2 pl-48 pr-4">
					{story.tasks.slice(0, 5).map((task) => (
						<TaskPreviewItem
							key={task.id}
							task={task}
							onToggle={() => onTaskToggle?.(story.id, task.id)}
							onOpenStory={openStoryDetails}
							onImplementTask={
								canImplementTask && onStartImplementationSession
									? () =>
											onStartImplementationSession(
												story.id,
												task.id,
											)
									: undefined
							}
						/>
					))}
					{story.tasks.length > 5 && (
						<button
							type="button"
							onClick={openStoryDetails}
							className="text-xs text-muted-foreground hover:text-primary"
						>
							+{story.tasks.length - 5} more tasks...
						</button>
					)}
				</div>
			)}

			{/* Sync Confirmation Dialog */}
			<AlertDialog
				open={!!syncConfirm}
				onOpenChange={(open) => !open && setSyncConfirm(null)}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>
							{syncConfirm?.direction === "push"
								? `Re-push to ${pmToolName}?`
								: `Pull latest from ${pmToolName}?`}
						</AlertDialogTitle>
						<AlertDialogDescription>
							{syncConfirm?.direction === "push"
								? `This work item is already synced. Re-pushing will overwrite the current ticket content in ${pmToolName}.`
								: `This will overwrite the current Fabric work item content with the latest from ${pmToolName}.`}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>Cancel</AlertDialogCancel>
						<AlertDialogAction
							onClick={() => {
								if (syncConfirm && onSync) {
									onSync(story.id, syncConfirm.direction);
								}
								setSyncConfirm(null);
							}}
						>
							{syncConfirm?.direction === "push"
								? "Re-push"
								: "Pull"}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>

			{/* Unified conflict-resolution dialog — Use Fabric / Use PM / AI
			    merge. Replaces the older PmSyncDiffModal "Push anyway / Skip"
			    push-time surface. `preview` is passed when StoryCard already
			    holds a fetched PM-side snapshot; otherwise the dialog fetches
			    its own single-item preview on open. */}
			{conflictDialogOpen && conflictDetail.isFetching && (
				<output
					aria-live="polite"
					className="text-xs text-muted-foreground"
				>
					{tDetailLoad("detailLoading")}
				</output>
			)}
			<ConflictResolveDialog
				open={conflictDialogOpen && !!conflictDetail.data}
				onOpenChange={(open) => {
					setConflictDialogOpen(open);
					if (!open) {
						setPmConflictPreview(null);
					}
				}}
				projectId={projectId}
				organizationId={organizationId ?? null}
				itemType={story.kind === "BUG" ? "bug" : "story"}
				entityId={story.id}
				fabricTitle={story.title}
				fabricDescription={conflictDetail.data?.story.description ?? ""}
				fabricUpdatedAt={story.lastEditedAt}
				fabricAuthor={story.lastEditedByName}
				fabricSource={story.lastEditedSource}
				identifier={story.identifier}
				preview={pmConflictPreview ?? undefined}
				settingsHref={buildProjectSettingsRoute(basePath, projectId)}
				onResolved={invalidatePmSyncState}
			/>

			{/* PM sync failure side panel — opened from FAILED badge */}
			<PmSyncFailureSidePanel
				open={pmFailurePanelOpen}
				onOpenChange={setPmFailurePanelOpen}
				pmToolName={pmToolName}
				error={story.lastPmSyncError}
				attemptedAt={story.lastPmSyncAttemptAt}
				onRetry={() => {
					retryPmSyncMutation.mutate(false);
					setPmFailurePanelOpen(false);
				}}
				isRetrying={retryPmSyncMutation.isPending}
				onUnlinkRecreate={() => {
					unlinkRecreateMutation.mutate();
					setPmFailurePanelOpen(false);
				}}
				isUnlinking={unlinkRecreateMutation.isPending}
				onLinkExisting={
					story.externalId
						? undefined
						: (id) => linkPmItemMutation.mutateAsync(id)
				}
				onRelink={() => {
					relinkMutation.mutate();
					setPmFailurePanelOpen(false);
				}}
				isRelinking={relinkMutation.isPending}
				settingsHref={buildProjectSettingsRoute(basePath, projectId)}
			/>

			<ConvertKindConfirmDialog
				open={convertDialogOpen}
				onOpenChange={setConvertDialogOpen}
				targetKind={targetKind}
				isPending={convertKindMutation.isPending}
				onConfirm={() => convertKindMutation.mutate()}
			/>
		</div>
	);
}

/**
 * Memoized so an unrelated parent re-render (the roadmap's 3s PM-sync poll,
 * expand/collapse, undo toasts, setting/filter changes) doesn't re-render every
 * card — only those whose props actually change. All callback props are
 * useCallback-stable and story/status/duplicateInfo are referentially stable.
 */
export const StoryCard = memo(StoryCardImpl);

/**
 * Get agent status display properties
 * Includes stuck detection based on running time
 */
function getAgentStatusDisplay(
	status: string | null | undefined,
	agentStartedAt?: Date | null,
) {
	if (!status || status === "idle") {
		return null;
	}

	// Check if agent is stuck (running for > 60 minutes)
	const isRunningStatus = ["running", "working", "executing"].includes(
		status,
	);
	let isStuck = false;
	if (isRunningStatus && agentStartedAt) {
		const runningMinutes =
			(Date.now() - new Date(agentStartedAt).getTime()) / (1000 * 60);
		isStuck = runningMinutes > 60;
	}

	// If stuck, show stuck status
	if (isStuck) {
		return {
			label: "STUCK",
			icon: <XIcon className="size-3" />,
			className: "bg-highlight/10 text-highlight border-highlight/20",
			dotClass: "bg-highlight",
		};
	}

	switch (status) {
		case "running":
		case "working":
		case "executing":
			return {
				label: "WORKING",
				icon: <Loader2Icon className="size-3 animate-spin" />,
				className:
					"bg-primary/10 text-primary-active border-primary/20",
				dotClass: "bg-primary motion-safe:animate-pulse",
			};
		case "paused":
		case "checkpoint":
		case "awaiting_approval":
			return {
				label: "AWAITING",
				icon: <PauseIcon className="size-3" />,
				className: "bg-highlight/10 text-highlight border-highlight/20",
				dotClass: "bg-highlight",
			};
		case "completed":
			return {
				label: "DONE",
				icon: <CheckIcon className="size-3" />,
				className: "bg-success/10 text-success border-success/20",
				dotClass: "bg-success",
			};
		case "failed":
		case "cancelled":
		case "stuck":
			return {
				label:
					status === "cancelled"
						? "STOPPED"
						: status === "stuck"
							? "STUCK"
							: "FAILED",
				icon: <XIcon className="size-3" />,
				className:
					"bg-destructive/10 text-destructive border-destructive/20",
				dotClass: "bg-destructive",
			};
		default:
			return null;
	}
}

/**
 * TaskPreviewItem - Compact task item for story card expansion.
 * Clicking the checkbox toggles task completion; clicking the task title or row
 * opens the parent work item's details view. External `target="_blank"` Vibe
 * links (session/project/issue) stop propagation so they don't navigate the
 * current page.
 */
function TaskPreviewItem({
	task,
	onToggle,
	onOpenStory,
	onImplementTask,
}: {
	task: StoryTask;
	onToggle: () => void;
	onOpenStory?: () => void;
	onImplementTask?: () => void;
}) {
	const agentDisplay = getAgentStatusDisplay(
		task.agentStatus,
		task.agentStartedAt,
	);
	const hasActiveAgent =
		agentDisplay &&
		task.agentStatus !== "completed" &&
		task.agentStatus !== "failed" &&
		task.agentStatus !== "cancelled";
	const hasActiveCodingRun = Boolean(
		task.latestCodingRun &&
			ACTIVE_CODING_RUN_STATUSES.has(task.latestCodingRun.status),
	);
	const taskRunLinks = task.latestCodingRun
		? getImplementationSessionLinks({
				provider: task.latestCodingRun.provider,
				externalUrl: task.latestCodingRun.externalUrl,
				providerMetadata: task.latestCodingRun.providerMetadata,
			})
		: null;

	return (
		// biome-ignore lint/a11y/useKeyWithClickEvents: keyboard activation is handled by the inner task title button and checkbox
		// biome-ignore lint/a11y/noStaticElementInteractions: row click delegates to openStoryDetails while keeping checkbox and links independent
		<div
			onClick={onOpenStory}
			className={cn(
				"flex items-center gap-2 group/task rounded-md transition-colors cursor-pointer",
				hasActiveAgent && "bg-muted/50 px-1.5 py-1 -mx-1.5",
			)}
		>
			<Checkbox
				checked={task.isCompleted}
				onCheckedChange={onToggle}
				className="size-3.5"
				onClick={(e) => e.stopPropagation()}
			/>

			<button
				type="button"
				onClick={(e) => {
					e.stopPropagation();
					onOpenStory?.();
				}}
				className={cn(
					"flex-1 text-left text-xs truncate hover:text-primary transition-colors cursor-pointer focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring rounded-sm",
					task.isCompleted && "line-through text-muted-foreground",
				)}
			>
				{task.title}
			</button>

			{onImplementTask &&
				!task.isCompleted &&
				!hasActiveAgent &&
				!hasActiveCodingRun && (
					<Button
						type="button"
						variant="ghost"
						size="sm"
						onClick={(e) => {
							e.stopPropagation();
							onImplementTask();
						}}
						aria-label={`Implement task ${task.identifier}`}
						data-testid={`roadmap-task-implement-${task.id}`}
						className="h-5 px-1.5 text-[11px] gap-1 opacity-100 sm:opacity-0 sm:group-hover/task:opacity-100 sm:group-focus-within/task:opacity-100 focus-visible:opacity-100 shrink-0"
					>
						<CodeIcon className="size-3" />
						<span>Implement</span>
					</Button>
				)}

			{agentDisplay && (
				<Badge
					variant="outline"
					className={cn(
						"text-[10px] px-1.5 py-0 h-5 gap-1 font-medium border",
						agentDisplay.className,
					)}
				>
					<span
						className={cn(
							"size-1.5 rounded-full",
							agentDisplay.dotClass,
						)}
					/>
					{agentDisplay.label}
				</Badge>
			)}

			{!agentDisplay &&
				shouldShowCodingRun(task.latestCodingRun) &&
				task.latestCodingRun && (
					<div className="flex items-center gap-1.5">
						<CodingRunStatusBadge
							status={
								task.latestCodingRun.status as Parameters<
									typeof CodingRunStatusBadge
								>[0]["status"]
							}
							kind={task.latestCodingRun.kind}
							provider={task.latestCodingRun.provider}
							externalStatus={task.latestCodingRun.externalStatus}
							providerMetadata={
								task.latestCodingRun.providerMetadata
							}
						/>

						{taskRunLinks?.sessionUrl && (
							<Tooltip>
								<TooltipTrigger asChild>
									<a
										href={taskRunLinks.sessionUrl}
										target="_blank"
										rel="noopener noreferrer"
										aria-label="Open workspace session"
										onClick={(e) => e.stopPropagation()}
										className="text-muted-foreground hover:text-foreground"
									>
										<ExternalLinkIcon className="size-3" />
									</a>
								</TooltipTrigger>
								<TooltipContent>
									Open workspace session
								</TooltipContent>
							</Tooltip>
						)}
						{taskRunLinks?.projectUrl && (
							<Tooltip>
								<TooltipTrigger asChild>
									<a
										href={taskRunLinks.projectUrl}
										target="_blank"
										rel="noopener noreferrer"
										aria-label="Open linked Vibe project"
										onClick={(e) => e.stopPropagation()}
										className="text-muted-foreground hover:text-foreground"
									>
										<FolderKanbanIcon className="size-3" />
									</a>
								</TooltipTrigger>
								<TooltipContent>
									Open linked Vibe project
								</TooltipContent>
							</Tooltip>
						)}
						{taskRunLinks?.issueUrl && (
							<Tooltip>
								<TooltipTrigger asChild>
									<a
										href={taskRunLinks.issueUrl}
										target="_blank"
										rel="noopener noreferrer"
										aria-label="Open linked Vibe issue"
										onClick={(e) => e.stopPropagation()}
										className="text-muted-foreground hover:text-foreground"
									>
										<GitPullRequestArrowIcon className="size-3" />
									</a>
								</TooltipTrigger>
								<TooltipContent>
									Open linked Vibe issue
								</TooltipContent>
							</Tooltip>
						)}
					</div>
				)}
		</div>
	);
}
