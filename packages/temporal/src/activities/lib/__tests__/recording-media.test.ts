/**
 * The pure half of turning a meeting recording into a transcript (Fizzy
 * #3634): reading ffmpeg's piece list and silence log, and stitching Whisper's
 * segments into `[hh:mm:ss] text` lines the plain-text ingest keeps as they are.
 */

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	DownloadTooLargeError,
	downloadToFile,
	formatTimestamp,
	isWithinSilence,
	parseSegmentList,
	parseSilenceLog,
	redactLinks,
	stitchTranscript,
	withTicks,
} from "../recording-media";
import { parsePlainTranscript } from "../transcript-file-text";

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("formatTimestamp", () => {
	it.each([
		[0, "00:00:00"],
		[59.99, "00:00:59"],
		[3725.9, "01:02:05"],
		[10_800, "03:00:00"],
		[-0.02, "00:00:00"],
	])("writes %d seconds as %s", (seconds, expected) => {
		expect(formatTimestamp(seconds)).toBe(expected);
	});
});

describe("parseSilenceLog", () => {
	it("reads ffmpeg's silence starts and ends", () => {
		const log = [
			"[silencedetect @ 0x1] silence_start: -0.0213",
			"[silencedetect @ 0x1] silence_end: 4.5 | silence_duration: 4.52",
			"size=N/A time=00:00:10.00 bitrate=N/A",
			"[silencedetect @ 0x1] silence_start: 600.25",
			"[silencedetect @ 0x1] silence_end: 1201 | silence_duration: 600.75",
		].join("\n");

		expect(parseSilenceLog(log, 1500)).toEqual([
			{ start: 0, end: 4.5 },
			{ start: 600.25, end: 1201 },
		]);
	});

	it("closes a silence still open at the end at the recording's length", () => {
		expect(
			parseSilenceLog("[silencedetect @ 0x1] silence_start: 10.5", 25),
		).toEqual([{ start: 10.5, end: 25 }]);
	});

	it("drops a silence still open at the end when the length is unknown", () => {
		expect(
			parseSilenceLog("[silencedetect @ 0x1] silence_start: 10.5", null),
		).toEqual([]);
	});
});

describe("parseSegmentList", () => {
	it("takes each piece's real start and end from ffmpeg's list, not multiples of the piece length", () => {
		const csv = [
			"piece-000.mp3,0.000000,600.024000",
			"piece-001.mp3,600.024000,1200.048000",
			"/elsewhere/piece-002.mp3,1200.048000,1250.500000",
			"",
		].join("\n");

		expect(parseSegmentList(csv, "/tmp/rec")).toEqual([
			{
				path: "/tmp/rec/piece-000.mp3",
				startSecond: 0,
				endSecond: 600.024,
			},
			{
				path: "/tmp/rec/piece-001.mp3",
				startSecond: 600.024,
				endSecond: 1200.048,
			},
			{
				path: "/tmp/rec/piece-002.mp3",
				startSecond: 1200.048,
				endSecond: 1250.5,
			},
		]);
	});
});

describe("isWithinSilence", () => {
	const silences = [{ start: 10, end: 25 }];

	it("is true for a stretch wholly inside a silence", () => {
		expect(isWithinSilence(12, 20, silences)).toBe(true);
		expect(isWithinSilence(10, 25, silences)).toBe(true);
	});

	it("is false for a stretch that overlaps speech", () => {
		expect(isWithinSilence(8, 12, silences)).toBe(false);
		expect(isWithinSilence(24, 27, silences)).toBe(false);
		expect(isWithinSilence(0, 5, [])).toBe(false);
	});
});

describe("stitchTranscript", () => {
	it("shifts each piece's segments by its start and writes one timed line each", () => {
		const text = stitchTranscript(
			[
				{
					startSecond: 0,
					text: "Hello. Next.",
					segments: [
						{ text: " Hello.", startSecond: 1.2, endSecond: 2 },
						{ text: "  ", startSecond: 2, endSecond: 3 },
					],
				},
				{
					startSecond: 600.04,
					text: "Next point.",
					segments: [
						{ text: " Next\npoint.", startSecond: 2, endSecond: 4 },
					],
				},
			],
			[],
		);

		expect(text).toBe("[00:00:01] Hello.\n[00:10:02] Next point.");
	});

	it("drops a segment Whisper wrote over silence", () => {
		const text = stitchTranscript(
			[
				{
					startSecond: 0,
					text: "Agenda. Thank you for watching.",
					segments: [
						{ text: "Agenda.", startSecond: 1, endSecond: 3 },
						{
							text: "Thank you for watching.",
							startSecond: 12,
							endSecond: 15,
						},
					],
				},
			],
			[{ start: 10, end: 25 }],
		);

		expect(text).toBe("[00:00:01] Agenda.");
	});

	it("keeps a piece's text at its start when the provider returned no segments", () => {
		expect(
			stitchTranscript(
				[{ startSecond: 1200, text: " Wrap up. ", segments: [] }],
				[],
			),
		).toBe("[00:20:00] Wrap up.");
	});

	it("returns nothing when nothing was said", () => {
		expect(
			stitchTranscript(
				[
					{
						startSecond: 0,
						text: "Thank you.",
						segments: [
							{
								text: "Thank you.",
								startSecond: 1,
								endSecond: 2,
							},
						],
					},
					{ startSecond: 600, text: "  ", segments: [] },
				],
				[{ start: 0, end: 700 }],
			),
		).toBe("");
	});

	it("reads back through the plain-text ingest with no invented speakers", () => {
		const text = stitchTranscript(
			[
				{
					startSecond: 0,
					text: "",
					segments: [
						{
							text: "So the question is: who owns it?",
							startSecond: 1,
							endSecond: 3,
						},
						{
							text: "So the question is: when?",
							startSecond: 4,
							endSecond: 5,
						},
						{
							text: "Alex Example: I will.",
							startSecond: 6,
							endSecond: 7,
						},
						{
							text: "Alex Example: Friday.",
							startSecond: 8,
							endSecond: 9,
						},
					],
				},
			],
			[],
		);

		const parsed = parsePlainTranscript(text);
		expect(parsed.speakerNames).toEqual([]);
		expect(parsed.text).toContain("[00:00:06] Alex Example: I will.");
	});
});

