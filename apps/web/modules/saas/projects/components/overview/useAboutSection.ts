"use client";

/**
 * State shared by both "About this project" blocks (Fizzy #2188): today's,
 * and the stateful one shown while the Overview refresh is on. Whichever is
 * on screen keeps the same per-project fold memory and takes the same
 * one-shot edit requests.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
	consumeLocationSearchParam,
	consumePendingReadinessAction,
	isOverviewEditSection,
	PROJECT_READINESS_ACTION_EVENT,
	type ProjectReadinessActionEventDetail,
} from "../../lib/readiness-actions";
import type { EditSection } from "../ProjectSectionEditDialog";

/** Per-project memory of the block's open state. */
function aboutStorageKey(projectId: string) {
	return `fabric-project-about-open-${projectId}`;
}

/**
 * The block's open state, starting at `defaultOpen`; the viewer's own choice,
 * once made, wins. The stored choice is read after mount, so the server and
 * the first client render agree. The setter keeps its identity per project.
 */
export function useRememberedAboutOpen(
	projectId: string,
	defaultOpen: boolean,
) {
	const [open, setOpen] = useState(defaultOpen);
	useEffect(() => {
		try {
			const stored = window.localStorage.getItem(
				aboutStorageKey(projectId),
			);
			if (stored === "1" || stored === "0") {
				setOpen(stored === "1");
			}
		} catch {
			// Storage can be unavailable; the default stands.
		}
	}, [projectId]);
	const setOpenRemembered = useCallback(
		(next: boolean) => {
			setOpen(next);
			try {
				window.localStorage.setItem(
					aboutStorageKey(projectId),
					next ? "1" : "0",
				);
			} catch {
				// Storage can be unavailable; the toggle still works for now.
			}
		},
		[projectId],
	);
	return [open, setOpenRemembered] as const;
}

/**
 * Takes `?edit=` and readiness "edit-overview" requests for the project: the
 * pending one on mount, then each one dispatched while mounted. While
 * `enabled` is false it consumes nothing, so the block on screen gets them.
 */
export function useOverviewEditRequests(
	projectId: string,
	onRequest: (section: EditSection) => void,
	enabled = true,
) {
	const onRequestRef = useRef(onRequest);
	onRequestRef.current = onRequest;
	useEffect(() => {
		if (!enabled) {
			return;
		}
		const pending = consumePendingReadinessAction(
			projectId,
			"edit-overview",
		);
		const urlEdit = consumeLocationSearchParam("edit");
		if (pending) {
			onRequestRef.current(pending.section);
		} else if (isOverviewEditSection(urlEdit)) {
			onRequestRef.current(urlEdit);
		}
		const handle = (event: Event) => {
			const detail = (
				event as CustomEvent<ProjectReadinessActionEventDetail>
			).detail;
			if (
				detail?.projectId === projectId &&
				detail.action.kind === "edit-overview"
			) {
				consumePendingReadinessAction(projectId, "edit-overview");
				consumeLocationSearchParam("edit");
				onRequestRef.current(detail.action.section);
			}
		};
		window.addEventListener(PROJECT_READINESS_ACTION_EVENT, handle);
		return () =>
			window.removeEventListener(PROJECT_READINESS_ACTION_EVENT, handle);
	}, [projectId, enabled]);
}
