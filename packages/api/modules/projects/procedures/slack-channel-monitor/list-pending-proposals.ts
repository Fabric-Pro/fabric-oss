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
 * Source-agnostic page of PendingBacklogProposal rows for the project,
 * defaulting to the review-inbox set (PENDING, APPROVED, APPLYING, FAILED).
 * The underlying query is shared with the Teams routes — the per-source route
 * surface exists for UX namespacing, not for filtering by `source`.
 */
export const listPendingProposalsProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_READ))
	.route({
		method: "GET",
		path: "/projects/{projectId}/slack-channel-monitor/pending-proposals",
		tags: ["Projects", "Slack Channel Monitor"],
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
