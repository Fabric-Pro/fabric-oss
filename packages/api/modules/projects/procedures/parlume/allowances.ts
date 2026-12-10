import { ORPCError } from "@orpc/server";
import { canEditProject, db } from "@repo/database";
import { PARLUME_APPROVER_FALLBACK_NAME } from "@repo/utils/parlume-join-notice";
import { z } from "zod";
import { recordAuditFromRequest } from "../../../../lib/audit";
import { userHasProjectPermission } from "../../../../orpc/middleware/require-permission";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import { digestParlumeAllowanceToken } from "../../lib/parlume-allowance";
import { readParlumeBotMeetingUrl } from "../../lib/parlume-attendee";
import { printableName } from "../../lib/parlume-attendee-standing";
import { parlumeLog } from "../../lib/parlume-log";
import { resolveParlumeAttendeeSettingsForSession } from "../../lib/parlume-provider-settings";
import {
	isParlumeSeriesSelected,
	PARLUME_SELECTION_WITHDRAWN,
	parlumeSeriesSelectionSelect,
} from "../../lib/parlume-selection";
import { startParlumeMeetingSession } from "../../lib/parlume-start";
import { requireParlumeProject } from "./sessions";

/** The one refusal for a caller who may not allow, naming no participant. */
export const PARLUME_ALLOWANCE_FORBIDDEN =
	"Only a project Editor or Admin who is in this meeting can allow attendees.";

export const PARLUME_REJOIN_LINK_UNAVAILABLE =
	"Parlume cannot rejoin this meeting: its meeting provider no longer has the link Parlume joined by. Invite Parlume again from the Parlume page.";

/**
 * The link Parlume rejoins the meeting it left by: the link the bot that
 * left joined by, as Attendee keeps it. A session stores its link without
 * the query Teams needs to join by (a join link's `context`, a short link's
 * passcode), so the stored link is not one a bot can join by.
 */
async function departedBotMeetingUrl(blocked: {
	id: string;
	providerBotId: string | null;
}): Promise<string> {
	const { providerBotId } = blocked;
	const attendee = providerBotId
		? await resolveParlumeAttendeeSettingsForSession(blocked.id)
		: null;
	const meetingUrl =
		attendee && providerBotId
			? await readParlumeBotMeetingUrl({ attendee, providerBotId }).catch(
					() => null,
				)
			: null;
	if (!meetingUrl) {
		parlumeLog("warn", "allowance.rejoin_link_missing", {
			sessionId: blocked.id,
		});
		throw new ORPCError("PRECONDITION_FAILED", {
			message: PARLUME_REJOIN_LINK_UNAVAILABLE,
		});
	}
	return meetingUrl;
}

const PARLUME_ALLOWANCE_NOT_FOUND =
	"This link does not exist in this project, or it is no longer valid.";

const allowanceInput = z.object({
	projectId: z.string(),
	organizationId: z.string().optional(),
	token: z
		.string()
		.min(1)
		.max(128)
		.regex(/^[A-Za-z0-9_-]+$/),
});

const allowanceSelect = {
	id: true,
	blockedSessionId: true,
	participantName: true,
	expiresAt: true,
	grantedAt: true,
	grantedByUserId: true,
	grantedByName: true,
	blockedSession: {
		select: {
			id: true,
			userId: true,
			attendeeUserIds: true,
			providerBotId: true,
			mode: true,
			toolsReadOnly: true,
			suggestionsEnabled: true,
			suggestionAudience: true,
			agentKind: true,
			agentInstanceSId: true,
			trigger: true,
			linkedMeeting: {
				select: parlumeSeriesSelectionSelect,
			},
		},
	},
} as const;

type ParlumeAllowanceStatus = "pending" | "granted" | "expired";

/**
 * The allowance a link names, for a caller who may allow it: a project
 * editor who was a verified attendee of the meeting Parlume left. A token
 * of another project or organization is not found; anyone else hears one
 * refusal that says nothing about the participant.
 */
async function findAllowance(
	project: { id: string; organizationId: string },
	token: string,
	userId: string,
) {
	const allowance = await db.parlumeAttendeeAllowance.findFirst({
		where: {
			tokenDigest: digestParlumeAllowanceToken(token),
			projectId: project.id,
			organizationId: project.organizationId,
		},
		select: allowanceSelect,
	});
	if (!allowance) {
		throw new ORPCError("NOT_FOUND", {
			message: PARLUME_ALLOWANCE_NOT_FOUND,
		});
	}
	if (
		!allowance.blockedSession.attendeeUserIds.includes(userId) ||
		!(await canEditProject(project.id, userId))
	) {
		throw new ORPCError("FORBIDDEN", {
			message: PARLUME_ALLOWANCE_FORBIDDEN,
		});
	}
	return allowance;
}

function allowanceStatus(
	allowance: { grantedAt: Date | null; expiresAt: Date },
	now = new Date(),
): ParlumeAllowanceStatus {
	if (allowance.grantedAt) {
		return "granted";
	}
	return allowance.expiresAt > now ? "pending" : "expired";
}

function allowanceView(allowance: Awaited<ReturnType<typeof findAllowance>>) {
	return {
		participantName: allowance.participantName,
		status: allowanceStatus(allowance),
		grantedByName: allowance.grantedByName,
		expiresAt: allowance.expiresAt,
	};
}

