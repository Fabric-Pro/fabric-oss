"use client";

import { orpc } from "@shared/lib/orpc-query-utils";
import { useQuery } from "@tanstack/react-query";
import { Label } from "@ui/components/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@ui/components/select";
import { Switch } from "@ui/components/switch";
import { useTranslations } from "next-intl";

export type PrReviewThreadStatus = "ACTIVE" | "CLOSED";

/** The draft fields these controls own. */
export interface PrReviewAutomationDraft {
	prReviewQaLensEnabled: boolean;
	prReviewArchitectureLensEnabled: boolean;
	prReviewAutoReviewEnabled: boolean;
	prReviewAzureThreadStatus: PrReviewThreadStatus;
}

const THREAD_STATUSES: readonly PrReviewThreadStatus[] = ["CLOSED", "ACTIVE"];

function isPrReviewThreadStatus(value: string): value is PrReviewThreadStatus {
	return value === "ACTIVE" || value === "CLOSED";
}

/**
 * Settings ▸ Testing ▸ Review lenses — which lenses run, whether every pull
 * request is reviewed automatically, and, for a project with an Azure DevOps
 * repository, whether the review thread is posted Active or Closed.
 *
 * The thread status is offered only when it can matter: GitHub and GitLab
 * comments have no status, so the control would do nothing there.
 */
export function PrReviewAutomationFields({
	projectId,
	canEdit,
	draft,
	onChange,
}: {
	projectId: string;
	canEdit: boolean;
	draft: PrReviewAutomationDraft;
	onChange: <K extends keyof PrReviewAutomationDraft>(
		key: K,
		value: PrReviewAutomationDraft[K],
	) => void;
}) {
	const t = useTranslations("projects.testCases.prReviewSettings");
	const repositoriesQuery = useQuery(
		orpc.projects.repositoryIntegrations.list.queryOptions({
			input: { projectId },
		}),
	);
	const hasAzureRepository = (
		repositoriesQuery.data?.integrations ?? []
	).some((integration) => integration.provider === "AZURE_DEVOPS");

	return (
		<>
			<div className="flex items-center justify-between gap-3">
				<div className="min-w-0">
					<Label htmlFor="pr-lens-qa">{t("qaLens.label")}</Label>
					<p className="text-muted-foreground text-xs">
						{t("qaLens.description")}
					</p>
				</div>
				<Switch
					id="pr-lens-qa"
					checked={draft.prReviewQaLensEnabled}
					disabled={!canEdit}
					onCheckedChange={(v) =>
						onChange("prReviewQaLensEnabled", v)
					}
				/>
			</div>

			<div className="mt-4 flex items-center justify-between gap-3 border-t pt-4">
				<div className="min-w-0">
					<Label htmlFor="pr-lens-architecture">
						{t("architectureLens.label")}
					</Label>
					<p className="text-muted-foreground text-xs">
						{t("architectureLens.description")}
					</p>
				</div>
				<Switch
					id="pr-lens-architecture"
					checked={draft.prReviewArchitectureLensEnabled}
					disabled={!canEdit}
					onCheckedChange={(v) =>
						onChange("prReviewArchitectureLensEnabled", v)
					}
				/>
			</div>

			<div className="mt-4 flex items-center justify-between gap-3 border-t pt-4">
				<div className="min-w-0">
					<Label htmlFor="pr-auto-review">
						{t("autoReview.label")}
					</Label>
					<p className="text-muted-foreground text-xs">
						{t("autoReview.description")}
					</p>
				</div>
				<Switch
					id="pr-auto-review"
					checked={draft.prReviewAutoReviewEnabled}
					disabled={!canEdit}
					onCheckedChange={(v) =>
						onChange("prReviewAutoReviewEnabled", v)
					}
				/>
			</div>

			{hasAzureRepository && (
				<div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t pt-4">
					<div className="min-w-0 max-w-xl">
						<Label htmlFor="pr-azure-thread-status">
							{t("threadStatus.label")}
						</Label>
						<p className="text-muted-foreground text-xs">
							{t("threadStatus.description")}
						</p>
					</div>
					<Select
						value={draft.prReviewAzureThreadStatus}
						disabled={!canEdit}
						onValueChange={(value) => {
							if (isPrReviewThreadStatus(value)) {
								onChange("prReviewAzureThreadStatus", value);
							}
						}}
					>
						<SelectTrigger
							id="pr-azure-thread-status"
							className="w-48"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{THREAD_STATUSES.map((status) => (
								<SelectItem key={status} value={status}>
									{t(`threadStatus.options.${status}`)}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
			)}
		</>
	);
}
