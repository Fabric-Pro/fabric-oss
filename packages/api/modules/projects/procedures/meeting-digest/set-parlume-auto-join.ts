import { ORPCError } from "@orpc/server";
import {
	db,
	isFeatureEnabled,
	resolveWorkflowIntegrationForProvider,
} from "@repo/database";
import { PARLUME_OPERATING_MODES } from "@repo/utils/parlume-mode";
import { z } from "zod";
import { recordAuditFromRequest } from "../../../../lib/audit";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import { parlumeReadinessRefusal } from "../../lib/parlume-auto-join";
import {
	getParlumeReadiness,
	isParlumeReady,
} from "../../lib/parlume-readiness";
import { PARLUME_SUGGESTION_AUDIENCES } from "../../lib/parlume-suggestion-audience";
import { requireParlumeProject } from "../parlume/sessions";

/** Why auto-join cannot be turned on without the caller's Microsoft account. */
export const PARLUME_AUTO_JOIN_MICROSOFT_REQUIRED =
	"Connect your Microsoft account in Settings → Integrations first. Parlume reads your Teams calendar to know when this series meets.";

/** Why auto-join cannot be turned on for a series whose syncing is stopped. */
export const PARLUME_AUTO_JOIN_SYNC_STOPPED =
	"Syncing is stopped for this series, so Parlume cannot join it automatically. Resume syncing in the project's Settings → Meeting Transcript Sync first.";

/**
 * Turn Parlume's automatic joining of one linked series on or off, or change
 * the operating mode (notes, listen, voice), the read-only setting and the
 * chat suggestions its joins use.
 *
 * Turning it off withdraws the series' selection: an automatic join that has
 * not yet asked the meeting provider for a bot ends as SELECTION_WITHDRAWN,
 * in the same transaction, and sends none.
 *
 * The same permission as inviting Parlume by hand, because every join it
 * makes is one: it runs as the caller, who becomes the series' enabler.
 * Their Teams calendar is read to find each occurrence, through the
 * Microsoft connection the scheduler will use. The organization is the
 * loaded project's, never the caller's input, and their project permissions
 * are checked again at every join.
 */
