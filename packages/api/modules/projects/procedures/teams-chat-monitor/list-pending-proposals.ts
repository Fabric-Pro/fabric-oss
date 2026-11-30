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
 * Returns one page of PendingBacklogProposal rows for the project — surface
 * scoped to the Teams Chat Monitor namespace. Defaults to the review-inbox
 * set (PENDING, APPROVED, APPLYING, FAILED), including unreviewed and
 * in-flight items. The underlying query is source-agnostic — the response
 * includes the `source` field so the UI can filter / label per source.
 */
export const listPendingProposalsProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_READ))
	.route({
		method: "GET",
		path: "/projects/{projectId}/teams-chat-monitor/pending-proposals",
		tags: ["Projects", "Teams Chat Monitor"],
		summary: "List pending backlog proposals (chat-scoped surface)",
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
