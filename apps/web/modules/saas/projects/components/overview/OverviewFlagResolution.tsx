"use client";

/**
 * How a reviewer resolves a Stale or Conflicting flag (Fizzy #2188). The
 * accepted value stays in place until someone decides:
 *
 *  - Keep sends `keep` and is always offered: nothing changes, and the same
 *    flag is not raised again until the item or its sources change.
 *  - Apply the suggestion sends `accept`, offered only when the flag carries a
 *    suggested value.
 *  - Edit sends `accept` with the reviewer's value. What is edited follows
 *    what the flag says is in question (`conflictSubject`), because that is
 *    the only field the server applies: text, the classification or the
 *    horizon.
 *  - A value conflicting sources support is offered as a choice, sent as an
 *    edit of the same field.
 *  - Remove sends `remove` and is always offered.
 *
 * An As Is value no remaining source supports would be stored as To Be: a
 * classification resolved to As Is, or new text for an item that is As Is
 * now (the server re-checks As Is when it applies text). The card says so
 * and offers "Confirm as current", which sends the same accept with
 * `confirmAsCurrent`.
 *
 * An edit is a draft in this component only; a refused accept clears it.
 */

import type { OverviewRecommendationView } from "@repo/api/modules/projects/lib/overview/view-schema";
import {
	OVERVIEW_GOAL_HORIZONS,
	type OverviewClassification,
	type OverviewGoalHorizon,
	overviewLabelKey,
} from "@repo/utils/project-overview";
import { Button } from "@ui/components/button";
import { Label } from "@ui/components/label";
import { RadioGroup, RadioGroupItem } from "@ui/components/radio-group";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@ui/components/select";
import { useTranslations } from "next-intl";
import { type FormEvent, useId, useState } from "react";
import {
	OverviewAlternatives,
	type OverviewCardDecideStatus,
	type OverviewDecisionInput,
	OverviewLabelField,
} from "./overview-review-shared";

type EditedValue = NonNullable<OverviewDecisionInput["editedValue"]>;
type OverviewFlagDetail = NonNullable<OverviewRecommendationView["flagDetail"]>;

/** The classifications a reviewer may resolve a classification flag to. */
const FLAG_CLASSIFICATIONS = [
	"AS_IS",
	"TO_BE",
] as const satisfies readonly OverviewClassification[];

type Props = {
	recommendation: OverviewRecommendationView;
	flagDetail: OverviewFlagDetail;
	/**
	 * No source that may support As Is is still there: an As Is value would
	 * be stored as To Be unless the reviewer confirms it as current.
	 */
	noAsIsSource: boolean;
	/** The flagged item's classification; undefined when it is not found. */
	targetClassification?: OverviewClassification;
	busy: boolean;
	onDecide: (
		input: OverviewDecisionInput,
	) => Promise<OverviewCardDecideStatus>;
};

/** The edit that resolves a flag to `value`, in the field it puts in question. */
function editedValueFor(
	detail: OverviewFlagDetail,
	value: string,
): EditedValue {
	switch (detail.conflictSubject) {
		case "TEXT":
			return { field: "text", value };
		case "CLASSIFICATION":
			return {
				field: "classification",
				value: value as OverviewClassification,
			};
		case "HORIZON":
			return { field: "horizon", value: value as OverviewGoalHorizon };
	}
}

