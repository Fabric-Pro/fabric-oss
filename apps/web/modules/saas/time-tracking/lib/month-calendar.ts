/**
 * The My time month calendar: every date of one month in Monday-to-Sunday
 * weeks, as the week view counts them, with the caller's confirmed minutes
 * per day and per project. Days of the neighbouring months fill the first
 * and last week and carry no time: only the month's own entries are loaded.
 */

import {
	addDays,
	inclusiveDaySpan,
	weekRange,
} from "@repo/utils/time-tracking";
import { monthRange } from "./report-month";
import type { TimeEntry } from "./time-entry-model";

interface MonthDayProject {
	projectId: string;
	projectName: string;
	minutes: number;
}

export interface MonthDay {
	date: string;
	/** False for the neighbouring months' days that fill a week. */
	inMonth: boolean;
	totalMinutes: number;
	/** The day's projects, most time first. */
	projects: MonthDayProject[];
}

type MonthEntry = Pick<
	TimeEntry,
	"workDate" | "durationMinutes" | "projectId" | "projectName"
>;

/** The month that contains `date`, as four to six weeks of seven days. */
export function buildMonthWeeks(
	entries: readonly MonthEntry[],
	date: string,
): MonthDay[][] {
	const month = monthRange(date);
	const inMonth = (day: string) => day >= month.from && day <= month.to;

	const projectsByDate = new Map<string, Map<string, MonthDayProject>>();
	for (const entry of entries) {
		if (!inMonth(entry.workDate)) {
			continue;
		}
		const projects =
			projectsByDate.get(entry.workDate) ??
			new Map<string, MonthDayProject>();
		projectsByDate.set(entry.workDate, projects);
		const project = projects.get(entry.projectId);
		if (project) {
			project.minutes += entry.durationMinutes;
		} else {
			projects.set(entry.projectId, {
				projectId: entry.projectId,
				projectName: entry.projectName,
				minutes: entry.durationMinutes,
			});
		}
	}

	const first = weekRange(month.from).from;
	const last = weekRange(month.to).to;
	const days = Array.from(
		{ length: inclusiveDaySpan(first, last) },
		(_, index): MonthDay => {
			const day = addDays(first, index);
			const projects = [
				...(projectsByDate.get(day)?.values() ?? []),
			].sort(
				(a, b) =>
					b.minutes - a.minutes ||
					a.projectName.localeCompare(b.projectName),
			);
			return {
				date: day,
				inMonth: inMonth(day),
				totalMinutes: projects.reduce(
					(sum, project) => sum + project.minutes,
					0,
				),
				projects,
			};
		},
	);

	const weeks: MonthDay[][] = [];
	for (let index = 0; index < days.length; index += 7) {
		weeks.push(days.slice(index, index + 7));
	}
	return weeks;
}
