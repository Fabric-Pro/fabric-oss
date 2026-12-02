"use client";

import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { useSettledValue } from "@saas/projects/hooks/use-settled-value";
import {
	buildProjectSettingsRoute,
	buildStoryDetailsRoute,
} from "@saas/projects/lib/stories/routes";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import {
	Command,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "@ui/components/command";
import { Dialog, DialogContent, DialogTitle } from "@ui/components/dialog";
import { cn } from "@ui/lib";
import {
	ArrowUpRightIcon,
	SearchIcon,
	SettingsIcon,
	TicketIcon,
} from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
	createContext,
	type PropsWithChildren,
	type RefObject,
	useCallback,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";
import {
	findSearchDestinations,
	projectIdForPath,
	type SearchDestination,
} from "./search-destination";

const MAX_QUERY_LENGTH = 500;
const SEARCH_DELAY_MS = 250;

type SearchControls = {
	open: boolean;
	openSearch: (trigger?: HTMLElement) => void;
	closeSearch: () => void;
	searchInput: RefObject<HTMLInputElement | null>;
	restoreFocus: RefObject<HTMLElement | null>;
};

const SearchContext = createContext<SearchControls | null>(null);

function isSearchShortcut(event: KeyboardEvent) {
	return (
		event.key.toLowerCase() === "k" &&
		(event.metaKey || event.ctrlKey) &&
		!event.altKey &&
		!event.shiftKey &&
		!event.isComposing
	);
}

export function GlobalSearchProvider({ children }: PropsWithChildren) {
	const [open, setOpen] = useState(false);
	const searchInput = useRef<HTMLInputElement | null>(null);
	const restoreFocus = useRef<HTMLElement | null>(null);
	const openSearch = useCallback((trigger?: HTMLElement) => {
		restoreFocus.current =
			trigger ??
			(document.activeElement instanceof HTMLElement
				? document.activeElement
				: null);
		setOpen(true);
	}, []);

	useEffect(() => {
		const handleKeyDown = (event: KeyboardEvent) => {
			if (!isSearchShortcut(event)) {
				return;
			}
			event.preventDefault();
			if (open) {
				searchInput.current?.focus();
			} else if (!event.repeat) {
				openSearch();
			}
		};
		window.addEventListener("keydown", handleKeyDown, true);
		return () => window.removeEventListener("keydown", handleKeyDown, true);
	}, [open, openSearch]);

	return (
		<SearchContext.Provider
			value={{
				open,
				openSearch,
				closeSearch: () => setOpen(false),
				searchInput,
				restoreFocus,
			}}
		>
			{children}
		</SearchContext.Provider>
	);
}

export function GlobalSearchTrigger({
	compact = false,
	className,
	onboardingTarget,
}: {
	compact?: boolean;
	className?: string;
	onboardingTarget?: string;
}) {
	const controls = useContext(SearchContext);
	const t = useTranslations("globalSearch");
	if (!controls) {
		return null;
	}
	return (
		<Button
			type="button"
			variant="outline"
			size={compact ? "icon" : "sm"}
			className={cn("shrink-0 gap-2", className)}
			aria-haspopup="dialog"
			aria-label={t("trigger")}
			aria-keyshortcuts="Meta+K Control+K"
			data-onboarding-target={onboardingTarget}
			title={t("trigger")}
			onClick={(event) => controls.openSearch(event.currentTarget)}
		>
			<SearchIcon className="size-4" aria-hidden="true" />
			{!compact && <span>{t("trigger")}</span>}
			{!compact && (
				<kbd className="ml-auto text-xs text-muted-foreground">
					⌘/Ctrl K
				</kbd>
			)}
		</Button>
	);
}

export function GlobalSearchDialog({
	navigation,
	settings,
}: {
	navigation: readonly SearchDestination[];
	settings: readonly SearchDestination[];
}) {
	const controls = useContext(SearchContext);
	if (!controls) {
		return null;
	}
	return (
		<Dialog
			open={controls.open}
			onOpenChange={(open) => {
				if (!open) {
					controls.closeSearch();
				}
			}}
		>
			{controls.open && (
				<SearchDialogContent
					navigation={navigation}
					settings={settings}
					controls={controls}
				/>
			)}
		</Dialog>
	);
}

function SearchDialogContent({
	navigation,
	settings,
	controls,
}: {
	navigation: readonly SearchDestination[];
	settings: readonly SearchDestination[];
	controls: SearchControls;
}) {
	const t = useTranslations("globalSearch");
	const pathname = usePathname();
	const router = useRouter();
	const { basePath, organizationId, isResolvingOrganization } =
		useOrganizationContext();
	const currentProjectId = projectIdForPath(pathname, basePath);
	const [input, setInput] = useState("");
	const query = input.trim();
	const settledQuery = useSettledValue(query, SEARCH_DELAY_MS);
	const canSearchProjects =
		Boolean(organizationId) && !isResolvingOrganization;
	const remoteEnabled = canSearchProjects && Boolean(query);
	const projectSettings = useQuery(
		orpc.projects.listSearchableSettings.queryOptions({
			input: {
				organizationId: organizationId ?? "",
				projectId: currentProjectId ?? "",
			},
			enabled: canSearchProjects && Boolean(currentProjectId),
			retry: false,
			gcTime: 0,
		}),
	);
	const roadmapItems = useQuery(
		orpc.projects.globalSearch.queryOptions({
			input: { organizationId, currentProjectId, query: settledQuery },
			enabled: remoteEnabled && settledQuery === query,
			retry: false,
			gcTime: 0,
		}),
	);
	const isLoadingProjectDestinations =
		Boolean(currentProjectId) &&
		(isResolvingOrganization ||
			(canSearchProjects && projectSettings.isPending));
	const isLoadingRoadmap =
		Boolean(query) &&
		(isResolvingOrganization ||
			(remoteEnabled &&
				(settledQuery !== query || roadmapItems.isPending)));
	const isSearching = isLoadingProjectDestinations || isLoadingRoadmap;

	const project =
		currentProjectId &&
		projectSettings.isSuccess &&
		!isResolvingOrganization
			? projectSettings.data
			: undefined;
	const projectNavigation: SearchDestination[] =
		currentProjectId && project?.roadmapVisible
			? [
					{
						title: t("roadmap"),
						description: t("roadmapKeywords"),
						scopeName: project.projectName,
						href: `${basePath}/projects/${currentProjectId}?tab=stories`,
					},
				]
			: [];
	const destinations = [...projectNavigation, ...navigation];
	const navigationResults = query
		? findSearchDestinations(destinations, query)
		: destinations.slice(0, 4);
	const projectDestinations: SearchDestination[] =
		currentProjectId && project
			? project.sections.map((section) => ({
					title: section.label,
					description: section.description,
					scope: "project",
					scopeName: project.projectName,
					href: `${buildProjectSettingsRoute(basePath, currentProjectId)}&settingsTab=${section.id}`,
				}))
			: [];
	const settingsResults = findSearchDestinations(
		[...settings, ...projectDestinations],
		query,
	);
	const resultRows =
		remoteEnabled && settledQuery === query && roadmapItems.isSuccess
			? roadmapItems.data.results
			: [];
	const roadmapError =
		remoteEnabled && settledQuery === query && roadmapItems.isError;
	const exactTicketQuery = /^#?\d+$/.test(query);

	const navigationGroup = {
		id: "navigation",
		label: t("navigation"),
		options: navigationResults.map(({ title, href, scopeName }) => ({
			title,
			href,
			Icon: ArrowUpRightIcon,
			subtitle: scopeName,
		})),
	};
	const settingsGroup = {
		id: "settings",
		label: t("settings"),
		options: settingsResults.map(({ title, href, scope, scopeName }) => ({
			title,
			href,
			Icon: SettingsIcon,
			subtitle: [scope ? t(scope) : undefined, scopeName]
				.filter(Boolean)
				.join(" · "),
		})),
	};
	const roadmapGroup = {
		id: "roadmap",
		label: t("roadmapItems"),
		options: resultRows.map((result) => {
			const identifier = result.ticketNumber
				? `#${result.ticketNumber}`
				: result.identifier;
			return {
				title: result.title,
				href: buildStoryDetailsRoute(
					basePath,
					result.projectId,
					result.id,
				),
				Icon: TicketIcon,
				subtitle: [identifier, result.projectName]
					.filter(Boolean)
					.join(" · "),
			};
		}),
	};
	// Show each group only once the groups that can precede it have settled.
	const destinationGroups = [navigationGroup, settingsGroup];
	const groups = exactTicketQuery
		? [
				roadmapGroup,
				...(isLoadingProjectDestinations || isLoadingRoadmap
					? []
					: destinationGroups),
			]
		: isLoadingProjectDestinations
			? []
			: [...destinationGroups, roadmapGroup];
	const hasResults = groups.some(({ options }) => options.length > 0);
	const select = (href: string) => {
		controls.closeSearch();
		router.push(href);
	};

	return (
		<DialogContent
			className="top-[min(15dvh,6rem)] w-[calc(100%_-_2rem)] max-w-xl translate-y-0 animate-none! gap-0 overflow-hidden p-0 pr-12"
			aria-describedby={undefined}
			onOpenAutoFocus={(event) => {
				event.preventDefault();
				controls.searchInput.current?.focus();
			}}
			onCloseAutoFocus={(event) => {
				event.preventDefault();
				if (controls.restoreFocus.current?.isConnected) {
					controls.restoreFocus.current.focus();
				}
			}}
		>
			<DialogTitle className="sr-only">{t("trigger")}</DialogTitle>
			<Command label={t("input")} shouldFilter={false} loop>
				<CommandInput
					ref={controls.searchInput}
					value={input}
					onValueChange={setInput}
					maxLength={MAX_QUERY_LENGTH}
					placeholder={t("input")}
				/>
				<CommandList
					label={t("results")}
					className="max-h-[min(50dvh,24rem)] px-1 [scrollbar-gutter:stable]"
				>
					{groups.map(({ id, label, options }) =>
						options.length > 0 ? (
							<CommandGroup key={id} heading={label}>
								{options.map(
									({ title, href, Icon, subtitle }) => (
										<CommandItem
											key={href}
											value={`${id}:${href}`}
											onSelect={() => select(href)}
										>
											<Icon aria-hidden="true" />
											<span className="min-w-0">
												<span className="block truncate">
													{title}
												</span>
												{subtitle && (
													<span className="block truncate text-xs text-muted-foreground">
														{subtitle}
													</span>
												)}
											</span>
										</CommandItem>
									),
								)}
							</CommandGroup>
						) : null,
					)}
				</CommandList>
			</Command>
			{(isSearching || query) && (roadmapError || !hasResults) && (
				<output className="px-4 py-5 text-sm text-muted-foreground">
					{roadmapError
						? t("unavailable")
						: isSearching
							? t("searching")
							: t("empty")}
				</output>
			)}
		</DialogContent>
	);
}
