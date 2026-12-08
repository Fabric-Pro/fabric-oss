/**
 * @vitest-environment jsdom
 */

/**
 * A project's connected OneDrive transcript folders (Fizzy #3507): counts that
 * stay marked as found-so-far until the folder is fully listed, the reason a
 * file was skipped, an empty folder said as such, a stopped folder with its
 * reconnect, and a disconnect that keeps what was imported. MP4 recordings
 * (Fizzy #3634): how many were found, and the folder's switch that turns their
 * transcription on and off.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	list: vi.fn(),
	connect: vi.fn(),
	disconnect: vi.fn(),
	setRecordings: vi.fn(),
	confirm: vi.fn(),
	toastSuccess: vi.fn(),
	toastError: vi.fn(),
}));

vi.mock("sonner", () => ({
	toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

vi.mock("@saas/shared/components/ConfirmationAlertProvider", () => ({
	useConfirmationAlert: () => ({ confirm: mocks.confirm }),
}));

vi.mock("../ConnectTranscriptFolderDialog", () => ({
	ConnectTranscriptFolderDialog: () => null,
}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: {
			meetingTranscriptSync: {
				connectFolders: mocks.connect,
				disconnectFolder: mocks.disconnect,
				setFolderRecordings: mocks.setRecordings,
			},
		},
	},
}));

vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		projects: {
			meetingTranscriptSync: {
				listFolders: {
					key: () => ["folders"],
					queryOptions: ({ input }: { input: unknown }) => ({
						queryKey: ["folders", input],
						queryFn: () => mocks.list(input),
					}),
				},
			},
		},
	},
}));

import {
	describeFolderCounts,
	describeRecordings,
	TranscriptFolderSettings,
} from "../TranscriptFolderSettings";

function folder(overrides: Record<string, unknown> = {}) {
	return {
		id: "folder-1",
		driveId: "drive-1",
		itemId: "item-1",
		name: "Transcripts",
		webUrl: "https://example-my.sharepoint.com/Transcripts",
		connectedByName: "Alex Example",
		lastSyncAt: null,
		lastSyncError: null,
		discoveryComplete: true,
		transcribeRecordings: false,
		counts: {
			discovered: 10,
			imported: 6,
			skipped: 2,
			failed: 1,
			uncopied: 0,
			inProgress: 1,
			recordings: 0,
		},
		problems: [
			{
				name: "Deck.pptx",
				status: "SKIPPED",
				reason: "Not a supported transcript format.",
			},
		],
		...overrides,
	};
}

function renderSettings(canEdit = true) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
	return render(
		<TranscriptFolderSettings
			projectId="project-1"
			organizationId="org-1"
			canEdit={canEdit}
		/>,
		{ wrapper },
	);
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.list.mockResolvedValue({ folders: [folder()] });
	mocks.connect.mockResolvedValue({ connected: 1 });
	mocks.disconnect.mockResolvedValue({ disconnected: true });
	mocks.setRecordings.mockResolvedValue({
		transcribeRecordings: true,
		importStarted: true,
	});
});

afterEach(() => {
	cleanup();
});

describe("describeFolderCounts", () => {
	it("marks the total as provisional until the folder is listed in full", () => {
		expect(
			describeFolderCounts(folder({ discoveryComplete: false }) as never),
		).toBe(
			"10 found so far · 6 imported · 1 in progress · 2 skipped · 1 failed",
		);
		expect(describeFolderCounts(folder() as never)).toBe(
			"10 files · 6 imported · 1 in progress · 2 skipped · 1 failed",
		);
	});
});

describe("describeRecordings", () => {
	const withRecordings = (recordings: number, transcribeRecordings = true) =>
		folder({
			transcribeRecordings,
			counts: { ...folder().counts, recordings },
		}) as never;

	it("counts the recordings that will be transcribed", () => {
		expect(describeRecordings(withRecordings(3))).toBe(
			"3 recordings found. Transcripts will be generated from these MP4 files.",
		);
		expect(describeRecordings(withRecordings(1))).toBe(
			"1 recording found. Transcripts will be generated from these MP4 files.",
		);
	});

	it("says nothing when the switch is off or there are none", () => {
		expect(describeRecordings(withRecordings(3, false))).toBeNull();
		expect(describeRecordings(withRecordings(0))).toBeNull();
	});
});

describe("TranscriptFolderSettings", () => {
	it("shows where an import stands and why a file was skipped", async () => {
		renderSettings();

		expect(await screen.findByText("Transcripts")).toBeInTheDocument();
		expect(
			screen.getByText(
				"10 files · 6 imported · 1 in progress · 2 skipped · 1 failed",
			),
		).toBeInTheDocument();
		expect(
			screen.getByText("Deck.pptx: Not a supported transcript format."),
		).toBeInTheDocument();
		expect(screen.getByText(/Read as Alex Example/)).toBeInTheDocument();
	});

	it("says a folder with no files is empty, and what happens next", async () => {
		mocks.list.mockResolvedValue({
			folders: [
				folder({
					counts: {
						discovered: 0,
						imported: 0,
						skipped: 0,
						failed: 0,
						inProgress: 0,
					},
					problems: [],
				}),
			],
		});
		renderSettings();

		expect(
			await screen.findByText(/No files in this folder yet/),
		).toBeInTheDocument();
	});

	it("reconnects a stopped folder as the viewer", async () => {
		mocks.list.mockResolvedValue({
			folders: [
				folder({
					lastSyncError:
						"The Microsoft connection that reads this folder has stopped working.",
				}),
			],
		});
		renderSettings();

		expect(await screen.findByRole("alert")).toHaveTextContent(
			"has stopped working",
		);
		fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));

		await waitFor(() =>
			expect(mocks.connect).toHaveBeenCalledWith({
				projectId: "project-1",
				organizationId: "org-1",
				folders: [
					{
						driveId: "drive-1",
						itemId: "item-1",
						name: "Transcripts",
						webUrl: "https://example-my.sharepoint.com/Transcripts",
					},
				],
			}),
		);
	});

	describe("files that could not be imported", () => {
		const counts = {
			discovered: 1,
			imported: 0,
			skipped: 0,
			failed: 1,
			uncopied: 1,
			inProgress: 0,
		};
		const listing = (overrides: Record<string, unknown> = {}) =>
			mocks.list.mockResolvedValue({
				folders: [folder({ counts, problems: [], ...overrides })],
			});

		it("offers to reconnect the folder, which tries them again", async () => {
			listing();
			renderSettings();

			expect(
				await screen.findByText(
					"1 file could not be imported. Reconnect to read this folder as you and try it again.",
				),
			).toBeInTheDocument();
			fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));

			await waitFor(() =>
				expect(mocks.connect).toHaveBeenCalledWith({
					projectId: "project-1",
					organizationId: "org-1",
					folders: [
						{
							driveId: "drive-1",
							itemId: "item-1",
							name: "Transcripts",
							webUrl: "https://example-my.sharepoint.com/Transcripts",
						},
					],
				}),
			);
		});

		it("counts several files", async () => {
			listing({ counts: { ...counts, failed: 3, uncopied: 2 } });
			renderSettings();

			expect(
				await screen.findByText(
					"2 files could not be imported. Reconnect to read this folder as you and try them again.",
				),
			).toBeInTheDocument();
		});

		it("offers nothing for files that were copied but not read: a reconnect does not retry them", async () => {
			listing({ counts: { ...counts, uncopied: 0 } });
			renderSettings();
			await screen.findByText("Transcripts");

			expect(
				screen.queryByRole("button", { name: "Reconnect" }),
			).toBeNull();
		});

		it("offers one reconnect when the folder has stopped as well", async () => {
			listing({ lastSyncError: "The connection has stopped working." });
			renderSettings();
			await screen.findByRole("alert");

			expect(
				screen.getAllByRole("button", { name: "Reconnect" }),
			).toHaveLength(1);
		});

		it("offers nothing to someone who cannot edit", async () => {
			listing();
			renderSettings(false);
			await screen.findByText("Transcripts");

			expect(
				screen.queryByRole("button", { name: "Reconnect" }),
			).toBeNull();
			expect(screen.queryByText(/Reconnect to read/)).toBeNull();
		});
	});

	describe("MP4 recordings", () => {
		const listing = (overrides: Record<string, unknown> = {}) =>
			mocks.list.mockResolvedValue({ folders: [folder(overrides)] });

		it("says how many recordings will be transcribed", async () => {
			listing({
				transcribeRecordings: true,
				counts: { ...folder().counts, recordings: 2 },
			});
			renderSettings();

			expect(
				await screen.findByText(
					"2 recordings found. Transcripts will be generated from these MP4 files.",
				),
			).toBeInTheDocument();
			expect(
				screen.getByRole("switch", {
					name: "Transcribe MP4 recordings",
				}),
			).toBeChecked();
		});

		it("turns transcription on for the folder and reads the folders again", async () => {
			listing();
			renderSettings();

			const toggle = await screen.findByRole("switch", {
				name: "Transcribe MP4 recordings",
			});
			expect(toggle).not.toBeChecked();
			const reads = mocks.list.mock.calls.length;
			fireEvent.click(toggle);

			await waitFor(() =>
				expect(mocks.setRecordings).toHaveBeenCalledWith({
					projectId: "project-1",
					organizationId: "org-1",
					folderId: "folder-1",
					enabled: true,
				}),
			);
			await waitFor(() =>
				expect(mocks.list.mock.calls.length).toBeGreaterThan(reads),
			);
			expect(mocks.toastError).not.toHaveBeenCalled();
		});

		it("turns it off", async () => {
			listing({ transcribeRecordings: true });
			renderSettings();

			fireEvent.click(
				await screen.findByRole("switch", {
					name: "Transcribe MP4 recordings",
				}),
			);

			await waitFor(() =>
				expect(mocks.setRecordings).toHaveBeenCalledWith(
					expect.objectContaining({
						folderId: "folder-1",
						enabled: false,
					}),
				),
			);
		});

		it("says so when the switch could not be changed", async () => {
			listing();
			mocks.setRecordings.mockRejectedValue(new Error("offline"));
			renderSettings();

			fireEvent.click(
				await screen.findByRole("switch", {
					name: "Transcribe MP4 recordings",
				}),
			);

			await waitFor(() =>
				expect(mocks.toastError).toHaveBeenCalledWith(
					"Recording transcription could not be changed for Transcripts.",
				),
			);
		});

		it("offers no switch to someone who cannot edit, and still says what is found", async () => {
			listing({
				transcribeRecordings: true,
				counts: { ...folder().counts, recordings: 1 },
			});
			renderSettings(false);

			expect(
				await screen.findByText(
					"1 recording found. Transcripts will be generated from these MP4 files.",
				),
			).toBeInTheDocument();
			expect(screen.queryByRole("switch")).toBeNull();
		});
	});

	it("disconnects only after saying that imported transcripts stay", async () => {
		renderSettings();
		fireEvent.click(
			await screen.findByRole("button", { name: "Disconnect" }),
		);

		const prompt = mocks.confirm.mock.calls[0]?.[0];
		expect(prompt.message).toContain(
			"Transcripts already imported stay in the project",
		);
		expect(mocks.disconnect).not.toHaveBeenCalled();
		await prompt.onConfirm();
		expect(mocks.disconnect).toHaveBeenCalledWith({
			projectId: "project-1",
			organizationId: "org-1",
			folderId: "folder-1",
		});
	});

	it("offers no changes to someone who cannot edit", async () => {
		renderSettings(false);
		await screen.findByText("Transcripts");

		expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull();
		expect(
			screen.queryByRole("button", { name: /connect folder/i }),
		).toBeNull();
	});
});
