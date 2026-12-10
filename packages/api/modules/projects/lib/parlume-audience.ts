import { resolveWorkflowIntegrationForProvider } from "@repo/database";
import {
	executeMicrosoftTeamsTool,
	extractChannelThreadId,
	MAX_MEETING_PARTICIPANTS,
	parlumeMeetingParticipantSchema,
} from "@repo/integrations/microsoft";
import {
	incompleteParlumeAudience,
	type ParlumeAudienceAssessment,
	type ParlumeAudienceRestriction,
} from "@repo/utils/parlume-audience";
import { z } from "zod";
import {
	findParlumeInviterAccountId,
	parlumeStandingForObjectId,
} from "./parlume-attendee-access";
import { parlumeLog } from "./parlume-log";

const LOOKUP_CONCURRENCY = 5;

const participantsSchema = z.object({
	found: z.boolean(),
	joinUrl: z.string(),
	participants: z.array(parlumeMeetingParticipantSchema),
});

type Participant = z.infer<typeof parlumeMeetingParticipantSchema>;

function participantName(participant: Participant): string {
	return participant.name ?? participant.upn ?? "An invited participant";
}

/** One entry per person: the organizer can also be listed as an attendee. */
function distinctParticipants(participants: Participant[]): Participant[] {
	const seen = new Set<string>();
	return participants.filter((participant) => {
		const key = (participant.objectId ?? participant.upn)?.toLowerCase();
		if (!key) {
			return true;
		}
		if (seen.has(key)) {
			return false;
		}
		seen.add(key);
		return true;
	});
}

async function mapWithConcurrency<T, R>(
	items: T[],
	limit: number,
	map: (item: T) => Promise<R>,
): Promise<R[]> {
	const results: R[] = new Array(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const index = next++;
			results[index] = await map(items[index]);
		}
	};
	await Promise.all(
		Array.from({ length: Math.min(limit, items.length) }, worker),
	);
	return results;
}

/**
 * Before Parlume is invited to a meeting or a series is selected for it:
 * the invited people Parlume would leave the meeting for, by the same check
 * its live meeting check makes. Shown only to the person setting it up.
 *
 * It is incomplete, never "everyone verified", when the invited people
 * cannot be read, and for a Teams channel meeting, whose chat every channel
 * member reads and whose members Fabric cannot list. Someone outside the
 * inviter's Microsoft organization, or invited by address alone, cannot be
 * confirmed, as in the meeting. The inviter is not listed while they read
 * the project.
 */
export async function assessParlumeAudience(input: {
	projectId: string;
	organizationId: string;
	userId: string;
	meetingUrl: string;
}): Promise<ParlumeAudienceAssessment> {
	if (extractChannelThreadId(input.meetingUrl)) {
		return incompleteParlumeAudience("channel");
	}
	let meeting: z.infer<typeof participantsSchema>;
	try {
		const integration = await resolveWorkflowIntegrationForProvider(
			"MICROSOFT_GRAPH",
			input.userId,
			input.organizationId,
		);
		if (!integration) {
			return incompleteParlumeAudience("lookup_failed");
		}
		meeting = participantsSchema.parse(
			await executeMicrosoftTeamsTool(
				"parlume_channel",
				{ kind: "participants", meetingUrl: input.meetingUrl },
				input.userId,
				input.organizationId,
				integration.id,
			),
		);
	} catch (error) {
		parlumeLog("warn", "audience.lookup_failed", {
			error: error instanceof Error ? error.message : String(error),
		});
		return incompleteParlumeAudience("lookup_failed");
	}
	if (extractChannelThreadId(meeting.joinUrl)) {
		return incompleteParlumeAudience("channel");
	}
	if (!meeting.found) {
		return incompleteParlumeAudience("not_found");
	}
	// Counted before duplicates are dropped: a list over the cap was cut
	// short by the lookup, so someone in it may be missing.
	if (meeting.participants.length > MAX_MEETING_PARTICIPANTS) {
		return incompleteParlumeAudience("too_many");
	}
	const participants = distinctParticipants(meeting.participants);

	const inviterAccountId = await findParlumeInviterAccountId(input);
	// The inviter's own tenant: lookups through their connection find only
	// people in it.
	const homeTenantId =
		participants.find(
			(participant) =>
				inviterAccountId !== null &&
				participant.objectId?.toLowerCase() === inviterAccountId,
		)?.tenantId ??
		participants.find((participant) => participant.organizer)?.tenantId ??
		null;

	const outcomes = await mapWithConcurrency(
		participants,
		LOOKUP_CONCURRENCY,
		async (
			participant,
		): Promise<ParlumeAudienceRestriction | "confirmed" | "failed"> => {
			const { objectId, tenantId } = participant;
			if (
				!objectId ||
				(homeTenantId !== null &&
					tenantId !== null &&
					tenantId.toLowerCase() !== homeTenantId.toLowerCase())
			) {
				return {
					name: participantName(participant),
					reason: "external",
				};
			}
			try {
				const standing = await parlumeStandingForObjectId(
					input,
					objectId,
					inviterAccountId,
				);
				return standing
					? "confirmed"
					: {
							name: participantName(participant),
							reason: "no_access",
						};
			} catch (error) {
				parlumeLog("warn", "audience.participant_lookup_failed", {
					error:
						error instanceof Error ? error.message : String(error),
				});
				return "failed";
			}
		},
	);
	const lookupFailed = outcomes.includes("failed");
	const restricted = outcomes.filter(
		(outcome): outcome is ParlumeAudienceRestriction =>
			typeof outcome === "object",
	);
	return {
		complete: !lookupFailed,
		incompleteReason: lookupFailed ? "lookup_failed" : null,
		restricted,
		checked: participants.length,
	};
}
