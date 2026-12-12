"use client";

/**
 * The item editor of the stateful Overview (Fizzy #2188): add one item to a
 * list section, or change one item's text. It replaces the whole-list
 * `ProjectSectionEditDialog` for Goals, Feature Snapshot, Tech Stack and
 * Project Types while the refresh is on; the Brief keeps that dialog.
 *
 * A text edit keeps the item's classification and horizon; adding asks for
 * them, Not classified and Unspecified by default. Project Types are a fixed
 * list, so their value is chosen rather than typed.
 */

import {
	OVERVIEW_CLASSIFICATIONS,
	OVERVIEW_GOAL_HORIZONS,
	OVERVIEW_ITEM_EDIT_BOUNDS,
	type OverviewClassification,
	type OverviewGoalHorizon,
	type OverviewItemSection,
} from "@repo/utils/project-overview";
import { Button } from "@ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@ui/components/dialog";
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
import { OverviewLabelField } from "./overview-review-shared";
import type {
	OverviewCommandResult,
	OverviewItemCommand,
} from "./useOverviewItemCommands";
import type { OverviewItemView } from "./useProjectOverview";

export type OverviewEditorTarget =
	| { mode: "add"; section: OverviewItemSection }
	| { mode: "edit"; item: OverviewItemView };

type Props = {
	target: OverviewEditorTarget | null;
	/**
	 * Closes the editor of `target`. A save that returns after the editor was
	 * closed and opened for another target must not close that one, so the
	 * owner closes only when `target` is still the one shown.
	 */
	onClose: (target: OverviewEditorTarget) => void;
	/**
	 * Sends the command. The editor closes once it applied, and also when the
	 * item turned out stale: resending the same revision could never succeed,
	 * and the reread Overview is what the person should edit next.
	 */
	onSubmit: (command: OverviewItemCommand) => Promise<OverviewCommandResult>;
	busy?: boolean;
};

function targetSection(target: OverviewEditorTarget): OverviewItemSection {
	return target.mode === "add" ? target.section : target.item.address.section;
}

/**
 * One key per target object: every new target starts the form afresh, even
 * one for the same item, and a re-render with the same target keeps it.
 */
const formKeys = new WeakMap<OverviewEditorTarget, number>();
let lastFormKey = 0;
function formKey(target: OverviewEditorTarget): number {
	let key = formKeys.get(target);
	if (key === undefined) {
		lastFormKey += 1;
		key = lastFormKey;
		formKeys.set(target, key);
	}
	return key;
}

export function OverviewItemEditor({ target, onClose, onSubmit, busy }: Props) {
	if (!target) {
		return null;
	}
	return (
		<Dialog
			open
			onOpenChange={(open) => (!open ? onClose(target) : undefined)}
		>
			<DialogContent className="max-w-lg">
				<ItemEditorForm
					key={formKey(target)}
					target={target}
					onClose={onClose}
					onSubmit={onSubmit}
					busy={busy}
				/>
			</DialogContent>
		</Dialog>
	);
}

/** The editor's fields, starting from the target they were opened for. */
function ItemEditorForm({
	target,
	onClose,
	onSubmit,
	busy,
}: Props & { target: OverviewEditorTarget }) {
	const t = useTranslations("projects.overviewRefresh");
	const ids = useId();
	const [label, setLabel] = useState(
		target.mode === "edit" ? target.item.label : "",
	);
	const [classification, setClassification] =
		useState<OverviewClassification>("NONE");
	const [horizon, setHorizon] = useState<OverviewGoalHorizon>("UNSPECIFIED");

	const section = targetSection(target);
	const sectionName = t(`sections.${section}`);
	const isGoal = section === "goals";
	const isType = section === "projectTypes";
	const canSave = label.trim().length > 0 && !busy;

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		if (!canSave) {
			return;
		}
		const result = await onSubmit(
			target.mode === "add"
				? {
						action: "add",
						section,
						label,
						classification,
						...(isGoal ? { horizon } : {}),
					}
				: { action: "editText", item: target.item, label },
		);
		if (result !== "refused") {
			onClose(target);
		}
	};

	return (
		<form onSubmit={submit} className="grid gap-4">
			<DialogHeader>
				<DialogTitle>
					{target.mode === "add"
						? t("editor.addTitle", { section: sectionName })
						: t("editor.editTitle", {
								section: sectionName,
							})}
				</DialogTitle>
				<DialogDescription>
					{target.mode === "add"
						? t("editor.addDescription")
						: t("editor.editDescription")}
				</DialogDescription>
			</DialogHeader>

			<div className="grid gap-2">
				<Label htmlFor={`${ids}-label`}>
					{isType ? t("editor.projectType") : t("editor.label")}
				</Label>
				<OverviewLabelField
					id={`${ids}-label`}
					section={section}
					value={label}
					onChange={setLabel}
					rows={4}
					maxLength={
						isGoal
							? OVERVIEW_ITEM_EDIT_BOUNDS.goalsColumnLength
							: OVERVIEW_ITEM_EDIT_BOUNDS.listLabelLength
					}
					className={isGoal ? "resize-none" : undefined}
				/>
			</div>

			{target.mode === "add" ? (
				<fieldset className="grid gap-2">
					<legend className="mb-1 text-sm font-medium">
						{t("editor.classification")}
					</legend>
					<RadioGroup
						value={classification}
						onValueChange={(value) =>
							setClassification(value as OverviewClassification)
						}
					>
						{OVERVIEW_CLASSIFICATIONS.map((value) => (
							<div
								key={value}
								className="flex items-center gap-2"
							>
								<RadioGroupItem
									id={`${ids}-classification-${value}`}
									value={value}
								/>
								<Label
									htmlFor={`${ids}-classification-${value}`}
									className="font-normal"
								>
									{t(`classifications.${value}`)}
								</Label>
							</div>
						))}
					</RadioGroup>
				</fieldset>
			) : null}

			{target.mode === "add" && isGoal ? (
				<div className="grid gap-2">
					<Label htmlFor={`${ids}-horizon`}>
						{t("editor.horizon")}
					</Label>
					<Select
						value={horizon}
						onValueChange={(value) =>
							setHorizon(value as OverviewGoalHorizon)
						}
					>
						<SelectTrigger id={`${ids}-horizon`}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{OVERVIEW_GOAL_HORIZONS.map((value) => (
								<SelectItem key={value} value={value}>
									{t(`horizons.${value}`)}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
			) : null}

			<DialogFooter>
				<Button
					type="button"
					variant="outline"
					onClick={() => onClose(target)}
				>
					{t("editor.cancel")}
				</Button>
				<Button type="submit" disabled={!canSave} loading={busy}>
					{t("editor.save")}
				</Button>
			</DialogFooter>
		</form>
	);
}
