"use client";

import type {
	ChangeInvestigation,
	InvestigationAssessment,
	ProposalInvestigation,
} from "@repo/agent-types";
import { Button } from "@ui/components/button";
import {
	AlertTriangleIcon,
	Loader2Icon,
	RefreshCwIcon,
	SearchCheckIcon,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";

/** Below this an item shows no score (it has nothing to look up). */
const MIN_USEFUL_SCORE = 30;

/** A run still "running" after this long stopped without storing a result. */
const STALLED_AFTER_MS = 30 * 60 * 1000;

function place(ref: string, lines?: string): string {
	return lines ? `${ref}:${lines}` : ref;
}

function SnapshotLine({
	investigation,
}: {
	investigation: ProposalInvestigation;
}) {
	const t = useTranslations("projects.proposalInvestigation");
	const format = useFormatter();
	const date = format.dateTime(new Date(investigation.checkedAt), {
		dateStyle: "medium",
		timeStyle: "short",
	});
	if (investigation.snapshots.length === 0) {
		return (
			<p className="text-muted-foreground">
				{t("snapshotNoCode", { date })}
			</p>
		);
	}
	const commits = investigation.snapshots
		.map((s) => `${s.repository}@${s.commitSha.slice(0, 7)}`)
		.join(", ");
	return (
		<p className="text-muted-foreground">
			{t("snapshot", { date, commits })}
		</p>
	);
}

/**
 * Proposal-level investigation state, shown once above the changes: running,
 * stalled, failed or "nothing needed one", with "Re-run investigation" when
 * the caller can start one. Findings render per change through
 * `InvestigationNote`.
 */
export function InvestigationStatusLine({
	investigation,
	now = Date.now(),
	onRerun,
	rerunning = false,
	rerunError = null,
}: {
	investigation: ProposalInvestigation | null;
	now?: number;
	/** Start a new investigation; omitted where the caller cannot. */
	onRerun?: () => void;
	rerunning?: boolean;
	rerunError?: string | null;
}) {
	const t = useTranslations("projects.proposalInvestigation");
	const stalled =
		investigation?.status === "running" &&
		now - new Date(investigation.checkedAt).getTime() > STALLED_AFTER_MS;
	const running = investigation?.status === "running" && !stalled;
	const warning = (
		<AlertTriangleIcon
			className="size-3.5 shrink-0 text-amber-700 dark:text-amber-400"
			aria-hidden="true"
		/>
	);
	let status: React.ReactNode = null;
	if (running || rerunning) {
		status = (
			<>
				<Loader2Icon
					className="size-3.5 shrink-0 animate-spin"
					aria-hidden="true"
				/>
				{t("running")}
			</>
		);
	} else if (stalled) {
		status = (
			<>
				{warning}
				{t("stalled")}
			</>
		);
	} else if (investigation?.status === "failed") {
		status = (
			<>
				{warning}
				{t("failed", { reason: investigation.error ?? "" })}
			</>
		);
	} else if (
		investigation?.status === "done" &&
		investigation.changes.length === 0
	) {
		status = t("noneNeeded");
	}
	const canRerun = !!onRerun && !running && !rerunning;
	if (!status && !canRerun && !rerunError) {
		return null;
	}
	return (
		<div
			className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground"
			aria-live="polite"
		>
			{status && (
				<span className="flex items-center gap-1.5">{status}</span>
			)}
			{canRerun && (
				<Button
					type="button"
					variant="link"
					size="sm"
					className="h-auto p-0 text-[11px]"
					onClick={onRerun}
				>
					<RefreshCwIcon className="mr-1 size-3" aria-hidden="true" />
					{investigation ? t("rerun") : t("start")}
				</Button>
			)}
			{rerunError && (
				<span className="flex items-center gap-1.5">
					{warning}
					{rerunError}
				</span>
			)}
		</div>
	);
}

function Section({
	title,
	children,
}: {
	title: string;
	children: React.ReactNode;
}) {
	return (
		<div className="space-y-1">
			<p className="font-medium">{title}</p>
			{children}
		</div>
	);
}

/**
 * The investigation of one proposal change: the short finding and, for a
 * bug, the verdict are always visible; the evidence opens under Details.
 * Read-only review material, never gates Apply.
 */
export function InvestigationNote({
	investigation,
	change,
}: {
	investigation: ProposalInvestigation;
	change: ChangeInvestigation | null;
}) {
	const t = useTranslations("projects.proposalInvestigation");
	if (!change) {
		return null;
	}
	const hasDetails =
		change.answers.length > 0 ||
		change.affected.length > 0 ||
		change.conflicts.length > 0 ||
		change.blockers.length > 0 ||
		change.openQuestions.length > 0 ||
		!!change.proposedAction;
	return (
		<section
			aria-label={t("label")}
			className="mt-1 rounded-md border bg-muted/40 p-2 text-[11px]"
		>
			<div className="flex items-start gap-1.5">
				<SearchCheckIcon
					className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
					aria-hidden="true"
				/>
				<div className="min-w-0 flex-1 space-y-1">
					<p>
						<span className="font-medium">{t("label")}</span>
						{change.verdict && (
							<span className="ml-2 rounded border px-1 py-px font-medium">
								{t(`verdict.${change.verdict}`)}
							</span>
						)}
					</p>
					{change.summary && (
						<p className="whitespace-pre-wrap">{change.summary}</p>
					)}
					{hasDetails && (
						<details>
							<summary className="cursor-pointer select-none text-muted-foreground">
								{t("details")}
							</summary>
							<div className="mt-1.5 space-y-2">
								{change.answers.length > 0 && (
									<Section title={t("answers")}>
										<ul className="space-y-1.5">
											{change.answers.map((answer, i) => (
												<li key={`answer-${i}`}>
													<p className="font-medium">
														{answer.question}
													</p>
													<p className="whitespace-pre-wrap">
														{answer.answer}
													</p>
													{answer.evidence.length >
														0 && (
														<ul className="mt-0.5 space-y-0.5 text-muted-foreground">
															{answer.evidence.map(
																(e, j) => (
																	<li
																		key={`evidence-${i}-${j}`}
																	>
																		<code className="break-all">
																			{place(
																				e.ref,
																				e.lines,
																			)}
																		</code>
																		{e.describes &&
																			` — ${e.describes}`}
																		{e.quote && (
																			<span className="block whitespace-pre-wrap italic">
																				“
																				{
																					e.quote
																				}
																				”
																			</span>
																		)}
																	</li>
																),
															)}
														</ul>
													)}
												</li>
											))}
										</ul>
									</Section>
								)}
								{change.affected.length > 0 && (
									<Section title={t("affected")}>
										<ul className="space-y-1.5">
											{change.affected.map((item, i) => (
												<li key={`affected-${i}`}>
													<code className="break-all">
														{place(
															item.ref,
															item.lines,
														)}
													</code>
													{item.describes && (
														<span className="text-muted-foreground">
															{" "}
															— {item.describes}
														</span>
													)}
													<p>{item.problem}</p>
													{item.current && (
														<p className="whitespace-pre-wrap">
															<span className="text-muted-foreground">
																{t("current")}:
															</span>{" "}
															{item.current}
														</p>
													)}
													{item.proposed && (
														<p className="whitespace-pre-wrap">
															<span className="text-muted-foreground">
																{t("proposed")}:
															</span>{" "}
															{item.proposed}
														</p>
													)}
												</li>
											))}
										</ul>
									</Section>
								)}
								{change.conflicts.length > 0 && (
									<Section title={t("conflicts")}>
										<ul className="list-disc space-y-0.5 pl-4">
											{change.conflicts.map((c, i) => (
												<li key={`conflict-${i}`}>
													{c.first} / {c.second}
												</li>
											))}
										</ul>
									</Section>
								)}
								{change.blockers.length > 0 && (
									<Section title={t("blockers")}>
										<ul className="list-disc space-y-0.5 pl-4">
											{change.blockers.map((b, i) => (
												<li key={`blocker-${i}`}>
													{b}
												</li>
											))}
										</ul>
									</Section>
								)}
								{change.openQuestions.length > 0 && (
									<Section title={t("openQuestions")}>
										<ul className="list-disc space-y-0.5 pl-4">
											{change.openQuestions.map(
												(q, i) => (
													<li key={`question-${i}`}>
														{q.question}
														{q.askWhom && (
															<span className="text-muted-foreground">
																{" "}
																(
																{t("askWhom", {
																	role: q.askWhom,
																})}
																)
															</span>
														)}
													</li>
												),
											)}
										</ul>
									</Section>
								)}
								{change.proposedAction && (
									<Section title={t("proposedAction")}>
										<p className="whitespace-pre-wrap">
											{change.proposedAction}
										</p>
									</Section>
								)}
								<SnapshotLine investigation={investigation} />
							</div>
						</details>
					)}
				</div>
			</div>
		</section>
	);
}

/**
 * One item's pre-investigation need: the AI's score with its reason, and a
 * button that investigates this item alone. Shown for an item scored 30 or
 * more, or one already investigated (then the button runs it again).
 */
export function PreInvestigateItemBar({
	assessment,
	investigated,
	running,
	onRun,
	alwaysShow = false,
}: {
	assessment: InvestigationAssessment | null;
	investigated: boolean;
	running: boolean;
	onRun?: () => void;
	/** Show the button even for an item with no useful score (a work item page). */
	alwaysShow?: boolean;
}) {
	const t = useTranslations("projects.proposalInvestigation");
	const useful = !!assessment && assessment.score >= MIN_USEFUL_SCORE;
	if (!useful && !investigated && !alwaysShow) {
		return null;
	}
	return (
		<div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
			{assessment && (useful || investigated) && (
				<span title={assessment.reason || undefined}>
					{t("itemScore", { score: assessment.score })}
					{assessment.reason ? ` · ${assessment.reason}` : ""}
				</span>
			)}
			{onRun && !running && (
				<Button
					type="button"
					variant="link"
					size="sm"
					className="h-auto p-0 text-[11px]"
					onClick={(event) => {
						event.stopPropagation();
						onRun();
					}}
				>
					<SearchCheckIcon
						className="mr-1 size-3"
						aria-hidden="true"
					/>
					{investigated ? t("rerunItem") : t("runItem")}
				</Button>
			)}
		</div>
	);
}
