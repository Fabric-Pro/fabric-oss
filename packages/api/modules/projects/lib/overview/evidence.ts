import { db, type OverviewEvidenceReference } from "@repo/database";
import { hasPermission, type Permission, Permissions } from "@repo/permissions";
import type { OverviewEvidenceKind } from "@repo/utils/project-overview";
import type { EffectiveProjectAccess } from "../../../../lib/effective-project-permissions";
import { withheldParlumeTranscriptIds } from "../parlume-transcript-access";

/**
 * Overview evidence, resolved for one caller (Fizzy #2188).
 *
 * A stored evidence reference names a source by kind and id. Before it is
 * shown, each one is resolved through that source's own access rule for THIS
 * caller, and it is open only when both hold:
 *
 *  - the caller holds the permission the source's own surface asks for
 *    (`EVIDENCE_PERMISSION` below), and
 *  - the source still exists in this project (row-backed kinds).
 *
 * A reference the caller may not open comes back as its category (the
 * evidence kind) alone: no id, no label, no time. It is not even looked up,
 * so whether it still exists is not disclosed either. A reference the caller
 * may open whose source is gone comes back as unavailable, again with no
 * label. Fail closed: anything not positively resolved is restricted.
 *
 * Transcripts follow the Parlume rule on top: only the meeting's verified
 * attendees read what it said, whatever their role, so a transcript the
 * caller was not in is restricted for them, even once its context is deleted,
 * as the meeting keeps the transcript's id. The rule is applied to every
 * project context a reference names, whatever kind the reference claims.
 *
 * Code (a file, or the stack detected from the repository's manifests) needs
 * repository read access, which Viewers and Commenters lack. Code references
 * are not row-backed: the label stored with them (a path, a manifest name) is
 * what a repository reader is shown.
 *
 * Batched: one query per row-backed source table, and one for the withheld
 * transcripts, whatever the number of references.
 */

const EVIDENCE_PERMISSION = {
	CONTEXT_SOURCE: Permissions.CONTEXT_READ,
	GENERATED_DOCUMENT: Permissions.DOCUMENT_READ,
	ROADMAP_ITEM: Permissions.STORY_READ,
	PM_RECORD: Permissions.STORY_READ,
	TRANSCRIPT: Permissions.CONTEXT_READ,
	CODE_FILE: Permissions.REPOSITORY_READ,
	CODE_MANIFEST: Permissions.REPOSITORY_READ,
} as const satisfies Record<OverviewEvidenceKind, Permission>;

/** Project context types that hold code: repository read access only. */
const CODE_CONTEXT_TYPES: ReadonlySet<string> = new Set([
	"CODE_FILE",
	"CODE_FILE_SUMMARY",
]);

/** One evidence reference as a caller sees it. */
export type ResolvedOverviewEvidence =
	| {
			kind: OverviewEvidenceKind;
			access: "open";
			sourceId: string;
			label: string;
			/** ISO 8601: when the source last changed, as stored. */
			sourceUpdatedAt: string;
			/**
			 * The project context's own type (LINK, FILE, MEETING_TRANSCRIPT…),
			 * for a context source or transcript only: which page, if any,
			 * shows it depends on it.
			 */
			contextType?: string;
	  }
	/** The caller may not open it: the category alone. */
	| { kind: OverviewEvidenceKind; access: "restricted" }
	/** The caller may open this kind, but the source is gone. */
	| { kind: OverviewEvidenceKind; access: "unavailable" };

export interface OverviewEvidenceViewer {
	projectId: string;
	userId: string;
	/** The caller's resolved access to the project. */
	access: EffectiveProjectAccess;
}

/** The caller is tied to the project: they may learn that it exists. */
export function seesProject(
	access: EffectiveProjectAccess | null,
): access is EffectiveProjectAccess {
	return (
		access !== null &&
		access.source !== "none" &&
		access.isVisible !== false &&
		!access.organizationDeleted
	);
}

function mayOpenKind(
	access: EffectiveProjectAccess,
	kind: OverviewEvidenceKind,
): boolean {
	if (!seesProject(access)) {
		return false;
	}
	return (
		access.source === "owner" ||
		hasPermission(access.permissions, EVIDENCE_PERMISSION[kind])
	);
}

