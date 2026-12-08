/**
 * Transcribing the MP4 meeting recordings of connected transcript folders
 * (Fizzy #3634).
 *
 * A recording is read the way a transcript file of the same folder is: as the
 * person who connected the folder, only while they may still add context, and
 * only while the folder's switch is on. ffmpeg reads its audio straight from
 * Microsoft's short-lived download link and cuts it into small pieces; each
 * piece is transcribed on the organization's own OpenAI or Groq key; Whisper's
 * timed segments become one `[hh:mm:ss] text` line each. The text is stored as
 * a plain-text transcript and handed to the same ingest a transcript file goes
 * through, so nothing downstream knows it came from a recording.
 *
 * A context is created only once a transcript exists: a recording that cannot
 * be transcribed says why on its file and never appears as a meeting. Nothing
 * of the recording stays on the worker.
 */

import { mkdir, mkdtemp, readFile, rm, statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	RECORDING_TRANSCRIPTION_KEY_REQUIRED,
	resolveRecordingTranscriptionProvider,
} from "@repo/ai";
import { config } from "@repo/config";
import {
	createFolderFileContext,
	getTranscriptFolderFile,
	listWaitingRecordingFileIds,
	recordTranscriptFolderRead,
	setFolderFileOutcome,
	TRANSCRIPT_FOLDER_FILE_STATUS,
} from "@repo/database";
import { transcribeAudioWithProvider } from "@repo/fabric-ai";
import {
	type DriveItemDownloadLink,
	executeMicrosoftTeamsTool,
	isMicrosoftNotConnectedError,
} from "@repo/integrations/microsoft";
import { logger } from "@repo/logs";
import { uploadFile } from "@repo/storage";
import { ONEDRIVE_TRANSCRIPT_PROVIDER } from "@repo/utils";
import { scrubSecrets } from "@repo/utils/scrub-secrets";
import { ApplicationFailure, Context, heartbeat } from "@temporalio/activity";
import {
	downloadToFile,
	extractRecordingAudio,
	isWithinSilence,
	MediaToolMissingError,
	probeRecording,
	RECORDING_MAX_SECONDS,
	type RecordingPiece,
	redactLinks,
	type Silence,
	stitchTranscript,
	withTicks,
} from "./lib/recording-media";
import {
	connectorConnectionId,
	connectorMayImport,
	errorMessage,
	NO_LONGER_ALLOWED,
	RECONNECT,
} from "./lib/transcript-folder-access";
import {
	type ImportTranscriptFolderFileOutput,
	RECORDING_SWITCH_OFF_REASON,
} from "./transcript-folder-sync";

export const RECORDING_FAILED_REASON =
	"This recording could not be transcribed. Reconnect the folder to try it again.";
const NO_SOUND_REASON = "This recording has no sound.";
const TOO_LONG_REASON =
	"Longer than 3 hours. Recordings up to 3 hours are transcribed.";
const NO_SPEECH_REASON = "No speech was found in this recording.";
const DELETED_REASON = "Deleted from the folder before it could be imported.";
const UNREADABLE_REASON =
	"This recording could not be read. The file may be damaged or in a format that cannot be converted.";

/**
 * The largest recording downloaded to the worker when ffmpeg cannot read its
 * link. Two at once stay within the 8 GiB of disk a worker replica has.
 */
const DOWNLOAD_MAX_BYTES = 2 * 2 ** 30;

/** Disk a download must leave free for everything else on the worker. */
const DOWNLOAD_FREE_BYTES = 2 ** 30;

/**
 * Disk promised to the downloads on this worker whose copies are not yet
 * removed. A download is admitted only if it fits beside them, so two slots
 * starting at once cannot both count the same free space.
 */
let reservedDownloadBytes = 0;

/** ffmpeg could not read even the worker's own copy of the recording. */
class RecordingUnreadableError extends Error {}

/**
 * A piece shorter than this is not sent: a provider refuses audio of a
 * fraction of a second, and nothing can be said in it.
 */
const MIN_PIECE_SECONDS = 1;

/** The provider refused the key, or the key may not use transcription. */
const KEY_REFUSED_STATUSES = new Set([401, 403, 404]);

