"use client";

/** Lists Bitbucket Cloud repositories and connects selected ones to a project. */

import type { BitbucketRepoItem } from "@repo/api/modules/projects/procedures/bitbucket";
import { useContextPath } from "@saas/organizations/hooks/use-organization-context";
import { BitbucketIcon } from "@saas/workflows/lib/plugins/bitbucket/icon";
import { orpcClient } from "@shared/lib/orpc-client";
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
import { Input } from "@ui/components/input";
import { cn } from "@ui/lib";
import {
	AlertCircleIcon,
	ChevronDownIcon,
	ChevronRightIcon,
	FolderIcon,
	Loader2Icon,
	LockIcon,
	SearchIcon,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
	hasRoleTagErrors,
	RepoRoleTagFields,
} from "./wizard/RepoRoleTagFields";

interface WorkspaceGroup {
	workspace: string;
	repos: BitbucketRepoItem[];
}

export interface BitbucketRepoPickerProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	organizationId?: string | null;
	projectId: string;
	/** Tags already used by other repositories in this project. */
	otherTags?: string[];
	onConfirm: () => void;
}

export function BitbucketRepoPicker({
	open,
	onOpenChange,
	organizationId,
	projectId,
	otherTags,
	onConfirm,
}: BitbucketRepoPickerProps) {
	const connectionsHref = useContextPath(
		"settings/integrations/providers/BITBUCKET",
	);

	const [isLoading, setIsLoading] = useState(false);
	const [notConfigured, setNotConfigured] = useState(false);
	const [listError, setListError] = useState<string | null>(null);
	const [repos, setRepos] = useState<BitbucketRepoItem[]>([]);
	const [searchQuery, setSearchQuery] = useState("");
	const [selectedRepos, setSelectedRepos] = useState<Set<string>>(new Set());
	const [expandedWorkspaces, setExpandedWorkspaces] = useState<Set<string>>(
		new Set(),
	);
	const [roleTags, setRoleTags] = useState<Record<string, string>>({});
	const [descriptions, setDescriptions] = useState<Record<string, string>>(
		{},
	);
	const [isConnecting, setIsConnecting] = useState(false);
	const [confirmError, setConfirmError] = useState<string | null>(null);

	useEffect(() => {
		if (!open) {
			return;
		}
		let cancelled = false;
		setIsLoading(true);
		setNotConfigured(false);
		setListError(null);
		setRepos([]);
		setSearchQuery("");
		setSelectedRepos(new Set());
		setExpandedWorkspaces(new Set());
		setRoleTags({});
		setDescriptions({});
		setIsConnecting(false);
		setConfirmError(null);

		orpcClient.projects.bitbucket
			.listRepos({
				organizationId: organizationId ?? null,
				projectId,
			})
			.then((result) => {
				if (cancelled) {
					return;
				}
				const fetched = result.repos;
				setRepos(fetched);
				if (fetched.length > 0) {
					setExpandedWorkspaces(new Set([fetched[0].workspace]));
				}
			})
			.catch((error: unknown) => {
				if (cancelled) {
					return;
				}
				const code = (error as { code?: string })?.code;
				const message =
					error instanceof Error
						? error.message
						: "Failed to load Bitbucket repositories";
				if (code === "NOT_FOUND") {
					setNotConfigured(true);
				} else {
					setListError(message);
				}
			})
			.finally(() => {
				if (!cancelled) {
					setIsLoading(false);
				}
			});

		return () => {
			cancelled = true;
		};
	}, [open, organizationId, projectId]);

	const groups = useMemo<WorkspaceGroup[]>(() => {
		const map = new Map<string, BitbucketRepoItem[]>();
		for (const repo of repos) {
			const list = map.get(repo.workspace) ?? [];
			list.push(repo);
			map.set(repo.workspace, list);
		}
		return [...map.entries()].map(([workspace, items]) => ({
			workspace,
			repos: items,
		}));
	}, [repos]);

	const filteredGroups = useMemo(() => {
		if (!searchQuery.trim()) {
			return groups;
		}
		const query = searchQuery.toLowerCase().trim();
		return groups
			.map((group) => ({
				...group,
				repos: group.repos.filter(
					(repo) =>
						repo.name.toLowerCase().includes(query) ||
						repo.slug.toLowerCase().includes(query) ||
						repo.workspace.toLowerCase().includes(query),
				),
			}))
			.filter((group) => group.repos.length > 0);
	}, [groups, searchQuery]);

	const toggleRepo = (fullName: string) => {
		setSelectedRepos((prev) => {
			const next = new Set(prev);
			if (next.has(fullName)) {
				next.delete(fullName);
			} else {
				next.add(fullName);
			}
			return next;
		});
	};

	const toggleWorkspaceExpanded = (workspace: string) => {
		setExpandedWorkspaces((prev) => {
			const next = new Set(prev);
			if (next.has(workspace)) {
				next.delete(workspace);
			} else {
				next.add(workspace);
			}
			return next;
		});
	};

	const selectedRepoItems = useMemo(
		() =>
			repos
				.filter((repo) => selectedRepos.has(repo.fullName))
				.map((repo) => ({
					key: repo.fullName,
					label: repo.fullName,
				})),
		[repos, selectedRepos],
	);

	const tagErrors = useMemo(
		() =>
			hasRoleTagErrors(
				selectedRepoItems,
				roleTags,
				otherTags,
				undefined,
				descriptions,
			),
		[selectedRepoItems, roleTags, otherTags, descriptions],
	);

	const handleConfirm = async () => {
		const selected = repos.filter((repo) =>
			selectedRepos.has(repo.fullName),
		);
		if (selected.length === 0 || tagErrors) {
			return;
		}

		setIsConnecting(true);
		setConfirmError(null);
		const failed: Array<{ name: string; reason: string }> = [];

		for (const repo of selected) {
			const tag = roleTags[repo.fullName]?.trim() || undefined;
			const description =
				descriptions[repo.fullName]?.trim() || undefined;
			try {
				await orpcClient.projects.repositoryIntegrations.connect({
					projectId,
					organizationId: organizationId ?? null,
					provider: "BITBUCKET",
					authMethod: "PAT",
					repositoryUrl: repo.url,
					repositoryOwner: repo.workspace,
					repositoryName: repo.slug,
					defaultBranch: repo.mainBranch ?? undefined,
					roleTag: tag,
					description,
				});
			} catch (err: unknown) {
				const isAlreadyConnected =
					(err as { code?: string })?.code === "CONFLICT" &&
					!/role tag/i.test((err as Error).message ?? "");
				if (isAlreadyConnected) {
					continue;
				}
				const reason =
					err instanceof Error ? err.message : "connection failed";
				failed.push({ name: repo.fullName, reason });
			}
		}
		setIsConnecting(false);

		if (failed.length > 0) {
			const details = failed
				.map((f) => `${f.name} (${f.reason})`)
				.join(", ");
			const errorMsg = `Could not connect: ${details}.`;
			if (failed.length === selected.length) {
				setConfirmError(errorMsg);
				return;
			}
			toast.warning(errorMsg);
		}

		onConfirm();
		onOpenChange(false);
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="flex max-h-[80vh] max-w-2xl flex-col overflow-hidden">
				<DialogHeader className="shrink-0">
					<DialogTitle className="flex items-center gap-2">
						<BitbucketIcon className="size-5" />
						Select Bitbucket Repositories
					</DialogTitle>
					<DialogDescription>
						Select repositories from your Bitbucket connection to
						connect to this project.
					</DialogDescription>
				</DialogHeader>

				{isLoading && (
					<div className="flex flex-col items-center justify-center gap-3 py-12">
						<Loader2Icon className="size-6 text-muted-foreground motion-safe:animate-spin" />
						<p className="text-sm text-muted-foreground">
							Loading Bitbucket repositories...
						</p>
					</div>
				)}

				{!isLoading && notConfigured && (
					<div className="flex flex-col items-center justify-center gap-4 rounded-lg border border-dashed p-8 text-center">
						<p className="max-w-sm text-sm text-muted-foreground">
							Connect Bitbucket in Connections
						</p>
						<Button asChild>
							<Link href={connectionsHref}>
								<BitbucketIcon className="mr-2 size-4" />
								Connect Bitbucket
							</Link>
						</Button>
					</div>
				)}

				{!isLoading && !notConfigured && listError && (
					<div
						role="alert"
						className="flex flex-col items-start gap-3 rounded-md border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive"
					>
						<div className="flex items-start gap-2">
							<AlertCircleIcon
								className="mt-0.5 size-4 shrink-0"
								aria-hidden="true"
							/>
							<span>{listError}</span>
						</div>
						<Button asChild size="sm" variant="outline">
							<Link href={connectionsHref}>
								<BitbucketIcon className="mr-2 size-4" />
								Connect Bitbucket in Connections
							</Link>
						</Button>
					</div>
				)}

				{!isLoading && !notConfigured && !listError && (
					<div className="flex min-h-0 flex-1 flex-col gap-3">
						{groups.length > 0 && (
							<div className="relative shrink-0">
								<SearchIcon className="-translate-y-1/2 absolute top-1/2 left-3 size-4 text-muted-foreground" />
								<Input
									placeholder="Filter repositories..."
									value={searchQuery}
									onChange={(event) =>
										setSearchQuery(event.target.value)
									}
									className="pl-10"
								/>
							</div>
						)}

						<div className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-foreground/10 bg-card">
							{groups.length === 0 ? (
								<div className="flex flex-col items-center justify-center gap-2 p-8 text-muted-foreground">
									<AlertCircleIcon className="size-8 opacity-50" />
									<p className="font-medium">
										No Bitbucket repositories found.
									</p>
								</div>
							) : filteredGroups.length === 0 ? (
								<div className="flex flex-col items-center justify-center gap-2 p-8 text-muted-foreground">
									<SearchIcon className="size-8 opacity-50" />
									<p className="font-medium">
										No repositories match your filter
									</p>
								</div>
							) : (
								<div className="space-y-1 p-1">
									{filteredGroups.map((group) => {
										const isExpanded =
											expandedWorkspaces.has(
												group.workspace,
											);
										const selectedCount =
											group.repos.filter((repo) =>
												selectedRepos.has(
													repo.fullName,
												),
											).length;

										return (
											<div
												key={group.workspace}
												className="rounded-lg border border-foreground/10"
											>
												<button
													type="button"
													aria-expanded={isExpanded}
													onClick={() =>
														toggleWorkspaceExpanded(
															group.workspace,
														)
													}
													className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left hover:bg-muted"
												>
													{isExpanded ? (
														<ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
													) : (
														<ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
													)}
													<FolderIcon className="size-4 shrink-0 text-muted-foreground" />
													<span className="truncate font-medium text-sm">
														{group.workspace}
													</span>
													<span className="ml-auto flex items-center gap-2">
														{selectedCount > 0 && (
															<span className="rounded-full bg-primary/15 px-1.5 py-0.5 text-primary-active text-xs">
																{selectedCount}
															</span>
														)}
														<span className="shrink-0 text-muted-foreground text-xs">
															{group.repos.length}{" "}
															repo
															{group.repos
																.length !== 1
																? "s"
																: ""}
														</span>
													</span>
												</button>

												{isExpanded && (
													<div className="space-y-0.5 border-foreground/10 border-t px-2 py-1.5">
														{group.repos.map(
															(repo) => {
																const isSelected =
																	selectedRepos.has(
																		repo.fullName,
																	);
																return (
																	// biome-ignore lint/a11y/useSemanticElements: row contains a nested Checkbox; nesting <button> inside <button> is invalid HTML
																	<div
																		key={
																			repo.fullName
																		}
																		role="button"
																		tabIndex={
																			0
																		}
																		aria-pressed={
																			isSelected
																		}
																		onClick={() =>
																			toggleRepo(
																				repo.fullName,
																			)
																		}
																		onKeyDown={(
																			event,
																		) => {
																			if (
																				event.key ===
																					"Enter" ||
																				event.key ===
																					" "
																			) {
																				event.preventDefault();
																				toggleRepo(
																					repo.fullName,
																				);
																			}
																		}}
																		className={cn(
																			"flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-2 text-left transition-colors",
																			isSelected
																				? "bg-primary/10"
																				: "hover:bg-muted",
																		)}
																	>
																		<Checkbox
																			checked={
																				isSelected
																			}
																			onCheckedChange={() =>
																				toggleRepo(
																					repo.fullName,
																				)
																			}
																			onClick={(
																				event,
																			) =>
																				event.stopPropagation()
																			}
																			aria-label={`Select ${repo.fullName}`}
																		/>
																		{repo.isPrivate && (
																			<>
																				<LockIcon
																					className="size-3.5 shrink-0 text-muted-foreground"
																					aria-hidden="true"
																				/>
																				<span className="sr-only">
																					Private
																					repository
																				</span>
																			</>
																		)}
																		<div className="min-w-0 flex-1">
																			<span className="truncate font-medium text-sm">
																				{
																					repo.name
																				}
																			</span>
																			<p className="mt-0.5 line-clamp-1 text-muted-foreground text-xs">
																				{
																					repo.fullName
																				}
																			</p>
																		</div>
																	</div>
																);
															},
														)}
													</div>
												)}
											</div>
										);
									})}
								</div>
							)}
						</div>

						{selectedRepoItems.length > 0 && (
							<RepoRoleTagFields
								repos={selectedRepoItems}
								tags={roleTags}
								onChange={(key, value) =>
									setRoleTags((prev) => ({
										...prev,
										[key]: value,
									}))
								}
								descriptions={descriptions}
								onDescriptionChange={(key, value) =>
									setDescriptions((prev) => ({
										...prev,
										[key]: value,
									}))
								}
								otherTags={otherTags}
							/>
						)}

						{confirmError && (
							<div
								role="alert"
								className="flex shrink-0 items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
							>
								<AlertCircleIcon
									className="mt-0.5 size-4 shrink-0"
									aria-hidden="true"
								/>
								<span>{confirmError}</span>
							</div>
						)}
					</div>
				)}

				<DialogFooter className="shrink-0 border-foreground/10 border-t pt-4 flex items-center justify-end gap-2">
					<Button
						variant="outline"
						onClick={() => onOpenChange(false)}
						disabled={isConnecting}
					>
						Cancel
					</Button>
					{!notConfigured && !listError && (
						<Button
							onClick={handleConfirm}
							disabled={
								selectedRepos.size === 0 ||
								isConnecting ||
								tagErrors
							}
							className="gap-2"
						>
							{isConnecting ? (
								<Loader2Icon className="size-4 motion-safe:animate-spin" />
							) : (
								<BitbucketIcon className="size-4" />
							)}
							{selectedRepos.size > 0
								? `Add ${selectedRepos.size} Repo${selectedRepos.size !== 1 ? "s" : ""}`
								: "Select Repositories"}
						</Button>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
