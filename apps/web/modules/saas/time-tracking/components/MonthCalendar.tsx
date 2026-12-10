"use client";

import { formatDurationMinutes } from "@repo/utils/time-tracking";
import { cn } from "@ui/lib";
import { useLocale, useTranslations } from "next-intl";
import {
	dayOfMonthLabel,
	longDateLabel,
	weekdayLabel,
} from "../lib/date-labels";
import type { MonthDay } from "../lib/month-calendar";
import { todayColumnClass } from "./WeekProjectRow";

/** Projects named in a day before the rest are counted. */
const PROJECTS_SHOWN = 2;

/**
 * One month of the caller's time, Monday to Sunday as the week view runs.
 * Each day of the month shows its total and its biggest projects, and is a
 * button that opens that day. Today is tinted and says "today" in words; a
 * day with suggested time waiting carries a quiet dot, named for screen
 * readers. The neighbouring months' days only fill the weeks: they are muted
 * and show no time, so a month always reads as its own dates.
 */
export function MonthCalendar({
	weeks,
	today,
	suggestedDates,
	onOpenDay,
}: {
	weeks: MonthDay[][];
	today: string;
	/** Work dates with suggestions waiting to be confirmed. */
	suggestedDates?: ReadonlySet<string>;
	onOpenDay: (date: string) => void;
}) {
	const t = useTranslations("timeTracking.month");
	const locale = useLocale();

	return (
		<div
			className="overflow-x-auto rounded-lg border border-border bg-card"
			data-onboarding-target="time-month-calendar"
		>
			<table className="w-full min-w-[720px] table-fixed text-sm">
				<caption className="sr-only">{t("caption")}</caption>
				<thead className="border-b border-border bg-muted/50">
					<tr>
						{weeks[0].map((day) => (
							<th
								key={day.date}
								scope="col"
								className="h-9 px-2 text-left font-semibold text-muted-foreground text-xs"
							>
								{weekdayLabel(day.date, locale)}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{weeks.map((week) => (
						<tr
							key={week[0].date}
							className="border-b border-border last:border-b-0"
						>
							{week.map((day) => (
								<td
									key={day.date}
									className={cn(
										"h-24 border-r border-border p-1 align-top last:border-r-0",
										day.inMonth
											? todayColumnClass(day.date, today)
											: "bg-muted/40",
									)}
								>
									{day.inMonth ? (
										<MonthDayButton
											day={day}
											isToday={day.date === today}
											hasSuggestions={
												suggestedDates?.has(day.date) ??
												false
											}
											onOpen={() => onOpenDay(day.date)}
										/>
									) : (
										<span className="block p-1 text-muted-foreground text-xs tabular-nums">
											{dayOfMonthLabel(day.date, locale)}
										</span>
									)}
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

function MonthDayButton({
	day,
	isToday,
	hasSuggestions,
	onOpen,
}: {
	day: MonthDay;
	isToday: boolean;
	hasSuggestions: boolean;
	onOpen: () => void;
}) {
	const t = useTranslations("timeTracking.month");
	const tSuggestions = useTranslations("timeTracking.suggestions");
	const locale = useLocale();
	const date = longDateLabel(day.date, locale);
	const shown = day.projects.slice(0, PROJECTS_SHOWN);
	const hidden = day.projects.length - shown.length;
	// The name says what the day shows: its projects too, not only the total.
	const label = [
		day.totalMinutes > 0
			? t("openDay", {
					date,
					duration: formatDurationMinutes(day.totalMinutes),
				})
			: t("openEmptyDay", { date }),
		...shown.map(
			(project) =>
				`${project.projectName} ${formatDurationMinutes(project.minutes)}`,
		),
		hidden > 0 ? t("moreProjects", { count: hidden }) : null,
		isToday ? t("today") : null,
		hasSuggestions ? tSuggestions("dayHasSuggestions") : null,
	]
		.filter((part): part is string => part !== null)
		.join(" · ");

	return (
		<button
			type="button"
			onClick={onOpen}
			aria-label={label}
			className="flex size-full min-h-[5.5rem] flex-col gap-0.5 rounded-sm p-1 text-left hover:bg-accent/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring motion-safe:transition-colors"
		>
			<span className="flex items-center gap-1.5 text-xs">
				<span
					className={cn(
						"tabular-nums",
						isToday
							? "rounded-full bg-primary px-1.5 font-semibold text-primary-foreground"
							: "text-muted-foreground",
					)}
				>
					{dayOfMonthLabel(day.date, locale)}
				</span>
				{isToday ? (
					<span className="text-muted-foreground">{t("today")}</span>
				) : null}
				{hasSuggestions ? (
					<span className="inline-block size-1.5 rounded-full bg-primary" />
				) : null}
			</span>
			{day.totalMinutes > 0 ? (
				<span className="font-semibold tabular-nums">
					{formatDurationMinutes(day.totalMinutes)}
				</span>
			) : null}
			{shown.map((project) => (
				<span
					key={project.projectId}
					className="flex min-w-0 gap-1 text-muted-foreground text-xs"
				>
					<span className="truncate">{project.projectName}</span>
					<span className="shrink-0 tabular-nums">
						{formatDurationMinutes(project.minutes)}
					</span>
				</span>
			))}
			{hidden > 0 ? (
				<span className="text-muted-foreground text-xs">
					{t("moreProjects", { count: hidden })}
				</span>
			) : null}
		</button>
	);
}
