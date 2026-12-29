/**
 * Database queries for ProjectDocument model
 * Handles document CRUD operations with version tracking
 */

import { createHash } from "node:crypto";
import { contentIdentity } from "@repo/utils/content-identity";
import {
	isAiRefreshAuthor,
	resolveDocumentVersionAuthor,
} from "@repo/utils/document-version-author";
import {
	documentVersionMaker,
	restoredVersionDescription,
} from "@repo/utils/document-version-change";
import { countDocumentWords } from "@repo/utils/document-word-count";
import {
	isGenerationRunStillWriting,
	isRunGuardedDocumentType,
} from "@repo/utils/generation-run-guard";
import { normalizeForComparison } from "@repo/utils/normalize-for-comparison";
import {
	db,
	Prisma,
	type ProjectDocument,
	type ProjectDocumentStatus,
	type ProjectDocumentType,
} from "../../client";
import { deleteFinishedTurnsOfConversations } from "../conversation-turns";

/**
 * Freshly compute the content hash the document editor's decision-precheck
 * banner compares against.
 *
 * MUST stay byte-for-byte identical to `@repo/rag`'s `generateContentHash`
 * (sha256, first 16 hex chars): the pre-check activity stores
 * `decisionPrecheck.checkedContentHash` with that function, and the banner only
 * shows while `checkedContentHash === currentContentHash`. Recomputing it from
 * the live content on every read — rather than reading the embed-owned
 * `ProjectDocument.contentHash` column — is what decouples the warning from the
 * embed pipeline, so it no longer disappears when the separate (later,
 * best-effort) embed step fails, is skipped, or has not run yet. `@repo/database`
 * cannot import `@repo/rag` (that package depends on this one), so the one-line
 * hash is duplicated here deliberately.
 */
export function computeDocumentContentHash(content: string): string {
	return createHash("sha256").update(content).digest("hex").substring(0, 16);
}

/**
 * Thrown when a caller tries to change an INTEGRATION_CONTRACT's status
 * through the generic document update. Contract status is owned by the
 * Discovery run (plan Slice 4): `projects.discovery.markContractComplete`
 * completes the run in the same transaction, so a generic COMPLETE would
 * satisfy the readiness gate while the run stayed active. Enforced here so
 * every caller (oRPC, v1 REST, MCP) is covered.
 */
export class IntegrationContractStatusManagedError extends Error {
	readonly code = "INTEGRATION_CONTRACT_STATUS_MANAGED" as const;
	constructor() {
		super(
			"Integration contract status is managed by the discovery run. Use Mark contract complete (projects.discovery.markContractComplete).",
		);
		this.name = "IntegrationContractStatusManagedError";
	}
}

// Lives in `@repo/utils` so the generation activity counts with it too.
export { countDocumentWords };

/**
 * Sanitize content for PostgreSQL UTF8 encoding
 * Removes null bytes (0x00) which are not valid in PostgreSQL UTF8 strings
 *
 * Exported because every path that writes document content needs it, including
 * ones outside this module. A second copy elsewhere is a copy that can drift.
 */
export function sanitizeContent(content: string): string {
	// Remove null bytes that may come from AI streaming or other sources
	// biome-ignore lint/suspicious/noControlCharactersInRegex: intentionally matching null bytes
	return content.replace(/\x00/g, "");
}

/**
 * Create a new document
 *
 * TENANT ISOLATION: userId and organizationId are required for proper tenant filtering.
 * These columns enable RLS policies and application-level filtering.
 *
 * `organizationId` is read from the PARENT PROJECT rather than taken from the
 * caller, and the caller's value is ignored. A document's tenant is not a fact
 * about whoever happened to create it — it is a denormalized copy of its
 * project's, and a copy that can disagree with its source eventually will.
 *
 * It did. A session whose organization failed to resolve passed `undefined`
 * here, the row was written with a null organization inside an org-owned
 * project, and `loadDocumentForAutoRefresh` — which compares the two tenants
 * exclusively — then answered NOT_FOUND for a document the list had just
 * rendered. The member saw a control that could not work (Fizzy #2210).
 *
 * The same reasoning as `setDocumentAutoRefreshProcedure`, which already copies
 * its tenant columns from the parent document for this reason. Deriving from
 * the project grants no access: every caller has already cleared a project
 * permission check, and this only labels the row to match what it belongs to.
 */
export async function createDocument(data: {
	projectId: string;
	type: ProjectDocumentType;
	title: string;
	content: string;
	status?: ProjectDocumentStatus;
	lastEditedBy?: string;
	userId: string;
}) {
	const sanitizedContent = sanitizeContent(data.content);

	// Use transaction to ensure document + initial version are created atomically
	const document = await db.$transaction(async (tx) => {
		// Read inside the transaction so the tenant cannot be read from a
		// project that is deleted before the document lands.
		const project = await tx.project.findUnique({
			where: { id: data.projectId },
			select: { organizationId: true },
		});

		if (!project) {
			throw new Error(
				`Cannot create a document in project ${data.projectId}: project not found`,
			);
		}

		const organizationId = project.organizationId;

		const doc = await tx.projectDocument.create({
			data: {
				projectId: data.projectId,
				type: data.type,
				title: data.title,
				content: sanitizedContent,
				status: data.status || "DRAFT",
				version: 1,
				wordCount: countDocumentWords(sanitizedContent),
				lastEditedBy: data.lastEditedBy,
				userId: data.userId,
				organizationId,
			},
		});

		// Create initial version record for version history
		if (sanitizedContent.trim().length > 0) {
			await tx.documentVersion.create({
				data: {
					documentId: doc.id,
					version: 1,
					content: sanitizedContent,
					changeDescription: "Initial version",
					changedBy: data.lastEditedBy,
					userId: data.userId,
					// Same source as the document itself — a version snapshot
					// must never be filed under a tenant its document is not in.
					organizationId,
				},
			});
		}

		return doc;
	});

	return document;
}

/**
 * Adopt a tenant-less document into its project's organization.
 *
 * A document's organization is a denormalized copy of its project's. Before
 * `createDocument` derived that copy from the project, a session whose own
 * organization failed to resolve wrote `null` here, inside an org-owned
 * project. The document then existed for every project-scoped query and did
 * NOT exist for `loadDocumentForAutoRefresh`, which compares the two tenants
 * exclusively — so the UI rendered an auto-refresh control that answered
 * NOT_FOUND when a member touched it (Fizzy #2210).
 *
 * Healing on access rather than by migration is deliberate: the rows are found
 * exactly when someone needs them to work, and the repair ships with the code
 * instead of requiring a production database session.
 *
 * ── The two directions are NOT symmetric ─────────────────────────────────────
 * This only ever fills a null. It never rewrites an organization the document
 * already has, and never clears one. A heal that could overwrite a populated
 * tenant would be a cross-tenant write dressed up as a repair — the precise
 * thing the gate above it exists to prevent. The `organizationId: null` in the
 * WHERE clause makes that structural rather than a matter of reading the code
 * correctly: it is a compare-and-set, so a row that gained an organization
 * between the read and the write is left alone.
 *
 * Grants no access. The caller has already cleared its own permission check;
 * this only labels the row to match the project it has always belonged to.
 *
 * @returns the organization the document now carries, or null if it has none
 * to inherit (a genuinely personal-tenant project).
 */
export async function adoptDocumentIntoProjectTenant(document: {
	id: string;
	projectId: string;
	organizationId: string | null;
}): Promise<string | null> {
	if (document.organizationId !== null) {
		return document.organizationId;
	}

	const project = await db.project.findUnique({
		where: { id: document.projectId },
		select: { organizationId: true },
	});

	// Nothing to inherit. Leave the row as it is rather than inventing a tenant.
	if (!project?.organizationId) {
		return null;
	}

	const organizationId = project.organizationId;

	await db.$transaction([
		db.projectDocument.updateMany({
			where: { id: document.id, organizationId: null },
			data: { organizationId },
		}),
		// The version snapshots were written by the same call with the same
		// null. Leaving them behind would file a document's own history under a
		// different tenant from the document.
		db.documentVersion.updateMany({
			where: { documentId: document.id, organizationId: null },
			data: { organizationId },
		}),
	]);

	return organizationId;
}

/**
 * After project authorization, check ownership and the restore guard without
 * reading the live body, hashing it, or loading the ten latest versions.
 */
export function getDocumentVersionTarget(
	projectId: string,
	documentId: string,
) {
	return db.projectDocument.findUnique({
		where: { id: documentId, projectId },
		select: { projectId: true, type: true, status: true },
	});
}

/**
 * Get document by ID
 *
 * Returns `currentContentHash`, a hash freshly computed from the live content,
 * so the editor's decision-precheck banner can gate staleness on the judged
 * content rather than on the embed-owned `contentHash` column (which stays null
 * until — and is absent/stale whenever — the separate embed step succeeds).
 */
