import { describe, expect, it } from "vitest";
import {
	describeRoadmapPageView,
	PAGE_VIEW_ITEM_LIMIT,
} from "../roadmap-page-view";

const item = (n: number, tags: string[] = []) => ({
	identifier: `#${n}`,
	title: `Item ${n}`,
	kind: "FEATURE",
	tags: tags.map((value) => ({ value })),
});

const base = {
	projectName: "Example project",
	layout: "table",
	groupBy: "priority",
	filters: {},
	showClosed: false,
	categories: [{ key: "area", name: "Area" }],
};

describe("describeRoadmapPageView", () => {
	it("names the page, the items on it and their category values", () => {
		const text = describeRoadmapPageView({
			...base,
			items: [item(1, ["area:payments", "urgent"]), item(2)],
		});
		expect(text).toContain(
			"Page: the Roadmap of Example project, table layout, grouped by priority.",
		);
		expect(text).toContain("Filters: none; closed items hidden.");
		expect(text).toContain("The user sees 2 work items:");
		expect(text).toContain("- #1 (feature) Item 1 [Area: payments]");
		expect(text).toContain("- #2 (feature) Item 2 [Area: none]");
	});

	it("lists only the filters that are set", () => {
		const text = describeRoadmapPageView({
			...base,
			filters: {
				q: "refund",
				kind: ["BUG"],
				priority: [],
				missingAc: true,
				blocked: false,
				pmStatus: null,
				tags: [],
				tagsLogic: "OR",
			},
			showClosed: true,
			items: [],
		});
		expect(text).toContain(
			'Filters: q="refund", kind=BUG, missingAc; closed items shown.',
		);
		expect(text).toContain("The user sees 0 work items.");
	});

	it("counts the items past the limit instead of listing them", () => {
		const items = Array.from({ length: PAGE_VIEW_ITEM_LIMIT + 4 }, (_, i) =>
			item(i + 1),
		);
		const text = describeRoadmapPageView({ ...base, items });
		expect(text).toContain(`- #${PAGE_VIEW_ITEM_LIMIT} (feature)`);
		expect(text).not.toContain(`- #${PAGE_VIEW_ITEM_LIMIT + 1} (feature)`);
		expect(text).toContain("- and 4 more");
	});
});
