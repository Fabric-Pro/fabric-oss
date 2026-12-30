import type { EngagementProfile } from "@repo/database";
import { getEngagementProfileConfig } from "@repo/database/src/engagement-profiles";

/** New projects open in Context unless the profile starts with a backlog conversation.
 * Explicit links and remembered tabs take precedence in ProjectDetails. */
const OVERVIEW_TAB = "overview";
/** The tab that hosts the backlog chat (roadmap "AI Update"). */
const BACKLOG_CHAT_TAB = "stories";

export function defaultProjectTabForProfile<TabId extends string>(
	profile: EngagementProfile | null | undefined,
	validTabIds: readonly TabId[],
): TabId {
	if (
		profile &&
		getEngagementProfileConfig(profile).intakeMode === "conversation" &&
		(validTabIds as readonly string[]).includes(BACKLOG_CHAT_TAB)
	) {
		return BACKLOG_CHAT_TAB as TabId;
	}
	return (
		validTabIds.find((id) => id === "context") ??
		validTabIds.find((id) => id === OVERVIEW_TAB) ??
		validTabIds[0] ??
		(OVERVIEW_TAB as TabId)
	);
}
