"use client";

/**
 * One Overview recommendation in the review panel (Fizzy #2188).
 *
 * An addition, an update or a new Brief shows the proposed value, what it
 * would be stored as, the rationale, the confidence and the evidence, with
 * Accept, Edit and Reject. A new Brief shows the current text above the
 * proposed one with the changed span marked. A flag is resolved by
 * `OverviewFlagResolution`.
 *
 * An As Is proposal no remaining source supports would be stored as To Be by
 * a plain accept; the card says so before the click and offers "Confirm as
 * current" as a separate control. What the item actually landed as is read
 * from the server's answer, never from that preview.
 *
 * A recommendation citing a source the reviewer may not open arrives with its
 * text withheld. Its card names the kind, the item when it still stands, and
 * says why the rest is hidden; it offers no Accept and no edit, only Reject
 * (Keep for a flag), so nobody accepts a value they cannot see.
 *
 * Once the server decided it, the card shows the outcome in words and loses
 * its actions. A refused decision leaves the card as the server holds it, with
 * the reason; an edit draft never outlives the call that sent it.
 */

import type {
	OverviewRecommendationView,
	OverviewView,
} from "@repo/api/modules/projects/lib/overview/view-schema";
import {
	isAsIsEvidenceKind,
	type OverviewClassification,
	type OverviewDisplayState,
	type OverviewGoalHorizon,
} from "@repo/utils/project-overview";
import { Badge } from "@ui/components/badge";
import { Button } from "@ui/components/button";
import { Checkbox } from "@ui/components/checkbox";
import { Label } from "@ui/components/label";
import { cn } from "@ui/lib";
import {
	CircleAlertIcon,
	CircleCheckIcon,
	HistoryIcon,
	InfoIcon,
	LockIcon,
	type LucideIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useEffect, useId, useState } from "react";
import { OverviewEvidenceChips } from "./OverviewEvidenceChips";
import { OverviewFlagResolution } from "./OverviewFlagResolution";
import { OverviewStateBadge, ProposedAsLabel } from "./OverviewItemChip";
import { decisionInvalidKey, statusReasonKey } from "./overview-copy";
import {
	OverviewAlternatives,
	type OverviewCardDecideStatus,
	type OverviewDecisionInput,
	OverviewLabelField,
} from "./overview-review-shared";
import type {
	OverviewSettledRecommendation,
	OverviewSettledResult,
} from "./useOverviewDecisions";

type Translate = ReturnType<typeof useTranslations>;

/** The element id of a recommendation's card, which focus moves to. */
export function overviewRecommendationDomId(recommendationId: string) {
	return `overview-recommendation-${recommendationId}`;
}

function proposesAsIs(recommendation: OverviewRecommendationView): boolean {
	const value = recommendation.proposedValue;
	if (value?.kind === "ADD_ITEM") {
		return value.item.classification === "AS_IS";
	}
	if (value?.kind === "UPDATE_ITEM") {
		return value.items.some((item) => item.classification === "AS_IS");
	}
	const flag = recommendation.flagDetail;
	return (
		flag?.conflictSubject === "CLASSIFICATION" &&
		flag.suggestedValue === "AS_IS"
	);
}

/**
 * Whether no source that may support As Is (by the kind rule the server
 * shares) is still there, so an As Is value would be stored as To Be unless
 * the reviewer confirms it as current. A source the reviewer may not open is
 * not known to be gone, so it counts as there.
 */
function hasNoAsIsSource(recommendation: OverviewRecommendationView): boolean {
	return !recommendation.evidence.some(
		(entry) =>
			isAsIsEvidenceKind(recommendation.section, entry.kind) &&
			entry.access !== "unavailable",
	);
}

/**
 * Whether the read withheld this recommendation's text: it cites a source the
 * reviewer may not open, so the server sent neither its value nor its flag.
 */
export function isWithheldRecommendation(
	recommendation: OverviewRecommendationView,
): boolean {
	return (
		recommendation.proposedValue === null &&
		recommendation.flagDetail === null &&
		recommendation.evidence.some((entry) => entry.access === "restricted")
	);
}

