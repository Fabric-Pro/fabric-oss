/**
 * Retry Weave Plan Generation Procedure
 *
 * Re-runs the Pattern planner for a plan whose generation FAILED. The plan
 * row is reset to DRAFT so the existing UI polling flow resumes, and the
 * shared continuation persists the outcome (PENDING_APPROVAL or FAILED
 * again — a failed retry remains retryable).
 */

import { ORPCError } from "@orpc/server";
import { db, markPlannedOverviewFieldsForPrompt } from "@repo/database";
import { z } from "zod";
import {
	assertProjectPermission,
	Permissions,
	protectedProcedure,
} from "../../../orpc/procedures";
import { requireAuthorizedRowOrganization } from "../lib/plan-organization";
import { runInBackground } from "../lib/run-in-background";
import { runPatternGeneration } from "../lib/run-pattern-generation";
import { assertWeaveServiceHealthy } from "../lib/weave-preflight";

const RetryGenerationInputSchema = z.object({
	planId: z.string(),
	organizationId: z.string().nullable().optional(),
});

const RetryGenerationOutputSchema = z.object({
	success: z.boolean(),
	planId: z.string(),
	status: z.string(),
});

/**
 * Rebuild the Pattern task statement for a retry.
 *
 * The original request message is not persisted on the plan, so it is
 * reconstructed server-side:
 * - Feature-linked plans rebuild the create-from-feature shape
 *   ("Implement feature: <title>" + description + acceptance criteria,
 *   absent parts omitted) with full fidelity.
 * - Standalone plans fall back to the plan name as the task statement —
 *   the pre-failure description was overwritten by the error text, so the
 *   name is the best remaining seed. Pattern re-researches the codebase
 *   from the task statement either way.
 */
function rebuildRetryMessage(plan: {
	name: string;
	userStory: {
		title: string;
		description: string | null;
		acceptanceCriteria: string | null;
	} | null;
}): string {
	if (plan.userStory) {
		const parts = [
			plan.userStory.description,
			plan.userStory.acceptanceCriteria,
		].filter(Boolean);
		return parts.length > 0
			? `Implement feature: ${plan.userStory.title}\n\n${parts.join("\n\n")}`
			: `Implement feature: ${plan.userStory.title}`;
	}
	return `Implement: ${plan.name}`;
}

export const retryGenerationProcedure = protectedProcedure
	.route({
		method: "POST",
		path: "/weave/plans/:planId/retry-generation",
		tags: ["Weave"],
		summary: "Retry failed plan generation",
		description:
			"Re-runs the Pattern planner for a FAILED plan and resets it to DRAFT so the UI resumes polling",
	})
	.input(RetryGenerationInputSchema)
	.output(RetryGenerationOutputSchema)
	.handler(async ({ input, context }) => {
		const userId = context.user.id;
		const plan = await db.weavePlan.findFirst({
			where: {
				id: input.planId,
				userId,
			},
			include: {
				project: {
					select: {
						name: true,
						description: true,
						techStack: true,
						organizationId: true,
					},
				},
				userStory: {
					select: {
						title: true,
						description: true,
						acceptanceCriteria: true,
					},
				},
			},
		});

		if (!plan) {
			throw new ORPCError("NOT_FOUND", {
				message: "Plan not found or access denied",
			});
		}

		// Object-level, and the same decision the middleware makes for a
		// procedure whose input names the project. This one names a plan, so
		// the project is only known here.
		const authorized = await assertProjectPermission(
			plan.projectId,
			userId,
			Permissions.AGENT_UPDATE,
			{ user: context.user, session: context.session },
		);
		// From here on the AUTHORIZED project's organization, not the one
		// resolved from the input before the project was known. A row stamped
		// with another organization is refused before anything is written —
		// see `lib/plan-organization.ts`.
		const projectOrganizationId = requireAuthorizedRowOrganization(
			input.organizationId,
			plan,
			authorized,
		);

		if (plan.status !== "FAILED") {
			throw new ORPCError("BAD_REQUEST", {
				message: `Only failed plans can be retried (current status: ${plan.status}).`,
			});
		}

		// Preflight the planner service before any write. An unreachable
		// planner throws here and the plan stays FAILED (still retryable).
		const patternUrl = await assertWeaveServiceHealthy({
			envVarName: "WEAVE_PLANNERS_URL",
			localFallback: "http://localhost:8142",
			serviceDescription: "The Weave planning service",
		});

		// Accepted To Be entries reach Pattern marked as planned (Fizzy
		// #2188), scoped by the organization that owns the project.
		const project = await markPlannedOverviewFieldsForPrompt(plan.project, {
			projectId: plan.projectId,
			organizationId: plan.project.organizationId,
		});

		const message = rebuildRetryMessage(plan);

		await db.weavePlan.update({
			where: { id: plan.id },
			data: {
				status: "DRAFT",
				description: "Retrying plan generation...",
			},
		});

		// Re-run Pattern as a background continuation that outlives the
		// response. `isRevision: false` — a failed retry flips the plan back
		// to FAILED and remains retryable.
		runInBackground(
			runPatternGeneration({
				planId: plan.id,
				patternUrl,
				message,
				userId,
				organizationId: projectOrganizationId,
				projectContext: {
					projectId: plan.projectId,
					projectName: project.name || plan.name,
					description: project.description || undefined,
					techStack: project.techStack?.join(", ") || undefined,
				},
				isRevision: false,
			}),
		);

		return {
			success: true,
			planId: plan.id,
			status: "DRAFT",
		};
	});
