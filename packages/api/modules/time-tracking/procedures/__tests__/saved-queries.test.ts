import { call } from "@orpc/server";
import { describe, expect, it, vi } from "vitest";

const { list } = vi.hoisted(() => ({ list: vi.fn().mockResolvedValue([]) }));
vi.mock("@repo/database", async (original) => ({
	...(await original<typeof import("@repo/database")>()),
	listSavedTimeQueries: list,
}));
vi.mock("../../../../orpc/procedures", async () => {
	const { os } = await import("@orpc/server");
	const { Permissions } = await import("@repo/permissions");
	return {
		Permissions,
		tenantProtectedProcedure: os.$context<{
			user: { id: string };
			session: { activeOrganizationId: string | null };
			resHeaders: Headers;
		}>(),
		requireInputOrgPermission: () => os.middleware(({ next }) => next()),
		resolveOrganizationId: (
			input: string,
			session: { activeOrganizationId: string | null },
		) => input ?? session.activeOrganizationId,
	};
});

import { savedTimeQueriesRouter } from "../saved-queries";

function context(activeOrganizationId: string | null) {
	return {
		user: { id: "reader" },
		session: { activeOrganizationId },
		resHeaders: new Headers(),
	};
}

describe("listing saved time queries", () => {
	it("keeps personal definitions and favorites out of HTTP caches", async () => {
		const request = context("one");
		await call(
			savedTimeQueriesRouter.list,
			{ organizationId: "one" },
			{
				context: request,
			},
		);
		expect(request.resHeaders.get("Cache-Control")).toBe(
			"private, no-store",
		);
		expect(list).toHaveBeenCalledWith(
			{ organizationId: "one", userId: "reader" },
			undefined,
			undefined,
		);
	});

	it.each([null, "two"])(
		"requires the requested organization to be active (%s)",
		async (active) => {
			list.mockClear();
			await expect(
				call(
					savedTimeQueriesRouter.list,
					{ organizationId: "one" },
					{
						context: context(active),
					},
				),
			).rejects.toMatchObject({ code: "FORBIDDEN" });
			expect(list).not.toHaveBeenCalled();
		},
	);
});
