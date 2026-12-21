/**
 * My time's view switch: Day, Week and Month each show as selected, a
 * switch only rewrites the URL (no entry is saved, changed or deleted), the
 * month view asks for the caller's own entries over the whole month, and a
 * month is not drawn from the week it replaces while its entries load.
 */

import type { TimeEntry } from "@saas/time-tracking/lib/time-entry-model";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockReplace, mockListEntries, mockExport, mockDownload, search } =
	vi.hoisted(() => ({
		mockReplace: vi.fn(),
		mockExport: vi.fn(),
		mockDownload: vi.fn(),
		mockListEntries: vi.fn(),
		search: { params: new URLSearchParams() },
	}));

// Keys under `timeTracking` keep their sub-namespace (`week.caption`,
// `month.caption`), so the week table and the month calendar are told apart.
vi.mock("next-intl", () => ({
	useTranslations: (namespace = "") => {
		const prefix = namespace.replace(/^timeTracking\.?/, "");
		const t = (key: string, values?: Record<string, unknown>) => {
			const name = prefix ? `${prefix}.${key}` : key;
			return values ? `${name} ${JSON.stringify(values)}` : name;
		};
		t.raw = (key: string) => key;
		t.has = () => false;
		return t;
	},
	useLocale: () => "en",
}));

vi.mock("next/navigation", () => ({
	useRouter: () => ({ replace: mockReplace }),
	usePathname: () => "/app/example-org/time",
	useSearchParams: () => search.params,
}));

function queryOptions(name: string, queryFn: (input: never) => unknown) {
	return {
		queryOptions: (options: { input: never }) => ({
			queryKey: [["timeTracking", name], { input: options.input }],
			queryFn: () => queryFn(options.input),
		}),
	};
}

vi.mock("@saas/projects/lib/markdown-to-document", () => ({
	triggerBlobDownload: mockDownload,
}));
vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		timeTracking: {
			listLoggableProjects: queryOptions("listLoggableProjects", () => ({
				projects: [
					{
						id: "project-a",
						name: "Alpha",
						billingModel: "FIXED_BID",
						startStopRequired: false,
						defaultBillable: true,
					},
				],
				profileTimeZone: "UTC",
			})),
			listEntries: queryOptions("listEntries", mockListEntries),
			exportOwnTimeCsv: { call: mockExport },
			listSuggestions: queryOptions("listSuggestions", () => ({
				suggestions: [],
			})),
		},
	},
}));

vi.mock("@saas/time-tracking/hooks/use-suggestion-run", () => ({
	useSuggestionRun: () => ({ checking: false, notice: null, check: vi.fn() }),
}));
vi.mock("@saas/get-started/components/PageTourButton", () => ({
	PageTourButton: () => null,
}));
vi.mock("@saas/time-tracking/components/TimerSettings", () => ({
	TimerSettings: () => null,
}));
vi.mock("@saas/time-tracking/components/StartTimerButton", () => ({
	StartTimerButton: () => null,
}));
vi.mock("@saas/time-tracking/components/TimeSuggestions", () => ({
	CheckActivityButton: () => null,
	TimeSuggestions: () => null,
}));
vi.mock("@saas/time-tracking/components/DayView", () => ({
	DayView: () => <div data-testid="day-view" />,
}));

import { MyTimePage } from "@saas/time-tracking/components/MyTimePage";

const entry: TimeEntry = {
	id: "entry-1",
	projectId: "project-a",
	projectName: "Alpha",
	workDate: "2026-12-09",
	timezone: "UTC",
	durationMinutes: 90,
	startAt: null,
	stopAt: null,
	activity: "DEVELOPMENT",
	billable: true,
	description: null,
	storyId: null,
	storyIdentifier: null,
	storyTitle: null,
	startStopRequired: false,
	createdAt: "2026-12-09T08:00:00.000Z",
	updatedAt: "2026-12-09T08:00:00.000Z",
};

