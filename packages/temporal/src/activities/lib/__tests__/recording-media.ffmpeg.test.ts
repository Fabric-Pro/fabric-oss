/**
 * The ffmpeg half of a meeting recording (Fizzy #3634), against a real ffmpeg:
 * a short MP4 with ten seconds of tone and fifteen of silence is probed and cut
 * into pieces, and the pieces' starts and the silence are read back.
 *
 * Skipped, saying so, where ffmpeg is not installed. The worker image installs
 * it, and the recording activity refuses to run without it.
 */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { extractRecordingAudio, probeRecording } from "../recording-media";

const hasFfmpeg =
	spawnSync("ffmpeg", ["-version"]).status === 0 &&
	spawnSync("ffprobe", ["-version"]).status === 0;

if (!hasFfmpeg) {
	console.warn(
		"recording-media.ffmpeg.test.ts skipped: ffmpeg and ffprobe are not on PATH.",
	);
}

function ffmpeg(args: string[]): void {
	const run = spawnSync("ffmpeg", [
		"-hide_banner",
		"-v",
		"error",
		"-y",
		...args,
	]);
	if (run.status !== 0) {
		throw new Error(run.stderr.toString());
	}
}

describe.skipIf(!hasFfmpeg)("recording media with ffmpeg", () => {
	let dir: string;
	let meeting: string;
	let silentFilm: string;

	beforeAll(async () => {
		dir = await mkdtemp(join(tmpdir(), "recording-media-ffmpeg-"));
		meeting = join(dir, "meeting.mp4");
		silentFilm = join(dir, "silent-film.mp4");
		ffmpeg([
			"-f",
			"lavfi",
			"-i",
			"sine=frequency=440:duration=10:sample_rate=16000",
			"-f",
			"lavfi",
			"-i",
			"anullsrc=r=16000:cl=mono",
			"-f",
			"lavfi",
			"-i",
			"color=c=black:s=64x64:d=25:r=5",
			"-filter_complex",
			"[1]atrim=duration=15[quiet];[0][quiet]concat=n=2:v=0:a=1[a]",
			"-map",
			"2:v",
			"-map",
			"[a]",
			"-c:v",
			"mpeg4",
			"-c:a",
			"aac",
			"-t",
			"25",
			meeting,
		]);
		ffmpeg([
			"-f",
			"lavfi",
			"-i",
			"color=c=black:s=64x64:d=2:r=5",
			"-c:v",
			"mpeg4",
			silentFilm,
		]);
	}, 60_000);

	afterAll(async () => {
		if (dir) {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("probes the length and the sound", async () => {
		const probe = await probeRecording(meeting);
		expect(probe.hasAudio).toBe(true);
		expect(probe.durationSeconds).toBeGreaterThan(24.5);
		expect(probe.durationSeconds).toBeLessThan(25.5);
	});

	it("finds no sound in a recording without an audio track", async () => {
		expect((await probeRecording(silentFilm)).hasAudio).toBe(false);
	});

	it("cuts mono MP3 pieces with their real starts and finds the silence", async () => {
		const out = await mkdtemp(join(dir, "pieces-"));
		const { pieces, silences } = await extractRecordingAudio({
			input: meeting,
			dir: out,
			pieceSeconds: 10,
			durationSeconds: 25,
		});

		expect(pieces).toHaveLength(3);
		for (const [index, piece] of pieces.entries()) {
			expect(existsSync(piece.path)).toBe(true);
			expect(Math.abs(piece.startSecond - index * 10)).toBeLessThan(0.2);
		}
		expect(silences).toHaveLength(1);
		expect(Math.abs((silences[0]?.start ?? 0) - 10)).toBeLessThan(0.5);
		expect(Math.abs((silences[0]?.end ?? 0) - 25)).toBeLessThan(0.5);

		const probe = spawnSync("ffprobe", [
			"-v",
			"error",
			"-select_streams",
			"a:0",
			"-show_entries",
			"stream=codec_name,channels,sample_rate",
			"-of",
			"default=nw=1",
			pieces[0]?.path ?? "",
		]).stdout.toString();
		expect(probe).toContain("codec_name=mp3");
		expect(probe).toContain("channels=1");
		expect(probe).toContain("sample_rate=16000");
	}, 60_000);
});
