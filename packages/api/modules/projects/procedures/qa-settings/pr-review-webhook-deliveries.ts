import { listPrReviewWebhookDeliveries } from "@repo/database";
import { z } from "zod";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";

/**
 * The project's recent pull-request webhook deliveries and what became of
 * each: reviewed, skipped and why, failed and why, or rejected. Newest first.
 *
 * Read with the same permission as the webhook itself, because it answers the
 * question the webhook settings raise: did the delivery arrive?
 */
export const listPrReviewWebhookDeliveriesProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_SETTINGS_READ))
	.route({
		method: "GET",
		path: "/projects/{projectId}/qa-webhook/pull-request-deliveries",
		tags: ["Projects"],
		summary: "List recent pull-request webhook deliveries",
	})
	.input(
		z.object({
			projectId: z.string(),
			limit: z.number().int().min(1).max(50).default(20),
			cursor: z.string().min(1).nullish(),
		}),
	)
	.handler(async ({ input }) =>
		listPrReviewWebhookDeliveries({
			projectId: input.projectId,
			limit: input.limit,
			cursor: input.cursor ?? null,
		}),
	);