export async function getDocumentById(
	documentId: string,
	{ includeVersions = true }: { includeVersions?: boolean } = {},
) {
	const document = await db.projectDocument.findUnique({
		where: { id: documentId },
		// The Proposal artifact's run token and attempt (Fizzy #2801) guard
		// the worker's writes and mean nothing to a reader; every caller of
		// this read hands the row out. `liveContent` stays: the document page
		// renders it while a run streams.
		omit: { liveRunId: true, liveAttempt: true },
		include: {
			project: {
				select: {
					id: true,
					name: true,
					userId: true,
					organizationId: true,
				},
			},
			versions: includeVersions && {
				orderBy: { version: "desc" },
				take: 10, // Last 10 versions
			},
		},
	});

	if (!document) {
		return null;
	}

	return {
		...document,
		// The editor loads history separately when the user opens it.
		versions: document.versions ?? [],
		currentContentHash: computeDocumentContentHash(document.content),
	};
}

/**
 * Clear the async decision pre-check result on a document.
 *
 * Called when the author acknowledges ("Keep anyway") the contradiction
 * warning: the override is logged to the audit ledger and the finding is
 * cleared so the editor stops surfacing it. Sets the nullable `Json?` column to
 * SQL NULL via `Prisma.DbNull` (a bare `null` is not a valid nullable-JSON
 * write in Prisma).
 */
export async function clearProjectDocumentDecisionPrecheck(
	documentId: string,
): Promise<void> {
	await db.projectDocument.update({
		where: { id: documentId },
		data: { decisionPrecheck: Prisma.DbNull },
	});
}

/**
 * List documents for a project
 */
export async function listDocuments(options: {
	projectId: string;
	type?: ProjectDocumentType;
	status?: ProjectDocumentStatus;
	/** Case-insensitive substring of the title. */
	search?: string;
	limit?: number;
	offset?: number;
}) {
	const { projectId, type, status, search, limit = 50, offset = 0 } = options;

	const where: Prisma.ProjectDocumentWhereInput = {
		projectId,
		...(type ? { type } : {}),
		...(status ? { status } : {}),
		...(search ? { title: { contains: search, mode: "insensitive" } } : {}),
	};

	const [documents, total] = await Promise.all([
		db.projectDocument.findMany({
			where,
			// A run's live preview is for the document page alone; a list has no
			// use for a second copy of a body that is still being written.
			omit: { liveContent: true },
			include: {
				_count: {
					select: {
						versions: true,
					},
				},
			},
			orderBy: { updatedAt: "desc" },
			take: limit,
			skip: offset,
		}),
		db.projectDocument.count({ where }),
	]);

	return {
		documents,
		total,
		hasMore: offset + limit < total,
	};
}

/**
 * The context-relative deep link to a document. No leading slash and no org
 * segment — the notification inbox prepends the recipient's own base.
 *
 * Lives here, next to the document queries, for the same reason `fabric-url.ts`
 * does: @repo/temporal cannot import @repo/api, so a link builder private to an
 * API procedure is unreachable from the refresh activity that also needs it.
 * Both sides already import from @repo/database.
 */
export function buildDocumentLink(args: {
	projectId: string;
	documentId: string;
}): string {
	return `projects/${args.projectId}/documents/${args.documentId}`;
}

/**
 * Thrown when `updateDocument` is given a base (`expectedVersion`,
 * `expectedContentHash`, or both) that no longer matches the document. It
 * means the caller lost a race — someone saved while the caller was preparing
 * its write — and the caller's content is stale.
 *
 * `reason` says which half moved: `"version"`, or `"content"` when the body
 * changed while the version stayed (a run's final save writes its body at the
 * old version) or came back to it (a rejected regeneration rewinds it).
 *
 * Only reachable when a base is supplied, so a caller without one never sees
 * it.
 */
export class DocumentVersionConflictError extends Error {
	constructor(
		readonly documentId: string,
		readonly expectedVersion: number,
		readonly actualVersion: number,
		readonly reason: "version" | "content" = "version",
	) {
		super(
			reason === "content"
				? `Document ${documentId} body changed at version ${actualVersion} while the update was being prepared.`
				: `Document ${documentId} moved from version ${expectedVersion} to ${actualVersion} while the update was being prepared.`,
		);
		this.name = "DocumentVersionConflictError";
	}
}

/**
 * Thrown when a write to a run-guarded document (a Proposal) carries content
 * or a status while a generation run holds it (status QUEUED or GENERATING),
 * whether that was true at the write's read or became true before it landed.
 * `updateDocument`, `restoreDocumentVersion` and `rejectDocumentRegeneration`
 * refuse by default; only the editor's plain content save may write over a
 * run, only one that has stalled, and that save ends the run. The run owns the
 * body until it finishes (Fizzy #2946), so nothing was written.
 */
export class DocumentGenerationInProgressError extends Error {
	constructor(readonly documentId: string) {
		super(
			`Document ${documentId} is being written by a generation run; the update was not applied.`,
		);
		this.name = "DocumentGenerationInProgressError";
	}
}

/**
 * Thrown by `rejectDocumentRegeneration` when the document is no longer the
 * body the caller reviewed: a newer run, a restore or a colleague's save
 * moved its version or changed its body after the review opened (Fizzy
 * #2946). Rewinding then would revert that newer write and delete its
 * version row instead of the reviewed run's, so nothing was written.
 */
export class DocumentRegenerationReviewStaleError extends Error {
	constructor(
		readonly documentId: string,
		readonly reviewedVersion: number,
		readonly actualVersion: number,
	) {
		super(
			`Document ${documentId} is no longer the reviewed regeneration (reviewed version ${reviewedVersion}, now ${actualVersion}); nothing was reverted.`,
		);
		this.name = "DocumentRegenerationReviewStaleError";
	}
}

/** The statuses in which a generation run holds a document's body. */
const GENERATION_RUN_STATUSES: ProjectDocumentStatus[] = [
	"QUEUED",
	"GENERATING",
];

/**
 * Update document and create version
 *
 * TENANT ISOLATION: userId and organizationId are required for proper tenant filtering
 * on the DocumentVersion child record.
 */
