/**
 * A report's entry rows open the same quick view as My time: whose entry it
 * is and every saved detail, the full note with its line breaks, and only
 * the entry that was selected.
 */

import { TimeReportTable } from "@saas/time-tracking/components/TimeReportTable";
import {
	buildReportTable,
	type TimeReport,
	type TimeReportRow,
} from "@saas/time-tracking/lib/report-table";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

function row(overrides: Partial<TimeReportRow>): TimeReportRow {
	return {
		id: "entry-1",
		workDate: "2026-11-02",
		timezone: "UTC",
		projectId: "project-a",
		projectName: "Alpha",
		billingModel: "TIME_AND_MATERIALS",
		userId: "user-1",
		userName: "Member A",
		activity: "DEVELOPMENT",
		billable: true,
		durationMinutes: 120,
		description: "Built the export\nThen paired on review",
		storyId: "story-1",
		storyIdentifier: "F-12",
		storyTitle: "Invoice export",
		startAt: "2026-11-02T09:00:00.000Z",
		stopAt: "2026-11-02T11:00:00.000Z",
		...overrides,
	};
}

const report: TimeReport = {
	rows: [
		row({}),
		row({
			id: "entry-2",
			userId: "user-2",
			userName: "Member B",
			activity: "TESTING",
			billable: false,
			durationMinutes: 30,
			description: null,
			storyId: null,
			storyIdentifier: null,
			storyTitle: null,
			startAt: null,
			stopAt: null,
		}),
	],
	projects: [
		{
			projectId: "project-a",
			projectName: "Alpha",
			billingModel: "TIME_AND_MATERIALS",
			billableMinutes: 120,
			nonBillableMinutes: 30,
			totalMinutes: 150,
			peopleCount: 2,
		},
	],
	totals: {
		billableMinutes: 120,
		nonBillableMinutes: 30,
		totalMinutes: 150,
		peopleCount: 2,
	},
};

function renderTable() {
	render(
		<TimeReportTable
			projects={buildReportTable(report)}
			totals={report.totals}
			showTotal
			initiallyExpanded={["project-a"]}
		/>,
	);
}

describe("TimeReportTable people", () => {
	it("lists each person's totals, closed, and opens only their entries", async () => {
		renderTable();

		const member = screen.getByRole("button", { name: "Member A" });
		expect(member).toHaveAttribute("aria-expanded", "false");
		expect(member.closest("tr")).toHaveTextContent("Member A2h0m2h");
		expect(screen.queryByRole("button", { name: /^details/ })).toBeNull();

		await userEvent.click(member);

		expect(member).toHaveAttribute("aria-expanded", "true");
		const entry = screen.getByRole("button", { name: /^details/ });
		expect(entry).not.toHaveTextContent("Member A");
		const cells = within(
			entry.closest("tr") as HTMLTableRowElement,
		).getAllByRole("cell");
		expect(cells.slice(1).map((cell) => cell.textContent)).toEqual([
			"2h",
			"",
			"2h",
		]);

		await userEvent.click(member);
		expect(screen.queryByRole("button", { name: /^details/ })).toBeNull();
	});

	it("opens a person in one project without opening them in another", async () => {
		const [alpha] = buildReportTable(report);
		render(
			<TimeReportTable
				projects={[alpha, { ...alpha, projectId: "project-b" }]}
				totals={report.totals}
				showTotal
				initiallyExpanded={["project-a", "project-b"]}
			/>,
		);

		const [first, second] = screen.getAllByRole("button", {
			name: "Member A",
		});
		await userEvent.click(first);

		expect(first).toHaveAttribute("aria-expanded", "true");
		expect(second).toHaveAttribute("aria-expanded", "false");
	});
});

describe("TimeReportTable quick view", () => {
	it("opens an entry's full details, with whose entry it is", async () => {
		renderTable();
		await userEvent.click(screen.getByRole("button", { name: "Member A" }));

		const [first] = screen.getAllByRole("button", { name: /^details/ });
		expect(first).toHaveTextContent(/F-12 Invoice export · Development/);
		await userEvent.click(first);

		const panel = await screen.findByTestId("time-entry-quick-view");
		expect(panel).toHaveTextContent("Member A");
		expect(panel).toHaveTextContent("F-12 Invoice export");
		expect(panel).toHaveTextContent("09:00 – 11:00");
		expect(
			Array.from(
				panel.querySelectorAll("dt"),
				(cell) => cell.textContent,
			),
		).toEqual([
			"date",
			"person",
			"project",
			"projectType",
			"workItem",
			"activity",
			"duration",
			"billing",
			"note",
			"time",
		]);
		expect(
			Array.from(panel.querySelectorAll("dd")).at(-2)?.textContent,
		).toBe("Built the export\nThen paired on review");
		expect(panel).not.toHaveTextContent("Member B");
	});

	it("leaves out what an entry does not have", async () => {
		renderTable();
		await userEvent.click(screen.getByRole("button", { name: "Member B" }));
		await userEvent.click(screen.getByRole("button", { name: /^details/ }));

		const panel = await screen.findByTestId("time-entry-quick-view");
		expect(panel).toHaveTextContent("Member B");
		expect(panel).not.toHaveTextContent("note");
		expect(panel).not.toHaveTextContent("workItem");
		expect(panel).not.toHaveTextContent("Member A");
	});
});