export const setParlumeAutoJoinProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_MEMBERS_MANAGE))
	.route({
		method: "PATCH",
		path: "/projects/{projectId}/meeting-digest/{linkedMeetingId}/parlume-auto-join",
		tags: ["Projects", "Meeting Digest", "Parlume"],
		summary:
			"Turn Parlume's automatic joining of a linked series on or off",
	})
	.input(
		z.object({
			projectId: z.string(),
			organizationId: z.string().nullable().optional(),
			linkedMeetingId: z.string(),
			enabled: z.boolean(),
			toolsReadOnly: z.boolean().default(true),
			suggestionsEnabled: z.boolean().default(true),
			// Optional, not defaulted: a client that does not send it must not
			// turn a team-only series back to the meeting chat.
			suggestionAudience: z.enum(PARLUME_SUGGESTION_AUDIENCES).optional(),
			// Optional for the same reason: a series already on keeps its mode
			// when a client does not send one. Turning a series on without one
			// takes NOTES, the cheapest.
			mode: z.enum(PARLUME_OPERATING_MODES).optional(),
		}),
	)
	.handler(async ({ input, context }) => {
		const { organizationId } = await requireParlumeProject(input.projectId);
		if (!(await isFeatureEnabled("MEETING_AGENDA", organizationId))) {
			throw new ORPCError("NOT_FOUND", {
				message: "Meeting agendas are not enabled.",
			});
		}
		const series = await db.projectLinkedMeeting.findFirst({
			where: { id: input.linkedMeetingId, projectId: input.projectId },
			select: {
				id: true,
				subject: true,
				deactivatedAt: true,
				parlumeAutoJoin: true,
				parlumeAutoJoinMode: true,
			},
		});
		if (!series) {
			throw new ORPCError("NOT_FOUND", {
				message: "Linked meeting not found",
			});
		}

		const mode =
			input.mode ?? (series.parlumeAutoJoin ? undefined : "NOTES");
		// The mode the series' joins will use decides whether Parlume needs
		// a voice provider.
		const joinMode = mode ?? series.parlumeAutoJoinMode;
		if (input.enabled) {
			if (series.deactivatedAt) {
				throw new ORPCError("CONFLICT", {
					message: PARLUME_AUTO_JOIN_SYNC_STOPPED,
				});
			}
			const connection = await resolveWorkflowIntegrationForProvider(
				"MICROSOFT_GRAPH",
				context.user.id,
				organizationId,
			);
			if (!connection?.credentials) {
				throw new ORPCError("PRECONDITION_FAILED", {
					message: PARLUME_AUTO_JOIN_MICROSOFT_REQUIRED,
				});
			}
			const readiness = await getParlumeReadiness({
				userId: context.user.id,
				organizationId,
			});
			if (!isParlumeReady(readiness, joinMode)) {
				throw new ORPCError("CONFLICT", {
					message:
						parlumeReadinessRefusal(readiness, joinMode) ??
						"Parlume is not ready to join meetings yet.",
				});
			}
		}

		const { updated, withdrawnSessions } = await db.$transaction(
			async (tx) => {
				// The update locks the series row, which an automatic join's
				// start also locks before it creates its session.
				const updated = await tx.projectLinkedMeeting.update({
					where: { id: series.id },
					data: input.enabled
						? {
								parlumeAutoJoin: true,
								parlumeAutoJoinUserId: context.user.id,
								parlumeAutoJoinEnabledAt: new Date(),
								parlumeAutoJoinToolsReadOnly:
									input.toolsReadOnly,
								parlumeAutoJoinSuggestions:
									input.suggestionsEnabled,
								...(input.suggestionAudience
									? {
											parlumeAutoJoinSuggestionAudience:
												input.suggestionAudience,
										}
									: {}),
								...(mode ? { parlumeAutoJoinMode: mode } : {}),
								parlumeAutoJoinError: null,
								parlumeAutoJoinErrorAt: null,
							}
						: {
								parlumeAutoJoin: false,
								parlumeAutoJoinUserId: null,
								parlumeAutoJoinEnabledAt: null,
								parlumeAutoJoinError: null,
								parlumeAutoJoinErrorAt: null,
							},
					select: {
						parlumeAutoJoin: true,
						parlumeAutoJoinMode: true,
						parlumeAutoJoinToolsReadOnly: true,
						parlumeAutoJoinSuggestions: true,
						parlumeAutoJoinSuggestionAudience: true,
					},
				});
				if (input.enabled) {
					return { updated, withdrawnSessions: 0 };
				}
				// Withdrawn: an automatic join of the series that has not asked
				// the meeting provider for a bot yet sends none. Its start reads
				// the selection again just before asking, and ends there. A
				// session already joining or in the meeting is left to Stop.
				const withdrawn = await tx.parlumeMeetingSession.updateMany({
					where: {
						linkedMeetingId: series.id,
						trigger: "AUTO",
						status: "PENDING",
					},
					data: {
						status: "ENDED",
						endReason: "SELECTION_WITHDRAWN",
						endedAt: new Date(),
					},
				});
				return { updated, withdrawnSessions: withdrawn.count };
			},
		);

		recordAuditFromRequest(context, {
			action: "project.parlume.auto_join_changed",
			category: "project",
			organizationId,
			projectId: input.projectId,
			resource: {
				type: "linked_meeting",
				id: series.id,
				...(series.subject ? { name: series.subject } : {}),
			},
			metadata: {
				enabled: updated.parlumeAutoJoin,
				mode: updated.parlumeAutoJoinMode,
				toolsReadOnly: updated.parlumeAutoJoinToolsReadOnly,
				suggestionsEnabled: updated.parlumeAutoJoinSuggestions,
				suggestionAudience: updated.parlumeAutoJoinSuggestionAudience,
				...(input.enabled ? {} : { withdrawnSessions }),
			},
		});

		return {
			linkedMeetingId: series.id,
			enabled: updated.parlumeAutoJoin,
			mode: updated.parlumeAutoJoinMode,
			toolsReadOnly: updated.parlumeAutoJoinToolsReadOnly,
			suggestionsEnabled: updated.parlumeAutoJoinSuggestions,
			suggestionAudience: updated.parlumeAutoJoinSuggestionAudience,
		};
	});
