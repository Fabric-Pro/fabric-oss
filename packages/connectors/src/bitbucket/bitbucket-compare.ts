import type {
	CompareCommitsParams,
	CompareCommitsResult,
} from "../code-search";
import { bitbucketHeaders } from "../repository-address";
import {
	buildRepositoryUrl,
	nextListingUrl,
	readJsonUpTo,
	resolveBitbucketCommit,
} from "./bitbucket-code-search";

const COMPARE_TIMEOUT_MS = 15_000; // All requests for one comparison
const MAX_COMPARE_PAGES = 10;
const COMMITS_PAGE_LENGTH = 100;
const COMMIT_SHA = /^[0-9a-f]{40}$/i;

const UNKNOWN_COMPARE: CompareCommitsResult = {
	status: "unknown",
	aheadBy: 0,
	behindBy: 0,
	changedFiles: [],
	headSha: null,
	truncated: false,
};

/** Reads every page up to the cap; null when any page fails, incomplete at the cap or on an unsafe next link. */
async function readPages(
	first: URL,
	headers: Record<string, string>,
	signal: AbortSignal,
	onPage: (values: unknown[]) => void,
): Promise<{ complete: boolean } | null> {
	let url: URL | null = first;
	for (let page = 0; url && page < MAX_COMPARE_PAGES; page++) {
		const response = await fetch(url.href, {
			headers,
			redirect: "manual",
			signal,
		});
		if (!response.ok) {
			return null;
		}
		const parsed = await readJsonUpTo(response);
		if ("error" in parsed) {
			return null;
		}
		const data = parsed.data as { values?: unknown; next?: unknown } | null;
		if (!Array.isArray(data?.values)) {
			return null;
		}
		onPage(data.values);
		if (data.next == null) {
			return { complete: true };
		}
		// A "next" link that fails the checks means pages were left unread.
		url = nextListingUrl(data.next, first);
	}
	return { complete: false };
}

/** Commits reachable from `include` but not from `exclude`, up to the page cap. */
async function countCommits(
	repositoryUrl: string,
	include: string,
	exclude: string,
	headers: Record<string, string>,
	signal: AbortSignal,
): Promise<number | null> {
	const first = new URL(`${repositoryUrl}/commits`);
	first.searchParams.set("include", include);
	first.searchParams.set("exclude", exclude);
	first.searchParams.set("pagelen", String(COMMITS_PAGE_LENGTH));
	first.searchParams.set("fields", "values.hash,next");
	let count = 0;
	const read = await readPages(first, headers, signal, (values) => {
		count += values.length;
	});
	return read ? count : null;
}

/** Every path that differs between the two commits, old and new names of a rename included. */
async function listChangedFiles(
	repositoryUrl: string,
	head: string,
	base: string,
	headers: Record<string, string>,
	signal: AbortSignal,
): Promise<{ files: string[]; complete: boolean } | null> {
	const first = new URL(`${repositoryUrl}/diffstat/${head}..${base}`);
	// A direct diff, not one from the merge base: the index holds `base`.
	first.searchParams.set("topic", "false");
	first.searchParams.set("fields", "values.old.path,values.new.path,next");
	const files = new Set<string>();
	const read = await readPages(first, headers, signal, (values) => {
		for (const value of values) {
			const entry = value as {
				old?: { path?: unknown } | null;
				new?: { path?: unknown } | null;
			} | null;
			for (const path of [entry?.old?.path, entry?.new?.path]) {
				if (typeof path === "string" && path.length > 0) {
					files.add(path);
				}
			}
		}
	});
	return read ? { files: [...files], complete: read.complete } : null;
}

/**
 * Compares the indexed commit (`base`) to the branch HEAD (`head`) with
 * Bitbucket's commits and diffstat APIs. Counts stop at the page cap; a
 * changed-file list cut off there is marked `truncated`.
 */
export async function compareBitbucketCommits(
	params: CompareCommitsParams,
): Promise<CompareCommitsResult> {
	const email = params.email?.trim();
	const repositoryUrl = buildRepositoryUrl(params.owner, params.repo);
	if (!email || !repositoryUrl || !COMMIT_SHA.test(params.base)) {
		return UNKNOWN_COMPARE;
	}
	const headers = bitbucketHeaders({ email, token: params.token });
	const signal = AbortSignal.timeout(COMPARE_TIMEOUT_MS);
	const resolved = COMMIT_SHA.test(params.head)
		? { commit: params.head }
		: await resolveBitbucketCommit({
				owner: params.owner,
				repo: params.repo,
				branch: params.head,
				headers,
				signal,
			});
	if ("error" in resolved) {
		return UNKNOWN_COMPARE;
	}
	const head = resolved.commit.toLowerCase();
	const base = params.base.toLowerCase();
	if (head === base) {
		return { ...UNKNOWN_COMPARE, status: "identical", headSha: head };
	}
	const [aheadBy, behindBy, changed] = await Promise.all([
		countCommits(repositoryUrl, head, base, headers, signal),
		countCommits(repositoryUrl, base, head, headers, signal),
		listChangedFiles(repositoryUrl, head, base, headers, signal),
	]);
	if (aheadBy === null || behindBy === null || changed === null) {
		return UNKNOWN_COMPARE;
	}
	return {
		status:
			aheadBy > 0 && behindBy > 0
				? "diverged"
				: aheadBy > 0
					? "ahead"
					: behindBy > 0
						? "behind"
						: "identical",
		aheadBy,
		behindBy,
		changedFiles: changed.files,
		headSha: head,
		truncated: !changed.complete,
	};
}