/** The state badge a card shows. */
function cardState(
	recommendation: OverviewRecommendationView,
): OverviewDisplayState {
	return recommendation.kind === "FLAG_ITEM"
		? (recommendation.flagDetail?.flagType ?? "STALE")
		: "RECOMMENDED";
}

/** The short name of what the recommendation is about. */
export function overviewRecommendationTitle(
	t: Translate,
	recommendation: OverviewRecommendationView,
): string {
	// A whole sentence that already names the kind: the card heading shows it
	// without the "{kind}: {label}" wrap.
	if (isWithheldRecommendation(recommendation)) {
		const { kind, targetLabel } = recommendation;
		return targetLabel && (kind === "UPDATE_ITEM" || kind === "FLAG_ITEM")
			? t(`review.withheld.titlesFor.${kind}`, { label: targetLabel })
			: t(`review.withheld.titles.${kind}`);
	}
	const value = recommendation.proposedValue;
	if (value?.kind === "ADD_ITEM") {
		return value.item.label;
	}
	if (value?.kind === "REPLACE_BRIEF") {
		return t("review.kinds.REPLACE_BRIEF");
	}
	return recommendation.targetLabel ?? t("review.unknownItem");
}

/**
 * The classification a decision asked the item to land as: the reviewer's
 * edit, else the proposal's (the first item's for an update, whose result
 * reports the first item). Null where the decision sets none.
 */
function requestedClassification(
	recommendation: OverviewRecommendationView,
	input: OverviewDecisionInput,
): OverviewClassification | null {
	if (input.editedValue?.field === "classification") {
		return input.editedValue.value;
	}
	const value = recommendation.proposedValue;
	if (value?.kind === "ADD_ITEM") {
		return value.item.classification;
	}
	if (value?.kind === "UPDATE_ITEM") {
		return value.items[0]?.classification ?? null;
	}
	const flag = recommendation.flagDetail;
	return flag?.conflictSubject === "CLASSIFICATION"
		? (flag.suggestedValue ?? null)
		: null;
}

/** Why a recommendation was closed without a decision, in words. */
export function closedOutcomeText(
	t: Translate,
	status: "OUTDATED" | "SUPERSEDED",
	reason: string | null | undefined,
): string {
	return t(
		status === "SUPERSEDED"
			? "review.outcomes.superseded"
			: "review.outcomes.outdated",
		{ reason: t(statusReasonKey(status, reason)) },
	);
}

/** What the server did with one recommendation, in words. */
export function overviewOutcomeText(
	t: Translate,
	{
		recommendation,
		input,
		targetClassification,
		result,
	}: Pick<
		OverviewSettledRecommendation,
		"recommendation" | "input" | "targetClassification" | "result"
	>,
): string {
	switch (result.outcome) {
		case "APPLIED":
			if (result.section === "brief" || result.classification === null) {
				return t("review.outcomes.appliedBrief");
			}
			// A text or horizon flag changes neither, except that new text on
			// an As Is item is As Is again only on a source or a confirmation
			// (Fizzy #2188): say what it did.
			if (
				recommendation.kind === "FLAG_ITEM" &&
				recommendation.flagDetail?.conflictSubject !== "CLASSIFICATION"
			) {
				if (
					recommendation.flagDetail?.conflictSubject === "TEXT" &&
					targetClassification === "AS_IS"
				) {
					if (result.confirmedAsCurrent) {
						return t("review.outcomes.appliedConfirmed");
					}
					if (result.classification === "TO_BE") {
						return t("review.outcomes.appliedDowngraded");
					}
				}
				return t("review.outcomes.appliedChange");
			}
			if (result.confirmedAsCurrent) {
				return t("review.outcomes.appliedConfirmed");
			}
			if (
				result.classification === "TO_BE" &&
				requestedClassification(recommendation, input) === "AS_IS"
			) {
				return t("review.outcomes.appliedDowngraded");
			}
			return t("review.outcomes.applied", {
				classification: t(`classifications.${result.classification}`),
			});
		case "REJECTED":
			return t("review.outcomes.rejected");
		case "KEPT":
			return t("review.outcomes.kept");
		case "REMOVED":
			return t("review.outcomes.removed");
		case "OUTDATED":
		case "SUPERSEDED":
			return closedOutcomeText(t, result.outcome, result.statusReason);
		case "ALREADY_DECIDED":
			return result.decidedBy
				? t("review.outcomes.alreadyDecided", {
						name: result.decidedBy.name,
					})
				: t("review.outcomes.alreadyDecidedDeleted");
	}
}

