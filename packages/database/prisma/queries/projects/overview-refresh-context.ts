/**
 * What an Overview refresh reads from the database (Fizzy #2188), apart from
 * retrieval. READS ONLY, and every value returned is JSON-safe (dates as ISO
 * strings) so a caller may hand it across a Temporal boundary unchanged.
 *
 * Tenancy. The project is read by id AND organization; every other read is
 * keyed on that project. A project that is not in the organization, trashed or
 * not active has nothing to refresh and throws
 * `OverviewRefreshProjectUnavailableError`, a permanent condition.
 *
 * Sources that restate the Overview itself are never read as context: the
 * legacy `TECH_STACK`, `FEATURES`, `GOALS` and `DESCRIPTION` context rows, and
 * the Overview items, which are passed as the thing being evaluated and never
 * as evidence for it.
 */

import {
	isOverviewItemSection,
	type OverviewClassification,
	type OverviewGoalHorizon,
	type OverviewItemOrigin,
	type OverviewItemSection,
} from "@repo/utils/project-overview";
import type { OverviewCodebaseState } from "../../../src/project-overview-rules";
import { db } from "../../client";
import {
	aggregateCodeIndexStatus,
	getProjectCodeIndexes,
} from "../project-code-index";
import { listProjectRepoIntegrations } from "../project-repository-integrations";
import { deriveCodebaseState } from "./contexts";
import { resolveGenerationDependencies } from "./generation-dependencies";
import { getProjectRagSettings } from "./rag-settings";

/**
 * Context rows that repeat the Overview's own fields (written by project
 * creation and the import), and code rows, which are not supplied documents.
 */
export const OVERVIEW_NON_DOCUMENT_CONTEXT_TYPES = [
	"TECH_STACK",
	"FEATURES",
	"GOALS",
	"DESCRIPTION",
	"CODE_FILE",
	"CODE_FILE_SUMMARY",
] as const;

/** Context rows that restate the Overview and are never a refresh source. */
export const OVERVIEW_SELF_CONTEXT_TYPES = [
	"TECH_STACK",
	"FEATURES",
	"GOALS",
	"DESCRIPTION",
] as const;

const ROADMAP_ITEM_LIMIT = 40;
const ROADMAP_DESCRIPTION_CHARS = 300;
const GENERATED_DOCUMENT_LIMIT = 5;
const GENERATED_DOCUMENT_CHARS = 3_000;
const ATLAS_ANALYSIS_LIMIT = 5;
const ATLAS_STACK_ENTRIES = 80;

/** The project is gone from the organization, trashed or not active. */
export class OverviewRefreshProjectUnavailableError extends Error {
	readonly code = "PROJECT_UNAVAILABLE" as const;
	constructor(projectId: string) {
		super(`Project ${projectId} is not available for an Overview refresh`);
		this.name = "OverviewRefreshProjectUnavailableError";
	}
}

export interface OverviewRefreshStateItem {
	id: string;
	section: OverviewItemSection;
	label: string;
	classification: OverviewClassification;
	horizon: OverviewGoalHorizon | null;
	revision: number;
	origin: OverviewItemOrigin;
}

export interface OverviewRefreshRoadmapItem {
	id: string;
	title: string;
	/** Plain text only; TipTap JSON is left out. */
	description: string | null;
	kind: string;
	/** Synced from the project's PM tool. */
	fromPm: boolean;
	updatedAt: string;
}

export interface OverviewRefreshGeneratedDocument {
	id: string;
	title: string;
	type: string;
	excerpt: string;
	updatedAt: string;
}

export interface OverviewRefreshManifestStack {
	/** The Atlas analysis id. */
	id: string;
	repositoryName: string;
	entries: Array<{ ecosystem: string; name: string; kind: string }>;
	updatedAt: string;
}

export interface OverviewRefreshProjectState {
	projectId: string;
	organizationId: string;
	name: string;
	description: string | null;
	items: OverviewRefreshStateItem[];
	roadmapItems: OverviewRefreshRoadmapItem[];
	generatedDocuments: OverviewRefreshGeneratedDocument[];
	manifestStacks: OverviewRefreshManifestStack[];
}

