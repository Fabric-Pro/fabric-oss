"use client";

import { orpcClient } from "@shared/lib/orpc-client";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { MessageSquarePlusIcon } from "lucide-react";
import { useState } from "react";
import { loopEvidenceOf } from "../../lib/loop-runs";
import type { ReviewTarget } from "./LoopInlineReview";

export function LoopRevision({
	target,
	evidence,
	metadata,
	machine,
	taskId,
	current,
	onStarted,
	checking,
	connect,
	onRetry,
}: {
	target: ReviewTarget;
	evidence: unknown;
	metadata: unknown;
	machine: string;
	taskId: string | null;
	current: boolean;
	checking: boolean;
	connect: boolean;
	onRetry: () => void;
	onStarted: (id: string) => void;
}) {
	const [text, setText] = useState("");
	const [draft, setDraft] = useState<{
		feedback: string;
		submissionId: string;
	} | null>(null);
	const { runId, projectId, storyId, organizationId, build } = target;
	const view = loopEvidenceOf(evidence, metadata);
	const references = Array.from(
		new Set(
			[
				...(view?.criteria ?? [])
					.filter(
						(c) =>
							c.status === "unmet" ||
							c.checks.some((check) => check.ok === false),
					)
					.map(
						(c) =>
							`Criterion ${c.id} · ${c.text ?? "Check failed"}`,
					),
				...(view?.findings ?? [])
					.filter(
						(f) =>
							f.state !== "fixed" &&
							(!f.head || f.head === build.head),
					)
					.map((f) => `Finding · ${f.where} ${f.evidence}`),
				...(view?.checks ?? [])
					.filter((check) => !check.ok && !check.noTests)
					.map((check) => `Check · ${check.name}`),
			].map((value) => value.slice(0, 400)),
		),
	);
	const start = useMutation({
		retry: false,
		mutationFn: async () => {
			if (!draft || !current) {
				throw new Error("Review the latest revision");
			}
			return orpcClient.codingRuns.start({
				organizationId,
				projectId,
				storyId,
				taskId,
				kind: "IMPLEMENT",
				serverId: build.connectionId,
				submissionId: draft.submissionId,
				approvePlan: true,
				revisionOf: { runId, build, feedback: draft.feedback },
			});
		},
	});
	const busy = start.isPending || start.isSuccess;
	return (
		<details
			data-revision=""
			className="group rounded-xl border border-border/70 text-sm"
		>
			<summary className="flex cursor-pointer items-center gap-2 px-4 py-3 font-medium hover:text-primary">
				<MessageSquarePlusIcon className="size-4 text-muted-foreground" />
				Request revision
			</summary>
			<div className="space-y-3 px-4 pb-4">
				<p className="text-xs leading-relaxed text-muted-foreground">
					{machine} will propose a new plan using the current
					requirements and your feedback. You’ll review it before any
					code is written. PR #{build.number} stays unchanged.
				</p>
				{!draft && references.length > 0 && (
					<select
						aria-label="Cite review evidence"
						value=""
						className="h-8 w-full truncate rounded-md border bg-background px-2 text-xs"
						onChange={(event) => {
							const reference = event.target.value;
							if (reference) {
								setText((previous) =>
									[previous, reference]
										.filter(Boolean)
										.join("\n"),
								);
							}
						}}
					>
						<option value="">
							Cite a finding or failed check…
						</option>
						{references.map((value) => (
							<option
								key={value}
								value={value}
								disabled={value.length + text.length + 1 > 2000}
							>
								{value}
							</option>
						))}
					</select>
				)}
				{draft ? (
					<p className="whitespace-pre-wrap rounded-md bg-muted/60 p-3 [overflow-wrap:anywhere]">
						{draft.feedback}
					</p>
				) : (
					<textarea
						aria-label="Revision feedback"
						rows={3}
						className="w-full resize-y rounded-md border bg-background p-3 focus-visible:ring-2 focus-visible:ring-ring"
						placeholder="What should the agent change?"
						value={text}
						maxLength={2000}
						onChange={(e) => setText(e.target.value)}
					/>
				)}
				{!current ? (
					<div className="text-xs text-muted-foreground">
						<output>
							{checking
								? "Checking the reviewed revision…"
								: connect
									? "Connect GitHub in your account settings to verify this PR."
									: "Couldn’t verify this PR. Check the open pull request on GitHub."}
						</output>
						{!checking && (
							<button
								type="button"
								className="ml-2 text-primary-active hover:underline"
								onClick={onRetry}
							>
								Check again
							</button>
						)}
					</div>
				) : (
					start.isError && (
						<p role="alert">
							Couldn’t confirm the request. Check Runs, the pull
							request and machine access before retrying.
						</p>
					)
				)}
				<div className="flex flex-wrap items-center justify-end gap-2">
					<span className="mr-auto text-xs text-muted-foreground">
						PR #{build.number} · {build.head.slice(0, 8)}
					</span>
					{draft ? (
						<>
							<Button
								type="button"
								size="sm"
								variant="ghost"
								disabled={busy}
								onClick={() => {
									start.reset();
									setDraft(null);
								}}
							>
								Edit feedback
							</Button>
							<Button
								type="button"
								size="sm"
								disabled={busy || !current}
								onClick={() =>
									start.mutate(undefined, {
										onSuccess: (result) =>
											onStarted(result.codingRunId),
									})
								}
							>
								{busy
									? "Requesting plan…"
									: start.isError
										? "Retry request"
										: "Request new plan"}
							</Button>
						</>
					) : (
						<Button
							type="button"
							size="sm"
							variant="outline"
							disabled={!text.trim()}
							onClick={() =>
								setDraft({
									feedback: text.trim(),
									submissionId: crypto.randomUUID(),
								})
							}
						>
							Review request
						</Button>
					)}
				</div>
			</div>
		</details>
	);
}
