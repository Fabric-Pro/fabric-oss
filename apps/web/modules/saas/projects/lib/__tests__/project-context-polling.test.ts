import { describe, expect, it } from "vitest";
import {
	MAX_POLL_DURATION_MS,
	projectContextPollInterval,
} from "../project-context-polling";

describe("project context polling", () => {
	const now = Date.UTC(2026, 0, 1);
	const row = { extractionStatus: "EXTRACTING", createdAt: new Date(now) };

	it("backs off full-list reads without skipping the last check", () => {
		let elapsed = 0;
		let requests = 0;
		while (elapsed < MAX_POLL_DURATION_MS) {
			const interval = projectContextPollInterval([row], now + elapsed);
			if (!interval) {
				throw new Error("stopped before the cap");
			}
			elapsed += interval;
			requests++;
		}
		expect(elapsed).toBe(MAX_POLL_DURATION_MS);
		expect(requests).toBe(42);
		expect(projectContextPollInterval([row], now + elapsed)).toBe(false);
	});

	it("follows a retry immediately even among old extractions", () => {
		const late = now + MAX_POLL_DURATION_MS;
		const retry = {
			...row,
			extractionStatus: "PENDING",
			updatedAt: new Date(late).toISOString(),
		};
		expect(projectContextPollInterval([row, retry], late)).toBe(2_000);
		expect(projectContextPollInterval([row, retry], late + 20_000)).toBe(
			5_000,
		);
		expect(projectContextPollInterval([row, retry], late + 60_000)).toBe(
			10_000,
		);
	});

	it("ignores an invalid clock without stopping other active sources", () => {
		const broken = { ...row, updatedAt: "invalid-date" };
		expect(projectContextPollInterval([broken], now)).toBe(false);
		expect(projectContextPollInterval([broken, row], now + 30_000)).toBe(
			5_000,
		);
	});
	it("stops for missing or terminal data", () => {
		expect(projectContextPollInterval(undefined, now)).toBe(false);
		expect(
			projectContextPollInterval(
				[{ ...row, extractionStatus: "FAILED" }],
				now,
			),
		).toBe(false);
	});
});
