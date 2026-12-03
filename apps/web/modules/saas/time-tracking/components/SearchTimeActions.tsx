"use client";

import { addDays } from "@repo/utils/time-tracking";
import { useIsGuestInOrg } from "@saas/organizations/hooks/use-is-guest-in-org";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import {
	projectIdForPath,
	storyIdForPath,
} from "@saas/shared/components/global-search/search-destination";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useQuery } from "@tanstack/react-query";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@ui/components/dialog";
import { Skeleton } from "@ui/components/skeleton";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
	requestTimerOpen,
	useTimer,
	useTimerActions,
} from "../hooks/use-timer";
import { type EntryDraft, emptyDraft } from "../lib/entry-draft";
import { newEntryDefaults } from "../lib/time-entry-model";
import {
	browserTimeZone,
	newEntryTimeZone,
	todayInZone,
} from "../lib/zoned-time";
import { TimeEntryForm } from "./TimeEntryForm";

/** How far back the caller's own entries supply the activity default. */
const RECENT_DAYS = 13;

const logTimeListeners = new Set<() => void>();

/** Open the Log time window over the current page. */
function requestLogTimeOpen(): void {
	for (const listener of logTimeListeners) {
		listener();
	}
}

/**
 * What the page offers time tracking: the projects the caller can log time
 * on, the page's project when it is one of them, the page's work item on
 * that project's work-item page, and the activity a new entry starts with.
 */
function usePageTimeContext(organizationId: string | null, enabled: boolean) {
	const pathname = usePathname();
	const { basePath } = useOrganizationContext();
	const pageProjectId = projectIdForPath(pathname, basePath);
	const pageStoryId = storyIdForPath(pathname, basePath);
	const active = enabled && Boolean(organizationId);
	const timeZone = browserTimeZone();
	const today = todayInZone(timeZone);

	const projectsQuery = useQuery({
		...orpc.timeTracking.listLoggableProjects.queryOptions({
			input: { organizationId: organizationId ?? "" },
		}),
		enabled: active,
	});
	const entriesQuery = useQuery({
		...orpc.timeTracking.listEntries.queryOptions({
			input: {
				organizationId: organizationId ?? "",
				from: addDays(today, -RECENT_DAYS),
				to: today,
			},
		}),
		enabled: active,
	});
	const projects = projectsQuery.data?.projects ?? [];
	const projectId =
		pageProjectId && projects.some(({ id }) => id === pageProjectId)
			? pageProjectId
			: null;
	const storyQuery = useQuery({
		...orpc.projects.stories.get.queryOptions({
			input: {
				projectId: projectId ?? "",
				storyId: pageStoryId ?? "",
				organizationId,
			},
		}),
		enabled: active && Boolean(projectId && pageStoryId),
		retry: false,
	});
	const story =
		projectId && pageStoryId && storyQuery.data
			? {
					id: storyQuery.data.story.id,
					identifier: storyQuery.data.story.identifier,
					title: storyQuery.data.story.title,
				}
			: null;
	const recent = newEntryDefaults(entriesQuery.data?.entries ?? [], projects);
	const entryTimeZone = newEntryTimeZone(
		projectsQuery.data?.profileTimeZone,
		timeZone,
	);

	return {
		failed: projectsQuery.isError || entriesQuery.isError,
		ready:
			projectsQuery.isSuccess &&
			entriesQuery.isFetched &&
			(!projectId || !pageStoryId || !storyQuery.isPending),
		projects,
		projectId,
		story,
		recent,
		draft: (): EntryDraft =>
			emptyDraft({
				projectId,
				activity: recent.activity,
				story: projectId ? story : null,
				workDate: todayInZone(entryTimeZone),
				timezone: entryTimeZone,
			}),
	};
}

export interface SearchTimeAction {
	id: "start-timer" | "log-time";
	title: string;
	keywords: string;
	/** Running it opens a window that takes focus from search. */
	opensWindow: boolean;
	run: () => void;
}

/**
 * Start timer and Log time for global search, offered to an organization
 * member who can log time on at least one project. Start timer runs on the
 * page's project and work item when the caller can log time there, else on
 * what My time would start; with a timer already running or paused it opens
 * that timer instead, as every other start button does.
 */
