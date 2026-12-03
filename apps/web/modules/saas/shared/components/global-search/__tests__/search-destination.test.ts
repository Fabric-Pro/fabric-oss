import { describe, expect, it } from "vitest";
import { findSearchDestinations, storyIdForPath } from "../search-destination";

const roadmap = { title: "Roadmap", href: "/roadmap" };
const newsletter = { title: "Newsletter", href: "/newsletter" };
const backlog = { title: "Backlog", href: "/backlog" };

describe("findSearchDestinations aliases", () => {
	it("surfaces Newsletter for release notes and names the alias", () => {
		expect(
			findSearchDestinations([roadmap, newsletter], "Release notes"),
		).toEqual([{ ...newsletter, matchedAlias: "release notes" }]);
	});

	it("ranks an exact title match ahead of an alias-only match", () => {
		expect(
			findSearchDestinations([roadmap, backlog], "backlog").map(
				({ href }) => href,
			),
		).toEqual(["/backlog", "/roadmap"]);
	});

	it("answers a question with the destination it names", () => {
		const members = { title: "Members", href: "/members" };
		expect(
			findSearchDestinations([roadmap, members], "How do I add members?"),
		).toEqual([members]);
		expect(
			findSearchDestinations([roadmap, members], "where is the backlog"),
		).toEqual([roadmap]);
	});

	it("does not treat stop words as content outside a question", () => {
		expect(findSearchDestinations([roadmap], "the")).toEqual([]);
	});

	it("returns a destination once when its description and alias both match, naming the alias", () => {
		const results = findSearchDestinations(
			[{ ...roadmap, description: "backlog" }],
			"backlog",
		);
		expect(results).toEqual([
			{ ...roadmap, description: "backlog", matchedAlias: "backlog" },
		]);
	});

	it("names the alias when only the description and the alias match", () => {
		const projectNewsletter = {
			...newsletter,
			description: "External release notes & subscribers",
			scopeName: "Example project",
		};
		expect(
			findSearchDestinations(
				[roadmap, projectNewsletter],
				"release notes",
			),
		).toEqual([{ ...projectNewsletter, matchedAlias: "release notes" }]);
		expect(
			findSearchDestinations([projectNewsletter], "newsletter"),
		).toEqual([projectNewsletter]);
	});
});

describe("storyIdForPath", () => {
	it("reads the work item only from a project's work-item page", () => {
		expect(
			storyIdForPath(
				"/app/example/projects/p1/stories/s1",
				"/app/example",
			),
		).toBe("s1");
		expect(
			storyIdForPath(
				"/app/example/projects/p1/stories/s1/x",
				"/app/example",
			),
		).toBe("s1");
		expect(
			storyIdForPath(
				"/app/example/projects/p1/documents/d1",
				"/app/example",
			),
		).toBeUndefined();
		expect(
			storyIdForPath("/app/example/projects/p1", "/app/example"),
		).toBeUndefined();
		expect(
			storyIdForPath("/app/example/time", "/app/example"),
		).toBeUndefined();
	});
});
