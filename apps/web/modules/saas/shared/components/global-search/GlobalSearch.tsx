"use client";

import {
	PROJECT_SETTINGS_KEYWORD_ANCHORS,
	type SettingsTab,
} from "@repo/config/project-settings";
import { useOptionalFabricAgentLauncher } from "@saas/agents/components/FabricAgentLauncher";
import { useSession } from "@saas/auth/hooks/use-session";
import { useGsRuntimeGates } from "@saas/get-started/lib/use-gs-runtime-gates";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { useSearchReadinessActions } from "@saas/projects/components/readiness/use-search-readiness-actions";
import { useSettledValue } from "@saas/projects/hooks/use-settled-value";
import {
	isProjectTabFeatureEnabled,
	resolveProjectTabs,
	useProjectTabGates,
} from "@saas/projects/lib/project-tab-preferences";
import { tabs as projectTabs } from "@saas/projects/lib/project-tabs";
import {
	buildProjectSettingsRoute,
	buildRoadmapAiSearchRoute,
	buildStoryDetailsRoute,
} from "@saas/projects/lib/stories/routes";
import { SparklesIcon } from "@saas/shared/components/icons/SparklesIcon";
import { useSearchTimeActions } from "@saas/time-tracking/components/SearchTimeActions";
import { orpcClient } from "@shared/lib/orpc-client";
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
	ClockIcon,
	EyeIcon,
	FileTextIcon,
	FolderIcon,
	HistoryIcon,
	ListChecksIcon,
	ListFilterIcon,
	SearchIcon,
	SettingsIcon,
	TicketIcon,
	XIcon,
} from "lucide-react";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import {
	createContext,
	type PropsWithChildren,
	type KeyboardEvent as ReactKeyboardEvent,
	type RefObject,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { contentSnippet, sourceTypeLabel } from "./content-snippet";
import { readRecentLocations, recordRecentLocation } from "./recent-locations";
import {
	mergeDestinations,
	registrySearchDestinations,
} from "./registry-search";
import { limitRoadmapMatches } from "./roadmap-limit";
import {
	type SearchGroup,
	type SearchOption,
	SearchResultRow,
} from "./SearchResultRow";
import {
	destinationHref,
	findSearchDestinations,
	matchedKeyword,
	orderProjectGroups,
	projectIdForPath,
	projectSearchDestinations,
	type SearchDestination,
	type SearchMatch,
	searchScore,
} from "./search-destination";
import { usePendingNavigation } from "./use-pending-navigation";
import { useRecentLocations } from "./use-recent-locations";

const MAX_QUERY_LENGTH = 500;
const SEARCH_DELAY_MS = 250;
const MAX_NUMBERED = 9;
const MAX_PROJECT_PAGE_GROUPS = 5;

const subscribeToNothing = () => () => {};

/** The platform's shortcut modifier; the server render assumes Ctrl. */
function useModifierLabel() {
	const isMac = useSyncExternalStore(
		subscribeToNothing,
		() => navigator.platform?.toLowerCase().includes("mac") ?? false,
		() => false,
	);
	return isMac ? "⌘" : "Ctrl+";
}

/** Rows the every-project page and settings groups show; typing more narrows them. */
const GROUP_LIMIT = 8;

function capitalize(text: string) {
	return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A project anchored as the search scope, tied to its organization. */
interface SearchScope {
	projectId: string;
	organizationId: string;
	name?: string;
}

type SearchControls = {
	open: boolean;
	openSearch: (trigger?: HTMLElement) => void;
	closeSearch: () => void;
	searchInput: RefObject<HTMLInputElement | null>;
	restoreFocus: RefObject<HTMLElement | null>;
};

const SearchContext = createContext<SearchControls | null>(null);

function isShortcut(event: KeyboardEvent, key: string) {
	return (
		typeof event.key === "string" &&
		event.key.toLowerCase() === key &&
		(event.metaKey || event.ctrlKey) &&
		!event.altKey &&
		!event.shiftKey &&
		!event.isComposing
	);
}

/**
 * Whether a full-screen coach-mark owns the page. The onboarding spotlight
 * marks the app, every other child of `body`, inert while it is open: search
 * opened then would render under its veil, and Escape would close the tour,
 * not search. Only the app's own content counts, so an unrelated inert
 * element elsewhere in `body` leaves the shortcut working.
 */
function isAppContentInert() {
	for (
		let element = document.getElementById("main-content");
		element;
		element = element.parentElement
	) {
		if (element.inert) {
			return true;
		}
	}
	return false;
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
			if (!isShortcut(event, "k")) {
				return;
			}
			event.preventDefault();
			if (open) {
				searchInput.current?.focus();
			} else if (!event.repeat && !isAppContentInert()) {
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
	sidebar = false,
	className,
	onboardingTarget,
}: {
	compact?: boolean;
	sidebar?: boolean;
	className?: string;
	onboardingTarget?: string;
}) {
	const controls = useContext(SearchContext);
	const t = useTranslations("globalSearch");
	const modifierLabel = useModifierLabel();
	if (!controls) {
		return null;
	}
	return (
		<Button
			type="button"
			variant={sidebar ? "ghost" : "outline"}
			size={compact ? "icon" : "sm"}
			className={cn("shrink-0 gap-2", className)}
			aria-haspopup="dialog"
			aria-label={t("trigger")}
			aria-keyshortcuts="Meta+K Control+K"
			data-onboarding-target={onboardingTarget}
			title={compact ? t("trigger") : undefined}
			onClick={(event) => controls.openSearch(event.currentTarget)}
		>
			<SearchIcon className="size-4" aria-hidden="true" />
			{!compact && <span>{t("trigger")}</span>}
			{!compact && (
				<span aria-hidden="true" className="ml-auto">
					<kbd className="text-xs text-muted-foreground">
						{modifierLabel}K
					</kbd>
				</span>
			)}
		</Button>
	);
}

export function GlobalSearchDialog({
	allowWorkspace = true,
	navigation,
	settings,
}: {
	allowWorkspace?: boolean;
	navigation: readonly SearchDestination[];
	settings: readonly SearchDestination[];
}) {
	const controls = useContext(SearchContext);
	const pathname = usePathname();
	const userId = useSession().user?.id;
	useEffect(() => {
		if (userId) {
			recordRecentLocation(userId, pathname + window.location.search);
		}
	}, [userId, pathname]);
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
					allowWorkspace={allowWorkspace}
					navigation={navigation}
					settings={settings}
					controls={controls}
					userId={userId}
				/>
			)}
		</Dialog>
	);
}