export async function updateDocument(
	documentId: string,
	data: {
		title?: string;
		content?: string;
		status?: ProjectDocumentStatus;
		lastEditedBy?: string;
		changeDescription?: string;
		userId: string;
		organizationId?: string;
		/**
		 * When true, content is updated without incrementing the version number
		 * or creating a version snapshot. Used when reverting a rejected regeneration
		 * where the Temporal workflow already saved the new content to the DB but
		 * the user chose to keep the old content.
		 */
		skipVersionBump?: boolean;
		/**
		 * Optimistic-concurrency guard. When supplied, the write is abandoned with
		 * `DocumentVersionConflictError` if the document is no longer at this
		 * version.
		 *
		 * The unattended auto-refresh needs this: a refresh reads the document,
		 * spends MINUTES in a model call, then writes. Someone can open the
		 * editor and save in that window, and without the guard the refresh
		 * would silently overwrite them. Nobody is watching, so there is no one
		 * to notice.
		 *
		 * The writers that splice Glossy visual slots from a read (Update using
		 * context, the MCP and v1 document updates, the in-editor assistant
		 * accept) pass the version of that read whenever a slot is involved, so
		 * a slot added or deleted in between is neither lost nor resurrected.
		 * Saves from a collaborative editor room send it with
		 * `expectedContentHash` (below). Slot-free writes from the other
		 * surfaces omit it and are unchanged.
		 */
		expectedVersion?: number;
		/**
		 * The body half of the base (Fizzy #2946): `contentIdentity` of the
		 * stored body the caller's content descends from, as
		 * `projects.documents.get` and `projects.documents.update` return it.
		 * When supplied, the write is abandoned with
		 * `DocumentVersionConflictError` (reason `"content"`) unless the stored
		 * body still has this identity, and the update's WHERE carries the
		 * body it was checked against, so a write landing in between is
		 * refused by the database rather than overwritten.
		 *
		 * The version alone does not name a body: a Proposal run's final save
		 * writes the new body at the old version (the version moves at its
		 * next step), and a rejected regeneration rewinds the version. A save
		 * from a collaborative editor room sends both halves, from the room's
		 * stamp. Given alone, the write is conditioned on the version read
		 * here and the checked body. The `skipVersionBump` path is guarded
		 * the same way.
		 */
		expectedContentHash?: string;
		/**
		 * The one exemption from the live-run refusal (below), for the
		 * editor's plain content save through `projects.documents.update`:
		 * a run the server still lists as generating but that stopped
		 * writing must not block the person typing. Honoured only over a
		 * stalled run, judged here on the row this write reads by the rule
		 * the editor uses (`isGenerationRunStillWriting`): a QUEUED run, or
		 * a GENERATING one that wrote within the silence ceiling, refuses
		 * the write as for any caller, since nothing tells the editor's save
		 * apart from any other caller's. It exempts only a write of that
		 * shape. A write that also carries a status, or a `skipVersionBump`
		 * rewind, is refused under a run all the same.
		 *
		 * A save accepted over a stalled run ends that run in the same
		 * guarded write: the document is completed and the run's token, its
		 * claimed attempt and its live preview are cleared, so every later
		 * write the run guards by its token matches nothing. Without that
		 * the save's own write would make the row look live again, and the
		 * next autosave would be refused until the watchdog failed the run.
		 */
		allowDuringLiveRun?: "editor-content-save";
		/**
		 * Work that must commit or roll back with this write (Fizzy #2946):
		 * the accept of a finding-driven revision records the finding as
		 * Resolved, with its audit row, in the same transaction as the body
		 * it saved. Runs inside the guarded write's transaction, after the
		 * row is written, with the saved row (its content as sanitized and
		 * stored). A throw rolls the whole write back and propagates.
		 *
		 * Only for a write that names its whole base (`expectedVersion` and
		 * `expectedContentHash`) and is not a `skipVersionBump` rewind; any
		 * other call with it throws before anything is read. Runs whether or
		 * not the body changed.
		 */
		inTransaction?: (
			tx: Prisma.TransactionClient,
			saved: ProjectDocument,
		) => Promise<void>;
	},
) {
	const inTransaction = data.inTransaction;
	if (
		inTransaction &&
		(data.expectedVersion === undefined ||
			data.expectedContentHash === undefined ||
			data.skipVersionBump === true)
	) {
		// The callback's work belongs to the body the caller checked, which
		// only a write guarded on its whole base is sure to replace.
		throw new TypeError(
			"inTransaction requires expectedVersion and expectedContentHash, and no skipVersionBump",
		);
	}

	// Get current document
	const currentDoc = await db.projectDocument.findUnique({
		where: { id: documentId },
	});

	if (!currentDoc) {
		throw new Error("Document not found");
	}

	// A Proposal's body and status belong to its generation run while the
	// run is queued or writing (Fizzy #2946), and the run saves its body at
	// the old version, so a version guard alone cannot see it. Any write
	// carrying content or a status is refused under a run by default, here at
	// the read and again in the update's WHERE, so a run queued between a
	// caller's own read and this write is refused by the database too. The
	// default needs no caller to remember it; the editor's plain content save
	// is the one exemption, and only over a run that has stalled: the server
	// cannot tell the editor's save from any other caller's, so the rule the
	// editor stops treating a run as writing by is judged here on the row
	// itself. A title-only write touches neither, so it stays allowed and
	// unconditioned. Decided by the row's type, never by a rollout flag: a
	// run keeps writing when a flag is turned off mid-run.
	const runGuarded = isRunGuardedDocumentType(currentDoc.type);
	const editorSaveExempt =
		data.allowDuringLiveRun === "editor-content-save" &&
		data.status === undefined &&
		data.skipVersionBump !== true &&
		!isGenerationRunStillWriting(currentDoc);
	const refuseUnderRun =
		runGuarded &&
		(data.content !== undefined || data.status !== undefined) &&
		!editorSaveExempt;
	// The editor's save over a run the row still lists, which has stalled. A
	// run that writes again between this read and the write is live once
	// more, so the write is conditioned on the row's last write as read here
	// and loses to it.
	const overStalledRun =
		runGuarded &&
		editorSaveExempt &&
		GENERATION_RUN_STATUSES.includes(currentDoc.status);
	// Such a save ends the run, in the same conditioned write (Fizzy #2946).
	// Left GENERATING, the row this save writes would look live again for
	// the whole silence ceiling, and the editor's next save would be refused.
	// The shape is the one a run's own successful finish leaves: COMPLETE at
	// full progress, no error, no live preview. The run's token and claimed
	// attempt go as well, so a coordinated run that wakes finds its token
	// gone and every write it guards by it (live sections, the final save,
	// its version, its status) matches nothing. The write moves `updatedAt`
	// whether or not the body changed, so it ends the run either way.
	const endsStalledRun = overStalledRun
		? {
				status: "COMPLETE" as const,
				generationProgress: 100,
				generationCompletedAt: new Date(),
				generationError: null,
				liveRunId: null,
				liveAttempt: null,
				liveContent: null,
			}
		: {};

	if (refuseUnderRun && GENERATION_RUN_STATUSES.includes(currentDoc.status)) {
		throw new DocumentGenerationInProgressError(documentId);
	}

	if (
		data.expectedVersion !== undefined &&
		currentDoc.version !== data.expectedVersion
	) {
		throw new DocumentVersionConflictError(
			documentId,
			data.expectedVersion,
			currentDoc.version,
		);
	}
	if (
		data.expectedContentHash !== undefined &&
		contentIdentity(currentDoc.content) !== data.expectedContentHash
	) {
		throw new DocumentVersionConflictError(
			documentId,
			data.expectedVersion ?? currentDoc.version,
			currentDoc.version,
			"content",
		);
	}

	// A caller that named a base needs its write to LOSE rather than clobber
	// if someone else got there first. The checks above read and only then
	// write, leaving a window in between, so the guarded writes below repeat
	// them in the update's WHERE and let the database arbitrate: the version
	// read here and, when the caller named a body, the body that was just
	// checked against its identity. A version-only caller (the auto-refresh,
	// the visual-slot splices) keeps exactly the condition it had.
	// A write refused under a live run gets the same treatment, with the
	// status in the WHERE as well; the editor's save over a stalled run, with
	// the row's last write (`updatedAt`) instead.
	const guarded =
		data.expectedVersion !== undefined ||
		data.expectedContentHash !== undefined ||
		refuseUnderRun ||
		overStalledRun;
	const guardedWhere = {
		id: documentId,
		version: currentDoc.version,
		...(data.expectedContentHash !== undefined
			? { content: currentDoc.content }
			: {}),
		...(refuseUnderRun
			? { status: { notIn: GENERATION_RUN_STATUSES } }
			: {}),
		...(overStalledRun ? { updatedAt: currentDoc.updatedAt } : {}),
	};
	// The guarded UPDATE matched nothing: someone wrote between the read and
	// this update. Say which half moved, so a log can tell a version step from
	// a body written at the same version, and say so when a generation run
	// took the document in between for a write refused under one, or a
	// stalled run wrote again under the editor's save.
	const conflictAfterLostRace = async (tx: Prisma.TransactionClient) => {
		const actual = await tx.projectDocument.findUnique({
			where: { id: documentId },
			select: { version: true, status: true },
		});
		if (
			(refuseUnderRun || overStalledRun) &&
			actual &&
			GENERATION_RUN_STATUSES.includes(actual.status)
		) {
			return new DocumentGenerationInProgressError(documentId);
		}
		const actualVersion = actual?.version ?? -1;
		return new DocumentVersionConflictError(
			documentId,
			currentDoc.version,
			actualVersion,
			actualVersion === currentDoc.version ? "content" : "version",
		);
	};

	// Integration-contract status is owned by the Discovery run. A changed
	// status is refused; an unchanged one is not written at all, so a generic
	// save that raced a concurrent `markContractComplete` cannot put REVIEW
	// back over COMPLETE (review sprint3 rounds 2–3).
	const isContract = currentDoc.type === "INTEGRATION_CONTRACT";
	if (
		isContract &&
		data.status !== undefined &&
		data.status !== currentDoc.status
	) {
		throw new IntegrationContractStatusManagedError();
	}
	const nextStatus = isContract ? undefined : data.status;

	// Sanitize content if provided (use !== undefined so empty string is treated as intentional)
	const sanitizedContent =
		data.content !== undefined ? sanitizeContent(data.content) : undefined;

	// Use normalized comparison to detect real changes.
	// The HTML→Markdown roundtrip (TipTap → Turndown) introduces trivial
	// differences (trailing whitespace, extra newlines) that are NOT real edits.
	const contentActuallyChanged =
		sanitizedContent !== undefined &&
		normalizeForComparison(sanitizedContent) !==
			normalizeForComparison(currentDoc.content);

	// When skipVersionBump is set (e.g., reverting rejected regeneration),
	// update content directly without version history changes
	if (
		data.skipVersionBump &&
		contentActuallyChanged &&
		sanitizedContent !== undefined
	) {
		const revertWrite = {
			...(data.title ? { title: data.title } : {}),
			content: sanitizedContent,
			wordCount: countDocumentWords(sanitizedContent),
			// Version stays the same — this is a revert, not an edit
			...(nextStatus ? { status: nextStatus } : {}),
			...(data.lastEditedBy ? { lastEditedBy: data.lastEditedBy } : {}),
		};
		// A revert that named a base, or that is refused under a live run,
		// writes over the body it read, or over nothing: the Reject fallback
		// restores the body from before a run, and a server write that landed
		// since must not be replaced by it.
		if (guarded) {
			return await db.$transaction(async (tx) => {
				const { count } = await tx.projectDocument.updateMany({
					where: guardedWhere,
					data: revertWrite,
				});
				if (count !== 1) {
					throw await conflictAfterLostRace(tx);
				}
				return await tx.projectDocument.findUniqueOrThrow({
					where: { id: documentId },
				});
			});
		}
		return await db.projectDocument.update({
			where: { id: documentId },
			data: revertWrite,
		});
	}

	// The snapshot row holds the content that was live AT `currentDoc.version` —
	// so its author is whoever wrote THAT content, not whoever is superseding it
	// now.
	//
	// This used to copy the incoming writer onto it, which was harmless while
	// every writer was a person and nothing rendered the name. It stopped being
	// harmless the moment an AI became a writer and version history started
	// showing authors: the row containing a human's text would be labelled with
	// the agent, and — worse — the next human edit would snapshot the AGENT's
	// rewrite under that human's name. The ledger inverted exactly where it
	// mattered most: after "the AI corrupted our document", the history would say
	// a person did it.
	//
	// `changeDescription` stays as-is: it describes the change that superseded
	// this row, which is what the version-history UI renders beside it and what
	// every existing row already means.
	const versionSnapshot = {
		documentId,
		version: currentDoc.version,
		content: currentDoc.content,
		changeDescription: data.changeDescription,
		changedBy: currentDoc.lastEditedBy,
		userId: data.userId,
		organizationId: data.organizationId,
	};

	// Only bump version/content if content truly changed.
	const documentWrite = {
		...(data.title ? { title: data.title } : {}),
		...(contentActuallyChanged
			? {
					content: sanitizedContent,
					wordCount: countDocumentWords(sanitizedContent),
					version: currentDoc.version + 1,
				}
			: {}),
		...(nextStatus ? { status: nextStatus } : {}),
		...(data.lastEditedBy ? { lastEditedBy: data.lastEditedBy } : {}),
		...endsStalledRun,
	};

	// Guarded path — the caller supplied a base (`expectedVersion`,
	// `expectedContentHash`, or both), the write is refused under a live run,
	// or it is the editor's save over a stalled one, so it needs the write to
	// LOSE rather than clobber if someone else got there first.
	//
	// The equality checks above are not enough on their own: they read, and
	// only then write, leaving a window in between. That window is microseconds
	// for a human save, but the auto-refresh reads the document, spends MINUTES
	// in a model call, and writes — a person can comfortably land a save in the
	// middle and nobody is watching to notice it vanish. Closing it needs the
	// base to be part of the WHERE clause, in a transaction, so the database
	// itself arbitrates. Same shape as `updateStory`'s optimistic-concurrency
	// guard.
	if (guarded) {
		return await db.$transaction(async (tx) => {
			if (contentActuallyChanged) {
				const existingVersion = await tx.documentVersion.findFirst({
					where: { documentId, version: currentDoc.version },
				});
				if (!existingVersion) {
					await tx.documentVersion.create({ data: versionSnapshot });
				}
			}

			const { count } = await tx.projectDocument.updateMany({
				where: guardedWhere,
				data: documentWrite,
			});
			if (count !== 1) {
				// Someone wrote between our read and this update. Roll the snapshot
				// back with the transaction and let the caller decide what to do.
				throw await conflictAfterLostRace(tx);
			}

			const saved = await tx.projectDocument.findUniqueOrThrow({
				where: { id: documentId },
			});
			if (inTransaction) {
				await inTransaction(tx, saved);
			}
			return saved;
		});
	}

	// Unguarded path — unchanged. Every caller without a base lands here
	// (except a run-guarded document's content or status write, above): a
	// human is present, the read-to-write window is negligible, and
	// last-write-wins is the behavior the editor had before saves from a
	// collaborative room started naming their base.
	if (contentActuallyChanged) {
		// Check if a version record for this version number already exists
		// (e.g., initial version created by createDocument)
		const existingVersion = await db.documentVersion.findFirst({
			where: { documentId, version: currentDoc.version },
		});
		if (!existingVersion) {
			await db.documentVersion.create({ data: versionSnapshot });
		}
	}

	return await db.projectDocument.update({
		where: { id: documentId },
		data: documentWrite,
	});
}

