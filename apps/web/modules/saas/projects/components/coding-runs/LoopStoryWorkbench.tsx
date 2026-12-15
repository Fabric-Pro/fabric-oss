"use client";

import { useSidebarCollapse } from "@saas/shared/contexts/SidebarCollapseContext";
import { orpcClient } from "@shared/lib/orpc-client";
import { onlineManager, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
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
	BotIcon,
	CheckIcon,
	ChevronRightIcon,
	ExternalLinkIcon,
	FileTextIcon,
	GitPullRequestIcon,
	LinkIcon,
	ListChecksIcon,
} from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { asProviderMetadata } from "../../lib/implementation-session-runtime";
import { outcomeExample } from "../../lib/loop-outcome";
import { loopEvidenceOf, loopSnapshotOf } from "../../lib/loop-runs";
import type { UserStory } from "../../lib/stories/types";
import { checkOutcome } from "./LoopEvidenceCard";
import {
	LoopNeedsHumanNotice,
	LoopPlanApprovalCard,
	LoopUnreachableNotice,
} from "./LoopPlanApprovalCard";
import {
	LoopReviewWorkbench,
	loopPullRequestUrl,
	reviewTarget,
} from "./LoopReviewWorkbench";
import { LoopRevision } from "./LoopRevision";
import { LoopRunCommands } from "./LoopRunCommands";
import { LoopRunHistory, needsLoopRecovery } from "./LoopRunHistory";

type Story = Pick<UserStory, "id" | "identifier" | "title">;
type Selection = { loopStory: string | null; loopRun: string | null };
type Props = Selection & {
	stories: Story[];
	projectId: string;
	organizationId?: string | null;
	onSelect: (selection: Selection) => void;
	onSession: (id: string) => void;
};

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
	| "mergedAt"
> & { storyTask?: Run["storyTask"] };
const groups = ["Needs attention", "Running", "Review", "Done"] as const;

function group(run: Summary) {
	if (run.status === "COMPLETED" && run.pullRequestNumber && !run.mergedAt) {
		return "Review";
	}
	if (["CANCELLED", "COMPLETED"].includes(run.status)) {
		return "Done";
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
	mergedAt,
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
		mergedAt,
	};
}

const subscribeOnline = (listener: () => void) =>
	onlineManager.subscribe(listener);
const isOnline = () => onlineManager.isOnline();

