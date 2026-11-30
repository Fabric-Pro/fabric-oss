"use client";

/**
 * Inbox decisions on a proposal: approve one item, or move it to Rejected,
 * while its siblings stay in review, or decide every open item at once with
 * Approve all / Reject all. Each button commits at once; nothing is selected.
 */

import { Badge } from "@ui/components/badge";
import { Button } from "@ui/components/button";
import { Switch } from "@ui/components/switch";
import {
	ArchiveIcon,
	CheckIcon,
	ListChecksIcon,
	Loader2Icon,
	XIcon,
} from "lucide-react";
import { useId } from "react";
import type { BacklogProposalPanel } from "../../../../analytics/events/backlog-open-existing";
import type { SkippableField } from "./BacklogChangeDetailDialog";
import type { ChangeItem } from "./BacklogChangeProposal";
import {
	type RoutingAnnotation,
	type RoutingOverride,
	routingBlocker,
} from "./ProposalRoutingControl";
import {
	LOCKED_REASON_COPY,
	type LockedReason,
	type PendingItemAction,
} from "./proposal-item-state";
import { StoryNewTabLink } from "./StoryNewTabLink";

/**
 * A resolved row's status: what happened to it and, once it reached the
 * Roadmap, a new-tab link to the ticket it created, updated or matched.
 */
export function LockedRowStatus({
	reason,
	itemTitle,
	projectId,
	targetStoryId,
	panel,
}: {
	reason: LockedReason;
	itemTitle: string;
	projectId?: string;
	targetStoryId: string | null;
	panel?: BacklogProposalPanel;
}) {
	const rejected = reason === "rejected";
	return (
		<span className="inline-flex items-center gap-1">
			<Badge variant="outline" className="gap-1 text-xs">
				{rejected ? (
					<ArchiveIcon aria-hidden className="size-3" />
				) : (
					<CheckIcon aria-hidden className="size-3" />
				)}
				{LOCKED_REASON_COPY[reason].badge}
			</Badge>
			{!rejected && targetStoryId && projectId && (
				<StoryNewTabLink
					projectId={projectId}
					storyId={targetStoryId}
					panel={panel}
					label={`Open the ticket for ${itemTitle} in a new tab`}
				>
					Open ticket
				</StoryNewTabLink>
			)}
		</span>
	);
}

/** Why one item cannot be approved yet, or null when it can. */
export function itemApproveBlockedReason(
	routing: RoutingAnnotation | null | undefined,
	override: RoutingOverride | undefined,
): string | null {
	if (!routing) {
		return null;
	}
	const blocker = routingBlocker(routing, override);
	switch (blocker) {
		case null:
			return null;
		case "target-required":
			return "Choose a ticket to enrich before approving this item.";
		case "closed-target-unconfirmed":
			return "Confirm the closed target ticket before approving this item.";
		default: {
			const unhandled: never = blocker;
			return unhandled;
		}
	}
}

/**
 * What an item's Approve button says it applies. An update proposal reviewed
 * Fast reads "Apply all changes", or "Apply accepted changes" once the
 * reviewer rejected one of its proposed fields. A create routed to enrich an
 * existing ticket, and anything without a line-by-line review, reads
 * "Approve".
 */
export function itemApproveLabel(
	change: ChangeItem | undefined,
	lineReview: boolean,
	skippedFields: ReadonlySet<SkippableField> | undefined,
): string {
	if (!change || !lineReview || change.routing) {
		return "Approve";
	}
	return rejectsAProposedField(change, skippedFields)
		? "Apply accepted changes"
		: "Apply all changes";
}

function rejectsAProposedField(
	change: ChangeItem,
	skipped: ReadonlySet<SkippableField> | undefined,
): boolean {
	if (!skipped || skipped.size === 0) {
		return false;
	}
	return Array.from(skipped).some((field) => {
		switch (field) {
			case "title":
				return (
					change.title.from !== undefined &&
					change.title.from !== change.title.to
				);
			case "description":
			case "acceptanceCriteria":
			case "priority":
			case "size":
				return change[field] !== undefined;
			default: {
				const unhandled: never = field;
				return unhandled;
			}
		}
	});
}

/**
 * The inbox's decisions on every open item of a proposal at once: one switch
 * that sets each item's own PM-sync choice, Approve all, and Reject all.
 * Nothing is selected first.
 */
