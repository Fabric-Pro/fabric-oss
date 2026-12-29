/**
 * Reading Dropbox folders for document folders (Fizzy #2808): the picker's
 * account root and folder children, a bounded walk of a folder tree, a
 * folder's details with its path, looking files up by id before a removal,
 * and downloading one file.
 *
 * Every call is a Dropbox v2 read (`users/get_current_account`,
 * `files/list_folder`, `files/list_folder/continue`, `files/get_metadata`,
 * `files/download`), sent as a POST, which is how Dropbox takes reads. The
 * token goes to `api.dropboxapi.com` and `content.dropboxapi.com` only, and
 * no redirect is followed with it.
 *
 * A folder's `driveId` is the reader's root namespace id. Every files request
 * sends it as `Dropbox-API-Path-Root`, so paths are relative to that root for
 * a personal and a team-space account alike. Dropbox answers 422 when the
 * reader's root is no longer that namespace (they joined or left a team),
 * which reads as no access.
 *
 * The results are the provider-neutral shapes the Microsoft reads return
 * (`../microsoft/drive-folder.ts`): a refused read comes back as an HTTP
 * status and a retry hint, classified by Dropbox's `error_summary` as well as
 * its status. A 401 throws the token-expired error, which means the person
 * has to reconnect.
 */

import type {
	DocumentFolderDownload,
	DocumentFolderItemDetailsResult,
	DocumentFolderTreeFile,
	DocumentFolderTreeListing,
	DriveItemPlacement,
	DriveReadProgress,
} from "../document-folders/adapter";
import {
	DOCUMENT_FOLDER_BROWSE_MAX_ITEMS,
	readCapped,
	retryAfterSeconds,
} from "../drive-shared";
import {
	DRIVE_TREE_MAX_DEPTH,
	DRIVE_TREE_MAX_ITEMS,
} from "../microsoft/drive-folder";
import { DropboxTokenExpiredError } from "./connection-errors";
import {
	DROPBOX_DOWNLOAD_TIMEOUT_MS,
	DROPBOX_REQUEST_TIMEOUT_MS,
	fetchWithDeadline,
} from "./request-timeout";

const API_HOST = "api.dropboxapi.com";
const CONTENT_HOST = "content.dropboxapi.com";
const TOKEN_HOSTS = new Set([API_HOST, CONTENT_HOST]);

/** `files/list_folder` returns at most this many entries a page. */
const LIST_PAGE_LIMIT = 2000;

/** Where a folder opens in Dropbox's web app, followed by its display path. */
const WEB_HOME = "https://www.dropbox.com/home";

/** A Dropbox file or folder id; ASCII, so it is safe in a request header. */
export const DROPBOX_ITEM_ID = /^id:[A-Za-z0-9_-]+$/;
/** A namespace id, which Dropbox sends as a string of digits. */
export const DROPBOX_NAMESPACE_ID = /^\d+$/;

/** How the reads reach Dropbox: the person's token, asked for per request. */
export interface DropboxClient {
	getAccessToken: () => Promise<string>;
	fetchImpl?: typeof fetch;
}

interface DropboxMetadata {
	".tag": "file" | "folder" | "deleted";
	id?: string;
	name: string;
	/** Absent when the item is not mounted for the reader. */
	path_lower?: string;
	path_display?: string;
	size?: number;
	content_hash?: string;
	rev?: string;
	server_modified?: string;
	is_downloadable?: boolean;
}

interface ListFolderPage {
	entries?: DropboxMetadata[];
	cursor?: string;
	has_more?: boolean;
}

interface DropboxFailure {
	httpStatus: number;
	retryAfterSeconds: number | null;
}

/** A refused read, with Dropbox's own summary of why. */
interface ReadFailure extends DropboxFailure {
	summary: string;
}

type DropboxRequest = {
	host: typeof API_HOST | typeof CONTENT_HOST;
	endpoint: string;
	/** The root namespace the request's paths are relative to. */
	driveId?: string;
	/** The request's deadline, body included; an API read's by default. */
	timeoutMs?: number;
} & (
	| { body?: unknown; arg?: undefined }
	| { arg: Record<string, string>; body?: undefined }
);

function isItemId(value: string): boolean {
	return DROPBOX_ITEM_ID.test(value);
}

