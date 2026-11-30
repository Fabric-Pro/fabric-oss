interface DashboardMetricsQuery {
	datasetId: string;
	windowStart: string;
	windowEnd: string;
}

type Metric = "views" | "uniqueVisitors" | "engagementRate" | "requestCount";

export type DashboardMetricsResult =
	| {
			status: "ready";
			asOf: string;
			metrics: { metric: Metric; value: number }[];
	  }
	| { status: "reconnect" | "access_removed" | "unavailable" | "empty" };

const WINDOW_MS = 24 * 60 * 60 * 1_000;

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isMetric(value: unknown): value is Metric {
	return (
		value === "views" ||
		value === "uniqueVisitors" ||
		value === "engagementRate" ||
		value === "requestCount"
	);
}

function isMetricValue(metric: Metric, value: unknown): value is number {
	if (typeof value !== "number" || value < 0) {
		return false;
	}
	return metric === "engagementRate"
		? value <= 1
		: Number.isSafeInteger(value);
}

function parseMetrics(
	payload: unknown,
	query: DashboardMetricsQuery,
): DashboardMetricsResult {
	if (
		!isRecord(payload) ||
		Object.keys(payload).length !== 5 ||
		payload.datasetId !== query.datasetId ||
		payload.windowStart !== query.windowStart ||
		payload.windowEnd !== query.windowEnd ||
		typeof payload.asOf !== "string" ||
		!Array.isArray(payload.metrics) ||
		payload.metrics.length > 4
	) {
		return { status: "unavailable" };
	}
	const timestamp = new Date(payload.asOf);
	if (
		!Number.isFinite(timestamp.getTime()) ||
		timestamp.toISOString() !== payload.asOf ||
		payload.asOf < query.windowStart ||
		payload.asOf > query.windowEnd
	) {
		return { status: "unavailable" };
	}
	const values = new Map<Metric, number>();
	for (const row of payload.metrics) {
		if (
			!isRecord(row) ||
			Object.keys(row).length !== 3 ||
			row.datasetId !== query.datasetId ||
			!isMetric(row.metric) ||
			!isMetricValue(row.metric, row.value) ||
			values.has(row.metric)
		) {
			return { status: "unavailable" };
		}
		values.set(row.metric, row.value);
	}
	if (values.size === 0) {
		return { status: "empty" };
	}
	return {
		status: "ready",
		asOf: payload.asOf,
		metrics: Array.from(values, ([metric, value]) => ({ metric, value })),
	};
}

export async function readDashboardMetrics({
	datasetId,
	now = new Date(),
	request,
}: {
	datasetId: string;
	now?: Date;
	request: (query: DashboardMetricsQuery) => Promise<Response>;
}): Promise<DashboardMetricsResult> {
	const query: DashboardMetricsQuery = {
		datasetId,
		windowStart: new Date(now.getTime() - WINDOW_MS).toISOString(),
		windowEnd: now.toISOString(),
	};
	try {
		const response = await request(query);
		if (response.status === 401) {
			return { status: "reconnect" };
		}
		if (response.status === 403) {
			return { status: "access_removed" };
		}
		const contentType = response.headers.get("content-type");
		if (
			response.status !== 200 ||
			contentType?.split(";", 1)[0]?.trim().toLowerCase() !==
				"application/json"
		) {
			return { status: "unavailable" };
		}
		const payload: unknown = await response.json();
		return parseMetrics(payload, query);
	} catch {
		return { status: "unavailable" };
	}
}