export function ProposalBulkActions({
	pmSync,
	approveCount,
	onApproveAll,
	approveAllNote,
	onRejectAll,
	onDeleteAll,
	disabled,
}: {
	/** Offered when the project has a PM tool and an item is open. */
	pmSync?: {
		toolName: string;
		syncingCount: number;
		openCount: number;
		onCheckedChange: (checked: boolean) => void;
	};
	/** The open items Approve all applies. */
	approveCount: number;
	onApproveAll: () => void;
	/** Which open items Approve all leaves in review, if any. */
	approveAllNote: string;
	/** Moves the whole proposal to Rejected (a pending proposal). */
	onRejectAll?: () => void;
	/** Rejects every proposed change for good (a failed proposal). */
	onDeleteAll?: () => void;
	/** A decision on this proposal is pending, or a draft is running. */
	disabled: boolean;
}) {
	const syncId = useId();
	return (
		<>
			{pmSync && (
				<div className="flex items-center gap-2 pt-1">
					<Switch
						id={syncId}
						checked={pmSync.syncingCount === pmSync.openCount}
						onCheckedChange={pmSync.onCheckedChange}
						disabled={disabled}
					/>
					<label
						htmlFor={syncId}
						className="cursor-pointer text-muted-foreground text-xs"
					>
						Sync approved items to {pmSync.toolName}
						{pmSync.syncingCount > 0 &&
							pmSync.syncingCount < pmSync.openCount &&
							` (${pmSync.syncingCount} of ${pmSync.openCount} items)`}
					</label>
				</div>
			)}
			<div className="flex flex-wrap items-center gap-2 pt-1">
				<Button
					size="sm"
					onClick={onApproveAll}
					disabled={disabled || approveCount === 0}
					aria-label={`Approve all ${approveCount} open items in this proposal`}
				>
					<CheckIcon className="mr-1.5 size-3.5" aria-hidden="true" />
					Approve all ({approveCount})
				</Button>
				{onRejectAll && (
					<Button
						size="sm"
						variant="ghost"
						onClick={onRejectAll}
						disabled={disabled}
						aria-label="Move every open item in this proposal to Rejected proposals"
					>
						<ArchiveIcon
							className="mr-1.5 size-3.5"
							aria-hidden="true"
						/>
						Reject all
					</Button>
				)}
				{onDeleteAll && (
					<Button
						size="sm"
						variant="outline"
						onClick={onDeleteAll}
						disabled={disabled}
						aria-label="Reject all proposed changes"
					>
						<XIcon className="mr-1.5 size-3.5" aria-hidden="true" />
						Reject All
					</Button>
				)}
				{/* Mounted with the actions so screen readers announce it. */}
				<output className="basis-full text-muted-foreground text-xs">
					{approveAllNote}
				</output>
			</div>
		</>
	);
}

/** The item's own PM-sync choice, offered when the project has a PM tool. */
export type ItemPmSync = {
	toolName: string;
	checked: boolean;
	onCheckedChange: (checked: boolean) => void;
};

type Props = {
	itemTitle: string;
	onApprove: () => void;
	onMoveToRejected: () => void;
	/** This item has a decision pending, or the whole proposal has. */
	disabled: boolean;
	approveBlockedReason: string | null;
	/** This item's decision not answered yet, if any. */
	pendingAction: PendingItemAction | null;
	/** The Approve button's text, from `itemApproveLabel`. */
	approveLabel: string;
	/**
	 * Update items only: opens the target ticket with the changes pending a
	 * line-by-line review (Thorough).
	 */
	onReviewLineByLine?: () => void;
	pmSync?: ItemPmSync;
};

export function ProposalItemActions({
	itemTitle,
	onApprove,
	onMoveToRejected,
	disabled,
	approveBlockedReason,
	pendingAction,
	approveLabel,
	onReviewLineByLine,
	pmSync,
}: Props) {
	const reasonId = useId();
	const syncId = useId();
	const pending = pendingAction?.action ?? null;
	return (
		<div className="mt-2 flex flex-wrap items-center gap-2">
			<Button
				type="button"
				size="sm"
				variant="outline"
				className="h-7 px-2 text-xs"
				onClick={onApprove}
				data-item-approve=""
				disabled={disabled || approveBlockedReason !== null}
				aria-label={
					approveLabel === "Approve"
						? `Approve ${itemTitle}`
						: `${approveLabel} to ${itemTitle}`
				}
				aria-describedby={approveBlockedReason ? reasonId : undefined}
			>
				{pending === "approve" ? (
					<Loader2Icon
						className="size-3.5 motion-safe:animate-spin"
						aria-hidden="true"
					/>
				) : (
					<CheckIcon className="size-3.5" aria-hidden="true" />
				)}
				{approveLabel}
			</Button>
			{onReviewLineByLine && (
				<Button
					type="button"
					size="sm"
					variant="outline"
					className="h-7 px-2 text-xs"
					onClick={onReviewLineByLine}
					disabled={disabled || approveBlockedReason !== null}
					aria-label={`Review ${itemTitle} line by line`}
					aria-describedby={
						approveBlockedReason ? reasonId : undefined
					}
				>
					<ListChecksIcon className="size-3.5" aria-hidden="true" />
					Review line by line
				</Button>
			)}
			<Button
				type="button"
				size="sm"
				variant="ghost"
				className="h-7 px-2 text-xs"
				onClick={onMoveToRejected}
				disabled={disabled}
				aria-label={`Move ${itemTitle} to Rejected`}
			>
				{pending === "reject" ? (
					<Loader2Icon
						className="size-3.5 motion-safe:animate-spin"
						aria-hidden="true"
					/>
				) : (
					<ArchiveIcon className="size-3.5" aria-hidden="true" />
				)}
				Move to Rejected
			</Button>
			{pmSync && (
				<span className="inline-flex items-center gap-1.5">
					<Switch
						id={syncId}
						checked={pmSync.checked}
						onCheckedChange={pmSync.onCheckedChange}
						disabled={disabled}
						aria-label={`Sync ${itemTitle} to ${pmSync.toolName} when approved`}
					/>
					<label
						htmlFor={syncId}
						className="cursor-pointer text-muted-foreground text-xs"
					>
						Sync to {pmSync.toolName}
					</label>
				</span>
			)}
			{/* Mounted with the row so screen readers announce the change. */}
			<output className="text-muted-foreground text-xs">
				{pendingAction?.state === "queued"
					? "Queued: runs when this proposal's current apply finishes."
					: ""}
			</output>
			{approveBlockedReason && (
				<p id={reasonId} className="text-muted-foreground text-xs">
					{approveBlockedReason}
				</p>
			)}
		</div>
	);
}