/**
 * One request to Dropbox with the person's token: an RPC read with a JSON
 * body, or a content read with its argument in `Dropbox-API-Arg` and no body.
 * The host is checked before the token is attached, and any redirect is
 * refused, since Dropbox documents none for these endpoints. A request past
 * its deadline throws `DropboxRequestTimeoutError`, a transient failure.
 */
async function dropboxFetch(
	client: DropboxClient,
	request: DropboxRequest,
): Promise<Response> {
	const url = new URL(`https://${request.host}/2/${request.endpoint}`);
	if (url.protocol !== "https:" || !TOKEN_HOSTS.has(url.hostname)) {
		throw new Error(`Refusing to send a Dropbox token to ${url.hostname}.`);
	}
	const headers: Record<string, string> = {};
	if (request.driveId !== undefined) {
		if (!DROPBOX_NAMESPACE_ID.test(request.driveId)) {
			throw new Error("Not a Dropbox namespace id.");
		}
		headers["Dropbox-API-Path-Root"] = JSON.stringify({
			".tag": "root",
			root: request.driveId,
		});
	}
	let body: string | undefined;
	if (request.arg) {
		headers["Dropbox-API-Arg"] = JSON.stringify(request.arg);
	} else {
		headers["Content-Type"] = "application/json";
		body = JSON.stringify(request.body ?? null);
	}
	headers.Authorization = `Bearer ${await client.getAccessToken()}`;
	const response = await fetchWithDeadline(
		client.fetchImpl ?? fetch,
		url.toString(),
		{ method: "POST", headers, body, redirect: "manual" },
		request.timeoutMs ?? DROPBOX_REQUEST_TIMEOUT_MS,
		request.endpoint,
	);
	if (response.status >= 300 && response.status < 400) {
		await response.body?.cancel();
		throw new Error(
			`Dropbox answered ${request.endpoint} with a redirect, which is not followed.`,
		);
	}
	if (response.status === 401) {
		await response.body?.cancel();
		throw new DropboxTokenExpiredError();
	}
	return response;
}

/**
 * A refused read as an HTTP status the sync already understands:
 * - 429 is throttled, waiting as long as Dropbox asks;
 * - a 409 for a missing item, or one of the wrong kind, reads as 404, and
 *   restricted content as 403; any other 409 keeps its status, so the
 *   drive's own trouble is retried;
 * - 422 means the reader's root changed, which reads as no access (403).
 */
async function readFailure(response: Response): Promise<ReadFailure> {
	// Dropbox answers most errors as JSON, but a 400 as plain text.
	const text = await response.text().catch(() => "");
	let summary = "";
	let bodyRetry: number | null = null;
	try {
		const parsed = JSON.parse(text) as {
			error_summary?: unknown;
			error?: { retry_after?: unknown };
		};
		if (typeof parsed.error_summary === "string") {
			summary = parsed.error_summary;
		}
		const wait = parsed.error?.retry_after;
		if (typeof wait === "number" && Number.isFinite(wait) && wait >= 0) {
			bodyRetry = Math.ceil(wait);
		}
	} catch {
		// Not JSON: the status alone decides.
	}
	const retry = retryAfterSeconds(response) ?? bodyRetry;
	let httpStatus = response.status;
	if (response.status === 409) {
		if (
			summary.startsWith("path/not_found") ||
			summary.startsWith("path/not_folder") ||
			summary.startsWith("path/not_file")
		) {
			httpStatus = 404;
		} else if (summary.startsWith("path/restricted_content")) {
			httpStatus = 403;
		}
	} else if (response.status === 422) {
		httpStatus = 403;
	}
	return { httpStatus, retryAfterSeconds: retry, summary };
}

function toFailure({ httpStatus, retryAfterSeconds }: DropboxFailure) {
	return { httpStatus, retryAfterSeconds };
}

async function dropboxError(
	response: Response,
	action: string,
): Promise<Error> {
	const failure = await readFailure(response);
	return new Error(
		`Dropbox API error while ${action}: ${failure.httpStatus} ${failure.summary || response.statusText}`,
	);
}

type MetadataRead =
	| { ok: true; entry: DropboxMetadata }
	| ({ ok: false } & ReadFailure);

