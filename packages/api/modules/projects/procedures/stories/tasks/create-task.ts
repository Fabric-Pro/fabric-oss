import { ORPCError } from "@orpc/client";
import { createTask, getStoryById } from "@repo/database";
import { logDataEvent } from "@repo/logs";
import { z } from "zod";
import { authorizeInputOrganization } from "../../../../../orpc/middleware/require-permission";
import {
	assertProjectPermission,
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../../orpc/procedures";
import { dispatchLifecycleEvent } from "../../../../agent-deployments/lib/lifecycle-dispatcher";
import {
	createReviewFollowUp,
	reviewFinding,
} from "../../../../coding-runs/lib/loop-follow-up";
import { resolveProjectOrganizationId } from "../../../lib/project-organization";

export const createTaskProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.STORY_CREATE))
	.route({
		method: "POST",
		path: "/projects/{projectId}/stories/{storyId}/tasks",
		tags: ["Projects", "Stories", "Tasks"],
		summary: "Create task",
		description: "Create a new task for a user story",
	})
	.input(
		z.object({
			projectId: z.string(),
			storyId: z.string(),
			organizationId: z.string().nullable().optional(),
			title: z.string().min(1).max(500),
			// Same ceiling `update-task` already enforces.
			description: z.string().max(2000).optional(),
			reviewFinding: reviewFinding.optional(),
			estimatedHours: z.number().min(0).max(1000).optional(),
		}),
	)
	.handler(async ({ input, context }) => {
		// The project's own organization, resolved before the task is written.
		// The lifecycle dispatch below selects agent triggers BY this
		// organization and starts their workflows, so a caller-named one would
		// fire another organization's triggers; a different input organization
		// is refused here instead (BAD_REQUEST).
		const organizationId = await resolveProjectOrganizationId(
			input.organizationId,
			input.projectId,
		);

		// Verify story exists in project
		const story = await getStoryById(input.storyId, input.projectId);
		if (!story) {
			throw new ORPCError("NOT_FOUND", {
				message: "Story not found",
			});
		}

		const actor = context.user.id;
		let task: Awaited<ReturnType<typeof createTask>>;
		if (input.reviewFinding) {
			await authorizeInputOrganization(
				Permissions.AGENT_READ,
				organizationId,
				context,
				{ requireOrganization: true },
			);
			await assertProjectPermission(
				input.projectId,
				actor,
				Permissions.AGENT_READ,
				context,
			);
			const result = await createReviewFollowUp({
				projectId: input.projectId,
				storyId: input.storyId,
				organizationId,
				userId: actor,
				title: input.title,
				finding: input.reviewFinding,
			});
			task = result.task;
			if (!result.created) {
				return { task };
			}
		} else {
			task = await createTask({
				storyId: input.storyId,
				title: input.title,
				description: input.description,
				estimatedHours: input.estimatedHours,
			});
		}
		// AUDIT-LOG-V1 SCOPE: This event stays on the stdout/webhook path
		// (@repo/logs/audit-logger.ts) for v1. Per D5 of
		// docs/audit-log/README.md, AI/MCP/
		// workflow events are deferred to Phase 2. Do NOT migrate to recordAudit
		// without coordination — dual-writing is acceptable but a unilateral migration
		// loses the stdout/webhook delivery the operator currently relies on.
		await logDataEvent("CREATE", "story_task", task.id, context.user.id, {
			projectId: input.projectId,
			storyId: input.storyId,
			organizationId,
			source: input.reviewFinding
				? "loop_review_follow_up"
				: "project_task_create",
		}).catch((error) => {
			console.warn("[AuditLog] Failed to log task creation:", error);
		});

		// A review follow-up is a record only. Starting an automation requires
		// a separate user action.
		if (input.reviewFinding) {
			return { task };
		}
		dispatchLifecycleEvent({
			resource: "task",
			event: "created",
			projectId: input.projectId,
			entityId: task.id,
			userId: context.user.id,
			organizationId,
			data: { storyId: input.storyId, title: input.title },
		}).catch((error) => {
			console.warn(
				"[LifecycleDispatcher] Task created dispatch failed:",
				error,
			);
		});

		return { task };
	});
