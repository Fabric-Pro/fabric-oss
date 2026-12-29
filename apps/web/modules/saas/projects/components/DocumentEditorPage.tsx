"use client";

import { CopilotKit } from "@copilotkit/react-core";
import "@copilotkit/react-ui/styles.css";
import { isDeprecatedDocumentType } from "@repo/utils/document-type-catalog";
import { isGlossyEligible } from "@repo/utils/glossy/eligibility";
// The context, not `useSession`: that hook throws outside a provider, and
// the page only needs the member's id to recognise its own saves.
import { SessionContext } from "@saas/auth/lib/session-context";
import { useIsGuestInOrg } from "@saas/organizations/hooks/use-is-guest-in-org";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import {
	AI_SIDEBAR_CONTENT_SHIFT_CLASS,
	useAiSidebarExpanded,
} from "@saas/shared/components/copilot/ai-sidebar-layout";
import {
	AssistantThreadProvider,
	useAssistantThreadId,
} from "@saas/shared/components/copilot/assistant-thread";
import { CopilotChatSessionProvider } from "@saas/shared/components/copilot/CopilotChatSessionProvider";
import type { MessageAttachmentListItem } from "@saas/shared/components/copilot/MessageAttachmentList";
import { useCopilotErrorHandler } from "@saas/shared/components/copilot/use-copilot-error-handler";
import { useFeatureFlag } from "@saas/shared/components/FeatureFlagProvider";
import { useFullscreen } from "@saas/shared/contexts/FullscreenContext";
import { shellDockOffsetClass } from "@saas/shared/lib/shell-layout";
import { SubscribeToggle } from "@saas/subscriptions/components/SubscribeToggle";
import { getAvatarInitials } from "@shared/lib/avatar-initials";
import { orpc } from "@shared/lib/orpc-query-utils";
import {
	type QueryClient,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { Alert, AlertDescription } from "@ui/components/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@ui/components/avatar";
import { Badge } from "@ui/components/badge";
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbSeparator,
} from "@ui/components/breadcrumb";
import { Button } from "@ui/components/button";
import { Skeleton } from "@ui/components/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@ui/components/tabs";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "@ui/components/tooltip";
import {
	AlertCircleIcon,
	ArrowLeftIcon,
	HomeIcon,
	Loader2Icon,
	SparklesIcon,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import type { ErrorInfo, ReactNode } from "react";
import {
	Component,
	useCallback,
	useContext,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import { type DocumentChangeEvent, useProjectPresence } from "../hooks";
import {
	needsLegacyGlossyEdition,
	useLegacyGlossyEdition,
} from "../hooks/use-legacy-glossy-edition";
import {
	getVersionStepPollInterval,
	isDocumentGenerationRunning,
	type VersionStepWatch,
} from "../lib/document-pipeline";
import { editorDocumentInput } from "../lib/editor-document-input";
import { buildGlossyEditionRoute } from "../lib/stories/routes";
import { DocumentModelContext } from "./copilot/DocumentModel";
import { DocumentAutoRefreshToggle } from "./DocumentAutoRefreshToggle";
import { DocumentDownloadDropdown } from "./DocumentDownloadDropdown";
import { DocumentEditor, getDocumentTypeLabel } from "./DocumentEditor";
import { DocumentEditorAiUnavailable } from "./DocumentEditorAiUnavailable";
import { DocumentTitleInlineEdit } from "./DocumentTitleInlineEdit";
import {
	DeprecatedDocumentTypeBadge,
	FeaturesDeprecationNotice,
} from "./FeaturesDeprecationNotice";
import type { ApplyRecommendationRequest } from "./proposal-artifact/FindingResponseControls";
import {
	describeGenerationRefusal,
	isRegenerateToastWarning,
	readSameRequest,
	resolveRegenerateToastKey,
} from "./proposal-artifact/generation-feedback";
import { ProposalAnalysisPanel } from "./proposal-artifact/ProposalAnalysisPanel";
import { ProposalLiveSections } from "./proposal-artifact/ProposalLiveSections";
import { ProposalStylePanel } from "./proposal-artifact/ProposalStylePanel";
import {
	analysisTabIndicator,
	awaitingAnalysisOfLatestGeneration,
	proposalAnalysisQueryKey,
	useProposalAnalysis,
} from "./proposal-artifact/use-proposal-analysis";
import {
	type ProposalThemeRootProps,
	ProposalThemeStyle,
	useProposalTheme,
} from "./proposal-artifact/use-proposal-theme";
import {
	type SectionRevisionRequest as EditorSectionRevisionRequest,
	type SectionRevisionOutcome,
	sectionRevisionReasonKey,
} from "./proposal-artifact/useSectionRevision";
import {
	useWebResearchAvailability,
	webResearchToSend,
} from "./web-research/use-web-research-availability";
import { WebResearchOption } from "./web-research/WebResearchOption";

// Error boundary to catch CopilotKit initialization failures. The fallback
// must not mount anything that calls a CopilotKit hook — `<DocumentEditor>`
// does, unconditionally, and on 1.70 those throw without a provider above
// them, so it cannot be the fallback (Fizzy #2393). The fallback receives
// the caught error so the AI-free panel can surface its message.
class CopilotErrorBoundary extends Component<
	{ children: ReactNode; fallback: (error: Error | null) => ReactNode },
	{ hasError: boolean; error: Error | null }
> {
	constructor(props: {
		children: ReactNode;
		fallback: (error: Error | null) => ReactNode;
	}) {
		super(props);
		this.state = { hasError: false, error: null };
	}

	static getDerivedStateFromError(error: Error) {
		return { hasError: true, error };
	}

	componentDidCatch(error: Error, errorInfo: ErrorInfo) {
		console.error(
			"[CopilotErrorBoundary] CopilotKit failed to initialize:",
			error,
			errorInfo,
		);
	}

	render() {
		if (this.state.hasError) {
			return this.props.fallback(this.state.error);
		}
		return this.props.children;
	}
}

/**
 * The editor's way to the document's Glossy page (Fizzy #2589, R1). A gated
 * masthead control like `DocumentAutoRefreshToggle`: nothing renders unless
 * the organization has the `GLOSSY_EDITION` rollout gate on (R40) and the
 * document type is Glossy-eligible (R2). Viewers get it too — the page shows
 * them the preview and downloads.
 *
 * A Proposal under the `PROPOSAL_ARTIFACT` gate is written client-ready and
 * needs no Glossy edition, so it keeps the link only while a published legacy
 * edition exists to open (Fizzy #2801).
 */
function GlossyVersionLink({
	href,
	projectId,
	documentId,
	documentType,
}: {
	/** Absent outside an organization route: the Glossy page has no other. */
	href: string | null;
	projectId: string;
	documentId: string;
	documentType: string | null | undefined;
}) {
	const enabled = useFeatureFlag("GLOSSY_EDITION");
	const proposalArtifactEnabled = useFeatureFlag("PROPOSAL_ARTIFACT");
	const eligible = enabled && !!href && isGlossyEligible(documentType ?? "");
	const needsLegacyEdition = needsLegacyGlossyEdition(
		documentType,
		proposalArtifactEnabled,
	);
	const hasLegacyEdition = useLegacyGlossyEdition(
		projectId,
		documentId,
		eligible && needsLegacyEdition,
	);
	if (
		!eligible ||
		!href ||
		(needsLegacyEdition && hasLegacyEdition !== true)
	) {
		return null;
	}
	return <GlossyVersionLinkButton href={href} />;
}

function GlossyVersionLinkButton({ href }: { href: string }) {
	const t = useTranslations("projects.glossyEntry");
	return (
		<Button variant="ghost" size="sm" asChild className="shrink-0">
			<Link href={href}>
				<SparklesIcon className="size-4" aria-hidden="true" />
				{t("editorLink")}
			</Link>
		</Button>
	);
}

/** The tabs of a Proposal's page in artifact mode (Fizzy #2801). */
type ProposalArtifactTab = "main" | "analysis" | "style";

/**
 * A section revision on its way to Main (Fizzy #2946): a finding's
 * recommendation, or a member's instruction from a section heading. The
 * editor drafts the section's revision and reviews it, then settles the
 * request by its `id`.
 */
type SectionRevisionRequest =
	| {
			kind: "FINDING";
			id: string;
			runId: string;
			findingId: string;
			stableKey: string;
	  }
	| {
			kind: "INSTRUCTION";
			id: string;
			sectionKey: string;
			instruction: string;
	  };

/**
 * What the Internal Analysis tab shows beside its label. Each state carries
 * words, not only an icon or a colour: a spinner says it is waiting or
 * running, a finished run says how many findings are Blocking, and a failed
 * one says so.
 */
function AnalysisTabIndicator({
	indicator,
}: {
	indicator: ReturnType<typeof analysisTabIndicator>;
}) {
	const t = useTranslations(
		"projects.proposalArtifactPage.analysisIndicator",
	);
	switch (indicator.kind) {
		case "pending":
		case "running":
			return (
				<Badge variant="info">
					<Loader2Icon
						className="motion-safe:animate-spin"
						aria-hidden="true"
					/>
					{t(indicator.kind)}
				</Badge>
			);
		case "complete":
			return indicator.blockingCount > 0 ? (
				<Badge variant="error">
					{t("blocking", { count: indicator.blockingCount })}
				</Badge>
			) : null;
		case "failed":
			return (
				<Badge variant="error">
					<AlertCircleIcon aria-hidden="true" />
					{t("failed")}
				</Badge>
			);
		default:
			return null;
	}
}

/**
 * Stands where the editor's prompt selector would: the run writes an
 * artifact Proposal from the library's client proposal prompt and ignores a
 * prompt chosen here (Fizzy #2801).
 */
function LibraryPromptLabel() {
	const t = useTranslations("projects.proposalArtifactEntry");
	return (
		<span
			className="inline-flex h-8 min-w-0 items-center rounded-md border border-border bg-muted/40 px-3 text-xs"
			title={t("libraryPromptHint")}
		>
			<span className="truncate">{t("libraryPrompt")}</span>
		</span>
	);
}

/**
 * The live Main of a generating Proposal, with the Retry a stalled run
 * offers. The editor that would otherwise offer it is hidden while the run
 * is under way, so the retry starts the run from here, as the documents
 * list's Regenerate does.
 *
 * A stalled run may still be running: the server then joins it instead of
 * starting another (Fizzy #2946), and the Retry says so, or says the run's
 * state could not be confirmed, rather than seeming to do nothing. A refusal
 * the server explains with a code is told in the reader's locale, with the
 * link that resolves it.
 *
 * Beside each Retry sits an unticked "Allow web research" option that
 * applies to that Retry alone.
 */
function ProposalLiveMain({
	projectId,
	documentId,
	organizationId,
	document,
	canRetry,
	themeRootProps,
}: {
	projectId: string;
	documentId: string;
	organizationId: string | null | undefined;
	document: {
		title: string;
		content: string | null;
		liveContent?: string | null;
		status?: string | null;
		generationProgress?: number | null;
		generationError?: string | null;
		generationStartedAt?: Date | string | null;
		updatedAt?: Date | string | null;
	};
	canRetry: boolean;
	themeRootProps?: ProposalThemeRootProps;
}) {
	const t = useTranslations("projects.proposalArtifactPage.live");
	const tRegenerateToast = useTranslations(
		"projects.documents.regenerateToast",
	);
	const tGenerationFeedback = useTranslations(
		"projects.proposalArtifact.generationFeedback",
	);
	const { basePath } = useOrganizationContext();
	const router = useRouter();
	const queryClient = useQueryClient();
	const retry = useMutation(
		orpc.projects.documents.generate.mutationOptions({
			onSuccess: (result, variables) => {
				// The run already under way decides between "already queued"
				// and "already running"; a live run the server could not
				// confirm asks for another try, and a ticked web research the
				// joined run will not do is said too. A new run needs no word,
				// and neither does this request's own ambiguous start, which
				// the server has already queued.
				const toastKey = resolveRegenerateToastKey({
					outcome: result?.outcome,
					documentStatus: document.status ?? null,
					requestedWebResearch: variables.allowWebResearch === true,
					sameRequest: readSameRequest(result),
				});
				if (isRegenerateToastWarning(toastKey)) {
					toast.warning(tRegenerateToast(toastKey));
				} else if (toastKey !== "started") {
					toast.info(tRegenerateToast(toastKey));
				}
				void queryClient.invalidateQueries({
					queryKey: orpc.projects.documents.get.queryKey({
						input: editorDocumentInput(
							documentId,
							projectId,
							organizationId,
						),
					}),
				});
			},
			onError: (error) => {
				const refusal = describeGenerationRefusal(error, {
					t: tGenerationFeedback,
					basePath,
				});
				if (refusal) {
					toast.error(refusal.message, {
						action: {
							label: refusal.catalog.label,
							onClick: () => router.push(refusal.catalog.href),
						},
					});
					return;
				}
				toast.error(t("retryFailed", { message: error.message }));
			},
		}),
	);
	// Consent for one Retry only: unticked whenever this view mounts, after
	// each Retry, and whenever the run writes or a new attempt starts. A
	// stalled run does not write, so a tick lasts exactly as long as the
	// stall it was given in and never reappears beside a later one.
	const [allowWebResearch, setAllowWebResearch] = useState(false);
	const runSnapshot = [document.generationStartedAt, document.updatedAt]
		.map((at) => (at ? new Date(at).getTime() : ""))
		.join("|");
	const [tickedInSnapshot, setTickedInSnapshot] = useState(runSnapshot);
	if (tickedInSnapshot !== runSnapshot) {
		setTickedInSnapshot(runSnapshot);
		setAllowWebResearch(false);
	}
	const webResearchAvailability = useWebResearchAvailability({
		projectId,
		enabled: canRetry,
	});

	// Wired only when `canRetry`, and the live pane shows the option beside
	// every Retry it shows, so a Retry always comes with the choice offered:
	// the request says what was chosen, `false` included.
	const handleRetry = () => {
		retry.mutate({
			id: documentId,
			allowWebResearch: webResearchToSend(
				allowWebResearch,
				webResearchAvailability,
			),
		});
		setAllowWebResearch(false);
	};

	return (
		<ProposalLiveSections
			liveContent={document.liveContent}
			savedContent={document.content}
			status={document.status ?? "GENERATING"}
			progress={document.generationProgress ?? 0}
			title={document.title}
			generationError={document.generationError}
			generationStartedAt={document.generationStartedAt}
			updatedAt={document.updatedAt}
			onRetry={canRetry ? handleRetry : undefined}
			isRetrying={retry.isPending}
			retryOption={
				canRetry ? (
					<WebResearchOption
						variant="compact"
						checked={allowWebResearch}
						onCheckedChange={setAllowWebResearch}
						availability={webResearchAvailability}
					/>
				) : undefined
			}
			themeRootProps={themeRootProps}
		/>
	);
}

/**
 * Keeps the scroll offsets inside `root` across it being hidden. A box with
 * `display: none` loses its offset, so every scroll inside is recorded and
 * written back when the subtree is shown again: switching tabs, or a
 * generation finishing, returns the editor where the reader left it.
 */
function useKeptScrollPositions(root: HTMLElement | null, shown: boolean) {
	const positionsRef = useRef(new Map<Element, number>());

	useEffect(() => {
		if (!root) {
			return;
		}
		const record = (event: Event) => {
			if (event.target instanceof Element) {
				positionsRef.current.set(event.target, event.target.scrollTop);
			}
		};
		root.addEventListener("scroll", record, {
			capture: true,
			passive: true,
		});
		return () => {
			root.removeEventListener("scroll", record, { capture: true });
		};
	}, [root]);

	useLayoutEffect(() => {
		if (!shown) {
			return;
		}
		for (const [element, top] of positionsRef.current) {
			if (element.isConnected) {
				element.scrollTop = top;
			} else {
				positionsRef.current.delete(element);
			}
		}
	}, [shown]);
}

/**
 * How long another member's `document_change` nudges are gathered into one
 * refetch of the document on a collaborative page.
 */
const DOCUMENT_CHANGE_GATHER_MS = 1_000;

/**
 * How long after it was sent a finished save of this tab still explains a
 * nudge carrying this member's id. The server sends the nudge before it
 * answers the save, so the nudge normally arrives while the save is pending;
 * the window covers a delivery that lags the answer.
 */
const OWN_SAVE_ECHO_WINDOW_MS = 10_000;

/**
 * Whether this tab's own save of the document explains a nudge carrying this
 * member's id. Each save explains one nudge at most, so it is claimed, and a
 * second nudge — the member's MCP client, API key or another tab writing at
 * the same moment — still refetches. A save that failed is no echo: a refused
 * save sends no nudge.
 */
function claimOwnSaveEcho(
	queryClient: QueryClient,
	documentId: string,
	claimed: Set<number>,
	now: number,
): boolean {
	const saves = queryClient.getMutationCache().findAll({
		mutationKey: orpc.projects.documents.update.mutationKey(),
		predicate: (mutation) =>
			(mutation.state.variables as { id?: unknown } | undefined)?.id ===
			documentId,
	});
	// Forget saves the cache has let go of, so the set never outgrows it.
	for (const id of claimed) {
		if (!saves.some((save) => save.mutationId === id)) {
			claimed.delete(id);
		}
	}
	const echo = saves.find(
		(save) =>
			!claimed.has(save.mutationId) &&
			((save.state.status === "pending" && !save.state.isPaused) ||
				(save.state.status === "success" &&
					now - save.state.submittedAt <= OWN_SAVE_ECHO_WINDOW_MS)),
	);
	if (!echo) {
		return false;
	}
	claimed.add(echo.mutationId);
	return true;
}

type Props = {
	projectId: string;
	documentId: string;
	organizationSlug?: string;
	/**
	 * Group D hydration props. The parent
	 * RSC page fetches the caller's most recent ACTIVE document-assistant
	 * conversation server-side and passes it down. The payload flows
	 * into `<HydratedMessagesProvider>` (mounted inside `<DocumentEditor>`
	 * around `<CopilotSidebar>`) where `<CustomMessages>` reads it to
	 * render historical turns immediately on first paint — avoiding the
	 * empty-greeting flash (AC-7) without depending on CopilotKit's
	 * unreliable `agent.messages` lifecycle.
	 *
	 * Defaults to `[]` / `null` / `"PROJECT_DOCUMENT"` to stay backwards-
	 * compatible with any callers that haven't been migrated yet (e.g.
	 * deep-link previews from Storybook stories).
	 */
	documentRefKind?: "PROJECT_DOCUMENT" | "USER_STORY";
	initialAssistantMessages?: ReadonlyArray<unknown>;
	initialAssistantConversationId?: string | null;
	/**
	 * Group E. Visibility metadata from the
	 * same SSR fetch as `initialAssistantConversationId`. Drives the
	 * visibility chip's pre-lock / post-lock state on first paint. Defaults
	 * to the brand-new-thread state.
	 */
	initialAssistantVisibility?: "SHARED" | "PRIVATE";
	initialAssistantVisibilityLockedAt?: string | null;
};

export function DocumentEditorPage({
	projectId,
	documentId,
	organizationSlug,
	documentRefKind = "PROJECT_DOCUMENT",
	initialAssistantMessages = [],
	initialAssistantConversationId = null,
	initialAssistantVisibility = "SHARED",
	initialAssistantVisibilityLockedAt = null,
}: Props) {
	const { setIsFullscreen, isRailExpanded } = useFullscreen();
	const { organizationId } = useOrganizationContext();
	const onCopilotError = useCopilotErrorHandler();
	const assistantThread = useAssistantThreadId(
		initialAssistantConversationId,
	);
	const router = useRouter();

	// Derive the list of message ids that came back from the SSR-loaded
	// conversation so `<CopilotPersistenceHook>` can pre-seed its dedupe
	// set. Without this, every page reload re-fires `appendTurnForDocument`
	// for each hydrated message (the server is idempotent on `message.id`
	// so no data harm, but each call costs an oRPC round-trip + DB read).
	// `useMemo` keeps the array reference stable across re-renders so the
	// downstream hook's `useRef + ref-guard` pattern doesn't re-seed on
	// every parent tick.
	const initialPersistedMessageIds = useMemo<readonly string[]>(() => {
		return initialAssistantMessages
			.map((m) => (m as { id?: unknown }).id)
			.filter((id): id is string => typeof id === "string");
	}, [initialAssistantMessages]);

	// Derive the per-message-id attachment map from the SSR-loaded
	// conversation envelope so the live `AttachmentRegistry` map is
	// pre-populated for every persisted user message that had file
	// uploads. Without this, the hydrated bubble falls back to the
	// legacy `[Attached: …]` filename caption until the next live
	// upload populates the registry — which means previews silently
	// disappear after every page reload.
	const initialAttachmentsByMessageId = useMemo<
		ReadonlyMap<string, MessageAttachmentListItem[]>
	>(() => {
		const m = new Map<string, MessageAttachmentListItem[]>();
		for (const raw of initialAssistantMessages) {
			if (!raw || typeof raw !== "object") {
				continue;
			}
			const msg = raw as {
				id?: unknown;
				role?: unknown;
				attachments?: unknown;
			};
			if (typeof msg.id !== "string") {
				continue;
			}
			if (msg.role !== "user") {
				continue;
			}
			if (!Array.isArray(msg.attachments)) {
				continue;
			}
			const batch = msg.attachments
				.filter(
					(a): a is Record<string, unknown> =>
						!!a && typeof a === "object",
				)
				.map((a) => ({
					id: typeof a.id === "string" ? a.id : undefined,
					s3Path: typeof a.s3Path === "string" ? a.s3Path : undefined,
					name: typeof a.name === "string" ? a.name : undefined,
					mimeType:
						typeof a.mimeType === "string" ? a.mimeType : undefined,
					sizeBytes:
						typeof a.sizeBytes === "number"
							? a.sizeBytes
							: undefined,
					kind:
						a.kind === "image" || a.kind === "file"
							? a.kind
							: undefined,
					previewUrl:
						typeof a.previewUrl === "string"
							? a.previewUrl
							: undefined,
				})) as MessageAttachmentListItem[];
			if (batch.length > 0) {
				m.set(msg.id, batch);
			}
		}
		return m;
	}, [initialAssistantMessages]);

	// Back URL — mirrors the breadcrumb's trail-end (Documents tab) so the
	// arrow lands on the same place the user came from.
	const backUrl = organizationSlug
		? `/app/${organizationSlug}/projects/${projectId}?tab=documents`
		: `/app/projects/${projectId}?tab=documents`;
	const handleClose = useCallback(() => {
		router.push(backUrl);
	}, [router, backUrl]);
	const roadmapUrl = organizationSlug
		? `/app/${organizationSlug}/projects/${projectId}?tab=stories`
		: `/app/projects/${projectId}?tab=stories`;

	// Slot mounts for the page-chrome action bar (line 3). DocumentEditor
	// portals its state-coupled chrome into these so the page-level layout
	// stays consistent with the feature editor's Line 3 pattern.
	const [actionSlotEl, setActionSlotEl] = useState<HTMLDivElement | null>(
		null,
	);
	const [saveSlotEl, setSaveSlotEl] = useState<HTMLDivElement | null>(null);
	// Sync-status slot lives on the breadcrumb row (line 2) so the user
	// sees presence/connection signals next to navigational context, while
	// the action bar stays focused on action buttons.
	const [syncSlotEl, setSyncSlotEl] = useState<HTMLDivElement | null>(null);

	// Track CopilotKit sidebar expanded state so the fixed-position page
	// shrinks its right edge to match the docked AI panel; without this the
	// document action bar gets hidden behind it.
	const isAiSidebarExpanded = useAiSidebarExpanded();

	// Set fullscreen mode on mount, reset on unmount
	useEffect(() => {
		setIsFullscreen(true);
		return () => {
			setIsFullscreen(false);
		};
	}, [setIsFullscreen]);

	// Wait for org context to load on org routes before querying
	const isOrgRoute = !!organizationSlug;
	const orgContextReady = !isOrgRoute || organizationId !== undefined;

	// IMPORTANT: Pass organizationId (null in personal context) so the
	// document fetch resolves the SAME tenant as the route, not the viewer's
	// session active-org. A mentioned user often opens the doc while their
	// active org differs; without this the fetch fell back to the wrong org
	// and 404'd. Mirrors the project query below.
	//
	// The editor polls this same query while a run is under way; this one
	// asks again for a short while after the run ends, so the version step
	// the run sends no nudge for reaches the header (Fizzy #2946). The watch
	// belongs to one query key: another document starts from none.
	const versionStepWatchRef = useRef<{
		queryHash: string;
		watch: VersionStepWatch;
	} | null>(null);
	const { data: documentData, isLoading: isDocumentLoading } = useQuery({
		...orpc.projects.documents.get.queryOptions({
			input: editorDocumentInput(documentId, projectId, organizationId),
		}),
		enabled: orgContextReady,
		refetchInterval: (query) => {
			const held = versionStepWatchRef.current;
			const { watch, interval } = getVersionStepPollInterval(
				held?.queryHash === query.queryHash ? held.watch : undefined,
				query.state.data?.document,
			);
			versionStepWatchRef.current = { queryHash: query.queryHash, watch };
			return interval;
		},
	});

	// IMPORTANT: Pass null explicitly for personal context to prevent
	// session fallback which could leak org data to personal pages
	const { data: projectData, isLoading: isProjectLoading } = useQuery({
		...orpc.projects.get.queryOptions({
			input: { id: projectId, organizationId },
		}),
		enabled: orgContextReady,
	});

	// A Proposal under the `PROPOSAL_ARTIFACT` gate is written in one run from
	// the library's client proposal prompt, whoever starts it. Its page — a
	// live Main tab, Internal Analysis and Style — is for members of the
	// owning organization; a project guest keeps today's page without the tabs
	// (Fizzy #2801), on the Proposal theme (Fizzy #2946).
	const proposalArtifactEnabled = useFeatureFlag("PROPOSAL_ARTIFACT");
	const isGuestInOrg = useIsGuestInOrg();
	const isArtifactProposal =
		proposalArtifactEnabled &&
		documentRefKind === "PROJECT_DOCUMENT" &&
		documentData?.document?.type === "PROPOSAL";
	const artifactMode = isArtifactProposal && !isGuestInOrg;
	const tTabs = useTranslations("projects.proposalArtifactPage.tabs");
	const [activeTab, setActiveTab] = useState<ProposalArtifactTab>("main");
	// The tab shown, read where a callback needs it as it is now.
	const activeTabRef = useRef<ProposalArtifactTab>(activeTab);
	activeTabRef.current = activeTab;
	const selectTab = useCallback((tab: ProposalArtifactTab) => {
		activeTabRef.current = tab;
		setActiveTab(tab);
	}, []);
	const tabIdBase = useId();
	const isGenerationRunning = isDocumentGenerationRunning(
		documentData?.document?.status ?? "",
	);
	// The latest generation's start lets the analysis keep looking for that
	// generation's run after it ends, without depending on a nudge.
	const analysisQuery = useProposalAnalysis({
		projectId,
		documentId,
		enabled: artifactMode,
		generationStartedAt: documentData?.document?.generationStartedAt,
		generationRunning: isGenerationRunning,
	});
	// A client-document Proposal wears the shared theme on its Main, for
	// members and project guests alike, so the page matches the PDF exported
	// later (Fizzy #2946). The server has the last word on whether it applies.
	const proposalTheme = useProposalTheme({
		projectId,
		documentId,
		enabled: isArtifactProposal,
	});
	// A client-document Proposal's diagrams take their role colours from the
	// theme, and offer Build with AI to members only (Fizzy #2946).
	const proposalVisuals = useMemo(
		() => ({ paint: proposalTheme.paint, isMember: !isGuestInOrg }),
		[proposalTheme.paint, isGuestInOrg],
	);
	// Between a generation's end and its run being recorded, what the tab
	// holds is the previous Main's run; a failed generation records none.
	const awaitingNewAnalysis =
		artifactMode &&
		documentData?.document?.status !== "FAILED" &&
		awaitingAnalysisOfLatestGeneration(analysisQuery.data, {
			generationStartedAt: documentData?.document?.generationStartedAt,
			generationRunning: isGenerationRunning,
		});
	// A guest gets neither the label, which names an internal library prompt,
	// nor the selector, whose choice the run would ignore for them as well:
	// `false`, not `undefined`, since the editor falls back to the selector
	// on a nullish value.
	const promptSelectorReplacement = useMemo(
		() =>
			isArtifactProposal ? (
				isGuestInOrg ? (
					false
				) : (
					<LibraryPromptLabel />
				)
			) : undefined,
		[isArtifactProposal, isGuestInOrg],
	);

	// The page switches on the server's status, never on the editor's: while
	// a run is queued or writing, the Main tab shows the live sections and the
	// editor stays mounted but hidden, so the regeneration it started can
	// still be reviewed — and rejected — once the run completes.
	const showLiveMain = artifactMode && isGenerationRunning;
	const isEditorShown =
		!artifactMode || (activeTab === "main" && !showLiveMain);
	const [editorRegionEl, setEditorRegionEl] = useState<HTMLDivElement | null>(
		null,
	);
	useKeptScrollPositions(editorRegionEl, isEditorShown);

	// Each section a run saves, and each step of its Internal Analysis, comes
	// with a `document_change` nudge for this document. In artifact mode the
	// page refetches the document on one instead of waiting for the next
	// poll, and the analysis too once no run is writing: the analysis cannot
	// change before the run's final save, and a run nudges every section. The
	// handler reads the mode, the run state and the tenant through refs so
	// its identity — which the realtime connection depends on — never
	// changes.
	//
	// Every collaborative document refetches on one too while the room flag
	// is on (Fizzy #2946): a server write outside a run — the API, the MCP
	// gateway, a restored version — moves the saved document past what the
	// open rooms hold, and the editor brings its room back to it only once
	// it has seen the newer document.
	//
	// Most of those nudges are editor saves, so they are thinned out. The
	// echo of a save from this tab is skipped, in artifact mode too: the
	// save's answer already put the saved document in the cache. Another
	// member's saves are gathered into one refetch a moment later, so a room
	// of autosaving editors does not make every tab read the document on
	// every save. A nudge of this member's that no save of this tab explains
	// — a restored version, their MCP client or API key, another tab — and,
	// in artifact mode, every other nudge, since a run nudges each section it
	// writes, refetch at once.
	const queryClient = useQueryClient();
	const viewer = useContext(SessionContext);
	const sessionUserId = viewer?.user?.id ?? null;
	const activeOrganizationId = viewer?.session?.activeOrganizationId;
	const impersonatedBy = viewer?.session?.impersonatedBy;
	const sessionUserIdRef = useRef(sessionUserId);
	sessionUserIdRef.current = sessionUserId;
	const claimedOwnSavesRef = useRef(new Set<number>());
	const gatheredRefetchRef = useRef<ReturnType<typeof setTimeout> | null>(
		null,
	);
	useEffect(
		() => () => {
			if (gatheredRefetchRef.current) {
				clearTimeout(gatheredRefetchRef.current);
				gatheredRefetchRef.current = null;
			}
		},
		[],
	);
	const roomConvergence = useFeatureFlag("DOCUMENT_ROOM_CONVERGENCE");
	const collaborationEnabled =
		process.env.NEXT_PUBLIC_ENABLE_COLLABORATION === "true";
	const artifactModeRef = useRef(artifactMode);
	artifactModeRef.current = artifactMode;
	const refetchesOnChangeRef = useRef(false);
	refetchesOnChangeRef.current =
		artifactMode || (roomConvergence && collaborationEnabled);
	const isGenerationRunningRef = useRef(isGenerationRunning);
	isGenerationRunningRef.current = isGenerationRunning;
	const organizationIdRef = useRef(organizationId);
	organizationIdRef.current = organizationId;
	const handleDocumentChange = useCallback(
		(event: DocumentChangeEvent) => {
			if (
				event.documentId !== documentId ||
				!refetchesOnChangeRef.current
			) {
				return;
			}
			const refetchDocument = () => {
				if (gatheredRefetchRef.current) {
					clearTimeout(gatheredRefetchRef.current);
					gatheredRefetchRef.current = null;
				}
				void queryClient.invalidateQueries({
					queryKey: orpc.projects.documents.get.queryKey({
						input: editorDocumentInput(
							documentId,
							projectId,
							organizationIdRef.current,
						),
					}),
				});
			};
			const fromThisMember =
				sessionUserIdRef.current !== null &&
				event.userId === sessionUserIdRef.current;
			if (
				fromThisMember &&
				claimOwnSaveEcho(
					queryClient,
					documentId,
					claimedOwnSavesRef.current,
					Date.now(),
				)
			) {
				// This tab's own save: its answer is already in the cache.
			} else if (artifactModeRef.current || fromThisMember) {
				refetchDocument();
			} else if (!gatheredRefetchRef.current) {
				// Trailing, and not pushed back by later nudges, so a steady
				// stream of saves still refetches once per window.
				gatheredRefetchRef.current = setTimeout(
					refetchDocument,
					DOCUMENT_CHANGE_GATHER_MS,
				);
			}
			if (!artifactModeRef.current || isGenerationRunningRef.current) {
				return;
			}
			void queryClient.invalidateQueries({
				queryKey: proposalAnalysisQueryKey(projectId, documentId),
			});
		},
		[queryClient, projectId, documentId],
	);

	// The end of a run starts its analysis, so the analysis is asked for
	// again when the page sees the run end — whether or not a nudge arrives.
	const wasGenerationRunningRef = useRef(isGenerationRunning);
	useEffect(() => {
		const runEnded =
			wasGenerationRunningRef.current && !isGenerationRunning;
		wasGenerationRunningRef.current = isGenerationRunning;
		if (runEnded && artifactMode) {
			void queryClient.invalidateQueries({
				queryKey: proposalAnalysisQueryKey(projectId, documentId),
			});
		}
	}, [isGenerationRunning, artifactMode, queryClient, projectId, documentId]);

	// Apply recommendation (Fizzy #2946): the Analysis tab asks, the page
	// switches to Main and hands the request to the editor, which drafts the
	// section's revision and reviews it there. The tabs stay free while it
	// drafts; once its review is shown the page brings the member back to
	// Main, where it waits for an answer. Once the editor settles the
	// request the page returns to the finding on Analysis, if the member is
	// still on Main: an accept refetches the analysis, which then shows the
	// finding Resolved; anything else says why and leaves the finding as it
	// was. One revision at a time, and an outcome for any other request is
	// ignored.
	const tAnalysis = useTranslations("projects.proposalArtifact.analysis");
	const tRevision = useTranslations("projects.proposalArtifact.revision");
	const [revisionRequest, setRevisionRequest] =
		useState<SectionRevisionRequest | null>(null);
	const revisionRequestRef = useRef<SectionRevisionRequest | null>(null);
	const revisionCountRef = useRef(0);
	const [revisionNotice, setRevisionNotice] = useState<string | null>(null);
	const [returnToFindingId, setReturnToFindingId] = useState<string | null>(
		null,
	);
	const analysisPanelRef = useRef<HTMLDivElement>(null);

	const handleApplyRecommendation = useCallback(
		(finding: ApplyRecommendationRequest) => {
			if (revisionRequestRef.current) {
				return;
			}
			revisionCountRef.current += 1;
			const request: SectionRevisionRequest = {
				kind: "FINDING",
				id: `${tabIdBase}-revision-${revisionCountRef.current}`,
				runId: finding.runId,
				findingId: finding.id,
				stableKey: finding.stableKey,
			};
			revisionRequestRef.current = request;
			setRevisionRequest(request);
			setRevisionNotice(null);
			selectTab("main");
		},
		[tabIdBase, selectTab],
	);

	// Revise this section: the editor's heading control asks, on Main, and
	// the review stays there. Refused while another revision stands, which
	// the control is disabled for anyway.
	const handleRequestInstructionRevision = useCallback(
		(asked: { sectionKey: string; instruction: string }): boolean => {
			if (revisionRequestRef.current) {
				return false;
			}
			revisionCountRef.current += 1;
			const request: SectionRevisionRequest = {
				kind: "INSTRUCTION",
				id: `${tabIdBase}-revision-${revisionCountRef.current}`,
				sectionKey: asked.sectionKey,
				instruction: asked.instruction,
			};
			revisionRequestRef.current = request;
			setRevisionRequest(request);
			setRevisionNotice(null);
			return true;
		},
		[tabIdBase],
	);

	const handleSectionRevisionShown = useCallback(
		(id: string) => {
			if (revisionRequestRef.current?.id === id) {
				selectTab("main");
			}
		},
		[selectTab],
	);

	const handleSectionRevisionSettled = useCallback(
		(outcome: SectionRevisionOutcome) => {
			const current = revisionRequestRef.current;
			if (!current || outcome.id !== current.id) {
				return;
			}
			revisionRequestRef.current = null;
			setRevisionRequest(null);
			// An instruction's revision has no finding to return to: its
			// outcome is said where it was asked for. The hook already said
			// an accept.
			if (current.kind === "INSTRUCTION") {
				if (outcome.result === "rejected") {
					toast.info(tRevision("rejected"));
				} else if (outcome.result !== "accepted") {
					toast.error(
						tRevision("notApplied", {
							reason: tRevision(
								outcome.code === "SECTION_NOT_FOUND"
									? "instruction.sectionNotFound"
									: `reasons.${sectionRevisionReasonKey(outcome.code)}`,
							),
						}),
					);
				}
				return;
			}
			// The member moved on to another tab meanwhile: it stays.
			if (activeTabRef.current === "main") {
				selectTab("analysis");
				setReturnToFindingId(current.findingId);
			}
			if (outcome.result === "accepted") {
				setRevisionNotice(null);
				void queryClient.invalidateQueries({
					queryKey: proposalAnalysisQueryKey(projectId, documentId),
				});
				return;
			}
			if (outcome.result === "rejected") {
				setRevisionNotice(tAnalysis("revisionRejected"));
				return;
			}
			setRevisionNotice(
				tAnalysis("revisionRefused", {
					reason: tRevision(
						`reasons.${sectionRevisionReasonKey(outcome.code)}`,
					),
				}),
			);
		},
		[queryClient, projectId, documentId, tAnalysis, tRevision, selectTab],
	);

	// What the editor gets: the request without the key it never needs, the
	// same object for as long as the request stands.
	const sectionRevisionRequest = useMemo(
		(): EditorSectionRevisionRequest | null =>
			revisionRequest === null
				? null
				: revisionRequest.kind === "INSTRUCTION"
					? revisionRequest
					: {
							id: revisionRequest.id,
							runId: revisionRequest.runId,
							findingId: revisionRequest.findingId,
						},
		[revisionRequest],
	);

	// Back on Analysis, the finding the revision was for is brought into view
	// and takes focus, so the member lands where they left. The panel was
	// hidden until now, which is why this waits for the tab to show.
	useLayoutEffect(() => {
		if (!returnToFindingId || activeTab !== "analysis") {
			return;
		}
		const item = [
			...(analysisPanelRef.current?.querySelectorAll<HTMLElement>(
				"[data-finding-id]",
			) ?? []),
		].find((element) => element.dataset.findingId === returnToFindingId);
		if (item) {
			item.scrollIntoView?.({ block: "center" });
			item.focus({ preventScroll: true });
		}
		setReturnToFindingId(null);
	}, [returnToFindingId, activeTab]);

	// Real-time presence for this project (tracking that we're editing this document)
	// Note: True collaborative editing is now handled by PartyKit + Yjs in the DocumentEditor
	const { activeUsers, isConnected } = useProjectPresence({
		projectId,
		activeTab: "documents",
		editingDocId: documentId,
		enabled: true,
		onDocumentChange: handleDocumentChange,
	});

	// Include org context loading in overall loading state
	const isLoading = isDocumentLoading || isProjectLoading || !orgContextReady;
	const document = documentData?.document;
	const savedSource =
		(
			documentData as
				| {
						confirmedSource?: {
							content: string;
							contentHash: string;
							version: number;
						};
				  }
				| undefined
		)?.confirmedSource ?? document;
	const project = projectData?.project;

	// Filter out others editing this document (current user is tracked by session)
	const othersEditingThisDoc = activeUsers.filter(
		(u) => u.editingDocId === documentId,
	);

	// Memoized so the `<CopilotKit>` prop reference is stable across re-renders.
	// Presence ticks and query refetches re-render this page frequently; without
	// memoization, CopilotKit re-runs its mount-time AG-UI handshakes (info /
	// agent/connect) on each render, burning the per-user 500/min rate-limit
	// budget on a single document load.
	//
	// The route resolves what the chat may do on this document from its id
	// (Fizzy #2946), so a project document names itself beside the
	// organization. A story's id names no project document: the route would
	// refuse it.
	const [modelPick, setModelPick] = useState<{ scope: string; id: string }>();
	const modelScope = JSON.stringify([
		sessionUserId,
		activeOrganizationId,
		impersonatedBy,
		project?.organizationId,
		documentId,
		assistantThread.threadId,
	]);
	const documentModel = useMemo(() => {
		const organizationId = project?.organizationId;
		if (
			!organizationId ||
			!sessionUserId ||
			activeOrganizationId !== organizationId ||
			impersonatedBy ||
			isGuestInOrg ||
			documentRefKind !== "PROJECT_DOCUMENT"
		) {
			return null;
		}
		return {
			organizationId,
			sessionUserId,
			value: modelPick?.scope === modelScope ? modelPick.id : "",
			choose: (id: string) => setModelPick({ scope: modelScope, id }),
		};
	}, [
		project?.organizationId,
		isGuestInOrg,
		documentRefKind,
		modelPick,
		modelScope,
		sessionUserId,
		activeOrganizationId,
		impersonatedBy,
	]);
	const copilotRuntimeUrl = useMemo(() => {
		const orgId = project?.organizationId;
		if (!orgId) {
			return "/api/copilotkit";
		}
		const params = new URLSearchParams({ organizationId: orgId });
		if (documentRefKind === "PROJECT_DOCUMENT") {
			params.set("documentId", documentId);
			if (documentModel?.value) {
				params.set("documentModel", documentModel.value);
			}
		}
		return `/api/copilotkit?${params.toString()}`;
	}, [
		project?.organizationId,
		documentRefKind,
		documentId,
		documentModel?.value,
	]);

	if (isLoading) {
		return (
			<div
				className={`fixed inset-y-0 right-0 left-0 bg-background flex items-center justify-center ${shellDockOffsetClass(!isRailExpanded)}`}
			>
				<div className="space-y-6 w-full max-w-4xl p-6">
					<Skeleton className="h-8 w-full" />
					<Skeleton className="h-96 w-full" />
				</div>
			</div>
		);
	}

	if (!document || !project) {
		return (
			<div
				className={`fixed inset-y-0 right-0 left-0 bg-background flex items-center justify-center ${shellDockOffsetClass(!isRailExpanded)}`}
			>
				<p className="text-muted-foreground">
					{!document ? "Document not found" : "Project not found"}
				</p>
			</div>
		);
	}

	// Both marks key on the ref kind as well as the type: a live Roadmap
	// feature is not a deprecated document, whatever its type field says.
	const isProjectDocument = documentRefKind === "PROJECT_DOCUMENT";
	const isTypeDeprecated =
		isProjectDocument &&
		!!document.type &&
		isDeprecatedDocumentType(document.type);
	const isFeaturesSnapshot =
		isProjectDocument && document.type === "USER_STORY";
	// Only a project document has a Glossy page, and only on an org route.
	const glossyHref =
		isProjectDocument && organizationSlug
			? buildGlossyEditionRoute(
					`/app/${organizationSlug}`,
					projectId,
					documentId,
				)
			: null;
	// Who may edit the document: the title and the Retry of a stalled run
	// follow it. The Style tab follows the server's `canUpdateProject`
	// instead, so a project admin edits the style too.
	const canEdit =
		project.userRole === "owner" || project.userRole === "editor";
	const tabId = (tab: ProposalArtifactTab) => `${tabIdBase}-tab-${tab}`;
	const panelId = (tab: ProposalArtifactTab) => `${tabIdBase}-panel-${tab}`;
	// The Main panel's wrapper renders on every page; only in artifact mode is
	// it a tab panel.
	const mainPanelProps = artifactMode
		? {
				id: panelId("main"),
				role: "tabpanel",
				"aria-labelledby": tabId("main"),
			}
		: {};

	return (
		// Page chrome shifts its right edge when the CopilotKit chat
		// expands, so the entire masthead (title, breadcrumb, action bar,
		// editor body) slides as one piece — otherwise the breadcrumb +
		// action bar would stay full-width and get covered by the chat
		// panel. The CopilotKit wrapper's own margin-right is neutralised
		// in globals.css so the shift doesn't double-apply. The chat lives
		// inside the editor, so while the editor is hidden (another tab, or
		// a Proposal's live Main) the page takes its full width back.
		<div
			className={`fixed inset-y-0 left-0 right-0 ${shellDockOffsetClass(!isRailExpanded)} bg-background flex flex-col transition-[left,right] duration-300 ${
				isAiSidebarExpanded && isEditorShown
					? AI_SIDEBAR_CONTENT_SHIFT_CLASS
					: ""
			}`}
		>
			{/* Three-line header (title → breadcrumb → action bar) consistent
			  with the feature editor. Line 1 = page heading (highest weight),
			  line 2 = navigational context (smaller), line 3 = the action bar
			  which lives inside DocumentEditor itself. */}

			{/* Line 1 — Document title (large, editable inline). Generous top
			  padding lets the title breathe; the inline-edit component handles
			  its own typography (matching the feature editor's title weight). */}
			<div className="flex items-center gap-3 px-6 pt-5 pb-1 bg-background min-w-0">
				<div className="relative flex-1 min-w-0">
					<DocumentTitleInlineEdit
						projectId={projectId}
						documentId={documentId}
						organizationId={organizationId}
						title={document.title}
						canEdit={canEdit}
						alwaysEditable
						inputClassName="h-auto py-1.5 px-3 text-base md:text-lg font-medium tracking-tight border border-transparent shadow-none w-full transition-colors hover:bg-muted/40 hover:border-border focus-visible:bg-background focus-visible:border-input focus-visible:ring-1 focus-visible:ring-ring cursor-text truncate"
					/>
				</div>
			</div>

			{/* Line 2 — Breadcrumb. AI loading + presence indicators pinned
			  right. (Documents don't carry an identifier badge analogous to
			  the feature editor's F-### so the breadcrumb stands alone.) The
			  bottom border separates the navigational header from the
			  action bar below. */}
			{/* Same shape, and the same fix, as the feature header. The
			  `BreadcrumbList` primitive carries `wrap-break-word`; with `min-w-0`
			  letting the items shrink, a phone broke the project name across
			  several lines under the status cluster. The scroll belongs on the
			  breadcrumb — on the row it carries the cluster off-screen with it. */}
			<div className="flex items-center gap-3 px-6 pb-4 bg-background border-b min-w-0">
				<Breadcrumb className="min-w-0 overflow-x-auto">
					<BreadcrumbList className="text-xs gap-1.5 flex-nowrap min-w-0 whitespace-nowrap">
						<BreadcrumbItem>
							<BreadcrumbLink
								href="/app"
								className="text-xs flex items-center"
								title="Go to home"
							>
								<HomeIcon className="size-3" />
							</BreadcrumbLink>
						</BreadcrumbItem>
						<BreadcrumbSeparator />
						{/* Ancestors and the trail-end pointer drop below `sm`:
						  they leave the project name — the only flexible crumb —
						  nothing to occupy, and on the feature header that
						  measured as 12px of the 114px it needed. */}
						{organizationSlug && (
							<>
								<BreadcrumbItem className="hidden sm:inline-flex">
									<BreadcrumbLink
										href={`/app/${organizationSlug}`}
										className="text-xs"
									>
										Organization
									</BreadcrumbLink>
								</BreadcrumbItem>
								<BreadcrumbSeparator className="hidden sm:block" />
							</>
						)}
						<BreadcrumbItem className="hidden sm:inline-flex">
							<BreadcrumbLink
								href={
									organizationSlug
										? `/app/${organizationSlug}/projects`
										: "/app/projects"
								}
								className="text-xs"
							>
								Projects
							</BreadcrumbLink>
						</BreadcrumbItem>
						<BreadcrumbSeparator className="hidden sm:block" />
						<BreadcrumbItem className="min-w-0">
							<BreadcrumbLink
								href={
									organizationSlug
										? `/app/${organizationSlug}/projects/${projectId}`
										: `/app/projects/${projectId}`
								}
								className="text-xs truncate"
								title={project.name}
							>
								{project.name}
							</BreadcrumbLink>
						</BreadcrumbItem>
						<BreadcrumbSeparator className="hidden sm:block" />
						<BreadcrumbItem className="hidden sm:inline-flex">
							<BreadcrumbLink
								href={
									organizationSlug
										? `/app/${organizationSlug}/projects/${projectId}?tab=documents`
										: `/app/projects/${projectId}?tab=documents`
								}
								className="text-xs"
							>
								Documents
							</BreadcrumbLink>
						</BreadcrumbItem>
					</BreadcrumbList>
				</Breadcrumb>
				<div className="flex-1" />

				{/* Status cluster — Also editing avatars + project-presence
				  pulse + Yjs Synced pill. Sits next to the breadcrumb so the
				  navigational context row carries all the "where am I / who
				  else is here / am I in sync" signals together. Avatars +
				  pill are sized to fit inside the row's text line height
				  (~16 px) so the row stays 33 px even when other users join
				  — items-center would otherwise stretch the row. */}
				<TooltipProvider>
					{othersEditingThisDoc.length > 0 && (
						<div className="flex items-center gap-2 shrink-0">
							{/* The avatars carry this on a phone; the words are what
							  squeezed the project name out of the breadcrumb beside
							  them. `sr-only` rather than `hidden`, so the cluster
							  still announces what the faces mean. */}
							<span className="sr-only sm:not-sr-only text-xs text-muted-foreground">
								Also editing:
							</span>
							<div className="flex -space-x-1.5">
								{othersEditingThisDoc.slice(0, 3).map((u) => (
									<Tooltip key={u.userId}>
										<TooltipTrigger asChild>
											<Avatar className="size-4 border border-background ring-1 ring-amber-500/50">
												<AvatarImage
													src={u.userImage}
													alt={u.userName}
												/>
												<AvatarFallback className="text-[8px] bg-linear-to-br from-amber-500 to-orange-600 text-white">
													{getAvatarInitials(
														u.userName,
													)}
												</AvatarFallback>
											</Avatar>
										</TooltipTrigger>
										<TooltipContent>
											<p>{u.userName}</p>
											<p className="text-xs text-highlight">
												Currently editing
											</p>
										</TooltipContent>
									</Tooltip>
								))}
								{othersEditingThisDoc.length > 3 && (
									<div className="size-4 rounded-full bg-muted flex items-center justify-center text-[8px] border border-background">
										+{othersEditingThisDoc.length - 3}
									</div>
								)}
							</div>
						</div>
					)}
					{isConnected && (
						<Tooltip>
							<TooltipTrigger asChild>
								<span
									className="size-2 rounded-full bg-green-500 animate-pulse shrink-0"
									role="img"
									aria-label="Connected to project presence"
								/>
							</TooltipTrigger>
							<TooltipContent>
								<p>Live presence connected</p>
								<p className="text-xs text-muted-foreground">
									You'll see other collaborators on this
									project in real time.
								</p>
							</TooltipContent>
						</Tooltip>
					)}
				</TooltipProvider>
				<div ref={setSyncSlotEl} className="flex items-center" />
			</div>

			{/* Line 3 — Action bar. Mirrors the feature editor's Line 3:
			  Back arrow on the left, then the document type chip (analog of
			  the feature editor's F-### badge), then a spacer, then the
			  portaled action buttons (Settings, Raw, Version history, Save). */}
			<div className="document-actions-container flex items-center gap-2 px-6 py-2 border-b bg-background min-w-0 overflow-x-auto">
				<TooltipProvider>
					<Tooltip>
						<TooltipTrigger asChild>
							<Button
								variant="ghost"
								size="icon"
								onClick={handleClose}
								className="shrink-0 -ml-2 size-8 text-muted-foreground hover:text-foreground"
								aria-label="Back to documents"
							>
								<ArrowLeftIcon className="size-4" />
							</Button>
						</TooltipTrigger>
						<TooltipContent>
							<p>Back to documents</p>
						</TooltipContent>
					</Tooltip>
					{document.type && (
						<Tooltip>
							<TooltipTrigger asChild>
								<div
									className="flex items-center gap-2 shrink-0 h-8 px-2"
									role="img"
									aria-label={`Document type: ${getDocumentTypeLabel(
										document.type,
									)}${isTypeDeprecated ? " (deprecated)" : ""}`}
								>
									<span className="text-xs font-mono uppercase tracking-wider text-foreground">
										{getDocumentTypeLabel(document.type)}
									</span>
									{isTypeDeprecated && (
										<DeprecatedDocumentTypeBadge />
									)}
								</div>
							</TooltipTrigger>
							<TooltipContent>
								<p className="font-medium">
									Document type —{" "}
									{getDocumentTypeLabel(document.type)}
								</p>
								<p className="text-xs text-muted-foreground">
									Determines which prompts and templates apply
									to this document.
								</p>
							</TooltipContent>
						</Tooltip>
					)}
				</TooltipProvider>
				<SubscribeToggle
					subjectType="DOCUMENT"
					subjectId={documentId}
					projectId={projectId}
				/>
				{/* A client-document Proposal is never refreshed as a whole
				  body (Fizzy #2946): the server refuses the enrolment, so
				  nobody — member or guest — is offered it. */}
				{!isArtifactProposal && (
					<DocumentAutoRefreshToggle
						savedContent={savedSource?.content}
						savedVersion={savedSource?.version}
						documentId={documentId}
						projectId={projectId}
					/>
				)}
				<GlossyVersionLink
					href={glossyHref}
					projectId={projectId}
					documentId={documentId}
					documentType={document.type}
				/>
				{/* A client-document Proposal downloads from its own page too,
				  for members and guests alike: its PDF and Word file are printed
				  by the server from the theme this page wears (Fizzy #2946). */}
				{isArtifactProposal && (
					<DocumentDownloadDropdown
						documentId={documentId}
						title={document.title}
						projectId={projectId}
						documentType={document.type}
						organizationId={organizationId ?? null}
					/>
				)}
				<div className="flex-1" />
				{/* The editor's own controls (Raw, Version history, Save) go
				  with it when it is hidden: on another tab they would act on
				  a document nobody is looking at. */}
				<div
					ref={setActionSlotEl}
					hidden={!isEditorShown}
					className="flex items-center gap-2"
				/>
				<div
					ref={setSaveSlotEl}
					hidden={!isEditorShown}
					className="flex items-center"
				/>
			</div>

			{/* A Features document is a snapshot now, not a Roadmap source. */}
			{isFeaturesSnapshot && (
				<div className="border-b bg-background px-6 py-2">
					<FeaturesDeprecationNotice roadmapHref={roadmapUrl} />
				</div>
			)}

			{/* A Proposal in artifact mode (Fizzy #2801): Main Document,
			  Internal Analysis and Style. Only the tab list renders here; the
			  panels below are force-mounted and the inactive ones carry
			  `hidden`, which takes them out of the tab order and the
			  accessibility tree without unmounting the editor. */}
			{artifactMode && (
				<Tabs
					value={activeTab}
					onValueChange={(value) =>
						selectTab(value as ProposalArtifactTab)
					}
					className="shrink-0 border-b bg-background px-6 pt-2 overflow-x-auto"
				>
					<TabsList aria-label={tTabs("label")}>
						<TabsTrigger
							value="main"
							id={tabId("main")}
							aria-controls={panelId("main")}
						>
							{tTabs("main")}
						</TabsTrigger>
						<TabsTrigger
							value="analysis"
							id={tabId("analysis")}
							aria-controls={panelId("analysis")}
							className="gap-2"
						>
							{tTabs("analysis")}
							<AnalysisTabIndicator
								indicator={analysisTabIndicator(
									analysisQuery.data,
								)}
							/>
						</TabsTrigger>
						<TabsTrigger
							value="style"
							id={tabId("style")}
							aria-controls={panelId("style")}
						>
							{tTabs("style")}
						</TabsTrigger>
					</TabsList>
				</Tabs>
			)}

			{/* Editor body — DocumentEditor renders its inline AI/prompt row
			  (analog of feature-editor stage row) at the top of this region.
			  Collaborative editing with live cursors is handled by PartyKit +
			  Yjs inside DocumentEditor.
			  `overflow-hidden` prevents the body from leaking. The Tailwind
			  arbitrary direct-child selectors (`[&>...]`) force the two
			  real DOM divs CopilotKit injects between this wrapper and
			  DocumentEditor — `.copilotKitSidebarContentWrapper` and, inside
			  it, `.copilotKitModalChildrenWrapper` — to be `height: 100%`.
			  Both are auto-height blocks by default (react-ui's own
			  stylesheet says so), and one auto-height block anywhere in
			  the chain collapses DocumentEditor's percentage height and
			  leaves its inner `overflow-y-auto` scroll container unbounded:
			  wheel scrolling dies and the scrollbar disappears while keyboard
			  scrolling still works. Every wrapper between this element and the
			  workspace root must carry a definite height, which is why the
			  selectors sit on the innermost wrapper, the editor region.

			  The two wrappers render on every page, so the editor never moves
			  in the tree when a Proposal's artifact mode settles: the outer one
			  is the Main tab panel in artifact mode, the inner one the region
			  hidden while a run writes the live sections. */}
			<div className="flex-1 min-h-0 overflow-hidden">
				<div
					{...mainPanelProps}
					hidden={artifactMode && activeTab !== "main"}
					className="h-full"
				>
					{/* The theme root sits on the box around the editor's content,
					  inside the editor's scroll container (the desk), never on the
					  editor region: the region also holds the chat, which the
					  theme's element rules would restyle. */}
					{proposalTheme.active && <ProposalThemeStyle />}
					{showLiveMain && (
						<ProposalLiveMain
							projectId={projectId}
							documentId={documentId}
							organizationId={organizationId}
							document={document}
							canRetry={canEdit}
							themeRootProps={proposalTheme.rootProps}
						/>
					)}
					<div
						ref={setEditorRegionEl}
						hidden={showLiveMain}
						className="h-full [&>.copilotKitSidebarContentWrapper]:h-full [&>.copilotKitSidebarContentWrapper>.copilotKitModalChildrenWrapper]:h-full"
					>
						<CopilotErrorBoundary
							fallback={(error) => (
								<DocumentEditorAiUnavailable
									content={document.content}
									error={error}
								/>
							)}
						>
							<DocumentModelContext.Provider
								value={documentModel}
							>
								<CopilotKit
									runtimeUrl={copilotRuntimeUrl}
									useSingleEndpoint
									agent="project_document_generator"
									threadId={assistantThread.threadId}
									showDevConsole={false}
									enableInspector={false}
									onError={onCopilotError}
								>
									{/* One `useCopilotChatInternal()` for the whole
						  surface — every call site of that hook (and of
						  `useCopilotChat`) opens its own agent/connect on
						  1.70, so the consumers inside share this one
						  instead of each connecting (Fizzy #2389). */}
									<AssistantThreadProvider
										value={assistantThread}
									>
										<CopilotChatSessionProvider>
											<DocumentEditor
												projectId={projectId}
												documentId={documentId}
												actionSlot={actionSlotEl}
												saveSlot={saveSlotEl}
												syncSlot={syncSlotEl}
												documentRefKind={
													documentRefKind
												}
												initialAssistantConversationId={
													initialAssistantConversationId
												}
												initialAssistantVisibility={
													initialAssistantVisibility
												}
												initialAssistantVisibilityLockedAt={
													initialAssistantVisibilityLockedAt
												}
												initialAssistantMessages={
													initialAssistantMessages as ReadonlyArray<
														Record<string, unknown>
													>
												}
												initialPersistedMessageIds={
													initialPersistedMessageIds
												}
												initialAttachmentsByMessageId={
													initialAttachmentsByMessageId
												}
												suppressGenerationOverlay={
													artifactMode
												}
												attachToServerRun={
													showLiveMain && canEdit
												}
												promptSelectorReplacement={
													promptSelectorReplacement
												}
												contentThemeProps={
													proposalTheme.rootProps
												}
												statTiles={isArtifactProposal}
												proposalVisuals={
													proposalVisuals
												}
												sectionRevisionRequest={
													sectionRevisionRequest
												}
												onSectionRevisionSettled={
													handleSectionRevisionSettled
												}
												onSectionRevisionShown={
													handleSectionRevisionShown
												}
												onRequestSectionRevision={
													artifactMode && canEdit
														? handleRequestInstructionRevision
														: undefined
												}
												sectionRevisionPending={
													revisionRequest !== null
												}
											/>
										</CopilotChatSessionProvider>
									</AssistantThreadProvider>
								</CopilotKit>
							</DocumentModelContext.Provider>
						</CopilotErrorBoundary>
					</div>
				</div>
				{artifactMode && (
					<>
						<div
							id={panelId("analysis")}
							role="tabpanel"
							aria-labelledby={tabId("analysis")}
							hidden={activeTab !== "analysis"}
							className="h-full overflow-y-auto"
						>
							<div
								ref={analysisPanelRef}
								className="mx-auto w-full max-w-4xl space-y-4 p-6"
							>
								{revisionNotice ? (
									<Alert variant="warning" role="status">
										<AlertDescription className="mt-0">
											{revisionNotice}
										</AlertDescription>
									</Alert>
								) : null}
								<ProposalAnalysisPanel
									projectId={projectId}
									documentId={documentId}
									isGenerating={isGenerationRunning}
									awaitingNewRun={awaitingNewAnalysis}
									onApplyRecommendation={
										handleApplyRecommendation
									}
									pendingRevisionFindingId={
										revisionRequest?.kind === "FINDING"
											? revisionRequest.findingId
											: null
									}
									sectionRevisionPending={
										revisionRequest?.kind === "INSTRUCTION"
									}
								/>
							</div>
						</div>
						<div
							id={panelId("style")}
							role="tabpanel"
							aria-labelledby={tabId("style")}
							hidden={activeTab !== "style"}
							className="h-full overflow-y-auto"
						>
							<div className="mx-auto w-full max-w-4xl p-6">
								<ProposalStylePanel
									projectId={projectId}
									documentId={documentId}
									// The server's own rule for a Style save
									// (`canEditProject`), so a project admin
									// edits it too; the title keeps `canEdit`.
									canEdit={project.canUpdateProject ?? false}
									isGenerating={isGenerationRunning}
								/>
							</div>
						</div>
					</>
				)}
			</div>
		</div>
	);
}
