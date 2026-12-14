"use client";

import { orpcClient } from "@shared/lib/orpc-client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@ui/components/badge";
import { Button } from "@ui/components/button";
import { Textarea } from "@ui/components/textarea";
import {
	AlertTriangleIcon,
	CheckIcon,
	ClipboardListIcon,
	Loader2Icon,
	PencilIcon,
	XIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import {
	answerIdFor,
	type LoopRunView,
	latestLoopDecision,
	loopCriteriaOf,
	loopSnapshotOf,
} from "../../lib/loop-runs";

import { LoopRequirementStatus } from "./LoopRequirementStatus";

const NOTE_MAX = 10_000;

const DECISION_LABEL = {
	approve: "approved",
	revise: "asked for changes",
	reject: "rejected",
} as const;

/**
 * A Fabric Loop run's plan, waiting for a person: what the Loop means to
 * build, and approve / ask for changes / reject. The answer is sent by the
 * run's workflow; the card shows it as sent, or why it wasn't.
 */
export function LoopPlanApprovalCard({ run }: { run: LoopRunView }) {
	const queryClient = useQueryClient();
	const snapshot = loopSnapshotOf(run.providerMetadata);
	const [note, setNote] = useState("");
	const [revising, setRevising] = useState(false);
	const [confirmingReject, setConfirmingReject] = useState(false);
	// One id per answer: a retry of the same answer replays it.
	const answer = useRef<{ id: string; key: string } | null>(null);

	function refreshPlan() {
		void queryClient.invalidateQueries({ queryKey: ["codingRun", run.id] });
		void queryClient.invalidateQueries({ queryKey: ["loopStoryRuns"] });
	}
	const decide = useMutation({
		mutationFn: async (decision: "approve" | "revise" | "reject") => {
			if (!snapshot?.checkpoint) {
				throw new Error("The plan isn't waiting for an answer.");
			}
			const trimmed = decision === "revise" ? note.trim() : "";
			answer.current = answerIdFor(
				answer.current,
				`${snapshot.checkpoint.id}\n${decision}\n${trimmed}`,
				() => crypto.randomUUID(),
			);
			return orpcClient.codingRuns.decideLoopCheckpoint({
				id: run.id,
				checkpointId: snapshot.checkpoint.id,
				decision,
				note: trimmed || undefined,
				decisionId: answer.current.id,
			});
		},
		onSuccess: () => {
			answer.current = null;
			setNote("");
			setRevising(false);
			setConfirmingReject(false);
			refreshPlan();
		},
		onError: (error) => {
			const stale =
				(error as { data?: { code?: string } }).data?.code ===
				"CHECKPOINT_STALE";
			if (stale) {
				answer.current = null;
				refreshPlan();
			}
			toast.error(
				error instanceof Error
					? error.message
					: "The answer couldn't be sent.",
			);
		},
	});

	if (!snapshot) {
		return null;
	}
	const planned = loopCriteriaOf(run.providerMetadata);
	const checkpoint = snapshot.checkpoint;
	const latest = checkpoint
		? latestLoopDecision(run.events, checkpoint.id)
		: null;
	const answered =
		latest && (latest.state === "queued" || latest.state === "sent");
	const waiting = run.status === "AWAITING_APPROVAL" && checkpoint;
	const finished = ["COMPLETED", "FAILED", "CANCELLED"].includes(run.status);

	return (
		<div className="space-y-3 rounded-lg border border-primary/25 bg-primary/[0.04] p-4">
			<div className="flex items-start gap-3">
				<div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary-active">
					<ClipboardListIcon className="size-4" />
				</div>
				<div className="min-w-0 flex-1 space-y-1">
					<p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
						{waiting ? "Plan to approve" : "The Loop's plan"}
					</p>
					<p className="text-sm text-foreground/80">
						{waiting
							? "The Fabric Loop planned this work and waits for your answer before it builds."
							: finished
								? "What the Fabric Loop planned."
								: "What the Fabric Loop is building."}
					</p>
				</div>
				{snapshot.risk && (
					<Badge
						variant="outline"
						className="rounded-full text-[11px]"
					>
						Risk: {snapshot.risk}
					</Badge>
				)}
			</div>

			{run.status === "AWAITING_APPROVAL" && (
				<LoopRequirementStatus key={checkpoint?.id} run={run} />
			)}
			{snapshot.usedFallback && (
				<p className="text-xs text-muted-foreground">
					Fabric switched to a fallback connection during this run.
				</p>
			)}
			{snapshot.parts.length > 0 && (
				<ol className="list-decimal space-y-2 pl-5 text-sm">
					{snapshot.parts.map((part, index) => (
						<li
							key={`${index}-${part.title}`}
							className={
								snapshot.part === index
									? "font-medium text-foreground"
									: "text-foreground/85"
							}
						>
							{part.title}
							{part.criteria.length > 0 && (
								<ul className="mt-1 list-disc pl-4 text-xs text-muted-foreground">
									{part.criteria.map((criterion) => (
										<li key={criterion}>
											{planned.find(
												(c) => c.id === criterion,
											)?.text ?? criterion}
										</li>
									))}
								</ul>
							)}
						</li>
					))}
				</ol>
			)}

			{planned.length === 0 &&
				snapshot.parts.length === 0 &&
				snapshot.criteria.length > 0 && (
					<div className="space-y-1">
						<p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
							What it will meet
						</p>
						<ul className="list-disc space-y-0.5 pl-5 text-sm text-foreground/85">
							{snapshot.criteria.map((criterion) => (
								<li key={criterion}>{criterion}</li>
							))}
						</ul>
					</div>
				)}

			{waiting && !run.legacyLoopPlan && planned.length === 0 && (
				<p>
					Fabric could not read the plan. Ask for a revision before
					approving.
				</p>
			)}
			{planned.length > 0 && (
				<section aria-label="Acceptance checks" className="space-y-2">
					<p className="font-medium">Acceptance checks</p>
					{planned.map((c) => (
						<div key={c.id} className="space-y-1 text-xs">
							<p>
								<span className="font-mono text-muted-foreground">
									{c.id}
								</span>{" "}
								<span>{c.text}</span>
							</p>
							{c.checks.length === 0 && (
								<p className="text-muted-foreground">
									Reviewer judgement only
								</p>
							)}
							{c.checks.map((check, index) => (
								<div
									key={`${c.id}-${index}`}
									className="rounded bg-muted p-2"
								>
									<code className="whitespace-pre-wrap break-all">
										{check.command}
									</code>
									<p className="text-muted-foreground">
										Directory <code>{check.cwd}</code> ·
										Timeout {check.timeoutSeconds}s
									</p>
								</div>
							))}
						</div>
					))}
				</section>
			)}

			{snapshot.fileScope.length > 0 && (
				<div className="space-y-1">
					<p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
						Files it expects to change
					</p>
					<ul className="flex flex-wrap gap-1.5">
						{snapshot.fileScope.map((path) => (
							<li
								key={path}
								className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]"
							>
								{path}
							</li>
						))}
					</ul>
				</div>
			)}

			{latest && (
				<p
					className={
						latest.state === "sent" || latest.state === "queued"
							? "text-xs text-muted-foreground"
							: "flex items-center gap-1.5 text-xs text-destructive"
					}
				>
					{latest.state !== "sent" && latest.state !== "queued" && (
						<AlertTriangleIcon className="size-3.5" />
					)}
					{describeDecision(latest)}
				</p>
			)}

			{waiting && !answered && (
				<div className="space-y-2">
					{revising && (
						<Textarea
							placeholder="What should change in the plan?"
							value={note}
							maxLength={NOTE_MAX}
							onChange={(event) => setNote(event.target.value)}
							rows={3}
							className="resize-none text-sm"
							aria-label="What should change in the plan"
						/>
					)}
					{confirmingReject && (
						<p className="text-sm">
							Reject the plan? The Loop stops this item and the
							run ends.
						</p>
					)}
					<div className="flex flex-wrap gap-2">
						{confirmingReject ? (
							<>
								<Button
									type="button"
									size="sm"
									variant="destructive"
									disabled={decide.isPending}
									onClick={() => decide.mutate("reject")}
								>
									{decide.isPending ? (
										<Loader2Icon className="mr-1.5 size-3.5 animate-spin" />
									) : (
										<XIcon className="mr-1.5 size-3.5" />
									)}
									Reject plan
								</Button>
								<Button
									type="button"
									size="sm"
									variant="ghost"
									disabled={decide.isPending}
									onClick={() => setConfirmingReject(false)}
								>
									Back
								</Button>
							</>
						) : revising ? (
							<>
								<Button
									type="button"
									size="sm"
									disabled={!note.trim() || decide.isPending}
									onClick={() => decide.mutate("revise")}
								>
									{decide.isPending ? (
										<Loader2Icon className="mr-1.5 size-3.5 animate-spin" />
									) : (
										<PencilIcon className="mr-1.5 size-3.5" />
									)}
									Send changes
								</Button>
								<Button
									type="button"
									size="sm"
									variant="ghost"
									disabled={decide.isPending}
									onClick={() => setRevising(false)}
								>
									Back
								</Button>
							</>
						) : (
							<>
								<Button
									type="button"
									size="sm"
									disabled={
										decide.isPending ||
										(!run.legacyLoopPlan &&
											planned.length === 0)
									}
									onClick={() => decide.mutate("approve")}
								>
									{decide.isPending ? (
										<Loader2Icon className="mr-1.5 size-3.5 animate-spin" />
									) : (
										<CheckIcon className="mr-1.5 size-3.5" />
									)}
									Approve plan
								</Button>
								<Button
									type="button"
									size="sm"
									variant="outline"
									disabled={decide.isPending}
									onClick={() => setRevising(true)}
								>
									<PencilIcon className="mr-1.5 size-3.5" />
									Ask for changes
								</Button>
								<Button
									type="button"
									size="sm"
									variant="ghost"
									className="text-destructive"
									disabled={decide.isPending}
									onClick={() => setConfirmingReject(true)}
								>
									<XIcon className="mr-1.5 size-3.5" />
									Reject
								</Button>
							</>
						)}
					</div>
				</div>
			)}
		</div>
	);
}

