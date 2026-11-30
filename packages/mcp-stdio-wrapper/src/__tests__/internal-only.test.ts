import assert from "node:assert/strict";
import { afterEach, it, mock } from "node:test";
import { Hono } from "hono";
import { internalOnlyMiddleware } from "../middleware/internal-only";

const originalEnv = process.env;
afterEach(() => {
	process.env = originalEnv;
	mock.restoreAll();
});

function createApp(apiKey?: string) {
	const app = new Hono();
	app.use("*", internalOnlyMiddleware(apiKey));
	app.get("/", (c) => c.text("ok"));
	return app;
}

it("logs and refuses production requests with an empty configured key", async () => {
	process.env = {
		...process.env,
		NODE_ENV: "production",
		ALLOW_EXTERNAL_ACCESS: "true",
	};
	const log = mock.method(console, "warn", () => {});
	const app = createApp("");
	assert.equal(log.mock.callCount(), 0);
	const response = await app.request("/");
	assert.equal(response.status, 503);
	assert.deepEqual(await response.json(), {
		error: "Service unavailable",
		message: "MCP STDIO wrapper is not configured",
	});
	assert.deepEqual(
		log.mock.calls.map((call) => call.arguments),
		[
			[
				'[MCP Key Refusal] {"path":"/","reason":"no_production_key","remoteAddress":null,"clientSuppliedForwardedFor":null}',
			],
		],
	);
});

it("requires an exact, nonempty key in development even when external access is enabled", async () => {
	process.env = {
		...process.env,
		NODE_ENV: "development",
		ALLOW_EXTERNAL_ACCESS: "true",
	};
	const app = createApp("example-key");
	for (const key of [
		undefined,
		"",
		"example-kez",
		"example-key-extra",
		"Example-key",
	]) {
		const headers =
			key === undefined ? undefined : { "x-internal-api-key": key };
		assert.equal(
			(await app.request("/", { headers })).status,
			401,
			key ?? "missing key",
		);
	}
	assert.equal(
		(
			await app.request("/", {
				headers: { "x-internal-api-key": "example-key" },
			})
		).status,
		200,
	);
});

it("logs missing and wrong keys with the socket address and client-supplied forwarding value", async (t) => {
	const warn = t.mock.method(console, "warn", () => {});
	const app = createApp("example-configured-key");
	const env = { incoming: { socket: { remoteAddress: "192.0.2.1" } } };
	for (const [headers, reason] of [
		[{ "x-forwarded-for": "198.51.100.2" }, "missing_key"],
		[
			{
				"x-forwarded-for": "198.51.100.2",
				"x-internal-api-key": "example-wrong-key",
			},
			"wrong_key",
		],
	] as const) {
		assert.equal((await app.request("/", { headers }, env)).status, 401);
		assert.equal(
			warn.mock.calls.at(-1)?.arguments[0],
			`[MCP Key Refusal] {"path":"/","reason":"${reason}","remoteAddress":"192.0.2.1","clientSuppliedForwardedFor":"198.51.100.2"}`,
		);
	}
	assert.equal(warn.mock.callCount(), 2);
});
