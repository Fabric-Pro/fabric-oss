import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { readDashboardMetrics } from "../packages/api/modules/projects/lib/dashboard-metrics-contract.ts";

const now = new Date("2026-11-29T12:00:00.000Z");
const datasetId = "synthetic-a";
const otherDatasetId = "synthetic-b";
const asOf = "2026-11-29T11:40:00.000Z";
const rows = [
	{ datasetId, metric: "views", value: 152 },
	{ datasetId, metric: "uniqueVisitors", value: 95 },
	{ datasetId, metric: "engagementRate", value: 0.42 },
];

// The fixture enforces the grant itself. The reader has no access to this state.
const grants = new Map<string, { datasetId: string; expiresAt: number }>();
function issueGrant(
	allowedDataset = datasetId,
	expiresAt = now.getTime() + 60_000,
) {
	const token = randomUUID();
	grants.set(token, { datasetId: allowedDataset, expiresAt });
	return token;
}

const provider = createServer((request, response) => {
	const url = new URL(request.url ?? "/", "http://fixture.invalid");
	if (request.method !== "GET" || url.pathname !== "/metrics") {
		response.writeHead(404).end();
		return;
	}
	const token = /^Bearer ([^\s]+)$/i.exec(
		request.headers.authorization ?? "",
	)?.[1];
	const grant = token ? grants.get(token) : undefined;
	if (!grant || grant.expiresAt <= now.getTime()) {
		response
			.writeHead(401, {
				"www-authenticate": 'Bearer error="invalid_token"',
			})
			.end();
		return;
	}
	const requestedDataset = url.searchParams.get("datasetId");
	if (requestedDataset !== grant.datasetId) {
		response
			.writeHead(403, {
				"www-authenticate": 'Bearer error="insufficient_scope"',
			})
			.end();
		return;
	}
	response.writeHead(200, { "content-type": "application/json" }).end(
		JSON.stringify({
			datasetId: requestedDataset,
			asOf,
			windowStart: url.searchParams.get("windowStart"),
			windowEnd: url.searchParams.get("windowEnd"),
			metrics: rows.filter((row) => row.datasetId === requestedDataset),
		}),
	);
});

let providerOrigin: string;
before(async () => {
	provider.listen(0, "127.0.0.1");
	await once(provider, "listening");
	const address = provider.address();
	assert.ok(address && typeof address !== "string");
	providerOrigin = `http://127.0.0.1:${address.port}`;
});

after(async () => {
	const closed = once(provider, "close");
	provider.close();
	provider.closeAllConnections();
	await closed;
});

function readFromProvider(
	token: string,
	requestedDataset = datasetId,
	scheme = "Bearer ",
) {
	return readDashboardMetrics({
		datasetId: requestedDataset,
		now,
		request: (query) => {
			const url = new URL("/metrics", providerOrigin);
			url.search = new URLSearchParams({ ...query }).toString();
			return fetch(url, {
				headers: { authorization: `${scheme}${token}` },
				redirect: "manual",
			});
		},
	});
}

test("the provider returns only the permitted dataset and the reader removes provider fields", async () => {
	assert.deepEqual(await readFromProvider(issueGrant()), {
		status: "ready",
		asOf,
		metrics: rows.map(({ metric, value }) => ({ metric, value })),
	});
});

test("the provider denies a different dataset for the same grant", async () => {
	assert.deepEqual(await readFromProvider(issueGrant(), otherDatasetId), {
		status: "access_removed",
	});
});

test("the provider rejects a valid token without the Bearer scheme", async () => {
	assert.deepEqual(await readFromProvider(issueGrant(), datasetId, ""), {
		status: "reconnect",
	});
});

test("a valid result is unusable on a later request after provider revocation", async () => {
	const token = issueGrant();
	assert.equal((await readFromProvider(token)).status, "ready");
	grants.delete(token);
	assert.deepEqual(await readFromProvider(token), { status: "reconnect" });
	assert.equal((await readFromProvider(issueGrant())).status, "ready");
});

test("the provider expires grants and returns an empty authorized dataset honestly", async () => {
	assert.deepEqual(
		await readFromProvider(issueGrant(datasetId, now.getTime())),
		{
			status: "reconnect",
		},
	);
	assert.deepEqual(
		await readFromProvider(issueGrant(otherDatasetId), otherDatasetId),
		{ status: "empty" },
	);
});

function respondWith(changes: Record<string, unknown>) {
	return readDashboardMetrics({
		datasetId,
		now,
		request: async (query) =>
			Response.json({ ...query, asOf, metrics: rows, ...changes }),
	});
}

test("the reader rejects mixed datasets, a foreign dataset, and a mismatched query window", async () => {
	for (const changes of [
		{ metrics: [rows[0], { ...rows[1], datasetId: otherDatasetId }] },
		{ datasetId: otherDatasetId },
		{ windowStart: "2026-11-27T12:00:00.000Z" },
	]) {
		assert.deepEqual(await respondWith(changes), { status: "unavailable" });
	}
});

test("the reader rejects stale, future and malformed timestamps", async () => {
	for (const invalidTime of [
		"2026-11-28T11:59:59.000Z",
		"2026-11-29T12:00:01.000Z",
		"not-a-date",
	]) {
		assert.deepEqual(await respondWith({ asOf: invalidTime }), {
			status: "unavailable",
		});
	}
});

test("the reader rejects unknown, duplicate, invalid and extra metric fields", async () => {
	for (const metrics of [
		[{ ...rows[0], metric: "unregistered" }],
		[rows[0], rows[0]],
		[{ ...rows[0], value: 0.5 }],
		[{ ...rows[2], value: 1.01 }],
		[{ ...rows[0], notes: "out of contract" }],
	]) {
		assert.deepEqual(await respondWith({ metrics }), {
			status: "unavailable",
		});
	}
});

test("the reader accepts request counts alongside existing metrics and rejects invalid counts", async () => {
	const requestCount = { datasetId, metric: "requestCount", value: 15 };
	assert.deepEqual(await respondWith({ metrics: [...rows, requestCount] }), {
		status: "ready",
		asOf,
		metrics: [...rows, requestCount].map(({ metric, value }) => ({
			metric,
			value,
		})),
	});
	for (const value of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, null]) {
		assert.deepEqual(
			await respondWith({ metrics: [{ ...requestCount, value }] }),
			{ status: "unavailable" },
		);
	}
});

test("the reader rejects transport errors, redirects, non-JSON and malformed JSON", async () => {
	const requests = [
		async () => {
			throw new Error("fixture timeout");
		},
		async () => new Response(null, { status: 503 }),
		async () => new Response(null, { status: 302 }),
		async () => new Response("<html>Sign in</html>"),
		async () =>
			new Response("{broken", {
				headers: { "content-type": "application/json" },
			}),
	];
	for (const request of requests) {
		assert.deepEqual(
			await readDashboardMetrics({ datasetId, now, request }),
			{
				status: "unavailable",
			},
		);
	}
});
