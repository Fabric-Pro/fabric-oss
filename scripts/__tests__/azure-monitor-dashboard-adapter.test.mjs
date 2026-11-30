import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { readDashboardMetrics } from "../../packages/api/modules/projects/lib/dashboard-metrics-contract.ts";
import {
	createDashboardAdapterHandler,
	readDashboardAdapterConfig,
} from "../azure-monitor-dashboard-adapter.mjs";

const now = Date.parse("2026-01-02T12:00:30.000Z");
const token = "a".repeat(64);
const resourceId =
	"/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/example-group/providers/Microsoft.App/containerApps/example-app";
const env = {
	IDENTITY_ENDPOINT: "http://127.0.0.1:1234/msi/token",
	IDENTITY_HEADER: "example-identity-header",
	AZURE_MONITOR_RESOURCE_ID: resourceId,
	DASHBOARD_DATASET_ID: "example-dataset",
	DASHBOARD_GRANT_SHA256: createHash("sha256").update(token).digest("hex"),
	DASHBOARD_GRANT_EXPIRES_AT: "2026-01-03T00:00:00.000Z",
	DASHBOARD_REVISION: "example-revision",
};

function azurePayload(
	data = [
		{ timeStamp: "2026-01-02T11:58:00Z", total: 8 },
		{ timeStamp: "2026-01-02T11:59:00Z", total: 4 },
	],
) {
	return {
		interval: "PT1M",
		timespan: "2026-01-01T12:01:00Z/2026-01-02T12:00:00Z",
		namespace: "microsoft.app/containerapps",
		value: [
			{
				id: `${resourceId}/providers/Microsoft.Insights/metrics/Requests`,
				type: "Microsoft.Insights/metrics",
				name: { value: "Requests" },
				unit: "Count",
				errorCode: "Success",
				timeseries: [{ metadatavalues: [], data }],
			},
		],
	};
}

function fixture({
	payload = azurePayload(),
	status = 200,
	patch = {},
	clock = () => now,
	identity,
	provider,
} = {}) {
	const calls = [];
	const handler = createDashboardAdapterHandler(
		readDashboardAdapterConfig({ ...env, ...patch }),
		{
			now: clock,
			fetch: async (url, options) => {
				calls.push({ url: new URL(url), options });
				if (url.hostname === "127.0.0.1") {
					return identity
						? identity()
						: Response.json({
								access_token: "example-managed-token",
								token_type: "Bearer",
								resource: "https://management.azure.com",
								expires_on: String(
									Math.floor(now / 1000) + 3600,
								),
							});
				}
				return provider
					? provider()
					: Response.json(payload, { status });
			},
		},
	);
	return { handler, calls };
}

function incoming({
	query = {},
	authorization = `Bearer ${token}`,
	path = "/metrics",
} = {}) {
	const url = new URL(path, "https://adapter.example.com");
	url.search = new URLSearchParams({
		datasetId: env.DASHBOARD_DATASET_ID,
		windowStart: "2026-01-01T12:00:30.000Z",
		windowEnd: "2026-01-02T12:00:30.000Z",
		...query,
	}).toString();
	return new Request(url, { headers: { authorization } });
}

test("reads the fixed Azure source through system identity and reports measured request count and freshness", async () => {
	const { handler, calls } = fixture();
	const response = await handler(incoming());
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("cache-control"), "no-store");
	assert.deepEqual(await response.json(), {
		datasetId: env.DASHBOARD_DATASET_ID,
		windowStart: "2026-01-01T12:00:30.000Z",
		windowEnd: "2026-01-02T12:00:30.000Z",
		asOf: "2026-01-02T12:00:00.000Z",
		metrics: [
			{
				datasetId: env.DASHBOARD_DATASET_ID,
				metric: "requestCount",
				value: 12,
			},
		],
	});
	assert.equal(calls.length, 2);
	assert.deepEqual(Object.fromEntries(calls[0].url.searchParams), {
		resource: "https://management.azure.com",
		"api-version": "2019-08-01",
	});
	assert.deepEqual(calls[0].options.headers, {
		"X-IDENTITY-HEADER": env.IDENTITY_HEADER,
		Accept: "application/json",
	});
	assert.equal(calls[1].url.origin, "https://management.azure.com");
	assert.equal(
		calls[1].url.pathname,
		`${resourceId}/providers/Microsoft.Insights/metrics`,
	);
	assert.deepEqual(Object.fromEntries(calls[1].url.searchParams), {
		"api-version": "2023-10-01",
		metricnamespace: "Microsoft.App/containerapps",
		metricnames: "Requests",
		aggregation: "Total",
		interval: "PT1M",
		timespan: "2026-01-01T12:01:00.000Z/2026-01-02T12:00:00.000Z",
	});
	assert.equal(
		calls[1].options.headers.Authorization,
		"Bearer example-managed-token",
	);
	assert.equal(calls[0].options.signal, calls[1].options.signal);
	for (const { options } of calls) {
		assert.equal(options.redirect, "error");
		assert.equal(options.cache, "no-store");
	}
});

