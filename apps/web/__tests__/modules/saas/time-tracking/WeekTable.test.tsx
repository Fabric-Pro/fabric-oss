/**
 * The week table opens a day from its header and from any filled cell, says
 * "today" in words rather than only by tint, and expands a project row into
 * its entries as segments.
 */

import { WeekTable } from "@saas/time-tracking/components/WeekTable";
import {
	buildWeekTable,
	type TimeEntry,
} from "@saas/time-tracking/lib/time-entry-model";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

const entry: TimeEntry = {
	id: "entry-1",
	projectId: "project-a",
	projectName: "Alpha",
	workDate: "2026-11-10",
	timezone: "Europe/Berlin",
	durationMinutes: 150,
	startAt: null,
	stopAt: null,
	activity: "DEVELOPMENT",
	billable: true,
	description: null,
	storyId: null,
	storyIdentifier: null,
	storyTitle: null,
	startStopRequired: false,
	createdAt: "2026-11-10T08:00:00.000Z",
	updatedAt: "2026-11-10T08:00:00.000Z",
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("WeekTable", () => {
	it("opens the day of a filled cell and of a day header", async () => {
		const onOpenDay = vi.fn();
		render(
			<WeekTable
				table={buildWeekTable([entry], "2026-11-09")}
				today="2026-11-11"
				onOpenDay={onOpenDay}
			/>,
		);

		await userEvent.click(screen.getByRole("button", { name: /openCell/ }));
		expect(onOpenDay).toHaveBeenLastCalledWith("2026-11-10");

		const headers = screen.getAllByRole("columnheader");
		// Project, seven days, Total.
		expect(headers).toHaveLength(9);
		await userEvent.click(
			headers[7].querySelector("button") ?? document.body,
		);
		expect(onOpenDay).toHaveBeenLastCalledWith("2026-11-15");
	});

	it("labels today's column in text", () => {
		render(
			<WeekTable
				table={buildWeekTable([entry], "2026-11-09")}
				today="2026-11-11"
				onOpenDay={vi.fn()}
			/>,
		);

		const headers = screen.getAllByRole("columnheader");
		expect(headers[3]).toHaveTextContent("today");
		expect(headers[2]).not.toHaveTextContent("today");
	});

	it("shows row and column totals", () => {
		render(
			<WeekTable
				table={buildWeekTable([entry], "2026-11-09")}
				today="2026-11-11"
				onOpenDay={vi.fn()}
			/>,
		);

		const row = screen.getByRole("row", { name: /Alpha/ });
		expect(row).toHaveTextContent("2h 30m");
		const footer = screen.getAllByRole("row").at(-1);
		expect(footer).toHaveTextContent(/total/i);
		expect(footer).toHaveTextContent("2h 30m");
	});

	it("shows only the hovered cell's entries with their full notes, and a click still opens the day", async () => {
		const user = userEvent.setup();
		const onOpenDay = vi.fn();
		const other: TimeEntry = {
			...entry,
			id: "entry-2",
			workDate: "2026-11-12",
			durationMinutes: 30,
			activity: "CODE_REVIEW",
			description: "Reviewed the invoice export",
		};
		render(
			<WeekTable
				table={buildWeekTable(
					[
						{
							...entry,
							description:
								"\nBuilt the export\nThen paired on review",
						},
						other,
					],
					"2026-11-09",
				)}
				today="2026-11-11"
				onOpenDay={onOpenDay}
			/>,
		);

		const [mondayCell] = screen.getAllByRole("button", {
			name: /openCell/,
		});
		await user.hover(mondayCell);

		const card = await screen.findByTestId("week-cell-quick-view");
		const note = within(card).getByText(/Then paired on review/);
		expect(note.textContent).toBe(
			"\nBuilt the export\nThen paired on review",
		);
		expect(note).toHaveClass("whitespace-pre-wrap");
		expect(card).toHaveTextContent("Development");
		expect(card).toHaveTextContent("openDay");
		expect(card).not.toHaveTextContent("Reviewed the invoice export");

		await user.click(mondayCell);
		expect(onOpenDay).toHaveBeenCalledWith("2026-11-10");
	});

	it("lists at most three entries of a busy cell and counts the rest", async () => {
		const busy = Array.from({ length: 5 }, (_, index) => ({
			...entry,
			id: `entry-${index}`,
			durationMinutes: 30,
			description: `Task ${index + 1}`,
		}));
		render(
			<WeekTable
				table={buildWeekTable(busy, "2026-11-09")}
				today="2026-11-11"
				onOpenDay={vi.fn()}
			/>,
		);

		act(() => screen.getByRole("button", { name: /openCell/ }).focus());

		const card = await screen.findByTestId("week-cell-quick-view");
		expect(card).toHaveTextContent("Task 3");
		expect(card).not.toHaveTextContent("Task 4");
		expect(card).toHaveTextContent("moreEntries");
	});

	it("leaves the card out on a device that cannot hover, and a tap still opens the day", async () => {
		const touchOnly = (query: string): MediaQueryList => ({
			matches: query === "(hover: none)",
			media: query,
			onchange: null,
			addListener: vi.fn(),
			removeListener: vi.fn(),
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
			dispatchEvent: vi.fn(),
		});
		const suiteMatchMedia = window.matchMedia;
		window.matchMedia = vi.fn(touchOnly);
		try {
			const user = userEvent.setup();
			const onOpenDay = vi.fn();
			render(
				<WeekTable
					table={buildWeekTable(
						[{ ...entry, description: "Built the export" }],
						"2026-11-09",
					)}
					today="2026-11-11"
					onOpenDay={onOpenDay}
				/>,
			);

			const cell = screen.getByRole("button", { name: /openCell/ });
			act(() => cell.focus());
			await user.hover(cell);
			await act(() => wait(400));

			expect(screen.queryByTestId("week-cell-quick-view")).toBeNull();
			expect(cell).toHaveAccessibleDescription(/summary/);
			await user.click(cell);
			expect(onOpenDay).toHaveBeenCalledWith("2026-11-10");
		} finally {
			window.matchMedia = suiteMatchMedia;
		}
	});

	it("opens a cell's quick view on keyboard focus", async () => {
		render(
			<WeekTable
				table={buildWeekTable(
					[{ ...entry, description: "Built the export" }],
					"2026-11-09",
				)}
				today="2026-11-11"
				onOpenDay={vi.fn()}
			/>,
		);

		act(() => screen.getByRole("button", { name: /openCell/ }).focus());

		expect(
			await screen.findByTestId("week-cell-quick-view"),
		).toHaveTextContent("Built the export");
	});

	it("expands a project into its entries per day, in day order, with bars sized by time", async () => {
		const user = userEvent.setup();
		const onOpenDay = vi.fn();
		const untimed: TimeEntry = {
			...entry,
			id: "entry-untimed",
			durationMinutes: 30,
			activity: "CODE_REVIEW",
			createdAt: "2026-11-10T07:00:00.000Z",
		};
		const timed: TimeEntry = {
			...entry,
			id: "entry-timed",
			durationMinutes: 60,
			startAt: "2026-11-10T08:00:00.000Z",
			stopAt: "2026-11-10T09:00:00.000Z",
			createdAt: "2026-11-10T12:00:00.000Z",
		};
		render(
			<WeekTable
				table={buildWeekTable([untimed, timed], "2026-11-09")}
				today="2026-11-11"
				onOpenDay={onOpenDay}
			/>,
		);

		const toggle = screen.getByRole("button", { name: "Alpha" });
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		expect(toggle).not.toHaveAttribute("aria-controls");
		// Header, Alpha, footer.
		expect(screen.getAllByRole("row")).toHaveLength(3);

		await user.click(toggle);

		expect(toggle).toHaveAttribute("aria-expanded", "true");
		// Header, Alpha, its detail row, footer.
		const detail = screen.getAllByRole("row")[2];
		const detailId = detail.getAttribute("id") ?? "";
		expect(detailId).not.toBe("");
		expect(toggle).toHaveAttribute("aria-controls", detailId);
		expect(within(detail).getByRole("rowheader")).toHaveTextContent(
			"entriesOf",
		);
		expect(detail).not.toHaveTextContent("Alpha");
		expect(screen.getByRole("row", { name: /Alpha/ })).not.toBe(detail);

		// Monday to Sunday, then the empty total column.
		const cells = within(detail).getAllByRole("cell");
		expect(cells).toHaveLength(8);
		expect(within(cells[0]).queryAllByRole("button")).toHaveLength(0);
		const segments = within(cells[1]).getAllByRole("button", {
			name: /^segment/,
		});
		expect(
			segments.map((segment) => segment.getAttribute("aria-label")),
		).toEqual(["segmentWithTime", "segment"]);
		const bars = within(cells[1]).getAllByTestId("week-entry-bar");
		expect(bars[0]).toHaveStyle({ width: "100%" });
		expect(bars[1]).toHaveStyle({ width: "50%" });

		await user.click(screen.getByRole("button", { name: /openCell/ }));
		expect(onOpenDay).toHaveBeenCalledWith("2026-11-10");

		await user.click(segments[0]);
		const card = await screen.findByTestId("time-entry-quick-view");
		expect(card).toHaveTextContent("09:00 – 10:00");
		expect(card).toHaveTextContent("Development");
		await user.keyboard("{Escape}");

		await user.click(toggle);
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		expect(toggle).not.toHaveAttribute("aria-controls");
		expect(document.getElementById(detailId)).toBeNull();
	});

	it("opens a segment's quick view from the keyboard and returns focus on Escape", async () => {
		const user = userEvent.setup();
		render(
			<WeekTable
				table={buildWeekTable(
					[{ ...entry, description: "Built the export" }],
					"2026-11-09",
				)}
				today="2026-11-11"
				onOpenDay={vi.fn()}
			/>,
		);
		await user.click(screen.getByRole("button", { name: "Alpha" }));

		const segment = screen.getByRole("button", { name: /^segment/ });
		act(() => segment.focus());
		await user.keyboard("{Enter}");

		const card = await screen.findByTestId("time-entry-quick-view");
		await waitFor(() => expect(card).toHaveFocus());
		expect(card).toHaveTextContent("Built the export");

		await user.keyboard("{Escape}");
		await waitFor(() =>
			expect(
				screen.queryByTestId("time-entry-quick-view"),
			).not.toBeInTheDocument(),
		);
		expect(segment).toHaveFocus();
	});

	it("opens a segment's quick view when the mouse rests on it", async () => {
		const user = userEvent.setup();
		render(
			<WeekTable
				table={buildWeekTable(
					[{ ...entry, description: "Built the export" }],
					"2026-11-09",
				)}
				today="2026-11-11"
				onOpenDay={vi.fn()}
			/>,
		);
		await user.click(screen.getByRole("button", { name: "Alpha" }));

		const segment = screen.getByRole("button", { name: /^segment/ });
		await user.hover(segment);

		expect(
			await screen.findByTestId("time-entry-quick-view"),
		).toHaveTextContent("Built the export");
		expect(segment).not.toHaveFocus();
	});
});