const OUTCOME_ICON: Record<OverviewSettledResult["outcome"], LucideIcon> = {
	APPLIED: CircleCheckIcon,
	REJECTED: CircleCheckIcon,
	KEPT: CircleCheckIcon,
	REMOVED: CircleCheckIcon,
	OUTDATED: HistoryIcon,
	SUPERSEDED: HistoryIcon,
	ALREADY_DECIDED: InfoIcon,
};

/** The span two texts differ in: their common prefix and suffix trimmed. */
function changedSpan(from: string, to: string) {
	const max = Math.min(from.length, to.length);
	let prefix = 0;
	while (prefix < max && from[prefix] === to[prefix]) {
		prefix++;
	}
	let suffix = 0;
	while (
		suffix < max - prefix &&
		from[from.length - 1 - suffix] === to[to.length - 1 - suffix]
	) {
		suffix++;
	}
	return { prefix, suffix };
}

/** The current Brief above the proposed one, the changed span marked in each. */
function BriefDiff({ from, to }: { from: string; to: string }) {
	const t = useTranslations("projects.overviewRefresh");
	const { prefix, suffix } = changedSpan(from, to);
	const parts = (text: string) => ({
		before: text.slice(0, prefix),
		changed: text.slice(prefix, text.length - suffix),
		after: text.slice(text.length - suffix),
	});
	const old = parts(from);
	const next = parts(to);
	return (
		<div className="grid gap-3 md:grid-cols-2">
			<div className="space-y-1">
				<p className="text-xs font-medium text-muted-foreground">
					{t("review.brief.current")}
				</p>
				<p className="whitespace-pre-wrap text-sm leading-6 text-foreground/85">
					{from ? (
						<>
							{old.before}
							{old.changed ? (
								<del className="bg-destructive/10 text-destructive">
									{old.changed}
								</del>
							) : null}
							{old.after}
						</>
					) : (
						<span className="text-muted-foreground">
							{t("empty.brief")}
						</span>
					)}
				</p>
			</div>
			<div className="space-y-1">
				<p className="text-xs font-medium text-muted-foreground">
					{t("review.brief.proposed")}
				</p>
				<p className="whitespace-pre-wrap text-sm leading-6 text-foreground/85">
					{next.before}
					{next.changed ? (
						<ins className="bg-success/10 text-success no-underline">
							{next.changed}
						</ins>
					) : null}
					{next.after}
				</p>
			</div>
		</div>
	);
}

/** The badge of a withheld card, in place of a state it cannot know. */
function OverviewWithheldBadge() {
	const t = useTranslations("projects.overviewRefresh");
	return (
		<Badge variant="outline" data-withheld="true" className="font-sans">
			<LockIcon aria-hidden="true" />
			{t("review.withheld.badge")}
		</Badge>
	);
}

/** What an item would be stored as, and a goal's horizon. */
function ItemMeta({
	classification,
	horizon,
	storesToBe,
}: {
	classification: OverviewClassification;
	horizon?: OverviewGoalHorizon | null;
	storesToBe: boolean;
}) {
	const t = useTranslations("projects.overviewRefresh");
	return (
		<span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
			<ProposedAsLabel classification={classification} />
			{horizon ? <span>{t(`horizons.${horizon}`)}</span> : null}
			{storesToBe && classification === "AS_IS" ? (
				<span className="text-foreground">
					{t("review.acceptStoresToBe")}
				</span>
			) : null}
		</span>
	);
}

/** The labels a reviewer edits, by kind; null where nothing is editable. */
function initialDraft(recommendation: OverviewRecommendationView) {
	const value = recommendation.proposedValue;
	switch (value?.kind) {
		case "ADD_ITEM":
			return [value.item.label];
		case "UPDATE_ITEM":
			return value.items.map((item) => item.label);
		case "REPLACE_BRIEF":
			return [value.text];
		default:
			return null;
	}
}

