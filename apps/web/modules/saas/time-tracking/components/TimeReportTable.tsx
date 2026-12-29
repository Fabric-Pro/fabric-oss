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
	ReportTablePerson,
	ReportTableProject,
	TimeReport,
	TimeReportRow,
} from "../lib/report-table";
import { TimeEntryQuickView } from "./TimeEntryQuickView";

/** Bound entry detail buttons per expanded person, including after navigating. */
const ENTRIES_PER_PAGE = 50;

function entrySummary(row: TimeReportRow, locale: string): string {
	const workItem = [row.storyIdentifier, row.storyTitle]
		.filter((part): part is string => Boolean(part))
		.join(" ");
	return [
		shortDateLabel(row.workDate, locale),
		workItem,
		TIME_ACTIVITY_LABELS[row.activity],
		row.description ?? "",
	]
		.filter((part) => part !== "")
		.join(" · ");
}

const durationOrBlank = (minutes: number) =>
	minutes > 0 ? formatDurationMinutes(minutes) : "";

const numeric = "px-3 py-2.5 text-right tabular-nums";

/**
 * One person's totals on a project, opening onto their entries a page at a
 * time. The table holds the open and page state, so it survives a recheck.
 * An entry's duration sits in the Billable or the Non-billable column, which
 * is its billable mark.
 */
function PersonRows({
	projectName,
	person,
	isOpen,
	onToggle,
	page: requestedPage,
	onPageChange,
}: {
	projectName: string;
	person: ReportTablePerson;
	isOpen: boolean;
	onToggle: () => void;
	page: number;
	onPageChange: (page: number) => void;
}) {
	const t = useTranslations("timeTracking.report.table");
	const tEntry = useTranslations("timeTracking.entry");
	const locale = useLocale();
	const pageCount = Math.ceil(person.entries.length / ENTRIES_PER_PAGE);
	const page = Math.min(requestedPage, pageCount - 1);
	const start = page * ENTRIES_PER_PAGE;
	const entries = isOpen
		? person.entries.slice(start, start + ENTRIES_PER_PAGE)
		: [];
	const Chevron = isOpen ? ChevronDownIcon : ChevronRightIcon;

	return (
		<>
			<tr className="border-border border-b">
				<th
					scope="row"
					colSpan={2}
					className="py-2.5 pr-3 pl-9 text-left font-medium"
				>
					<button
						type="button"
						aria-expanded={isOpen}
						onClick={onToggle}
						className="inline-flex items-center gap-2 rounded-sm text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
					>
						<Chevron
							className="size-4 shrink-0 text-muted-foreground"
							aria-hidden="true"
						/>
						{person.userName}
					</button>
				</th>
				<td className={numeric}>
					{formatDurationMinutes(person.billableMinutes)}
				</td>
				<td className={numeric}>
					{formatDurationMinutes(person.nonBillableMinutes)}
				</td>
				<td className={numeric}>
					{formatDurationMinutes(person.totalMinutes)}
				</td>
			</tr>
			{entries.map((row) => (
				<tr
					key={row.id}
					className="border-border border-b bg-muted/30 text-xs"
				>
					<td colSpan={2} className="py-2 pr-3 pl-15">
						<TimeEntryQuickView entry={row}>
							<button
								type="button"
								aria-label={tEntry("details", {
									activity:
										TIME_ACTIVITY_LABELS[row.activity],
									duration: formatDurationMinutes(
										row.durationMinutes,
									),
								})}
								className="rounded-sm text-left hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
							>
								{entrySummary(row, locale)}
							</button>
						</TimeEntryQuickView>
					</td>
					<td className={cn(numeric, "py-2")}>
						{row.billable
							? durationOrBlank(row.durationMinutes)
							: ""}
					</td>
					<td className={cn(numeric, "py-2")}>
						{row.billable
							? ""
							: durationOrBlank(row.durationMinutes)}
					</td>
					<td className={cn(numeric, "py-2")}>
						{formatDurationMinutes(row.durationMinutes)}
					</td>
				</tr>
			))}
			{isOpen && pageCount > 1 ? (
				<tr className="border-border border-b bg-muted/30 text-xs">
					<td colSpan={5} className="py-2 pr-3 pl-15">
						<div className="flex flex-wrap items-center gap-3">
							<output aria-atomic="true">
								{t("entryRange", {
									from: start + 1,
									to: start + entries.length,
									total: person.entries.length,
								})}
							</output>
							{(["previous", "next"] as const).map(
								(direction) => {
									const target =
										page +
										(direction === "previous" ? -1 : 1);
									const unavailable =
										target < 0 || target >= pageCount;
									return (
										<button
											key={direction}
											type="button"
											aria-label={t(
												direction === "previous"
													? "previousEntries"
													: "nextEntries",
												{
													person: person.userName,
													project: projectName,
												},
											)}
											aria-disabled={unavailable}
											onClick={() => {
												if (!unavailable) {
													onPageChange(target);
												}
											}}
											className="min-h-8 rounded-sm px-2 font-medium text-primary hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring aria-disabled:text-muted-foreground aria-disabled:no-underline"
										>
											{t(direction)}
										</button>
									);
								},
							)}
						</div>
					</td>
				</tr>
			) : null}
		</>
	);
}

/** One row per project, each opening onto its people, and the grand total. */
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
									? project.people.map((person) => {
											const id = `${project.projectId}/${person.key}`;
											const isPersonOpen =
												disclosure.get(id) ?? false;
											return (
												<PersonRows
													key={id}
													projectName={
														project.projectName
													}
													person={person}
													isOpen={isPersonOpen}
													onToggle={() =>
														toggle(id, isPersonOpen)
													}
													page={pages.get(id) ?? 0}
													onPageChange={(page) =>
														goToPage(id, page)
													}
												/>
											);
										})
									: null}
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
