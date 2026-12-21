import type { orpcClient } from "@shared/lib/orpc-client";
import { NO_REPORT_FILTERS, type ReportFilters } from "./report-filters";
import type { ReportMonth } from "./report-month";

export type QueryFilters = Parameters<
	typeof orpcClient.timeTracking.queries.save
>[0]["filters"];
export type QueryScope = QueryFilters["scope"];

export function captureQuery(
	filters: ReportFilters,
	period: ReportMonth,
	scope: QueryScope,
	actorId: string,
): QueryFilters {
	return {
		scope,
		...(filters.range ?? period),
		...(scope === "mine" || !filters.userId
			? {}
			: filters.userId === actorId
				? { person: "me" as const }
				: { userIds: [filters.userId] }),
		...(filters.story ? { storyIds: [filters.story.id] } : {}),
		...(filters.billable === "all"
			? {}
			: { billable: filters.billable === "billable" }),
		...(filters.activity ? { activity: filters.activity } : {}),
		...(filters.billingModel ? { billingModel: filters.billingModel } : {}),
	};
}

export function restoreQuery(
	saved: QueryFilters,
	actorId: string,
	storyLabel: string,
): ReportFilters {
	return {
		...NO_REPORT_FILTERS,
		range: { from: saved.from, to: saved.to },
		userId: saved.person === "me" ? actorId : (saved.userIds?.[0] ?? null),
		story: saved.storyIds?.[0]
			? { id: saved.storyIds[0], identifier: "", title: storyLabel }
			: null,
		billable:
			saved.billable === undefined
				? "all"
				: saved.billable
					? "billable"
					: "non-billable",
		activity: saved.activity ?? null,
		billingModel: saved.billingModel ?? null,
	};
}
