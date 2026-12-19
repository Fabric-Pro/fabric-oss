import { ORPCError } from "@orpc/server";
import {
	Permissions,
	requireInputOrgPermission,
	resolveOrganizationId,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";
import {
	favoriteQuery,
	favoriteQueryInput,
	listSavedQueries,
	listSavedQueriesInput,
	removeQuery,
	removeQueryInput,
	saveQuery,
	saveQueryInput,
} from "../lib/saved-queries";

const member = tenantProtectedProcedure.use(
	requireInputOrgPermission(Permissions.PROJECT_READ, {
		requireOrganization: true,
	}),
);
const path = "/time-tracking/organizations/{organizationId}/queries";
const tags = ["Time tracking"];
function bound<T extends { organizationId: string }>(
	input: T,
	session: { activeOrganizationId?: string | null },
): T {
	if (
		resolveOrganizationId(input.organizationId, session) !==
			input.organizationId ||
		session.activeOrganizationId !== input.organizationId
	) {
		throw new ORPCError("FORBIDDEN", {
			message: "Switch to the query's organization first.",
		});
	}
	return input;
}
export const savedTimeQueriesRouter = {
	list: member
		.route({
			method: "GET",
			path,
			tags,
			summary: "List saved time queries",
		})
		.input(listSavedQueriesInput)
		.handler(({ context, input }) => {
			context.resHeaders?.set("Cache-Control", "private, no-store");
			return listSavedQueries(
				context.user.id,
				bound(input, context.session),
			);
		}),
	save: member
		.route({ method: "POST", path, tags, summary: "Save a new time query" })
		.input(saveQueryInput)
		.handler(({ context, input }) =>
			saveQuery(context.user.id, bound(input, context.session), context),
		),
	remove: member
		.route({
			method: "DELETE",
			path: `${path}/{id}`,
			tags,
			summary: "Delete a time query you own",
		})
		.input(removeQueryInput)
		.handler(({ context, input }) =>
			removeQuery(
				context.user.id,
				bound(input, context.session),
				context,
			),
		),
	favorite: member
		.route({
			method: "PUT",
			path: `${path}/{id}/favorite`,
			tags,
			summary: "Set your favorite for a time query",
		})
		.input(favoriteQueryInput)
		.handler(({ context, input }) =>
			favoriteQuery(
				context.user.id,
				bound(input, context.session),
				context,
			),
		),
};
