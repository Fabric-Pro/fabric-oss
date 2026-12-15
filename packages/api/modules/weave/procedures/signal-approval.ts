/**
 * Signal Approval Procedure
 *
 * Sends an approval/rejection signal to the Fabric Loom workflow
 * for a weave execution checkpoint.
 */

import { ORPCError } from "@orpc/server";
import { db } from "@repo/database";
import {
	type ApprovalReceipt,
	getTemporalClient,
	type PendingApprovalInfo,
} from "@repo/temporal";
import {
	orchestratorAutoApproveAllSignal,
	orchestratorRetryFromStepSignal,
	orchestratorRevokeAutoApproveSignal,
} from "@repo/temporal/workflows";
import { z } from "zod";
import { recordAuditFromRequest } from "../../../lib/audit";
import {
	assertProjectPermission,
	Permissions,
	protectedProcedure,
} from "../../../orpc/procedures";
import { assertRowInAuthorizedOrganization } from "../lib/plan-organization";
import { resolveWeaveHandle } from "../lib/temporal-handle";

const SignalApprovalInputSchema = z.object({
	executionId: z.string(),
	organizationId: z.string().nullable().optional(),
	approvalId: z.string().min(1).max(300).optional(),
	approved: z.boolean(),
	feedback: z.string().max(10_000).optional(),
	// Accepted for UI compatibility but looked up from DB for security
	workflowId: z.string().optional(),
	runId: z.string().optional(),
});

export const signalApprovalProcedure = protectedProcedure
	.route({
		method: "POST",
		path: "/weave/executions/:executionId/signal",
		tags: ["Weave"],
		summary: "Signal approval for checkpoint",
	})
	.input(SignalApprovalInputSchema)
	.handler(async ({ input, context }) => {
		const userId = context.user.id;
		const execution = await db.weaveExecution.findFirst({
			where: {
				id: input.executionId,
				userId,
			},
		});

		if (!execution) {
			throw new ORPCError("NOT_FOUND", {
				message: "Execution not found or access denied",
			});
		}

		// Object-level, and the same decision the middleware makes for a
		// procedure whose input names the project. This one names an execution, so
		// the project is only known here.
		const authorized = await assertProjectPermission(
			execution.projectId,
			userId,
			Permissions.AGENT_UPDATE,
			{ user: context.user, session: context.session },
		);
		// The row's stored organization must be its project's — see
		// `lib/plan-organization.ts`.
		assertRowInAuthorizedOrganization(
			input.organizationId,
			execution,
			authorized,
		);
		const organizationId = authorized.organizationId;

		if (execution.status !== "CHECKPOINT") {
			throw new ORPCError("BAD_REQUEST", {
				message: `Cannot signal execution in status: ${execution.status}`,
			});
		}

		let acknowledged = false;
		try {
			const temporal = await getTemporalClient();
			const handle = resolveWeaveHandle(temporal, execution);

			const pending = await handle.query<PendingApprovalInfo | null>(
				"pendingApproval",
			);
			if (
				!organizationId ||
				!pending ||
				(input.approvalId !== undefined &&
					pending.approvalId !== input.approvalId)
			) {
				throw new ORPCError("CONFLICT", {
					message:
						"This checkpoint is no longer available. Refresh the execution.",
				});
			}
			const description = await handle.describe();
			if (description.memo?.approvalProtocol !== 2) {
				await handle.signal("approval", {
					approvalId: pending.approvalId,
					approved: input.approved,
					feedback: input.feedback,
					decidedBy: userId,
				});
			} else {
				if (
					!input.approvalId ||
					!pending.requestId ||
					!pending.runId ||
					pending.runId !== description.runId
				) {
					throw new ORPCError("CONFLICT", {
						message:
							"This checkpoint is no longer available. Refresh the execution.",
					});
				}
				const receipt = await temporal.workflow
					.getHandle(execution.workflowId, pending.runId)
					.executeUpdate<ApprovalReceipt, [unknown]>(
						"decideApproval",
						{
							args: [
								{
									approvalId: input.approvalId,
									requestId: pending.requestId,
									runId: pending.runId,
									organizationId,
									decidedBy: userId,
									approved: input.approved,
									feedback: input.feedback,
								},
							],
						},
					);

				if (!receipt.accepted) {
					throw new ORPCError("CONFLICT", {
						message: `Checkpoint ${receipt.reason}`,
					});
				}
				acknowledged = true;
			}
		} catch (error) {
			if (error instanceof ORPCError) {
				throw error;
			}
			throw new ORPCError("INTERNAL_SERVER_ERROR", {
				message:
					"The checkpoint decision could not be confirmed. Refresh the execution before trying again.",
			});
		}

		await recordAuditFromRequest(context, {
			action: "org.chat_approval.decided",
			organizationId,
			resource: { type: "chat_run", id: execution.workflowId },
			metadata: {
				approvalId: input.approvalId,
				approved: input.approved,
			},
		});
		return {
			success: true,
			message: `${acknowledged ? "Decision accepted" : "Signal sent"}: ${input.approved ? "approved" : "rejected"}`,
		};
	});

const AutoApproveAllInputSchema = z.object({
	executionId: z.string(),
	organizationId: z.string().nullable().optional(),
});

