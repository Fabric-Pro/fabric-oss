"use client";

/**
 * Project Settings → Connections: everything this project uses to reach an
 * external system and whether it works. Every connection that runs with a
 * saved credential (the PM tool, each code repository) shows it and lets an
 * editor switch it here. New credentials are added on the organization's
 * Connections → Credentials page.
 */

import { CredentialPicker } from "@saas/credential-manager/components/CredentialPicker";
import { useFeatureFlag } from "@saas/shared/components/FeatureFlagProvider";
import { orpcClient } from "@shared/lib/orpc-client";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@ui/components/badge";
import { Button } from "@ui/components/button";
import { Card } from "@ui/components/card";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@ui/components/table";
import {
	AlertTriangleIcon,
	CheckCircle2Icon,
	CircleHelpIcon,
	FolderIcon,
	GitBranchIcon,
	KeyRoundIcon,
	ListTodoIcon,
	MessageSquareIcon,
	MicIcon,
	ShieldCheckIcon,
} from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { type ComponentType, useState } from "react";
import { toast } from "sonner";

type SettingsTabTarget = "project-management" | "development" | "knowledge";

type Props = {
	project: { id: string; organizationId?: string | null };
	canEdit: boolean;
	onOpenTab: (tab: SettingsTabTarget) => void;
};

const KIND_ICONS: Record<string, ComponentType<{ className?: string }>> = {
	pm: ListTodoIcon,
	repository: GitBranchIcon,
	"document-folder": FolderIcon,
	"transcript-folder": FolderIcon,
	"meeting-sync": MicIcon,
	"teams-channel": MessageSquareIcon,
	"teams-chat": MessageSquareIcon,
	"slack-channel": MessageSquareIcon,
};

/** Link text naming where a row is set up, by row kind. */
const SETUP_LINK_LABELS: Record<string, string> = {
	pm: "PM tool settings",
	repository: "Repository settings",
	"document-folder": "Folder settings",
	"transcript-folder": "Folder settings",
	"meeting-sync": "Meeting sync settings",
	"teams-channel": "Channel settings",
	"teams-chat": "Chat settings",
	"slack-channel": "Channel settings",
};

const GITHUB_PROJECTS_SERVER_KEY = "github-remote";
const PM_CREDENTIAL_KINDS = ["PAT", "GITHUB_APP_USER", "OAUTH"];
const REPOSITORY_CREDENTIAL_KINDS = ["PAT", "OAUTH", "GITHUB_APP_USER"];
const AZURE_DEVOPS_CREDENTIAL_KINDS = ["PAT"];
const REPOSITORY_PROVIDERS = new Set(["GITHUB", "GITLAB", "AZURE_DEVOPS"]);

function relative(date: Date | string | null): string | null {
	if (!date) {
		return null;
	}
	const ms = Date.now() - new Date(date).getTime();
	const minutes = Math.round(ms / 60_000);
	if (minutes < 1) {
		return "just now";
	}
	if (minutes < 60) {
		return `${minutes} min ago`;
	}
	const hours = Math.round(minutes / 60);
	if (hours < 48) {
		return `${hours} h ago`;
	}
	return `${Math.round(hours / 24)} days ago`;
}

function errorMessage(error: unknown): string | undefined {
	return error instanceof Error ? error.message : undefined;
}