describe("redactLinks", () => {
	it("keeps a download link's temporary credential out of an error", () => {
		expect(
			redactLinks(
				"https://example-my.sharepoint.com/download.aspx?tempauth=secret: Server returned 403 Forbidden",
			),
		).toBe("<download link>: Server returned 403 Forbidden");
	});
});

describe("downloadToFile", () => {
	it("streams the link's bytes to a file, sending no credentials and following no redirect", async () => {
		const dir = await mkdtemp(join(tmpdir(), "recording-media-test-"));
		try {
			const fetchSpy = vi.fn(
				async (_url: string, _init?: RequestInit) =>
					new Response(new Uint8Array([1, 2, 3, 4])),
			);
			vi.stubGlobal("fetch", fetchSpy);
			const path = join(dir, "recording.mp4");

			await downloadToFile("https://example-my.sharepoint.com/f", path, {
				maxBytes: 4,
			});

			expect([...(await readFile(path))]).toEqual([1, 2, 3, 4]);
			expect(fetchSpy.mock.calls[0]?.[1]).toMatchObject({
				redirect: "error",
			});
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("gives up on a download that stops sending", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(
				async (_url: string, init?: RequestInit) =>
					new Response(
						new ReadableStream({
							start(controller) {
								controller.enqueue(new Uint8Array([1]));
								init?.signal?.addEventListener("abort", () =>
									controller.error(init.signal?.reason),
								);
							},
						}),
					),
			),
		);
		const dir = await mkdtemp(join(tmpdir(), "recording-media-test-"));
		try {
			await expect(
				downloadToFile(
					"https://example-my.sharepoint.com/f",
					join(dir, "recording.mp4"),
					{ idleMs: 50, maxBytes: 1024 },
				),
			).rejects.toThrow("The recording download stalled.");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("refuses an answer that is not a success", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response("expired", { status: 403 })),
		);

		await expect(
			downloadToFile(
				"https://example-my.sharepoint.com/f",
				"/nonexistent/x",
				{ maxBytes: 1024 },
			),
		).rejects.toThrow("The recording could not be downloaded: 403");
	});

	it("stops a download that sends more than it is allowed, whatever size was reported", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(
				async () =>
					new Response(
						new ReadableStream({
							start(controller) {
								controller.enqueue(new Uint8Array(3));
								controller.enqueue(new Uint8Array(3));
								controller.close();
							},
						}),
					),
			),
		);
		const dir = await mkdtemp(join(tmpdir(), "recording-media-test-"));
		try {
			await expect(
				downloadToFile(
					"https://example-my.sharepoint.com/f",
					join(dir, "recording.mp4"),
					{ maxBytes: 4 },
				),
			).rejects.toBeInstanceOf(DownloadTooLargeError);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("refuses a download whose stated length is over the limit before reading it", async () => {
		const cancel = vi.fn();
		vi.stubGlobal(
			"fetch",
			vi.fn(
				async () =>
					new Response(new ReadableStream({ cancel }), {
						headers: { "content-length": "5" },
					}),
			),
		);

		await expect(
			downloadToFile(
				"https://example-my.sharepoint.com/f",
				"/nonexistent/x",
				{ maxBytes: 4 },
			),
		).rejects.toBeInstanceOf(DownloadTooLargeError);
		expect(cancel).toHaveBeenCalled();
	});
});

describe("withTicks", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("ticks every 20 seconds while the work runs, and stops after", async () => {
		vi.useFakeTimers();
		const onTick = vi.fn();
		let finish: (value: string) => void = () => {};
		const running = withTicks(
			onTick,
			() =>
				new Promise<string>((resolve) => {
					finish = resolve;
				}),
		);

		await vi.advanceTimersByTimeAsync(45_000);
		expect(onTick).toHaveBeenCalledTimes(2);
		finish("done");
		await expect(running).resolves.toBe("done");
		await vi.advanceTimersByTimeAsync(60_000);
		expect(onTick).toHaveBeenCalledTimes(2);
	});
});
