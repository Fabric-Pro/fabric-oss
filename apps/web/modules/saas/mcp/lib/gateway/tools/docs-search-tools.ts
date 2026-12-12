/**
 * `fabric_search_docs`: answers "how do I…" questions about Fabric from its
 * public product docs (`apps/web/content/docs`, served at /docs). The docs are
 * compiled into the build, so a deployed docs edit is what the next search
 * reads. With `scope: "source"` it answers "how is it implemented" questions
 * from the index of Fabric's public repository at the installed release
 * (`fabric_knowledge_chunk`), citing GitHub at that release's tag.
 *
 * The handler reads no organization, project or user data, so nothing
 * private can reach the result. The session's organization is used only to
 * resolve FABRIC_SELF_KNOWLEDGE, which gates the source scope and the docs
 * scope's whole-word matching and overview fallback.
 */

import { config } from "@repo/config";
import {
	type FabricKnowledgeHit,
	getFabricKnowledgeRelease,
	isFeatureEnabledOrDefault,
	searchFabricKnowledge,
} from "@repo/database";
import { getBaseUrl } from "@repo/utils";
import { errorResult, jsonResult } from "../tool-results";
import type { GatewaySession, ToolCallResult } from "../types";

export interface DocsPage {
	slugs: string[];
	data: {
		title: string;
		description?: string;
		structuredData: {
			headings: Array<{ id: string; content: string }>;
			contents: Array<{ heading?: string; content: string }>;
		};
	};
}

interface DocsSection {
	title: string;
	section: string | null;
	url: string;
	excerpt: string;
}

export interface DocsSearchResult {
	sections: DocsSection[];
	/**
	 * Nothing matched closely, so `sections` are the overview pages (the docs
	 * index and the getting-started overview) rather than search hits.
	 */
	overview: boolean;
}

const EXCERPT_LENGTH = 600;

// Question words carry no topic; dropping them lets "how do I add
// members" match a section about members. "fabric" names the product every
// page is about, so it tells the pages apart no better than "the".
const STOP_WORD_LIST =
	"a an and are can do does for from how i in is it me my of on or the to use using what when where which who why with you your fabric";
const STOP_WORDS = new Set(STOP_WORD_LIST.split(" "));

/** The docs index and the getting-started overview, by slug path. */
const OVERVIEW_PAGE_PATHS = ["", "getting-started/overview"];

function words(text: string): Set<string> {
	return new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u));
}

function terms(text: string): string[] {
	return [...words(text)].filter(
		(term) => term.length > 1 && !STOP_WORDS.has(term),
	);
}

/**
 * The query terms that appear in `text`: as whole words, or, with
 * FABRIC_SELF_KNOWLEDGE off, anywhere in it as before that feature.
 */
function matched(
	text: string,
	queryTerms: string[],
	wholeWords: boolean,
): string[] {
	if (!wholeWords) {
		const lower = text.toLowerCase();
		return queryTerms.filter((term) => lower.includes(term));
	}
	const textWords = words(text);
	return queryTerms.filter((term) => textWords.has(term));
}

interface PageSection {
	id: string | undefined;
	heading: string | null;
	text: string;
}

/** The page's description first, then one entry per heading with its text. */
function pageSections(page: DocsPage): PageSection[] {
	const { description = "", structuredData } = page.data;
	const sections: PageSection[] = [
		{ id: undefined, heading: null, text: description },
		...structuredData.headings.map((heading) => ({
			id: heading.id,
			heading: heading.content,
			text: "",
		})),
	];
	for (const { heading, content } of structuredData.contents) {
		const section = sections.find((s) => s.id === heading) ?? sections[0];
		section.text = `${section.text}\n${content}`.trim();
	}
	return sections;
}

/** One result per overview page, its whole text as the excerpt. */
function overviewSections(
	pages: readonly DocsPage[],
	limit: number,
	pageUrl: (slugs: string[]) => string,
): DocsSection[] {
	return OVERVIEW_PAGE_PATHS.flatMap((path) => {
		const page = pages.find((p) => p.slugs.join("/") === path);
		if (!page) {
			return [];
		}
		const text = pageSections(page)
			.map((section) =>
				section.heading
					? `${section.heading}\n${section.text}`
					: section.text,
			)
			.filter(Boolean)
			.join("\n\n");
		return [
			{
				title: page.data.title,
				section: null,
				url: pageUrl(page.slugs),
				excerpt: text.slice(0, EXCERPT_LENGTH),
			},
		];
	}).slice(0, limit);
}

/**
 * The best-matching sections, each with the docs URL of its heading. Terms
 * match whole words only, so "one" never matches "components". When the query
 * has no topic words ("what can Fabric do?"), or the best section matches
 * fewer than half of them, the result is the overview pages instead of a weak
 * match.
 *
 * With FABRIC_SELF_KNOWLEDGE off (`selfKnowledge: false`) it searches as it
 * did before that feature: terms match anywhere in a word, a query without
 * topic words finds nothing, and the best matches are returned however weak.
 */
