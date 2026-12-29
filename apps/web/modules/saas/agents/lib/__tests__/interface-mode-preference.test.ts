import { describe, expect, it } from "vitest";
import { orchestratorPreferencesQueryKey } from "../interface-mode-preference";

describe("orchestrator preferences", () => {
	it("keys per organization", () => {
		expect(orchestratorPreferencesQueryKey(undefined)).toEqual([
			"orchestrator-preferences",
			null,
		]);
		expect(orchestratorPreferencesQueryKey("org_2")).toEqual([
			"orchestrator-preferences",
			"org_2",
		]);
	});
});
