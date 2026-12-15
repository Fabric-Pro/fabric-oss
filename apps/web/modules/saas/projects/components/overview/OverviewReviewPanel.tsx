"use client";

/**
 * The review panel of the stateful Overview (Fizzy #2188): a section inside
 * the shape block, directly under its header, where someone who may decide
 * accepts, edits, rejects or resolves every recommendation.
 *
 * Only for a decider: the read's `recommendations.access` is `decider` and
 * `canDecide` holds. Everyone else gets the pending count from the shape
 * section and never a card.
 *
 * - Undecided cards are grouped by section, in the order of the shared list.
 * - Accept selected sends the ids of the picked cards on screen, never a
 *   flag's (a flag has no checkbox and is filtered out again when the call is
 *   built), a withheld one's (its value is hidden from the reviewer) nor one
 *   with an edit draft open, at most 50 per call.
 * - A card the server decided stays where the reviewer saw it with the
 *   outcome in words, until the next completed refresh; focus moves to the
 *   next undecided card, or to the panel heading when none remains.
 * - With nothing left to review, one line: "All decided" after a decision in
 *   this session, "Up to date, nothing to recommend" otherwise.
 * - Below, a collapsed group lists what the last refresh superseded and what
 *   became outdated, each with its reason and no action.
 */

import type { OverviewRecommendationView } from "@repo/api/modules/projects/lib/overview/view-schema";
import {
	OVERVIEW_SECTIONS,
	type OverviewClassification,
} from "@repo/utils/project-overview";
import { Button } from "@ui/components/button";
import { Checkbox } from "@ui/components/checkbox";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@ui/components/collapsible";
import { Label } from "@ui/components/label";
import { ChevronRightIcon, CircleCheckIcon, HistoryIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import {
	closedOutcomeText,
	isWithheldRecommendation,
	OverviewRecommendationCard,
	overviewOutcomeText,
	overviewRecommendationDomId,
	overviewRecommendationTitle,
} from "./OverviewRecommendationCard";
import { decisionInvalidKey } from "./overview-copy";
import type {
	OverviewCardDecideStatus,
	OverviewDecisionInput,
} from "./overview-review-shared";
import type { OverviewDecisions } from "./useOverviewDecisions";
import type { OverviewView } from "./useProjectOverview";

type Props = {
	view: OverviewView;
	projectId: string;
	decisions: OverviewDecisions;
};

const isSelectable = (recommendation: OverviewRecommendationView) =>
	recommendation.kind !== "FLAG_ITEM" &&
	!isWithheldRecommendation(recommendation);

/** Select all: on when every selectable card is picked, mixed when some are. */
function selectAllState(
	picked: number,
	selectable: number,
): boolean | "indeterminate" {
	if (selectable > 0 && picked === selectable) {
		return true;
	}
	return picked > 0 ? "indeterminate" : false;
}

/**
 * Where focus goes once `decided` left the list: the next card after the
 * first of them, else the one before it, else nowhere (the heading).
 */
function nextFocus(
	order: readonly string[],
	decided: ReadonlySet<string>,
): string | null {
	const first = order.findIndex((id) => decided.has(id));
	const remaining = (ids: readonly string[]) =>
		ids.filter((id) => !decided.has(id));
	const after = remaining(order.slice(first + 1));
	if (after[0]) {
		return after[0];
	}
	const before = remaining(order.slice(0, Math.max(first, 0)));
	return before.at(-1) ?? null;
}

export function OverviewReviewPanel({ view, projectId, decisions }: Props) {
	const t = useTranslations("projects.overviewRefresh");
	const ids = useId();
	const headingId = `${ids}-heading`;
	const selectAllId = `${ids}-select-all`;
	const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
	const [focusTarget, setFocusTarget] = useState<string | null>(null);
	const [announcement, setAnnouncement] = useState("");
	// Cards with an edit draft open: never picked by Select all or sent by
	// Accept selected, whatever order the reviewer used.
	const [editing, setEditing] = useState<ReadonlySet<string>>(new Set());
	const setCardEditing = useCallback((id: string, isEditing: boolean) => {
		setEditing((current) => {
			if (current.has(id) === isEditing) {
				return current;
			}
			const next = new Set(current);
			if (isEditing) {
				next.add(id);
			} else {
				next.delete(id);
			}
			return next;
		});
	}, []);

	const recommendations =
		view.recommendations.access === "decider" ? view.recommendations : null;
	const { settled, refused } = decisions;

	// A flag's card needs its item's classification: new text for an As Is
	// item no remaining source supports is stored as To Be.
	const targetClassificationOf = useMemo(() => {
		const byItem = new Map<string, OverviewClassification>();
		for (const section of Object.values(view.sections)) {
			for (const item of section.items) {
				// A column entry with no item yet is never a flag's target.
				if (item.itemId) {
					byItem.set(item.itemId, item.classification);
				}
			}
		}
		return (recommendation: OverviewRecommendationView) =>
			recommendation.targetItemId
				? byItem.get(recommendation.targetItemId)
				: undefined;
	}, [view.sections]);

	const undecided = useMemo(
		() =>
			(recommendations?.undecided ?? []).filter(
				(recommendation) => !settled.has(recommendation.id),
			),
		[recommendations, settled],
	);

	const groups = useMemo(
		() =>
			OVERVIEW_SECTIONS.map((section) => ({
				section,
				undecided: undecided.filter(
					(recommendation) => recommendation.section === section,
				),
				settled: [...settled.values()].filter(
					(entry) => entry.recommendation.section === section,
				),
			})).filter(
				(group) => group.undecided.length + group.settled.length > 0,
			),
		[undecided, settled],
	);

	/** The undecided cards in the order they are on screen. */
	const order = useMemo(
		() =>
			groups.flatMap((group) =>
				group.undecided.map((recommendation) => recommendation.id),
			),
		[groups],
	);

	const closed = useMemo(
		() =>
			[
				...(recommendations?.superseded ?? []),
				...(recommendations?.outdated ?? []),
			].filter((recommendation) => !settled.has(recommendation.id)),
		[recommendations, settled],
	);

	const selectable = undecided.filter(
		(recommendation) =>
			isSelectable(recommendation) && !editing.has(recommendation.id),
	);
	const picked = selectable.filter((recommendation) =>
		selected.has(recommendation.id),
	);

	useEffect(() => {
		if (focusTarget === null) {
			return;
		}
		setFocusTarget(null);
		const element =
			document.getElementById(focusTarget) ??
			document.getElementById(headingId);
		element?.focus();
	}, [focusTarget, headingId]);

	if (!recommendations || !view.canDecide) {
		return null;
	}

	const toggleSelected = (id: string, next: boolean) =>
		setSelected((current) => {
			const updated = new Set(current);
			if (next) {
				updated.add(id);
			} else {
				updated.delete(id);
			}
			return updated;
		});

	const unselect = (decided: Iterable<string>) => {
		const gone = new Set(decided);
		setSelected(
			(current) => new Set([...current].filter((id) => !gone.has(id))),
		);
	};

	const decideOne =
		(recommendation: OverviewRecommendationView) =>
		async (
			input: OverviewDecisionInput,
		): Promise<OverviewCardDecideStatus> => {
			const summary = await decisions.decide([
				{
					recommendation,
					input,
					targetClassification:
						targetClassificationOf(recommendation),
				},
			]);
			const outcome = summary.settled[0];
			if (outcome) {
				unselect([recommendation.id]);
				setAnnouncement(overviewOutcomeText(t, outcome));
				const next = nextFocus(order, new Set([recommendation.id]));
				setFocusTarget(
					next ? overviewRecommendationDomId(next) : headingId,
				);
				return "settled";
			}
			// The card keeps its place: return focus to it, since the control
			// that was pressed was disabled during the call.
			setFocusTarget(overviewRecommendationDomId(recommendation.id));
			const refusal = summary.refused[0];
			if (refusal) {
				setAnnouncement(
					t("review.outcomes.invalid", {
						reason: t(decisionInvalidKey(refusal.reason)),
					}),
				);
				return "refused";
			}
			return "failed";
		};

	const acceptSelected = async () => {
		// Flags and withheld cards never take part: a bulk accept must not
		// resolve a flag nor apply a value the reviewer cannot see. `picked`
		// holds none already; the filter is kept as the guard of that rule.
		const requests = picked.filter(isSelectable).map((recommendation) => ({
			recommendation,
			input: { decision: "accept" } as const,
		}));
		const summary = await decisions.decide(requests);
		const decided = new Set(
			summary.settled.map((entry) => entry.recommendation.id),
		);
		unselect(decided);
		if (decided.size > 0 || summary.refused.length > 0) {
			// A later call that failed outright leaves the rest undecided;
			// its toast says why, the announcement that it is partial.
			setAnnouncement(
				t(
					summary.failed
						? "review.acceptSelectedPartial"
						: "review.acceptSelectedDone",
					{
						decided: decided.size,
						refused: summary.refused.length,
					},
				),
			);
		}
		const next = order.find((id) => !decided.has(id));
		setFocusTarget(next ? overviewRecommendationDomId(next) : headingId);
	};

	return (
		<div className="space-y-4 py-4">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<h3
					id={headingId}
					tabIndex={-1}
					className="text-sm font-medium text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
				>
					{t("review.panelTitle")}
				</h3>
				{selectable.length > 0 ? (
					<div className="flex flex-wrap items-center gap-3">
						<div className="flex items-center gap-2">
							<Checkbox
								id={selectAllId}
								checked={selectAllState(
									picked.length,
									selectable.length,
								)}
								onCheckedChange={(checked) =>
									setSelected(
										checked === true
											? new Set(
													selectable.map(
														(recommendation) =>
															recommendation.id,
													),
												)
											: new Set(),
									)
								}
							/>
							<Label htmlFor={selectAllId} className="text-sm">
								{t("review.selectAll")}
							</Label>
						</div>
						<Button
							type="button"
							size="sm"
							disabled={
								picked.length === 0 || decisions.isPending
							}
							onClick={() => void acceptSelected()}
						>
							{t("review.acceptSelected", {
								count: picked.length,
							})}
						</Button>
					</div>
				) : null}
			</div>

			<output className="sr-only" aria-live="polite">
				{announcement}
			</output>

			{undecided.length === 0 ? (
				<p
					className="flex items-center gap-2 text-sm text-muted-foreground"
					data-testid="overview-review-empty"
				>
					<CircleCheckIcon aria-hidden="true" className="size-4" />
					{decisions.decidedInSession
						? t("review.allDecided")
						: t("review.upToDate")}
				</p>
			) : null}

			{groups.map((group) => (
				<div key={group.section} className="space-y-2">
					<h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
						{t(`sections.${group.section}`)}
					</h4>
					<ul className="space-y-3">
						{group.undecided.map((recommendation) => (
							<li key={recommendation.id}>
								<OverviewRecommendationCard
									recommendation={recommendation}
									targetClassification={targetClassificationOf(
										recommendation,
									)}
									projectId={projectId}
									brief={view.brief.text}
									refusedReason={refused.get(
										recommendation.id,
									)}
									selectable={isSelectable(recommendation)}
									selected={selected.has(recommendation.id)}
									onSelectedChange={(next) =>
										toggleSelected(recommendation.id, next)
									}
									onEditingChange={setCardEditing}
									busy={decisions.isPending}
									onDecide={decideOne(recommendation)}
								/>
							</li>
						))}
						{group.settled.map(
							({
								recommendation,
								input,
								targetClassification,
								result,
							}) => (
								<li key={recommendation.id}>
									<OverviewRecommendationCard
										recommendation={recommendation}
										projectId={projectId}
										brief={view.brief.text}
										settled={{
											input,
											targetClassification,
											result,
										}}
									/>
								</li>
							),
						)}
					</ul>
				</div>
			))}

			{closed.length > 0 ? (
				<Collapsible>
					<CollapsibleTrigger asChild>
						<Button
							type="button"
							size="sm"
							variant="ghost"
							className="group -ml-2 text-muted-foreground"
						>
							<ChevronRightIcon
								aria-hidden="true"
								className="size-3.5 transition-transform group-data-[state=open]:rotate-90"
							/>
							{t("review.closed.title", { count: closed.length })}
						</Button>
					</CollapsibleTrigger>
					<CollapsibleContent>
						<ul
							className="mt-2 space-y-2"
							data-testid="overview-review-closed"
						>
							{closed.map((recommendation) => (
								<li
									key={recommendation.id}
									className="rounded-md border border-border px-3 py-2 text-sm"
								>
									<p className="whitespace-pre-wrap text-foreground">
										{t("review.closed.item", {
											section: t(
												`sections.${recommendation.section}`,
											),
											label: overviewRecommendationTitle(
												t,
												recommendation,
											),
										})}
									</p>
									<p className="mt-1 flex items-start gap-2 text-xs text-muted-foreground">
										<HistoryIcon
											aria-hidden="true"
											className="mt-0.5 size-3.5 shrink-0"
										/>
										{closedOutcomeText(
											t,
											recommendation.status ===
												"SUPERSEDED"
												? "SUPERSEDED"
												: "OUTDATED",
											recommendation.statusReason,
										)}
									</p>
									{isWithheldRecommendation(
										recommendation,
									) ? (
										<p className="mt-1 text-xs text-muted-foreground">
											{t("review.withheld.explanation")}
										</p>
									) : null}
								</li>
							))}
						</ul>
					</CollapsibleContent>
				</Collapsible>
			) : null}
		</div>
	);
}
