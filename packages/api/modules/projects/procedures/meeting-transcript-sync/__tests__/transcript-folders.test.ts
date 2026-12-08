/**
 * Connecting OneDrive transcript folders (Fizzy #3507).
 *
 * Pinned here: the folder list comes from the caller's own OneDrive, a missing
 * Microsoft connection is a connect prompt rather than an error, a folder is
 * connected only once the caller can actually read it, connecting wakes the
 * project's sync at once, and the input never names a project's organization.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
	class FolderConnectRefusedError extends Error {
		constructor(
			readonly reason: string,
			readonly folderName: string,
			readonly existingFolderName: string | null,
		) {
			super(reason);
		}
	}
	return {
		FolderConnectRefusedError,
		projectFindUnique: vi.fn(),
		documentFolderCount: vi.fn(),
		connectFolders: vi.fn(),
		disconnectFolder: vi.fn(),
		listFolders: vi.fn(),
		executeTool: vi.fn(),
		signalWithStart: vi.fn(),
		ownConnection: vi.fn(),
		recordRead: vi.fn(),
		setRecordings: vi.fn(),
		recordAudit: vi.fn(),
	};
});

vi.mock("@repo/database", () => ({
	connectTranscriptFolders: mocks.connectFolders,
	db: {
		project: { findUnique: mocks.projectFindUnique },
		projectDocumentFolder: { count: mocks.documentFolderCount },
	},
	disconnectTranscriptFolder: mocks.disconnectFolder,
	DOCUMENT_FOLDER_MAX_PER_PROJECT: 20,
	FolderConnectRefusedError: mocks.FolderConnectRefusedError,
	listTranscriptFolders: mocks.listFolders,
	recordTranscriptFolderRead: mocks.recordRead,
	resolveOwnWorkflowIntegrationForProvider: mocks.ownConnection,
	setTranscriptFolderTranscribeRecordings: mocks.setRecordings,
}));

// The real path helper, from its own file: the whole Microsoft module would
// also load AI setup that the database mock above does not provide.
vi.mock("@repo/integrations/microsoft", async () => ({
	driveItemPath: (
		await vi.importActual<
			typeof import("../../../../../../integrations/src/microsoft/drive-folder")
		>("../../../../../../integrations/src/microsoft/drive-folder")
	).driveItemPath,
	executeMicrosoftTeamsTool: mocks.executeTool,
	isMicrosoftNotConnectedError: (message: string) =>
		message.includes("Microsoft not connected"),
}));

vi.mock("@repo/logs", () => ({
	logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

vi.mock("@repo/temporal", () => ({
	getTemporalClient: async () => ({
		workflow: { signalWithStart: mocks.signalWithStart },
	}),
}));

vi.mock("../../../../../lib/audit", () => ({
	recordAuditFromRequest: mocks.recordAudit,
}));

vi.mock("../../../../../lib/temporal-correlation", () => ({
	withCorrelationMemo: (o: unknown) => o,
}));

vi.mock("../../../../../orpc/procedures", () => {
	const build = () => {
		const chain: Record<string, unknown> = {};
		for (const k of ["use", "route", "input"]) {
			chain[k] = () => chain;
		}
		chain.handler = (fn: unknown) => fn;
		return chain;
	};
	return {
		tenantProtectedProcedure: build(),
		requireProjectPermission: () => undefined,
		Permissions: {
			PROJECT_UPDATE: "project:update",
			PROJECT_READ: "project:read",
		},
	};
});

import {
	browseTranscriptFoldersProcedure,
	connectTranscriptFoldersProcedure,
	disconnectTranscriptFolderProcedure,
	listTranscriptFoldersProcedure,
	setTranscriptFolderRecordingsProcedure,
} from "../transcript-folders";

type Handler = (args: {
	input: Record<string, unknown>;
	context: Record<string, unknown>;
}) => Promise<Record<string, unknown>>;

const browse = browseTranscriptFoldersProcedure as unknown as Handler;
const connect = connectTranscriptFoldersProcedure as unknown as Handler;
const list = listTranscriptFoldersProcedure as unknown as Handler;
const disconnect = disconnectTranscriptFolderProcedure as unknown as Handler;
const setRecordings =
	setTranscriptFolderRecordingsProcedure as unknown as Handler;

const CONTEXT = { user: { id: "user-1" }, session: {} };
const FOLDER = {
	driveId: "drive-1",
	itemId: "folder-1",
	name: "Transcripts",
	webUrl: "https://example-my.sharepoint.com/Transcripts",
};

function item(overrides: Record<string, unknown>) {
	return {
		id: "x",
		name: "x",
		driveId: "drive-1",
		isFolder: false,
		childCount: null,
		size: 10,
		webUrl: null,
		lastModified: null,
		...overrides,
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.projectFindUnique.mockResolvedValue({
		id: "project-1",
		organizationId: "org-1",
	});
	mocks.connectFolders.mockResolvedValue([{ id: "f-1" }]);
	mocks.signalWithStart.mockResolvedValue({});
	mocks.executeTool.mockResolvedValue({ items: [], truncated: false });
	mocks.ownConnection.mockResolvedValue({ id: "conn-1" });
	mocks.recordRead.mockResolvedValue(undefined);
	mocks.documentFolderCount.mockResolvedValue(0);
});

describe("browseFolders with shared folders added to OneDrive", () => {
	it("lists a shortcut to a folder as that folder, marked shared", async () => {
		mocks.executeTool.mockResolvedValue({
			items: [
				item({
					id: "folder-1",
					name: "Mine",
					isFolder: true,
					childCount: 1,
					size: null,
				}),
				item({
					id: "shortcut-1",
					name: "Team share",
					size: null,
					webUrl: "https://example-my.sharepoint.com/shortcut",
					shortcutTo: {
						driveId: "drive-9",
						itemId: "target-1",
						isFolder: true,
						childCount: 4,
						webUrl: "https://example-my.sharepoint.com/owner/Team",
					},
				}),
				item({
					id: "shortcut-2",
					name: "Standup.vtt",
					shortcutTo: {
						driveId: "drive-9",
						itemId: "target-2",
						isFolder: false,
						childCount: null,
					},
				}),
			],
			truncated: false,
		});

		const result = await browse({
			input: { projectId: "project-1" },
			context: CONTEXT,
		});

		expect(result.folders).toEqual([
			{
				driveId: "drive-1",
				itemId: "folder-1",
				name: "Mine",
				childCount: 1,
				webUrl: null,
			},
			{
				driveId: "drive-9",
				itemId: "target-1",
				name: "Team share",
				childCount: 4,
				// The folder's own address, which its other readers can open.
				webUrl: "https://example-my.sharepoint.com/owner/Team",
				shared: true,
			},
		]);
		// A shortcut to a file is not a file in this folder.
		expect(result.transcriptFileCount).toBe(0);
	});
});

describe("browseFolders with a shortcut whose target Graph did not name", () => {
	it("lists it as nothing, and does not count it as a transcript", async () => {
		mocks.executeTool.mockResolvedValue({
			items: [item({ id: "u", name: "Planning.vtt", isShortcut: true })],
			truncated: false,
		});

		const result = await browse({
			input: { projectId: "project-1" },
			context: CONTEXT,
		});

		expect(result.folders).toEqual([]);
		expect(result.transcriptFileCount).toBe(0);
	});
});

describe("browseFolders with an item that is a folder and a shortcut", () => {
	it("lists the folder it points to, which is what the sync must read", async () => {
		mocks.executeTool.mockResolvedValue({
			items: [
				item({
					id: "shortcut-1",
					name: "Team share",
					isFolder: true,
					childCount: 0,
					size: null,
					shortcutTo: {
						driveId: "drive-9",
						itemId: "target-1",
						isFolder: true,
						childCount: 4,
						webUrl: null,
					},
				}),
			],
			truncated: false,
		});

		const result = await browse({
			input: { projectId: "project-1" },
			context: CONTEXT,
		});

		expect(result.folders).toMatchObject([
			{ driveId: "drive-9", itemId: "target-1", shared: true },
		]);
	});
});

describe("browseFolders in SharePoint", () => {
	const SITE = {
		id: "example.sharepoint.com,site-1,web-1",
		name: "Delivery",
		webUrl: "https://example.sharepoint.com/sites/delivery",
	};
	const browseSharePoint = (sharePoint: Record<string, unknown>) =>
		browse({
			input: { projectId: "project-1", sharePoint },
			context: CONTEXT,
		});
	const toolCall = () => mocks.executeTool.mock.calls[0];

	it("lists the sites the caller follows, read with their own connection", async () => {
		mocks.executeTool.mockResolvedValue({ status: "ok", sites: [SITE] });

		const result = await browseSharePoint({ kind: "sites" });

		expect(toolCall()).toEqual([
			"list_followed_sharepoint_sites",
			{},
			"user-1",
			"org-1",
			"conn-1",
		]);
		expect(result).toEqual({
			folders: [],
			transcriptFileCount: 0,
			recordingFileCount: 0,
			truncated: false,
			sharePoint: {
				status: "available",
				sites: [
					{ siteId: SITE.id, name: "Delivery", webUrl: SITE.webUrl },
				],
				libraries: [],
			},
		});
	});

	it("searches sites by name", async () => {
		mocks.executeTool.mockResolvedValue({ status: "ok", sites: [SITE] });

		await browseSharePoint({ kind: "sites", search: "deliv" });

		expect(toolCall()?.slice(0, 2)).toEqual([
			"search_sharepoint_sites",
			{ query: "deliv" },
		]);
	});

	it("lists a site's document libraries, and nothing that is not one", async () => {
		mocks.executeTool.mockResolvedValue({
			status: "ok",
			drives: [
				{
					id: "lib-1",
					name: "Documents",
					provider: "sharepoint",
					webUrl: null,
				},
				{ id: "x", name: "Other", provider: null, webUrl: null },
			],
		});

		const result = await browseSharePoint({
			kind: "libraries",
			siteId: SITE.id,
		});

		expect(toolCall()?.slice(0, 2)).toEqual([
			"list_sharepoint_site_drives",
			{ siteId: SITE.id },
		]);
		expect(result.sharePoint).toEqual({
			status: "available",
			sites: [],
			libraries: [{ driveId: "lib-1", name: "Documents", webUrl: null }],
		});
	});

	it.each([
		[{ kind: "sites" }],
		[{ kind: "sites", search: "deliv" }],
		[{ kind: "libraries", siteId: "site-1" }],
	])("says SharePoint is unavailable to the account: %j", async (place) => {
		mocks.executeTool.mockResolvedValue({ status: "unavailable" });

		expect((await browseSharePoint(place)).sharePoint).toEqual({
			status: "unavailable",
		});
	});

	it("answers a missing Microsoft connection with a connect prompt", async () => {
		mocks.executeTool.mockRejectedValue(
			new Error("Microsoft not connected"),
		);

		await expect(browseSharePoint({ kind: "sites" })).rejects.toMatchObject(
			{
				code: "PRECONDITION_FAILED",
				data: { code: "MICROSOFT_NOT_CONNECTED" },
			},
		);
	});

	it("keeps Graph's own error text out of the answer", async () => {
		mocks.executeTool.mockRejectedValue(new Error("Graph said secret-id"));

		await expect(browseSharePoint({ kind: "sites" })).rejects.toMatchObject(
			{
				code: "BAD_GATEWAY",
				message: expect.not.stringContaining("secret-id"),
			},
		);
	});

	it.each([
		["SharePoint", { sharePoint: { kind: "sites" } }],
		["SharePoint", { sharePoint: { kind: "libraries", siteId: "s" } }],
		["OneDrive", {}],
		// An opened folder can be in either, and its ids do not say which.
		["This folder", { driveId: "lib-1", itemId: "root" }],
		["This folder", { driveId: "drive-1", itemId: "folder-1" }],
	])(
		"says %s could not be read when that is what was being read: %j",
		async (what, place) => {
			mocks.executeTool.mockRejectedValue(new Error("Graph 503"));

			await expect(
				browse({
					input: { projectId: "project-1", ...place },
					context: CONTEXT,
				}),
			).rejects.toMatchObject({
				code: "BAD_GATEWAY",
				message: `${what} could not be read. Try again in a moment.`,
			});
		},
	);

	it("refuses an organization that is not the project's", async () => {
		await expect(
			browse({
				input: {
					projectId: "project-1",
					organizationId: "org-2",
					sharePoint: { kind: "sites" },
				},
				context: CONTEXT,
			}),
		).rejects.toThrow();
		expect(mocks.executeTool).not.toHaveBeenCalled();
	});
});

describe("connectFolders at a library's root", () => {
	const ROOT = { driveId: "lib-1", itemId: "root", name: "Documents" };
	const connectRoot = () =>
		connect({
			input: { projectId: "project-1", folders: [ROOT] },
			context: CONTEXT,
		});
	const answering = (details: unknown) =>
		mocks.executeTool.mockImplementation(async (method: string) =>
			method === "get_drive_item"
				? details
				: { items: [], truncated: false },
		);

	it("stores the root by its own id, so it is the same folder however it was reached", async () => {
		answering({
			status: "ok",
			item: { id: "item-root", driveId: "lib-1", isFolder: true },
		});

		await connectRoot();

		expect(mocks.connectFolders.mock.calls[0]?.[0].folders).toEqual([
			{ driveId: "lib-1", itemId: "item-root", name: "Documents" },
		]);
	});

	it.each([
		["BAD_REQUEST", 404],
		["BAD_GATEWAY", 503],
		["BAD_GATEWAY", 429],
	])(
		"answers %s and connects nothing when the lookup fails with %s",
		async (code, httpStatus) => {
			answering({
				status: "failed",
				httpStatus,
				retryAfterSeconds: null,
			});

			await expect(connectRoot()).rejects.toMatchObject({ code });
			expect(mocks.connectFolders).not.toHaveBeenCalled();
		},
	);

	it("asks to try again, without Graph's text, when the lookup itself fails", async () => {
		mocks.executeTool.mockImplementation(async (method: string) => {
			if (method === "get_drive_item") {
				throw new Error("Graph said secret-id");
			}
			return { items: [], truncated: false };
		});

		await expect(connectRoot()).rejects.toMatchObject({
			code: "BAD_GATEWAY",
			message: expect.not.stringContaining("secret-id"),
		});
		expect(mocks.connectFolders).not.toHaveBeenCalled();
	});

	it("looks nothing up for a folder that names its own id", async () => {
		await connect({
			input: { projectId: "project-1", folders: [FOLDER] },
			context: CONTEXT,
		});

		expect(
			mocks.executeTool.mock.calls.some(
				([method]) => method === "get_drive_item",
			),
		).toBe(false);
	});
});

describe("browseFolders", () => {
	it("lists the folders of the caller's own OneDrive, and what this level would import", async () => {
		mocks.executeTool.mockResolvedValue({
			items: [
				item({
					id: "a",
					name: "Meetings",
					isFolder: true,
					childCount: 4,
				}),
				item({ id: "b", name: "Standup.vtt" }),
				item({ id: "c", name: "Deck.pptx" }),
				item({ id: "d", name: "Weekly sync.MP4" }),
			],
			truncated: false,
		});

		const result = await browse({
			input: { projectId: "project-1" },
			context: CONTEXT,
		});

		expect(mocks.executeTool).toHaveBeenCalledWith(
			"list_drive_children",
			{ driveId: undefined, itemId: undefined, maxItems: 1000 },
			"user-1",
			"org-1",
			"conn-1",
		);
		expect(result).toEqual({
			folders: [
				{
					driveId: "drive-1",
					itemId: "a",
					name: "Meetings",
					childCount: 4,
					webUrl: null,
				},
			],
			transcriptFileCount: 1,
			// What a folder of meeting recordings would transcribe (Fizzy #3634).
			recordingFileCount: 1,
			truncated: false,
		});
	});

	it("answers a missing Microsoft connection with a connect prompt", async () => {
		mocks.executeTool.mockRejectedValue(
			new Error("Microsoft not connected."),
		);

		await expect(
			browse({ input: { projectId: "project-1" }, context: CONTEXT }),
		).rejects.toMatchObject({
			code: "PRECONDITION_FAILED",
			data: { code: "MICROSOFT_NOT_CONNECTED" },
		});
	});

	it("refuses an organization that is not the project's", async () => {
		await expect(
			browse({
				input: { projectId: "project-1", organizationId: "org-2" },
				context: CONTEXT,
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(mocks.executeTool).not.toHaveBeenCalled();
	});
});

describe("connectFolders", () => {
	it("connects folders the caller can read, as the caller, and wakes the sync", async () => {
		const result = await connect({
			input: { projectId: "project-1", folders: [FOLDER] },
			context: CONTEXT,
		});

		expect(result).toEqual({ connected: 1, importStarted: true });
		expect(mocks.executeTool).toHaveBeenCalledWith(
			"list_drive_children",
			{ driveId: "drive-1", itemId: "folder-1", maxItems: 1 },
			"user-1",
			"org-1",
			"conn-1",
		);
		expect(mocks.connectFolders).toHaveBeenCalledWith({
			projectId: "project-1",
			userId: "user-1",
			organizationId: "org-1",
			folders: [FOLDER],
		});
		expect(mocks.signalWithStart).toHaveBeenCalledWith(
			"transcriptFolderSyncWorkflow",
			expect.objectContaining({
				workflowId: "transcript-folder-sync-project-1",
				args: [{ projectId: "project-1" }],
				signal: "syncTranscriptFoldersNow",
			}),
		);
	});

	it("connects nothing when one folder cannot be read", async () => {
		mocks.executeTool.mockRejectedValue(
			new Error("This folder no longer exists in OneDrive."),
		);

		await expect(
			connect({
				input: { projectId: "project-1", folders: [FOLDER] },
				context: CONTEXT,
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(mocks.connectFolders).not.toHaveBeenCalled();
		expect(mocks.signalWithStart).not.toHaveBeenCalled();
	});

	it("says so on the folder when importing could not be started, so Reconnect retries", async () => {
		mocks.signalWithStart.mockRejectedValue(new Error("Temporal down"));

		expect(
			await connect({
				input: { projectId: "project-1", folders: [FOLDER] },
				context: CONTEXT,
			}),
		).toEqual({ connected: 1, importStarted: false });
		expect(mocks.recordRead).toHaveBeenCalledWith({
			folderId: "f-1",
			error: "Importing could not be started. Reconnect the folder to try again.",
		});
	});

	it("never browses with a connection someone else shared", async () => {
		mocks.ownConnection.mockResolvedValue(null);

		await expect(
			browse({ input: { projectId: "project-1" }, context: CONTEXT }),
		).rejects.toMatchObject({
			code: "PRECONDITION_FAILED",
			data: { code: "MICROSOFT_NOT_CONNECTED" },
		});
		expect(mocks.executeTool).not.toHaveBeenCalled();
		expect(mocks.ownConnection).toHaveBeenCalledWith(
			"MICROSOFT_GRAPH",
			"user-1",
			"org-1",
		);
	});

	it("refuses an organization that is not the project's", async () => {
		await expect(
			connect({
				input: {
					projectId: "project-1",
					organizationId: "org-2",
					folders: [FOLDER],
				},
				context: CONTEXT,
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(mocks.connectFolders).not.toHaveBeenCalled();
	});
});

describe("connectFolders beside document folders", () => {
	it("refuses a folder connected as a document folder, naming it", async () => {
		mocks.connectFolders.mockRejectedValue(
			new mocks.FolderConnectRefusedError(
				"SAME_AS_DOCUMENT_FOLDER",
				"Transcripts",
				"Sales",
			),
		);

		const refused = connect({
			input: { projectId: "project-1", folders: [FOLDER] },
			context: CONTEXT,
		});

		await expect(refused).rejects.toMatchObject({
			code: "CONFLICT",
			data: {
				code: "SAME_AS_DOCUMENT_FOLDER",
				existingFolderName: "Sales",
			},
		});
		await expect(refused).rejects.toThrow(/"Sales"/);
		expect(mocks.signalWithStart).not.toHaveBeenCalled();
	});

	it("passes each folder's drive path from Graph while document folders are connected", async () => {
		mocks.documentFolderCount.mockResolvedValue(1);
		mocks.executeTool.mockImplementation(async (method: string) =>
			method === "get_drive_item"
				? {
						status: "ok",
						item: {
							id: "folder-1",
							name: "Transcripts",
							driveId: "drive-1",
							driveType: "business",
							provider: "onedrive",
							isFolder: true,
							webUrl: null,
							parentPath: "/Sales",
						},
					}
				: { items: [], truncated: false },
		);
		mocks.connectFolders.mockRejectedValue(
			new mocks.FolderConnectRefusedError(
				"OVERLAPS_DOCUMENT_FOLDER",
				"Transcripts",
				"Sales",
			),
		);

		await expect(
			connect({
				input: { projectId: "project-1", folders: [FOLDER] },
				context: CONTEXT,
			}),
		).rejects.toMatchObject({
			code: "CONFLICT",
			data: { code: "OVERLAPS_DOCUMENT_FOLDER" },
		});
		expect(mocks.documentFolderCount).toHaveBeenCalledWith({
			where: { projectId: "project-1", disconnectedAt: null },
		});
		expect(mocks.connectFolders).toHaveBeenCalledWith(
			expect.objectContaining({
				folders: [{ ...FOLDER, drivePath: "/Sales/Transcripts" }],
			}),
		);
	});

	it.each([
		// A folder someone shared: Graph may leave out the path of a parent the
		// caller cannot open. Unknown is not the drive's root, which would
		// "hold" every document folder in that drive.
		[
			"unknown for a folder whose parent path Graph left out",
			false,
			undefined,
		],
		["the root for the drive's own root", true, "/"],
	])("takes the path as %s", async (_, isRoot, drivePath) => {
		mocks.documentFolderCount.mockResolvedValue(1);
		mocks.executeTool.mockImplementation(async (method: string) =>
			method === "get_drive_item"
				? {
						status: "ok",
						item: {
							id: "folder-1",
							name: "Transcripts",
							driveId: "drive-1",
							driveType: "business",
							provider: "onedrive",
							isFolder: true,
							isRoot,
							webUrl: null,
							parentPath: null,
						},
					}
				: { items: [], truncated: false },
		);

		await connect({
			input: { projectId: "project-1", folders: [FOLDER] },
			context: CONTEXT,
		});

		expect(mocks.connectFolders.mock.calls[0]?.[0].folders).toEqual([
			drivePath ? { ...FOLDER, drivePath } : FOLDER,
		]);
	});

	it("still connects, without a path, a folder whose lookup finds nothing", async () => {
		mocks.documentFolderCount.mockResolvedValue(1);
		mocks.executeTool.mockImplementation(async (method: string) =>
			method === "get_drive_item"
				? { status: "failed", httpStatus: 404, retryAfterSeconds: null }
				: { items: [], truncated: false },
		);

		expect(
			await connect({
				input: { projectId: "project-1", folders: [FOLDER] },
				context: CONTEXT,
			}),
		).toEqual({ connected: 1, importStarted: true });
		expect(mocks.connectFolders).toHaveBeenCalledWith(
			expect.objectContaining({ folders: [FOLDER] }),
		);
	});

	it.each([
		[
			"answers with an error",
			async () => ({
				status: "failed",
				httpStatus: 503,
				retryAfterSeconds: null,
			}),
		],
		[
			"throws",
			async () => {
				throw new Error("socket hang up at graph.example.com");
			},
		],
	])(
		"refuses the connect when a folder's path lookup %s, so the overlap check is not skipped",
		async (_case, lookup) => {
			mocks.documentFolderCount.mockResolvedValue(1);
			mocks.executeTool.mockImplementation(async (method: string) =>
				method === "get_drive_item"
					? lookup()
					: { items: [], truncated: false },
			);

			const refused = connect({
				input: { projectId: "project-1", folders: [FOLDER] },
				context: CONTEXT,
			});

			await expect(refused).rejects.toMatchObject({
				code: "BAD_GATEWAY",
				message:
					"Microsoft could not be reached. Try again in a moment.",
			});
			expect(mocks.connectFolders).not.toHaveBeenCalled();
			expect(mocks.signalWithStart).not.toHaveBeenCalled();
		},
	);

	it("reads no paths when no document folder is connected", async () => {
		await connect({
			input: { projectId: "project-1", folders: [FOLDER] },
			context: CONTEXT,
		});

		expect(mocks.executeTool).not.toHaveBeenCalledWith(
			"get_drive_item",
			expect.anything(),
			expect.anything(),
			expect.anything(),
			expect.anything(),
		);
	});
});

describe("listFolders and disconnectFolder", () => {
	it("lists the project's folders", async () => {
		mocks.listFolders.mockResolvedValue([{ id: "f-1" }]);

		expect(
			await list({ input: { projectId: "project-1" }, context: CONTEXT }),
		).toEqual({ folders: [{ id: "f-1" }] });
		expect(mocks.listFolders).toHaveBeenCalledWith("project-1");
	});

	it("disconnects a folder of this project", async () => {
		mocks.disconnectFolder.mockResolvedValue(true);

		expect(
			await disconnect({
				input: { projectId: "project-1", folderId: "f-1" },
				context: CONTEXT,
			}),
		).toEqual({ disconnected: true });
		expect(mocks.disconnectFolder).toHaveBeenCalledWith({
			projectId: "project-1",
			folderId: "f-1",
		});
	});

	it("says a folder of another project, or one already disconnected, is not found", async () => {
		mocks.disconnectFolder.mockResolvedValue(false);

		await expect(
			disconnect({
				input: { projectId: "project-1", folderId: "f-9" },
				context: CONTEXT,
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
	});
});

describe("setFolderRecordings (Fizzy #3634)", () => {
	beforeEach(() => {
		mocks.setRecordings.mockResolvedValue(true);
	});

	it("turns a folder's recording transcription on and wakes the sync, which offers its recordings again", async () => {
		const result = await setRecordings({
			input: {
				projectId: "project-1",
				folderId: "folder-1",
				enabled: true,
			},
			context: CONTEXT,
		});

		expect(result).toEqual({
			transcribeRecordings: true,
			importStarted: true,
		});
		expect(mocks.setRecordings).toHaveBeenCalledWith({
			projectId: "project-1",
			folderId: "folder-1",
			enabled: true,
		});
		expect(mocks.signalWithStart).toHaveBeenCalledWith(
			"transcriptFolderSyncWorkflow",
			expect.objectContaining({
				workflowId: "transcript-folder-sync-project-1",
				signal: "syncTranscriptFoldersNow",
			}),
		);
	});

	it("turns it off without waking anything", async () => {
		const result = await setRecordings({
			input: {
				projectId: "project-1",
				folderId: "folder-1",
				enabled: false,
			},
			context: CONTEXT,
		});

		expect(result).toEqual({
			transcribeRecordings: false,
			importStarted: false,
		});
		expect(mocks.signalWithStart).not.toHaveBeenCalled();
	});

	it.each([true, false])(
		"records who set the switch to %s, for which folder",
		async (enabled) => {
			await setRecordings({
				input: {
					projectId: "project-1",
					folderId: "folder-1",
					enabled,
				},
				context: CONTEXT,
			});

			expect(mocks.recordAudit).toHaveBeenCalledTimes(1);
			expect(mocks.recordAudit).toHaveBeenCalledWith(CONTEXT, {
				action: "project.transcript_folder.recordings_changed",
				category: "project",
				organizationId: "org-1",
				projectId: "project-1",
				resource: { type: "project_transcript_folder", id: "folder-1" },
				metadata: { transcribeRecordings: enabled },
			});
		},
	);

	it("keeps the switch on when the sync cannot be woken, and says so", async () => {
		mocks.signalWithStart.mockRejectedValue(new Error("Temporal down"));

		expect(
			await setRecordings({
				input: {
					projectId: "project-1",
					folderId: "folder-1",
					enabled: true,
				},
				context: CONTEXT,
			}),
		).toEqual({ transcribeRecordings: true, importStarted: false });
	});

	it("answers not found for a folder that is not a connected folder of the project", async () => {
		mocks.setRecordings.mockResolvedValue(false);

		await expect(
			setRecordings({
				input: {
					projectId: "project-1",
					folderId: "other",
					enabled: true,
				},
				context: CONTEXT,
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(mocks.signalWithStart).not.toHaveBeenCalled();
		expect(mocks.recordAudit).not.toHaveBeenCalled();
	});

	it("refuses an organization that is not the project's", async () => {
		await expect(
			setRecordings({
				input: {
					projectId: "project-1",
					organizationId: "org-2",
					folderId: "folder-1",
					enabled: true,
				},
				context: CONTEXT,
			}),
		).rejects.toThrow();
		expect(mocks.setRecordings).not.toHaveBeenCalled();
	});
});