export function ProjectConnectionsSettings({
	project,
	canEdit,
	onOpenTab,
}: Props) {
	const params = useParams<{ organizationSlug?: string }>();
	const credentialManagerEnabled = useFeatureFlag("CREDENTIAL_MANAGER");
	const queryClient = useQueryClient();
	const input = {
		projectId: project.id,
		organizationId: project.organizationId ?? null,
	};
	const listOptions = orpc.projects.connections.list.queryOptions({ input });
	const { data, isLoading, isError } = useQuery(listOptions);
	// Results of the last check for rows the list cannot judge on its own
	// (a PM board read with the bound credential).
	const [checkedRows, setCheckedRows] = useState<
		Record<string, { state: "ok" | "attention"; message: string }>
	>({});
	const refresh = () =>
		queryClient.invalidateQueries({ queryKey: listOptions.queryKey });

	const check = useMutation({
		mutationFn: () => orpcClient.projects.connections.check(input),
		onSuccess: (result) => {
			setCheckedRows(
				Object.fromEntries(
					result.rows.map((r) => [
						r.rowId,
						{ state: r.state, message: r.message },
					]),
				),
			);
			const rejected = result.checked.filter(
				(c) => c.outcome === "rejected",
			).length;
			const blocked = result.rows.find((r) => r.state === "attention");
			if (blocked) {
				toast.error(blocked.message);
			} else if (result.checked.length === 0) {
				toast.info("No saved credentials to check on this project");
			} else if (rejected > 0) {
				toast.error(
					`${rejected} of ${result.checked.length} credentials were rejected`,
				);
			} else {
				toast.success(
					`Checked ${result.checked.length} credential${result.checked.length === 1 ? "" : "s"}`,
				);
			}
			void refresh();
		},
		onError: (error) =>
			toast.error("Could not check the credentials", {
				description: errorMessage(error),
			}),
	});

	const rebind = useMutation({
		mutationFn: async (change: {
			rowId: string;
			kind: string;
			repositoryIntegrationId?: string;
			credentialId: string | null;
		}) => {
			if (change.kind === "pm") {
				await orpcClient.projects.connections.setPmCredential({
					...input,
					credentialId: change.credentialId,
				});
				return;
			}
			if (change.repositoryIntegrationId) {
				await orpcClient.projects.repositoryIntegrations.setCredential({
					projectId: project.id,
					integrationId: change.repositoryIntegrationId,
					credentialId: change.credentialId,
				});
			}
		},
		onSuccess: (_data, change) => {
			toast.success(
				change.credentialId
					? "Credential changed"
					: "Back to the default connection",
			);
			setCheckedRows((rows) => {
				const { [change.rowId]: _dropped, ...rest } = rows;
				return rest;
			});
			void refresh();
		},
		onError: (error) =>
			toast.error("Could not change the credential", {
				description: errorMessage(error),
			}),
	});

	const connections = data?.connections ?? [];
	const credentialsHref = params?.organizationSlug
		? `/app/${params.organizationSlug}/connections?tab=credentials`
		: null;
	const canPickCredentials =
		canEdit && credentialManagerEnabled && Boolean(project.organizationId);

	return (
		<Card className="rounded-lg border p-6">
			<div className="space-y-5">
				<div className="flex flex-wrap items-start justify-between gap-3">
					<div className="max-w-3xl space-y-1">
						<p className="font-medium text-foreground">
							What this project connects to
						</p>
						<p className="text-sm text-muted-foreground">
							Pick the saved credential each connection runs with.
							Add or update credentials under Manage credentials.
						</p>
						{data && data.needsAttention > 0 ? (
							<p className="flex items-center gap-1.5 text-sm text-[var(--fab-warn)]">
								<AlertTriangleIcon
									className="size-4"
									aria-hidden="true"
								/>
								{data.needsAttention} of {connections.length}{" "}
								need attention
							</p>
						) : null}
					</div>
					<div className="flex flex-wrap items-center gap-2">
						{credentialsHref ? (
							<Button asChild variant="outline" size="sm">
								<Link href={credentialsHref}>
									<KeyRoundIcon
										className="size-4"
										aria-hidden="true"
									/>
									Manage credentials
								</Link>
							</Button>
						) : null}
						{canEdit ? (
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={check.isPending}
								onClick={() => check.mutate()}
							>
								<ShieldCheckIcon
									className="size-4"
									aria-hidden="true"
								/>
								{check.isPending
									? "Checking…"
									: "Check credentials"}
							</Button>
						) : null}
					</div>
				</div>

				{isLoading ? (
					<p className="text-sm text-muted-foreground">
						Loading connections…
					</p>
				) : isError ? (
					<p role="alert" className="text-sm text-destructive">
						Connections could not be loaded.
					</p>
				) : connections.length === 0 ? (
					<p className="text-sm text-muted-foreground">
						This project does not connect to any external system
						yet.
					</p>
				) : (
					<div className="overflow-x-auto rounded-md border">
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead className="w-[30%]">
										Connection
									</TableHead>
									<TableHead className="w-[40%]">
										Credential
									</TableHead>
									<TableHead className="w-[15%]">
										Acts as
									</TableHead>
									<TableHead className="w-[10%]">
										Status
									</TableHead>
									<TableHead className="sr-only">
										Settings
									</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{connections.map((listed) => {
									const checked = checkedRows[listed.id];
									const row = checked
										? {
												...listed,
												state: checked.state,
												stateText:
													checked.state ===
													"attention"
														? checked.message
														: null,
											}
										: listed;
									const Icon =
										KIND_ICONS[row.kind] ?? FolderIcon;
									const lastActivity = relative(
										row.lastActivityAt,
									);
									const pickerProvider =
										row.kind === "pm" &&
										row.pmServerKey ===
											GITHUB_PROJECTS_SERVER_KEY
											? "GITHUB"
											: row.kind === "repository" &&
													row.repositoryProvider &&
													REPOSITORY_PROVIDERS.has(
														row.repositoryProvider,
													)
												? row.repositoryProvider
												: null;
									const pickerKinds =
										row.kind === "pm"
											? PM_CREDENTIAL_KINDS
											: row.repositoryProvider ===
													"AZURE_DEVOPS"
												? AZURE_DEVOPS_CREDENTIAL_KINDS
												: REPOSITORY_CREDENTIAL_KINDS;
									const actsAs = row.credential
										? (row.credential
												.externalAccountLogin ?? "—")
										: row.person
											? (row.person.name ??
												row.person.email)
											: row.usesViewerConnection
												? "Each member"
												: "—";
									return (
										<TableRow
											key={row.id}
											className="align-top"
										>
											<TableCell>
												<div className="flex items-start gap-2">
													<Icon
														className="mt-0.5 size-4 shrink-0 text-muted-foreground"
														aria-hidden="true"
													/>
													<div className="min-w-0">
														<p className="truncate text-sm font-medium text-foreground">
															{row.title}
														</p>
														<p className="truncate text-xs text-muted-foreground">
															{row.detail}
															{lastActivity
																? ` · ${lastActivity}`
																: ""}
														</p>
														{row.state ===
															"attention" &&
														row.stateText ? (
															<p className="text-xs text-destructive whitespace-normal">
																{row.stateText}
															</p>
														) : null}
													</div>
												</div>
											</TableCell>
											<TableCell>
												{canPickCredentials &&
												pickerProvider &&
												project.organizationId ? (
													<CredentialPicker
														compact
														organizationId={
															project.organizationId
														}
														provider={
															pickerProvider as
																| "GITHUB"
																| "GITLAB"
																| "AZURE_DEVOPS"
														}
														kinds={pickerKinds}
														label={`Credential for ${row.title}`}
														connectionLabel={
															row.kind === "pm"
																? "Each member's own GitHub connection"
																: row.person
																	? `Token saved when ${row.person.name ?? row.person.email} added the repository`
																	: "Token saved with the repository"
														}
														value={
															row.credential
																?.id ?? null
														}
														disabled={
															rebind.isPending
														}
														onChange={(
															credentialId,
														) =>
															rebind.mutate({
																rowId: row.id,
																kind: row.kind,
																repositoryIntegrationId:
																	row.repositoryIntegrationId,
																credentialId,
															})
														}
													/>
												) : (
													<span className="text-xs text-muted-foreground">
														{row.credential
															? row.credential
																	.label
															: row.person
																? "Their own connection"
																: row.usesViewerConnection
																	? "Each member's own connection"
																	: "—"}
													</span>
												)}
											</TableCell>
											<TableCell className="text-xs text-muted-foreground">
												{actsAs}
											</TableCell>
											<TableCell>
												{row.state === "ok" ? (
													<Badge
														variant="success"
														className="gap-1"
													>
														<CheckCircle2Icon
															className="size-3"
															aria-hidden="true"
														/>
														Works
													</Badge>
												) : row.state ===
													"attention" ? (
													<Badge
														variant="warning"
														className="gap-1"
													>
														<AlertTriangleIcon
															className="size-3"
															aria-hidden="true"
														/>
														Needs attention
													</Badge>
												) : (
													<Badge
														variant="info"
														className="gap-1"
													>
														<CircleHelpIcon
															className="size-3"
															aria-hidden="true"
														/>
														Not checked
													</Badge>
												)}
											</TableCell>
											<TableCell className="text-right">
												<Button
													type="button"
													variant="link"
													size="sm"
													className="h-auto px-0 text-xs"
													onClick={() =>
														onOpenTab(
															row.settingsTab,
														)
													}
												>
													{SETUP_LINK_LABELS[
														row.kind
													] ?? "Settings"}
												</Button>
											</TableCell>
										</TableRow>
									);
								})}
							</TableBody>
						</Table>
					</div>
				)}
			</div>
		</Card>
	);
}
