"use client";

import { useAgentLabel } from "@saas/agents/hooks/useAgentLabel";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { formatRelativeTime } from "@saas/shared/lib/format-time";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useQuery } from "@tanstack/react-query";

import { Button } from "@ui/components/button";
import { Skeleton } from "@ui/components/skeleton";
import { cn } from "@ui/lib";
import {
	AlertTriangleIcon,
	ArrowRightIcon,
	CheckCircle2Icon,
	InboxIcon,
	PlayCircleIcon,
	RefreshCwIcon,
	SearchIcon,
	ShieldCheckIcon,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";

type InboxStatus =
	| "attention"
	| "all"
	| "running"
	| "needs_review"
	| "failed"
	| "completed"
	| "agent_replies";

interface AgentInboxViewProps {
	organizationId?: string | null;
	basePath?: string;
	initialStatus?: InboxStatus;
}

const FILTERS: Array<{ value: InboxStatus; label: string }> = [
	{ value: "attention", label: "Needs you" },
	{ value: "running", label: "Running" },
	{ value: "completed", label: "Completed" },
	{ value: "agent_replies", label: "Replies" },
	{ value: "all", label: "All activity" },
];

const TYPE_CONFIG = {
	agent_reply: "Agent reply",
	coding_run: "Coding run",
	agent_task: "Agent task",
	deployment_execution: "Deployment",
	project_update_draft: "Update draft",
} as const;
const STATUS_CONFIG = {
	running: {
		label: "Running",
		icon: PlayCircleIcon,
		className: "text-blue-600 dark:text-blue-400",
	},
	needs_review: {
		label: "Needs review",
		icon: ShieldCheckIcon,
		className: "text-amber-700 dark:text-amber-500",
	},
	failed: {
		label: "Failed",
		icon: AlertTriangleIcon,
		className: "text-red-700 dark:text-red-400",
	},
	completed: {
		label: "Completed",
		icon: CheckCircle2Icon,
		className: "text-emerald-700 dark:text-emerald-500",
	},
} as const;

function buildProjectHref(
	basePath: string,
	item: {
		project?: { id: string; name: string | null } | null;
		target?: {
			loopRunId?: string;
			storyId?: string;
			taskId?: string;
		} | null;
	},
) {
	if (!item.project?.id) {
		return null;
	}
	const params = new URLSearchParams();
	if (item.target?.loopRunId && item.target.storyId) {
		params.set("loopStory", item.target.storyId);
		params.set("loopRun", item.target.loopRunId);
		return `${basePath}/projects/${encodeURIComponent(item.project.id)}?${params}`;
	}
	if (item.target?.storyId) {
		params.set("story", item.target.storyId);
	}
	if (item.target?.taskId) {
		params.set("task", item.target.taskId);
	}
	const suffix = params.toString() ? `?${params.toString()}` : "";
	return `${basePath}/projects/${item.project.id}${suffix}`;
}

export function AgentInboxView({
	organizationId: organizationIdProp,
	basePath: basePathProp,
	initialStatus = "all",
}: AgentInboxViewProps) {
	const orgContext = useOrganizationContext();
	const organizationId =
		organizationIdProp ?? orgContext.organizationId ?? null;
	const basePath = basePathProp ?? orgContext.basePath ?? "/app";
	return (
		<Inbox
			key={organizationId}
			organizationId={organizationId}
			basePath={basePath}
			initialStatus={initialStatus}
		/>
	);
}
function Inbox({
	organizationId,
	basePath,
	initialStatus,
}: {
	organizationId: string | null;
	basePath: string;
	initialStatus: InboxStatus;
}) {
	const [status, setStatus] = useState(initialStatus);
	const [search, setSearch] = useState("");
	const formatAgentLabel = useAgentLabel();
	const query = useQuery({
		...orpc.agents.inbox.list.queryOptions({
			input: { organizationId, status, limit: 100 },
		}),
		enabled: !!organizationId,
		refetchOnWindowFocus: "always",
		refetchInterval: 60000,
		retry: false,
	});
	const items = query.data?.items ?? [];
	const rows = items
		.map((item) => {
			const id = item.metadata?.agentId;
			const title =
				item.type === "agent_task" && typeof id === "string"
					? formatAgentLabel(id)
					: item.title;
			return {
				item,
				title,
				href:
					item.type === "agent_task"
						? `${basePath}/agents?tab=tasks&delegated=1#delegated-work`
						: buildProjectHref(basePath, item),
			};
		})
		.filter(({ item, title }) =>
			[
				title,
				item.project?.name,
				item.description,
				item.target?.storyIdentifier,
				TYPE_CONFIG[item.type],
			]
				.join(" ")
				.toLowerCase()
				.includes(search.trim().toLowerCase()),
		);
	return (
		<section
			className="mx-auto w-full max-w-4xl space-y-5 py-3 sm:py-6"
			aria-label="Agent inbox"
		>
			<div className="flex items-center justify-between gap-3">
				<h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
					<InboxIcon className="size-5 text-muted-foreground" />
					Inbox
				</h1>
				<div className="flex min-w-0 items-center gap-1">
					<label className="flex min-w-0 items-center gap-2 rounded-md border px-2.5 text-muted-foreground focus-within:ring-2 focus-within:ring-ring">
						<SearchIcon className="size-3.5 shrink-0" />
						<input
							type="search"
							aria-label="Filter inbox"
							value={search}
							onChange={(e) => setSearch(e.target.value)}
							className="h-8 w-24 bg-transparent text-sm text-foreground outline-none sm:w-48"
							placeholder="Filter inbox…"
						/>
					</label>
					<Button
						size="sm"
						variant="ghost"
						aria-label="Refresh inbox"
						disabled={!organizationId || query.isFetching}
						onClick={() => void query.refetch()}
					>
						<RefreshCwIcon
							className={cn(
								"size-4",
								query.isFetching && "motion-safe:animate-spin",
							)}
						/>
					</Button>
				</div>
			</div>
			<fieldset
				className="flex flex-wrap items-center gap-x-4 border-b sm:gap-x-6"
				aria-label="Inbox filters"
			>
				{FILTERS.map((f) => (
					<button
						type="button"
						key={f.value}
						aria-pressed={status === f.value}
						onClick={() => setStatus(f.value)}
						className={cn(
							"border-b-2 py-2.5 text-sm transition-colors",
							status === f.value
								? "border-primary font-medium"
								: "border-transparent text-muted-foreground hover:text-foreground",
						)}
					>
						{f.label}
						{status === f.value && !query.isError && query.data && (
							<span className="ml-2 text-xs tabular-nums text-muted-foreground">
								{rows.length}
								{items.length === 100 ? "+" : ""}
							</span>
						)}
					</button>
				))}
			</fieldset>
			{!organizationId || query.isError || query.isPaused ? (
				<div role="alert" className="py-8 text-center text-sm">
					Inbox unavailable. Check your connection and workspace
					access.{" "}
					<Button
						size="sm"
						variant="outline"
						disabled={!organizationId}
						onClick={() => void query.refetch()}
					>
						Try again
					</Button>
				</div>
			) : query.isLoading ? (
				<div className="space-y-4" aria-busy="true">
					<Skeleton className="h-12" />
					<Skeleton className="h-12" />
				</div>
			) : !rows.length ? (
				<div className="space-y-2 py-12 text-center text-sm">
					<CheckCircle2Icon className="mx-auto size-6 text-muted-foreground" />
					<p>
						{search
							? "No matching activity"
							: status === "attention"
								? "Nothing needs your attention"
								: "No activity here yet"}
					</p>
					{search ? (
						<Button
							variant="ghost"
							size="sm"
							onClick={() => setSearch("")}
						>
							Clear filter
						</Button>
					) : (
						status !== "all" && (
							<Button
								variant="ghost"
								size="sm"
								onClick={() => setStatus("all")}
							>
								See all activity
							</Button>
						)
					)}
				</div>
			) : (
				<ol className="divide-y divide-border/70">
					{rows.map(({ item, title, href }) => {
						const statusInfo = STATUS_CONFIG[item.status];
						const StatusIcon = statusInfo.icon;
						const action =
							item.type === "coding_run"
								? item.description
								: statusInfo.label;
						const body = (
							<>
								<StatusIcon
									aria-hidden
									className={cn(
										"mt-0.5 size-4 shrink-0",
										statusInfo.className,
									)}
								/>
								<div className="min-w-0 flex-1">
									<p className="text-sm font-medium [overflow-wrap:anywhere]">
										{title}
									</p>
									<p className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
										{[
											item.project?.name,
											item.target?.storyIdentifier
												? `#${item.target.storyIdentifier}`
												: TYPE_CONFIG[item.type],
											formatRelativeTime(
												item.updatedAt ??
													item.createdAt,
											),
										]
											.filter(Boolean)
											.join("  ·  ")}
									</p>
									{item.type !== "coding_run" &&
										item.description && (
											<p className="mt-1 line-clamp-2 text-sm text-muted-foreground [overflow-wrap:anywhere]">
												{item.description}
											</p>
										)}
									<span className="mt-1 block text-xs font-medium sm:hidden">
										{action}
									</span>
								</div>
								<span className="hidden self-center text-xs font-medium sm:block">
									{action}
								</span>
								{href && (
									<ArrowRightIcon className="size-4 shrink-0 self-center text-muted-foreground group-hover:text-primary" />
								)}
							</>
						);
						const rowClass =
							"group flex items-start gap-3 rounded-md px-2 py-4";
						return (
							<li key={item.id}>
								{href ? (
									<Link
										prefetch={false}
										href={href}
										className={cn(
											rowClass,
											"hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring",
										)}
									>
										{body}
									</Link>
								) : (
									<div className={rowClass}>{body}</div>
								)}
							</li>
						);
					})}
				</ol>
			)}
			{items.length === 100 && (
				<p className="text-xs text-muted-foreground">
					Showing up to 100 recent items in this view.
				</p>
			)}
		</section>
	);
}
