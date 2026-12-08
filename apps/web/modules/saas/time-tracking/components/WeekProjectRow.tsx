"use client";

import {
	formatDurationMinutes,
	TIME_ACTIVITY_LABELS,
} from "@repo/utils/time-tracking";
import { cn } from "@ui/lib";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useId, useState } from "react";
import { longDateLabel } from "../lib/date-labels";
import type { TimeEntry, WeekTable } from "../lib/time-entry-model";
import { entryTimeRange } from "../lib/zoned-time";
import { TimeEntryQuickView, WeekCellQuickView } from "./TimeEntryQuickView";

export const WEEK_CELL_BUTTON =
	"rounded-sm px-1 tabular-nums hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring";

/** The tint of today's column in the week table. */
export function todayColumnClass(date: string, today: string) {
	return date === today && "bg-primary/[0.06]";
}

export function Minutes({ minutes }: { minutes: number }) {
	return minutes > 0 ? (
		formatDurationMinutes(minutes)
	) : (
		<span className="text-muted-foreground">–</span>
	);
}

/**
 * One project's entries on one day, in the order given: a duration over a
 * bar in a fixed-width track, so equal times draw equal lengths in every
 * column and the week's longest entry fills the track. Each segment opens
 * that entry's quick view beside it, so the next segment of the same day
 * stays reachable.
 */
function WeekEntrySegments({
	entries,
	longestEntryMinutes,
}: {
	entries: readonly TimeEntry[];
	longestEntryMinutes: number;
}) {
	const t = useTranslations("timeTracking.week");

	if (entries.length === 0) {
		return <Minutes minutes={0} />;
	}

	return (
		<ul className="space-y-1">
			{entries.map((entry) => {
				const duration = formatDurationMinutes(entry.durationMinutes);
				const activity = TIME_ACTIVITY_LABELS[entry.activity];
				const time = entryTimeRange(entry);
				const label = time
					? t("segmentWithTime", { activity, time, duration })
					: t("segment", { activity, duration });
				const share =
					longestEntryMinutes > 0
						? (entry.durationMinutes / longestEntryMinutes) * 100
						: 0;
				return (
					<li key={entry.id}>
						<TimeEntryQuickView entry={entry} side="right">
							<button
								type="button"
								className="flex w-full flex-col items-end gap-1 rounded-sm px-1 py-0.5 text-xs tabular-nums hover:bg-muted focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring motion-safe:transition-colors"
								aria-label={label}
							>
								{duration}
								<span
									aria-hidden="true"
									className="block w-14 max-w-full"
								>
									<span
										data-testid="week-entry-bar"
										className="ml-auto block h-1 min-w-1 rounded-full bg-primary/70"
										style={{ width: `${share}%` }}
									/>
								</span>
							</button>
						</TimeEntryQuickView>
					</li>
				);
			})}
		</ul>
	);
}

/**
 * One project of the week table: its row of day totals and, while its name
 * is expanded, a row under it with the project's entries per day as
 * segments. The detail row names the project only for screen readers, so
 * the visible table never repeats it.
 */
export function WeekProjectRow({
	row,
	dates,
	today,
	longestEntryMinutes,
	onOpenDay,
}: {
	row: WeekTable["rows"][number];
	dates: readonly string[];
	today: string;
	longestEntryMinutes: number;
	onOpenDay: (date: string) => void;
}) {
	const t = useTranslations("timeTracking.week");
	const locale = useLocale();
	const [open, setOpen] = useState(false);
	const detailId = useId();
	const Chevron = open ? ChevronDownIcon : ChevronRightIcon;

	return (
		<>
			<tr className="border-b border-border">
				<th scope="row" className="px-3 py-2.5 text-left font-normal">
					<button
						type="button"
						aria-expanded={open}
						aria-controls={open ? detailId : undefined}
						onClick={() => setOpen((current) => !current)}
						className="inline-flex items-center gap-2 rounded-sm text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
					>
						<Chevron
							aria-hidden="true"
							className="size-4 shrink-0 text-muted-foreground"
						/>
						{row.projectName}
					</button>
				</th>
				{row.cells.map((minutes, index) => {
					const date = dates[index];
					return (
						<td
							key={date}
							className={cn(
								"px-3 py-2.5 text-right tabular-nums",
								todayColumnClass(date, today),
							)}
						>
							{minutes > 0 ? (
								<WeekCellQuickView
									entries={row.cellEntries[index]}
								>
									<button
										type="button"
										className={WEEK_CELL_BUTTON}
										aria-label={t("openCell", {
											duration:
												formatDurationMinutes(minutes),
											project: row.projectName,
											date: longDateLabel(date, locale),
										})}
										onClick={() => onOpenDay(date)}
									>
										{formatDurationMinutes(minutes)}
									</button>
								</WeekCellQuickView>
							) : (
								<Minutes minutes={0} />
							)}
						</td>
					);
				})}
				<td className="px-3 py-2.5 text-right font-semibold tabular-nums">
					{formatDurationMinutes(row.totalMinutes)}
				</td>
			</tr>
			{open ? (
				<tr
					id={detailId}
					className="border-b border-border bg-muted/30"
				>
					<th scope="row">
						<span className="sr-only">
							{t("entriesOf", { project: row.projectName })}
						</span>
					</th>
					{row.cellEntries.map((entries, index) => {
						const date = dates[index];
						return (
							<td
								key={date}
								className={cn(
									"px-2 py-2 text-right align-top",
									todayColumnClass(date, today),
								)}
							>
								<WeekEntrySegments
									entries={entries}
									longestEntryMinutes={longestEntryMinutes}
								/>
							</td>
						);
					})}
					<td />
				</tr>
			) : null}
		</>
	);
}