/**
 * Complete a document that is still a draft. Resolves to whether this call
 * did it.
 *
 * A document written by hand has no generation run to complete it, so its
 * author does: the editor's explicit Save and the Documents tab's Mark as
 * complete both end here.
 *
 * The status is in the WHERE clause on purpose. A caller decides to complete
 * from a row it read earlier — a list card, an editor tab, the save that has
 * just returned — and a generation may have picked the document up since.
 * Writing COMPLETE by id alone would overwrite that run's QUEUED or
 * GENERATING. Here the database arbitrates, and a document that has moved on
 * is left as it is. An integration contract is never completed this way: its
 * status belongs to its discovery run.
 *
 * The result is the only reliable answer to "did this request complete it?".
 * Comparing a status read before the call with one read after cannot tell
 * this request's write from someone else's.
 */
export async function completeDraftDocument(
	documentId: string,
): Promise<boolean> {
	const { count } = await db.projectDocument.updateMany({
		where: {
			id: documentId,
			status: "DRAFT",
			type: { not: "INTEGRATION_CONTRACT" },
		},
		data: { status: "COMPLETE" },
	});
	return count === 1;
}

/**
 * Delete document (cascade deletes versions)
 *
 * Also removes every Document-Assistant chat history attached to this
 * document. `DocumentAssistantConversation.documentRefId` is polymorphic
 * (no single FK) so the cascade has to live here at the query layer.
 * Deleting the underlying `AgentConversation` rows lets the existing
 * `onDelete: Cascade` on the join table remove the join rows.
 *
 * spec §3.9 FR-24 — keeping orphan AI history is more confusing than
 * useful; see release notes.
 */
export async function deleteDocument(documentId: string) {
	return await db.$transaction(async (tx) => {
		const attachments = await tx.documentAssistantConversation.findMany({
			where: {
				documentRefKind: "PROJECT_DOCUMENT",
				documentRefId: documentId,
			},
			select: { conversationId: true },
		});

		if (attachments.length > 0) {
			const conversationIds = attachments.map((a) => a.conversationId);
			await deleteFinishedTurnsOfConversations(tx, conversationIds);
			await tx.agentConversation.deleteMany({
				where: { id: { in: conversationIds } },
			});
		}

		// Polymorphic cleanup: Subscription has no FK to the subject (subjectId
		// is an untyped pointer), so watch rows must be removed explicitly.
		await tx.subscription.deleteMany({
			where: { subjectType: "DOCUMENT", subjectId: documentId },
		});

		return await tx.projectDocument.delete({ where: { id: documentId } });
	});
}

/**
 * Get document versions, each with its author resolved for display.
 *
 * `DocumentVersion.changedBy` has no FK to `user` (schema.prisma:1818) — it is a
 * bare string holding a `user.id`, the auto-refresh agent's sentinel, or null —
 * so Prisma cannot `include` the author and we resolve it here instead. This is
 * the ONLY read path for version history, which makes it the right place: the
 * raw `changedBy` never has to be interpreted (or leaked) downstream.
 *
 * The user lookup is ONE batched `findMany` over the page's distinct non-sentinel
 * ids, not one query per version — a 20-version page by 3 authors issues 1 query,
 * not 20.
 *
 * Each version also carries `madeBy`, the change that made its body (Fizzy
 * #2946). A row's own `changeDescription` and `createdAt` mostly belong to the
 * change that replaced its body, so the maker is read from the row before it
 * (`documentVersionMaker`); one row past the page is loaded for the oldest.
 */
export async function getDocumentVersions(
	documentId: string,
	limit = 20,
	offset = 0,
) {
	const [rows, total] = await Promise.all([
		db.documentVersion.findMany({
			where: { documentId },
			orderBy: { version: "desc" },
			take: limit + 1,
			skip: offset,
			include: {
				promptVersion: {
					select: {
						id: true,
						version: true,
						prompt: {
							select: {
								id: true,
								name: true,
								scope: true,
							},
						},
					},
				},
			},
		}),
		db.documentVersion.count({ where: { documentId } }),
	]);

	const versions = rows.slice(0, limit);
	const rowsByVersion = new Map(rows.map((row) => [row.version, row]));
	const authorsById = await resolveVersionAuthors(versions);

	return {
		versions: versions.map((version) => ({
			...version,
			author: resolveDocumentVersionAuthor(
				version.changedBy,
				version.changedBy ? authorsById.get(version.changedBy) : null,
			),
			madeBy: documentVersionMaker(version.version, rowsByVersion),
		})),
		total,
		hasMore: offset + limit < total,
	};
}

/**
 * Batch-load the `user` rows for a page of versions, keyed by id.
 *
 * Skips the sentinel (the agent has no `user` row) and legacy nulls, and skips
 * the query entirely when a page has no human authors at all. Ids that match no
 * row — deleted accounts, which nothing cleans out of the FK-less column — are
 * simply absent from the map; `resolveDocumentVersionAuthor` turns those into
 * the neutral fallback rather than exposing the id.
 */
