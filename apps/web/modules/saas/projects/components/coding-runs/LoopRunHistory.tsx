"use client";

import { useEffect, useState } from "react";
import { type LoopRunView, loopSnapshotOf } from "../../lib/loop-runs";

import { LoopRequirementStatus } from "./LoopRequirementStatus";

const roles = new Map([
	["planner", "Planner"],
	["builder", "Builder"],
	["reviewer", "Reviewer"],
	["red_team", "Red team"],
]);
const states = new Map([
	["running", "Running"],
	["pending", "Queued"],
	["succeeded", "Finished"],
	["failed", "Failed"],
	["abandoned", "Interrupted"],
]);
const stages = new Map([
	["new", "Planning"],
	["planned", "Building"],
	["checking", "Checking the change"],
	["reviewing", "Reviewing the change"],
	["needs_human", "Waiting for input"],
	["cancelled", "Cancelled"],
	["done", "Awaiting delivery proof"],
]);
const terminal = new Map([
	["COMPLETED", "Delivered"],
	["CANCELLED", "Cancelled"],
	["FAILED", "Run failed"],
	["TERMINATED_STALE", "Run stopped"],
]);
function record(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}
function duration(value: unknown) {
	if (
		typeof value !== "number" ||
		value < 0 ||
		!Number.isSafeInteger(value)
	) {
		return "";
	}
	const seconds = Math.round(value / 1000);
	return seconds >= 60
		? ` · ${Math.floor(seconds / 60)}m ${seconds % 60}s`
		: seconds === 0
			? " · <1s"
			: ` · ${seconds}s`;
}

// A delayed poll can leave the same snapshot on screen past the deadline.
// Arm a single timer after hydration, without polling the runner or the clock.
function NextCheck({ at }: { at: number }) {
	const [visible, setVisible] = useState(false);
	useEffect(() => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		function refresh() {
			const remaining = at - Date.now();
			setVisible(remaining > 0);
			if (remaining > 0) {
				// Delays above the browser's signed 32-bit limit wrap to zero.
				timer = setTimeout(refresh, Math.min(remaining, 2_147_483_647));
			}
		}
		refresh();
		return () => clearTimeout(timer);
	}, [at]);
	if (!visible) {
		return null;
	}
	const scheduled = new Date(at).toISOString();
	return (
		<>
			{" "}
			· Next check{" "}
			<time dateTime={scheduled}>
				{scheduled.slice(0, 19).replace("T", " ")} UTC
			</time>
		</>
	);
}

export function needsLoopRecovery(run: LoopRunView) {
	return (
		run.status === "AWAITING_REVIEW" &&
		run.events?.some((e) =>
			["cancellation_unknown", "continuation_recovery_required"].includes(
				e.eventType,
			),
		)
	);
}

export function LoopRunHistory({
	run,
	compact = false,
}: {
	run: LoopRunView;
	compact?: boolean;
}) {
	const metadata = record(run.providerMetadata);
	if (metadata.privateSession === true) {
		return null;
	}
	const snapshot = loopSnapshotOf(metadata);
	const { attempts: raw, waitingFor, nextCheckAt } = record(metadata.loop);
	const closed = terminal.get(run.status);
	const recovery = needsLoopRecovery(run);
	const stage =
		closed ??
		(recovery
			? "Recovery required"
			: snapshot?.unreachable
				? "Runner unavailable"
				: snapshot?.checkpoint
					? "Waiting for plan approval"
					: (stages.get(snapshot?.state ?? "") ??
						"Waiting for runner"));
	// Display stable descriptions only. A host error can include arbitrary output.
	const wait =
		!closed &&
		!recovery &&
		!snapshot?.unreachable &&
		!snapshot?.checkpoint &&
		(snapshot?.state === "checking" || snapshot?.state === "reviewing") &&
		typeof waitingFor === "string"
			? waitingFor
			: "";
	const ciReason =
		wait.startsWith("CI has not started") ||
		wait.includes("not registered yet)")
			? "Waiting for CI checks to register"
			: wait.startsWith("CI is still running")
				? "Waiting for CI results"
				: wait.startsWith("checks GitHub starts")
					? "Waiting for CI after marking the PR ready"
					: null;
	const attempts = (Array.isArray(raw) ? raw.slice(-32) : []).flatMap(
		(value) => {
			const a = record(value);
			const role = typeof a.role === "string" && roles.get(a.role);
			const state = typeof a.state === "string" && states.get(a.state);
			if (
				!role ||
				!state ||
				typeof a.number !== "number" ||
				!Number.isSafeInteger(a.number) ||
				a.number < 1
			) {
				return [];
			}
			const active = state === "Running" || state === "Queued";
			return [
				{
					role,
					number: a.number,
					label:
						active &&
						(closed ||
							run.status === "AWAITING_REVIEW" ||
							snapshot?.unreachable ||
							snapshot?.state === "done" ||
							snapshot?.state === "needs_human")
							? `Last seen · ${state.toLowerCase()}`
							: state,
					suffix:
						duration(a.durationMs) +
						(a.fallback === true ? " · fallback" : ""),
				},
			];
		},
	);
	const recent = new Map<string, (typeof attempts)[number]>();
	for (const attempt of attempts) {
		recent.set(attempt.role, attempt);
	}
	return (
		<section
			aria-label="Run history"
			className={
				compact
					? "space-y-2 text-sm"
					: "space-y-2 rounded-lg border border-border/60 p-3 text-sm"
			}
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h4
					aria-live="polite"
					aria-atomic="true"
					className="font-medium"
				>
					{stage}
				</h4>
				{snapshot?.usedFallback && (
					<span className="text-xs text-muted-foreground">
						Fallback used
					</span>
				)}
			</div>
			{(run.status !== "AWAITING_APPROVAL" || !snapshot) && (
				<LoopRequirementStatus run={run} closed={!!closed} />
			)}
			{ciReason && (
				<p className="text-xs text-muted-foreground">
					{ciReason}
					{typeof nextCheckAt === "number" &&
						Number.isSafeInteger(nextCheckAt) &&
						nextCheckAt <= 8_640_000_000_000_000 && (
							<NextCheck key={nextCheckAt} at={nextCheckAt} />
						)}
				</p>
			)}
			{!!attempts.length && (
				<>
					{compact && (
						<ul
							className="divide-y text-xs"
							aria-label="Latest reported work by role"
						>
							{[...recent.values()].map((a) => (
								<li
									className="flex flex-wrap justify-between gap-1 py-2"
									key={a.role}
								>
									<span>{a.role}</span>
									<span
										className={
											a.label === "Failed"
												? "text-destructive"
												: "text-muted-foreground"
										}
									>
										{a.label}
										{a.suffix}
									</span>
								</li>
							))}
						</ul>
					)}
					<details open={!compact && !closed}>
						<summary className="cursor-pointer text-xs text-muted-foreground">
							Recent agent attempts ({attempts.length})
						</summary>
						<ol className="mt-2 max-h-52 divide-y divide-border/60 overflow-auto">
							{attempts.map((a) => (
								<li
									key={`${a.role}-${a.number}`}
									className="flex flex-wrap justify-between gap-1 py-1.5 text-xs"
								>
									<span>
										{a.role} · {a.number}
									</span>
									<span
										className={
											a.label === "Failed"
												? "text-destructive"
												: "text-muted-foreground"
										}
									>
										{a.label}
										{a.suffix}
									</span>
								</li>
							))}
						</ol>
					</details>
				</>
			)}
		</section>
	);
}
