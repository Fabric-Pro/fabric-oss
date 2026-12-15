"use client";

import { Badge } from "@ui/components/badge";
import {
	CheckCircleIcon,
	CircleDashedIcon,
	CircleXIcon,
	ListChecksIcon,
	MinusCircleIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import {
	type LoopCriterionStatus,
	type LoopEvidenceView,
	type LoopFindingState,
	loopEvidenceOf,
} from "../../lib/loop-runs";

const STATUS: Record<
	LoopCriterionStatus,
	{ label: string; className: string; icon: typeof CheckCircleIcon }
> = {
	judged: {
		label: "Judged by the reviewer",
		className: "text-muted-foreground",
		icon: MinusCircleIcon,
	},
	verified: {
		label: "Verified",
		className: "text-emerald-700 dark:text-emerald-400",
		icon: CheckCircleIcon,
	},
	unmet: {
		label: "Not met",
		className: "text-destructive",
		icon: CircleXIcon,
	},
	claimed: {
		label: "Claimed by the builder",
		className: "text-amber-700 dark:text-amber-400",
		icon: MinusCircleIcon,
	},
	pending: {
		label: "Not yet answered",
		className: "text-muted-foreground",
		icon: CircleDashedIcon,
	},
};

const FINDING_GROUPS: Array<{ state: LoopFindingState; title: string }> = [
	{ state: "open", title: "Open" },
	{ state: "fixed", title: "Fixed after review" },
	{ state: "advisory", title: "Advisory" },
];

/**
 * What a Fabric Loop run's change was shown to do: its criteria verified by an
 * accepted review (or only claimed by the builder), the checks that ran, the
 * findings reviews raised (kept once fixed), and which models built and
 * checked it. Shows nothing for a run without evidence (an older server, or
 * one not built yet).
 */
export function LoopEvidenceCard({
	condensed = false,
	evidence,
	providerMetadata,
	renderAction,
}: {
	condensed?: boolean;
	renderAction?: (finding: LoopEvidenceView["findings"][number]) => ReactNode;
	evidence: unknown;
	providerMetadata?: unknown;
}) {
	const view = loopEvidenceOf(evidence, providerMetadata);
	if (!view) {
		return null;
	}
	return (
		<section
			aria-label="Evidence"
			className={
				condensed
					? "space-y-1 pt-3 text-sm"
					: "space-y-3 rounded-lg border border-border/60 bg-muted/20 p-3 text-sm"
			}
		>
			<header className="flex flex-wrap items-center gap-2">
				{condensed ? (
					<div className="space-y-1">
						<h3 className="text-lg font-semibold tracking-tight">
							{view.summary.verified === 0
								? `${view.summary.total} acceptance ${view.summary.total === 1 ? "criterion" : "criteria"}`
								: `${view.summary.verified} automated ${view.summary.verified === 1 ? "criterion" : "criteria"} passed`}
						</h3>
						{view.judged > 0 && (
							<p className="text-muted-foreground">
								{view.judged}{" "}
								{view.summary.verified ? "additional " : ""}
								{view.judged === 1 ? "criterion" : "criteria"}{" "}
								assessed by the reviewer
							</p>
						)}
						{view.summary.total >
							view.summary.verified + view.judged && (
							<p className="text-muted-foreground">
								{view.summary.total -
									view.summary.verified -
									view.judged}{" "}
								unresolved
							</p>
						)}
					</div>
				) : (
					<>
						<ListChecksIcon className="size-4 text-muted-foreground" />
						<p className="font-medium">
							{view.summary.verified > 0 && view.judged > 0
								? `${view.summary.verified} automated ${view.summary.verified === 1 ? "criterion" : "criteria"} passed · ${view.judged} assessed by reviewer${view.summary.total > view.summary.verified + view.judged ? ` · ${view.summary.total - view.summary.verified - view.judged} unresolved` : ""}`
								: view.judged > 0
									? `${view.judged} of ${view.summary.total} criteria met by review`
									: `${view.summary.verified} of ${view.summary.total} criteria verified`}
						</p>
					</>
				)}
				{(view.builtBy.length > 0 || view.checkedBy.length > 0) && (
					<details className="text-xs text-muted-foreground">
						<summary className="cursor-pointer">Models</summary>
						<Provenance view={view} />
					</details>
				)}
			</header>

			{view.unlinked && (
				<p>No linked commit is recorded for these results.</p>
			)}
			{view.criteria.length > 0 && (
				<ul className="divide-y divide-border">
					{view.criteria.map((criterion) => {
						const status = STATUS[criterion.status];
						const Icon = status.icon;
						const reason =
							criterion.status === "verified" ||
							criterion.status === "judged" ||
							criterion.status === "unmet"
								? (criterion.why ?? criterion.how)
								: criterion.how;
						return (
							<li key={criterion.id} className="flex gap-2 py-3">
								{!condensed && (
									<Icon
										aria-hidden
										className={`mt-0.5 size-4 shrink-0 ${status.className}`}
									/>
								)}
								<div className="min-w-0 flex-1 space-y-1">
									<details
										className="group/criterion"
										open={criterion.status === "unmet"}
									>
										<summary className="cursor-pointer rounded text-sm leading-6 marker:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring">
											{condensed ? (
												<>
													<span className="font-medium">
														{criterion.text ||
															criterion.id}
													</span>
													<span
														className={`ml-2 text-xs font-medium ${criterion.status === "judged" ? "text-emerald-700 dark:text-emerald-400" : status.className}`}
													>
														{criterion.status ===
														"verified"
															? "Passed"
															: criterion.status ===
																	"judged"
																? "Reviewed"
																: status.label}
													</span>
												</>
											) : (
												<>
													<span className="mr-2 font-mono text-xs text-muted-foreground">
														{criterion.id}
													</span>
													<span
														className={
															status.className
														}
													>
														{status.label}
													</span>
													{criterion.text && (
														<span className="mt-1 line-clamp-2 text-foreground group-open/criterion:line-clamp-none">
															{criterion.text}
														</span>
													)}
												</>
											)}
										</summary>
										<div className="mt-2 space-y-2 rounded-md bg-muted/40 p-3">
											{condensed && (
												<p className="text-xs text-muted-foreground">
													{criterion.id} ·{" "}
													{status.label}
												</p>
											)}
											{criterion.checks.map(
												(check, index) => (
													<details
														key={`${criterion.id}-${index}`}
														className="text-xs"
													>
														<summary className="cursor-pointer break-words">
															{check.ok === null
																? "Check pending"
																: check.ok
																	? "Check passed"
																	: "Check failed"}{" "}
															· Check {index + 1}
														</summary>
														<pre className="my-2 whitespace-pre-wrap break-all rounded bg-muted p-2">
															<code>
																{check.command}
															</code>
														</pre>
														<p className="text-muted-foreground">
															Directory{" "}
															<code>
																{check.cwd}
															</code>{" "}
															· Timeout{" "}
															{
																check.timeoutSeconds
															}
															s
														</p>
														{check.tail && (
															<pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2">
																{check.tail}
															</pre>
														)}
													</details>
												),
											)}
											{reason && (
												<p className="text-xs text-muted-foreground">
													<strong>
														Agent explanation
													</strong>{" "}
													<span>{reason}</span>
												</p>
											)}
										</div>
									</details>
								</div>
							</li>
						);
					})}
				</ul>
			)}

			{view.checks.length > 0 && (
				<div className="flex flex-wrap gap-1.5">
					{view.checks.map((check) => {
						const shown = checkOutcome(check);
						return (
							<Badge
								key={check.name}
								variant="outline"
								className={`rounded-full text-[11px] ${TONE[shown.tone]}`}
							>
								{check.name}: {shown.label}
							</Badge>
						);
					})}
				</div>
			)}

			{FINDING_GROUPS.map((group) => {
				const seen = new Map<string, number>();
				const findings = view.findings
					.filter((finding) => finding.state === group.state)
					.map((finding) => {
						// findings have no ids: keyed by what they say (and how
						// often the same words came)
						const base = JSON.stringify([
							finding.head,
							finding.source,
							finding.kind,
							finding.severity,
							finding.where,
							finding.evidence,
						]);
						const count = (seen.get(base) ?? 0) + 1;
						seen.set(base, count);
						return { finding, key: `${base}|${count}` };
					});
				if (findings.length === 0) {
					return null;
				}
				return (
					<div key={group.state} className="space-y-1">
						<p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
							{group.title} ({findings.length})
						</p>
						<ul className="space-y-1 text-xs">
							{findings.map(({ finding, key }) => (
								<li
									key={key}
									className={
										group.state === "fixed"
											? "text-muted-foreground"
											: undefined
									}
								>
									<span className="font-medium">
										{finding.severity}
									</span>{" "}
									{finding.source === "red_team"
										? "red team"
										: "review"}
									{finding.where ? (
										<>
											{" · "}
											<span className="font-mono">
												{finding.where}
											</span>
										</>
									) : null}
									: {finding.evidence}
									{group.state !== "fixed" && (
										<button
											type="button"
											className="ml-2 text-primary hover:underline"
											onClick={async () => {
												try {
													await navigator.clipboard.writeText(
														[
															finding.where,
															finding.evidence,
														]
															.filter(Boolean)
															.join("\n"),
													);
													toast.success(
														"Follow-up copied",
													);
												} catch {
													toast.error(
														"Could not copy. Select the finding text to copy it manually.",
													);
												}
											}}
										>
											Copy follow-up
										</button>
									)}
									{renderAction?.(finding)}
								</li>
							))}
						</ul>
					</div>
				);
			})}
		</section>
	);
}

const TONE = {
	passed: "border-emerald-500/30 text-emerald-700 dark:text-emerald-400",
	neutral: "border-border text-muted-foreground",
	warning: "border-amber-500/30 text-amber-700 dark:text-amber-400",
	failed: "border-destructive/30 text-destructive",
} as const;

/**
 * What a check showed. Only a check that ran and passed is green: no tests
 * run, no CI, or CI skipped never reads as a pass.
 */
export function checkOutcome(check: LoopEvidenceView["checks"][number]): {
	label: string;
	tone: keyof typeof TONE;
} {
	if (check.noTests) {
		return { label: "no tests ran", tone: "warning" };
	}
	if (check.state === "none") {
		return { label: "no CI", tone: "neutral" };
	}
	if (check.state === "skipped") {
		return { label: "skipped", tone: "neutral" };
	}
	if (
		check.name.toLowerCase() === "ci" &&
		check.ok &&
		check.state !== "success"
	) {
		// Older servers can report a passing gate without telling us if a job ran.
		return { label: "result unavailable", tone: "neutral" };
	}
	if (check.ok) {
		return { label: "passed", tone: "passed" };
	}
	if (check.advisory) {
		return { label: "advisory", tone: "warning" };
	}
	return { label: check.state ?? "failed", tone: "failed" };
}

function Provenance({ view }: { view: LoopEvidenceView }) {
	if (view.builtBy.length === 0 && view.checkedBy.length === 0) {
		return null;
	}
	const parts = [
		view.builtBy.length > 0 ? `Built by ${view.builtBy.join(", ")}` : null,
		view.checkedBy.length > 0
			? `checked by ${view.checkedBy.join(", ")}`
			: null,
	].filter(Boolean);
	return (
		<p className="text-xs text-muted-foreground">
			{parts.join(", ").replace(/^checked/, "Checked")}
		</p>
	);
}
