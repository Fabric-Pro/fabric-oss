/**
 * Fabric Loop coding-run activities (provider LOOP, `loopCodingRunWorkflow`).
 *
 * A LOOP run is one Loop item on the project's Fabric Loop server. These
 * activities submit it, read it, answer its plan checkpoint and cancel it.
 * Each writes the item to the run itself and returns only a small summary,
 * so no Loop text (plan, criteria, notes) enters Temporal's history.
 */

import {
	canSteerLoopRun,
	db,
	type LoopServerTarget,
	markCodingRunRecoveryRequired,
	type Prisma,
} from "@repo/database";
import type { CodingRunStatus } from "@repo/database/prisma/generated/client";
import { ApplicationFailure } from "@temporalio/activity";
import { isFabricLoopProviderEnabled } from "../../lib/coding-execution/bridge-rollout";
import {
	isLoopRefusal,
	isRetryableLoopError,
	LoopClient,
	type LoopDecision,
	type LoopItem,
	loopSubmissionRefusal,
	loopSubmitSnapshot,
} from "../../lib/coding-execution/loop-client";
import { loopContextSources } from "../../lib/coding-execution/loop-context";
import { buildLoopRequest } from "../../lib/coding-execution/loop-request";
import {
	applyLoopItem,
	LOOP_RUN_ACTIVE_STATUSES,
	type LoopRunRef,
	loopSnapshotOf,
	markLoopUnreachable,
	metadataObject,
} from "../../lib/coding-execution/loop-run-state";
import { storyUrlFor } from "../../lib/coding-execution/loop-story-url";

export {
	applyLoopItem,
	LOOP_RUN_ACTIVE_STATUSES,
	type LoopRunRef,
	type LoopSnapshot,
	loopPullRequestFor,
	loopSnapshotOf,
	loopStatusFor,
	markLoopUnreachable,
} from "../../lib/coding-execution/loop-run-state";

/** A decision older than this is not sent: the person may have moved on. */
export const LOOP_DECISION_TTL_MS = 15 * 60 * 1000;

/** What the workflow sees of an item. Never the item's text. */
export interface LoopItemSummary {
	itemId: string;
	state: LoopItem["state"];
	revision: number;
	checkpointId: string | null;
	hasPr: boolean;
	terminal: boolean;
	deliveryPending?: boolean;
	/** The Loop refused to answer for the item (token, 404, credential). */
	unreachable?: boolean;
}

// -- Helpers --

type RunRow = NonNullable<Awaited<ReturnType<typeof loadRun>>>;

async function loadRun(codingRunId: string) {
	return db.codingRun.findUnique({
		where: { id: codingRunId },
		select: {
			id: true,
			status: true,
			provider: true,
			projectId: true,
			storyId: true,
			storyTaskId: true,
			userId: true,
			organizationId: true,
			workflowId: true,
			repositoryOwner: true,
			repositoryName: true,
			providerSessionId: true,
			promptText: true,
			providerMetadata: true,
		},
	});
}

async function requireRun(codingRunId: string): Promise<RunRow> {
	const run = await loadRun(codingRunId);
	if (!run || run.provider !== "LOOP" || !run.organizationId) {
		throw ApplicationFailure.nonRetryable(
			"This is not a Fabric Loop run",
			"LoopRunInvalid",
		);
	}
	return run;
}

/** The run's pinned Loop server, checked for shape. */
export function loopTargetOf(run: {
	providerMetadata: unknown;
	projectId: string;
	organizationId: string | null;
	userId: string;
}): LoopServerTarget {
	const target = metadataObject(
		metadataObject(run.providerMetadata).executionTarget,
	);
	if (
		target.kind !== "FABRIC_LOOP" ||
		typeof target.connectionId !== "string" ||
		typeof target.url !== "string" ||
		target.projectId !== run.projectId ||
		!run.organizationId ||
		target.organizationId !== run.organizationId ||
		target.userId !== run.userId
	) {
		throw ApplicationFailure.nonRetryable(
			"This run has no pinned Loop server; reconcile it before continuing",
			"LoopRunInvalid",
		);
	}
	return {
		kind: "FABRIC_LOOP",
		connectionId: target.connectionId,
		url: target.url,
		projectId: run.projectId,
		organizationId: run.organizationId,
		userId: run.userId,
		...(typeof target.name === "string" ? { name: target.name } : {}),
	};
}

