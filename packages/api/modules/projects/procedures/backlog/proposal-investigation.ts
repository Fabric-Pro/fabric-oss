/**
 * Investigate a pending proposal on request, and read the stored result.
 *
 * Starting needs story-update rights, like drafting a proposal for review;
 * reading needs read rights. Both resolve the project's own organization,
 * never the caller's claim, and check the proposal belongs to it (see the
 * shared `lib/proposal-investigation`).
 */

import { z } from "zod";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import { resolveProjectOrganizationId } from "../../lib/project-organization";
import {
	getProposalInvestigation,
	startProposalInvestigation,
} from "../../lib/proposal-investigation";

const proposalInput = z.object({
	projectId: z.string(),
	organizationId: z.string().nullable().optional(),
	proposalId: z.string(),
});

export const investigatePendingProposalProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.STORY_UPDATE))
	.route({
		method: "POST",
		path: "/projects/{projectId}/proposals/{proposalId}/investigation",
		tags: ["Projects", "Stories"],
		summary: "Investigate a pending proposal",
		description:
			"Starts a background investigation of the proposal against the project's code, Living Memory, decisions, documents and backlog. Its findings are stored on the proposal.",
	})
	.input(
		proposalInput.extend({
			/** Investigate exactly these items (change indexes), whatever their score. */
			changeIndexes: z.array(z.number().int().min(0)).max(50).optional(),
		}),
	)
	.handler(async ({ input, context }) =>
		startProposalInvestigation({
			projectId: input.projectId,
			organizationId: await resolveProjectOrganizationId(
				input.organizationId,
				input.projectId,
			),
			userId: context.user.id,
			proposalId: input.proposalId,
			changeIndexes: input.changeIndexes,
		}),
	);

export const getPendingProposalInvestigationProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.STORY_READ))
	.route({
		method: "GET",
		path: "/projects/{projectId}/proposals/{proposalId}/investigation",
		tags: ["Projects", "Stories"],
		summary: "Get a pending proposal's investigation",
		description:
			"Returns the stored investigation of the proposal, or null when none ran.",
	})
	.input(proposalInput)
	.handler(async ({ input }) =>
		getProposalInvestigation({
			projectId: input.projectId,
			organizationId: await resolveProjectOrganizationId(
				input.organizationId,
				input.projectId,
			),
			proposalId: input.proposalId,
		}),
	);
