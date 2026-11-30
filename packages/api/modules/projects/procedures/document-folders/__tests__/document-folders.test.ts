/**
 * OneDrive, SharePoint, Google Drive and Dropbox document folders (Fizzy
 * #2808).
 *
 * Pinned here: every procedure answers NOT_FOUND while the feature is off and
 * refuses an organization that is not the project's; only listing is open to
 * viewers and guests, who get the reduced projection; folders are read through
 * the caller's own Microsoft connection, and what is stored about a folder
 * comes from Graph, not from the client; overlapping folders are refused by
 * name; every lifecycle change writes an audit row without the description's
 * text; and connecting, reconnecting, syncing and confirming removals wake the
 * project's sync with the project's organization.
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
		folderFindFirst: vi.fn(),
		folderFindMany: vi.fn(),
		folderCount: vi.fn(),
		transcriptFindMany: vi.fn(),
		isFeatureEnabled: vi.fn(),
		connectFolders: vi.fn(),
		listFolders: vi.fn(),
		describeFolder: vi.fn(),
		disconnectFolder: vi.fn(),
		confirmRemovals: vi.fn(),
		finishRead: vi.fn(),
		ownConnection: vi.fn(),
		executeTool: vi.fn(),
		signalWithStart: vi.fn(),
		audit: vi.fn(),
		hasProjectPermission: vi.fn(),
		googleResolve: vi.fn(),
		googleDetails: vi.fn(),
		googlePlaces: vi.fn(),
		googleFolder: vi.fn(),
		dropboxResolve: vi.fn(),
		dropboxDetails: vi.fn(),
		dropboxRoot: vi.fn(),
		dropboxFolder: vi.fn(),
	};
});

vi.mock("@repo/database", async (importOriginal) => ({
	// The real rule, so the picker counts the files an import would take.
	classifyDocumentFolderFile: (
		await importOriginal<typeof import("@repo/database")>()
	).classifyDocumentFolderFile,
	confirmDocumentFolderRemovals: mocks.confirmRemovals,
	// The real overlap rule, so a test can refuse as the database would.
	foldersOverlap: (await importOriginal<typeof import("@repo/database")>())
		.foldersOverlap,
	connectDocumentFolders: mocks.connectFolders,
	db: {
		project: { findUnique: mocks.projectFindUnique },
		projectDocumentFolder: {
			findFirst: mocks.folderFindFirst,
			findMany: mocks.folderFindMany,
			count: mocks.folderCount,
		},
		projectTranscriptFolder: { findMany: mocks.transcriptFindMany },
	},
	describeDocumentFolder: mocks.describeFolder,
	disconnectDocumentFolder: mocks.disconnectFolder,
	DOCUMENT_FOLDER_DESCRIPTION_MAX: 500,
	DOCUMENT_FOLDER_MAX_PER_PROJECT: 20,
	DOCUMENT_FOLDER_PROBLEM_CODE: { SYNC_START_FAILED: "SYNC_START_FAILED" },
	finishDocumentFolderRead: mocks.finishRead,
	FolderConnectRefusedError: mocks.FolderConnectRefusedError,
	isFeatureEnabled: mocks.isFeatureEnabled,
	listDocumentFolders: mocks.listFolders,
	resolveOwnWorkflowIntegrationForProvider: mocks.ownConnection,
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

// The Google Drive and Dropbox adapters, by what crosses their boundary: the
// caller's own connection, an item's details, and the picker's reads.
vi.mock("@repo/integrations/document-folders", () => ({
	documentFolderDriveAdapter: (provider: string) => {
		if (provider === "googledrive") {
			return {
				resolveOwnConnection: mocks.googleResolve,
				getItemDetails: mocks.googleDetails,
				isNotConnectedError: (message: string) =>
					message.includes("Google Drive not connected"),
			};
		}
		if (provider === "dropbox") {
			return {
				resolveOwnConnection: mocks.dropboxResolve,
				getItemDetails: mocks.dropboxDetails,
				isNotConnectedError: (message: string) =>
					message.includes("Dropbox not connected"),
			};
		}
		throw new Error(`unexpected adapter ${provider}`);
	},
	browseGoogleDrivePlaces: mocks.googlePlaces,
	browseGoogleDriveFolder: mocks.googleFolder,
	browseDropboxRoot: mocks.dropboxRoot,
	browseDropboxFolder: mocks.dropboxFolder,
	DOCUMENT_FOLDER_BROWSE_MAX_ITEMS: 1000,
	DROPBOX_ITEM_ID: /^id:[A-Za-z0-9_-]+$/,
	DROPBOX_NAMESPACE_ID: /^\d+$/,
}));

vi.mock("@repo/logs", () => ({
	logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

vi.mock("@repo/temporal", () => ({
	getTemporalClient: async () => ({
		workflow: { signalWithStart: mocks.signalWithStart },
	}),
}));

vi.mock("../../../../../lib/temporal-correlation", () => ({
	withCorrelationMemo: (o: unknown) => o,
}));

vi.mock("../../../../../lib/audit", () => ({
	recordAuditFromRequest: mocks.audit,
}));

/**
 * The procedure builder, reduced to what the tests read: each handler keeps
 * the permission its middleware asked for and its input schema.
 */
vi.mock("../../../../../orpc/procedures", () => {
	type State = { permission?: string; schema?: unknown };
	const chain = (state: State): Record<string, unknown> => ({
		use: (mw: { permission?: string } | undefined) =>
			chain({ ...state, permission: mw?.permission }),
		route: () => chain(state),
		input: (schema: unknown) => chain({ ...state, schema }),
		handler: (fn: object) => Object.assign(fn, state),
	});
	return {
		tenantProtectedProcedure: chain({}),
		requireProjectPermission: (permission: string) => ({ permission }),
		userHasProjectPermission: mocks.hasProjectPermission,
		Permissions: {
			PROJECT_UPDATE: "project:update",
			PROJECT_READ: "project:read",
		},
	};
});

import { foldersOverlap } from "@repo/database";
import {
	browseDocumentFoldersProcedure,
	confirmDocumentFolderRemovalsProcedure,
	connectDocumentFoldersProcedure,
	disconnectDocumentFolderProcedure,
	listDocumentFoldersProcedure,
	reconnectDocumentFolderProcedure,
	syncDocumentFoldersNowProcedure,
	updateDocumentFolderDescriptionProcedure,
} from "..";

type Procedure = ((args: {
	input: Record<string, unknown>;
	context: Record<string, unknown>;
}) => Promise<Record<string, unknown>>) & {
	permission?: string;
	schema?: {
		safeParse: (value: unknown) => { success: boolean };
	};
};

const browse = browseDocumentFoldersProcedure as unknown as Procedure;
const connect = connectDocumentFoldersProcedure as unknown as Procedure;
const reconnect = reconnectDocumentFolderProcedure as unknown as Procedure;
const list = listDocumentFoldersProcedure as unknown as Procedure;
const describeFolder =
	updateDocumentFolderDescriptionProcedure as unknown as Procedure;
const syncNow = syncDocumentFoldersNowProcedure as unknown as Procedure;
const confirm = confirmDocumentFolderRemovalsProcedure as unknown as Procedure;
const disconnect = disconnectDocumentFolderProcedure as unknown as Procedure;

const ALL: Array<[string, Procedure, Record<string, unknown>]> = [
	["browse", browse, { level: { kind: "roots" } }],
	[
		"connect",
		connect,
		{ folders: [{ driveId: "drive-1", itemId: "folder-1" }] },
	],
	["reconnect", reconnect, { folderId: "f-1" }],
	["list", list, {}],
	[
		"updateDescription",
		describeFolder,
		{ folderId: "f-1", description: "x" },
	],
	["syncNow", syncNow, {}],
	["confirmRemovals", confirm, { folderId: "f-1", expectedCount: 70 }],
	["disconnect", disconnect, { folderId: "f-1" }],
];

const CONTEXT = {
	user: { id: "user-1", email: "dev@example.com", name: "Dev" },
	session: {},
};

function call(
	procedure: Procedure,
	input: Record<string, unknown> = {},
	context: Record<string, unknown> = CONTEXT,
) {
	return procedure({ input: { projectId: "project-1", ...input }, context });
}

/** Answers Graph calls by method name; a function answers from the args. */
function graph(answers: Record<string, unknown>) {
	mocks.executeTool.mockImplementation(
		async (method: string, args: Record<string, unknown>) => {
			const answer = answers[method];
			if (typeof answer === "function") {
				return answer(args);
			}
			if (answer instanceof Error) {
				throw answer;
			}
			if (answer === undefined) {
				throw new Error(`unexpected Graph call ${method}`);
			}
			return answer;
		},
	);
}

function driveItem(overrides: Record<string, unknown> = {}) {
	return {
		status: "ok",
		item: {
			id: "folder-1",
			name: "Sales",
			driveId: "drive-1",
			driveType: "business",
			provider: "onedrive",
			isFolder: true,
			webUrl: "https://example-my.sharepoint.com/Sales",
			parentPath: "/",
			...overrides,
		},
	};
}

function auditRows(action: string) {
	return mocks.audit.mock.calls
		.map(([, row]) => row as Record<string, unknown>)
		.filter((row) => row.action === action);
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.projectFindUnique.mockResolvedValue({
		id: "project-1",
		organizationId: "org-1",
	});
	mocks.isFeatureEnabled.mockResolvedValue(true);
	mocks.ownConnection.mockResolvedValue({ id: "conn-1" });
	mocks.signalWithStart.mockResolvedValue({});
	mocks.finishRead.mockResolvedValue(undefined);
	mocks.transcriptFindMany.mockResolvedValue([]);
	mocks.hasProjectPermission.mockResolvedValue(true);
	mocks.folderFindFirst.mockResolvedValue({
		id: "f-1",
		name: "Sales",
		driveId: "drive-1",
		itemId: "folder-1",
		siteId: null,
		siteName: null,
		heldRemovalCount: 70,
	});
	mocks.folderCount.mockResolvedValue(1);
});

