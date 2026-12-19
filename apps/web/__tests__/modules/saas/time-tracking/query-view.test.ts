import { captureQuery, restoreQuery } from "@saas/time-tracking/lib/query-view";
import { NO_REPORT_FILTERS } from "@saas/time-tracking/lib/report-filters";
import { expect, it } from "vitest";

const period = { from: "2026-12-01", to: "2026-12-31" };
it("saves filters and dates only; Me is the runner rather than the author", () => {
	const definition = captureQuery(
		{ ...NO_REPORT_FILTERS, userId: "alice", billable: "non-billable" },
		period,
		"project",
		"alice",
	);
	expect(definition).toEqual({
		...period,
		scope: "project",
		person: "me",
		billable: false,
	});
	expect(restoreQuery(definition, "bob", "Work item")).toEqual({
		...NO_REPORT_FILTERS,
		userId: "bob",
		billable: "non-billable",
		range: period,
	});
});
it("does not store a work item's title or identifier", () => {
	const definition = captureQuery(
		{
			...NO_REPORT_FILTERS,
			story: { id: "s", title: "Internal title", identifier: "ABC-12" },
		},
		period,
		"project",
		"alice",
	);
	expect(definition).toEqual({
		...period,
		scope: "project",
		storyIds: ["s"],
	});
	expect(restoreQuery(definition, "alice", "Work item").story?.id).toBe("s");
});