function SearchDialogContent({
	allowWorkspace,
	navigation: shellNavigation,
	settings: shellSettings,
	controls,
	userId,
}: {
	navigation: readonly SearchDestination[];
	settings: readonly SearchDestination[];
	allowWorkspace: boolean;
	controls: SearchControls;
	userId: string | undefined;
}) {
	const t = useTranslations("globalSearch");
	const pathname = usePathname();
	const { pendingHref, navigate } = usePendingNavigation(
		controls.closeSearch,
	);
	const { basePath, organizationId, isResolvingOrganization, isOrgContext } =
		useOrganizationContext();
	const { user } = useSession();
	const gsGates = useGsRuntimeGates();
	// Pages and settings from the Get Started registry, which CI keeps in step
	// with the sidebar, project tabs and settings pages, join the shell's own.
	const registry = useMemo(
		() =>
			registrySearchDestinations({
				basePath,
				gates: gsGates,
				isAdmin: user?.role === "admin",
				isOrgContext: Boolean(isOrgContext),
			}),
		[basePath, gsGates, user?.role, isOrgContext],
	);
	const navigation = useMemo(
		() =>
			mergeDestinations(
				shellNavigation,
				allowWorkspace ? registry.navigation : [],
			),
		[shellNavigation, allowWorkspace, registry.navigation],
	);
	const settings = useMemo(
		() =>
			mergeDestinations(
				shellSettings,
				allowWorkspace ? registry.settings : [],
			),
		[shellSettings, allowWorkspace, registry.settings],
	);
	const tabGates = useProjectTabGates();
	const currentProjectId = projectIdForPath(pathname, basePath);
	const [input, setInput] = useState("");
	const [recentHrefs] = useState(() =>
		userId ? readRecentLocations(userId) : [],
	);
	// `undefined` until the user changes it: search starts in the project the
	// user is in.
	const [chosenScope, setChosenScope] = useState<SearchScope | null>();
	const [scopeHighlighted, setScopeHighlighted] = useState(false);
	const [includeHidden, setIncludeHidden] = useState(false);
	const isMac = navigator.platform?.toLowerCase().includes("mac") ?? false;
	const query = input.trim();
	const settledQuery = useSettledValue(query, SEARCH_DELAY_MS);
	const canSearchProjects =
		Boolean(organizationId) && !isResolvingOrganization;
	const candidateScope =
		chosenScope === undefined
			? currentProjectId && organizationId
				? { projectId: currentProjectId, organizationId }
				: null
			: chosenScope;
	// A scope from another organization stops applying once it changes.
	const scope =
		canSearchProjects && candidateScope?.organizationId === organizationId
			? candidateScope
			: null;
	const scopeProjectId = scope?.projectId;
	const remoteEnabled = canSearchProjects && Boolean(query);
	const projectSettings = useQuery(
		orpc.projects.listSearchableSettings.queryOptions({
			input: {
				organizationId: organizationId ?? "",
				projectId: scopeProjectId ?? "",
			},
			enabled: canSearchProjects && Boolean(scopeProjectId),
			retry: false,
			gcTime: 0,
		}),
	);
	const searchDestinations = useQuery(
		orpc.projects.listSearchDestinations.queryOptions({
			input: { organizationId: organizationId ?? null },
			enabled: canSearchProjects && !scopeProjectId,
			retry: false,
			staleTime: 60_000,
		}),
	);
	const roadmapItems = useQuery(
		orpc.projects.globalSearch.queryOptions({
			input: {
				organizationId,
				currentProjectId,
				scopeProjectId,
				includeHidden,
				query: settledQuery,
			},
			enabled: remoteEnabled && settledQuery === query,
			retry: false,
			gcTime: 0,
		}),
	);
	const project =
		scopeProjectId && projectSettings.isSuccess
			? projectSettings.data
			: undefined;
	// The tabs the project tab bar shows this viewer.
	const visibleTabs = project?.tabs
		? resolveProjectTabs(projectTabs, {
				config: project.tabs.config,
				prefs: project.tabs.prefs,
				gates: {
					publishingSuiteEnabled: project.tabs.publishingSuiteEnabled,
				},
			})
		: [];
	// Content results are documents, so a hidden Documents tab hides them.
	const searchesContent =
		remoteEnabled &&
		Boolean(scopeProjectId) &&
		visibleTabs.some(({ id }) => id === "documents");
	const contentItems = useQuery(
		orpc.projects.searchContent.queryOptions({
			input: {
				projectId: scopeProjectId ?? "",
				organizationId: organizationId ?? null,
				query: settledQuery,
			},
			enabled: searchesContent && settledQuery === query,
			retry: false,
			gcTime: 0,
		}),
	);
	// A readiness action opens a project's page or window, so only a search
	// scoped to that project offers it. Read as soon as the scope applies, and
	// waited for like the project's pages, so nothing shifts when it arrives.
	const readiness = useSearchReadinessActions({
		projectId: scopeProjectId,
		projectBasePath: `${basePath}/projects/${scopeProjectId}`,
		projectName: project?.projectName,
		reachableTabIds: new Set(visibleTabs.map(({ id }) => id)),
		enabled: canSearchProjects,
	});
	const isLoadingProjectDestinations =
		Boolean(scopeProjectId) &&
		(projectSettings.isPending || readiness.isLoading);
	const isLoadingRoadmap =
		Boolean(query) &&
		(isResolvingOrganization ||
			(remoteEnabled &&
				(settledQuery !== query || roadmapItems.isPending)));
	const isLoadingContent = searchesContent && contentItems.isPending;
	const isSearching =
		isLoadingProjectDestinations || isLoadingRoadmap || isLoadingContent;

	const scopeName = scope?.name ?? project?.projectName ?? t("thisProject");
	const projectHref = (tabId: string) =>
		`${basePath}/projects/${scopeProjectId}?tab=${tabId}`;
	const roadmapNavigation: SearchDestination[] =
		scopeProjectId && project?.roadmapVisible
			? [
					{
						title: t("roadmap"),
						description: t("roadmapKeywords"),
						keywords: registry.projectTabs.get("stories")?.keywords,
						scopeName: project.projectName,
						href: projectHref("stories"),
					},
				]
			: [];
	// Every other visible tab. Settings sections are listed as their own
	// results, and Outcomes depends on the project's engagement profile,
	// which this list does not load.
	const tabNavigation: SearchDestination[] =
		scopeProjectId && project
			? visibleTabs
					.filter(
						({ id }) =>
							id !== "stories" &&
							id !== "settings" &&
							id !== "outcomes",
					)
					.map((tab) => ({
						title: tab.label,
						...registry.projectTabs.get(tab.id),
						scopeName: project.projectName,
						href: projectHref(tab.id),
					}))
			: [];
	// A scoped search shows only the scoped project's destinations.
	const destinations = [
		...roadmapNavigation,
		...(scopeProjectId ? [] : navigation),
		...tabNavigation,
	];
	// A project's Settings page itself, beside its sections, so "settings"
	// finds it and not only the organization's and account's.
	const projectSettingsPage = (
		projectId: string,
		projectName: string,
	): SearchDestination => ({
		title: t("settings"),
		description: t("projectSettingsKeywords"),
		scope: "project",
		scopeName: projectName,
		href: buildProjectSettingsRoute(basePath, projectId),
	});
	const projectDestinations: SearchDestination[] =
		scopeProjectId && project
			? [
					projectSettingsPage(scopeProjectId, project.projectName),
					...project.sections.map((section) => ({
						title: section.label,
						description: section.description,
						keywords: section.keywords,
						anchors:
							PROJECT_SETTINGS_KEYWORD_ANCHORS[
								section.id as SettingsTab
							],
						scope: "project" as const,
						scopeName: project.projectName,
						href: `${buildProjectSettingsRoute(basePath, scopeProjectId)}&settingsTab=${section.id}`,
					})),
				]
			: [];
	// Without a scope, every project the user can open is found by its name
	// and a page ("Example settings"). The recent projects' pages and
	// settings are listed in their own groups below, built the same way, so
	// they are left out here.
	const recentPageProjectIds = new Set(
		(roadmapItems.data?.recentProjects ?? [])
			.slice(0, MAX_PROJECT_PAGE_GROUPS)
			.map(({ id }) => id),
	);
	const listedProjects =
		!scopeProjectId && searchDestinations.isSuccess
			? searchDestinations.data.projects
			: [];
	const projectPageOptions = {
		basePath,
		currentProjectId,
		tabLabel: (tabId: string) => {
			if (!isProjectTabFeatureEnabled(tabId, tabGates)) {
				return null;
			}
			const words = registry.projectTabs.get(tabId);
			if (tabId === "stories") {
				return {
					title: t("roadmap"),
					description: t("roadmapKeywords"),
					keywords: words?.keywords,
				};
			}
			const tab = projectTabs.find(({ id }) => id === tabId);
			return tab ? { title: tab.label, ...words } : null;
		},
	};
	const everyProject = projectSearchDestinations(
		listedProjects.filter(({ id }) => !recentPageProjectIds.has(id)),
		projectPageOptions,
	);
	const recentProjectPages = projectSearchDestinations(
		listedProjects.filter(({ id }) => recentPageProjectIds.has(id)),
		projectPageOptions,
	);
	const searchableSettings = scopeProjectId
		? projectDestinations
		: [...settings, ...projectDestinations, ...everyProject.settings];
	// Recents resolve against destinations the user can reach right now, so a
	// page that was deleted or lost its access drops out on its own.
	const reachable = new Map(
		[
			...destinations,
			...navigation,
			...settings,
			...projectDestinations,
		].map((destination) => [destination.href, destination]),
	);
	const recentResults = useRecentLocations({
		// The page on screen is always the newest visit; listing it is noise.
		hrefs: recentHrefs.filter((href) => href.split("?")[0] !== pathname),
		basePath,
		organizationId,
		enabled: canSearchProjects && !query,
		reachable,
	});
	const showRecent = !query && recentResults.length > 0;
	const navigationResults: SearchMatch[] = query
		? findSearchDestinations(
				[...destinations, ...everyProject.pages],
				query,
			).slice(0, GROUP_LIMIT)
		: showRecent
			? []
			: destinations.slice(0, 4);
	const settingsResults = findSearchDestinations(
		searchableSettings,
		query,
	).slice(0, GROUP_LIMIT);
	const remote =
		remoteEnabled && settledQuery === query && roadmapItems.isSuccess
			? roadmapItems.data
			: undefined;
	const resultRows = remote?.results ?? [];
	// Any failed request makes the results incomplete, so say so instead of
	// reporting no matches.
	const searchError =
		(remoteEnabled && settledQuery === query && roadmapItems.isError) ||
		(searchesContent && settledQuery === query && contentItems.isError) ||
		(Boolean(query) && Boolean(scopeProjectId) && projectSettings.isError);
	const exactTicketQuery = /^#?\d+$/.test(query);
	const timeActions = useSearchTimeActions();

	const aliasSubtitle = (
		matchedAlias: string | undefined,
		subtitle: string | undefined,
	) =>
		[
			matchedAlias ? t("aliasMatch", { alias: matchedAlias }) : undefined,
			subtitle,
		]
			.filter(Boolean)
			.join(" · ");
	const recentGroup = {
		id: "recent",
		label: t("recent"),
		options: (showRecent ? recentResults : []).map(
			({ title, href, scope, scopeName }) => ({
				title,
				href,
				Icon: HistoryIcon,
				subtitle: [scope ? t(scope) : undefined, scopeName]
					.filter(Boolean)
					.join(" · "),
			}),
		),
	};
	const navigationOption = (destination: SearchMatch) => {
		const { title, href, scopeName, matchedAlias } = destination;
		const keyword = matchedKeyword(destination, query);
		return {
			title: keyword ? capitalize(keyword) : title,
			href,
			Icon: ArrowUpRightIcon,
			subtitle: aliasSubtitle(
				matchedAlias,
				[keyword ? title : undefined, scopeName]
					.filter(Boolean)
					.join(" · "),
			),
		};
	};
	const navigationGroup = {
		id: "navigation",
		label: t("navigation"),
		options: navigationResults.map(navigationOption),
	};
	// Fabric's own pages, such as Pages or Workspaces, are not project data
	// either, so a scoped search lists them after the project's own results.
	// A page that is also a settings result is listed there only.
	const settingsHrefs = new Set(settings.map(({ href }) => href));
	const outsideScopePagesGroup = {
		id: "outside-scope-pages",
		label: t("outsideScopePages"),
		options: findSearchDestinations(
			navigation.filter(({ href }) => !settingsHrefs.has(href)),
			query,
		).map(navigationOption),
	};
	const settingsOption = (destination: SearchMatch) => {
		const { title, scope, scopeName, matchedAlias } = destination;
		// Found by what the section holds: name that, under its section, and
		// open the card holding it.
		const keyword = matchedKeyword(destination, query);
		return {
			title: keyword ? capitalize(keyword) : title,
			href: destinationHref(destination, keyword),
			Icon: SettingsIcon,
			subtitle: aliasSubtitle(
				matchedAlias,
				[
					keyword ? title : undefined,
					scope ? t(scope) : undefined,
					scopeName,
				]
					.filter(Boolean)
					.join(" · "),
			),
		};
	};
	const settingsGroup = {
		id: "settings",
		label: t("settings"),
		options: settingsResults.map(settingsOption),
	};
	// Organization and account settings are not project data, so a scoped
	// search still lists them, after the project's own settings.
	const outsideScopeSettingsGroup = {
		id: "outside-scope-settings",
		label: t("outsideScopeSettings"),
		options: scopeProjectId
			? findSearchDestinations(settings, query).map(settingsOption)
			: [],
	};
	const workItemOption = (result: (typeof resultRows)[number]) => {
		const identifier = result.ticketNumber
			? `#${result.ticketNumber}`
			: result.identifier;
		return {
			title: result.title,
			href: buildStoryDetailsRoute(basePath, result.projectId, result.id),
			Icon: TicketIcon,
			roadmapProjectId: result.projectId,
			subtitle: [
				identifier,
				result.projectName,
				result.hidden ? t("hidden") : undefined,
			]
				.filter(Boolean)
				.join(" · "),
		};
	};
	const roadmapGroup: SearchGroup = {
		id: "roadmap",
		label: t("roadmapItems"),
		options: resultRows.map(workItemOption),
	};
	const anchorScope = (projectId: string, name: string) => {
		if (!organizationId) {
			return;
		}
		setChosenScope({ projectId, organizationId, name });
		setScopeHighlighted(false);
		setIncludeHidden(false);
		setInput("");
		controls.searchInput.current?.focus();
	};
	const removeScope = () => {
		setChosenScope(null);
		setScopeHighlighted(false);
		setIncludeHidden(false);
		controls.searchInput.current?.focus();
	};
	const projectsGroup: SearchGroup = {
		id: "projects",
		label: t("projects"),
		options: (remote?.projects ?? []).flatMap(({ id, name }) => [
			{
				title: name,
				href: `${basePath}/projects/${id}`,
				Icon: FolderIcon,
				subtitle: t("openProject"),
			},
			{
				title: name,
				href: `scope:${id}`,
				Icon: ListFilterIcon,
				subtitle: t("useAsScope"),
				run: () => anchorScope(id, name),
				keepsOpen: true,
			},
		]),
	};
	// Without a scope, work items group by project, most recently visited
	// project first, and the few most recent projects offer every page and
	// setting any other project offers.
	const recentProjects = remote?.recentProjects ?? [];
	const ownedBy = (projectId: string) => {
		const prefix = `${basePath}/projects/${projectId}?`;
		return ({ href }: SearchDestination) => href.startsWith(prefix);
	};
	const projectGroups = orderProjectGroups(
		recentProjects.map(({ id }) => id),
		resultRows,
	).map(({ projectId, projectName, results }): SearchGroup => {
		const recentIndex = recentProjects.findIndex(
			({ id }) => id === projectId,
		);
		const recent = recentProjects[recentIndex];
		const name = recent?.name ?? projectName ?? "";
		const owned = ownedBy(projectId);
		const pages = findSearchDestinations(
			recentProjectPages.pages.filter(owned),
			query,
		);
		const settingsMatches = findSearchDestinations(
			recentProjectPages.settings.filter(owned),
			query,
		);
		return {
			id: `project:${projectId}`,
			label: name,
			options: [
				...pages.map(navigationOption),
				...settingsMatches.map(
					({ title, href, scopeName, matchedAlias }) => ({
						title,
						href,
						Icon: SettingsIcon,
						subtitle: aliasSubtitle(
							matchedAlias,
							[t("project"), scopeName].join(" · "),
						),
					}),
				),
				...results.map(workItemOption),
			],
		};
	});
	const hiddenGroup: SearchGroup = {
		id: "hidden",
		label: t("hiddenMatches"),
		options:
			remote && remote.hiddenCount > 0 && !includeHidden
				? [
						{
							title: t("showHidden", {
								count: remote.hiddenCount,
							}),
							href: "hidden:include",
							Icon: EyeIcon,
							run: () => setIncludeHidden(true),
							keepsOpen: true,
						},
					]
				: [],
	};
	const needsOrganization =
		Boolean(query) && !organizationId && !isResolvingOrganization;
	const contentRows =
		remoteEnabled &&
		scopeProjectId &&
		settledQuery === query &&
		contentItems.isSuccess
			? contentItems.data.results
			: [];
	const contentGroup: SearchGroup = {
		id: "content",
		label: t("content"),
		options: contentRows.map((result) => ({
			title: result.title,
			href: `${basePath}/projects/${scopeProjectId}/documents/${result.id}`,
			Icon: FileTextIcon,
			subtitle: [sourceTypeLabel(result.sourceType), project?.projectName]
				.filter(Boolean)
				.join(" · "),
			snippet: contentSnippet(result.snippet, query),
		})),
	};
	const searchActions = [
		...(allowWorkspace ? timeActions : []).map(
			({ id, title, keywords, run, opensWindow }) => ({
				match: { title, href: id, description: keywords },
				option: { title, href: id, Icon: ClockIcon, run, opensWindow },
			}),
		),
		...readiness.actions.map(
			({ id, title, keywords, subtitle, run, opensWindow }) => ({
				match: { title, href: id, keywords },
				option: {
					title,
					href: id,
					subtitle,
					Icon: ListChecksIcon,
					run,
					opensWindow,
				},
			}),
		),
	];
	const actionsGroup: SearchGroup = {
		id: "actions",
		label: t("actions"),
		options: findSearchDestinations(
			searchActions.map(({ match }) => match),
			query,
		).flatMap(({ href }) =>
			searchActions
				.filter(({ match }) => match.href === href)
				.map(({ option }) => option),
		),
	};
	// Show each group only once the groups that can precede it have settled.
	// Scoped: the project's pages and settings, Fabric pages, organization
	// and account settings, then roadmap items. Unscoped:
	// matching projects, then each project's destinations by recent visit. A query that names an action,
	// such as "log time", puts the actions first so Enter runs it.
	const phrase = query.trim().toLowerCase();
	const actionNamed = actionsGroup.options.some(({ title }) =>
		title.toLowerCase().includes(phrase),
	);
	const leadingActions = actionNamed ? [actionsGroup] : [];
	const trailingActions = actionNamed ? [] : [actionsGroup];
	// The group holding the best match leads: "Repositories" under a settings
	// section should not wait below a page that only mentions repositories.
	const bestScore = (results: readonly SearchDestination[]) =>
		results[0] ? searchScore(results[0], query) : 0;
	const settingsLead =
		bestScore(settingsResults) > bestScore(navigationResults);
	const pagesGroup = { ...navigationGroup, label: t("pages") };
	const scopedGroups: SearchGroup[] = [
		recentGroup,
		...leadingActions,
		...(settingsLead
			? [settingsGroup, pagesGroup]
			: [pagesGroup, settingsGroup]),
		outsideScopePagesGroup,
		outsideScopeSettingsGroup,
		...trailingActions,
	];
	const unscopedGroups: SearchGroup[] = [
		recentGroup,
		...leadingActions,
		projectsGroup,
		...projectGroups,
		hiddenGroup,
		...(settingsLead
			? [settingsGroup, navigationGroup]
			: [navigationGroup, settingsGroup]),
		...trailingActions,
	];
	// Unscoped remote groups come first, so local matches wait for them
	// rather than shifting down (and renumbering) when they arrive.
	const allGroups: SearchGroup[] = !scopeProjectId
		? isLoadingRoadmap
			? [recentGroup]
			: unscopedGroups
		: exactTicketQuery
			? [
					roadmapGroup,
					hiddenGroup,
					...(isLoadingProjectDestinations || isLoadingRoadmap
						? []
						: scopedGroups),
				]
			: isLoadingProjectDestinations
				? []
				: [...scopedGroups, roadmapGroup, hiddenGroup, contentGroup];
	// Ten entries at most: fewer roadmap matches, and Search Roadmap to carry
	// the query on into that roadmap's AI search.
	const launcher = useOptionalFabricAgentLauncher();
	const canAskGenie = Boolean(launcher && query);
	// A match comes from a roadmap the viewer can read, so it is searchable
	// there unless its tab is known to be hidden from them.
	const hiddenRoadmaps = new Set(
		[
			...(remote?.recentProjects ?? []),
			...(remote?.projects ?? []),
			...(scopeProjectId && project
				? [
						{
							id: scopeProjectId,
							roadmapVisible: project.roadmapVisible,
						},
					]
				: []),
		]
			.filter(({ roadmapVisible }) => !roadmapVisible)
			.map(({ id }) => id),
	);
	const groups = limitRoadmapMatches<SearchOption, SearchGroup>(
		allGroups,
		canAskGenie ? 1 : 0,
		({ roadmapProjectId }) =>
			roadmapProjectId && !hiddenRoadmaps.has(roadmapProjectId)
				? {
						title: t("searchRoadmap"),
						href: buildRoadmapAiSearchRoute(
							basePath,
							roadmapProjectId,
							query,
						),
						Icon: SparklesIcon,
						subtitle: t("searchRoadmapSubtitle"),
					}
				: null,
	);
	const resultCount = groups.reduce(
		(count, { options }) => count + options.length,
		0,
	);
	const hasResults = resultCount > 0;
	const showStatus =
		Boolean(isSearching || query) &&
		(searchError || needsOrganization || !hasResults);
	const statusText = () => {
		if (showStatus) {
			if (searchError) {
				return t("unavailable");
			}
			if (needsOrganization) {
				return t("selectOrganization");
			}
			return isSearching ? t("searching") : t("empty");
		}
		if (pendingHref) {
			return t("opening");
		}
		return query && !isSearching
			? t("resultCount", { count: resultCount })
			: "";
	};
	const select = (
		href: string,
		run?: () => void,
		opensWindow = false,
		keepsOpen = false,
	) => {
		if (keepsOpen && run) {
			run();
			return;
		}
		if (userId && !run) {
			recordRecentLocation(userId, href);
		}
		// Opening any destination inside a project counts as a visit to it.
		const projectId = run
			? undefined
			: projectIdForPath(href.split("?")[0] ?? href, basePath);
		if (projectId) {
			// Fire-and-forget, like the project page's own visit record; the
			// server re-checks access before writing.
			void orpcClient.projects
				.recordVisit({ projectId, organizationId })
				.catch(() => {});
		}
		if (opensWindow) {
			// Handing focus back to the trigger would pull it out of the
			// window the action opens.
			controls.restoreFocus.current = null;
		}
		if (run) {
			controls.closeSearch();
			run();
			return;
		}
		navigate(href);
	};
	// Shortcuts follow the rows as displayed, across groups, so a label and
	// the result it opens always come from the same render.
	const numberedOptions = groups
		.flatMap(({ options }) => options)
		.slice(0, MAX_NUMBERED);
	const numbered = numberedOptions.map(({ href }) => href);
	const modifierLabel = useModifierLabel();
	const modifierKey = isMac ? "Meta" : "Control";
	// Hands the typed query, never a result, to Genie with the page's usual
	// Genie context, and sends it at once.
	const askGenie = () => {
		if (!launcher || !query) {
			return;
		}
		controls.closeSearch();
		launcher.openLauncher(
			{ ...launcher.ambientContext, prompt: query },
			{ send: true },
		);
	};

	// With an empty field, the first Backspace highlights the scope; Enter or a
	// second Backspace removes it.
	const handleScopeKey = (event: ReactKeyboardEvent<HTMLInputElement>) => {
		if (!scope || input) {
			setScopeHighlighted(false);
			return;
		}
		if (event.key === "Backspace") {
			event.preventDefault();
			if (scopeHighlighted) {
				removeScope();
			} else {
				setScopeHighlighted(true);
			}
		} else if (event.key === "Enter" && scopeHighlighted) {
			event.preventDefault();
			removeScope();
		} else {
			setScopeHighlighted(false);
		}
	};

	return (
		<DialogContent
			className={cn(
				"top-[min(15dvh,6rem)] w-[calc(100%_-_2rem)] max-w-xl translate-y-0 animate-none! gap-0 overflow-hidden p-0 pr-12",
				// Important: Radix sets an inline pointer-events: auto on the
				// modal content.
				pendingHref && "pointer-events-none!",
			)}
			aria-describedby={undefined}
			// While the chosen page opens, search is frozen: only Escape (close)
			// and Tab (focus trap) still act. A second click lands outside the
			// frozen content and must not dismiss the spinner either.
			onInteractOutside={(event) => {
				if (pendingHref) {
					event.preventDefault();
				}
			}}
			onKeyDownCapture={(event) => {
				if (
					pendingHref &&
					event.key !== "Escape" &&
					event.key !== "Tab"
				) {
					event.preventDefault();
					event.stopPropagation();
				}
			}}
			onKeyDown={(event) => {
				if (
					!/^[0-9]$/.test(event.key) ||
					!isShortcut(event.nativeEvent, event.key)
				) {
					return;
				}
				event.preventDefault();
				if (event.key === "0") {
					askGenie();
					return;
				}
				const option = numberedOptions[Number(event.key) - 1];
				if (option) {
					select(
						option.href,
						option.run,
						option.opensWindow,
						option.keepsOpen,
					);
				}
			}}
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
			{scope && (
				<div className="flex items-center gap-2 border-b px-3 py-2 text-sm">
					<span className="text-muted-foreground">{t("scope")}</span>
					<Button
						type="button"
						variant="secondary"
						size="sm"
						className={cn(
							// The pseudo-element widens the hit area to 44px
							// without changing the chip's size.
							"relative h-7 max-w-[70%] gap-1 px-2 after:absolute after:-inset-2",
							scopeHighlighted && "ring-2 ring-primary",
						)}
						aria-label={t("removeScope", { project: scopeName })}
						onClick={removeScope}
					>
						<span className="truncate">{scopeName}</span>
						<XIcon className="size-3.5" aria-hidden="true" />
					</Button>
				</div>
			)}
			<span className="sr-only" aria-live="polite">
				{scopeHighlighted
					? t("scopeHighlighted", { project: scopeName })
					: ""}
			</span>
			<Command label={t("input")} shouldFilter={false} loop>
				<CommandInput
					ref={controls.searchInput}
					value={input}
					onValueChange={(value) => {
						setInput(value);
						setIncludeHidden(false);
					}}
					onKeyDown={handleScopeKey}
					maxLength={MAX_QUERY_LENGTH}
					placeholder={
						scope
							? t("inputScoped", { project: scopeName })
							: t("input")
					}
				/>
				<CommandList
					label={t("results")}
					className={cn(
						"max-h-[min(50dvh,24rem)] px-1 [scrollbar-gutter:stable]",
						// Keeps the highlighted result scrolled clear of the
						// pinned Ask Genie row.
						canAskGenie && !isSearching && "scroll-pb-20",
					)}
				>
					{groups.map(({ id, label, options }) =>
						options.length > 0 ? (
							<CommandGroup key={id} heading={label}>
								{options.map((option) => (
									<SearchResultRow
										key={option.href}
										groupId={id}
										option={option}
										shortcut={
											numbered.indexOf(option.href) + 1
										}
										modifierKey={modifierKey}
										modifierLabel={modifierLabel}
										pending={pendingHref === option.href}
										onSelect={() =>
											select(
												option.href,
												option.run,
												option.opensWindow,
												option.keepsOpen,
											)
										}
									/>
								))}
							</CommandGroup>
						) : null,
					)}
					{/* Shown once results settle: alone in the list mid-search, cmdk
					    would select it and keep it selected, so Enter would ask
					    Genie instead of opening the top result. Cmd/Ctrl+0 works
					    throughout. Pinned to the bottom of the list, so it stays
					    in view however many results there are. */}
					{canAskGenie && !isSearching && (
						<CommandGroup
							heading={t("genie")}
							className="sticky bottom-0 z-10 -mx-1 border-t bg-popover px-2"
						>
							<CommandItem
								value="genie:ask"
								onSelect={askGenie}
								aria-keyshortcuts="Meta+0 Control+0"
							>
								<SparklesIcon aria-hidden="true" />
								<span className="min-w-0 flex-1 truncate">
									{t("askGenie", { query })}
								</span>
								<span
									aria-hidden="true"
									className="ml-auto shrink-0"
								>
									<kbd className="text-xs text-muted-foreground">
										{modifierLabel}0
									</kbd>
								</span>
							</CommandItem>
						</CommandGroup>
					)}
				</CommandList>
			</Command>
			{/* Stays mounted so screen readers announce each status change. */}
			<output
				className={cn(
					"px-4 text-sm text-muted-foreground",
					showStatus ? "py-5" : "sr-only",
				)}
			>
				{statusText()}
			</output>
		</DialogContent>
	);
}