describe("permissions and gating", () => {
	it("opens only listing to viewers and guests", () => {
		for (const [name, procedure] of ALL) {
			expect(procedure.permission, name).toBe(
				name === "list" ? "project:read" : "project:update",
			);
		}
	});

	it.each(ALL)(
		"%s answers NOT_FOUND while the feature is off",
		async (_name, procedure, input) => {
			mocks.isFeatureEnabled.mockResolvedValue(false);

			await expect(call(procedure, input)).rejects.toMatchObject({
				code: "NOT_FOUND",
			});
			expect(mocks.isFeatureEnabled).toHaveBeenCalledWith(
				"CLOUD_DRIVE_FOLDERS",
				"org-1",
			);
			expect(mocks.executeTool).not.toHaveBeenCalled();
			expect(mocks.audit).not.toHaveBeenCalled();
		},
	);

	it.each(ALL)(
		"%s answers NOT_FOUND for a project without an organization",
		async (_name, procedure, input) => {
			mocks.projectFindUnique.mockResolvedValue({
				id: "project-1",
				organizationId: null,
			});

			await expect(call(procedure, input)).rejects.toMatchObject({
				code: "NOT_FOUND",
			});
			expect(mocks.isFeatureEnabled).not.toHaveBeenCalled();
		},
	);

	it.each(ALL)(
		"%s refuses an organization that is not the project's",
		async (_name, procedure, input) => {
			await expect(
				call(procedure, { ...input, organizationId: "org-2" }),
			).rejects.toMatchObject({ code: "BAD_REQUEST" });
			expect(mocks.executeTool).not.toHaveBeenCalled();
			expect(mocks.connectFolders).not.toHaveBeenCalled();
			expect(mocks.listFolders).not.toHaveBeenCalled();
			expect(mocks.signalWithStart).not.toHaveBeenCalled();
		},
	);
});

describe("list", () => {
	it("gives an editor the full projection", async () => {
		mocks.listFolders.mockResolvedValue([{ id: "f-1", readerUserId: "u" }]);

		expect(await call(list)).toEqual({
			view: "editor",
			folders: [{ id: "f-1", readerUserId: "u" }],
		});
		expect(mocks.hasProjectPermission).toHaveBeenCalledWith({
			userId: "user-1",
			projectId: "project-1",
			permission: "project:update",
		});
		expect(mocks.listFolders).toHaveBeenCalledWith({
			projectId: "project-1",
			view: "editor",
		});
	});

	it("gives a viewer or guest the reduced projection", async () => {
		mocks.hasProjectPermission.mockResolvedValue(false);
		mocks.listFolders.mockResolvedValue([{ id: "f-1" }]);

		expect(await call(list)).toEqual({
			view: "viewer",
			folders: [{ id: "f-1" }],
		});
		expect(mocks.listFolders).toHaveBeenCalledWith({
			projectId: "project-1",
			view: "viewer",
		});
	});
});

