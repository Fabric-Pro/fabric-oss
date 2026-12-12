// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	type DocsPage,
	handleSearchDocs,
	searchDocSections,
} from "../tools/docs-search-tools";
import type { GatewaySession } from "../types";

const docs = vi.hoisted(() => ({
	pages: [] as DocsPage[],
}));

const knowledge = vi.hoisted(() => ({
	flag: vi.fn(),
	release: vi.fn(),
	search: vi.fn(),
}));

vi.mock("@repo/utils", () => ({
	getBaseUrl: () => "https://docs.example.com",
}));
vi.mock("@repo/database", () => ({
	isFeatureEnabledOrDefault: knowledge.flag,
	getFabricKnowledgeRelease: knowledge.release,
	searchFabricKnowledge: knowledge.search,
}));
vi.mock("../../../../../../app/docs-source", () => ({
	docsSource: { getPages: () => docs.pages },
}));

const MEMBERS_PAGE: DocsPage = {
	slugs: ["features", "organizations"],
	data: {
		title: "Organizations",
		description: "Work together in a shared organization.",
		structuredData: {
			headings: [
				{ id: "invite-members", content: "Invite members" },
				{ id: "billing", content: "Billing" },
			],
			contents: [
				{
					heading: undefined,
					content: "An organization groups people.",
				},
				{
					heading: "invite-members",
					content: "Open Settings, then Members, and choose Invite.",
				},
				{ heading: "billing", content: "Plans are billed monthly." },
			],
		},
	},
};

const REPORTS_PAGE: DocsPage = {
	slugs: ["features", "reports"],
	data: {
		title: "Reports",
		structuredData: {
			headings: [{ id: "schedule", content: "Schedule a report" }],
			contents: [
				{ heading: "schedule", content: "Pick a time and recipients." },
			],
		},
	},
};

const url = (slugs: string[]) =>
	`https://docs.example.com/en/docs/${slugs.join("/")}`;

const session = {
	userId: "user-1",
	organizationId: "org-1",
	projectId: "project-1",
} as GatewaySession;

function search(query: string) {
	return handleSearchDocs({ query }, session);
}

const INDEX_PAGE: DocsPage = {
	slugs: [],
	data: {
		title: "Intro to Fabric",
		description:
			"Fabric is where a software team delivers with agents. One project holds the spec.",
		structuredData: {
			headings: [
				{
					id: "ask-your-first-question",
					content: "Ask your first question",
				},
			],
			contents: [
				{
					heading: "ask-your-first-question",
					content: "Open Genie in the sidebar and type the question.",
				},
			],
		},
	},
};

const GETTING_STARTED_PAGE: DocsPage = {
	slugs: ["getting-started", "overview"],
	data: {
		title: "Your first conversation",
		description: "Sign in, open Genie, and ask something about the work.",
		structuredData: { headings: [], contents: [] },
	},
};

const COMPONENTS_PAGE: DocsPage = {
	slugs: ["guides", "ui"],
	data: {
		title: "UI building blocks",
		structuredData: {
			headings: [{ id: "components", content: "Components" }],
			contents: [
				{
					heading: "components",
					content:
						"Reuse the shared components before writing new ones.",
				},
			],
		},
	},
};

const ALL_PAGES = [
	REPORTS_PAGE,
	MEMBERS_PAGE,
	COMPONENTS_PAGE,
	INDEX_PAGE,
	GETTING_STARTED_PAGE,
];

const ON = { selfKnowledge: true };
const OFF = { selfKnowledge: false };

describe("searchDocSections", () => {
	it("answers a how-do-I question with the matching section and its docs anchor", () => {
		const { sections, overview } = searchDocSections(
			ALL_PAGES,
			"How do I add members?",
			5,
			url,
			ON,
		);

		expect(overview).toBe(false);
		expect(sections[0]).toEqual({
			title: "Organizations",
			section: "Invite members",
			url: "https://docs.example.com/en/docs/features/organizations#invite-members",
			excerpt: "Open Settings, then Members, and choose Invite.",
		});
	});

	it.each([
		"what can Fabric do?",
		"in one short sentence, what can Fabric do?",
		"What is Fabric?",
	])("answers %s with the overview pages", (query) => {
		const { sections, overview } = searchDocSections(
			ALL_PAGES,
			query,
			5,
			url,
			ON,
		);

		expect(overview).toBe(true);
		expect(sections.map((s) => s.url)).toEqual([
			"https://docs.example.com/en/docs/",
			"https://docs.example.com/en/docs/getting-started/overview",
		]);
		expect(sections[0].excerpt).toContain(
			"Fabric is where a software team delivers with agents.",
		);
		expect(sections[0].excerpt).toContain("Ask your first question");
	});

	it("matches whole words only, so 'one' does not find 'components'", () => {
		const { sections } = searchDocSections(
			[COMPONENTS_PAGE],
			"one components",
			5,
			url,
			ON,
		);
		expect(sections).toHaveLength(1);
		expect(sections[0].section).toBe("Components");

		const onlyOne = searchDocSections([COMPONENTS_PAGE], "one", 5, url, ON);
		expect(onlyOne).toEqual({ sections: [], overview: true });
	});

	it("falls back to the overview when the best section matches fewer than half the terms", () => {
		const { overview } = searchDocSections(
			ALL_PAGES,
			"billing invoices refunds taxes",
			5,
			url,
			ON,
		);

		expect(overview).toBe(true);
	});

	it("returns the overview when only question words are asked", () => {
		expect(
			searchDocSections(ALL_PAGES, "how do I use it", 5, url, ON)
				.overview,
		).toBe(true);
	});

	it("leaves out sections that match nothing and honours the limit", () => {
		const { sections } = searchDocSections(
			[REPORTS_PAGE, MEMBERS_PAGE],
			"schedule report members",
			1,
			url,
			ON,
		);

		expect(sections).toHaveLength(1);
		expect(sections[0].url).toContain("#schedule");
	});
});

