/**
 * Reading Dropbox folders for document folders: looking files up by path
 * before a removal, the bounded walk of a folder tree, a folder's details,
 * the picker's reads, and downloading one file. Every test talks to a fake
 * Dropbox that answers by host and endpoint, and checks that the token
 * reaches no host but Dropbox's two API hosts.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DRIVE_TREE_MAX_DEPTH } from "../../microsoft/drive-folder";
import {
	DropboxTokenExpiredError,
	isDropboxNotConnectedError,
} from "../connection-errors";
import {
	type DropboxClient,
	downloadDropboxFile,
	getDropboxAccountRoot,
	getDropboxItemDetails,
	listDropboxFolderChildren,
	listDropboxFolderTree,
	lookupDropboxItemsInFolder,
} from "../drive-folder";
import {
	DROPBOX_DOWNLOAD_TIMEOUT_MS,
	DROPBOX_REQUEST_TIMEOUT_MS,
	DropboxRequestTimeoutError,
} from "../request-timeout";

const API_HOST = "api.dropboxapi.com";
const CONTENT_HOST = "content.dropboxapi.com";
const TOKEN = "token-example";
const NAMESPACE = "1234567890";
const PATH_ROOT = JSON.stringify({ ".tag": "root", root: NAMESPACE });

interface Metadata {
	".tag": "file" | "folder" | "deleted";
	id?: string;
	name: string;
	path_lower?: string;
	path_display?: string;
	size?: number;
	content_hash?: string;
	rev?: string;
	server_modified?: string;
	is_downloadable?: boolean;
}

interface FakeDropbox {
	/** `users/get_current_account`'s answer. */
	account?: unknown;
	/** `files/get_metadata` answers, by id; a Response is answered as it is. */
	metadata?: Record<string, Metadata | Response>;
	/** `list_folder` and `list_folder/continue` pages, by the folder's path or id. */
	pages?: Record<string, Array<Metadata[] | Response>>;
	/** `files/download` answers, by id. */
	content?: Record<string, Response>;
}

interface RecordedRequest {
	url: URL;
	endpoint: string;
	authorization: string | null;
	pathRoot: string | null;
	contentType: string | null;
	arg: string | null;
	body: { path?: string; cursor?: string } | null | undefined;
	redirect: RequestRedirect | undefined;
}

let requests: RecordedRequest[] = [];

afterEach(() => {
	// The token goes to Dropbox's API hosts and nowhere else, and no
	// redirect is followed with it.
	for (const request of requests) {
		if (request.authorization !== null) {
			expect([API_HOST, CONTENT_HOST]).toContain(request.url.hostname);
			expect(request.url.protocol).toBe("https:");
			expect(request.redirect).toBe("manual");
		}
	}
	requests = [];
});

function json(body: unknown, status = 200, headers?: HeadersInit): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json", ...headers },
	});
}

function dropboxError(
	status: number,
	summary: string,
	headers?: HeadersInit,
	error: Record<string, unknown> = {},
): Response {
	return json({ error_summary: summary, error }, status, headers);
}

const notFound = () => dropboxError(409, "path/not_found/..");

function bytes(length: number, status = 200): Response {
	return new Response(new Uint8Array(length).fill(7), { status });
}

/** A body sent in chunks, the way a long download arrives. */
function chunked(chunkSize: number, chunks: number): Response {
	let sent = 0;
	const stream = new ReadableStream<Uint8Array>({
		pull(controller) {
			if (sent === chunks) {
				controller.close();
				return;
			}
			sent++;
			controller.enqueue(new Uint8Array(chunkSize));
		},
	});
	return new Response(stream);
}

