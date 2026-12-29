"use client";

/**
 * Adding meetings from the Context tab, and what is still on its way (Fizzy
 * #3507, FR11 and FR12).
 *
 * The same "Add meeting" actions as the Meeting Digest. A transcript file shows
 * up in the context list as soon as it is sent, already marked as processing,
 * so it needs nothing here. A meeting linked from the calendar has no context
 * row until its first transcript syncs, which can be days for a weekly series,
 * so it is listed here as waiting until then, or as not syncing when the last
 * attempt failed.
 */

import {
	LINKED_MEETINGS_QUERY_KEY,
	useLinkedMeetingJoinUrls,
} from "@saas/meeting-digest/hooks/use-linked-meeting-join-urls";
import { LinkedMeetingSelector } from "@saas/meetings/components";
import { orpcClient } from "@shared/lib/orpc-client";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { AlertTriangleIcon, ClockIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import {
	AddMeetingMenu,
	type MeetingSourcesProject,
	useMeetingSourceDialogs,
} from "./AddMeetingMenu";
import { TranscriptFolderProgress } from "./TranscriptFolderProgress";

/** Syncs run on a schedule of minutes, so a minute is often enough to look. */
const WAITING_POLL_MS = 60_000;

interface LinkedMeetingRow {
	id: string;
	subject: string | null;
	deactivatedAt?: string | Date | null;
	lastErrorMessage?: string | null;
	_count?: { transcripts: number };
}

/** Linked, still syncing, and not one transcript yet. */
export function meetingsAwaitingFirstTranscript(
	rows: LinkedMeetingRow[],
): LinkedMeetingRow[] {
	return rows.filter(
		(row) => !row.deactivatedAt && (row._count?.transcripts ?? 0) === 0,
	);
}

export function ContextMeetingActions({
	projectId,
	organizationId,
	project,
	parlumeEnabled,
	basePath,
}: {
	projectId: string;
	organizationId: string | null;
	parlumeEnabled: boolean;
	basePath: string;
	project: MeetingSourcesProject & {
		canManageMembers?: boolean;
		readOnlyMode?: boolean;
	};
}) {
	const queryClient = useQueryClient();
	const [pickerOpen, setPickerOpen] = useState(false);
	const { joinUrls } = useLinkedMeetingJoinUrls({
		projectId,
		organizationId,
		enabled: true,
	});

	const refresh = useCallback(
		() =>
			Promise.all([
				queryClient.invalidateQueries({
					queryKey: [
						LINKED_MEETINGS_QUERY_KEY,
						projectId,
						organizationId,
					],
				}),
				queryClient.invalidateQueries({
					queryKey: orpc.projects.contexts.list.key({
						input: { projectId, organizationId },
					}),
				}),
			]).then(() => undefined),
		[queryClient, projectId, organizationId],
	);

	const sourceDialogs = useMeetingSourceDialogs({
		projectId,
		organizationId,
		project,
		onSourcesChanged: refresh,
	});

	return (
		<>
			<AddMeetingMenu
				parlumeHref={
					parlumeEnabled &&
					organizationId &&
					basePath &&
					project.canManageMembers === true &&
					!project.readOnlyMode
						? `${basePath}/projects/${encodeURIComponent(projectId)}/parlume`
						: undefined
				}
				onAddFromCalendar={() => setPickerOpen(true)}
				onUpload={sourceDialogs.openUpload}
				onConfigureSeries={sourceDialogs.openSeries}
				onConnectFolder={sourceDialogs.openFolder}
			/>
			{sourceDialogs.dialogs}
			<LinkedMeetingSelector
				projectId={projectId}
				organizationId={organizationId}
				open={pickerOpen}
				onOpenChange={setPickerOpen}
				onLinked={refresh}
				existingJoinUrls={joinUrls}
			/>
		</>
	);
}

export function ContextMeetingPlaceholders({
	projectId,
	organizationId,
	project,
}: {
	projectId: string;
	organizationId: string | null;
	/** Absent when the viewer may not change meeting sources. */
	project?: MeetingSourcesProject;
}) {
	const queryClient = useQueryClient();
	const t = useTranslations("projectMeetingStatus");
	// The Knowledge settings and the calendar picker read this same query, so a
	// link made anywhere shows up here on the next read. A transcript arrives
	// from a background sync that nothing here hears about, so while a meeting
	// is waiting the list is read again on a slow interval.
	const { data, isError, refetch, isFetching } = useQuery({
		queryKey: [LINKED_MEETINGS_QUERY_KEY, projectId, organizationId],
		queryFn: () =>
			orpcClient.projects.meetingTranscriptSync.listLinkedMeetings({
				projectId,
				organizationId,
			}),
		refetchInterval: (query) =>
			query.state.status === "success" &&
			meetingsAwaitingFirstTranscript(
				(query.state.data ?? []) as LinkedMeetingRow[],
			).length > 0
				? WAITING_POLL_MS
				: false,
	});
	// An imported file only has a row on this tab once it was copied in, and
	// the context list stops polling when nothing in it is pending, so the
	// folder progress tells it when to look again.
	const refreshContexts = useCallback(() => {
		void queryClient.invalidateQueries({
			queryKey: orpc.projects.contexts.list.key({
				input: { projectId, organizationId },
			}),
		});
	}, [queryClient, projectId, organizationId]);
	// The calendar sync runs independently of the contexts query. Refresh it
	// on a confirmed first transcript, never on unlink or a failed check.
	const previous = useRef<{
		projectId: string;
		organizationId: string | null;
		waiting: Set<string>;
	} | null>(null);
	useEffect(() => {
		if (!data || isError) {
			return;
		}
		const last = previous.current;
		const rows = data as LinkedMeetingRow[];
		previous.current = {
			projectId,
			organizationId,
			waiting: new Set(
				meetingsAwaitingFirstTranscript(rows).map((row) => row.id),
			),
		};
		if (
			last?.projectId === projectId &&
			last.organizationId === organizationId &&
			rows.some(
				(row) =>
					!row.deactivatedAt &&
					(row._count?.transcripts ?? 0) > 0 &&
					last.waiting.has(row.id),
			)
		) {
			refreshContexts();
		}
	}, [data, isError, projectId, organizationId, refreshContexts]);
	const sourceDialogs = useMeetingSourceDialogs({
		projectId,
		organizationId,
		project,
		onSourcesChanged: refreshContexts,
	});
	const waiting = meetingsAwaitingFirstTranscript(
		(isError ? [] : (data ?? [])) as LinkedMeetingRow[],
	);

	return (
		<div className="space-y-2">
			{/* Folder imports run in the background; their progress is shown
			    here as well as in the Meeting Digest (FR15). */}
			<TranscriptFolderProgress
				projectId={projectId}
				organizationId={organizationId}
				onFinished={refreshContexts}
				onImported={refreshContexts}
				onReview={project ? sourceDialogs.openSeries : undefined}
			/>
			{sourceDialogs.dialogs}
			{isError && (
				<div
					aria-live="polite"
					className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"
				>
					{t("checkFailed")}
					<Button
						size="sm"
						type="button"
						variant="outline"
						disabled={isFetching}
						onClick={() => void refetch()}
					>
						{t("checkAgain")}
					</Button>
				</div>
			)}
			{waiting.length > 0 && (
				<section
					aria-label="Meetings waiting for a transcript"
					className="space-y-2"
				>
					<ul className="divide-y rounded-lg border border-dashed">
						{waiting.map((meeting) => (
							<li
								key={meeting.id}
								className="flex items-start gap-3 p-3"
							>
								{meeting.lastErrorMessage ? (
									<AlertTriangleIcon
										aria-hidden="true"
										className="mt-0.5 size-4 shrink-0 text-highlight"
									/>
								) : (
									<ClockIcon
										aria-hidden="true"
										className="mt-0.5 size-4 shrink-0 text-muted-foreground"
									/>
								)}
								<div className="min-w-0">
									<p className="truncate text-foreground text-sm">
										{meeting.subject ?? "Untitled meeting"}
									</p>
									<p className="text-muted-foreground text-xs">
										{meeting.lastErrorMessage
											? `Not syncing: ${meeting.lastErrorMessage}${project ? "" : " Ask a project admin to review the series."}`
											: "Linked. Waiting for its first transcript, which is added here once Teams publishes it."}
									</p>
								</div>
								{project && meeting.lastErrorMessage && (
									<Button
										size="sm"
										variant="outline"
										type="button"
										className="ml-auto shrink-0"
										onClick={sourceDialogs.openSeries}
									>
										{t("reviewSync")}
									</Button>
								)}
							</li>
						))}
					</ul>
				</section>
			)}
		</div>
	);
}