async function resolveVersionAuthors(
	versions: { changedBy: string | null }[],
): Promise<Map<string, { name: string | null; email: string | null }>> {
	const userIds = Array.from(
		new Set(
			versions
				.map((version) => version.changedBy)
				.filter(
					(changedBy): changedBy is string =>
						!!changedBy && !isAiRefreshAuthor(changedBy),
				),
		),
	);

	if (userIds.length === 0) {
		return new Map();
	}

	const users = await db.user.findMany({
		where: { id: { in: userIds } },
		select: { id: true, name: true, email: true },
	});

	return new Map(
		users.map((user) => [user.id, { name: user.name, email: user.email }]),
	);
}

/**
 * Get specific version
 */
export async function getDocumentVersion(documentId: string, version: number) {
	return await db.documentVersion.findFirst({
		where: {
			documentId,
			version,
		},
	});
}

/**
 * Restore document to a previous version
 *
 * A restore is a content write through `updateDocument`, so a Proposal's is
 * refused with `DocumentGenerationInProgressError` while a generation run
 * holds it, at the read and again in the write's WHERE (Fizzy #2946).
 *
 * TENANT ISOLATION: userId and organizationId are required for proper tenant filtering.
 */
export async function restoreDocumentVersion(
	documentId: string,
	version: number,
	restoredBy: string,
	tenantContext: {
		userId: string;
		organizationId?: string;
	},
) {
	const versionData = await getDocumentVersion(documentId, version);

	if (!versionData) {
		throw new Error("Version not found");
	}

	return await updateDocument(documentId, {
		content: versionData.content,
		lastEditedBy: restoredBy,
		changeDescription: restoredVersionDescription(version),
		userId: tenantContext.userId,
		organizationId: tenantContext.organizationId,
	});
}

/**
 * Reject the most recent regeneration: delete the freshly-created
 * `DocumentVersion` row and revert `projectDocument.{content, version}`
 * to the prior snapshot.
 *
 * The standard regen flow (see `saveProjectDocument` + `createDocumentVersion`
 * in `packages/temporal/src/activities/project-document-generation.ts`) bumps
 * `projectDocument.version` to N+1 and writes a `DocumentVersion` row at
 * v=N+1 holding the new content. Rejecting via `updateDocument` with
 * `skipVersionBump=true` only reverts the live content — it leaves a phantom
 * v=N+1 row containing the rejected content, so version history then lies
 * about what's at v=N+1.
 *
 * This helper makes Reject a true rollback in a single transaction.
 *
 * Throws `NO_PRIOR_VERSION` when the document has no version history
 * preceding the latest row (e.g. first-ever generation). Callers should
 * fall back to the old skipVersionBump path in that case.
 *
 * The caller names the regeneration it reviewed (Fizzy #2946):
 * `expectedVersion`, the version the review saw, and when known
 * `expectedContentHash`, the `contentIdentity` of the reviewed body, and
 * `expectedGenerationStartedAt`, the reviewed run's identity (dispatch stamps
 * a fresh one on every run). A document that is no longer the reviewed run —
 * a newer run, a restore or a save landed after the review opened — is
 * refused with `DocumentRegenerationReviewStaleError` before anything is
 * deleted: otherwise the rewind would revert the newer write and delete its
 * version row. Content alone cannot prove that: a newer run can produce the
 * same body, and a colleague can save something else and then restore the
 * reviewed body. So the run identity must match, the version may be at most
 * the reviewed run's own version step ahead, and the body must match. The rewind's WHERE carries the version and body
 * read here for every document type, so a write landing in between is
 * refused by the database too, and the transaction, the version-row delete
 * included, rolls back (`DocumentVersionConflictError`).
 *
 * A Proposal's rewind is also refused with `DocumentGenerationInProgressError`
 * while a generation run holds the document (QUEUED or GENERATING), the same
 * default `updateDocument` applies: at the read, and again in the rewind's
 * WHERE.
 */
export async function rejectDocumentRegeneration(
	documentId: string,
	options: {
		userId: string;
		organizationId?: string | null;
		/** The version the reviewed regeneration produced. */
		expectedVersion: number;
		/** `contentIdentity` of the reviewed regeneration's body, when known. */
		expectedContentHash?: string;
		/**
		 * The reviewed run's `generationStartedAt`, when known: what names
		 * the run, since a newer run can write the very same body.
		 */
		expectedGenerationStartedAt?: Date;
	},
): Promise<{ id: string; version: number; content: string }> {
	return await db.$transaction(async (tx) => {
		const doc = await tx.projectDocument.findUnique({
			where: { id: documentId },
			select: {
				id: true,
				version: true,
				content: true,
				status: true,
				type: true,
				generationStartedAt: true,
			},
		});
		if (!doc) {
			throw new Error("Document not found");
		}
		const refuseUnderRun = isRunGuardedDocumentType(doc.type);
		if (refuseUnderRun && GENERATION_RUN_STATUSES.includes(doc.status)) {
			throw new DocumentGenerationInProgressError(documentId);
		}
		// The document must still be the reviewed run (Fizzy #2946):
		//  - the same run: a newer run stamps a fresh `generationStartedAt`,
		//    and can produce the very same body;
		//  - at most that run's own version step ahead: a review can open
		//    between the run's final save, which writes the body at the old
		//    version, and the single step after it. Only a body identity
		//    proves the step changed nothing, so without one the version
		//    must be exactly the reviewed one;
		//  - the same body, when its identity was sent. Together with the
		//    version window this refuses a colleague's save followed by a
		//    restore of the reviewed body (two steps).
		const expectedStartedAt = options.expectedGenerationStartedAt;
		const sameRun =
			expectedStartedAt === undefined ||
			(doc.generationStartedAt !== null &&
				doc.generationStartedAt.getTime() ===
					expectedStartedAt.getTime());
		const versionStep = doc.version - options.expectedVersion;
		const reviewStale =
			!sameRun ||
			(options.expectedContentHash !== undefined
				? versionStep < 0 ||
					versionStep > 1 ||
					contentIdentity(doc.content) !== options.expectedContentHash
				: versionStep !== 0);
		if (reviewStale) {
			throw new DocumentRegenerationReviewStaleError(
				documentId,
				options.expectedVersion,
				doc.version,
			);
		}

		const latest = await tx.documentVersion.findFirst({
			where: { documentId },
			orderBy: { version: "desc" },
			select: { id: true, version: true, content: true },
		});

		// Rejection only makes sense when the latest snapshot IS the regen
		// output — its version matches the live document AND its content
		// matches what's on the live document. The regen flow runs in two
		// activity calls (`saveProjectDocument` then `createDocumentVersion`):
		// between them, the latest DV row is the pre-regeneration snapshot
		// (OLD content) while `projectDocument.content` already holds the
		// new content. If we only checked versions, a Reject in that window
		// would delete the user's actual prior version and rewind to an
		// even older snapshot. Comparing content rules that out.
		if (
			!latest ||
			latest.version !== doc.version ||
			latest.content !== doc.content
		) {
			throw new Error("NO_PRIOR_VERSION");
		}

		const previous = await tx.documentVersion.findFirst({
			where: { documentId, version: { lt: latest.version } },
			orderBy: { version: "desc" },
			select: { version: true, content: true },
		});
		if (!previous) {
			throw new Error("NO_PRIOR_VERSION");
		}

		await tx.documentVersion.delete({ where: { id: latest.id } });

		const rewind = {
			content: previous.content,
			version: previous.version,
			wordCount: countDocumentWords(previous.content),
			lastEditedBy: options.userId,
		};
		// Conditioned on the version and body read here, which are the
		// reviewed run's (checked above), for every type: a write landing in
		// between is never rewound. Only a Proposal also refuses under a live
		// run.
		const { count } = await tx.projectDocument.updateMany({
			where: {
				id: documentId,
				version: doc.version,
				content: doc.content,
				...(refuseUnderRun
					? { status: { notIn: GENERATION_RUN_STATUSES } }
					: {}),
			},
			data: rewind,
		});
		if (count !== 1) {
			const actual = await tx.projectDocument.findUnique({
				where: { id: documentId },
				select: { version: true, status: true },
			});
			if (
				refuseUnderRun &&
				actual &&
				GENERATION_RUN_STATUSES.includes(actual.status)
			) {
				throw new DocumentGenerationInProgressError(documentId);
			}
			const actualVersion = actual?.version ?? -1;
			throw new DocumentVersionConflictError(
				documentId,
				doc.version,
				actualVersion,
				actualVersion === doc.version ? "content" : "version",
			);
		}
		return await tx.projectDocument.findUniqueOrThrow({
			where: { id: documentId },
			select: { id: true, version: true, content: true },
		});
	});
}

