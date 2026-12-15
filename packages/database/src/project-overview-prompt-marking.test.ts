import type { OverviewItemSection } from "@repo/utils/project-overview";
import { describe, expect, it } from "vitest";
import {
	markPlannedOverviewFields,
	OVERVIEW_PLANNED_MARKER,
	stripOverviewPlannedMarker,
	withOverviewPlannedMarker,
} from "./project-overview-prompt-marking";
import type { OverviewSyncItem } from "./project-overview-sync";

// Fizzy #2188 — accepted To Be Overview entries reach prompts marked as
// planned; everything else keeps its exact bytes. Every value is synthetic.

let idCounter = 0;

function item(
	section: OverviewItemSection,
	label: string,
	position: number,
	classification: "NONE" | "AS_IS" | "TO_BE" = "NONE",
): OverviewSyncItem {
	idCounter += 1;
	return {
		id: `item-${idCounter}`,
		section,
		label,
		classification,
		horizon: section === "goals" ? "UNSPECIFIED" : null,
		position,
		revision: 1,
	};
}

const marked = (text: string) => `${text} ${OVERVIEW_PLANNED_MARKER}`;

describe("markPlannedOverviewFields", () => {
	it("returns the input itself when no item is To Be", () => {
		const fields = { techStack: ["React", "Postgres"], goals: "Ship v2" };
		const items = [
			item("techStack", "React", 0, "AS_IS"),
			item("techStack", "Postgres", 1, "NONE"),
			item("goals", "Ship v2", 0, "AS_IS"),
		];
		expect(markPlannedOverviewFields(fields, items)).toBe(fields);
	});

	it("returns the input itself when there are no items at all", () => {
		const fields = { techStack: ["React"] };
		expect(markPlannedOverviewFields(fields, [])).toBe(fields);
	});

	it("marks only the To Be list entry and keeps length and order", () => {
		const fields = { techStack: ["React", "Kubernetes", "Postgres"] };
		const result = markPlannedOverviewFields(fields, [
			item("techStack", "React", 0, "AS_IS"),
			item("techStack", "Kubernetes", 1, "TO_BE"),
			item("techStack", "Postgres", 2, "NONE"),
		]);
		expect(result.techStack).toEqual([
			"React",
			marked("Kubernetes"),
			"Postgres",
		]);
		expect(fields.techStack).toEqual(["React", "Kubernetes", "Postgres"]);
	});

	it("keeps an unmarked section byte-identical (same array) when another section is marked", () => {
		const features = ["Billing"];
		const fields = { techStack: ["Kubernetes"], features };
		const result = markPlannedOverviewFields(fields, [
			item("techStack", "Kubernetes", 0, "TO_BE"),
			item("featureSnapshot", "Billing", 0, "AS_IS"),
		]);
		expect(result.techStack).toEqual([marked("Kubernetes")]);
		expect(result.features).toBe(features);
	});

	it("passes every other property through", () => {
		const fields = { name: "Example", techStack: ["Kubernetes"] };
		const result = markPlannedOverviewFields(fields, [
			item("techStack", "Kubernetes", 0, "TO_BE"),
		]);
		expect(result.name).toBe("Example");
	});

	it("leaves a column entry added outside the item path (drift) unmarked", () => {
		const fields = { techStack: ["Kubernetes", "Redis"] };
		const result = markPlannedOverviewFields(fields, [
			item("techStack", "Kubernetes", 0, "TO_BE"),
		]);
		expect(result.techStack).toEqual([marked("Kubernetes"), "Redis"]);
	});

	it("leaves a list entry that differs in case or whitespace unmarked (lists match by exact label)", () => {
		const fields = { techStack: ["kubernetes", " Kubernetes"] };
		const result = markPlannedOverviewFields(fields, [
			item("techStack", "Kubernetes", 0, "TO_BE"),
		]);
		expect(result).toBe(fields);
	});

	it("marks only the To Be copy of a duplicated label", () => {
		const fields = { features: ["Search", "Search"] };
		const result = markPlannedOverviewFields(fields, [
			item("featureSnapshot", "Search", 0, "AS_IS"),
			item("featureSnapshot", "Search", 1, "TO_BE"),
		]);
		expect(result.features).toEqual(["Search", marked("Search")]);
	});

	it("marks project types", () => {
		const fields = { projectTypes: ["Web", "Mobile"] };
		const result = markPlannedOverviewFields(fields, [
			item("projectTypes", "Web", 0, "AS_IS"),
			item("projectTypes", "Mobile", 1, "TO_BE"),
		]);
		expect(result.projectTypes).toEqual(["Web", marked("Mobile")]);
	});

	it("marks the end of a To Be goal when the column equals the projection", () => {
		const fields = { goals: "Ship v2 portal\n\nMigrate billing" };
		const result = markPlannedOverviewFields(fields, [
			item("goals", "Ship v2 portal", 0, "AS_IS"),
			item("goals", "Migrate billing", 1, "TO_BE"),
		]);
		expect(result.goals).toBe(
			`Ship v2 portal\n\n${marked("Migrate billing")}`,
		);
	});

	it("still marks goals whose column lines differ only in surrounding whitespace", () => {
		const fields = {
			goals: "  Ship v2 portal  \r\n\r\n\r\nMigrate billing \n",
		};
		const result = markPlannedOverviewFields(fields, [
			item("goals", "Ship v2 portal", 0, "NONE"),
			item("goals", "Migrate billing", 1, "TO_BE"),
		]);
		expect(result.goals).toBe(
			`Ship v2 portal\n\n${marked("Migrate billing")}`,
		);
	});

	it("returns drifted goals untouched even with a To Be goal item", () => {
		const fields = {
			goals: "Ship v2 portal\n\nMigrate billing\n\nHire a designer",
		};
		const result = markPlannedOverviewFields(fields, [
			item("goals", "Ship v2 portal", 0, "AS_IS"),
			item("goals", "Migrate billing", 1, "TO_BE"),
		]);
		expect(result).toBe(fields);
	});

	it("marks a To Be item whatever flag it carries (no recommendations are read)", () => {
		// A Stale flag is an undecided recommendation; the helper keys on the
		// stored classification only, so the item is marked like any To Be.
		const fields = { techStack: ["Kubernetes"] };
		const result = markPlannedOverviewFields(fields, [
			item("techStack", "Kubernetes", 0, "TO_BE"),
		]);
		expect(result.techStack).toEqual([marked("Kubernetes")]);
	});

	it("returns only the keys the input carries", () => {
		const fields = { techStack: ["Kubernetes"] };
		const result = markPlannedOverviewFields(fields, [
			item("techStack", "Kubernetes", 0, "TO_BE"),
			item("goals", "Migrate billing", 0, "TO_BE"),
		]);
		expect(Object.keys(result)).toEqual(["techStack"]);
	});

	it("treats null and empty columns as nothing to mark", () => {
		const fields = { goals: null, techStack: null, features: [] };
		const result = markPlannedOverviewFields(fields, [
			item("techStack", "Kubernetes", 0, "TO_BE"),
		]);
		expect(result).toBe(fields);
	});
});

describe("stripOverviewPlannedMarker", () => {
	it("removes every occurrence with its leading space", () => {
		const text = `Uses ${withOverviewPlannedMarker("Kubernetes")} and ${withOverviewPlannedMarker("Redis")}.`;
		expect(stripOverviewPlannedMarker(text)).toBe(
			"Uses Kubernetes and Redis.",
		);
	});

	it("removes a marker with no space before it", () => {
		expect(
			stripOverviewPlannedMarker(`${OVERVIEW_PLANNED_MARKER} Kubernetes`),
		).toBe(" Kubernetes");
	});

	it("returns text without the marker unchanged", () => {
		const text = "planned: accepted future direction, in prose";
		expect(stripOverviewPlannedMarker(text)).toBe(text);
	});
});