const PROVIDER_LABELS = { openai: "OpenAI", groq: "Groq" } as const;

const DEFAULT_MODELS = {
	openai: "openai/whisper-1",
	groq: "groq/whisper-large-v3-turbo",
} as const;

/** A project's recordings waiting to be transcribed, oldest first. */
export async function listTranscriptRecordingsToTranscribe(input: {
	projectId: string;
	limit: number;
}): Promise<{ fileIds: string[] }> {
	return {
		fileIds: await listWaitingRecordingFileIds(
			input.projectId,
			input.limit,
		),
	};
}

/**
 * The last word when transcribing a recording kept failing. Reconnecting the
 * folder offers it again, as for a file that could not be copied.
 */
export async function markTranscriptRecordingFailed(input: {
	fileId: string;
}): Promise<void> {
	await setFolderFileOutcome({
		fileId: input.fileId,
		status: TRANSCRIPT_FOLDER_FILE_STATUS.FAILED,
		reason: RECORDING_FAILED_REASON,
	});
}

type RecordingFile = NonNullable<
	Awaited<ReturnType<typeof getTranscriptFolderFile>>
>;

/**
 * Transcribe one recording and store its transcript as a pending context. A
 * recording whose transcript was already stored returns that context, so a
 * retried step never transcribes it twice; one that is gone, silent, too long
 * or no longer wanted is settled here with its reason.
 */
