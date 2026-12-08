/**
 * @vitest-environment jsdom
 */

/**
 * Folder import progress in the Meeting Digest and on the Context tab (Fizzy
 * #3507, FR15): counts while a folder imports, found-so-far until it is
 * listed in full, a stopped folder named with its reason, and a refresh when
 * the last import finishes.
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	folders: [] as Array<Record<string, unknown>>,
}));

vi.mock("../TranscriptFolderSettings", () => ({
	isFolderImporting: (folder: {
		discoveryComplete: boolean;
		counts: { inProgress: number };
	}) => !folder.discoveryComplete || folder.counts.inProgress > 0,
	useTranscriptFolders: () => ({ folders: mocks.folders, isLoading: false }),
}));

import { TranscriptFolderProgress } from "../TranscriptFolderProgress";

function folder(overrides: Record<string, unknown> = {}) {
	return {
		id: "folder-1",
		name: "Transcripts",
		lastSyncError: null,
		discoveryComplete: true,
		counts: {
			discovered: 10,
			imported: 4,
			skipped: 1,
			failed: 0,
			inProgress: 5,
		},
		...overrides,
	};
}

beforeEach(() => {
	mocks.folders = [];
});

afterEach(() => {
	cleanup();
});

describe("TranscriptFolderProgress", () => {
	it("says nothing when no folder is importing or stopped", () => {
		mocks.folders = [
			folder({
				counts: {
					discovered: 3,
					imported: 3,
					skipped: 0,
					failed: 0,
					inProgress: 0,
				},
			}),
		];
		const { container } = render(
			<TranscriptFolderProgress projectId="p1" organizationId="o1" />,
		);
		expect(container).toBeEmptyDOMElement();
	});

	it("counts an import in progress, in text", () => {
		mocks.folders = [folder()];
		render(<TranscriptFolderProgress projectId="p1" organizationId="o1" />);

		expect(screen.getByRole("status")).toHaveTextContent(
			"Importing from transcript folders. Transcripts: 5 of 10 files done.",
		);
	});

	it("keeps the total provisional while files are still being found", () => {
		mocks.folders = [folder({ discoveryComplete: false })];
		render(<TranscriptFolderProgress projectId="p1" organizationId="o1" />);

		expect(screen.getByRole("status")).toHaveTextContent(
			"5 of 10 found so far done, still looking for more",
		);
	});

	it("names a stopped folder and its reason, with a way to fix it", () => {
		const onReview = vi.fn();
		mocks.folders = [
			folder({
				lastSyncError:
					"Reconnect the folder to keep importing from it.",
				counts: {
					discovered: 2,
					imported: 2,
					skipped: 0,
					failed: 0,
					inProgress: 0,
				},
			}),
		];
		render(
			<TranscriptFolderProgress
				projectId="p1"
				organizationId="o1"
				onReview={onReview}
			/>,
		);

		expect(screen.getByRole("alert")).toHaveTextContent(
			"Transcripts: Reconnect the folder to keep importing from it.",
		);
		fireEvent.click(screen.getByRole("button", { name: "Review folders" }));
		expect(onReview).toHaveBeenCalledTimes(1);
	});

	describe("files that could not be imported", () => {
		const done = (more: Record<string, unknown> = {}) => ({
			discovered: 3,
			imported: 1,
			skipped: 0,
			failed: 2,
			uncopied: 2,
			inProgress: 0,
			...more,
		});
		const show = (onReview?: () => void) =>
			render(
				<TranscriptFolderProgress
					projectId="p1"
					organizationId="o1"
					onReview={onReview}
				/>,
			);

		it("says so once the import has ended, with a way to try them again", () => {
			const onReview = vi.fn();
			mocks.folders = [folder({ counts: done() })];
			show(onReview);

			expect(screen.getByRole("alert")).toHaveTextContent(
				"Transcripts: 2 files could not be imported. Reconnect the folder to try them again.",
			);
			expect(screen.queryByRole("status")).toBeNull();
			fireEvent.click(
				screen.getByRole("button", { name: "Review folders" }),
			);
			expect(onReview).toHaveBeenCalledTimes(1);
		});

		it("names one file as one", () => {
			mocks.folders = [folder({ counts: done({ uncopied: 1 }) })];
			show(vi.fn());

			expect(screen.getByRole("alert")).toHaveTextContent(
				"Transcripts: 1 file could not be imported. Reconnect the folder to try it again.",
			);
		});

		it("waits for the folder's import to end", () => {
			mocks.folders = [folder({ counts: done({ inProgress: 1 }) })];
			show(vi.fn());

			expect(screen.getByRole("status")).toBeInTheDocument();
			expect(screen.queryByRole("alert")).toBeNull();
		});

		it("says it for one folder while another is importing", () => {
			mocks.folders = [
				folder({ id: "a", name: "Done", counts: done() }),
				folder({ id: "b", name: "Busy" }),
			];
			show(vi.fn());

			expect(screen.getByRole("status")).toHaveTextContent("Busy");
			expect(screen.getByRole("alert")).toHaveTextContent(
				"Done: 2 files",
			);
		});

		it("says a stopped folder's reason only", () => {
			mocks.folders = [
				folder({ counts: done(), lastSyncError: "It has stopped." }),
			];
			show(vi.fn());

			expect(screen.getAllByRole("alert")).toHaveLength(1);
			expect(screen.getByRole("alert")).toHaveTextContent(
				"Transcripts: It has stopped.",
			);
		});

		it.each([
			["copied but could not be read: their own rows say why", 0],
			["listed by a server without the count", undefined],
		])("says nothing of files that were %s", (_, uncopied) => {
			mocks.folders = [folder({ counts: done({ uncopied }) })];
			const { container } = show(vi.fn());

			expect(container).toBeEmptyDOMElement();
		});

		it("says nothing to someone who cannot reconnect the folder", () => {
			mocks.folders = [folder({ counts: done() })];
			const { container } = show();

			expect(container).toBeEmptyDOMElement();
		});
	});

	it("tells the page when the last import finishes", () => {
		const onFinished = vi.fn();
		mocks.folders = [folder()];
		const { rerender } = render(
			<TranscriptFolderProgress
				projectId="p1"
				organizationId="o1"
				onFinished={onFinished}
			/>,
		);
		expect(onFinished).not.toHaveBeenCalled();

		mocks.folders = [
			folder({
				counts: {
					discovered: 10,
					imported: 9,
					skipped: 1,
					failed: 0,
					inProgress: 0,
				},
			}),
		];
		rerender(
			<TranscriptFolderProgress
				projectId="p1"
				organizationId="o1"
				onFinished={onFinished}
			/>,
		);
		expect(onFinished).toHaveBeenCalledTimes(1);
	});
});

describe("TranscriptFolderProgress — as files land", () => {
	it("tells the page each time more files are imported", () => {
		const onImported = vi.fn();
		mocks.folders = [folder()];
		const { rerender } = render(
			<TranscriptFolderProgress
				projectId="p1"
				organizationId="o1"
				onImported={onImported}
			/>,
		);
		expect(onImported).not.toHaveBeenCalled();

		mocks.folders = [
			folder({
				counts: {
					discovered: 10,
					imported: 6,
					skipped: 1,
					failed: 0,
					inProgress: 3,
				},
			}),
		];
		rerender(
			<TranscriptFolderProgress
				projectId="p1"
				organizationId="o1"
				onImported={onImported}
			/>,
		);
		expect(onImported).toHaveBeenCalledTimes(1);
	});
});
