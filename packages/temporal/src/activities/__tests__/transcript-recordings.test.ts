/**
 * Transcribing a connected folder's MP4 meeting recordings (Fizzy #3634).
 *
 * What the card and the design pin: the same access checks as a transcript
 * file; the folder's switch; the organization's own OpenAI or Groq key or a
 * clear failure; a reason for every recording that is not transcribed; no
 * text sent for silence; no context unless a transcript exists; a stored
 * plain-text transcript the ingest reads as is; and nothing of the recording
 * left on the worker.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	getFile: vi.fn(),
	listWaiting: vi.fn(),
	recordRead: vi.fn(),
	setOutcome: vi.fn(),
	createFolderFileContext: vi.fn(),
	ownConnection: vi.fn(),
	canCreate: vi.fn(),
	projectFindUnique: vi.fn(),
	executeTool: vi.fn(),
	uploadFile: vi.fn(),
	resolveProvider: vi.fn(),
	transcribe: vi.fn(),
	probe: vi.fn(),
	extract: vi.fn(),
	downloadToFile: vi.fn(),
	readFile: vi.fn(),
	mkdtemp: vi.fn(),
	mkdir: vi.fn(),
	rm: vi.fn(),
	statfs: vi.fn(),
	heartbeat: vi.fn(),
	withTicks: vi.fn(),
	cancel: new AbortController(),
}));

vi.mock("node:fs/promises", () => ({
	mkdtemp: mocks.mkdtemp,
	mkdir: mocks.mkdir,
	readFile: mocks.readFile,
	rm: mocks.rm,
	statfs: mocks.statfs,
}));

vi.mock("@repo/database", () => ({
	canCreateProjectContexts: mocks.canCreate,
	createFolderFileContext: mocks.createFolderFileContext,
	db: { project: { findUnique: mocks.projectFindUnique } },
	getTranscriptFolderFile: mocks.getFile,
	listWaitingRecordingFileIds: mocks.listWaiting,
	recordTranscriptFolderRead: mocks.recordRead,
	resolveOwnWorkflowIntegrationForProvider: mocks.ownConnection,
	setFolderFileOutcome: mocks.setOutcome,
	TRANSCRIPT_FOLDER_FILE_STATUS: {
		PENDING: "PENDING",
		IMPORTING: "IMPORTING",
		IMPORTED: "IMPORTED",
		DUPLICATE: "DUPLICATE",
		SKIPPED: "SKIPPED",
		FAILED: "FAILED",
	},
}));

vi.mock("@repo/ai", () => ({
	RECORDING_TRANSCRIPTION_KEY_REQUIRED:
		"Transcribing recordings needs an OpenAI or Groq key in the organization's AI settings.",
	resolveRecordingTranscriptionProvider: mocks.resolveProvider,
}));

vi.mock("@repo/fabric-ai", () => ({
	transcribeAudioWithProvider: mocks.transcribe,
}));

vi.mock("@repo/integrations/microsoft", () => ({
	executeMicrosoftTeamsTool: mocks.executeTool,
	isMicrosoftNotConnectedError: (message: string) =>
		message.includes("Microsoft not connected"),
}));

vi.mock("@repo/config", () => ({
	config: { storage: { bucketNames: { projectContexts: "contexts" } } },
}));

vi.mock("@repo/storage", () => ({ uploadFile: mocks.uploadFile }));

vi.mock("@repo/logs", () => ({
	logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

vi.mock("@temporalio/activity", async () => {
	const { ApplicationFailure } =
		await vi.importActual<typeof import("@temporalio/common")>(
			"@temporalio/common",
		);
	return {
		ApplicationFailure,
		Context: {
			current: () => ({ cancellationSignal: mocks.cancel.signal }),
		},
		heartbeat: mocks.heartbeat,
	};
});

vi.mock("../lib/recording-media", async () => {
	const actual = await vi.importActual<
		typeof import("../lib/recording-media")
	>("../lib/recording-media");
	return {
		...actual,
		downloadToFile: mocks.downloadToFile,
		extractRecordingAudio: mocks.extract,
		probeRecording: mocks.probe,
		withTicks: mocks.withTicks,
	};
});

import { ApplicationFailure } from "@temporalio/common";
import { MediaToolMissingError } from "../lib/recording-media";
import {
	listTranscriptRecordingsToTranscribe,
	markTranscriptRecordingFailed,
	transcribeTranscriptRecording,
} from "../transcript-recordings";

const LINK =
	"https://example-my.sharepoint.com/personal/dev/_layouts/15/download.aspx?tempauth=secret";

function recordingFile(overrides: Record<string, unknown> = {}) {
	return {
		id: "file-1",
		projectId: "project-1",
		driveItemId: "drive-item-1",
		name: "Weekly sync 2026-03-04.mp4",
		size: null,
		status: "PENDING",
		contextId: null,
		...overrides,
		folder: {
			id: "folder-1",
			name: "Recordings",
			driveId: "drive-1",
			disconnectedAt: null,
			transcribeRecordings: true,
			userId: "user-1",
			organizationId: "org-1",
			...((overrides.folder as Record<string, unknown>) ?? {}),
		},
	};
}

function linkResult(overrides: Record<string, unknown> = {}) {
	return {
		status: "ok",
		name: "Weekly sync 2026-03-04.mp4",
		size: 1_500_000_000,
		mimeType: "video/mp4",
		provider: "sharepoint",
		url: LINK,
		...overrides,
	};
}

const PIECES = [
	{ path: "/tmp/rec/a1/piece-000.mp3", startSecond: 0, endSecond: 600.02 },
	{ path: "/tmp/rec/a1/piece-001.mp3", startSecond: 600.02, endSecond: 900 },
];

function transcription(text: string, segments: unknown[]) {
	return {
		transcript: text,
		segments,
		success: true,
		metadata: {
			model: "openai/whisper-1",
			executionMode: "hybrid",
			durationMs: 5,
		},
	};
}

const GIB = 2 ** 30;

beforeEach(() => {
	vi.clearAllMocks();
	mocks.cancel = new AbortController();
	mocks.withTicks.mockImplementation(
		(_onTick: () => void, run: () => Promise<unknown>) => run(),
	);
	// 10 GiB free in the temporary directory.
	mocks.statfs.mockResolvedValue({ bavail: (10 * GIB) / 4096, bsize: 4096 });
	mocks.getFile.mockResolvedValue(recordingFile());
	mocks.projectFindUnique.mockResolvedValue({ organizationId: "org-1" });
	mocks.canCreate.mockResolvedValue(true);
	mocks.ownConnection.mockResolvedValue({ id: "conn-1" });
	mocks.resolveProvider.mockResolvedValue({
		provider: "openai",
		apiKey: "sk-org",
		baseUrl: null,
	});
	mocks.executeTool.mockResolvedValue(linkResult());
	mocks.probe.mockResolvedValue({ durationSeconds: 900, hasAudio: true });
	mocks.extract.mockResolvedValue({ pieces: PIECES, silences: [] });
	mocks.readFile.mockResolvedValue(Buffer.from("mp3"));
	mocks.mkdtemp.mockResolvedValue("/tmp/rec");
	mocks.mkdir.mockResolvedValue(undefined);
	mocks.rm.mockResolvedValue(undefined);
	mocks.uploadFile.mockResolvedValue(undefined);
	mocks.createFolderFileContext.mockResolvedValue({ contextId: "context-1" });
	mocks.transcribe
		.mockResolvedValueOnce(
			transcription("Hello. Agenda.", [
				{ text: " Hello.", startSecond: 1, endSecond: 2 },
				{ text: " Agenda.", startSecond: 3, endSecond: 4 },
			]),
		)
		.mockResolvedValueOnce(
			transcription("Next steps.", [
				{ text: " Next steps.", startSecond: 2, endSecond: 3 },
			]),
		);
});

describe("transcribeTranscriptRecording", () => {
	it("stores a plain-text transcript with timed lines and hands it to the ingest", async () => {
		const result = await transcribeTranscriptRecording({
			fileId: "file-1",
		});

		expect(result).toEqual({
			outcome: "ingest",
			contextId: "context-1",
			projectId: "project-1",
			userId: "user-1",
			organizationId: "org-1",
		});
		expect(mocks.executeTool).toHaveBeenCalledWith(
			"get_drive_item_download_link",
			{ driveId: "drive-1", itemId: "drive-item-1" },
			"user-1",
			"org-1",
			"conn-1",
		);
		const [s3Path, bytes, options] = mocks.uploadFile.mock.calls[0] ?? [];
		expect(s3Path).toBe("projects/project-1/ctx_folder_file-1.txt");
		expect(options).toEqual({
			bucket: "contexts",
			contentType: "text/plain",
		});
		expect(Buffer.from(bytes).toString("utf8")).toBe(
			"[00:00:01] Hello.\n[00:00:03] Agenda.\n[00:10:02] Next steps.",
		);
		const context = mocks.createFolderFileContext.mock.calls[0]?.[0];
		expect(context).toMatchObject({
			fileId: "file-1",
			projectId: "project-1",
			s3Path: "projects/project-1/ctx_folder_file-1.txt",
			s3Bucket: "contexts",
			originalFilename: "Weekly sync 2026-03-04.txt",
			mimeType: "text/plain",
			userId: "user-1",
			organizationId: "org-1",
			metadata: {
				title: "Weekly sync 2026-03-04",
				provider: "onedrive-folder",
				driveProvider: "sharepoint",
				transcriptSource: "sharepoint",
				meetingSubject: "Weekly sync 2026-03-04",
				transcriptFolderId: "folder-1",
				transcriptFolderName: "Recordings",
				driveItemId: "drive-item-1",
				recording: {
					name: "Weekly sync 2026-03-04.mp4",
					size: 1_500_000_000,
					durationSeconds: 900,
					model: "openai/whisper-1",
				},
			},
		});
		expect(context.fileSize).toBe(Buffer.from(bytes).byteLength);
	});

	it("transcribes each piece with the organization's key, as the folder's connector", async () => {
		await transcribeTranscriptRecording({ fileId: "file-1" });

		expect(mocks.resolveProvider).toHaveBeenCalledWith({
			userId: "user-1",
			organizationId: "org-1",
		});
		expect(mocks.transcribe).toHaveBeenCalledTimes(2);
		expect(mocks.transcribe.mock.calls[0]?.[1]).toEqual({
			provider: "openai",
			apiKey: "sk-org",
			baseUrl: null,
			userContext: {
				userId: "user-1",
				organizationId: "org-1",
				projectId: "project-1",
			},
			abortSignal: mocks.cancel.signal,
		});
		expect(mocks.extract.mock.calls[0]?.[0]).toMatchObject({
			input: LINK,
			durationSeconds: 900,
		});
	});

	it("goes straight to the ingest when the transcript was already stored", async () => {
		mocks.getFile.mockResolvedValue(
			recordingFile({ contextId: "context-9", status: "IMPORTING" }),
		);

		expect(
			await transcribeTranscriptRecording({ fileId: "file-1" }),
		).toEqual({
			outcome: "ingest",
			contextId: "context-9",
			projectId: "project-1",
			userId: "user-1",
			organizationId: "org-1",
		});
		expect(mocks.executeTool).not.toHaveBeenCalled();
		expect(mocks.transcribe).not.toHaveBeenCalled();
	});

	it("leaves a recording no longer waiting alone", async () => {
		mocks.getFile.mockResolvedValue(recordingFile({ status: "SKIPPED" }));

		expect(
			await transcribeTranscriptRecording({ fileId: "file-1" }),
		).toEqual({
			outcome: "done",
		});
		expect(mocks.setOutcome).not.toHaveBeenCalled();
	});

	it("leaves a recording of a disconnected folder waiting", async () => {
		mocks.getFile.mockResolvedValue(
			recordingFile({ folder: { disconnectedAt: new Date() } }),
		);

		expect(
			await transcribeTranscriptRecording({ fileId: "file-1" }),
		).toEqual({
			outcome: "waiting",
		});
	});

	it("reads nothing for someone who lost access, and says so on the folder", async () => {
		mocks.canCreate.mockResolvedValue(false);

		expect(
			await transcribeTranscriptRecording({ fileId: "file-1" }),
		).toEqual({
			outcome: "waiting",
		});
		expect(mocks.recordRead).toHaveBeenCalledWith({
			folderId: "folder-1",
			error: expect.stringContaining("can no longer add context"),
		});
		expect(mocks.executeTool).not.toHaveBeenCalled();
	});

	it("waits for a reconnect when the connector has no Microsoft connection of their own", async () => {
		mocks.ownConnection.mockResolvedValue(null);

		expect(
			await transcribeTranscriptRecording({ fileId: "file-1" }),
		).toEqual({
			outcome: "waiting",
		});
		expect(mocks.recordRead).toHaveBeenCalledWith({
			folderId: "folder-1",
			error: expect.stringContaining("Reconnect the folder"),
		});
	});

	it("waits for a reconnect when the Microsoft connection fails", async () => {
		mocks.executeTool.mockRejectedValue(
			new Error("Microsoft not connected"),
		);

		expect(
			await transcribeTranscriptRecording({ fileId: "file-1" }),
		).toEqual({
			outcome: "waiting",
		});
		expect(mocks.rm).toHaveBeenCalledWith("/tmp/rec", {
			recursive: true,
			force: true,
		});
	});

	it("skips a recording whose folder's switch was turned off while it waited", async () => {
		mocks.getFile.mockResolvedValue(
			recordingFile({ folder: { transcribeRecordings: false } }),
		);

		expect(
			await transcribeTranscriptRecording({ fileId: "file-1" }),
		).toEqual({
			outcome: "done",
		});
		expect(mocks.setOutcome).toHaveBeenCalledWith({
			fileId: "file-1",
			status: "SKIPPED",
			reason: "Recording transcription is off for this folder.",
		});
		expect(mocks.executeTool).not.toHaveBeenCalled();
	});

	it("fails, saying which key to add, when the organization has no OpenAI or Groq key", async () => {
		mocks.resolveProvider.mockResolvedValue(null);

		expect(
			await transcribeTranscriptRecording({ fileId: "file-1" }),
		).toEqual({
			outcome: "done",
		});
		expect(mocks.setOutcome).toHaveBeenCalledWith({
			fileId: "file-1",
			status: "FAILED",
			reason: "Transcribing recordings needs an OpenAI or Groq key in the organization's AI settings.",
		});
		expect(mocks.executeTool).not.toHaveBeenCalled();
	});

	it.each([
		[
			"deleted",
			() => mocks.executeTool.mockResolvedValue({ status: "gone" }),
			"Deleted from the folder before it could be imported.",
		],
		[
			"without sound",
			() =>
				mocks.probe.mockResolvedValue({
					durationSeconds: 900,
					hasAudio: false,
				}),
			"This recording has no sound.",
		],
		[
			"longer than three hours",
			() =>
				mocks.probe.mockResolvedValue({
					durationSeconds: 3 * 3600 + 1,
					hasAudio: true,
				}),
			"Longer than 3 hours. Recordings up to 3 hours are transcribed.",
		],
	])(
		"skips a recording %s, saying why, and creates no context",
		async (_case, arrange, reason) => {
			arrange();

			expect(
				await transcribeTranscriptRecording({ fileId: "file-1" }),
			).toEqual({
				outcome: "done",
			});
			expect(mocks.setOutcome).toHaveBeenCalledWith({
				fileId: "file-1",
				status: "SKIPPED",
				reason,
			});
			expect(mocks.transcribe).not.toHaveBeenCalled();
			expect(mocks.createFolderFileContext).not.toHaveBeenCalled();
		},
	);

	it("sends no silent piece to the provider", async () => {
		mocks.extract.mockResolvedValue({
			pieces: PIECES,
			silences: [{ start: 600, end: 900 }],
		});

		await transcribeTranscriptRecording({ fileId: "file-1" });

		expect(mocks.transcribe).toHaveBeenCalledTimes(1);
	});

	it("sends no piece too short to transcribe", async () => {
		mocks.extract.mockResolvedValue({
			pieces: [
				PIECES[0],
				{
					path: "/tmp/rec/a1/piece-001.mp3",
					startSecond: 600.02,
					endSecond: 600.3,
				},
			],
			silences: [],
		});

		await transcribeTranscriptRecording({ fileId: "file-1" });

		expect(mocks.transcribe).toHaveBeenCalledTimes(1);
	});

	it("skips a recording in which nothing was said, and creates no context", async () => {
		mocks.transcribe.mockReset();
		mocks.transcribe.mockResolvedValue(
			transcription("Thank you for watching.", [
				{
					text: "Thank you for watching.",
					startSecond: 100,
					endSecond: 102,
				},
			]),
		);
		mocks.extract.mockResolvedValue({
			pieces: [PIECES[0]],
			silences: [{ start: 90, end: 110 }],
		});

		expect(
			await transcribeTranscriptRecording({ fileId: "file-1" }),
		).toEqual({
			outcome: "done",
		});
		expect(mocks.setOutcome).toHaveBeenCalledWith({
			fileId: "file-1",
			status: "SKIPPED",
			reason: "No speech was found in this recording.",
		});
		expect(mocks.uploadFile).not.toHaveBeenCalled();
		expect(mocks.createFolderFileContext).not.toHaveBeenCalled();
	});

	it("reads the recording again from a fresh link when the first read fails", async () => {
		mocks.extract
			.mockRejectedValueOnce(new Error("ffmpeg exited with code 1: 403"))
			.mockResolvedValueOnce({ pieces: PIECES, silences: [] });

		await transcribeTranscriptRecording({ fileId: "file-1" });

		expect(mocks.executeTool).toHaveBeenCalledTimes(2);
		expect(mocks.extract).toHaveBeenCalledTimes(2);
		expect(mocks.downloadToFile).not.toHaveBeenCalled();
	});

	it("tries a fresh link when the recording cannot even be checked over the first", async () => {
		mocks.probe
			.mockRejectedValueOnce(new Error("ffprobe exited with code 1: 403"))
			.mockResolvedValueOnce({ durationSeconds: 900, hasAudio: true });

		const result = await transcribeTranscriptRecording({
			fileId: "file-1",
		});

		expect(result).toMatchObject({ outcome: "ingest" });
		expect(mocks.executeTool).toHaveBeenCalledTimes(2);
		expect(mocks.probe).toHaveBeenCalledTimes(2);
		expect(mocks.extract).toHaveBeenCalledTimes(1);
	});

	it("checks the length and sound of the downloaded copy when the link cannot be checked", async () => {
		mocks.probe.mockImplementation(async (input: string) => {
			if (input.startsWith("https://")) {
				throw new Error("ffprobe exited with code 1");
			}
			return { durationSeconds: 4 * 60 * 60, hasAudio: true };
		});

		const result = await transcribeTranscriptRecording({
			fileId: "file-1",
		});

		expect(result).toEqual({ outcome: "done" });
		expect(mocks.probe.mock.calls[2]?.[0]).toBe("/tmp/rec/recording.mp4");
		expect(mocks.setOutcome).toHaveBeenCalledWith({
			fileId: "file-1",
			status: "SKIPPED",
			reason: "Longer than 3 hours. Recordings up to 3 hours are transcribed.",
		});
		expect(mocks.extract).not.toHaveBeenCalled();
		expect(mocks.rm).toHaveBeenCalledWith("/tmp/rec/recording.mp4", {
			force: true,
		});
	});

	it("downloads the recording to the worker only when reading the link keeps failing", async () => {
		mocks.extract
			.mockRejectedValueOnce(new Error("ffmpeg exited with code 1"))
			.mockRejectedValueOnce(new Error("ffmpeg exited with code 1"))
			.mockResolvedValueOnce({ pieces: PIECES, silences: [] });

		await transcribeTranscriptRecording({ fileId: "file-1" });

		expect(mocks.downloadToFile).toHaveBeenCalledWith(
			LINK,
			"/tmp/rec/recording.mp4",
			expect.anything(),
		);
		expect(mocks.extract.mock.calls[2]?.[0].input).toBe(
			"/tmp/rec/recording.mp4",
		);
		// The copy goes as soon as its audio is cut.
		expect(mocks.rm).toHaveBeenCalledWith("/tmp/rec/recording.mp4", {
			force: true,
		});
	});

	it.each([
		[1_500_000_000, 1_500_000_000],
		// Microsoft reported no size: the most a download may be.
		[0, 2 * GIB],
	])(
		"lets a download of a recording reported as %d bytes write at most %d",
		async (size, maxBytes) => {
			mocks.extract
				.mockRejectedValueOnce(new Error("ffmpeg exited with code 1"))
				.mockRejectedValueOnce(new Error("ffmpeg exited with code 1"))
				.mockResolvedValueOnce({ pieces: PIECES, silences: [] });
			mocks.executeTool.mockResolvedValue(linkResult({ size }));

			await transcribeTranscriptRecording({ fileId: "file-1" });

			expect(mocks.downloadToFile.mock.calls[0]?.[2]).toMatchObject({
				maxBytes,
			});
		},
	);

	it("does not admit a second download that would share the same free disk", async () => {
		// 4.5 GiB free: one 2 GiB download leaves its 1 GiB, two would not.
		mocks.statfs.mockResolvedValue({
			bavail: (4.5 * GIB) / 4096,
			bsize: 4096,
		});
		mocks.executeTool.mockResolvedValue(linkResult({ size: 2 * GIB }));
		mocks.extract.mockImplementation(
			async ({ input }: { input: string }) => {
				if (input.startsWith("https://")) {
					throw new Error("ffmpeg exited with code 1");
				}
				return { pieces: PIECES, silences: [] };
			},
		);
		mocks.transcribe.mockResolvedValue(
			transcription("Hi.", [
				{ text: " Hi.", startSecond: 1, endSecond: 2 },
			]),
		);
		let finishDownload = () => {};
		mocks.downloadToFile.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					finishDownload = resolve;
				}),
		);

		const first = transcribeTranscriptRecording({ fileId: "file-1" });
		await vi.waitFor(() => expect(mocks.downloadToFile).toHaveBeenCalled());

		await expect(
			transcribeTranscriptRecording({ fileId: "file-1" }),
		).rejects.toThrow("too large to download");

		finishDownload();
		await expect(first).resolves.toMatchObject({ outcome: "ingest" });

		// The first copy is gone, so its disk is free again.
		await expect(
			transcribeTranscriptRecording({ fileId: "file-1" }),
		).resolves.toMatchObject({ outcome: "ingest" });
		expect(mocks.downloadToFile).toHaveBeenCalledTimes(2);
	});

	it("does not download a recording larger than 2 GiB to the worker", async () => {
		mocks.extract.mockRejectedValue(new Error("ffmpeg exited with code 1"));
		mocks.executeTool.mockResolvedValue(linkResult({ size: 2 * GIB + 1 }));

		await expect(
			transcribeTranscriptRecording({ fileId: "file-1" }),
		).rejects.toThrow("too large to download");
		expect(mocks.downloadToFile).not.toHaveBeenCalled();
	});

	it("does not download a recording that would leave the worker less than 1 GiB of disk", async () => {
		mocks.extract.mockRejectedValue(new Error("ffmpeg exited with code 1"));
		mocks.statfs.mockResolvedValue({
			bavail: (2 * GIB) / 4096,
			bsize: 4096,
		});

		await expect(
			transcribeTranscriptRecording({ fileId: "file-1" }),
		).rejects.toThrow("too large to download");
		expect(mocks.downloadToFile).not.toHaveBeenCalled();
	});

	it("fails a recording the worker cannot read even from its own copy, saying so, without trying again", async () => {
		mocks.extract.mockRejectedValue(
			new Error("ffmpeg exited with code 1: moov atom not found"),
		);

		const result = await transcribeTranscriptRecording({
			fileId: "file-1",
		});

		expect(result).toEqual({ outcome: "done" });
		expect(mocks.downloadToFile).toHaveBeenCalledTimes(1);
		expect(mocks.setOutcome).toHaveBeenCalledWith({
			fileId: "file-1",
			status: "FAILED",
			reason: "This recording could not be read. The file may be damaged or in a format that cannot be converted.",
		});
		expect(mocks.transcribe).not.toHaveBeenCalled();
	});

	it("keeps the heartbeat going while the provider transcribes each piece", async () => {
		await transcribeTranscriptRecording({ fileId: "file-1" });

		expect(mocks.withTicks).toHaveBeenCalledTimes(2);
		mocks.heartbeat.mockClear();
		mocks.withTicks.mock.calls[0]?.[0]();
		expect(mocks.heartbeat).toHaveBeenCalledTimes(1);
	});

	it("stops between pieces once the activity is cancelled, and stores nothing", async () => {
		mocks.transcribe.mockReset();
		mocks.transcribe.mockImplementationOnce(async () => {
			mocks.cancel.abort(new Error("Activity cancelled"));
			return transcription("Hello.", [
				{ text: " Hello.", startSecond: 1, endSecond: 2 },
			]);
		});

		const failure = await transcribeTranscriptRecording({
			fileId: "file-1",
		}).catch((error: unknown) => error);

		// The cancellation itself, for Temporal to see as one.
		expect(failure).toMatchObject({ message: "Activity cancelled" });
		expect(failure).not.toBeInstanceOf(ApplicationFailure);
		expect(mocks.transcribe).toHaveBeenCalledTimes(1);
		expect(mocks.uploadFile).not.toHaveBeenCalled();
	});

	it("creates no context when the attempt is cancelled during the upload", async () => {
		mocks.uploadFile.mockImplementation(async () => {
			mocks.cancel.abort(new Error("Activity cancelled"));
		});

		await expect(
			transcribeTranscriptRecording({ fileId: "file-1" }),
		).rejects.toThrow("Activity cancelled");
		expect(mocks.uploadFile).toHaveBeenCalledTimes(1);
		expect(mocks.createFolderFileContext).not.toHaveBeenCalled();
	});

	it("removes everything it wrote, whether it succeeds or fails", async () => {
		await transcribeTranscriptRecording({ fileId: "file-1" });
		expect(mocks.rm).toHaveBeenLastCalledWith("/tmp/rec", {
			recursive: true,
			force: true,
		});

		mocks.rm.mockClear();
		mocks.transcribe.mockReset();
		mocks.transcribe.mockRejectedValue(new Error("socket hang up"));
		await expect(
			transcribeTranscriptRecording({ fileId: "file-1" }),
		).rejects.toThrow("socket hang up");
		expect(mocks.rm).toHaveBeenLastCalledWith("/tmp/rec", {
			recursive: true,
			force: true,
		});
	});

	it.each([401, 403, 404])(
		"fails a recording whose key the provider refuses (%d), saying where to fix the key, without trying again",
		async (statusCode) => {
			mocks.transcribe.mockReset();
			mocks.transcribe.mockRejectedValue(
				Object.assign(new Error("Incorrect API key provided"), {
					statusCode,
				}),
			);

			const result = await transcribeTranscriptRecording({
				fileId: "file-1",
			});

			expect(result).toEqual({ outcome: "done" });
			expect(mocks.setOutcome).toHaveBeenCalledWith({
				fileId: "file-1",
				status: "FAILED",
				reason: "OpenAI refused the organization's key for transcription. Check the key in the organization's AI settings, then reconnect the folder to try again.",
			});
			expect(mocks.transcribe).toHaveBeenCalledTimes(1);
			expect(mocks.uploadFile).not.toHaveBeenCalled();
		},
	);

	it("names Groq when it is Groq that refuses the key", async () => {
		mocks.resolveProvider.mockResolvedValue({
			provider: "groq",
			apiKey: "gsk-org",
			baseUrl: null,
		});
		mocks.transcribe.mockReset();
		mocks.transcribe.mockRejectedValue(
			Object.assign(new Error("Invalid API Key"), { statusCode: 401 }),
		);

		await transcribeTranscriptRecording({ fileId: "file-1" });

		expect(mocks.setOutcome).toHaveBeenCalledWith(
			expect.objectContaining({
				status: "FAILED",
				reason: expect.stringMatching(
					/^Groq refused the organization's key/,
				),
			}),
		);
	});

	it("fails a recording whose audio the provider refuses, without trying again", async () => {
		mocks.transcribe.mockReset();
		mocks.transcribe.mockRejectedValue(
			Object.assign(new Error("Invalid file format."), {
				statusCode: 400,
			}),
		);

		const result = await transcribeTranscriptRecording({
			fileId: "file-1",
		});

		expect(result).toEqual({ outcome: "done" });
		expect(mocks.setOutcome).toHaveBeenCalledWith({
			fileId: "file-1",
			status: "FAILED",
			reason: "OpenAI refused this recording's audio, so it could not be transcribed.",
		});
	});

	it("keeps the key and the link out of a failure that is retried", async () => {
		mocks.transcribe.mockReset();
		mocks.transcribe.mockRejectedValue(
			Object.assign(new Error(`Proxy error for key sk-org at ${LINK}`), {
				statusCode: 502,
				cause: new Error("key sk-org"),
			}),
		);

		const failure = await transcribeTranscriptRecording({
			fileId: "file-1",
		}).catch((error: unknown) => error);

		expect(failure).toBeInstanceOf(ApplicationFailure);
		expect(failure).toMatchObject({ nonRetryable: false });
		const stored = JSON.stringify({
			message: (failure as Error).message,
			cause: (failure as Error).cause,
		});
		expect(stored).not.toContain("sk-org");
		expect(stored).not.toContain("tempauth");
		expect(mocks.setOutcome).not.toHaveBeenCalled();
	});

	it("does not settle a refusal that arrives after the attempt was cancelled", async () => {
		mocks.transcribe.mockReset();
		mocks.transcribe.mockImplementation(async () => {
			mocks.cancel.abort(new Error("Activity cancelled"));
			throw Object.assign(new Error("Incorrect API key provided"), {
				statusCode: 401,
			});
		});

		const failure = await transcribeTranscriptRecording({
			fileId: "file-1",
		}).catch((error: unknown) => error);

		expect(failure).not.toBeInstanceOf(ApplicationFailure);
		expect(mocks.setOutcome).not.toHaveBeenCalled();
	});

	it("does not retry on a worker without ffmpeg, and says so", async () => {
		mocks.probe.mockRejectedValue(new MediaToolMissingError());

		const failure = await transcribeTranscriptRecording({
			fileId: "file-1",
		}).catch((error: unknown) => error);

		expect(failure).toMatchObject({
			type: "MediaToolMissing",
			nonRetryable: true,
			message: expect.stringContaining("ffmpeg is not installed"),
		});
	});
});

describe("listTranscriptRecordingsToTranscribe", () => {
	it("names the project's waiting recordings", async () => {
		mocks.listWaiting.mockResolvedValue(["file-1", "file-2"]);

		expect(
			await listTranscriptRecordingsToTranscribe({
				projectId: "project-1",
				limit: 5,
			}),
		).toEqual({ fileIds: ["file-1", "file-2"] });
		expect(mocks.listWaiting).toHaveBeenCalledWith("project-1", 5);
	});
});

describe("markTranscriptRecordingFailed", () => {
	it("says the recording could not be transcribed and how to try again", async () => {
		await markTranscriptRecordingFailed({ fileId: "file-1" });

		expect(mocks.setOutcome).toHaveBeenCalledWith({
			fileId: "file-1",
			status: "FAILED",
			reason: "This recording could not be transcribed. Reconnect the folder to try it again.",
		});
	});
});
