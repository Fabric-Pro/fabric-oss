/**
 * Everything an Overview refresh reads (Fizzy #2188), gathered through ONE
 * helper so every kind of source reaches the prompt:
 *
 * - supplied documents, connected chats and meeting transcripts, through
 *   project retrieval (which already leaves confidential transcripts out and
 *   never searches company context);
 * - the code index, through the same retrieval, while the codebase is
 *   readable;
 * - roadmap items and PM records, recent generated documents and the stack
 *   Atlas detected from repository manifests, read from their rows.
 *
 * Availability is read fresh, bypassing the 60-second cache of
 * `getProjectContextAvailability`. Any failure to read availability or to
 * retrieve throws: an outage must fail the refresh, never read as a missing
 * source.
 *
 * Every source gets a short id (S1, S2, …) the model cites; code builds the
 * evidence reference — kind, row id, label, the source's last change and a
 * version of exactly what the model was shown — from the row, so the model
 * can neither invent nor relabel a source.
 */

import { createHash } from "node:crypto";
import {
	loadOverviewContextSourceRecords,
	loadOverviewRefreshProjectState,
	loadOverviewRefreshReviewLabels,
	type OverviewRefreshAvailability,
	type OverviewRefreshProjectState,
	type OverviewRefreshReviewLabels,
	readOverviewRefreshAvailability,
} from "@repo/database/prisma/queries/projects/overview-refresh-context";
import { stripOverviewPlannedMarker } from "@repo/database/src/project-overview-prompt-marking";
import type { OverviewRefreshItem } from "@repo/database/src/project-overview-rules";
import type {
	OverviewEvidenceReference,
	OverviewSourceCategories,
} from "@repo/database/src/project-overview-schema";
import { logger } from "@repo/logs";
import { retrieveProjectContexts } from "@repo/rag";
import {
	OVERVIEW_EVIDENCE_KINDS,
	type OverviewEvidenceKind,
	type OverviewItemSection,
	type OverviewRefreshMode,
} from "@repo/utils/project-overview";
import { OverviewRefreshEngineError } from "./errors";

export const OVERVIEW_REFRESH_FEATURE_KEY = "project-overview-refresh" as const;

/** Errors that mean the project is not there to refresh: never retried. */
const PROJECT_GONE_ERRORS: ReadonlySet<string> = new Set([
	"OverviewRefreshProjectUnavailableError",
	"GenerationDependencyProjectNotFoundError",
]);

/** One retrieval per topic, so each section's material is found. */
const RETRIEVAL_QUERIES = [
	"project purpose, users, goals, objectives and milestones",
	"product features, capabilities and functionality",
	"technology stack, frameworks, languages, databases and infrastructure",
	"type of product: web application, mobile app, API, SaaS platform, e-commerce",
] as const;

const RETRIEVAL_TOP_K = 8;
const SOURCE_TEXT_CHARS = 2_000;
/** All sources together; the least relevant retrieved ones go first. */
const SOURCE_BUDGET_CHARS = 60_000;

export interface OverviewRefreshSource {
	/** The id the model cites: S1, S2, … */
	id: string;
	reference: OverviewEvidenceReference;
	/** Text, written by people or tools: fenced as untrusted in every prompt. */
	text: string;
}

export interface OverviewRefreshContext {
	projectName: string;
	description: string | null;
	items: OverviewRefreshItem[];
	availability: OverviewRefreshAvailability;
	sources: OverviewRefreshSource[];
	sourceCategories: OverviewSourceCategories;
	/**
	 * Per section, the additions waiting for review and those a reviewer
	 * rejected, so the model does not propose them again.
	 */
	reviewLabels: Record<OverviewItemSection, OverviewRefreshReviewLabels>;
}

export interface GatherOverviewRefreshContextInput {
	projectId: string;
	organizationId: string;
	userId: string;
	mode: OverviewRefreshMode;
}

function retrievalFailed(error: unknown, what: string): never {
	throw new OverviewRefreshEngineError(
		"RETRIEVAL_FAILED",
		`Overview refresh could not read ${what}`,
		{ cause: error },
	);
}

/**
 * The evidence kind of a retrieved row. `storedType` is the row's own type;
 * `effectiveType` is the label retrieval gives it, which is the only place a
 * code analysis (stored as TEXT) shows as code.
 */