test("authenticates and scopes every read before any upstream call", async () => {
	for (const [options, patch, expected] of [
		[{ authorization: "" }, {}, 401],
		[{ authorization: token }, {}, 401],
		[{ authorization: `Bearer ${"b".repeat(64)}` }, {}, 401],
		[{}, { DASHBOARD_GRANT_EXPIRES_AT: new Date(now).toISOString() }, 401],
		[{ query: { datasetId: "another-dataset" } }, {}, 403],
	]) {
		const { handler, calls } = fixture({ patch });
		assert.equal((await handler(incoming(options))).status, expected);
		assert.equal(calls.length, 0);
	}
});

test("grant replacement rejects the old grant and freshly reads for the replacement", async () => {
	const replacement = "c".repeat(64);
	const { handler, calls } = fixture({
		patch: {
			DASHBOARD_GRANT_SHA256: createHash("sha256")
				.update(replacement)
				.digest("hex"),
		},
	});
	assert.equal((await handler(incoming())).status, 401);
	assert.equal(calls.length, 0);
	assert.equal(
		(await handler(incoming({ authorization: `Bearer ${replacement}` })))
			.status,
		200,
	);
	assert.equal(calls.length, 2);
});

test("a later read uses later observed buckets rather than a previous result or request time", async () => {
	let later = false;
	const { handler } = fixture({
		provider: () =>
			Response.json(
				azurePayload(
					later
						? [{ timeStamp: "2026-01-02T11:59:00Z", total: 9 }]
						: [{ timeStamp: "2026-01-02T11:58:00Z", total: 4 }],
				),
			),
	});
	const first = await (await handler(incoming())).json();
	later = true;
	const second = await (await handler(incoming())).json();
	assert.equal(first.asOf, "2026-01-02T11:59:00.000Z");
	assert.equal(first.metrics[0].value, 4);
	assert.equal(second.asOf, "2026-01-02T12:00:00.000Z");
	assert.equal(second.metrics[0].value, 9);
});

test("rejects query overrides, duplicate fields and windows outside the current exact 24 hours", async () => {
	const invalid = [
		incoming({ query: { endpoint: "https://another.example.com" } }),
		incoming({ query: { resourceId: "/another/resource" } }),
		incoming({ query: { metricnames: "OtherMetric" } }),
		incoming({ query: { windowStart: "2026-01-01T12:00:00.000Z" } }),
		incoming({
			query: {
				windowStart: "2026-01-01T11:59:00.000Z",
				windowEnd: "2026-01-02T11:59:00.000Z",
			},
		}),
		incoming({
			query: {
				windowStart: "2026-01-01T12:01:00.000Z",
				windowEnd: "2026-01-02T12:01:00.000Z",
			},
		}),
		incoming({ query: { windowStart: "2026-01-01T12:00:30Z" } }),
	];
	const duplicate = new URL(incoming().url);
	duplicate.searchParams.append("datasetId", env.DASHBOARD_DATASET_ID);
	invalid.push(
		new Request(duplicate, {
			headers: { authorization: `Bearer ${token}` },
		}),
	);
	for (const request of invalid) {
		const { handler, calls } = fixture();
		assert.equal((await handler(request)).status, 400);
		assert.equal(calls.length, 0);
	}
});

test("keeps measured zero separate from no observations and missing minute totals", async () => {
	for (const data of [
		[],
		[{ timeStamp: "2026-01-02T11:59:00Z" }],
		[{ timeStamp: "2026-01-02T11:59:00Z", total: null }],
	]) {
		const { handler } = fixture({ payload: azurePayload(data) });
		assert.deepEqual(
			(await (await handler(incoming())).json()).metrics,
			[],
		);
	}
	const { handler } = fixture({
		payload: azurePayload([
			{ timeStamp: "2026-01-02T11:59:00.000Z", total: 0 },
		]),
	});
	assert.equal(
		(await (await handler(incoming())).json()).metrics[0].value,
		0,
	);
});

test("accepts unfiltered Azure results without dimension metadata", async () => {
	const payload = azurePayload();
	delete payload.value[0].timeseries[0].metadatavalues;
	const { handler } = fixture({ payload });
	const response = await handler(incoming());
	assert.equal(response.status, 200);
	assert.equal((await response.json()).metrics[0].value, 12);
});

test("allows a small clock difference without querying the provider's future minute", async () => {
	const { handler, calls } = fixture({
		clock: () => Date.parse("2026-01-02T11:59:58.000Z"),
		status: 403,
	});
	const response = await handler(
		incoming({
			query: {
				windowStart: "2026-01-01T12:00:01.000Z",
				windowEnd: "2026-01-02T12:00:01.000Z",
			},
		}),
	);
	assert.equal(response.status, 403);
	assert.equal(
		calls[1].url.searchParams.get("timespan"),
		"2026-01-01T12:01:00.000Z/2026-01-02T11:59:00.000Z",
	);
});

