import {
	FEATURE_FLAG_KEYS,
	FEATURE_FLAG_REGISTRY,
	type FeatureFlagKey,
	isFeatureFlagKey,
} from "@repo/utils/feature-flag-registry";
import { db } from "../client";
import { getAllFlagsDetailed } from "./feature-flags";

export interface NewDisabledFeatureFlag {
	key: FeatureFlagKey;
	label: string;
	description: string;
	firstSeenAt: Date;
}

/**
 * Records every registry key this installation has not seen yet.
 *
 * The first sync on an empty table is the baseline: those keys predate the
 * inventory, so they are never reported as new. Later syncs compare against
 * the stored inventory rather than the previous release, so an upgrade that
 * skips several releases reports every key it introduced. `skipDuplicates`
 * keeps concurrent syncs from conflicting.
 */
export async function syncFeatureFlagInventory(): Promise<void> {
	const rows = await db.featureFlagInventory.findMany({
		select: { key: true },
	});
	const known = new Set(rows.map((row) => row.key));
	const missing = FEATURE_FLAG_KEYS.filter((key) => !known.has(key));
	if (missing.length === 0) {
		return;
	}
	const introducedAfterBaseline = known.size > 0;
	await db.featureFlagInventory.createMany({
		data: missing.map((key) => ({ key, introducedAfterBaseline })),
		skipDuplicates: true,
	});
}

/** Flags an upgrade introduced that are still off and not yet reviewed. */
export async function getNewDisabledFeatureFlags(): Promise<
	NewDisabledFeatureFlag[]
> {
	await syncFeatureFlagInventory();
	const [rows, resolved] = await Promise.all([
		db.featureFlagInventory.findMany({
			where: { introducedAfterBaseline: true, reviewedAt: null },
			select: { key: true, firstSeenAt: true },
			orderBy: [{ firstSeenAt: "asc" }, { key: "asc" }],
		}),
		getAllFlagsDetailed(),
	]);
	const enabled = new Map(resolved.map((flag) => [flag.key, flag.enabled]));
	return rows.flatMap((row) => {
		if (!isFeatureFlagKey(row.key) || enabled.get(row.key) !== false) {
			return [];
		}
		const { label, description } = FEATURE_FLAG_REGISTRY[row.key];
		return [
			{ key: row.key, label, description, firstSeenAt: row.firstSeenAt },
		];
	});
}

/** Marks the given flags reviewed for the whole installation. */
export async function markNewFeatureFlagsReviewed(
	keys: FeatureFlagKey[],
	userId: string,
): Promise<number> {
	if (keys.length === 0) {
		return 0;
	}
	const { count } = await db.featureFlagInventory.updateMany({
		where: { key: { in: keys }, reviewedAt: null },
		data: { reviewedAt: new Date(), reviewedBy: userId },
	});
	return count;
}
