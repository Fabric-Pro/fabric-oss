import { listPendingVectorCleanupsForProject } from "@repo/database";
import { drainSyncedContextCleanupOnce } from "./delete-synced-context";
import { requestParlumeBridgePurge } from "./parlume-bridge-purge";
import { cleanupParlumeProviderData } from "./parlume-finalization";
import { parlumeLog } from "./parlume-log";

/**
 * The copies of a deleted meeting held outside Fabric's database: the
 * bridge's Durable Object storage, the meeting bot provider's data for the
 * bot, and the transcript's vectors in the search index.
 */
export const PARLUME_DELETION_TARGETS = [
	"bridge",
	"meeting_bot",
	"search_index",
] as const;
type ParlumeDeletionTarget = (typeof PARLUME_DELETION_TARGETS)[number];

/**
 * Removes the copies of a session whose content Fabric's database has just
 * deleted, and returns those it could not confirm gone. Each is tried even
 * when another fails, and each is safe to try again: the bridge purges
 * nothing twice, the provider's data is deleted once (`providerDataDeletedAt`),
 * and every vector cleanup still queued for the transcript is drained, an
 * earlier delete's included.
 */
export async function purgeParlumeSessionCopies(session: {
	id: string;
	projectId: string;
	organizationId: string;
	userId: string;
	transcriptContextId: string | null;
}): Promise<ParlumeDeletionTarget[]> {
	const [bridge, meetingBot, searchIndex] = await Promise.all([
		requestParlumeBridgePurge(session.id, "deleted"),
		removeMeetingBotData(session.id),
		drainTranscriptVectors(session),
	]);
	const pending: ParlumeDeletionTarget[] = [];
	if (!bridge) {
		pending.push("bridge");
	}
	if (!meetingBot) {
		pending.push("meeting_bot");
	}
	if (!searchIndex) {
		pending.push("search_index");
	}
	return pending;
}

async function removeMeetingBotData(sessionId: string): Promise<boolean> {
	try {
		await cleanupParlumeProviderData(sessionId);
		return true;
	} catch (error) {
		parlumeLog("warn", "session.provider_delete_failed", {
			sessionId,
			error: error instanceof Error ? error.message : String(error),
		});
		return false;
	}
}

async function drainTranscriptVectors(session: {
	projectId: string;
	organizationId: string;
	userId: string;
	transcriptContextId: string | null;
}): Promise<boolean> {
	const contextId = session.transcriptContextId;
	if (!contextId) {
		return true;
	}
	try {
		const queued = await listPendingVectorCleanupsForProject({
			projectId: session.projectId,
			tenant: {
				userId: session.userId,
				organizationId: session.organizationId,
			},
		});
		let drained = true;
		for (const record of queued) {
			if (
				record.contextIds.includes(contextId) &&
				!(await drainSyncedContextCleanupOnce(record))
			) {
				drained = false;
			}
		}
		return drained;
	} catch (error) {
		parlumeLog("warn", "session.vector_drain_failed", {
			contextId,
			error: error instanceof Error ? error.message : String(error),
		});
		return false;
	}
}
