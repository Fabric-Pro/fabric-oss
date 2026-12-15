"use client";

/**
 * The stateful "About this project" block (Fizzy #2188), shown in place of
 * today's block while the Overview refresh is on for the organization.
 *
 * The header sits outside the foldable block, so it stays visible when the
 * block is folded: the last-refreshed time, Refresh now with its one-time
 * mode menu, the run status, and a control with the number of
 * recommendations to review and of flagged items that opens the block at the
 * review panel. The block keeps today's fold default (open until the project
 * has documents) and its per-project memory.
 *
 * Inside: the review panel (for a decider) or the pending count (for everyone
 * else), the Brief, Goals as rows grouped by horizon
 * (Unspecified last), then Feature Snapshot, Project Types and Tech Stack as
 * chips. Every entry shows its state. People who may edit (`canDecide`, from
 * the Overview read, never a role fallback) get the item menu and the item
 * editor; everyone else reads states and counts only.
 */

import {
	OVERVIEW_GOAL_HORIZONS,
	type OverviewItemSection,
} from "@repo/utils/project-overview";
import { useNow } from "@saas/parlume/lib/use-now";
import type { TabId } from "@saas/projects/lib/project-tabs";
import { Button } from "@ui/components/button";
import { cn } from "@ui/lib";
import {
	ChevronDownIcon,
	ChevronUpIcon,
	ListChecksIcon,
	PencilIcon,
	PlusIcon,
	SparklesIcon,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { isActiveDocument } from "../../lib/document-pipeline";
import { requestReadinessAction } from "../../lib/readiness-actions";
import {
	type EditSection,
	ProjectSectionEditDialog,
} from "../ProjectSectionEditDialog";
import {
	CODE_SEARCH_SETTINGS_ANCHOR_ID,
	navigateToProjectSettingsTab,
	REPOSITORY_SETTINGS_ANCHOR_ID,
} from "../settings-tab-navigation";
import {
	OverviewGoalRow,
	type OverviewItemActions,
	OverviewItemChip,
	OverviewRecommendedChip,
	OverviewRecommendedGoalRow,
} from "./OverviewItemChip";
import {
	type OverviewEditorTarget,
	OverviewItemEditor,
} from "./OverviewItemEditor";
import { OverviewRefreshControl } from "./OverviewRefreshControl";
import { OverviewReviewPanel } from "./OverviewReviewPanel";
import { OverviewRunStatus } from "./OverviewRunStatus";
import {
	type NoticeAction,
	OverviewSectionNotice,
} from "./OverviewSectionNotice";
import { FOCUS_RING } from "./overview-styles";
import {
	useOverviewEditRequests,
	useRememberedAboutOpen,
} from "./useAboutSection";
import { useOverviewDecisions } from "./useOverviewDecisions";
import {
	type OverviewItemCommand,
	useOverviewItemCommands,
} from "./useOverviewItemCommands";
import { useOverviewRefreshRun } from "./useOverviewRefreshRun";
import {
	type OverviewItemView,
	type OverviewSectionView,
	type OverviewView,
	useInvalidateOverview,
	useProjectOverview,
} from "./useProjectOverview";

/** The element the review control opens the block at: the review panel. */
export const OVERVIEW_REVIEW_PANEL_ID = "project-overview-review-panel";

/** The id of the foldable block, shared with today's About block. */
const DETAIL_ID = "project-about-detail";

/** Past this length the Brief folds to three lines behind an expander. */
const BRIEF_CLAMP_LENGTH = 220;

const ITEM_SECTION_BY_EDIT_SECTION: Record<
	Exclude<EditSection, "description">,
	OverviewItemSection
> = {
	goals: "goals",
	features: "featureSnapshot",
	techStack: "techStack",
	types: "projectTypes",
};

type Project = {
	id: string;
	description: string | null;
	projectTypes: string[];
	techStack: string[] | null;
	features: string[] | null;
	goals: string | null;
	documents?: Array<{ status: string; isActive?: boolean }>;
};

type Props = {
	project: Project;
	projectId: string;
	organizationId?: string | null;
	onNavigateToTab?: (tabId: TabId) => void;
};

type Translate = ReturnType<typeof useTranslations>;

/** How often "Last refreshed {time}" is measured again while shown. */
const LAST_REFRESHED_TICK_MS = 60_000;

/**
 * When the last refresh completed, measured against `now`; nothing while the
 * Overview loads.
 */
function lastRefreshedText(
	t: Translate,
	format: ReturnType<typeof useFormatter>,
	view: OverviewView | undefined,
	now: number,
): string | null {
	const completedAt = view?.lastCompletedRun?.completedAt;
	if (completedAt) {
		// The clock ticks once a minute, so a refresh that completed since the
		// last tick is newer than `now`: read it as just now, not "in 30 s".
		return t("lastRefreshed", {
			time: format.relativeTime(
				completedAt,
				Math.max(now, completedAt.getTime()),
			),
		});
	}
	return view ? t("neverRefreshed") : null;
}

function flaggedCount(view: OverviewView): number {
	return Object.values(view.sections).reduce(
		(sum, section) =>
			sum +
			section.items.filter((item) => item.pendingFlags.length > 0).length,
		0,
	);
}

/** Chips past `limit` fold behind a "+N more" control, as today. */
function ChipList({
	section,
	limit = 8,
	canDecide,
	onCommand,
	onEdit,
	busy,
	empty,
}: OverviewItemActions & {
	/** Undefined while the Overview read loads. */
	section: OverviewSectionView | undefined;
	limit?: number;
	empty: string;
}) {
	const t = useTranslations("projects.overviewRefresh");
	const [expanded, setExpanded] = useState(false);
	if (!section) {
		return null;
	}
	const total = section.items.length + section.recommendedAdditions.length;
	if (total === 0) {
		return <p className="text-sm text-muted-foreground">{empty}</p>;
	}
	const items = expanded ? section.items : section.items.slice(0, limit);
	const room = Math.max(0, limit - items.length);
	const additions = expanded
		? section.recommendedAdditions
		: section.recommendedAdditions.slice(0, room);
	const hidden = total - items.length - additions.length;
	return (
		<div className="flex flex-wrap items-center gap-1.5">
			<ul className="contents">
				{items.map((item) => (
					<OverviewItemChip
						key={`${item.itemId ?? "entry"}-${item.address.label}-${item.address.ordinal}`}
						item={item}
						canDecide={canDecide}
						onCommand={onCommand}
						onEdit={onEdit}
						busy={busy}
					/>
				))}
				{additions.map((addition) => (
					<OverviewRecommendedChip
						key={addition.recommendationId}
						addition={addition}
					/>
				))}
			</ul>
			{hidden > 0 || expanded ? (
				<button
					type="button"
					onClick={() => setExpanded((open) => !open)}
					aria-expanded={expanded}
					className={`rounded-full border border-dashed border-border px-2.5 py-1 text-xs text-muted-foreground transition-colors duration-150 hover:text-foreground ${FOCUS_RING}`}
				>
					{expanded
						? t("showFewer")
						: t("showMore", { count: hidden })}
				</button>
			) : null}
		</div>
	);
}

/** A labelled block inside the surface, with its add control and notice. */
function SectionBlock({
	label,
	action,
	children,
	className,
	...rest
}: {
	label: string;
	action?: ReactNode;
	children: ReactNode;
	className?: string;
	"data-onboarding-target"?: string;
}) {
	return (
		<div className={cn("py-4", className)} {...rest}>
			<div className="mb-2.5 flex items-center justify-between gap-3">
				<h3 className="text-sm font-medium text-foreground">{label}</h3>
				{action}
			</div>
			{children}
		</div>
	);
}

/**
 * What someone who cannot decide sees in the panel's place: the pending count
 * and the flagged count, never a recommendation's content.
 */
function ReviewSummary({ view }: { view: OverviewView }) {
	const t = useTranslations("projects.overviewRefresh");
	const flagged = flaggedCount(view);
	return (
		<div className="flex flex-wrap items-center gap-2 py-3 text-sm text-muted-foreground">
			<ListChecksIcon aria-hidden="true" className="size-4" />
			<span>
				{t("review.pendingCountOnly", { count: view.undecidedCount })}
			</span>
			{flagged > 0 ? (
				<span>{t("review.flaggedCount", { count: flagged })}</span>
			) : null}
		</div>
	);
}

export function OverviewShapeSection({
	project,
	projectId,
	organizationId,
	onNavigateToTab,
}: Props) {
	const t = useTranslations("projects.overviewRefresh");
	const format = useFormatter();
	const overviewQuery = useProjectOverview(projectId);
	const view = overviewQuery.data;
	// Ticks only while there is a completed refresh to measure from.
	const now = useNow(
		LAST_REFRESHED_TICK_MS,
		Boolean(view?.lastCompletedRun?.completedAt),
	);
	const invalidate = useInvalidateOverview(projectId);
	const refresh = useOverviewRefreshRun({
		projectId,
		activeRunId: view?.activeRun?.id,
		onFinished: invalidate,
	});
	const commands = useOverviewItemCommands(projectId, invalidate);
	// Held here, above the foldable block, so folding it keeps the outcomes.
	const decisions = useOverviewDecisions({
		projectId,
		lastRunId: view?.lastCompletedRun?.id,
		invalidate,
	});

	const canDecide = view?.canDecide ?? false;
	const canEditSettings = view?.refreshMode.canChange ?? false;

	// Today's default: open until the project has documents, then folded;
	// the viewer's own choice, once made, wins.
	const hasDocuments = (project.documents ?? []).some(isActiveDocument);
	const [open, setOpenRemembered] = useRememberedAboutOpen(
		project.id,
		!hasDocuments,
	);

	const [editorTarget, setEditorTarget] =
		useState<OverviewEditorTarget | null>(null);
	const [briefEditing, setBriefEditing] = useState(false);
	const [briefExpanded, setBriefExpanded] = useState(false);

	// `?edit=` and readiness "edit-overview" requests are one-shot: they are
	// taken on mount and held until the Overview has loaded, then open the
	// Brief dialog or the item editor of that section.
	const [requestedEdit, setRequestedEdit] = useState<EditSection | null>(
		null,
	);
	useOverviewEditRequests(project.id, setRequestedEdit);
	useEffect(() => {
		if (!requestedEdit || !view) {
			return;
		}
		setRequestedEdit(null);
		setOpenRemembered(true);
		if (!view.canDecide) {
			return;
		}
		if (requestedEdit === "description") {
			setBriefEditing(true);
		} else {
			setEditorTarget({
				mode: "add",
				section: ITEM_SECTION_BY_EDIT_SECTION[requestedEdit],
			});
		}
	}, [requestedEdit, view, setOpenRemembered]);

	// The review control opens the block, then brings the panel into view.
	const [focusReview, setFocusReview] = useState(false);
	useEffect(() => {
		if (!focusReview || !open) {
			return;
		}
		setFocusReview(false);
		const panel = document.getElementById(OVERVIEW_REVIEW_PANEL_ID);
		if (panel) {
			if (typeof panel.scrollIntoView === "function") {
				panel.scrollIntoView({ block: "start" });
			}
			panel.focus();
		}
	}, [focusReview, open]);

	const handleNoticeAction = (action: NoticeAction) => {
		switch (action) {
			case "repository":
			case "code-search":
				navigateToProjectSettingsTab(projectId, "development", {
					anchorId:
						action === "repository"
							? REPOSITORY_SETTINGS_ANCHOR_ID
							: CODE_SEARCH_SETTINGS_ANCHOR_ID,
				});
				onNavigateToTab?.("settings");
				return;
			case "context":
				requestReadinessAction(projectId, {
					kind: "open-context-uploader",
				});
				onNavigateToTab?.("context");
				return;
			case "brief":
				setOpenRemembered(true);
				setBriefEditing(true);
				return;
		}
	};

	const onCommand = (command: OverviewItemCommand) => {
		void commands.run(command);
	};
	const onEdit = (item: OverviewItemView) =>
		setEditorTarget({ mode: "edit", item });

	const goalsByHorizon = useMemo(() => {
		if (!view) {
			return [];
		}
		const goals = view.sections.goals;
		return OVERVIEW_GOAL_HORIZONS.map((horizon) => ({
			horizon,
			items: goals.items.filter(
				(item) => (item.horizon ?? "UNSPECIFIED") === horizon,
			),
			additions: goals.recommendedAdditions.filter(
				(addition) =>
					(addition.proposedHorizon ?? "UNSPECIFIED") === horizon,
			),
		})).filter((group) => group.items.length + group.additions.length > 0);
	}, [view]);

	const brief = view ? view.brief.text : project.description;
	// The Brief dialog resets its field whenever these values change, so they
	// change with the Brief alone: a finished run or any reread must not wipe
	// what someone is typing. Only `description` is sent for this section (the
	// item editor owns the lists), so the other fields stay empty.
	const briefDialogValues = useMemo(
		() => ({
			description: brief ?? "",
			goals: "",
			types: [],
			techStack: [],
			features: [],
		}),
		[brief],
	);
	const BriefToggleIcon = briefExpanded ? ChevronUpIcon : ChevronDownIcon;
	const neverRefreshed = view ? view.lastCompletedRun === null : false;
	const flagged = view ? flaggedCount(view) : 0;
	const hasReview = view ? view.undecidedCount > 0 || flagged > 0 : false;
	const recommendations = view?.recommendations;
	const isDecider =
		recommendations?.access === "decider" && view?.canDecide === true;
	// A decider also sees the panel with nothing left to review, once there is
	// something to say: after a refresh, or with closed recommendations.
	const showsPanel =
		hasReview ||
		(isDecider &&
			(view.lastCompletedRun !== null ||
				recommendations.superseded.length > 0 ||
				recommendations.outdated.length > 0 ||
				decisions.decidedInSession));
	const techCount = view
		? view.sections.techStack.items.length
		: (project.techStack?.length ?? 0);
	const featureCount = view
		? view.sections.featureSnapshot.items.length
		: (project.features?.length ?? 0);
	const typeLabels = view
		? view.sections.projectTypes.items.map((item) => item.label)
		: project.projectTypes;
	const hasGoals = view
		? view.sections.goals.items.length > 0
		: Boolean(project.goals);

	const addButton = (section: OverviewItemSection) =>
		canDecide ? (
			<Button
				type="button"
				size="xs"
				variant="ghost"
				onClick={() => setEditorTarget({ mode: "add", section })}
				aria-label={t("item.addTo", {
					section: t(`sections.${section}`),
				})}
			>
				<PlusIcon aria-hidden="true" className="size-3.5" />
				{t("item.add")}
			</Button>
		) : null;

	const notice = (
		section: Parameters<typeof OverviewSectionNotice>[0]["section"],
	) =>
		view ? (
			<OverviewSectionNotice
				section={section}
				sectionOutcomes={view.sectionOutcomes}
				canEditSettings={canEditSettings}
				canDecide={canDecide}
				onAction={handleNoticeAction}
			/>
		) : null;

	const itemProps = {
		canDecide,
		onCommand,
		onEdit,
		busy: commands.isPending || decisions.settling,
	};

	return (
		<section
			className="app-surface rounded-lg"
			aria-labelledby="project-about-title"
		>
			{/* Header: outside the foldable block, always on screen. */}
			<div className="flex flex-wrap items-start gap-3 px-5 py-4 sm:px-6">
				<button
					type="button"
					onClick={() => setOpenRemembered(!open)}
					aria-expanded={open}
					aria-controls={DETAIL_ID}
					className="flex min-w-0 flex-1 flex-col gap-1.5 text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
				>
					<span className="flex items-center gap-2">
						<span
							id="project-about-title"
							className="app-editorial-label"
						>
							{t("title")}
						</span>
						<ChevronDownIcon
							aria-hidden="true"
							className={cn(
								"size-3.5 text-muted-foreground transition-transform",
								open && "rotate-180",
							)}
						/>
					</span>
					{!open ? (
						<span
							className={cn(
								"line-clamp-1 text-sm leading-6 text-foreground/85",
								!brief && "text-muted-foreground",
							)}
						>
							{brief || t("empty.brief")}
						</span>
					) : null}
					<span className="text-xs text-muted-foreground">
						{lastRefreshedText(t, format, view, now)}
					</span>
				</button>
				<div className="flex flex-wrap items-center gap-2">
					{hasReview && view ? (
						<Button
							type="button"
							size="sm"
							variant="ghost"
							onClick={() => {
								setOpenRemembered(true);
								setFocusReview(true);
							}}
							aria-controls={OVERVIEW_REVIEW_PANEL_ID}
						>
							<ListChecksIcon
								aria-hidden="true"
								className="size-3.5"
							/>
							{t("review.control", {
								review: view.undecidedCount,
								flagged,
							})}
						</Button>
					) : null}
					{view ? (
						<OverviewRefreshControl
							canDecide={canDecide}
							aiProviderAvailable={view.aiProviderAvailable}
							defaultMode={view.refreshMode.mode}
							busy={refresh.isRunning || refresh.isStarting}
							onRefresh={(mode) => void refresh.start(mode)}
						/>
					) : null}
				</div>
			</div>

			<div className="space-y-2 px-5 pb-3 empty:hidden sm:px-6">
				{view ? (
					<OverviewRunStatus
						isRunning={refresh.isRunning}
						failedRun={view.failedRun}
						neverRefreshed={neverRefreshed}
						startError={refresh.startError}
						announcement={refresh.announcement}
						canRetry={canDecide && view.aiProviderAvailable}
						isStarting={refresh.isStarting}
						onRetry={() => void refresh.start()}
					/>
				) : null}
				{neverRefreshed ? (
					<div
						className="flex items-start gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-sm"
						data-testid="overview-refresh-invitation"
					>
						<SparklesIcon
							aria-hidden="true"
							className="mt-0.5 size-3.5 shrink-0 text-primary"
						/>
						<p>
							<span className="block font-medium text-foreground">
								{t("invitation.title")}
							</span>
							<span className="text-muted-foreground">
								{canDecide
									? t("invitation.body")
									: t("invitation.bodyReadOnly")}
							</span>
						</p>
					</div>
				) : null}
				{overviewQuery.isError ? (
					<p
						role="alert"
						className="flex flex-wrap items-center gap-2 text-sm"
					>
						{t("loadError")}
						<Button
							type="button"
							size="xs"
							variant="outline"
							onClick={() => void overviewQuery.refetch()}
						>
							{t("retryLoad")}
						</Button>
					</p>
				) : null}
			</div>

			{!open ? (
				<div className="flex flex-wrap items-center gap-1.5 border-t border-border px-5 py-3 sm:px-6">
					{typeLabels.map((type, index) => (
						<span
							key={`${type}-${index}`}
							className="app-soft-badge rounded-full px-2.5 py-1 text-xs text-foreground/80"
						>
							{type}
						</span>
					))}
					{/* These two carry the onboarding anchors while the block is
					    folded, so a "Show me" still lands on the right fact. */}
					<button
						type="button"
						onClick={() => setOpenRemembered(true)}
						data-onboarding-target="overview-tech-stack"
						className={`rounded-full px-2 py-1 text-xs text-muted-foreground transition-colors duration-150 hover:text-foreground ${FOCUS_RING}`}
					>
						{t("summary.technologies", { count: techCount })}
					</button>
					<span aria-hidden="true" className="text-muted-foreground">
						·
					</span>
					<button
						type="button"
						onClick={() => setOpenRemembered(true)}
						data-onboarding-target="overview-feature-snapshot"
						className={`rounded-full px-2 py-1 text-xs text-muted-foreground transition-colors duration-150 hover:text-foreground ${FOCUS_RING}`}
					>
						{t("summary.features", { count: featureCount })}
					</button>
					{!hasGoals && canDecide ? (
						<>
							<span
								aria-hidden="true"
								className="text-muted-foreground"
							>
								·
							</span>
							<button
								type="button"
								onClick={() => {
									setOpenRemembered(true);
									setEditorTarget({
										mode: "add",
										section: "goals",
									});
								}}
								className={`inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs text-muted-foreground transition-colors duration-150 hover:text-foreground ${FOCUS_RING}`}
							>
								<PlusIcon
									aria-hidden="true"
									className="size-3"
								/>
								{t("summary.addGoals")}
							</button>
						</>
					) : null}
				</div>
			) : (
				<div
					id={DETAIL_ID}
					className="divide-y divide-border border-t border-border px-5 sm:px-6"
				>
					{/* The review panel's place: directly under the header. */}
					{view && showsPanel ? (
						<section
							id={OVERVIEW_REVIEW_PANEL_ID}
							tabIndex={-1}
							aria-label={t("review.panelTitle")}
							className="focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
						>
							{isDecider ? (
								<OverviewReviewPanel
									view={view}
									projectId={projectId}
									decisions={decisions}
								/>
							) : (
								<ReviewSummary view={view} />
							)}
						</section>
					) : null}

					<SectionBlock
						label={t("sections.brief")}
						action={
							canDecide ? (
								<Button
									type="button"
									size="icon-sm"
									variant="ghost"
									className="size-7 text-muted-foreground"
									aria-label={t("brief.edit")}
									onClick={() => setBriefEditing(true)}
								>
									<PencilIcon
										aria-hidden="true"
										className="size-3.5"
									/>
								</Button>
							) : null
						}
					>
						{brief ? (
							<>
								<p
									className={cn(
										"whitespace-pre-wrap text-sm leading-7 text-foreground/85",
										brief.length > BRIEF_CLAMP_LENGTH &&
											!briefExpanded &&
											"line-clamp-3",
									)}
								>
									{brief}
								</p>
								{brief.length > BRIEF_CLAMP_LENGTH ? (
									<button
										type="button"
										onClick={() =>
											setBriefExpanded((value) => !value)
										}
										aria-expanded={briefExpanded}
										className={`mt-1 inline-flex items-center gap-1 rounded-sm text-sm text-muted-foreground transition-colors duration-150 hover:text-foreground ${FOCUS_RING}`}
									>
										<BriefToggleIcon
											aria-hidden="true"
											className="size-4"
										/>
										{t(
											briefExpanded
												? "brief.collapse"
												: "brief.expand",
										)}
									</button>
								) : null}
							</>
						) : (
							<p className="text-sm text-muted-foreground">
								{t("empty.brief")}
							</p>
						)}
						{notice("brief")}
					</SectionBlock>

					{view ? (
						<SectionBlock
							label={t("sections.goals")}
							action={addButton("goals")}
						>
							{goalsByHorizon.length === 0 ? (
								<p className="text-sm text-muted-foreground">
									{t("empty.goals")}
								</p>
							) : (
								<div className="space-y-3">
									{goalsByHorizon.map((group) => (
										<div key={group.horizon}>
											<h4 className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
												{t(`horizons.${group.horizon}`)}
											</h4>
											<ul className="divide-y divide-border">
												{group.items.map((item) => (
													<OverviewGoalRow
														key={`${item.itemId ?? "entry"}-${item.address.ordinal}-${item.position}`}
														item={item}
														{...itemProps}
													/>
												))}
												{group.additions.map(
													(addition) => (
														<OverviewRecommendedGoalRow
															key={
																addition.recommendationId
															}
															addition={addition}
														/>
													),
												)}
											</ul>
										</div>
									))}
								</div>
							)}
							{notice("goals")}
						</SectionBlock>
					) : (
						<p className="py-4 text-sm text-muted-foreground">
							{overviewQuery.isError ? null : t("loading")}
						</p>
					)}

					<SectionBlock
						label={t("sections.featureSnapshot")}
						data-onboarding-target="overview-feature-snapshot"
						action={addButton("featureSnapshot")}
					>
						<ChipList
							section={view?.sections.featureSnapshot}
							limit={6}
							empty={t("empty.featureSnapshot")}
							{...itemProps}
						/>
						{notice("featureSnapshot")}
					</SectionBlock>

					<div className="grid gap-x-8 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
						<SectionBlock
							label={t("sections.projectTypes")}
							action={addButton("projectTypes")}
						>
							<ChipList
								section={view?.sections.projectTypes}
								empty={t("empty.projectTypes")}
								{...itemProps}
							/>
							{notice("projectTypes")}
						</SectionBlock>
						<SectionBlock
							label={t("sections.techStack")}
							className="border-t border-border sm:border-t-0"
							data-onboarding-target="overview-tech-stack"
							action={addButton("techStack")}
						>
							<ChipList
								section={view?.sections.techStack}
								empty={t("empty.techStack")}
								{...itemProps}
							/>
							{notice("techStack")}
						</SectionBlock>
					</div>
				</div>
			)}

			<OverviewItemEditor
				target={editorTarget}
				onClose={(closed) =>
					setEditorTarget((current) =>
						current === closed ? null : current,
					)
				}
				onSubmit={commands.run}
				busy={commands.isPending}
			/>
			<ProjectSectionEditDialog
				projectId={projectId}
				organizationId={organizationId}
				section={briefEditing ? "description" : null}
				currentValues={briefDialogValues}
				onClose={() => setBriefEditing(false)}
				onSaved={() => void invalidate()}
			/>
		</section>
	);
}