function fakeDropbox(dropbox: FakeDropbox): DropboxClient {
	const fetchImpl = async (
		input: string | URL | Request,
		init?: RequestInit,
	): Promise<Response> => {
		const url = new URL(String(input));
		const headers = new Headers(init?.headers);
		const rawBody = typeof init?.body === "string" ? init.body : null;
		const body = rawBody === null ? undefined : JSON.parse(rawBody);
		const endpoint = url.pathname.replace(/^\/2\//, "");
		requests.push({
			url,
			endpoint,
			authorization: headers.get("authorization"),
			pathRoot: headers.get("dropbox-api-path-root"),
			contentType: headers.get("content-type"),
			arg: headers.get("dropbox-api-arg"),
			body,
			redirect: init?.redirect,
		});
		expect(init?.method).toBe("POST");
		expect(headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
		if (url.hostname === CONTENT_HOST && endpoint === "files/download") {
			const { path } = JSON.parse(headers.get("dropbox-api-arg") ?? "{}");
			return dropbox.content?.[path] ?? notFound();
		}
		if (url.hostname !== API_HOST) {
			return new Response(null, { status: 599 });
		}
		if (endpoint === "users/get_current_account") {
			return json(dropbox.account ?? {});
		}
		if (endpoint === "files/get_metadata") {
			const item = dropbox.metadata?.[body.path];
			if (item === undefined) {
				return notFound();
			}
			return item instanceof Response ? item : json(item);
		}
		if (
			endpoint === "files/list_folder" ||
			endpoint === "files/list_folder/continue"
		) {
			const [path, index] =
				endpoint === "files/list_folder"
					? [body.path as string, 0]
					: [
							String(body.cursor).split("#")[0] ?? "",
							Number(String(body.cursor).split("#")[1]),
						];
			const pages = dropbox.pages?.[path];
			if (!pages) {
				return notFound();
			}
			const page = pages[index];
			if (page === undefined) {
				return json({ error_summary: "bad cursor" }, 400);
			}
			if (page instanceof Response) {
				return page;
			}
			const more = index + 1 < pages.length;
			return json({
				entries: page,
				cursor: `${path}#${index + 1}`,
				has_more: more,
			});
		}
		return json({ error_summary: "unknown endpoint" }, 400);
	};
	return { getAccessToken: async () => TOKEN, fetchImpl };
}

function folder(id: string, pathDisplay?: string): Metadata {
	const name = pathDisplay?.split("/").pop() ?? id;
	return {
		".tag": "folder",
		id: `id:${id}`,
		name,
		...(pathDisplay
			? {
					path_display: pathDisplay,
					path_lower: pathDisplay.toLowerCase(),
				}
			: {}),
	};
}

function pdf(id: string, pathDisplay?: string, extra: Partial<Metadata> = {}) {
	const name = pathDisplay?.split("/").pop() ?? `${id}.pdf`;
	return {
		".tag": "file" as const,
		id: `id:${id}`,
		name,
		...(pathDisplay
			? {
					path_display: pathDisplay,
					path_lower: pathDisplay.toLowerCase(),
				}
			: {}),
		size: 10,
		content_hash: `hash-${id}`,
		rev: `rev-${id}`,
		server_modified: "2026-11-01T00:00:00Z",
		is_downloadable: true,
		...extra,
	};
}

function tree(dropbox: FakeDropbox, extra: { maxItems?: number } = {}) {
	return listDropboxFolderTree(fakeDropbox(dropbox), {
		driveId: NAMESPACE,
		itemId: "id:top",
		...extra,
	});
}

function lookup(dropbox: FakeDropbox, itemIds: string[]) {
	return lookupDropboxItemsInFolder(fakeDropbox(dropbox), {
		driveId: NAMESPACE,
		folderItemId: "id:plans",
		itemIds,
	});
}

const PLANS = { "id:plans": folder("plans", "/Plans") };

describe("lookupDropboxItemsInFolder", () => {
	it("returns the same version format as imports on request", async () => {
		const result = await lookupDropboxItemsInFolder(
			fakeDropbox({
				metadata: {
					...PLANS,
					"id:a": {
						...pdf("a", "/Plans/a.pdf"),
						content_hash: "example",
					},
				},
			}),
			{
				driveId: NAMESPACE,
				folderItemId: "id:plans",
				itemIds: ["id:a"],
				includeVersion: true,
			},
		);
		expect(result.items).toEqual([
			{
				itemId: "id:a",
				state: "inside",
				contentVersion: "dropbox:example",
			},
		]);
	});
	it("places a file two levels below the folder inside, and a not-found file gone", async () => {
		const result = await lookup(
			{
				metadata: {
					...PLANS,
					"id:a": pdf("a", "/Plans/Q3/Drafts/a.pdf"),
				},
			},
			["id:a", "id:missing"],
		);
		expect(result.items).toEqual([
			{ itemId: "id:a", state: "inside" },
			{ itemId: "id:missing", state: "gone" },
		]);
	});

	it("compares paths by segment and case-insensitively", async () => {
		const result = await lookup(
			{
				metadata: {
					...PLANS,
					"id:a": pdf("a", "/PLANS/a.pdf"),
					"id:sibling": pdf("sibling", "/Plans 2/b.pdf"),
					"id:prefix": pdf("prefix", "/Plansx/c.pdf"),
				},
			},
			["id:a", "id:sibling", "id:prefix"],
		);
		expect(result.items).toEqual([
			{ itemId: "id:a", state: "inside" },
			{ itemId: "id:sibling", state: "outside" },
			{ itemId: "id:prefix", state: "outside" },
		]);
	});

	it("places a file elsewhere, without a path, or the folder itself outside", async () => {
		const result = await lookup(
			{
				metadata: {
					...PLANS,
					"id:elsewhere": pdf("elsewhere", "/Archive/a.pdf"),
					"id:unmounted": pdf("unmounted"),
					"id:above": pdf("above", "/a.pdf"),
				},
			},
			["id:elsewhere", "id:unmounted", "id:above", "id:plans"],
		);
		expect(result.items.map((item) => item.state)).toEqual([
			"outside",
			"outside",
			"outside",
			"outside",
		]);
	});

	it("places a file at the depth cap inside and one folder deeper outside", async () => {
		const between = (count: number) =>
			Array.from({ length: count }, (_, index) => `L${index + 1}`).join(
				"/",
			);
		const result = await lookup(
			{
				metadata: {
					...PLANS,
					"id:at-cap": pdf(
						"at-cap",
						`/Plans/${between(DRIVE_TREE_MAX_DEPTH)}/a.pdf`,
					),
					"id:too-deep": pdf(
						"too-deep",
						`/Plans/${between(DRIVE_TREE_MAX_DEPTH + 1)}/b.pdf`,
					),
				},
			},
			["id:at-cap", "id:too-deep"],
		);
		expect(result.items).toEqual([
			{ itemId: "id:at-cap", state: "inside" },
			{ itemId: "id:too-deep", state: "outside" },
		]);
	});

	it("answers unknown for a 503, and after a 429 every remaining file is unknown without a read", async () => {
		const result = await lookup(
			{
				metadata: {
					...PLANS,
					"id:busy": dropboxError(503, "", { "Retry-After": "5" }),
					"id:throttled": dropboxError(
						429,
						"too_many_requests/..",
						undefined,
						{ retry_after: 30 },
					),
					"id:later": pdf("later", "/Plans/later.pdf"),
				},
			},
			["id:busy", "id:throttled", "id:later"],
		);
		expect(result.items).toEqual([
			{
				itemId: "id:busy",
				state: "unknown",
				httpStatus: 503,
				retryAfterSeconds: 5,
			},
			{
				itemId: "id:throttled",
				state: "unknown",
				httpStatus: 429,
				retryAfterSeconds: 30,
			},
			{
				itemId: "id:later",
				state: "unknown",
				httpStatus: 429,
				retryAfterSeconds: 30,
			},
		]);
		expect(
			requests.some((request) => request.body?.path === "id:later"),
		).toBe(false);
	});

	it("makes every file unknown when the folder cannot be read", async () => {
		const result = await lookup(
			{
				metadata: {
					"id:plans": dropboxError(500, ""),
					"id:a": pdf("a", "/Plans/a.pdf"),
				},
			},
			["id:a", "id:b"],
		);
		expect(result.items).toEqual([
			{
				itemId: "id:a",
				state: "unknown",
				httpStatus: 500,
				retryAfterSeconds: null,
			},
			{
				itemId: "id:b",
				state: "unknown",
				httpStatus: 500,
				retryAfterSeconds: null,
			},
		]);
	});

	it("makes every file unknown, never outside, when the folder has no path", async () => {
		const result = await lookup(
			{
				metadata: {
					"id:plans": folder("plans"),
					"id:a": pdf("a", "/Elsewhere/a.pdf"),
				},
			},
			["id:a"],
		);
		expect(result.items).toEqual([
			{
				itemId: "id:a",
				state: "unknown",
				httpStatus: 403,
				retryAfterSeconds: null,
			},
		]);
	});
});

describe("listDropboxFolderTree", () => {
	it("lists every file across a folder's pages and its subfolder", async () => {
		const listing = await tree({
			pages: {
				"id:top": [[pdf("a"), folder("sub")], [pdf("b")]],
				"id:sub": [[pdf("c")]],
			},
		});
		expect(listing.status).toBe("complete");
		expect(
			listing.status !== "root_failed" &&
				listing.files.map((file) => file.relativePath),
		).toEqual(["a.pdf", "b.pdf", "sub/c.pdf"]);
		// One non-recursive listing per folder, by id, then a continue.
		const lists = requests.filter((request) =>
			request.endpoint.startsWith("files/list_folder"),
		);
		expect(lists.map((request) => request.endpoint)).toEqual([
			"files/list_folder",
			"files/list_folder/continue",
			"files/list_folder",
		]);
		expect(lists[0]?.body).toEqual({
			path: "id:top",
			recursive: false,
			limit: 2000,
			include_non_downloadable_files: true,
		});
	});

	it("keeps the files read so far when a subfolder's page fails", async () => {
		const listing = await tree({
			pages: {
				"id:top": [[pdf("a"), folder("sub")]],
				"id:sub": [dropboxError(500, "")],
			},
		});
		expect(listing).toMatchObject({
			status: "truncated",
			reason: "page_failed",
			httpStatus: 500,
		});
		expect(
			listing.status === "truncated" &&
				listing.files.map((file) => file.relativePath),
		).toEqual(["a.pdf"]);
	});

	it("reports a failed first page of the folder as root_failed", async () => {
		const listing = await tree({
			pages: { "id:top": [dropboxError(500, "")] },
		});
		expect(listing).toEqual({
			status: "root_failed",
			httpStatus: 500,
			retryAfterSeconds: null,
		});
	});

	it("truncates on a reset cursor", async () => {
		const listing = await tree({
			pages: {
				"id:top": [[pdf("a")], dropboxError(409, "reset/..")],
			},
		});
		expect(listing).toMatchObject({
			status: "truncated",
			reason: "page_failed",
			httpStatus: 409,
		});
	});

	it("stays complete for a tree deeper than the depth cap, without opening the deeper folder", async () => {
		const pages: FakeDropbox["pages"] = {};
		for (let depth = 0; depth <= DRIVE_TREE_MAX_DEPTH + 1; depth++) {
			pages[depth === 0 ? "id:top" : `id:d${depth}`] = [
				[pdf(`f${depth}`), folder(`d${depth + 1}`)],
			];
		}
		const listing = await tree({ pages });
		expect(listing.status).toBe("complete");
		expect(listing.status === "complete" && listing.files).toHaveLength(
			DRIVE_TREE_MAX_DEPTH + 1,
		);
		expect(
			requests.some(
				(request) =>
					request.body?.path === `id:d${DRIVE_TREE_MAX_DEPTH + 1}`,
			),
		).toBe(false);
	});

	it("truncates past the scan cap", async () => {
		const listing = await tree(
			{ pages: { "id:top": [[pdf("a"), pdf("b"), pdf("c")]] } },
			{ maxItems: 2 },
		);
		expect(listing).toMatchObject({
			status: "truncated",
			reason: "scan_limit",
		});
		expect(listing.status === "truncated" && listing.files).toHaveLength(2);
	});

	it("versions a file by its content hash, which a rename keeps", async () => {
		const first = await tree({
			pages: { "id:top": [[pdf("a", undefined, { name: "old.pdf" })]] },
		});
		const renamed = await tree({
			pages: {
				"id:top": [
					[pdf("a", undefined, { name: "new.pdf", rev: "rev-2" })],
				],
			},
		});
		const version = (listing: typeof first) =>
			listing.status === "complete"
				? listing.files[0]?.contentVersion
				: null;
		expect(version(first)).toBe("dropbox:hash-a");
		expect(version(renamed)).toBe("dropbox:hash-a");
	});

	it("falls back to the revision for a file without a content hash", async () => {
		const listing = await tree({
			pages: {
				"id:top": [[pdf("a", undefined, { content_hash: undefined })]],
			},
		});
		expect(listing.status === "complete" && listing.files[0]).toMatchObject(
			{
				contentVersion: "rev:rev-a",
				mimeType: null,
				quickXorHash: null,
				size: 10,
				lastModified: "2026-11-01T00:00:00Z",
			},
		);
	});

	it("lists a file Dropbox will not hand over with the not-downloadable marker", async () => {
		const listing = await tree({
			pages: {
				"id:top": [
					[pdf("a"), pdf("b", undefined, { is_downloadable: false })],
				],
			},
		});
		expect(
			listing.status === "complete" &&
				listing.files.map((file) => file.notDownloadable),
		).toEqual([undefined, true]);
	});

	it("skips deleted entries", async () => {
		const listing = await tree({
			pages: {
				"id:top": [[pdf("a"), { ".tag": "deleted", name: "gone.pdf" }]],
			},
		});
		expect(listing.status === "complete" && listing.files).toHaveLength(1);
	});

	it("sends the stored namespace as the path root on every files request", async () => {
		await tree({
			pages: {
				"id:top": [[pdf("a"), folder("sub")], [pdf("b")]],
				"id:sub": [[pdf("c")]],
			},
		});
		expect(requests.length).toBeGreaterThan(0);
		for (const request of requests) {
			expect(request.pathRoot).toBe(PATH_ROOT);
		}
	});

	it("reads a 422 invalid_root as no access", async () => {
		const listing = await tree({
			pages: { "id:top": [dropboxError(422, "invalid_root/..")] },
		});
		expect(listing).toEqual({
			status: "root_failed",
			httpStatus: 403,
			retryAfterSeconds: null,
		});
	});

	it("refuses the root, which is not a connectable folder, without a request", async () => {
		const listing = await listDropboxFolderTree(fakeDropbox({}), {
			driveId: NAMESPACE,
			itemId: "",
		});
		expect(listing).toEqual({
			status: "root_failed",
			httpStatus: 404,
			retryAfterSeconds: null,
		});
		expect(requests).toEqual([]);
	});

	it("throws the token-expired error on a 401", async () => {
		const error = await tree({
			pages: {
				"id:top": [dropboxError(401, "expired_access_token/..")],
			},
		}).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(DropboxTokenExpiredError);
		expect(isDropboxNotConnectedError((error as Error).message)).toBe(true);
	});
});

describe("getDropboxItemDetails", () => {
	function details(dropbox: FakeDropbox, itemId: string) {
		return getDropboxItemDetails(fakeDropbox(dropbox), {
			driveId: NAMESPACE,
			itemId,
		});
	}

	it("reports a team-space folder with its namespace, display path and folder page, and no ancestors", async () => {
		const result = await details(
			{ metadata: { "id:q3": folder("q3", "/Team Plans/Q3 #1") } },
			"id:q3",
		);
		expect(result).toEqual({
			status: "ok",
			item: {
				id: "id:q3",
				name: "Q3 #1",
				driveId: NAMESPACE,
				driveType: null,
				provider: "dropbox",
				isFolder: true,
				webUrl: "https://www.dropbox.com/home/Team%20Plans/Q3%20%231",
				parentPath: "/Team Plans",
				drivePath: "/Team Plans/Q3 #1",
			},
		});
		expect(result.status === "ok" && "ancestorIds" in result.item).toBe(
			false,
		);
		expect(requests[0]?.pathRoot).toBe(PATH_ROOT);
	});

	it("reports a folder at the top with the root as its parent", async () => {
		const result = await details(
			{ metadata: { "id:plans": folder("plans", "/Plans") } },
			"id:plans",
		);
		expect(result.status === "ok" && result.item.parentPath).toBe("/");
	});

	it("reports a folder without a path with a null drive path", async () => {
		const result = await details(
			{ metadata: { "id:x": folder("x") } },
			"id:x",
		);
		expect(result).toMatchObject({
			status: "ok",
			item: { drivePath: null, parentPath: null, webUrl: null },
		});
	});

	it("reports a file as not a folder", async () => {
		const result = await details(
			{ metadata: { "id:a": pdf("a", "/Plans/a.pdf") } },
			"id:a",
		);
		expect(result).toMatchObject({
			status: "ok",
			item: { isFolder: false, webUrl: null, drivePath: "/Plans/a.pdf" },
		});
	});

	it("refuses the root without a request", async () => {
		await expect(details({}, "")).resolves.toEqual({
			status: "failed",
			httpStatus: 404,
			retryAfterSeconds: null,
		});
		expect(requests).toEqual([]);
	});

	it.each([
		["path/not_found/..", 409, 404],
		["path/restricted_content/..", 409, 403],
		["path/malformed_path/..", 409, 409],
		["no_permission/..", 422, 403],
		["", 503, 503],
	])("classifies %s (%i) as %i", async (summary, status, expected) => {
		await expect(
			details(
				{ metadata: { "id:x": dropboxError(status, summary) } },
				"id:x",
			),
		).resolves.toEqual({
			status: "failed",
			httpStatus: expected,
			retryAfterSeconds: null,
		});
	});

	it("takes a 429's wait from the Retry-After header, else from the body", async () => {
		await expect(
			details(
				{
					metadata: {
						"id:x": dropboxError(429, "too_many_requests/..", {
							"Retry-After": "7",
						}),
					},
				},
				"id:x",
			),
		).resolves.toMatchObject({ httpStatus: 429, retryAfterSeconds: 7 });
		await expect(
			details(
				{
					metadata: {
						"id:x": dropboxError(
							429,
							"too_many_requests/..",
							undefined,
							{
								retry_after: 12,
							},
						),
					},
				},
				"id:x",
			),
		).resolves.toMatchObject({ httpStatus: 429, retryAfterSeconds: 12 });
	});

	it("reads a plain-text 400 by its status", async () => {
		await expect(
			details(
				{
					metadata: {
						"id:x": new Response("Error in call", { status: 400 }),
					},
				},
				"id:x",
			),
		).resolves.toEqual({
			status: "failed",
			httpStatus: 400,
			retryAfterSeconds: null,
		});
	});
});

describe("picker reads", () => {
	it("names a team space after the team, and reads the account without a path root", async () => {
		const root = await getDropboxAccountRoot(
			fakeDropbox({
				account: {
					root_info: { ".tag": "team", root_namespace_id: NAMESPACE },
					team: { name: "Example Team" },
				},
			}),
		);
		expect(root).toEqual({ driveId: NAMESPACE, name: "Example Team" });
		expect(requests[0]?.url.hostname).toBe(API_HOST);
		expect(requests[0]?.pathRoot).toBeNull();
		expect(requests[0]?.body).toBeNull();
	});

	it("names a personal account Dropbox", async () => {
		const root = await getDropboxAccountRoot(
			fakeDropbox({
				account: {
					root_info: { ".tag": "user", root_namespace_id: "42" },
				},
			}),
		);
		expect(root).toEqual({ driveId: "42", name: "Dropbox" });
	});

	it("lists the root's folders and files, skipping deleted entries", async () => {
		const result = await listDropboxFolderChildren(
			fakeDropbox({
				pages: {
					"": [
						[
							folder("plans", "/Plans"),
							pdf("a", "/a.pdf"),
							{ ".tag": "deleted", name: "old" },
						],
					],
				},
			}),
			{ driveId: NAMESPACE, folderId: "" },
		);
		expect(result).toEqual({
			truncated: false,
			items: [
				{
					id: "id:plans",
					name: "Plans",
					isFolder: true,
					size: null,
					mimeType: null,
					webUrl: "https://www.dropbox.com/home/Plans",
					path: "/Plans",
				},
				{
					id: "id:a",
					name: "a.pdf",
					isFolder: false,
					size: 10,
					mimeType: null,
					webUrl: null,
					path: "/a.pdf",
				},
			],
		});
		expect(requests[0]?.pathRoot).toBe(PATH_ROOT);
	});

	it("cuts a folder's children short at maxItems, across pages", async () => {
		const result = await listDropboxFolderChildren(
			fakeDropbox({
				pages: { "id:plans": [[pdf("a")], [pdf("b"), pdf("c")]] },
			}),
			{ driveId: NAMESPACE, folderId: "id:plans", maxItems: 2 },
		);
		expect(result.truncated).toBe(true);
		expect(result.items.map((item) => item.id)).toEqual(["id:a", "id:b"]);
	});

	it("says a folder is gone when Dropbox does not find it", async () => {
		await expect(
			listDropboxFolderChildren(fakeDropbox({}), {
				driveId: NAMESPACE,
				folderId: "id:missing",
			}),
		).rejects.toThrow(/no longer exists in Dropbox/);
	});
});

describe("downloadDropboxFile", () => {
	function download(dropbox: FakeDropbox, maxBytes = 1_000) {
		return downloadDropboxFile(fakeDropbox(dropbox), {
			driveId: NAMESPACE,
			itemId: "id:a",
			maxBytes,
		});
	}

	it("streams the bytes from the content host, by id and with the path root", async () => {
		const result = await download({
			metadata: { "id:a": pdf("a", "/Plans/a.pdf") },
			content: { "id:a": bytes(10) },
		});
		expect(result).toMatchObject({
			status: "ok",
			name: "a.pdf",
			size: 10,
			mimeType: null,
		});
		const call = requests.find(
			(request) => request.endpoint === "files/download",
		);
		expect(call?.url.hostname).toBe(CONTENT_HOST);
		expect(call?.arg).toBe(JSON.stringify({ path: "id:a" }));
		expect(call?.pathRoot).toBe(PATH_ROOT);
		expect(call?.body).toBeUndefined();
		expect(call?.contentType).toBeNull();
	});

	it("stops with too_large once the body passes the cap", async () => {
		const result = await download(
			{
				metadata: { "id:a": pdf("a", undefined, { size: 10 }) },
				content: { "id:a": chunked(400, 5) },
			},
			1_000,
		);
		expect(result).toEqual({
			status: "too_large",
			name: "a.pdf",
			size: 1_200,
		});
	});

	it("refuses an oversize file before the download request", async () => {
		const result = await download(
			{ metadata: { "id:a": pdf("a", undefined, { size: 5_000 }) } },
			1_000,
		);
		expect(result).toEqual({
			status: "too_large",
			name: "a.pdf",
			size: 5_000,
		});
		expect(requests.map((request) => request.endpoint)).toEqual([
			"files/get_metadata",
		]);
	});

	it("refuses a file Dropbox will not hand over before the download request", async () => {
		const result = await download({
			metadata: {
				"id:a": pdf("a", undefined, { is_downloadable: false }),
			},
		});
		expect(result).toEqual({ status: "not_downloadable", name: "a.pdf" });
		expect(requests).toHaveLength(1);
	});

	it("answers gone for a file Dropbox does not find, before or during the download", async () => {
		await expect(download({})).resolves.toEqual({ status: "gone" });
		await expect(
			download({
				metadata: { "id:a": pdf("a") },
				content: { "id:a": notFound() },
			}),
		).resolves.toEqual({ status: "gone" });
	});

	it.each(["unsupported_file/..", "path/restricted_content/.."])(
		"answers not_downloadable for %s",
		async (summary) => {
			await expect(
				download({
					metadata: { "id:a": pdf("a") },
					content: { "id:a": dropboxError(409, summary) },
				}),
			).resolves.toEqual({ status: "not_downloadable", name: "a.pdf" });
		},
	);

	it("refuses a redirect from the download endpoint and does not follow it", async () => {
		await expect(
			download({
				metadata: { "id:a": pdf("a") },
				content: {
					"id:a": new Response(null, {
						status: 302,
						headers: { location: "https://dl.example.com/file" },
					}),
				},
			}),
		).rejects.toThrow(/redirect/);
		expect(
			requests.every(
				(request) => request.url.hostname !== "dl.example.com",
			),
		).toBe(true);
	});

	it("throws on a download failure it cannot classify", async () => {
		await expect(
			download({
				metadata: { "id:a": pdf("a") },
				content: { "id:a": dropboxError(500, "") },
			}),
		).rejects.toThrow(/Dropbox download failed: 500/);
	});

	it("throws the token-expired error for a 401 expired_access_token", async () => {
		await expect(
			download({
				metadata: {
					"id:a": dropboxError(401, "expired_access_token/.."),
				},
			}),
		).rejects.toBeInstanceOf(DropboxTokenExpiredError);
	});
});

describe("request deadlines", () => {
	/** A Dropbox that never answers until the request is aborted. */
	const hung = ((_input: string | URL | Request, init?: RequestInit) =>
		new Promise<Response>((_resolve, reject) => {
			init?.signal?.addEventListener("abort", () =>
				reject(init.signal?.reason),
			);
		})) as typeof fetch;

	beforeEach(() => {
		vi.useFakeTimers();
		// Node runs AbortSignal.timeout on native timers; bridge it to the fake ones.
		vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
			const controller = new AbortController();
			setTimeout(
				() =>
					controller.abort(
						new DOMException("Deadline", "TimeoutError"),
					),
				ms,
			);
			return controller.signal;
		});
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it("aborts a hung read at its deadline as a transient failure, not a lost connection", async () => {
		const result = getDropboxAccountRoot({
			getAccessToken: async () => TOKEN,
			fetchImpl: hung,
		}).catch((error: unknown) => error);
		await vi.advanceTimersByTimeAsync(DROPBOX_REQUEST_TIMEOUT_MS);
		const error = (await result) as Error;
		expect(error).toBeInstanceOf(DropboxRequestTimeoutError);
		expect(error).not.toBeInstanceOf(DropboxTokenExpiredError);
		expect(isDropboxNotConnectedError(error.message)).toBe(false);
	});

	it("gives a hung download the download deadline and throws rather than answering gone", async () => {
		const answering = fakeDropbox({
			metadata: { "id:a": pdf("a", "/Plans/a.pdf") },
		});
		let settled = false;
		const result = downloadDropboxFile(
			{
				getAccessToken: answering.getAccessToken,
				fetchImpl: ((
					input: string | URL | Request,
					init?: RequestInit,
				) =>
					String(input).includes("files/download")
						? hung(input, init)
						: (answering.fetchImpl as typeof fetch)(
								input,
								init,
							)) as typeof fetch,
			},
			{ driveId: NAMESPACE, itemId: "id:a", maxBytes: 1_000 },
		)
			.catch((error: unknown) => error)
			.finally(() => {
				settled = true;
			});

		await vi.advanceTimersByTimeAsync(DROPBOX_REQUEST_TIMEOUT_MS);
		expect(settled).toBe(false);
		await vi.advanceTimersByTimeAsync(
			DROPBOX_DOWNLOAD_TIMEOUT_MS - DROPBOX_REQUEST_TIMEOUT_MS,
		);
		const error = (await result) as Error;
		expect(error).toBeInstanceOf(DropboxRequestTimeoutError);
		expect(isDropboxNotConnectedError(error.message)).toBe(false);
	});
});
