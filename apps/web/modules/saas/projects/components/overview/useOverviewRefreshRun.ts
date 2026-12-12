"use client";

/**
 * Refresh now, and following the run it starts (Fizzy #2188).
 *
 * A refresh is a background run. `startRefresh` returns its id, already
 * RUNNING; this hook then polls `getRefreshRun` with a backoff from about 2 s
 * to a 10 s cap until the run is COMPLETED or FAILED, and asks the page to
 * refetch the Overview, `projects.get` and readiness. A run found already in
 * progress, on page load (`getOverview().activeRun`) or as a CONFLICT
 * `OVERVIEW_REFRESH_IN_PROGRESS` with its `runId`, is attached to the same way.
 *
 * There is no client timeout: past its lease the server reports the run
 * FAILED / LEASE_EXPIRED on its own. The page stops following when the run is
 * gone (any NOT_FOUND or FORBIDDEN: the run, the rollout or the caller's
 * access) or after a few failed polls in a row, then rereads the Overview.
 * The poll carries no recommendation content; the refetched Overview does.
 */

import type { OverviewRefreshMode } from "@repo/utils/project-overview";
import { orpcClient } from "@shared/lib/orpc-client";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import {
	errorDataCode,
	errorDataField,
	errorStatusCode,
	startErrorKey,
} from "./overview-copy";

const FIRST_POLL_MS = 2_000;
const MAX_POLL_MS = 10_000;
/** Failed polls in a row after which the page stops following the run. */
const MAX_FAILED_POLLS = 5;

/** A poll refusal that means the run will never be readable from here. */
function isRunGone(error: unknown): boolean {
	const status = errorStatusCode(error);
	return status === "NOT_FOUND" || status === "FORBIDDEN";
}

/** The delay before the next poll, after `polls` reads of the run. */
export function refreshPollDelay(polls: number): number {
	return Math.min(FIRST_POLL_MS * 1.5 ** Math.max(0, polls - 1), MAX_POLL_MS);
}

export type RefreshAnnouncement = "completed" | "failed" | null;

interface Args {
	projectId: string;
	/** The run the Overview read reports in progress, if any. */
	activeRunId: string | null | undefined;
	/** Refetch everything a finished run changes. */
	onFinished: () => void | Promise<void>;
}

export function useOverviewRefreshRun({
	projectId,
	activeRunId,
	onFinished,
}: Args) {
	const [runId, setRunId] = useState<string | null>(null);
	const [announcement, setAnnouncement] = useState<RefreshAnnouncement>(null);
	const [startError, setStartError] = useState<string | null>(null);
	// Failed polls since the last successful one, for the run being followed.
	const [failedPolls, setFailedPolls] = useState(0);
	// Runs this page already saw finish, so a refetch that still lists one as
	// active (a read racing the completion) never re-attaches to it.
	const finished = useRef(new Set<string>());

	useEffect(() => {
		if (
			activeRunId &&
			runId === null &&
			!finished.current.has(activeRunId)
		) {
			setRunId(activeRunId);
			// A run the reread reports proves an untyped start failure was a
			// lost answer, not a refusal: the alert no longer holds.
			setStartError((current) =>
				current === "startErrors.fallback" ? null : current,
			);
		}
	}, [activeRunId, runId]);

	const run = useQuery({
		queryKey: ["project-overview-refresh-run", projectId, runId],
		queryFn: async () => {
			try {
				const polled = await orpcClient.projects.overview.getRefreshRun(
					{
						projectId,
						runId: runId as string,
					},
				);
				setFailedPolls(0);
				return polled;
			} catch (error) {
				setFailedPolls((count) => count + 1);
				throw error;
			}
		},
		enabled: runId !== null,
		staleTime: 0,
		gcTime: 0,
		retry: false,
		refetchInterval: (query) => {
			const status = query.state.data?.status;
			if (status === "COMPLETED" || status === "FAILED") {
				return false;
			}
			// A failed read (a network blip, a 502) is polled again, up to
			// MAX_FAILED_POLLS in a row; a run that is gone stops at once.
			return refreshPollDelay(
				query.state.dataUpdateCount + query.state.errorUpdateCount,
			);
		},
	});

	const status = run.data?.status;
	const runGone = run.isError && isRunGone(run.error);
	const lostTrack = failedPolls >= MAX_FAILED_POLLS;
	useEffect(() => {
		if (runId === null) {
			return;
		}
		const terminal = status === "COMPLETED" || status === "FAILED";
		if (!terminal && !runGone && !lostTrack) {
			return;
		}
		// Never re-attached from a reread that still lists it: a later
		// Refresh now attaches again through its CONFLICT answer.
		finished.current.add(runId);
		setRunId(null);
		setFailedPolls(0);
		if (terminal) {
			setAnnouncement(status === "COMPLETED" ? "completed" : "failed");
		} else if (lostTrack && !runGone) {
			setStartError("runStatus.lostTrack");
		}
		void onFinished();
	}, [runId, status, runGone, lostTrack, onFinished]);

	const startMutation = useMutation({
		mutationFn: (mode: OverviewRefreshMode | undefined) =>
			orpcClient.projects.overview.startRefresh(
				mode ? { projectId, mode } : { projectId },
			),
	});
	const { mutateAsync } = startMutation;

	const start = useCallback(
		async (mode?: OverviewRefreshMode) => {
			setStartError(null);
			setAnnouncement(null);
			setFailedPolls(0);
			try {
				const started = await mutateAsync(mode);
				setRunId(started.runId);
			} catch (error) {
				if (errorDataCode(error) === "OVERVIEW_REFRESH_IN_PROGRESS") {
					const inProgress = errorDataField(error, "runId");
					if (inProgress !== null) {
						finished.current.delete(inProgress);
						setRunId(inProgress);
					} else {
						// A run left by the project's previous organization has
						// no id to follow: say why nothing started, and reread.
						setStartError("startErrors.conflict");
						void onFinished();
					}
					return;
				}
				const key = startErrorKey(error);
				setStartError(key);
				// An untyped failure (a lost answer, a server error) may come
				// after the start committed: reread, so the page follows the run
				// the Overview then reports through `activeRun`.
				if (key === "startErrors.fallback") {
					void onFinished();
				}
			}
		},
		[mutateAsync, onFinished],
	);

	return {
		start,
		isStarting: startMutation.isPending,
		isRunning: runId !== null,
		/** The run being followed, once its first poll has landed. */
		run: run.data ?? null,
		/** A key under `projects.overviewRefresh` for a refused start. */
		startError,
		announcement,
	};
}
