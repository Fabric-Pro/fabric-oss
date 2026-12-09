import {
	remoteServerConnectionId,
	requireRemoteServerAccess,
} from "../lib/remote-server-access";
/**
 * Cancel Coding Run Procedure
 *
 * AUTHORIZATION: Org-level AGENT_DELETE via middleware, PLUS a project-level
 * STORY_UPDATE check inside the handler (the input has only the run id, so
 * the project-scoped middleware can't gate this — resolve the projectId
 * after loading the run and check manually).
 */

import { ORPCError } from "@orpc/client";
import {
	canEditProject,
	db,
	getCodingRun,
	hasProjectAccess,
	markCodingRunRecoveryRequired,
	updateCodingRunStatus,
} from "@repo/database";
import { getTemporalClient } from "@repo/temporal";
import { z } from "zod";
import {
	Permissions,
	requireInputOrgPermission,
	resolveOrganizationId,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";
import { codingRunWorkflowId } from "../lib/workflow-id";

export const cancelCodingRunProcedure = tenantProtectedProcedure
	.use(requireInputOrgPermission(Permissions.AGENT_DELETE))
	.route({
		method: "POST",
		path: "/coding-runs/{id}/cancel",
		tags: ["CodingRuns"],
		summary: "Cancel an active coding run",
	})
	.input(
		z.object({
			id: z.string(),
			organizationId: z.string().nullable().optional(),
		}),
	)
	.output(
		z.object({
			status: z.string(),
		}),
	)
	.handler(async ({ input, context }) => {
		const { user } = context;
		const organizationId = resolveOrganizationId(
			input.organizationId,
			context.session,
		);

		const run = await getCodingRun(input.id, user.id, organizationId);
		// The read side's rule (`publicCodingRuns`): a run on a project the
		// caller cannot open is not found, whatever their organization role.
		if (!run || !(await hasProjectAccess(run.projectId, user.id))) {
			throw new ORPCError("NOT_FOUND", {
				message: "Coding run not found",
			});
		}

		// Project-level authorization uses the same effective write permission as start.
		// Only callers with STORY_UPDATE
		// on this specific project can cancel runs on it. Middleware above
		// already confirmed AGENT_DELETE at the org level.
		if (!(await canEditProject(run.projectId, user.id))) {
			throw new ORPCError("FORBIDDEN", {
				message: "You don't have permission to manage this coding run",
			});
		}

		const connectionId = remoteServerConnectionId(run.providerMetadata);
		if (connectionId) {
			await requireRemoteServerAccess({
				id: connectionId,
				projectId: run.projectId,
				userId: context.user.id,
				allowDisabled: true,
			});
		}

		// Only cancel if in an active state
		if (
			![
				"QUEUED",
				"STARTING",
				"RUNNING",
				"AWAITING_REVIEW",
				"AWAITING_APPROVAL",
				"PR_OPENED",
			].includes(run.status)
		) {
			throw new ORPCError("BAD_REQUEST", {
				message: `Cannot cancel a coding run with status: ${run.status}`,
			});
		}

		if (run.provider === "LOOP") {
			return cancelLoopRun(run, organizationId ?? null);
		}

		const native =
			run.provider === "BACKGROUND_AGENTS" &&
			(run.providerMetadata as { executionRuntime?: string } | null)
				?.executionRuntime === "fabric-agent-server";
		const workflowId = run.workflowId ?? codingRunWorkflowId(run.id);
		if (native) {
			const temporal = await getTemporalClient();
			const handle = temporal.workflow.getHandle(workflowId);
			let running = false;
			let absent = false;
			try {
				running = (await handle.describe()).status.name === "RUNNING";
			} catch (error) {
				if (
					error instanceof Error &&
					error.name === "WorkflowNotFoundError"
				) {
					absent = true;
				} else {
					throw error;
				}
			}
			if (!run.providerSessionId && absent) {
				await updateCodingRunStatus(run.id, "CANCELLED");
				return { status: "cancelled" };
			}
			let stopFailed = false;
			if (run.providerSessionId) {
				try {
					const { getCodingExecutionProvider } = await import(
						"@repo/temporal/coding-execution"
					);
					await getCodingExecutionProvider(
						run.provider,
						run.providerMetadata,
					).cancelSession(run.providerSessionId);
				} catch {
					stopFailed = true;
				}
			}
			if (running) {
				try {
					await handle.signal("cancelCodingRun");
				} catch (error) {
					if (
						error instanceof Error &&
						error.name === "WorkflowNotFoundError"
					) {
						try {
							running =
								(await handle.describe()).status.name ===
								"RUNNING";
						} catch (descriptionError) {
							if (
								!(descriptionError instanceof Error) ||
								descriptionError.name !==
									"WorkflowNotFoundError"
							) {
								throw descriptionError;
							}
							running = false;
							absent = true;
						}
						if (!run.providerSessionId && absent) {
							await updateCodingRunStatus(run.id, "CANCELLED");
							return { status: "cancelled" };
						}
					} else if (!stopFailed) {
						throw error;
					}
				}
				if (running && !stopFailed) {
					return { status: "cancelling" };
				}
			}
			if (stopFailed || !run.providerSessionId) {
				await markCodingRunRecoveryRequired({
					codingRunId: run.id,
					workflowId: run.workflowId,
					organizationId: organizationId ?? null,
					payload: {
						message:
							"Remote shutdown is unconfirmed. Check the original server for orphaned work, then use Close run after the workflow closes.",
					},
				});
				throw new ORPCError("CONFLICT", {
					message:
						"Remote shutdown is unconfirmed. Check the original server for orphaned work, then use Close run in the run dialog after the workflow closes.",
				});
			}
			await updateCodingRunStatus(run.id, "CANCELLED");
			return { status: "cancelled" };
		}

		// Signal the Temporal workflow to cancel. The workflow id is
		// deterministic, so an empty column only means post-start bookkeeping
		// failed, not that no execution exists: always address the derived id
		// and let Temporal say whether anything is there.
		try {
			const temporal = await getTemporalClient();
			const handle = temporal.workflow.getHandle(workflowId);
			await handle.signal("cancelCodingRun");
		} catch (error) {
			// WorkflowNotFoundError means it's already done — safe to mark cancelled.
			// Any other error (e.g. Temporal unavailable) means the agent may still
			// be running, so surface it rather than silently marking cancelled.
			const isNotFound =
				error instanceof Error &&
				error.name === "WorkflowNotFoundError";
			if (!isNotFound) {
				throw new ORPCError("INTERNAL_SERVER_ERROR", {
					message: `Failed to cancel workflow: ${error instanceof Error ? error.message : "Unknown error"}`,
				});
			}
		}

		await updateCodingRunStatus(run.id, "CANCELLED");

		return { status: "cancelled" };
	});

const UNCONFIRMED_LOOP_CANCEL =
	"The Loop server didn't confirm the cancel. Check the item on the Loop server, then use Close run in the run dialog.";

/**
 * Cancel a Fabric Loop run. While its workflow runs, the workflow does it
 * (it holds the item and the deadline). When the workflow is gone, the item
 * is cancelled here: a confirmed cancel moves the run to CANCELLED from an
 * active status only, a finished item reconciles the run to it, and any
 * other answer (a 404 included) sends the run to recovery, never CANCELLED.
 */
async function cancelLoopRun(
	run: NonNullable<Awaited<ReturnType<typeof getCodingRun>>>,
	organizationId: string | null,
): Promise<{ status: string }> {
	const workflowId = run.workflowId ?? codingRunWorkflowId(run.id);
	const temporal = await getTemporalClient();
	try {
		await temporal.workflow.getHandle(workflowId).signal("cancelCodingRun");
		return { status: "cancelling" };
	} catch (error) {
		if (
			!(error instanceof Error && error.name === "WorkflowNotFoundError")
		) {
			throw new ORPCError("INTERNAL_SERVER_ERROR", {
				message: `Failed to cancel workflow: ${error instanceof Error ? error.message : "Unknown error"}`,
			});
		}
	}

	const {
		getCodingExecutionProvider,
		LOOP_RUN_ACTIVE_STATUSES,
		LoopItemFinished,
		reconcileFinishedLoopItem,
	} = await import("@repo/temporal/coding-execution");
	const cancelGuarded = async () => {
		await db.codingRun.updateMany({
			where: {
				id: run.id,
				workflowId: run.workflowId,
				status: { in: LOOP_RUN_ACTIVE_STATUSES },
			},
			data: { status: "CANCELLED" },
		});
	};
	// No item recorded: a QUEUED run never submitted one. A later run may
	// have submitted before its workflow ended, so the Loop server is checked
	// by hand (recovery).
	if (!run.providerSessionId && run.status === "QUEUED") {
		await cancelGuarded();
		return { status: "cancelled" };
	}
	try {
		if (!run.providerSessionId) {
			throw new Error("No Loop item recorded");
		}
		await getCodingExecutionProvider(
			"LOOP",
			run.providerMetadata,
		).cancelSession(run.providerSessionId);
		await cancelGuarded();
		return { status: "cancelled" };
	} catch (error) {
		if (
			error instanceof LoopItemFinished &&
			(await reconcileFinishedLoopItem(
				{
					codingRunId: run.id,
					workflowId: run.workflowId ?? workflowId,
				},
				error.item,
			))
		) {
			return { status: "finished" };
		}
		await markCodingRunRecoveryRequired({
			codingRunId: run.id,
			workflowId: run.workflowId,
			organizationId,
			payload: { message: UNCONFIRMED_LOOP_CANCEL },
		});
		throw new ORPCError("CONFLICT", { message: UNCONFIRMED_LOOP_CANCEL });
	}
}
