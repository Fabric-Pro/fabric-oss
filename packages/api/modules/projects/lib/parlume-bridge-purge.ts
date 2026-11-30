import {
	getParlumeBridgeSettings,
	purgeParlumeBridgeStorage,
} from "./parlume-attendee";
import { parlumeLog } from "./parlume-log";

/**
 * Asks the bridge to drop what it still holds of a session that is over:
 * once Fabric has finalized it, and when a member deletes it. Never throws.
 * True once the bridge confirmed its storage is gone, or when no bridge is
 * configured, so none holds anything. A bridge that cannot be reached, or
 * that still has a stream connected, keeps its storage until its hard-stop
 * alarm purges it, and the result is false: finalization goes on regardless,
 * and a delete is then not complete.
 */
export async function requestParlumeBridgePurge(
	sessionId: string,
	reason: "finalized" | "deleted",
): Promise<boolean> {
	try {
		const settings = getParlumeBridgeSettings();
		if (!settings) {
			return true;
		}
		const { purged } = await purgeParlumeBridgeStorage({
			settings,
			sessionId,
		});
		if (!purged) {
			parlumeLog("info", "bridge.purge_deferred", { sessionId, reason });
		}
		return purged;
	} catch (error) {
		parlumeLog("warn", "bridge.purge_failed", {
			sessionId,
			reason,
			error: error instanceof Error ? error.message : String(error),
		});
		return false;
	}
}
