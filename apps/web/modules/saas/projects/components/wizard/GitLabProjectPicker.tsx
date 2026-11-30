"use client";

import { useContextPath } from "@saas/organizations/hooks/use-organization-context";
import { useSettingsReturnUrl } from "@saas/settings/hooks/use-settings-return-url";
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
	BuildingIcon,
	ChevronDownIcon,
	ChevronRightIcon,
	ExternalLinkIcon,
	GitForkIcon,
	GlobeIcon,
	Loader2Icon,
	LockIcon,
	PlusIcon,
	RefreshCwIcon,
	SearchIcon,
	StarIcon,
	UserIcon,
} from "lucide-react";
import { toast } from "sonner";

function GitLabIconSvg({ className }: { className?: string }) {
	return (
		<svg className={className} viewBox="0 0 24 24" fill="currentColor">
			<path d="M22.65 14.39L12 22.13 1.35 14.39a.84.84 0 0 1-.3-.94l1.22-3.78 2.44-7.51A.42.42 0 0 1 4.82 2a.43.43 0 0 1 .58 0 .42.42 0 0 1 .11.18l2.44 7.49h8.1l2.44-7.51A.42.42 0 0 1 18.6 2a.43.43 0 0 1 .58 0 .42.42 0 0 1 .11.18l2.44 7.51L23 13.45a.84.84 0 0 1-.35.94z" />
		</svg>
	);
}

import { useEffect, useMemo, useState } from "react";
import { hasRoleTagErrors, RepoRoleTagFields } from "./RepoRoleTagFields";

/** The person's GitLab connection, as the server's connection service says. */
type GitLabConnectionState = "connected" | "needs-reconnect" | "not-connected";

/**
 * The canonical connection state a listing reports, whatever else it says.
 * Every response carries it; an older shape without it falls back to
 * `configured`.
 */
function listingConnectionState(result: {
	configured: boolean;
	connectionState?: GitLabConnectionState;
}): GitLabConnectionState {
	if (result.connectionState) {
		return result.connectionState;
	}
	return result.configured ? "connected" : "not-connected";
}

export interface GitLabProject {
	name: string;
	fullName: string;
	description: string | null;
	isPrivate: boolean;
	htmlUrl: string;
	language: string | null;
	defaultBranch: string;
	updatedAt: string;
	stars: number;
	isFork: boolean;
	owner: string;
	roleTag?: string | null;
	repoDescription?: string | null;
}

interface RepoGroup {
	owner: string;
	ownerType: "user" | "org";
	repos: GitLabProject[];
}

interface GitLabProjectPickerProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	organizationId?: string | null;
	onConfirm: (repos: GitLabProject[]) => void;
	initialRepos?: GitLabProject[];
	/** When provided, uses project-level shared credentials if the user has no personal GitLab connection */
	projectId?: string;
	/** Role tags already used by repositories selected in other providers' pickers. */
	otherTags?: string[];
	/** Show per-repository description fields (only when the caller persists them). */
	withDescriptions?: boolean;
}

const LANGUAGE_COLORS: Record<string, string> = {
	TypeScript: "bg-blue-500",
	JavaScript: "bg-yellow-400",
	Python: "bg-green-500",
	Rust: "bg-orange-600",
	Go: "bg-cyan-500",
	Java: "bg-red-500",
	"C#": "bg-purple-500",
	"C++": "bg-pink-500",
	Ruby: "bg-red-600",
	Swift: "bg-orange-500",
	Kotlin: "bg-violet-500",
	PHP: "bg-indigo-400",
	Dart: "bg-teal-500",
	Scala: "bg-red-400",
};

function formatUpdatedDate(dateStr: string): string {
	const date = new Date(dateStr);
	const now = new Date();
	const diffMs = now.getTime() - date.getTime();
	const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

	if (diffDays === 0) {
		return "today";
	}
	if (diffDays === 1) {
		return "yesterday";
	}
	if (diffDays < 30) {
		return `${diffDays}d ago`;
	}
	if (diffDays < 365) {
		return `${Math.floor(diffDays / 30)}mo ago`;
	}
	return `${Math.floor(diffDays / 365)}y ago`;
}