/** The edit sent for a draft: `labels` only for an update of several items. */
function editedValueOf(
	recommendation: OverviewRecommendationView,
	draft: string[],
): OverviewDecisionInput["editedValue"] {
	if (
		recommendation.proposedValue?.kind === "UPDATE_ITEM" &&
		draft.length > 1
	) {
		return { field: "labels", value: draft };
	}
	return { field: "text", value: draft[0] ?? "" };
}

/** The fields of an edit draft, one per proposed label, with Accept edited. */
function CardEditForm({
	idPrefix,
	recommendation,
	draft,
	onLabelChange,
	busy,
	onSubmit,
	onCancel,
}: {
	idPrefix: string;
	recommendation: OverviewRecommendationView;
	draft: string[];
	onLabelChange: (index: number, label: string) => void;
	busy: boolean;
	onSubmit: (event: FormEvent) => void;
	onCancel: () => void;
}) {
	const t = useTranslations("projects.overviewRefresh");
	const isBrief = recommendation.proposedValue?.kind === "REPLACE_BRIEF";
	const fieldLabel = (index: number) => {
		if (isBrief) {
			return t("sections.brief");
		}
		return draft.length > 1
			? t("review.update.itemLabel", { number: index + 1 })
			: t("editor.label");
	};
	return (
		<form className="space-y-3" onSubmit={onSubmit}>
			{draft.map((label, index) => {
				const fieldId = `${idPrefix}-edit-${index}`;
				return (
					<div
						// One field per proposed item, by position.
						key={fieldId}
						className="space-y-1.5"
					>
						<Label htmlFor={fieldId}>{fieldLabel(index)}</Label>
						<OverviewLabelField
							id={fieldId}
							section={recommendation.section}
							value={label}
							onChange={(next) => onLabelChange(index, next)}
							rows={isBrief ? 6 : 3}
						/>
					</div>
				);
			})}
			<div className="flex flex-wrap gap-2">
				<Button type="submit" size="sm" disabled={busy}>
					{t("review.acceptEdited")}
				</Button>
				<Button
					type="button"
					size="sm"
					variant="ghost"
					onClick={onCancel}
				>
					{t("review.cancel")}
				</Button>
			</div>
		</form>
	);
}

type Props = {
	recommendation: OverviewRecommendationView;
	/**
	 * The classification of the item a flag is about, from the Overview's
	 * sections; undefined when the item is not found.
	 */
	targetClassification?: OverviewClassification;
	projectId: string;
	brief: OverviewView["brief"]["text"];
} & (
	| {
			/** The server's outcome once it decided this recommendation. */
			settled: Pick<
				OverviewSettledRecommendation,
				"input" | "targetClassification" | "result"
			>;
	  }
	| {
			settled?: undefined;
			/** Why the server refused the last decision, if it did. */
			refusedReason?: string;
			/** Whether the card may be picked for Accept selected. */
			selectable: boolean;
			selected: boolean;
			onSelectedChange: (selected: boolean) => void;
			/**
			 * Whether an edit draft is open on this card. Keep it stable: the
			 * card reports through an effect on the draft opening and closing.
			 */
			onEditingChange: (
				recommendationId: string,
				editing: boolean,
			) => void;
			busy: boolean;
			onDecide: (
				input: OverviewDecisionInput,
			) => Promise<OverviewCardDecideStatus>;
	  }
);

