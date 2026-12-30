"use client";

import { getEngagementProfileConfig } from "@repo/database/src/engagement-profiles";
import { useRegisterFabricAgentContext } from "@saas/agents/components/FabricAgentLauncher";
import { useRegisterFabricAgentPlace } from "@saas/agents/lib/agent-page-view";
import { projectTabPlace } from "@saas/agents/lib/fabric-location";
import { useSession } from "@saas/auth/hooks/use-session";
import { ProjectRoleConfirmationPrompt } from "@saas/get-started/components/ProjectRoleConfirmationPrompt";
import {
	GET_STARTED_PAGES_REVEALED_EVENT,
	GET_STARTED_PROJECT_TAB_EVENT,
	type PagesRevealedEventDetail,
} from "@saas/get-started/lib/tour-steps";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { CustomizeProjectTabsDialog } from "@saas/projects/components/CustomizeProjectTabsDialog";
import { CliConnectionNudge } from "@saas/projects/components/cli-connection/CliConnectionNudge";
import { ProjectReadinessPanel } from "@saas/projects/components/readiness/ProjectReadinessPanel";
import { useRecordProjectVisit } from "@saas/projects/hooks/use-record-project-visit";
import {
	resolveProjectTabPaint,
	resolveProjectTabs,
	useProjectTabCustomization,
	useProjectTabGates,
} from "@saas/projects/lib/project-tab-preferences";
import {
	isBetaTab,
	isTabId,
	type TabId,
	tabs,
} from "@saas/projects/lib/project-tabs";
import { useConfirmationAlert } from "@saas/shared/components/ConfirmationAlertProvider";
import { useFeatureFlag } from "@saas/shared/components/FeatureFlagProvider";
import { PageBreadcrumbs } from "@saas/shared/components/PageBreadcrumbs";
import { useFocusMode } from "@saas/shared/contexts/FocusModeContext";
import { orpcClient } from "@shared/lib/orpc-client";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@ui/components/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@ui/components/dropdown-menu";
import { Skeleton } from "@ui/components/skeleton";
import { cn } from "@ui/lib";
import {
	AlertTriangleIcon,
	CheckCircleIcon,
	ChevronDownIcon,
	CodeIcon,
	ExternalLinkIcon,
	FolderIcon,
	GithubIcon,
	Loader2Icon as Loader2,
	RotateCcwIcon,
	Settings2Icon,
	Trash2Icon,
	XIcon,
} from "lucide-react";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import {
	startTransition,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import { type ContextChangeEvent, useProjectPresence } from "../hooks";
import { useDocumentChangeRefresh } from "../hooks/use-document-change-refresh";
import { useProjectTabWarmup } from "../hooks/use-project-tab-warmup";
import { defaultProjectTabForProfile } from "../lib/default-project-tab";
import { AgentActivityTab } from "./AgentActivityTab";
import { LaunchFabricDesktopBar } from "./coding-runs/LaunchFabricDesktopBar";
// ProjectHeader is always visible, keep static import
import { FailedCodeAnalysisNotice } from "./FailedCodeAnalysisNotice";
import { InstructionDraftsProvider } from "./instructions/InstructionDrafts";
import { loadCodingInstructionsTab } from "./instructions/lib/coding-instructions-warmup";
import { PausedSetupNotice, usePausedSetup } from "./PausedSetupNotice";
import { ProjectHeader } from "./ProjectHeader";
import { ProjectPresenceProvider } from "./ProjectPresenceProvider";
import { ProjectReportsOnlyFallback } from "./ProjectReportsOnlyFallback";
import { ProjectRepositoryIntegrationSettings } from "./ProjectRepositoryIntegrationSettings";
import { ProjectSectionHero } from "./ProjectSectionHero";
import { ProjectTabButton } from "./ProjectTabButton";
import { ProjectUnavailable } from "./ProjectUnavailable";
import {
	NAVIGATE_TO_SETTINGS_TAB_EVENT,
	type NavigateToSettingsTabDetail,
} from "./settings-tab-navigation";
import { useProjectTabDeepLink } from "./use-project-tab-deep-link";

// Tab content skeleton with fixed height to prevent CLS
function TabContentSkeleton() {
	return (
		<div className="space-y-4" style={{ minHeight: "500px" }}>
			<div className="flex items-center justify-between">
				<Skeleton className="h-8 w-48" />
				<Skeleton className="h-10 w-32" />
			</div>
			<Skeleton className="h-64 w-full" />
			<div className="grid grid-cols-2 gap-4">
				<Skeleton className="h-32 w-full" />
				<Skeleton className="h-32 w-full" />
			</div>
		</div>
	);
}

// Dynamic imports for tab components - only load when tab is active
// Each tab component is 50-200KB, lazy loading significantly reduces initial bundle
const ProjectOverview = dynamic(
	() => import("./ProjectOverview").then((m) => m.ProjectOverview),
	{ loading: () => <TabContentSkeleton />, ssr: false },
);

const DocumentsList = dynamic(
	() => import("./DocumentsList").then((m) => m.DocumentsList),
	{ loading: () => <TabContentSkeleton />, ssr: false },
);

const PausedBatchNotice = dynamic(
	() => import("./PausedBatchNotice").then((m) => m.PausedBatchNotice),
	{ loading: () => null, ssr: false },
);

const ProjectContextsList = dynamic(
	() => import("./ProjectContextsList").then((m) => m.ProjectContextsList),
	{ loading: () => <TabContentSkeleton />, ssr: false },
);

const ProtectedDashboardContext = dynamic(
	() =>
		import("./ProtectedDashboardContext").then(
			(m) => m.ProtectedDashboardContext,
		),
	{ loading: () => null, ssr: false },
);

// Fizzy #3507. Loaded with the Context tab rather than with every project
// page, since the actions carry the meeting settings cards with them.
const ContextMeetingActions = dynamic(
	() =>
		import("./meeting-sources/ContextMeetingSources").then(
			(m) => m.ContextMeetingActions,
		),
	{ loading: () => null, ssr: false },
);

const ContextMeetingPlaceholders = dynamic(
	() =>
		import("./meeting-sources/ContextMeetingSources").then(
			(m) => m.ContextMeetingPlaceholders,
		),
	{ loading: () => null, ssr: false },
);

// Fizzy #2808. Renders nothing while the feature is off for the project's
// organization, or while no document folder is connected.
const DocumentFolderList = dynamic(
	() =>
		import("./document-folders/DocumentFolderList").then(
			(m) => m.DocumentFolderList,
		),
	{ loading: () => null, ssr: false },
);

const DiagramsList = dynamic(
	() => import("./DiagramsList").then((m) => m.DiagramsList),
	{ loading: () => <TabContentSkeleton />, ssr: false },
);

const StoriesRoadmap = dynamic(
	() => import("./stories").then((m) => m.StoriesRoadmap),
	{ loading: () => <TabContentSkeleton />, ssr: false },
);

const TestCasesList = dynamic(
	() => import("./test-cases").then((m) => m.TestCasesList),
	{ loading: () => <TabContentSkeleton />, ssr: false },
);

const PublishingSuiteList = dynamic(
	() =>
		import("@saas/projects/components/publishing-suite").then(
			(m) => m.PublishingSuiteList,
		),
	{ loading: () => <TabContentSkeleton />, ssr: false },
);

const ProjectReports = dynamic(
	() => import("./ProjectReports").then((m) => m.ProjectReports),
	{ loading: () => <TabContentSkeleton />, ssr: false },
);

const ProjectUsage = dynamic(
	() => import("./ProjectUsage").then((m) => m.ProjectUsage),
	{ loading: () => <TabContentSkeleton />, ssr: false },
);

const ProjectArtifactsList = dynamic(
	() => import("./ProjectArtifactsList").then((m) => m.ProjectArtifactsList),
	{ loading: () => <TabContentSkeleton />, ssr: false },
);

const ProjectSettings = dynamic(
	() => import("./ProjectSettings").then((m) => m.ProjectSettings),
	{ loading: () => <TabContentSkeleton />, ssr: false },
);

const ProjectAtlas = dynamic(
	() => import("./atlas/ProjectAtlas").then((m) => m.ProjectAtlas),
	{ loading: () => <TabContentSkeleton />, ssr: false },
);

const WeaveDashboard = dynamic(
	() => import("@saas/weave/components").then((m) => m.WeaveDashboard),
	{ loading: () => <TabContentSkeleton />, ssr: false },
);

const DailyBriefTab = dynamic(
	() => import("@saas/daily-brief/components").then((m) => m.DailyBriefTab),
	{ loading: () => <TabContentSkeleton />, ssr: false },
);

const MeetingDigestTab = dynamic(
	() =>
		import("@saas/meeting-digest/components").then(
			(m) => m.MeetingDigestTab,
		),
	{ loading: () => <TabContentSkeleton />, ssr: false },
);

// Slice 8: customer outcomes (metrics, publish/revoke, preview). Only
// rendered for profiles with `customerOutcomesSurface`.
const ProjectOutcomesTab = dynamic(
	() =>
		import("./outcomes/ProjectOutcomesTab").then(
			(m) => m.ProjectOutcomesTab,
		),
	{ loading: () => <TabContentSkeleton />, ssr: false },
);

const ReleaseNotesList = dynamic(
	() => import("./ReleaseNotesList").then((m) => m.ReleaseNotesList),
	{ loading: () => <TabContentSkeleton />, ssr: false },
);

const ProblemLogTab = dynamic(
	() => import("./problem-log/ProblemLogTab").then((m) => m.ProblemLogTab),
	{ loading: () => <TabContentSkeleton />, ssr: false },
);

const DecisionsList = dynamic(
	() => import("./decisions/DecisionsList").then((m) => m.DecisionsList),
	{ loading: () => <TabContentSkeleton />, ssr: false },
);

const ProjectKanbanRouteView = dynamic(
	() =>
		import("./kanban/ProjectKanbanRouteView").then(
			(m) => m.ProjectKanbanRouteView,
		),
	{ loading: () => <TabContentSkeleton />, ssr: false },
);

const SecurityAccessibilityPage = dynamic(
	() => import("./security").then((m) => m.SecurityAccessibilityPage),
	{ loading: () => <TabContentSkeleton />, ssr: false },
);

const CodingInstructionsTab = dynamic(loadCodingInstructionsTab, {
	loading: () => <TabContentSkeleton />,
	ssr: false,
});

/**
 * How the "Tools" menu groups the tabs that do not fit on the row. The row
 * itself keeps the viewer's saved order; only the overflow is grouped, by what
 * the tab is for, so a tab that has fallen off the row is still easy to find.
 */
const TAB_GROUPS: ReadonlyArray<{ label: string; ids: readonly TabId[] }> = [
	{
		label: "Plan",
		ids: [
			"overview",
			"stories",
			"documents",
			"decisions",
			"context",
			"diagrams",
			"atlas",
		],
	},
	{
		label: "Build",
		ids: [
			"kanban",
			"coding-instructions",
			"agent-activity",
			"weave",
			"test-cases",
			"security",
		],
	},
	{
		label: "Communicate",
		ids: [
			"daily-brief",
			"meeting-digest",
			"release-notes",
			"publishing-suite",
			"artifacts",
			"reports",
		],
	},
	{ label: "Manage", ids: ["outcomes", "usage", "problem-log", "settings"] },
];

/**
 * The least room the "Tools" trigger gets once the row overflows, gap
 * included. The trigger's measured width raises it when the label is longer.
 */
const MORE_TRIGGER_RESERVE_PX = 112;
const PRIMARY_TABS: readonly TabId[] = [
	"overview",
	"context",
	"documents",
	"decisions",
	"stories",
];
const TAB_GAP_PX = 4;

type Props = {
	projectId: string;
	organizationSlug?: string;
};

// Tab-scoped (sessionStorage) key for persisting the active project tab. Must
// NOT use localStorage: that is shared across every browser tab of the origin,
// so refreshing one tab would adopt whatever tab another tab last selected.
const TAB_STORAGE_KEY = "fabric-project-active-tab";

// Progress banner for code-based project setup
function CodeAnalysisBanner({
	projectId,
	canEdit,
	onComplete,
}: {
	projectId: string;
	/** May edit the project: a failed analysis can be run again. */
	canEdit: boolean;
	onComplete: () => void;
}) {
	const { organizationId } = useOrganizationContext();
	const [dismissed, setDismissed] = useState(false);
	const prevPhaseRef = useRef<string | null>(null);

	const { data: statusData, refetch: refetchStatus } = useQuery({
		queryKey: ["code-analysis-status", projectId, organizationId],
		queryFn: () =>
			orpcClient.projects.github.setupStatus({
				projectId,
				organizationId: organizationId ?? null,
			}),
		// A failed analysis waits for someone to run it again; nothing to poll.
		refetchInterval: (query) =>
			query.state.data?.codeAnalysisStatus === "FAILED" ? false : 5000,
		enabled: !dismissed,
	});

	const phase = statusData?.phase;
	const status = statusData?.codeAnalysisStatus;
	// A setup paused for a ChatGPT plan reset (Fizzy #2770) is still under
	// way — the analysis reads SCANNING — but nothing is running until then.
	const pausedSetupQuery = usePausedSetup({ projectId, organizationId });
	const pausedSetup = pausedSetupQuery.data?.setup ?? null;

	// When status transitions to completed or failed, notify parent
	useEffect(() => {
		if (
			prevPhaseRef.current &&
			prevPhaseRef.current !== phase &&
			(phase === "completed" || phase === "failed")
		) {
			onComplete();
			if (phase === "completed") {
				toast.success("Your documents are ready!", {
					description:
						"Code analysis is complete and all documents have been generated.",
				});
			}
		}
		prevPhaseRef.current = phase ?? null;
	}, [phase, onComplete]);

	if (dismissed) {
		return null;
	}
	if (status === "FAILED") {
		return (
			<FailedCodeAnalysisNotice
				projectId={projectId}
				organizationId={organizationId}
				canRetry={canEdit}
				onRetried={() => {
					refetchStatus();
					onComplete();
				}}
				onDismiss={() => setDismissed(true)}
			/>
		);
	}
	if (!status || status === "COMPLETED") {
		return null;
	}
	if (pausedSetup) {
		return (
			<PausedSetupNotice
				projectId={projectId}
				organizationId={organizationId}
				setup={pausedSetup}
				onChanged={() => {
					pausedSetupQuery.refetch();
					onComplete();
				}}
			/>
		);
	}

	const phaseLabel =
		phase === "scanning"
			? "Scanning repository..."
			: phase === "generating"
				? "Generating documents..."
				: "Analyzing...";

	const docStatuses = statusData?.documents ?? [];
	const totalDocs = docStatuses.length;
	const completedDocs = docStatuses.filter(
		(d: { status: string }) =>
			d.status === "COMPLETE" ||
			d.status === "PUBLISHED" ||
			d.status === "DRAFT",
	).length;

	return (
		<div className="rounded-lg border border-primary/20 bg-primary/5 p-4">
			<div className="flex items-start gap-3">
				<div className="rounded-lg bg-primary/10 p-2">
					<GithubIcon className="size-5 text-primary" />
				</div>
				<div className="min-w-0 flex-1">
					<div className="flex items-center gap-2">
						<Loader2 className="size-4 animate-spin text-primary" />
						<p className="font-medium text-sm">{phaseLabel}</p>
					</div>
					<p className="text-xs text-muted-foreground mt-1">
						This typically takes about 10 minutes. You can navigate
						away — we'll notify you when it's done.
					</p>

					{/* Phase Progress */}
					<div className="flex items-center gap-4 mt-3">
						<div className="flex items-center gap-1.5">
							{phase === "scanning" ? (
								<Loader2 className="size-3 animate-spin text-primary" />
							) : (
								<CheckCircleIcon className="size-3 text-success" />
							)}
							<span
								className={cn(
									"text-xs",
									phase === "scanning"
										? "text-foreground font-medium"
										: "text-muted-foreground",
								)}
							>
								Scan code
							</span>
						</div>
						<div className="h-px flex-1 max-w-8 bg-foreground/10" />
						<div className="flex items-center gap-1.5">
							{phase === "generating" ? (
								<Loader2 className="size-3 animate-spin text-primary" />
							) : phase === "completed" ? (
								<CheckCircleIcon className="size-3 text-success" />
							) : (
								<CodeIcon className="size-3 text-muted-foreground" />
							)}
							<span
								className={cn(
									"text-xs",
									phase === "generating"
										? "text-foreground font-medium"
										: "text-muted-foreground",
								)}
							>
								Generate docs{" "}
								{phase === "generating" && totalDocs > 0
									? `(${completedDocs}/${totalDocs})`
									: ""}
							</span>
						</div>
					</div>
				</div>
				<button
					type="button"
					onClick={() => setDismissed(true)}
					className="shrink-0 text-muted-foreground hover:text-foreground"
				>
					<XIcon className="size-4" />
				</button>
			</div>
		</div>
	);
}

/**
 * The tab bodies are unmounted when another tab is picked, so what someone is
 * typing in one lives above them: an unsaved instruction edit is still there
 * when the Coding Instructions tab is opened again.
 */
export function ProjectDetails(props: Props) {
	return (
		<InstructionDraftsProvider>
			<ProjectDetailsTabs {...props} />
		</InstructionDraftsProvider>
	);
}

function ProjectDetailsTabs({ projectId, organizationSlug }: Props) {
	const _t = useTranslations();
	const router = useRouter();
	const search = useSearchParams();
	const loopStory = search.get("loopStory");
	const requestedTab = search.get("tab");
	const { user } = useSession();
	const { organizationId, basePath } = useOrganizationContext();
	const queryClient = useQueryClient();
	const { confirm } = useConfirmationAlert();

	const { isFocusMode, setIsFocusMode } = useFocusMode();

	// Per-user/per-project tab visibility + ordering (card #1837). Both
	// documents load in parallel with projects.get and share the cache with
	// the Get-Started controller.
	const tabCustomization = useProjectTabCustomization({
		projectId,
	});

	// Where the initial tab came from. The built-in default is
	// profile-dependent (plan Slice 6: EXPLORE lands on the backlog chat), but
	// the profile is only known once the project loads, so the source is
	// remembered and the default applied in an effect below. A stored tab or a
	// deep link is the user's choice and is never overridden.
	// Reported by the Document folders section, for the context list's delete
	// note (#2808).
	const [connectedDocumentFolderIds, setConnectedDocumentFolderIds] =
		useState<readonly string[]>([]);
	// Raw selection (sessionStorage / deep links may name any known tab); see
	// `activeTab` further down for the viewer-resolved value.
	const [connectRepositoryOpen, setConnectRepositoryOpen] = useState(false);
	const [chosenTab, setActiveTab] = useState<TabId | null>(() => {
		if (requestedTab && isTabId(requestedTab)) {
			return requestedTab;
		}
		if (loopStory && !requestedTab) {
			return "stories";
		}
		if (typeof window === "undefined") {
			return null;
		}
		const stored = sessionStorage.getItem(
			`${TAB_STORAGE_KEY}-${projectId}`,
		);
		return stored && isTabId(stored) ? stored : null;
	});
	// IMPORTANT: Pass null explicitly for personal context to prevent
	// session fallback which could leak org data to personal pages
	const {
		data,
		error: projectError,
		isLoading: isQueryLoading,
		isFetching: isProjectFetching,
		refetch,
	} = useQuery(
		orpc.projects.get.queryOptions({
			input: { id: projectId, organizationId },
		}),
	);

	const tabGates = useProjectTabGates();

	const parlumeEnabled = useFeatureFlag("PARLUME_MEETINGS");

	// Decoration, not a gate — deliberately separate from `tabGates`, which
	// decides which tabs EXIST for this viewer. A beta tab is a visible tab.
	const showBetaLabel = useFeatureFlag("PUBLISHING_SUITE_BETA_LABEL");

	// The tab set this viewer can see, in their saved order. While a tab's
	// feature gate is off (or before the preference queries resolve) this is
	// simply the full static list in its default order.
	// Slice 8: the Outcomes tab exists only where the engagement profile
	// generates a customer-facing surface (EXPLORE / DELEGATED). Authorization
	// for the customer audience is the share token, not this flag.
	const showOutcomesTab = getEngagementProfileConfig(
		data?.project?.engagementProfile ?? "GOVERNED",
	).customerOutcomesSurface;
	const visibleTabs = useMemo(
		() =>
			resolveProjectTabs(tabs, {
				config: tabCustomization.config,
				prefs: tabCustomization.prefs,
				gates: tabGates,
			}).filter((tab) => tab.id !== "outcomes" || showOutcomesTab),
		[
			tabCustomization.config,
			tabCustomization.prefs,
			tabGates,
			showOutcomesTab,
		],
	);

	// Derive the first visible tab before mounting any tab-specific queries.
	const rawActiveTab =
		chosenTab ??
		defaultProjectTabForProfile(
			data?.project?.engagementProfile,
			visibleTabs.map((tab) => tab.id),
		);
	// Reset Focus Mode on tab switch so switching to non-Atlas tabs restores standard chrome
	useEffect(() => {
		setIsFocusMode(false);
	}, [rawActiveTab, setIsFocusMode]);

	// The active tab as THIS viewer should see it: a stored or deep-linked tab
	// that is no longer visible for them (admin disabled it, personal pref,
	// stale sessionStorage) falls back silently to Overview — the same
	// treatment an unrecognized `?tab=` value already gets. Pure derivation,
	// so there is no window where content renders for a hidden tab.
	const activeTab: TabId = visibleTabs.some((t) => t.id === rawActiveTab)
		? rawActiveTab
		: "overview";

	/**
	 * The active tab's label for Stella, or `null` on
	 * Overview.
	 *
	 * Overview IS the project, so naming it again would read as a level of
	 * nesting that is not there. Everything else is a section the reader
	 * navigated into, and the trail should say which.
	 */
	const activeTabLabel =
		activeTab === "overview"
			? null
			: (visibleTabs.find((tab) => tab.id === activeTab)?.label ?? null);

	// Announce visibility transitions (card #1837): when tabs become visible
	// again for this viewer — admin re-enabled one, or a personal hide was
	// lifted — Get Started replays that page's first-visit experience once.
	// Skipped on the very first pass, where everything "appears" revealed.
	const prevVisibleIdsRef = useRef<string[] | null>(null);
	useEffect(() => {
		const ids = visibleTabs.map((t) => t.id);
		const prev = prevVisibleIdsRef.current;
		prevVisibleIdsRef.current = ids;
		if (prev === null) {
			return;
		}
		const revealed = ids.filter((id) => !prev.includes(id));
		if (revealed.length > 0) {
			window.dispatchEvent(
				new CustomEvent<PagesRevealedEventDetail>(
					GET_STARTED_PAGES_REVEALED_EVENT,
					{ detail: { pageIds: revealed } },
				),
			);
		}
	}, [visibleTabs]);

	// Honor a `?tab=<id>` deep link so cross-page CTAs land on the intended
	// tab: the PM-credentials CTAs and Kanban "Check Configuration" send
	// `?tab=settings`, the document editor's back links `?tab=documents`, the
	// sync-log/proposal routes `?tab=stories`, the get-started tour any tab.
	// The param is consumed ONCE and stripped from the URL. Left in place it
	// goes stale on the next manual tab switch (which never rewrites the URL)
	// and then reasserts itself through any unrelated query write — the
	// Roadmap search box preserves foreign params when it writes `?q=`, which
	// used to yank the user back to the stale tab on the first keystroke.
	// Unrecognized values (`?tab=bogus`) are neither applied nor stripped — see
	// the hook's doc comment. The sessionStorage persistence effect below then
	// records the resolved tab as usual.
	// A copied address may already have lost the one-shot tab parameter.
	// Resolve each run link once so unrelated query writes cannot steal focus.
	const lastRunLink = useRef<string | null>(null);
	useEffect(() => {
		if (loopStory && loopStory !== lastRunLink.current && !requestedTab) {
			setActiveTab("stories");
		}
		lastRunLink.current = loopStory;
	}, [loopStory, requestedTab]);
	const tabDeepLink = useProjectTabDeepLink(isTabId);
	const warmupFor = useProjectTabWarmup(projectId, [
		rawActiveTab,
		tabDeepLink?.tab,
	]);
	useEffect(() => {
		if (tabDeepLink) {
			setActiveTab(tabDeepLink.tab);
		}
	}, [tabDeepLink]);

	// Deep link into a Project Settings sub-tab (Atlas "Reconnect", the Release
	// Notes gear). The sub-tab is written to sessionStorage by the dispatcher
	// BEFORE the event fires, so when `ProjectSettings` mounts here its
	// `useSettingsTab` initializer reads it. Pure client-side switch — no reload.
	useEffect(() => {
		const handler = (event: Event) => {
			const detail = (event as CustomEvent<NavigateToSettingsTabDetail>)
				.detail;
			if (detail?.projectId === projectId) {
				setActiveTab("settings");
			}
		};
		window.addEventListener(NAVIGATE_TO_SETTINGS_TAB_EVENT, handler);
		return () =>
			window.removeEventListener(NAVIGATE_TO_SETTINGS_TAB_EVENT, handler);
	}, [projectId]);

	const tabRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
	// Callback-ref state: the tab row isn't in the DOM during the loading
	// skeleton render, so a plain object ref would attach after the only effect
	// run. Storing the node in state lets the effect (re-)run when it mounts.
	const [tabRow, setTabRow] = useState<HTMLDivElement | null>(null);
	const [measuredCount, setMeasuredCount] = useState(
		Number.POSITIVE_INFINITY,
	);
	// Callback-ref state for the same reason as `tabRow`: the trigger mounts
	// only once the row overflows, and its width decides the reserve.
	const [moreTrigger, setMoreTrigger] = useState<HTMLButtonElement | null>(
		null,
	);

	// Settings is pinned at the right end of the bar rather than competing for
	// row space: it is the one tab every project has, and the one people find
	// by position.
	const rowTabs = useMemo(
		() => visibleTabs.filter((tab) => tab.id !== "settings"),
		[visibleTabs],
	);
	// Customize saves an order even when the viewer only changed visibility.
	// Keep tools deliberately moved ahead of a primary section, but don't
	// fill a hidden section's space with the next tool by default.
	// With an older or custom order, the last primary tab can be past
	// position five. Only the available width should push it into Tools.
	const primaryCount =
		rowTabs.findLastIndex((tab) => PRIMARY_TABS.includes(tab.id)) + 1;
	const inlineCount = Math.min(primaryCount, measuredCount);
	const settingsTab = visibleTabs.find((tab) => tab.id === "settings");

	useLayoutEffect(() => {
		const el = tabRow;
		if (!el) {
			return;
		}
		const update = () => {
			const width = el.clientWidth;
			if (width <= 0) {
				return;
			}
			// Every row tab stays mounted — an overflowed one is visibility:
			// hidden and out of flow — so each has a real width to measure.
			const widths = rowTabs.map(
				(tab) => tabRefs.current.get(tab.id)?.offsetWidth ?? 0,
			);
			const total = widths.reduce((sum, w) => sum + w + TAB_GAP_PX, 0);
			// Keep the main work surfaces together, even on wide displays.
			if (total <= width && widths.length <= primaryCount) {
				setMeasuredCount(Number.POSITIVE_INFINITY);
				return;
			}
			// The trigger reads "Tools", or the active tab's name when that tab
			// has overflowed, which can be far wider than "Tools". Reserve its
			// measured width, but never less than the floor: if a short name
			// shrank the reserve, the active tab could fit back on the row, the
			// trigger would read "Tools" again, and the row would flip between
			// the two.
			const reserve = Math.max(
				MORE_TRIGGER_RESERVE_PX,
				(moreTrigger?.offsetWidth ?? 0) + TAB_GAP_PX,
			);
			const available = width - reserve;
			let used = 0;
			let count = 0;
			for (const w of widths) {
				if (used + w + TAB_GAP_PX > available) {
					break;
				}
				used += w + TAB_GAP_PX;
				count += 1;
			}
			setMeasuredCount(count);
		};
		update();
		const ro = new ResizeObserver(update);
		ro.observe(el);
		if (moreTrigger) {
			ro.observe(moreTrigger);
		}
		return () => ro.disconnect();
	}, [tabRow, rowTabs, moreTrigger, primaryCount]);

	const overflowTabs = useMemo(
		() => rowTabs.filter((_, index) => index >= inlineCount),
		[rowTabs, inlineCount],
	);
	const activeOverflowTab = overflowTabs.find((tab) => tab.id === activeTab);
	const overflowGroups = useMemo(
		() =>
			TAB_GROUPS.map((group) => ({
				label: group.label,
				tabs: overflowTabs.filter((tab) => group.ids.includes(tab.id)),
			})).filter((group) => group.tabs.length > 0),
		[overflowTabs],
	);
	const tabLabel = (tab: (typeof tabs)[number]) =>
		tab.id === "atlas" ? _t("projects.atlas.tabLabel") : tab.label;

	const [kanbanStandaloneUrl, setKanbanStandaloneUrl] = useState<
		string | null
	>(null);

	// Customize-tabs dialog state (card #1837); opened from the tab bar.
	const [customizeOpen, setCustomizeOpen] = useState(false);

	// Persist tab selection to sessionStorage (tab-scoped, see TAB_STORAGE_KEY)
	useEffect(() => {
		if (!data?.project?.id || !tabCustomization.ready) {
			return;
		}
		// Keep the landing choice stable if the profile or preferences refresh mid-edit.
		setActiveTab((chosen) => chosen ?? activeTab);
		sessionStorage.setItem(`${TAB_STORAGE_KEY}-${projectId}`, activeTab);
		// Let the Get-Started controller know which page is on screen so it can
		// drive per-page tours (the active tab is client state, not the URL).
		// Deferred one tick: the controller lives in the app shell (a parent),
		// whose listener attaches after this child effect, so a synchronous
		// dispatch on first mount would be missed.
		const id = setTimeout(() => {
			window.dispatchEvent(
				new CustomEvent(GET_STARTED_PROJECT_TAB_EVENT, {
					detail: { projectId, tab: activeTab },
				}),
			);
		}, 0);
		return () => clearTimeout(id);
	}, [activeTab, projectId, data?.project?.id, tabCustomization.ready]);

	// Include tab-preference loading in the overall gate so neither the tab
	// bar nor a content branch paints a set it is about to hide. The
	// preference queries run in parallel with projects.get and are cached
	// across consumers, so this adds no extra round trip. Without a project there
	// is no tab bar to wait for. A viewer with no project row is refused these
	// documents, and a panel mounting in the fallback refetches the refusal, so
	// waiting here would swap the fallback for the skeleton in an endless loop.
	const project = data?.project;
	const isLoading =
		isQueryLoading || (project !== undefined && !tabCustomization.ready);
	// Same gate as Settings → Repositories' Add Repository button.
	const canConnectRepositories =
		project?.canEditSettings ?? project?.userRole === "owner";
	// Same gate as Settings → Knowledge, whose meeting cards the "Add meeting"
	// actions open (Fizzy #3507), so no entry point offers more than that page.
	const canManageMeetingSources =
		project?.canEditSettings ??
		(project?.userRole === "owner" ||
			project?.userRole === "project_admin");

	// Quick-access shortcuts (#1694). Gated on the project having actually
	// resolved and not being soft-deleted, so the not-found and restore views
	// below never record a visit. Not gated by the feature flag — see the hook.
	useRecordProjectVisit({
		projectId,
		organizationId: organizationId ?? null,
		enabled: !!project && !project.deletedAt,
	});

	// Feed the global Fabric Agent a BOUNDED summary of the test cases the user
	// is viewing — fetched only while the QA tab is active (so no cost on
	// any other tab) and capped at 20 rows. Makes the bottom-circle agent
	// test-case-aware on the page without embedding the full list.
	const testCasesContextQuery = useQuery({
		...orpc.projects.testCases.list.queryOptions({
			input: {
				projectId,
				organizationId: organizationId ?? null,
				limit: 20,
				includeSummary: true,
			},
		}),
		enabled: activeTab === "test-cases",
		staleTime: 30_000,
	});
	const testCasesContext = useMemo(() => {
		const d = testCasesContextQuery.data;
		if (!d || d.total === 0) {
			return null;
		}
		const rows = (d.items ?? [])
			.slice(0, 15)
			.map((c) => {
				const status =
					c.currentResult && c.currentResult !== "NOT_RUN"
						? c.currentResult
						: c.state;
				return `${c.identifier}: ${c.title}${status ? ` [${status}]` : ""}`;
			})
			.join("; ");
		const more = d.total > 15 ? ` …and ${d.total - 15} more` : "";
		return `${d.total} test case(s) in this project — ${rows}${more}`;
	}, [testCasesContextQuery.data]);

	const fabricAgentContext = useMemo(() => {
		const base = project
			? {
					projectId,
					projectName: project.name,
					repositoryUrl: project.repositoryUrl ?? null,
					repositoryOwner: project.repositoryOwner ?? null,
					repositoryName: project.repositoryName ?? null,
				}
			: { projectId };
		return {
			...base,
			...(testCasesContext ? { testCasesContext } : {}),
			...(activeTab === "artifacts"
				? { surface: "artifact" as const }
				: {}),
		};
	}, [project, projectId, testCasesContext, activeTab]);

	useRegisterFabricAgentContext(fabricAgentContext);
	// Where the user is, for the Fabric Agent: this project, then the tab
	// actually shown (the address can name another one).
	useRegisterFabricAgentPlace(
		project
			? {
					level: 1,
					text: `Project: ${project.name} (project id ${projectId})`,
				}
			: null,
	);
	useRegisterFabricAgentPlace({
		level: 2,
		text:
			projectTabPlace(activeTab) ??
			`Tab: ${activeTabLabel ?? "Overview"}`,
	});

	// Handle real-time document and context changes. A document change reads
	// the project and its documents list again once per short gather, not per
	// event: a generation run nudges every section it writes (Fizzy #2946).
	// The handler keeps one identity, so the realtime connection stays put.
	const handleDocumentChange = useDocumentChangeRefresh({
		projectId,
		organizationId,
	});

	const handleContextChange = useCallback(
		(_event: ContextChangeEvent) => {
			// Refetch project data when contexts change
			refetch();
		},
		[refetch],
	);

	// The project page's ONE presence connection. It stays here, above the
	// loading / not-found / deleted branches, so join and leave don't churn as
	// those branches flip. Everything else on the page that needs presence
	// reads it from the provider below instead of calling the hook again —
	// a second call is a second join, heartbeat interval and SSE stream.
	const presence = useProjectPresence({
		projectId,
		activeTab,
		onDocumentChange: handleDocumentChange,
		onContextChange: handleContextChange,
		enabled: !!user?.id,
	});

	// Restore mutation for deleted projects
	const restoreMutation = useMutation({
		mutationFn: async () => {
			return await orpcClient.projects.restore({ id: projectId });
		},
		onSuccess: () => {
			toast.success("Project restored successfully");
			queryClient.invalidateQueries({ queryKey: ["projects"] });
			refetch();
		},
		onError: (error) => {
			toast.error("Failed to restore project", {
				description:
					error instanceof Error ? error.message : String(error),
			});
		},
	});

	// Permanent delete mutation for deleted projects
	const permanentDeleteMutation = useMutation({
		mutationFn: async () => {
			return await orpcClient.projects.permanentDelete({ id: projectId });
		},
		onSuccess: () => {
			toast.success("Project permanently deleted");
			queryClient.invalidateQueries({ queryKey: ["projects"] });
			router.push(basePath ? `${basePath}/projects` : "/app/projects");
		},
		onError: (error) => {
			toast.error("Failed to permanently delete project", {
				description:
					error instanceof Error ? error.message : String(error),
			});
		},
	});

	const handleRestore = () => {
		restoreMutation.mutate();
	};

	const handlePermanentDelete = (projectName: string) => {
		confirm({
			title: "Permanently Delete Project",
			message: `Are you sure you want to PERMANENTLY delete "${projectName}"? This will delete all documents, contexts, and data. This action CANNOT be undone.`,
			confirmLabel: "Delete Forever",
			cancelLabel: "Cancel",
			destructive: true,
			onConfirm: () => {
				permanentDeleteMutation.mutate();
			},
		});
	};

	// Calculate days until permanent deletion for deleted projects
	const getDaysUntilDeletion = (
		scheduledDate: Date | string | null | undefined,
	) => {
		if (!scheduledDate) {
			return null;
		}
		const deleteDate = new Date(scheduledDate);
		const now = new Date();
		const diffMs = deleteDate.getTime() - now.getTime();
		const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
		return diffDays;
	};

	if (isLoading) {
		return (
			<div className="space-y-6">
				<Skeleton className="h-32 w-full rounded-lg" />
				<Skeleton className="h-12 w-full rounded-lg" />
				<Skeleton className="h-96 w-full rounded-lg" />
			</div>
		);
	}

	if (!project) {
		return (
			<ProjectReportsOnlyFallback
				projectId={projectId}
				error={projectError}
				unavailable={
					<ProjectUnavailable
						error={projectError}
						basePath={basePath}
						onRetry={() => refetch()}
						isRetrying={isProjectFetching}
					/>
				}
			/>
		);
	}

	// Show deleted project view if the project is soft-deleted
	if (project.deletedAt) {
		const canDeleteProject = project.userRole === "owner";
		if (!canDeleteProject) {
			return (
				<div className="flex flex-col items-center justify-center py-12">
					<div className="mb-4 rounded-lg bg-muted p-4">
						<FolderIcon className="size-8 text-muted-foreground" />
					</div>
					<p className="mb-2 font-medium text-foreground/70">
						Project not found
					</p>
					<p className="mb-6 text-muted-foreground text-sm">
						The project you're looking for doesn't exist or you
						don't have access.
					</p>
					<Button
						onClick={() =>
							router.push(
								basePath
									? `${basePath}/projects`
									: "/app/projects",
							)
						}
						className="gap-2"
					>
						Back to Projects
					</Button>
				</div>
			);
		}
		const daysUntilDeletion = getDaysUntilDeletion(
			project.scheduledPermanentDeleteAt,
		);
		const projectsUrl = basePath ? `${basePath}/projects` : "/app/projects";

		return (
			<div className="space-y-6">
				{/* Breadcrumb */}
				<PageBreadcrumbs
					items={[
						{ label: "Projects", href: projectsUrl },
						{ label: project.name },
					]}
				/>

				{/* Deleted Project Warning Card */}
				<div className="flex flex-col items-center justify-center py-12">
					<div className="mb-6 rounded-lg bg-destructive/10 p-6">
						<AlertTriangleIcon className="size-12 text-destructive" />
					</div>

					<h2 className="mb-2 font-bold text-2xl text-foreground">
						{project.name}
					</h2>

					<p className="mb-2 font-medium text-foreground/70">
						This project is in the trash
					</p>

					<p className="mb-4 text-muted-foreground text-sm text-center max-w-md">
						{canDeleteProject
							? "This project was deleted and is scheduled for permanent removal. You can restore it to continue working on it, or delete it permanently."
							: "This project was deleted and is scheduled for permanent removal."}
					</p>

					{/* Countdown */}
					{daysUntilDeletion !== null && (
						<div className="mb-6 px-4 py-2 rounded-lg bg-destructive/10 border border-destructive/20">
							<p className="text-destructive font-medium text-sm">
								{daysUntilDeletion <= 0
									? "Will be permanently deleted soon"
									: daysUntilDeletion === 1
										? "1 day until permanent deletion"
										: `${daysUntilDeletion} days until permanent deletion`}
							</p>
						</div>
					)}

					{/* Actions */}
					<div className="flex flex-col sm:flex-row gap-3">
						{canDeleteProject && (
							<>
								<Button
									variant="outline"
									onClick={handleRestore}
									disabled={restoreMutation.isPending}
									className="gap-2"
								>
									<RotateCcwIcon className="size-4" />
									{restoreMutation.isPending
										? "Restoring..."
										: "Restore Project"}
								</Button>

								<Button
									variant="destructive"
									onClick={() =>
										handlePermanentDelete(project.name)
									}
									disabled={permanentDeleteMutation.isPending}
									className="gap-2"
								>
									<Trash2Icon className="size-4" />
									{permanentDeleteMutation.isPending
										? "Deleting..."
										: "Delete Permanently"}
								</Button>
							</>
						)}
					</div>

					<Button
						variant="ghost"
						onClick={() => router.push(projectsUrl)}
						className="mt-6 text-muted-foreground"
					>
						Back to Projects
					</Button>
				</div>
			</div>
		);
	}

	const inspectingRun = activeTab === "stories" && !!loopStory;
	const shouldHideChrome =
		inspectingRun || (isFocusMode && activeTab === "atlas");

	return (
		<div data-project-workspace="" className="min-w-0 flex-1 space-y-2">
			{/* Per-project role confirmation (Fizzy #2264, AC6-AC10). Mounted
			  BELOW the `!project` and `project.deletedAt` guards above, so it
			  can never fire on a not-found or soft-deleted view — the same
			  discipline `useRecordProjectVisit`'s `enabled` follows. The
			  component decides for itself whether to open. */}
			<ProjectRoleConfirmationPrompt
				key={`role-confirmation-${projectId}`}
				projectId={projectId}
				organizationId={organizationId ?? null}
			/>
			{inspectingRun && <ProjectReadinessPanel hidden compact />}
			{!shouldHideChrome && (
				<>
					{/* Roadmap and Settings use an editable project trail in the header. */}
					{/* The provider has to enclose every presence consumer on
					    the page. Today that is just the avatar stack inside
					    ProjectHeader; anything else that needs presence goes
					    inside here too rather than calling the hook again. */}
					<ProjectPresenceProvider value={presence}>
						<ProjectHeader
							project={project}
							currentUserId={user?.id}
							organizationId={organizationId}
							canEdit={
								project.userRole === "owner" ||
								project.userRole === "editor"
							}
						/>
					</ProjectPresenceProvider>

					{/* Readiness panel. Sits in the banner slot directly beneath the
					    title — the "project header/title area" the criteria ask for
					    — rather than in the route-group layout, which can only
					    render above the breadcrumb. Mounting it here also tells the
					    layout's fallback to stand down. */}
					<ProjectReadinessPanel compact />
				</>
			)}

			{/* The CLI-connection prompt (Fizzy #2457, R3). Same banner slot,
			    directly below the checklist it reads from — the prompt and the
			    "API Key for CLI" row its copy names are then in one place, so a
			    reader who dismisses the prompt can see where the option persists
			    rather than take our word for it.

			    Mounted OUTSIDE the chrome block above — the reason
			    `ProjectRoleConfirmationPrompt` is too — and hidden with a prop
			    rather than by that condition. Focus Mode is a toggle on this
			    page, not a navigation: unmounting the prompt for it would reset
			    the prompt's per-mount onboarding-yield latch and re-fire its
			    render event, counting one impression twice within a single
			    project visit. Its position between the readiness panel and the
			    scan banner is unchanged, and while hidden it occupies no space —
			    `space-y-*` skips a `[hidden]` child.

			    Keyed by project for the reason the role-confirmation prompt
			    above is: this page does not remount between projects,
			    and that latch is per-mount. Without it, a tour taken on one
			    project would keep the prompt suppressed on the next.

			    The project's name is passed straight from the object this
			    component already holds — the issuing view names the project in
			    its starter instruction, and that is not worth a second read of a
			    project already on screen. */}
			<CliConnectionNudge
				key={`cli-nudge-${projectId}`}
				hidden={shouldHideChrome}
				organizationId={organizationId ?? null}
				organizationSlug={organizationSlug}
				projectName={project.name}
			/>

			{/* Code Analysis Progress Banner */}
			{!shouldHideChrome &&
				(project.codeAnalysisStatus === "SCANNING" ||
					project.codeAnalysisStatus === "FAILED") && (
					<CodeAnalysisBanner
						projectId={projectId}
						canEdit={project.canUpdateProject ?? false}
						onComplete={() => refetch()}
					/>
				)}

			{/* Enhanced Tabs */}
			<div className="min-w-0 w-full">
				<div className={shouldHideChrome ? "hidden" : undefined}>
					{/* Tab bar — one hairline row. The viewer's tabs run in their
					    saved order; whatever does not fit folds into a "Tools" menu
					    grouped by what the tab is for, and Settings is pinned at the
					    right edge beside the customize control. Nothing scrolls, so
					    no tab is ever hidden by position alone. */}
					<div className="flex items-end gap-2 border-b border-border">
						<div
							ref={setTabRow}
							className="relative flex min-w-0 flex-1 items-end gap-1 overflow-hidden"
						>
							{rowTabs.map((tab, index) => (
								<ProjectTabButton
									key={tab.id}
									{...resolveProjectTabPaint(
										tab.id,
										tabCustomization.prefs,
									)}
									label={tabLabel(tab)}
									icon={tab.icon}
									isActive={activeTab === tab.id}
									anchor={`project-tab-${tab.id}`}
									beta={showBetaLabel && isBetaTab(tab.id)}
									overflowed={index >= inlineCount}
									onIntent={warmupFor(tab.id)}
									onSelect={() => {
										startTransition(() =>
											setActiveTab(tab.id),
										);
									}}
									registerRef={(el) => {
										if (el) {
											tabRefs.current.set(tab.id, el);
										} else {
											tabRefs.current.delete(tab.id);
										}
									}}
								/>
							))}
							{overflowTabs.length > 0 && (
								<DropdownMenu modal={false}>
									<DropdownMenuTrigger asChild>
										<button
											ref={setMoreTrigger}
											type="button"
											aria-current={
												activeOverflowTab
													? "page"
													: undefined
											}
											className={cn(
												"-mb-px relative flex min-w-0 max-w-full shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-2 pt-2 pb-2 text-[0.8125rem] transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
												activeOverflowTab
													? "border-foreground font-medium text-foreground"
													: "border-transparent text-muted-foreground hover:text-foreground",
											)}
										>
											{/* Each overflowed tab's onboarding anchor lands
											    here, so a tour step that spotlights a tab
											    the row could not fit spotlights the menu that
											    holds it instead of an invisible button. */}
											{overflowTabs.map((tab) => (
												<span
													key={tab.id}
													aria-hidden="true"
													data-onboarding-target={`project-tab-${tab.id}`}
													className="pointer-events-none absolute inset-0"
												/>
											))}
											{/* Capped so a long name cannot push the
											    chevron past the row's clipped edge. */}
											<span className="max-w-40 truncate">
												{activeOverflowTab
													? tabLabel(
															activeOverflowTab,
														)
													: _t("projectBrief.tools")}
											</span>
											<ChevronDownIcon
												aria-hidden="true"
												className="size-3.5 text-muted-foreground"
											/>
										</button>
									</DropdownMenuTrigger>
									<DropdownMenuContent
										align="end"
										sideOffset={6}
										className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-60 overflow-y-auto rounded-lg p-1.5"
									>
										<div className="space-y-1">
											{overflowGroups.map((group) => (
												<div key={group.label}>
													<p className="px-2.5 pt-2 pb-1 text-xs font-medium text-muted-foreground">
														{_t(
															`projectBrief.groups.${group.label}`,
														)}
													</p>
													{group.tabs.map((tab) => {
														const Icon = tab.icon;
														const isActive =
															activeTab ===
															tab.id;
														const beta =
															showBetaLabel &&
															isBetaTab(tab.id);
														return (
															<DropdownMenuItem
																key={tab.id}
																aria-current={
																	isActive
																		? "page"
																		: undefined
																}
																onPointerEnter={warmupFor(
																	tab.id,
																)}
																aria-label={
																	beta
																		? `${tabLabel(tab)} (Beta)`
																		: tabLabel(
																				tab,
																			)
																}
																onSelect={() =>
																	startTransition(
																		() =>
																			setActiveTab(
																				tab.id,
																			),
																	)
																}
																className={cn(
																	"flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors",
																	isActive
																		? "bg-accent text-foreground"
																		: "text-foreground/80 hover:bg-accent hover:text-foreground",
																)}
															>
																<Icon
																	aria-hidden="true"
																	className="size-4 shrink-0 text-muted-foreground"
																/>
																{tabLabel(tab)}
																{beta && (
																	<span className="ml-auto rounded-sm bg-highlight/15 px-1 py-px font-medium text-[10px] text-highlight uppercase tracking-wide">
																		Beta
																	</span>
																)}
															</DropdownMenuItem>
														);
													})}
												</div>
											))}
										</div>
									</DropdownMenuContent>
								</DropdownMenu>
							)}
						</div>
						<div className="flex shrink-0 items-end gap-1">
							{settingsTab && (
								<ProjectTabButton
									{...resolveProjectTabPaint(
										settingsTab.id,
										tabCustomization.prefs,
									)}
									label={settingsTab.label}
									icon={settingsTab.icon}
									isActive={activeTab === "settings"}
									anchor="project-tab-settings"
									beta={false}
									onSelect={() => {
										startTransition(() =>
											setActiveTab("settings"),
										);
									}}
									registerRef={() => {}}
								/>
							)}
							{/* Per-user tab customization (card #1837). The dialog
							    drafts locally and persists on Done. */}
							<button
								type="button"
								onClick={() => setCustomizeOpen(true)}
								aria-label="Customize tabs"
								title="Customize tabs"
								className="mb-1 flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground"
							>
								<Settings2Icon
									aria-hidden="true"
									className="size-4 shrink-0"
								/>
							</button>
						</div>
					</div>
				</div>

				<CustomizeProjectTabsDialog
					open={customizeOpen}
					onOpenChange={setCustomizeOpen}
					tabs={tabs}
					config={tabCustomization.config}
					prefs={tabCustomization.prefs}
					saving={tabCustomization.savePrefs.isPending}
					onSave={(prefs) =>
						tabCustomization.savePrefs.mutate(prefs, {
							onSuccess: () => setCustomizeOpen(false),
							onError: (error) => {
								toast.error(
									"Couldn't save your tab preferences",
									{
										description:
											error instanceof Error
												? error.message
												: String(error),
									},
								);
							},
						})
					}
				/>

				{/* Keep the tab surface still when the active project section changes. */}
				<div className={shouldHideChrome ? undefined : "mt-3"}>
					<div key={activeTab} className="min-w-0">
						{activeTab === "overview" && (
							<ProjectOverview
								visibleTabs={visibleTabs.map((tab) => tab.id)}
								project={project}
								projectId={projectId}
								organizationId={organizationId}
								onProjectUpdated={refetch}
								onNavigateToTab={setActiveTab}
							/>
						)}
						{activeTab === "daily-brief" && (
							<DailyBriefTab
								projectId={projectId}
								organizationId={organizationId ?? null}
								project={project}
							/>
						)}
						{activeTab === "meeting-digest" && (
							<MeetingDigestTab
								projectId={projectId}
								organizationId={organizationId ?? null}
								userId={user?.id ?? ""}
								// #2170: named in the import confirmation, so
								// "add this to the project" is never a question
								// about which project.
								projectName={project.name}
								// An organization admin with no ProjectMember row
								// has `canEditSettings` and no role string, and
								// manages the same meetings from the Context tab.
								canEdit={
									canManageMeetingSources ||
									[
										"owner",
										"admin",
										"project_admin",
										"PROJECT_ADMIN",
									].includes(project.userRole as string)
								}
								meetingSources={
									canManageMeetingSources
										? project
										: undefined
								}
							/>
						)}
						{activeTab === "release-notes" && (
							<ReleaseNotesList project={project} />
						)}
						{activeTab === "documents" && (
							<div className="space-y-6">
								{/* A batch generation paused for a ChatGPT
								    plan reset (Fizzy #2770). */}
								<PausedBatchNotice
									projectId={projectId}
									organizationId={organizationId}
								/>
								<DocumentsList
									projectId={projectId}
									enableDelete
									// The permission the document update itself
									// enforces. Reading the role here left out
									// project admins, who hold it too.
									canEdit={project.canUpdateProject}
								/>
							</div>
						)}
						{activeTab === "decisions" && (
							<DecisionsList
								projectId={projectId}
								canEdit={[
									"owner",
									"editor",
									"admin",
									"project_admin",
									"PROJECT_ADMIN",
								].includes(project.userRole as string)}
								canDelete={[
									"owner",
									"admin",
									"project_admin",
									"PROJECT_ADMIN",
								].includes(project.userRole as string)}
							/>
						)}
						{activeTab === "stories" && (
							<StoriesRoadmap
								projectId={projectId}
								organizationSlug={organizationSlug}
							/>
						)}
						{activeTab === "test-cases" && (
							<TestCasesList
								projectId={projectId}
								canEdit={[
									"owner",
									"editor",
									"admin",
									"project_admin",
									"PROJECT_ADMIN",
								].includes(project.userRole as string)}
								canDelete={[
									"owner",
									"admin",
									"project_admin",
									"PROJECT_ADMIN",
								].includes(project.userRole as string)}
								generateManualTestCases={
									project.generateManualTestCases ?? true
								}
							/>
						)}
						{activeTab === "publishing-suite" && (
							<PublishingSuiteList
								projectId={projectId}
								organizationId={organizationId ?? null}
								canEdit={project.canPublish ?? false}
							/>
						)}
						{activeTab === "context" &&
							organizationId &&
							user?.id && (
								<ProtectedDashboardContext
									key={`${projectId}:${organizationId}:${user.id}`}
									projectId={projectId}
									organizationId={organizationId}
									userId={user.id}
								/>
							)}
						{activeTab === "context" && (
							<ProjectContextsList
								canRetryUploads={
									project.canUpdateProject === true
								}
								workspace={
									user?.id && organizationId
										? {
												viewerId: user.id,
												projectName: project.name,
												basePath,
												canHandoff:
													project.canUpdateProject ===
													true,
											}
										: undefined
								}
								projectId={projectId}
								onConnectRepository={
									user?.id && canConnectRepositories
										? () => setConnectRepositoryOpen(true)
										: undefined
								}
								meetingActions={
									canManageMeetingSources ? (
										<ContextMeetingActions
											parlumeEnabled={parlumeEnabled}
											basePath={basePath}
											projectId={projectId}
											organizationId={
												organizationId ?? null
											}
											project={project}
										/>
									) : undefined
								}
								meetingPlaceholders={
									<ContextMeetingPlaceholders
										projectId={projectId}
										organizationId={organizationId ?? null}
										project={
											canManageMeetingSources
												? project
												: undefined
										}
									/>
								}
								documentFolders={
									<DocumentFolderList
										projectId={projectId}
										organizationId={organizationId ?? null}
										onConnectedFolderIdsChange={
											setConnectedDocumentFolderIds
										}
									/>
								}
								connectedDocumentFolderIds={
									connectedDocumentFolderIds
								}
							/>
						)}
						{activeTab === "context" && user?.id && (
							<Dialog
								open={connectRepositoryOpen}
								onOpenChange={setConnectRepositoryOpen}
							>
								<DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
									<DialogHeader>
										<DialogTitle>
											Connect repository
										</DialogTitle>
										<DialogDescription>
											The same repositories as Settings →
											Repositories.
										</DialogDescription>
									</DialogHeader>
									{connectRepositoryOpen && (
										<ProjectRepositoryIntegrationSettings
											project={project}
											currentUserId={user.id}
											startAdding
										/>
									)}
								</DialogContent>
							</Dialog>
						)}
						{activeTab === "coding-instructions" && (
							<CodingInstructionsTab
								projectId={projectId}
								projectName={project.name}
								canEdit={project.canEditInstructions ?? false}
								canReview={
									project.canReviewInstructions ?? false
								}
								readOnlyMode={project.readOnlyMode ?? false}
							/>
						)}
						{activeTab === "diagrams" && (
							<DiagramsList projectId={projectId} />
						)}
						{activeTab === "reports" && (
							<ProjectReports projectId={projectId} />
						)}
						{activeTab === "usage" && (
							<ProjectUsage
								projectId={projectId}
								excludesParlumeCosts={
									project?.canManageMembers === false
								}
							/>
						)}
						{activeTab === "problem-log" && (
							<ProblemLogTab
								projectId={projectId}
								// The server is the gate (PROBLEM_LOG_MANAGE); this only
								// hides a button the caller could not use.
								canManage={[
									"owner",
									"admin",
									"project_admin",
									"PROJECT_ADMIN",
								].includes(project.userRole as string)}
							/>
						)}
						{activeTab === "artifacts" && (
							<ProjectArtifactsList
								projectId={projectId}
								projectName={project.name}
								organizationSlug={organizationSlug}
							/>
						)}
						{activeTab === "weave" && (
							<WeaveDashboard projectId={projectId} />
						)}
						{activeTab === "agent-activity" && (
							<AgentActivityTab projectId={projectId} />
						)}
						{activeTab === "kanban" && (
							<div className="space-y-6">
								<LaunchFabricDesktopBar
									projectId={projectId}
									projectName={project.name}
								/>
								<ProjectSectionHero
									eyebrow="Coding Agents"
									title="Local coding agents, built in"
									description="Run AI coding agents directly from your local repository. Pick up features, implement changes, and sync progress back to Fabric automatically."
									getStartedPageId="kanban"
									aside={
										<div
											className="flex h-full flex-col justify-center gap-4"
											data-onboarding-target="kanban-quickstart"
										>
											<p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
												Quick start
											</p>
											<ol className="list-decimal space-y-3 pl-5 text-sm text-muted-foreground">
												<li>
													Open Launch Fabric Desktop
													for installation and launch
													options, or use Delegate to
													Remote Server to connect a
													personal or team server.
												</li>
												<li>
													Sign in to a coding backend
													and configure Git access on
													the execution host. Portal
													AI Connections configures
													workflows and chat
													separately.
												</li>
												<li>
													Choose a published feature
													in Roadmap and use Start
													work to assign it. Follow
													the actual run and remote
													session from that feature.
												</li>
											</ol>
											{kanbanStandaloneUrl && (
												<a
													href={kanbanStandaloneUrl}
													target="_blank"
													rel="noopener noreferrer"
													className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors"
												>
													<ExternalLinkIcon className="h-3 w-3" />
													Open in separate tab
												</a>
											)}
										</div>
									}
								/>
								<div
									className="h-[calc(100vh-8rem)] min-h-[900px] overflow-hidden rounded-lg border border-border"
									data-onboarding-target="kanban-board"
								>
									<ProjectKanbanRouteView
										projectId={projectId}
										organizationSlug={organizationSlug}
										embedded
										onStandaloneUrlReady={(url) => {
											try {
												const parsed = new URL(url);
												setKanbanStandaloneUrl(
													`${parsed.origin}${parsed.pathname}`,
												);
											} catch {
												setKanbanStandaloneUrl(url);
											}
										}}
									/>
								</div>
							</div>
						)}
						{activeTab === "security" && (
							<SecurityAccessibilityPage
								projectId={projectId}
								organizationId={organizationId}
							/>
						)}
						{activeTab === "outcomes" && showOutcomesTab && (
							<ProjectOutcomesTab
								projectId={projectId}
								organizationId={organizationId}
								canManageGovernance={
									project.canManageGovernance ??
									project.userRole === "owner"
								}
								canEdit={
									project.userRole === "owner" ||
									project.userRole === "project_admin" ||
									project.userRole === "editor"
								}
							/>
						)}
						{activeTab === "settings" && (
							<ProjectSettings
								project={project}
								canDelete={project.userRole === "owner"}
								tabMeta={tabs}
								currentUserId={user?.id}
							/>
						)}
						{activeTab === "atlas" && (
							<ProjectAtlas
								projectId={projectId}
								organizationSlug={organizationSlug}
							/>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}
