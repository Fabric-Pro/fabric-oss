/**
 * Bitbucket Cloud Code Search
 *
 * Provides repository code search, file content retrieval, and directory
 * listing via the Bitbucket Cloud 2.0 REST API. Credentials (email + API token)
 * are passed in by the caller.
 */

import {
	type CodeSearchResponse,
	type CodeSearchResult,
	type FileContentResult,
	type GetFileParams,
	type ListStructureParams,
	notAFileError,
	type RepositoryReadError,
	type RepositoryStructure,
	readErrorFromException,
	readErrorFromResponse,
	readErrorLogFields,
	type SearchCodeParams,
	type TreeEntry,
} from "../github/github-code-search";
import { BITBUCKET_API_BASE, bitbucketHeaders } from "../repository-address";

const MAX_FILE_SIZE_BYTES = 100 * 1024; // 100 KB
const MAX_JSON_BYTES = 1024 * 1024; // 1 MB
const DEFAULT_MAX_RESULTS = 10;
const ABSOLUTE_MAX_RESULTS = 30;
const FILE_TIMEOUT_MS = 10_000; // All requests for one file
const LIST_TIMEOUT_MS = 15_000; // All requests for one folder listing
const SEARCH_TIMEOUT_MS = 10_000; // All requests for one code search
const LIST_MAX_DEPTH = 10;
const LIST_FIELDS = "values.path,values.type,values.size,next";
const MAX_TREE_ENTRIES = 1000;
const MAX_TREE_PAGES = 10;
const MAX_SEARCH_PAGES = 5;
const MAX_SEARCH_QUERY_LENGTH = 1024;
const MAX_SEARCH_PATH_LENGTH = 4096;
const MAX_SNIPPETS_PER_FILE = 3;
const MAX_SNIPPET_CHARS = 1500;

const SEARCH_DEFAULT_BRANCH_NOTICE =
	"Bitbucket code search only covers the repository's default branch, which may not be the branch this project reads.";
const SEARCH_EMPTY_NOTICE =
	"No matches does not prove the code isn't there: code search may be off or still indexing. Try without path or language filters, then check files and folders.";
const SEARCH_INCOMPLETE_NOTICE = "Some matches may be missing.";
const PREVIEW_SHORTENED = "\n… (preview shortened)";

const TRUNCATION_LIMIT =
	"This folder listing stopped at the item or page limit, so some entries may be missing.";
const TRUNCATION_DEPTH =
	"This folder listing reached the subfolder depth limit, so deeper entries were not loaded.";
const TRUNCATION_TIMEOUT =
	"This folder listing timed out before all pages loaded, so some entries may be missing.";
const TRUNCATION_PAGE_FAILED =
	"A later page of this folder listing failed to load, so some entries may be missing.";
const TRUNCATION_INVALID =
	"Bitbucket returned unexpected data while listing this folder, so some entries may be missing.";

const MISSING_EMAIL_ERROR: RepositoryReadError = {
	kind: "unauthorized",
	message:
		"The Bitbucket credentials are incomplete (missing account email).",
};

const UNSAFE_LOCATION_ERROR: RepositoryReadError = {
	kind: "request_failed",
	message:
		"The path, branch or repository name is not allowed. Use a path relative to the repository root, without . or .. segments.",
};

function encodePathSegments(path: string): string {
	return path
		.split("/")
		.filter(Boolean)
		.map((segment) => encodeURIComponent(segment))
		.join("/");
}

/** URL parsing resolves "." and "..", so they could leave the repository. */
function isUnsafeLocation(value: string): boolean {
	return (
		/[\p{Cc}\p{Cs}]/u.test(value) ||
		value.split("/").some((part) => part === "." || part === "..")
	);
}

