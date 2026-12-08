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
import { render, screen } from "@testing-library/react";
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

describe("TimeReportTable quick view", () => {
	it("opens an entry's full details, with whose entry it is", async () => {
		renderTable();

		const [first] = screen.getAllByRole("button", { name: /^details/ });
		await userEvent.click(first);

		const panel = await screen.findByTestId("time-entry-quick-view");
		expect(panel).toHaveTextContent("Member A");
		expect(panel).toHaveTextContent("F-12 Invoice export");
		expect(panel).toHaveTextContent("09:00 – 11:00");
		expect(panel.querySelector(".whitespace-pre-wrap")?.textContent).toBe(
			"Built the export\nThen paired on review",
		);
		expect(panel).not.toHaveTextContent("Member B");
	});

	it("leaves out what an entry does not have", async () => {
		renderTable();

		const [, second] = screen.getAllByRole("button", { name: /^details/ });
		await userEvent.click(second);

		const panel = await screen.findByTestId("time-entry-quick-view");
		expect(panel).toHaveTextContent("Member B");
		expect(panel).not.toHaveTextContent("note");
		expect(panel).not.toHaveTextContent("workItem");
		expect(panel).not.toHaveTextContent("Member A");
	});
});
