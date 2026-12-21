import { ORPCError } from "@orpc/server";
import {
	listPeerTimeAccess,
	listPeerTimeCandidates,
	mutatePeerTimeAccess,
	type PeerTimeAccessChange,
} from "@repo/database";
import { z } from "zod";
import { type AuditRequestContext, resolveActor } from "../../../lib/audit";
import { INPUT_BOUNDS } from "../../../lib/zod-bounds";
import { projectNotFoundUnlessVisible } from "../../../orpc/middleware/project-visibility";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";
import { resolveProjectOrganizationId } from "../../projects/lib/project-organization";
import { workDateSchema } from "../lib/entry-input";

const id = z.string().min(1).max(INPUT_BOUNDS.name);
const scope = z.object({ organizationId: id, projectId: id });
const protectedPeer = tenantProtectedProcedure
	.use(projectNotFoundUnlessVisible)
	.use(requireProjectPermission(Permissions.PROJECT_MEMBERS_READ));
const tags = ["Time tracking"];
const path = "/time-tracking/projects/{projectId}/peer-access";
type Context = AuditRequestContext & {
	session: { activeOrganizationId?: string | null };
	user: { id: string };
};
function checkOrg(org: string, context: Context) {
	if (org !== context.session.activeOrganizationId) {
		throw new ORPCError("FORBIDDEN", {
			message: "Select this organization first.",
		});
	}
}
async function change(input: PeerTimeAccessChange, context: Context) {
	checkOrg(input.organizationId, context);
	const result = await mutatePeerTimeAccess(input, {
		...resolveActor(context, undefined),
		userId: context.user.id,
	});
	if (!result) {
		throw new ORPCError("NOT_FOUND", {
			message: "This access request is not available.",
		});
	}
	return result;
}
export const peerAccessRouter = {
	candidates: protectedPeer
		.route({
			method: "GET",
			path: `${path}/candidates`,
			tags,
			summary: "Find eligible members of this project",
		})
		.input(
			scope.extend({
				cursor: id.optional(),
				search: z.string().trim().max(100).optional(),
			}),
		)
		.handler(async ({ input, context }) => {
			const organizationId = await resolveProjectOrganizationId(
				input.organizationId,
				input.projectId,
			);
			checkOrg(organizationId, context);
			context.resHeaders?.set("Cache-Control", "private, no-store");
			return listPeerTimeCandidates(
				{ ...input, organizationId },
				context.user.id,
			);
		}),
	list: protectedPeer
		.route({
			method: "GET",
			path,
			tags,
			summary: "List your incoming and outgoing time access requests",
		})
		.input(scope.extend({ cursor: id.optional() }))
		.handler(async ({ input, context }) => {
			const organizationId = await resolveProjectOrganizationId(
				input.organizationId,
				input.projectId,
			);
			checkOrg(organizationId, context);
			context.resHeaders?.set("Cache-Control", "private, no-store");
			return listPeerTimeAccess(
				{ ...input, organizationId },
				context.user.id,
			);
		}),
	request: protectedPeer
		.route({
			method: "POST",
			path,
			tags,
			summary: "Ask a project member to share their time",
		})
		.input(scope.extend({ ownerId: id }))
		.handler(async ({ input, context }) => {
			const organizationId = await resolveProjectOrganizationId(
				input.organizationId,
				input.projectId,
			);
			return change({ ...input, organizationId, op: "request" }, context);
		}),
	decide: protectedPeer
		.route({
			method: "POST",
			path: `${path}/{id}/decision`,
			tags,
			summary: "Approve or deny a request for your project time",
		})
		.input(
			z.discriminatedUnion("decision", [
				scope.extend({
					id,
					decision: z.literal("approve"),
					allowExport: z.boolean().optional(),
					fromDate: workDateSchema.optional(),
				}),
				scope.extend({ id, decision: z.literal("deny") }),
			]),
		)
		.handler(async ({ input, context }) => {
			const organizationId = await resolveProjectOrganizationId(
				input.organizationId,
				input.projectId,
			);
			return change(
				{ ...input, organizationId, op: input.decision },
				context,
			);
		}),
	revoke: protectedPeer
		.route({
			method: "DELETE",
			path: `${path}/{id}`,
			tags,
			summary: "Cancel a request or revoke time access",
		})
		.input(scope.extend({ id }))
		.handler(async ({ input, context }) => {
			const organizationId = await resolveProjectOrganizationId(
				input.organizationId,
				input.projectId,
			);
			return change({ ...input, organizationId, op: "revoke" }, context);
		}),
};
