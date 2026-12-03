export interface SearchDestination {
	title: string;
	href: string;
	description?: string;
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

function matchesAll(words: readonly string[], text: string) {
	return words.every((word) => text.includes(word));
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

export function findSearchDestinations(
	destinations: readonly SearchDestination[],
	query: string,
): SearchMatch[] {
	const phrase = query.trim().toLowerCase();
	if (!phrase) {
		return [];
	}
	const words = phrase.split(/\s+/);
	const terms = questionTerms(phrase);
	return destinations
		.flatMap((destination) => {
			const title = destination.title.toLowerCase();
			const searchable = [
				title,
				destination.description,
				destination.scope,
				destination.scopeName,
			]
				.filter(Boolean)
				.join(" ")
				.toLowerCase();
			const matchedAlias = SEARCH_ALIASES[title]?.find((alias) =>
				matchesAll(words, alias),
			);
			if (matchesAll(words, searchable)) {
				// A query that names an alias but not the title, such as
				// "release notes" for Newsletter, says which alias it matched.
				const match =
					matchedAlias && !matchesAll(words, title)
						? { ...destination, matchedAlias }
						: destination;
				const rank =
					title === phrase
						? 4
						: title.startsWith(phrase)
							? 3
							: title.includes(phrase)
								? 2
								: 1;
				return [{ match, rank }];
			}
			if (matchedAlias) {
				return [{ match: { ...destination, matchedAlias }, rank: 0 }];
			}
			// A question matches a destination naming any of its content words.
			const names = [title, ...(SEARCH_ALIASES[title] ?? [])].flatMap(
				(name) => name.split(/\s+/),
			);
			return terms?.some((term) => names.includes(term))
				? [{ match: destination, rank: 0 }]
				: [];
		})
		.sort((a, b) => b.rank - a.rank)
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
