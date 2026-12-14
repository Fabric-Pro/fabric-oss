/**
 * Answer a Fabric Loop run's plan checkpoint: approve, revise or reject.
 *
 * AUTHORIZATION: the run is loaded by id, never through the session's active
 * organization, so an invited project guest who edits the project can answer.
 * Then AGENT_EXECUTE on its project (`assertProjectPermission`, which binds
 * the project's organization), the same `canSteerLoopRun` rule the workflow
 * applies again before it sends, and access to the run's Loop server: a
 * colleague's PRIVATE server is refused.
 *
 * The decision is recorded as a queued event (with the note) and the
 * workflow is signalled with its id only, so no note enters Temporal's
 * history or the audit log.
 */

import { createHash } from "node:crypto";
import { ORPCError } from "@orpc/client";
import {
	canSteerLoopRun,
	db,
	type Prisma,
	recordAuditTx,
} from "@repo/database";
import { getTemporalClient } from "@repo/temporal";
import { READ_ONLY_MODE_ERROR_CODE, READ_ONLY_MODE_MESSAGE } from "@repo/utils";
import { z } from "zod";
import {
	assertProjectPermission,
	Permissions,
	protectedProcedure,
} from "../../../orpc/procedures";
import {
	remoteServerConnectionId,
	requireRemoteServerAccess,
} from "../lib/remote-server-access";
import { codingRunWorkflowId } from "../lib/workflow-id";

/** An answer not sent within this is dropped by the workflow. */
const LOOP_DECISION_TTL_MS = 15 * 60 * 1000;

/** The Loop's own limit on a decision's note. */
const LOOP_NOTE_MAX = 10_000;

export function loopDecisionEventId(runId: string, decisionId: string): string {
	return `loop-decision:${runId}:${decisionId}`;
}

function noteDigest(note: string | undefined): string {
	return createHash("sha256")
		.update(note ?? "")
		.digest("hex");
}

const STALE = "The plan changed or was already answered: read it again.";

