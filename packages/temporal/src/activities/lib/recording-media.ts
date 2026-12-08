/**
 * Turning a meeting recording into timed text (Fizzy #3634): ffprobe reads its
 * length and whether it has sound, ffmpeg cuts its audio into small mono MP3
 * pieces and finds its silences, and Whisper's segments are stitched back into
 * one `[hh:mm:ss] text` line each.
 *
 * ffmpeg reads the recording straight from Microsoft's short-lived download
 * link, so the video is never stored. Only the audio pieces are written, to a
 * directory the caller makes and removes.
 *
 * Lives in ./lib so the activities barrel never exposes it as an activity.
 */

import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import type { TranscriptionSegment } from "@repo/fabric-ai";

/** Recordings up to three hours are transcribed. */
export const RECORDING_MAX_SECONDS = 3 * 60 * 60;

/**
 * Ten minutes of mono 16 kHz MP3 at 32 kbit/s is about 2.4 MB, far under the
 * 25 MB a transcription request takes.
 */
export const RECORDING_PIECE_SECONDS = 600;

/** How often a running ffmpeg reports that it is alive, for the heartbeat. */
const TICK_MS = 20_000;

/**
 * A read of the link that gets no data for a minute is given up on, so a
 * stalled read fails and is retried rather than hold a slot until the
 * activity's timeout. In microseconds, as ffmpeg takes it.
 */
const STALL_TIMEOUT_US = String(60_000_000);

/** The same, for a download of the recording to the worker. */
const DOWNLOAD_IDLE_MS = 60_000;

/**
 * Both tools read the input as MP4 whatever it holds. Left to guess, they
 * would follow a playlist renamed to `.mp4` to whatever addresses it lists,
 * past the check made on Microsoft's own link.
 */
const INPUT_FORMAT = ["-f", "mov"];

/**
 * Quieter than -45 dB for two seconds counts as silence. Speech in a meeting
 * recording sits far above that; room tone and an idle line sit below it.
 */
const SILENCE_FILTER = "silencedetect=noise=-45dB:d=2";

/** A segment within this of a silence's edges still counts as inside it. */
const SILENCE_EDGE_SECONDS = 0.25;

const PIECE_LIST = "pieces.csv";

export interface Silence {
	start: number;
	end: number;
}

export interface RecordingPiece {
	path: string;
	startSecond: number;
	endSecond: number;
}

interface MediaRunOptions {
	signal?: AbortSignal;
	/** Called while the tool runs, at least every 20 seconds. */
	onTick?: () => void;
}

/** ffmpeg or ffprobe is not on this worker's PATH. */
export class MediaToolMissingError extends Error {
	constructor() {
		super(
			"ffmpeg is not installed on this worker; recordings cannot be transcribed.",
		);
		this.name = "MediaToolMissingError";
	}
}

/**
 * A message with any link taken out. ffmpeg names its input in its errors, and
 * a download link carries a temporary credential.
 */
export function redactLinks(message: string): string {
	// Not a trailing colon: ffmpeg writes "<input>: <what went wrong>".
	return message.replace(/https?:\/\/[^\s'"]*[^\s'":]/g, "<download link>");
}

async function runMediaTool(
	command: "ffmpeg" | "ffprobe",
	args: string[],
	options: MediaRunOptions,
): Promise<{ stdout: string; stderr: string }> {
	options.signal?.throwIfAborted();
	return await new Promise((resolve, reject) => {
		const child = spawn(command, args, {
			stdio: ["ignore", "pipe", "pipe"],
		});
		const stdout: Buffer[] = [];
		const stderr: Buffer[] = [];
		child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
		child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));

		const tick = options.onTick
			? setInterval(options.onTick, TICK_MS)
			: null;
		const abort = () => child.kill("SIGKILL");
		options.signal?.addEventListener("abort", abort, { once: true });
		const settle = () => {
			if (tick) {
				clearInterval(tick);
			}
			options.signal?.removeEventListener("abort", abort);
		};

		child.on("error", (error: NodeJS.ErrnoException) => {
			settle();
			// Not the error itself: its spawnargs hold the download link.
			reject(
				error.code === "ENOENT"
					? new MediaToolMissingError()
					: new Error(
							`${command} could not start: ${error.code ?? "unknown error"}`,
						),
			);
		});
		child.on("close", (code) => {
			settle();
			const out = {
				stdout: Buffer.concat(stdout).toString("utf8"),
				stderr: Buffer.concat(stderr).toString("utf8"),
			};
			if (options.signal?.aborted) {
				reject(
					options.signal.reason ??
						new Error(`${command} was stopped.`),
				);
				return;
			}
			if (code !== 0) {
				const tail = redactLinks(out.stderr.trim()).slice(-500);
				reject(
					new Error(`${command} exited with code ${code}: ${tail}`),
				);
				return;
			}
			resolve(out);
		});
	});
}

