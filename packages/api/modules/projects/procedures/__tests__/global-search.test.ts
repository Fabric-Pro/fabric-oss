import { call, ORPCError } from "@orpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	resolveOrganization: vi.fn(),
	debug: vi.fn(),
	search: vi.fn(),
	recent: vi.fn(),
	countHidden: vi.fn(),
	searchProjects: vi.fn(),
}));

vi.mock("@repo/database/prisma/queries/projects/global-search", () => ({
	searchRoadmapItems: mocks.search,
	findAccessibleRecent: mocks.recent,
	countHiddenRoadmapItems: mocks.countHidden,
	searchProjects: mocks.searchProjects,
}));
vi.mock("@repo/logs", () => ({ logger: { debug: mocks.debug } }));
vi.mock("../../../../orpc/procedures", async () => {
	const { os } = await import("@orpc/server");
	return {
		tenantProtectedProcedure: os
			.$context<{
				user: { id: string };
				session: { activeOrganizationId: string };
			}>()
			.$meta<{ auditActivity?: "always" | "never" }>({}),
		resolveOrganizationIdForCaller: mocks.resolveOrganization,
	};
});

import {
	globalSearchProcedure,
	resolveRecentSearchLocationsProcedure,
} from "../global-search";

const context = {
	user: { id: "example-user" },
	session: { activeOrganizationId: "example-session-org" },
};

const empty = {
	results: [],
	hiddenCount: 0,
	projects: [],
	recentProjects: [],
};

function projectRow(id: string, overrides: Record<string, unknown> = {}) {
	return {
		id,
		name: `Project ${id}`,
		canReadRoadmap: true,
		projectTabConfig: null,
		projectTabPrefs: null,
		...overrides,
	};
}

beforeEach(() => {
	mocks.search.mockReset().mockResolvedValue([]);
	mocks.countHidden.mockReset().mockResolvedValue(0);
	mocks.searchProjects.mockReset().mockResolvedValue([]);
	mocks.recent.mockReset();
	mocks.debug.mockReset();
	mocks.resolveOrganization
		.mockReset()
		.mockResolvedValue("example-session-org");
});

