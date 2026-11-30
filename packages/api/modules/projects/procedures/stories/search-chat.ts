import { ORPCError } from "@orpc/client";
import {
	AIProviderNotConfiguredError,
	answerRoadmapSearchTurn,
	type RoadmapSearchCandidate,
	type RoadmapSearchOutcome,
} from "@repo/ai";
import { findAiUsageLimitError } from "@repo/ai/lib/find-usage-limit-error";
import {
	getProjectTenantId,
	hasProjectAccess,
	listSearchableStories,
	stripTemplateScaffolding,
} from "@repo/database";
import { logger } from "@repo/logs";
import { extractTextFromAdf, isAdfDocument } from "@repo/utils/adf-text";
import { ROADMAP_SEARCH_MAX_TURNS } from "@repo/utils/roadmap-search-prompt";
import { z } from "zod";
import { rethrowChatGptPlanRefusal } from "../../../../lib/chatgpt-plan-errors";
import { RATE_LIMIT_PRESETS } from "../../../../lib/rate-limit";
import {
	enforceAiRateLimit,
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import {
	rankStoriesBySimilarity,
	SIMILARITY_QUERY_MAX_CHARS,
} from "../../lib/rank-stories-by-similarity";

/**
 * Roadmap AI search as a thread: the person describes the work item they are
 * looking for, and each turn the model returns matches, asks one clarifying
 * question, or both. The client sends the whole thread every turn; nothing is
 * stored.
 *
 * The model never sees the whole backlog. The server picks a bounded candidate
 * list — the embedding ranking's best matches for everything the person has
 * written, plus the items whose title contains one of their words — and the
 * model may only pick from it. When no embedding provider is configured the
 * title matches carry the search alone.
 *
 * The final turn may not end on a question: with no confident match it says so
 * plainly, and the thread ends.
 */

/** Best embedding matches offered to the model. */
const MAX_SEMANTIC_CANDIDATES = 25;
/** Title-word matches offered to the model, beyond the embedding matches. */
const MAX_TITLE_CANDIDATES = 15;
/** Description characters the model sees per candidate. */
const MAX_EXCERPT_CHARS = 240;
/** Description characters read before flattening, bounding the regex work. */
const MAX_DESCRIPTION_READ_CHARS = 4_000;
const MIN_QUERY_WORD_LENGTH = 3;
const MAX_MESSAGE_CHARS = 2_000;

const NO_MATCH_REPLY =
	"I couldn't find a confident match. Start a new search with different words; a distinctive word from the title usually works best.";
const NO_CANDIDATES_REPLY =
	"I couldn't find a work item that matches. Try describing it in other words, for example a distinctive word from its title.";
const MATCHES_REPLY = "These are the closest matches I found.";
const GENERATION_FAILED_MESSAGE =
	"The AI search couldn't answer. Please try again.";

/**
 * Words that say what the person is doing rather than what the item is about,
 * so a title containing them is no evidence of a match.
 */
const STOP_WORDS = new Set([
	"about",
	"after",
	"all",
	"also",
	"and",
	"any",
	"are",
	"been",
	"before",
	"bug",
	"but",
	"can",
	"could",
	"did",
	"does",
	"feature",
	"find",
	"for",
	"from",
	"had",
	"has",
	"have",
	"how",
	"into",
	"issue",
	"item",
	"its",
	"just",
	"like",
	"look",
	"looking",
	"new",
	"not",
	"old",
	"one",
	"our",
	"recent",
	"search",
	"should",
	"some",
	"something",
	"story",
	"that",
	"the",
	"them",
	"then",
	"there",
	"they",
	"this",
	"ticket",
	"was",
	"were",
	"what",
	"when",
	"where",
	"which",
	"who",
	"why",
	"with",
	"work",
	"would",
	"you",
	"your",
]);

type SearchableStory = Awaited<
	ReturnType<typeof listSearchableStories>
>[number];

interface SearchChatResponse {
	reply: string;
	outcome: RoadmapSearchOutcome;
	matches: Array<{
		storyId: string;
		identifier: string;
		title: string;
		closed: boolean;
	}>;
	turn: number;
	maxTurns: number;
	/** No further turn is possible: start a new search. */
	ended: boolean;
}

function queryWords(text: string): string[] {
	const words = text
		.toLowerCase()
		.split(/[^\p{L}\p{N}]+/u)
		.filter(
			(word) =>
				word.length >= MIN_QUERY_WORD_LENGTH && !STOP_WORDS.has(word),
		);
	return [...new Set(words)];
}

/**
 * Stories whose title contains any query word, the ones matching more words
 * first. The sort is stable, so ties keep the list's order: most recently
 * updated first.
 */
function titleWordMatches(
	stories: ReadonlyArray<SearchableStory>,
	words: ReadonlyArray<string>,
): string[] {
	if (words.length === 0) {
		return [];
	}
	return stories
		.map((story) => {
			const title = story.title.toLowerCase();
			return {
				id: story.id,
				hits: words.filter((word) => title.includes(word)).length,
			};
		})
		.filter((match) => match.hits > 0)
		.sort((a, b) => b.hits - a.hits)
		.slice(0, MAX_TITLE_CANDIDATES)
		.map((match) => match.id);
}

/**
 * The start of a description as one line of plain text. A description is
 * TipTap JSON or plain/markdown text; TipTap's document shape is the same
 * `doc` / `content` / `text` tree the ADF flattener walks.
 */
function descriptionExcerpt(description: string | null): string {
	const raw = description?.trim() ?? "";
	let text = raw;
	if (raw.startsWith("{")) {
		try {
			const parsed: unknown = JSON.parse(raw);
			if (isAdfDocument(parsed)) {
				text = extractTextFromAdf(parsed);
			}
		} catch {
			// Not JSON after all: read it as text.
		}
	}
	const flat = stripTemplateScaffolding(
		text.slice(0, MAX_DESCRIPTION_READ_CHARS),
	)
		.replace(/^\s{0,3}#{1,6}\s*/gm, "")
		.replace(/\s+/g, " ")
		.trim();
	return flat.length > MAX_EXCERPT_CHARS
		? `${flat.slice(0, MAX_EXCERPT_CHARS - 1)}…`
		: flat;
}

function toCandidate(story: SearchableStory): RoadmapSearchCandidate {
	return {
		id: story.id,
		identifier: story.identifier,
		title: story.title,
		kind: story.kind,
		closed: story.draftingStage === "CLOSED",
		createdAt: story.createdAt,
		updatedAt: story.updatedAt,
		excerpt: descriptionExcerpt(story.description),
	};
}

/**
 * The outcome the turn ends on, once the ids the model returned have been
 * checked against the candidates. The final turn never ends on a question.
 */
function settleOutcome(
	outcome: RoadmapSearchOutcome,
	hasMatches: boolean,
	finalTurn: boolean,
): RoadmapSearchOutcome {
	if (!hasMatches) {
		return finalTurn || outcome === "no_match" ? "no_match" : "clarify";
	}
	if (finalTurn) {
		return "results";
	}
	switch (outcome) {
		case "results":
		case "no_match":
			return "results";
		case "clarify":
		case "results_and_clarify":
			return "results_and_clarify";
		default: {
			const unreachable: never = outcome;
			return unreachable;
		}
	}
}

function mapGenerationError(error: unknown): never {
	rethrowChatGptPlanRefusal(error);
	if (findAiUsageLimitError(error)) {
		throw error;
	}
	if (error instanceof AIProviderNotConfiguredError) {
		throw new ORPCError("PRECONDITION_FAILED", { message: error.message });
	}
	throw new ORPCError("INTERNAL_SERVER_ERROR", {
		message: GENERATION_FAILED_MESSAGE,
	});
}

export const searchChatProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.STORY_READ))
	// Each turn is one LLM call (plus a query embedding), and read-only
	// members can reach it, so it takes the `ai` preset.
	.use(async ({ context, next, path }) => {
		await enforceAiRateLimit(context.user.id, path, RATE_LIMIT_PRESETS.ai);
		return await next();
	})
	.route({
		method: "POST",
		path: "/projects/{projectId}/stories/search-chat",
		tags: ["Projects", "Stories"],
		summary: "AI search thread over roadmap work items",
		description:
			"Answer one turn of a roadmap search thread. The client sends the whole thread; the model picks matches from a bounded candidate list (embedding and title matches over the project's non-declined work items), asks one clarifying question, or both. The final allowed turn never ends on a question.",
	})
	.input(
		z.object({
			projectId: z.string(),
			messages: z
				.array(
					z.object({
						role: z.enum(["user", "assistant"]),
						content: z
							.string()
							.trim()
							.min(1)
							.max(MAX_MESSAGE_CHARS),
					}),
				)
				.min(1)
				.max(ROADMAP_SEARCH_MAX_TURNS * 2 - 1),
		}),
	)
	.handler(async ({ input, context }): Promise<SearchChatResponse> => {
		const user = context.user;
		const userMessages = input.messages.filter((m) => m.role === "user");
		if (input.messages.at(-1)?.role !== "user") {
			throw new ORPCError("BAD_REQUEST", {
				message:
					"The last message in a search thread must be the person's.",
			});
		}
		if (userMessages.length > ROADMAP_SEARCH_MAX_TURNS) {
			throw new ORPCError("BAD_REQUEST", {
				message: `A search thread takes at most ${ROADMAP_SEARCH_MAX_TURNS} messages from you. Start a new search.`,
			});
		}
		const turn = userMessages.length;
		const finalTurn = turn >= ROADMAP_SEARCH_MAX_TURNS;

		// The tenant comes from the ACCESS-CHECKED project row, never from
		// caller input, so a caller cannot spend another organization's
		// provider key or quota (see semantic-search.ts).
		const projectTenant = await getProjectTenantId(input.projectId);
		const canAccess =
			projectTenant !== null &&
			(await hasProjectAccess(input.projectId, user.id));
		if (!canAccess) {
			throw new ORPCError("FORBIDDEN", {
				message: "You don't have access to this project",
			});
		}
		const organizationId = projectTenant?.organizationId ?? undefined;

		const stories = await listSearchableStories(input.projectId);
		const storyById = new Map(stories.map((s) => [s.id, s]));
		const searchText = userMessages
			.map((m) => m.content)
			.join("\n")
			.slice(0, SIMILARITY_QUERY_MAX_CHARS);

		let semanticIds: string[] = [];
		try {
			const ranking = await rankStoriesBySimilarity({
				projectId: input.projectId,
				query: searchText,
				userId: user.id,
				organizationId,
				stories,
			});
			semanticIds = ranking.results
				.slice(0, MAX_SEMANTIC_CANDIDATES)
				.map((r) => r.storyId);
		} catch (err) {
			logger.warn(
				"[Roadmap Search] embedding ranking unavailable — using title matches only",
				{
					projectId: input.projectId,
					err: err instanceof Error ? err.message : String(err),
				},
			);
		}
		const titleIds = titleWordMatches(stories, queryWords(searchText));
		const candidates = [...new Set([...semanticIds, ...titleIds])]
			.map((id) => storyById.get(id))
			.filter((story): story is SearchableStory => story !== undefined)
			.map(toCandidate);

		if (candidates.length === 0) {
			logger.info("[Roadmap Search] no candidates", {
				projectId: input.projectId,
				turn,
				searchable: stories.length,
			});
			return {
				reply: finalTurn ? NO_MATCH_REPLY : NO_CANDIDATES_REPLY,
				outcome: "no_match",
				matches: [],
				turn,
				maxTurns: ROADMAP_SEARCH_MAX_TURNS,
				ended: finalTurn,
			};
		}

		let answer: Awaited<ReturnType<typeof answerRoadmapSearchTurn>>;
		try {
			answer = await answerRoadmapSearchTurn({
				userId: user.id,
				organizationId,
				projectId: input.projectId,
				messages: input.messages,
				candidates,
				turn,
				maxTurns: ROADMAP_SEARCH_MAX_TURNS,
			});
		} catch (error) {
			logger.error("[Roadmap Search] turn failed", {
				projectId: input.projectId,
				turn,
				candidates: candidates.length,
				err: error instanceof Error ? error.message : String(error),
			});
			mapGenerationError(error);
		}

		const candidateById = new Map(candidates.map((c) => [c.id, c]));
		const matches = answer.storyIds
			.map((id) => candidateById.get(id))
			.filter(
				(candidate): candidate is RoadmapSearchCandidate =>
					candidate !== undefined,
			)
			.map((candidate) => ({
				storyId: candidate.id,
				identifier: candidate.identifier,
				title: candidate.title,
				closed: candidate.closed,
			}));
		const modelReply = answer.reply.trim();
		const askedQuestion =
			answer.outcome === "clarify" ||
			answer.outcome === "results_and_clarify" ||
			modelReply.endsWith("?");
		// An empty reply with nothing to show is no answer at all.
		const outcome =
			modelReply.length === 0 && matches.length === 0
				? "no_match"
				: settleOutcome(answer.outcome, matches.length > 0, finalTurn);
		let reply = modelReply;
		if (
			outcome === "no_match" &&
			(modelReply.length === 0 || (finalTurn && askedQuestion))
		) {
			// The final turn may not leave the person holding a question
			// they can no longer answer.
			reply = NO_MATCH_REPLY;
		} else if (modelReply.length === 0) {
			reply = MATCHES_REPLY;
		}

		logger.info("[Roadmap Search] answered turn", {
			projectId: input.projectId,
			turn,
			semanticCandidates: semanticIds.length,
			titleCandidates: titleIds.length,
			candidates: candidates.length,
			modelOutcome: answer.outcome,
			outcome,
			matches: matches.length,
			droppedIds: answer.storyIds.length - matches.length,
		});

		// The client sends this reply back as part of the next turn, so it must
		// fit the input limit on a message.
		return {
			reply:
				reply.length > MAX_MESSAGE_CHARS
					? `${reply.slice(0, MAX_MESSAGE_CHARS - 1)}…`
					: reply,
			outcome,
			matches,
			turn,
			maxTurns: ROADMAP_SEARCH_MAX_TURNS,
			// Before the last turn a "no match" still invites more detail; the
			// thread ends only when the turns run out.
			ended: finalTurn,
		};
	});