function plainText(value: string | null): string | null {
	if (value === null) {
		return null;
	}
	const trimmed = value.trim();
	// Rich-text bodies are stored as TipTap JSON; quoting them is noise.
	if (trimmed.length === 0 || trimmed.startsWith("{")) {
		return null;
	}
	return trimmed.slice(0, ROADMAP_DESCRIPTION_CHARS);
}

function stackEntries(value: unknown): OverviewRefreshManifestStack["entries"] {
	if (!Array.isArray(value)) {
		return [];
	}
	const entries: OverviewRefreshManifestStack["entries"] = [];
	for (const raw of value) {
		if (typeof raw !== "object" || raw === null) {
			continue;
		}
		const entry = raw as Record<string, unknown>;
		if (typeof entry.name !== "string" || entry.name.length === 0) {
			continue;
		}
		// Dev-only tooling does not describe what the product is built on.
		if (entry.dev === true) {
			continue;
		}
		entries.push({
			ecosystem:
				typeof entry.ecosystem === "string" ? entry.ecosystem : "",
			name: entry.name,
			kind: typeof entry.kind === "string" ? entry.kind : "",
		});
		if (entries.length === ATLAS_STACK_ENTRIES) {
			break;
		}
	}
	return entries;
}

/**
 * The project, its Overview items and the row-backed sources a refresh reads
 * besides retrieval: roadmap items and PM records, recent generated
 * documents, and the stack Atlas detected from repository manifests.
 */
export async function loadOverviewRefreshProjectState({
	projectId,
	organizationId,
}: {
	projectId: string;
	organizationId: string;
}): Promise<OverviewRefreshProjectState> {
	const project = await db.project.findFirst({
		where: { id: projectId, organizationId },
		select: {
			id: true,
			name: true,
			description: true,
			status: true,
			deletedAt: true,
		},
	});
	if (!project || project.deletedAt !== null || project.status !== "ACTIVE") {
		throw new OverviewRefreshProjectUnavailableError(projectId);
	}

	const [items, stories, documents, analyses] = await Promise.all([
		db.projectOverviewItem.findMany({
			where: { projectId, organizationId },
			orderBy: [{ section: "asc" }, { position: "asc" }],
			select: {
				id: true,
				section: true,
				label: true,
				classification: true,
				horizon: true,
				revision: true,
				origin: true,
			},
		}),
		db.userStory.findMany({
			where: { projectId },
			orderBy: { updatedAt: "desc" },
			take: ROADMAP_ITEM_LIMIT,
			select: {
				id: true,
				title: true,
				description: true,
				kind: true,
				externalId: true,
				updatedAt: true,
			},
		}),
		db.projectDocument.findMany({
			where: {
				projectId,
				isActive: true,
				status: { in: ["COMPLETE", "REVIEW", "IN_PROGRESS", "DRAFT"] },
			},
			orderBy: { updatedAt: "desc" },
			take: GENERATED_DOCUMENT_LIMIT,
			select: {
				id: true,
				title: true,
				type: true,
				content: true,
				updatedAt: true,
			},
		}),
		db.atlasAnalysis.findMany({
			where: { projectId },
			orderBy: { updatedAt: "desc" },
			take: ATLAS_ANALYSIS_LIMIT,
			select: {
				id: true,
				repositoryName: true,
				repositoryUrl: true,
				techStack: true,
				updatedAt: true,
			},
		}),
	]);

	return {
		projectId,
		organizationId,
		name: project.name,
		description: project.description,
		items: items.flatMap((item) =>
			isOverviewItemSection(item.section)
				? [
						{
							id: item.id,
							section: item.section,
							label: item.label,
							classification:
								item.classification as OverviewClassification,
							horizon: item.horizon as OverviewGoalHorizon | null,
							revision: item.revision,
							origin: item.origin as OverviewItemOrigin,
						},
					]
				: [],
		),
		roadmapItems: stories.map((story) => ({
			id: story.id,
			title: story.title,
			description: plainText(story.description),
			kind: String(story.kind),
			fromPm: story.externalId !== null,
			updatedAt: story.updatedAt.toISOString(),
		})),
		generatedDocuments: documents.map((document) => ({
			id: document.id,
			title: document.title,
			type: String(document.type),
			excerpt: document.content.slice(0, GENERATED_DOCUMENT_CHARS),
			updatedAt: document.updatedAt.toISOString(),
		})),
		manifestStacks: analyses.flatMap((analysis) => {
			const entries = stackEntries(analysis.techStack);
			return entries.length === 0
				? []
				: [
						{
							id: analysis.id,
							repositoryName:
								analysis.repositoryName ??
								analysis.repositoryUrl,
							entries,
							updatedAt: analysis.updatedAt.toISOString(),
						},
					];
		}),
	};
}

