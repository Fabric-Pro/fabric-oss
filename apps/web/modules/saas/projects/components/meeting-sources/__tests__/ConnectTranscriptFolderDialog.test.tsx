/**
 * @vitest-environment jsdom
 */

/**
 * Choosing OneDrive transcript folders (Fizzy #3507).
 *
 * Pinned: browsing walks the viewer's own OneDrive, folders from different
 * levels can be chosen together, the card's disclosure is on screen before the
 * button that connects, and a missing Microsoft connection says what to do.
 */

import { ORPCError } from "@orpc/client";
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
	browse: vi.fn(),
	connect: vi.fn(),
	toastSuccess: vi.fn(),
	toastError: vi.fn(),
}));

vi.mock("sonner", () => ({
	toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: {
			meetingTranscriptSync: { connectFolders: mocks.connect },
		},
	},
}));

vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		projects: {
			meetingTranscriptSync: {
				browseFolders: {
					queryOptions: ({ input }: { input: unknown }) => ({
						queryKey: ["browse", input],
						queryFn: () => mocks.browse(input),
					}),
				},
				listFolders: { key: () => ["folders"] },
			},
		},
	},
}));

import { ConnectTranscriptFolderDialog } from "../ConnectTranscriptFolderDialog";

function renderDialog(onOpenChange = vi.fn()) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
	render(
		<ConnectTranscriptFolderDialog
			projectId="project-1"
			organizationId="org-1"
			open
			onOpenChange={onOpenChange}
		/>,
		{ wrapper },
	);
	return { onOpenChange };
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.browse.mockImplementation(async (input: { itemId?: string }) =>
		input.itemId === "meetings"
			? {
					folders: [
						{
							driveId: "drive-1",
							itemId: "2026",
							name: "2026",
							childCount: 9,
							webUrl: null,
						},
					],
					transcriptFileCount: 3,
					recordingFileCount: 0,
					truncated: false,
				}
			: {
					folders: [
						{
							driveId: "drive-1",
							itemId: "meetings",
							name: "Meetings",
							childCount: 4,
							webUrl: null,
						},
						{
							driveId: "drive-1",
							itemId: "notes",
							name: "Notes",
							childCount: 1,
							webUrl: null,
						},
					],
					transcriptFileCount: 0,
					truncated: false,
				},
	);
	mocks.connect.mockResolvedValue({ connected: 2, importStarted: true });
});

afterEach(() => {
	cleanup();
});