/**
 * Accept a generation request that is not allowed to start yet, because the
 * project's own context-building work has to finish first.
 *
 * QUEUED rather than GENERATING because a wait can legitimately last an hour,
 * and three mechanisms reinterpret GENERATING on a timer — the stale-generation
 * watchdog, the readiness roll-up and the client's staleness/retry affordance.
 * None can tell a deliberate wait from a run that died, so a deliberate wait
 * does not borrow their state.
 *
 * Guarded — but on FRESHNESS, not on status: the write only applies to a row
 * that nothing has touched since this attempt began
 * (`updatedAt < generationStartedAt`).
 *
 * A status guard is the wrong instrument, and the obvious one broke the main
 * path. Regeneration starts from exactly COMPLETE and FAILED — those are the
 * only two states the editor even offers the control in — so a guard excluding
 * the terminal pair refused every regeneration's queue mark, and the document
 * never showed as queued at all.
 *
 * What actually has to be stopped is narrower: a write from THIS attempt
 * landing after this attempt's own workflow already terminalized the row. A
 * workflow that fails inside its very first dependency probe writes FAILED
 * within milliseconds, and an unguarded later queue write would drag it back to
 * QUEUED — a state the watchdog's age ceiling skips and the retry affordance
 * hides, so nothing would ever recover it. Freshness says precisely that: the
 * dispatcher mints `generationStartedAt` before `workflow.start` and marks
 * after it, so any write the run made in between moves `updatedAt` past the
 * timestamp and the mark stands down. A row COMPLETE since last week is older
 * than this attempt and queues normally.
 *
 * It closes a second race for free. A LIVE GENERATING row whose workflow has
 * just written progress is newer than a concurrently-dispatched, differently-
 * keyed regeneration's timestamp, so that request can no longer drag an
 * in-flight run back to QUEUED either.
 *
 * The cost: an unrelated write inside that window — an embed stamping
 * `embeddedAt`, a title edit, a human save — also declines the mark, and that
 * is not just a lost status label. The run takes its row by this attempt's
 * identity before its model call, waits only a few seconds for this mark, and
 * then stops as superseded, so a declined mark strands the request. `reclaim`
 * (below) takes the row back when the decline was such a write.
 *
 * Returns whether it applied, and the `generationStartedAt` it wrote — that
 * timestamp is this attempt's identity, and every later write in the run
 * ({@link markDocumentGenerationRunning}, {@link markDocumentGenerationFailed})
 * is scoped to it.
 *
 * Both options exist for the dispatcher, which starts the workflow BEFORE it
 * marks the row (it cannot mark first: a start Temporal refuses as a duplicate
 * must not stamp a fresh identity over the live attempt's):
 *
 *  - `generationStartedAt` lets the caller supply the identity it already
 *    handed the workflow at start time, so the run's own QUEUED → GENERATING
 *    flip matches the row. Defaults to now for callers that mark first.
 *  - `workflowId` is persisted because the stale-generation watchdog's liveness
 *    check reads it, and for a QUEUED row — which has no age ceiling, since a
 *    dependency wait can legitimately last an hour — that check is the only
 *    thing that can ever recover an orphan.
 *  - `reclaim` lets the dispatcher, whose workflow already started, take the
 *    row back when the freshness mark was declined by a write that does not
 *    own a run (a title edit, an embed stamp, a save). It applies once more
 *    by identity instead of freshness: only while no newer attempt has
 *    stamped the row. This attempt's own run cannot have written it in
 *    between: every write it makes before its model call is scoped to this
 *    identity, which the row does not carry until this mark lands. A row
 *    still QUEUED or GENERATING under an older attempt may be a run that is
 *    still writing, so it is taken only when the caller has already
 *    established that its workflow is gone (`liveRowJudged`, the
 *    client-document Proposal's locked dispatch); otherwise the decline
 *    stands as before.
 *
 * `declinedFor` says why a mark did not apply: `newer-run` (a newer attempt
 * owns the row; the answer stands), `live-row` (an older attempt's run may
 * still own it and the caller did not rule on it), or `unowned` (nothing
 * matched, and no newer attempt explains it: the row is gone, or moved under
 * the retry).
 */
export async function markDocumentGenerationQueued(
	documentId: string,
	options: {
		generationStartedAt?: Date;
		workflowId?: string;
		reclaim?: { liveRowJudged: boolean };
	} = {},
): Promise<{
	applied: boolean;
	generationStartedAt: Date;
	declinedFor?: "newer-run" | "live-row" | "unowned";
}> {
	const generationStartedAt = options.generationStartedAt ?? new Date();
	const queuedWrite = {
		status: "QUEUED" as const,
		generationProgress: 0,
		generationError: null,
		generationStartedAt,
		// Released here, not on the way out. The claim makes a notification
		// exactly-once per RUN, not per document: a regeneration a week
		// later is a new outcome its requester is owed. Clearing it as the
		// new attempt is accepted keeps the claim's whole lifetime inside
		// one run, so a late terminal write from the previous one still
		// finds its own claim taken.
		generationNotificationEmittedAt: null,
		// The previous coordinated Proposal run's ownership ends here
		// (Fizzy #2801). Its writes are guarded by its run token, and this
		// attempt's own run claims the document only later, at its plan;
		// keeping the token until then would let a late progress or
		// terminal write of the previous run move this attempt off QUEUED,
		// and its start, which requires QUEUED, would give the generation
		// up. A null token matches none of them. Its preview goes too.
		liveRunId: null,
		liveAttempt: null,
		liveContent: null,
		// Only when supplied: a caller with no workflow to point at must
		// not blank out the id an earlier attempt left behind.
		...(options.workflowId ? { workflowId: options.workflowId } : {}),
	};
	const { count } = await db.projectDocument.updateMany({
		where: {
			id: documentId,
			// This attempt's freshness window. `ProjectDocument.updatedAt` is
			// `@updatedAt`, so every write to the row moves it — including the
			// terminal one a fast-failing workflow makes between the start and
			// this mark, which is the write this guard exists to lose to.
			updatedAt: { lt: generationStartedAt },
		},
		data: queuedWrite,
	});
	if (count > 0) {
		return { applied: true, generationStartedAt };
	}

	// Declined. Who wrote decides what happens next: a newer attempt's stamp
	// stands, anything else may be taken back when the caller asked to.
	const row = await db.projectDocument.findUnique({
		where: { id: documentId },
		select: { status: true, generationStartedAt: true },
	});
	if (!row) {
		return { applied: false, generationStartedAt, declinedFor: "unowned" };
	}
	if (
		row.generationStartedAt &&
		row.generationStartedAt.getTime() > generationStartedAt.getTime()
	) {
		return {
			applied: false,
			generationStartedAt,
			declinedFor: "newer-run",
		};
	}
	const liveRow = row.status === "QUEUED" || row.status === "GENERATING";
	if (!options.reclaim || (liveRow && !options.reclaim.liveRowJudged)) {
		return {
			applied: false,
			generationStartedAt,
			declinedFor: liveRow ? "live-row" : "unowned",
		};
	}

	// Once more, by identity: no newer attempt may have stamped the row, and
	// unless the caller ruled on a live row, none may hold it now either.
	// The database arbitrates against a write landing after the read above.
	const { count: reclaimed } = await db.projectDocument.updateMany({
		where: {
			id: documentId,
			OR: [
				{ generationStartedAt: null },
				{ generationStartedAt: { lte: generationStartedAt } },
			],
			...(options.reclaim.liveRowJudged
				? {}
				: { status: { notIn: GENERATION_RUN_STATUSES } }),
		},
		data: queuedWrite,
	});
	return reclaimed > 0
		? { applied: true, generationStartedAt }
		: { applied: false, generationStartedAt, declinedFor: "unowned" };
}

/** How a run's QUEUED → GENERATING flip went, as the run acts on it. */
export type GenerationRunStartOutcome =
	/** The row was this attempt's, and is now GENERATING. */
	| "started"
	/**
	 * The row is not this attempt's any more. Something else owns it: the
	 * watchdog terminalized it, or a newer dispatch replaced the identity.
	 */
	| "superseded"
	/**
	 * The attempt's own queue write has not landed yet.
	 *
	 * The dispatcher stamps QUEUED *after* `workflow.start` returns, so a
	 * worker that picks the run up immediately — the common case when nothing
	 * is outstanding — can reach this write first. That is a two-process
	 * ordering gap, not a lost race for ownership, and the two are
	 * indistinguishable from the update's count alone. Reported apart so the
	 * caller can wait for its own mark instead of concluding it was replaced.
	 */
	| "not-yet-visible";

/**
 * What {@link markDocumentGenerationRunning} found: a
 * {@link GenerationRunStartOutcome}, or `already-started` when this attempt's
 * own flip had already landed and nothing was written now.
 *
 * A retried start reaches that answer: the flip committed, but the activity's
 * completion was lost, so the retry finds the row GENERATING at this
 * attempt's own `generationStartedAt`. The row is this attempt's, so for the
 * run it means `started`; reported apart so the caller does not announce the
 * start a second time.
 */
