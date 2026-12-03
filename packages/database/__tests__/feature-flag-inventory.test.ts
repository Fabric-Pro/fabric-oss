import {
	FEATURE_FLAG_KEYS,
	FEATURE_FLAG_REGISTRY,
	type FeatureFlagKey,
} from "@repo/utils/feature-flag-registry";
import { beforeEach, describe, expect, it, vi } from "vitest";

type InventoryRow = {
	key: string;
	firstSeenAt: Date;
	introducedAfterBaseline: boolean;
	reviewedAt: Date | null;
	reviewedBy: string | null;
};

const { store, overrides, inventory, overrideWrites } = vi.hoisted(() => {
	const store = new Map<string, InventoryRow>();
	const overrides: { rows: Array<{ key: string; enabled: boolean }> } = {
		rows: [],
	};
	const inventory = {
		findMany: vi.fn(
			async (args?: {
				where?: {
					introducedAfterBaseline?: boolean;
					reviewedAt?: null;
				};
			}) =>
				[...store.values()].filter(
					(row) =>
						(args?.where?.introducedAfterBaseline === undefined ||
							row.introducedAfterBaseline ===
								args.where.introducedAfterBaseline) &&
						(args?.where?.reviewedAt !== null ||
							row.reviewedAt === null),
				),
		),
		createMany: vi.fn(
			async ({
				data,
			}: {
				data: Array<{ key: string; introducedAfterBaseline: boolean }>;
			}) => {
				for (const row of data) {
					if (!store.has(row.key)) {
						store.set(row.key, {
							...row,
							firstSeenAt: new Date(),
							reviewedAt: null,
							reviewedBy: null,
						});
					}
				}
				return { count: data.length };
			},
		),
		updateMany: vi.fn(
			async ({
				where,
				data,
			}: {
				where: { key: { in: string[] } };
				data: { reviewedAt: Date; reviewedBy: string };
			}) => {
				let count = 0;
				for (const key of where.key.in) {
					const row = store.get(key);
					if (row && row.reviewedAt === null) {
						store.set(key, { ...row, ...data });
						count += 1;
					}
				}
				return { count };
			},
		),
	};
	const overrideWrites = {
		create: vi.fn(),
		createMany: vi.fn(),
		upsert: vi.fn(),
		update: vi.fn(),
		updateMany: vi.fn(),
		delete: vi.fn(),
		deleteMany: vi.fn(),
	};
	return { store, overrides, inventory, overrideWrites };
});

vi.mock("../prisma/client", () => ({
	db: {
		featureFlagInventory: inventory,
		featureFlagOverride: {
			findMany: vi.fn(async () => overrides.rows),
			...overrideWrites,
		},
	},
}));

