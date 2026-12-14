"use client";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@ui/components/tabs";
import { ExternalLinkIcon } from "lucide-react";
import { useRef, useState } from "react";
import {
	loopCriteriaOf,
	loopEvidenceOf,
	loopSnapshotOf,
} from "../../lib/loop-runs";
import { checkOutcome, LoopEvidenceCard } from "./LoopEvidenceCard";
import {
	FindingActions,
	InlineComparison,
	type ReviewTarget,
} from "./LoopInlineReview";

type Run = {
	id?: string;
	projectId?: string;
	storyId?: string;
	organizationId?: string | null;
	providerMetadata?: unknown;
	loopEvidence?: unknown;
	loopSharedRun?: boolean;
	pullRequestUrl?: string | null;
	pullRequestNumber?: number | null;
	repositoryName?: string | null;
	repositoryOwner?: string | null;
};

export function loopPullRequestUrl(run: Run) {
	const {
		repositoryOwner: owner,
		repositoryName: name,
		pullRequestNumber: number,
	} = run;
	if (
		!owner ||
		!name ||
		!number ||
		!Number.isSafeInteger(number) ||
		number < 1 ||
		![owner, name].every(
			(part) =>
				/^[a-z0-9_.-]+$/i.test(part) && part !== "." && part !== "..",
		)
	) {
		return null;
	}
	const url = `https://github.com/${owner}/${name}/pull/${number}`;
	return run.pullRequestUrl?.toLowerCase() === url.toLowerCase() ? url : null;
}