describe("TimeReportTable pagination", () => {
	it("keeps detail rows bounded across keyboard navigation without changing the total", async () => {
		const user = userEvent.setup();
		const entries = Array.from({ length: 125 }, (_, i) =>
			row({ id: `entry-${i + 1}`, description: `Note ${i + 1}.` }),
		);
		const totals = { ...report.totals, totalMinutes: 15_000 };
		render(
			<TimeReportTable
				projects={buildReportTable({ ...report, rows: entries })}
				totals={totals}
				showTotal
				initiallyExpanded={["project-a"]}
			/>,
		);
		await user.click(screen.getByRole("button", { name: "Member A" }));
		const details = () =>
			screen.getAllByRole("button", { name: /^details/ });
		expect(details()).toHaveLength(50);
		const next = screen.getByRole("button", { name: "nextEntries" });
		const previous = screen.getByRole("button", {
			name: "previousEntries",
		});
		expect(previous).toHaveAttribute("aria-disabled", "true");
		next.focus();
		await user.keyboard("{Enter}");
		expect(details()).toHaveLength(50);
		expect(details()[0]).toHaveTextContent("Note 51.");
		await user.keyboard("{Enter}");
		expect(details()).toHaveLength(25);
		expect(details()[0]).toHaveTextContent("Note 101.");
		expect(next).toHaveAttribute("aria-disabled", "true");
		expect(next).toHaveFocus();
		await user.keyboard("{Enter}");
		expect(details()).toHaveLength(25);
		await user.click(previous);
		expect(details()[0]).toHaveTextContent("Note 51.");
		expect(screen.getByRole("row", { name: /^total/ })).toHaveTextContent(
			"250h",
		);
	});

	function entriesOf(name: string, userId: string, count: number) {
		return Array.from({ length: count }, (_, i) =>
			row({
				id: `${userId}-${i + 1}`,
				userId,
				userName: name,
				description: `${name} note ${i + 1}.`,
			}),
		);
	}

	function table(rows: TimeReportRow[]) {
		return (
			<TimeReportTable
				projects={buildReportTable({ ...report, rows })}
				totals={report.totals}
				showTotal
				initiallyExpanded={["project-a"]}
			/>
		);
	}

	it("falls back to the last page when fewer entries come back", async () => {
		const { rerender } = render(
			table(entriesOf("Member A", "user-1", 125)),
		);
		await userEvent.click(screen.getByRole("button", { name: "Member A" }));
		const next = screen.getByRole("button", { name: "nextEntries" });
		await userEvent.click(next);
		await userEvent.click(next);

		rerender(table(entriesOf("Member A", "user-1", 60)));

		const details = screen.getAllByRole("button", { name: /^details/ });
		expect(details).toHaveLength(10);
		expect(details[0]).toHaveTextContent("note 51.");
	});

	it("pages one person without moving another", async () => {
		render(
			table([
				...entriesOf("Member A", "user-1", 60),
				...entriesOf("Member B", "user-2", 60),
			]),
		);
		await userEvent.click(screen.getByRole("button", { name: "Member A" }));
		await userEvent.click(screen.getByRole("button", { name: "Member B" }));

		await userEvent.click(
			screen.getAllByRole("button", { name: "nextEntries" })[0],
		);

		expect(screen.getAllByText(/Member A note/)).toHaveLength(10);
		expect(screen.getAllByText(/Member B note/)).toHaveLength(50);
	});

	it("opens namesakes independently", async () => {
		render(
			table([
				...entriesOf("Sam", "user-1", 1),
				...entriesOf("Sam", "user-2", 1),
			]),
		);
		const [first, second] = screen.getAllByRole("button", { name: "Sam" });

		await userEvent.click(first);

		expect(first).toHaveAttribute("aria-expanded", "true");
		expect(second).toHaveAttribute("aria-expanded", "false");
	});
});
