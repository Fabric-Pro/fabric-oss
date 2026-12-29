"use client";

import { FolderSyncIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useId, useRef } from "react";
import type { ContextSyncState } from "../lib/context-repository-sync";
import { ContextRepositorySyncStatus } from "./ContextRepositorySyncStatus";
import { ResetLivingMemory } from "./ResetLivingMemory";

/**
 * The Context tab's Living Memory section: its heading, the repository-sync
 * entry point and status, the "Reset Living Memory" action, and
 * the synced folders as `children`.
 *
 * Shown whenever there is a synced file or something the sync status can say
 * (a configuration, a configurer's "Sync from repository" offer, or a failed
 * read of the state). The tab renders it whether or not the project has any
 * context: a sync whose every run fails leaves no synced file, and its failure
 * and the offer to set one up must not hide behind the empty state.
 */
export function LivingMemorySection({
	projectId,
	organizationId,
	state,
	readFailed,
	onRetry,
	onChanged,
	syncedFileCount,
	children,
}: {
	projectId: string;
	organizationId: string | null;
	/** Every synced file the tab lists, for the reset's scope. */
	syncedFileCount: number;
	state: ContextSyncState | undefined;
	readFailed: boolean;
	onRetry: () => void;
	onChanged: () => void;
	children?: ReactNode;
}) {
	const t = useTranslations("projects.contexts.livingMemory");
	const titleId = useId();
	const section = useRef<HTMLElement>(null);
	// The tab mounts after navigation and after its sync query resolves.
	useEffect(() => {
		if (window.location.hash === "#repository-sync") {
			section.current?.focus({ preventScroll: true });
			section.current?.scrollIntoView?.({ block: "start" });
			window.history.replaceState(
				window.history.state,
				"",
				window.location.pathname + window.location.search,
			);
		}
	}, []);
	return (
		<section
			id="repository-sync"
			ref={section}
			tabIndex={-1}
			aria-labelledby={titleId}
			className="scroll-mt-20 space-y-3"
			data-testid="context-living-memory"
		>
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div>
					<h3
						id={titleId}
						className="flex items-center gap-2 font-semibold text-sm"
					>
						<FolderSyncIcon
							className="size-4 shrink-0 text-primary"
							aria-hidden="true"
						/>
						{t("title")}
					</h3>
					<p className="mt-1 text-muted-foreground text-xs">
						{t("description")}
					</p>
				</div>
				<div className="flex flex-wrap items-start justify-end gap-3">
					<ContextRepositorySyncStatus
						projectId={projectId}
						organizationId={organizationId}
						state={state}
						readFailed={readFailed}
						onRetry={onRetry}
						onChanged={onChanged}
					/>
					<ResetLivingMemory
						projectId={projectId}
						organizationId={organizationId}
						syncedFileCount={syncedFileCount}
						repositorySyncConnected={Boolean(state?.configured)}
						onReset={onChanged}
					/>
				</div>
			</div>
			{children}
		</section>
	);
}
