/**
 * How a Fabric Loop item is written to its coding run: the mapped status, the
 * snapshot in `providerMetadata.loop` and the pull request, under a row lock
 * and a revision guard. Shared by the Loop activities and the API's cancel
 * (when the workflow is gone), so both write a run the same way.
 */

import { db, type Prisma } from "@repo/database";
import type { CodingRunStatus } from "@repo/database/prisma/generated/client";
import { dispatchLifecycleEvent } from "../lifecycle-dispatcher";
import { type LoopItem, loopSubmitSnapshot } from "./loop-client";

/** Statuses a Loop run can still move from. */
export const LOOP_RUN_ACTIVE_STATUSES: CodingRunStatus[] = [
	"QUEUED",
	"STARTING",
	"RUNNING",
	"AWAITING_REVIEW",
	"AWAITING_APPROVAL",
	"PR_OPENED",
];

/** The item as the run keeps it, in `providerMetadata.loop`. Plain text only. */
export interface LoopSnapshot {
	itemId: string;
	revision: number | null;
	attempts?: LoopItem["attempts"];
	recovery?: LoopItem["recovery"];
	state: LoopItem["state"];
	stage: LoopItem["stage"] | null;
	waitingFor: string | null;
	nextCheckAt?: number;
	checkpoint: { id: string; stage: string; since: string } | null;
	risk: LoopItem["risk"] | null;
	fileScope: string[];
	criteria: NonNullable<LoopItem["criteria"]>;
	unmet: string[];
	parts: Array<{ title: string; criteria: string[] }>;
	part: number | null;
	head: string | null;
	base?: string;
	unreachable: boolean;
	/** Times the run became unreachable, for the event's deterministic id. */
	unreachableCount: number;
	gates: string[];
}

export interface LoopRunRef {
	proofRetries?: boolean;
	codingRunId: string;
	workflowId: string;
}