export interface OverviewRefreshAvailability {
	codebaseState: OverviewCodebaseState;
	codeWorkInFlight: boolean;
	documentWorkInFlight: boolean;
	hasDocumentSources: boolean;
}

/**
 * Source availability, read fresh. `getProjectContextAvailability` serves a
 * 60-second in-process cache, which would hide a repository connected a moment
 * before Refresh now; this derives the codebase state from the same signals
 * (`deriveCodebaseState` over the repositories AI code search reads, the RAG
 * settings and the aggregated index status) without the cache.
 *
 * Work in flight comes from `resolveGenerationDependencies`, outstanding arms
 * only: a failed extraction is not this refresh's business, and a chat monitor
 * is always running, so neither may hold a section in "still processing".
 */
export async function readOverviewRefreshAvailability({
	projectId,
	organizationId,
}: {
	projectId: string;
	organizationId: string;
}): Promise<OverviewRefreshAvailability> {
	const [
		repoIntegrations,
		codeIndexes,
		ragSettings,
		documentCount,
		storyCount,
		dependencies,
	] = await Promise.all([
		listProjectRepoIntegrations(projectId),
		getProjectCodeIndexes(projectId),
		getProjectRagSettings(projectId),
		db.projectContext.count({
			where: {
				projectId,
				type: { notIn: [...OVERVIEW_NON_DOCUMENT_CONTEXT_TYPES] },
			},
		}),
		db.userStory.count({ where: { projectId } }),
		resolveGenerationDependencies({
			projectId,
			organizationId,
			// A type with no prerequisite documents: only project work counts.
			documentType: "GENERAL",
		}),
	]);

	const codebaseState = deriveCodebaseState({
		integrationStatuses: repoIntegrations
			.filter((integration) => integration.includedInCodeSearch !== false)
			.map((integration) => integration.status),
		codeSearchMode: ragSettings.codeSearchMode,
		codeIndexStatus: aggregateCodeIndexStatus(codeIndexes),
	});
	const outstanding = new Map(
		dependencies.outstanding.map((entry) => [entry.category, entry.count]),
	);

	return {
		codebaseState,
		codeWorkInFlight: (outstanding.get("codebaseIndexing") ?? 0) > 0,
		documentWorkInFlight:
			(outstanding.get("sourceExtraction") ?? 0) > 0 ||
			(outstanding.get("linkedSiteCrawl") ?? 0) > 0,
		hasDocumentSources: documentCount > 0 || storyCount > 0,
	};
}

export interface OverviewContextSourceRecord {
	id: string;
	type: string;
	updatedAt: string;
	/**
	 * When the row's content last changed, where the row records it (the
	 * synced-file path). `updatedAt` also moves on bookkeeping writes.
	 */
	contentUpdatedAt: string | null;
}

/**
 * The type and last changes of retrieved context rows, so a reference to one
 * carries `sourceUpdatedAt`. Rows of another project, and rows that restate
 * the Overview, are left out: a retrieved hit without a record here cannot be
 * cited.
 */
export async function loadOverviewContextSourceRecords({
	projectId,
	contextIds,
}: {
	projectId: string;
	contextIds: string[];
}): Promise<OverviewContextSourceRecord[]> {
	if (contextIds.length === 0) {
		return [];
	}
	const rows = await db.projectContext.findMany({
		where: {
			projectId,
			id: { in: contextIds },
			type: { notIn: [...OVERVIEW_SELF_CONTEXT_TYPES] },
		},
		select: {
			id: true,
			type: true,
			updatedAt: true,
			contentUpdatedAt: true,
		},
	});
	return rows.map((row) => ({
		id: row.id,
		type: String(row.type),
		updatedAt: row.updatedAt.toISOString(),
		contentUpdatedAt: row.contentUpdatedAt?.toISOString() ?? null,
	}));
}