export type GenerationRunMarkOutcome =
	| GenerationRunStartOutcome
	| "already-started";

/**
 * Flip a queued document to actively generating, once its dependency wait has
 * cleared and the model call may start.
 *
 * Attempt-scoped exactly like {@link markDocumentGenerationFailed}: `startedAt`
 * must be the timestamp {@link markDocumentGenerationQueued} returned for THIS
 * run. A wait that outlives its own row — the user cancelled and re-ran, the
 * watchdog swept it, the workflow already failed — must not be resurrected as
 * GENERATING by a probe that resolves late, so a write that no longer matches
 * this attempt's identity is silently a no-op.
 *
 * Clears `generationQueueReason` in the same write: the row is no longer
 * waiting on anything, and a stale reason would keep telling the reader it is.
 *
 * Safe to retry: a retry whose own flip already landed writes nothing again
 * and answers `already-started`.
 */
export async function markDocumentGenerationRunning(
	documentId: string,
	startedAt: Date,
): Promise<GenerationRunMarkOutcome> {
	const { count } = await db.projectDocument.updateMany({
		where: {
			id: documentId,
			status: "QUEUED",
			generationStartedAt: startedAt,
		},
		data: {
			status: "GENERATING",
			generationQueueReason: null,
		},
	});
	if (count > 0) {
		return "started";
	}

	// Nothing was written, and WHY decides whether the run may continue. Read
	// the identity the row actually carries: anything after this attempt's
	// means a later writer owns it, anything before it — or nothing at all —
	// means this attempt's own mark is still in flight. A row GENERATING at
	// exactly this attempt's identity was flipped by this attempt itself: a
	// retry after the flip landed and its answer was lost. Answering
	// not-yet-visible there would wait out a mark that already happened and
	// end a healthy run as superseded. Any other status but QUEUED at this
	// identity is terminal for the attempt (the dispatch, the stale-run
	// watchdog or the run's own failure wrote it), and nothing puts a row
	// back to QUEUED at an existing identity, so waiting for the mark would
	// only delay the same answer.
	const row = await db.projectDocument.findUnique({
		where: { id: documentId },
		select: { generationStartedAt: true, status: true },
	});
	if (!row) {
		return "superseded";
	}
	const current = row.generationStartedAt?.getTime() ?? 0;
	if (current > startedAt.getTime()) {
		return "superseded";
	}
	if (current === startedAt.getTime()) {
		if (row.status === "GENERATING") {
			return "already-started";
		}
		if (row.status !== "QUEUED") {
			return "superseded";
		}
	}
	return "not-yet-visible";
}

/**
 * Record the coarse category the run is currently waiting on, so the document
 * can tell its reader why it has not started.
 *
 * Scoped to QUEUED so it can only ever describe a row that is actually waiting.
 * A dependency probe can resolve after the wait cleared or after the run died,
 * and a reason written onto a GENERATING, COMPLETE or FAILED row would be read
 * as current by the UI — a finished document explaining what it is waiting for.
 */
export async function setDocumentGenerationQueueReason(
	documentId: string,
	reason: string,
): Promise<void> {
	await db.projectDocument.updateMany({
		where: { id: documentId, status: "QUEUED" },
		data: { generationQueueReason: reason },
	});
}

/**
 * Mark a document's generation as failed. Used by the generate-document
 * procedure when starting the Temporal workflow itself throws (the workflow
 * never got a chance to write its own FAILED status via its activities), so
 * the row doesn't stay stuck on GENERATING forever.
 *
 * Attempt-scoped by design: `startedAt` must be the `generationStartedAt`
 * this attempt was queued with ({@link markDocumentGenerationQueued}), and
 * the write only applies to a row still QUEUED or GENERATING at exactly that
 * `generationStartedAt`. `workflow.start` can throw even though Temporal
 * actually accepted the start (e.g. a lost response), and a delayed failing
 * request can resolve after a second, newer attempt has already re-marked the
 * row (GENERATING with a fresh timestamp, or COMPLETE/FAILED from the workflow
 * itself). Without the guard, that stale request would blindly overwrite
 * whatever the newer attempt has since written. With it, a write that no
 * longer matches this exact attempt's identity is silently a no-op — we only
 * ever fail the attempt we ourselves started. `updateMany` (not `update`)
 * because the compound where isn't a unique selector; the affected count is
 * intentionally ignored by the caller.
 */
export async function markDocumentGenerationFailed(
	documentId: string,
	startedAt: Date,
	error: string,
): Promise<void> {
	await db.projectDocument.updateMany({
		where: {
			id: documentId,
			// Both non-terminal states one attempt passes through: a run that
			// is waiting on its dependencies is QUEUED, not GENERATING, and it
			// fails the same way — from the dispatch path when the start throws,
			// and from the watchdog when the workflow turns out to be gone.
			// Narrowing this to GENERATING would leave a queued orphan waiting
			// forever, since nothing else would ever write it a terminal status.
			// The guard exists to protect COMPLETE/FAILED and newer attempts,
			// which `generationStartedAt` still does.
			status: { in: ["QUEUED", "GENERATING"] },
			generationStartedAt: startedAt,
		},
		data: {
			status: "FAILED",
			generationError: error,
		},
	});
}

/**
 * Write an extracted file's text into a document that was created before the
 * upload, and mark it done.
 *
 * The create flow writes the row GENERATING so the documents list has something
 * to show while extraction runs. This is the other end of that: the row is
 * filled rather than created, so its id — already handed to the client, already
 * in the URL the dialog navigated to — stays valid.
 *
 * Scoped to GENERATING so a row a user has since edited, or one a second
 * dispatch has already completed, is not overwritten by a late extraction.
 * `updateMany` because that compound where is not a unique selector.
 */
export async function fillGeneratingDocument({
	documentId,
	content,
	contextId,
}: {
	documentId: string;
	content: string;
	contextId?: string;
}): Promise<number> {
	return await db.$transaction(async (tx) => {
		const { count } = await tx.projectDocument.updateMany({
			where: { id: documentId, status: "GENERATING" },
			data: {
				content: sanitizeContent(content),
				status: "COMPLETE",
				wordCount: countDocumentWords(content),
				generationProgress: 100,
				generationCompletedAt: new Date(),
				generationError: null,
				isActive: true,
				...(contextId ? { sourceContextId: contextId } : {}),
			},
		});

		// Take over as the active document of the type, now that there is
		// something to be canonical with. The row was created inactive on
		// purpose: an empty document should not stand a real one down, and a
		// file that turns out to be unreadable should displace nothing at all.
		//
		// Scoped to the same type in the same project, and to rows other than
		// this one, so a project already carrying several active documents of
		// the type converges rather than gaining one more.
		if (count > 0) {
			const row = await tx.projectDocument.findUnique({
				where: { id: documentId },
				select: { projectId: true, type: true },
			});
			if (row) {
				await tx.projectDocument.updateMany({
					where: {
						projectId: row.projectId,
						type: row.type,
						isActive: true,
						id: { not: documentId },
					},
					data: { isActive: false },
				});
			}
		}

		return count;
	});
}

/**
 * Mark a pre-created document failed, with a reason the reader can act on.
 *
 * The case this exists for is an extraction that produced nothing — a scan
 * without OCR, a corrupt file, an unsupported container. Before the row was
 * created up front, that outcome was silent: no document appeared and nothing
 * said why. Same GENERATING guard as above, for the same reason.
 *
 * `projectId`, when given, is required of the row as well: a caller that found
 * the document id on some other record can hold it to that record's project.
 */
export async function failGeneratingDocument({
	documentId,
	reason,
	projectId,
}: {
	documentId: string;
	reason: string;
	projectId?: string;
}): Promise<number> {
	const { count } = await db.projectDocument.updateMany({
		where: {
			id: documentId,
			status: "GENERATING",
			...(projectId ? { projectId } : {}),
		},
		data: { status: "FAILED", generationError: reason },
	});
	return count;
}

/**
 * Everything the sweep needs off a stalled row. Shared by the two reads below
 * so the arms cannot drift into returning different shapes.
 */
const STALE_GENERATION_SELECT = {
	id: true,
	projectId: true,
	status: true,
	generationStartedAt: true,
	workflowId: true,
	project: { select: { organizationId: true } },
} as const satisfies Prisma.ProjectDocumentSelect;