function isLink(input: string): boolean {
	return /^https?:\/\//.test(input);
}

/** Run `work`, calling `onTick` every 20 seconds until it settles. */
export async function withTicks<T>(
	onTick: (() => void) | undefined,
	work: () => Promise<T>,
): Promise<T> {
	const tick = onTick ? setInterval(onTick, TICK_MS) : null;
	try {
		return await work();
	} finally {
		if (tick) {
			clearInterval(tick);
		}
	}
}

/** A recording's length in seconds, when known, and whether it has sound. */
export async function probeRecording(
	input: string,
	options: MediaRunOptions = {},
): Promise<{ durationSeconds: number | null; hasAudio: boolean }> {
	const { stdout } = await runMediaTool(
		"ffprobe",
		[
			"-v",
			"error",
			...(isLink(input) ? ["-rw_timeout", STALL_TIMEOUT_US] : []),
			"-print_format",
			"json",
			"-show_format",
			"-show_streams",
			...INPUT_FORMAT,
			input,
		],
		options,
	);
	const probe = JSON.parse(stdout) as {
		format?: { duration?: string };
		streams?: Array<{ codec_type?: string }>;
	};
	const duration = Number(probe.format?.duration);
	return {
		durationSeconds: Number.isFinite(duration) ? duration : null,
		hasAudio: (probe.streams ?? []).some(
			(stream) => stream.codec_type === "audio",
		),
	};
}

/**
 * Cut a recording's audio into mono 16 kHz MP3 pieces in `dir`, and find its
 * silences in the same pass. Each piece's start and end come from ffmpeg's own
 * list, so a piece that does not start on an exact multiple is placed right.
 * Nothing past three hours is read, even when the length was not known.
 */
export async function extractRecordingAudio(
	params: {
		input: string;
		dir: string;
		pieceSeconds?: number;
		/** Closes a silence still open when the recording ends. */
		durationSeconds?: number | null;
	} & MediaRunOptions,
): Promise<{ pieces: RecordingPiece[]; silences: Silence[] }> {
	const remote = isLink(params.input);
	const { stderr } = await runMediaTool(
		"ffmpeg",
		[
			"-hide_banner",
			"-nostdin",
			"-nostats",
			// silencedetect reports at the info level.
			"-loglevel",
			"info",
			...(remote
				? [
						"-reconnect",
						"1",
						"-reconnect_streamed",
						"1",
						"-reconnect_delay_max",
						"10",
						"-rw_timeout",
						STALL_TIMEOUT_US,
					]
				: []),
			...INPUT_FORMAT,
			"-i",
			params.input,
			"-t",
			String(RECORDING_MAX_SECONDS),
			"-vn",
			"-ac",
			"1",
			"-ar",
			"16000",
			"-af",
			SILENCE_FILTER,
			"-c:a",
			"libmp3lame",
			"-b:a",
			"32k",
			"-f",
			"segment",
			"-segment_time",
			String(params.pieceSeconds ?? RECORDING_PIECE_SECONDS),
			"-reset_timestamps",
			"1",
			"-segment_list",
			join(params.dir, PIECE_LIST),
			"-segment_list_type",
			"csv",
			join(params.dir, "piece-%03d.mp3"),
		],
		params,
	);
	const list = await readFile(join(params.dir, PIECE_LIST), "utf8");
	return {
		pieces: parseSegmentList(list, params.dir),
		silences: parseSilenceLog(stderr, params.durationSeconds ?? null),
	};
}

/** A download sent more bytes than it was allowed. */
export class DownloadTooLargeError extends Error {
	constructor(maxBytes: number) {
		super(`The recording is larger than the ${maxBytes} bytes allowed.`);
		this.name = "DownloadTooLargeError";
	}
}

/**
 * Save a download link's bytes to a file, for when ffmpeg could not read the
 * link itself. Sent with no credentials and following no redirect, like every
 * read of such a link. A download that gets no data for a minute is given up,
 * and one that goes past `maxBytes` is stopped: the size Microsoft reported
 * can be missing or out of date.
 */