describe("searchDocSections with Fabric self-knowledge off", () => {
	it("still answers a how-do-I question with the matching section", () => {
		const { sections, overview } = searchDocSections(
			ALL_PAGES,
			"How do I add members?",
			5,
			url,
			OFF,
		);

		expect(overview).toBe(false);
		expect(sections[0].url).toBe(
			"https://docs.example.com/en/docs/features/organizations#invite-members",
		);
	});

	it("matches a term anywhere in a word, so 'one' finds 'components'", () => {
		const { sections, overview } = searchDocSections(
			[COMPONENTS_PAGE],
			"one",
			5,
			url,
			OFF,
		);

		expect(overview).toBe(false);
		expect(sections.map((s) => s.section)).toEqual(["Components"]);
	});

	it.each(["what can Fabric do?", "how do I use it"])(
		"finds nothing for %s instead of the overview pages",
		(query) => {
			expect(searchDocSections(ALL_PAGES, query, 5, url, OFF)).toEqual({
				sections: [],
				overview: false,
			});
		},
	);

	it("returns a weak match rather than the overview pages", () => {
		const { sections, overview } = searchDocSections(
			ALL_PAGES,
			"billing invoices refunds taxes",
			5,
			url,
			OFF,
		);

		expect(overview).toBe(false);
		expect(sections[0].section).toBe("Billing");
	});
});

describe("handleSearchDocs", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		knowledge.flag.mockResolvedValue(true);
		docs.pages = [MEMBERS_PAGE];
	});

	it("cites the public docs URL and returns docs text only", async () => {
		const result = await search("invite members");
		const payload = JSON.parse(result.content[0].text);

		expect(payload.source).toBe("Fabric public product docs");
		expect(payload.results[0].url).toBe(
			"https://docs.example.com/en/docs/features/organizations#invite-members",
		);
		expect(JSON.stringify(payload)).not.toContain("project-1");
		expect(JSON.stringify(payload)).not.toContain("org-1");
	});

	it("reads the docs on every call, so a deployed edit is what it returns", async () => {
		await search("invite members");
		docs.pages = [
			{
				...MEMBERS_PAGE,
				data: {
					...MEMBERS_PAGE.data,
					structuredData: {
						headings: MEMBERS_PAGE.data.structuredData.headings,
						contents: [
							{
								heading: "invite-members",
								content: "Use the new Invite people button.",
							},
						],
					},
				},
			},
		];

		const result = await search("invite members");

		expect(JSON.parse(result.content[0].text).results[0].excerpt).toBe(
			"Use the new Invite people button.",
		);
	});

	it("clamps the limit to 1..10 and reads only the first 200 characters of the query", async () => {
		docs.pages = Array.from({ length: 12 }, (_, i) => ({
			slugs: ["features", `page-${i}`],
			data: {
				title: `Page ${i}`,
				structuredData: {
					headings: [{ id: "members", content: "Members" }],
					contents: [
						{ heading: "members", content: "Invite members." },
					],
				},
			},
		}));
		const count = async (args: Record<string, unknown>) =>
			JSON.parse((await handleSearchDocs(args, session)).content[0].text)
				.results.length;

		expect(await count({ query: "members", limit: 50 })).toBe(10);
		expect(await count({ query: "members", limit: 0 })).toBe(1);
		expect(await count({ query: "members", limit: 2.7 })).toBe(2);
		expect(await count({ query: "members" })).toBe(5);

		expect(await count({ query: `${"x ".repeat(96)}members` })).toBe(5);
		expect(await count({ query: `${"x ".repeat(100)}members` })).toBe(0);
	});

	it("refuses an empty query", async () => {
		const result = await search("  ");

		expect(result.isError).toBe(true);
	});

	it("searches the docs by default and for scope docs, never the source index", async () => {
		const byDefault = JSON.parse(
			(await search("invite members")).content[0].text,
		);
		const docsScope = JSON.parse(
			(
				await handleSearchDocs(
					{ query: "invite members", scope: "docs" },
					session,
				)
			).content[0].text,
		);

		expect(docsScope).toEqual(byDefault);
		expect(byDefault.source).toBe("Fabric public product docs");
		expect(knowledge.release).not.toHaveBeenCalled();
		expect(knowledge.search).not.toHaveBeenCalled();
	});

	it("resolves the flag for the session's organization", async () => {
		await search("invite members");

		expect(knowledge.flag).toHaveBeenCalledWith(
			"FABRIC_SELF_KNOWLEDGE",
			"org-1",
		);
	});

	it("returns the overview pages for a question about Fabric itself", async () => {
		docs.pages = ALL_PAGES;

		const payload = JSON.parse(
			(await search("What can Fabric do?")).content[0].text,
		);

		expect(payload.overview).toBe(true);
		expect(payload.results.map((r: { url: string }) => r.url)).toEqual([
			"https://docs.example.com/en/docs/",
			"https://docs.example.com/en/docs/getting-started/overview",
		]);
	});

	it("searches as before Fabric self-knowledge when the flag is off", async () => {
		knowledge.flag.mockResolvedValue(false);
		docs.pages = ALL_PAGES;

		const overviewQuestion = JSON.parse(
			(await search("What can Fabric do?")).content[0].text,
		);
		const substring = JSON.parse((await search("one")).content[0].text);

		expect(overviewQuestion).toEqual({
			source: "Fabric public product docs",
			results: [],
			note: "No docs section matches. Try other words, or say the docs do not cover this.",
		});
		expect(substring.overview).toBeUndefined();
		expect(
			substring.results.map((r: { section: string | null }) => r.section),
		).toContain("Components");
	});
});

