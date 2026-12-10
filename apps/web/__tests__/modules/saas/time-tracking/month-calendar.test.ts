/**
 * The My time month calendar: every date of the month in Monday-to-Sunday
 * weeks, four to six of them, with only the month's own time counted; and
 * the month step that keeps the day of the month where it can.
 */

import { buildMonthWeeks } from "@saas/time-tracking/lib/month-calendar";
import { shiftDateByMonths } from "@saas/time-tracking/lib/report-month";
import { describe, expect, it } from "vitest";

function entry(
	workDate: string,
	durationMinutes: number,
	projectId = "project-a",
	projectName = "Alpha",
) {
	return { workDate, durationMinutes, projectId, projectName };
}

function monthDates(date: string) {
	return buildMonthWeeks([], date)
		.flat()
		.filter((day) => day.inMonth)
		.map((day) => day.date);
}

describe("buildMonthWeeks", () => {
	it("represents every date of a leap-year February, February 29 included", () => {
		const weeks = buildMonthWeeks([], "2028-02-10");

		const dates = monthDates("2028-02-10");
		expect(dates).toHaveLength(29);
		expect(dates[0]).toBe("2028-02-01");
		expect(dates.at(-1)).toBe("2028-02-29");
		// February 1, 2028 is a Tuesday: Monday January 31 opens the grid.
		expect(weeks[0][0]).toMatchObject({
			date: "2028-01-31",
			inMonth: false,
		});
		expect(weeks).toHaveLength(5);
	});

	it("fits a common February that starts on a Monday into exactly four weeks", () => {
		const weeks = buildMonthWeeks([], "2027-02-01");

		expect(monthDates("2027-02-01")).toHaveLength(28);
		expect(weeks).toHaveLength(4);
		expect(weeks.flat().every((day) => day.inMonth)).toBe(true);
	});

	it("needs six weeks for a 31-day month that starts on a Sunday", () => {
		const weeks = buildMonthWeeks([], "2026-03-15");

		expect(monthDates("2026-03-15")).toHaveLength(31);
		expect(weeks).toHaveLength(6);
		expect(weeks[0][6]).toMatchObject({
			date: "2026-03-01",
			inMonth: true,
		});
		expect(weeks[5][0]).toMatchObject({
			date: "2026-03-30",
			inMonth: true,
		});
		expect(weeks[5][6]).toMatchObject({
			date: "2026-04-05",
			inMonth: false,
		});
		for (const week of weeks) {
			expect(week).toHaveLength(7);
		}
	});

	it("keeps every date of an empty month, with no time on any day", () => {
		const days = buildMonthWeeks([], "2026-12-09").flat();

		expect(monthDates("2026-12-09")).toHaveLength(31);
		for (const day of days) {
			expect(day.totalMinutes).toBe(0);
			expect(day.projects).toEqual([]);
		}
	});

	it("totals each day by project, most time first", () => {
		const days = buildMonthWeeks(
			[
				entry("2026-12-09", 30),
				entry("2026-12-09", 45),
				entry("2026-12-09", 120, "project-b", "Beta"),
				entry("2026-12-10", 60),
			],
			"2026-12-09",
		).flat();

		const day = days.find((candidate) => candidate.date === "2026-12-09");
		expect(day?.totalMinutes).toBe(195);
		expect(day?.projects).toEqual([
			{ projectId: "project-b", projectName: "Beta", minutes: 120 },
			{ projectId: "project-a", projectName: "Alpha", minutes: 75 },
		]);
	});

	it("puts no time on the neighbouring months' days that fill a week", () => {
		const weeks = buildMonthWeeks(
			[entry("2026-11-30", 60), entry("2026-12-01", 30)],
			"2026-12-09",
		);

		expect(weeks[0][0]).toMatchObject({
			date: "2026-11-30",
			inMonth: false,
			totalMinutes: 0,
		});
		expect(weeks[0][1]).toMatchObject({
			date: "2026-12-01",
			inMonth: true,
			totalMinutes: 30,
		});
	});
});

describe("shiftDateByMonths", () => {
	it("keeps the day of the month", () => {
		expect(shiftDateByMonths("2026-12-15", 1)).toBe("2027-01-15");
		expect(shiftDateByMonths("2026-01-10", -1)).toBe("2025-12-10");
	});

	it("takes the last day of a shorter month", () => {
		expect(shiftDateByMonths("2026-01-31", 1)).toBe("2026-02-28");
		expect(shiftDateByMonths("2028-01-31", 1)).toBe("2028-02-29");
		expect(shiftDateByMonths("2026-03-31", -1)).toBe("2026-02-28");
	});

	it("keeps the clamped day on the next step", () => {
		// January 31 → February 28 → March 28: the day is not restored.
		expect(shiftDateByMonths(shiftDateByMonths("2026-01-31", 1), 1)).toBe(
			"2026-03-28",
		);
	});
});
