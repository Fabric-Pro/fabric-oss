"use client";

import { categoryTagValue, parseCategoryTag } from "@repo/utils/story-category";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { useStoryCategories } from "../../hooks/useStoryCategories";
import {
	activeMoreFilterCount,
	type RoadmapFilters,
} from "../../lib/roadmap-filters";
import type { RoadmapCategoryFacet } from "./RoadmapFiltersPanel";
import { RoadmapFilterToolbarView } from "./RoadmapFilterToolbarView";

// The "More filters" disclosure open/closed state persists per browser; the
// active chips stay visible and filter selections live in the URL.
const MORE_FILTERS_STORAGE_KEY = "fabric:roadmap-more-filters-open";

export type RoadmapFilterToolbarProps = {
	filters: RoadmapFilters;
	onFiltersChange: (next: Partial<RoadmapFilters>) => void;
	onClearAll: () => void;
	onRemoveFilter: (key: keyof RoadmapFilters, value?: string) => void;
	totalCount: number;
	filteredCount: number;
	hasActiveFilters: boolean;
	/** HIDDEN (closed) items matching the current view — shown beside the count. */
	hiddenMatchCount?: number;
	bodyMatchCount?: number;
	bodyMatchesShown?: boolean;
	onToggleBodyMatches?: () => void;
	/** Reveal the hidden matches (activates the Show-hidden eye toggle). */
	onShowHidden?: () => void;
	/** Opens the AI search thread seeded with the current search box text. */
	onOpenAiSearch?: (query: string) => void;
	projectId: string;
	organizationId: string | null;
	initiativesEnabled?: boolean;
	lanesCount?: number;
	/** View and sort controls beside the results summary. */
	trailing?: React.ReactNode;
	/** Distinct PM-tool statuses across the loaded work items. */
	pmStatusOptions?: string[];
};

export function RoadmapFilterToolbar({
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
	onOpenAiSearch,
	projectId,
	organizationId,
	initiativesEnabled,
	lanesCount,
	trailing,
	pmStatusOptions,
}: RoadmapFilterToolbarProps) {
	// "More filters" disclosure — defaults collapsed; remembered per browser.
	const [moreExpanded, setMoreExpanded] = useState(false);
	useEffect(() => {
		try {
			const stored = localStorage.getItem(MORE_FILTERS_STORAGE_KEY);
			if (stored !== null) {
				setMoreExpanded(stored === "1");
			}
		} catch {
			// localStorage unavailable (SSR / private mode) — keep default.
		}
	}, []);
	const onToggleMore = useCallback(() => {
		setMoreExpanded((prev) => {
			const next = !prev;
			try {
				localStorage.setItem(
					MORE_FILTERS_STORAGE_KEY,
					next ? "1" : "0",
				);
			} catch {}
			return next;
		});
	}, []);

	// Local state mirrors filters.q so typing feels immediate while we debounce
	// the URL/state write.
	const [searchDraft, setSearchDraft] = useState(filters.q);
	useEffect(() => {
		setSearchDraft(filters.q);
	}, [filters.q]);
	useEffect(() => {
		if (searchDraft === filters.q) {
			return;
		}
		const handle = setTimeout(() => {
			onFiltersChange({ q: searchDraft });
		}, 200);
		return () => clearTimeout(handle);
	}, [searchDraft, filters.q, onFiltersChange]);

	const tagOptionsQuery = useQuery(
		orpc.projects.stories.tags.list.queryOptions({
			input: { projectId, organizationId },
		}),
	);
	const { categories } = useStoryCategories(projectId, organizationId);
	const categoryKeys = new Set(categories.map((c) => c.key));
	// Category values get their own facets; the Tags facet keeps free tags.
	const tagOptions = (tagOptionsQuery.data?.tags ?? []).filter((tag) => {
		const parsed = parseCategoryTag(tag);
		return !parsed || !categoryKeys.has(parsed.key);
	});
	const categoryFacets: RoadmapCategoryFacet[] = categories.map((c) => ({
		key: c.key,
		name: c.name,
		options: c.values.map((v) => ({
			value: categoryTagValue(c.key, v.slug),
			label: v.name,
		})),
	}));

	return (
		<RoadmapFilterToolbarView
			filters={filters}
			onFiltersChange={onFiltersChange}
			onClearAll={onClearAll}
			onRemoveFilter={onRemoveFilter}
			totalCount={totalCount}
			filteredCount={filteredCount}
			hasActiveFilters={hasActiveFilters}
			hiddenMatchCount={hiddenMatchCount}
			bodyMatchCount={bodyMatchCount}
			bodyMatchesShown={bodyMatchesShown}
			onToggleBodyMatches={onToggleBodyMatches}
			onShowHidden={onShowHidden}
			onOpenAiSearch={onOpenAiSearch}
			searchValue={searchDraft}
			onSearchValueChange={setSearchDraft}
			moreExpanded={moreExpanded}
			onToggleMore={onToggleMore}
			moreCount={
				activeMoreFilterCount(filters) +
				[filters.kind, filters.priority, filters.stage].filter(
					(values) => values.length > 0,
				).length
			}
			trailing={trailing}
			lanesCount={lanesCount}
			tagOptions={tagOptions}
			categoryFacets={categoryFacets}
			initiativesEnabled={initiativesEnabled}
			pmStatusOptions={pmStatusOptions}
		/>
	);
}