describe("ConnectTranscriptFolderDialog", () => {
	it("shows the disclosure before the connect button, with no way to skip existing files", async () => {
		renderDialog();
		await screen.findByText("Meetings");

		expect(
			screen.getByText(
				"Existing and future supported transcripts in these folders will be imported. MP4 recordings are transcribed with your organization's AI provider.",
			),
		).toBeInTheDocument();
		expect(screen.queryByText(/only new/i)).toBeNull();
		expect(
			screen.getByRole("button", { name: /^connect/i }),
		).toBeDisabled();
	});

	it.each([
		[0, 2, "2 recordings here"],
		[3, 1, "3 supported transcripts and 1 recording here"],
		[0, 0, "no supported transcripts here yet"],
	])(
		"counts %i transcripts and %i MP4 recordings in a folder",
		async (transcripts, recordings, text) => {
			mocks.browse.mockImplementation(
				async (input: { itemId?: string }) =>
					input.itemId === "meetings"
						? {
								folders: [],
								transcriptFileCount: transcripts,
								recordingFileCount: recordings,
								truncated: false,
							}
						: {
								folders: [
									{
										driveId: "drive-1",
										itemId: "meetings",
										name: "Meetings",
										childCount: 4,
										webUrl: null,
									},
								],
								transcriptFileCount: 0,
								recordingFileCount: 0,
								truncated: false,
							},
			);
			renderDialog();

			fireEvent.click(
				await screen.findByRole("button", { name: /Meetings/ }),
			);

			expect(
				await screen.findByText(`Use this folder — ${text}`),
			).toBeInTheDocument();
		},
	);

	it("connects folders chosen at different levels in one go", async () => {
		const { onOpenChange } = renderDialog();
		fireEvent.click(
			await screen.findByRole("checkbox", { name: "Select Notes" }),
		);

		fireEvent.click(screen.getByRole("button", { name: /Meetings/ }));
		expect(
			await screen.findByText(/3 supported transcripts here/),
		).toBeInTheDocument();
		fireEvent.click(
			screen.getByRole("checkbox", { name: /use this folder/i }),
		);

		fireEvent.click(
			screen.getByRole("button", { name: "Connect 2 folders" }),
		);

		await waitFor(() =>
			expect(mocks.connect).toHaveBeenCalledWith({
				projectId: "project-1",
				organizationId: "org-1",
				folders: [
					{
						driveId: "drive-1",
						itemId: "notes",
						name: "Notes",
						webUrl: null,
					},
					{
						driveId: "drive-1",
						itemId: "meetings",
						name: "Meetings",
					},
				],
			}),
		);
		await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
		expect(mocks.toastSuccess).toHaveBeenCalled();
	});

	it("moves keyboard focus into an opened folder, and back to it", async () => {
		renderDialog();
		fireEvent.click(
			await screen.findByRole("button", { name: /Meetings/ }),
		);
		expect(
			screen.getByRole("heading", { name: "Meetings", level: 3 }),
		).toHaveFocus();
		await screen.findByText("2026");

		fireEvent.click(screen.getByRole("button", { name: "My OneDrive" }));
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: /Meetings/ }),
			).toHaveFocus(),
		);
	});

	it("walks back up from the folder path", async () => {
		renderDialog();
		fireEvent.click(
			await screen.findByRole("button", { name: /Meetings/ }),
		);
		await screen.findByText("2026");

		fireEvent.click(screen.getByRole("button", { name: "My OneDrive" }));

		expect(await screen.findByText("Notes")).toBeInTheDocument();
	});

	it("marks a shared folder added to OneDrive, and connects the folder it points to", async () => {
		mocks.browse.mockResolvedValue({
			folders: [
				{
					driveId: "drive-9",
					itemId: "target-1",
					name: "Team share",
					childCount: 4,
					webUrl: null,
					shared: true,
				},
			],
			transcriptFileCount: 0,
			truncated: false,
		});
		renderDialog();

		const row = (await screen.findByText("Team share")).closest("li");
		expect(row).toHaveTextContent("Shared with you");
		fireEvent.click(
			screen.getByRole("checkbox", { name: "Select Team share" }),
		);
		fireEvent.click(screen.getByRole("button", { name: "Connect folder" }));

		await waitFor(() =>
			expect(mocks.connect.mock.calls[0]?.[0].folders).toEqual([
				{
					driveId: "drive-9",
					itemId: "target-1",
					name: "Team share",
					webUrl: null,
				},
			]),
		);
	});

	describe("in SharePoint", () => {
		const level = (more: Record<string, unknown>) => ({
			folders: [],
			transcriptFileCount: 0,
			truncated: false,
			sharePoint: null,
			...more,
		});
		const site = (name: string) => ({
			siteId: `site-${name}`,
			name,
			webUrl: null,
		});

		beforeEach(() => {
			mocks.browse.mockImplementation(
				async (input: {
					driveId?: string;
					itemId?: string;
					sharePoint?: { kind: string; search?: string };
				}) => {
					if (input.sharePoint?.kind === "sites") {
						return level({
							sharePoint: {
								status: "available",
								sites: [
									site(
										input.sharePoint.search
											? "Found"
											: "Delivery",
									),
								],
								libraries: [],
							},
						});
					}
					if (input.sharePoint?.kind === "libraries") {
						return level({
							sharePoint: {
								status: "available",
								sites: [],
								libraries: [
									{
										driveId: "lib-1",
										name: "Documents",
										webUrl: null,
									},
								],
							},
						});
					}
					return level({
						transcriptFileCount: 2,
						folders: [
							{
								driveId: input.driveId ?? "drive-1",
								itemId: input.driveId ? "recordings" : "notes",
								name: input.driveId ? "Recordings" : "Notes",
								childCount: 1,
								webUrl: null,
							},
						],
					});
				},
			);
		});

		const openLibrary = async () => {
			fireEvent.click(
				await screen.findByRole("button", { name: "SharePoint" }),
			);
			fireEvent.click(
				await screen.findByRole("button", { name: "Delivery" }),
			);
			fireEvent.click(
				await screen.findByRole("button", { name: "Documents" }),
			);
		};

		it("starts in OneDrive, asking nothing of SharePoint", async () => {
			renderDialog();
			await screen.findByText("Notes");

			expect(
				mocks.browse.mock.calls.every(([input]) => !input.sharePoint),
			).toBe(true);
			expect(
				screen.getByRole("button", { name: "OneDrive" }),
			).toHaveAttribute("aria-pressed", "true");
		});

		it("walks a site and its library to a folder, and connects it with a OneDrive one", async () => {
			renderDialog();
			fireEvent.click(
				await screen.findByRole("checkbox", { name: "Select Notes" }),
			);
			await openLibrary();
			fireEvent.click(
				await screen.findByRole("checkbox", {
					name: "Select Recordings",
				}),
			);
			fireEvent.click(
				screen.getByRole("button", { name: "Connect 2 folders" }),
			);

			await waitFor(() =>
				expect(mocks.connect).toHaveBeenCalledWith({
					projectId: "project-1",
					organizationId: "org-1",
					folders: [
						{
							driveId: "drive-1",
							itemId: "notes",
							name: "Notes",
							webUrl: null,
						},
						{
							driveId: "lib-1",
							itemId: "recordings",
							name: "Recordings",
							webUrl: null,
						},
					],
				}),
			);
			expect(mocks.browse).toHaveBeenCalledWith(
				expect.objectContaining({ driveId: "lib-1", itemId: "root" }),
			);
		});

		it("can choose the library itself", async () => {
			renderDialog();
			await openLibrary();
			fireEvent.click(
				await screen.findByRole("checkbox", {
					name: /use this folder/i,
				}),
			);
			fireEvent.click(
				screen.getByRole("button", { name: "Connect folder" }),
			);

			await waitFor(() =>
				expect(mocks.connect.mock.calls[0]?.[0].folders).toEqual([
					{ driveId: "lib-1", itemId: "root", name: "Documents" },
				]),
			);
		});

		it("offers no folder to choose among sites and libraries", async () => {
			renderDialog();
			fireEvent.click(
				await screen.findByRole("button", { name: "SharePoint" }),
			);
			await screen.findByRole("button", { name: "Delivery" });
			expect(screen.queryByRole("checkbox")).toBeNull();

			fireEvent.click(screen.getByRole("button", { name: "Delivery" }));
			await screen.findByRole("button", { name: "Documents" });
			expect(screen.queryByRole("checkbox")).toBeNull();
		});

		it("searches sites by name", async () => {
			renderDialog();
			fireEvent.click(
				await screen.findByRole("button", { name: "SharePoint" }),
			);
			fireEvent.change(
				await screen.findByRole("textbox", {
					name: "Search SharePoint sites",
				}),
				{ target: { value: "  deliv " } },
			);
			fireEvent.click(screen.getByRole("button", { name: "Search" }));

			expect(
				await screen.findByRole("button", { name: "Found" }),
			).toBeInTheDocument();
			expect(mocks.browse).toHaveBeenCalledWith(
				expect.objectContaining({
					sharePoint: { kind: "sites", search: "deliv" },
				}),
			);
		});

		it("walks back to the sites", async () => {
			renderDialog();
			await openLibrary();
			await screen.findByText("Recordings");
			fireEvent.click(
				screen.getByRole("button", { name: "SharePoint sites" }),
			);

			expect(
				await screen.findByRole("button", { name: "Delivery" }),
			).toBeInTheDocument();
		});

		describe("keyboard focus", () => {
			const heading = (name: string) =>
				screen.getByRole("heading", { name, level: 3 });

			it("moves to each level as it opens, before it has loaded", async () => {
				renderDialog();
				fireEvent.click(
					await screen.findByRole("button", { name: "SharePoint" }),
				);
				const site = await screen.findByRole("button", {
					name: "Delivery",
				});
				site.focus();
				fireEvent.click(site);
				expect(heading("Delivery")).toHaveFocus();

				const library = await screen.findByRole("button", {
					name: "Documents",
				});
				expect(heading("Delivery")).toHaveFocus();
				fireEvent.click(library);
				expect(heading("Documents")).toHaveFocus();
			});

			it("returns to the site or library that was opened", async () => {
				renderDialog();
				await openLibrary();
				await screen.findByText("Recordings");
				fireEvent.click(
					screen.getByRole("button", { name: "Delivery" }),
				);
				await waitFor(() =>
					expect(
						screen.getByRole("button", { name: "Documents" }),
					).toHaveFocus(),
				);

				fireEvent.click(
					screen.getByRole("button", { name: "SharePoint sites" }),
				);
				await waitFor(() =>
					expect(
						screen.getByRole("button", { name: "Delivery" }),
					).toHaveFocus(),
				);
			});

			it("stays on the level when what was opened is no longer listed", async () => {
				renderDialog();
				await openLibrary();
				await screen.findByText("Recordings");
				mocks.browse.mockResolvedValue(
					level({
						sharePoint: {
							status: "available",
							sites: [],
							libraries: [],
						},
					}),
				);
				fireEvent.click(
					screen.getByRole("button", { name: "Delivery" }),
				);
				expect(
					await screen.findByText(
						"No document libraries in this site.",
					),
				).toBeInTheDocument();
				await waitFor(() => expect(heading("Delivery")).toHaveFocus());
			});

			it("leaves the switch focused when it changes place", async () => {
				renderDialog();
				const toSharePoint = await screen.findByRole("button", {
					name: "SharePoint",
				});
				toSharePoint.focus();
				fireEvent.click(toSharePoint);
				await screen.findByRole("button", { name: "Delivery" });

				expect(toSharePoint).toHaveFocus();
			});
		});

		it("says when the account has no SharePoint, and OneDrive still works", async () => {
			const oneDrive = mocks.browse.getMockImplementation();
			mocks.browse.mockImplementation(
				async (input: { sharePoint?: unknown }) =>
					input.sharePoint
						? level({ sharePoint: { status: "unavailable" } })
						: oneDrive?.(input),
			);
			renderDialog();
			fireEvent.click(
				await screen.findByRole("button", { name: "SharePoint" }),
			);

			expect(
				await screen.findByText(
					"SharePoint is not available to this Microsoft account.",
				),
			).toBeInTheDocument();
			fireEvent.click(screen.getByRole("button", { name: "OneDrive" }));
			expect(await screen.findByText("Notes")).toBeInTheDocument();
		});

		it("says when no site is followed or found", async () => {
			mocks.browse.mockImplementation(
				async (input: { sharePoint?: unknown }) =>
					level({
						sharePoint: input.sharePoint
							? { status: "available", sites: [], libraries: [] }
							: null,
					}),
			);
			renderDialog();
			fireEvent.click(
				await screen.findByRole("button", { name: "SharePoint" }),
			);
			expect(
				await screen.findByText(
					"You follow no SharePoint sites. Search for one by name.",
				),
			).toBeInTheDocument();

			fireEvent.change(
				screen.getByRole("textbox", {
					name: "Search SharePoint sites",
				}),
				{ target: { value: "none" } },
			);
			fireEvent.click(screen.getByRole("button", { name: "Search" }));
			expect(
				await screen.findByText("No SharePoint site matches."),
			).toBeInTheDocument();
		});
	});

	it("asks for a Microsoft connection when there is none", async () => {
		mocks.browse.mockRejectedValue(
			new ORPCError("PRECONDITION_FAILED", {
				message: "Connect your Microsoft account.",
				data: { code: "MICROSOFT_NOT_CONNECTED" },
			}),
		);
		renderDialog();

		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Connect your Microsoft account in Settings → Integrations",
		);
	});
});