async function getMetadata(
	client: DropboxClient,
	driveId: string,
	itemId: string,
): Promise<MetadataRead> {
	const response = await dropboxFetch(client, {
		host: API_HOST,
		endpoint: "files/get_metadata",
		driveId,
		body: { path: itemId },
	});
	if (!response.ok) {
		return { ok: false, ...(await readFailure(response)) };
	}
	return { ok: true, entry: (await response.json()) as DropboxMetadata };
}

/** The first page of a folder by id (or `""`, the root), or the next page. */
function listPage(
	client: DropboxClient,
	driveId: string,
	page: { path: string } | { cursor: string },
): Promise<Response> {
	return "cursor" in page
		? dropboxFetch(client, {
				host: API_HOST,
				endpoint: "files/list_folder/continue",
				driveId,
				body: { cursor: page.cursor },
			})
		: dropboxFetch(client, {
				host: API_HOST,
				endpoint: "files/list_folder",
				driveId,
				body: {
					path: page.path,
					recursive: false,
					limit: LIST_PAGE_LIMIT,
					include_non_downloadable_files: true,
				},
			});
}

/**
 * The folder's page in Dropbox's web app. Each segment is encoded on its own,
 * so a `#` or `?` in a folder name stays part of the path.
 */
function folderWebUrl(pathDisplay: string): string {
	const segments = pathDisplay
		.split("/")
		.filter(Boolean)
		.map((segment) => encodeURIComponent(segment));
	return `${WEB_HOME}/${segments.join("/")}`;
}

/** A path's lower-cased segments; Dropbox paths are unique regardless of case. */
function pathSegments(pathLower: string): string[] {
	return pathLower.split("/").filter(Boolean);
}

/** The parent's display path: `/` for an item at the root. */
function parentDisplayPath(pathDisplay: string): string {
	const cut = pathDisplay.lastIndexOf("/");
	return cut <= 0 ? "/" : pathDisplay.slice(0, cut);
}

/**
 * A file's content version, which tells a changed file from an unchanged
 * one. Dropbox's `content_hash` changes with the content only, so a rename
 * or a move keeps it; a file without one falls back to its revision.
 */
function contentVersion(entry: DropboxMetadata): string {
	return entry.content_hash
		? `dropbox:${entry.content_hash}`
		: `rev:${entry.rev ?? ""}`;
}

/** A folder or file the picker shows. */
export interface DropboxFolderEntry {
	id: string;
	name: string;
	isFolder: boolean;
	size: number | null;
	/** Dropbox sends no file type; files are typed by name. */
	mimeType: null;
	/** A folder's page in Dropbox; null for a file. */
	webUrl: string | null;
	/** The display path, such as `/Plans/Q3`; null when not mounted for the reader. */
	path: string | null;
}

type ListedEntry =
	| { kind: "folder"; entry: DropboxFolderEntry }
	| {
			kind: "file";
			entry: DropboxFolderEntry;
			file: Omit<DocumentFolderTreeFile, "relativePath">;
	  };

/** A listed entry as a folder or a file, or null for a deleted entry. */
function toListedEntry(item: DropboxMetadata): ListedEntry | null {
	if (!item.id || (item[".tag"] !== "file" && item[".tag"] !== "folder")) {
		return null;
	}
	const path = item.path_display ?? null;
	if (item[".tag"] === "folder") {
		return {
			kind: "folder",
			entry: {
				id: item.id,
				name: item.name,
				isFolder: true,
				size: null,
				mimeType: null,
				webUrl: path ? folderWebUrl(path) : null,
				path,
			},
		};
	}
	const size =
		typeof item.size === "number" && Number.isFinite(item.size)
			? item.size
			: null;
	return {
		kind: "file",
		entry: {
			id: item.id,
			name: item.name,
			isFolder: false,
			size,
			mimeType: null,
			webUrl: null,
			path,
		},
		file: {
			id: item.id,
			name: item.name,
			size,
			mimeType: null,
			quickXorHash: null,
			lastModified: item.server_modified ?? null,
			contentVersion: contentVersion(item),
			...(item.is_downloadable === false
				? { notDownloadable: true as const }
				: {}),
		},
	};
}

/** The reader's Dropbox, which the picker shows as its one place. */
export interface DropboxRoot {
	/** The root namespace id, stored as a connected folder's `driveId`. */
	driveId: string;
	/** The team's name for a team space, otherwise "Dropbox". */
	name: string;
}

