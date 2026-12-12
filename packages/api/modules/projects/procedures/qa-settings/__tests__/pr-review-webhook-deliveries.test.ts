/**
 * The delivery-log read. Tenant isolation rests on two things checked here:
 * the procedure demands the project's settings-read permission, and the query
 * it calls is scoped by the project id the permission check authorized —
 * never by anything else in the input.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { handlers, uses, mocks } = vi.hoisted(() => ({
	handlers: [] as Array<
		(args: { input: Record<string, unknown> }) => Promise<unknown>
	>,
	uses: [] as unknown[],
	mocks: { list: vi.fn() },
}));

vi.mock("@repo/database", () => ({
	listPrReviewWebhookDeliveries: (...args: unknown[]) => mocks.list(...args),
}));

vi.mock("../../../../../orpc/procedures", () => {
	const chainable = {
		use: (middleware: unknown) => {
			uses.push(middleware);
			return chainable;
		},
		route: () => chainable,
		input: () => chainable,
		handler: (handler: (typeof handlers)[number]) => {
			handlers.push(handler);
			return { _handler: handler };
		},
	};
	return {
		tenantProtectedProcedure: chainable,
		requireProjectPermission: (permission: string) => ({ permission }),
		Permissions: {
			PROJECT_SETTINGS_READ: "project-settings-read",
		},
	};
});

await import("../pr-review-webhook-deliveries");

const [list] = handlers;

beforeEach(() => {
	mocks.list.mockReset();
	mocks.list.mockResolvedValue({ items: [], nextCursor: null });
});

describe("listPrReviewWebhookDeliveriesProcedure", () => {
	it("requires the project's settings-read permission", () => {
		expect(uses).toContainEqual({ permission: "project-settings-read" });
	});

	it("reads only the authorized project's deliveries, paged", async () => {
		await list({
			input: { projectId: "project-1", limit: 20, cursor: "row-9" },
		});

		expect(mocks.list).toHaveBeenCalledWith({
			projectId: "project-1",
			limit: 20,
			cursor: "row-9",
		});
	});

	it("starts at the newest delivery when no cursor is given", async () => {
		await list({ input: { projectId: "project-1", limit: 20 } });

		expect(mocks.list).toHaveBeenCalledWith(
			expect.objectContaining({ cursor: null }),
		);
	});
});
