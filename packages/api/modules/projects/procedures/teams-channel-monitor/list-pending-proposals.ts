import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import {
	listProposalInboxPage,
	proposalInboxListInputSchema,
} from "../../lib/proposal-inbox-page";

/**
 * Returns one page of PendingBacklogProposal rows for the project. Defaults
 * to the review-inbox set (PENDING, APPROVED, APPLYING, FAILED); pass an
 * explicit status list to override.
 */
export const listPendingProposalsProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_READ))
	.route({
		method: "GET",
		path: "/projects/{projectId}/teams-channel-monitor/pending-proposals",
		tags: ["Projects", "Teams Channel Monitor"],
		summary: "List pending backlog proposals",
		description:
			"Returns one page of backlog proposals awaiting review (default: PENDING, APPROVED, APPLYING, and FAILED), newest first, with the status set's total and the cursor of the next page. `query` searches every proposal of the status set.",
	})
	.input(proposalInboxListInputSchema)
	.handler(async ({ input }) => {
		// The page is scoped by the authorized project; the organization is
		// not read.
		const { projectId, status, cursor, limit, query } = input;
		return await listProposalInboxPage({
			projectId,
			status,
			cursor,
			limit,
			query,
		});
	});
