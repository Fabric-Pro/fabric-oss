import { describe, expect, it } from "vitest";
import { limitRoadmapMatches, MAX_SEARCH_ENTRIES } from "../roadmap-limit";

type Option = { href: string; roadmapProjectId?: string };
type Group = { id: string; options: Option[] };

const others = (count: number): Option[] =>
	Array.from({ length: count }, (_, index) => ({ href: `page-${index}` }));
const matches = (count: number, projectId = "p1"): Option[] =>
	Array.from({ length: count }, (_, index) => ({
		href: `item-${projectId}-${index}`,
		roadmapProjectId: projectId,
	}));
const action = { href: "search-roadmap" };
const searchRoadmap = () => action;
const hrefs = (groups: readonly Group[]) =>
	groups.flatMap(({ options }) => options.map(({ href }) => href));

describe("limitRoadmapMatches", () => {
	it("lists six other entries, the three best matches and Search Roadmap for six and seven", () => {
		const groups: Group[] = [
			{ id: "pages", options: others(5) },
			{ id: "roadmap", options: matches(7) },
		];

		// Ask Genie is the sixth other entry.
		const limited = limitRoadmapMatches(groups, 1, searchRoadmap);

		expect(hrefs(limited)).toEqual([
			...others(5).map(({ href }) => href),
			"item-p1-0",
			"item-p1-1",
			"item-p1-2",
			"search-roadmap",
		]);
		expect(hrefs(limited).length + 1).toBe(MAX_SEARCH_ENTRIES);
	});

	it("changes nothing when every entry fits in ten", () => {
		const groups: Group[] = [
			{ id: "pages", options: others(4) },
			{ id: "roadmap", options: matches(5) },
		];

		expect(limitRoadmapMatches(groups, 1, searchRoadmap)).toEqual(groups);
	});

	it.each([
		[1, 12],
		[3, 20],
		[8, 3],
	])("keeps all %i other entries and the first 9 - N matches", (n, r) => {
		const groups: Group[] = [
			{ id: "pages", options: others(n) },
			{ id: "roadmap", options: matches(r) },
		];

		const limited = limitRoadmapMatches(groups, 0, searchRoadmap);

		expect(limited[0]?.options).toEqual(others(n));
		expect(limited[1]?.options).toEqual([
			...matches(r).slice(0, 9 - n),
			action,
		]);
	});

	it("lists no match, only Search Roadmap, beside nine other entries", () => {
		const groups: Group[] = [
			{ id: "pages", options: others(8) },
			{ id: "roadmap", options: matches(2) },
		];

		const limited = limitRoadmapMatches(groups, 1, searchRoadmap);

		expect(hrefs(limited)).toEqual([
			...others(8).map(({ href }) => href),
			"search-roadmap",
		]);
	});

	it("keeps every other entry when they alone pass ten", () => {
		const groups: Group[] = [
			{ id: "pages", options: others(11) },
			{ id: "roadmap", options: matches(4) },
		];

		const limited = limitRoadmapMatches(groups, 1, searchRoadmap);

		expect(hrefs(limited)).toEqual([
			...others(11).map(({ href }) => href),
			"search-roadmap",
		]);
	});

	it("keeps matches in display order across project groups and closes the first match's group with the action", () => {
		const groups: Group[] = [
			{ id: "project:p1", options: [...others(2), ...matches(3, "p1")] },
			{ id: "project:p2", options: matches(8, "p2") },
		];
		const firstMatches: Option[] = [];

		const limited = limitRoadmapMatches(groups, 1, (first) => {
			firstMatches.push(first);
			return action;
		});

		expect(firstMatches).toEqual([matches(1, "p1")[0]]);
		expect(limited[0]?.options).toEqual([
			...others(2),
			...matches(3, "p1"),
			action,
		]);
		expect(limited[1]?.options).toEqual(matches(3, "p2"));
	});

	it("leaves the matches alone when there is no roadmap to send the query to", () => {
		const groups: Group[] = [
			{ id: "pages", options: others(6) },
			{ id: "roadmap", options: matches(7) },
		];

		expect(limitRoadmapMatches(groups, 0, () => null)).toEqual(groups);
	});
});