const HIT = {
	path: "apps/web/app/[locale]/docs/page.tsx",
	startLine: 12,
	endLine: 40,
	title: "DocsPage",
	excerpt: "export default function DocsPage() {}",
	releaseTag: "v1.2.3",
	releaseCommit: "commit-a",
};

function searchSource(query: string, limit?: number) {
	return handleSearchDocs({ query, scope: "source", limit }, session).then(
		(result) => JSON.parse(result.content[0].text),
	);
}

describe("handleSearchDocs with scope source", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		knowledge.flag.mockResolvedValue(true);
		knowledge.release.mockResolvedValue({
			releaseTag: "v1.2.3",
			releaseCommit: "commit-a",
		});
		knowledge.search.mockResolvedValue([HIT]);
	});

	it("cites GitHub at the release's tag and lines, and names the release", async () => {
		const payload = await searchSource("docs page", 3);

		expect(knowledge.search).toHaveBeenCalledWith({
			query: "docs page",
			limit: 3,
		});
		expect(payload.source).toBe("Fabric public source code");
		expect(payload.release).toBe("v1.2.3");
		expect(payload.results).toEqual([
			{
				title: "DocsPage",
				path: "apps/web/app/[locale]/docs/page.tsx",
				lines: "12-40",
				url: "https://github.com/Fabric-Pro/fabric-oss/blob/v1.2.3/apps/web/app/%5Blocale%5D/docs/page.tsx#L12-L40",
				excerpt: "export default function DocsPage() {}",
			},
		]);
		expect(payload.note).toContain("release v1.2.3");
		expect(JSON.stringify(payload)).not.toContain("org-1");
		expect(JSON.stringify(payload)).not.toContain("project-1");
	});

	it("resolves the flag for the session's organization", async () => {
		await searchSource("docs page");

		expect(knowledge.flag).toHaveBeenCalledWith(
			"FABRIC_SELF_KNOWLEDGE",
			"org-1",
		);
	});

	it("says the index is not loaded yet, without falling back to the docs", async () => {
		knowledge.release.mockResolvedValue(null);

		const payload = await searchSource("invite members");

		expect(payload.results).toEqual([]);
		expect(payload.note).toContain("source index is not loaded yet");
		expect(knowledge.search).not.toHaveBeenCalled();
	});

	it("says nothing matched when the index has no match", async () => {
		knowledge.search.mockResolvedValue([]);

		const payload = await searchSource("nothing like this");

		expect(payload.results).toEqual([]);
		expect(payload.note).toContain("No source excerpt matches");
	});

	it("answers that the source is unavailable when the flag is off", async () => {
		knowledge.flag.mockResolvedValue(false);

		const payload = await searchSource("docs page");

		expect(payload.results).toEqual([]);
		expect(payload.note).toContain("not available");
		expect(knowledge.release).not.toHaveBeenCalled();
		expect(knowledge.search).not.toHaveBeenCalled();
	});
});