export function useSearchTimeActions(): SearchTimeAction[] {
	const t = useTranslations("globalSearch");
	const { organizationId, isOrgContext } = useOrganizationContext();
	const isGuest = useIsGuestInOrg();
	const enabled = isOrgContext && !isGuest && Boolean(organizationId);
	const context = usePageTimeContext(organizationId ?? null, enabled);
	const { timer } = useTimer(enabled ? (organizationId ?? null) : null);
	const actions = useTimerActions(organizationId ?? "");

	if (!enabled || !context.ready || context.projects.length === 0) {
		return [];
	}
	const startProjectId = context.projectId ?? context.recent.projectId;
	return [
		{
			id: "start-timer",
			title: timer ? t("openTimer") : t("startTimer"),
			keywords: t("timeKeywords"),
			opensWindow: timer !== null,
			run: () => {
				if (timer) {
					requestTimerOpen();
				} else if (startProjectId) {
					void actions.start({
						projectId: startProjectId,
						activity: context.recent.activity,
						story: context.projectId ? context.story : null,
					});
				}
			},
		},
		{
			id: "log-time",
			title: t("logTime"),
			keywords: t("timeKeywords"),
			opensWindow: true,
			run: requestLogTimeOpen,
		},
	];
}

/**
 * The compact Log time window global search opens over the current page,
 * mounted once in the app shell. It saves through the same form and checks
 * as My time; the page's eligible project and work item are only defaults.
 */
export function LogTimeDialog() {
	const { organizationId, isOrgContext } = useOrganizationContext();
	const isGuest = useIsGuestInOrg();
	const enabled = isOrgContext && !isGuest && Boolean(organizationId);
	const t = useTranslations("globalSearch");
	const [requested, setRequested] = useState(false);
	const [draft, setDraft] = useState<EntryDraft | null>(null);
	const context = usePageTimeContext(
		organizationId ?? null,
		enabled && requested,
	);
	const close = () => {
		setRequested(false);
		setDraft(null);
	};

	useEffect(() => {
		const open = () => setRequested(true);
		logTimeListeners.add(open);
		return () => {
			logTimeListeners.delete(open);
		};
	}, []);

	// The defaults are read once, when the page context has arrived; after
	// that the form owns what the caller types.
	if (requested && draft === null && context.ready) {
		setDraft(context.draft());
	}
	const failed = requested && draft === null && context.failed;
	useEffect(() => {
		if (failed) {
			setRequested(false);
			toast.error(t("logTimeFailed"));
		}
	}, [failed, t]);

	if (!enabled || !organizationId) {
		return null;
	}
	return (
		<Dialog
			// Opens at once, so the window owns focus and its announcement
			// while the page's defaults load.
			open={requested}
			onOpenChange={(open) => {
				if (!open) {
					close();
				}
			}}
		>
			{requested ? (
				<LogTimeDialogContent
					organizationId={organizationId}
					projects={context.projects}
					draft={draft}
					onDone={close}
				/>
			) : null}
		</Dialog>
	);
}

function LogTimeDialogContent({
	organizationId,
	projects,
	draft,
	onDone,
}: {
	organizationId: string;
	projects: ReturnType<typeof usePageTimeContext>["projects"];
	draft: EntryDraft | null;
	onDone: () => void;
}) {
	const t = useTranslations("globalSearch");
	return (
		<DialogContent className="max-w-2xl" aria-busy={draft === null}>
			<DialogHeader>
				<DialogTitle>{t("logTime")}</DialogTitle>
				<DialogDescription>{t("logTimeDescription")}</DialogDescription>
			</DialogHeader>
			{draft ? (
				<TimeEntryForm
					organizationId={organizationId}
					projects={projects}
					initialDraft={draft}
					showWorkDate
					knownEntries={[]}
					focusToken={1}
					onSaved={onDone}
					onCancel={onDone}
				/>
			) : (
				<Skeleton className="h-48 w-full" />
			)}
		</DialogContent>
	);
}
