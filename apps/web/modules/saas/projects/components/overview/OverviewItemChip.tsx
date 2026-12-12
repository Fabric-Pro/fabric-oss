"use client";

/**
 * One Overview entry with its state (Fizzy #2188): a chip for the Feature
 * Snapshot, Tech Stack and Project Types, a row for a goal. The state badge
 * always pairs its text with an icon of its own, so it reads without colour.
 *
 * People who may edit get a menu beside the entry (never nested inside it):
 * Mark As Is, Mark To Be, Edit, the horizon for a goal, and Remove. The menu
 * returns focus to its trigger when it closes. While a command runs the
 * trigger stays focusable (`aria-disabled`, never `disabled`, which would
 * drop that focus to the page) and does not open.
 */

import {
	OVERVIEW_GOAL_HORIZONS,
	type OverviewClassification,
	type OverviewDisplayState,
	type OverviewGoalHorizon,
} from "@repo/utils/project-overview";
import { Badge } from "@ui/components/badge";
import { Button } from "@ui/components/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@ui/components/dropdown-menu";
import { cn } from "@ui/lib";
import { MoreHorizontalIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { DISPLAY_STATE_VIEW } from "./overview-copy";
import { FOCUS_RING } from "./overview-styles";
import type { OverviewItemCommand } from "./useOverviewItemCommands";
import type {
	OverviewItemView,
	OverviewRecommendedAddition,
} from "./useProjectOverview";

/** The state of an entry, as text with its own icon. */
export function OverviewStateBadge({ state }: { state: OverviewDisplayState }) {
	const t = useTranslations("projects.overviewRefresh");
	const view = DISPLAY_STATE_VIEW[state];
	const Icon = view.icon;
	return (
		<Badge
			variant={view.variant}
			data-display-state={state}
			className="font-sans"
		>
			<Icon aria-hidden="true" data-testid={`state-icon-${state}`} />
			{t(`states.${state}`)}
		</Badge>
	);
}

/** "Proposed as As Is": what a recommended entry would be stored as. */
export function ProposedAsLabel({
	classification,
	className,
}: {
	classification: OverviewClassification;
	className?: string;
}) {
	const t = useTranslations("projects.overviewRefresh");
	return (
		<span className={className}>
			{t("proposedAs", {
				classification: t(`classifications.${classification}`),
			})}
		</span>
	);
}

/** What an entry's owner passes down for the hand-edit menu. */
export type OverviewItemActions = {
	canDecide: boolean;
	onCommand: (command: OverviewItemCommand) => void;
	onEdit: (item: OverviewItemView) => void;
	busy?: boolean;
};

type ItemActionsProps = Pick<OverviewItemActions, "onCommand" | "onEdit"> & {
	item: OverviewItemView;
	disabled?: boolean;
};

/** The menu of hand edits for one entry. */
function OverviewItemMenu({
	item,
	onCommand,
	onEdit,
	disabled,
}: ItemActionsProps) {
	const t = useTranslations("projects.overviewRefresh");
	const isGoal = item.address.section === "goals";
	const [menuOpen, setMenuOpen] = useState(false);
	return (
		<DropdownMenu
			open={menuOpen}
			onOpenChange={(next) => {
				if (next && disabled) {
					return;
				}
				setMenuOpen(next);
			}}
		>
			<DropdownMenuTrigger asChild>
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					className={cn(
						"size-6 text-muted-foreground",
						disabled && "cursor-not-allowed opacity-50",
					)}
					aria-label={t("item.actions", { label: item.label })}
					aria-disabled={disabled ? true : undefined}
				>
					<MoreHorizontalIcon
						aria-hidden="true"
						className="size-3.5"
					/>
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">
				{item.classification !== "AS_IS" ? (
					<DropdownMenuItem
						onSelect={() =>
							onCommand({
								action: "classify",
								item,
								classification: "AS_IS",
							})
						}
					>
						{t("item.markAsIs")}
					</DropdownMenuItem>
				) : null}
				{item.classification !== "TO_BE" ? (
					<DropdownMenuItem
						onSelect={() =>
							onCommand({
								action: "classify",
								item,
								classification: "TO_BE",
							})
						}
					>
						{t("item.markToBe")}
					</DropdownMenuItem>
				) : null}
				<DropdownMenuItem onSelect={() => onEdit(item)}>
					{t("item.edit")}
				</DropdownMenuItem>
				{isGoal ? (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuLabel>
							{t("item.horizon")}
						</DropdownMenuLabel>
						<DropdownMenuRadioGroup
							value={item.horizon ?? "UNSPECIFIED"}
							onValueChange={(value) =>
								onCommand({
									action: "setHorizon",
									item,
									horizon: value as OverviewGoalHorizon,
								})
							}
						>
							{OVERVIEW_GOAL_HORIZONS.map((horizon) => (
								<DropdownMenuRadioItem
									key={horizon}
									value={horizon}
								>
									{t(`horizons.${horizon}`)}
								</DropdownMenuRadioItem>
							))}
						</DropdownMenuRadioGroup>
					</>
				) : null}
				<DropdownMenuSeparator />
				<DropdownMenuItem
					className="text-destructive focus:text-destructive"
					onSelect={() => onCommand({ action: "remove", item })}
				>
					{t("item.remove")}
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

type ChipProps = OverviewItemActions & { item: OverviewItemView };

/** A list entry: its text, its state, and the menu for editors. */
export function OverviewItemChip({
	item,
	canDecide,
	onCommand,
	onEdit,
	busy,
}: ChipProps) {
	return (
		<li className="app-soft-badge inline-flex max-w-full items-center gap-1.5 rounded-full py-0.5 pr-1 pl-2.5 text-xs text-foreground/80">
			<span className="min-w-0 truncate">{item.label}</span>
			<OverviewStateBadge state={item.displayState} />
			{canDecide ? (
				<OverviewItemMenu
					item={item}
					onCommand={onCommand}
					onEdit={onEdit}
					disabled={busy}
				/>
			) : null}
		</li>
	);
}

/** An undecided addition, in its section, with what it would be stored as. */
export function OverviewRecommendedChip({
	addition,
}: {
	addition: OverviewRecommendedAddition;
}) {
	return (
		<li className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-dashed border-border py-0.5 pr-2 pl-2.5 text-xs text-foreground/80">
			<span className="min-w-0 truncate">{addition.label}</span>
			<OverviewStateBadge state="RECOMMENDED" />
			<ProposedAsLabel
				classification={addition.proposedClassification}
				className="text-muted-foreground"
			/>
		</li>
	);
}

/** Past this length, or with a line break, a goal folds behind an expander. */
const GOAL_CLAMP_LENGTH = 180;

/** A goal: its text clamped with an expander, its horizon and its state. */
export function OverviewGoalRow({
	item,
	canDecide,
	onCommand,
	onEdit,
	busy,
}: ChipProps) {
	const t = useTranslations("projects.overviewRefresh");
	const [expanded, setExpanded] = useState(false);
	const clampable =
		item.label.length > GOAL_CLAMP_LENGTH || item.label.includes("\n");
	return (
		<li className="flex items-start gap-3 py-2">
			<div className="min-w-0 flex-1">
				<p
					className={cn(
						"whitespace-pre-wrap text-sm leading-6 text-foreground/85",
						clampable && !expanded && "line-clamp-2",
					)}
					data-clamped={clampable && !expanded ? "true" : "false"}
				>
					{item.label}
				</p>
				<div className="mt-1 flex flex-wrap items-center gap-2">
					<OverviewStateBadge state={item.displayState} />
					<span className="text-xs text-muted-foreground">
						{t(`horizons.${item.horizon ?? "UNSPECIFIED"}`)}
					</span>
					{clampable ? (
						<button
							type="button"
							onClick={() => setExpanded((open) => !open)}
							aria-expanded={expanded}
							className={`rounded-sm text-xs text-muted-foreground transition-colors duration-150 hover:text-foreground ${FOCUS_RING}`}
						>
							{expanded ? t("goal.collapse") : t("goal.expand")}
						</button>
					) : null}
				</div>
			</div>
			{canDecide ? (
				<OverviewItemMenu
					item={item}
					onCommand={onCommand}
					onEdit={onEdit}
					disabled={busy}
				/>
			) : null}
		</li>
	);
}

/** An undecided goal addition, as a row. */
export function OverviewRecommendedGoalRow({
	addition,
}: {
	addition: OverviewRecommendedAddition;
}) {
	const t = useTranslations("projects.overviewRefresh");
	return (
		<li className="flex items-start gap-3 py-2">
			<div className="min-w-0 flex-1">
				<p className="line-clamp-2 whitespace-pre-wrap text-sm leading-6 text-foreground/85">
					{addition.label}
				</p>
				<div className="mt-1 flex flex-wrap items-center gap-2">
					<OverviewStateBadge state="RECOMMENDED" />
					<ProposedAsLabel
						classification={addition.proposedClassification}
						className="text-xs text-muted-foreground"
					/>
					<span className="text-xs text-muted-foreground">
						{t(
							`horizons.${addition.proposedHorizon ?? "UNSPECIFIED"}`,
						)}
					</span>
				</div>
			</div>
		</li>
	);
}