export function GitLabProjectPicker({
	open,
	onOpenChange,
	organizationId,
	onConfirm,
	initialRepos,
	projectId,
	otherTags,
	withDescriptions = false,
}: GitLabProjectPickerProps) {
	const mcpSettingsPathRaw = useContextPath("settings/mcp");
	const buildReturnUrl = useSettingsReturnUrl();
	const mcpSettingsPath = buildReturnUrl(mcpSettingsPathRaw);
	const [groups, setGroups] = useState<RepoGroup[]>([]);
	const [username, setUsername] = useState<string | null>(null);
	const [isLoading, setIsLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	// The notice comes from the canonical connection state the server
	// returns with the listing, never from whether projects could be
	// listed: a connection that needs reconnecting is not "not connected",
	// and a listing that failed is an error, not a missing connection.
	const [connectionState, setConnectionState] =
		useState<GitLabConnectionState>("connected");
	const [isReconnecting, setIsReconnecting] = useState(false);
	const isConfigured = connectionState === "connected";
	const [searchQuery, setSearchQuery] = useState("");
	const [roleTags, setRoleTags] = useState<Record<string, string>>({});
	const [descriptions, setDescriptions] = useState<Record<string, string>>(
		{},
	);
	const [selectedRepos, setSelectedRepos] = useState<Set<string>>(new Set());
	const [expandedGroups, setExpandedGroups] = useState<Set<string>>(
		new Set(),
	);
	const [groupSearchValue, setGroupSearchValue] = useState("");
	const [isSearchingGroup, setIsSearchingGroup] = useState(false);
	const [groupSearchError, setGroupSearchError] = useState<string | null>(
		null,
	);
	const [hasLoaded, setHasLoaded] = useState(false);

	const fetchRepos = async () => {
		setIsLoading(true);
		setError(null);
		try {
			const result = await orpcClient.projects.gitlab.listRepos({
				organizationId: organizationId ?? null,
				projectId: projectId ?? undefined,
			});

			// The state first, before any error: a connection that was just
			// reconnected reads as connected even when this listing failed,
			// and the failure is then shown as the error it is.
			const state = listingConnectionState(result);
			setConnectionState(state);
			if (state !== "connected") {
				setGroups([]);
				return;
			}

			if (
				result.error &&
				(!result.groups || result.groups.length === 0)
			) {
				setError(result.error);
				setGroups([]);
				return;
			}

			setUsername(result.username ?? null);
			setGroups(result.groups ?? []);
			setHasLoaded(true);

			// Auto-expand first group
			if (result.groups && result.groups.length > 0) {
				setExpandedGroups(new Set([result.groups[0].owner]));
			}
		} catch (err) {
			setError(
				err instanceof Error ? err.message : "Failed to load projects",
			);
		} finally {
			setIsLoading(false);
		}
	};

	const searchGroupProjects = async (orgName: string) => {
		if (!orgName.trim()) {
			return;
		}

		// Check if org is already loaded
		if (
			groups.some(
				(g) => g.owner.toLowerCase() === orgName.trim().toLowerCase(),
			)
		) {
			setGroupSearchError(`"${orgName.trim()}" is already loaded.`);
			return;
		}

		setIsSearchingGroup(true);
		setGroupSearchError(null);
		try {
			const result = await orpcClient.projects.gitlab.listRepos({
				organizationId: organizationId ?? null,
				searchGroup: orgName.trim(),
				projectId: projectId ?? undefined,
			});

			// The same order as the main listing: the connection state
			// first, so a search after a reconnect (or after the connection
			// lapsed) updates the notice, then the search's own error.
			const state = listingConnectionState(result);
			setConnectionState(state);
			if (state !== "connected") {
				return;
			}

			if (result.error) {
				setGroupSearchError(result.error);
				return;
			}

			if (result.groups && result.groups.length > 0) {
				setGroups((prev) => [...prev, ...result.groups]);
				setExpandedGroups((prev) => {
					const next = new Set(prev);
					for (const g of result.groups) {
						next.add(g.owner);
					}
					return next;
				});
				setGroupSearchValue("");
				if (result.username && !username) {
					setUsername(result.username);
				}
			} else {
				setGroupSearchError(
					`No projects found for "${orgName.trim()}".`,
				);
			}
		} catch (err) {
			setGroupSearchError(
				err instanceof Error ? err.message : "Failed to search group",
			);
		} finally {
			setIsSearchingGroup(false);
		}
	};

	const handleReconnectGitLab = async () => {
		setIsReconnecting(true);
		try {
			const result = await orpcClient.integrations.gitlab.start({
				redirectUri: `${window.location.origin}/api/integrations/gitlab/oauth/callback`,
				returnUrl:
					window.location.pathname +
					window.location.search +
					window.location.hash,
				organizationId: organizationId ?? null,
			});
			const width = 600;
			const height = 700;
			const left = window.screenX + (window.outerWidth - width) / 2;
			const top = window.screenY + (window.outerHeight - height) / 2;
			window.open(
				result.authorizationUrl,
				"gitlab-oauth",
				`width=${width},height=${height},left=${left},top=${top}`,
			);
		} catch (err) {
			toast.error(
				err instanceof Error
					? err.message
					: "Failed to start the GitLab reconnect",
			);
			setIsReconnecting(false);
		}
	};

	// The reconnect popup reports back here; reload the listing then.
	useEffect(() => {
		if (!open) {
			return;
		}
		const handleMessage = (event: MessageEvent) => {
			if (event.origin !== window.location.origin) {
				return;
			}
			if (event.data?.type === "gitlab_oauth_success") {
				setIsReconnecting(false);
				fetchRepos();
			} else if (event.data?.type === "gitlab_oauth_error") {
				setIsReconnecting(false);
			}
		};
		window.addEventListener("message", handleMessage);
		return () => window.removeEventListener("message", handleMessage);
	}, [open]);

	useEffect(() => {
		if (open) {
			setSearchQuery("");
			setGroupSearchValue("");
			setGroupSearchError(null);
			setHasLoaded(false);
			// Initialize selection from initialRepos
			const initial = new Set(
				(initialRepos ?? []).map((r) => r.fullName),
			);
			setSelectedRepos(initial);
			setRoleTags(
				Object.fromEntries(
					(initialRepos ?? [])
						.filter((r) => r.roleTag)
						.map((r) => [r.fullName, r.roleTag as string]),
				),
			);
			setDescriptions(
				Object.fromEntries(
					(initialRepos ?? [])
						.filter((r) => r.repoDescription)
						.map((r) => [r.fullName, r.repoDescription as string]),
				),
			);
			fetchRepos();
		}
	}, [open]);

	const filteredGroups = useMemo(() => {
		if (!searchQuery.trim()) {
			return groups;
		}
		const q = searchQuery.toLowerCase().trim();
		return groups
			.map((group) => ({
				...group,
				repos: group.repos.filter(
					(repo) =>
						repo.name.toLowerCase().includes(q) ||
						repo.fullName.toLowerCase().includes(q) ||
						repo.description?.toLowerCase().includes(q),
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

	const toggleGroupExpanded = (owner: string) => {
		setExpandedGroups((prev) => {
			const next = new Set(prev);
			if (next.has(owner)) {
				next.delete(owner);
			} else {
				next.add(owner);
			}
			return next;
		});
	};

	const selectedCountForGroup = (group: RepoGroup): number => {
		return group.repos.filter((r) => selectedRepos.has(r.fullName)).length;
	};

	const selectedRepoItems = useMemo(
		() =>
			groups
				.flatMap((g) => g.repos)
				.filter((r) => selectedRepos.has(r.fullName))
				.map((r) => ({ key: r.fullName, label: r.fullName })),
		[groups, selectedRepos],
	);

	const tagHasErrors = hasRoleTagErrors(
		selectedRepoItems,
		roleTags,
		otherTags,
		undefined,
		withDescriptions ? descriptions : undefined,
	);

	const handleConfirm = () => {
		const allRepos = groups.flatMap((g) => g.repos);
		const selected = allRepos.filter((r) => selectedRepos.has(r.fullName));
		if (selected.length > 0 && !tagHasErrors) {
			const selectedWithTag = selected.map((p) => {
				const tag = roleTags[p.fullName]?.trim();
				const repoDescription = descriptions[p.fullName]?.trim();
				return {
					...p,
					roleTag: tag || undefined,
					repoDescription: repoDescription || undefined,
				};
			});
			onConfirm(selectedWithTag);
			onOpenChange(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="flex max-h-[80vh] max-w-2xl flex-col overflow-hidden">
				<DialogHeader className="shrink-0">
					<DialogTitle className="flex items-center gap-2">
						<GitLabIconSvg className="size-5" />
						Select GitLab Projects
					</DialogTitle>
					<DialogDescription>
						Search for your GitLab group to browse its repositories.
					</DialogDescription>
					<p className="mt-1 text-xs text-muted-foreground">
						Premium/Ultimate users can also connect GitLab via the
						official MCP in Settings → MCP Servers.
					</p>
				</DialogHeader>

				{isLoading && (
					<div className="flex flex-col items-center justify-center gap-3 py-12">
						<Loader2Icon className="size-6 animate-spin text-muted-foreground" />
						<p className="text-sm text-muted-foreground">
							Connecting to GitLab...
						</p>
					</div>
				)}

				{!isLoading && connectionState === "needs-reconnect" && (
					<div className="flex flex-col items-center gap-4 py-8 text-center">
						<div className="rounded-full bg-amber-500/10 p-4">
							<AlertCircleIcon className="size-8 text-highlight" />
						</div>
						<div>
							<p className="font-medium text-foreground/70">
								GitLab Needs Reconnecting
							</p>
							<p className="mt-1 text-sm text-muted-foreground">
								Your GitLab connection has expired. Reconnect
								GitLab to browse and select projects for this
								project.
							</p>
						</div>
						<Button
							variant="outline"
							onClick={handleReconnectGitLab}
							disabled={isReconnecting}
							className="gap-2"
						>
							{isReconnecting ? (
								<Loader2Icon className="size-4 animate-spin" />
							) : (
								<RefreshCwIcon className="size-4" />
							)}
							Reconnect GitLab
						</Button>
					</div>
				)}

				{!isLoading && connectionState === "not-connected" && (
					<div className="flex flex-col items-center gap-4 py-8 text-center">
						<div className="rounded-full bg-amber-500/10 p-4">
							<AlertCircleIcon className="size-8 text-highlight" />
						</div>
						<div>
							<p className="font-medium text-foreground/70">
								GitLab Not Connected
							</p>
							<p className="mt-1 text-sm text-muted-foreground">
								Connect GitLab in MCP Servers to browse and
								select projects for this project.
							</p>
						</div>
						<Button asChild variant="outline">
							<a href={mcpSettingsPath} className="gap-2">
								<ExternalLinkIcon className="size-4" />
								Go to MCP Servers
							</a>
						</Button>
					</div>
				)}

				{!isLoading &&
					isConfigured &&
					error &&
					groups.length === 0 &&
					!hasLoaded && (
						<div className="flex flex-col items-center gap-4 py-8 text-center">
							<div className="rounded-full bg-destructive/10 p-4">
								<AlertCircleIcon className="size-8 text-destructive" />
							</div>
							<div>
								<p className="font-medium text-foreground/70">
									Failed to load projects
								</p>
								<p className="mt-1 text-sm text-muted-foreground">
									{error}
								</p>
							</div>
							<Button variant="outline" onClick={fetchRepos}>
								Try Again
							</Button>
						</div>
					)}

				{!isLoading &&
					isConfigured &&
					(hasLoaded || groups.length > 0) && (
						<div className="flex min-h-0 flex-1 flex-col gap-3">
							{/* Organization Search */}
							<div className="shrink-0 space-y-2">
								<div className="flex gap-2">
									<div className="relative flex-1">
										<BuildingIcon className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
										<Input
											placeholder="Enter group name (e.g. Fabric-Pro)..."
											value={groupSearchValue}
											onChange={(e) => {
												setGroupSearchValue(
													e.target.value,
												);
												setGroupSearchError(null);
											}}
											onKeyDown={(e) => {
												if (e.key === "Enter") {
													searchGroupProjects(
														groupSearchValue,
													);
												}
											}}
											className="pl-10"
											disabled={isSearchingGroup}
										/>
									</div>
									<Button
										variant="outline"
										size="default"
										onClick={() =>
											searchGroupProjects(
												groupSearchValue,
											)
										}
										disabled={
											!groupSearchValue.trim() ||
											isSearchingGroup
										}
										className="gap-1.5 shrink-0"
									>
										{isSearchingGroup ? (
											<Loader2Icon className="size-4 animate-spin" />
										) : (
											<PlusIcon className="size-4" />
										)}
										Add Group
									</Button>
								</div>
								{groupSearchError && (
									<p className="text-xs text-destructive">
										{groupSearchError}
									</p>
								)}
							</div>

							{/* Filter repos (local) */}
							{groups.length > 0 && (
								<div className="relative shrink-0">
									<SearchIcon className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
									<Input
										placeholder="Filter projects..."
										value={searchQuery}
										onChange={(e) =>
											setSearchQuery(e.target.value)
										}
										className="pl-10"
									/>
								</div>
							)}

							{/* Repo List */}
							<div className="min-h-0 flex-1 overflow-y-auto rounded-lg border">
								{groups.length === 0 ? (
									<div className="flex flex-col items-center justify-center gap-2 p-8 text-muted-foreground">
										<BuildingIcon className="size-8 opacity-50" />
										<p className="font-medium">
											Search for a group above
										</p>
										<p className="text-center text-xs">
											Type your GitLab group name and
											press Enter or click "Add Group"
										</p>
									</div>
								) : filteredGroups.length === 0 ? (
									<div className="flex flex-col items-center justify-center gap-2 p-8 text-muted-foreground">
										<SearchIcon className="size-8 opacity-50" />
										<p className="font-medium">
											No projects match your filter
										</p>
										<p className="text-center text-xs">
											Try a different search term
										</p>
									</div>
								) : (
									<div className="space-y-1 p-1">
										{filteredGroups.map((group) => {
											const isExpanded =
												expandedGroups.has(group.owner);
											const selectedCount =
												selectedCountForGroup(group);

											return (
												<div
													key={group.owner}
													className="rounded-lg border"
												>
													{/* Group Header */}
													<button
														type="button"
														onClick={() =>
															toggleGroupExpanded(
																group.owner,
															)
														}
														className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left hover:bg-accent/50"
													>
														{isExpanded ? (
															<ChevronDownIcon className="size-4 shrink-0 text-foreground/50" />
														) : (
															<ChevronRightIcon className="size-4 shrink-0 text-foreground/50" />
														)}
														{group.ownerType ===
														"user" ? (
															<UserIcon className="size-4 shrink-0 text-foreground/50" />
														) : (
															<BuildingIcon className="size-4 shrink-0 text-foreground/50" />
														)}
														<span className="truncate font-medium text-sm">
															{group.owner}
														</span>
														{group.ownerType ===
															"user" &&
															username ===
																group.owner && (
																<span className="text-xs text-muted-foreground">
																	(You)
																</span>
															)}
														<span className="ml-auto flex items-center gap-2">
															{selectedCount >
																0 && (
																<span className="rounded-full bg-primary/20 px-1.5 py-0.5 text-primary-active text-xs">
																	{
																		selectedCount
																	}
																</span>
															)}
															<span className="shrink-0 text-muted-foreground text-xs">
																{
																	group.repos
																		.length
																}{" "}
																repo
																{group.repos
																	.length !==
																1
																	? "s"
																	: ""}
															</span>
														</span>
													</button>

													{/* Expanded Repo List */}
													{isExpanded && (
														<div className="space-y-0.5 border-t px-2 py-1.5">
															{group.repos.map(
																(repo) => {
																	const isSelected =
																		selectedRepos.has(
																			repo.fullName,
																		);
																	const langColor =
																		repo.language
																			? (LANGUAGE_COLORS[
																					repo
																						.language
																				] ??
																				"bg-gray-400")
																			: null;

																	return (
																		// biome-ignore lint/a11y/useSemanticElements: list row contains nested Checkbox; nesting <button> inside <button> is invalid HTML
																		<div
																			key={
																				repo.fullName
																			}
																			role="button"
																			tabIndex={
																				0
																			}
																			onClick={() =>
																				toggleRepo(
																					repo.fullName,
																				)
																			}
																			onKeyDown={(
																				e,
																			) => {
																				if (
																					e.key ===
																						"Enter" ||
																					e.key ===
																						" "
																				) {
																					e.preventDefault();
																					toggleRepo(
																						repo.fullName,
																					);
																				}
																			}}
																			className={cn(
																				"flex w-full cursor-pointer items-start gap-2.5 rounded-md px-2 py-2 text-left transition-colors",
																				isSelected
																					? "bg-primary/10"
																					: "hover:bg-accent/50",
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
																					e,
																				) =>
																					e.stopPropagation()
																				}
																				className="mt-0.5"
																			/>
																			<div className="mt-0.5 shrink-0">
																				{repo.isPrivate ? (
																					<LockIcon className="size-3.5 text-muted-foreground" />
																				) : (
																					<GlobeIcon className="size-3.5 text-muted-foreground" />
																				)}
																			</div>
																			<div className="min-w-0 flex-1">
																				<div className="flex items-center gap-2">
																					<span className="truncate font-medium text-sm">
																						{
																							repo.name
																						}
																					</span>
																					{repo.isFork && (
																						<GitForkIcon className="size-3.5 shrink-0 text-muted-foreground" />
																					)}
																				</div>
																				{repo.description && (
																					<p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
																						{
																							repo.description
																						}
																					</p>
																				)}
																				<div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
																					{repo.language &&
																						langColor && (
																							<span className="flex items-center gap-1">
																								<span
																									className={cn(
																										"inline-block size-2 rounded-full",
																										langColor,
																									)}
																								/>
																								{
																									repo.language
																								}
																							</span>
																						)}
																					{repo.stars >
																						0 && (
																						<span className="flex items-center gap-1">
																							<StarIcon className="size-3" />
																							{repo.stars.toLocaleString()}
																						</span>
																					)}
																					<span>
																						Updated{" "}
																						{formatUpdatedDate(
																							repo.updatedAt,
																						)}
																					</span>
																				</div>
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

							{filteredGroups.length > 0 && (
								<div className="flex items-center justify-between shrink-0 text-xs text-muted-foreground">
									<span>
										{filteredGroups.reduce(
											(sum, g) => sum + g.repos.length,
											0,
										)}{" "}
										project
										{filteredGroups.reduce(
											(sum, g) => sum + g.repos.length,
											0,
										) === 1
											? ""
											: "s"}
										{searchQuery.trim()
											? " matching filter"
											: ""}
									</span>
									<span>{selectedRepos.size} selected</span>
								</div>
							)}
						</div>
					)}

				{selectedRepoItems.length > 0 && (
					<RepoRoleTagFields
						repos={selectedRepoItems}
						tags={roleTags}
						onChange={(key, tag) =>
							setRoleTags((prev) => ({ ...prev, [key]: tag }))
						}
						descriptions={
							withDescriptions ? descriptions : undefined
						}
						onDescriptionChange={
							withDescriptions
								? (key, desc) =>
										setDescriptions((prev) => ({
											...prev,
											[key]: desc,
										}))
								: undefined
						}
						otherTags={otherTags}
					/>
				)}

				<DialogFooter className="shrink-0 border-t pt-4 flex items-center justify-end gap-2">
					<Button
						variant="outline"
						onClick={() => onOpenChange(false)}
					>
						Cancel
					</Button>
					<Button
						onClick={handleConfirm}
						disabled={selectedRepos.size === 0 || tagHasErrors}
						className="gap-2"
					>
						<GitLabIconSvg className="size-4" />
						{selectedRepos.size > 0
							? `Add ${selectedRepos.size} Project${selectedRepos.size !== 1 ? "s" : ""}`
							: "Select Projects"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
