"use client";

import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Alert, AlertDescription, AlertTitle } from "@ui/components/alert";
import { Button } from "@ui/components/button";
import { Checkbox } from "@ui/components/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@ui/components/dialog";
import { Label } from "@ui/components/label";
import { Textarea } from "@ui/components/textarea";
import { Loader2Icon, TriangleAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";

const MAX_IDEA_CHARS = 2000;

/**
 * Starts a prototype of one feature (Fizzy #2611). Shows the style the page
 * will use before anything is spent, asks for the disclosure when the
 * project's own style material goes to the model, and warns when the result
 * will not look like the product.
 */
export function GeneratePrototypeDialog({
	open,
	onOpenChange,
	projectId,
	storyId,
	onStarted,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	projectId: string;
	storyId: string;
	onStarted: (runId: string) => void;
}) {
	const t = useTranslations("projects.stories.prototype");
	const [idea, setIdea] = useState("");
	const [acknowledged, setAcknowledged] = useState(false);

	const styleQuery = useQuery({
		...orpc.prototypes.resolveStyle.queryOptions({ input: { projectId } }),
		enabled: open,
	});
	const style = styleQuery.data;

	const generate = useMutation(
		orpc.prototypes.generate.mutationOptions({
			onSuccess: ({ runId }) => {
				toast.success(t("started"));
				onStarted(runId);
				onOpenChange(false);
				setIdea("");
				setAcknowledged(false);
			},
			onError: (error) =>
				toast.error(t("startFailed", { error: error.message })),
		}),
	);

	const needsAcknowledgement = style?.disclosureRequired ?? false;
	const canSubmit =
		Boolean(style) &&
		(!needsAcknowledgement || acknowledged) &&
		!generate.isPending;

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{t("dialogTitle")}</DialogTitle>
					<DialogDescription>
						{t("dialogDescription")}
					</DialogDescription>
				</DialogHeader>

				<div className="space-y-4">
					<div className="space-y-2">
						<Label htmlFor="prototype-idea">{t("ideaLabel")}</Label>
						<Textarea
							id="prototype-idea"
							value={idea}
							onChange={(event) => setIdea(event.target.value)}
							placeholder={t("ideaPlaceholder")}
							rows={3}
							maxLength={MAX_IDEA_CHARS}
						/>
					</div>

					<div className="space-y-1" data-testid="prototype-style">
						<p className="text-sm font-medium">{t("styleLabel")}</p>
						{style ? (
							<>
								<p className="text-sm">
									{style.designDocumentNeeded
										? t("styleFromRepository")
										: t(`styleSource.${style.source}`)}
								</p>
								<p className="text-xs text-muted-foreground">
									{style.designDocumentNeeded
										? t("designDocumentFirst")
										: style.reason}
								</p>
							</>
						) : styleQuery.isError ? (
							<p
								role="alert"
								className="text-sm text-destructive"
							>
								{t("styleFailed")}
							</p>
						) : (
							<p className="text-sm text-muted-foreground">
								{t("styleLoading")}
							</p>
						)}
					</div>

					{style?.source === "default" &&
						!style.designDocumentNeeded && (
							<Alert variant="warning">
								<TriangleAlertIcon className="size-4" />
								<AlertTitle>
									{t("defaultWarningTitle")}
								</AlertTitle>
								<AlertDescription>
									{t("defaultWarning")}
								</AlertDescription>
							</Alert>
						)}

					{needsAcknowledgement && (
						<div className="flex items-start gap-2">
							<Checkbox
								id="prototype-disclosure"
								checked={acknowledged}
								onCheckedChange={(checked) =>
									setAcknowledged(checked === true)
								}
							/>
							<Label
								htmlFor="prototype-disclosure"
								className="text-sm font-normal leading-snug"
							>
								{t("disclosure")}
							</Label>
						</div>
					)}
				</div>

				<DialogFooter>
					<Button variant="ghost" onClick={() => onOpenChange(false)}>
						{t("cancel")}
					</Button>
					<Button
						variant="primary"
						disabled={!canSubmit}
						onClick={() =>
							generate.mutate({
								projectId,
								storyId,
								idea: idea.trim() || undefined,
								acknowledgeStyleDisclosure: acknowledged,
							})
						}
					>
						{generate.isPending && (
							<Loader2Icon className="mr-1 size-4 motion-safe:animate-spin" />
						)}
						{t("submit")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
