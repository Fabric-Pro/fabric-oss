/**
 * How the recording helpers start ffmpeg and ffprobe (Fizzy #3634), checked
 * without either tool installed: a read that stalls is given up on, the
 * three-hour limit holds even when the length is unknown, and a failure to
 * start never carries the download link into an error or a log.
 */

import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	spawn: vi.fn(),
	readFile: vi.fn(),
}));

vi.mock("node:child_process", () => ({ spawn: mocks.spawn }));
vi.mock("node:fs/promises", () => ({ readFile: mocks.readFile }));

import { extractRecordingAudio, probeRecording } from "../recording-media";

const LINK = "https://example-my.sharepoint.com/download.aspx?tempauth=secret";

function child(result: { code?: number; stdout?: string; error?: Error }) {
	const process = Object.assign(new EventEmitter(), {
		stdout: new PassThrough(),
		stderr: new PassThrough(),
		kill: vi.fn(),
	});
	setImmediate(() => {
		if (result.error) {
			process.emit("error", result.error);
			return;
		}
		process.stdout.end(result.stdout ?? "");
		process.stderr.end("");
		process.emit("close", result.code ?? 0);
	});
	return process;
}

function argsOf(call = 0): string[] {
	return mocks.spawn.mock.calls[call]?.[1] ?? [];
}

function valueAfter(args: string[], flag: string): string | undefined {
	const index = args.indexOf(flag);
	return index === -1 ? undefined : args[index + 1];
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.readFile.mockResolvedValue("piece-000.mp3,0.000000,600.000000\n");
});

describe("probeRecording", () => {
	it("gives up on a link that stops answering for a minute", async () => {
		mocks.spawn.mockImplementation(() =>
			child({ stdout: '{"format":{"duration":"60"},"streams":[]}' }),
		);

		await probeRecording(LINK);

		const args = argsOf();
		expect(valueAfter(args, "-rw_timeout")).toBe("60000000");
		expect(args.indexOf("-rw_timeout")).toBeLessThan(args.indexOf(LINK));
	});

	it.each([LINK, "/tmp/rec/recording.mp4"])(
		"reads %s as MP4, never as whatever the contents claim",
		async (input) => {
			mocks.spawn.mockImplementation(() =>
				child({ stdout: '{"format":{"duration":"60"},"streams":[]}' }),
			);

			await probeRecording(input);

			const args = argsOf();
			expect(valueAfter(args, "-f")).toBe("mov");
			expect(args.lastIndexOf("-f")).toBe(args.indexOf(input) - 2);
		},
	);

	it("says ffmpeg could not start without naming the link", async () => {
		mocks.spawn.mockImplementation(() =>
			child({
				error: Object.assign(new Error("spawn ffprobe EAGAIN"), {
					code: "EAGAIN",
					spawnargs: [LINK],
				}),
			}),
		);

		const failure = await probeRecording(LINK).catch(
			(error: unknown) => error,
		);

		expect(failure).toBeInstanceOf(Error);
		expect((failure as Error).message).toBe(
			"ffprobe could not start: EAGAIN",
		);
		expect(JSON.stringify(failure)).not.toContain("tempauth");
		expect(Object.keys(failure as object)).not.toContain("spawnargs");
	});
});

describe("extractRecordingAudio", () => {
	it("reads a link with a stall timeout and never past three hours", async () => {
		mocks.spawn.mockImplementation(() => child({}));

		await extractRecordingAudio({ input: LINK, dir: "/tmp/rec" });

		const args = argsOf();
		expect(valueAfter(args, "-rw_timeout")).toBe("60000000");
		expect(args.indexOf("-rw_timeout")).toBeLessThan(args.indexOf("-i"));
		expect(valueAfter(args, "-t")).toBe("10800");
		expect(args.indexOf("-t")).toBeGreaterThan(args.indexOf("-i"));
	});

	it("reads the worker's own copy with no network options, still never past three hours", async () => {
		mocks.spawn.mockImplementation(() => child({}));

		await extractRecordingAudio({
			input: "/tmp/rec/recording.mp4",
			dir: "/tmp/rec",
		});

		const args = argsOf();
		expect(args).not.toContain("-rw_timeout");
		expect(args).not.toContain("-reconnect");
		expect(valueAfter(args, "-t")).toBe("10800");
	});

	it.each([LINK, "/tmp/rec/recording.mp4"])(
		"reads %s as MP4, never as whatever the contents claim",
		async (input) => {
			mocks.spawn.mockImplementation(() => child({}));

			await extractRecordingAudio({ input, dir: "/tmp/rec" });

			const args = argsOf();
			const inputAt = args.indexOf("-i");
			expect(args.slice(inputAt - 2, inputAt + 2)).toEqual([
				"-f",
				"mov",
				"-i",
				input,
			]);
		},
	);
});
