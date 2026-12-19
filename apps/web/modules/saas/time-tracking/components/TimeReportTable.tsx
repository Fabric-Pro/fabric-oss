"use client";

import {
	formatDurationMinutes,
	PROJECT_BILLING_MODEL_LABELS,
	TIME_ACTIVITY_LABELS,
} from "@repo/utils/time-tracking";
import { cn } from "@ui/lib";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { Fragment, type ReactNode, useState } from "react";
import { shortDateLabel } from "../lib/date-labels";
import type {
	ReportTableProject,
	TimeReport,
	TimeReportRow,
} from "../lib/report-table";
import { TimeEntryQuickView } from "./TimeEntryQuickView";

/** Bound entry detail buttons per expanded project, including after navigating. */
const ENTRIES_PER_PAGE = 50;

function entrySummary(row: TimeReportRow, locale: string): string {
	const workItem = [row.storyIdentifier, row.storyTitle]
		.filter((part): part is string => Boolean(part))
		.join(" ");
	return [
		shortDateLabel(row.workDate, locale),
		row.userName,
		workItem,
		TIME_ACTIVITY_LABELS[row.activity],
		row.description ?? "",
	]
		.filter((part) => part !== "")
		.join(" · ");
}

/**
 * One row per project, each opening onto its entries, and the grand total.
 * An entry's duration sits in the Billable or the Non-billable column, which
 * is its billable mark.
 */