describe("updateDescription", () => {
	it("stores the description and audits that it changed, never its text", async () => {
		mocks.describeFolder.mockResolvedValue({
			name: "Sales",
			previous: null,
			description: "Signed customer case studies",
		});

		expect(
			await call(describeFolder, {
				folderId: "f-1",
				description: "Signed customer\ncase studies",
			}),
		).toEqual({ description: "Signed customer case studies" });
		expect(mocks.describeFolder).toHaveBeenCalledWith({
			projectId: "project-1",
			folderId: "f-1",
			description: "Signed customer\ncase studies",
		});
		const [row] = auditRows("project.document_folder.updated");
		expect(row).toMatchObject({
			organizationId: "org-1",
			projectId: "project-1",
			resource: {
				type: "project_document_folder",
				id: "f-1",
				name: "Sales",
			},
			metadata: { descriptionSet: true, previouslySet: false },
		});
		expect(JSON.stringify(row)).not.toContain("case studies");
	});

	it("refuses a description over 500 characters", () => {
		const schema = describeFolder.schema;
		expect(
			schema?.safeParse({
				projectId: "project-1",
				folderId: "f-1",
				description: "x".repeat(501),
			}).success,
		).toBe(false);
		expect(
			schema?.safeParse({
				projectId: "project-1",
				folderId: "f-1",
				description: "x".repeat(500),
			}).success,
		).toBe(true);
		expect(
			schema?.safeParse({
				projectId: "project-1",
				folderId: "f-1",
				description: null,
			}).success,
		).toBe(true);
	});

	it("says a folder of another project, or a disconnected one, is not found", async () => {
		mocks.describeFolder.mockResolvedValue(null);

		await expect(
			call(describeFolder, { folderId: "f-9", description: "x" }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(mocks.audit).not.toHaveBeenCalled();
	});
});

describe("disconnect", () => {
	it("stops reading the folder, keeps its files, and audits it", async () => {
		mocks.disconnectFolder.mockResolvedValue({ name: "Sales" });

		expect(await call(disconnect, { folderId: "f-1" })).toEqual({
			disconnected: true,
		});
		expect(mocks.disconnectFolder).toHaveBeenCalledWith({
			projectId: "project-1",
			folderId: "f-1",
		});
		expect(auditRows("project.document_folder.disconnected")).toEqual([
			expect.objectContaining({
				organizationId: "org-1",
				projectId: "project-1",
				resource: {
					type: "project_document_folder",
					id: "f-1",
					name: "Sales",
				},
			}),
		]);
		expect(mocks.signalWithStart).not.toHaveBeenCalled();
	});

	it("says a folder of another project, or one already disconnected, is not found", async () => {
		mocks.disconnectFolder.mockResolvedValue(null);

		await expect(
			call(disconnect, { folderId: "f-9" }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(mocks.audit).not.toHaveBeenCalled();
	});
});

describe("connect", () => {
	beforeEach(() => {
		graph({ get_drive_item: driveItem() });
		mocks.connectFolders.mockResolvedValue([
			{
				folderId: "f-1",
				driveId: "drive-1",
				itemId: "folder-1",
				name: "Sales",
				reconnected: false,
				previousUserId: null,
				readerEpoch: 0,
			},
		]);
	});

	it("connects a folder the caller can read, as described by Graph, audits it and wakes the sync", async () => {
		const result = await call(connect, {
			folders: [
				{
					driveId: "drive-1",
					itemId: "folder-1",
					description: "Signed customer case studies",
				},
			],
		});

		expect(result).toEqual({
			folders: [{ folderId: "f-1", name: "Sales", reconnected: false }],
			importStarted: true,
		});
		expect(mocks.executeTool).toHaveBeenCalledWith(
			"get_drive_item",
			{ driveId: "drive-1", itemId: "folder-1" },
			"user-1",
			"org-1",
			"conn-1",
		);
		expect(mocks.connectFolders).toHaveBeenCalledWith({
			projectId: "project-1",
			userId: "user-1",
			organizationId: "org-1",
			folders: [
				{
					provider: "onedrive",
					driveId: "drive-1",
					itemId: "folder-1",
					name: "Sales",
					webUrl: "https://example-my.sharepoint.com/Sales",
					drivePath: "/Sales",
					siteId: null,
					siteName: null,
					libraryName: null,
					description: "Signed customer case studies",
				},
			],
			transcriptFolderPaths: [],
		});
		const rows = auditRows("project.document_folder.connected");
		expect(rows).toEqual([
			expect.objectContaining({
				organizationId: "org-1",
				projectId: "project-1",
				resource: {
					type: "project_document_folder",
					id: "f-1",
					name: "Sales",
				},
				metadata: { provider: "onedrive", hasDescription: true },
			}),
		]);
		expect(JSON.stringify(rows)).not.toContain("case studies");
		expect(mocks.signalWithStart).toHaveBeenCalledWith(
			"documentFolderSyncWorkflow",
			{
				taskQueue: "project-documents",
				workflowId: "document-folder-sync-project-1",
				args: [{ projectId: "project-1", organizationId: "org-1" }],
				signal: "syncDocumentFoldersNow",
				signalArgs: [],
			},
		);
	});

	it("stores a library root under its real id, with the library and site Graph names", async () => {
		graph({
			get_drive_item: driveItem({
				id: "root-id",
				name: "root",
				driveId: "lib-1",
				driveType: "documentLibrary",
				provider: "sharepoint",
				parentPath: null,
			}),
			list_sharepoint_site_drives: {
				status: "ok",
				drives: [
					{
						id: "lib-1",
						name: "Documents",
						driveType: "documentLibrary",
						provider: "sharepoint",
						webUrl: null,
					},
				],
			},
			search_sharepoint_sites: {
				status: "ok",
				sites: [
					{ id: "site-9", name: "Marketing Archive", webUrl: null },
					{ id: "site-1", name: "Marketing Team", webUrl: null },
				],
			},
		});

		await call(connect, {
			folders: [
				{
					driveId: "lib-1",
					itemId: "root",
					siteId: "site-1",
					siteName: "Marketing",
				},
			],
		});

		expect(mocks.executeTool).toHaveBeenCalledWith(
			"list_sharepoint_site_drives",
			{ siteId: "site-1" },
			"user-1",
			"org-1",
			"conn-1",
		);
		expect(mocks.connectFolders.mock.calls[0][0].folders).toEqual([
			expect.objectContaining({
				provider: "sharepoint",
				driveId: "lib-1",
				itemId: "root-id",
				name: "Documents",
				drivePath: "/",
				siteId: "site-1",
				siteName: "Marketing Team",
				libraryName: "Documents",
			}),
		]);
	});

	it("leaves the site unnamed when Graph's search does not find it", async () => {
		graph({
			get_drive_item: driveItem({
				driveId: "lib-1",
				driveType: "documentLibrary",
				provider: "sharepoint",
				parentPath: "/Plans",
			}),
			list_sharepoint_site_drives: {
				status: "ok",
				drives: [{ id: "lib-1", name: "Documents" }],
			},
			search_sharepoint_sites: { status: "ok", sites: [] },
		});

		await call(connect, {
			folders: [
				{
					driveId: "lib-1",
					itemId: "folder-1",
					siteId: "site-1",
					siteName: "Made up",
				},
			],
		});

		expect(mocks.connectFolders.mock.calls[0][0].folders).toEqual([
			expect.objectContaining({
				drivePath: "/Plans/Sales",
				siteId: "site-1",
				siteName: null,
				libraryName: "Documents",
			}),
		]);
	});

	it("refuses a SharePoint folder whose library is not in the named site", async () => {
		graph({
			get_drive_item: driveItem({
				driveId: "lib-1",
				driveType: "documentLibrary",
				provider: "sharepoint",
			}),
			list_sharepoint_site_drives: {
				status: "ok",
				drives: [{ id: "lib-2", name: "Other" }],
			},
		});

		await expect(
			call(connect, {
				folders: [
					{ driveId: "lib-1", itemId: "folder-1", siteId: "site-1" },
				],
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(mocks.connectFolders).not.toHaveBeenCalled();
	});

	it("refuses a SharePoint folder chosen without its site", async () => {
		graph({
			get_drive_item: driveItem({
				driveType: "documentLibrary",
				provider: "sharepoint",
			}),
		});

		await expect(
			call(connect, {
				folders: [{ driveId: "drive-1", itemId: "folder-1" }],
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(mocks.connectFolders).not.toHaveBeenCalled();
	});

	it("answers a caller without a Microsoft connection of their own with a connect prompt", async () => {
		mocks.ownConnection.mockResolvedValue(null);

		await expect(
			call(connect, {
				folders: [{ driveId: "drive-1", itemId: "folder-1" }],
			}),
		).rejects.toMatchObject({
			code: "PRECONDITION_FAILED",
			data: { code: "MICROSOFT_NOT_CONNECTED" },
		});
		expect(mocks.ownConnection).toHaveBeenCalledWith(
			"MICROSOFT_GRAPH",
			"user-1",
			"org-1",
		);
		expect(mocks.executeTool).not.toHaveBeenCalled();
	});

	it("answers a revoked connection with a connect prompt", async () => {
		graph({ get_drive_item: new Error("Microsoft not connected.") });

		await expect(
			call(connect, {
				folders: [{ driveId: "drive-1", itemId: "folder-1" }],
			}),
		).rejects.toMatchObject({
			code: "PRECONDITION_FAILED",
			data: { code: "MICROSOFT_NOT_CONNECTED" },
		});
	});

	it("connects nothing when one folder cannot be read", async () => {
		graph({
			get_drive_item: ({ itemId }: { itemId: string }) =>
				itemId === "folder-2"
					? {
							status: "failed",
							httpStatus: 404,
							retryAfterSeconds: null,
						}
					: driveItem(),
		});

		await expect(
			call(connect, {
				folders: [
					{ driveId: "drive-1", itemId: "folder-1" },
					{ driveId: "drive-1", itemId: "folder-2" },
				],
			}),
		).rejects.toMatchObject({
			code: "BAD_REQUEST",
			data: { driveId: "drive-1", itemId: "folder-2" },
		});
		expect(mocks.connectFolders).not.toHaveBeenCalled();
		expect(mocks.signalWithStart).not.toHaveBeenCalled();
		expect(mocks.audit).not.toHaveBeenCalled();
	});

	it("answers a Graph read that fails outright with try-again, not Graph's words", async () => {
		graph({
			get_drive_item: new Error(
				"Microsoft Graph API error while reading the item: 500 internalError",
			),
		});

		const failed = call(connect, {
			folders: [{ driveId: "drive-1", itemId: "folder-1" }],
		});
		await expect(failed).rejects.toMatchObject({ code: "BAD_GATEWAY" });
		await expect(failed).rejects.not.toThrow(/internalError/);
		expect(mocks.connectFolders).not.toHaveBeenCalled();
	});

	it("refuses a file, or an item in no OneDrive or SharePoint drive", async () => {
		graph({ get_drive_item: driveItem({ isFolder: false }) });
		await expect(
			call(connect, {
				folders: [{ driveId: "drive-1", itemId: "folder-1" }],
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });

		graph({
			get_drive_item: driveItem({ driveType: null, provider: null }),
		});
		await expect(
			call(connect, {
				folders: [{ driveId: "drive-1", itemId: "folder-1" }],
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(mocks.connectFolders).not.toHaveBeenCalled();
	});

	it("says so on the folders when the sync could not be started, and still returns them", async () => {
		mocks.signalWithStart.mockRejectedValue(new Error("Temporal down"));

		expect(
			await call(connect, {
				folders: [{ driveId: "drive-1", itemId: "folder-1" }],
			}),
		).toEqual({
			folders: [{ folderId: "f-1", name: "Sales", reconnected: false }],
			importStarted: false,
		});
		// At the epoch the connect returned, so a later reconnect's state
		// is not overwritten.
		expect(mocks.finishRead).toHaveBeenCalledWith({
			folderId: "f-1",
			readerEpoch: 0,
			problemCode: "SYNC_START_FAILED",
		});
	});

	it("refuses a folder inside a connected document folder, naming it", async () => {
		mocks.connectFolders.mockRejectedValue(
			new mocks.FolderConnectRefusedError(
				"OVERLAPS_DOCUMENT_FOLDER",
				"Case studies",
				"Sales",
			),
		);

		const refused = call(connect, {
			folders: [{ driveId: "drive-1", itemId: "folder-1" }],
		});

		await expect(refused).rejects.toMatchObject({
			code: "CONFLICT",
			data: {
				code: "OVERLAPS_DOCUMENT_FOLDER",
				existingFolderName: "Sales",
			},
		});
		await expect(refused).rejects.toThrow(/"Sales"/);
		expect(mocks.audit).not.toHaveBeenCalled();
		expect(mocks.signalWithStart).not.toHaveBeenCalled();
	});

	it("checks connected transcript folders in the same drive by their Graph paths", async () => {
		mocks.transcriptFindMany.mockResolvedValue([
			{ driveId: "drive-1", itemId: "t-1" },
		]);
		graph({
			get_drive_item: ({ itemId }: { itemId: string }) =>
				itemId === "t-1"
					? driveItem({
							id: "t-1",
							name: "Transcripts",
							parentPath: "/Sales",
						})
					: driveItem(),
		});
		mocks.connectFolders.mockRejectedValue(
			new mocks.FolderConnectRefusedError(
				"OVERLAPS_TRANSCRIPT_FOLDER",
				"Sales",
				"Transcripts",
			),
		);

		await expect(
			call(connect, {
				folders: [{ driveId: "drive-1", itemId: "folder-1" }],
			}),
		).rejects.toMatchObject({
			code: "CONFLICT",
			data: { code: "OVERLAPS_TRANSCRIPT_FOLDER" },
		});
		expect(mocks.transcriptFindMany).toHaveBeenCalledWith({
			where: {
				projectId: "project-1",
				disconnectedAt: null,
				driveId: { in: ["drive-1"] },
			},
			select: { driveId: true, itemId: true },
		});
		expect(
			mocks.connectFolders.mock.calls[0][0].transcriptFolderPaths,
		).toEqual([
			{
				driveId: "drive-1",
				itemId: "t-1",
				drivePath: "/Sales/Transcripts",
			},
		]);
	});

	it("lets a transcript folder gone from the drive pass, and refuses one it cannot check", async () => {
		mocks.transcriptFindMany.mockResolvedValue([
			{ driveId: "drive-1", itemId: "t-1" },
		]);
		const transcriptAnswer = { status: "failed", httpStatus: 404 };
		graph({
			get_drive_item: ({ itemId }: { itemId: string }) =>
				itemId === "t-1" ? transcriptAnswer : driveItem(),
		});

		await call(connect, {
			folders: [{ driveId: "drive-1", itemId: "folder-1" }],
		});
		expect(
			mocks.connectFolders.mock.calls[0][0].transcriptFolderPaths,
		).toEqual([]);

		mocks.connectFolders.mockClear();
		transcriptAnswer.httpStatus = 503;
		await expect(
			call(connect, {
				folders: [{ driveId: "drive-1", itemId: "folder-1" }],
			}),
		).rejects.toMatchObject({ code: "BAD_GATEWAY" });
		expect(mocks.connectFolders).not.toHaveBeenCalled();
	});

	it("refuses the folder past the project's limit, and more than 20 in one call", async () => {
		mocks.connectFolders.mockRejectedValue(
			new mocks.FolderConnectRefusedError(
				"TOO_MANY_FOLDERS",
				"Sales",
				null,
			),
		);

		await expect(
			call(connect, {
				folders: [{ driveId: "drive-1", itemId: "folder-1" }],
			}),
		).rejects.toMatchObject({
			code: "BAD_REQUEST",
			data: { code: "TOO_MANY_FOLDERS" },
		});

		const folders = (n: number) =>
			Array.from({ length: n }, (_, i) => ({
				driveId: "drive-1",
				itemId: `folder-${i}`,
			}));
		expect(
			connect.schema?.safeParse({
				projectId: "project-1",
				folders: folders(21),
			}).success,
		).toBe(false);
		expect(
			connect.schema?.safeParse({
				projectId: "project-1",
				folders: folders(20),
			}).success,
		).toBe(true);
		expect(
			connect.schema?.safeParse({
				projectId: "project-1",
				folders: [
					{
						driveId: "drive-1",
						itemId: "folder-1",
						description: "x".repeat(501),
					},
				],
			}).success,
		).toBe(false);
	});

	it("audits connecting a connected folder again as a reconnect, with both readers", async () => {
		mocks.connectFolders.mockResolvedValue([
			{
				folderId: "f-1",
				driveId: "drive-1",
				itemId: "folder-1",
				name: "Sales",
				reconnected: true,
				previousUserId: "user-0",
				readerEpoch: 4,
			},
		]);

		await call(connect, {
			folders: [{ driveId: "drive-1", itemId: "folder-1" }],
		});

		expect(auditRows("project.document_folder.connected")).toEqual([]);
		expect(auditRows("project.document_folder.reconnected")).toEqual([
			expect.objectContaining({
				metadata: {
					provider: "onedrive",
					previousReaderId: "user-0",
					readerId: "user-1",
				},
			}),
		]);
	});
});

describe("reconnect", () => {
	beforeEach(() => {
		graph({ get_drive_item: driveItem() });
		mocks.connectFolders.mockResolvedValue([
			{
				folderId: "f-1",
				driveId: "drive-1",
				itemId: "folder-1",
				name: "Sales",
				reconnected: true,
				previousUserId: "user-0",
				readerEpoch: 4,
			},
		]);
	});

	it("makes the caller the reader, keeps the description, audits both readers and wakes the sync", async () => {
		expect(await call(reconnect, { folderId: "f-1" })).toEqual({
			folderId: "f-1",
			importStarted: true,
		});
		expect(mocks.folderFindFirst).toHaveBeenCalledWith(
			expect.objectContaining({
				where: {
					id: "f-1",
					projectId: "project-1",
					disconnectedAt: null,
				},
			}),
		);
		const params = mocks.connectFolders.mock.calls[0][0];
		expect(params).toMatchObject({
			projectId: "project-1",
			userId: "user-1",
			organizationId: "org-1",
		});
		expect(params.folders).toHaveLength(1);
		expect(params.folders[0]).toMatchObject({
			driveId: "drive-1",
			itemId: "folder-1",
			provider: "onedrive",
		});
		expect(params.folders[0]).not.toHaveProperty("description");
		expect(auditRows("project.document_folder.reconnected")).toEqual([
			expect.objectContaining({
				resource: {
					type: "project_document_folder",
					id: "f-1",
					name: "Sales",
				},
				metadata: {
					provider: "onedrive",
					previousReaderId: "user-0",
					readerId: "user-1",
				},
			}),
		]);
		expect(mocks.signalWithStart).toHaveBeenCalledTimes(1);
	});

	it("reconnects the stored folder even when Graph spells its ids differently", async () => {
		graph({
			get_drive_item: driveItem({ id: "FOLDER-1", driveId: "DRIVE-1" }),
		});

		await call(reconnect, { folderId: "f-1" });

		expect(mocks.connectFolders.mock.calls[0][0].folders[0]).toMatchObject({
			driveId: "drive-1",
			itemId: "folder-1",
		});
	});

	it("says a folder that is not connected to this project is not found", async () => {
		mocks.folderFindFirst.mockResolvedValue(null);

		await expect(
			call(reconnect, { folderId: "f-9" }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(mocks.connectFolders).not.toHaveBeenCalled();
	});

	it("records the problem when the sync could not be started", async () => {
		mocks.signalWithStart.mockRejectedValue(new Error("Temporal down"));

		expect(await call(reconnect, { folderId: "f-1" })).toEqual({
			folderId: "f-1",
			importStarted: false,
		});
		expect(mocks.finishRead).toHaveBeenCalledWith({
			folderId: "f-1",
			readerEpoch: 4,
			problemCode: "SYNC_START_FAILED",
		});
	});
});

describe("syncNow", () => {
	it("wakes the sync, starting it when it had ended", async () => {
		expect(await call(syncNow)).toEqual({ syncStarted: true });
		expect(mocks.folderCount).toHaveBeenCalledWith({
			where: { projectId: "project-1", disconnectedAt: null },
		});
		expect(mocks.signalWithStart).toHaveBeenCalledWith(
			"documentFolderSyncWorkflow",
			expect.objectContaining({
				workflowId: "document-folder-sync-project-1",
				args: [{ projectId: "project-1", organizationId: "org-1" }],
				signal: "syncDocumentFoldersNow",
			}),
		);
	});

	it("says there is nothing to sync when no folder is connected", async () => {
		mocks.folderCount.mockResolvedValue(0);

		await expect(call(syncNow)).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		expect(mocks.signalWithStart).not.toHaveBeenCalled();
	});

	it("says the sync could not be reached, without touching the folders", async () => {
		mocks.signalWithStart.mockRejectedValue(new Error("Temporal down"));

		await expect(call(syncNow)).rejects.toMatchObject({
			code: "SERVICE_UNAVAILABLE",
		});
		expect(mocks.finishRead).not.toHaveBeenCalled();
	});
});

describe("confirmRemovals", () => {
	it("confirms held removals, audits them before waking the sync", async () => {
		mocks.confirmRemovals.mockResolvedValue({
			status: "confirmed",
			retired: 70,
		});

		expect(
			await call(confirm, { folderId: "f-1", expectedCount: 70 }),
		).toEqual({
			status: "confirmed",
			retired: 70,
			syncStarted: true,
		});
		expect(mocks.confirmRemovals).toHaveBeenCalledWith({
			projectId: "project-1",
			folderId: "f-1",
			expectedCount: 70,
		});
		const [row] = auditRows("project.document_folder.removals_confirmed");
		expect(row).toMatchObject({
			organizationId: "org-1",
			projectId: "project-1",
			resource: {
				type: "project_document_folder",
				id: "f-1",
				name: "Sales",
			},
			metadata: { heldRemovalCount: 70, retiredCount: 70 },
		});
		expect(mocks.audit.mock.invocationCallOrder[0]).toBeLessThan(
			mocks.signalWithStart.mock.invocationCallOrder[0],
		);
	});

	it("audits and wakes nothing when nothing is held", async () => {
		mocks.confirmRemovals.mockResolvedValue({ status: "nothing_held" });

		expect(
			await call(confirm, { folderId: "f-1", expectedCount: 70 }),
		).toEqual({
			status: "nothing_held",
		});
		expect(mocks.audit).not.toHaveBeenCalled();
		expect(mocks.signalWithStart).not.toHaveBeenCalled();
	});

	it("removes, audits and wakes nothing when the held count changed, and returns the new count", async () => {
		mocks.confirmRemovals.mockResolvedValue({
			status: "stale",
			heldRemovalCount: 64,
		});

		expect(
			await call(confirm, { folderId: "f-1", expectedCount: 70 }),
		).toEqual({ status: "stale", heldRemovalCount: 64 });
		expect(mocks.audit).not.toHaveBeenCalled();
		expect(mocks.signalWithStart).not.toHaveBeenCalled();
	});

	it("takes the held count the editor saw as a whole number of files", () => {
		const parse = (input: Record<string, unknown>) =>
			confirm.schema?.safeParse({
				projectId: "project-1",
				folderId: "f-1",
				...input,
			}).success;

		expect(parse({ expectedCount: 70 })).toBe(true);
		expect(parse({ expectedCount: 0 })).toBe(true);
		expect(parse({})).toBe(false);
		expect(parse({ expectedCount: -1 })).toBe(false);
		expect(parse({ expectedCount: 1.5 })).toBe(false);
	});

	it("says a folder that is not connected to this project is not found", async () => {
		mocks.folderFindFirst.mockResolvedValue(null);

		await expect(
			call(confirm, { folderId: "f-9", expectedCount: 70 }),
		).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		expect(mocks.folderFindFirst).toHaveBeenCalledWith(
			expect.objectContaining({
				where: {
					id: "f-9",
					projectId: "project-1",
					disconnectedAt: null,
				},
			}),
		);
		expect(mocks.confirmRemovals).not.toHaveBeenCalled();
	});

	it("keeps the confirmation when the sync could not be woken, and says so", async () => {
		mocks.confirmRemovals.mockResolvedValue({
			status: "confirmed",
			retired: 70,
		});
		mocks.signalWithStart.mockRejectedValue(new Error("Temporal down"));

		expect(
			await call(confirm, { folderId: "f-1", expectedCount: 70 }),
		).toEqual({
			status: "confirmed",
			retired: 70,
			syncStarted: false,
		});
		expect(mocks.finishRead).not.toHaveBeenCalled();
	});
});

describe("browse", () => {
	const SITE = {
		id: "site-1",
		name: "Marketing",
		webUrl: "https://example.sharepoint.com/sites/marketing",
	};

	function file(overrides: Record<string, unknown>) {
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

	it("offers My OneDrive and the SharePoint sites the caller follows", async () => {
		graph({
			list_followed_sharepoint_sites: { status: "ok", sites: [SITE] },
		});

		expect(await call(browse, { level: { kind: "roots" } })).toEqual({
			level: "roots",
			provider: "microsoft",
			oneDrive: { status: "available" },
			sharePoint: {
				status: "available",
				followedSites: [
					{
						siteId: "site-1",
						name: "Marketing",
						webUrl: "https://example.sharepoint.com/sites/marketing",
					},
				],
			},
		});
		expect(mocks.executeTool).toHaveBeenCalledWith(
			"list_followed_sharepoint_sites",
			{},
			"user-1",
			"org-1",
			"conn-1",
		);
	});

	it("says SharePoint is unavailable for a personal account, keeping My OneDrive", async () => {
		graph({ list_followed_sharepoint_sites: { status: "unavailable" } });

		expect(await call(browse, { level: { kind: "roots" } })).toEqual({
			level: "roots",
			provider: "microsoft",
			oneDrive: { status: "available" },
			sharePoint: { status: "unavailable" },
		});
	});

	it("fails only the SharePoint root when the followed sites cannot be read", async () => {
		graph({ list_followed_sharepoint_sites: new Error("socket hang up") });

		expect(await call(browse, { level: { kind: "roots" } })).toEqual({
			level: "roots",
			provider: "microsoft",
			oneDrive: { status: "available" },
			sharePoint: { status: "error" },
		});
	});

	it("answers a revoked connection with a connect prompt, and a missing one before any Graph call", async () => {
		graph({
			list_followed_sharepoint_sites: new Error(
				"Microsoft not connected.",
			),
		});
		await expect(
			call(browse, { level: { kind: "roots" } }),
		).rejects.toMatchObject({
			code: "PRECONDITION_FAILED",
			data: { code: "MICROSOFT_NOT_CONNECTED" },
		});

		mocks.executeTool.mockClear();
		mocks.ownConnection.mockResolvedValue(null);
		await expect(
			call(browse, { level: { kind: "folders" } }),
		).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
		expect(mocks.executeTool).not.toHaveBeenCalled();
	});

	it("searches SharePoint sites", async () => {
		graph({ search_sharepoint_sites: { status: "ok", sites: [SITE] } });

		expect(
			await call(browse, { level: { kind: "sites", search: "market" } }),
		).toEqual({
			level: "sites",
			status: "available",
			sites: [
				{
					siteId: "site-1",
					name: "Marketing",
					webUrl: "https://example.sharepoint.com/sites/marketing",
				},
			],
		});
		expect(mocks.executeTool).toHaveBeenCalledWith(
			"search_sharepoint_sites",
			{ query: "market" },
			"user-1",
			"org-1",
			"conn-1",
		);

		graph({ search_sharepoint_sites: { status: "unavailable" } });
		expect(
			await call(browse, { level: { kind: "sites", search: "market" } }),
		).toEqual({ level: "sites", status: "unavailable" });
	});

	it("lists a site's document libraries", async () => {
		graph({
			list_sharepoint_site_drives: {
				status: "ok",
				drives: [
					{
						id: "lib-1",
						name: "Documents",
						driveType: "documentLibrary",
						provider: "sharepoint",
						webUrl: "https://example.sharepoint.com/sites/marketing/Shared%20Documents",
					},
					{
						id: "other",
						name: "Personal",
						driveType: "business",
						provider: "onedrive",
						webUrl: null,
					},
				],
			},
		});

		expect(
			await call(browse, { level: { kind: "drives", siteId: "site-1" } }),
		).toEqual({
			level: "drives",
			siteId: "site-1",
			status: "available",
			libraries: [
				{
					driveId: "lib-1",
					name: "Documents",
					webUrl: "https://example.sharepoint.com/sites/marketing/Shared%20Documents",
				},
			],
		});
		expect(mocks.executeTool).toHaveBeenCalledWith(
			"list_sharepoint_site_drives",
			{ siteId: "site-1" },
			"user-1",
			"org-1",
			"conn-1",
		);
	});

	it("lists the folders of My OneDrive with what this level would import", async () => {
		graph({
			list_drive_children: {
				items: [
					file({
						id: "a",
						name: "Sales",
						isFolder: true,
						childCount: 4,
						webUrl: "https://example-my.sharepoint.com/Sales",
						size: null,
					}),
					file({ id: "b", name: "Plan.pdf" }),
					file({ id: "c", name: "Notes.docx" }),
					file({ id: "d", name: "Deck.pptx" }),
					file({
						id: "e",
						name: "Photo.png",
						size: 15 * 1024 * 1024,
					}),
				],
				truncated: false,
			},
		});

		expect(await call(browse, { level: { kind: "folders" } })).toEqual({
			level: "folders",
			driveId: null,
			itemId: null,
			folders: [
				{
					driveId: "drive-1",
					itemId: "a",
					name: "Sales",
					childCount: 4,
					webUrl: "https://example-my.sharepoint.com/Sales",
				},
			],
			supportedFileCount: 2,
			truncated: false,
		});
		expect(mocks.executeTool).toHaveBeenCalledWith(
			"list_drive_children",
			{ driveId: undefined, itemId: undefined, maxItems: 1000 },
			"user-1",
			"org-1",
			"conn-1",
		);
	});

	it("opens a library at its root", async () => {
		graph({ list_drive_children: { items: [], truncated: false } });

		await call(browse, { level: { kind: "folders", driveId: "lib-1" } });

		expect(mocks.executeTool).toHaveBeenCalledWith(
			"list_drive_children",
			{ driveId: "lib-1", itemId: "root", maxItems: 1000 },
			"user-1",
			"org-1",
			"conn-1",
		);
	});

	it("refuses a folder named without its drive", async () => {
		await expect(
			call(browse, { level: { kind: "folders", itemId: "a" } }),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(mocks.executeTool).not.toHaveBeenCalled();
	});

	it("answers a folder Graph cannot read without Graph's own words", async () => {
		graph({
			list_drive_children: new Error(
				"Microsoft Graph API error while listing the folder: 500 internalError",
			),
		});

		const failed = call(browse, {
			level: { kind: "folders", driveId: "drive-1", itemId: "a" },
		});
		await expect(failed).rejects.toMatchObject({ code: "BAD_GATEWAY" });
		await expect(failed).rejects.not.toThrow(/internalError/);
	});

	it("accepts only the known levels, and a site search with words in it", () => {
		const parse = (level: unknown) =>
			browse.schema?.safeParse({ projectId: "project-1", level }).success;
		expect(parse({ kind: "roots" })).toBe(true);
		expect(parse({ kind: "sites", search: "market" })).toBe(true);
		expect(parse({ kind: "sites", search: "  " })).toBe(false);
		expect(parse({ kind: "drives" })).toBe(false);
		expect(parse({ kind: "shared" })).toBe(false);
	});
});

describe("Google Drive", () => {
	const READER = {
		userId: "user-1",
		organizationId: "org-1",
		connectionId: "gconn-1",
	};

	function googleItem(overrides: Record<string, unknown> = {}) {
		return {
			status: "ok",
			item: {
				id: "g-plans",
				name: "Plans",
				driveId: "my-root",
				driveType: null,
				provider: "googledrive",
				isFolder: true,
				webUrl: "https://drive.google.com/drive/folders/g-plans",
				parentPath: "/Work",
				drivePath: "/Work/Plans",
				ancestorIds: ["g-work", "my-root"],
				...overrides,
			},
		};
	}

	function entry(overrides: Record<string, unknown>) {
		return {
			id: "x",
			name: "x",
			isFolder: false,
			size: 10,
			mimeType: null,
			webUrl: null,
			...overrides,
		};
	}

	beforeEach(() => {
		mocks.googleResolve.mockResolvedValue({
			status: "connected",
			connection: READER,
		});
		mocks.googleDetails.mockResolvedValue(googleItem());
		mocks.connectFolders.mockResolvedValue([
			{
				folderId: "f-2",
				driveId: "my-root",
				itemId: "g-plans",
				name: "Plans",
				reconnected: false,
				previousUserId: null,
				readerEpoch: 0,
			},
		]);
	});

	describe("browse", () => {
		it("offers My Drive and the caller's shared drives, read with their own Google connection", async () => {
			mocks.googlePlaces.mockResolvedValue({
				myDrive: { id: "my-root", name: "My Drive" },
				sharedDrives: [
					{ id: "sd-1", name: "Design" },
					{ id: "sd-2", name: "Legal" },
				],
			});

			expect(
				await call(browse, {
					provider: "googledrive",
					level: { kind: "roots" },
				}),
			).toEqual({
				level: "roots",
				provider: "googledrive",
				myDrive: { driveId: "my-root", name: "My Drive" },
				sharedDrives: [
					{ driveId: "sd-1", name: "Design" },
					{ driveId: "sd-2", name: "Legal" },
				],
			});
			expect(mocks.googleResolve).toHaveBeenCalledWith({
				userId: "user-1",
				organizationId: "org-1",
			});
			expect(mocks.googlePlaces).toHaveBeenCalledWith(READER);
			expect(mocks.ownConnection).not.toHaveBeenCalled();
			expect(mocks.executeTool).not.toHaveBeenCalled();
		});

		it("answers a caller without a Google Drive connection with its own connect prompt", async () => {
			mocks.googleResolve.mockResolvedValue({ status: "not_connected" });

			await expect(
				call(browse, {
					provider: "googledrive",
					level: { kind: "roots" },
				}),
			).rejects.toMatchObject({
				code: "PRECONDITION_FAILED",
				data: { code: "GOOGLE_DRIVE_NOT_CONNECTED" },
			});
			expect(mocks.googlePlaces).not.toHaveBeenCalled();
		});

		it("asks for a reconnect when the grant cannot read folders", async () => {
			mocks.googleResolve.mockResolvedValue({
				status: "reconnect_required",
			});

			await expect(
				call(browse, {
					provider: "googledrive",
					level: { kind: "folders", driveId: "my-root" },
				}),
			).rejects.toMatchObject({
				code: "PRECONDITION_FAILED",
				data: { code: "GOOGLE_DRIVE_RECONNECT_REQUIRED" },
			});
			expect(mocks.googleFolder).not.toHaveBeenCalled();
		});

		it("lists a folder's folders, without child counts, with what this level would import", async () => {
			mocks.googleFolder.mockResolvedValue({
				items: [
					entry({
						id: "g-a",
						name: "Plans",
						isFolder: true,
						size: null,
						webUrl: "https://drive.google.com/drive/folders/g-a",
					}),
					// Drive allows a sibling of the same name.
					entry({
						id: "g-b",
						name: "Plans",
						isFolder: true,
						size: null,
						webUrl: "https://drive.google.com/drive/folders/g-b",
					}),
					entry({ id: "f-1", name: "Brief.pdf" }),
					// A Google Doc, typed as its export.
					entry({
						id: "f-2",
						name: "Roadmap.docx",
						size: null,
						mimeType:
							"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
					}),
					entry({
						id: "f-3",
						name: "Photo.png",
						size: 15 * 1024 * 1024,
					}),
				],
				truncated: false,
			});

			expect(
				await call(browse, {
					provider: "googledrive",
					level: {
						kind: "folders",
						driveId: "my-root",
						itemId: "g-work",
					},
				}),
			).toEqual({
				level: "folders",
				driveId: "my-root",
				itemId: "g-work",
				folders: [
					{
						driveId: "my-root",
						itemId: "g-a",
						name: "Plans",
						webUrl: "https://drive.google.com/drive/folders/g-a",
					},
					{
						driveId: "my-root",
						itemId: "g-b",
						name: "Plans",
						webUrl: "https://drive.google.com/drive/folders/g-b",
					},
				],
				supportedFileCount: 2,
				truncated: false,
			});
			expect(mocks.googleFolder).toHaveBeenCalledWith(READER, {
				folderId: "g-work",
				maxItems: 1000,
			});
		});

		it("opens a shared drive at its root", async () => {
			mocks.googleFolder.mockResolvedValue({
				items: [],
				truncated: true,
			});

			expect(
				await call(browse, {
					provider: "googledrive",
					level: { kind: "folders", driveId: "sd-1" },
				}),
			).toMatchObject({
				driveId: "sd-1",
				itemId: "sd-1",
				truncated: true,
			});
			expect(mocks.googleFolder).toHaveBeenCalledWith(READER, {
				folderId: "sd-1",
				maxItems: 1000,
			});
		});

		it("answers a revoked connection with the connect prompt, and any other failure without Google's words", async () => {
			mocks.googleFolder.mockRejectedValue(
				new Error("Google Drive not connected."),
			);
			await expect(
				call(browse, {
					provider: "googledrive",
					level: { kind: "folders", driveId: "my-root" },
				}),
			).rejects.toMatchObject({
				code: "PRECONDITION_FAILED",
				data: { code: "GOOGLE_DRIVE_NOT_CONNECTED" },
			});

			mocks.googleFolder.mockRejectedValue(
				new Error(
					"Google Drive API error while listing the folder: 500",
				),
			);
			const failed = call(browse, {
				provider: "googledrive",
				level: { kind: "folders", driveId: "my-root" },
			});
			await expect(failed).rejects.toMatchObject({ code: "BAD_GATEWAY" });
			await expect(failed).rejects.not.toThrow(/API error/);
		});

		it("refuses a Google folder level without its drive, and the SharePoint levels", async () => {
			for (const level of [
				{ kind: "folders" },
				{ kind: "folders", itemId: "g-a" },
				{ kind: "sites", search: "market" },
				{ kind: "drives", siteId: "site-1" },
			]) {
				await expect(
					call(browse, { provider: "googledrive", level }),
				).rejects.toMatchObject({ code: "BAD_REQUEST" });
			}
			expect(mocks.googleFolder).not.toHaveBeenCalled();
		});

		it("accepts only the known providers", () => {
			const parse = (provider: unknown) =>
				browse.schema?.safeParse({
					projectId: "project-1",
					provider,
					level: { kind: "roots" },
				}).success;
			expect(parse("googledrive")).toBe(true);
			expect(parse("microsoft")).toBe(true);
			expect(parse(undefined)).toBe(true);
			expect(parse("dropbox")).toBe(true);
			expect(parse("box")).toBe(false);
		});
	});

	describe("connect", () => {
		it("connects a folder as Google describes it, with its ancestor ids, audits it and wakes the sync", async () => {
			const result = await call(connect, {
				provider: "googledrive",
				folders: [
					{
						driveId: "my-root",
						itemId: "g-plans",
						description: "Quarterly roadmaps",
					},
				],
			});

			expect(result).toEqual({
				folders: [
					{ folderId: "f-2", name: "Plans", reconnected: false },
				],
				importStarted: true,
			});
			expect(mocks.googleDetails).toHaveBeenCalledWith(READER, {
				driveId: "my-root",
				itemId: "g-plans",
			});
			expect(mocks.connectFolders).toHaveBeenCalledWith({
				projectId: "project-1",
				userId: "user-1",
				organizationId: "org-1",
				folders: [
					{
						provider: "googledrive",
						driveId: "my-root",
						itemId: "g-plans",
						name: "Plans",
						webUrl: "https://drive.google.com/drive/folders/g-plans",
						drivePath: "/Work/Plans",
						ancestorIds: ["g-work", "my-root"],
						siteId: null,
						siteName: null,
						libraryName: null,
						description: "Quarterly roadmaps",
					},
				],
				transcriptFolderPaths: [],
			});
			expect(auditRows("project.document_folder.connected")).toEqual([
				expect.objectContaining({
					organizationId: "org-1",
					projectId: "project-1",
					resource: {
						type: "project_document_folder",
						id: "f-2",
						name: "Plans",
					},
					metadata: { provider: "googledrive", hasDescription: true },
				}),
			]);
			expect(mocks.signalWithStart).toHaveBeenCalledWith(
				"documentFolderSyncWorkflow",
				expect.objectContaining({
					args: [{ projectId: "project-1", organizationId: "org-1" }],
				}),
			);
		});

		it("needs no Microsoft connection, and reads no transcript folders from Graph", async () => {
			mocks.ownConnection.mockResolvedValue(null);
			mocks.transcriptFindMany.mockResolvedValue([
				{ driveId: "drive-1", itemId: "t-1" },
			]);

			await call(connect, {
				provider: "googledrive",
				folders: [{ driveId: "my-root", itemId: "g-plans" }],
			});

			expect(mocks.connectFolders).toHaveBeenCalledTimes(1);
			expect(mocks.ownConnection).not.toHaveBeenCalled();
			expect(mocks.executeTool).not.toHaveBeenCalled();
			expect(mocks.transcriptFindMany).not.toHaveBeenCalled();
		});

		it("passes same-named sibling folders by their own ids", async () => {
			mocks.googleDetails.mockImplementation(
				async (_reader: unknown, { itemId }: { itemId: string }) =>
					googleItem({ id: itemId }),
			);

			await call(connect, {
				provider: "googledrive",
				folders: [
					{ driveId: "my-root", itemId: "g-a" },
					{ driveId: "my-root", itemId: "g-b" },
				],
			});

			expect(mocks.connectFolders.mock.calls[0][0].folders).toEqual([
				expect.objectContaining({
					itemId: "g-a",
					drivePath: "/Work/Plans",
					ancestorIds: ["g-work", "my-root"],
				}),
				expect.objectContaining({
					itemId: "g-b",
					drivePath: "/Work/Plans",
					ancestorIds: ["g-work", "my-root"],
				}),
			]);
		});

		it("refuses a folder that overlaps a connected one, naming it", async () => {
			mocks.connectFolders.mockRejectedValue(
				new mocks.FolderConnectRefusedError(
					"OVERLAPS_DOCUMENT_FOLDER",
					"Plans",
					"Work",
				),
			);

			const refused = call(connect, {
				provider: "googledrive",
				folders: [{ driveId: "my-root", itemId: "g-plans" }],
			});

			await expect(refused).rejects.toMatchObject({
				code: "CONFLICT",
				data: {
					code: "OVERLAPS_DOCUMENT_FOLDER",
					existingFolderName: "Work",
				},
			});
			await expect(refused).rejects.toThrow(/"Work"/);
			expect(mocks.audit).not.toHaveBeenCalled();
			expect(mocks.signalWithStart).not.toHaveBeenCalled();
		});

		it("names a drive's root after its place", async () => {
			mocks.googleDetails.mockResolvedValue(
				googleItem({
					id: "sd-1",
					name: "Drive",
					driveId: "sd-1",
					parentPath: null,
					drivePath: null,
					ancestorIds: [],
				}),
			);
			mocks.googlePlaces.mockResolvedValue({
				myDrive: { id: "my-root", name: "My Drive" },
				sharedDrives: [{ id: "sd-1", name: "Design" }],
			});

			await call(connect, {
				provider: "googledrive",
				folders: [{ driveId: "sd-1", itemId: "sd-1" }],
			});

			expect(mocks.connectFolders.mock.calls[0][0].folders).toEqual([
				expect.objectContaining({
					driveId: "sd-1",
					itemId: "sd-1",
					name: "Design",
					drivePath: "/",
					ancestorIds: [],
				}),
			]);
		});

		it("refuses a folder the caller cannot open, and a file", async () => {
			mocks.googleDetails.mockResolvedValue({
				status: "failed",
				httpStatus: 404,
				retryAfterSeconds: null,
			});
			await expect(
				call(connect, {
					provider: "googledrive",
					folders: [{ driveId: "my-root", itemId: "g-plans" }],
				}),
			).rejects.toMatchObject({
				code: "BAD_REQUEST",
				data: {
					code: "GOOGLE_DRIVE_FOLDER_UNREADABLE",
					driveId: "my-root",
					itemId: "g-plans",
				},
			});

			mocks.googleDetails.mockResolvedValue(
				googleItem({ isFolder: false }),
			);
			await expect(
				call(connect, {
					provider: "googledrive",
					folders: [{ driveId: "my-root", itemId: "g-plans" }],
				}),
			).rejects.toMatchObject({ code: "BAD_REQUEST" });
			expect(mocks.connectFolders).not.toHaveBeenCalled();
		});

		it("answers throttling with try-again and a revoked connection with the connect prompt", async () => {
			mocks.googleDetails.mockResolvedValue({
				status: "failed",
				httpStatus: 429,
				retryAfterSeconds: 30,
			});
			await expect(
				call(connect, {
					provider: "googledrive",
					folders: [{ driveId: "my-root", itemId: "g-plans" }],
				}),
			).rejects.toMatchObject({ code: "BAD_GATEWAY" });

			mocks.googleDetails.mockRejectedValue(
				new Error("Google Drive not connected."),
			);
			await expect(
				call(connect, {
					provider: "googledrive",
					folders: [{ driveId: "my-root", itemId: "g-plans" }],
				}),
			).rejects.toMatchObject({
				code: "PRECONDITION_FAILED",
				data: { code: "GOOGLE_DRIVE_NOT_CONNECTED" },
			});
			expect(mocks.connectFolders).not.toHaveBeenCalled();
		});
	});

	describe("reconnect", () => {
		beforeEach(() => {
			mocks.folderFindFirst.mockResolvedValue({
				provider: "googledrive",
				driveId: "owner-root",
				itemId: "g-plans",
				siteId: null,
				siteName: null,
				drivePath: "/Work/Plans",
				ancestorIds: ["g-work", "owner-root"],
			});
			mocks.connectFolders.mockResolvedValue([
				{
					folderId: "f-2",
					driveId: "owner-root",
					itemId: "g-plans",
					name: "Plans",
					reconnected: true,
					previousUserId: "user-0",
					readerEpoch: 5,
				},
			]);
		});

		it("makes a second editor who can open the folder its reader, keeping its stored ids, path and ancestry", async () => {
			// Read as the second editor: their own root, and no parents they
			// can see.
			mocks.googleDetails.mockResolvedValue(
				googleItem({
					driveId: "user-1-root",
					parentPath: null,
					drivePath: null,
					ancestorIds: undefined,
				}),
			);

			expect(await call(reconnect, { folderId: "f-2" })).toEqual({
				folderId: "f-2",
				importStarted: true,
			});
			expect(mocks.googleDetails).toHaveBeenCalledWith(READER, {
				driveId: "owner-root",
				itemId: "g-plans",
			});
			const params = mocks.connectFolders.mock.calls[0][0];
			expect(params).toMatchObject({ userId: "user-1" });
			expect(params.folders).toEqual([
				expect.objectContaining({
					provider: "googledrive",
					driveId: "owner-root",
					itemId: "g-plans",
					name: "Plans",
					drivePath: "/Work/Plans",
					ancestorIds: ["g-work", "owner-root"],
				}),
			]);
			expect(params.folders[0]).not.toHaveProperty("description");
			expect(mocks.googlePlaces).not.toHaveBeenCalled();
			expect(auditRows("project.document_folder.reconnected")).toEqual([
				expect.objectContaining({
					metadata: {
						provider: "googledrive",
						previousReaderId: "user-0",
						readerId: "user-1",
					},
				}),
			]);
			expect(mocks.ownConnection).not.toHaveBeenCalled();
			expect(mocks.executeTool).not.toHaveBeenCalled();
		});

		it("stores the path and ancestry the new reader reads up to the root", async () => {
			mocks.googleDetails.mockResolvedValue(
				googleItem({
					driveId: "owner-root",
					parentPath: "/Archive",
					drivePath: "/Archive/Plans",
					ancestorIds: ["g-archive", "owner-root"],
				}),
			);

			await call(reconnect, { folderId: "f-2" });

			expect(
				mocks.connectFolders.mock.calls[0][0].folders[0],
			).toMatchObject({
				drivePath: "/Archive/Plans",
				ancestorIds: ["g-archive", "owner-root"],
			});
		});

		it("refuses an editor who cannot open the folder, before the reader changes", async () => {
			mocks.googleDetails.mockResolvedValue({
				status: "failed",
				httpStatus: 404,
				retryAfterSeconds: null,
			});

			const refused = call(reconnect, { folderId: "f-2" });

			await expect(refused).rejects.toMatchObject({
				code: "BAD_REQUEST",
				data: { code: "GOOGLE_DRIVE_FOLDER_UNREADABLE" },
			});
			await expect(refused).rejects.toThrow(
				/cannot open this folder in Google Drive/,
			);
			expect(mocks.connectFolders).not.toHaveBeenCalled();
			expect(mocks.audit).not.toHaveBeenCalled();
			expect(mocks.signalWithStart).not.toHaveBeenCalled();
		});

		it("answers an editor without a Google Drive connection with its connect prompt", async () => {
			mocks.googleResolve.mockResolvedValue({ status: "not_connected" });

			await expect(
				call(reconnect, { folderId: "f-2" }),
			).rejects.toMatchObject({
				code: "PRECONDITION_FAILED",
				data: { code: "GOOGLE_DRIVE_NOT_CONNECTED" },
			});
			expect(mocks.connectFolders).not.toHaveBeenCalled();
		});
	});
});

describe("Dropbox", () => {
	const READER = {
		userId: "user-1",
		organizationId: "org-1",
		connectionId: "dconn-1",
	};
	const ROOT_NS = "3235641";
	const NOT_CONNECTED =
		"Connect your Dropbox account to choose Dropbox folders.";

	function dropboxItem(overrides: Record<string, unknown> = {}) {
		return {
			status: "ok",
			item: {
				id: "id:plans",
				name: "Plans",
				driveId: ROOT_NS,
				driveType: null,
				provider: "dropbox",
				isFolder: true,
				webUrl: "https://www.dropbox.com/home/Work/Plans",
				parentPath: "/Work",
				drivePath: "/Work/Plans",
				...overrides,
			},
		};
	}

	function entry(overrides: Record<string, unknown>) {
		return {
			id: "id:x",
			name: "x",
			isFolder: false,
			size: 10,
			mimeType: null,
			webUrl: null,
			path: "/x",
			...overrides,
		};
	}

	function connectDropbox(itemId = "id:plans", driveId = ROOT_NS) {
		return call(connect, {
			provider: "dropbox",
			folders: [{ driveId, itemId }],
		});
	}

	beforeEach(() => {
		mocks.dropboxResolve.mockResolvedValue({
			status: "connected",
			connection: READER,
		});
		mocks.dropboxRoot.mockResolvedValue({
			driveId: ROOT_NS,
			name: "Example Team",
		});
		mocks.dropboxDetails.mockResolvedValue(dropboxItem());
		mocks.connectFolders.mockResolvedValue([
			{
				folderId: "f-3",
				driveId: ROOT_NS,
				itemId: "id:plans",
				name: "Plans",
				reconnected: false,
				previousUserId: null,
				readerEpoch: 0,
			},
		]);
	});

	it.each([
		["browse", browse, { provider: "dropbox", level: { kind: "roots" } }],
		[
			"connect",
			connect,
			{
				provider: "dropbox",
				folders: [{ driveId: ROOT_NS, itemId: "id:plans" }],
			},
		],
	] as Array<[string, Procedure, Record<string, unknown>]>)(
		"%s refuses another organization, and answers NOT_FOUND while the feature is off, before any Dropbox read",
		async (_name, procedure, input) => {
			await expect(
				call(procedure, { ...input, organizationId: "org-2" }),
			).rejects.toMatchObject({ code: "BAD_REQUEST" });

			mocks.isFeatureEnabled.mockResolvedValue(false);
			await expect(call(procedure, input)).rejects.toMatchObject({
				code: "NOT_FOUND",
			});

			expect(mocks.dropboxResolve).not.toHaveBeenCalled();
			expect(mocks.dropboxRoot).not.toHaveBeenCalled();
			expect(mocks.connectFolders).not.toHaveBeenCalled();
		},
	);

	describe("browse", () => {
		it("offers the caller's Dropbox as one place, by its root namespace and the team's name", async () => {
			expect(
				await call(browse, {
					provider: "dropbox",
					level: { kind: "roots" },
				}),
			).toEqual({
				level: "roots",
				provider: "dropbox",
				root: { driveId: ROOT_NS, name: "Example Team" },
			});
			expect(mocks.dropboxResolve).toHaveBeenCalledWith({
				userId: "user-1",
				organizationId: "org-1",
			});
			expect(mocks.dropboxRoot).toHaveBeenCalledWith(READER);
			expect(mocks.ownConnection).not.toHaveBeenCalled();
			expect(mocks.googleResolve).not.toHaveBeenCalled();
			expect(mocks.executeTool).not.toHaveBeenCalled();
		});

		it("answers a caller without a Dropbox connection with its own connect prompt", async () => {
			mocks.dropboxResolve.mockResolvedValue({ status: "not_connected" });

			const refused = call(browse, {
				provider: "dropbox",
				level: { kind: "roots" },
			});

			await expect(refused).rejects.toMatchObject({
				code: "PRECONDITION_FAILED",
				message: NOT_CONNECTED,
				data: { code: "DROPBOX_NOT_CONNECTED" },
			});
			expect(mocks.dropboxRoot).not.toHaveBeenCalled();
		});

		it("lists the root's folders, without child counts, with what this level would import", async () => {
			mocks.dropboxFolder.mockResolvedValue({
				items: [
					entry({
						id: "id:plans",
						name: "Plans",
						isFolder: true,
						size: null,
						webUrl: "https://www.dropbox.com/home/Plans",
						path: "/Plans",
					}),
					entry({ id: "id:brief", name: "Brief.pdf" }),
					entry({ id: "id:tool", name: "tool.exe" }),
				],
				truncated: false,
			});

			expect(
				await call(browse, {
					provider: "dropbox",
					level: { kind: "folders", driveId: ROOT_NS },
				}),
			).toEqual({
				level: "folders",
				driveId: ROOT_NS,
				itemId: null,
				folders: [
					{
						driveId: ROOT_NS,
						itemId: "id:plans",
						name: "Plans",
						webUrl: "https://www.dropbox.com/home/Plans",
					},
				],
				supportedFileCount: 1,
				truncated: false,
			});
			expect(mocks.dropboxFolder).toHaveBeenCalledWith(READER, {
				driveId: ROOT_NS,
				folderId: "",
				maxItems: 1000,
			});
		});

		it("opens a folder by its Dropbox id", async () => {
			mocks.dropboxFolder.mockResolvedValue({
				items: [],
				truncated: true,
			});

			expect(
				await call(browse, {
					provider: "dropbox",
					level: {
						kind: "folders",
						driveId: ROOT_NS,
						itemId: "id:plans",
					},
				}),
			).toMatchObject({
				driveId: ROOT_NS,
				itemId: "id:plans",
				folders: [],
				truncated: true,
			});
			expect(mocks.dropboxFolder).toHaveBeenCalledWith(READER, {
				driveId: ROOT_NS,
				folderId: "id:plans",
				maxItems: 1000,
			});
		});

		it("answers a revoked connection with the connect prompt, and any other failure without Dropbox's words", async () => {
			mocks.dropboxFolder.mockRejectedValue(
				new Error("Dropbox not connected."),
			);
			await expect(
				call(browse, {
					provider: "dropbox",
					level: { kind: "folders", driveId: ROOT_NS },
				}),
			).rejects.toMatchObject({
				code: "PRECONDITION_FAILED",
				data: { code: "DROPBOX_NOT_CONNECTED" },
			});

			mocks.dropboxRoot.mockRejectedValue(
				new Error("Dropbox API error while reading the account: 500"),
			);
			const failed = call(browse, {
				provider: "dropbox",
				level: { kind: "roots" },
			});
			await expect(failed).rejects.toMatchObject({ code: "BAD_GATEWAY" });
			await expect(failed).rejects.toThrow(
				"Dropbox could not be reached. Try again in a moment.",
			);
		});

		it("refuses a Dropbox folder level without its root, by path, and the SharePoint levels", async () => {
			for (const level of [
				{ kind: "folders" },
				{ kind: "folders", itemId: "id:plans" },
				{ kind: "folders", driveId: ROOT_NS, itemId: "/Plans" },
				{ kind: "folders", driveId: "not-a-namespace" },
				{ kind: "sites", search: "market" },
				{ kind: "drives", siteId: "site-1" },
			]) {
				await expect(
					call(browse, { provider: "dropbox", level }),
				).rejects.toMatchObject({ code: "BAD_REQUEST" });
			}
			expect(mocks.dropboxFolder).not.toHaveBeenCalled();
		});
	});

	describe("connect", () => {
		it("connects a folder as Dropbox describes it, under the root namespace, audits it and wakes the sync", async () => {
			const result = await call(connect, {
				provider: "dropbox",
				folders: [
					{
						driveId: ROOT_NS,
						itemId: "id:plans",
						description: "Quarterly roadmaps",
					},
				],
			});

			expect(result).toEqual({
				folders: [
					{ folderId: "f-3", name: "Plans", reconnected: false },
				],
				importStarted: true,
			});
			expect(mocks.dropboxRoot).toHaveBeenCalledWith(READER);
			expect(mocks.dropboxDetails).toHaveBeenCalledWith(READER, {
				driveId: ROOT_NS,
				itemId: "id:plans",
			});
			expect(mocks.connectFolders).toHaveBeenCalledWith({
				projectId: "project-1",
				userId: "user-1",
				organizationId: "org-1",
				folders: [
					{
						provider: "dropbox",
						driveId: ROOT_NS,
						itemId: "id:plans",
						name: "Plans",
						webUrl: "https://www.dropbox.com/home/Work/Plans",
						drivePath: "/Work/Plans",
						ancestorIds: [],
						siteId: null,
						siteName: null,
						libraryName: null,
						description: "Quarterly roadmaps",
					},
				],
				transcriptFolderPaths: [],
			});
			expect(auditRows("project.document_folder.connected")).toEqual([
				expect.objectContaining({
					organizationId: "org-1",
					projectId: "project-1",
					resource: {
						type: "project_document_folder",
						id: "f-3",
						name: "Plans",
					},
					metadata: { provider: "dropbox", hasDescription: true },
				}),
			]);
			expect(mocks.signalWithStart).toHaveBeenCalledWith(
				"documentFolderSyncWorkflow",
				expect.objectContaining({
					args: [{ projectId: "project-1", organizationId: "org-1" }],
				}),
			);
		});

		it("needs no Microsoft or Google connection, and reads no transcript folders", async () => {
			mocks.ownConnection.mockResolvedValue(null);
			mocks.googleResolve.mockResolvedValue({ status: "not_connected" });
			mocks.transcriptFindMany.mockResolvedValue([
				{ driveId: ROOT_NS, itemId: "t-1" },
			]);

			await connectDropbox();

			expect(mocks.connectFolders).toHaveBeenCalledTimes(1);
			expect(mocks.ownConnection).not.toHaveBeenCalled();
			expect(mocks.googleResolve).not.toHaveBeenCalled();
			expect(mocks.executeTool).not.toHaveBeenCalled();
			expect(mocks.transcriptFindMany).not.toHaveBeenCalled();
		});

		it("reads the caller's root once for several folders in one call", async () => {
			mocks.dropboxDetails
				.mockResolvedValueOnce(dropboxItem())
				.mockResolvedValueOnce(
					dropboxItem({
						id: "id:specs",
						name: "Specs",
						webUrl: "https://www.dropbox.com/home/Work/Specs",
						drivePath: "/Work/Specs",
					}),
				);

			await call(connect, {
				provider: "dropbox",
				folders: [
					{ driveId: ROOT_NS, itemId: "id:plans" },
					{ driveId: ROOT_NS, itemId: "id:specs" },
				],
			});

			expect(mocks.dropboxRoot).toHaveBeenCalledTimes(1);
			expect(mocks.dropboxDetails).toHaveBeenCalledTimes(2);
			expect(mocks.connectFolders).toHaveBeenCalledWith(
				expect.objectContaining({
					folders: [
						expect.objectContaining({ itemId: "id:plans" }),
						expect.objectContaining({ itemId: "id:specs" }),
					],
				}),
			);
		});

		it("answers a root read refused as revoked with the connect prompt, and any other failure with try-again, connecting nothing", async () => {
			mocks.dropboxRoot.mockRejectedValueOnce(
				new Error("Dropbox not connected."),
			);
			await expect(connectDropbox()).rejects.toMatchObject({
				code: "PRECONDITION_FAILED",
				data: { code: "DROPBOX_NOT_CONNECTED" },
			});

			mocks.dropboxRoot.mockRejectedValueOnce(
				new Error("Dropbox API error while reading the account: 500"),
			);
			const failed = connectDropbox();
			await expect(failed).rejects.toMatchObject({ code: "BAD_GATEWAY" });
			await expect(failed).rejects.toThrow(
				"Dropbox could not be reached. Try again in a moment.",
			);

			expect(mocks.dropboxDetails).not.toHaveBeenCalled();
			expect(mocks.connectFolders).not.toHaveBeenCalled();
		});

		it("refuses a folder inside, above, or the same as a connected one by path, ignoring case", async () => {
			const connectedAt = (drivePath: string) => {
				mocks.connectFolders.mockImplementation(
					async ({
						folders,
					}: {
						folders: Array<{
							driveId: string;
							drivePath: string | null;
							name: string;
						}>;
					}) => {
						const existing = {
							driveId: ROOT_NS,
							drivePath,
							name: "Work",
						};
						for (const folder of folders) {
							if (foldersOverlap(existing, folder)) {
								throw new mocks.FolderConnectRefusedError(
									"OVERLAPS_DOCUMENT_FOLDER",
									folder.name,
									existing.name,
								);
							}
						}
						return [];
					},
				);
			};

			for (const [stored, chosen] of [
				["/Work", "/Work/Plans"],
				["/Work/Plans/Q3", "/Work/Plans"],
				["/work/plans", "/Work/Plans"],
			]) {
				connectedAt(stored);
				mocks.dropboxDetails.mockResolvedValue(
					dropboxItem({ drivePath: chosen }),
				);
				await expect(connectDropbox()).rejects.toMatchObject({
					code: "CONFLICT",
					data: {
						code: "OVERLAPS_DOCUMENT_FOLDER",
						existingFolderName: "Work",
					},
				});
			}

			connectedAt("/Work/Plans 2");
			mocks.dropboxDetails.mockResolvedValue(dropboxItem());
			await expect(connectDropbox()).resolves.toBeDefined();
			expect(auditRows("project.document_folder.connected")).toEqual([]);
		});

		it.each([
			[
				"the root",
				() => dropboxItem({ drivePath: "/", parentPath: null }),
			],
			[
				"a folder without a path",
				() =>
					dropboxItem({
						drivePath: null,
						parentPath: null,
						webUrl: null,
					}),
			],
			["a file", () => dropboxItem({ isFolder: false })],
			[
				"a folder Dropbox cannot find",
				() => ({
					status: "failed",
					httpStatus: 404,
					retryAfterSeconds: null,
				}),
			],
			[
				"a folder the caller may not open",
				() => ({
					status: "failed",
					httpStatus: 403,
					retryAfterSeconds: null,
				}),
			],
		])("refuses %s as unreadable", async (_name, details) => {
			mocks.dropboxDetails.mockResolvedValue(details());

			await expect(connectDropbox()).rejects.toMatchObject({
				code: "BAD_REQUEST",
				data: {
					code: "DROPBOX_FOLDER_UNREADABLE",
					driveId: ROOT_NS,
					itemId: "id:plans",
				},
			});
			expect(mocks.connectFolders).not.toHaveBeenCalled();
			expect(mocks.audit).not.toHaveBeenCalled();
		});

		it("refuses a folder named by path, before any Dropbox read", async () => {
			await expect(connectDropbox("/Work/Plans")).rejects.toMatchObject({
				code: "BAD_REQUEST",
				data: { code: "DROPBOX_FOLDER_UNREADABLE" },
			});
			await expect(connectDropbox("")).rejects.toMatchObject({
				code: "BAD_REQUEST",
				data: { code: "DROPBOX_FOLDER_UNREADABLE" },
			});
			expect(mocks.dropboxRoot).not.toHaveBeenCalled();
			expect(mocks.dropboxDetails).not.toHaveBeenCalled();
			expect(mocks.connectFolders).not.toHaveBeenCalled();
		});

		it("refuses a drive other than the caller's current root namespace", async () => {
			await expect(
				connectDropbox("id:plans", "999"),
			).rejects.toMatchObject({
				code: "BAD_REQUEST",
				data: { code: "DROPBOX_FOLDER_UNREADABLE", driveId: "999" },
			});
			expect(mocks.dropboxDetails).not.toHaveBeenCalled();
			expect(mocks.connectFolders).not.toHaveBeenCalled();
		});

		it("answers throttling and outages with try-again, and a revoked connection with the connect prompt", async () => {
			for (const httpStatus of [429, 503]) {
				mocks.dropboxDetails.mockResolvedValue({
					status: "failed",
					httpStatus,
					retryAfterSeconds: 30,
				});
				await expect(connectDropbox()).rejects.toMatchObject({
					code: "BAD_GATEWAY",
				});
			}

			mocks.dropboxDetails.mockResolvedValue({
				status: "failed",
				httpStatus: 401,
				retryAfterSeconds: null,
			});
			await expect(connectDropbox()).rejects.toMatchObject({
				code: "PRECONDITION_FAILED",
				data: { code: "DROPBOX_NOT_CONNECTED" },
			});

			mocks.dropboxRoot.mockRejectedValue(
				new Error("Dropbox not connected."),
			);
			await expect(connectDropbox()).rejects.toMatchObject({
				code: "PRECONDITION_FAILED",
				message: NOT_CONNECTED,
				data: { code: "DROPBOX_NOT_CONNECTED" },
			});

			mocks.dropboxResolve.mockResolvedValue({ status: "not_connected" });
			await expect(connectDropbox()).rejects.toMatchObject({
				data: { code: "DROPBOX_NOT_CONNECTED" },
			});
			expect(mocks.connectFolders).not.toHaveBeenCalled();
		});
	});

	describe("reconnect", () => {
		beforeEach(() => {
			mocks.folderFindFirst.mockResolvedValue({
				provider: "dropbox",
				driveId: ROOT_NS,
				itemId: "id:plans",
				siteId: null,
				siteName: null,
				drivePath: "/Work/Plans",
				ancestorIds: [],
				webUrl: "https://www.dropbox.com/home/Work/Plans",
			});
			mocks.connectFolders.mockResolvedValue([
				{
					folderId: "f-3",
					driveId: ROOT_NS,
					itemId: "id:plans",
					name: "Plans",
					reconnected: true,
					previousUserId: "user-0",
					readerEpoch: 5,
				},
			]);
		});

		it("makes a second editor in the same team space its reader, keeping its stored ids", async () => {
			mocks.dropboxDetails.mockResolvedValue(
				dropboxItem({
					drivePath: "/Work/Plans renamed",
					name: "Plans renamed",
				}),
			);

			expect(await call(reconnect, { folderId: "f-3" })).toEqual({
				folderId: "f-3",
				importStarted: true,
			});
			expect(mocks.dropboxDetails).toHaveBeenCalledWith(READER, {
				driveId: ROOT_NS,
				itemId: "id:plans",
			});
			const params = mocks.connectFolders.mock.calls[0][0];
			expect(params).toMatchObject({ userId: "user-1" });
			expect(params.folders).toEqual([
				expect.objectContaining({
					provider: "dropbox",
					driveId: ROOT_NS,
					itemId: "id:plans",
					name: "Plans renamed",
					drivePath: "/Work/Plans renamed",
					ancestorIds: [],
				}),
			]);
			expect(params.folders[0]).not.toHaveProperty("description");
			expect(auditRows("project.document_folder.reconnected")).toEqual([
				expect.objectContaining({
					metadata: {
						provider: "dropbox",
						previousReaderId: "user-0",
						readerId: "user-1",
					},
				}),
			]);
			expect(mocks.ownConnection).not.toHaveBeenCalled();
			expect(mocks.executeTool).not.toHaveBeenCalled();
		});

		it("keeps the stored path and web address when Dropbox reports the folder without a path", async () => {
			mocks.dropboxDetails.mockResolvedValue(
				dropboxItem({
					drivePath: null,
					parentPath: null,
					webUrl: null,
				}),
			);

			await call(reconnect, { folderId: "f-3" });

			expect(
				mocks.connectFolders.mock.calls[0][0].folders[0],
			).toMatchObject({
				drivePath: "/Work/Plans",
				webUrl: "https://www.dropbox.com/home/Work/Plans",
			});
		});

		it("refuses an editor whose root namespace differs, before the reader changes", async () => {
			mocks.dropboxRoot.mockResolvedValue({
				driveId: "777",
				name: "Dropbox",
			});

			const refused = call(reconnect, { folderId: "f-3" });

			await expect(refused).rejects.toMatchObject({
				code: "BAD_REQUEST",
				data: { code: "DROPBOX_FOLDER_UNREADABLE" },
			});
			await expect(refused).rejects.toThrow(
				/cannot open this folder in Dropbox/,
			);
			expect(mocks.dropboxDetails).not.toHaveBeenCalled();
			expect(mocks.connectFolders).not.toHaveBeenCalled();
			expect(mocks.finishRead).not.toHaveBeenCalled();
			expect(mocks.audit).not.toHaveBeenCalled();
			expect(mocks.signalWithStart).not.toHaveBeenCalled();
		});

		it("refuses an editor who cannot open the folder, before the reader changes", async () => {
			mocks.dropboxDetails.mockResolvedValue({
				status: "failed",
				httpStatus: 403,
				retryAfterSeconds: null,
			});

			await expect(
				call(reconnect, { folderId: "f-3" }),
			).rejects.toMatchObject({
				code: "BAD_REQUEST",
				data: { code: "DROPBOX_FOLDER_UNREADABLE" },
			});
			expect(mocks.connectFolders).not.toHaveBeenCalled();
		});

		it("answers an editor without a Dropbox connection with its connect prompt", async () => {
			mocks.dropboxResolve.mockResolvedValue({ status: "not_connected" });

			await expect(
				call(reconnect, { folderId: "f-3" }),
			).rejects.toMatchObject({
				code: "PRECONDITION_FAILED",
				data: { code: "DROPBOX_NOT_CONNECTED" },
			});
			expect(mocks.connectFolders).not.toHaveBeenCalled();
		});
	});
});