export async function transcribeTranscriptRecording(input: {
	fileId: string;
}): Promise<ImportTranscriptFolderFileOutput> {
	const file = await getTranscriptFolderFile(input.fileId);
	if (!file) {
		return { outcome: "done" };
	}
	const { folder } = file;
	const organizationId = folder.organizationId ?? undefined;

	if (file.contextId) {
		return {
			outcome: "ingest",
			contextId: file.contextId,
			projectId: file.projectId,
			userId: folder.userId,
			organizationId,
		};
	}
	if (
		file.status !== TRANSCRIPT_FOLDER_FILE_STATUS.PENDING &&
		file.status !== TRANSCRIPT_FOLDER_FILE_STATUS.IMPORTING
	) {
		return { outcome: "done" };
	}
	// Disconnected while it waited: it stays pending, and a reconnect resumes it.
	if (folder.disconnectedAt) {
		return { outcome: "waiting" };
	}

	const owner = {
		projectId: file.projectId,
		userId: folder.userId,
		organizationId: folder.organizationId,
	};
	if (!(await connectorMayImport(owner))) {
		await recordTranscriptFolderRead({
			folderId: folder.id,
			error: NO_LONGER_ALLOWED,
		});
		return { outcome: "waiting" };
	}
	const connectionId = await connectorConnectionId(owner);
	if (!connectionId) {
		await recordTranscriptFolderRead({
			folderId: folder.id,
			error: RECONNECT,
		});
		return { outcome: "waiting" };
	}

	// Turned off after the recording was found. One already being transcribed
	// finishes; this one is not started.
	if (!folder.transcribeRecordings) {
		return await settle(file.id, "SKIPPED", RECORDING_SWITCH_OFF_REASON);
	}

	const provider = await resolveRecordingTranscriptionProvider({
		userId: folder.userId,
		organizationId: folder.organizationId,
	});
	if (!provider) {
		return await settle(
			file.id,
			"FAILED",
			RECORDING_TRANSCRIPTION_KEY_REQUIRED,
		);
	}

	const { cancellationSignal: signal } = Context.current();
	const onTick = () => heartbeat("reading recording");
	const getLink = async (): Promise<DriveItemDownloadLink> =>
		(await executeMicrosoftTeamsTool(
			"get_drive_item_download_link",
			{ driveId: folder.driveId, itemId: file.driveItemId },
			folder.userId,
			organizationId,
			connectionId,
		)) as DriveItemDownloadLink;

	const dir = await mkdtemp(join(tmpdir(), "fabric-recording-"));
	try {
		heartbeat("reading recording");
		let link: DriveItemDownloadLink;
		try {
			link = await getLink();
		} catch (error) {
			if (isMicrosoftNotConnectedError(errorMessage(error))) {
				// The recording is fine; the connection is not.
				await recordTranscriptFolderRead({
					folderId: folder.id,
					error: RECONNECT,
				});
				return { outcome: "waiting" };
			}
			throw error;
		}
		if (link.status === "gone") {
			return await settle(file.id, "SKIPPED", DELETED_REASON);
		}

		let recording: RecordingRead;
		try {
			recording = await readRecording({
				url: link.url,
				getLink,
				dir,
				signal,
				onTick,
			});
		} catch (error) {
			if (error instanceof RecordingUnreadableError) {
				// Reading it again would fail the same way.
				return await settle(file.id, "FAILED", UNREADABLE_REASON);
			}
			throw error;
		}
		if (recording.status === "skip") {
			return await settle(file.id, "SKIPPED", recording.reason);
		}
		const { pieces, silences, durationSeconds } = recording;

		let transcribed: Awaited<ReturnType<typeof transcribePieces>>;
		try {
			transcribed = await transcribePieces({
				pieces,
				silences,
				provider,
				userContext: {
					userId: folder.userId,
					organizationId,
					projectId: file.projectId,
				},
				signal,
				onTick,
			});
		} catch (error) {
			const reason = signal.aborted
				? null
				: refusalReason(error, provider.provider);
			if (!reason) {
				throw error;
			}
			// Another attempt would be refused the same way; the reason says
			// what to repair.
			logger.warn(
				"[TranscriptRecording] The provider refused the recording",
				{
					fileId: file.id,
					error: scrubSecrets(errorMessage(error), [provider.apiKey]),
				},
			);
			return await settle(file.id, "FAILED", reason);
		}
		const text = stitchTranscript(transcribed.pieces, silences);
		if (!text) {
			return await settle(file.id, "SKIPPED", NO_SPEECH_REASON);
		}

		// A cancelled attempt stores nothing; the retry writes the transcript.
		signal.throwIfAborted();

		return await storeTranscript({
			file,
			text,
			link,
			durationSeconds,
			model: transcribed.model ?? DEFAULT_MODELS[provider.provider],
			signal,
		});
	} catch (error) {
		throw asActivityFailure(error, signal, [provider.apiKey]);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

async function settle(
	fileId: string,
	status: "SKIPPED" | "FAILED",
	reason: string,
): Promise<ImportTranscriptFolderFileOutput> {
	await setFolderFileOutcome({
		fileId,
		status: TRANSCRIPT_FOLDER_FILE_STATUS[status],
		reason,
	});
	return { outcome: "done" };
}

type RecordingRead =
	| { status: "skip"; reason: string }
	| {
			status: "read";
			pieces: RecordingPiece[];
			silences: Silence[];
			durationSeconds: number | null;
	  };

/**
 * Check the recording's length and sound, then cut its audio. A link can
 * expire or a read break part-way, so a failed read is tried once more from a
 * fresh link; only if that fails too is the recording downloaded to the worker
 * and read from there, and only if it fits the worker's disk. Each try checks
 * and cuts the input it reads, into its own directory, so no piece of a failed
 * try is mistaken for one of the next.
 */
async function readRecording(params: {
	url: string;
	getLink: () => Promise<DriveItemDownloadLink>;
	dir: string;
	signal: AbortSignal;
	onTick: () => void;
}): Promise<RecordingRead> {
	const { dir, signal, onTick } = params;
	const attempt = async (
		input: string,
		name: string,
	): Promise<RecordingRead> => {
		const probe = await probeRecording(input, { signal, onTick });
		if (!probe.hasAudio) {
			return { status: "skip", reason: NO_SOUND_REASON };
		}
		if ((probe.durationSeconds ?? 0) > RECORDING_MAX_SECONDS) {
			return { status: "skip", reason: TOO_LONG_REASON };
		}
		const out = join(dir, name);
		await mkdir(out);
		const { pieces, silences } = await extractRecordingAudio({
			input,
			dir: out,
			durationSeconds: probe.durationSeconds,
			signal,
			onTick,
		});
		return {
			status: "read",
			pieces,
			silences,
			durationSeconds: probe.durationSeconds,
		};
	};
	const giveUp = (error: unknown) =>
		error instanceof MediaToolMissingError || signal.aborted;

	try {
		return await attempt(params.url, "a1");
	} catch (error) {
		if (giveUp(error)) {
			throw error;
		}
		logger.warn(
			"[TranscriptRecording] Reading the link failed; trying a fresh one",
			{
				error: redactLinks(errorMessage(error)),
			},
		);
	}
	const fresh = await params.getLink();
	if (fresh.status === "gone") {
		throw new Error("The recording was deleted while it was being read.");
	}
	try {
		return await attempt(fresh.url, "a2");
	} catch (error) {
		if (giveUp(error)) {
			throw error;
		}
		logger.warn(
			"[TranscriptRecording] Reading the link failed again; downloading the recording",
			{ error: redactLinks(errorMessage(error)) },
		);
	}
	const reservation = await reserveDownloadSpace(fresh.size, dir);
	const local = join(dir, "recording.mp4");
	try {
		await downloadToFile(fresh.url, local, {
			signal,
			onTick,
			maxBytes: reservation.bytes,
		});
		try {
			return await attempt(local, "a3");
		} catch (error) {
			if (giveUp(error)) {
				throw error;
			}
			logger.warn(
				"[TranscriptRecording] The downloaded recording is unreadable",
				{
					error: redactLinks(errorMessage(error)),
				},
			);
			throw new RecordingUnreadableError(
				redactLinks(errorMessage(error)),
			);
		}
	} finally {
		// Only the small audio pieces are kept; the copy's disk is free again.
		await rm(local, { force: true });
		reservation.release();
	}
}

/**
 * Promise disk to a download to the worker. The download may write no more
 * than the bytes promised; a recording whose size Microsoft did not report is
 * promised the most a download may be. It is refused, so the attempt fails
 * and is retried from the link, when that is over 2 GiB or would leave less
 * than 1 GiB free beside the other downloads under way. A full disk fails
 * every activity on the worker.
 */
async function reserveDownloadSpace(
	size: number,
	dir: string,
): Promise<{ bytes: number; release: () => void }> {
	const bytes = size > 0 ? size : DOWNLOAD_MAX_BYTES;
	const disk = await statfs(dir);
	const free = Number(disk.bavail) * Number(disk.bsize);
	// Checked and taken with no await between, so two downloads starting at
	// once see each other's promise.
	if (
		bytes > DOWNLOAD_MAX_BYTES ||
		reservedDownloadBytes + bytes + DOWNLOAD_FREE_BYTES > free
	) {
		throw new Error(
			"The recording could not be read from its link, and it is too large to download to the worker.",
		);
	}
	reservedDownloadBytes += bytes;
	let released = false;
	return {
		bytes,
		release: () => {
			if (!released) {
				released = true;
				reservedDownloadBytes -= bytes;
			}
		},
	};
}

/**
 * Each piece through the organization's provider, one at a time. A piece
 * that is silent throughout, or too short to hold speech, is not sent. The
 * heartbeat keeps going while the provider works, and a cancelled attempt
 * stops before its next piece and aborts the one in flight.
 */
async function transcribePieces(params: {
	pieces: RecordingPiece[];
	silences: Silence[];
	provider: NonNullable<
		Awaited<ReturnType<typeof resolveRecordingTranscriptionProvider>>
	>;
	userContext: { userId: string; organizationId?: string; projectId: string };
	signal: AbortSignal;
	onTick: () => void;
}): Promise<{
	pieces: Parameters<typeof stitchTranscript>[0];
	model: string | null;
}> {
	const out: Parameters<typeof stitchTranscript>[0] = [];
	let model: string | null = null;
	for (const [index, piece] of params.pieces.entries()) {
		params.signal.throwIfAborted();
		heartbeat(`transcribing piece ${index + 1} of ${params.pieces.length}`);
		if (
			piece.endSecond - piece.startSecond < MIN_PIECE_SECONDS ||
			isWithinSilence(piece.startSecond, piece.endSecond, params.silences)
		) {
			continue;
		}
		const audio = await readFile(piece.path);
		const result = await withTicks(params.onTick, () =>
			transcribeAudioWithProvider(new Uint8Array(audio), {
				provider: params.provider.provider,
				apiKey: params.provider.apiKey,
				baseUrl: params.provider.baseUrl,
				userContext: params.userContext,
				abortSignal: params.signal,
			}),
		);
		model ??= result.metadata.model;
		out.push({
			startSecond: piece.startSecond,
			text: result.transcript,
			segments: result.segments ?? [],
		});
		// The piece is no longer needed; a long recording's pieces add up.
		await rm(piece.path, { force: true });
	}
	return { pieces: out, model };
}

async function storeTranscript(params: {
	file: RecordingFile;
	text: string;
	link: Extract<DriveItemDownloadLink, { status: "ok" }>;
	durationSeconds: number | null;
	model: string;
	signal: AbortSignal;
}): Promise<ImportTranscriptFolderFileOutput> {
	const { file, text, link } = params;
	const { folder } = file;
	const organizationId = folder.organizationId ?? undefined;
	const bytes = Buffer.from(text, "utf8");
	// Fixed per file, so a retried step writes the same object again.
	const s3Path = `projects/${file.projectId}/ctx_folder_${file.id}.txt`;
	const bucket = config.storage.bucketNames.projectContexts;
	heartbeat("storing transcript");
	await uploadFile(s3Path, bytes, { bucket, contentType: "text/plain" });
	// Cancelled during the upload: no context. The object is overwritten by
	// the retry, which writes the same path.
	params.signal.throwIfAborted();

	const meetingSubject = file.name.replace(/\.[^/.]+$/, "");
	const { contextId } = await createFolderFileContext({
		fileId: file.id,
		projectId: file.projectId,
		s3Path,
		s3Bucket: bucket,
		// The ingest reads the format from the name: the stored file is text.
		originalFilename: `${meetingSubject}.txt`,
		mimeType: "text/plain",
		fileSize: bytes.byteLength,
		metadata: {
			title: meetingSubject,
			provider: ONEDRIVE_TRANSCRIPT_PROVIDER,
			...(link.provider ? { driveProvider: link.provider } : {}),
			transcriptSource:
				link.provider === "sharepoint" ? "sharepoint" : "onedrive",
			meetingSubject,
			transcriptFolderId: folder.id,
			transcriptFolderName: folder.name,
			driveItemId: file.driveItemId,
			importedAt: new Date().toISOString(),
			recording: {
				name: file.name,
				size: link.size,
				durationSeconds: params.durationSeconds,
				model: params.model,
			},
		},
		userId: folder.userId,
		organizationId,
	});

	logger.info("[TranscriptRecording] Recording transcribed for import", {
		fileId: file.id,
		contextId,
		projectId: file.projectId,
	});
	return {
		outcome: "ingest",
		contextId,
		projectId: file.projectId,
		userId: folder.userId,
		organizationId,
	};
}

/**
 * What the file says when the provider refused a piece, or null when the
 * failure was not a refusal. A refused key, or one that may not use the
 * transcription model, is repaired in the organization's AI settings.
 */
function refusalReason(
	error: unknown,
	provider: keyof typeof PROVIDER_LABELS,
): string | null {
	const status = (error as { statusCode?: unknown } | null)?.statusCode;
	const label = PROVIDER_LABELS[provider];
	if (typeof status === "number" && KEY_REFUSED_STATUSES.has(status)) {
		return `${label} refused the organization's key for transcription. Check the key in the organization's AI settings, then reconnect the folder to try again.`;
	}
	if (status === 400) {
		return `${label} refused this recording's audio, so it could not be transcribed.`;
	}
	return null;
}

/**
 * What Temporal stores of a failure. A cancellation goes through as it is. A
 * worker without ffmpeg will not change on another attempt. Any other failure
 * is retried, carrying only its message with links and the key taken out: a
 * provider can echo the key in an error, and Temporal keeps the message in
 * the workflow's history.
 */
function asActivityFailure(
	error: unknown,
	signal: AbortSignal,
	secrets: string[],
): unknown {
	if (signal.aborted) {
		return error;
	}
	if (error instanceof MediaToolMissingError) {
		return ApplicationFailure.nonRetryable(
			error.message,
			"MediaToolMissing",
		);
	}
	return ApplicationFailure.retryable(
		scrubSecrets(redactLinks(errorMessage(error)), secrets),
		error instanceof Error ? error.name : "Error",
	);
}
