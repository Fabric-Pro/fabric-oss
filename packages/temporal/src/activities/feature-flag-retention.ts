import {
	getFeatureFlagRetentionState,
	markDueFeatureFlagCleanupPrompts,
} from "@repo/database";

export async function checkFeatureFlagRetention(): Promise<{ count: number }> {
	if (!(await getFeatureFlagRetentionState()).enabled) {
		return { count: 0 };
	}
	return markDueFeatureFlagCleanupPrompts();
}
