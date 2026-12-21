import {
	PROJECT_SETTINGS_KEYWORD_ANCHORS,
	type SettingsTab,
} from "@repo/config/project-settings";

export interface SearchDestination {
	title: string;
	href: string;
	description?: string;
	/** Searched but not shown: what the destination holds. */
	keywords?: string;
	/** The card each keyword lives in, so search can scroll to it. */
	anchors?: Readonly<Record<string, string>>;
	scope?: "account" | "organization" | "project";
	scopeName?: string;
}

export type SearchMatch = SearchDestination & { matchedAlias?: string };

/**
 * Familiar terms for destinations, keyed by lower-case canonical title. A
 * destination found only through one of these ranks below every title match
 * and names the alias it matched.
 */
const SEARCH_ALIASES: Record<string, readonly string[]> = {
	"needs you": [
		"agent inbox",
		"approvals",
		"blocked agents",
		"review pull requests",
	],
	roadmap: ["backlog", "board", "sprint", "kanban"],
	newsletter: ["release notes", "changelog", "what's new"],
	projects: ["workspaces", "products"],
	home: ["dashboard", "start page"],
	connections: ["integrations", "apps"],
	"system health": ["status", "uptime", "monitoring"],
	reports: ["analytics", "insights"],
	members: ["team", "users", "people", "invite"],
	time: ["timesheet", "hours", "time tracking"],
	"to do": ["tasks", "todos", "checklist"],
	genie: ["ai assistant", "chat", "copilot"],
	prompts: ["prompt library", "templates"],
	"account settings": ["profile", "preferences"],
	billing: ["invoices", "payment", "subscription", "plan"],
	security: ["password", "passkeys", "two-factor", "2fa"],
	"api keys": ["tokens", "access keys"],
	decisions: ["decision log", "adr"],
	"meeting digest": ["meeting notes", "minutes"],
};

const QUESTION_PREFIX =
	/^(?:how (?:do|can|should) (?:i|we|you)|how to|where (?:is|are|can i find|do i find)|where's|can (?:i|we)|what is|what's|i want to|show me)\b/;
const STOP_WORDS = new Set([
	"a",
	"an",
	"the",
	"my",
	"our",
	"to",
	"in",
	"on",
	"for",
	"of",
	"and",
	"or",
	"with",
	"is",
	"are",
	"i",
	"do",
	"it",
]);

function wordsOf(text: string | undefined): string[] {
	return (text ?? "")
		.toLowerCase()
		.split(/[^\p{L}\p{N}]+/u)
		.filter(Boolean);
}

/** Every query word starts a word of `text`. */
function startsWordsOf(queryWords: readonly string[], text: string) {
	const words = wordsOf(text);
	return queryWords.every((word) =>
		words.some((candidate) => candidate.startsWith(word)),
	);
}

/**
 * Content words of a question such as "How do I add members?", or undefined
 * when the query is not phrased as a question.
 */
