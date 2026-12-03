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

vi.mock("@repo/utils", () => ({
	getBaseUrl: () => "https://docs.example.com",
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

describe("searchDocSections", () => {
	it("answers a how-do-I question with the matching section and its docs anchor", () => {
		const [first] = searchDocSections(
			[REPORTS_PAGE, MEMBERS_PAGE],
			"How do I add members?",
			5,
			url,
		);

		expect(first).toEqual({
			title: "Organizations",
			section: "Invite members",
			url: "https://docs.example.com/en/docs/features/organizations#invite-members",
			excerpt: "Open Settings, then Members, and choose Invite.",
		});
	});

	it("returns nothing when only question words are asked", () => {
		expect(
			searchDocSections([MEMBERS_PAGE], "how do I use it", 5, url),
		).toEqual([]);
	});

	it("leaves out sections that match nothing and honours the limit", () => {
		const results = searchDocSections(
			[REPORTS_PAGE, MEMBERS_PAGE],
			"schedule report members",
			1,
			url,
		);

		expect(results).toHaveLength(1);
		expect(results[0].url).toContain("#schedule");
	});
});

describe("handleSearchDocs", () => {
	beforeEach(() => {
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

	it("refuses an empty query", async () => {
		const result = await search("  ");

		expect(result.isError).toBe(true);
	});
});
