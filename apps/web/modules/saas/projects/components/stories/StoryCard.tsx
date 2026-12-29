"use client";

import { useAnalytics } from "@analytics";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { detectPMTypeFromUrl, pmDetectedTypeDisplayName } from "@repo/utils";
import { Badge } from "@ui/components/badge";
import { Button } from "@ui/components/button";
import { Checkbox } from "@ui/components/checkbox";
import { ContextMenu, ContextMenuTrigger } from "@ui/components/context-menu";
import {
	DropdownMenu,
	DropdownMenuContent,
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
	CheckIcon,
	ChevronDownIcon,
	ChevronRightIcon,
	CircleCheckBigIcon,
	CodeIcon,
	ExternalLinkIcon,
	FolderKanbanIcon,
	GitPullRequestArrowIcon,
	GripVerticalIcon,
	Loader2Icon,
	MoreHorizontalIcon,
	PauseIcon,
	PencilIcon,
	XIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import {
	type CSSProperties,
	Fragment,
	memo,
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	BACKLOG_CONTEXT_MENU_EVENT,
	type BacklogContextMenuPayload,
} from "../../../../analytics/events/backlog-context-menu";
import type { DuplicateInfo } from "../../hooks/useDuplicateScan";
import {
	DEFAULT_ROADMAP_COLUMN_ORDER,
	isCategoryField,
	type RoadmapCategoryFieldKey,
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
import { storyKindNoun } from "../../lib/roadmap-filters";
import { buildStoryDetailsRoute } from "../../lib/stories/routes";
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
} from "../../lib/stories/types";
import { isPrivateRun, workItemRun } from "../../lib/stories/work-item-run";
import {
	categoryValueNames,
	freeTags,
	type RowCategories,
} from "../../lib/story-category-view";
import { CodingRunStatusBadge } from "../coding-runs/CodingRunStatusBadge";
import { BlockedBadge } from "./BlockedBadge";
import { DeclinedDuplicateBadge } from "./DeclinedDuplicateBadge";
import { DuplicateBadge } from "./DuplicateBadge";
import { isConvertKindBlockedByDefer } from "./lib/convert-kind-availability";
import { NeedsMoreInfoBadge } from "./NeedsMoreInfoBadge";
import { PmSyncCloudToggle } from "./pm-sync/PmSyncCloudToggle";
import { PmSyncConflictBadge } from "./pm-sync/PmSyncConflictBadge";
import { PmSyncFailureBadge } from "./pm-sync/PmSyncFailureBadge";
import { PmSyncPendingIndicator } from "./pm-sync/PmSyncPendingIndicator";
import { PriorityBand } from "./priority/PriorityBand";
import { SourceChip } from "./SourceChip";
import {
	RowTooltip,
	StoryConflictDialogHost,
	StoryConvertKindHost,
	StoryPmFailurePanelHost,
	StoryRenameInput,
	StoryRowMenuItems,
	StorySyncConfirmDialog,
	useOpenedOnce,
} from "./StoryCardOverlays";
import { StoryContextActions } from "./StoryContextActions";
import { StoryKindIcon } from "./StoryKindIcon";
import { StoryKindRegenerationBadge } from "./StoryKindRegenerationBadge";
import { STORY_LIST_GRID } from "./StoryList";
import {
	fitSecondaryLine,
	type RowFitScheduler,
	runFitNow,
} from "./secondary-fit";
import {
	useInvalidateStoryAfterRegeneration,
	useStoryKindRegeneration,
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

const NO_CATEGORY_KEYS: ReadonlySet<string> = new Set();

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
	duplicateInfo?: DuplicateInfo;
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
	/** Batches the second-line width fitting across a large list (the
	 * roadmap passes one shared scheduler). Omitted → the row fits alone. */
	fitScheduler?: RowFitScheduler;
	/** Work item categories shown as their own card fields; their values
	 * never appear among the free tags. Omitted → every tag is a free tag. */
	rowCategories?: RowCategories;
	/** Virtual list wiring (VirtualRows): measures the row and, for a row
	 * pinned outside the rendered window, places it. */
	virtualIndex?: number;
	measureRef?: (node: Element | null) => void;
	positionStyle?: CSSProperties;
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
	fitScheduler,
	rowCategories,
	virtualIndex,
	measureRef,
	positionStyle,
}: Props) {
	const router = useRouter();
	const analytics = useAnalytics();
	const locale = useLocale();
	const tRow = useTranslations("projects.stories.listRow");
	const tStories = useTranslations("tooltips.stories");
	const quickPreviewId = useId();
	const tCommon = useTranslations("tooltips.common");
	const tReadiness = useTranslations("projects.stories.readiness");
	const lastActivityAt = story.lastEditedAt ?? story.createdAt;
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
	const [isOpeningDetails, setIsOpeningDetails] = useState(false);
	// Menus, dialogs and the failure panel mount from their first open (see
	// StoryCardOverlays): a large roadmap mounts every row at once, so the row
	// itself stays light and owns no queries or mutations of its own.
	const [syncConfirm, setSyncConfirm] = useState<"push" | "pull" | null>(
		null,
	);
	const [pmFailurePanelOpen, setPmFailurePanelOpen] = useState(false);
	const [conflictDialogOpen, setConflictDialogOpen] = useState(false);
	const [convertDialogOpen, setConvertDialogOpen] = useState(false);
	const syncConfirmMounted = useOpenedOnce(syncConfirm !== null);
	const pmFailurePanelMounted = useOpenedOnce(pmFailurePanelOpen);
	const conflictDialogMounted = useOpenedOnce(conflictDialogOpen);
	const convertDialogMounted = useOpenedOnce(convertDialogOpen);
	const secondaryRef = useRef<HTMLDivElement>(null);
	const [hiddenMetadata, setHiddenMetadata] = useState<string[]>([]);

	const completedTasks = story.tasks.filter((t) => t.isCompleted).length;
	const totalTasks = story.tasks.length;
	const taskSessionSummary = summarizeTaskSessionVisibility(story.tasks);
	// A finished change should still be reachable when transient status
	// badges age out. Open the authorized workbench, never a runner URL.
	const runAction = onCodingRunClick
		? workItemRun(story.latestCodingRun)
		: null;
	const deliveredRun = runAction?.kind === "pr" ? runAction : null;
	const mergedRun =
		runAction?.kind === "activity" && story.latestCodingRun?.mergedAt;
	const tRun = useTranslations("projectBrief");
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

	// Row tooltips mount when the pointer or keyboard focus first enters the
	// row (RowTooltip). Until then each trigger renders as its plain element.
	// Arming re-creates those trigger nodes, so a focus that arms the row is
	// handed to the same element in the re-rendered row.
	const [tooltipsArmed, setTooltipsArmed] = useState(false);
	const rowRef = useRef<HTMLDivElement | null>(null);
	const focusAfterArming = useRef<number | null>(null);
	const setRowRef = useCallback(
		(node: HTMLDivElement | null) => {
			rowRef.current = node;
			setNodeRef(node);
			measureRef?.(node);
		},
		[setNodeRef, measureRef],
	);
	const armTooltips = () => {
		if (!tooltipsArmed) {
			setTooltipsArmed(true);
		}
	};
	const armTooltipsOnFocus = (event: React.FocusEvent<HTMLDivElement>) => {
		if (tooltipsArmed) {
			return;
		}
		const all = Array.from(event.currentTarget.querySelectorAll("*"));
		focusAfterArming.current = all.indexOf(event.target);
		setTooltipsArmed(true);
	};
	useLayoutEffect(() => {
		const index = focusAfterArming.current;
		const row = rowRef.current;
		if (!tooltipsArmed || index === null || !row) {
			return;
		}
		focusAfterArming.current = null;
		const target = row.querySelectorAll("*")[index];
		const active = document.activeElement;
		if (
			target instanceof HTMLElement &&
			target !== active &&
			(active === null || active === document.body)
		) {
			target.focus();
		}
	}, [tooltipsArmed]);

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

	// Reset transient opening state when this component is showing a different story.
	useEffect(() => {
		setIsOpeningDetails(false);
	}, [story.id]);

	// Right-click acts on the whole selection when this row is part of a
	// multi-selection; otherwise it acts on just this card.
	const bulkMode = isSelected && selectedCount > 1 && bulkActions != null;

	// Fizzy #2048: a type change starts a redraft of the body; the card
	// follows it through the persisted job row (`useStoryKindRegeneration`),
	// never a local flag: this row unmounts and remounts freely as the
	// roadmap re-renders and filters.
	const convertBlockedByDefer = isConvertKindBlockedByDefer(story);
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

	const shownTags = useMemo(
		() =>
			freeTags(story.tags ?? [], rowCategories?.keys ?? NO_CATEGORY_KEYS),
		[story.tags, rowCategories],
	);
	// One badge group: up to two badges and "+N more", with a compact count
	// the width fitting switches to when the line runs short.
	const renderBadgeGroup = ({
		kind,
		order,
		values,
		compactLabel,
	}: {
		kind: string;
		order: number;
		values: readonly { key: string; label: string }[];
		compactLabel: string;
	}) => {
		if (values.length === 0) {
			return null;
		}
		const all = values.map((value) => value.label).join(", ");
		return (
			<span
				key={kind}
				data-secondary-kind={kind}
				data-secondary-label={all}
				style={{ order }}
				className="inline-flex items-center gap-2"
			>
				<span data-tags-full className="inline-flex items-center gap-2">
					{values.slice(0, 2).map((value) => (
						<Badge
							key={value.key}
							variant="outline"
							className="bg-muted/50 px-1 py-0 text-xs font-sans"
						>
							{value.label}
						</Badge>
					))}
					{values.length > 2 && (
						<RowTooltip
							armed={tooltipsArmed}
							content={() => <>{all}</>}
						>
							<button
								type="button"
								className="shrink-0 font-sans"
								onClick={(event) => event.stopPropagation()}
								aria-label={all}
							>
								{tRow("moreTags", { count: values.length - 2 })}
							</button>
						</RowTooltip>
					)}
				</span>
				<button
					type="button"
					data-tags-compact
					style={{ display: "none" }}
					className="hidden shrink-0 rounded border border-border/50 bg-muted/50 px-1 font-sans"
					aria-label={all}
					title={all}
					onClick={(event) => event.stopPropagation()}
				>
					{compactLabel}
				</button>
			</span>
		);
	};
	const categoryColumns = useMemo(
		() => new Map((rowCategories?.columns ?? []).map((c) => [c.field, c])),
		[rowCategories],
	);
	const renderCategoryCell = (field: RoadmapCategoryFieldKey) => {
		const column = categoryColumns.get(field);
		if (!column) {
			return null;
		}
		const names = categoryValueNames(story.tags ?? [], column);
		return renderBadgeGroup({
			kind: field,
			order: orderOf(field),
			values: names.map((name) => ({ key: name, label: name })),
			compactLabel: tRow("categoryCount", {
				name: column.name,
				count: names.length,
			}),
		});
	};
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
				return renderBadgeGroup({
					kind: key,
					order: orderOf(key),
					values: shownTags.map((tag) => ({
						key: tag.id,
						label: tag.value,
					})),
					compactLabel: tRow("tagCount", { count: shownTags.length }),
				});
			default:
				return null;
		}
	};
	const stageMeta = maturationV2
		? MATURATION_STATUS_META[getMaturationStatus(story)]
		: DRAFTING_STAGE_META[story.draftingStage];

	const estimateConfidence = story.estimateConfidence;
	const trackSignals = (
		<Fragment>
			{/* Delivery track chip (hidden while unclassified) */}
			{story.deliveryTrack && story.deliveryTrack !== "UNCLASSIFIED" && (
				<RowTooltip
					armed={tooltipsArmed}
					contentProps={{ className: "max-w-xs" }}
					content={() => (
						<>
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
						</>
					)}
				>
					<span
						data-testid="delivery-track-chip"
						data-secondary-kind="track"
						style={{ order: orderOf("title") }}
						className={cn(
							"inline-flex items-center gap-1 text-xs text-muted-foreground",
							// Deferred reads as struck through, not faded: a
							// 60% fade took the label to 2.7:1 (Fizzy #1444).
							story.deliveryTrack === "DEFER" && "line-through",
						)}
					>
						{tRow("track")}: {tRow(story.deliveryTrack)}
					</span>
				</RowTooltip>
			)}

			{/* Estimate confidence (inverted-loop Slice 7) */}
			{estimateConfidence && (
				<RowTooltip
					armed={tooltipsArmed}
					contentProps={{ className: "max-w-xs" }}
					content={() => (
						<>
							<p className="font-medium">
								{
									ESTIMATE_CONFIDENCE_META[estimateConfidence]
										.label
								}
							</p>
							<p className="mt-1 text-xs text-muted-foreground">
								{
									ESTIMATE_CONFIDENCE_META[estimateConfidence]
										.description
								}
							</p>
							<p className="mt-1 text-xs text-muted-foreground">
								{tStories(`confidence.${estimateConfidence}`)}
								{story.deliveryTrack === "SPIKE"
									? ` ${tStories("confidenceSpikeLock")}`
									: ""}
							</p>
						</>
					)}
				>
					<span
						data-testid="estimate-confidence-chip"
						data-secondary-kind="estimate"
						style={{ order: orderOf("title") }}
						className="text-xs text-muted-foreground"
					>
						{tRow("estimate")}: {tRow(estimateConfidence)}
					</span>
				</RowTooltip>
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
						partners={duplicateInfo.partners}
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
				<RowTooltip
					armed={tooltipsArmed}
					content={() => <>{pmTerminalTooltip}</>}
				>
					<span
						className="flex shrink-0 items-center text-success"
						role="img"
						aria-label={pmTerminalTooltip}
					>
						<CircleCheckBigIcon className="size-3.5" />
					</span>
				</RowTooltip>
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
						<RowTooltip
							armed={tooltipsArmed}
							content={() => (
								<>
									{workingCount} task
									{workingCount > 1 ? "s" : ""} being worked
									on by agents
								</>
							)}
						>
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
						</RowTooltip>
					);
				}
				if (awaitingCount > 0) {
					return (
						<RowTooltip
							armed={tooltipsArmed}
							content={() => (
								<>
									{awaitingCount} task
									{awaitingCount > 1 ? "s" : ""} waiting for
									approval
								</>
							)}
						>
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
						</RowTooltip>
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
			{primaryTaskLabel && !isPrivateRun(story.latestCodingRun) && (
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

			{!deliveredRun &&
				!isPrivateRun(story.latestCodingRun) &&
				(runAction?.kind === "activity" ||
					shouldShowCodingRun(story.latestCodingRun)) &&
				story.latestCodingRun && (
					<div className="flex items-center gap-1 shrink-0">
						{/* A lazy tooltip remounts its trigger on first pointer entry,
losing that click. Keep the run button mounted. */}
						<button
							title={tRun("runActivity")}
							type="button"
							onClick={(e) => {
								e.stopPropagation();
								onCodingRunClick?.(
									story.latestCodingRun?.id ?? "",
								);
							}}
							className="shrink-0"
						>
							{mergedRun ? (
								<span className="text-xs font-medium text-muted-foreground">
									{tRun("merged")}
								</span>
							) : (
								<CodingRunStatusBadge
									status={
										story.latestCodingRun
											.status as Parameters<
											typeof CodingRunStatusBadge
										>[0]["status"]
									}
									provider={story.latestCodingRun.provider}
									externalStatus={
										story.latestCodingRun.externalStatus
									}
									providerMetadata={
										story.latestCodingRun.providerMetadata
									}
								/>
							)}
						</button>

						{storyRunLinks?.projectUrl && (
							<RowTooltip
								armed={tooltipsArmed}
								content={() => <>Open linked Vibe project</>}
							>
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
							</RowTooltip>
						)}
						{storyRunLinks?.issueUrl && (
							<RowTooltip
								armed={tooltipsArmed}
								content={() => <>Open linked Vibe issue</>}
							>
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
							</RowTooltip>
						)}
					</div>
				)}
		</div>
	);
	const activitySignal = (
		<span data-secondary-kind="activity" className="order-last">
			{showProvenance && (
				<RowTooltip
					armed={tooltipsArmed}
					content={() => (
						<>
							<div className="space-y-1.5 text-[11px] leading-snug">
								<p>
									<span className="font-medium">Created</span>
									{creatorName ? ` by ${creatorName}` : ""}
									<br />
									{new Date(story.createdAt).toLocaleString()}
									<br />
									<span className="text-muted-foreground">
										{new Date(
											story.createdAt,
										).toUTCString()}
									</span>
								</p>
								{story.lastEditedAt ? (
									<p>
										<span className="font-medium">
											Updated
										</span>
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
						</>
					)}
				>
					<span className="text-xs text-muted-foreground tabular-nums">
						{tRow(story.lastEditedAt ? "edited" : "created", {
							age: formatDistanceToNowStrict(
								new Date(lastActivityAt),
								{
									addSuffix: true,
									locale: locale.startsWith("de") ? de : enUS,
								},
							),
						})}
					</span>
				</RowTooltip>
			)}
		</span>
	);

	// Fit the second line to its width (see secondary-fit). Inside a roadmap
	// list the pass is batched across rows; a lone row runs it straight away.
	useEffect(() => {
		const line = secondaryRef.current;
		if (!line || typeof ResizeObserver === "undefined") {
			return;
		}
		const fit = () =>
			fitSecondaryLine(line, (labels) =>
				setHiddenMetadata((previous) =>
					previous.join("; ") === labels.join("; ")
						? previous
						: labels,
				),
			);
		const targets = [
			line,
			...Array.from(line.querySelectorAll("[data-secondary-kind]")),
		];
		if (fitScheduler) {
			const stop = fitScheduler.observe(line, targets, fit);
			fitScheduler.schedule(line, fit);
			return stop;
		}
		const observer = new ResizeObserver(() => runFitNow(fit));
		for (const target of targets) {
			observer.observe(target);
		}
		runFitNow(fit);
		return () => observer.disconnect();
	}, [
		fitScheduler,
		// Mounting the row's tooltips re-creates trigger chips on this line,
		// dropping the fit's inline styles: fit again.
		tooltipsArmed,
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
			ref={setRowRef}
			id={`story-${story.id}`}
			onPointerEnter={armTooltips}
			onFocusCapture={armTooltipsOnFocus}
			data-story-id={story.id}
			data-index={virtualIndex}
			style={
				positionStyle ? { ...dragStyle, ...positionStyle } : dragStyle
			}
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
							"border-b border-border/50 h-16 grid-rows-[1.5rem_1.5rem] gap-y-1 py-1 @max-[43rem]/stories:h-auto @max-[43rem]/stories:grid-rows-[auto_auto_auto_auto] @max-[43rem]/stories:gap-y-2 @max-[43rem]/stories:py-3 transition-colors cursor-pointer",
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
								<RowTooltip
									armed={tooltipsArmed}
									content={() => (
										<>
											Switch sort to “Roadmap order” to
											drag-reorder.
										</>
									)}
								>
									<span className="flex shrink-0 cursor-not-allowed items-center p-0.5 text-muted-foreground/50">
										<GripVerticalIcon className="size-3.5" />
									</span>
								</RowTooltip>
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
							className="col-start-3 row-start-1 min-w-0 @max-[43rem]/stories:col-span-full @max-[43rem]/stories:row-start-2"
						>
							{isRenaming && !disableInlineRename ? (
								<StoryRenameInput
									story={story}
									projectId={projectId}
									organizationId={organizationId ?? null}
									onDone={() => setIsRenaming(false)}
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
											className="text-[0.8125rem] font-medium text-foreground truncate leading-5 @max-[43rem]/stories:whitespace-normal @max-[43rem]/stories:[overflow-wrap:anywhere] hover:text-primary transition-colors block"
										>
											{story.title}
										</span>
									</button>
									{deliveredRun && onCodingRunClick && (
										<button
											type="button"
											className="ml-1 inline-flex min-h-6 shrink-0 items-center gap-1 rounded px-1 text-xs font-medium text-muted-foreground tabular-nums hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
											title={tRow("openRun", {
												number: deliveredRun.number,
											})}
											aria-label={tRow("openRun", {
												number: deliveredRun.number,
											})}
											onClick={(event) => {
												event.stopPropagation();
												onCodingRunClick(
													deliveredRun.id,
												);
											}}
										>
											<GitPullRequestArrowIcon
												className="size-3.5"
												aria-hidden
											/>
											PR #{deliveredRun.number}
										</button>
									)}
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
										<RowTooltip
											armed={tooltipsArmed}
											content={() => (
												<>
													{tCommon("clickToRename", {
														subject: storyKindNoun(
															story.kind,
														),
													})}
												</>
											)}
										>
											<button
												type="button"
												onClick={(e) => {
													e.stopPropagation();
													setIsRenaming(true);
												}}
												onPointerDown={(e) =>
													e.stopPropagation()
												}
												className="shrink-0 rounded p-0.5 opacity-0 group-hover/title:opacity-50 hover:!opacity-100 transition-opacity cursor-pointer text-muted-foreground"
												aria-label={`Rename ${storyKindNoun(story.kind)}`}
											>
												<PencilIcon className="size-3" />
											</button>
										</RowTooltip>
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
							className="col-start-3 col-end-4 row-start-2 @max-[43rem]/stories:col-span-full @max-[43rem]/stories:row-start-4 flex min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap text-xs text-muted-foreground [&>:empty]:hidden [&>*]:shrink-0 [&_[data-slot=badge]]:text-xs [&_[data-slot=badge]]:font-sans"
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
								if (isCategoryField(key)) {
									return renderCategoryCell(key);
								}
								if (columns?.[key] === false) {
									return null;
								}
								return renderColumnCell(key);
							})}
							{!fieldOrder.includes("size") && pointsSignal}
							{activitySignal}
							<RowTooltip
								armed={tooltipsArmed}
								content={() => (
									<>
										{tRow("hiddenMetadata", {
											items: hiddenMetadata.join("; "),
										})}
									</>
								)}
							>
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
									onClick={(event) => event.stopPropagation()}
								>
									+{hiddenMetadata.length}
								</button>
							</RowTooltip>
						</div>
						<div
							data-column="priority"
							className="col-start-4 row-start-1 @max-[43rem]/stories:col-start-3 @max-[43rem]/stories:col-end-5 @max-[43rem]/stories:row-start-3 @max-[43rem]/stories:justify-self-end"
						>
							<PriorityBand
								priority={story.priority}
								className="text-xs normal-case tracking-normal bg-transparent border-transparent px-0 font-medium"
							/>
						</div>
						<div
							data-column="stage"
							className="col-start-5 row-start-1 min-w-0 text-xs @max-[43rem]/stories:col-start-1 @max-[43rem]/stories:col-end-3 @max-[43rem]/stories:row-start-3"
						>
							{columns?.stage !== false && (
								<span className="flex items-center gap-1.5">
									<span
										aria-hidden
										className={cn(
											"size-1.5 shrink-0 rounded-full",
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
							className="col-start-6 row-start-1 @max-[43rem]/stories:col-start-3 flex min-w-0 items-center gap-1"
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
								<RowTooltip
									armed={tooltipsArmed}
									content={() => <>{pmTicketStatusLabel}</>}
								>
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
								</RowTooltip>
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
							className="col-start-7 row-start-1 @max-[43rem]/stories:col-start-4"
						>
							{/* Kebab menu */}
							<DropdownMenu>
								{/* Always armed: the row's primary control keeps the
								    same node from the first pointer or key press. */}
								<RowTooltip
									armed
									content={() => (
										<>{tStories("storyMoreActions")}</>
									)}
								>
									<DropdownMenuTrigger asChild>
										<Button
											variant="ghost"
											size="icon"
											className="size-6 shrink-0 rounded-md opacity-50 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 hover:bg-background/70"
											onClick={(e) => e.stopPropagation()}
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
								</RowTooltip>
								<DropdownMenuContent
									align="end"
									aria-describedby={quickPreviewId}
								>
									{/* Mounts only while the menu is open. */}
									<StoryRowMenuItems
										story={story}
										projectId={projectId}
										projectName={projectName}
										organizationId={organizationId ?? null}
										quickPreviewId={quickPreviewId}
										hasRepository={hasRepository}
										hasPMIntegration={hasPMIntegration}
										pmToolName={pmToolName}
										linkedPmToolName={linkedPmToolName}
										onOpenDetails={openStoryDetails}
										onStartImplementationSession={
											onStartImplementationSession
										}
										onExecuteWithWeave={onExecuteWithWeave}
										canStartImplementation={
											canStartImplementation
										}
										startImplementationDisabledReason={
											startImplementationDisabledReason
										}
										onSync={onSync}
										onRequestSyncConfirm={setSyncConfirm}
										convertBlockedByDefer={
											convertBlockedByDefer
										}
										onRequestConvert={() =>
											setConvertDialogOpen(true)
										}
										onDelete={onDelete}
									/>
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
				<div className="space-y-1.5 border-t border-border/50 bg-background/25 py-2 pl-48 pr-4 @max-[43rem]/stories:pl-2">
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

			{syncConfirmMounted && (
				<StorySyncConfirmDialog
					direction={syncConfirm}
					onClose={() => setSyncConfirm(null)}
					onConfirm={(direction) => onSync?.(story.id, direction)}
					pmToolName={pmToolName}
				/>
			)}

			{conflictDialogMounted && (
				<StoryConflictDialogHost
					open={conflictDialogOpen}
					onOpenChange={setConflictDialogOpen}
					story={story}
					projectId={projectId}
					organizationId={organizationId ?? null}
					basePath={basePath}
				/>
			)}

			{pmFailurePanelMounted && (
				<StoryPmFailurePanelHost
					open={pmFailurePanelOpen}
					onOpenChange={setPmFailurePanelOpen}
					story={story}
					projectId={projectId}
					organizationId={organizationId ?? null}
					basePath={basePath}
					pmToolName={pmToolName}
				/>
			)}

			{convertDialogMounted && (
				<StoryConvertKindHost
					open={convertDialogOpen}
					onOpenChange={setConvertDialogOpen}
					story={story}
					projectId={projectId}
					organizationId={organizationId ?? null}
				/>
			)}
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
