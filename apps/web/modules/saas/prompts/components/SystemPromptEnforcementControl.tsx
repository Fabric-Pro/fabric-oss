"use client";

import { orpcClient } from "@shared/lib/orpc-client";
import { useMutation } from "@tanstack/react-query";
import { Badge } from "@ui/components/badge";
import { Button } from "@ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@ui/components/dialog";
import { Input } from "@ui/components/input";
import { Label } from "@ui/components/label";
import { useId, useState } from "react";
import { toast } from "sonner";

export function SystemPromptEnforcementControl({
	actionLabel,
	binding,
	canManage,
	onChanged,
}: {
	actionLabel: string;
	binding: {
		bindingId: string;
		bindingUpdatedAt: Date | string;
		promptVersionId: string;
		systemEnforced: boolean;
	};
	canManage: boolean;
	onChanged: () => void;
}) {
	const [confirmation, setConfirmation] = useState<
		(typeof binding & { actionLabel: string; enabled: boolean }) | null
	>(null);
	const [expectedCount, setExpectedCount] = useState("");
	const countId = useId();
	const validCount = expectedCount === "" || /^\d+$/.test(expectedCount);
	const change = useMutation({
		retry: false,
		mutationFn: (confirmed: NonNullable<typeof confirmation>) =>
			orpcClient.prompts.systemEnforcement.set({
				bindingId: confirmed.bindingId,
				expectedPromptVersionId: confirmed.promptVersionId,
				expectedUpdatedAt: new Date(
					confirmed.bindingUpdatedAt.valueOf(),
				),
				enabled: confirmed.enabled,
				confirm: true,
				expectedClearedOrganizationBindings:
					expectedCount === "" ? undefined : Number(expectedCount),
			}),
		onSuccess: (result) => {
			toast.success(
				result.enabled
					? "System enforcement enabled"
					: "System enforcement disabled",
				{
					description: `${result.clearedOrganizationBindings} organization defaults cleared. Saved prompts remain available.`,
				},
			);
			setConfirmation(null);
			onChanged();
		},
		onError: (error) => {
			toast.error("Could not change System enforcement", {
				description:
					error instanceof Error ? error.message : String(error),
			});
			onChanged();
		},
	});

	return (
		<div className="flex flex-wrap items-center gap-2">
			{binding.systemEnforced && (
				<Badge variant="secondary">System enforced</Badge>
			)}
			{canManage && (
				<Button
					variant="outline"
					size="sm"
					onClick={() => {
						setExpectedCount("");
						setConfirmation({
							...binding,
							bindingUpdatedAt: new Date(
								binding.bindingUpdatedAt.valueOf(),
							).toISOString(),
							actionLabel,
							enabled: !binding.systemEnforced,
						});
					}}
				>
					{binding.systemEnforced
						? "Disable enforcement"
						: "Enforce System default"}
				</Button>
			)}
			<Dialog
				open={confirmation !== null}
				onOpenChange={(value) => {
					if (!value && !change.isPending) setConfirmation(null);
				}}
			>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>
							{confirmation?.enabled
								? "Enforce this System default?"
								: "Disable System enforcement?"}
						</DialogTitle>
						<DialogDescription>
							{confirmation?.enabled
								? `For ${confirmation.actionLabel}, clear active organization-wide defaults across organizations only when they use this System prompt or a fork descended from it. Matching defaults cannot be reactivated while enforcement is enabled. Unrelated prompts, personal defaults and project defaults stay unchanged.`
								: `Disable enforcement for ${confirmation?.actionLabel ?? actionLabel}. Previously cleared organization defaults stay cleared; saved prompts can be selected again.`}
						</DialogDescription>
					</DialogHeader>
					{confirmation?.enabled && (
						<div className="space-y-2">
							<Label htmlFor={countId}>
								Expected number of organization defaults to
								clear (optional)
							</Label>
							<Input
								id={countId}
								inputMode="numeric"
								disabled={change.isPending}
								value={expectedCount}
								onChange={(event) =>
									setExpectedCount(event.target.value)
								}
							/>
							<p className="text-muted-foreground text-xs">
								If the count differs, nothing changes. Saved
								prompts and versions are kept. Administrators of
								affected organizations can see the reason in the
								Audit Log.
							</p>
						</div>
					)}
					<DialogFooter>
						<Button
							variant="outline"
							disabled={change.isPending}
							onClick={() => setConfirmation(null)}
						>
							Cancel
						</Button>
						<Button
							disabled={
								change.isPending || !validCount || !confirmation
							}
							onClick={() => {
								if (confirmation) change.mutate(confirmation);
							}}
						>
							{change.isPending
								? "Saving…"
								: confirmation?.enabled
									? "Confirm enforcement"
									: "Disable enforcement"}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</div>
	);
}