function kindOfContext(
	storedType: string,
	effectiveType: string,
): OverviewEvidenceKind {
	if (
		storedType === "MEETING_TRANSCRIPT" ||
		storedType === "SLACK_HUDDLE_NOTES"
	) {
		return "TRANSCRIPT";
	}
	if (
		storedType === "CODE_FILE" ||
		storedType === "CODE_FILE_SUMMARY" ||
		effectiveType === "CODE_ANALYSIS"
	) {
		return "CODE_FILE";
	}
	return "CONTEXT_SOURCE";
}

// A copied planned marker (Fizzy #2188) is a To Be label from a prompt, not
// evidence: remove it before the cut, so the cut never splits it. A label is
// shown above its text, so it loses the marker too.
function clip(text: string): string {
	const trimmed = stripOverviewPlannedMarker(text).trim();
	return trimmed.length > SOURCE_TEXT_CHARS
		? `${trimmed.slice(0, SOURCE_TEXT_CHARS)}\n[… truncated …]`
		: trimmed;
}

type RetrievedContext = Awaited<
	ReturnType<typeof retrieveProjectContexts>
>[number];

async function retrieve(
	input: GatherOverviewRefreshContextInput,
	codeReadable: boolean,
): Promise<OverviewRefreshSource[]> {
	const hitsByQuery = await Promise.all(
		RETRIEVAL_QUERIES.map(async (query) => {
			try {
				return await retrieveProjectContexts({
					projectId: input.projectId,
					organizationId: input.organizationId,
					userId: input.userId,
					query,
					topK: RETRIEVAL_TOP_K,
					diversify: true,
					usageOrigin: {
						projectId: input.projectId,
						featureKey: OVERVIEW_REFRESH_FEATURE_KEY,
					},
				});
			} catch (error) {
				retrievalFailed(error, "the project's sources");
			}
		}),
	);
	// Merged in query order, so the first query keeps a tied score.
	const byId = new Map<string, RetrievedContext>();
	for (const hits of hitsByQuery) {
		for (const hit of hits) {
			const previous = byId.get(hit.id);
			if (!previous || previous.score < hit.score) {
				byId.set(hit.id, hit);
			}
		}
	}
	if (byId.size === 0) {
		return [];
	}

	let records: Awaited<ReturnType<typeof loadOverviewContextSourceRecords>>;
	try {
		records = await loadOverviewContextSourceRecords({
			projectId: input.projectId,
			contextIds: [...byId.keys()],
		});
	} catch (error) {
		retrievalFailed(error, "the retrieved sources");
	}
	const recordById = new Map(records.map((record) => [record.id, record]));

	return [...byId.values()]
		.sort((a, b) => b.score - a.score)
		.flatMap((hit) => {
			const record = recordById.get(hit.id);
			// A hit without its row (another project's, an Overview restatement,
			// a page of a crawled site) cannot be cited.
			if (!record) {
				return [];
			}
			const kind = kindOfContext(record.type, hit.type);
			if (kind === "CODE_FILE" && !codeReadable) {
				return [];
			}
			const label = stripOverviewPlannedMarker(
				hit.sourcePath ??
					hit.filename ??
					hit.sourceTitle ??
					hit.sourceUrl ??
					record.type.toLowerCase(),
			);
			return [
				{
					id: "",
					reference: {
						kind,
						sourceId: record.id,
						label,
						// The content change where the row records one: a
						// bookkeeping write moves `updatedAt` too.
						sourceUpdatedAt:
							record.contentUpdatedAt ?? record.updatedAt,
					},
					text: clip(hit.content),
				},
			];
		});
}

/**
 * A version of exactly what the model is shown for a source: its kind, label
 * and text, as the prompt fences them. Equal for unchanged content, so a
 * decision on a recommendation holds across row writes that change nothing
 * the model reads.
 */
function sourceVersionOf(source: OverviewRefreshSource): string {
	return createHash("sha256")
		.update(
			JSON.stringify([
				source.reference.kind,
				source.reference.label,
				source.text,
			]),
		)
		.digest("hex");
}