export function metadataObject(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

export function loopSnapshotOf(metadata: unknown): LoopSnapshot | null {
	const loop = metadataObject(metadataObject(metadata).loop);
	return typeof loop.itemId === "string"
		? (loop as unknown as LoopSnapshot)
		: null;
}

/**
 * The run status an item maps to. First match wins. `hasPullRequest` is
 * whether the item's pull request was accepted for the run's repository.
 */
export function loopStatusFor(
	item: LoopItem,
	hasPullRequest = Boolean(item.pullRequest),
): CodingRunStatus {
	if (item.state === "done") {
		return "COMPLETED";
	}
	if (item.state === "cancelled") {
		return "CANCELLED";
	}
	if (item.state === "needs_human") {
		return "AWAITING_REVIEW";
	}
	if (item.checkpoint) {
		return "AWAITING_APPROVAL";
	}
	if (hasPullRequest) {
		return "PR_OPENED";
	}
	return "RUNNING";
}

/**
 * The item's pull request, only when it is on the run's own repository:
 * `https://github.com/<owner>/<name>/pull/<n>`, compared case-insensitively.
 */
export function loopPullRequestFor(
	item: LoopItem,
	repositoryOwner: string | null,
	repositoryName: string | null,
): { url: string; number: number; branch?: string } | null {
	const pr = item.pullRequest;
	if (!pr || !repositoryOwner || !repositoryName) {
		return null;
	}
	const match =
		/^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/(\d+)$/.exec(
			pr.url,
		);
	if (
		pr.number <= 0 ||
		!match ||
		match[1]?.toLowerCase() !== repositoryOwner.toLowerCase() ||
		match[2]?.toLowerCase() !== repositoryName.toLowerCase() ||
		Number(match[3]) !== pr.number
	) {
		console.warn(
			"[loop] refused a pull request outside the run's repository",
			{ number: pr.number },
		);
		return null;
	}
	return {
		url: pr.url,
		number: pr.number,
		...(pr.branch ? { branch: pr.branch } : {}),
	};
}

/** New submissions pin the original gate choice. A later item cannot relax it. */
export function deliveryProblem(
	item: LoopItem,
	accepted: boolean,
	prompt: string | null,
): string | null {
	if (item.state !== "done") {
		return null;
	}
	if (prompt === null) {
		return null; // Before the checks contract, runs carried no submission snapshot.
	}
	if (!accepted) {
		return "The Loop finished without a pull request on this run's repository.";
	}
	let manual: boolean;
	try {
		const original = loopSubmitSnapshot.parse(JSON.parse(prompt));
		manual = original.gates.includes("plan");
		if (
			item.repo.toLowerCase() !== original.repo ||
			item.external?.system !== original.external.system ||
			item.external.runId !== original.external.runId ||
			item.external.storyId !== original.external.storyId ||
			item.external.projectId !== original.external.projectId ||
			manual !== Boolean(item.gates?.includes("plan"))
		) {
			return "The Loop delivery does not match the submitted project, story, run or approval mode.";
		}
	} catch {
		return "The original Loop submission could not be verified.";
	}
	const head = item.pullRequest?.head;
	const proof = item.evidence;
	const criteria = item.criteria;
	const missing =
		"The Loop has not supplied matching acceptance evidence for this pull request revision.";
	if (
		!head ||
		!/^[0-9a-f]{40}$/i.test(head) ||
		!proof ||
		proof.head !== head ||
		!criteria?.length ||
		criteria.length !== proof.criteria.length ||
		new Set(criteria.map((c) => c.id)).size !== criteria.length
	) {
		return missing;
	}
	for (const planned of criteria) {
		const row = proof.criteria.find((c) => c.id === planned.id);
		if (!planned.checks?.length) {
			if (!manual || row?.status !== "judged" || row.checks?.length) {
				return missing;
			}
		} else if (
			row?.status !== "verified" ||
			row.checks?.length !== planned.checks.length ||
			!row.checks.every((c) => c.ok)
		) {
			return missing;
		}
	}
	return null;
}

// Attempts are numbered per role. A newer window must contain the former
// last attempt and must not move a finished attempt back to running.
function historyAdvanced(
	previous: LoopSnapshot | null,
	item: LoopItem,
	heartbeat: boolean,
) {
	const next = item.attempts;
	if (!previous || previous.itemId !== item.id || !next?.length) {
		return false;
	}
	const before = previous.attempts;
	if (!before?.length) {
		return true;
	}
	const rank = (state: string) =>
		state === "pending" ? 0 : state === "running" ? 1 : 2;
	let progressed = false;
	for (const [index, attempt] of before.entries()) {
		const found = next.findIndex(
			(a) => a.role === attempt.role && a.number === attempt.number,
		);
		if (found < 0) {
			if (index === before.length - 1) {
				return false;
			}
			continue;
		}
		const current = next[found];
		if (!current || rank(current.state) < rank(attempt.state)) {
			return false;
		}
		if (
			rank(current.state) > rank(attempt.state) ||
			(index === before.length - 1 && found < next.length - 1)
		) {
			progressed = true;
		}
	}
	return progressed || heartbeat;
}

function snapshotFrom(
	item: LoopItem,
	previous: LoopSnapshot | null,
	acceptedPullRequest: boolean,
): LoopSnapshot {
	return {
		itemId: item.id,
		...(item.attempts?.length
			? { attempts: item.attempts }
			: previous?.itemId === item.id && previous.attempts
				? { attempts: previous.attempts }
				: {}),
		...(item.recovery
			? { recovery: item.recovery }
			: previous?.itemId === item.id && previous.recovery
				? { recovery: previous.recovery }
				: {}),
		revision: item.revision,
		state: item.state,
		stage: item.stage ?? null,
		waitingFor: item.waitingFor ?? null,
		...(item.waitingFor && item.nextCheckAt
			? { nextCheckAt: item.nextCheckAt }
			: {}),
		checkpoint: item.checkpoint ?? null,
		risk: item.risk ?? null,
		fileScope: item.fileScope ?? [],
		criteria: item.criteria ?? [],
		unmet: item.unmet ?? [],
		parts: item.parts ?? [],
		part: item.part ?? null,
		// Only the head of a pull request on the run's own repository.
		...(acceptedPullRequest && item.pullRequest?.base
			? { base: item.pullRequest.base }
			: {}),
		head: acceptedPullRequest ? (item.pullRequest?.head ?? null) : null,
		unreachable: false,
		unreachableCount: previous?.unreachableCount ?? 0,
		gates: item.gates ?? previous?.gates ?? [],
	};
}

async function lockRun(tx: Prisma.TransactionClient, codingRunId: string) {
	await tx.$queryRaw`SELECT "id" FROM "coding_run" WHERE "id" = ${codingRunId} FOR UPDATE`;
	return tx.codingRun.findUnique({
		where: { id: codingRunId },
		select: {
			status: true,
			promptText: true,
			providerSessionId: true,
			workflowId: true,
			providerMetadata: true,
			repositoryOwner: true,
			repositoryName: true,
		},
	});
}

async function dispatchCompleted(codingRunId: string) {
	const run = await db.codingRun.findUnique({ where: { id: codingRunId } });
	if (!run) {
		return;
	}
	try {
		await dispatchLifecycleEvent({
			resource: "coding_run",
			event: "completed",
			projectId: run.projectId,
			userId: run.userId,
			organizationId: run.organizationId ?? null,
			entityId: run.id,
			data: {
				storyId: run.storyId,
				storyTaskId: run.storyTaskId,
				codingRunId: run.id,
			},
		});
	} catch (error) {
		console.warn("[loop] completed lifecycle dispatch failed", error);
	}
}

/**
 * Write an item to its run, in one transaction holding the run's row.
 *
 * It writes when the run isn't terminal and nothing is stored yet, the read
 * is newer, or it is the same revision and the run was unreachable (which
 * clears the flag and restores the mapped status). At the same revision,
 * attempts and heartbeats can advance and a missing CI retry can appear
 * without replacing other snapshot fields. An older read never
 * overwrites a newer one. The pull request is synced whenever the item has
 * one. With `statusOverride`, the run takes that status instead of the
 * mapped one (a cancel or the deadline).
 */
export async function applyLoopItem(
	ref: LoopRunRef,
	item: LoopItem,
	options: {
		statusOverride?: { status: CodingRunStatus; lastError?: string };
		failMissingProof?: boolean;
	} = {},
): Promise<{ written: boolean; status: CodingRunStatus | null }> {
	const result = await db.$transaction(async (tx) => {
		const run = await lockRun(tx, ref.codingRunId);
		if (
			!run ||
			(run.workflowId !== null && run.workflowId !== ref.workflowId) ||
			!LOOP_RUN_ACTIVE_STATUSES.includes(run.status)
		) {
			return { written: false, status: run?.status ?? null };
		}
		if (run.providerSessionId && run.providerSessionId !== item.id) {
			throw new Error("The Loop response belongs to a different item.");
		}
		const previous = loopSnapshotOf(run.providerMetadata);
		const stored = previous?.revision ?? null;
		// Progress can advance while a role stays on the same item revision.
		const heartbeat =
			item.recovery &&
			(item.recovery.heartbeatAt ?? 0) >
				(previous?.recovery?.heartbeatAt ?? 0);
		const changed = historyAdvanced(previous, item, !!heartbeat);
		const progress = changed || (heartbeat && !item.attempts?.length);
		// A draft lease can expire without a new item revision. Fill the
		// missing time once for that same wait, preserving newer progress.
		const addSchedule =
			previous?.nextCheckAt == null &&
			item.nextCheckAt != null &&
			(item.state === "checking" || item.state === "reviewing") &&
			previous?.state === item.state &&
			!!item.waitingFor &&
			previous.waitingFor === item.waitingFor &&
			!previous.checkpoint &&
			!item.checkpoint;
		if (
			item.revision === stored &&
			previous &&
			previous.state !== "done" &&
			!previous.unreachable &&
			!options.statusOverride &&
			previous.itemId === item.id &&
			(progress || addSchedule)
		) {
			await tx.codingRun.update({
				where: { id: ref.codingRunId },
				data: {
					providerMetadata: {
						...metadataObject(run.providerMetadata),
						loop: {
							...previous,
							...(addSchedule
								? { nextCheckAt: item.nextCheckAt }
								: {}),
							...(progress && item.recovery
								? { recovery: item.recovery }
								: {}),
							...(changed && item.attempts
								? { attempts: item.attempts }
								: {}),
						},
					} as unknown as Prisma.InputJsonValue,
				},
			});
			return { written: true, status: run.status };
		}
		const newer =
			stored === null ||
			item.revision > stored ||
			(item.revision === stored &&
				(previous?.unreachable === true ||
					(previous?.state === "done" &&
						item.state === "done" &&
						previous.itemId === item.id &&
						run.status === "AWAITING_REVIEW")));
		if (!newer && !options.statusOverride) {
			return { written: false, status: run.status };
		}
		const pr = loopPullRequestFor(
			item,
			run.repositoryOwner,
			run.repositoryName,
		);
		const problem = deliveryProblem(item, Boolean(pr), run.promptText);
		const status =
			options.statusOverride?.status ??
			(problem
				? options.failMissingProof
					? "FAILED"
					: "AWAITING_REVIEW"
				: loopStatusFor(item, Boolean(pr)));
		const metadata = metadataObject(run.providerMetadata);
		await tx.codingRun.update({
			where: { id: ref.codingRunId },
			data: {
				status,
				providerSessionId: item.id,
				externalStatus: item.state,
				// The reason the run waits, or none once it no longer does (an
				// unreachable server or a person's turn that has passed).
				lastError:
					options.statusOverride?.lastError ??
					problem ??
					(status === "AWAITING_REVIEW" &&
					item.state === "needs_human"
						? "The Loop needs a person: resolve it in Fabric Agents"
						: null),
				...(pr
					? {
							pullRequestUrl: pr.url,
							pullRequestNumber: pr.number,
							...(pr.branch
								? { pullRequestBranch: pr.branch }
								: {}),
						}
					: {}),
				// The item's evidence, when this read carried it: a read without
				// it (a submit, a decision, a cancel, an older server) keeps the
				// stored one.
				...(item.evidence !== undefined
					? {
							loopEvidence:
								item.evidence as unknown as Prisma.InputJsonValue,
						}
					: {}),
				providerMetadata: {
					...metadata,
					loop: snapshotFrom(
						item,
						previous,
						Boolean(pr),
					) as unknown as Prisma.InputJsonValue,
				} as Prisma.InputJsonValue,
			},
		});
		return { written: true, status };
	});
	if (result.written && result.status === "COMPLETED") {
		await dispatchCompleted(ref.codingRunId);
	}
	return result;
}

/**
 * The Loop refuses to answer for the item. The run waits for a person in
 * AWAITING_REVIEW, flagged unreachable; the event is written once per
 * transition, under a deterministic id.
 */
export async function markLoopUnreachable(
	ref: LoopRunRef,
	reason: string,
): Promise<void> {
	await db.$transaction(async (tx) => {
		const run = await lockRun(tx, ref.codingRunId);
		if (
			!run ||
			(run.workflowId !== null && run.workflowId !== ref.workflowId) ||
			!LOOP_RUN_ACTIVE_STATUSES.includes(run.status)
		) {
			return;
		}
		const previous = loopSnapshotOf(run.providerMetadata);
		if (!previous || previous.unreachable) {
			return;
		}
		const count = (previous.unreachableCount ?? 0) + 1;
		const metadata = metadataObject(run.providerMetadata);
		await tx.codingRun.update({
			where: { id: ref.codingRunId },
			data: {
				status: "AWAITING_REVIEW",
				lastError:
					"The Loop server no longer answers for this item: check its token and that the Loop is on",
				providerMetadata: {
					...metadata,
					loop: {
						...previous,
						unreachable: true,
						unreachableCount: count,
					},
				} as Prisma.InputJsonValue,
			},
		});
		const id = `loop-unreachable:${ref.codingRunId}:${count}`;
		await tx.codingRunEvent.upsert({
			where: { id },
			create: {
				id,
				codingRunId: ref.codingRunId,
				eventType: "loop_unreachable",
				payloadJson: { message: reason },
			},
			update: {},
		});
	});
}

/**
 * After the Loop refused a cancel because the item finished: the run takes
 * the item's state. True only when that leaves the run finished; a missing
 * item, a failed write or an item still going (merging) is not proof.
 */
export async function reconcileFinishedLoopItem(
	ref: LoopRunRef,
	item: LoopItem | null,
): Promise<boolean> {
	if (!item) {
		return false;
	}
	try {
		const { status } = await applyLoopItem(ref, item);
		return status !== null && !LOOP_RUN_ACTIVE_STATUSES.includes(status);
	} catch (error) {
		console.warn("[loop] reconciling a finished item failed", {
			codingRunId: ref.codingRunId,
			error: error instanceof Error ? error.message : String(error),
		});
		return false;
	}
}
