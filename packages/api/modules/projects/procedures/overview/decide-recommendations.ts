import { OVERVIEW_DECISION_MAX_IDS } from "@repo/database";
import { z } from "zod";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import { decideOverviewRecommendations } from "../../lib/overview/commands";
import { requireOverviewRefreshEnabled } from "../../lib/overview/feature";
import {
	overviewDecideOutputSchema,
	overviewDecisionInputSchema,
} from "../../lib/overview/view-schema";

/**
 * Decide Overview recommendations (Fizzy #2188): accept (as proposed or
 * edited), reject, keep a flag, or remove a flagged item, by explicit id.
 * One call decides every id in one transaction and answers one typed outcome
 * per id: APPLIED, REJECTED, KEPT, REMOVED, OUTDATED, ALREADY_DECIDED (with
 * who decided and when), SUPERSEDED or INVALID (with a reason). A refused id
 * is an outcome, not an HTTP error, and the other ids still apply. An accept
 * or remove of a recommendation citing evidence the caller may not open is
 * refused as INVALID `evidence_restricted`, matching the withheld read.
 *
 * AUTHORIZATION: the rollout gate first (off → NOT_FOUND for every caller),
 * then `PROJECT_UPDATE` at the gate (no tie → NOT_FOUND, a Viewer or
 * Commenter → FORBIDDEN); the command checks both again on every call.
 * Browser sessions only. A trashed or draft project is refused with CONFLICT,
 * a held project lock with a retryable CONFLICT `OVERVIEW_BUSY`. Audited as
 * `project.overview.recommendations_decided`.
 */
export const decideOverviewRecommendationsProcedure = tenantProtectedProcedure
	.use(requireOverviewRefreshEnabled())
	.use(requireProjectPermission(Permissions.PROJECT_UPDATE))
	.route({
		method: "POST",
		path: "/projects/{projectId}/overview/recommendations/decide",
		tags: ["Projects", "Overview"],
		summary: "Decide Overview recommendations",
		description:
			"Accept, edit then accept, reject, keep or remove Overview recommendations by id. Returns one outcome per id.",
	})
	.input(
		z.object({
			projectId: z.string().min(1),
			decisions: z
				.array(overviewDecisionInputSchema)
				.min(1)
				.max(OVERVIEW_DECISION_MAX_IDS)
				.refine(
					(decisions) =>
						new Set(
							decisions.map((entry) => entry.recommendationId),
						).size === decisions.length,
					{ message: "Each recommendation id may appear once." },
				),
		}),
	)
	.output(overviewDecideOutputSchema)
	.handler(async ({ input, context }) =>
		decideOverviewRecommendations(
			{
				projectId: input.projectId,
				userId: context.user.id,
				request: context,
			},
			input.decisions,
		),
	);
