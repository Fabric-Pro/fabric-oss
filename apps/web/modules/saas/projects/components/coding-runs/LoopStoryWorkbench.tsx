"use client";

import { orpcClient } from "@shared/lib/orpc-client";
import { onlineManager, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@ui/components/dialog";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@ui/components/select";
import { cn } from "@ui/lib";
import {
	ArrowLeftIcon,
	ArrowRightIcon,
	GitPullRequestIcon,
	LinkIcon,
	MonitorIcon,
	PanelsTopLeftIcon,
} from "lucide-react";
import { useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { asProviderMetadata } from "../../lib/implementation-session-runtime";
import { loopCriteriaOf, loopSnapshotOf } from "../../lib/loop-runs";
import type { UserStory } from "../../lib/stories/types";
import {
	LoopNeedsHumanNotice,
	LoopPlanApprovalCard,
	LoopUnreachableNotice,
} from "./LoopPlanApprovalCard";
import { LoopReviewWorkbench } from "./LoopReviewWorkbench";
import { LoopRunHistory } from "./LoopRunHistory";

type Story = Pick<UserStory, "id" | "identifier" | "title">;
type Selection = { loopStory: string | null; loopRun: string | null };
type Props = Selection & {
	stories: Story[];
	projectId: string;
	organizationId?: string | null;
	onSelect: (selection: Selection) => void;
	onSession: (id: string) => void;
};
type Pane = "runs" | "activity" | "review";
type Run = Awaited<ReturnType<typeof orpcClient.codingRuns.get>>;
type Summary = Pick<
	Run,
	| "id"
	| "storyId"
	| "projectId"
	| "provider"
	| "providerMetadata"
	| "status"
	| "createdAt"
	| "pullRequestNumber"
> & { storyTask?: Run["storyTask"] };
const groups = ["Needs attention", "Running", "Review", "Settled"] as const;

function group(run: Summary) {
	if (["CANCELLED", "COMPLETED"].includes(run.status)) {
		return "Settled";
	}
	const snapshot = loopSnapshotOf(run.providerMetadata);
	if (
		snapshot?.unreachable ||
		snapshot?.checkpoint ||
		snapshot?.state === "needs_human" ||
		["AWAITING_APPROVAL", "FAILED", "TERMINATED_STALE"].includes(run.status)
	) {
		return "Needs attention";
	}
	if (["AWAITING_REVIEW", "PR_OPENED"].includes(run.status)) {
		return "Review";
	}
	return "Running";
}

function visible(run: Summary, projectId: string, storyId: string) {
	return (
		run.provider === "LOOP" &&
		run.projectId === projectId &&
		run.storyId === storyId &&
		asProviderMetadata(run.providerMetadata)?.privateSession !== true
	);
}

function machine(run: Summary) {
	const target = asProviderMetadata(
		asProviderMetadata(run.providerMetadata)?.executionTarget,
	);
	return typeof target?.name === "string" ? target.name : null;
}

// Keep events, decision notes and evidence in the selected detail only.
function summary({
	id,
	storyId,
	projectId,
	provider,
	providerMetadata,
	status,
	createdAt,
	storyTask,
	pullRequestNumber,
}: Summary): Summary {
	return {
		id,
		storyId,
		projectId,
		provider,
		providerMetadata,
		status,
		createdAt,
		storyTask,
		pullRequestNumber,
	};
}

const subscribeOnline = (listener: () => void) =>
	onlineManager.subscribe(listener);
const isOnline = () => onlineManager.isOnline();

function RunList({
	runs,
	selected,
	onChoose,
}: {
	runs: Summary[];
	selected: string | null;
	onChoose: (id: string) => void;
}) {
	const rows = runs.map((run) => ({ run, group: group(run) }));
	return groups.map((label) => {
		const items = rows.filter((row) => row.group === label);
		if (!items.length) {
			return null;
		}
		return (
			<section key={label} className="space-y-1">
				<h3 className="px-2 text-xs font-medium text-muted-foreground">
					{label} · {items.length}
				</h3>
				{items.map(({ run }) => {
					const time = new Date(run.createdAt);
					return (
						<Button
							type="button"
							key={run.id}
							variant="ghost"
							aria-current={
								selected === run.id ? "true" : undefined
							}
							className="h-auto w-full flex-col items-start gap-1 whitespace-normal px-2 py-2 text-left aria-current:bg-accent aria-current:text-accent-foreground"
							onClick={() => onChoose(run.id)}
						>
							<span className="flex max-w-full items-center gap-1">
								{run.pullRequestNumber && (
									<GitPullRequestIcon aria-hidden />
								)}
								<span className="truncate">
									{run.storyTask?.title ||
										(run.pullRequestNumber
											? `PR #${run.pullRequestNumber}`
											: "Story implementation")}
								</span>
							</span>
							<span className="max-w-full truncate text-xs font-normal text-muted-foreground">
								{machine(run) || "Fabric Loop"} ·{" "}
								{run.status === "PR_OPENED"
									? "PR opened"
									: run.status
											.toLowerCase()
											.replaceAll("_", " ")}
							</span>
							<time
								dateTime={time.toISOString()}
								className="text-xs font-normal text-muted-foreground"
							>
								{time.toLocaleString(undefined, {
									dateStyle: "medium",
									timeStyle: "short",
								})}
							</time>
						</Button>
					);
				})}
			</section>
		);
	});
}

function Activity({
	run,
	onSession,
}: {
	run: Run;
	onSession: (id: string) => void;
}) {
	const checkpoint = loopSnapshotOf(run.providerMetadata)?.checkpoint;
	const criteria = loopCriteriaOf(run.providerMetadata);
	return (
		<>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h3 className="font-semibold">
					{run.storyTask?.title || "Implementation"}
				</h3>
				<Button
					type="button"
					variant="outline"
					size="sm"
					onClick={() => onSession(run.id)}
				>
					Open session
				</Button>
			</div>
			<div className="space-y-1 text-sm">
				{run.repositoryOwner && run.repositoryName && (
					<p className="font-mono">
						{run.repositoryOwner}/{run.repositoryName}
					</p>
				)}
				{machine(run) && (
					<p className="flex items-center gap-2 text-muted-foreground">
						<MonitorIcon aria-hidden className="size-4 shrink-0" />
						{machine(run)}
					</p>
				)}
			</div>
			<LoopUnreachableNotice run={run} />
			<LoopNeedsHumanNotice run={run} />
			{run.status === "AWAITING_APPROVAL" && (
				<LoopPlanApprovalCard key={checkpoint?.id} run={run} />
			)}
			<LoopRunHistory run={run} />
			{run.status !== "AWAITING_APPROVAL" && criteria.length > 0 && (
				<section className="space-y-2">
					<h4 className="text-sm font-medium">Acceptance criteria</h4>
					<ul className="divide-y rounded-lg border px-3 text-sm">
						{criteria.map((criterion) => (
							<li className="space-y-1 py-3" key={criterion.id}>
								<p>{criterion.text}</p>
								<p className="text-xs text-muted-foreground">
									{criterion.id} ·{" "}
									{criterion.checks.length === 0
										? "Review only"
										: criterion.checks.length === 1
											? "1 planned check"
											: `${criterion.checks.length} planned checks`}
								</p>
							</li>
						))}
					</ul>
				</section>
			)}
		</>
	);
}

async function copyLink(storyId: string, runId: string) {
	// A fresh project link should not carry unrelated filters or open sibling dialogs.
	const url = new URL(window.location.pathname, window.location.origin);
	url.search = new URLSearchParams({
		tab: "stories",
		loopStory: storyId,
		loopRun: runId,
	}).toString();
	try {
		await navigator.clipboard.writeText(url.href);
		toast.success("Run link copied");
	} catch {
		toast.error("Could not copy the run link.");
	}
}

export function LoopStoryWorkbench({
	stories,
	loopStory,
	loopRun,
	organizationId,
	projectId,
	onSelect,
	onSession,
}: Props) {
	const story = stories.find((s) => s.id === loopStory);
	const [pane, setPane] = useState<Pane>(loopRun ? "activity" : "runs");
	const runsPane = useRef<HTMLElement>(null);
	const content = useRef<HTMLElement>(null);
	const review = useRef<HTMLElement>(null);
	const online = useSyncExternalStore(subscribeOnline, isOnline, () => true);
	const client = useQueryClient();
	const scope = [organizationId ?? null, projectId, story?.id];
	const listKey = ["loopStoryRuns", ...scope];
	// The roadmap intentionally strips runner bindings. Only the authorized
	// per-story list can distinguish private sessions from shared ones.
	const list = useQuery({
		queryKey: listKey,
		queryFn: async () => {
			if (!story) {
				return [];
			}
			const runs = await orpcClient.codingRuns.list({
				storyId: story.id,
				organizationId: organizationId ?? null,
			});
			return runs
				.filter((r) => visible(r, projectId, story.id))
				.map(summary);
		},
		enabled: !!story,
		retry: false,
		gcTime: 0,
		refetchInterval: 30000,
	});
	const runs =
		!online || list.isError || list.isPaused ? [] : (list.data ?? []);
	const selected = runs.find((r) => r.id === loopRun);
	const detail = useQuery({
		queryKey: ["codingRun", selected?.id, "workbench", ...scope],
		queryFn: async ({ signal }) => {
			if (!selected || !story) {
				return null;
			}
			let current: Run | null = null;
			try {
				const result = await orpcClient.codingRuns.get({
					id: selected.id,
					organizationId: organizationId ?? null,
				});
				if (
					result.id === selected.id &&
					visible(result, projectId, story.id)
				) {
					current = result;
				}
				return current;
			} finally {
				// Apply a newer detail observation to the rail, including loss of access.
				// Do not resurrect the list after a failed list refresh or a scope change.
				if (
					!signal.aborted &&
					client.getQueryState(listKey)?.status === "success" &&
					(!current ||
						current.status !== selected.status ||
						group(current) !== group(selected) ||
						machine(current) !== machine(selected) ||
						current.pullRequestNumber !==
							selected.pullRequestNumber)
				) {
					if (!current) {
						void client.cancelQueries(
							{ queryKey: listKey, exact: true },
							{ revert: true, silent: true },
						);
					}
					const next = current ? summary(current) : null;
					client.setQueryData<Summary[]>(listKey, (old) =>
						old?.flatMap((row) =>
							row.id !== selected.id ? [row] : next ? [next] : [],
						),
					);
				}
			}
		},
		enabled: !!selected,
		retry: false,
		gcTime: 0,
		refetchInterval: (query) => {
			const status = query.state.data?.status;
			return status &&
				![
					"COMPLETED",
					"CANCELLED",
					"FAILED",
					"TERMINATED_STALE",
				].includes(status)
				? 3000
				: false;
		},
	});
	const offline = !online || list.isPaused || (!!selected && detail.isPaused);
	const run = selected && !detail.isError && !offline ? detail.data : null;
	const loading =
		!offline &&
		!!story &&
		(list.isPending || (!!selected && detail.isPending));
	const unavailable =
		!offline && (!story || list.isError || (!!loopRun && !loading && !run));
	const message = offline
		? "You’re offline. Reconnect to refresh this run."
		: loading
			? "Loading run…"
			: unavailable
				? "This run is unavailable."
				: runs.length
					? "Choose a run to inspect."
					: "No visible Loop runs for this story.";
	function show(next: Pane) {
		setPane(next);
		requestAnimationFrame(() => {
			if (next === "runs") {
				const current = runsPane.current?.querySelector<HTMLElement>(
					'[aria-current="true"]',
				);
				(current ?? runsPane.current)?.focus();
			} else {
				(next === "review" ? review : content).current?.focus();
			}
		});
	}
	function choose(id: string) {
		onSelect({ loopStory, loopRun: id });
		show("activity");
	}
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) {
					onSelect({ loopStory: null, loopRun: null });
				}
			}}
		>
			<DialogContent className="h-[94dvh] max-h-[94dvh] w-[96vw] max-w-screen-2xl grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0 motion-reduce:animate-none">
				<DialogHeader className="min-w-0 border-b p-4 text-left">
					<DialogTitle className="flex min-w-0 items-center gap-2">
						<PanelsTopLeftIcon
							aria-hidden
							className="size-5 shrink-0 text-muted-foreground"
						/>
						<span className="min-w-0 flex-1 truncate">
							{story
								? `${story.identifier} · ${story.title}`
								: "Story workbench"}
						</span>
						{story && run && (
							<Button
								type="button"
								size="sm"
								variant="ghost"
								aria-label="Copy run link"
								className="mr-4"
								onClick={() => copyLink(story.id, run.id)}
							>
								<LinkIcon aria-hidden />
								<span className="hidden sm:inline">
									Copy link
								</span>
							</Button>
						)}
					</DialogTitle>
					<DialogDescription className="sr-only">
						Inspect Loop runs, decisions and review evidence for
						this story.
					</DialogDescription>
					{!run && (
						<div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
							<span aria-live="polite">{message}</span>
							{unavailable && story && (
								<Button
									variant="outline"
									size="sm"
									onClick={() => {
										void list.refetch();
									}}
								>
									Retry
								</Button>
							)}
						</div>
					)}
				</DialogHeader>
				<div className="grid min-h-0 min-w-0 grid-cols-1 grid-rows-1 lg:grid-cols-[15rem_minmax(0,1fr)_minmax(0,1.2fr)]">
					<nav
						ref={runsPane}
						tabIndex={-1}
						aria-label="Story runs"
						className={cn(
							"min-w-0 space-y-5 overflow-auto bg-muted/30 p-3 lg:block lg:border-r",
							pane !== "runs" && "hidden",
						)}
					>
						<Select
							value={story?.id ?? ""}
							onValueChange={(id) => {
								setPane("runs");
								onSelect({ loopStory: id, loopRun: null });
							}}
						>
							<SelectTrigger aria-label="Project story">
								<SelectValue placeholder="Select a story" />
							</SelectTrigger>
							<SelectContent>
								{stories.map((s) => (
									<SelectItem key={s.id} value={s.id}>
										{s.identifier} · {s.title}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<RunList
							runs={offline ? [] : runs}
							selected={loopRun}
							onChoose={choose}
						/>
					</nav>
					<section
						key={`activity-${loopRun}`}
						ref={content}
						tabIndex={-1}
						aria-label="Run activity"
						className={cn(
							"min-w-0 overflow-auto p-4 lg:block lg:border-r",
							pane !== "activity" && "hidden",
						)}
					>
						<div className="mb-4 flex justify-between gap-2 lg:hidden">
							<Button
								variant="ghost"
								size="sm"
								onClick={() => show("runs")}
							>
								<ArrowLeftIcon />
								Runs
							</Button>
							{run && (
								<Button
									variant="outline"
									size="sm"
									onClick={() => show("review")}
								>
									Review
									<ArrowRightIcon />
								</Button>
							)}
						</div>
						<div className="space-y-4 [overflow-wrap:anywhere]">
							{run && (
								<Activity run={run} onSession={onSession} />
							)}
						</div>
					</section>
					<section
						key={`review-${loopRun}`}
						ref={review}
						tabIndex={-1}
						aria-label="Run review"
						className={cn(
							"min-w-0 overflow-auto p-4 lg:block [overflow-wrap:anywhere]",
							pane !== "review" && "hidden",
						)}
					>
						<Button
							variant="ghost"
							size="sm"
							className="mb-4 lg:hidden"
							onClick={() => show("activity")}
						>
							<ArrowLeftIcon />
							Activity
						</Button>
						{run && (
							<LoopReviewWorkbench
								key={run.id}
								run={run}
								expanded
							/>
						)}
					</section>
				</div>
			</DialogContent>
		</Dialog>
	);
}
