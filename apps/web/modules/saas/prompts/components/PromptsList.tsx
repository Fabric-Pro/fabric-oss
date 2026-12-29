"use client";

import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { CollectionViewSwitch } from "@saas/shared/components/CollectionViewSwitch";
import { Spinner } from "@shared/components/Spinner";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@ui/components/dropdown-menu";
import { SearchInput } from "@ui/components/search-input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@ui/components/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@ui/components/tabs";
import {
	ChevronDownIcon,
	PlusIcon,
	SearchIcon,
	SlidersHorizontalIcon,
} from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { useDebounceValue } from "usehooks-ts";
import { LoadFailure } from "./LoadFailure";
import { PromptCard } from "./PromptCard";
import { PromptCatalog } from "./PromptCatalog";
import { PromptStarters } from "./PromptStarters";
import { PromptsHero } from "./PromptsHero";
import { PromptsListView } from "./PromptsListView";

type ViewMode = "grid" | "list";

type Props = {
	organizationId?: string;
};

export function PromptsList({ organizationId }: Props) {
	const router = useRouter();
	const t = useTranslations("promptLibrary");
	const searchParams = useSearchParams();
	const { basePath, isOrganizationAdmin } = useOrganizationContext();

	const promptsPath = `${basePath}/prompts`;
	const [searchQuery, setSearchQuery] = useState("");
	// Apply the `?search=` deep-link filter on mount so links (e.g. the project
	// AI-settings "Customize these prompts in the Prompt Library" link) arrive
	// pre-filtered. Done in an effect, not a useState initializer: under SSR
	// `useSearchParams()` is empty, so an initializer would capture "" and never
	// update once the client hydrates with the real query string.
	const appliedUrlSearch = useRef(false);
	useEffect(() => {
		if (appliedUrlSearch.current) {
			return;
		}
		const initial = searchParams.get("search");
		if (initial) {
			setSearchQuery(initial);
			setScopeFilter("all");
			setPageTab("prompts");
			appliedUrlSearch.current = true;
		}
	}, [searchParams]);
	const [debouncedSearch] = useDebounceValue(searchQuery, 300);
	const [scopeFilter, setScopeFilter] = useState<
		"all" | "SYSTEM" | "ORG" | "USER"
	>("USER");
	const [viewMode, setViewMode] = useState<ViewMode>("list");
	// Fizzy #2068 (F6): most recently modified first, per the PM's ask.
	const [sortBy, setSortBy] = useState<"updatedAt" | "createdAt" | "name">(
		"updatedAt",
	);
	// Fizzy #2068 (F13): prompts bound to no action at all.
	const [unusedOnly, setUnusedOnly] = useState(false);
	const [pageTab, setPageTab] = useState<"starters" | "prompts" | "actions">(
		"starters",
	);

	const limit = 50;
	const filterKey = JSON.stringify([
		organizationId,
		debouncedSearch,
		scopeFilter,
		sortBy,
		unusedOnly,
	]);
	const [page, setPage] = useState({ filterKey, offset: 0 });
	const offset = page.filterKey === filterKey ? page.offset : 0;
	if (page.filterKey !== filterKey) {
		setPage({ filterKey, offset: 0 });
	}
	const {
		data,
		isPending: isLoading,
		error,
		refetch,
	} = useQuery({
		...orpc.prompts.list.queryOptions({
			input: {
				organizationId: organizationId ?? null,
				limit,
				offset,
				search: debouncedSearch || undefined,
				scope: scopeFilter === "all" ? undefined : scopeFilter,
				sortBy,
				sortOrder:
					sortBy === "name" ? ("asc" as const) : ("desc" as const),
				unused: unusedOnly || undefined,
			},
		}),
		enabled: pageTab === "prompts",
	});

	const sortLabel = {
		name: "Name A to Z",
		createdAt: "Newest first",
		updatedAt: "Last modified",
	}[sortBy];
	const prompts = data?.prompts ?? [];
	const myLibrary = scopeFilter === "USER" && !unusedOnly && !searchQuery;
	const total = data?.total ?? 0;
	useEffect(() => {
		if (data && offset > 0 && offset >= total) {
			setPage({
				filterKey,
				offset: Math.max(0, Math.floor((total - 1) / limit) * limit),
			});
		}
	}, [data, offset, total, filterKey]);

	// Deep-links that name an action or a prompt (?action=, ?prompt= — the FR8
	// notification link and the FR14 selector link) are answers to "show me the
	// actions view", so arriving with one opens that tab directly.
	const appliedDeepLink = useRef(false);
	useEffect(() => {
		if (appliedDeepLink.current) {
			return;
		}
		if (searchParams.get("action") || searchParams.get("prompt")) {
			setPageTab("actions");
			appliedDeepLink.current = true;
		}
	}, [searchParams]);

	return (
		<div className="space-y-4">
			<PromptsHero
				actions={
					pageTab !== "actions" && (
						<>
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<Button variant="ghost">
										Manage{" "}
										<ChevronDownIcon className="size-3.5" />
									</Button>
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end">
									<DropdownMenuItem
										onSelect={() =>
											router.push(
												`${promptsPath}/my-overrides`,
											)
										}
									>
										My overrides
									</DropdownMenuItem>
									{organizationId && isOrganizationAdmin && (
										<>
											<DropdownMenuItem
												onSelect={() =>
													router.push(
														`${promptsPath}/governance`,
													)
												}
											>
												Team overrides
											</DropdownMenuItem>
											<DropdownMenuItem
												onSelect={() =>
													router.push(
														`${promptsPath}/nominations`,
													)
												}
											>
												Proposed defaults
											</DropdownMenuItem>
										</>
									)}
								</DropdownMenuContent>
							</DropdownMenu>
							<Button
								data-onboarding-target="prompts-new"
								onClick={() =>
									router.push(`${promptsPath}/new`)
								}
							>
								<PlusIcon className="size-4" />
								New prompt
							</Button>
						</>
					)
				}
			/>

			<Tabs
				value={pageTab}
				onValueChange={(v) => setPageTab(v as typeof pageTab)}
			>
				<TabsList
					aria-label="Browse prompts"
					className="flex w-full justify-start overflow-x-auto"
					data-onboarding-target="prompts-tabs"
				>
					<TabsTrigger value="starters">{t("starters")}</TabsTrigger>
					<TabsTrigger
						value="prompts"
						data-onboarding-target="prompts-library"
					>
						{t("library")}
					</TabsTrigger>
					<TabsTrigger value="actions">{t("actions")}</TabsTrigger>
				</TabsList>

				<TabsContent value="starters" className="mt-4">
					<PromptStarters promptsPath={promptsPath} />
				</TabsContent>
				<TabsContent value="prompts" className="mt-4 space-y-3">
					<div className="flex w-full flex-wrap items-center gap-2">
						{/* Search */}
						<div
							data-onboarding-target="prompts-search"
							className="relative min-w-0 w-full sm:w-auto sm:flex-1 sm:basis-44 sm:max-w-sm sm:mr-auto"
						>
							<SearchIcon
								aria-hidden
								className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground"
							/>
							<SearchInput
								aria-label="Search prompts"
								placeholder="Search prompts"
								value={searchQuery}
								onChange={(e) => setSearchQuery(e.target.value)}
								className="bg-card pl-9"
							/>
						</div>

						<Select
							value={scopeFilter}
							onValueChange={(v) =>
								setScopeFilter(v as typeof scopeFilter)
							}
						>
							<SelectTrigger
								aria-label="Prompt scope"
								data-onboarding-target="prompts-scope"
								className="w-auto gap-3 bg-card"
							>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="all">
									{organizationId
										? "Team & system"
										: "All scopes"}
								</SelectItem>
								<SelectItem value="SYSTEM">System</SelectItem>
								{organizationId && (
									<SelectItem value="ORG">Team</SelectItem>
								)}
								<SelectItem value="USER">My prompts</SelectItem>
							</SelectContent>
						</Select>
						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<Button
									variant="ghost"
									aria-label={`Sort and filter prompts, ${sortLabel}${unusedOnly ? ", unused only" : ""}`}
								>
									<SlidersHorizontalIcon
										className="size-4"
										aria-hidden
									/>
									<span className="hidden md:inline">
										{sortLabel}
									</span>
									{unusedOnly && (
										<span className="text-foreground">
											Unused only
										</span>
									)}
								</Button>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end">
								<DropdownMenuLabel>Sort by</DropdownMenuLabel>
								<DropdownMenuRadioGroup
									value={sortBy}
									onValueChange={(v) =>
										setSortBy(v as typeof sortBy)
									}
								>
									<DropdownMenuRadioItem value="updatedAt">
										Last modified
									</DropdownMenuRadioItem>
									<DropdownMenuRadioItem value="createdAt">
										Newest first
									</DropdownMenuRadioItem>
									<DropdownMenuRadioItem value="name">
										Name A to Z
									</DropdownMenuRadioItem>
								</DropdownMenuRadioGroup>
								<DropdownMenuSeparator />
								<DropdownMenuCheckboxItem
									checked={unusedOnly}
									onCheckedChange={(value) =>
										setUnusedOnly(value === true)
									}
								>
									Unused only
								</DropdownMenuCheckboxItem>
							</DropdownMenuContent>
						</DropdownMenu>
						<CollectionViewSwitch
							value={viewMode}
							onChange={setViewMode}
						/>
					</div>
					{/* Prompts Display */}
					{isLoading ? (
						<div className="flex items-center justify-center py-12">
							<Spinner />
						</div>
					) : error && !data ? (
						// Distinct from the empty state below: a failed request
						// telling someone to create their first prompt sends them
						// to fix a library that may be full.
						<LoadFailure
							message="Could not load your prompts."
							onRetry={() => refetch()}
						/>
					) : prompts.length === 0 ? (
						<div className="text-center py-12">
							<p className="text-muted-foreground mb-4">
								{myLibrary
									? t("empty")
									: unusedOnly ||
											searchQuery ||
											scopeFilter !== "all"
										? "No prompts match these filters."
										: "No prompts yet."}
							</p>
							{(unusedOnly ||
								searchQuery ||
								scopeFilter !== "all") && (
								<Button
									variant="outline"
									size="sm"
									onClick={() => {
										setScopeFilter("all");
										setSearchQuery("");
										setUnusedOnly(false);
									}}
								>
									{myLibrary
										? t("browseTeam")
										: "Clear filters"}
								</Button>
							)}
						</div>
					) : viewMode === "grid" ? (
						<div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,19rem),1fr))] gap-3.5">
							{prompts.map((prompt) => (
								<PromptCard
									key={prompt.id}
									prompt={prompt}
									onUpdate={refetch}
								/>
							))}
						</div>
					) : (
						<PromptsListView prompts={prompts} onUpdate={refetch} />
					)}
					{total > limit && (
						<nav
							aria-label="Prompt pages"
							className="flex flex-wrap gap-2 justify-end items-center text-xs text-muted-foreground"
						>
							<span className="mr-auto">
								{offset + 1}–{offset + prompts.length} of{" "}
								{total}
							</span>
							<Button
								variant="outline"
								size="sm"
								disabled={!offset}
								onClick={() =>
									setPage({
										filterKey,
										offset: offset - limit,
									})
								}
							>
								Previous
							</Button>
							<Button
								variant="outline"
								size="sm"
								disabled={offset + limit >= total}
								onClick={() =>
									setPage({
										filterKey,
										offset: offset + limit,
									})
								}
							>
								Next
							</Button>
						</nav>
					)}
				</TabsContent>

				<TabsContent value="actions">
					<PromptCatalog />
				</TabsContent>
			</Tabs>
		</div>
	);
}