// A failed detail lookup cannot undo an already acknowledged submit or decision.
// Keep the receipt and let the workflow request missing evidence on its own timer.
async function terminalDetails(
	client: LoopClient,
	receipt: LoopItem,
): Promise<LoopItem> {
	try {
		const detail = await client.read(receipt.id);
		if (
			detail.id === receipt.id &&
			detail.state === "done" &&
			detail.revision >= receipt.revision
		) {
			return detail;
		}
	} catch {
		/* preserve the acknowledgement */
	}
	return receipt;
}

async function applyAndSummarize(
	ref: LoopRunRef,
	item: LoopItem,
): Promise<LoopItemSummary> {
	// Older workflows cannot schedule proof retries. Close the row atomically
	// if the full terminal response lacks proof instead of orphaning an active run.
	const { status } = await applyLoopItem(ref, item, {
		failMissingProof: !ref.proofRetries,
	});
	return {
		itemId: item.id,
		state: item.state,
		revision: item.revision,
		checkpointId: item.checkpoint?.id ?? null,
		hasPr: Boolean(item.pullRequest),
		terminal: item.state === "done" || item.state === "cancelled",
		...(item.state === "done" && status !== "COMPLETED"
			? { deliveryPending: true }
			: {}),
	};
}

async function guardedStatus(
	ref: LoopRunRef,
	status: CodingRunStatus,
	lastError?: string,
): Promise<boolean> {
	const updated = await db.codingRun.updateMany({
		where: {
			id: ref.codingRunId,
			OR: [{ workflowId: ref.workflowId }, { workflowId: null }],
			status: { in: LOOP_RUN_ACTIVE_STATUSES },
		},
		data: {
			status,
			...(lastError ? { lastError } : {}),
		},
	});
	return updated.count === 1;
}

async function upsertEvent(
	codingRunId: string,
	id: string,
	eventType: string,
	payload: Record<string, unknown>,
) {
	await db.codingRunEvent.upsert({
		where: { id },
		create: {
			id,
			codingRunId,
			eventType,
			payloadJson: payload as Prisma.InputJsonValue,
		},
		update: {},
	});
}

function failureMessage(error: unknown): string {
	return error instanceof Error ? error.message : "The Loop server failed";
}

/** Retryable errors go back to Temporal; everything else is final. */
function rethrow(error: unknown): never {
	if (isRetryableLoopError(error)) {
		throw error;
	}
	throw ApplicationFailure.nonRetryable(
		failureMessage(error),
		error instanceof Error ? error.name : "LoopError",
	);
}

// -- Activities --

/**
 * Submit the run's item. Rechecks the flag, the project, the starter's
 * access, the connection and the Loop's capabilities first. The Loop's
 * idempotency key (the run's id) makes a retry after a lost answer return
 * the same item.
 */
