import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	resolveOwn: vi.fn(),
	getToken: vi.fn(),
}));

// The adapter lookup loads the Microsoft adapter too; Graph is not used here.
vi.mock("../../microsoft/index", () => ({
	executeMicrosoftTeamsTool: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	resolveOwnWorkflowIntegrationForProvider: mocks.resolveOwn,
}));

// The token helper is the adapter's boundary with the stored connection.
vi.mock("../../dropbox/token", async () => ({
	getDropboxAccessToken: mocks.getToken,
	isDropboxNotConnectedError: (
		await import("../../dropbox/connection-errors")
	).isDropboxNotConnectedError,
}));

import {
	DropboxNotConnectedError,
	DropboxTokenExpiredError,
} from "../../dropbox/connection-errors";
import {
	browseDropboxFolder,
	browseDropboxRoot,
	documentFolderDriveAdapter,
} from "../adapter";

const connection = {
	userId: "user-1",
	organizationId: "org-1",
	connectionId: "conn-1",
};
const NAMESPACE = "1234567890";

function json(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

beforeEach(() => {
	mocks.resolveOwn.mockReset();
	mocks.getToken.mockReset();
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("Dropbox document-folder adapter", () => {
	const adapter = documentFolderDriveAdapter("dropbox");

	it("resolves the person's own Dropbox connection", async () => {
		mocks.resolveOwn.mockResolvedValue({ id: "conn-1" });
		await expect(
			adapter.resolveOwnConnection({
				userId: "user-1",
				organizationId: "org-1",
			}),
		).resolves.toEqual({ status: "connected", connection });
		expect(mocks.resolveOwn).toHaveBeenCalledWith(
			"DROPBOX",
			"user-1",
			"org-1",
		);
	});

	it("reports no connection when the person has none of their own", async () => {
		mocks.resolveOwn.mockResolvedValue(null);
		await expect(
			adapter.resolveOwnConnection({
				userId: "user-1",
				organizationId: "org-1",
			}),
		).resolves.toEqual({ status: "not_connected" });
	});

	it("reads Dropbox with the connection's own token and the stored namespace", async () => {
		mocks.getToken.mockResolvedValue("token-example");
		const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
			json({ error_summary: "path/not_found/.." }, 409),
		);
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			adapter.downloadFile(connection, {
				driveId: NAMESPACE,
				itemId: "id:a4ayc_80_OEAAAAAAAAAXw",
				maxBytes: 1_000,
			}),
		).resolves.toEqual({ status: "gone" });
		expect(mocks.getToken).toHaveBeenCalledWith(connection);
		const [url, init] = fetchMock.mock.calls[0] ?? [];
		expect(new URL(String(url)).hostname).toBe("api.dropboxapi.com");
		const headers = new Headers(init?.headers);
		expect(headers.get("authorization")).toBe("Bearer token-example");
		expect(headers.get("dropbox-api-path-root")).toBe(
			JSON.stringify({ ".tag": "root", root: NAMESPACE }),
		);
		expect(init?.redirect).toBe("manual");
	});

	it("reuses a token for 50 seconds within one read, then asks for it again", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
		mocks.getToken
			.mockResolvedValueOnce("token-first")
			.mockResolvedValueOnce("token-second");
		const responses = [
			json({ entries: [], cursor: "c1", has_more: true }),
			json({ entries: [], cursor: "c2", has_more: true }),
			json({ entries: [], cursor: "c3", has_more: false }),
		];
		const tokens: Array<string | null> = [];
		const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
			tokens.push(new Headers(init?.headers).get("authorization"));
			// The second page is read 49 s after the token was fetched, the
			// third 50 s after.
			vi.setSystemTime(
				new Date(
					tokens.length === 1
						? "2026-01-01T00:00:49Z"
						: "2026-01-01T00:00:50Z",
				),
			);
			return responses.shift() ?? json({});
		});
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			adapter.listFolderTree(connection, {
				driveId: NAMESPACE,
				itemId: "id:folder-1",
			}),
		).resolves.toEqual({ status: "complete", files: [] });
		expect(tokens).toEqual([
			"Bearer token-first",
			"Bearer token-first",
			"Bearer token-second",
		]);
		expect(mocks.getToken).toHaveBeenCalledTimes(2);
	});

	it("recognises the Dropbox connection errors as not connected", () => {
		expect(
			adapter.isNotConnectedError(new DropboxTokenExpiredError().message),
		).toBe(true);
		expect(
			adapter.isNotConnectedError(new DropboxNotConnectedError().message),
		).toBe(true);
		expect(adapter.isNotConnectedError("Some other failure")).toBe(false);
	});

	it("turns a 401 into an error its classifier recognises", async () => {
		mocks.getToken.mockResolvedValue("token-example");
		vi.stubGlobal(
			"fetch",
			vi.fn(async () =>
				json({ error_summary: "expired_access_token/.." }, 401),
			),
		);
		const error = await adapter
			.getItemDetails(connection, {
				driveId: NAMESPACE,
				itemId: "id:folder-1",
			})
			.catch((e: unknown) => e);
		expect(adapter.isNotConnectedError((error as Error).message)).toBe(
			true,
		);
	});
});

describe("Dropbox picker reads", () => {
	it("browses the root and a folder through the connection's token", async () => {
		mocks.getToken.mockResolvedValue("token-example");
		const fetchMock = vi.fn(async (url: string, _init?: RequestInit) =>
			url.endsWith("users/get_current_account")
				? json({
						root_info: {
							".tag": "user",
							root_namespace_id: NAMESPACE,
						},
					})
				: json({
						entries: [
							{
								".tag": "folder",
								id: "id:plans",
								name: "Plans",
								path_display: "/Plans",
								path_lower: "/plans",
							},
						],
						cursor: "c",
						has_more: false,
					}),
		);
		vi.stubGlobal("fetch", fetchMock);

		const root = await browseDropboxRoot(connection);
		expect(root).toEqual({ driveId: NAMESPACE, name: "Dropbox" });
		const children = await browseDropboxFolder(connection, {
			driveId: root.driveId,
			folderId: "",
		});
		expect(children.items.map((item) => item.path)).toEqual(["/Plans"]);
		expect(mocks.getToken).toHaveBeenCalledWith(connection);
	});
});