function rowSources(
	state: OverviewRefreshProjectState,
	codeReadable: boolean,
): OverviewRefreshSource[] {
	const sources: OverviewRefreshSource[] = [];
	for (const story of state.roadmapItems) {
		sources.push({
			id: "",
			reference: {
				kind: story.fromPm ? "PM_RECORD" : "ROADMAP_ITEM",
				sourceId: story.id,
				label: stripOverviewPlannedMarker(story.title),
				sourceUpdatedAt: story.updatedAt,
			},
			text: clip(
				[`${story.kind}: ${story.title}`, story.description ?? ""]
					.filter(Boolean)
					.join("\n"),
			),
		});
	}
	for (const document of state.generatedDocuments) {
		sources.push({
			id: "",
			reference: {
				kind: "GENERATED_DOCUMENT",
				sourceId: document.id,
				label: stripOverviewPlannedMarker(document.title),
				sourceUpdatedAt: document.updatedAt,
			},
			text: clip(
				`${document.type}: ${document.title}\n${document.excerpt}`,
			),
		});
	}
	if (codeReadable) {
		for (const stack of state.manifestStacks) {
			sources.push({
				id: "",
				reference: {
					kind: "CODE_MANIFEST",
					sourceId: stack.id,
					label: stack.repositoryName,
					sourceUpdatedAt: stack.updatedAt,
				},
				text: clip(
					[
						`Dependencies detected in the manifests of ${stack.repositoryName}:`,
						...stack.entries.map(
							(entry) =>
								`- ${entry.name}${entry.kind ? ` (${entry.kind})` : ""}${entry.ecosystem ? ` [${entry.ecosystem}]` : ""}`,
						),
					].join("\n"),
				),
			});
		}
	}
	return sources;
}

/**
 * Gather the context of one refresh. Reads only; only ids come in, and
 * everything returned is JSON-safe.
 */
export async function gatherOverviewRefreshContext(
	input: GatherOverviewRefreshContextInput,
): Promise<OverviewRefreshContext> {
	// The project first, and alone: a project that is gone is a permanent
	// failure, and read beside availability its absence could surface as an
	// availability error instead.
	let state: OverviewRefreshProjectState;
	let availability: OverviewRefreshAvailability;
	let reviewLabels: OverviewRefreshContext["reviewLabels"];
	try {
		state = await loadOverviewRefreshProjectState(input);
		// Unread, the lists would read as "nothing pending, nothing
		// rejected": a failure fails the refresh instead.
		[availability, reviewLabels] = await Promise.all([
			readOverviewRefreshAvailability(input),
			loadOverviewRefreshReviewLabels({
				projectId: input.projectId,
				organizationId: input.organizationId,
				userId: input.userId,
			}),
		]);
	} catch (error) {
		// Matched by name: the classes live behind the query module boundary.
		if (error instanceof Error && PROJECT_GONE_ERRORS.has(error.name)) {
			throw new OverviewRefreshEngineError(
				"PROJECT_UNAVAILABLE",
				error.message,
				{ cause: error },
			);
		}
		retrievalFailed(
			error,
			"the project, its source availability and its review history",
		);
	}

	const codeReadable = availability.codebaseState === "available";
	const hasRetrievable = availability.hasDocumentSources || codeReadable;
	const retrieved = hasRetrievable ? await retrieve(input, codeReadable) : [];

	// Retrieved sources first, most relevant first; the least relevant are
	// the first to go when the budget is spent.
	const sources: OverviewRefreshSource[] = [];
	let spent = 0;
	for (const source of [...retrieved, ...rowSources(state, codeReadable)]) {
		if (spent + source.text.length > SOURCE_BUDGET_CHARS) {
			continue;
		}
		spent += source.text.length;
		sources.push({
			...source,
			id: `S${sources.length + 1}`,
			reference: {
				...source.reference,
				sourceVersion: sourceVersionOf(source),
			},
		});
	}

	const kinds = new Set(sources.map((source) => source.reference.kind));
	const sourceCategories = OVERVIEW_EVIDENCE_KINDS.filter((kind) =>
		kinds.has(kind),
	);

	logger.info("[OverviewRefresh] Context gathered", {
		projectId: input.projectId,
		mode: input.mode,
		codebaseState: availability.codebaseState,
		codeWorkInFlight: availability.codeWorkInFlight,
		documentWorkInFlight: availability.documentWorkInFlight,
		itemCount: state.items.length,
		sourceCount: sources.length,
		sourceCategories,
	});

	return {
		projectName: state.name,
		description: state.description,
		items: state.items,
		availability,
		sources,
		sourceCategories,
		reviewLabels,
	};
}
