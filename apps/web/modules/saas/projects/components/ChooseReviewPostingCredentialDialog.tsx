"use client";

import { CredentialPicker } from "@saas/credential-manager/components/CredentialPicker";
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
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";

/** Kinds that can post on GitHub and GitLab; matches the server's requirement. */
const REPOSITORY_CREDENTIAL_KINDS = ["PAT", "OAUTH", "GITHUB_APP_USER"];
/** Azure DevOps posts with a PAT (Basic auth) only. */
const AZURE_DEVOPS_CREDENTIAL_KINDS = ["PAT"];

export interface ChooseReviewPostingCredentialDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	integration: {
		id: string;
		repositoryOwner: string;
		repositoryName: string;
		provider: "GITHUB" | "GITLAB" | "AZURE_DEVOPS";
		reviewPostingCredentialId: string | null;
	};
	projectId: string;
	organizationId: string;
	onSaved: () => void;
}

/**
 * Chooses a separate credential-manager credential that only posts the
 * automatic pull-request review, so the credential the repository is read
 * with can stay read-only. The server checks the caller may use it; a
 * credential that later stops working makes posting fail rather than fall
 * back to the reading one.
 */
export function ChooseReviewPostingCredentialDialog({
	open,
	onOpenChange,
	integration,
	projectId,
	organizationId,
	onSaved,
}: ChooseReviewPostingCredentialDialogProps) {
	const t = useTranslations("projects.testCases.reviewPostingCredential");
	const [credentialId, setCredentialId] = useState(
		integration.reviewPostingCredentialId,
	);
	const [inlineError, setInlineError] = useState<string | null>(null);

	const mutation = useMutation({
		mutationFn: () =>
			orpcClient.projects.repositoryIntegrations.setReviewPostingCredential(
				{
					projectId,
					integrationId: integration.id,
					credentialId,
				},
			),
		onSuccess: () => {
			toast.success(credentialId ? t("saved") : t("cleared"));
			onSaved();
			onOpenChange(false);
		},
		onError: (error: unknown) => {
			setInlineError(
				error instanceof Error ? error.message : t("failed"),
			);
		},
	});

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="max-w-md">
				<DialogHeader>
					<DialogTitle>{t("title")}</DialogTitle>
					<DialogDescription>
						{t(
							integration.provider === "AZURE_DEVOPS"
								? "descriptionAzure"
								: "description",
							{
								repo: `${integration.repositoryOwner}/${integration.repositoryName}`,
							},
						)}
					</DialogDescription>
				</DialogHeader>
				<div className="space-y-2">
					<CredentialPicker
						organizationId={organizationId}
						provider={integration.provider}
						kinds={
							integration.provider === "AZURE_DEVOPS"
								? AZURE_DEVOPS_CREDENTIAL_KINDS
								: REPOSITORY_CREDENTIAL_KINDS
						}
						connectionLabel={t("readingCredential")}
						value={credentialId}
						onChange={(next) => {
							setCredentialId(next);
							setInlineError(null);
						}}
						disabled={mutation.isPending}
					/>
					{inlineError && (
						<p role="alert" className="text-destructive text-xs">
							{inlineError}
						</p>
					)}
				</div>
				<DialogFooter>
					<Button
						variant="outline"
						onClick={() => onOpenChange(false)}
						disabled={mutation.isPending}
					>
						{t("cancel")}
					</Button>
					<Button
						onClick={() => mutation.mutate()}
						disabled={
							credentialId ===
								integration.reviewPostingCredentialId ||
							mutation.isPending
						}
					>
						{mutation.isPending && (
							<Loader2Icon className="mr-2 size-4 animate-spin" />
						)}
						{t("save")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