/** The picker's top level: the reader's root namespace. */
export async function getDropboxAccountRoot(
	client: DropboxClient,
): Promise<DropboxRoot> {
	const response = await dropboxFetch(client, {
		host: API_HOST,
		endpoint: "users/get_current_account",
	});
	if (!response.ok) {
		throw await dropboxError(response, "reading the account");
	}
	const account = (await response.json()) as {
		root_info?: { ".tag"?: string; root_namespace_id?: string };
		team?: { name?: string } | null;
	};
	const driveId = account.root_info?.root_namespace_id;
	if (!driveId || !DROPBOX_NAMESPACE_ID.test(driveId)) {
		throw new Error("Dropbox did not report the account's root namespace.");
	}
	const teamName =
		account.root_info?.[".tag"] === "team" ? account.team?.name : undefined;
	return { driveId, name: teamName || "Dropbox" };
}

/**
 * The folders and files directly inside a folder, for the picker. An empty
 * `folderId` opens the root. Cut short at `maxItems`.
 */
export async function listDropboxFolderChildren(
	client: DropboxClient,
	params: { driveId: string; folderId: string; maxItems?: number },
): Promise<{ items: DropboxFolderEntry[]; truncated: boolean }> {
	const maxItems = params.maxItems ?? DOCUMENT_FOLDER_BROWSE_MAX_ITEMS;
	const gone =
		"This folder no longer exists in Dropbox, or it has been moved.";
	if (params.folderId !== "" && !isItemId(params.folderId)) {
		throw new Error(gone);
	}
	const items: DropboxFolderEntry[] = [];
	let page: { path: string } | { cursor: string } = {
		path: params.folderId,
	};
	for (;;) {
		const response = await listPage(client, params.driveId, page);
		if (!response.ok) {
			const failure = await readFailure(response);
			throw new Error(
				failure.httpStatus === 404
					? gone
					: `Dropbox API error while listing the folder: ${failure.httpStatus} ${failure.summary}`,
			);
		}
		const body = (await response.json()) as ListFolderPage;
		for (const item of body.entries ?? []) {
			const listed = toListedEntry(item);
			if (!listed) {
				continue;
			}
			if (items.length >= maxItems) {
				return { items, truncated: true };
			}
			items.push(listed.entry);
		}
		if (!body.has_more || !body.cursor) {
			return { items, truncated: false };
		}
		page = { cursor: body.cursor };
	}
}

/**
 * Every file in a folder and its subfolders down to `maxDepth` levels, read
 * breadth-first with one non-recursive `list_folder` per folder, as
 * `listDriveFolderTree` reads OneDrive and SharePoint. A recursive listing
 * would scan below the depth cap and count those items against the scan
 * cap, truncating deep trees.
 *
 * The connected folder is level 0, so a file inside a level-`maxDepth`
 * folder is listed and a folder below that is not opened. That is the
 * folder's scope, so the listing still counts as complete. Reading stops at
 * the first page Dropbox refuses, including a `reset` cursor
 * (`page_failed`, or `root_failed` for the folder's own first page), and
 * when `maxItems` items have been looked at and one more is left
 * (`scan_limit`).
 */
export async function listDropboxFolderTree(
	client: DropboxClient,
	params: {
		driveId: string;
		itemId: string;
		maxDepth?: number;
		maxItems?: number;
		onProgress?: (progress: DriveReadProgress) => void;
	},
): Promise<DocumentFolderTreeListing> {
	const { driveId, onProgress } = params;
	const maxDepth = params.maxDepth ?? DRIVE_TREE_MAX_DEPTH;
	const maxItems = params.maxItems ?? DRIVE_TREE_MAX_ITEMS;
	// The root is not a connectable folder, and anything else is not an id.
	if (!isItemId(params.itemId)) {
		return {
			status: "root_failed",
			httpStatus: 404,
			retryAfterSeconds: null,
		};
	}

	const files: DocumentFolderTreeFile[] = [];
	const folders = [{ id: params.itemId, path: "", depth: 0 }];
	let requests = 0;
	let scanned = 0;
	for (const folder of folders) {
		let page: { path: string } | { cursor: string } = { path: folder.id };
		let firstPage = true;
		for (;;) {
			const response = await listPage(client, driveId, page);
			requests++;
			if (!response.ok) {
				const failure = toFailure(await readFailure(response));
				return folder.depth === 0 && firstPage
					? { status: "root_failed", ...failure }
					: {
							status: "truncated",
							reason: "page_failed",
							...failure,
							files,
						};
			}
			firstPage = false;
			const body = (await response.json()) as ListFolderPage;
			for (const item of body.entries ?? []) {
				if (scanned >= maxItems) {
					return { status: "truncated", reason: "scan_limit", files };
				}
				scanned++;
				const listed = toListedEntry(item);
				if (!listed) {
					continue;
				}
				const relativePath = folder.path
					? `${folder.path}/${listed.entry.name}`
					: listed.entry.name;
				if (listed.kind === "folder") {
					if (folder.depth < maxDepth) {
						folders.push({
							id: listed.entry.id,
							path: relativePath,
							depth: folder.depth + 1,
						});
					}
				} else {
					files.push({ ...listed.file, relativePath });
				}
			}
			onProgress?.({ requests, items: scanned });
			if (!body.has_more || !body.cursor) {
				break;
			}
			page = { cursor: body.cursor };
		}
	}
	return { status: "complete", files };
}

