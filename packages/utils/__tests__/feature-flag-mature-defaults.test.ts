import { describe, expect, it } from "vitest";
import {
	FEATURE_DEFAULTS_GENERATION,
	FEATURE_FLAG_KEYS,
	FEATURE_FLAG_REGISTRY,
	type FeatureFlagDefinition,
	resolveDefault,
	resolveFlag,
} from "../lib/feature-flag-registry";

const promoted: FeatureFlagDefinition = {
	label: "Promoted",
	description: "A flag promoted under the maturity policy.",
	envVar: null,
	default: false,
	matureSince: 2,
};

describe("resolveDefault", () => {
	it("turns a promoted flag on for an installation initialized at or after its generation", () => {
		expect(resolveDefault(promoted, 2)).toBe(true);
		expect(resolveDefault(promoted, 3)).toBe(true);
	});

	it("keeps a promoted flag off for an installation initialized before its generation", () => {
		expect(resolveDefault(promoted, 0)).toBe(false);
		expect(resolveDefault(promoted, 1)).toBe(false);
	});

	it("keeps a flag that was never promoted off for every installation", () => {
		expect(
			resolveDefault({ ...promoted, matureSince: undefined }, 99),
		).toBe(false);
	});

	it("applies no mature default when the installation generation is unknown", () => {
		expect(resolveDefault(promoted, undefined)).toBe(false);
	});
});

describe("registry promotions", () => {
	it("stamps new installations at a generation that includes every promotion", () => {
		expect(FEATURE_DEFAULTS_GENERATION).toBeGreaterThanOrEqual(1);
		for (const key of FEATURE_FLAG_KEYS) {
			const definition: FeatureFlagDefinition =
				FEATURE_FLAG_REGISTRY[key];
			if (definition.matureSince !== undefined) {
				expect(definition.default).toBe(false);
				expect(definition.matureSince).toBeGreaterThanOrEqual(1);
				expect(FEATURE_DEFAULTS_GENERATION).toBeGreaterThanOrEqual(
					definition.matureSince,
				);
			}
		}
	});
});

describe("resolveFlag precedence over the installation generation", () => {
	const latest = Number.MAX_SAFE_INTEGER;

	it("lets an explicit env off beat any default", () => {
		expect(
			resolveFlag(
				"PROJECT_READINESS",
				{ installGeneration: latest },
				{ FABRIC_FEATURE_PROJECT_READINESS: "false" },
			),
		).toEqual({ enabled: false, source: "env" });
	});

	it("lets a persisted override beat any default", () => {
		expect(
			resolveFlag(
				"PROJECT_READINESS",
				{ global: false, installGeneration: latest },
				{},
			),
		).toEqual({ enabled: false, source: "override" });
	});

	it("resolves a flag to its promotion state on a new installation", () => {
		const definition: FeatureFlagDefinition =
			FEATURE_FLAG_REGISTRY.PROJECT_READINESS;
		expect(
			resolveFlag("PROJECT_READINESS", { installGeneration: latest }, {}),
		).toEqual({
			enabled: definition.matureSince !== undefined,
			source: "default",
		});
	});
});