function questionTerms(phrase: string) {
	const question = phrase.replace(/[?.!]+$/, "");
	if (!QUESTION_PREFIX.test(question)) {
		return undefined;
	}
	return question
		.replace(QUESTION_PREFIX, "")
		.split(/[^\p{L}\p{N}'-]+/u)
		.filter((word) => word && !STOP_WORDS.has(word));
}

/** How strongly a field matches: its name beats what it holds beats prose. */
const TITLE = 4;
const KEYWORD = 3;
const SCOPE = 2;
const DESCRIPTION = 1;
/** Found only by a familiar term, or only by a question's content word. */
const ALIAS_ONLY = 0.5;
const QUESTION_ONLY = 0.25;

/**
 * How well a destination matches, or 0 when it does not. Every query word
 * must start a word somewhere ("repo" starts "repositories", not "reports" in
 * the middle of a sentence); each counts by the strongest field it starts a
 * word in, and a title that is or begins with the query counts most. A match
 * found only in a description therefore ranks below every named match.
 */
export function searchScore(
	destination: SearchDestination,
	query: string,
): number {
	const phrase = query.trim().toLowerCase();
	const queryWords = wordsOf(phrase);
	if (queryWords.length === 0) {
		return 0;
	}
	const fields: [number, string[]][] = [
		[TITLE, wordsOf(destination.title)],
		[KEYWORD, wordsOf(destination.keywords)],
		[
			SCOPE,
			wordsOf(
				`${destination.scope ?? ""} ${destination.scopeName ?? ""}`,
			),
		],
		[DESCRIPTION, wordsOf(destination.description)],
	];
	let score = 0;
	for (const word of queryWords) {
		const field = fields.find(([, words]) =>
			words.some((candidate) => candidate.startsWith(word)),
		);
		if (!field) {
			return 0;
		}
		score += field[0];
	}
	const title = destination.title.toLowerCase();
	if (title === phrase) {
		score += 20;
	} else if (title.startsWith(phrase)) {
		score += 10;
	}
	return score;
}

/**
 * Destinations matching the query, best first. A destination found only in
 * its description is kept only when nothing is found by name, keyword,
 * scope or a familiar term: "repo" should not list every page whose prose
 * mentions repositories beside the ones about them. A familiar term
 * ("release notes" for Newsletter) and a question ("How do I add members?")
 * find a destination too, below every match by name.
 */
export function findSearchDestinations(
	destinations: readonly SearchDestination[],
	query: string,
): SearchMatch[] {
	const phrase = query.trim().toLowerCase();
	const queryWords = wordsOf(phrase);
	if (queryWords.length === 0) {
		return [];
	}
	const terms = questionTerms(phrase);
	const proseOnly = queryWords.length * DESCRIPTION;
	const scored = destinations.flatMap((destination) => {
		const title = destination.title.toLowerCase();
		const aliases = SEARCH_ALIASES[title] ?? [];
		const matchedAlias = aliases.find((alias) =>
			startsWordsOf(queryWords, alias),
		);
		const score = searchScore(destination, query);
		if (score > 0) {
			// A query that names an alias but not the title, such as
			// "release notes" for Newsletter, says which alias it matched.
			const aliasNamed =
				matchedAlias && !startsWordsOf(queryWords, title);
			return [
				{
					match: aliasNamed
						? { ...destination, matchedAlias }
						: destination,
					score,
					named: score > proseOnly || Boolean(aliasNamed),
				},
			];
		}
		if (matchedAlias) {
			return [
				{
					match: { ...destination, matchedAlias },
					score: ALIAS_ONLY,
					named: true,
				},
			];
		}
		// A question matches a destination naming any of its content words.
		const names = [title, ...aliases].flatMap((name) => wordsOf(name));
		return terms?.some((term) => names.includes(term))
			? [{ match: destination, score: QUESTION_ONLY, named: true }]
			: [];
	});
	const named = scored.filter((entry) => entry.named);
	return (named.length > 0 ? named : scored)
		.sort((a, b) => b.score - a.score)
		.map(({ match }) => match);
}

/**
 * Group results by project, most recently visited project first. Projects
 * without a recorded visit follow in the order their first result arrived.
 */
export function orderProjectGroups<
	T extends { projectId: string; projectName?: string },
>(recentProjectIds: readonly string[], results: readonly T[]) {
	const groups = new Map<
		string,
		{ projectId: string; projectName?: string; results: T[] }
	>();
	for (const projectId of recentProjectIds) {
		groups.set(projectId, { projectId, results: [] });
	}
	for (const result of results) {
		const group = groups.get(result.projectId) ?? {
			projectId: result.projectId,
			results: [],
		};
		group.projectName ??= result.projectName;
		group.results.push(result);
		groups.set(result.projectId, group);
	}
	return [...groups.values()];
}

/**
 * The keyword a destination was found by, when the query names something
 * inside it rather than the destination itself: "categ" finds Project
 * Management through its "categories" keyword, and so does "project
 * categories". The keyword starting the most query words the title does not
 * wins, so "auto-fill" names Auto-fill rather than Auto-push; undefined when
 * the title starts every query word a keyword would.
 */
export function matchedKeyword(
	destination: SearchDestination,
	query: string,
): string | undefined {
	if (!destination.keywords) {
		return undefined;
	}
	const startsAWordOf = (text: string, word: string) =>
		wordsOf(text).some((candidate) => candidate.startsWith(word));
	const leftOut = wordsOf(query).filter(
		(word) =>
			!STOP_WORDS.has(word) && !startsAWordOf(destination.title, word),
	);
	let best: string | undefined;
	let bestCount = 0;
	for (const keyword of destination.keywords.split(",")) {
		const count = leftOut.filter((word) =>
			startsAWordOf(keyword, word),
		).length;
		if (count > bestCount) {
			best = keyword.trim();
			bestCount = count;
		}
	}
	return best;
}

/**
 * Where a destination found by `keyword` leads: the card holding that keyword
 * when the destination names one, otherwise the destination itself.
 */
export function destinationHref(
	destination: SearchDestination,
	keyword: string | undefined,
): string {
	const anchor = keyword ? destination.anchors?.[keyword] : undefined;
	if (!anchor) {
		return destination.href;
	}
	const separator = destination.href.includes("?") ? "&" : "?";
	return `${destination.href}${separator}settingsAnchor=${encodeURIComponent(anchor)}`;
}

export function projectIdForPath(pathname: string, basePath: string) {
	const prefix = `${basePath}/projects/`;
	if (!pathname.startsWith(prefix)) {
		return undefined;
	}
	const projectId = pathname.slice(prefix.length).split("/")[0];
	return projectId && projectId !== "new" ? projectId : undefined;
}

/** The work item a `…/projects/:projectId/stories/:storyId` page shows. */
export function storyIdForPath(pathname: string, basePath: string) {
	const projectId = projectIdForPath(pathname, basePath);
	if (!projectId) {
		return undefined;
	}
	const [section, storyId] = pathname
		.slice(`${basePath}/projects/${projectId}/`.length)
		.split("/");
	return section === "stories" && storyId ? storyId : undefined;
}

/** One project's pages and settings sections, as the server lists them. */
export interface SearchableProject {
	id: string;
	name: string;
	tabs: readonly string[];
	settingsSections: readonly {
		id: string;
		label: string;
		description: string;
		keywords?: string;
	}[];
}

/**
 * Every listed project's pages ("Example · Settings", "Example · Roadmap") and
 * settings sections, the current project first so its matches lead.
 * `tabLabel` names a page, or returns null for one this viewer is not offered.
 */
export function projectSearchDestinations(
	projects: readonly SearchableProject[],
	options: {
		basePath: string;
		currentProjectId?: string;
		tabLabel: (
			tabId: string,
		) => { title: string; description?: string; keywords?: string } | null;
	},
): { pages: SearchDestination[]; settings: SearchDestination[] } {
	const ordered = [...projects].sort(
		(a, b) =>
			Number(b.id === options.currentProjectId) -
			Number(a.id === options.currentProjectId),
	);
	const pages: SearchDestination[] = [];
	const settings: SearchDestination[] = [];
	for (const project of ordered) {
		const projectPath = `${options.basePath}/projects/${project.id}`;
		for (const tabId of project.tabs) {
			const label = options.tabLabel(tabId);
			if (label) {
				pages.push({
					...label,
					scopeName: project.name,
					href: `${projectPath}?tab=${tabId}`,
				});
			}
		}
		for (const section of project.settingsSections) {
			settings.push({
				title: section.label,
				description: section.description,
				keywords: section.keywords,
				anchors:
					PROJECT_SETTINGS_KEYWORD_ANCHORS[section.id as SettingsTab],
				scope: "project",
				scopeName: project.name,
				href: `${projectPath}?tab=settings&settingsTab=${section.id}`,
			});
		}
	}
	return { pages, settings };
}