/**
 * Where each file is now relative to a connected folder, by comparing its
 * current path with the folder's, segment by segment (so `/plans 2` is not
 * inside `/plans`):
 * - `gone` when Dropbox answers `path/not_found` for the file;
 * - `inside` when its path lies under the folder's within `maxDepth`
 *   folders;
 * - `outside` when it lies elsewhere, deeper than that, or has no path;
 * - `unknown` when the file could not be read.
 *
 * The folder's own path is read first; if that fails, or it has no path,
 * every file is `unknown`. Nothing is inferred from a listing. Throttling
 * ends the lookups; every file not yet placed is then `unknown`.
 */
export async function lookupDropboxItemsInFolder(
	client: DropboxClient,
	params: {
		driveId: string;
		folderItemId: string;
		itemIds: string[];
		includeVersion?: boolean;
		maxDepth?: number;
		onProgress?: (progress: DriveReadProgress) => void;
	},
): Promise<{ items: DriveItemPlacement[] }> {
	const { driveId, itemIds, onProgress } = params;
	const maxDepth = params.maxDepth ?? DRIVE_TREE_MAX_DEPTH;

	const placements: DriveItemPlacement[] = [];
	let requests = 0;
	const read = async (id: string): Promise<MetadataRead> => {
		if (!isItemId(id)) {
			return {
				ok: false,
				httpStatus: 404,
				retryAfterSeconds: null,
				summary: "",
			};
		}
		const result = await getMetadata(client, driveId, id);
		requests++;
		onProgress?.({ requests, items: placements.length });
		return result;
	};
	const unknown = (
		itemId: string,
		failure: DropboxFailure,
	): DriveItemPlacement => ({
		itemId,
		state: "unknown",
		...toFailure(failure),
	});

	const folder = await read(params.folderItemId);
	if (!folder.ok) {
		return { items: itemIds.map((itemId) => unknown(itemId, folder)) };
	}
	// A folder without a path is not mounted for the reader: nothing can be
	// placed against it, and `outside` would remove every file.
	if (folder.entry[".tag"] !== "folder" || !folder.entry.path_lower) {
		const failure = { httpStatus: 403, retryAfterSeconds: null };
		return { items: itemIds.map((itemId) => unknown(itemId, failure)) };
	}
	const folderSegments = pathSegments(folder.entry.path_lower);

	let throttled: DropboxFailure | null = null;
	const place = async (itemId: string): Promise<DriveItemPlacement> => {
		if (!isItemId(itemId)) {
			return unknown(itemId, {
				httpStatus: 404,
				retryAfterSeconds: null,
			});
		}
		const item = await read(itemId);
		if (!item.ok) {
			if (item.summary.startsWith("path/not_found")) {
				return { itemId, state: "gone" };
			}
			if (item.httpStatus === 429) {
				throttled = item;
			}
			return unknown(itemId, item);
		}
		if (!item.entry.path_lower) {
			return { itemId, state: "outside" };
		}
		const segments = pathSegments(item.entry.path_lower);
		const below =
			segments.length > folderSegments.length &&
			folderSegments.every(
				(segment, index) => segments[index] === segment,
			);
		// The folders between the connected folder and the file.
		const between = segments.length - folderSegments.length - 1;
		return below && between <= maxDepth
			? {
					itemId,
					state: "inside",
					...(params.includeVersion &&
					item.entry.id === itemId &&
					(item.entry.content_hash || item.entry.rev)
						? { contentVersion: contentVersion(item.entry) }
						: {}),
				}
			: { itemId, state: "outside" };
	};

	for (const itemId of itemIds) {
		placements.push(
			throttled ? unknown(itemId, throttled) : await place(itemId),
		);
	}
	return { items: placements };
}

