/**
 * `fabric_search_docs`: answers "how do I…" questions about Fabric from its
 * public product docs (`apps/web/content/docs`, served at /docs). The docs are
 * compiled into the build, so a deployed docs edit is what the next search
 * reads. The handler never looks at the session: it reads no organization,
 * project or user data, so nothing private can reach the result.
 */

import { config } from "@repo/config";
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

export interface DocsSection {
	title: string;
	section: string | null;
	url: string;
	excerpt: string;
}

const EXCERPT_LENGTH = 600;

// Question words carry no topic; dropping them lets "how do I add members"
// match a section about members.
const STOP_WORD_LIST =
	"a an and are can do does for from how i in is it me my of on or the to use using what when where which who why with you your fabric";
const STOP_WORDS = new Set(STOP_WORD_LIST.split(" "));

function terms(text: string): string[] {
	return [
		...new Set(
			text
				.toLowerCase()
				.split(/[^\p{L}\p{N}]+/u)
				.filter((term) => term.length > 1 && !STOP_WORDS.has(term)),
		),
	];
}

function score(text: string, queryTerms: string[], weight: number): number {
	const lower = text.toLowerCase();
	return queryTerms.filter((term) => lower.includes(term)).length * weight;
}

/** The best-matching sections, each with the docs URL of its heading. */
export function searchDocSections(
	pages: readonly DocsPage[],
	query: string,
	limit: number,
	pageUrl: (slugs: string[]) => string,
): DocsSection[] {
	const queryTerms = terms(query);
	if (queryTerms.length === 0) {
		return [];
	}
	const ranked: Array<DocsSection & { score: number }> = [];
	for (const page of pages) {
		const { title, description = "", structuredData } = page.data;
		const pageScore =
			score(title, queryTerms, 3) + score(description, queryTerms, 1);
		const url = pageUrl(page.slugs);
		const sections: Array<{
			id: string | undefined;
			heading: string | null;
			text: string;
		}> = [
			{ id: undefined, heading: null, text: description },
			...structuredData.headings.map((heading) => ({
				id: heading.id,
				heading: heading.content,
				text: "",
			})),
		];
		for (const { heading, content } of structuredData.contents) {
			const section =
				sections.find((s) => s.id === heading) ?? sections[0];
			section.text = `${section.text}\n${content}`.trim();
		}
		for (const section of sections) {
			const sectionScore =
				pageScore +
				score(section.heading ?? "", queryTerms, 2) +
				score(section.text, queryTerms, 1);
			if (sectionScore === pageScore || !section.text) {
				continue;
			}
			ranked.push({
				title,
				section: section.heading,
				url: section.id ? `${url}#${section.id}` : url,
				excerpt: section.text.slice(0, EXCERPT_LENGTH),
				score: sectionScore,
			});
		}
	}
	return ranked
		.sort((a, b) => b.score - a.score)
		.slice(0, limit)
		.map(({ score: _score, ...section }) => section);
}

export async function handleSearchDocs(
	args: Record<string, unknown>,
	_session: GatewaySession,
): Promise<ToolCallResult> {
	const query = typeof args.query === "string" ? args.query.trim() : "";
	if (!query) {
		return errorResult("query is required.");
	}
	const limit = typeof args.limit === "number" ? args.limit : 5;
	const { docsSource } = await import("../../../../../../app/docs-source");
	const locale = config.i18n.defaultLocale;
	const baseUrl = getBaseUrl();
	const results = searchDocSections(
		docsSource.getPages(locale),
		query,
		limit,
		(slugs) => new URL(`/${locale}/docs/${slugs.join("/")}`, baseUrl).href,
	);
	return jsonResult({
		source: "Fabric public product docs",
		results,
		...(results.length === 0
			? {
					note: "No docs section matches. Try other words, or say the docs do not cover this.",
				}
			: {}),
	});
}