export function TimeReportTable(
	props:
		| {
				projects: ReportTableProject[];
				totals: TimeReport["totals"];
				showTotal: boolean;
				initiallyExpanded?: readonly string[];
		  }
		| { pending: ReactNode },
) {
	const t = useTranslations("timeTracking.report.table");
	const tEntry = useTranslations("timeTracking.entry");
	const locale = useLocale();
	const [disclosure, setDisclosure] = useState<ReadonlyMap<string, boolean>>(
		() => new Map(),
	);
	const [pages, setPages] = useState<ReadonlyMap<string, number>>(
		() => new Map(),
	);

	// While access is rechecked, keep only which groups/pages were opened.
	// No entry, person, aggregate, or quick-view is rendered until it returns.
	if ("pending" in props) {
		return props.pending;
	}
	const { projects, totals, showTotal, initiallyExpanded = [] } = props;
	const goToPage = (id: string, page: number) =>
		setPages((current) => new Map(current).set(id, page));
	const toggle = (id: string, open: boolean) =>
		setDisclosure((current) => new Map(current).set(id, !open));

	const numeric = "px-3 py-2.5 text-right tabular-nums";
	const durationOrBlank = (minutes: number) =>
		minutes > 0 ? formatDurationMinutes(minutes) : "";
	const detailsLabel = (row: TimeReportRow) =>
		tEntry("details", {
			activity: TIME_ACTIVITY_LABELS[row.activity],
			duration: formatDurationMinutes(row.durationMinutes),
		});

	return (
		<div className="overflow-x-auto rounded-lg border border-border bg-card">
			<table className="w-full min-w-[720px] text-sm">
				<caption className="sr-only">{t("caption")}</caption>
				<thead className="border-border border-b bg-muted/50">
					<tr>
						<th
							scope="col"
							className="h-9 px-3 text-left font-semibold text-muted-foreground text-xs"
						>
							{t("project")}
						</th>
						{(
							[
								["people", t("people")],
								["billable", t("billable")],
								["nonBillable", t("nonBillable")],
								["total", t("total")],
							] as const
						).map(([key, label]) => (
							<th
								key={key}
								scope="col"
								className="h-9 px-3 text-right font-semibold text-muted-foreground text-xs"
							>
								{label}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{projects.map((project) => {
						const isOpen =
							disclosure.get(project.projectId) ??
							initiallyExpanded.includes(project.projectId);
						const pageCount = Math.ceil(
							project.entries.length / ENTRIES_PER_PAGE,
						);
						const page = Math.min(
							pages.get(project.projectId) ?? 0,
							Math.max(0, pageCount - 1),
						);
						const start = page * ENTRIES_PER_PAGE;
						const entries = isOpen
							? project.entries.slice(
									start,
									start + ENTRIES_PER_PAGE,
								)
							: [];
						const Chevron = isOpen
							? ChevronDownIcon
							: ChevronRightIcon;
						return (
							<Fragment key={project.projectId}>
								<tr className="border-border border-b font-semibold">
									<th
										scope="row"
										className="px-3 py-2.5 text-left"
									>
										<button
											type="button"
											aria-expanded={isOpen}
											onClick={() =>
												toggle(
													project.projectId,
													isOpen,
												)
											}
											className="inline-flex items-center gap-2 rounded-sm text-left font-semibold focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
										>
											<Chevron
												className="size-4 shrink-0 text-muted-foreground"
												aria-hidden="true"
											/>
											{project.projectName}
										</button>
										<span className="ml-2 font-normal text-muted-foreground text-xs">
											{
												PROJECT_BILLING_MODEL_LABELS[
													project.billingModel
												]
											}
										</span>
									</th>
									<td className={numeric}>
										{project.peopleCount}
									</td>
									<td className={numeric}>
										{formatDurationMinutes(
											project.billableMinutes,
										)}
									</td>
									<td className={numeric}>
										{formatDurationMinutes(
											project.nonBillableMinutes,
										)}
									</td>
									<td className={numeric}>
										{formatDurationMinutes(
											project.totalMinutes,
										)}
									</td>
								</tr>
								{isOpen
									? entries.map((row) => (
											<tr
												key={row.id}
												className="border-border border-b bg-muted/30 text-xs"
											>
												<td
													colSpan={2}
													className="py-2 pr-3 pl-9"
												>
													<TimeEntryQuickView
														entry={row}
													>
														<button
															type="button"
															aria-label={detailsLabel(
																row,
															)}
															className="rounded-sm text-left hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
														>
															{entrySummary(
																row,
																locale,
															)}
														</button>
													</TimeEntryQuickView>
												</td>
												<td
													className={cn(
														numeric,
														"py-2",
													)}
												>
													{row.billable
														? durationOrBlank(
																row.durationMinutes,
															)
														: ""}
												</td>
												<td
													className={cn(
														numeric,
														"py-2",
													)}
												>
													{row.billable
														? ""
														: durationOrBlank(
																row.durationMinutes,
															)}
												</td>
												<td
													className={cn(
														numeric,
														"py-2",
													)}
												>
													{formatDurationMinutes(
														row.durationMinutes,
													)}
												</td>
											</tr>
										))
									: null}
								{isOpen && pageCount > 1 ? (
									<tr className="border-border border-b bg-muted/30 text-xs">
										<td colSpan={5} className="px-3 py-2">
											<div className="flex flex-wrap items-center gap-3">
												<output aria-atomic="true">
													{t("entryRange", {
														from: start + 1,
														to:
															start +
															entries.length,
														total: project.entries
															.length,
													})}
												</output>
												{(
													[
														"previous",
														"next",
													] as const
												).map((direction) => {
													const target =
														page +
														(direction ===
														"previous"
															? -1
															: 1);
													const unavailable =
														target < 0 ||
														target >= pageCount;
													return (
														<button
															key={direction}
															type="button"
															aria-label={t(
																direction ===
																	"previous"
																	? "previousEntries"
																	: "nextEntries",
																{
																	project:
																		project.projectName,
																},
															)}
															aria-disabled={
																unavailable
															}
															onClick={() => {
																if (
																	!unavailable
																) {
																	goToPage(
																		project.projectId,
																		target,
																	);
																}
															}}
															className="min-h-8 rounded-sm px-2 font-medium text-primary hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring aria-disabled:text-muted-foreground aria-disabled:no-underline"
														>
															{t(direction)}
														</button>
													);
												})}
											</div>
										</td>
									</tr>
								) : null}
							</Fragment>
						);
					})}
				</tbody>
				{showTotal ? (
					<tfoot className="bg-muted/50 font-semibold">
						<tr>
							<th scope="row" className="px-3 py-2.5 text-left">
								{t("total")}
							</th>
							<td className={numeric}>{totals.peopleCount}</td>
							<td className={numeric}>
								{formatDurationMinutes(totals.billableMinutes)}
							</td>
							<td className={numeric}>
								{formatDurationMinutes(
									totals.nonBillableMinutes,
								)}
							</td>
							<td className={numeric}>
								{formatDurationMinutes(totals.totalMinutes)}
							</td>
						</tr>
					</tfoot>
				) : null}
			</table>
		</div>
	);
}
