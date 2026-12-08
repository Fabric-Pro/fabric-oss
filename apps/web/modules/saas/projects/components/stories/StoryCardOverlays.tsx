"use client";

import { normalizeAdoWebUrl } from "@repo/utils";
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
import {
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
} from "@ui/components/dropdown-menu";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@ui/components/tooltip";
import {
	ArrowDownIcon,
	ArrowLeftRightIcon,
	ArrowUpIcon,
	CheckIcon,
	CircleSlashIcon,
	CodeIcon,
	DownloadIcon,
	ExternalLink,
	ExternalLinkIcon,
	FileCodeIcon,
	FileTextIcon,
	FlagIcon,
	FolderKanbanIcon,
	Loader2Icon,
	RotateCcwIcon,
	SparklesIcon,
	Trash2Icon,
} from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { orpcClient } from "../../../../shared/lib/orpc-client";
import { STORY_KIND_LABELS, storyKindNoun } from "../../lib/roadmap-filters";
import {
	getPendingStageRequest,
	getReadinessErrorGaps,
} from "../../lib/stories/readiness";
import { buildProjectSettingsRoute } from "../../lib/stories/routes";
import { PRIORITY_OPTIONS, type UserStory } from "../../lib/stories/types";
import { ConflictResolveDialog } from "./ConflictResolveDialog";
import { ConvertKindConfirmDialog } from "./ConvertKindConfirmDialog";
import { GatedSyncMenuItem } from "./pm-sync/GatedSyncMenuItem";
import { PmSyncFailureSidePanel } from "./pm-sync/PmSyncFailureSidePanel";
import { useInvalidatePmSyncState } from "./pm-sync/use-invalidate-pm-sync-state";
import { useLinkStoryPmItem } from "./pm-sync/use-link-story-pm-item";
import { useAiReassessEligibility } from "./priority/useAiReassessEligibility";
import { useAiReprioritizeStory } from "./priority/useAiReprioritizeStory";
import { useStoryDownloadActions } from "./StoryDownloadDropdown";
import { StoryQuickPreview } from "./StoryQuickPreview";
import { useDetailLoadFeedback } from "./use-detail-load-feedback";
import { watchStoryKindRegeneration } from "./useStoryKindRegeneration";

/*
 * The parts of a roadmap row that only matter once the person opens them —
 * the kebab menu, the confirm and conflict dialogs, the PM-sync failure panel,
 * the inline rename. A large roadmap mounts every row at once (and again on
 * every Layout or Group-by switch), so these own their queries and mutations
 * here and mount only when opened, instead of ~15 hooks per row up front.
 */

type PriorityValue = "P0_CRITICAL" | "P1_HIGH" | "P2_MEDIUM" | "P3_LOW";

/**
 * True from the first time `open` is true. Hosts stay mounted after their
 * first open so close animations and in-flight work finish as before.
 */
export function useOpenedOnce(open: boolean): boolean {
	const [opened, setOpened] = useState(open);
	if (open && !opened) {
		setOpened(true);
	}
	return opened || open;
}

/**
 * Validate that a URL is a valid external URL (absolute http/https), and
 * rewrite legacy Azure DevOps REST-API URLs to their web-UI equivalent.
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
	return undefined;
}

function buildProjectKanbanRoute(pathname: string, storyId: string): string {
	const normalizedPath = pathname.replace(/\/+$/, "");
	const route = `${normalizedPath}/kanban`;
	const params = new URLSearchParams({ storyId });
	return `${route}?${params.toString()}`;
}

function storiesListKey(projectId: string, organizationId: string | null) {
	return orpc.projects.stories.board.queryKey({
		input: { projectId, organizationId },
	});
}

/** The kebab menu's items. Rendered inside `DropdownMenuContent`, so it mounts
 * only while the menu is open. */
