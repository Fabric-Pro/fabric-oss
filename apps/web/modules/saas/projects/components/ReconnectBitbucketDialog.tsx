"use client";

import { orpcClient } from "@shared/lib/orpc-client";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@ui/components/dialog";
import { Loader2Icon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

export interface ReconnectBitbucketDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	integration: {
		id: string;
		repositoryOwner: string;
		repositoryName: string;
		credentialId: string | null;
	};
	projectId: string;
	onSaved: () => void;
}

/**
 * Switches a Bitbucket repository to a Bitbucket connection the caller can
 * use. The server checks it can read the repository first.
 */
export function ReconnectBitbucketDialog({
	open,
	onOpenChange,
	integration,
	projectId,
	onSaved,
}: ReconnectBitbucketDialogProps) {
	const [inlineError, setInlineError] = useState<string | null>(null);
	const mutation = useMutation({
		mutationFn: () =>
			orpcClient.projects.repositoryIntegrations.reconnectBitbucket({
				projectId,
				integrationId: integration.id,
			}),
		onSuccess: () => {
			toast.success(
				"Reconnected. The repository uses your Bitbucket connection.",
			);
			onSaved();
			onOpenChange(false);
		},
		onError: (error: unknown) => {
			setInlineError(
				error instanceof Error
					? error.message
					: "Could not reconnect the repository.",
			);
		},
	});

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="max-w-md">
				<DialogHeader>
					<DialogTitle>Reconnect Bitbucket repository</DialogTitle>
					<DialogDescription>
						{integration.repositoryOwner}/
						{integration.repositoryName} will use the Bitbucket
						connection you can use in Connections: your own, or one
						shared with your organization. Its tag, description,
						branch and code search setting stay the same.
						{integration.credentialId &&
							" It stops using its chosen saved credential."}
					</DialogDescription>
				</DialogHeader>
				{inlineError && (
					<p role="alert" className="text-xs text-destructive">
						{inlineError}
					</p>
				)}
				<DialogFooter>
					<Button
						variant="outline"
						onClick={() => onOpenChange(false)}
						disabled={mutation.isPending}
					>
						Cancel
					</Button>
					<Button
						onClick={() => {
							setInlineError(null);
							mutation.mutate();
						}}
						disabled={mutation.isPending}
					>
						{mutation.isPending && (
							<Loader2Icon className="mr-2 size-4 animate-spin" />
						)}
						Use Bitbucket connection
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
