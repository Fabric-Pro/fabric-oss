import { describe, expect, it } from "vitest";
import {
	isTranscriptRecording,
	TRANSCRIPT_FOLDER_IMPORT_DISCLOSURE,
	TRANSCRIPT_RECORDING_NAME_SUFFIX,
	TRANSCRIPT_UPLOAD_ACCEPT_ATTR,
	TRANSCRIPT_UPLOAD_FORMAT_LIST,
	TRANSCRIPT_UPLOAD_MAX_BYTES,
	transcriptUploadFormatOf,
} from "../transcript-upload";

describe("transcriptUploadFormatOf", () => {
	it.each([
		["standup.txt", "txt"],
		["standup.vtt", "vtt"],
		["standup.docx", "docx"],
		["Q3 planning.final.DOCX", "docx"],
		["standup.md", "md"],
		["standup.MD", "md"],
		["standup.Md", "md"],
		["standup.mD", "md"],
	])("reads %s as %s", (filename, format) => {
		expect(transcriptUploadFormatOf(filename)).toBe(format);
	});

	it.each([
		"standup.pdf",
		"standup.doc",
		"standup.markdown",
		"standup",
		".txt",
		"vtt",
		"",
		"standup.constructor",
		"standup.__proto__",
		"standup.toString",
	])("refuses %j", (filename) => {
		expect(transcriptUploadFormatOf(filename)).toBeNull();
	});
});

describe("what a surface tells the user", () => {
	it("derives the picker and the message from one list", () => {
		expect(TRANSCRIPT_UPLOAD_FORMAT_LIST).toBe(".txt, .vtt, .docx, .md");
		expect(TRANSCRIPT_UPLOAD_ACCEPT_ATTR).toBe(".txt,.vtt,.docx,.md");
	});

	it("allows 25 MB", () => {
		expect(TRANSCRIPT_UPLOAD_MAX_BYTES).toBe(25 * 1024 * 1024);
	});
});

describe("isTranscriptRecording (Fizzy #3634)", () => {
	it.each(["Weekly sync.mp4", "Weekly sync.MP4", "a.Mp4"])(
		"takes %j as a recording",
		(name) => {
			expect(isTranscriptRecording(name)).toBe(true);
		},
	);

	it.each(["notes.mp4.txt", "a.mov", "a.m4a", "mp4", ".mp4x", ""])(
		"does not take %j as a recording",
		(name) => {
			expect(isTranscriptRecording(name)).toBe(false);
		},
	);

	it("names the suffix a database query matches", () => {
		expect(TRANSCRIPT_RECORDING_NAME_SUFFIX).toBe(".mp4");
	});

	it("tells the person connecting a folder that recordings are transcribed", () => {
		expect(TRANSCRIPT_FOLDER_IMPORT_DISCLOSURE).toBe(
			"Existing and future supported transcripts in these folders will be imported. MP4 recordings are transcribed with your organization's AI provider.",
		);
	});
});
