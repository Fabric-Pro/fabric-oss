"use client";

import { formatDurationMinutes } from "@repo/utils/time-tracking";
import { triggerBlobDownload } from "@saas/projects/lib/markdown-to-document";
import { PageHeader } from "@saas/shared/components/PageHeader";
import { hashKey, useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import {
	EmptyState,
	EmptyStateIcon,
	EmptyStateTitle,
} from "@ui/components/empty-state";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@ui/components/select";
import { Skeleton } from "@ui/components/skeleton";
import {
	ChevronLeftIcon,
	ChevronRightIcon,
	ClockIcon,
	DownloadIcon,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { monthLabel, weekRangeLabel } from "../lib/date-labels";
import { captureQuery, type QueryScope, restoreQuery } from "../lib/query-view";
import {
	buildReportRequest,
	defaultReportFilters,
	NO_REPORT_FILTERS,
	type ReportFilters,
	type ReportRequest,
	type ReportScope,
} from "../lib/report-filters";
import { monthRange, type ReportMonth, shiftMonth } from "../lib/report-month";
import {
	buildReportTable,
	reportFailure,
	reportFilterOptions,
} from "../lib/report-table";
import { exportTimeReportCsv, timeReportQuery } from "../lib/time-tracking-api";
import { browserTimeZone, todayInZone } from "../lib/zoned-time";
import { InfoHint } from "./InfoHint";
import { SavedTimeQueries } from "./SavedTimeQueries";
import { TimeAccessDialog } from "./TimeAccessDialog";
import { TimeReportFilters } from "./TimeReportFilters";
import { TimeReportTable } from "./TimeReportTable";

function ReportHeader({
	scope,
	action,
}: {
	scope: ReportScope["kind"];
	action: ReactNode;
}) {
	const t = useTranslations("timeTracking.report");
	return (
		<PageHeader
			title={
				scope === "organization"
					? t("titleOrganization")
					: t("titleProject")
			}
			titleAdornment={
				<InfoHint label={t("aboutTitle")}>
					{t(scope === "project" ? "aboutProject" : "about")}
				</InfoHint>
			}
			actions={action}
		/>
	);
}

function LoadingRows() {
	const t = useTranslations("timeTracking.report");
	return (
		<output className="block space-y-2">
			<span className="sr-only">{t("loading")}</span>
			<Skeleton className="h-10 w-full" />
			<Skeleton className="h-10 w-full" />
			<Skeleton className="h-10 w-full" />
		</output>
	);
}

/**
 * A time report for the organization or for one project: a month at a time,
 * one row per project opening onto its people and their entries, filters,
 * and a CSV export of exactly what is shown. A project report can swap the
 * month for a custom range of work dates from its filters.
 *
 * The month starts as the current one in the browser's time zone, so nothing
 * dated renders until the page has mounted there: a server guess would be
 * replaced on hydration.
 */
export function TimeReport({ scope }: { scope: ReportScope }) {
	const t = useTranslations("timeTracking.report");
	const [month, setMonth] = useState<ReportMonth | null>(null);
	useEffect(() => {
		setMonth(monthRange(todayInZone(browserTimeZone())));
	}, []);

	if (month === null) {
		return (
			<div className="space-y-6">
				<ReportHeader
					scope={scope.kind}
					action={
						<Button type="button" disabled>
							<DownloadIcon aria-hidden="true" />
							{t("exportCsv")}
						</Button>
					}
				/>
				<Skeleton className="h-8 w-80 max-w-full" />
				<LoadingRows />
			</div>
		);
	}

	return (
		<MonthReport
			key={
				scope.kind === "project"
					? [
							scope.organizationId,
							scope.projectId,
							scope.actorId,
						].join("/")
					: scope.organizationId
			}
			scope={scope}
			month={month}
			onMonthChange={setMonth}
		/>
	);
}

function MonthReport({
	scope,
	month,
	onMonthChange,
}: {
	scope: ReportScope;
	month: ReportMonth;
	onMonthChange: (month: ReportMonth) => void;
}) {
	const t = useTranslations("timeTracking.report");
	const locale = useLocale();
	const [filters, setFilters] = useState(() =>
		defaultReportFilters(scope.kind),
	);

	const [queryScope, setQueryScope] = useState<QueryScope>("project");
	const [queryName, setQueryName] = useState("");
	function makeRequest(active: ReportFilters): ReportRequest {
		const base = buildReportRequest(scope, month, active);
		if (
			scope.kind !== "project" ||
			base.kind !== "project" ||
			(queryScope === "project" && scope.teamReport)
		) {
			return base;
		}
		const { projectId, ...rest } = base.input;
		return {
			kind: "accessible",
			input: {
				...rest,
				organizationId: scope.organizationId,
				...(queryScope === "project"
					? { scope: "project", projectId }
					: { scope: "all-accessible" }),
				...(queryScope === "mine" ? { userIds: [scope.actorId] } : {}),
			},
		};
	}
	const request = makeRequest(filters);
	const optionsFor = (read: ReportRequest) => {
		const options = timeReportQuery(read);
		if (scope.kind !== "project") {
			return options;
		}
		return {
			...options,
			queryKey: [...options.queryKey, { viewer: scope.actorId }],
			staleTime: 0,
			gcTime: 0,
			refetchOnWindowFocus: "always" as const,
			...(read.kind === "accessible" ? { refetchInterval: 60_000 } : {}),
		};
	};
	const reportOptions = optionsFor(request);
	const tableKey = hashKey(reportOptions.queryKey);
	const reportQuery = useQuery(reportOptions);
	const optionsQuery = useQuery(
		optionsFor(makeRequest({ ...NO_REPORT_FILTERS, range: filters.range })),
	);
	const guarded = scope.kind === "project";
	const awaitingReport = guarded && reportQuery.isFetching;
	const awaitingOptions = guarded && optionsQuery.isFetching;
	const report =
		reportQuery.isError || awaitingReport ? undefined : reportQuery.data;
	const table = useMemo(
		() => (report ? buildReportTable(report) : []),
		[report],
	);
	const options = useMemo(() => {
		const source =
			awaitingOptions || optionsQuery.isError
				? report
				: (optionsQuery.data ?? report);
		return source
			? reportFilterOptions(source)
			: { projects: [], people: [] };
	}, [awaitingOptions, optionsQuery.data, optionsQuery.isError, report]);

	const exportMutation = useMutation({
		mutationFn: () => exportTimeReportCsv(request),
		onSuccess: ({ filename, csv, excludedRowCount }) => {
			if (excludedRowCount) {
				toast.info(t("viewOnly", { count: excludedRowCount }));
			}
			triggerBlobDownload(
				// Excel reads a CSV as UTF-8 only when it starts with a byte-order mark.
				new Blob(["﻿", csv], { type: "text/csv;charset=utf-8" }),
				filename,
			);
		},
		onError: () => {
			toast.error(t("exportFailed"));
		},
	});

	const failure = reportQuery.isError
		? reportFailure(reportQuery.error)
		: null;
	if (failure === "no-access") {
		return (
			<div className="space-y-6">
				<ReportHeader scope={scope.kind} action={null} />
				<p className="py-12 text-center text-muted-foreground text-sm">
					{t("noAccess")}
				</p>
			</div>
		);
	}

	const loading = reportQuery.isPending || awaitingReport;
	const empty = report !== undefined && report.rows.length === 0;

	return (
		<div className="space-y-6">
			<ReportHeader
				scope={scope.kind}
				action={
					<Button
						type="button"
						disabled={
							exportMutation.isPending ||
							loading ||
							failure !== null ||
							report?.exportableRowCount === 0 ||
							empty
						}
						onClick={() => exportMutation.mutate()}
					>
						<DownloadIcon aria-hidden="true" />
						{t("exportCsv")}
					</Button>
				}
			/>

			{scope.kind === "project" && scope.member && (
				<div className="flex flex-wrap items-center gap-2">
					<Select
						value={queryScope}
						onValueChange={(value) => {
							if (
								value !== "mine" &&
								value !== "project" &&
								value !== "all-accessible"
							) {
								return;
							}
							setQueryScope(value);
							setQueryName("");
							setFilters({
								...NO_REPORT_FILTERS,
								range: filters.range,
							});
						}}
					>
						<SelectTrigger
							aria-label={t("queryScope")}
							className="w-fit"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="project">
								{t("thisProject")}
							</SelectItem>
							<SelectItem value="mine">
								{t("myEntries")}
							</SelectItem>
							<SelectItem value="all-accessible">
								{t("allAccessible")}
							</SelectItem>
						</SelectContent>
					</Select>
					<SavedTimeQueries
						context={scope}
						filters={captureQuery(
							filters,
							month,
							queryScope,
							scope.actorId,
						)}
						onRun={(q) => {
							setQueryScope(q.filters.scope);
							setFilters(
								restoreQuery(
									q.filters,
									scope.actorId,
									t("savedWorkItem"),
								),
							);
							setQueryName(q.name);
						}}
					/>
					{scope.peerSharing && queryScope === "project" && (
						<TimeAccessDialog context={scope} />
					)}
					{queryName && (
						<span className="break-all text-muted-foreground text-sm">
							{queryName}
						</span>
					)}
				</div>
			)}
			{scope.kind === "project" && queryScope !== "project" && (
				<p className="text-sm text-muted-foreground">
					{queryScope === "mine"
						? t("myEntriesHint")
						: t("accessibleHint")}
				</p>
			)}
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="flex flex-wrap items-center gap-2">
					{filters.range ? (
						<h2 className="font-semibold text-base">
							{weekRangeLabel(
								filters.range.from,
								filters.range.to,
								locale,
							)}
						</h2>
					) : (
						<>
							<Button
								type="button"
								variant="outline"
								size="icon-sm"
								aria-label={t("previousMonth")}
								onClick={() =>
									onMonthChange(shiftMonth(month, -1))
								}
							>
								<ChevronLeftIcon aria-hidden="true" />
							</Button>
							<h2 className="min-w-36 text-center font-semibold text-base">
								{monthLabel(month.from, locale)}
							</h2>
							<Button
								type="button"
								variant="outline"
								size="icon-sm"
								aria-label={t("nextMonth")}
								onClick={() =>
									onMonthChange(shiftMonth(month, 1))
								}
							>
								<ChevronRightIcon aria-hidden="true" />
							</Button>
						</>
					)}
					<div className="ml-2">
						<TimeReportFilters
							filters={filters}
							onChange={(value) => {
								setQueryName("");
								setFilters(value);
							}}
							showPeriod={scope.kind === "project"}
							actorId={
								scope.kind === "project" && scope.member
									? scope.actorId
									: undefined
							}
							hidePerson={
								scope.kind === "project" &&
								queryScope === "mine"
							}
							showProjectFilter={scope.kind === "organization"}
							projects={options.projects}
							people={options.people}
							project={
								scope.kind === "project" &&
								queryScope === "project"
									? {
											projectId: scope.projectId,
											organizationId:
												scope.organizationId,
										}
									: null
							}
							month={month}
						/>
					</div>
				</div>
				<p className="flex items-baseline gap-3">
					<span className="text-muted-foreground text-sm">
						{t("total")}
					</span>
					<span className="font-semibold text-xl tabular-nums">
						{report && !loading
							? formatDurationMinutes(report.totals.totalMinutes)
							: "–"}
					</span>
					{report && !loading ? (
						<span className="text-muted-foreground text-sm tabular-nums">
							{t("billablePart", {
								duration: formatDurationMinutes(
									report.totals.billableMinutes,
								),
							})}
						</span>
					) : null}
				</p>
			</div>

			{!failure && !!report?.excludedRowCount && (
				<p className="text-sm text-muted-foreground">
					{t("viewOnly", { count: report.excludedRowCount })}
				</p>
			)}
			{failure === "too-many-rows" ? (
				<p className="rounded-lg border border-border bg-card px-4 py-6 text-center text-sm">
					{t("tooManyRows")}
				</p>
			) : failure === "failed" ? (
				<p className="py-12 text-center text-muted-foreground text-sm">
					{t("loadFailed")}
				</p>
			) : loading || !report ? (
				<TimeReportTable key={tableKey} pending={<LoadingRows />} />
			) : empty ? (
				<EmptyState className="rounded-lg border border-border bg-card">
					<EmptyStateIcon>
						<ClockIcon className="size-8" aria-hidden="true" />
					</EmptyStateIcon>
					<EmptyStateTitle>
						{filters.range ? t("emptyRange") : t("empty")}
					</EmptyStateTitle>
				</EmptyState>
			) : (
				<TimeReportTable
					key={tableKey}
					projects={table}
					totals={report.totals}
					showTotal={
						scope.kind === "organization" ||
						queryScope !== "project"
					}
					initiallyExpanded={
						scope.kind === "project" && queryScope === "project"
							? table.map((project) => project.projectId)
							: []
					}
				/>
			)}
		</div>
	);
}