function describeDecision(
	decision: NonNullable<ReturnType<typeof latestLoopDecision>>,
): string {
	const what = DECISION_LABEL[decision.decision];
	switch (decision.state) {
		case "queued":
			return `You ${what} the plan; sending it to the Loop…`;
		case "sent":
			return `The plan was ${what}.`;
		case "stale":
			return "The plan changed before the answer arrived. Read it again and answer.";
		case "expired":
			return "The answer wasn't sent in time. Answer again.";
		default:
			return decision.reason
				? `The answer wasn't sent: ${decision.reason}`
				: "The answer wasn't sent. Answer again.";
	}
}

/** Shown while the run can't reach its Loop server. */
export function LoopUnreachableNotice({ run }: { run: LoopRunView }) {
	if (!loopSnapshotOf(run.providerMetadata)?.unreachable) {
		return null;
	}
	return (
		<div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
			<AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
			<p>
				Fabric can't reach this run's Loop server right now. The run
				keeps trying; check the server is running and its token is still
				valid.
			</p>
		</div>
	);
}

/** Shown while the Loop needs a person, with what it couldn't meet. */
export function LoopNeedsHumanNotice({ run }: { run: LoopRunView }) {
	const snapshot = loopSnapshotOf(run.providerMetadata);
	if (snapshot?.state !== "needs_human" || snapshot.unreachable) {
		return null;
	}
	return (
		<div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
			<p className="flex items-start gap-2">
				<AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
				The Loop needs a person: resolve it in Fabric Agents, and the
				run carries on.
			</p>
			{snapshot.unmet.length > 0 && (
				<ul className="list-disc space-y-0.5 pl-9 text-xs text-muted-foreground">
					{snapshot.unmet.map((entry) => (
						<li key={entry}>{entry}</li>
					))}
				</ul>
			)}
		</div>
	);
}
