"use client";

import { formatDurationMinutes } from "@repo/utils/time-tracking";
import { cn } from "@ui/lib";
import { useLocale, useTranslations } from "next-intl";
import { shortDayLabel } from "../lib/date-labels";
import type { WeekTable as WeekTableModel } from "../lib/time-entry-model";
import {
	Minutes,
	todayColumnClass,
	WEEK_CELL_BUTTON,
	WeekProjectRow,
} from "./WeekProjectRow";

/**
 * Projects down, days across. Every day header and every filled cell is a
 * button that opens that day, and hovering or focusing a filled cell shows
 * the entries behind it; today's column is tinted and also says "today"
 * in words. A day with suggested time waiting carries a quiet dot, named for
 * screen readers. A project's name expands a row under it with that
 * project's entries per day, each a segment that opens its quick view.
 */
export function WeekTable({
	table,
	today,
	suggestedDates,
	onOpenDay,
}: {
	table: WeekTableModel;
	today: string;
	/** Work dates with suggestions waiting to be confirmed. */
	suggestedDates?: ReadonlySet<string>;
	onOpenDay: (date: string) => void;
}) {
	const t = useTranslations("timeTracking.week");
	const tSuggestions = useTranslations("timeTracking.suggestions");
	const locale = useLocale();

	return (
		<div
			className="overflow-x-auto rounded-lg border border-border bg-card"
			data-onboarding-target="time-week-table"
		>
			<table className="w-full min-w-[820px] text-sm">
				<caption className="sr-only">{t("caption")}</caption>
				<thead className="border-b border-border bg-muted/50">
					<tr>
						<th
							scope="col"
							className="h-9 px-3 text-left font-semibold text-muted-foreground text-xs"
						>
							{t("project")}
						</th>
						{table.dates.map((date) => (
							<th
								key={date}
								scope="col"
								className={cn(
									"h-9 px-3 text-right font-semibold text-muted-foreground text-xs",
									todayColumnClass(date, today),
								)}
							>
								<button
									type="button"
									className={WEEK_CELL_BUTTON}
									onClick={() => onOpenDay(date)}
								>
									{shortDayLabel(date, locale)}
									{date === today ? ` · ${t("today")}` : ""}
									{suggestedDates?.has(date) ? (
										<>
											<span
												aria-hidden="true"
												className="ml-1.5 inline-block size-1.5 rounded-full bg-primary align-middle"
											/>
											<span className="sr-only">
												{` · ${tSuggestions("dayHasSuggestions")}`}
											</span>
										</>
									) : null}
								</button>
							</th>
						))}
						<th
							scope="col"
							className="h-9 px-3 text-right font-semibold text-muted-foreground text-xs"
						>
							{t("total")}
						</th>
					</tr>
				</thead>
				<tbody>
					{table.rows.map((row) => (
						<WeekProjectRow
							key={row.projectId}
							row={row}
							dates={table.dates}
							today={today}
							longestEntryMinutes={table.longestEntryMinutes}
							onOpenDay={onOpenDay}
						/>
					))}
				</tbody>
				<tfoot className="bg-muted/50 font-semibold">
					<tr>
						<th scope="row" className="px-3 py-2.5 text-left">
							{t("total")}
						</th>
						{table.dayTotals.map((minutes, index) => (
							<td
								key={table.dates[index]}
								className={cn(
									"px-3 py-2.5 text-right tabular-nums",
									todayColumnClass(table.dates[index], today),
								)}
							>
								<Minutes minutes={minutes} />
							</td>
						))}
						<td className="px-3 py-2.5 text-right tabular-nums">
							{formatDurationMinutes(table.totalMinutes)}
						</td>
					</tr>
				</tfoot>
			</table>
		</div>
	);
}