export async function submitLoopItem(
	ref: LoopRunRef & { gates: "plan"[] },
): Promise<LoopItemSummary> {
	if (!isFabricLoopProviderEnabled()) {
		throw ApplicationFailure.nonRetryable(
			"Fabric Loop runs are turned off on this deployment",
			"LoopDisabled",
		);
	}
	const run = await requireRun(ref.codingRunId);
	// A lost activity response can be retried after the run was atomically
	// completed. Return that durable result without dispatching another item.
	const saved = loopSnapshotOf(run.providerMetadata);
	if (
		run.status === "COMPLETED" &&
		run.workflowId === ref.workflowId &&
		saved?.state === "done" &&
		saved.itemId === run.providerSessionId
	) {
		return {
			itemId: saved.itemId,
			state: "done",
			revision: saved.revision ?? 0,
			checkpointId: null,
			hasPr: Boolean(saved.head),
			terminal: true,
		};
	}
	const organizationId = run.organizationId as string;
	const access = await canSteerLoopRun(
		run.projectId,
		run.userId,
		organizationId,
	);
	if (!access.ok) {
		throw ApplicationFailure.nonRetryable(
			access.reason === "read-only"
				? "This project is read-only"
				: "The run's starter can no longer run agents on this project",
			"LoopAccessDenied",
		);
	}
	if (!run.repositoryOwner || !run.repositoryName) {
		throw ApplicationFailure.nonRetryable(
			"This run has no repository",
			"LoopRunInvalid",
		);
	}
	const story = await db.userStory.findFirst({
		where: {
			id: run.storyId,
			projectId: run.projectId,
			project: { organizationId },
		},
		select: {
			identifier: true,
			title: true,
			description: true,
			acceptanceCriteria: true,
			tasks: {
				where: { isCompleted: false },
				orderBy: { order: "asc" },
				select: {
					id: true,
					identifier: true,
					title: true,
					description: true,
				},
			},
		},
	});
	if (!story) {
		throw ApplicationFailure.nonRetryable(
			"Story not found",
			"LoopRunInvalid",
		);
	}
	const request =
		run.promptText === null
			? buildLoopRequest(story, {
					codingRunId: run.id,
					storyId: run.storyId,
					projectId: run.projectId,
					storyTaskId: run.storyTaskId,
					repositoryOwner: run.repositoryOwner,
					repositoryName: run.repositoryName,
					gates: ref.gates,
					// The story in Fabric, for the item's page; only an HTTPS address is
					// sent (loopExternalUrl drops anything else, such as local dev).
					runUrl: await storyUrlFor(
						organizationId,
						run.projectId,
						run.storyId,
					),
				})
			: null;
	if (request && !request.ok) {
		throw ApplicationFailure.nonRetryable(
			request.reason,
			"LoopRequestInvalid",
		);
	}

	try {
		const client = await LoopClient.forTarget(loopTargetOf(run), {
			requireActive: true,
		});
		const status = await client.status();
		const refusal = loopSubmissionRefusal(status);
		if (refusal) {
			throw ApplicationFailure.nonRetryable(
				refusal,
				"LoopServerUnsuitable",
			);
		}
		// First writer owns this idempotency key. On a retry, even after the story
		// changed, send exactly the saved body. No story text enters workflow history.
		if (request) {
			await db.codingRun.updateMany({
				where: {
					id: run.id,
					organizationId,
					projectId: run.projectId,
					provider: "LOOP",
					promptText: null,
					status: { in: LOOP_RUN_ACTIVE_STATUSES },
				},
				data: { promptText: JSON.stringify(request.body) },
			});
		}
		const pinned = await requireRun(run.id);
		const body = loopSubmitSnapshot.parse(
			JSON.parse(pinned.promptText ?? "null"),
		);
		if (
			(body.contextSnapshot &&
				(body.contextSnapshot.projectId !== run.projectId ||
					body.contextSnapshot.storyId !== run.storyId)) ||
			body.external.runId !== run.id ||
			body.external.projectId !== run.projectId ||
			body.external.storyId !== run.storyId ||
			body.repo !==
				`${run.repositoryOwner}/${run.repositoryName}`.toLowerCase() ||
			body.gates.join() !== ref.gates.join() ||
			pinned.organizationId !== organizationId ||
			!LOOP_RUN_ACTIVE_STATUSES.includes(pinned.status) ||
			(pinned.workflowId && pinned.workflowId !== ref.workflowId)
		) {
			throw ApplicationFailure.nonRetryable(
				"The original Loop submission no longer matches this run.",
				"LoopRunInvalid",
			);
		}
		if (body.contextSnapshot) {
			if (status.capabilities.contextSnapshot !== 1) {
				throw ApplicationFailure.nonRetryable(
					"Update Fabric Agents to send project references.",
					"LoopServerUnsuitable",
				);
			}
			const allowed = await loopContextSources(
				run.projectId,
				run.storyId,
				organizationId,
				run.userId,
			);
			if (
				body.contextSnapshot.sources.some(
					(s) =>
						!allowed?.some(
							(current) =>
								current.ref === s.ref &&
								current.kind === s.kind &&
								current.text === s.text,
						),
				)
			) {
				throw ApplicationFailure.nonRetryable(
					"Project references or access have changed. Review project references again.",
					"LoopAccessDenied",
				);
			}
		}
		const submitted = await client.submit(body, run.id);
		const item =
			submitted.state === "done"
				? await terminalDetails(client, submitted)
				: submitted;
		await db.codingRun.updateMany({
			where: { id: run.id, providerSessionId: null },
			data: { providerSessionId: item.id },
		});
		await upsertEvent(run.id, `loop-submit:${run.id}`, "loop_submitted", {
			itemId: item.id,
		});
		return await applyAndSummarize(ref, item);
	} catch (error) {
		if (error instanceof ApplicationFailure) {
			throw error;
		}
		rethrow(error);
	}
}

/**
 * Read the item and write it to the run. A read the Loop refuses marks the
 * run unreachable (the item may still be building) and returns
 * `unreachable`; retryable errors go back to Temporal.
 */
export async function readLoopItem(
	ref: LoopRunRef,
): Promise<LoopItemSummary | { unreachable: true }> {
	const run = await requireRun(ref.codingRunId);
	if (!run.providerSessionId) {
		throw ApplicationFailure.nonRetryable(
			"This run has no Loop item",
			"LoopRunInvalid",
		);
	}
	try {
		const client = await LoopClient.forTarget(loopTargetOf(run));
		const item = await client.read(run.providerSessionId);
		return await applyAndSummarize(ref, item);
	} catch (error) {
		if (isLoopRefusal(error)) {
			await markLoopUnreachable(ref, failureMessage(error));
			return { unreachable: true };
		}
		if (error instanceof ApplicationFailure) {
			throw error;
		}
		rethrow(error);
	}
}