describe("global project search procedure", () => {
	it("searches the verified selected organization instead of the session organization", async () => {
		mocks.resolveOrganization.mockResolvedValueOnce("example-page-org");
		await expect(
			call(
				globalSearchProcedure,
				{
					organizationId: "example-page-org",
					query: "  #42  ",
				},
				{ context },
			),
		).resolves.toEqual(empty);
		expect(mocks.resolveOrganization).toHaveBeenCalledWith(
			"example-page-org",
			context.session,
			context.user.id,
		);
		expect(mocks.search).toHaveBeenCalledWith({
			organizationId: "example-page-org",
			currentProjectId: undefined,
			scopeProjectId: undefined,
			includeHidden: undefined,
			userId: "example-user",
			query: "#42",
		});
		expect(mocks.searchProjects).toHaveBeenCalledWith({
			organizationId: "example-page-org",
			userId: "example-user",
			query: "#42",
			limit: 5,
		});
	});

	it("returns matching and recent projects with Roadmap visibility", async () => {
		mocks.searchProjects
			.mockResolvedValueOnce([projectRow("a")])
			.mockResolvedValueOnce([
				projectRow("b"),
				projectRow("c", { canReadRoadmap: false }),
				projectRow("d", {
					projectTabConfig: { overrides: { stories: false } },
				}),
			]);
		const result = await call(
			globalSearchProcedure,
			{ query: "fabri" },
			{ context },
		);
		expect(result.projects).toEqual([
			{ id: "a", name: "Project a", roadmapVisible: true },
		]);
		expect(result.recentProjects.map((p) => p.roadmapVisible)).toEqual([
			true,
			false,
			false,
		]);
		expect(mocks.searchProjects).toHaveBeenLastCalledWith({
			organizationId: "example-session-org",
			userId: "example-user",
			limit: 20,
		});
	});

	it("limits a scoped search to its project and reports hidden matches", async () => {
		mocks.countHidden.mockResolvedValueOnce(3);
		await expect(
			call(
				globalSearchProcedure,
				{ scopeProjectId: "example-project", query: "roadmap" },
				{ context },
			),
		).resolves.toEqual({ ...empty, hiddenCount: 3 });
		expect(mocks.search).toHaveBeenCalledWith(
			expect.objectContaining({ scopeProjectId: "example-project" }),
		);
		expect(mocks.countHidden).toHaveBeenCalledWith(
			expect.objectContaining({ scopeProjectId: "example-project" }),
		);
		expect(mocks.searchProjects).not.toHaveBeenCalled();
	});

	it("skips the hidden count once hidden matches are included", async () => {
		await call(
			globalSearchProcedure,
			{ includeHidden: true, query: "closed" },
			{ context },
		);
		expect(mocks.search).toHaveBeenCalledWith(
			expect.objectContaining({ includeHidden: true }),
		);
		expect(mocks.countHidden).not.toHaveBeenCalled();
	});

	it("allows a project guest with a verified host tie to search without a current project", async () => {
		const guest = { ...context, user: { id: "example-guest" } };
		const results = [
			{
				id: "example-item",
				projectId: "example-project",
				projectName: "Example project",
				title: "Design review",
				identifier: "42",
			},
		];
		mocks.resolveOrganization.mockResolvedValueOnce("example-host-org");
		mocks.search.mockResolvedValueOnce(results);
		await expect(
			call(
				globalSearchProcedure,
				{ organizationId: "example-host-org", query: "design" },
				{ context: guest },
			),
		).resolves.toEqual({ ...empty, results });
		expect(mocks.resolveOrganization).toHaveBeenCalledWith(
			"example-host-org",
			guest.session,
			guest.user.id,
		);
		expect(mocks.search).toHaveBeenCalledWith({
			organizationId: "example-host-org",
			currentProjectId: undefined,
			scopeProjectId: undefined,
			includeHidden: undefined,
			userId: guest.user.id,
			query: "design",
		});
	});

	it.each(["stale-project", "foreign-project"])(
		"sends %s only as a ranking hint for the verified organization",
		async (currentProjectId) => {
			await expect(
				call(
					globalSearchProcedure,
					{ currentProjectId, query: "#42" },
					{ context },
				),
			).resolves.toEqual(empty);
			expect(mocks.resolveOrganization).toHaveBeenCalledWith(
				undefined,
				context.session,
				context.user.id,
			);
			expect(mocks.search).toHaveBeenCalledWith({
				organizationId: "example-session-org",
				currentProjectId,
				scopeProjectId: undefined,
				includeHidden: undefined,
				userId: "example-user",
				query: "#42",
			});
		},
	);

	it.each([undefined, "example-current-project"])(
		"refuses a foreign organization before searching with ranking hint %s",
		async (currentProjectId) => {
			const refusal = new ORPCError("FORBIDDEN");
			mocks.resolveOrganization.mockRejectedValueOnce(refusal);
			await expect(
				call(
					globalSearchProcedure,
					{
						organizationId: "foreign-org",
						currentProjectId,
						query: "design",
					},
					{ context },
				),
			).rejects.toBe(refusal);
			expect(mocks.resolveOrganization).toHaveBeenCalledWith(
				"foreign-org",
				context.session,
				context.user.id,
			);
			expect(mocks.search).not.toHaveBeenCalled();
		},
	);

	it("keeps explicit account context from falling back to session organization content", async () => {
		await expect(
			call(
				globalSearchProcedure,
				{
					organizationId: null,
					currentProjectId: "example-project",
					query: "design",
				},
				{ context },
			),
		).resolves.toEqual(empty);
		expect(mocks.resolveOrganization).not.toHaveBeenCalled();
		expect(mocks.search).not.toHaveBeenCalled();
	});

	it.each(["  ", "a".repeat(501), "draft\u0000"])(
		"rejects an invalid query before SQL",
		async (query) => {
			await expect(
				call(globalSearchProcedure, { query }, { context }),
			).rejects.toMatchObject({ code: "BAD_REQUEST" });
			expect(mocks.resolveOrganization).not.toHaveBeenCalled();
			expect(mocks.search).not.toHaveBeenCalled();
		},
	);

	it("logs only query length and counts for a successful search", async () => {
		const query = "private project search";
		await call(globalSearchProcedure, { query }, { context });
		expect(mocks.debug).toHaveBeenCalledExactlyOnceWith(
			"Global search completed",
			{ queryLength: query.length, resultCount: 0, projectCount: 0 },
		);
	});

	it("replaces a database error that contains search text", async () => {
		const query = "private project search";
		const error = new Error(`Failed search for ${query}`);
		mocks.search.mockRejectedValueOnce(error);

		const request = call(globalSearchProcedure, { query }, { context });
		await expect(request).rejects.toMatchObject({
			code: "INTERNAL_SERVER_ERROR",
			message: "Search is temporarily unavailable.",
		});
		await expect(request).rejects.not.toHaveProperty("cause", error);
	});
});

describe("recent search locations procedure", () => {
	it("resolves ids in the verified organization for the caller", async () => {
		mocks.recent.mockResolvedValueOnce({ projects: [], stories: [] });
		await expect(
			call(
				resolveRecentSearchLocationsProcedure,
				{ organizationId: "example-page-org", projectIds: ["p1"] },
				{ context },
			),
		).resolves.toEqual({ projects: [], stories: [] });
		expect(mocks.recent).toHaveBeenCalledWith({
			organizationId: "example-session-org",
			userId: "example-user",
			projectIds: ["p1"],
			storyIds: [],
		});
	});

	it("returns nothing when the caller has no tie to the organization", async () => {
		mocks.resolveOrganization.mockResolvedValueOnce(null);
		await expect(
			call(
				resolveRecentSearchLocationsProcedure,
				{ organizationId: "example-other-org", storyIds: ["s1"] },
				{ context },
			),
		).resolves.toEqual({ projects: [], stories: [] });
		expect(mocks.recent).not.toHaveBeenCalled();
	});

	it("rejects more ids than a recent list can hold", async () => {
		await expect(
			call(
				resolveRecentSearchLocationsProcedure,
				{
					organizationId: "example-page-org",
					projectIds: Array.from({ length: 21 }, (_, i) => `p${i}`),
				},
				{ context },
			),
		).rejects.toThrow();
	});
});
