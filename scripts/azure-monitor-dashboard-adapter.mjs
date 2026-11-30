import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

const MINUTE_MS = 60_000;
const WINDOW_MS = 24 * 60 * MINUTE_MS;
const CLOCK_SKEW_MS = 5_000;
const ARM_ORIGIN = "https://management.azure.com";
const METRIC_PATH = "/providers/Microsoft.Insights/metrics";
const RESOURCE_ID =
	/^\/subscriptions\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/resourceGroups\/[a-z0-9_().-]{1,90}\/providers\/Microsoft\.App\/containerApps\/[a-z][a-z0-9-]{0,30}[a-z0-9]$/i;

function isRecord(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function utcTime(value) {
	if (typeof value !== "string") {
		return Number.NaN;
	}
	const time = Date.parse(value);
	return Number.isFinite(time) && new Date(time).toISOString() === value
		? time
		: Number.NaN;
}

function azureTime(value) {
	if (
		typeof value !== "string" ||
		!/^\d{4}-\d\d-\d\dT\d\d:\d\d:00(?:\.000)?Z$/.test(value)
	) {
		return Number.NaN;
	}
	return utcTime(value.replace(/:00Z$/, ":00.000Z"));
}

export function readDashboardAdapterConfig(env = process.env) {
	const identityUrl = new URL(env.IDENTITY_ENDPOINT);
	if (
		!RESOURCE_ID.test(env.AZURE_MONITOR_RESOURCE_ID ?? "") ||
		env.AZURE_MONITOR_RESOURCE_ID.split("/")[4].endsWith(".") ||
		!/^[a-zA-Z0-9_-]{1,128}$/.test(env.DASHBOARD_DATASET_ID ?? "") ||
		!/^[a-f0-9]{64}$/.test(env.DASHBOARD_GRANT_SHA256 ?? "") ||
		!Number.isFinite(utcTime(env.DASHBOARD_GRANT_EXPIRES_AT)) ||
		identityUrl.protocol !== "http:" ||
		!["localhost", "127.0.0.1", "[::1]"].includes(identityUrl.hostname) ||
		identityUrl.username ||
		identityUrl.password ||
		identityUrl.search ||
		identityUrl.hash ||
		!env.IDENTITY_HEADER ||
		/[\r\n]/.test(env.IDENTITY_HEADER) ||
		(env.DASHBOARD_REVISION !== undefined &&
			!/^[a-zA-Z0-9._-]{1,80}$/.test(env.DASHBOARD_REVISION))
	) {
		throw new Error("Invalid dashboard adapter configuration");
	}
	return Object.freeze({
		datasetId: env.DASHBOARD_DATASET_ID,
		grantSha256: env.DASHBOARD_GRANT_SHA256,
		grantExpiresAt: utcTime(env.DASHBOARD_GRANT_EXPIRES_AT),
		resourceId: env.AZURE_MONITOR_RESOURCE_ID,
		identityEndpoint: identityUrl.href,
		identityHeader: env.IDENTITY_HEADER,
		revision: env.DASHBOARD_REVISION ?? "unversioned",
	});
}

function json(status, body) {
	return Response.json(body, {
		status,
		headers: {
			"cache-control": "no-store",
			"x-content-type-options": "nosniff",
		},
	});
}

async function boundedJson(response, limit) {
	if (
		response.headers
			.get("content-type")
			?.split(";", 1)[0]
			.trim()
			.toLowerCase() !== "application/json"
	) {
		throw new Error("Invalid upstream content type");
	}
	if (!response.body) {
		throw new Error("Missing upstream body");
	}
	const reader = response.body.getReader();
	const chunks = [];
	let size = 0;
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) {
				break;
			}
			size += value.byteLength;
			if (size > limit) {
				throw new Error("Upstream body exceeds limit");
			}
			chunks.push(Buffer.from(value));
		}
	} finally {
		await reader.cancel();
	}
	return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function readQuery(url, config, now) {
	const fields = [...url.searchParams.keys()];
	if (
		fields.length !== 3 ||
		new Set(fields).size !== 3 ||
		!fields.every((key) =>
			["datasetId", "windowStart", "windowEnd"].includes(key),
		)
	) {
		return { error: 400 };
	}
	if (url.searchParams.get("datasetId") !== config.datasetId) {
		return { error: 403 };
	}
	const windowStart = url.searchParams.get("windowStart");
	const windowEnd = url.searchParams.get("windowEnd");
	const start = utcTime(windowStart);
	const end = utcTime(windowEnd);
	if (
		!Number.isFinite(start) ||
		!Number.isFinite(end) ||
		end - start !== WINDOW_MS ||
		end - now > CLOCK_SKEW_MS ||
		now - end > MINUTE_MS
	) {
		return { error: 400 };
	}
	return {
		datasetId: config.datasetId,
		windowStart,
		windowEnd,
		start: Math.ceil(start / MINUTE_MS) * MINUTE_MS,
		end: Math.floor(Math.min(end, now) / MINUTE_MS) * MINUTE_MS,
	};
}