export const decideLoopCheckpointProcedure = protectedProcedure
	.route({
		method: "POST",
		path: "/coding-runs/{id}/loop-decision",
		tags: ["CodingRuns"],
		summary: "Approve, revise or reject a Fabric Loop run's plan",
	})
	.input(
		z
			.object({
				id: z.string().min(1).max(200),
				checkpointId: z.string().min(1).max(200),
				decision: z.enum(["approve", "revise", "reject"]),
				note: z.string().trim().max(LOOP_NOTE_MAX).optional(),
				decisionId: z.string().uuid(),
			})
			.refine((v) => v.decision !== "revise" || Boolean(v.note), {
				message: "Say what to change in the plan.",
				path: ["note"],
			}),
	)
	.output(
		z.object({
			decisionId: z.string(),
			state: z.enum(["queued", "sent", "stale", "refused", "expired"]),
		}),
	)
	.handler(async ({ input, context }) => {
		const { user } = context;
		const run = await db.codingRun.findUnique({
			where: { id: input.id },
			select: {
				id: true,
				provider: true,
				projectId: true,
				organizationId: true,
				workflowId: true,
				providerMetadata: true,
			},
		});
		if (!run || run.provider !== "LOOP") {
			throw new ORPCError("NOT_FOUND", {
				message: "Coding run not found",
			});
		}
		const authorized = await assertProjectPermission(
			run.projectId,
			user.id,
			Permissions.AGENT_EXECUTE,
			{ user, session: context.session },
		);
		if (
			!run.organizationId ||
			run.organizationId !== authorized.organizationId
		) {
			throw new ORPCError("NOT_FOUND", {
				message: "Coding run not found",
			});
		}
		const access = await canSteerLoopRun(
			run.projectId,
			user.id,
			run.organizationId,
		);
		if (!access.ok) {
			throw access.reason === "read-only"
				? new ORPCError("CONFLICT", {
						message: READ_ONLY_MODE_MESSAGE,
						data: { errorCode: READ_ONLY_MODE_ERROR_CODE },
					})
				: new ORPCError("FORBIDDEN", {
						message: "You can't answer for this run.",
					});
		}
		const connectionId = remoteServerConnectionId(run.providerMetadata);
		if (!connectionId) {
			throw new ORPCError("CONFLICT", {
				message: "This run has no Loop server.",
			});
		}
		await requireRemoteServerAccess({
			id: connectionId,
			projectId: run.projectId,
			userId: user.id,
		});

		const organizationId = run.organizationId;
		const eventId = loopDecisionEventId(run.id, input.decisionId);
		const digest = noteDigest(input.note);
		const result = await db.$transaction(async (tx) => {
			await tx.$queryRaw`SELECT "id" FROM "coding_run" WHERE "id" = ${run.id} FOR UPDATE`;

			const existing = await tx.codingRunEvent.findFirst({
				where: { id: eventId, codingRunId: run.id },
			});
			if (existing) {
				const payload = existing.payloadJson as Record<string, unknown>;
				if (
					payload.actorId !== user.id ||
					payload.checkpoint !== input.checkpointId ||
					payload.decision !== input.decision ||
					payload.noteDigest !== digest
				) {
					throw new ORPCError("CONFLICT", {
						message:
							"This answer's id is already used for another answer.",
					});
				}
				return { state: payload.state as string, created: false };
			}

			const current = await tx.codingRun.findUnique({
				where: { id: run.id },
				select: { status: true, providerMetadata: true },
			});
			const loop = (
				current?.providerMetadata as { loop?: unknown } | null
			)?.loop as { checkpoint?: { id?: string } | null } | undefined;
			if (
				current?.status !== "AWAITING_APPROVAL" ||
				loop?.checkpoint?.id !== input.checkpointId
			) {
				throw new ORPCError("CONFLICT", {
					message: STALE,
					data: { code: "CHECKPOINT_STALE" },
				});
			}

			// One answer at a time for a checkpoint: one queued or sent blocks
			// another; one that ended otherwise doesn't.
			const pending = await tx.codingRunEvent.findMany({
				where: { codingRunId: run.id, eventType: "loop_decision" },
				select: { payloadJson: true },
			});
			if (
				pending.some((event) => {
					const payload = event.payloadJson as Record<
						string,
						unknown
					>;
					const fresh =
						Date.now() -
							Date.parse(String(payload.createdAt ?? "")) <=
						LOOP_DECISION_TTL_MS;
					return (
						payload.checkpoint === input.checkpointId &&
						(payload.state === "sent" ||
							(payload.state === "queued" && fresh))
					);
				})
			) {
				throw new ORPCError("CONFLICT", {
					message: "This plan has already been answered.",
					data: { code: "CHECKPOINT_STALE" },
				});
			}

			await tx.codingRunEvent.create({
				data: {
					id: eventId,
					codingRunId: run.id,
					eventType: "loop_decision",
					payloadJson: {
						state: "queued",
						checkpoint: input.checkpointId,
						decision: input.decision,
						...(input.note ? { note: input.note } : {}),
						noteDigest: digest,
						actorId: user.id,
						createdAt: new Date().toISOString(),
					} as Prisma.InputJsonValue,
				},
			});
			await recordAuditTx(tx, {
				action: "weave.session.plan_decided",
				category: "weave",
				actor: {
					type: "user",
					userId: user.id,
					emailSnapshot: user.email,
					nameSnapshot: user.name,
				},
				organizationId,
				projectId: run.projectId,
				resource: { type: "coding_run", id: run.id },
				metadata: {
					decision: input.decision,
					checkpointId: input.checkpointId,
					runId: run.id,
				},
			});
			return { state: "queued", created: true };
		});

		if (result.state === "queued") {
			// Signalled again on a retry of a queued answer: the workflow
			// takes each id once.
			try {
				const temporal = await getTemporalClient();
				await temporal.workflow
					.getHandle(run.workflowId ?? codingRunWorkflowId(run.id))
					.signal("loopDecision", { decisionId: input.decisionId });
			} catch (error) {
				if (
					error instanceof Error &&
					error.name === "WorkflowNotFoundError"
				) {
					// Nothing will send it: settle it, if it is still queued.
					await db.codingRunEvent.updateMany({
						where: {
							id: eventId,
							codingRunId: run.id,
							payloadJson: { path: ["state"], equals: "queued" },
						},
						data: {
							payloadJson: {
								state: "refused",
								checkpoint: input.checkpointId,
								decision: input.decision,
								noteDigest: digest,
								actorId: user.id,
								createdAt: new Date().toISOString(),
								reason: "The run isn't running any more.",
							},
						},
					});
					throw new ORPCError("CONFLICT", {
						message: "The run isn't running any more. Reload it.",
					});
				}
				// Still queued: sending the same answer again signals again.
				throw new ORPCError("SERVICE_UNAVAILABLE", {
					message:
						"The answer couldn't reach the run yet. Try again.",
				});
			}
		}
		return {
			decisionId: input.decisionId,
			state: result.state as
				| "queued"
				| "sent"
				| "stale"
				| "refused"
				| "expired",
		};
	});