export function buildRepositoryUrl(owner: string, repo: string): string | null {
	const unsafe = [owner, repo].some(
		(name) => !name || name.includes("/") || isUnsafeLocation(name),
	);
	return unsafe
		? null
		: `${BITBUCKET_API_BASE}/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

function buildSourceUrl(input: {
	owner: string;
	repo: string;
	commit: string;
	path: string;
}): URL | null {
	const repositoryUrl = buildRepositoryUrl(input.owner, input.repo);
	if (!repositoryUrl || isUnsafeLocation(input.path)) {
		return null;
	}
	const base = `${repositoryUrl}/src/${input.commit}/`;
	const url = new URL(`${base}${encodePathSegments(input.path)}`);
	return url.href.startsWith(base) ? url : null;
}

/** Decoded, so different encodings of the same path still match. */
function pathSegments(url: URL): string {
	return JSON.stringify(
		url.pathname
			.replace(/\/$/, "")
			.split("/")
			.map((segment) => decodeURIComponent(segment)),
	);
}

/** A listed file can supply its own "next", so only its page token is used. */
export function nextListingUrl(next: unknown, first: URL): URL | null {
	if (typeof next !== "string") {
		return null;
	}
	try {
		const url = new URL(next);
		const page = url.searchParams.get("page");
		if (
			!page ||
			url.origin !== first.origin ||
			url.username ||
			url.password ||
			pathSegments(url) !== pathSegments(first)
		) {
			return null;
		}
		const nextUrl = new URL(first);
		nextUrl.searchParams.set("page", page);
		return nextUrl;
	} catch {
		return null;
	}
}

function sourceResponseError(
	response: Response,
	redirectHint = "",
): RepositoryReadError {
	if (response.status >= 300 && response.status < 400) {
		return {
			kind: "request_failed",
			status: response.status,
			message: `Bitbucket redirected this request, so it was not followed.${redirectHint}`,
		};
	}
	return readErrorFromResponse(response);
}

function lookupError(message: string, status?: number): RepositoryReadError {
	return { kind: "request_failed", status, message };
}

/** Stops downloading once the limit is passed. */
async function readUpTo(
	response: Response,
	limit: number,
): Promise<{ bytes: Buffer; isTruncated: boolean }> {
	const reader = response.body?.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	while (reader && total <= limit) {
		const { done, value } = await reader.read();
		if (done) {
			break;
		}
		chunks.push(value);
		total += value.length;
	}
	await reader?.cancel().catch(() => {});
	return {
		bytes: Buffer.concat(chunks).subarray(0, limit),
		isTruncated: total > limit,
	};
}

/** Reads and parses a JSON response up to 1 MB without buffering larger bodies. */
export async function readJsonUpTo(
	response: Response,
): Promise<{ data: unknown } | { error: RepositoryReadError }> {
	const { bytes, isTruncated } = await readUpTo(response, MAX_JSON_BYTES);
	if (isTruncated) {
		return {
			error: lookupError(
				"Bitbucket returned a response that was too large to read.",
			),
		};
	}
	try {
		return { data: JSON.parse(bytes.toString("utf-8")) };
	} catch {
		return {
			error: lookupError("Bitbucket returned an invalid JSON response."),
		};
	}
}

/** A failed lookup must not look like a missing file. */
async function fetchLookup(
	url: string,
	headers: Record<string, string>,
	signal: AbortSignal,
): Promise<{ data: unknown } | { error: RepositoryReadError }> {
	try {
		const response = await fetch(url, {
			headers,
			redirect: "manual",
			signal,
		});
		if (response.ok) {
			const parsed = await readJsonUpTo(response);
			if ("error" in parsed) {
				console.error(
					"[bitbucket-code-search] Commit lookup failed",
					readErrorLogFields(parsed.error),
				);
			}
			return parsed;
		}
		const error =
			response.status === 404
				? lookupError(
						"Bitbucket could not find the repository or branch, so nothing was read.",
						response.status,
					)
				: sourceResponseError(response);
		console.error(
			"[bitbucket-code-search] Commit lookup failed",
			readErrorLogFields(error),
		);
		return { error };
	} catch (err) {
		const error = readErrorFromException();
		console.error(
			"[bitbucket-code-search] Commit lookup threw",
			readErrorLogFields(error, err),
		);
		return { error };
	}
}

/** Bitbucket can't read a branch with "/" by name, so read its commit instead. */
export async function resolveBitbucketCommit(input: {
	owner: string;
	repo: string;
	branch?: string;
	headers: Record<string, string>;
	signal: AbortSignal;
}): Promise<{ commit: string } | { error: RepositoryReadError }> {
	const repoUrl = buildRepositoryUrl(input.owner, input.repo);
	if (!repoUrl) {
		return { error: UNSAFE_LOCATION_ERROR };
	}
	let branch = input.branch?.trim();
	if (!branch) {
		const lookup = await fetchLookup(repoUrl, input.headers, input.signal);
		if ("error" in lookup) {
			return lookup;
		}
		const data = lookup.data as {
			mainbranch?: { name?: unknown } | null;
		} | null;
		const name = data?.mainbranch?.name;
		branch = typeof name === "string" ? name.trim() : "";
	}
	if (!branch) {
		return {
			error: lookupError(
				"Bitbucket did not return a default branch for this repository.",
			),
		};
	}
	if (isUnsafeLocation(branch)) {
		return { error: UNSAFE_LOCATION_ERROR };
	}
	const lookup = await fetchLookup(
		`${repoUrl}/refs/branches/${encodeURIComponent(branch)}?fields=target.hash`,
		input.headers,
		input.signal,
	);
	if ("error" in lookup) {
		return lookup;
	}
	const data = lookup.data as { target?: { hash?: unknown } | null } | null;
	const commit = data?.target?.hash;
	return typeof commit === "string" && /^[0-9a-f]{40}$/i.test(commit)
		? { commit }
		: {
				error: lookupError(
					"Bitbucket did not return a valid commit for this branch.",
				),
			};
}

function fileError(
	path: string,
	error: RepositoryReadError,
): FileContentResult {
	return {
		path,
		content: "",
		size: 0,
		encoding: "none",
		isBinary: false,
		isTruncated: false,
		error,
	};
}

interface SourceMeta {
	type?: unknown;
	attributes?: unknown;
	size?: unknown;
}

/** Bitbucket's own description of a path (?format=meta), never guessed from content. */
async function fetchSourceMeta(
	url: URL,
	request: RequestInit,
	redirectHint = "",
): Promise<{ meta: SourceMeta | null } | { error: RepositoryReadError }> {
	const metaUrl = new URL(url);
	metaUrl.searchParams.set("format", "meta");
	try {
		const response = await fetch(metaUrl.href, request);
		if (!response.ok) {
			return { error: sourceResponseError(response, redirectHint) };
		}
		const parsed = await readJsonUpTo(response);
		return "error" in parsed
			? parsed
			: { meta: parsed.data as SourceMeta | null };
	} catch (err) {
		const error = readErrorFromException();
		console.error(
			"[bitbucket-code-search] Source meta threw",
			readErrorLogFields(error, err),
		);
		return { error };
	}
}

function treeError(error: RepositoryReadError): RepositoryStructure {
	return {
		entries: [],
		totalFiles: 0,
		totalDirectories: 0,
		truncated: false,
		error,
	};
}

/** Fetch the content of a single file from a Bitbucket Cloud repository. */
export async function getBitbucketFile(
	params: GetFileParams,
): Promise<FileContentResult> {
	const { owner, repo, token, email, path, branch } = params;
	const trimmedEmail = email?.trim();
	if (!trimmedEmail) {
		return fileError(path, MISSING_EMAIL_ERROR);
	}
	const filePath = path.replace(/^(?:\.\/+)+/, "");
	if (isUnsafeLocation(filePath)) {
		return fileError(path, UNSAFE_LOCATION_ERROR);
	}

	const headers = bitbucketHeaders({ email: trimmedEmail, token });
	const signal = AbortSignal.timeout(FILE_TIMEOUT_MS);
	const resolved = await resolveBitbucketCommit({
		owner,
		repo,
		branch,
		headers,
		signal,
	});
	if ("error" in resolved) {
		return fileError(path, resolved.error);
	}
	const url = buildSourceUrl({
		owner,
		repo,
		commit: resolved.commit,
		path: filePath,
	});
	if (!url) {
		return fileError(path, UNSAFE_LOCATION_ERROR);
	}

	const request = { headers, redirect: "manual", signal } as const;
	const lfsHint = " Files stored in Git LFS can't be read.";
	const failed = (error: RepositoryReadError) => {
		console.error(
			"[bitbucket-code-search] Get file failed",
			readErrorLogFields(error),
		);
		return fileError(path, error);
	};

	try {
		// Never decide this from the content: a JSON file can look like a folder.
		const checked = await fetchSourceMeta(url, request, lfsHint);
		if ("error" in checked) {
			return failed(checked.error);
		}
		const { meta } = checked;
		// Bitbucket's docs describe this as both text and a list.
		const attributes: unknown[] = [meta?.attributes].flat();
		if (meta?.type === "commit_directory") {
			return fileError(path, notAFileError("dir"));
		}
		if (attributes.includes("subrepository")) {
			return fileError(path, notAFileError("submodule"));
		}
		if (attributes.includes("link")) {
			return fileError(path, notAFileError("symlink"));
		}
		if (meta?.type !== "commit_file") {
			return fileError(
				path,
				lookupError(
					"Bitbucket did not confirm that this path is a file.",
				),
			);
		}

		const response = await fetch(url.href, request);
		if (response.status === 404) {
			// The check above found the file, so don't report it as missing.
			return failed(
				lookupError(
					"Bitbucket found this file but could not return its content.",
					response.status,
				),
			);
		}
		if (!response.ok) {
			return failed(sourceResponseError(response, lfsHint));
		}
		const { bytes, isTruncated } = await readUpTo(
			response,
			MAX_FILE_SIZE_BYTES,
		);
		const size = typeof meta.size === "number" ? meta.size : bytes.length;
		const isBinary = bytes.includes(0);
		return {
			path,
			// "stream" drops a character cut in half at the size limit.
			content: isBinary
				? ""
				: new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes, {
						stream: isTruncated,
					}),
			size,
			encoding: isBinary ? "binary" : "utf-8",
			isBinary,
			isTruncated: !isBinary && isTruncated,
		};
	} catch (err) {
		const error = readErrorFromException();
		console.error(
			"[bitbucket-code-search] Get file threw",
			readErrorLogFields(error, err),
		);
		return fileError(path, error);
	}
}

function buildListingUrl(baseUrl: URL, maxDepth: number): URL {
	const url = new URL(baseUrl);
	url.searchParams.set("pagelen", "100");
	url.searchParams.set("max_depth", String(maxDepth));
	url.searchParams.set("fields", LIST_FIELDS);
	return url;
}

/** List the directory tree of a Bitbucket Cloud repository. */
export async function listBitbucketStructure(
	params: ListStructureParams,
): Promise<RepositoryStructure> {
	const { owner, repo, token, email, branch, directory, maxDepth } = params;
	const trimmedEmail = email?.trim();
	if (!trimmedEmail) {
		return treeError(MISSING_EMAIL_ERROR);
	}

	if (isUnsafeLocation(directory ?? "")) {
		return treeError(UNSAFE_LOCATION_ERROR);
	}

	const normalizedDir = (directory ?? "")
		.split("/")
		.filter(Boolean)
		.join("/");
	const baseDepth = normalizedDir ? normalizedDir.split("/").length : 0;

	const headers = bitbucketHeaders({ email: trimmedEmail, token });
	const signal = AbortSignal.timeout(LIST_TIMEOUT_MS);
	const resolved = await resolveBitbucketCommit({
		owner,
		repo,
		branch,
		headers,
		signal,
	});
	if ("error" in resolved) {
		return treeError(resolved.error);
	}

	const baseUrl = buildSourceUrl({
		owner,
		repo,
		commit: resolved.commit,
		path: normalizedDir,
	});
	if (!baseUrl) {
		return treeError(UNSAFE_LOCATION_ERROR);
	}

	const request = { headers, redirect: "manual", signal } as const;

	// Confirm non-root paths are folders: Bitbucket returns file contents otherwise.
	if (normalizedDir) {
		const checked = await fetchSourceMeta(baseUrl, request);
		if ("error" in checked) {
			console.error(
				"[bitbucket-code-search] List structure meta failed",
				readErrorLogFields(checked.error),
			);
			return treeError(checked.error);
		}
		if (checked.meta?.type !== "commit_directory") {
			return treeError(
				lookupError(
					"Bitbucket did not confirm that this path is a folder.",
				),
			);
		}
	}

	let activeDepth =
		maxDepth !== undefined && Number.isFinite(maxDepth)
			? Math.min(Math.max(Math.trunc(maxDepth), 1), LIST_MAX_DEPTH)
			: LIST_MAX_DEPTH;
	let firstUrl = buildListingUrl(baseUrl, activeDepth);
	let nextUrl: string | null = firstUrl.href;
	const seenUrls = new Set<string>();

	const entries: TreeEntry[] = [];
	let truncated = false;
	let truncationMessage: string | undefined;
	const markTruncated = (message: string) => {
		truncated = true;
		truncationMessage ??= message;
	};
	let depthLimited = false;
	let page = 0;

	while (nextUrl) {
		page += 1;
		let response: Response;
		let parsed: Awaited<ReturnType<typeof readJsonUpTo>> | undefined;
		try {
			response = await fetch(nextUrl, request);
			if (response.ok) {
				parsed = await readJsonUpTo(response);
			}
		} catch (err) {
			const error = readErrorFromException();
			console.error(
				"[bitbucket-code-search] List structure threw",
				readErrorLogFields(error, err),
			);
			if (entries.length > 0) {
				markTruncated(
					signal.aborted
						? TRUNCATION_TIMEOUT
						: TRUNCATION_PAGE_FAILED,
				);
				break;
			}
			return treeError(error);
		}

		if (page === 1 && response.status === 555 && activeDepth > 1) {
			activeDepth = 1;
			firstUrl = buildListingUrl(baseUrl, activeDepth);
			nextUrl = firstUrl.href;
			seenUrls.clear();
			page = 0;
			continue;
		}

		if (!parsed) {
			// The folder or commit was already found, so a 404 isn't "missing".
			const error =
				response.status === 404
					? lookupError(
							"Bitbucket could not load this folder listing.",
							response.status,
						)
					: sourceResponseError(response);
			console.error(
				"[bitbucket-code-search] List structure failed",
				readErrorLogFields(error),
			);
			if (entries.length > 0) {
				markTruncated(TRUNCATION_PAGE_FAILED);
				break;
			}
			return treeError(error);
		}

		if ("error" in parsed) {
			console.error(
				"[bitbucket-code-search] List structure parse failed",
				readErrorLogFields(parsed.error),
			);
			if (entries.length > 0) {
				markTruncated(TRUNCATION_INVALID);
				break;
			}
			return treeError(parsed.error);
		}

		const data = parsed.data as {
			values?: unknown;
			next?: unknown;
		} | null;
		if (!data || typeof data !== "object" || !Array.isArray(data.values)) {
			if (entries.length > 0) {
				markTruncated(TRUNCATION_INVALID);
				break;
			}
			return treeError(
				lookupError("Bitbucket returned an invalid folder listing."),
			);
		}

		let hitEntryCap = false;
		for (const rawItem of data.values) {
			if (!rawItem || typeof rawItem !== "object") {
				markTruncated(TRUNCATION_INVALID);
				continue;
			}
			const item = rawItem as {
				path?: unknown;
				type?: unknown;
				size?: unknown;
			};
			if (
				typeof item.path !== "string" ||
				(item.type !== "commit_file" &&
					item.type !== "commit_directory") ||
				isUnsafeLocation(item.path)
			) {
				markTruncated(TRUNCATION_INVALID);
				continue;
			}
			const parts = item.path.split("/").filter(Boolean);
			const normalizedPath = parts.join("/");
			if (
				parts.length === 0 ||
				(normalizedDir &&
					!normalizedPath.startsWith(`${normalizedDir}/`))
			) {
				markTruncated(TRUNCATION_INVALID);
				continue;
			}

			if (entries.length >= MAX_TREE_ENTRIES) {
				hitEntryCap = true;
				markTruncated(TRUNCATION_LIMIT);
				break;
			}

			const isDir = item.type === "commit_directory";
			entries.push({
				path: normalizedPath,
				type: isDir ? "directory" : "file",
				...(isDir || typeof item.size !== "number"
					? {}
					: { size: item.size }),
			});

			const relativeDepth = parts.length - baseDepth;
			if (isDir && relativeDepth >= activeDepth) {
				depthLimited = true;
			}
		}

		if (hitEntryCap) {
			break;
		}

		if (entries.length >= MAX_TREE_ENTRIES) {
			if (data.next !== undefined && data.next !== null) {
				markTruncated(TRUNCATION_LIMIT);
			}
			break;
		}

		if (data.next !== undefined && data.next !== null) {
			if (page >= MAX_TREE_PAGES) {
				markTruncated(TRUNCATION_LIMIT);
				break;
			}
			const next = nextListingUrl(data.next, firstUrl);
			if (!next || seenUrls.has(next.href)) {
				markTruncated(TRUNCATION_INVALID);
				break;
			}
			seenUrls.add(next.href);
			nextUrl = next.href;
		} else {
			nextUrl = null;
		}
	}

	// Last, so it never hides a reason that affects every level.
	if (depthLimited) {
		markTruncated(TRUNCATION_DEPTH);
	}

	if (truncated && entries.length === 0) {
		return treeError(
			lookupError(
				truncationMessage ??
					"Bitbucket could not list this folder completely.",
			),
		);
	}

	const totalFiles = entries.filter((entry) => entry.type === "file").length;
	const totalDirectories = entries.filter(
		(entry) => entry.type === "directory",
	).length;

	return {
		entries,
		totalFiles,
		totalDirectories,
		truncated,
		...(truncated && truncationMessage ? { truncationMessage } : {}),
	};
}

function searchResponseError(response: Response): RepositoryReadError {
	if (response.status === 404) {
		return lookupError(
			"The workspace wasn't found, or Bitbucket code search isn't available (HTTP 404).",
			404,
		);
	}
	const error = sourceResponseError(response);
	// A 403 can also be a rate limit, so only change the access message.
	return error.kind === "forbidden"
		? {
				...error,
				message:
					"Bitbucket denied code search (HTTP 403). Check workspace access, and that the API token has read:repository:bitbucket and read:workspace:bitbucket.",
			}
		: error;
}

function clampSearchMaxResults(maxResults: number | undefined): number {
	if (typeof maxResults !== "number" || !Number.isFinite(maxResults)) {
		return DEFAULT_MAX_RESULTS;
	}
	return Math.min(Math.max(1, Math.floor(maxResults)), ABSOLUTE_MAX_RESULTS);
}

function extractSnippets(chunks: unknown): string[] {
	return (Array.isArray(chunks) ? chunks : [])
		.map((chunk) => chunk?.source_code)
		.filter(
			(text): text is string => Boolean(text) && typeof text === "string",
		)
		.map((text) =>
			text.length <= MAX_SNIPPET_CHARS
				? text
				: `${text
						.slice(0, MAX_SNIPPET_CHARS - PREVIEW_SHORTENED.length)
						// Drop half of an emoji left at the cut.
						.replace(/[\uD800-\uDBFF]$/, "")}${PREVIEW_SHORTENED}`,
		);
}

/** The file link must prove the result's workspace, repository, commit and path. */
function checkSearchResult(
	raw: unknown,
	input: {
		owner: string;
		repo: string;
		filterPath: string;
	},
):
	| { filePath: string; commit: string; snippets: string[] }
	| "unverified"
	| "outside-path" {
	const item = (raw ?? {}) as Record<string, unknown>;
	if (
		typeof item.url !== "string" ||
		typeof item.path !== "string" ||
		typeof item.version !== "string" ||
		!/^[0-9a-f]{40}$/i.test(item.version) ||
		item.path.length > MAX_SEARCH_PATH_LENGTH ||
		isUnsafeLocation(item.path) ||
		/[\p{Zl}\p{Zp}]/u.test(item.path) ||
		item.is_default_branch === false
	) {
		return "unverified";
	}
	const filePath = item.path.split("/").filter(Boolean).join("/");
	const commit = item.version.toLowerCase();

	try {
		const url = new URL(item.url);
		const [, workspace, name, src, linkCommit, ...linkPath] = url.pathname
			.split("/")
			.map((segment) => decodeURIComponent(segment));
		if (
			!filePath ||
			url.origin !== "https://bitbucket.org" ||
			url.username ||
			url.password ||
			workspace?.toLowerCase() !== input.owner.toLowerCase() ||
			name?.toLowerCase() !== input.repo.toLowerCase() ||
			src !== "src" ||
			linkCommit?.toLowerCase() !== commit ||
			linkPath.filter(Boolean).join("/") !== filePath
		) {
			return "unverified";
		}
	} catch {
		return "unverified";
	}

	if (
		input.filterPath &&
		filePath !== input.filterPath &&
		!filePath.startsWith(`${input.filterPath}/`)
	) {
		return "outside-path";
	}
	return { filePath, commit, snippets: extractSnippets(item.matched_chunks) };
}

interface SearchPage {
	id?: unknown;
	matched_files: unknown[];
	pagination?: { next_cursor?: unknown; has_more?: unknown } | null;
}

async function fetchSearchPage(
	url: string,
	init: RequestInit,
): Promise<{ page: SearchPage } | { error: RepositoryReadError }> {
	let error: RepositoryReadError;
	let cause: unknown;
	try {
		const response = await fetch(url, init);
		if (response.ok) {
			const parsed = await readJsonUpTo(response);
			if ("error" in parsed) {
				error = parsed.error;
			} else {
				const page = parsed.data as SearchPage | null;
				if (Array.isArray(page?.matched_files)) {
					return { page };
				}
				error = lookupError(
					"Bitbucket returned an invalid code search response.",
				);
			}
		} else {
			error = searchResponseError(response);
		}
	} catch (err) {
		error = readErrorFromException();
		cause = err;
	}
	console.error(
		"[bitbucket-code-search] Search failed",
		cause === undefined
			? readErrorLogFields(error)
			: readErrorLogFields(error, cause),
	);
	return { error };
}

/** Search the default branch of one Bitbucket Cloud repository. */
export async function searchBitbucketCode(
	params: SearchCodeParams,
): Promise<CodeSearchResponse> {
	const { owner, repo, token, path } = params;
	const email = params.email?.trim();
	if (!email) {
		return { results: [], error: MISSING_EMAIL_ERROR };
	}
	if (!buildRepositoryUrl(owner, repo) || isUnsafeLocation(path ?? "")) {
		return { results: [], error: UNSAFE_LOCATION_ERROR };
	}
	if (
		/[*?]/.test(path ?? "") ||
		(path ?? "").length > MAX_SEARCH_PATH_LENGTH
	) {
		return {
			results: [],
			error: lookupError(
				"The path must be a folder or file of at most 4,096 characters, without * or ?.",
			),
		};
	}
	const searchTerm = params.query.trim();
	if (!searchTerm || searchTerm.length > MAX_SEARCH_QUERY_LENGTH) {
		return {
			results: [],
			error: lookupError(
				"Search text must be between 1 and 1,024 characters.",
			),
		};
	}

	// Only these values can come from the AI, never the filter structure.
	const filterPath = (path ?? "").split("/").filter(Boolean).join("/");
	const language = params.language?.trim();
	const conditions: unknown[] = [{ attribute: "repository", eq: repo }];
	if (filterPath) {
		// Not "eq": it also matches this path inside other folders.
		conditions.push({
			or: [
				{ attribute: "path", wildcard: filterPath },
				{ attribute: "path", wildcard: `${filterPath}/*` },
			],
		});
	}
	if (language) {
		conditions.push({ attribute: "language", eq: language });
	}
	const limit = clampSearchMaxResults(params.maxResults);
	const body = {
		query: {
			search_term: searchTerm,
			filters:
				conditions.length > 1 ? { and: conditions } : conditions[0],
		},
		config: { max_results: limit },
	};
	const url = `${BITBUCKET_API_BASE}/workspaces/${encodeURIComponent(owner)}/codesearch`;
	const request = {
		method: "POST",
		headers: {
			...bitbucketHeaders({ email, token }),
			"Content-Type": "application/json",
		},
		redirect: "manual",
		signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
	} as const;

	const files = new Map<
		string,
		{ commit: string; result: CodeSearchResult }
	>();
	const seenCursors = new Set<string>();
	let nextPage = {};
	let incomplete = false;
	let unverified = 0;

	for (let pageNumber = 1; ; pageNumber += 1) {
		const fetched = await fetchSearchPage(url, {
			...request,
			body: JSON.stringify({ ...body, ...nextPage }),
		});
		if ("error" in fetched) {
			if (files.size === 0) {
				return { results: [], error: fetched.error };
			}
			incomplete = true;
			break;
		}
		const { page } = fetched;

		for (const raw of page.matched_files) {
			const checked = checkSearchResult(raw, {
				owner,
				repo,
				filterPath,
			});
			if (checked === "outside-path") {
				continue;
			}
			if (checked === "unverified") {
				unverified += 1;
				incomplete = true;
				continue;
			}
			const { filePath, commit, snippets } = checked;
			let file = files.get(filePath);
			if (!file) {
				if (files.size >= limit) {
					incomplete = true;
					continue;
				}
				file = {
					commit,
					result: {
						filePath,
						fileName: filePath.split("/").pop() ?? filePath,
						repository: `${owner}/${repo}`,
						htmlUrl: `https://bitbucket.org/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/src/${commit}/${encodePathSegments(filePath)}`,
						matchedSnippets: [],
					},
				};
				files.set(filePath, file);
			} else if (file.commit !== commit) {
				// Never mix previews from two versions of a file.
				incomplete = true;
				continue;
			}
			file.result.matchedSnippets = [
				...new Set([...file.result.matchedSnippets, ...snippets]),
			].slice(0, MAX_SNIPPETS_PER_FILE);
		}

		if (page.pagination?.has_more === false) {
			break;
		}
		const cursor = page.pagination?.next_cursor;
		if (
			page.pagination?.has_more !== true ||
			typeof page.id !== "string" ||
			!page.id ||
			typeof cursor !== "string" ||
			!cursor ||
			seenCursors.has(cursor) ||
			files.size >= limit ||
			pageNumber >= MAX_SEARCH_PAGES
		) {
			incomplete = true;
			break;
		}
		seenCursors.add(cursor);
		nextPage = {
			request_id: page.id,
			pagination: { next_cursor: cursor },
		};
	}

	if (unverified > 0) {
		// The count only: paths and links come from the repository.
		console.warn("[bitbucket-code-search] Dropped unverified results", {
			count: unverified,
		});
	}

	if (incomplete && files.size === 0) {
		return {
			results: [],
			error: lookupError(
				unverified > 0
					? "Bitbucket returned search results that could not be verified for this repository."
					: "Bitbucket code search stopped before it could find any matches.",
			),
		};
	}

	const notices = [SEARCH_DEFAULT_BRANCH_NOTICE];
	if (files.size === 0) {
		notices.push(SEARCH_EMPTY_NOTICE);
	} else if (incomplete) {
		notices.push(SEARCH_INCOMPLETE_NOTICE);
	}
	return {
		results: [...files.values()].map((file) => file.result),
		notice: notices.join(" "),
	};
}