export function aggregateAzureRequests(payload, query, resourceId) {
	if (
		!isRecord(payload) ||
		payload.interval !== "PT1M" ||
		(payload.namespace !== undefined &&
			(typeof payload.namespace !== "string" ||
				payload.namespace.toLowerCase() !==
					"microsoft.app/containerapps")) ||
		!Array.isArray(payload.value) ||
		payload.value.length !== 1
	) {
		throw new Error("Invalid Azure metric response");
	}
	const span =
		typeof payload.timespan === "string" ? payload.timespan.split("/") : [];
	if (
		span.length !== 2 ||
		azureTime(span[0]) !== query.start ||
		azureTime(span[1]) !== query.end
	) {
		throw new Error("Unexpected Azure time window");
	}
	const metric = payload.value[0];
	if (
		!isRecord(metric) ||
		!isRecord(metric.name) ||
		metric.name.value !== "Requests" ||
		metric.unit !== "Count" ||
		metric.type !== "Microsoft.Insights/metrics" ||
		typeof metric.id !== "string" ||
		metric.id.toLowerCase() !==
			`${resourceId}${METRIC_PATH}/Requests`.toLowerCase() ||
		(metric.errorCode !== undefined && metric.errorCode !== "Success") ||
		metric.errorMessage ||
		!Array.isArray(metric.timeseries) ||
		metric.timeseries.length > 1
	) {
		throw new Error("Unexpected Azure metric");
	}
	let count = 0;
	let latest;
	const seen = new Set();
	for (const series of metric.timeseries) {
		if (
			!isRecord(series) ||
			(series.metadatavalues !== undefined &&
				(!Array.isArray(series.metadatavalues) ||
					series.metadatavalues.length !== 0)) ||
			!Array.isArray(series.data) ||
			series.data.length > 1440
		) {
			throw new Error("Unexpected Azure series");
		}
		for (const bucket of series.data) {
			if (
				!isRecord(bucket) ||
				Object.keys(bucket).some(
					(key) => !["timeStamp", "total"].includes(key),
				)
			) {
				throw new Error("Invalid Azure bucket");
			}
			const time = azureTime(bucket.timeStamp);
			if (
				!Number.isFinite(time) ||
				time < query.start ||
				time + MINUTE_MS > query.end ||
				seen.has(time)
			) {
				throw new Error("Unexpected Azure bucket time");
			}
			seen.add(time);
			// Azure omits total for a minute without a measurement.
			if (bucket.total === undefined || bucket.total === null) {
				continue;
			}
			if (
				!Number.isSafeInteger(bucket.total) ||
				bucket.total < 0 ||
				!Number.isSafeInteger(count + bucket.total)
			) {
				throw new Error("Invalid Azure request count");
			}
			count += bucket.total;
			latest = Math.max(latest ?? time, time + MINUTE_MS);
		}
	}
	return {
		datasetId: query.datasetId,
		windowStart: query.windowStart,
		windowEnd: query.windowEnd,
		// An empty result has no freshness claim; the reader exposes only status: empty.
		asOf:
			latest === undefined
				? query.windowStart
				: new Date(latest).toISOString(),
		metrics:
			latest === undefined
				? []
				: [
						{
							datasetId: query.datasetId,
							metric: "requestCount",
							value: count,
						},
					],
	};
}