export function searchDocSections(
	pages: readonly DocsPage[],
	query: string,
	limit: number,
	pageUrl: (slugs: string[]) => string,
	{ selfKnowledge }: { selfKnowledge: boolean },
): DocsSearchResult {
	const queryTerms = terms(query);
	const ranked: Array<DocsSection & { score: number; coverage: number }> = [];
	for (const page of pages) {
		const { title, description = "" } = page.data;
		const titleMatches = matched(title, queryTerms, selfKnowledge);
		const descriptionMatches = matched(
			description,
			queryTerms,
			selfKnowledge,
		);
		const pageScore = titleMatches.length * 3 + descriptionMatches.length;
		const url = pageUrl(page.slugs);
		for (const section of pageSections(page)) {
			const headingMatches = matched(
				section.heading ?? "",
				queryTerms,
				selfKnowledge,
			);
			const textMatches = matched(
				section.text,
				queryTerms,
				selfKnowledge,
			);
			if (
				headingMatches.length + textMatches.length === 0 ||
				!section.text
			) {
				continue;
			}
			ranked.push({
				title,
				section: section.heading,
				url: section.id ? `${url}#${section.id}` : url,
				excerpt: section.text.slice(0, EXCERPT_LENGTH),
				score:
					pageScore + headingMatches.length * 2 + textMatches.length,
				coverage: new Set([
					...titleMatches,
					...descriptionMatches,
					...headingMatches,
					...textMatches,
				]).size,
			});
		}
	}
	ranked.sort((a, b) => b.score - a.score);
	const best = ranked[0];
	if (selfKnowledge && (!best || best.coverage * 2 < queryTerms.length)) {
		return {
			sections: overviewSections(pages, limit, pageUrl),
			overview: true,
		};
	}
	return {
		sections: ranked
			.slice(0, limit)
			.map(
				({ score: _score, coverage: _coverage, ...section }) => section,
			),
		overview: false,
	};
}

const MAX_QUERY_LENGTH = 200;
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 10;

/** What the model is told about the results, when they need explaining. */
function resultNote(
	result: DocsSearchResult,
): { overview?: true; note: string } | undefined {
	if (result.sections.length === 0) {
		return {
			note: "No docs section matches. Try other words, or say the docs do not cover this.",
		};
	}
	if (result.overview) {
		return {
			overview: true,
			note: "No docs section matches this closely, so these are Fabric's overview pages. Answer a question about what Fabric is or does from them; for anything else, try other words or say the docs do not cover it.",
		};
	}
	return undefined;
}

const SOURCE_REPOSITORY_URL = "https://github.com/Fabric-Pro/fabric-oss";
const SOURCE_LABEL = "Fabric public source code";

/** The GitHub URL of a chunk's lines at the release the index describes. */
function sourceUrl(hit: FabricKnowledgeHit): string {
	const path = hit.path.split("/").map(encodeURIComponent).join("/");
	return `${SOURCE_REPOSITORY_URL}/blob/${encodeURIComponent(hit.releaseTag)}/${path}#L${hit.startLine}-L${hit.endLine}`;
}

async function searchSource(
	query: string,
	limit: number,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const enabled = await isFeatureEnabledOrDefault(
		"FABRIC_SELF_KNOWLEDGE",
		session.organizationId ?? undefined,
	);
	if (!enabled) {
		return jsonResult({
			source: SOURCE_LABEL,
			results: [],
			note: "Searching Fabric's source code is not available here. Answer from the product docs (scope docs) or say you cannot look at the code.",
		});
	}
	const release = await getFabricKnowledgeRelease();
	if (!release) {
		return jsonResult({
			source: SOURCE_LABEL,
			results: [],
			note: "The source index is not loaded yet, so Fabric's code cannot be searched. Say so rather than guessing how it is implemented.",
		});
	}
	const hits = await searchFabricKnowledge({ query, limit });
	return jsonResult({
		source: SOURCE_LABEL,
		release: release.releaseTag,
		results: hits.map((hit) => ({
			title: hit.title,
			path: hit.path,
			lines: `${hit.startLine}-${hit.endLine}`,
			url: sourceUrl(hit),
			excerpt: hit.excerpt,
		})),
		note:
			hits.length > 0
				? `These excerpts are from Fabric release ${release.releaseTag}; say that the answer describes that release. Cite each excerpt you use inline as [path](URL), with the URL exactly as returned.`
				: "No source excerpt matches. Try identifiers or other words, or say the source index does not show it.",
	});
}

export async function handleSearchDocs(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	// The schema bounds both already; a caller that skips it gets the same.
	const query =
		typeof args.query === "string"
			? args.query.trim().slice(0, MAX_QUERY_LENGTH)
			: "";
	if (!query) {
		return errorResult("query is required.");
	}
	const limit =
		typeof args.limit === "number" && Number.isFinite(args.limit)
			? Math.min(Math.max(Math.trunc(args.limit), 1), MAX_LIMIT)
			: DEFAULT_LIMIT;
	if (args.scope === "source") {
		return searchSource(query, limit, session);
	}
	const selfKnowledge = await isFeatureEnabledOrDefault(
		"FABRIC_SELF_KNOWLEDGE",
		session.organizationId ?? undefined,
	);
	const { docsSource } = await import("../../../../../../app/docs-source");
	const locale = config.i18n.defaultLocale;
	const baseUrl = getBaseUrl();
	const result = searchDocSections(
		docsSource.getPages(locale),
		query,
		limit,
		(slugs) => new URL(`/${locale}/docs/${slugs.join("/")}`, baseUrl).href,
		{ selfKnowledge },
	);
	return jsonResult({
		source: "Fabric public product docs",
		results: result.sections,
		...resultNote(result),
	});
}
