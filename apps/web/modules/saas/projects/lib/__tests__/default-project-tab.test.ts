import { describe, expect, it } from "vitest";
import { defaultProjectTabForProfile } from "../default-project-tab";

const TABS = [
	"overview",
	"documents",
	"stories",
	"kanban",
	"settings",
] as const;

describe("defaultProjectTabForProfile", () => {
	it("lands EXPLORE projects on the backlog chat tab", () => {
		expect(defaultProjectTabForProfile("EXPLORE", TABS)).toBe("stories");
	});

	it("falls back to overview when Context is hidden", () => {
		expect(defaultProjectTabForProfile("PROPOSAL", TABS)).toBe("overview");
		expect(defaultProjectTabForProfile("GOVERNED", TABS)).toBe("overview");
		expect(defaultProjectTabForProfile("DELEGATED", TABS)).toBe("overview");
		expect(defaultProjectTabForProfile(null, TABS)).toBe("overview");
		expect(defaultProjectTabForProfile(undefined, TABS)).toBe("overview");
	});

	it("lands on the source workspace unless backlog intake takes priority", () => {
		const visible = [...TABS, "context"];
		for (const profile of [
			"PROPOSAL",
			"GOVERNED",
			"DELEGATED",
			null,
			undefined,
		] as const) {
			expect(defaultProjectTabForProfile(profile, visible)).toBe(
				"context",
			);
		}
		expect(defaultProjectTabForProfile("EXPLORE", visible)).toBe("stories");
	});
	it("never returns a tab the page does not have", () => {
		expect(defaultProjectTabForProfile("EXPLORE", ["overview"])).toBe(
			"overview",
		);
	});
});