export type LoopDecisionOutcome = "sent" | "stale" | "refused" | "expired";

interface DecisionPayload {
	state: "queued" | LoopDecisionOutcome;
	checkpoint: string;
	decision: LoopDecision;
	note?: string;
	actorId: string;
	createdAt: string;
	reason?: string;
}

export function loopDecisionEventId(
	codingRunId: string,
	decisionId: string,
): string {
	return `loop-decision:${codingRunId}:${decisionId}`;
}

/** Record a decision's outcome once; a settled decision is never changed. */
export async function settleLoopDecision(input: {
	codingRunId: string;
	decisionId: string;
	outcome: LoopDecisionOutcome;
	reason?: string;
}): Promise<LoopDecisionOutcome> {
	const id = loopDecisionEventId(input.codingRunId, input.decisionId);
	return db.$transaction(async (tx) => {
		await tx.$queryRaw`SELECT "id" FROM "coding_run_event" WHERE "id" = ${id} FOR UPDATE`;
		const event = await tx.codingRunEvent.findFirst({
			where: { id, codingRunId: input.codingRunId },
		});
		const payload = metadataObject(event?.payloadJson) as unknown as
			| DecisionPayload
			| Record<string, never>;
		if (!event || !("state" in payload)) {
			return "refused";
		}
		if (payload.state !== "queued") {
			return payload.state;
		}
		await tx.codingRunEvent.update({
			where: { id },
			data: {
				payloadJson: {
					...payload,
					state: input.outcome,
					...(input.reason ? { reason: input.reason } : {}),
					settledAt: new Date().toISOString(),
				} as Prisma.InputJsonValue,
			},
		});
		return input.outcome;
	});
}

/**
 * Send a person's answer at the item's checkpoint. Idempotent: a settled
 * decision returns its outcome and sends nothing. Every failure but a
 * retryable one settles the decision here; when the retries of a retryable
 * one run out, the workflow settles it.
 */
export async function answerLoopCheckpoint(
	ref: LoopRunRef & { decisionId: string },
): Promise<{ outcome: LoopDecisionOutcome; summary?: LoopItemSummary }> {
	const run = await requireRun(ref.codingRunId);
	const id = loopDecisionEventId(run.id, ref.decisionId);
	const event = await db.codingRunEvent.findFirst({
		where: { id, codingRunId: run.id, eventType: "loop_decision" },
	});
	const payload = metadataObject(
		event?.payloadJson,
	) as Partial<DecisionPayload>;
	if (!event || !payload.state || !payload.checkpoint || !payload.decision) {
		return { outcome: "refused" };
	}
	if (payload.state !== "queued") {
		return { outcome: payload.state };
	}
	const settle = (outcome: LoopDecisionOutcome, reason?: string) =>
		settleLoopDecision({
			codingRunId: run.id,
			decisionId: ref.decisionId,
			outcome,
			reason,
		});

	// An unreadable time is treated as too old (never sent unbounded).
	const createdAtMs = Date.parse(payload.createdAt ?? "");
	if (
		!Number.isFinite(createdAtMs) ||
		Date.now() - createdAtMs > LOOP_DECISION_TTL_MS
	) {
		return {
			outcome: await settle(
				"expired",
				"The answer was not sent in time; send it again",
			),
		};
	}
	if (!run.providerSessionId) {
		return {
			outcome: await settle("refused", "The run has no Loop item yet"),
		};
	}
	if (
		payload.decision === "approve" &&
		run.promptText !== null &&
		!loopSnapshotOf(run.providerMetadata)?.criteria?.length
	) {
		return {
			outcome: await settle(
				"refused",
				"The plan is unreadable. Request a revised plan before approving.",
			),
		};
	}
	const actorId = payload.actorId ?? "";
	const target = loopTargetOf(run);
	const access = await canSteerLoopRun(
		run.projectId,
		actorId,
		target.organizationId,
	);
	const server = await db.projectRemoteAgentServer.findFirst({
		where: { id: target.connectionId, projectId: run.projectId },
		select: { scope: true, userId: true },
	});
	if (
		!access.ok ||
		!server ||
		(server.scope !== "TEAM" && server.userId !== actorId)
	) {
		return {
			outcome: await settle(
				"refused",
				"You can no longer answer for this run",
			),
		};
	}

	try {
		const client = await LoopClient.forTarget(target, {
			requireActive: true,
		});
		const result = await client.decide(
			run.providerSessionId,
			payload.checkpoint,
			payload.decision,
			payload.note,
		);
		if (result.outcome === "sent") {
			const outcome = await settle("sent");
			const summary = await applyAndSummarize(
				ref,
				result.item.state === "done"
					? await terminalDetails(client, result.item)
					: result.item,
			);
			return {
				outcome,
				summary,
			};
		}
		if (result.outcome === "stale") {
			const outcome = await settle(
				"stale",
				"The plan changed: read the new one",
			);
			const item = await client
				.read(run.providerSessionId)
				.catch(() => null);
			return {
				outcome,
				...(item
					? { summary: await applyAndSummarize(ref, item) }
					: {}),
			};
		}
		return { outcome: await settle("refused", result.reason) };
	} catch (error) {
		if (isRetryableLoopError(error)) {
			throw error;
		}
		return { outcome: await settle("refused", failureMessage(error)) };
	}
}