test("rejects malformed, foreign, dimensional, duplicate and out-of-window Azure results", async () => {
	const invalid = [];
	for (const patch of [
		{ name: { value: "OtherMetric" } },
		{ unit: "Bytes" },
		{ id: "/another/resource" },
		{ errorCode: "Forbidden" },
		{
			timeseries: [
				{ metadatavalues: [{ value: "a-revision" }], data: [] },
			],
		},
		{
			timeseries: [
				{ metadatavalues: [], data: [] },
				{ metadatavalues: [], data: [] },
			],
		},
	]) {
		const payload = azurePayload();
		Object.assign(payload.value[0], patch);
		invalid.push(payload);
	}
	invalid.push(
		{ ...azurePayload(), interval: "PT5M" },
		{ ...azurePayload(), timespan: "wrong" },
	);
	const extraMetric = azurePayload();
	extraMetric.value.push(extraMetric.value[0]);
	invalid.push(extraMetric);
	for (const data of [
		[{ timeStamp: "2026-01-02T12:00:00Z", total: 1 }],
		[{ timeStamp: "2026-01-01T12:00:00Z", total: 1 }],
		[{ timeStamp: "2026-01-02T11:59:01Z", total: 1 }],
		[{ timeStamp: "2026-01-02T11:59:00Z", total: "4" }],
		[{ timeStamp: "2026-01-02T11:59:00Z", total: -1 }],
		[{ timeStamp: "2026-01-02T11:59:00Z", total: 0.5 }],
		[{ timeStamp: "2026-01-02T11:59:00Z", total: 1, average: 1 }],
		[
			{ timeStamp: "2026-01-02T11:59:00Z", total: 1 },
			{ timeStamp: "2026-01-02T11:59:00Z", total: 1 },
		],
	]) {
		invalid.push(azurePayload(data));
	}
	for (const payload of invalid) {
		const { handler } = fixture({ payload });
		const response = await handler(incoming());
		assert.equal(response.status, 503);
		assert.deepEqual(await response.json(), {
			error: "source_unavailable",
		});
	}
});

test("never reuses a successful result after source permission removal or provider failure", async () => {
	let removed = false;
	const { handler, calls } = fixture({
		provider: () =>
			removed
				? Response.json(
						{ error: "example-sensitive-provider-detail" },
						{ status: 403 },
					)
				: Response.json(azurePayload()),
	});
	const read = () =>
		readDashboardMetrics({
			datasetId: env.DASHBOARD_DATASET_ID,
			now: new Date(now),
			request: async (query) => handler(incoming({ query })),
		});
	assert.equal((await read()).status, "ready");
	removed = true;
	assert.deepEqual(await read(), { status: "access_removed" });
	assert.equal(calls.length, 4);
	for (const status of [401, 429, 500, 302]) {
		const failed = fixture({ status });
		const response = await failed.handler(incoming());
		assert.equal(response.status, 503);
		assert.deepEqual(await response.json(), {
			error: "source_unavailable",
		});
	}
});

test("rejects malformed or oversized JSON and failed identity without disclosing upstream details", async () => {
	for (const provider of [
		() =>
			new Response("{broken", {
				headers: { "content-type": "application/json" },
			}),
		() => Response.json({ padding: "a".repeat(512 * 1024) }),
		() => new Response("example-private-detail"),
		() => {
			throw new Error("example-private-detail");
		},
	]) {
		const { handler } = fixture({ provider });
		const response = await handler(incoming());
		assert.equal(response.status, 503);
		assert.deepEqual(await response.json(), {
			error: "source_unavailable",
		});
	}
	const { handler, calls } = fixture({
		identity: () =>
			Response.json({ error: "example-private-detail" }, { status: 403 }),
	});
	assert.equal((await handler(incoming())).status, 503);
	assert.equal(calls.length, 1);
});

test("checks grant expiry again after the upstream request and exposes only revision on health", async () => {
	let time = now;
	const { handler } = fixture({
		clock: () => time,
		provider: () => {
			time = Date.parse(env.DASHBOARD_GRANT_EXPIRES_AT);
			return Response.json(azurePayload());
		},
	});
	assert.equal((await handler(incoming())).status, 401);
	const health = await handler(
		new Request("https://adapter.example.com/health"),
	);
	assert.deepEqual(await health.json(), { revision: env.DASHBOARD_REVISION });
});

test("rejects unsafe deployment resource, grant and identity configuration", () => {
	for (const patch of [
		{ AZURE_MONITOR_RESOURCE_ID: `${resourceId}/other` },
		{ AZURE_MONITOR_RESOURCE_ID: `${resourceId}?override=value` },
		{
			AZURE_MONITOR_RESOURCE_ID: resourceId.replace(
				"example-group",
				"..",
			),
		},
		{ DASHBOARD_GRANT_SHA256: "A".repeat(64) },
		{ DASHBOARD_GRANT_EXPIRES_AT: "2026-01-03T00:00:00Z" },
		{ IDENTITY_ENDPOINT: "https://another.example.com/token" },
		{
			IDENTITY_ENDPOINT:
				"http://127.0.0.1/token?client_id=example-client",
		},
	]) {
		assert.throws(() => readDashboardAdapterConfig({ ...env, ...patch }));
	}
});