export async function downloadToFile(
	url: string,
	path: string,
	options: MediaRunOptions & { maxBytes: number; idleMs?: number },
): Promise<void> {
	const idleMs = options.idleMs ?? DOWNLOAD_IDLE_MS;
	let received = 0;
	const idle = new AbortController();
	let timer = setTimeout(() => idle.abort(), idleMs);
	const stillSending = () => {
		clearTimeout(timer);
		timer = setTimeout(() => idle.abort(), idleMs);
	};
	const signal = options.signal
		? AbortSignal.any([options.signal, idle.signal])
		: idle.signal;
	try {
		await withTicks(options.onTick, async () => {
			const response = await fetch(url, { redirect: "error", signal });
			if (!response.ok || !response.body) {
				await response.body?.cancel();
				throw new Error(
					`The recording could not be downloaded: ${response.status}`,
				);
			}
			if (
				Number(response.headers.get("content-length")) >
				options.maxBytes
			) {
				await response.body.cancel();
				throw new DownloadTooLargeError(options.maxBytes);
			}
			await pipeline(
				Readable.fromWeb(response.body as unknown as WebReadableStream),
				new Transform({
					transform(chunk: Buffer, _encoding, done) {
						received += chunk.byteLength;
						if (received > options.maxBytes) {
							done(new DownloadTooLargeError(options.maxBytes));
							return;
						}
						stillSending();
						done(null, chunk);
					},
				}),
				createWriteStream(path),
				{ signal },
			);
		});
	} catch (error) {
		if (idle.signal.aborted && !options.signal?.aborted) {
			throw new Error("The recording download stalled.");
		}
		throw error;
	} finally {
		clearTimeout(timer);
	}
}

/** ffmpeg's `silencedetect` lines, as silent stretches. */
export function parseSilenceLog(
	stderr: string,
	totalSeconds: number | null,
): Silence[] {
	const silences: Silence[] = [];
	let open: number | null = null;
	for (const line of stderr.split(/\r?\n|\r/)) {
		const start = line.match(/silence_start:\s*(-?[\d.]+)/);
		if (start) {
			open = Math.max(0, Number(start[1]));
			continue;
		}
		const end = line.match(/silence_end:\s*(-?[\d.]+)/);
		if (end && open !== null) {
			silences.push({ start: open, end: Number(end[1]) });
			open = null;
		}
	}
	if (open !== null && totalSeconds !== null) {
		silences.push({ start: open, end: totalSeconds });
	}
	return silences;
}

/** ffmpeg's CSV segment list (`name,start,end`), as pieces in `dir`. */
export function parseSegmentList(csv: string, dir: string): RecordingPiece[] {
	return csv
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean)
		.map((line) => {
			const [name = "", start = "", end = ""] = line.split(",");
			return {
				path: join(dir, basename(name)),
				startSecond: Number(start),
				endSecond: Number(end),
			};
		});
}

/** Whether a stretch of the recording lies wholly inside one silence. */
export function isWithinSilence(
	start: number,
	end: number,
	silences: Silence[],
): boolean {
	return silences.some(
		(silence) =>
			silence.start - SILENCE_EDGE_SECONDS <= start &&
			end <= silence.end + SILENCE_EDGE_SECONDS,
	);
}

/** Seconds into a recording as `hh:mm:ss`. */
export function formatTimestamp(seconds: number): string {
	const whole = Math.max(0, Math.floor(seconds));
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${pad(Math.floor(whole / 3600))}:${pad(Math.floor((whole % 3600) / 60))}:${pad(whole % 60)}`;
}

function oneLine(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

/**
 * One `[hh:mm:ss] text` line per segment, in the recording's own time. A
 * segment wholly inside a silence is dropped: Whisper writes text such as
 * "Thank you for watching." over silence. A piece the provider returned no
 * segments for keeps its text at the piece's start. Empty when nothing was
 * said.
 */
export function stitchTranscript(
	pieces: Array<{
		startSecond: number;
		text: string;
		segments: TranscriptionSegment[];
	}>,
	silences: Silence[],
): string {
	const lines: string[] = [];
	for (const piece of pieces) {
		if (piece.segments.length === 0) {
			const text = oneLine(piece.text);
			if (text) {
				lines.push(`[${formatTimestamp(piece.startSecond)}] ${text}`);
			}
			continue;
		}
		for (const segment of piece.segments) {
			const text = oneLine(segment.text);
			const start = piece.startSecond + segment.startSecond;
			const end = piece.startSecond + segment.endSecond;
			if (!text || isWithinSilence(start, end, silences)) {
				continue;
			}
			lines.push(`[${formatTimestamp(start)}] ${text}`);
		}
	}
	return lines.join("\n");
}