export const autoApproveAllProcedure = protectedProcedure
	.route({
		method: "POST",
		path: "/weave/executions/:executionId/auto-approve",
		tags: ["Weave"],
		summary: "Auto-approve all checkpoints for this execution",
	})
	.input(AutoApproveAllInputSchema)
	.handler(async ({ input, context }) => {
		const userId = context.user.id;
		const execution = await db.weaveExecution.findFirst({
			where: {
				id: input.executionId,
				userId,
			},
		});

		if (!execution) {
			throw new ORPCError("NOT_FOUND", {
				message: "Execution not found or access denied",
			});
		}

		// Object-level, and the same decision the middleware makes for a
		// procedure whose input names the project. This one names an execution, so
		// the project is only known here.
		const authorized = await assertProjectPermission(
			execution.projectId,
			userId,
			Permissions.AGENT_UPDATE,
			{ user: context.user, session: context.session },
		);
		// The row's stored organization must be its project's — see
		// `lib/plan-organization.ts`.
		assertRowInAuthorizedOrganization(
			input.organizationId,
			execution,
			authorized,
		);

		const activeStatuses = ["RUNNING", "PAUSED", "CHECKPOINT"];
		if (!activeStatuses.includes(execution.status)) {
			throw new ORPCError("BAD_REQUEST", {
				message: `Cannot auto-approve execution in status: ${execution.status}`,
			});
		}

		try {
			const temporal = await getTemporalClient();
			const handle = resolveWeaveHandle(temporal, execution);

			await handle.signal(orchestratorAutoApproveAllSignal);
		} catch (error) {
			throw new ORPCError("INTERNAL_SERVER_ERROR", {
				message: `Failed to signal workflow: ${error instanceof Error ? error.message : "Workflow may have already completed"}`,
			});
		}

		return { success: true, message: "Auto-approve-all enabled" };
	});

const RevokeAutoApproveInputSchema = z.object({
	executionId: z.string(),
	organizationId: z.string().nullable().optional(),
});

export const revokeAutoApproveProcedure = protectedProcedure
	.route({
		method: "POST",
		path: "/weave/executions/:executionId/revoke-auto-approve",
		tags: ["Weave"],
		summary:
			"Revoke auto-approve, restoring human review for future checkpoints",
	})
	.input(RevokeAutoApproveInputSchema)
	.handler(async ({ input, context }) => {
		const userId = context.user.id;
		const execution = await db.weaveExecution.findFirst({
			where: {
				id: input.executionId,
				userId,
			},
		});

		if (!execution) {
			throw new ORPCError("NOT_FOUND", {
				message: "Execution not found or access denied",
			});
		}

		// Object-level, and the same decision the middleware makes for a
		// procedure whose input names the project. This one names an execution, so
		// the project is only known here.
		const authorized = await assertProjectPermission(
			execution.projectId,
			userId,
			Permissions.AGENT_UPDATE,
			{ user: context.user, session: context.session },
		);
		// The row's stored organization must be its project's — see
		// `lib/plan-organization.ts`.
		assertRowInAuthorizedOrganization(
			input.organizationId,
			execution,
			authorized,
		);

		const activeStatuses = ["RUNNING", "PAUSED", "CHECKPOINT"];
		if (!activeStatuses.includes(execution.status)) {
			throw new ORPCError("BAD_REQUEST", {
				message: `Cannot revoke auto-approve for execution in status: ${execution.status}`,
			});
		}

		try {
			const temporal = await getTemporalClient();
			const handle = resolveWeaveHandle(temporal, execution);

			await handle.signal(orchestratorRevokeAutoApproveSignal);
		} catch (error) {
			throw new ORPCError("INTERNAL_SERVER_ERROR", {
				message: `Failed to signal workflow: ${error instanceof Error ? error.message : "Workflow may have already completed"}`,
			});
		}

		return {
			success: true,
			message:
				"Auto-approve revoked — future checkpoints will require review",
		};
	});

const RetryFromStepInputSchema = z.object({
	executionId: z.string(),
	stepId: z.string(),
	organizationId: z.string().nullable().optional(),
});

export const retryFromStepProcedure = protectedProcedure
	.route({
		method: "POST",
		path: "/weave/executions/:executionId/retry-from-step",
		tags: ["Weave"],
		summary: "Retry execution from a specific failed step",
	})
	.input(RetryFromStepInputSchema)
	.handler(async ({ input, context }) => {
		const userId = context.user.id;
		const execution = await db.weaveExecution.findFirst({
			where: {
				id: input.executionId,
				userId,
			},
		});

		if (!execution) {
			throw new ORPCError("NOT_FOUND", {
				message: "Execution not found or access denied",
			});
		}

		// Object-level, and the same decision the middleware makes for a
		// procedure whose input names the project. This one names an execution, so
		// the project is only known here.
		const authorized = await assertProjectPermission(
			execution.projectId,
			userId,
			Permissions.AGENT_UPDATE,
			{ user: context.user, session: context.session },
		);
		// The row's stored organization must be its project's — see
		// `lib/plan-organization.ts`.
		assertRowInAuthorizedOrganization(
			input.organizationId,
			execution,
			authorized,
		);

		if (
			!["RUNNING", "PAUSED", "CHECKPOINT", "FAILED"].includes(
				execution.status,
			)
		) {
			throw new ORPCError("BAD_REQUEST", {
				message: `Cannot retry steps for execution in status: ${execution.status}`,
			});
		}

		try {
			const temporal = await getTemporalClient();
			const handle = resolveWeaveHandle(temporal, execution);

			await handle.signal(orchestratorRetryFromStepSignal, {
				stepId: input.stepId,
			});
		} catch (error) {
			throw new ORPCError("INTERNAL_SERVER_ERROR", {
				message: `Failed to signal workflow: ${error instanceof Error ? error.message : "Workflow may have already completed"}`,
			});
		}

		return {
			success: true,
			message:
				"Retry signal sent — execution will resume from the specified step",
		};
	});