export const getParlumeAllowanceProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_READ))
	.route({
		method: "GET",
		path: "/projects/{projectId}/parlume/allowances/{token}",
		tags: ["Projects", "Parlume"],
		summary: "Show a request to allow a meeting participant",
	})
	.input(allowanceInput)
	.handler(async ({ input, context }) => {
		const project = await requireParlumeProject(input.projectId);
		return allowanceView(
			await findAllowance(project, input.token, context.user.id),
		);
	});

/**
 * Allows one participant Parlume could not confirm, for the meeting it left
 * only, and has Parlume rejoin that meeting as the person who first invited
 * it, with the same settings. The link is claimed once; when the rejoin is
 * refused or fails, the claim is released and the link stays usable until
 * it expires. The participant gets no Fabric access of any kind.
 */
export const grantParlumeAllowanceProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_UPDATE))
	.route({
		method: "POST",
		path: "/projects/{projectId}/parlume/allowances/{token}/grant",
		tags: ["Projects", "Parlume"],
		summary: "Allow a meeting participant for this meeting only",
	})
	.input(allowanceInput)
	.handler(async ({ input, context }) => {
		const project = await requireParlumeProject(input.projectId);
		const allowance = await findAllowance(
			project,
			input.token,
			context.user.id,
		);
		const blocked = allowance.blockedSession;
		// Parlume rejoins as the person who invited it, so it needs their
		// standing to invite it, as any invitation does.
		if (
			!(await userHasProjectPermission({
				userId: blocked.userId,
				projectId: project.id,
				permission: Permissions.PROJECT_MEMBERS_MANAGE,
			}))
		) {
			throw new ORPCError("CONFLICT", {
				message:
					"The person who invited Parlume can no longer invite it to this project's meetings. Invite Parlume again from the Parlume page.",
			});
		}
		// Parlume rejoins as an invitation, not an automatic join, so an
		// automatic join is rejoined only while its series is still selected
		// by the person it ran as: a withdrawn selection is not reopened.
		if (
			blocked.trigger === "AUTO" &&
			!isParlumeSeriesSelected(blocked.linkedMeeting, blocked.userId)
		) {
			throw new ORPCError("CONFLICT", {
				message: PARLUME_SELECTION_WITHDRAWN,
			});
		}
		// Before the claim, so a link Parlume cannot rejoin by leaves the
		// allowance link usable.
		const meetingUrl = await departedBotMeetingUrl(blocked);
		const now = new Date();
		// Stored as the meeting chat prints it.
		const grantedByName = printableName(
			context.user.name ?? null,
			PARLUME_APPROVER_FALLBACK_NAME,
		);
		const claimed = await db.parlumeAttendeeAllowance.updateMany({
			where: {
				id: allowance.id,
				grantedAt: null,
				expiresAt: { gt: now },
			},
			data: {
				grantedAt: now,
				grantedByUserId: context.user.id,
				grantedByName,
			},
		});
		if (claimed.count === 0) {
			const current = await db.parlumeAttendeeAllowance.findUniqueOrThrow(
				{
					where: { id: allowance.id },
					select: { grantedAt: true, expiresAt: true },
				},
			);
			throw new ORPCError("CONFLICT", {
				message:
					allowanceStatus(current, now) === "granted"
						? "This participant was already allowed for this meeting."
						: "This link has expired. Parlume posts a new one if the participant is still there when it is invited again.",
			});
		}
		// Undoes this claim only, and gives the link back its own expiry.
		const release = () =>
			db.parlumeAttendeeAllowance.updateMany({
				where: {
					id: allowance.id,
					grantedAt: now,
					grantedByUserId: context.user.id,
				},
				data: {
					grantedAt: null,
					grantedByUserId: null,
					grantedByName: null,
					sessionId: null,
					expiresAt: allowance.expiresAt,
				},
			});
		let started: Awaited<ReturnType<typeof startParlumeMeetingSession>>;
		try {
			started = await startParlumeMeetingSession(
				{
					projectId: project.id,
					organizationId: project.organizationId,
					userId: blocked.userId,
					meetingUrl,
					agentKind: blocked.agentKind,
					agentInstanceSId: blocked.agentInstanceSId ?? undefined,
					mode: blocked.mode,
					toolsReadOnly: blocked.toolsReadOnly,
					suggestionsEnabled: blocked.suggestionsEnabled,
					suggestionAudience: blocked.suggestionAudience,
					trigger: "MANUAL",
					attendeeAllowances: {
						grantedId: allowance.id,
						carryFromSessionId: allowance.blockedSessionId,
					},
				},
				context,
			);
		} catch (error) {
			await release();
			parlumeLog("warn", "allowance.rejoin_failed", {
				sessionId: allowance.blockedSessionId,
			});
			throw error;
		}
		// Another invitation already brought Parlume back: this one sent no
		// bot, so the allowance is not attached to anything.
		if (started.alreadyInMeeting) {
			await release();
			throw new ORPCError("CONFLICT", {
				message:
					"Parlume is already back in this meeting. Allow the participant from the link it posts if it leaves again.",
			});
		}
		recordAuditFromRequest(context, {
			action: "project.parlume.attendee_allowed",
			category: "project",
			organizationId: project.organizationId,
			projectId: project.id,
			resource: {
				type: "parlume_attendee_allowance",
				id: allowance.id,
				name: allowance.participantName,
			},
			metadata: {
				blockedSessionId: allowance.blockedSessionId,
				sessionId: started.session.id,
			},
		});
		return { status: "granted" as const, sessionId: started.session.id };
	});
