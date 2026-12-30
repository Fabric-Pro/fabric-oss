"use client";

import { projectBriefStarters } from "@repo/utils/stella-guide";
import { sourcePollDelay } from "@saas/context-sources/lib/poll-interval";
import { SparklesIcon as StellaIcon } from "@saas/shared/components/icons/SparklesIcon";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { ArrowRightIcon, FileTextIcon } from "lucide-react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useRef } from "react";
import {
	type ContextSyncIndexingClock,
	type ContextSyncState,
	contextSyncIndexingClock,
	contextSyncPausedReason,
	contextSyncPollInterval,
} from "../../lib/context-repository-sync";
import { derivePmSyncStatus } from "../../lib/pm-sync-status";

export type TicketSyncFields = {
	projectManagementMcpServerId?: string | null;
	projectManagementContainerId?: string | null;
	adoStatePollActive?: boolean | null;
	lastAdoStatePollAt?: string | Date | null;
};

type Source = {
	readiness: string;
	indexingExcluded: boolean;
	updatedAt: string;
};

// Manifest readiness describes extraction, not successful vector indexing.
// Count only directly readable, included sources toward the first brief.
function summarize(sources: Source[]) {
	let readable = 0;
	let pending = 0;
	let check = 0;
	let other = 0;
	let nextPoll: number | false = false;
	const now = Date.now();
	for (const source of sources) {
		if (
			source.indexingExcluded ||
			source.readiness === "inspection_required"
		) {
			other++;
		} else if (source.readiness === "ready") {
			readable++;
		} else if (source.readiness === "pending") {
			const delay = sourcePollDelay(now - Date.parse(source.updatedAt));
			if (delay === false) {
				check++;
			} else {
				pending++;
				nextPoll =
					nextPoll === false ? delay : Math.min(delay, nextPoll);
			}
		} else {
			check++;
		}
	}
	return { readable, pending, check, other, nextPoll } as const;
}

// A scheduled check does not mean that a run finished or that the
// files are searchable yet. Only date a successful or partial application.
function RepositoryProgress({
	projectId,
	organizationId,
	basePath,
}: {
	projectId: string;
	organizationId: string;
	basePath: string;
}) {
	const t = useTranslations("projectSourceProgress.repository");
	const locale = useLocale();
	const indexingClock = useRef<ContextSyncIndexingClock>(null);
	const query = useQuery({
		...orpc.projects.contexts.repositorySync.get.queryOptions({
			input: { projectId, organizationId },
		}),
		retry: false,
		staleTime: 0,
		refetchOnWindowFocus: true,
		refetchInterval: ({ state }) => {
			if (state.status === "error") {
				return false;
			}
			const now = Date.now();
			indexingClock.current = contextSyncIndexingClock(
				indexingClock.current,
				state.data?.awaitingIndexCount ?? 0,
				now,
			);
			return contextSyncPollInterval(
				state.data,
				indexingClock.current ? now - indexingClock.current.since : 0,
			);
		},
	});
	const state: ContextSyncState | undefined = query.data;
	const current = state?.configured;
	if (query.isError) {
		return (
			<Button
				variant="link"
				size="xs"
				type="button"
				className="h-auto p-0 underline"
				disabled={query.isFetching}
				onClick={() => void query.refetch()}
			>
				{t("retry")}
			</Button>
		);
	}
	if (!state || !current) {
		return null;
	}
	const applied = state.lastAppliedRun;
	const finished =
		applied?.status === "SUCCEEDED" || applied?.status === "PARTIAL"
			? applied.finishedAt
			: null;
	const date = finished ? new Date(finished) : null;
	const parts = [t(current.automatic ? "automatic" : "manual")];
	if (state.running) {
		parts.push(t("running"));
	} else if (contextSyncPausedReason(current)) {
		parts.push(t("paused"));
	} else if (
		current.integration.status !== "ACTIVE" ||
		state.latestFinishedRun?.status === "FAILED" ||
		applied?.status === "FAILED" ||
		current.failureCount > 0
	) {
		parts.push(t("attention"));
	} else if (state.lastAppliedRun?.status === "PARTIAL") {
		parts.push(t("partial"));
	} else if (state.awaitingIndexCount > 0) {
		parts.push(t("indexing"));
	} else if (!date) {
		parts.push(t("waiting"));
	}
	if (date && Number.isFinite(date.getTime())) {
		parts.push(
			t("last", {
				time: date.toLocaleString(locale, {
					dateStyle: "medium",
					timeStyle: "short",
				}),
			}),
		);
	}
	return (
		<div className="flex flex-wrap items-baseline gap-x-2">
			<output>{parts.join(" · ")}</output>
			<Link
				className="h-auto p-0 underline"
				href={`${basePath}/projects/${encodeURIComponent(projectId)}?tab=context#repository-sync`}
				prefetch={false}
			>
				{t(state.canConfigure ? "manage" : "details")}
			</Link>
		</div>
	);
}

