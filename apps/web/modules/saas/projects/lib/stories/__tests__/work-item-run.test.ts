import { describe, expect, it } from "vitest";
import type { LatestCodingRun } from "../types";
import { workItemRun } from "../work-item-run";

const run: LatestCodingRun = {
	provider: "LOOP",
	status: "COMPLETED",
	id: "item",
	pullRequestNumber: 17,
	createdAt: new Date(),
	pullRequestUrl: "https://example.org/pull/17",
};
describe("work item run", () => {
	it("returns only the identifiers needed by the portal review", () => {
		expect(workItemRun(run)).toEqual({
			kind: "pr",
			id: "item",
			number: 17,
		});
	});
	it("opens the record of a merge without soliciting a second review", () => {
		expect(workItemRun({ ...run, mergedAt: new Date() })).toEqual({
			id: run.id,
			kind: "activity",
		});
	});
	it.each(["AWAITING_APPROVAL", "RUNNING", "FAILED", "TERMINATED_STALE"])(
		"opens activity for %s even when a PR exists",
		(status) => {
			expect(workItemRun({ ...run, status })).toEqual({
				kind: "activity",
				id: "item",
			});
		},
	);
	it.each<Partial<LatestCodingRun>>([
		{ provider: "KANBAN_LOCAL" },
		{ kind: "SPIKE" },
		{ storyTask: { id: "task", title: "task", identifier: "T" } },
		{ providerMetadata: { privateSession: true } },
		{ status: "CANCELLED" },
		{ pullRequestNumber: null },
		{ pullRequestNumber: -1 },
	])("does not present %o as delivered", (changes) =>
		expect(workItemRun({ ...run, ...changes })).toBeNull(),
	);
});
