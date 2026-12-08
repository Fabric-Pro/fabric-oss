import { describe, expect, it } from "vitest";
import type { StoryCategory } from "../../hooks/useStoryCategories";
import {
	buildRowCategories,
	canonicalizeCategoryTags,
	categoryForGroupBy,
	categoryLaneKeys,
	categoryValueNames,
	freeTags,
	NO_CATEGORY_VALUE_LANE,
} from "../story-category-view";

const area: StoryCategory = {
	id: "c1",
	key: "area",
	name: "Area",
	isSystem: true,
	values: [
		{
			id: "v1",
			slug: "payments",
			name: "Payments",
			aliases: ["billing"],
			usageCount: 0,
		},
		{
			id: "v2",
			slug: "roadmap",
			name: "Roadmap",
			aliases: [],
			usageCount: 0,
		},
	],
};
const customer: StoryCategory = {
	id: "c2",
	key: "customer",
	name: "Customer",
	isSystem: false,
	values: [
		{
			id: "v3",
			slug: "example-co",
			name: "Example Co",
			aliases: [],
			usageCount: 0,
		},
	],
};

const story = (id: string, ...values: string[]) => ({
	id,
	tags: values.map((value, i) => ({
		id: `${id}-t${i}`,
		value,
		createdById: null,
	})),
});

describe("canonicalizeCategoryTags", () => {
	it("rewrites legacy spellings and aliases to the canonical tag once", () => {
		const [out] = canonicalizeCategoryTags(
			[story("s1", "area:Payment", "area:Billing", "frontend")],
			[area],
		);
		expect(out?.tags.map((t) => t.value)).toEqual([
			"area:payments",
			"frontend",
		]);
	});

	it("keeps the identity of stories that need no change", () => {
		const input = [story("s1", "area:payments", "phase:1")];
		expect(canonicalizeCategoryTags(input, [area])[0]).toBe(input[0]);
	});

	it("is a no-op before the catalog loads", () => {
		const input = [story("s1", "area:Payment")];
		expect(canonicalizeCategoryTags(input, [])).toBe(input);
	});
});

describe("categoryLaneKeys", () => {
	it("puts an item in one lane per value", () => {
		expect(
			categoryLaneKeys(
				story("s1", "area:payments", "area:roadmap"),
				area,
			),
		).toEqual(["v1", "v2"]);
	});

	it("sends an item without a value to the no-value lane", () => {
		expect(categoryLaneKeys(story("s1", "frontend"), area)).toEqual([
			NO_CATEGORY_VALUE_LANE,
		]);
	});
});

describe("buildRowCategories", () => {
	const order = ["title", "tags", "category:customer", "category:area"];

	it("lists visible categories in field order and skips the grouped one", () => {
		const row = buildRowCategories(
			[area, customer],
			order,
			() => true,
			"area",
		);
		expect(row.columns.map((c) => c.key)).toEqual(["customer"]);
		expect(row.keys).toEqual(new Set(["area", "customer"]));
	});

	it("leaves out categories hidden in the view and deleted ones", () => {
		const row = buildRowCategories(
			[area],
			["category:gone", ...order],
			(field) => field !== "category:customer",
			null,
		);
		expect(row.columns.map((c) => c.field)).toEqual(["category:area"]);
	});

	it("names a story's values and keeps category values out of the free tags", () => {
		const row = buildRowCategories(
			[area, customer],
			order,
			() => true,
			null,
		);
		const tags = [
			{ value: "area:payments" },
			{ value: "area:retired" },
			{ value: "customer:example-co" },
			{ value: "frontend" },
		];
		const areaColumn = row.columns.find((c) => c.key === "area");
		expect(areaColumn && categoryValueNames(tags, areaColumn)).toEqual([
			"Payments",
			"retired",
		]);
		expect(freeTags(tags, row.keys)).toEqual([{ value: "frontend" }]);
	});
});

describe("categoryForGroupBy", () => {
	it("finds the category a group-by names", () => {
		expect(categoryForGroupBy("category:customer", [area, customer])).toBe(
			customer,
		);
		expect(categoryForGroupBy("priority", [area])).toBeNull();
		expect(categoryForGroupBy("category:gone", [area])).toBeNull();
	});
});
