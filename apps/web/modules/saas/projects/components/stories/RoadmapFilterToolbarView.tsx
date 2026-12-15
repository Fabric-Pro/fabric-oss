"use client";

/**
 * Presentational layout for the roadmap filter toolbar. Search debounce and the
 * More filters disclosure live in RoadmapFilterToolbar; this view receives their
 * values and handlers. It can therefore render without oRPC or tenant context.
 *
 * Keep search, result count and view controls visible. The disclosure
 * owns all facets, while active chips always remain visible and removable.
 */

import { Badge } from "@ui/components/badge";
import { Button } from "@ui/components/button";
import { SearchInput } from "@ui/components/search-input";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@ui/components/tooltip";
import { cn } from "@ui/lib";
import {
	ChevronDownIcon,
	ChevronUpIcon,
	EyeIcon,
	ListFilterIcon,
	SearchIcon,
	SparklesIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useId } from "react";
import type { RoadmapFilters } from "../../lib/roadmap-filters";
import { RoadmapFilterChips } from "./RoadmapFilterChips";
import {
	type RoadmapCategoryFacet,
	RoadmapFiltersPanel,
} from "./RoadmapFiltersPanel";

function ResultCount({
	lanesCount,
	totalCount,
	filteredCount,
	hasActiveFilters,
	hiddenMatchCount,
	onShowHidden,
	bodyMatchCount,
	bodyMatchesShown,
	onToggleBodyMatches,
}: {
	lanesCount?: number;
	totalCount: number;
	filteredCount: number;
	hasActiveFilters: boolean;
	hiddenMatchCount: number;
	/** Matches the search reaches only through description text, held back so
	 * the list stays as short as the names the query actually hit. */
	bodyMatchCount: number;
	bodyMatchesShown: boolean;
	onToggleBodyMatches?: () => void;
	/** When set, the hidden-match count becomes a button that reveals the
	 * hidden items (activates the Show-hidden eye toggle). */
	onShowHidden?: () => void;
}) {
	const t = useTranslations("projects.stories.roadmapUi");
	return (
		<span className="text-muted-foreground text-xs tabular-nums">
			{/* innerText stays "N of M shown" / "M work items" for unit + E2E parsers. */}
			<span data-testid="roadmap-filter-count">
				{hasActiveFilters ? (
					<>
						<span className="font-semibold text-foreground">
							{filteredCount}
						</span>{" "}
						of {totalCount} shown
					</>
				) : (
					<>
						<span className="font-semibold text-foreground">
							{totalCount}
						</span>{" "}
						{totalCount === 1 ? "work item" : "work items"}
					</>
				)}
			</span>
			{lanesCount !== undefined
				? ` · ${t("lanes", { count: lanesCount })}`
				: null}
			{/* Companion HIDDEN-match count, right beside the main count. When a
			    reveal handler is wired it becomes a button that activates the
			    Show-hidden eye toggle. */}
			{hiddenMatchCount > 0 && (
				<>
					{" "}
					·{" "}
					{onShowHidden ? (
						<Tooltip>
							<TooltipTrigger asChild>
								<Button
									type="button"
									variant="link"
									size="sm"
									onClick={onShowHidden}
									className="h-auto gap-1 p-0 font-normal text-muted-foreground"
								>
									{t("showHiddenCount", {
										count: hiddenMatchCount,
									})}
									<EyeIcon aria-hidden className="size-3" />
								</Button>
							</TooltipTrigger>
							<TooltipContent>
								{t("showHiddenHelp", {
									count: hiddenMatchCount,
								})}
							</TooltipContent>
						</Tooltip>
					) : (
						<span>
							{t("hiddenCount", { count: hiddenMatchCount })}
						</span>
					)}
				</>
			)}

			{/* Companion DESCRIPTION-match count. Relevance ranking sorts name
			    matches to the top but still listed every description hit, so a
			    common word returned a long unrelated tail. Those rows are held
			    back here and stay one click away. */}
			{bodyMatchCount > 0 && onToggleBodyMatches && (
				<Tooltip>
					<TooltipTrigger asChild>
						<button
							type="button"
							onClick={onToggleBodyMatches}
							aria-expanded={bodyMatchesShown}
							data-testid="roadmap-body-match-toggle"
							className="inline-flex items-center gap-1 rounded font-normal normal-case tracking-normal text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
						>
							{bodyMatchesShown ? (
								<>
									· hide {bodyMatchCount} description{" "}
									{bodyMatchCount === 1 ? "match" : "matches"}
									<ChevronUpIcon
										aria-hidden
										className="size-3"
									/>
								</>
							) : (
								<>
									· {bodyMatchCount} more{" "}
									{bodyMatchCount === 1 ? "matches" : "match"}{" "}
									in description
									<ChevronDownIcon
										aria-hidden
										className="size-3"
									/>
								</>
							)}
						</button>
					</TooltipTrigger>
					<TooltipContent>
						{bodyMatchesShown
							? "Show only work items whose name matches your search"
							: `Also show ${bodyMatchCount} work ${bodyMatchCount === 1 ? "item" : "items"} that match only in their description`}
					</TooltipContent>
				</Tooltip>
			)}
		</span>
	);
}

