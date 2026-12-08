import { describe, expect, it } from "vitest";
import {
	placeFromAddress,
	projectTabPlace,
	settingsSectionPlace,
} from "../fabric-location";

describe("naming a place in Fabric", () => {
	it("names a project tab by its label and purpose", () => {
		expect(projectTabPlace("stories")).toMatch(/^Tab: Roadmap — Track /);
		expect(projectTabPlace("not-a-tab")).toBeNull();
	});

	it("names a settings section and what it holds", () => {
		expect(settingsSectionPlace("project-management")).toMatch(
			/^Settings section: Project Management — .*Holds: .*categories/,
		);
		expect(settingsSectionPlace("nowhere")).toBeNull();
	});

	it("names a workspace page from its address, the closest match first", () => {
		expect(
			placeFromAddress(
				"/app/example/connections",
				"?tab=credentials",
				"/app/example",
			),
		).toMatch(/^Fabric page: Credentials — /);
		expect(
			placeFromAddress("/app/example/nowhere", "", "/app/example"),
		).toBeNull();
	});
});