function record(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function commit(value: unknown) {
	return typeof value === "string" && /^[a-f0-9]{40}$/i.test(value)
		? value
		: null;
}

export function LoopReviewWorkbench({
	run,
	expanded = false,
}: {
	run: Run;
	expanded?: boolean;
}) {
	const metadata = record(run.providerMetadata);
	const origin = useRef<HTMLButtonElement | null>(null);
	const [tab, setTab] = useState("overview");
	const [location, setLocation] = useState<{
		target: string;
		where: string;
	} | null>(null);
	if (metadata.privateSession === true) {
		return null;
	}
	const snapshot = loopSnapshotOf(metadata);
	const view = loopEvidenceOf(run.loopEvidence, metadata);
	const pr = loopPullRequestUrl(run);
	const loop = record(metadata.loop);
	const base = commit(loop.base);
	const head = commit(loop.head);
	const proofHead = commit(record(run.loopEvidence).head);
	const aligned = head && head === proofHead && view;
	// Never join the prior head's findings or check commands to a different plan.
	const previous =
		head && proofHead && head !== proofHead
			? loopEvidenceOf(run.loopEvidence)
			: null;
	const comparison =
		pr && aligned && base
			? `${pr.split("/pull/")[0]}/compare/${base}...${head}`
			: null;
	const execution = record(metadata.executionTarget);
	const target: ReviewTarget | null =
		comparison &&
		head &&
		base &&
		run.id &&
		run.projectId &&
		run.storyId &&
		run.organizationId &&
		run.repositoryOwner &&
		run.repositoryName &&
		run.pullRequestNumber &&
		typeof loop.revision === "number" &&
		execution.kind === "FABRIC_LOOP" &&
		typeof execution.connectionId === "string"
			? {
					runId: run.id,
					projectId: run.projectId,
					storyId: run.storyId,
					organizationId: run.organizationId,
					build: {
						number: run.pullRequestNumber,
						owner: run.repositoryOwner,
						repo: run.repositoryName,
						head,
						base,
						revision: loop.revision,
						connectionId: execution.connectionId,
					},
				}
			: null;
	const key = JSON.stringify(target);
	const criteria = loopCriteriaOf(metadata);
	if (
		!expanded &&
		!view &&
		!previous &&
		!pr &&
		!snapshot?.criteria.length &&
		!snapshot?.parts.length &&
		!snapshot?.fileScope.length
	) {
		return null;
	}
	return (
		<section
			aria-label="Review workspace"
			className="min-w-0 max-w-full rounded-lg border border-border/60 p-3 text-sm [overflow-wrap:anywhere]"
		>
			<Tabs value={tab} onValueChange={setTab}>
				<div className="flex flex-wrap items-center justify-between gap-2">
					<TabsList aria-label="Review views">
						<TabsTrigger value="overview">Overview</TabsTrigger>
						<TabsTrigger value="guide">Guide</TabsTrigger>
						<TabsTrigger value="diff">Diff</TabsTrigger>
					</TabsList>
					{pr && (
						<a
							href={pr}
							target="_blank"
							rel="noopener noreferrer"
							className="inline-flex items-center gap-1 text-primary hover:underline"
						>
							Review PR #{run.pullRequestNumber}
							<ExternalLinkIcon aria-hidden className="size-3" />
						</a>
					)}
				</div>
				<TabsContent
					forceMount
					hidden={tab !== "overview"}
					value="overview"
					className="space-y-2"
				>
					{aligned ? (
						<>
							{head && (
								<p className="text-xs text-muted-foreground">
									Evidence for{" "}
									<code>{head.slice(0, 12)}</code>
								</p>
							)}
							<LoopEvidenceCard
								renderAction={
									target
										? (finding) => (
												<FindingActions
													key={key}
													target={target}
													finding={finding}
													shared={
														run.loopSharedRun ===
														true
													}
													showDiff={(
														where,
														trigger,
													) => {
														origin.current =
															trigger;
														setLocation({
															target: key,
															where,
														});
														setTab("diff");
													}}
												/>
											)
										: undefined
								}
								evidence={run.loopEvidence}
								providerMetadata={metadata}
							/>
						</>
					) : (
						<div className="space-y-1 text-muted-foreground">
							<p>
								{run.loopEvidence
									? "No evidence matches this revision."
									: "No check results yet."}
							</p>
							{previous && proofHead && (
								<p className="text-xs">
									Previous results for{" "}
									<code>{proofHead.slice(0, 12)}</code> ·{" "}
									{previous.summary.total}{" "}
									{previous.summary.total === 1
										? "criterion"
										: "criteria"}
									{previous.checks.length > 0 && (
										<>
											{" "}
											·{" "}
											{previous.checks
												.map(
													(check) =>
														`${check.name} ${checkOutcome(check).label}`,
												)
												.join(" · ")}
										</>
									)}
								</p>
							)}
						</div>
					)}
				</TabsContent>
				<TabsContent value="guide" className="space-y-3 break-words">
					{snapshot?.risk && <p>Plan risk · {snapshot.risk}</p>}
					{!!snapshot?.parts.length && (
						<ol className="list-decimal space-y-2 pl-5">
							{snapshot.parts.map((part, index) => (
								<li key={`${index}-${part.title}`}>
									<strong>{part.title}</strong>{" "}
									{part.criteria.join(", ")}
								</li>
							))}
						</ol>
					)}
					<h4 className="font-medium">Acceptance plan</h4>
					{criteria.length ? (
						<ul className="space-y-2">
							{criteria.map((c) => (
								<li key={c.id}>
									<code>{c.id}</code> {c.text}
									{c.checks.map((check, i) => (
										<p
											key={`${i}-${check.command}`}
											className="text-xs text-muted-foreground"
										>
											<code>{check.command}</code> in{" "}
											<code>{check.cwd}</code> ·{" "}
											{check.timeoutSeconds}s
										</p>
									))}
								</li>
							))}
						</ul>
					) : snapshot?.criteria.length ? (
						<p>{snapshot.criteria.join(" · ")}</p>
					) : (
						<p>No criteria recorded.</p>
					)}
					{!!snapshot?.fileScope.length && (
						<div>
							<h4 className="font-medium">Planned file scope</h4>
							<ul>
								{snapshot.fileScope.map((path) => (
									<li key={path}>
										<code>{path}</code>
									</li>
								))}
							</ul>
						</div>
					)}
				</TabsContent>
				<TabsContent value="diff" className="space-y-2">
					{expanded && (head || base) && (
						<dl className="space-y-2 text-xs">
							{base && (
								<div>
									<dt className="text-muted-foreground">
										Build base
									</dt>
									<dd>
										<code>{base}</code>
									</dd>
								</div>
							)}
							{head && (
								<div>
									<dt className="text-muted-foreground">
										Last reported head
									</dt>
									<dd>
										<code>{head}</code>
									</dd>
								</div>
							)}
						</dl>
					)}
					{comparison && head && base && (
						<a
							href={comparison}
							target="_blank"
							rel="noopener noreferrer"
							className="block text-primary hover:underline"
						>
							Compare build commits on GitHub{" "}
							<ExternalLinkIcon
								aria-hidden
								className="inline size-3"
							/>
							{!expanded && (
								<span className="mt-1 block text-xs text-muted-foreground">
									<span className="block">
										Base <code>{base}</code>
									</span>
									<span className="block">
										Head <code>{head}</code>
									</span>
								</span>
							)}
						</a>
					)}
					{location?.target === key && (
						<button
							type="button"
							className="block text-primary hover:underline"
							onClick={() => {
								setTab("overview");
								setLocation(null);
								requestAnimationFrame(() =>
									origin.current?.focus(),
								);
							}}
						>
							← Back to finding
						</button>
					)}
					{target && tab === "diff" && (
						<InlineComparison
							key={JSON.stringify([key, location?.where])}
							target={target}
							where={
								location?.target === key ? location.where : ""
							}
						/>
					)}
					{pr ? (
						<>
							<a
								href={`${pr}/files`}
								target="_blank"
								rel="noopener noreferrer"
								className="block text-primary hover:underline"
							>
								View current PR files on GitHub ↗
							</a>
							<p className="text-xs text-muted-foreground">
								The live pull request can change after the last
								check.
							</p>
						</>
					) : (
						<p>No pull request is linked to this repository yet.</p>
					)}
				</TabsContent>
			</Tabs>
		</section>
	);
}