export function OverviewRecommendationCard(props: Props) {
	const { recommendation, targetClassification, projectId, brief, settled } =
		props;
	/** The card's actions and their state; null once the server decided it. */
	const open = props.settled === undefined ? props : null;
	const t = useTranslations("projects.overviewRefresh");
	const ids = useId();
	const [draft, setDraft] = useState<string[] | null>(null);
	const value = recommendation.proposedValue;
	const noAsIsSource = hasNoAsIsSource(recommendation);
	const storesToBe = proposesAsIs(recommendation) && noAsIsSource;
	const title = overviewRecommendationTitle(t, recommendation);
	const titleId = `${ids}-title`;
	const decided = settled !== undefined;
	const withheld = isWithheldRecommendation(recommendation);
	const editable = withheld ? null : initialDraft(recommendation);

	// The panel keeps a card with an open draft out of Select all and Accept
	// selected: a plain accept would drop the reviewer's edit. Closing the
	// draft (cancel, a sent decision) or leaving the list clears it.
	const isEditing = draft !== null;
	const onEditingChange = open?.onEditingChange;
	useEffect(() => {
		if (!isEditing || !onEditingChange) {
			return;
		}
		onEditingChange(recommendation.id, true);
		return () => onEditingChange(recommendation.id, false);
	}, [isEditing, onEditingChange, recommendation.id]);

	const send = async (input: OverviewDecisionInput) => {
		if (!open) {
			return;
		}
		const status = await open.onDecide(input);
		if (status !== "failed") {
			setDraft(null);
		}
	};

	const submitEdit = (event: FormEvent) => {
		event.preventDefault();
		if (draft === null) {
			return;
		}
		void send({
			decision: "accept",
			editedValue: editedValueOf(recommendation, draft),
		});
	};

	const OutcomeIcon = settled ? OUTCOME_ICON[settled.result.outcome] : null;

	/** Resolve a flag, edit a draft, or decide: whichever applies now. */
	const controls = () => {
		if (!open) {
			return null;
		}
		// Only the decisions that need no hidden value: a flag is kept as it
		// stands, anything else rejected.
		if (withheld) {
			return (
				<div className="flex flex-wrap gap-2">
					{recommendation.kind === "FLAG_ITEM" ? (
						<Button
							type="button"
							size="sm"
							variant="outline"
							disabled={open.busy}
							onClick={() => void send({ decision: "keep" })}
						>
							{t("review.flag.keep")}
						</Button>
					) : (
						<Button
							type="button"
							size="sm"
							variant="ghost"
							disabled={open.busy}
							onClick={() => void send({ decision: "reject" })}
						>
							{t("review.reject")}
						</Button>
					)}
				</div>
			);
		}
		if (recommendation.kind === "FLAG_ITEM" && recommendation.flagDetail) {
			return (
				<OverviewFlagResolution
					recommendation={recommendation}
					flagDetail={recommendation.flagDetail}
					noAsIsSource={noAsIsSource}
					targetClassification={targetClassification}
					busy={open.busy}
					onDecide={open.onDecide}
				/>
			);
		}
		if (draft !== null) {
			return (
				<CardEditForm
					idPrefix={ids}
					recommendation={recommendation}
					draft={draft}
					onLabelChange={(index, next) =>
						setDraft((current) =>
							current
								? current.map((entry, at) =>
										at === index ? next : entry,
									)
								: current,
						)
					}
					busy={open.busy}
					onSubmit={submitEdit}
					onCancel={() => setDraft(null)}
				/>
			);
		}
		return (
			<>
				{value?.kind === "ADD_ITEM" && value.alternatives ? (
					<OverviewAlternatives
						alternatives={value.alternatives}
						busy={open.busy}
						onUse={(alternative) =>
							void send({
								decision: "accept",
								editedValue: {
									field: "text",
									value: alternative,
								},
							})
						}
					/>
				) : null}
				<div className="flex flex-wrap gap-2">
					<Button
						type="button"
						size="sm"
						disabled={open.busy}
						onClick={() => void send({ decision: "accept" })}
					>
						{t("review.accept")}
					</Button>
					{storesToBe ? (
						<Button
							type="button"
							size="sm"
							variant="outline"
							disabled={open.busy}
							onClick={() =>
								void send({
									decision: "accept",
									confirmAsCurrent: true,
								})
							}
						>
							{t("review.confirmAsCurrent")}
						</Button>
					) : null}
					{editable ? (
						<Button
							type="button"
							size="sm"
							variant="outline"
							disabled={open.busy}
							onClick={() => {
								// A card being edited takes no part in
								// Accept selected: its draft would be lost.
								// The panel also leaves it out of Select all.
								open.onSelectedChange(false);
								setDraft(editable);
							}}
						>
							{t("review.edit")}
						</Button>
					) : null}
					<Button
						type="button"
						size="sm"
						variant="ghost"
						disabled={open.busy}
						onClick={() => void send({ decision: "reject" })}
					>
						{t("review.reject")}
					</Button>
				</div>
			</>
		);
	};

	return (
		<article
			id={overviewRecommendationDomId(recommendation.id)}
			tabIndex={-1}
			aria-labelledby={titleId}
			data-recommendation-kind={recommendation.kind}
			data-decided={decided ? "true" : "false"}
			className={cn(
				"rounded-md border border-border p-4 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
				decided && "bg-muted/40",
			)}
		>
			<div className="flex items-start gap-3">
				{open?.selectable && !withheld && draft === null ? (
					<Checkbox
						className="mt-0.5"
						checked={open.selected}
						onCheckedChange={(checked) =>
							open.onSelectedChange(checked === true)
						}
						aria-label={t("review.select", { label: title })}
					/>
				) : null}
				<div className="min-w-0 flex-1 space-y-2">
					<div className="flex flex-wrap items-center gap-2">
						{withheld ? (
							<OverviewWithheldBadge />
						) : (
							<OverviewStateBadge
								state={cardState(recommendation)}
							/>
						)}
						<h5
							id={titleId}
							className="min-w-0 whitespace-pre-wrap text-sm font-medium text-foreground"
						>
							{!withheld &&
							(recommendation.kind === "FLAG_ITEM" ||
								recommendation.kind === "UPDATE_ITEM")
								? t("review.titled", {
										kind: t(
											`review.kinds.${recommendation.kind}`,
										),
										label: title,
									})
								: title}
						</h5>
					</div>

					{value?.kind === "ADD_ITEM" ? (
						<ItemMeta
							classification={value.item.classification}
							horizon={value.item.horizon}
							storesToBe={storesToBe}
						/>
					) : null}
					{value?.kind === "UPDATE_ITEM" ? (
						<div className="space-y-1">
							<p className="text-xs text-muted-foreground">
								{value.items.length > 1
									? t("review.update.split", {
											count: value.items.length,
										})
									: t("review.update.into")}
							</p>
							<ul className="space-y-1.5">
								{value.items.map((item, index) => (
									<li
										// Proposed items may repeat a label.
										key={`${item.label}-${index}`}
										className="space-y-0.5"
									>
										<p className="whitespace-pre-wrap text-sm text-foreground">
											{item.label}
										</p>
										<ItemMeta
											classification={item.classification}
											horizon={item.horizon}
											storesToBe={storesToBe}
										/>
									</li>
								))}
							</ul>
						</div>
					) : null}
					{/* Once decided, the current Brief may already be this text: show
					    the proposal alone rather than a diff against itself. */}
					{value?.kind === "REPLACE_BRIEF" ? (
						decided ? (
							<p className="whitespace-pre-wrap text-sm leading-6 text-foreground/85">
								{value.text}
							</p>
						) : (
							<BriefDiff from={brief ?? ""} to={value.text} />
						)
					) : null}

					{withheld ? (
						<p className="text-sm text-muted-foreground">
							{t("review.withheld.explanation")}
						</p>
					) : null}
					{recommendation.rationale ? (
						<p className="text-sm text-muted-foreground">
							{recommendation.rationale}
						</p>
					) : null}
					{recommendation.confidence !== null ? (
						<p className="text-xs text-muted-foreground">
							{t("review.confidence", {
								percent: Math.round(
									recommendation.confidence * 100,
								),
							})}
						</p>
					) : null}
					<OverviewEvidenceChips
						evidence={recommendation.evidence}
						projectId={projectId}
					/>
				</div>
			</div>

			<div className="mt-3 space-y-3">
				{settled && OutcomeIcon ? (
					<p
						className="flex items-start gap-2 text-sm text-foreground"
						data-outcome={settled.result.outcome}
					>
						<OutcomeIcon
							aria-hidden="true"
							className="mt-0.5 size-4 shrink-0"
						/>
						{overviewOutcomeText(t, { ...settled, recommendation })}
					</p>
				) : null}
				{open?.refusedReason ? (
					<p
						className="flex items-start gap-2 text-sm text-destructive"
						data-outcome="INVALID"
					>
						<CircleAlertIcon
							aria-hidden="true"
							className="mt-0.5 size-4 shrink-0"
						/>
						{t("review.outcomes.invalid", {
							reason: t(decisionInvalidKey(open.refusedReason)),
						})}
					</p>
				) : null}

				{controls()}
			</div>
		</article>
	);
}