export function StoryRowMenuItems({
	story,
	projectId,
	projectName,
	organizationId,
	quickPreviewId,
	hasRepository,
	hasPMIntegration,
	pmToolName,
	linkedPmToolName,
	onOpenDetails,
	onStartImplementationSession,
	onExecuteWithWeave,
	canStartImplementation,
	startImplementationDisabledReason,
	onSync,
	onRequestSyncConfirm,
	convertBlockedByDefer,
	onRequestConvert,
	onDelete,
}: {
	story: UserStory;
	projectId: string;
	projectName?: string;
	organizationId: string | null;
	quickPreviewId: string;
	hasRepository: boolean;
	hasPMIntegration?: boolean;
	pmToolName: string;
	linkedPmToolName: string;
	onOpenDetails: () => void;
	onStartImplementationSession?: (storyId: string, taskId?: string) => void;
	onExecuteWithWeave?: (storyId: string) => void;
	canStartImplementation: boolean;
	startImplementationDisabledReason: string | null;
	onSync?: (storyId: string, direction: "push" | "pull") => void;
	onRequestSyncConfirm: (direction: "push" | "pull") => void;
	convertBlockedByDefer: boolean;
	onRequestConvert: () => void;
	onDelete: (storyId: string) => void;
}) {
	const router = useRouter();
	const pathname = usePathname();
	const queryClient = useQueryClient();
	const tDownload = useTranslations("projects.stories.download");
	const tConvert = useTranslations("projects.stories.convertKind");
	const tReadiness = useTranslations("projects.stories.readiness");
	const storiesListQueryKey = storiesListKey(projectId, organizationId);
	const isClosed = story.draftingStage === "CLOSED";

	// Per-format download actions for the Download submenu — the same hook
	// `StoryDownloadDropdown` consumes.
	const downloadActions = useStoryDownloadActions(story, {
		id: projectId,
		name: projectName ?? story.identifier,
	});

	// Kanban integration — queue the story then navigate (auto-pull fires on kanban:ready)
	const { mutateAsync: queueForKanban, isPending: isQueuingForKanban } =
		useMutation(orpc.projects.stories.queueForKanban.mutationOptions());

	const handleOpenInKanban = async (): Promise<void> => {
		try {
			await queueForKanban({
				projectId,
				storyId: story.id,
				organizationId,
			});
		} catch {
			// Queue failure is non-fatal — still open kanban, pull will retry next time
		}
		router.push(buildProjectKanbanRoute(pathname, story.id));
	};

	const changePriorityMutation = useMutation({
		mutationFn: async (newPriority: PriorityValue) => {
			return await orpcClient.projects.stories.update({
				projectId,
				storyId: story.id,
				organizationId,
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
		organizationId,
		draftingStage: story.draftingStage,
		statusId: story.statusId,
	});
	const aiReprioritizeMutation = useAiReprioritizeStory({
		projectId,
		organizationId,
		onApplied: () => {
			queryClient.invalidateQueries({ queryKey: storiesListQueryKey });
		},
	});

	const closeReopenMutation = useMutation({
		mutationFn: async (targetStage: "CLOSED" | "DRAFT") => {
			return await orpcClient.projects.stories.updateDraftingStage({
				projectId,
				storyId: story.id,
				organizationId,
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

	return (
		<>
			<StoryQuickPreview
				id={quickPreviewId}
				story={story}
				projectId={projectId}
				organizationId={organizationId}
			/>
			<DropdownMenuSeparator />
			<DropdownMenuItem onClick={onOpenDetails}>
				<ExternalLink className="size-4 mr-2" />
				Open details
			</DropdownMenuItem>

			<DropdownMenuSub>
				<DropdownMenuSubTrigger onClick={(e) => e.stopPropagation()}>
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
						disabled={isQueuingForKanban || !hasRepository}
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
						Configure a repository in project settings to enable
						Fabric Agents Desktop
					</TooltipContent>
				)}
			</Tooltip>

			{(onStartImplementationSession || onExecuteWithWeave) && (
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
										disabled={!canStartImplementation}
									>
										<CodeIcon className="size-4 mr-2" />
										Start Implementation Session
									</DropdownMenuItem>
								</span>
							</TooltipTrigger>
							{!canStartImplementation &&
								startImplementationDisabledReason && (
									<TooltipContent
										side="left"
										className="max-w-xs"
									>
										{startImplementationDisabledReason}
									</TooltipContent>
								)}
						</Tooltip>
					)}
					{onExecuteWithWeave && (
						<DropdownMenuItem
							onClick={() => onExecuteWithWeave(story.id)}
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
								onRequestSyncConfirm("push");
							} else {
								onSync(story.id, "push");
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
									onRequestSyncConfirm("pull");
								}}
							>
								Pull from {pmToolName}
							</GatedSyncMenuItem>
							{getValidExternalUrl(story.externalUrl) && (
								<DropdownMenuItem
									onClick={(e) => {
										e.preventDefault();
										e.stopPropagation();
										const url = getValidExternalUrl(
											story.externalUrl,
										);
										if (!url) {
											return;
										}
										// Open `about:blank` first (same-origin, not
										// captured by cross-origin PWAs like Fizzy.io)
										// then navigate to the ticket URL. Reset opener
										// for security.
										const w = window.open(
											"about:blank",
											"_blank",
										);
										if (!w) {
											return;
										}
										w.opener = null;
										w.location.href = url;
									}}
								>
									<ExternalLinkIcon className="size-4 mr-2" />
									View in {linkedPmToolName}
								</DropdownMenuItem>
							)}
						</>
					)}
				</>
			)}

			<DropdownMenuSub>
				<DropdownMenuSubTrigger onClick={(e) => e.stopPropagation()}>
					<FlagIcon className="size-4 mr-2" />
					Change priority
				</DropdownMenuSubTrigger>
				<DropdownMenuSubContent>
					{PRIORITY_OPTIONS.map((opt) => {
						const isCurrent = story.priority === opt.value;
						return (
							<DropdownMenuItem
								key={opt.value}
								disabled={
									isCurrent ||
									changePriorityMutation.isPending
								}
								onClick={(e) => {
									e.stopPropagation();
									changePriorityMutation.mutate(opt.value);
								}}
							>
								<span
									className="size-2 rounded-full mr-2 shrink-0"
									style={{ backgroundColor: opt.color }}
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
					{/* The per-item AI pass — this item only (run independently of
					    the list; that is the roadmap's Re-prioritize button).
					    Hidden, declined and completed items can't be re-assessed
					    (the server refuses them), so no dead entry. */}
					{aiReassessEligible && (
						<>
							<DropdownMenuSeparator />
							<DropdownMenuItem
								disabled={aiReprioritizeMutation.isPending}
								onClick={(e) => {
									e.stopPropagation();
									aiReprioritizeMutation.mutate({
										storyId: story.id,
										withListContext: false,
									});
								}}
							>
								<SparklesIcon className="size-4 mr-2 text-success" />
								<span>Re-assess priority with AI</span>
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
						onRequestConvert();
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
								{tConvert("deferredBlocked")}
							</span>
						) : null}
					</span>
				</DropdownMenuItem>
			)}
			<DropdownMenuItem
				disabled={closeReopenMutation.isPending}
				onClick={(e) => {
					e.stopPropagation();
					closeReopenMutation.mutate(isClosed ? "DRAFT" : "CLOSED");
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
		</>
	);
}

/** Re-push / pull confirmation, mounted from its first open. */
export function StorySyncConfirmDialog({
	direction,
	onClose,
	onConfirm,
	pmToolName,
}: {
	direction: "push" | "pull" | null;
	onClose: () => void;
	onConfirm: (direction: "push" | "pull") => void;
	pmToolName: string;
}) {
	return (
		<AlertDialog
			open={direction !== null}
			onOpenChange={(open) => !open && onClose()}
		>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>
						{direction === "push"
							? `Re-push to ${pmToolName}?`
							: `Pull latest from ${pmToolName}?`}
					</AlertDialogTitle>
					<AlertDialogDescription>
						{direction === "push"
							? `This work item is already synced. Re-pushing will overwrite the current ticket content in ${pmToolName}.`
							: `This will overwrite the current Fabric work item content with the latest from ${pmToolName}.`}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<AlertDialogAction
						onClick={() => {
							if (direction) {
								onConfirm(direction);
							}
							onClose();
						}}
					>
						{direction === "push" ? "Re-push" : "Pull"}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}

/** Unified conflict-resolution dialog — Use Fabric / Use PM / AI merge —
 * with the Fabric-side detail it loads on open. Mounted from its first open. */
export function StoryConflictDialogHost({
	open,
	onOpenChange,
	story,
	projectId,
	organizationId,
	basePath,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	story: UserStory;
	projectId: string;
	organizationId: string | null;
	basePath: string;
}) {
	const tDetailLoad = useTranslations("projects.stories.roadmapUi");
	const invalidatePmSyncState = useInvalidatePmSyncState(projectId);
	const conflictDetail = useQuery({
		...orpc.projects.stories.get.queryOptions({
			input: { projectId, storyId: story.id, organizationId },
		}),
		enabled: open,
	});
	useDetailLoadFeedback(
		open,
		conflictDetail,
		() => onOpenChange(false),
		tDetailLoad("detailLoadFailed"),
	);

	return (
		<>
			{open && conflictDetail.isFetching && (
				<output
					aria-live="polite"
					className="text-xs text-muted-foreground"
				>
					{tDetailLoad("detailLoading")}
				</output>
			)}
			<ConflictResolveDialog
				open={open && !!conflictDetail.data}
				onOpenChange={onOpenChange}
				projectId={projectId}
				organizationId={organizationId}
				itemType={story.kind === "BUG" ? "bug" : "story"}
				entityId={story.id}
				fabricTitle={story.title}
				fabricDescription={conflictDetail.data?.story.description ?? ""}
				fabricUpdatedAt={story.lastEditedAt}
				fabricAuthor={story.lastEditedByName}
				fabricSource={story.lastEditedSource}
				identifier={story.identifier}
				settingsHref={buildProjectSettingsRoute(basePath, projectId)}
				onResolved={invalidatePmSyncState}
			/>
		</>
	);
}

/** PM sync failure side panel — opened from the FAILED badge — with its
 * retry / unlink / link / relink actions. Mounted from its first open. */
export function StoryPmFailurePanelHost({
	open,
	onOpenChange,
	story,
	projectId,
	organizationId,
	basePath,
	pmToolName,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	story: UserStory;
	projectId: string;
	organizationId: string | null;
	basePath: string;
	pmToolName: string;
}) {
	const invalidatePmSyncState = useInvalidatePmSyncState(projectId);

	const retryPmSyncMutation = useMutation({
		mutationFn: async (pushAnyway: boolean) => {
			return await orpcClient.projects.stories.retryPmSync({
				projectId,
				storyId: story.id,
				pushAnyway,
				organizationId,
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
				organizationId,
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
		organizationId,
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
				organizationId,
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

	return (
		<PmSyncFailureSidePanel
			open={open}
			onOpenChange={onOpenChange}
			pmToolName={pmToolName}
			error={story.lastPmSyncError}
			attemptedAt={story.lastPmSyncAttemptAt}
			onRetry={() => {
				retryPmSyncMutation.mutate(false);
				onOpenChange(false);
			}}
			isRetrying={retryPmSyncMutation.isPending}
			onUnlinkRecreate={() => {
				unlinkRecreateMutation.mutate();
				onOpenChange(false);
			}}
			isUnlinking={unlinkRecreateMutation.isPending}
			onLinkExisting={
				story.externalId
					? undefined
					: (id) => linkPmItemMutation.mutateAsync(id)
			}
			onRelink={() => {
				relinkMutation.mutate();
				onOpenChange(false);
			}}
			isRelinking={relinkMutation.isPending}
			settingsHref={buildProjectSettingsRoute(basePath, projectId)}
		/>
	);
}

/** F-171 convert-type confirm (REQ-11, AC10) with its mutation. Mounted from
 * its first open. */
export function StoryConvertKindHost({
	open,
	onOpenChange,
	story,
	projectId,
	organizationId,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	story: UserStory;
	projectId: string;
	organizationId: string | null;
}) {
	const queryClient = useQueryClient();
	const tConvert = useTranslations("projects.stories.convertKind");
	const targetKind: "BUG" | "FEATURE" =
		story.kind === "BUG" ? "FEATURE" : "BUG";
	// Fizzy #2048: the procedure also starts a redraft of the body through the
	// new type's template, asynchronously — so the flip resolving is NOT the
	// conversion finishing. The card follows the redraft through the persisted
	// job row (`useStoryKindRegeneration`), never a local flag.
	const convertKindMutation = useMutation({
		mutationFn: async () => {
			return await orpcClient.projects.stories.convertKind({
				projectId,
				storyId: story.id,
				organizationId,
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
			onOpenChange(false);
			if (result?.regeneration?.workflowId) {
				watchStoryKindRegeneration(story.id);
			}
			queryClient.invalidateQueries({
				queryKey: storiesListKey(projectId, organizationId),
			});
		},
		onError: (error) => {
			toast.error(
				error instanceof Error ? error.message : "Failed to convert",
			);
		},
	});

	return (
		<ConvertKindConfirmDialog
			open={open}
			onOpenChange={onOpenChange}
			targetKind={targetKind}
			isPending={convertKindMutation.isPending}
			onConfirm={() => convertKindMutation.mutate()}
		/>
	);
}

/** Inline title rename, with its mutation. Mounted only while renaming. */
export function StoryRenameInput({
	story,
	projectId,
	organizationId,
	onDone,
}: {
	story: UserStory;
	projectId: string;
	organizationId: string | null;
	onDone: () => void;
}) {
	const queryClient = useQueryClient();
	const inputRef = useRef<HTMLInputElement>(null);
	const [renameValue, setRenameValue] = useState(story.title);

	// Focus input when rename mode starts
	useEffect(() => {
		inputRef.current?.focus();
	}, []);

	const renameMutation = useMutation({
		mutationFn: async (title: string) => {
			return await orpcClient.projects.stories.update({
				projectId,
				storyId: story.id,
				title,
				organizationId,
			});
		},
		onSuccess: () => {
			queryClient.invalidateQueries({
				queryKey: storiesListKey(projectId, organizationId),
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
		onDone();
		if (!trimmed || trimmed === story.title) {
			return;
		}
		renameMutation.mutate(trimmed);
	};

	return (
		<input
			ref={inputRef}
			value={renameValue}
			onChange={(e) => setRenameValue(e.target.value)}
			onKeyDown={(e) => {
				if (e.key === "Enter") {
					handleRenameCommit();
				} else if (e.key === "Escape") {
					onDone();
				}
			}}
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
	);
}

/**
 * Whether the tooltips of the row below are mounted. A row mounts its Radix
 * tooltips only once the pointer or keyboard focus first enters it; until
 * then each trigger renders as its plain element (same DOM), so a large
 * roadmap does not pay for hundreds of tooltip roots it never shows.
 */
export type RowTooltipProps = {
	armed: boolean;
	/** The trigger element (rendered as the Radix trigger's `asChild`). */
	children: ReactNode;
	/** Tooltip body; called only once the row is armed. */
	content?: () => ReactNode;
	contentProps?: React.ComponentProps<typeof TooltipContent>;
};

export function RowTooltip({
	armed,
	children,
	content,
	contentProps,
}: RowTooltipProps) {
	if (!armed) {
		return <>{children}</>;
	}
	const body = content?.();
	return (
		<Tooltip>
			<TooltipTrigger asChild>{children}</TooltipTrigger>
			{body != null && body !== false && (
				<TooltipContent {...contentProps}>{body}</TooltipContent>
			)}
		</Tooltip>
	);
}
