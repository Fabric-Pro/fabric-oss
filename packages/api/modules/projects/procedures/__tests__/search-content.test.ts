import { call } from "@orpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	tenancy: vi.fn(),
	search: vi.fn(),
	permission: vi.fn(),
	tabConfig: vi.fn(),
	tabPrefs: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	db: {
		project: { findUnique: mocks.tabConfig },
		projectUserPreference: { findUnique: mocks.tabPrefs },
	},
	getKnowledgeProjectTenancy: mocks.tenancy,
	searchProjectKnowledge: mocks.search,
}));
vi.mock("@repo/logs", () => ({ logger: { debug: vi.fn() } }));
vi.mock("../../../../orpc/middleware/project-visibility", async () => {
	const { os } = await import("@orpc/server");
	return {
		projectNotFoundUnlessVisible: os.middleware(({ next }) => next()),
	};
});
vi.mock("../../../../orpc/procedures", async () => {
	const { os } = await import("@orpc/server");
	return {
		Permissions: { DOCUMENT_READ: "DOCUMENT_READ" },
		requireProjectPermission: (permission: string) => {
			mocks.permission(permission);
			return os.middleware(({ next }) => next());
		},
		tenantProtectedProcedure: os
			.$context<{ user: { id: string } }>()
			.$meta<{ auditActivity?: "always" | "never" }>({}),
	};
});

import { searchProjectContentProcedure } from "../search-content";

const context = { user: { id: "example-user" } };
const input = {
	projectId: "example-project",
	organizationId: "example-org",
	query: "  retention  ",
};

beforeEach(() => {
	mocks.tenancy.mockReset().mockResolvedValue({
		userId: "example-owner",
		organizationId: "example-org",
	});
	mocks.search.mockReset().mockResolvedValue([]);
	mocks.tabConfig.mockReset().mockResolvedValue({ projectTabConfig: null });
	mocks.tabPrefs.mockReset().mockResolvedValue(null);
});

describe("project content search procedure", () => {
	it("is gated on reading the project's documents", () => {
		expect(mocks.permission).toHaveBeenCalledWith("DOCUMENT_READ");
	});

	it("searches only documents in the project's own organization and returns a plain excerpt", async () => {
		mocks.search.mockResolvedValueOnce([
			{
				sourceKind: "document",
				sourceId: "example-doc",
				title: "Product requirements",
				sourceType: "PRD",
				excerpt: "Keep retention rules",
				excerptField: "body",
			},
		]);
		await expect(
			call(searchProjectContentProcedure, input, { context }),
		).resolves.toEqual({
			results: [
				{
					id: "example-doc",
					title: "Product requirements",
					sourceType: "PRD",
					snippet: "Keep retention rules",
				},
			],
		});
		expect(mocks.search).toHaveBeenCalledWith({
			projectId: "example-project",
			organizationId: "example-org",
			query: "retention",
			limit: 8,
			sourceKinds: ["document"],
		});
	});

	it("returns an HTML excerpt as plain text, keeping a mention's visible name", async () => {
		mocks.search.mockResolvedValueOnce([
			{
				sourceKind: "document",
				sourceId: "example-doc",
				title: "Product requirements",
				sourceType: "PRD",
				excerpt:
					'<p>Ask <span class="mention" data-id="example-user" data-label="Example User">@Example User</span> about retention &amp; backups</p>',
				excerptField: "body",
			},
		]);
		const { results } = await call(searchProjectContentProcedure, input, {
			context,
		});
		expect(results[0]?.snippet).toBe(
			"\nAsk @Example User about retention & backups\n",
		);
	});

	it("leaves out a document whose only match is inside its markup", async () => {
		mocks.search.mockResolvedValueOnce([
			{
				sourceKind: "document",
				sourceId: "example-doc",
				title: "Release plan",
				sourceType: "PRD",
				excerpt:
					'<span data-retention="1">@Example User</span> owns it',
				excerptField: "body",
			},
		]);
		await expect(
			call(searchProjectContentProcedure, input, { context }),
		).resolves.toEqual({ results: [] });
	});

	it.each([
		[
			"the project hides the Documents tab",
			{ projectTabConfig: { overrides: { documents: false } } },
			null,
		],
		[
			"the caller hides the Documents tab",
			{ projectTabConfig: null },
			{ projectTabPrefs: { hidden: ["documents"] } },
		],
	])("returns no content when %s", async (_, config, prefs) => {
		mocks.tabConfig.mockResolvedValueOnce(config);
		mocks.tabPrefs.mockResolvedValueOnce(prefs);
		await expect(
			call(searchProjectContentProcedure, input, { context }),
		).resolves.toEqual({ results: [] });
		expect(mocks.search).not.toHaveBeenCalled();
		expect(mocks.tabPrefs).toHaveBeenCalledWith({
			where: {
				projectId_userId: {
					projectId: "example-project",
					userId: "example-user",
				},
			},
			select: { projectTabPrefs: true },
		});
	});

	it("shows one page even when the query reports a next one", async () => {
		mocks.search.mockResolvedValueOnce(
			Array.from({ length: 9 }, (_, index) => ({
				sourceId: `doc-${index}`,
				title: "Doc",
				sourceType: "PRD",
				excerpt: "retention",
			})),
		);
		const { results } = await call(searchProjectContentProcedure, input, {
			context,
		});
		expect(results).toHaveLength(8);
	});

	it.each([
		["a personal-workspace search", null, "example-org"],
		["another organization's search", "other-org", "example-org"],
		["a personal project", "example-org", null],
	])(
		"returns nothing for %s",
		async (_, organizationId, projectOrganizationId) => {
			mocks.tenancy.mockResolvedValueOnce({
				userId: "example-owner",
				organizationId: projectOrganizationId,
			});
			await expect(
				call(
					searchProjectContentProcedure,
					{ ...input, organizationId },
					{ context },
				),
			).resolves.toEqual({ results: [] });
			expect(mocks.search).not.toHaveBeenCalled();
		},
	);

	it("replaces a database error that contains search text", async () => {
		const error = new Error("Failed search for retention");
		mocks.search.mockRejectedValueOnce(error);
		const request = call(searchProjectContentProcedure, input, { context });
		await expect(request).rejects.toMatchObject({
			code: "INTERNAL_SERVER_ERROR",
			message: "Search is temporarily unavailable.",
		});
		await expect(request).rejects.not.toHaveProperty("cause", error);
	});
});