function RunList({
	story,
	runs,
	selected,
	onChoose,
}: {
	story?: Story;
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
					{label === "Review" &&
					items.every(({ run }) => run.status === "COMPLETED")
						? "Awaiting human review"
						: `${label} · ${items.length}`}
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
							className="h-auto w-full flex-col items-start gap-1 whitespace-normal px-2.5 py-2.5 text-left rounded-md aria-current:bg-primary/10 aria-current:text-foreground"
							onClick={() => onChoose(run.id)}
						>
							<span className="flex max-w-full items-center gap-1">
								<span className="line-clamp-2 break-words">
									{run.storyTask?.title ||
										(story
											? story.identifier +
												" · " +
												story.title
											: "Story implementation")}
								</span>
							</span>
							<span className="max-w-full truncate text-xs font-normal text-muted-foreground">
								{machine(run) || "Fabric Loop"} ·{" "}
								{run.pullRequestNumber
									? `PR #${run.pullRequestNumber}`
									: run.status
											.toLowerCase()
											.replaceAll("_", " ")}
							</span>
							<time
								className={
									runs.length === 1
										? "sr-only"
										: "text-xs text-muted-foreground"
								}
								dateTime={time.toISOString()}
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

// Only show transitions recorded by the workflow. Attempts do not carry
// timestamps, so their durations stay separate from this event timeline.
function Timeline({ run }: { run: Run }) {
	const history: Array<{ label: string; detail: string; at: number }> = [];
	function record(
		label: string,
		detail: string,
		date: Date | string | null | undefined,
	) {
		if (!date) {
			return;
		}
		const at = new Date(date).getTime();
		if (Number.isFinite(at)) {
			history.push({ label, detail, at });
		}
	}
	const original = asProviderMetadata(
		asProviderMetadata(run.providerMetadata)?.revisionOf,
	);
	if (
		typeof original?.number === "number" &&
		typeof original.head === "string"
	) {
		record(
			"Revision requested",
			`New proposal for PR #${original.number} · ${original.head.slice(0, 8)}`,
			run.createdAt,
		);
	}
	const accepted = run.events?.find((e) => e.eventType === "loop_submitted");
	if (accepted) {
		record(
			"Machine accepted work",
			machine(run) || "Fabric Loop",
			accepted.createdAt,
		);
	} else {
		record(
			"Request saved",
			run.storyTask?.title || "Implementation requested",
			run.createdAt,
		);
	}
	for (const event of run.events ?? []) {
		if (event.eventType !== "loop_decision") {
			continue;
		}
		const answer = asProviderMetadata(event.payloadJson);
		if (answer?.state !== "sent") {
			continue;
		}
		if (answer.decision === "approve") {
			record(
				"Plan approved",
				"Approval sent to the machine.",
				event.createdAt,
			);
		}
		if (answer.decision === "revise") {
			record(
				"Changes requested",
				typeof answer.note === "string" && answer.note.trim()
					? answer.note
					: "The agent received feedback on the plan.",
				event.createdAt,
			);
		}
		if (answer.decision === "reject") {
			record(
				"Plan rejected",
				"The agent received the decision.",
				event.createdAt,
			);
		}
	}
	if (run.mergedAt) {
		record(
			"Merged on GitHub",
			run.targetBranch || "Pull request merged.",
			run.mergedAt,
		);
	} else if (run.status === "COMPLETED") {
		record(
			"Change delivered",
			loopPullRequestUrl(run)
				? `PR #${run.pullRequestNumber} is available for review.`
				: "Review the completed work in the session.",
			run.updatedAt,
		);
	} else if (
		run.status === "FAILED" ||
		run.status === "CANCELLED" ||
		run.status === "TERMINATED_STALE"
	) {
		record(
			"Run stopped",
			run.status === "CANCELLED"
				? "Cancelled"
				: "Open the session for details.",
			run.updatedAt,
		);
	}
	if (!history.length) {
		return null;
	}
	const sameDay = history.every(
		(item) =>
			new Date(item.at).toDateString() ===
			new Date(history[0].at).toDateString(),
	);
	return (
		<ol aria-label="Recorded activity">
			{history
				.sort((a, b) => a.at - b.at)
				.map(({ label, detail, at }, index) => {
					const stopped = label === "Run stopped";
					return (
						<li
							key={label + at + index}
							className="relative flex items-start gap-2 pb-6 last:pb-0"
						>
							{index < history.length - 1 && (
								<span
									aria-hidden
									className="absolute left-2.5 top-5 bottom-0 border-l"
								/>
							)}
							<span
								aria-hidden
								className={cn(
									"mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full",
									stopped
										? "bg-muted"
										: "bg-emerald-600/10 text-emerald-800 dark:text-emerald-300",
								)}
							>
								{stopped ? (
									<span className="size-2 bg-muted-foreground" />
								) : (
									<CheckIcon
										className="size-3.5"
										strokeWidth={2.5}
									/>
								)}
							</span>
							<div className="min-w-0 flex-1 space-y-1">
								<div className="flex flex-wrap items-baseline justify-between gap-x-2">
									<strong className="font-semibold">
										{label}
									</strong>
									<time
										className="text-xs text-muted-foreground tabular-nums"
										title={new Date(at).toLocaleString()}
										dateTime={new Date(at).toISOString()}
									>
										{new Date(at).toLocaleString(
											undefined,
											{
												...(!sameDay
													? ({
															month: "short",
															day: "numeric",
														} as const)
													: {}),
												hour: "numeric",
												minute: "2-digit",
											},
										)}
									</time>
								</div>
								<p className="whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
									{detail}
								</p>
							</div>
						</li>
					);
				})}
		</ol>
	);
}

function runMessage(
	run: Run,
	snapshot: ReturnType<typeof loopSnapshotOf>,
	hasPullRequest: boolean,
) {
	if (run.mergedAt) {
		return "This pull request has been merged.";
	}
	if (run.status === "FAILED" || run.status === "TERMINATED_STALE") {
		return "The run stopped before delivery. Open the session to investigate.";
	}
	if (run.status === "CANCELLED") {
		return "This run was cancelled.";
	}
	if (needsLoopRecovery(run)) {
		return "Open the session to recover this run before continuing.";
	}
	if (snapshot?.unreachable) {
		return "Reconnect the machine to confirm progress.";
	}
	if (snapshot?.state === "needs_human") {
		return "Your input is needed to continue.";
	}
	if (run.status === "AWAITING_REVIEW") {
		return hasPullRequest
			? "Review the pull request before continuing."
			: "Open the session to review this run.";
	}
	if (run.status === "AWAITING_APPROVAL") {
		return "The plan is unavailable. Open the session to check the pending approval.";
	}
	if (run.status === "COMPLETED") {
		return hasPullRequest
			? "Review the proposed change and its checks before merging."
			: "The run finished. Open the session to inspect the result.";
	}
	return hasPullRequest
		? "A pull request is open. Work is still in progress."
		: "Follow the run in Activity.";
}

function Overview({
	run,
	closed,
	superseded,
	change,
}: {
	run: Run;
	closed: boolean;
	superseded: boolean;
	change: (value: string) => void;
}) {
	const snapshot = loopSnapshotOf(run.providerMetadata);
	const head = asProviderMetadata(
		asProviderMetadata(run.providerMetadata)?.loop,
	)?.head;
	const view =
		!superseded &&
		typeof head === "string" &&
		/^[a-f0-9]{40}$/i.test(head) &&
		head === asProviderMetadata(run.loopEvidence)?.head
			? loopEvidenceOf(run.loopEvidence, run.providerMetadata)
			: null;
	const completed = run.status === "COMPLETED";
	const sample = completed && view ? outcomeExample(view) : null;
	const pr = loopPullRequestUrl(run);
	const total = view?.summary.total ?? 0;
	const met = view ? view.summary.verified + view.judged : 0;
	const ci = view?.checks.find((check) => check.name.toLowerCase() === "ci");
	const openFindings =
		view?.findings.filter((f) => f.state === "open").length ?? 0;

	const approval =
		run.status === "AWAITING_APPROVAL" && !!snapshot?.checkpoint;
	const scope = snapshot?.fileScope ?? [];
	const row =
		"flex w-full min-w-0 items-center gap-2.5 py-3 text-left text-[0.8125rem] hover:text-primary focus-visible:ring-2 focus-visible:ring-ring";
	return (
		<>
			<LoopUnreachableNotice run={run} />
			<LoopNeedsHumanNotice run={run} />
			{approval && (
				<LoopPlanApprovalCard
					key={snapshot?.checkpoint?.id}
					run={run}
				/>
			)}
			{superseded ? (
				<p
					role="alert"
					className="rounded-lg border border-destructive/40 px-4 py-3"
				>
					The pull request has changed. Review the latest diff before
					proceeding.
				</p>
			) : (
				!approval && (
					<div className="rounded-xl border border-border/70 px-4 py-4 @min-[30rem]:px-5">
						<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.8125rem]">
							<BotIcon
								aria-hidden
								className="size-4 text-muted-foreground"
							/>
							<h3 className="font-semibold">Fabric Agents</h3>
							<span className="text-muted-foreground">
								{machine(run)}
							</span>
						</div>
						<div className="mt-2 leading-relaxed @min-[30rem]:ml-6">
							{sample ? (
								<>
									<p className="text-xs text-muted-foreground">
										Example · {sample.caption}
									</p>
									<p className="mt-1 text-base font-semibold tabular-nums">
										{sample.first} {sample.firstLabel} ·{" "}
										{sample.second} {sample.secondLabel}
									</p>
									<p>{sample.description}</p>
								</>
							) : (
								<p>
									{closed
										? "This is a saved record of the completed run."
										: runMessage(run, snapshot, !!pr)}
								</p>
							)}
							{openFindings > 0 && (
								<button
									type="button"
									className="mt-2 font-medium underline underline-offset-4"
									onClick={() => change("checks")}
								>
									{openFindings} open review{" "}
									{openFindings === 1
										? "finding"
										: "findings"}
								</button>
							)}
						</div>
					</div>
				)
			)}
			<div className="divide-y border-y border-border/70">
				{pr && (
					<button
						type="button"
						className={row}
						onClick={() => change("diff")}
					>
						<GitPullRequestIcon
							aria-hidden
							className="size-4 shrink-0 text-muted-foreground"
						/>{" "}
						<span className="font-medium">
							PR #{run.pullRequestNumber}
						</span>
						<span className="ml-auto text-muted-foreground">
							View diff
						</span>
						<ChevronRightIcon aria-hidden className="size-3.5" />
					</button>
				)}
				{!superseded && (
					<button
						type="button"
						className={row}
						onClick={() => change("checks")}
					>
						<ListChecksIcon
							aria-hidden
							className="size-4 shrink-0 text-muted-foreground"
						/>
						<span className="font-medium">
							{total
								? `${met} of ${total} ${total === 1 ? "criterion" : "criteria"} met`
								: "Acceptance checks"}
						</span>
						<span className="ml-auto text-muted-foreground">
							{ci
								? ci.state === "none" && !ci.noTests
									? "No CI"
									: `CI · ${checkOutcome(ci).label}`
								: "View checks"}
						</span>
						<ChevronRightIcon aria-hidden className="size-3.5" />
					</button>
				)}
				{scope.length > 0 && (
					<button
						type="button"
						className={row}
						onClick={() => change("guide")}
					>
						<FileTextIcon
							aria-hidden
							className="size-4 text-muted-foreground"
						/>
						Planned scope
						<span className="ml-auto text-muted-foreground">
							{scope.length}{" "}
							{scope.length === 1 ? "file" : "files"}
						</span>
						<ChevronRightIcon aria-hidden className="size-3.5" />
					</button>
				)}
			</div>
			{!completed && !approval && <LoopRunHistory run={run} compact />}
		</>
	);
}

function Activity({ run }: { run: Run }) {
	const elapsed = Math.round(
		(new Date(run.updatedAt).getTime() -
			new Date(run.createdAt).getTime()) /
			60000,
	);
	return (
		<>
			{run.storyTask?.title && (
				<p className="font-medium">{run.storyTask.title}</p>
			)}
			<Timeline run={run} />
			{run.status === "COMPLETED" ? (
				<details className="border-y py-4">
					<summary className="cursor-pointer font-medium marker:text-muted-foreground">
						Timing and agent attempts
					</summary>
					{Number.isFinite(elapsed) && elapsed >= 0 && (
						<p className="my-3 text-xs text-muted-foreground">
							{elapsed === 0
								? "Less than a minute"
								: `${elapsed} min`}{" "}
							from submission to last update, including waiting
						</p>
					)}
					<LoopRunHistory run={run} compact />
				</details>
			) : (
				<LoopRunHistory run={run} compact />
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
	// Use the same temporary rail as the workflow editor. The user's
	// saved navigation preference resumes on return to the roadmap.
	const { setTransientCollapsed } = useSidebarCollapse();
	useEffect(() => {
		setTransientCollapsed(true);
		return () => setTransientCollapsed(null);
	}, [setTransientCollapsed]);
	const story = stories.find((s) => s.id === loopStory);
	const selection = JSON.stringify([
		organizationId,
		projectId,
		loopStory,
		loopRun,
	]);
	const [navigation, navigate] = useState<{
		selection: string;
		pane: string;
		listOpen: boolean;
	} | null>(null);
	const activeNavigation =
		navigation?.selection === selection ? navigation : null;
	const pane = activeNavigation?.pane ?? "overview";
	function setPane(next: string) {
		navigate({
			selection,
			pane: next === "runs" ? pane : next,
			listOpen: next === "runs",
		});
	}
	const runsPane = useRef<HTMLElement>(null);

	const online = useSyncExternalStore(subscribeOnline, isOnline, () => true);
	const client = useQueryClient();
	const scope = [organizationId ?? null, projectId, story?.id];
	const listKey = ["loopStoryRuns", ...scope];
	const currentSelection = useRef(selection);
	useEffect(() => {
		currentSelection.current = selection;
		return () => {
			currentSelection.current = "";
		};
	}, [selection]);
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
	const target =
		run?.status === "COMPLETED" && !run.mergedAt ? reviewTarget(run) : null;
	const revision = useQuery({
		queryKey: ["loop-workbench-head", target],
		enabled: !!target,
		retry: false,
		gcTime: 0,
		refetchOnWindowFocus: "always",
		refetchInterval: 60000,
		queryFn: async () => {
			if (!target) {
				return "unknown";
			}
			const { runId, organizationId, projectId, storyId, build } = target;
			const response = await orpcClient.codingRuns.get({
				id: runId,
				organizationId,
				comparison: { projectId, storyId, build, headOnly: true },
			});
			if (
				response.id !== runId ||
				response.organizationId !== organizationId ||
				response.projectId !== projectId ||
				response.storyId !== storyId
			) {
				return "unknown";
			}
			const result = response.loopComparison;
			if (result?.state === "closed") {
				return "closed";
			}
			if (result?.state === "connect") {
				return "connect";
			}
			if (result?.state === "changed") {
				return "changed";
			}
			return result?.state === "current" && result.head === build.head
				? "current"
				: "unknown";
		},
	});
	const closed = !!target && revision.data === "closed";
	const superseded = !!target && revision.data === "changed";
	const loading =
		!offline &&
		!!story &&
		(list.isPending ||
			(!selected && list.isFetching) ||
			(!!selected && detail.isPending));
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
	const pr = run && loopPullRequestUrl(run);
	const root = useRef<HTMLElement>(null);
	const listVisible = activeNavigation?.listOpen || !run;
	const canReview =
		run?.status === "COMPLETED" && !run.mergedAt && !superseded && !closed;
	const back = () => onSelect({ loopStory: null, loopRun: null });
	useEffect(() => {
		root.current?.focus();
	}, [selection]);
	function show(next: string) {
		setPane(next);
		requestAnimationFrame(() => {
			const current = root.current;
			if (!current) {
				return;
			}
			if (next === "runs") {
				(
					runsPane.current?.querySelector<HTMLElement>(
						'[aria-current="true"]',
					) ?? runsPane.current
				)?.focus();
			} else {
				const active = current.querySelector<HTMLElement>(
					'[role="tab"][aria-selected="true"]',
				);
				active?.focus({ preventScroll: true });
			}
			if (current.getBoundingClientRect().top < 0) {
				current.scrollIntoView({ block: "start" });
			}
		});
	}
	function openRevision() {
		show("overview");
		requestAnimationFrame(() => {
			const composer =
				root.current?.querySelector<HTMLDetailsElement>(
					"[data-revision]",
				);
			if (composer) {
				composer.open = true;
				composer.querySelector<HTMLElement>("textarea,button")?.focus();
			}
		});
	}
	function choose(id: string) {
		if (id !== loopRun) {
			onSelect({ loopStory, loopRun: id });
			return;
		}
		show(pane);
	}
	return (
		<article
			aria-label="Implementation workbench"
			ref={root}
			tabIndex={-1}
			className="@container min-w-0 bg-background text-sm focus:outline-hidden"
		>
			<header className="flex min-h-12 flex-wrap items-center justify-between gap-1 border-b pb-2 text-[0.8125rem]">
				<div className="flex items-center gap-1 @min-[26rem]:gap-2 text-muted-foreground">
					<button
						type="button"
						title="Back to roadmap"
						className="flex min-h-8 min-w-7 items-center gap-1 rounded hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
						aria-label="Back to roadmap"
						onClick={back}
					>
						<ArrowLeftIcon className="size-3.5" aria-hidden />
						<span className="hidden @min-[26rem]:inline">
							Roadmap
						</span>
					</button>
					<ChevronRightIcon aria-hidden className="size-3" />
					<button
						type="button"
						className="min-h-8 rounded hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
						aria-pressed={listVisible}
						disabled={!run}
						onClick={() => show(listVisible ? pane : "runs")}
					>
						Runs
					</button>
					{story?.identifier && (
						<span className="hidden max-w-32 truncate font-mono text-xs @min-[34rem]:inline">
							· Story {story.identifier}
						</span>
					)}
				</div>
				{story && run && !listVisible && (
					<div className="flex items-center gap-1">
						<LoopRunCommands
							scope={root}
							key={selection}
							actions={[
								...(target && !closed && !superseded
									? [
											{
												label: "Request revision",
												select: openRevision,
											},
										]
									: []),
								{
									label: "Show overview",
									select: () => show("overview"),
								},
								{
									label: "Inspect acceptance checks",
									select: () => show("checks"),
								},
								{
									label: "Read the implementation guide",
									select: () => show("guide"),
								},
								{
									label: "View diff",
									select: () => show("diff"),
								},
								{
									label: "Show activity",
									select: () => show("activity"),
								},
								{
									label: "Switch run",
									select: () => show("runs"),
								},
								{
									label: "Copy run link",
									restoreFocus: true,
									select: () =>
										void copyLink(story.id, run.id),
								},
								{
									label: "Open session",
									select: () => onSession(run.id),
								},
								{ label: "Return to roadmap", select: back },
							]}
						/>
						<Button
							type="button"
							size="icon"
							variant="ghost"
							aria-label="Copy run link"
							title="Copy run link"
							className="hidden size-8 text-muted-foreground @min-[19rem]:inline-flex"
							onClick={() => copyLink(story.id, run.id)}
						>
							<LinkIcon aria-hidden className="size-4" />
						</Button>
						{pr && (
							<a
								href={pr}
								target="_blank"
								rel="noopener noreferrer"
								className="ml-1 inline-flex min-h-8 items-center gap-1.5 rounded-md bg-foreground px-2 @min-[26rem]:px-3 font-medium text-background hover:opacity-85 focus-visible:ring-2 focus-visible:ring-ring"
							>
								{canReview ? "Review" : "View"} PR #
								{run.pullRequestNumber}
								<ExternalLinkIcon
									aria-hidden
									className="size-3.5"
								/>
							</a>
						)}
					</div>
				)}
			</header>
			<div className="mx-auto w-full max-w-[49rem] py-5 @min-[40rem]:px-4 @min-[40rem]:py-7 [overflow-wrap:anywhere]">
				<h2 className="text-lg font-semibold leading-snug tracking-tight @min-[36rem]:text-xl">
					{story?.title ?? "Story workbench"}
				</h2>
				{!run && (
					<div className="mt-3 flex flex-wrap items-center gap-2 text-muted-foreground">
						<span aria-live="polite">{message}</span>
						{unavailable && story && (
							<Button
								variant="outline"
								size="sm"
								onClick={() => void list.refetch()}
							>
								Retry
							</Button>
						)}
					</div>
				)}
				<nav
					ref={runsPane}
					tabIndex={-1}
					aria-label="Story runs"
					hidden={!listVisible}
					className="mt-5 min-w-0 space-y-4"
				>
					{run && (
						<Button
							variant="outline"
							size="sm"
							onClick={() => show(pane)}
						>
							<ArrowLeftIcon aria-hidden />
							Return to run
						</Button>
					)}
					<h3 className="px-2 font-semibold">Runs</h3>
					{stories.length > 1 && (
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
					)}
					<RunList
						story={story}
						runs={offline ? [] : runs}
						selected={loopRun}
						onChoose={choose}
					/>
					{!offline && runs.length > 0 && (
						<p className="px-2 text-xs text-muted-foreground">
							{runs.length} {runs.length === 1 ? "run" : "runs"}{" "}
							for this story
						</p>
					)}
				</nav>{" "}
				{run && (
					<div
						hidden={listVisible}
						key={selection}
						className="min-w-0"
					>
						<div className="mt-2 mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
							<span className="inline-flex items-center gap-1.5 font-medium text-foreground">
								<span
									aria-hidden
									className={cn(
										"size-1.5 rounded-full",
										superseded
											? "bg-destructive"
											: run.mergedAt ||
													run.status === "COMPLETED"
												? "bg-emerald-600"
												: "bg-muted-foreground",
									)}
								/>
								{superseded
									? "Review outdated"
									: run.mergedAt
										? "Merged"
										: run.status === "COMPLETED"
											? "Delivered"
											: run.status
													.toLowerCase()
													.replaceAll("_", " ")}
							</span>
							{run.providerSessionId?.match(/^FL-[0-9]+$/) && (
								<span>Run {run.providerSessionId}</span>
							)}
							{run.repositoryOwner && run.repositoryName && (
								<span>
									{run.repositoryOwner}/{run.repositoryName}
									{run.targetBranch
										? ` → ${run.targetBranch}`
										: ""}
								</span>
							)}
							<button
								type="button"
								className="inline-flex min-h-6 items-center gap-1 rounded hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
								onClick={() => onSession(run.id)}
							>
								Open session{" "}
								<ArrowRightIcon
									className="size-3"
									aria-hidden
								/>
							</button>
						</div>
						{target && (
							<output
								className={cn(
									"mb-2 block text-xs",
									superseded
										? "font-medium text-destructive"
										: "text-muted-foreground",
								)}
							>
								{superseded
									? "New commits since review"
									: closed
										? "Pull request closed on GitHub"
										: revision.isFetching
											? "Checking the GitHub revision…"
											: !revision.isError &&
													revision.data === "current"
												? "Reviewed revision matches GitHub"
												: "Saved snapshot · Check the latest revision on GitHub"}
							</output>
						)}
						{run.status === "AWAITING_APPROVAL" &&
							pane !== "overview" &&
							!listVisible && (
								<button
									type="button"
									className="mb-2 text-sm font-medium text-primary hover:underline"
									onClick={() => show("overview")}
								>
									Review the pending plan
								</button>
							)}
						<LoopReviewWorkbench
							run={run}
							expanded
							inWorkbench
							superseded={superseded}
							workspace={{
								view: pane,
								change: show,
								// Finding links focus a specific row or button.
								onFindingNavigate: setPane,
								overview: (
									<>
										<Overview
											closed={closed}
											run={run}
											superseded={superseded}
											change={show}
										/>
										{target && !closed && !superseded && (
											<LoopRevision
												evidence={run.loopEvidence}
												metadata={run.providerMetadata}
												checking={revision.isFetching}
												connect={
													revision.data === "connect"
												}
												onRetry={() =>
													void revision.refetch()
												}
												key={JSON.stringify(target)}
												target={target}
												taskId={run.storyTaskId ?? null}
												machine={
													machine(run) ??
													"Fabric Loop"
												}
												current={
													!revision.isError &&
													!revision.isFetching &&
													revision.data === "current"
												}
												onStarted={async (id) => {
													await client.invalidateQueries(
														{ queryKey: listKey },
													);
													if (
														currentSelection.current ===
														selection
													) {
														choose(id);
													}
												}}
											/>
										)}
									</>
								),
								activity: <Activity run={run} />,
							}}
						/>
					</div>
				)}
			</div>
		</article>
	);
}
