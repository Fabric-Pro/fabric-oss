"use client";

import { orpcClient } from "@shared/lib/orpc-client";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { Checkbox } from "@ui/components/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@ui/components/dialog";
import { Input } from "@ui/components/input";
import { Skeleton } from "@ui/components/skeleton";
import { cn } from "@ui/lib";
import { useTranslations } from "next-intl";
import {
	useEffect,
	useId,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import type { LoopEvidenceView } from "../../lib/loop-runs";
import { RunGitHubSettings } from "./RunGitHubSettings";

export type ReviewTarget = {
	runId: string;
	organizationId: string;
	projectId: string;
	storyId: string;
	build: {
		base: string;
		head: string;
		revision: number;
		owner: string;
		repo: string;
		number: number;
		connectionId: string;
	};
};
type Finding = LoopEvidenceView["findings"][number];

function listen(change: () => void) {
	window.addEventListener("online", change);
	window.addEventListener("offline", change);
	return () => {
		window.removeEventListener("online", change);
		window.removeEventListener("offline", change);
	};
}
function useOffline() {
	return useSyncExternalStore(
		listen,
		() => !navigator.onLine,
		() => false,
	);
}

export function FindingActions({
	target,
	finding,
	shared,
	showDiff,
}: {
	target: ReviewTarget;
	finding: Finding;
	shared: boolean;
	showDiff: (where: string, trigger: HTMLButtonElement) => void;
}) {
	const titleId = useId();
	const [open, setOpen] = useState(false);
	const [title, setTitle] = useState(
		`Review ${finding.where || finding.kind}`.slice(0, 500),
	);
	const client = useQueryClient();
	const offline = useOffline();
	const { runId, projectId, storyId, organizationId, build } = target;
	const create = useMutation({
		retry: false,
		networkMode: "always",
		mutationFn: async () => {
			if (
				!shared ||
				!navigator.onLine ||
				finding.state === "fixed" ||
				finding.head !== build.head
			) {
				throw new Error("Unavailable");
			}
			return orpcClient.projects.stories.tasks.create({
				projectId,
				storyId,
				organizationId,
				title: title.trim(),
				reviewFinding: {
					runId,
					build,
					where: finding.where,
					source: finding.source,
					state: finding.state,
					evidence: finding.evidence,
				},
			});
		},
		onSuccess: () => {
			setOpen(false);
			void client.invalidateQueries({
				queryKey: orpc.projects.stories.get.queryKey({
					input: { projectId, storyId, organizationId },
				}),
			});
			void client.invalidateQueries({
				queryKey: orpc.projects.stories.board.queryKey({
					input: { projectId, organizationId },
				}),
			});
		},
	});
	const failure =
		create.error && "code" in create.error ? create.error.code : null;
	if (
		finding.head !== build.head ||
		finding.state === "fixed" ||
		!finding.evidence
	) {
		return null;
	}
	return (
		<div className="mt-1 flex flex-wrap items-center gap-2">
			{finding.where && (
				<Button
					type="button"
					variant="outline"
					size="sm"
					onClick={(event) =>
						showDiff(finding.where, event.currentTarget)
					}
				>
					View in diff
				</Button>
			)}
			{!shared ? null : create.isSuccess ? (
				<output>Linked task {create.data.task.identifier}</output>
			) : (
				<Dialog open={open} onOpenChange={setOpen}>
					<DialogTrigger asChild>
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={offline || create.isPending}
						>
							Create follow-up
						</Button>
					</DialogTrigger>
					<DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
						<DialogHeader>
							<DialogTitle>Create a linked task</DialogTitle>
							<DialogDescription>
								This adds the finding to the story for everyone
								who can read it. Shared runs only. This does not
								start a run or post a review.
							</DialogDescription>
						</DialogHeader>
						<div className="space-y-1 rounded-md border bg-muted/30 p-3 text-sm [overflow-wrap:anywhere]">
							<p className="font-medium">
								{build.owner}/{build.repo} · PR #{build.number}
							</p>
							<p className="text-xs text-muted-foreground">
								Story {storyId} · Run {runId}
							</p>
							<code className="text-xs">{build.head}</code>
							<p className="font-mono text-xs">{finding.where}</p>
							<p className="whitespace-pre-wrap">
								{finding.evidence}
							</p>
						</div>
						<label htmlFor={titleId} className="space-y-2 text-sm">
							Task title
							<Input
								id={titleId}
								value={title}
								maxLength={500}
								onChange={(event) =>
									setTitle(event.currentTarget.value)
								}
							/>
						</label>
						{(offline || create.isError) && (
							<p
								role="alert"
								className="text-sm text-destructive"
							>
								{offline
									? "Reconnect to create a task."
									: failure === "CONFLICT"
										? "This finding changed. Refresh the run before creating a task."
										: failure === "FORBIDDEN"
											? "This requires a shared run and project edit access. Refresh the run to check visibility."
											: "Task creation could not be confirmed. Refresh the run and check your project access."}
							</p>
						)}
						<DialogFooter>
							<Button
								type="button"
								variant="outline"
								onClick={() => setOpen(false)}
							>
								Cancel
							</Button>
							<Button
								type="button"
								disabled={
									create.isPending || offline || !title.trim()
								}
								onClick={() => create.mutate()}
							>
								{create.isPending
									? "Creating…"
									: "Create linked task"}
							</Button>
						</DialogFooter>
					</DialogContent>
				</Dialog>
			)}
		</div>
	);
}

export function patchRows(patch: string) {
	let left = 0;
	let right = 0;
	return patch.split("\n").map((line, index) => {
		const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
		if (header) {
			left = Number(header[1]);
			right = Number(header[2]);
		}
		const meta = !!header || line.startsWith("\\");
		return {
			line,
			index,
			left: meta || line.startsWith("+") ? null : left++,
			right: meta || line.startsWith("-") ? null : right++,
		};
	});
}

export function InlineComparison({
	target,
	where,
}: {
	target: ReviewTarget;
	where: string;
}) {
	const { projectId, storyId, runId, organizationId, build } = target;
	const offline = useOffline();
	const t = useTranslations("workItemActions");
	const [selected, select] = useState<string | null>(null);
	const wrapId = useId();
	const [wrap, setWrap] = useState(true);
	const [line, setLine] = useState<string | null>(null);
	const selectedRow = useRef<HTMLButtonElement>(null);
	const focusRequested = useRef(!!where);
	const comparison = useQuery({
		queryKey: ["loop-inline-comparison", target],
		gcTime: 0,
		retry: false,
		enabled: !offline,
		refetchOnMount: "always",
		refetchOnWindowFocus: "always",
		queryFn: async () => {
			const run = await orpcClient.codingRuns.get({
				id: runId,
				organizationId,
				comparison: { projectId, storyId, build },
			});
			if (
				!run.loopComparison ||
				run.id !== runId ||
				run.storyId !== storyId ||
				run.projectId !== projectId ||
				run.organizationId !== organizationId
			) {
				throw new Error("Unavailable");
			}
			return run.loopComparison;
		},
	});
	const data = comparison.data;
	const files =
		data?.state === "ready" &&
		data.head === build.head &&
		data.base === build.base
			? data.files
			: null;
	const location = where.trim().replace(/^\.\//, "");
	const match = /^(.+?)(?::|#L)(\d+)(?:(?:-L?|:)\d+)?$/.exec(location);
	const path = selected ?? match?.[1] ?? location;
	const file = path ? files?.find((f) => f.path === path) : files?.[0];
	const rows = file?.patch ? patchRows(file.patch) : [];
	const active = line ?? (selected === null && match ? `R${match[2]}` : null);
	const first = rows.find((r) => r.right !== null || r.left !== null);
	function rowId(row: (typeof rows)[number]) {
		return row.right !== null
			? `R${row.right}`
			: row.left !== null
				? `L${row.left}`
				: null;
	}
	const currentIndex = active
		? rows.findIndex((row) => active === rowId(row))
		: -1;
	const hasAnchor = currentIndex >= 0;
	const changes = rows.filter(
		(row, i) =>
			/^[+-]/.test(row.line) && !/^[+-]/.test(rows[i - 1]?.line ?? ""),
	);
	const previous = changes.findLast((r) => r.index < currentIndex);
	const next = changes.find((r) => r.index > currentIndex);
	function jump(row: (typeof rows)[number] | undefined) {
		if (!row) {
			return;
		}
		focusRequested.current = true;
		setLine(rowId(row));
	}
	useEffect(() => {
		if (
			active &&
			focusRequested.current &&
			!comparison.isFetching &&
			!offline &&
			selectedRow.current
		) {
			focusRequested.current = false;
			selectedRow.current?.focus({ preventScroll: true });
			selectedRow.current?.scrollIntoView?.({
				block: "nearest",
				inline: "nearest",
			});
		}
	}, [active, comparison.isFetching, offline]);
	if (offline || comparison.isPaused) {
		return <p role="alert">Reconnect to check the diff.</p>;
	}
	if (comparison.isFetching) {
		return (
			<div className="space-y-3">
				<output className="text-sm text-muted-foreground">
					{t("checking")}
				</output>
				<div aria-hidden className="space-y-2 rounded-md border p-3">
					<Skeleton className="h-4 w-1/3" />
					<Skeleton className="h-3 w-3/4" />
					<Skeleton className="h-3 w-1/2" />
				</div>
			</div>
		);
	}
	if (comparison.isError || !files) {
		return (
			<div className="flex flex-wrap items-center gap-2 text-muted-foreground">
				<p role="alert">
					{comparison.isError
						? "Could not verify this revision or your access. Refresh the run."
						: data?.state === "changed"
							? "The PR head has changed. Refresh the run before reviewing."
							: data?.state === "connect"
								? "Connect your GitHub account to view the diff here."
								: "Inline comparison is unavailable for this change. Review the files on GitHub."}
				</p>
				{!comparison.isError && data?.state === "connect" && (
					<RunGitHubSettings organizationId={organizationId} />
				)}
				<Button
					type="button"
					size="sm"
					variant="outline"
					onClick={() => void comparison.refetch()}
				>
					Retry diff
				</Button>
			</div>
		);
	}
	return (
		<div className="min-w-0 space-y-2">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<strong>
					{files.length} changed{" "}
					{files.length === 1 ? "file" : "files"}
				</strong>
				<Button
					type="button"
					size="sm"
					variant="outline"
					onClick={() => void comparison.refetch()}
				>
					Recheck PR
				</Button>
			</div>
			<div className="@container">
				<div
					className={cn(
						"min-w-0",
						files.length > 1 && "@2xl:flex @2xl:gap-3",
					)}
				>
					{files.length > 1 && (
						<nav
							aria-label={t("changedFiles")}
							className="hidden w-56 shrink-0 space-y-1 @2xl:block"
						>
							{files.map((entry) => (
								<Button
									variant="ghost"
									size="sm"
									type="button"
									key={entry.path}
									aria-current={
										entry.path === file?.path
											? "true"
											: undefined
									}
									className="h-auto w-full items-baseline gap-2 whitespace-normal text-left text-xs aria-current:bg-muted"
									onClick={() => {
										select(entry.path);
										setLine(null);
									}}
								>
									<span className="min-w-0 flex-1 break-all font-mono">
										{entry.path}
									</span>
									<span className="shrink-0 tabular-nums">
										<span className="text-success">
											+{entry.additions}
										</span>{" "}
										<span className="text-destructive">
											−{entry.deletions}
										</span>
									</span>
								</Button>
							))}
						</nav>
					)}
					<div className="min-w-0 flex-1 space-y-2">
						{(files.length > 1 || (!file && files.length > 0)) && (
							<select
								aria-label="Changed file"
								value={file?.path ?? ""}
								onChange={(event) => {
									select(event.currentTarget.value);
									setLine(null);
								}}
								className={cn(
									"w-full min-w-0 rounded-lg border bg-background p-2 text-sm",
									files.length > 1 && "@2xl:hidden",
								)}
							>
								{!file && (
									<option value="" disabled>
										Choose a changed file
									</option>
								)}
								{files.map((f) => (
									<option key={f.path} value={f.path}>
										{f.path} (+{f.additions} −{f.deletions})
									</option>
								))}
							</select>
						)}
						{!!path && !file && (
							<output>
								This finding’s location is outside the displayed
								changes.
							</output>
						)}
						{file && (
							<div className="min-w-0 overflow-clip rounded-xl border">
								<div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-3 py-2 text-xs">
									<span className="min-w-0 flex-1 break-all font-mono">
										{file.previous &&
										file.previous !== file.path
											? `${file.previous} → `
											: ""}
										{file.path}
									</span>
									<span>{file.status}</span>
									<span className="text-success">
										+{file.additions}
									</span>
									<span className="text-destructive">
										−{file.deletions}
									</span>
								</div>
								{!file.patch ? (
									<p className="p-3 text-muted-foreground">
										No text patch available. Open this file
										on GitHub.
									</p>
								) : (
									<div className="min-w-0">
										<div className="sticky top-12 z-1 flex flex-wrap items-center gap-1 border-b bg-background px-2 py-1 text-xs">
											{changes.length > 0 && (
												<>
													<Button
														size="xs"
														variant="ghost"
														type="button"
														disabled={!previous}
														onClick={() =>
															jump(previous)
														}
													>
														↑ {t("diffPrevious")}
													</Button>
													<Button
														size="xs"
														variant="ghost"
														type="button"
														disabled={!next}
														onClick={() =>
															jump(next)
														}
													>
														↓ {t("diffNext")}
													</Button>
												</>
											)}
											<label
												htmlFor={wrapId}
												className="ml-auto flex items-center gap-1.5"
											>
												<Checkbox
													id={wrapId}
													checked={wrap}
													onCheckedChange={(
														checked,
													) =>
														setWrap(
															checked === true,
														)
													}
												/>
												{t("diffWrap")}
											</label>
										</div>
										<div
											className={cn(
												"overflow-x-auto font-mono text-xs leading-5",
												!wrap && "max-h-96",
											)}
										>
											<div
												className={
													wrap
														? "w-full"
														: "w-max min-w-full"
												}
											>
												{rows.map((row) => {
													const id = rowId(row);
													const highlighted =
														!!id && active === id;
													return (
														<div
															key={row.index}
															className={cn(
																"flex items-start",
																row.line.startsWith(
																	"+",
																)
																	? "bg-success/10"
																	: row.line.startsWith(
																				"-",
																			)
																		? "bg-destructive/10"
																		: !id
																			? "bg-muted text-muted-foreground"
																			: "",
																highlighted &&
																	"ring-1 ring-inset ring-primary bg-primary/15",
															)}
														>
															{id ? (
																<button
																	type="button"
																	aria-label={`Select ${row.right === null ? "old" : "new"} line ${row.right ?? row.left}`}
																	aria-pressed={
																		highlighted
																	}
																	tabIndex={
																		(
																			hasAnchor
																				? highlighted
																				: row ===
																					first
																		)
																			? 0
																			: -1
																	}
																	onKeyDown={(
																		event,
																	) => {
																		if (
																			event.key !==
																				"ArrowUp" &&
																			event.key !==
																				"ArrowDown"
																		) {
																			return;
																		}
																		event.preventDefault();
																		const step =
																			event.key ===
																			"ArrowUp"
																				? -1
																				: 1;
																		for (
																			let i =
																				row.index +
																				step;
																			rows[
																				i
																			];
																			i +=
																				step
																		) {
																			const next =
																				rows[
																					i
																				];
																			if (
																				rowId(
																					next,
																				)
																			) {
																				jump(
																					next,
																				);
																				break;
																			}
																		}
																	}}
																	ref={
																		highlighted
																			? selectedRow
																			: undefined
																	}
																	onClick={() =>
																		setLine(
																			id,
																		)
																	}
																	className="grid w-20 scroll-mt-32 scroll-mb-12 shrink-0 grid-cols-2 text-right text-muted-foreground hover:text-primary focus-visible:outline-primary"
																>
																	<span>
																		{
																			row.left
																		}
																	</span>
																	<span>
																		{
																			row.right
																		}
																	</span>
																</button>
															) : (
																<span className="w-20 shrink-0" />
															)}
															<span
																className={
																	wrap
																		? "min-w-0 whitespace-pre-wrap wrap-anywhere px-3"
																		: "whitespace-pre px-3"
																}
															>
																{row.line}
															</span>
														</div>
													);
												})}
											</div>
										</div>
									</div>
								)}
								{active && (
									<output className="block break-all border-t px-3 py-2 text-xs">
										{hasAnchor
											? `${file.path} · ${active.startsWith("L") ? "old" : "new"} line ${active.slice(1)}`
											: "The requested line is outside these hunks."}
									</output>
								)}
							</div>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}