/**
 * Documents whose generation never reached a terminal status: dispatched before
 * `cutoff` and still GENERATING, or waiting in the queue with a workflow to ask
 * about.
 *
 * A dispatch marks its row non-terminal on its own (QUEUED, see
 * {@link markDocumentGenerationQueued}; the upload-extraction flow creates its
 * row GENERATING), so a start that never took leaves the row mid-generation
 * with nothing left to write a terminal status: the workflow that would have
 * done so does not exist.
 * The dispatch helper recovers the cases it can prove, and deliberately does not
 * guess at the one it cannot — an ambiguous `describe()` is left alone rather
 * than risk failing a run that is actually alive. This query feeds the sweep
 * that closes what that leaves behind.
 *
 * The two arms are deliberately asymmetric — see the queries below. Age is a
 * usable signal for a run that is working and a meaningless one for a run that
 * is waiting, so the queued arm trades the ceiling for the liveness check.
 *
 * They are also queried SEPARATELY rather than as one `OR` under one `take`,
 * because a single page shared by both lets either starve the other: a project
 * sitting on a backlog of perfectly healthy live QUEUED rows fills the page on
 * `generationStartedAt asc`, and the aged GENERATING rows — the ones that
 * demonstrably need sweeping — never enter the batch at all. Two bounded reads
 * concatenated cost one extra round trip and remove that failure mode.
 *
 * `generationStartedAt` is returned because the caller must pass it back to
 * `markDocumentGenerationFailed`: the write is scoped to one attempt, so a row
 * that has since been re-dispatched is skipped rather than clobbered. `status`
 * comes back with it so the sweep can report which arm it swept.
 */
export async function findStaleGeneratingDocuments({
	cutoff,
	limit,
}: {
	cutoff: Date;
	limit: number;
}) {
	const [agedCandidates, queuedCandidates] = await Promise.all([
		// A run that is actually working is only suspicious once it has been at
		// it for longer than any real run takes.
		db.projectDocument.findMany({
			where: {
				status: "GENERATING",
				generationStartedAt: { lt: cutoff },
			},
			select: STALE_GENERATION_SELECT,
			orderBy: { generationStartedAt: "asc" },
			take: limit,
		}),
		// A run that is waiting on its dependencies has no such ceiling: an
		// hour-long wait is the feature working as designed, and an age test
		// would fail exactly the runs it was meant to protect. The liveness
		// check takes the ceiling's place as the sole guard, so a queued row is
		// only a candidate when there is a workflow to ask Temporal about —
		// with nothing to ask, the sweep cannot tell a live wait from an
		// orphan, and leaves it alone.
		db.projectDocument.findMany({
			where: {
				status: "QUEUED",
				workflowId: { not: null },
			},
			select: STALE_GENERATION_SELECT,
			orderBy: { generationStartedAt: "asc" },
			take: limit,
		}),
	]);

	// The batch stays bounded by `limit`, and neither arm can crowd the other
	// out: each is guaranteed half of it, and whatever the shorter arm leaves
	// unused is handed to the longer one — so a quiet queue still lets the
	// sweep work through a full page of aged rows.
	const reserved = Math.floor(limit / 2);
	const aged = agedCandidates.slice(
		0,
		Math.max(reserved, limit - queuedCandidates.length),
	);
	return [...aged, ...queuedCandidates.slice(0, limit - aged.length)];
}

/**
 * Get documents by type for a project
 */
export async function getDocumentsByType(
	projectId: string,
	type: ProjectDocumentType,
) {
	return await db.projectDocument.findMany({
		where: {
			projectId,
			type,
		},
		orderBy: { updatedAt: "desc" },
	});
}

/**
 * Check if document exists
 */
export async function documentExists(
	projectId: string,
	type: ProjectDocumentType,
): Promise<boolean> {
	const count = await db.projectDocument.count({
		where: {
			projectId,
			type,
		},
	});

	return count > 0;
}

/**
 * Mark document as embedded (after RAG embedding)
 */
export async function markDocumentAsEmbedded(
	documentId: string,
	qdrantId: string,
	contentHash: string,
) {
	return await db.projectDocument.update({
		where: { id: documentId },
		data: {
			qdrantId,
			embeddedAt: new Date(),
			contentHash,
		},
	});
}

/**
 * Mark document as embedded only if the document's `version` still matches
 * `expectedVersion`. Used by the embedding activity as a race guard: if the
 * user has saved the document again while we were embedding (which bumps
 * `version`), the older run's mark is suppressed so the DB doesn't end up
 * pointing at a stale `contentHash` / `qdrantId`.
 *
 * Returns `{ updated: true }` on a successful mark, `{ updated: false }` if
 * the version drifted (another save superseded this embed run).
 */
export async function markDocumentAsEmbeddedIfVersionUnchanged(
	documentId: string,
	qdrantId: string,
	contentHash: string,
	expectedVersion: number,
): Promise<{ updated: boolean }> {
	const result = await db.projectDocument.updateMany({
		where: {
			id: documentId,
			version: expectedVersion,
		},
		data: {
			qdrantId,
			embeddedAt: new Date(),
			contentHash,
		},
	});
	return { updated: result.count === 1 };
}

/**
 * Get documents that need embedding (new or content changed)
 * Used for batch embedding operations
 */
export async function getDocumentsNeedingEmbedding(projectId: string) {
	return await db.projectDocument.findMany({
		where: {
			projectId,
			status: "COMPLETE", // Only embed completed documents
			OR: [
				{ embeddedAt: null }, // Never embedded
				// Content hash mismatch is checked at application layer
			],
		},
		select: {
			id: true,
			projectId: true,
			type: true,
			title: true,
			content: true,
			contentHash: true,
			qdrantId: true,
			embeddedAt: true,
			userId: true,
			organizationId: true,
		},
	});
}

/**
 * Paginated listing of documents that currently have Qdrant embeddings.
 * Used by the zombie-sweep workflow to drive a per-document cleanup pass
 * that deletes chunks whose `documentVersion` has fallen behind the DB row.
 *
 * Only returns the minimal fields needed for the sweep — `id`, `version`,
 * and `organizationId` (needed to route to the correct Qdrant collection).
 */
export async function listEmbeddedDocumentsForSweep(params: {
	limit: number;
	cursor?: string;
}): Promise<
	Array<{
		id: string;
		version: number;
		organizationId: string | null;
	}>
> {
	return db.projectDocument.findMany({
		where: {
			// Only rows that have actually been embedded at least once.
			// An unembedded doc has no Qdrant points to reap.
			embeddedAt: { not: null },
			contentHash: { not: null },
		},
		select: {
			id: true,
			version: true,
			organizationId: true,
		},
		orderBy: { id: "asc" },
		take: params.limit,
		...(params.cursor
			? {
					skip: 1,
					cursor: { id: params.cursor },
				}
			: {}),
	});
}

/**
 * Clear embedding info (used before re-embedding)
 */
export async function clearDocumentEmbedding(documentId: string) {
	return await db.projectDocument.update({
		where: { id: documentId },
		data: {
			qdrantId: null,
			embeddedAt: null,
			contentHash: null,
		},
	});
}

/**
 * Get embeddable documents for a project (PRD, PROPOSAL, etc.)
 * These are source-of-truth documents that should be used as context
 */
export async function getEmbeddableDocuments(
	projectId: string,
	types: ProjectDocumentType[] = ["PRD", "PROPOSAL"],
) {
	return await db.projectDocument.findMany({
		where: {
			projectId,
			type: { in: types },
			status: "COMPLETE",
		},
		select: {
			id: true,
			projectId: true,
			type: true,
			title: true,
			content: true,
			contentHash: true,
			qdrantId: true,
			embeddedAt: true,
			userId: true,
			organizationId: true,
			updatedAt: true,
		},
		orderBy: { updatedAt: "desc" },
	});
}

/**
 * Set a document as active and deactivate the previous active document of the same type.
 * Returns the IDs of the deactivated and activated documents for embedding management.
 */
export async function setDocumentActive(params: {
	documentId: string;
	projectId: string;
}): Promise<{ deactivatedDocId: string | null; activatedDocId: string }> {
	const { documentId, projectId } = params;

	// Get target document
	const targetDoc = await db.projectDocument.findUnique({
		where: { id: documentId },
		select: { id: true, type: true, projectId: true, isActive: true },
	});

	if (!targetDoc) {
		throw new Error("Document not found");
	}

	if (targetDoc.projectId !== projectId) {
		throw new Error("Document does not belong to project");
	}

	// Already active - no-op
	if (targetDoc.isActive) {
		return { deactivatedDocId: null, activatedDocId: documentId };
	}

	// Find current active doc of same type
	const currentActive = await db.projectDocument.findFirst({
		where: {
			projectId,
			type: targetDoc.type,
			isActive: true,
			id: { not: documentId },
		},
		select: { id: true },
	});

	// Deactivate current and activate target in a transaction
	await db.$transaction([
		...(currentActive
			? [
					db.projectDocument.update({
						where: { id: currentActive.id },
						data: { isActive: false },
					}),
				]
			: []),
		db.projectDocument.update({
			where: { id: documentId },
			data: { isActive: true },
		}),
	]);

	return {
		deactivatedDocId: currentActive?.id ?? null,
		activatedDocId: documentId,
	};
}
