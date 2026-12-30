import { describe, expect, it } from "vitest";
import {
	cannotInspect,
	projectSourceStage,
} from "../project-context-availability";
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

describe("direct access and search readiness", () => {
	const now = Date.UTC(2026, 0, 1);
	const row = {
		type: "FILE",
		extractionStatus: "COMPLETED",
		embeddedAt: null,
		updatedAt: new Date(now),
	};
	it("polls briefly only when search indexing may follow", () => {
		expect(projectSourceStage(row, false)).toBe("sourceTextReady");
		expect(projectContextPollInterval([row], now - 2000)).toBe(5000);
		expect(projectContextPollInterval([row], now - 65000)).toBe(false);
		expect(projectContextPollInterval([row], now)).toBe(5000);
		expect(projectContextPollInterval([row], now + 59999)).toBe(1);
		expect(projectContextPollInterval([row], now + 60000)).toBe(false);
		for (const [fields, stage] of [
			[{ embeddedAt: new Date(now) }, "sourceIndexed"],
			[{ indexingExcluded: true }, "sourceExcluded"],
			[{ extractionError: "unavailable" }, "sourceSearchFailed"],
		] as const) {
			const source = { ...row, ...fields };
			expect(projectContextPollInterval([source], now)).toBe(false);
			expect(projectSourceStage(source, false)).toBe(stage);
			expect(cannotInspect(stage)).toBe(false);
		}
	});
	it.each(["FILE", "LINK", "TEXT"] as const)(
		"disables direct inspection of an oversized %s after extraction",
		(type) => {
			const stage = projectSourceStage(
				{
					type,
					extractionStatus: "COMPLETED",
					directReadState: "too_large",
				},
				false,
			);
			expect(stage).toBe("sourceTooLarge");
			expect(cannotInspect(stage)).toBe(true);
		},
	);
	it.each(["SLACK", "MICROSOFT_TEAMS"])(
		"uses captured messages for %s channel inspection independently of the parent status",
		(provider) => {
			const channel = {
				...row,
				type: "INTEGRATION",
				extractionStatus: "PENDING",
				metadata: { provider, channelId: "example-channel" },
			};
			for (const [state, stage, disabled] of [
				["empty", "sourceWaiting", true],
				["captured", "sourceCaptured", false],
				["too_large", "sourceTooLarge", true],
				["inline", "liveSource", false],
			] as const) {
				const actual = projectSourceStage(
					{ ...channel, directReadState: state },
					false,
				);
				expect(actual).toBe(stage);
				expect(cannotInspect(actual)).toBe(disabled);
			}
			expect(
				projectSourceStage(
					{
						...channel,
						directReadState: "empty",
						metadata: {
							provider,
							chatId: "example-chat",
							chatType: "group",
						},
					},
					false,
				),
			).toBe("sourcePrivate");
			expect(
				projectSourceStage(
					{
						...channel,
						directReadState: "empty",
						metadata: { provider: "CONFLUENCE" },
					},
					false,
				),
			).toBe("sourceEmpty");
			expect(
				projectSourceStage(
					{
						...channel,
						directReadState: "empty",
						metadata: { source: "google-docs" },
					},
					false,
				),
			).toBe("sourceQueued");
		},
	);
	it("distinguishes live connections from documents awaiting extraction", () => {
		const link = {
			...row,
			type: "INTEGRATION",
			extractionStatus: "PENDING",
		};
		expect(projectSourceStage(link, true)).toBe("liveSource");
		const emptyPage = {
			...link,
			metadata: { provider: "notion" },
			contentLength: 0,
			extractionStatus: "FAILED",
		};
		expect(projectSourceStage(emptyPage, false)).toBe("sourceUnavailable");
		expect(cannotInspect(projectSourceStage(emptyPage, false))).toBe(true);
		expect(projectContextPollInterval([link], now)).toBe(false);
		const doc = { ...link, metadata: { source: "google-docs" } };
		expect(projectContextPollInterval([doc], now)).toBe(2000);
		expect(projectSourceStage(doc, true)).toBe("sourceStalled");
		for (const extractionStatus of [
			"PENDING",
			"EXTRACTING",
			"FAILED",
			null,
		]) {
			expect(
				cannotInspect(
					projectSourceStage({ ...doc, extractionStatus }, false),
				),
			).toBe(true);
		}
	});
});
