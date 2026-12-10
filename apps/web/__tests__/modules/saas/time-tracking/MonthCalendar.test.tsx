/**
 * The month calendar shows each day of the month with its total and its
 * biggest projects, opens a day when selected, says "today" and "time to
 * confirm" in words, and keeps the neighbouring months' days muted and
 * without time.
 */

import { MonthCalendar } from "@saas/time-tracking/components/MonthCalendar";
import { buildMonthWeeks } from "@saas/time-tracking/lib/month-calendar";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

// Echo interpolation values so the day labels are assertable.
vi.mock("next-intl", () => ({
	useTranslations: () => {
		const t = (key: string, values?: Record<string, unknown>) =>
			values ? `${key} ${JSON.stringify(values)}` : key;
		t.raw = (key: string) => key;
		t.has = () => false;
		return t;
	},
	useLocale: () => "en",
}));

function entry(
	workDate: string,
	durationMinutes: number,
	projectId: string,
	projectName: string,
) {
	return { workDate, durationMinutes, projectId, projectName };
}

function dayButton(name: RegExp) {
	return screen.getByRole("button", { name });
}

describe("MonthCalendar", () => {
	it("shows a day's total and two biggest projects, and counts the rest", () => {
		render(
			<MonthCalendar
				weeks={buildMonthWeeks(
					[
						entry("2026-12-09", 120, "a", "Alpha"),
						entry("2026-12-09", 60, "b", "Beta"),
						entry("2026-12-09", 30, "c", "Gamma"),
						entry("2026-12-09", 15, "d", "Delta"),
					],
					"2026-12-09",
				)}
				today="2026-12-01"
				onOpenDay={vi.fn()}
			/>,
		);

		const day = dayButton(/December 9, 2026/);
		expect(day).toHaveAccessibleName(/"duration":"3h 45m"/);
		expect(day).toHaveTextContent("3h 45m");
		expect(day).toHaveTextContent("Alpha");
		expect(day).toHaveTextContent("Beta");
		expect(day).not.toHaveTextContent("Gamma");
		expect(day).toHaveTextContent('moreProjects {"count":2}');
		// Screen readers hear what the day shows, projects included.
		expect(day).toHaveAccessibleName(
			/ · Alpha 2h · Beta 1h · moreProjects \{"count":2\}$/,
		);
	});

	it("opens the selected day", async () => {
		const onOpenDay = vi.fn();
		render(
			<MonthCalendar
				weeks={buildMonthWeeks([], "2026-12-09")}
				today="2026-12-09"
				onOpenDay={onOpenDay}
			/>,
		);

		await userEvent.click(dayButton(/December 24, 2026/));

		expect(onOpenDay).toHaveBeenCalledWith("2026-12-24");
	});

	it("renders every day of an empty month as an empty day", () => {
		render(
			<MonthCalendar
				weeks={buildMonthWeeks([], "2026-12-09")}
				today="2026-12-09"
				onOpenDay={vi.fn()}
			/>,
		);

		const days = screen.getAllByRole("button");
		expect(days).toHaveLength(31);
		for (const day of days) {
			expect(day).toHaveAccessibleName(/^openEmptyDay /);
		}
	});

	it("says today and time to confirm in words", () => {
		render(
			<MonthCalendar
				weeks={buildMonthWeeks([], "2026-12-09")}
				today="2026-12-09"
				suggestedDates={new Set(["2026-12-07"])}
				onOpenDay={vi.fn()}
			/>,
		);

		expect(dayButton(/December 9, 2026/)).toHaveAccessibleName(/ · today$/);
		expect(dayButton(/December 7, 2026/)).toHaveAccessibleName(
			/ · dayHasSuggestions$/,
		);
		expect(dayButton(/December 8, 2026/)).not.toHaveAccessibleName(
			/today|dayHasSuggestions/,
		);
	});

	it("labels the weekdays Monday first and mutes the neighbouring months' days", () => {
		render(
			<MonthCalendar
				weeks={buildMonthWeeks(
					[entry("2026-11-30", 60, "a", "Alpha")],
					"2026-12-09",
				)}
				today="2026-12-09"
				onOpenDay={vi.fn()}
			/>,
		);

		const headers = screen.getAllByRole("columnheader");
		expect(headers.map((header) => header.textContent)).toEqual([
			"Mon",
			"Tue",
			"Wed",
			"Thu",
			"Fri",
			"Sat",
			"Sun",
		]);
		// Monday November 30 fills the first week: no button, no time.
		const firstCell = screen.getAllByRole("cell")[0];
		expect(firstCell).toHaveTextContent(/^30$/);
		expect(within(firstCell).queryByRole("button")).toBeNull();
	});
});
