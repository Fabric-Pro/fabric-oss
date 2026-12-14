import { ORPCError } from "@orpc/client";
import { isFabricLoopProviderEnabled } from "@repo/temporal/coding-execution-rollout";
import { z } from "zod";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";
import { resolveProjectOrganizationId } from "../../projects/lib/project-organization";
import { previewLoopContext } from "../lib/loop-context";

export const loopContextProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.AGENT_EXECUTE))
	.route({
		method: "POST",
		path: "/coding-runs/loop-context",
		tags: ["CodingRuns"],
		summary: "Preview project references available for a Loop run",
	})
	.input(
		z.object({
			projectId: z.string().min(1),
			storyId: z.string().min(1),
			organizationId: z.string().min(1),
		}),
	)
	.handler(async ({ input, context }) => {
		if (!isFabricLoopProviderEnabled()) {
			throw new ORPCError("PRECONDITION_FAILED");
		}
		const organizationId = await resolveProjectOrganizationId(
			input.organizationId,
			input.projectId,
		);
		return previewLoopContext(
			input.projectId,
			input.storyId,
			organizationId,
			context.user.id,
		);
	});
