/**
 * Where a chosen folder is said to live, and which folders a candidate
 * overlaps with, across providers.
 *
 * Pinned: a Dropbox folder names its root unless that root is the personal
 * "Dropbox"; Dropbox folders overlap by path, without case, only with Dropbox
 * folders of the same root.
 */

import { describe, expect, it } from "vitest";
import {
	blockedBy,
	type Chosen,
	chosenPlace,
} from "../folder-picker/folder-picker-paths";
import type { EditorDocumentFolder } from "../use-document-folders";

function chosen(overrides: Partial<Chosen> = {}): Chosen {
	return {
		key: "ns:1:id:plans",
		driveId: "ns:1",
		itemId: "id:plans",
		name: "Plans",
		path: "/Plans",
		place: "dropbox",
		driveName: "Example Team",
		description: "",
		...overrides,
	};
}

function connected(
	overrides: Record<string, unknown> = {},
): EditorDocumentFolder {
	return {
		id: "folder-1",
		provider: "dropbox",
		name: "Plans",
		drivePath: "/Plans",
		driveId: "ns:1",
		itemId: "id:plans",
		ancestorIds: [],
		...overrides,
	} as unknown as EditorDocumentFolder;
}

describe("chosenPlace for Dropbox", () => {
	it("names a team root and the path", () => {
		expect(chosenPlace(chosen({ path: "/Plans/Q3" }))).toBe(
			"Dropbox · Example Team · /Plans/Q3",
		);
	});

	it("does not repeat a personal Dropbox's name", () => {
		expect(chosenPlace(chosen({ driveName: "Dropbox" }))).toBe(
			"Dropbox · /Plans",
		);
	});
});

describe("blockedBy for Dropbox", () => {
	const candidate = (path: string, driveId = "ns:1") => ({
		key: `${driveId}:${path}`,
		driveId,
		itemId: `id:${path}`,
		path,
		place: "dropbox" as const,
	});

	it("blocks the same folder, one inside, and one holding a connected folder, ignoring case", () => {
		const folders = [connected({ drivePath: "/plans" })];
		expect(blockedBy(candidate("/Plans"), new Map(), folders)).toBe(
			"Already connected to this project.",
		);
		expect(blockedBy(candidate("/Plans/Q3"), new Map(), folders)).toMatch(
			/^Inside "Plans"/,
		);
		expect(
			blockedBy(candidate("/"), new Map(), [
				connected({ drivePath: "/Plans/Q3", name: "Q3" }),
			]),
		).toMatch(/^Holds "Q3"/);
	});

	it("does not block across roots, or against a Microsoft folder at the same path", () => {
		expect(
			blockedBy(candidate("/Plans", "ns:2"), new Map(), [connected()]),
		).toBeNull();
		expect(
			blockedBy(candidate("/Plans"), new Map(), [
				connected({ provider: "onedrive" }),
			]),
		).toBeNull();
	});

	it("blocks a folder inside one already selected", () => {
		const selected = new Map([["ns:1:id:plans", chosen()]]);
		expect(blockedBy(candidate("/Plans/Q3"), selected, [])).toBe(
			'Inside "Plans", which you selected.',
		);
	});

	it("leaves a Microsoft candidate unblocked by a Dropbox folder at the same path", () => {
		expect(
			blockedBy(
				{ key: "ns:1:x", driveId: "ns:1", itemId: "x", path: "/Plans" },
				new Map(),
				[connected()],
			),
		).toBeNull();
	});
});
