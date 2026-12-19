"use client";

import {
	PROJECT_SETTINGS_KEYWORD_ANCHORS,
	PROJECT_SETTINGS_SEARCH_MAX_QUERY_LENGTH,
	type SettingsTab,
} from "@repo/config/project-settings";
import {
	findSearchDestinations,
	matchedKeyword,
	type SearchDestination,
} from "@saas/shared/components/global-search/search-destination";
import { orpcClient } from "@shared/lib/orpc-client";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { Input } from "@ui/components/input";
import { Label } from "@ui/components/label";
import { ArrowRightIcon, SparklesIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useMemo, useState } from "react";

type Props = {
	projectId: string;
	organizationId: string;
	getNavigationRevision: () => number;
	/** Opens a section, scrolled to the card `anchor` names when given. */
	onOpenSection: (sectionId: SettingsTab, anchor?: string) => boolean;
};

const MAX_NAME_MATCHES = 5;

interface SearchRow {
	sectionId: SettingsTab;
	title: string;
	subtitle: string;
	/** Read aloud with commas, where the subtitle shows a middle dot. */
	accessibleName: string;
	anchor?: string;
}

export function ProjectSettingsSearch({
	projectId,
	organizationId,
	getNavigationRevision,
	onOpenSection,
}: Props) {
	const t = useTranslations("projects.settingsSearch");
	const inputId = useId();
	const [query, setQuery] = useState("");
	// Load the searchable list on first use, not on every settings visit.
	const [used, setUsed] = useState(false);
	const [sectionUnavailable, setSectionUnavailable] = useState(false);
	const catalog = useQuery(
		orpc.projects.listSearchableSettings.queryOptions({
			input: { projectId, organizationId },
			enabled: used,
			retry: false,
			staleTime: 60_000,
		}),
	);
	const search = useMutation({
		mutationFn: (text: string) =>
			orpcClient.projects.searchSettings({
				projectId,
				organizationId,
				query: text,
			}),
	});
	const destination = useMutation({
		mutationFn: (sectionId: SettingsTab) =>
			orpcClient.projects.checkSettingsDestination({
				projectId,
				organizationId,
				sectionId,
			}),
	});
	// On this page a destination leads to its section, so `href` holds the
	// section id. Descriptions are left out: a section only its prose
	// mentions is a weak match, and AI answers that query better.
	const sections = catalog.data?.sections;
	const destinations = useMemo(
		() =>
			(sections ?? []).map(
				(section): SearchDestination => ({
					title: section.label,
					keywords: section.keywords,
					href: section.id,
				}),
			),
		[sections],
	);
	const trimmedQuery = query.trim();
	const showsSubmittedSearch = search.variables === trimmedQuery;
	// Matched by name or by what a section holds, the way global search does;
	// as many as AI returns, so a short query leaves the sections in view.
	const nameMatches: SearchRow[] =
		trimmedQuery && catalog.isSuccess
			? findSearchDestinations(destinations, trimmedQuery)
					.slice(0, MAX_NAME_MATCHES)
					.flatMap((match) => {
						const section = sections?.find(
							({ id }) => id === match.href,
						);
						if (!section) {
							return [];
						}
						const { id, label } = section;
						const keyword = matchedKeyword(match, trimmedQuery);
						return [
							{
								sectionId: id,
								title: keyword ? capitalize(keyword) : label,
								subtitle: keyword
									? `${label} · ${t("location")}`
									: t("location"),
								accessibleName: keyword
									? `${capitalize(keyword)}, ${label}, ${t("location")}`
									: `${label}, ${t("location")}`,
								anchor: keyword
									? PROJECT_SETTINGS_KEYWORD_ANCHORS[id]?.[
											keyword
										]
									: undefined,
							},
						];
					})
			: [];
	// AI answers only a query no setting matches by name, including one sent
	// before the list was in.
	const aiAnswers = showsSubmittedSearch && nameMatches.length === 0;
	const aiResults = aiAnswers ? search.data?.results : undefined;
	const rows: SearchRow[] = aiResults
		? aiResults.map(({ id, label }) => ({
				sectionId: id,
				title: label,
				subtitle: t("location"),
				accessibleName: `${label}, ${t("location")}`,
			}))
		: nameMatches;
	// Offered whenever no setting matches by name, the list still loading or
	// failed included, so AI can be asked again after it fails or finds
	// nothing.
	const offersAi = Boolean(trimmedQuery) && nameMatches.length === 0;
	// An answer still coming for an earlier query blocks neither a new
	// question nor opening what the current query matches.
	const aiSearching = search.isPending && aiAnswers;
	const opening = destination.isPending;
	let status = "";
	if (aiSearching) {
		status = t("searching");
	} else if (opening) {
		status = t("opening");
	} else if (aiResults) {
		status = aiResults.length
			? t("resultCount", { count: aiResults.length })
			: t("noResults");
	} else if (aiAnswers && search.isError) {
		// The alert below says AI search is unavailable.
		status = "";
	} else if (trimmedQuery && catalog.isSuccess) {
		status = nameMatches.length
			? t("resultCount", { count: nameMatches.length })
			: t("noMatches");
	} else if (trimmedQuery && catalog.isLoading) {
		status = t("loadingSettings");
	}

	const askAi = () => {
		if (!trimmedQuery || aiSearching || opening) {
			return;
		}
		setSectionUnavailable(false);
		destination.reset();
		search.mutate(trimmedQuery);
	};

	const openRow = ({ sectionId, anchor }: SearchRow) => {
		if (opening) {
			return;
		}
		const revision = getNavigationRevision();
		setSectionUnavailable(false);
		destination.mutate(sectionId, {
			onSuccess: () => {
				if (getNavigationRevision() === revision) {
					setSectionUnavailable(!onOpenSection(sectionId, anchor));
				}
			},
		});
	};

	return (
		<form
			role="search"
			aria-labelledby={`${inputId}-label`}
			data-onboarding-target="project-settings-search"
			className="min-w-0 space-y-1"
			onSubmit={(event) => {
				event.preventDefault();
				// Enter opens the top match; with none, or before the list
				// is in, it asks AI.
				if (nameMatches[0]) {
					openRow(nameMatches[0]);
				} else {
					askAi();
				}
			}}
		>
			<Label
				className="sr-only"
				id={`${inputId}-label`}
				htmlFor={inputId}
			>
				{t("label")}
			</Label>
			<Input
				id={inputId}
				type="search"
				className="h-9 min-w-0 border-border bg-transparent text-base md:text-[0.8125rem] shadow-none"
				value={query}
				maxLength={PROJECT_SETTINGS_SEARCH_MAX_QUERY_LENGTH}
				placeholder={t("shortLabel")}
				title={t("placeholder")}
				onFocus={() => setUsed(true)}
				onChange={(event) => {
					const nextQuery = event.target.value;
					setQuery(nextQuery);
					if (nextQuery.trim() !== trimmedQuery) {
						destination.reset();
						setSectionUnavailable(false);
					}
				}}
			/>
			<span
				aria-live="polite"
				aria-atomic="true"
				className="text-sm text-muted-foreground"
			>
				{status}
			</span>
			{offersAi && (
				<Button
					type="button"
					variant="outline"
					size="sm"
					className="w-full"
					aria-disabled={aiSearching || opening}
					onClick={askAi}
				>
					<SparklesIcon aria-hidden="true" />
					{t("submit")}
				</Button>
			)}
			{aiAnswers && search.isError && (
				<p role="alert" className="text-sm text-destructive">
					{t("unavailable")}
				</p>
			)}
			{(destination.isError || sectionUnavailable) && (
				<p role="alert" className="text-sm text-destructive">
					{t("destinationUnavailable")}
				</p>
			)}
			{rows.length > 0 && (
				<ul
					aria-label={t("results")}
					className="divide-y overflow-hidden rounded-md border bg-card"
				>
					{rows.map((row) => (
						<li key={`${row.sectionId}:${row.title}`}>
							<Button
								type="button"
								variant="ghost"
								className="h-auto w-full justify-between rounded-none whitespace-normal px-3 py-2 text-left focus-visible:ring-inset"
								aria-label={row.accessibleName}
								aria-disabled={opening}
								onClick={() => openRow(row)}
							>
								<span>
									<span className="block font-medium">
										{row.title}
									</span>
									<span className="block text-xs text-muted-foreground">
										{row.subtitle}
									</span>
								</span>
								<ArrowRightIcon aria-hidden="true" />
							</Button>
						</li>
					))}
				</ul>
			)}
		</form>
	);
}

function capitalize(text: string) {
	return text.charAt(0).toUpperCase() + text.slice(1);
}