export type RoadmapFilterToolbarViewProps = {
	filters: RoadmapFilters;
	onFiltersChange: (next: Partial<RoadmapFilters>) => void;
	onClearAll: () => void;
	onRemoveFilter: (key: keyof RoadmapFilters, value?: string) => void;
	totalCount: number;
	filteredCount: number;
	hasActiveFilters: boolean;
	hiddenMatchCount?: number;
	bodyMatchCount?: number;
	bodyMatchesShown?: boolean;
	onToggleBodyMatches?: () => void;
	/** Reveal the hidden matches (activates the Show-hidden eye toggle). */
	onShowHidden?: () => void;
	/** Controlled search text + setter (the container debounces writes). */
	searchValue: string;
	onSearchValueChange: (value: string) => void;
	/** Opens the AI search thread seeded with the text in the search box —
	 * rendered as a Sparkles button beside the input. */
	onOpenAiSearch?: (query: string) => void;
	/** "More filters" disclosure state (owned by the container). */
	moreExpanded: boolean;
	onToggleMore: () => void;
	moreCount: number;
	/** View and sort controls beside the results summary. */
	trailing?: React.ReactNode;
	/** Lane count, present only for grouped layouts. */
	lanesCount?: number;
	/** Distinct project tags for the tag facet (empty until loaded / flag off). */
	tagOptions?: string[];
	/** One facet per work item category (Area first); values filter by tag. */
	categoryFacets?: RoadmapCategoryFacet[];
	initiativesEnabled?: boolean;
	/** Distinct PM-tool statuses across the loaded work items. */
	pmStatusOptions?: string[];
};

export function RoadmapFilterToolbarView({
	filters,
	onFiltersChange,
	onClearAll,
	onRemoveFilter,
	totalCount,
	filteredCount,
	hasActiveFilters,
	hiddenMatchCount = 0,
	bodyMatchCount = 0,
	bodyMatchesShown = false,
	onToggleBodyMatches,
	onShowHidden,
	searchValue,
	onSearchValueChange,
	onOpenAiSearch,
	moreExpanded,
	onToggleMore,
	moreCount,
	trailing,
	lanesCount,
	tagOptions,
	categoryFacets,
	initiativesEnabled,
	pmStatusOptions,
}: RoadmapFilterToolbarViewProps) {
	const t = useTranslations("projects.stories.roadmapUi");
	const searchInputId = useId();
	const moreId = useId();

	return (
		<div className="space-y-2">
			{/* Bar */}
			<div className="flex flex-wrap items-center gap-2">
				<div className="flex min-w-0 flex-1 basis-48 max-sm:basis-36 items-center gap-1">
					<div className="relative min-w-0 flex-1">
						<label htmlFor={searchInputId} className="sr-only">
							{t("searchLabel")}
						</label>
						<SearchIcon
							aria-hidden
							className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
						/>
						<SearchInput
							id={searchInputId}
							value={searchValue}
							onChange={(e) =>
								onSearchValueChange(e.target.value)
							}
							placeholder={t("searchLabel")}
							title={t("searchPlaceholder")}
							className="h-8 border-transparent bg-foreground/[.04] pl-8 shadow-none md:text-[0.8125rem]"
						/>
					</div>
					{onOpenAiSearch && (
						<Tooltip>
							<TooltipTrigger asChild>
								<Button
									type="button"
									variant="ghost"
									size="icon"
									className="size-8 shrink-0"
									aria-label="Search with AI"
									onClick={() =>
										onOpenAiSearch(searchValue.trim())
									}
								>
									<SparklesIcon
										aria-hidden
										className="size-4"
									/>
								</Button>
							</TooltipTrigger>
							<TooltipContent>
								AI search — opens a chat with your search text
								to find the work item
							</TooltipContent>
						</Tooltip>
					)}
				</div>
				<Button
					type="button"
					variant="ghost"
					size="sm"
					aria-expanded={moreExpanded}
					aria-controls={moreId}
					onClick={onToggleMore}
					className="h-7 shrink-0 px-2 text-muted-foreground text-xs hover:text-foreground"
				>
					<ListFilterIcon aria-hidden className="size-3.5" />
					{t(moreExpanded ? "fewerFilters" : "moreFilters")}
					{moreCount > 0 && (
						<Badge
							variant="secondary"
							className="ml-1.5 rounded-sm px-1 font-normal tabular-nums"
						>
							{moreCount}
						</Badge>
					)}
					<ChevronDownIcon
						aria-hidden
						className={cn(
							"ml-1 size-3.5 transition-transform",
							moreExpanded && "rotate-180",
						)}
					/>
				</Button>
				<div
					data-testid="roadmap-results-row"
					className="ml-auto flex flex-wrap items-center justify-between gap-x-5 gap-y-1 max-sm:w-full"
				>
					<div className="flex flex-wrap items-center gap-x-3">
						<ResultCount
							lanesCount={lanesCount}
							totalCount={totalCount}
							filteredCount={filteredCount}
							hasActiveFilters={hasActiveFilters}
							hiddenMatchCount={hiddenMatchCount}
							bodyMatchCount={bodyMatchCount}
							bodyMatchesShown={bodyMatchesShown}
							onToggleBodyMatches={onToggleBodyMatches}
							onShowHidden={onShowHidden}
						/>
					</div>
					<div className="ml-auto flex flex-wrap items-center gap-1">
						{trailing}
					</div>
				</div>
			</div>

			{moreExpanded && (
				<div
					id={moreId}
					className="flex flex-wrap items-center gap-2 border-border/50 border-t pt-2 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-top-1"
				>
					<RoadmapFiltersPanel
						tier="primary"
						filters={filters}
						onChange={onFiltersChange}
						initiativesEnabled={initiativesEnabled}
					/>
					<RoadmapFiltersPanel
						tier="more"
						filters={filters}
						onChange={onFiltersChange}
						tagOptions={tagOptions}
						categoryFacets={categoryFacets}
						initiativesEnabled={initiativesEnabled}
						pmStatusOptions={pmStatusOptions}
					/>
				</div>
			)}

			{/* Active chips */}
			<RoadmapFilterChips
				filters={filters}
				onRemoveFilter={onRemoveFilter}
				onClearAll={onClearAll}
			/>
		</div>
	);
}
