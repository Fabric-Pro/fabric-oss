import { describe, expect, it } from "vitest";
import { isParlumeSeriesSelected } from "../parlume-selection";

const selected = {
	parlumeAutoJoin: true,
	parlumeAutoJoinUserId: "user-1",
	deactivatedAt: null,
};

describe("isParlumeSeriesSelected", () => {
	it("is selected while the switch is on, syncing runs and the join is the enabler's", () => {
		expect(isParlumeSeriesSelected(selected, "user-1")).toBe(true);
	});

	it.each([
		["the switch is off", { parlumeAutoJoin: false }],
		["syncing is stopped", { deactivatedAt: new Date() }],
		["nobody turned it on", { parlumeAutoJoinUserId: null }],
		[
			"someone else turned it on since",
			{ parlumeAutoJoinUserId: "user-2" },
		],
	])("is not selected when %s", (_label, overrides) => {
		expect(
			isParlumeSeriesSelected({ ...selected, ...overrides }, "user-1"),
		).toBe(false);
	});

	it("is not selected when the series is gone", () => {
		expect(isParlumeSeriesSelected(null, "user-1")).toBe(false);
		expect(isParlumeSeriesSelected(undefined, "user-1")).toBe(false);
	});
});