export function OverviewFlagResolution({
	recommendation,
	flagDetail,
	noAsIsSource,
	targetClassification,
	busy,
	onDecide,
}: Props) {
	const t = useTranslations("projects.overviewRefresh");
	const ids = useId();
	const [draft, setDraft] = useState<string | null>(null);
	const subject = flagDetail.conflictSubject;
	const suggested = flagDetail.suggestedValue;
	/** Whether resolving to `value` would store To Be where As Is was meant. */
	const asIsNeedsConfirmation = (value: string | null | undefined) => {
		if (!noAsIsSource) {
			return false;
		}
		if (subject === "CLASSIFICATION") {
			return value === "AS_IS";
		}
		// New text keeps the item's classification only while a source
		// still supports As Is; without a value there is nothing to apply,
		// and the same text (a case or spacing fix) changes nothing.
		return (
			subject === "TEXT" &&
			value != null &&
			targetClassification === "AS_IS" &&
			overviewLabelKey(value) !==
				overviewLabelKey(recommendation.targetLabel ?? "")
		);
	};
	const needsConfirmation = asIsNeedsConfirmation(suggested);

	/** A value as the reader reads it: a label, or a named classification or horizon. */
	const valueText = (value: string) => {
		if (subject === "CLASSIFICATION") {
			return t(`classifications.${value as OverviewClassification}`);
		}
		if (subject === "HORIZON") {
			return t(`horizons.${value as OverviewGoalHorizon}`);
		}
		return value;
	};

	const send = async (input: OverviewDecisionInput) => {
		const status = await onDecide(input);
		// Settled: the card shows the outcome. Refused: back to the server's
		// value. Only an HTTP failure keeps the draft, to try again.
		if (status !== "failed") {
			setDraft(null);
		}
	};

	const startEdit = () => {
		if (subject === "TEXT") {
			setDraft(suggested ?? recommendation.targetLabel ?? "");
		} else if (subject === "CLASSIFICATION") {
			// With no suggestion nothing is preselected: a disputed As Is item
			// may be planned (To Be) or never true, and the reviewer decides.
			setDraft(suggested ?? "");
		} else {
			setDraft(suggested ?? "UNSPECIFIED");
		}
	};

	const noClassificationChosen = subject === "CLASSIFICATION" && draft === "";

	const submitEdit = (event: FormEvent) => {
		event.preventDefault();
		if (draft === null || noClassificationChosen) {
			return;
		}
		void send({
			decision: "accept",
			editedValue: editedValueFor(flagDetail, draft),
		});
	};

	return (
		<div className="space-y-3">
			<p className="text-xs text-muted-foreground">
				{t(`review.flag.subjects.${subject}`)}
			</p>
			{suggested !== undefined ? (
				<p className="text-sm">
					<span className="text-muted-foreground">
						{t("review.flag.suggested")}{" "}
					</span>
					<span className="whitespace-pre-wrap text-foreground">
						{valueText(suggested)}
					</span>
				</p>
			) : null}
			{needsConfirmation ? (
				<p className="text-xs text-muted-foreground">
					{t("review.asIsUnsupported")}
				</p>
			) : null}
			{flagDetail.alternatives && draft === null ? (
				<OverviewAlternatives
					alternatives={flagDetail.alternatives}
					format={valueText}
					busy={busy}
					onUse={(value) =>
						void send({
							decision: "accept",
							editedValue: editedValueFor(flagDetail, value),
						})
					}
				/>
			) : null}

			{draft !== null ? (
				<form className="space-y-3" onSubmit={submitEdit}>
					{subject === "TEXT" ? (
						<div className="space-y-1.5">
							<Label htmlFor={`${ids}-text`}>
								{t("review.flag.newText")}
							</Label>
							<OverviewLabelField
								id={`${ids}-text`}
								section={recommendation.section}
								value={draft}
								onChange={setDraft}
							/>
							{/* With a suggestion the note already shows above. */}
							{asIsNeedsConfirmation(draft) &&
							!needsConfirmation ? (
								<p className="text-xs text-muted-foreground">
									{t("review.asIsUnsupported")}
								</p>
							) : null}
						</div>
					) : null}
					{subject === "CLASSIFICATION" ? (
						<fieldset className="space-y-1.5">
							<legend className="text-sm font-medium">
								{t("editor.classification")}
							</legend>
							<RadioGroup
								value={draft}
								onValueChange={setDraft}
								className="flex flex-wrap gap-4"
							>
								{FLAG_CLASSIFICATIONS.map((classification) => (
									<div
										key={classification}
										className="flex items-center gap-2"
									>
										<RadioGroupItem
											id={`${ids}-${classification}`}
											value={classification}
										/>
										<Label
											htmlFor={`${ids}-${classification}`}
										>
											{t(
												`classifications.${classification}`,
											)}
										</Label>
									</div>
								))}
							</RadioGroup>
							{asIsNeedsConfirmation(draft) ? (
								<p className="text-xs text-muted-foreground">
									{t("review.asIsUnsupported")}
								</p>
							) : null}
						</fieldset>
					) : null}
					{subject === "HORIZON" ? (
						<div className="space-y-1.5">
							<Label htmlFor={`${ids}-horizon`}>
								{t("editor.horizon")}
							</Label>
							<Select value={draft} onValueChange={setDraft}>
								<SelectTrigger id={`${ids}-horizon`}>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{OVERVIEW_GOAL_HORIZONS.map((horizon) => (
										<SelectItem
											key={horizon}
											value={horizon}
										>
											{t(`horizons.${horizon}`)}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
					) : null}
					<div className="flex flex-wrap gap-2">
						<Button
							type="submit"
							size="sm"
							disabled={busy || noClassificationChosen}
						>
							{t("review.flag.applyEdit")}
						</Button>
						{asIsNeedsConfirmation(draft) ? (
							<Button
								type="button"
								size="sm"
								variant="outline"
								disabled={busy}
								onClick={() =>
									void send({
										decision: "accept",
										editedValue: editedValueFor(
											flagDetail,
											draft,
										),
										confirmAsCurrent: true,
									})
								}
							>
								{t("review.confirmAsCurrent")}
							</Button>
						) : null}
						<Button
							type="button"
							size="sm"
							variant="ghost"
							onClick={() => setDraft(null)}
						>
							{t("review.cancel")}
						</Button>
					</div>
				</form>
			) : (
				<div className="flex flex-wrap gap-2">
					<Button
						type="button"
						size="sm"
						variant="outline"
						disabled={busy}
						onClick={() => void send({ decision: "keep" })}
					>
						{t("review.flag.keep")}
					</Button>
					{suggested !== undefined ? (
						<Button
							type="button"
							size="sm"
							disabled={busy}
							onClick={() => void send({ decision: "accept" })}
						>
							{t("review.flag.applySuggestion")}
						</Button>
					) : null}
					{needsConfirmation ? (
						<Button
							type="button"
							size="sm"
							variant="outline"
							disabled={busy}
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
					<Button
						type="button"
						size="sm"
						variant="outline"
						disabled={busy}
						onClick={startEdit}
					>
						{t("review.edit")}
					</Button>
					<Button
						type="button"
						size="sm"
						variant="ghost"
						className="text-destructive"
						disabled={busy}
						onClick={() => void send({ decision: "remove" })}
					>
						{t("review.flag.remove")}
					</Button>
				</div>
			)}
		</div>
	);
}