export type LoopCancelOutcome =
	| { status: "CANCELLED" }
	| { status: "FAILED"; lastError: string };

/**
 * Cancel the item and give the run the caller's outcome. A cancel that can't
 * be confirmed sends the run to recovery, never to a terminal status: the
 * item may still be building, and the active-run index must keep a second
 * run from starting.
 */
export async function cancelLoopItem(
	ref: LoopRunRef & { outcome: LoopCancelOutcome },
): Promise<{
	result: "no-item" | "cancelled" | "refused" | "unknown";
	summary?: LoopItemSummary;
}> {
	const run = await requireRun(ref.codingRunId);
	const lastError =
		ref.outcome.status === "FAILED" ? ref.outcome.lastError : undefined;
	if (!run.providerSessionId) {
		await guardedStatus(ref, ref.outcome.status, lastError);
		return { result: "no-item" };
	}
	try {
		const client = await LoopClient.forTarget(loopTargetOf(run));
		const result = await client.cancel(run.providerSessionId);
		if (result.outcome === "cancelled") {
			if (result.item) {
				await applyLoopItem(ref, result.item, {
					statusOverride: { status: ref.outcome.status, lastError },
				});
			}
			await guardedStatus(ref, ref.outcome.status, lastError);
			if (!result.stopped) {
				await upsertEvent(
					run.id,
					`loop-cancellation-pending:${run.id}`,
					"cancellation_pending",
					{
						message:
							"Cancelled; its last step may still be ending on the server",
					},
				);
			}
			return { result: "cancelled" };
		}
		const item = await client.read(run.providerSessionId);
		const summary = await applyAndSummarize(ref, item);
		if (!summary.terminal) {
			await upsertEvent(
				run.id,
				`loop-cancel-refused:${run.id}:${item.revision}`,
				"loop_cancel_refused",
				{
					message:
						"The Loop is finishing this item and can't cancel it now",
				},
			);
		}
		return { result: "refused", summary };
	} catch (error) {
		if (isRetryableLoopError(error)) {
			throw error;
		}
		await recordLoopCancellationUnknown(ref, failureMessage(error));
		return { result: "unknown" };
	}
}

/** The cancel couldn't be confirmed: the run waits in recovery. */
export async function recordLoopCancellationUnknown(
	ref: LoopRunRef,
	message: string,
): Promise<void> {
	const run = await loadRun(ref.codingRunId);
	await markCodingRunRecoveryRequired({
		codingRunId: ref.codingRunId,
		workflowId: ref.workflowId,
		organizationId: run?.organizationId ?? null,
		eventType: "cancellation_unknown",
		payload: {
			message: `The Loop server didn't confirm the cancel (${message}); check the item there, then close this run`,
		},
	});
}

/** A read that failed after its retries: logged, the watch goes on. */
export async function recordLoopPollError(
	ref: LoopRunRef & { n: number; message: string },
): Promise<void> {
	await upsertEvent(
		ref.codingRunId,
		`loop-poll-error:${ref.codingRunId}:${ref.n}`,
		"poll_error",
		{ message: ref.message.slice(0, 500) },
	);
}

/** Start the run: STARTING, if it is still queued. */
export async function markLoopRunStarting(ref: LoopRunRef): Promise<void> {
	await db.codingRun.updateMany({
		where: {
			id: ref.codingRunId,
			OR: [{ workflowId: ref.workflowId }, { workflowId: null }],
			status: "QUEUED",
		},
		data: { status: "STARTING", startedAt: new Date() },
	});
}

/** A submit that failed for good: the run fails with the reason. */
export async function failLoopRun(
	ref: LoopRunRef & { lastError: string },
): Promise<void> {
	await guardedStatus(ref, "FAILED", ref.lastError.slice(0, 1000));
}
