import { describe, expect, it } from "vitest";
import {
	destinationHref,
	findSearchDestinations,
	matchedKeyword,
	type SearchDestination,
	storyIdForPath,
} from "../search-destination";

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

const development: SearchDestination = {
	title: "Development",
	href: "/settings/development",
	keywords: "repositories, branches, code index",
	scope: "project",
	scopeName: "Example project",
};
const codingInstructions: SearchDestination = {
	title: "Coding Instructions",
	href: "/coding-instructions",
	description: "Rules agents follow, synced from a repository.",
};
const reports: SearchDestination = { title: "Reports", href: "/reports" };

describe("findSearchDestinations", () => {
	it("drops matches found only in a description when one is named", () => {
		expect(
			findSearchDestinations(
				[codingInstructions, development],
				"repositor",
			),
		).toEqual([development]);
	});

	it("falls back to description matches when nothing is named", () => {
		expect(
			findSearchDestinations([codingInstructions, reports], "synced"),
		).toEqual([codingInstructions]);
	});

	it("matches the start of a word, not its middle", () => {
		expect(findSearchDestinations([reports], "port")).toEqual([]);
		expect(findSearchDestinations([reports], "rep")).toEqual([reports]);
	});

	it("finds a project's page by project name and page name", () => {
		expect(
			findSearchDestinations([development, reports], "example dev"),
		).toEqual([development]);
	});

	it("names the keyword a section was found by", () => {
		expect(matchedKeyword(development, "branch")).toBe("branches");
		expect(matchedKeyword(development, "develop")).toBeUndefined();
	});

	it("names the keyword that matches the most of the query", () => {
		const management: SearchDestination = {
			title: "Project Management",
			href: "/settings/project-management",
			keywords: "ticket sync, auto-push, status sync, auto-fill",
		};
		expect(matchedKeyword(management, "auto-fill")).toBe("auto-fill");
		expect(matchedKeyword(management, "status sync")).toBe("status sync");
	});

	it("keeps the title when no keyword names a query word the title leaves out", () => {
		const members: SearchDestination = {
			title: "Members",
			href: "/settings/members",
			keywords: "team members, access, invitations, invite",
		};
		expect(matchedKeyword(members, "how do i add members")).toBeUndefined();
		expect(matchedKeyword(members, "members")).toBeUndefined();
	});

	it("names the keyword when the query names both the destination and the keyword", () => {
		const management: SearchDestination = {
			title: "Project Management",
			href: "/settings/project-management",
			keywords: "PM tool, categories",
		};
		expect(matchedKeyword(management, "project categories")).toBe(
			"categories",
		);
		expect(matchedKeyword(management, "project management categ")).toBe(
			"categories",
		);
		const members: SearchDestination = {
			title: "Members",
			href: "/settings/members",
			keywords: "team, access, invitations, invite, roles, guests",
		};
		expect(matchedKeyword(members, "members access")).toBe("access");
		expect(matchedKeyword(members, "team members")).toBe("team");
	});
});

describe("destinationHref", () => {
	const management: SearchDestination = {
		title: "Project Management",
		href: "/projects/p1?tab=settings&settingsTab=project-management",
		keywords: "PM tool, categories",
		anchors: { categories: "project-categories-settings" },
	};

	it("leads to the card holding the keyword", () => {
		expect(destinationHref(management, "categories")).toBe(
			"/projects/p1?tab=settings&settingsTab=project-management&settingsAnchor=project-categories-settings",
		);
	});

	it("leads to the section when the keyword has no card", () => {
		expect(destinationHref(management, "PM tool")).toBe(management.href);
		expect(destinationHref(management, undefined)).toBe(management.href);
	});
});
