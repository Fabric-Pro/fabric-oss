"use client";

import type {
	ParlumeAudienceAssessment,
	ParlumeAudienceIncompleteReason,
	ParlumeAudienceRestriction,
} from "@repo/utils/parlume-audience";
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
import { Checkbox } from "@ui/components/checkbox";
import { Label } from "@ui/components/label";
import { useState } from "react";

const LEAVES_IF_UNCONFIRMED =
	"Parlume checks each person as they join and leaves the meeting if it cannot confirm someone.";

function restrictionLabel(reason: ParlumeAudienceRestriction["reason"]) {
	switch (reason) {
		case "no_access":
			return "No access to this project";
		case "external":
			return "Outside your organization";
		default: {
			const unreachable: never = reason;
			return unreachable;
		}
	}
}

function incompleteText(reason: ParlumeAudienceIncompleteReason): string {
	switch (reason) {
		case "channel":
			return "This is a Teams channel meeting. Every member of the channel reads its chat, and Parlume cannot check who they are, so it leaves the meeting when it joins.";
		case "not_found":
		case "lookup_failed":
			return `Parlume could not see who is invited to this meeting. ${LEAVES_IF_UNCONFIRMED}`;
		case "too_many":
			return `This meeting invites more people than Parlume checks in advance. ${LEAVES_IF_UNCONFIRMED}`;
		default: {
			const unreachable: never = reason;
			return unreachable;
		}
	}
}

function RestrictionContent({
	assessment,
	confirmLabel,
	onConfirm,
}: {
	assessment: ParlumeAudienceAssessment;
	confirmLabel: string;
	onConfirm: () => void;
}) {
	const [acknowledged, setAcknowledged] = useState(false);
	const { restricted, incompleteReason } = assessment;
	return (
		<AlertDialogContent>
			<AlertDialogHeader>
				<AlertDialogTitle>
					{restricted.length > 0
						? "Parlume may leave this meeting"
						: "Parlume could not check everyone in this meeting"}
				</AlertDialogTitle>
				<AlertDialogDescription>
					{restricted.length > 0
						? "These people invited to the meeting cannot see this project in Fabric. If any of them joins, Parlume leaves the meeting so it does not share this project's information with them."
						: "Parlume answers only when everyone who can follow the meeting can see this project in Fabric."}
				</AlertDialogDescription>
			</AlertDialogHeader>
			{restricted.length > 0 && (
				<ul
					aria-label="People Parlume cannot confirm"
					className="max-h-48 space-y-1.5 overflow-y-auto rounded-md border border-border p-3 text-sm"
				>
					{restricted.map((person, index) => (
						<li
							// Two people can share a display name.
							key={`${person.name}-${index}`}
							className="flex flex-wrap justify-between gap-x-3"
						>
							<span className="font-medium text-foreground">
								{person.name}
							</span>
							<span className="text-muted-foreground">
								{restrictionLabel(person.reason)}
							</span>
						</li>
					))}
				</ul>
			)}
			{incompleteReason && (
				<p className="text-sm text-foreground">
					{incompleteText(incompleteReason)}
				</p>
			)}
			<p className="text-sm text-muted-foreground">
				People with a pending invitation to this project count as having
				access. A project Editor or Admin who is in the meeting can
				allow someone for that meeting only, from the link in Parlume's
				message. Continuing changes no one's access.
			</p>
			<div className="flex items-center gap-2">
				<Checkbox
					id="parlume-audience-acknowledge"
					checked={acknowledged}
					onCheckedChange={(checked) =>
						setAcknowledged(checked === true)
					}
				/>
				<Label
					htmlFor="parlume-audience-acknowledge"
					className="text-sm font-normal"
				>
					I understand
				</Label>
			</div>
			<AlertDialogFooter>
				<AlertDialogCancel>Cancel</AlertDialogCancel>
				<AlertDialogAction
					disabled={!acknowledged}
					onClick={(event) => {
						// Closed by the caller, so closing is not read as Cancel.
						event.preventDefault();
						onConfirm();
					}}
				>
					{confirmLabel}
				</AlertDialogAction>
			</AlertDialogFooter>
		</AlertDialogContent>
	);
}

/**
 * Shown before Parlume is invited when its setup check found people it
 * would leave the meeting for, or could not check everyone. Continuing
 * needs an explicit "I understand"; it grants no one anything.
 */
export function ParlumeAudienceRestrictionDialog({
	assessment,
	confirmLabel,
	onConfirm,
	onCancel,
}: {
	/** Null while no dialog is shown. */
	assessment: ParlumeAudienceAssessment | null;
	confirmLabel: string;
	onConfirm: () => void;
	onCancel: () => void;
}) {
	return (
		<AlertDialog
			open={assessment !== null}
			onOpenChange={(open) => {
				if (!open) {
					onCancel();
				}
			}}
		>
			{assessment && (
				<RestrictionContent
					assessment={assessment}
					confirmLabel={confirmLabel}
					onConfirm={onConfirm}
				/>
			)}
		</AlertDialog>
	);
}
