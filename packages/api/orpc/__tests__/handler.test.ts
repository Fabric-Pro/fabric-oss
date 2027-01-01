import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	unlazyRouter: vi.fn(),
}));

vi.mock("@orpc/server", async (importOriginal) => ({
	...(await importOriginal<typeof import("@orpc/server")>()),
	unlazyRouter: mocks.unlazyRouter,
}));

vi.mock("../router", async () => {
	const { lazy, ORPCError, os } = await import("@orpc/server");
	return {
		router: {
			ping: os
				.route({ method: "GET", path: "/ping" })
				.handler(async () => "pong"),
			grantShare: os
				.route({ method: "POST", path: "/shares/{token}/grant" })
				.handler(async () => "granted"),
			limitedShare: os
				.use(() => {
					throw new ORPCError("TOO_MANY_REQUESTS");
				})
				.route({ method: "GET", path: "/shares/{token}/limited" })
				.handler(async () => "ok"),
			records: lazy(() =>
				Promise.reject(new Error("module failed to load")),
			),
		},
	};
});

import { logger } from "@repo/logs";
import { openApiHandler, rpcHandler } from "../handler";

async function resolvedRouter() {
	const { records: _unloadable, ...router } = (await import("../router"))
		.router as unknown as Record<string, unknown>;
	return router;
}

const handleRequest = (path: string) =>
	openApiHandler.handle(new Request(`http://localhost/api${path}`), {
		prefix: "/api",
		context: {},
	});

beforeEach(() => {
	mocks.unlazyRouter.mockReset();
});

describe("openApiHandler", () => {
	it("builds from the resolved router and serves a REST route", async () => {
		// Arrange
		mocks.unlazyRouter.mockResolvedValue(await resolvedRouter());

		// Act
		const { matched, response } = await handleRequest("/ping");

		// Assert
		expect(matched).toBe(true);
		expect(response?.status).toBe(200);
		expect(await response?.json()).toBe("pong");
	});

	it("leaves an unmatched path unmatched so the API can answer 404", async () => {
		// Arrange
		mocks.unlazyRouter.mockResolvedValue(await resolvedRouter());

		// Act
		const { matched } = await handleRequest("/does-not-exist");

		// Assert
		expect(matched).toBe(false);
	});
});

describe("rpc.error wiring", () => {
	const malformed = (path: string) =>
		new Request(`http://localhost${path}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{not valid json",
		});

	async function loggedFields(handle: () => Promise<unknown>) {
		const warn = vi.spyOn(logger, "warn").mockImplementation(() => logger);
		try {
			await handle();
			expect(warn).toHaveBeenCalledOnce();
			return warn.mock.calls[0]?.[1];
		} finally {
			warn.mockRestore();
		}
	}

	it("keeps a REST path parameter out of the entry", async () => {
		mocks.unlazyRouter.mockResolvedValue(await resolvedRouter());
		const token = "example-share_token-0123456789-ABCDEF";

		const fields = await loggedFields(() =>
			openApiHandler.handle(malformed(`/api/shares/${token}/grant`), {
				prefix: "/api",
				context: {},
			}),
		);

		expect(fields).toMatchObject({ status: 400, procedure: "unknown" });
		expect(JSON.stringify(fields)).not.toContain(token);
	});

	it("names the route template of a REST request refused by middleware", async () => {
		mocks.unlazyRouter.mockResolvedValue(await resolvedRouter());
		const token = "example-share_token-0123456789-ABCDEF";

		const fields = await loggedFields(() =>
			handleRequest(`/shares/${token}/limited`),
		);

		expect(fields).toMatchObject({
			status: 429,
			procedure: "/shares/{token}/limited",
			path: "/shares/{token}/limited",
		});
		expect(JSON.stringify(fields)).not.toContain(token);
	});

	it("names no procedure for an RPC call whose module fails to load", async () => {
		const error = vi
			.spyOn(logger, "error")
			.mockImplementation(() => logger);
		try {
			await rpcHandler.handle(
				new Request("http://localhost/api/rpc/records/example-value", {
					method: "POST",
				}),
				{ prefix: "/api/rpc", context: { headers: new Headers() } },
			);

			expect(error).toHaveBeenCalledOnce();
			const fields = error.mock.calls[0]?.[1];
			expect(fields).toMatchObject({ status: 500, procedure: "unknown" });
			expect(JSON.stringify(fields)).not.toContain("example-value");
		} finally {
			error.mockRestore();
		}
	});

	it("names the procedure of an RPC call with an undecodable body", async () => {
		const fields = await loggedFields(() =>
			rpcHandler.handle(malformed("/api/rpc/grantShare"), {
				prefix: "/api/rpc",
				context: { headers: new Headers() },
			}),
		);

		expect(fields).toMatchObject({
			status: 400,
			procedure: "grantShare",
			path: "grantShare",
		});
	});
});

describe("openApiHandler after a failed build", () => {
	it("retries the build instead of failing every later request", async () => {
		// Arrange
		vi.resetModules();
		mocks.unlazyRouter
			.mockRejectedValueOnce(new Error("module failed to load"))
			.mockResolvedValue(await resolvedRouter());
		const { openApiHandler: freshHandler } = await import("../handler");
		const request = () =>
			freshHandler.handle(new Request("http://localhost/api/ping"), {
				prefix: "/api",
				context: {},
			});

		// Act
		const first = request();
		await expect(first).rejects.toThrow("module failed to load");
		const second = await request();

		// Assert
		expect(second.matched).toBe(true);
		expect(mocks.unlazyRouter).toHaveBeenCalledTimes(2);
	});
});