vi.mock("@repo/logs", () => ({
	logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

import {
	getNewDisabledFeatureFlags,
	markNewFeatureFlagsReviewed,
	syncFeatureFlagInventory,
} from "../prisma/queries/feature-flag-inventory";
import { __resetFeatureFlagCacheForTest } from "../prisma/queries/feature-flags";

const [NEW_OFF, NEW_ON, OLD_OFF, SECOND_NEW_OFF] = FEATURE_FLAG_KEYS;

function setEnabled(states: Partial<Record<FeatureFlagKey, boolean>>) {
	overrides.rows = Object.entries(states).map(([key, enabled]) => ({
		key,
		enabled: Boolean(enabled),
	}));
}

function seedInventoryWithout(...absent: FeatureFlagKey[]) {
	for (const key of FEATURE_FLAG_KEYS) {
		if (!absent.includes(key)) {
			store.set(key, {
				key,
				firstSeenAt: new Date("2026-01-01T00:00:00Z"),
				introducedAfterBaseline: false,
				reviewedAt: null,
				reviewedBy: null,
			});
		}
	}
}

beforeEach(() => {
	vi.clearAllMocks();
	store.clear();
	overrides.rows = [];
	__resetFeatureFlagCacheForTest();
});

describe("syncFeatureFlagInventory", () => {
	it("records the first sync as a baseline that surfaces nothing", async () => {
		setEnabled(
			Object.fromEntries(FEATURE_FLAG_KEYS.map((key) => [key, false])),
		);

		expect(await getNewDisabledFeatureFlags()).toEqual([]);
		expect(store.size).toBe(FEATURE_FLAG_KEYS.length);
		expect(
			[...store.values()].every((row) => !row.introducedAfterBaseline),
		).toBe(true);
	});

	it("uses skipDuplicates so concurrent syncs cannot conflict", async () => {
		await syncFeatureFlagInventory();

		expect(inventory.createMany).toHaveBeenCalledWith(
			expect.objectContaining({ skipDuplicates: true }),
		);
	});

	it("does nothing when every registry key is already known", async () => {
		seedInventoryWithout();

		await syncFeatureFlagInventory();

		expect(inventory.createMany).not.toHaveBeenCalled();
	});
});

describe("getNewDisabledFeatureFlags", () => {
	it("surfaces a key added after the baseline while it is disabled", async () => {
		seedInventoryWithout(NEW_OFF);
		setEnabled({ [NEW_OFF]: false });

		const flags = await getNewDisabledFeatureFlags();

		expect(flags).toEqual([
			expect.objectContaining({
				key: NEW_OFF,
				label: FEATURE_FLAG_REGISTRY[NEW_OFF].label,
				description: FEATURE_FLAG_REGISTRY[NEW_OFF].description,
			}),
		]);
	});

	it("excludes a new key that is enabled", async () => {
		seedInventoryWithout(NEW_ON);
		setEnabled({ [NEW_ON]: true });

		expect(await getNewDisabledFeatureFlags()).toEqual([]);
		expect(store.get(NEW_ON)?.introducedAfterBaseline).toBe(true);
	});

	it("excludes a disabled key that predates the inventory", async () => {
		seedInventoryWithout(NEW_OFF);
		setEnabled({ [NEW_OFF]: false, [OLD_OFF]: false });

		const keys = (await getNewDisabledFeatureFlags()).map((f) => f.key);

		expect(keys).not.toContain(OLD_OFF);
	});

	it("surfaces every key added across skipped releases", async () => {
		seedInventoryWithout(NEW_OFF, SECOND_NEW_OFF);
		setEnabled({ [NEW_OFF]: false, [SECOND_NEW_OFF]: false });

		const keys = (await getNewDisabledFeatureFlags()).map((f) => f.key);

		expect(keys.sort()).toEqual([NEW_OFF, SECOND_NEW_OFF].sort());
	});

	it("excludes a flag once it has been reviewed", async () => {
		seedInventoryWithout(NEW_OFF, SECOND_NEW_OFF);
		setEnabled({ [NEW_OFF]: false, [SECOND_NEW_OFF]: false });
		await syncFeatureFlagInventory();

		expect(await markNewFeatureFlagsReviewed([NEW_OFF], "user_admin")).toBe(
			1,
		);
		const keys = (await getNewDisabledFeatureFlags()).map((f) => f.key);

		expect(keys).toEqual([SECOND_NEW_OFF]);
		expect(store.get(NEW_OFF)?.reviewedBy).toBe("user_admin");
	});

	it("excludes an inventory key that is no longer in the registry", async () => {
		seedInventoryWithout();
		store.set("REMOVED_FLAG", {
			key: "REMOVED_FLAG",
			firstSeenAt: new Date(),
			introducedAfterBaseline: true,
			reviewedAt: null,
			reviewedBy: null,
		});

		expect(await getNewDisabledFeatureFlags()).toEqual([]);
	});

	it("never writes a feature flag override", async () => {
		seedInventoryWithout(NEW_OFF, SECOND_NEW_OFF);
		setEnabled({ [NEW_OFF]: false });

		await getNewDisabledFeatureFlags();
		await markNewFeatureFlagsReviewed([NEW_OFF], "user_admin");

		for (const write of Object.values(overrideWrites)) {
			expect(write).not.toHaveBeenCalled();
		}
	});
});
