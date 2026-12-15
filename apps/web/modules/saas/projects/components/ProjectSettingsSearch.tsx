"use client";

import {
	PROJECT_SETTINGS_SEARCH_MAX_QUERY_LENGTH,
	type SettingsTab,
} from "@repo/config/project-settings";
import { orpcClient } from "@shared/lib/orpc-client";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { Input } from "@ui/components/input";
import { Label } from "@ui/components/label";
import { ArrowRightIcon, SearchIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

type Props = {
	projectId: string;
	organizationId: string;
	getNavigationRevision: () => number;
	onOpenSection: (sectionId: SettingsTab) => boolean;
};

export function ProjectSettingsSearch({
	projectId,
	organizationId,
	getNavigationRevision,
	onOpenSection,
}: Props) {
	const t = useTranslations("projects.settingsSearch");
	const inputId = useId();
	const [query, setQuery] = useState("");
	const [sectionUnavailable, setSectionUnavailable] = useState(false);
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
	const trimmedQuery = query.trim();
	const showsSubmittedSearch = search.variables === trimmedQuery;
	const results = showsSubmittedSearch ? search.data?.results : undefined;
	const busy = search.isPending || destination.isPending;
	let status = "";
	if (search.isPending) {
		status = t("searching");
	} else if (destination.isPending) {
		status = t("opening");
	} else if (results) {
		status = results.length
			? t("resultCount", { count: results.length })
			: t("noResults");
	}

	return (
		<form
			role="search"
			aria-labelledby={`${inputId}-label`}
			data-onboarding-target="project-settings-search"
			className="min-w-0 space-y-1"
			onSubmit={(event) => {
				event.preventDefault();
				if (!trimmedQuery || busy) {
					return;
				}
				setSectionUnavailable(false);
				destination.reset();
				search.mutate(trimmedQuery);
			}}
		>
			<Label
				className="sr-only"
				id={`${inputId}-label`}
				htmlFor={inputId}
			>
				{t("label")}
			</Label>
			<div className="relative">
				<Input
					id={inputId}
					type="search"
					className="h-9 min-w-0 border-border bg-transparent pr-8 text-base md:text-[0.8125rem] shadow-none"
					value={query}
					maxLength={PROJECT_SETTINGS_SEARCH_MAX_QUERY_LENGTH}
					placeholder={t("shortLabel")}
					title={t("placeholder")}
					onChange={(event) => {
						const nextQuery = event.target.value;
						setQuery(nextQuery);
						if (nextQuery.trim() !== trimmedQuery) {
							destination.reset();
							setSectionUnavailable(false);
						}
					}}
				/>
				<Button
					type="submit"
					variant="ghost"
					className="absolute right-0 top-0.5 size-8 p-0"
					disabled={!trimmedQuery || busy}
				>
					<SearchIcon className="size-3.5" aria-hidden />
					<span className="sr-only">{t("submit")}</span>
				</Button>
			</div>
			<span
				aria-live="polite"
				aria-atomic="true"
				className="text-sm text-muted-foreground"
			>
				{status}
			</span>
			{showsSubmittedSearch && search.isError && (
				<p role="alert" className="text-sm text-destructive">
					{t("unavailable")}
				</p>
			)}
			{(destination.isError || sectionUnavailable) && (
				<p role="alert" className="text-sm text-destructive">
					{t("destinationUnavailable")}
				</p>
			)}
			{results && results.length > 0 && (
				<ul
					aria-label={t("results")}
					className="divide-y overflow-hidden rounded-md border bg-card"
				>
					{results.map(({ id, label }) => (
						<li key={id}>
							<Button
								type="button"
								variant="ghost"
								className="h-auto w-full justify-between rounded-none whitespace-normal px-3 py-2 text-left focus-visible:ring-inset"
								aria-label={`${label}, ${t("location")}`}
								aria-disabled={busy}
								onClick={() => {
									if (busy) {
										return;
									}
									const revision = getNavigationRevision();
									setSectionUnavailable(false);
									destination.mutate(id, {
										onSuccess: () => {
											if (
												getNavigationRevision() ===
												revision
											) {
												setSectionUnavailable(
													!onOpenSection(id),
												);
											}
										},
									});
								}}
							>
								<span>
									<span className="block font-medium">
										{label}
									</span>
									<span className="block text-xs text-muted-foreground">
										{t("location")}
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
