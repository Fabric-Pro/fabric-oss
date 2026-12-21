/**
 * Deleting an entry from the day view keeps keyboard focus on the page.
 *
 * The edited row and its Delete button leave with the entry, so focus moves
 * to the day's entry list instead of falling to the page body.
 */

import type {
	LoggableProject,
	TimeEntry,
} from "@saas/time-tracking/lib/time-entry-model";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockDelete, mockCreate, mockUpdate } = vi.hoisted(() => ({
	mockDelete: vi.fn(),
	mockCreate: vi.fn(),
	mockUpdate: vi.fn(),
}));

vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		timeTracking: {
			createEntry: { call: mockCreate },
			updateEntry: { call: mockUpdate },
			deleteEntry: { call: mockDelete },
			listEntries: { key: () => [["timeTracking", "listEntries"], {}] },
			listForStory: { key: () => [["timeTracking", "listForStory"], {}] },
			listRecentNotes: {
				key: () => [["timeTracking", "listRecentNotes"], {}],
				queryOptions: (options: { input: unknown }) => ({
					queryKey: [
						["timeTracking", "listRecentNotes"],
						{ input: options.input, type: "query" },
					],
					queryFn: async () => ({ notes: [] }),
				}),
			},
		},
		projects: {
			stories: {
				board: {
					queryOptions: (options: { input: unknown }) => ({
						queryKey: [
							["projects", "stories", "board"],
							{ input: options.input, type: "query" },
						],
						queryFn: async () => ({ statuses: [], stories: [] }),
					}),
				},
			},
		},
	},
}));

vi.mock("sonner", () => ({
	toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));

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

import { DayView } from "@saas/time-tracking/components/DayView";

const project: LoggableProject = {
	id: "project-a",
	name: "Alpha",
	billingModel: "TIME_AND_MATERIALS",
	startStopRequired: false,
	defaultBillable: true,
};

const entry: TimeEntry = {
	id: "entry-1",
	projectId: "project-a",
	projectName: "Alpha",
	workDate: "2026-11-11",
	timezone: "Europe/Berlin",
	durationMinutes: 15,
	startAt: null,
	stopAt: null,
	activity: "DEVELOPMENT",
	billable: true,
	description: null,
	storyId: null,
	storyIdentifier: null,
	storyTitle: null,
	startStopRequired: false,
	createdAt: "2026-11-11T08:00:00.000Z",
	updatedAt: "2026-11-11T08:00:00.000Z",
};

function renderDay(entries: TimeEntry[] = [entry]) {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={queryClient}>
			{children}
		</QueryClientProvider>
	);
	return render(
		<DayView
			organizationId="org-1"
			date="2026-11-11"
			today="2026-11-11"
			weekDates={[
				"2026-11-09",
				"2026-11-10",
				"2026-11-11",
				"2026-11-12",
				"2026-11-13",
				"2026-11-14",
				"2026-11-15",
			]}
			entries={entries}
			projects={[project]}
			timeZone="Europe/Berlin"
			focusToken={0}
			onSelectDate={vi.fn()}
		/>,
		{ wrapper },
	);
}

beforeEach(() => {
	mockDelete.mockReset();
	// Answers after the dialog has closed and handed focus back to its
	// trigger, as a real request does.
	mockDelete.mockImplementation(
		() =>
			new Promise((resolve) => {
				setTimeout(() => resolve({ deleted: true }), 20);
			}),
	);
});

describe("DayView", () => {
	it("shows personal CSV fields in the same order in entry details", async () => {
		renderDay();
		await userEvent.click(
			screen.getByRole("button", { name: /^details / }),
		);
		const panel = await screen.findByTestId("time-entry-quick-view");
		expect(
			Array.from(
				panel.querySelectorAll("dt"),
				(cell) => cell.textContent,
			),
		).toEqual(["date", "project", "activity", "duration", "billing"]);
	});

	it("reveals an off-screen selected day without scrolling the page", () => {
		// Layout is measured in Chromium separately; here exercise the
		// horizontal adjustment with the strip and a card 104px past it.
		const measure = vi
			.spyOn(HTMLElement.prototype, "getBoundingClientRect")
			.mockImplementation(function (this: HTMLElement) {
				if (
					this.querySelector(
						":scope > [data-onboarding-target='time-day-strip']",
					)
				) {
					return new DOMRect(16, 0, 288, 50);
				}
				if (
					this.matches(
						"[data-onboarding-target='time-day-strip'] > button[aria-pressed=true]",
					)
				) {
					return new DOMRect(328, 0, 80, 50);
				}
				return new DOMRect(0, 0, 0, 0);
			});
		try {
			renderDay();
			const container = document.querySelector(
				"[data-onboarding-target='time-day-strip']",
			)?.parentElement;
			expect(container?.scrollLeft).toBe(104);
			expect(document.documentElement.scrollTop).toBe(0);
		} finally {
			measure.mockRestore();
		}
	});

	it("moves focus to the day's entry list once an entry is deleted", async () => {
		const user = userEvent.setup();
		renderDay();

		await user.click(screen.getByRole("button", { name: /^edit / }));
		await user.click(screen.getByRole("button", { name: "action" }));
		const dialog = await screen.findByRole("alertdialog");
		within(dialog).getByRole("button", { name: "confirm" }).focus();
		await user.keyboard("{Enter}");

		const list = screen.getByRole("region", { name: /^entriesFor / });
		await waitFor(() => expect(list).toHaveFocus());
		expect(mockDelete).toHaveBeenCalledWith({ entryId: "entry-1" });
	});
});