export function createDashboardAdapterHandler(
	config,
	{ fetch: request = fetch, now = Date.now } = {},
) {
	return async (incoming) => {
		const url = new URL(incoming.url);
		if (incoming.method !== "GET") {
			return json(405, { error: "method_not_allowed" });
		}
		if (url.pathname === "/health" && !url.search) {
			return json(200, { revision: config.revision });
		}
		if (url.pathname !== "/metrics") {
			return json(404, { error: "not_found" });
		}
		const time = now();
		const token = /^Bearer ([a-fA-F0-9]{64})$/.exec(
			incoming.headers.get("authorization") ?? "",
		)?.[1];
		if (
			!token ||
			config.grantExpiresAt <= time ||
			!timingSafeEqual(
				createHash("sha256").update(token).digest(),
				Buffer.from(config.grantSha256, "hex"),
			)
		) {
			return json(401, { error: "invalid_grant" });
		}
		const query = readQuery(url, config, time);
		if (query.error) {
			return json(query.error, {
				error:
					query.error === 403
						? "dataset_forbidden"
						: "invalid_window",
			});
		}
		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), 5_500);
		try {
			const identityUrl = new URL(config.identityEndpoint);
			identityUrl.search = new URLSearchParams({
				resource: ARM_ORIGIN,
				"api-version": "2019-08-01",
			}).toString();
			const identityResponse = await request(identityUrl, {
				headers: {
					"X-IDENTITY-HEADER": config.identityHeader,
					Accept: "application/json",
				},
				redirect: "error",
				cache: "no-store",
				signal: controller.signal,
			});
			if (identityResponse.status !== 200) {
				throw new Error("Managed identity unavailable");
			}
			const identity = await boundedJson(identityResponse, 16 * 1024);
			if (
				!isRecord(identity) ||
				identity.token_type !== "Bearer" ||
				identity.resource !== ARM_ORIGIN ||
				typeof identity.access_token !== "string" ||
				!/^[a-zA-Z0-9._~-]{1,8192}$/.test(identity.access_token) ||
				!/^\d{1,12}$/.test(String(identity.expires_on)) ||
				Number(identity.expires_on) * 1000 <= now()
			) {
				throw new Error("Invalid managed identity response");
			}
			const metricsUrl = new URL(
				`${config.resourceId}${METRIC_PATH}`,
				ARM_ORIGIN,
			);
			metricsUrl.search = new URLSearchParams({
				"api-version": "2023-10-01",
				metricnamespace: "Microsoft.App/containerapps",
				metricnames: "Requests",
				aggregation: "Total",
				interval: "PT1M",
				timespan: `${new Date(query.start).toISOString()}/${new Date(query.end).toISOString()}`,
			}).toString();
			const metricsResponse = await request(metricsUrl, {
				headers: {
					Authorization: `Bearer ${identity.access_token}`,
					Accept: "application/json",
				},
				redirect: "error",
				cache: "no-store",
				signal: controller.signal,
			});
			if (metricsResponse.status === 403) {
				return json(403, { error: "source_forbidden" });
			}
			if (metricsResponse.status !== 200) {
				throw new Error("Azure Monitor unavailable");
			}
			const payload = await boundedJson(metricsResponse, 512 * 1024);
			if (controller.signal.aborted) {
				throw new Error("Azure Monitor timed out");
			}
			if (config.grantExpiresAt <= now()) {
				return json(401, { error: "invalid_grant" });
			}
			return json(
				200,
				aggregateAzureRequests(payload, query, config.resourceId),
			);
		} catch {
			return json(503, { error: "source_unavailable" });
		} finally {
			clearTimeout(timeout);
			controller.abort();
		}
	};
}

export function startDashboardAdapter() {
	const handler = createDashboardAdapterHandler(readDashboardAdapterConfig());
	const server = createServer(
		{ maxHeaderSize: 8192, requestTimeout: 10_000, headersTimeout: 10_000 },
		async (request, response) => {
			try {
				if ((request.url?.length ?? 0) > 2048) {
					response
						.writeHead(414, { "cache-control": "no-store" })
						.end();
					return;
				}
				const result = await handler(
					new Request(
						new URL(request.url ?? "/", "http://adapter.invalid"),
						{
							method: request.method,
							headers: request.headers,
						},
					),
				);
				response
					.writeHead(
						result.status,
						Object.fromEntries(result.headers),
					)
					.end(await result.text());
			} catch {
				response.writeHead(503, { "cache-control": "no-store" }).end();
			}
		},
	);
	server.listen(8080, "0.0.0.0");
	return server;
}
