import { ORPCError } from "@orpc/server";
import { db } from "@repo/database";
import { incompleteParlumeAudience } from "@repo/utils/parlume-audience";
import { z } from "zod";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import { assessParlumeAudience } from "../../lib/parlume-audience";
import { requireParlumeProject } from "./sessions";

const audienceScope = {
	projectId: z.string(),
	organizationId: z.string().optional(),
};

/** A pasted meeting link, or a linked series of this project: one of them. */
const audienceInput = z.union([
	z.object({ ...audienceScope, meetingUrl: z.string().url() }).strict(),
	z.object({ ...audienceScope, linkedMeetingId: z.string().min(1) }).strict(),
]);

/**
 * Before Parlume is invited to a meeting, by link or by selecting a linked
 * series: the invited people Parlume would leave the meeting for, and
 * whether everyone could be checked. Read-only, and only for whoever may
 * invite Parlume: the names come from their own Teams calendar.
 */
export const assessParlumeAudienceProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_MEMBERS_MANAGE))
	.route({
		method: "POST",
		path: "/projects/{projectId}/parlume/audience",
		tags: ["Projects", "Parlume"],
		summary: "Check who a Teams meeting invites before inviting Parlume",
	})
	.input(audienceInput)
	.handler(async ({ input, context }) => {
		const project = await requireParlumeProject(input.projectId);
		let meetingUrl: string;
		if ("linkedMeetingId" in input) {
			const series = await db.projectLinkedMeeting.findFirst({
				where: { id: input.linkedMeetingId, projectId: project.id },
				select: { joinUrl: true, source: true },
			});
			if (!series) {
				throw new ORPCError("NOT_FOUND", {
					message: "Linked meeting not found",
				});
			}
			// An uploaded transcript's row names no meeting Microsoft knows.
			if (series.source !== "TEAMS") {
				return incompleteParlumeAudience("not_found");
			}
			meetingUrl = series.joinUrl;
		} else {
			meetingUrl = input.meetingUrl;
		}
		return assessParlumeAudience({
			projectId: project.id,
			organizationId: project.organizationId,
			userId: context.user.id,
			meetingUrl,
		});
	});