/** An entry's summary button inside the day's entry list. */
function entryButton(name: RegExp) {
	return within(
		screen.getByRole("region", { name: /^entriesFor / }),
	).getByRole("button", { name });
}

describe("entry quick view", () => {
	const longNote =
		"Paired on the export.\nThen wrote the retry tests and fixed the flaky timeout in the CSV writer.";
	const detailed: TimeEntry = {
		...entry,
		id: "entry-2",
		durationMinutes: 90,
		startAt: "2026-11-11T08:00:00.000Z",
		stopAt: "2026-11-11T09:30:00.000Z",
		activity: "CODE_REVIEW",
		billable: false,
		description: longNote,
		storyId: "story-1",
		storyIdentifier: "F-12",
		storyTitle: "Invoice export",
		createdAt: "2026-11-11T09:00:00.000Z",
	};

	it("opens on click with that entry's full note and saved details only", async () => {
		const user = userEvent.setup();
		renderDay([entry, detailed]);

		await user.click(entryButton(/^details .*Code review/));

		const card = await screen.findByTestId("time-entry-quick-view");
		expect(card.querySelector(".whitespace-pre-wrap")?.textContent).toBe(
			longNote,
		);
		expect(card).toHaveTextContent("F-12 Invoice export");
		expect(card).toHaveTextContent("09:00 – 10:30");
		expect(card).toHaveTextContent("1h 30m");
		expect(card).toHaveTextContent("nonBillable");
		expect(card).not.toHaveTextContent("Development");
	});

	it("keeps a multiline note to one truncated line in the entry's row", () => {
		renderDay([detailed]);

		const row = entryButton(/^details .*Code review/);
		const note = within(row).getByText((_, element) => {
			return element?.textContent === longNote;
		});
		expect(note).toHaveClass("block", "truncate");
		expect(note).not.toHaveClass("whitespace-pre-wrap");
	});

	it("leaves out a missing work item, start/stop and note", async () => {
		const user = userEvent.setup();
		renderDay();

		await user.click(entryButton(/^details .*Development/));

		const card = await screen.findByTestId("time-entry-quick-view");
		expect(card).toHaveTextContent("duration");
		expect(card).not.toHaveTextContent("note");
		expect(card).not.toHaveTextContent("workItem");
		expect(card).not.toHaveTextContent("time");
		expect(card).not.toHaveTextContent("null");
		expect(card).not.toHaveTextContent("undefined");
	});

	it("opens from the keyboard, takes focus, and returns it on Escape without saving anything", async () => {
		const user = userEvent.setup();
		renderDay([detailed]);

		const trigger = entryButton(/^details .*Code review/);
		trigger.focus();
		await user.keyboard("{Enter}");

		const card = await screen.findByTestId("time-entry-quick-view");
		await waitFor(() => expect(card).toHaveFocus());
		expect(card).toHaveTextContent("Then wrote the retry tests");

		await user.keyboard("{Escape}");
		await waitFor(() =>
			expect(
				screen.queryByTestId("time-entry-quick-view"),
			).not.toBeInTheDocument(),
		);
		expect(trigger).toHaveFocus();
		expect(mockCreate).not.toHaveBeenCalled();
		expect(mockUpdate).not.toHaveBeenCalled();
		expect(mockDelete).not.toHaveBeenCalled();
	});

	it("opens when the mouse rests on the entry, and a click keeps it open", async () => {
		const user = userEvent.setup();
		renderDay([detailed]);

		const trigger = entryButton(/^details .*Code review/);
		await user.hover(trigger);
		const card = await screen.findByTestId("time-entry-quick-view");
		expect(card).toHaveTextContent("Invoice export");
		expect(trigger).not.toHaveFocus();

		await user.click(trigger);
		expect(screen.getByTestId("time-entry-quick-view")).toBeInTheDocument();
	});

	it("returns focus to the entry on Escape after a click pins a panel the mouse opened", async () => {
		const user = userEvent.setup();
		renderDay([detailed]);

		const trigger = entryButton(/^details .*Code review/);
		await user.hover(trigger);
		const card = await screen.findByTestId("time-entry-quick-view");
		await user.click(trigger);
		await waitFor(() => expect(card).toHaveFocus());

		await user.keyboard("{Escape}");
		await waitFor(() =>
			expect(
				screen.queryByTestId("time-entry-quick-view"),
			).not.toBeInTheDocument(),
		);
		expect(trigger).toHaveFocus();
	});

	it("leaves focus on what was clicked when a click elsewhere closes a pinned panel", async () => {
		const user = userEvent.setup();
		renderDay([detailed]);

		const trigger = entryButton(/^details .*Code review/);
		await user.click(trigger);
		await screen.findByTestId("time-entry-quick-view");

		await user.click(document.body);
		await waitFor(() =>
			expect(
				screen.queryByTestId("time-entry-quick-view"),
			).not.toBeInTheDocument(),
		);
		expect(trigger).not.toHaveFocus();
	});

	it("leaves focus where it was when the mouse opens and closes the quick view", async () => {
		const user = userEvent.setup();
		renderDay([detailed]);

		const edit = screen.getByRole("button", { name: /^edit / });
		edit.focus();
		const trigger = entryButton(/^details .*Code review/);
		await user.hover(trigger);
		await screen.findByTestId("time-entry-quick-view");
		expect(edit).toHaveFocus();

		await user.unhover(trigger);
		await waitFor(() =>
			expect(
				screen.queryByTestId("time-entry-quick-view"),
			).not.toBeInTheDocument(),
		);
		expect(edit).toHaveFocus();
	});
});