function renderPage() {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	// A new element on every render: React skips re-rendering the same one.
	const ui = () => (
		<QueryClientProvider client={queryClient}>
			<MyTimePage organizationId="org-1" />
		</QueryClientProvider>
	);
	const view = render(ui());
	return {
		/** Show the URL the page last asked for, as the router would. */
		followUrl() {
			const url: string = mockReplace.mock.lastCall?.[0] ?? "";
			search.params = new URLSearchParams(url.split("?")[1]);
			view.rerender(ui());
		},
	};
}

function viewButton(name: string) {
	return screen.getByRole("button", { name });
}

beforeEach(() => {
	mockReplace.mockReset();
	mockExport
		.mockReset()
		.mockResolvedValue({ filename: "time.csv", csv: "work_date\r\n" });
	mockDownload.mockReset();
	mockListEntries.mockReset();
	mockListEntries.mockResolvedValue({ entries: [entry], totalMinutes: 90 });
	window.localStorage.clear();
	search.params = new URLSearchParams("view=week&date=2026-12-09");
});

describe("MyTimePage views", () => {
	it.each([
		["day", "2026-12-09", "2026-12-09"],
		["week", "2026-12-07", "2026-12-13"],
		["month", "2026-12-01", "2026-12-31"],
	])(
		"exports the displayed %s, not the range fetched for the day strip",
		async (view, from, to) => {
			search.params = new URLSearchParams({ view, date: "2026-12-09" });
			renderPage();
			const button = await screen.findByRole("button", {
				name: "report.exportCsv",
			});
			await waitFor(() => expect(button).toBeEnabled());
			await userEvent.click(button);
			expect(mockExport).toHaveBeenCalledWith({
				organizationId: "org-1",
				from,
				to,
			});
			await waitFor(() =>
				expect(mockDownload).toHaveBeenCalledWith(
					expect.any(Blob),
					"time.csv",
				),
			);
		},
	);

	it("keeps Day and Week and adds Month, with the shown view selected", async () => {
		renderPage();

		await screen.findByRole("table", { name: "week.caption" });
		expect(viewButton("dayView")).toHaveAttribute("aria-pressed", "false");
		expect(viewButton("weekView")).toHaveAttribute("aria-pressed", "true");
		expect(viewButton("monthView")).toHaveAttribute(
			"aria-pressed",
			"false",
		);
	});

	it("switches Week to Month and back, rewriting only the URL", async () => {
		const page = renderPage();
		await screen.findByRole("table", { name: "week.caption" });

		await userEvent.click(viewButton("monthView"));
		expect(mockReplace).toHaveBeenLastCalledWith(
			"/app/example-org/time?view=month&date=2026-12-09",
			{ scroll: false },
		);
		page.followUrl();

		expect(
			await screen.findByRole("table", { name: "month.caption" }),
		).toBeVisible();
		expect(viewButton("monthView")).toHaveAttribute("aria-pressed", "true");
		expect(viewButton("weekView")).toHaveAttribute("aria-pressed", "false");
		expect(
			screen.getByRole("heading", { name: "December 2026" }),
		).toBeVisible();
		expect(screen.getByText("monthTotal")).toBeVisible();

		await userEvent.click(viewButton("weekView"));
		page.followUrl();

		expect(
			await screen.findByRole("table", { name: "week.caption" }),
		).toBeVisible();
		expect(viewButton("weekView")).toHaveAttribute("aria-pressed", "true");
		expect(window.localStorage.getItem("fabric:time-tracking:view")).toBe(
			"week",
		);
	});

	it("asks for the caller's entries over the whole month", async () => {
		search.params = new URLSearchParams("view=month&date=2026-12-09");
		renderPage();

		await screen.findByRole("table", { name: "month.caption" });
		expect(mockListEntries).toHaveBeenCalledWith({
			organizationId: "org-1",
			from: "2026-12-01",
			to: "2026-12-31",
		});
	});

	it("shows the month calendar when the month has no time", async () => {
		mockListEntries.mockResolvedValue({ entries: [], totalMinutes: 0 });
		search.params = new URLSearchParams("view=month&date=2027-02-10");
		renderPage();

		expect(
			await screen.findByRole("table", { name: "month.caption" }),
		).toBeVisible();
		expect(
			screen.getAllByRole("button", { name: /^month\.openEmptyDay / }),
		).toHaveLength(28);
	});

	it("reports a month that failed to load instead of an empty calendar", async () => {
		mockListEntries.mockRejectedValue(new Error("unavailable"));
		search.params = new URLSearchParams("view=month&date=2026-12-09");
		renderPage();

		expect(await screen.findByText("loadFailed")).toBeVisible();
		expect(screen.getByText("monthTotal").parentElement).toHaveTextContent(
			"–",
		);
		expect(viewButton("report.exportCsv")).toBeDisabled();
		expect(
			screen.queryByRole("table", { name: "month.caption" }),
		).toBeNull();
	});

	it("does not draw the month from the previous week's entries while it loads", async () => {
		const page = renderPage();
		await screen.findByRole("table", { name: "week.caption" });
		let finishMonth: (value: unknown) => void = () => {};
		mockListEntries.mockReturnValue(
			new Promise((resolve) => {
				finishMonth = resolve;
			}),
		);

		await userEvent.click(viewButton("monthView"));
		page.followUrl();

		expect(screen.getByRole("status")).toHaveTextContent("loading");
		expect(
			screen.queryByRole("table", { name: "month.caption" }),
		).toBeNull();

		finishMonth({ entries: [], totalMinutes: 0 });
		await waitFor(() =>
			expect(
				screen.getByRole("table", { name: "month.caption" }),
			).toBeVisible(),
		);
	});

	it("waits for the new day when crossing a week boundary", async () => {
		search.params = new URLSearchParams("view=day&date=2026-12-13");
		const page = renderPage();
		await screen.findByTestId("day-view");
		let finishWeek: (value: unknown) => void = () => {};
		mockListEntries.mockReturnValue(
			new Promise((resolve) => {
				finishWeek = resolve;
			}),
		);

		await userEvent.click(viewButton("nextDay"));
		page.followUrl();
		expect(screen.getByRole("status")).toHaveTextContent("loading");
		expect(screen.getByText("dayTotal").parentElement).toHaveTextContent(
			"–",
		);
		expect(viewButton("report.exportCsv")).toBeDisabled();

		finishWeek({
			entries: [{ ...entry, workDate: "2026-12-14" }],
			totalMinutes: 90,
		});
		await screen.findByTestId("day-view");
		expect(screen.getByText("dayTotal").parentElement).toHaveTextContent(
			"1h 30m",
		);
		expect(viewButton("report.exportCsv")).toBeEnabled();
	});

	it("does not offer a day export just because another day of that week has entries", async () => {
		search.params = new URLSearchParams("view=day&date=2026-12-10");
		renderPage();
		await screen.findByTestId("day-view");
		expect(viewButton("report.exportCsv")).toBeDisabled();
	});

	it("steps the month with the arrows, keeping the day where it can", async () => {
		search.params = new URLSearchParams("view=month&date=2026-01-31");
		renderPage();
		await screen.findByRole("table", { name: "month.caption" });

		await userEvent.click(
			screen.getByRole("button", { name: "nextMonth" }),
		);
		expect(mockReplace).toHaveBeenLastCalledWith(
			"/app/example-org/time?view=month&date=2026-02-28",
			{ scroll: false },
		);

		await userEvent.click(
			screen.getByRole("button", { name: "previousMonth" }),
		);
		expect(mockReplace).toHaveBeenLastCalledWith(
			"/app/example-org/time?view=month&date=2025-12-31",
			{ scroll: false },
		);
	});
});