/**
 * One item with what connecting it needs: its name, its display path, and
 * its folder page. Also the probe a folder read starts with, so a refusal is
 * returned as a status rather than thrown.
 *
 * The `driveId` is the root namespace the item is read in, sent as the path
 * root, so a reader whose root is no longer that namespace is refused (403).
 * Dropbox paths decide containment, so no ancestors are reported. An item
 * not mounted for the reader has no path. The root itself is not
 * connectable.
 */
export async function getDropboxItemDetails(
	client: DropboxClient,
	params: { driveId: string; itemId: string },
): Promise<DocumentFolderItemDetailsResult> {
	if (!isItemId(params.itemId)) {
		return { status: "failed", httpStatus: 404, retryAfterSeconds: null };
	}
	const read = await getMetadata(client, params.driveId, params.itemId);
	if (!read.ok) {
		return { status: "failed", ...toFailure(read) };
	}
	const { entry } = read;
	if (entry[".tag"] === "deleted") {
		return { status: "failed", httpStatus: 404, retryAfterSeconds: null };
	}
	const isFolder = entry[".tag"] === "folder";
	const drivePath = entry.path_display ?? null;
	return {
		status: "ok",
		item: {
			id: entry.id ?? params.itemId,
			name: entry.name,
			driveId: params.driveId,
			driveType: null,
			provider: "dropbox",
			isFolder,
			webUrl: isFolder && drivePath ? folderWebUrl(drivePath) : null,
			parentPath: drivePath ? parentDisplayPath(drivePath) : null,
			drivePath,
		},
	};
}

/**
 * One file's bytes, refused past `maxBytes`. The metadata comes first, so a
 * file Dropbox will not hand over is `not_downloadable` and an oversize one
 * `too_large` without a download. The bytes come from the content host by
 * id, read while counting.
 */
export async function downloadDropboxFile(
	client: DropboxClient,
	params: { driveId: string; itemId: string; maxBytes: number },
): Promise<DocumentFolderDownload> {
	const { driveId, itemId, maxBytes } = params;
	if (!isItemId(itemId)) {
		throw new Error("Not a Dropbox file id.");
	}
	const meta = await getMetadata(client, driveId, itemId);
	if (!meta.ok) {
		if (meta.summary.startsWith("path/not_found")) {
			return { status: "gone" };
		}
		throw new Error(
			`Dropbox API error while reading the file: ${meta.httpStatus} ${meta.summary}`,
		);
	}
	const file = meta.entry;
	if (file[".tag"] !== "file") {
		return { status: "gone" };
	}
	const name = file.name;
	if (file.is_downloadable === false) {
		return { status: "not_downloadable", name };
	}
	const size = typeof file.size === "number" ? file.size : 0;
	if (size > maxBytes) {
		return { status: "too_large", name, size };
	}

	const fileId = file.id && isItemId(file.id) ? file.id : itemId;
	const download = await dropboxFetch(client, {
		host: CONTENT_HOST,
		endpoint: "files/download",
		driveId,
		arg: { path: fileId },
		timeoutMs: DROPBOX_DOWNLOAD_TIMEOUT_MS,
	});
	if (!download.ok) {
		const failure = await readFailure(download);
		if (failure.summary.startsWith("path/not_found")) {
			return { status: "gone" };
		}
		if (
			failure.summary.startsWith("unsupported_file") ||
			failure.summary.startsWith("path/restricted_content")
		) {
			return { status: "not_downloadable", name };
		}
		throw new Error(
			`Dropbox download failed: ${failure.httpStatus} ${failure.summary || download.statusText}`,
		);
	}

	const read = await readCapped(download, maxBytes);
	if (!read.ok) {
		return { status: "too_large", name, size: read.size };
	}
	return {
		status: "ok",
		name,
		size: read.size,
		mimeType: null,
		bytes: read.bytes,
	};
}