export function ProjectSourceProgress({
	organizationId,
	projectId,
	basePath,
	sourceCount,
	completeDocuments,
	onOpenContext,
	tickets,
}: {
	organizationId: string;
	projectId: string;
	basePath: string;
	sourceCount: number;
	completeDocuments: number;
	tickets: TicketSyncFields;
	onOpenContext?: () => void;
}) {
	const t = useTranslations("projectSourceProgress");
	const query = useQuery({
		...orpc.projects.contexts.manifest.queryOptions({
			input: {
				projectId,
				organizationId,
				limit: 50,
				offset: 0,
				includeCodeContexts: false,
			},
		}),
		enabled: sourceCount > 0,
		staleTime: 0,
		refetchOnMount: "always",
		refetchOnWindowFocus: true,
		retry: false,
		refetchInterval: ({ state }) =>
			state.status === "error"
				? false
				: summarize(state.data?.sources ?? []).nextPoll || 60_000,
	});
	const manifest = sourceCount > 0 && !query.isError ? query.data : undefined;
	const { readable, pending, check, other } = summarize(
		manifest?.sources ?? [],
	);
	const ticketSync = derivePmSyncStatus({
		hasPmToolConnected: Boolean(
			tickets.projectManagementMcpServerId &&
				tickets.projectManagementContainerId,
		),
		adoStatePollActive: tickets.adoStatePollActive,
		lastAdoStatePollAt: tickets.lastAdoStatePollAt,
		now: Date.now(),
	});
	const parts = [
		(sourceCount === 0 || (manifest && !manifest.sources.length)) &&
			t("empty"),
		manifest?.pagination.hasMore &&
			t("latest", {
				count: manifest.sources.length,
				total: manifest.total,
			}),
		readable > 0 && t("readable", { count: readable }),
		pending > 0 && t("pending", { count: pending }),
		check > 0 && t("check", { count: check }),
		other > 0 && t("other", { count: other }),
		completeDocuments > 0 && t("documents", { count: completeDocuments }),
		ticketSync.kind !== "disabled" && t(`tickets.${ticketSync.kind}`),
	].filter(Boolean);
	// Only the project id and a fixed, editable starter travel to the composer.
	const locale = useLocale();
	const params = new URLSearchParams({
		projectId,
		prompt: locale.startsWith("de")
			? projectBriefStarters.de
			: projectBriefStarters.en,
	});
	return (
		<section className="min-w-0" aria-label={t("recent")}>
			<div className="flex min-h-9 items-center justify-between gap-2 border-b border-border pb-1">
				<h2 className="text-sm font-semibold">{t("recent")}</h2>
				{onOpenContext && (
					<Button
						size="sm"
						variant="ghost"
						className="gap-1 text-xs text-muted-foreground"
						onClick={onOpenContext}
					>
						{t(check > 0 ? "review" : "open")}
						<ArrowRightIcon className="size-3.5" aria-hidden />
					</Button>
				)}
			</div>
			{manifest && manifest.sources.length > 0 && (
				<ul className="divide-y divide-border">
					{manifest.sources.slice(0, 3).map((source) => (
						<li
							key={source.sourceId}
							className="flex items-center gap-2 py-3 text-sm"
						>
							<FileTextIcon
								aria-hidden
								className="size-4 shrink-0 text-muted-foreground"
							/>
							<span className="truncate" title={source.title}>
								{source.title}
							</span>
							<time
								className="ml-auto shrink-0 text-xs text-muted-foreground"
								dateTime={source.updatedAt}
							>
								{new Date(source.updatedAt).toLocaleDateString(
									locale,
									{ month: "short", day: "numeric" },
								)}
							</time>
						</li>
					))}
				</ul>
			)}
			<div className="mt-2 space-y-2 text-xs leading-5 text-muted-foreground">
				<div aria-live="polite" aria-atomic="true">
					{parts.join(" · ")}
					{sourceCount > 0 && query.isPending && (
						<span> {t("loading")}</span>
					)}
					{sourceCount > 0 && query.isError && (
						<span> {t("error")} </span>
					)}
				</div>
				<RepositoryProgress
					key={projectId}
					projectId={projectId}
					organizationId={organizationId}
					basePath={basePath}
				/>
				{sourceCount > 0 && query.isError && (
					<Button
						variant="link"
						size="xs"
						type="button"
						className="h-auto p-0 underline"
						disabled={query.isFetching}
						onClick={() => void query.refetch()}
					>
						{t("retry")}
					</Button>
				)}
				{(readable > 0 || completeDocuments > 0) && (
					<Button
						asChild
						size="sm"
						variant="ghost"
						className="-ml-2 gap-2 text-xs text-foreground"
					>
						<Link
							href={`${basePath}/agents/fabric-ai?${params}`}
							prefetch={false}
						>
							<StellaIcon className="size-4" aria-hidden="true" />
							{t("ask")}
						</Link>
					</Button>
				)}
			</div>
		</section>
	);
}
