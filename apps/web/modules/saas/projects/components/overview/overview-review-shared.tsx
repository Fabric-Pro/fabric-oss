"use client";

/**
 * Pieces the review card, the flag resolution and the item editor of the
 * stateful Overview (Fizzy #2188) share: the decision a card sends, what one
 * decide call came to for it, the label field and the list of alternatives.
 */

import type { OverviewDecisionInput as OverviewDecisionWireInput } from "@repo/api/modules/projects/lib/overview/view-schema";
import type {
	OverviewEvidenceKind,
	OverviewSection,
} from "@repo/utils/project-overview";
import { Button } from "@ui/components/button";
import { Input } from "@ui/components/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@ui/components/select";
import { Textarea } from "@ui/components/textarea";
import { useTranslations } from "next-intl";
import { PROJECT_TYPES } from "../../lib/project-constants";

/** What one decide call came to for this card. */
export type OverviewCardDecideStatus = "settled" | "refused" | "failed";

/** One decision for this card, without its id. */
export type OverviewDecisionInput = Omit<
	OverviewDecisionWireInput,
	"recommendationId"
>;

/**
 * The field a person types a label into: the fixed list for Project Types, a
 * text area for a goal or the Brief, a line for anything else. `rows` applies
 * to the text area; `maxLength` and `className` to the text area or the line.
 */
export function OverviewLabelField({
	id,
	section,
	value,
	onChange,
	rows,
	maxLength,
	className,
}: {
	id: string;
	section: OverviewSection;
	value: string;
	onChange: (value: string) => void;
	rows?: number;
	maxLength?: number;
	className?: string;
}) {
	const t = useTranslations("projects.overviewRefresh");
	if (section === "projectTypes") {
		return (
			<Select value={value} onValueChange={onChange}>
				<SelectTrigger id={id}>
					<SelectValue placeholder={t("editor.chooseType")} />
				</SelectTrigger>
				<SelectContent>
					{PROJECT_TYPES.map((type) => (
						<SelectItem key={type.value} value={type.value}>
							{type.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		);
	}
	if (section === "goals" || section === "brief") {
		return (
			<Textarea
				id={id}
				value={value}
				rows={rows}
				maxLength={maxLength}
				className={className}
				onChange={(event) => onChange(event.target.value)}
			/>
		);
	}
	return (
		<Input
			id={id}
			value={value}
			maxLength={maxLength}
			className={className}
			onChange={(event) => onChange(event.target.value)}
		/>
	);
}

/**
 * Other values the sources support, each with the kinds of source behind it
 * and a control that decides with it. `format` words a value for the reader
 * (a named classification or horizon); `onUse` receives the raw value.
 */
export function OverviewAlternatives({
	alternatives,
	format = (value) => value,
	onUse,
	busy,
}: {
	alternatives: ReadonlyArray<{
		value: string;
		sourceCategories: readonly OverviewEvidenceKind[];
	}>;
	format?: (value: string) => string;
	onUse: (value: string) => void;
	busy: boolean;
}) {
	const t = useTranslations("projects.overviewRefresh");
	return (
		<div className="space-y-1.5">
			<p className="text-xs text-muted-foreground">
				{t("review.alternatives.title")}
			</p>
			<ul className="space-y-1.5">
				{alternatives.map((alternative) => (
					<li
						key={alternative.value}
						className="flex flex-wrap items-center gap-2 text-sm"
					>
						<span className="whitespace-pre-wrap">
							{format(alternative.value)}
						</span>
						<span className="text-xs text-muted-foreground">
							{alternative.sourceCategories
								.map((kind) =>
									t(`review.evidence.kinds.${kind}`),
								)
								.join(", ")}
						</span>
						<Button
							type="button"
							size="xs"
							variant="outline"
							disabled={busy}
							aria-label={t("review.alternatives.useNamed", {
								value: format(alternative.value),
							})}
							onClick={() => onUse(alternative.value)}
						>
							{t("review.alternatives.use")}
						</Button>
					</li>
				))}
			</ul>
		</div>
	);
}