function isContextKind(kind: OverviewEvidenceKind): boolean {
	return kind === "CONTEXT_SOURCE" || kind === "TRANSCRIPT";
}

function isStoryKind(kind: OverviewEvidenceKind): boolean {
	return kind === "ROADMAP_ITEM" || kind === "PM_RECORD";
}

function contextTitle(row: {
	sourceTitle: string | null;
	originalFilename: string | null;
	sourcePath: string | null;
}): string | null {
	return row.sourceTitle ?? row.originalFilename ?? row.sourcePath ?? null;
}

/**
 * Resolve every list of evidence references for one caller, in order. Each
 * input list maps to one output list of the same length.
 */
export async function resolveOverviewEvidence(
	viewer: OverviewEvidenceViewer,
	lists: ReadonlyArray<readonly OverviewEvidenceReference[]>,
): Promise<ResolvedOverviewEvidence[][]> {
	const { projectId, userId, access } = viewer;
	const openable = (reference: OverviewEvidenceReference) =>
		mayOpenKind(access, reference.kind);

	const contextIds = new Set<string>();
	const documentIds = new Set<string>();
	const storyIds = new Set<string>();
	for (const list of lists) {
		for (const reference of list) {
			if (!openable(reference)) {
				continue;
			}
			if (isContextKind(reference.kind)) {
				contextIds.add(reference.sourceId);
			} else if (reference.kind === "GENERATED_DOCUMENT") {
				documentIds.add(reference.sourceId);
			} else if (isStoryKind(reference.kind)) {
				storyIds.add(reference.sourceId);
			}
		}
	}

	const [contexts, documents, stories, withheldTranscripts] =
		await Promise.all([
			contextIds.size > 0
				? db.projectContext.findMany({
						where: { id: { in: [...contextIds] }, projectId },
						select: {
							id: true,
							type: true,
							sourceTitle: true,
							originalFilename: true,
							sourcePath: true,
						},
					})
				: [],
			documentIds.size > 0
				? db.projectDocument.findMany({
						where: { id: { in: [...documentIds] }, projectId },
						select: { id: true, title: true },
					})
				: [],
			storyIds.size > 0
				? db.userStory.findMany({
						where: { id: { in: [...storyIds] }, projectId },
						select: { id: true, identifier: true, title: true },
					})
				: [],
			contextIds.size > 0
				? withheldParlumeTranscriptIds({ projectId, userId })
				: new Set<string>(),
		]);

	const contextById = new Map(contexts.map((row) => [row.id, row]));
	const documentById = new Map(documents.map((row) => [row.id, row]));
	const storyById = new Map(stories.map((row) => [row.id, row]));
	const mayReadCode = mayOpenKind(access, "CODE_FILE");

	const resolveOne = (
		reference: OverviewEvidenceReference,
	): ResolvedOverviewEvidence => {
		const { kind } = reference;
		if (!openable(reference)) {
			return { kind, access: "restricted" };
		}
		const open = (
			label: string,
			contextType?: string,
		): ResolvedOverviewEvidence => ({
			kind,
			access: "open",
			sourceId: reference.sourceId,
			label,
			sourceUpdatedAt: reference.sourceUpdatedAt,
			...(contextType === undefined ? {} : { contextType }),
		});
		if (isContextKind(kind)) {
			// Before the row: a meeting keeps its transcript id after the
			// context is deleted, so what it said stays withheld.
			if (withheldTranscripts.has(reference.sourceId)) {
				return { kind, access: "restricted" };
			}
			const row = contextById.get(reference.sourceId);
			if (!row) {
				return { kind, access: "unavailable" };
			}
			if (CODE_CONTEXT_TYPES.has(row.type) && !mayReadCode) {
				return { kind, access: "restricted" };
			}
			return open(contextTitle(row) ?? reference.label, row.type);
		}
		if (kind === "GENERATED_DOCUMENT") {
			const row = documentById.get(reference.sourceId);
			return row ? open(row.title) : { kind, access: "unavailable" };
		}
		if (isStoryKind(kind)) {
			const row = storyById.get(reference.sourceId);
			return row
				? open(`${row.identifier} ${row.title}`)
				: { kind, access: "unavailable" };
		}
		// CODE_FILE, CODE_MANIFEST: the permission is the whole rule.
		return open(reference.label);
	};

	return lists.map((list) => list.map(resolveOne));
}
