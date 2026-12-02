import { call, ORPCError } from "@orpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	resolveOrganization: vi.fn(),
	debug: vi.fn(),
	search: vi.fn(),
}));

vi.mock("@repo/database/prisma/queries/projects/global-search", () => ({
	searchRoadmapItems: mocks.search,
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

import { globalSearchProcedure } from "../global-search";

const context = {
	user: { id: "example-user" },
	session: { activeOrganizationId: "example-session-org" },
};

beforeEach(() => {
	mocks.search.mockReset().mockResolvedValue([]);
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
		).resolves.toEqual({ results: [] });
		expect(mocks.resolveOrganization).toHaveBeenCalledWith(
			"example-page-org",
			context.session,
			context.user.id,
		);
		expect(mocks.search).toHaveBeenCalledWith({
			organizationId: "example-page-org",
			currentProjectId: undefined,
			userId: "example-user",
			query: "#42",
		});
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
		).resolves.toEqual({ results });
		expect(mocks.resolveOrganization).toHaveBeenCalledWith(
			"example-host-org",
			guest.session,
			guest.user.id,
		);
		expect(mocks.search).toHaveBeenCalledWith({
			organizationId: "example-host-org",
			currentProjectId: undefined,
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
			).resolves.toEqual({ results: [] });
			expect(mocks.resolveOrganization).toHaveBeenCalledWith(
				undefined,
				context.session,
				context.user.id,
			);
			expect(mocks.search).toHaveBeenCalledWith({
				organizationId: "example-session-org",
				currentProjectId,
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
		).resolves.toEqual({ results: [] });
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

	it("logs only query length and result count for a successful search", async () => {
		const query = "private project search";
		await call(globalSearchProcedure, { query }, { context });
		expect(mocks.debug).toHaveBeenCalledExactlyOnceWith(
			"Roadmap search completed",
			{ queryLength: query.length, resultCount: 0 },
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
