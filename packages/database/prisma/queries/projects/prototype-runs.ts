/**
 * Queries for PrototypeRun, the ledger of one "generate a prototype" run
 * (Fizzy #2611).
 *
 * The worker's writes are compare-and-set on the status they expect, so a run
 * cancelled while a step was in flight is never moved forward again, and a
 * retried bookend cannot overwrite a terminal state. The caller that starts a
 * run owns the tenancy check on creation; the worker re-checks placement
 * before it reads project data or writes the page.
 */

import { db } from "../../client";
import type { Prisma } from "../../generated/client";
import { hasProjectAccess } from "./projects";

const MAX_RUN_ERROR_LENGTH = 4000;
/** A design document generation that failed before writing anything. */
const EMPTY_FAILED_DOCUMENT = { status: "FAILED", content: "" } as const;

/**
 * Same rule as the readiness checklist's document read
 * (`packages/api/modules/projects/lib/readiness/evidence.ts`): a usable
 * document, or one being re-run that still holds its previous content.
 */
const USABLE_DOCUMENT_STATUSES = ["COMPLETE", "REVIEW"] as const;
const RERUNNING_DOCUMENT_STATUSES = ["QUEUED", "GENERATING", "FAILED"] as const;

/** Whether the project has any active DESIGN_SYSTEM document, and its state. */
export type DesignDocPresence = "none" | "generating" | "exists";

export interface PrototypeStyleSignalsRecord {
	usesFabricUiKit: boolean;
	designDoc: { id: string; markdown: string } | null;
	designDocPresence: DesignDocPresence;
	repoIndexed: boolean;
}

/**
 * What a prototype's style is resolved from: the project's Fabric UI kit
 * setting, its latest usable DESIGN_SYSTEM document, and whether its codebase
 * is indexed. The repository signal is the readiness checklist's durable one
 * (a full index completed once, on a project with an ACTIVE repository
 * integration), narrowed to RAG code search, the only mode that reads the
 * index. Callers check project access first.
 */
export async function getPrototypeStyleSignals(
	projectId: string,
): Promise<PrototypeStyleSignalsRecord> {
	const [
		project,
		designDoc,
		anyDesignDoc,
		generatingDesignDoc,
		codeIndex,
		activeRepositories,
		ragSettings,
	] = await Promise.all([
		db.project.findUnique({
			where: { id: projectId },
			select: { usesFabricUiKit: true },
		}),
		db.projectDocument.findFirst({
			where: {
				projectId,
				type: "DESIGN_SYSTEM",
				isActive: true,
				OR: [
					{ status: { in: [...USABLE_DOCUMENT_STATUSES] } },
					{
						status: { in: [...RERUNNING_DOCUMENT_STATUSES] },
						content: { not: "" },
					},
				],
			},
			orderBy: { updatedAt: "desc" },
			select: { id: true, content: true },
		}),
		// A generation that failed before writing anything is no document:
		// the next run may generate one again.
		db.projectDocument.findFirst({
			where: {
				projectId,
				type: "DESIGN_SYSTEM",
				isActive: true,
				NOT: EMPTY_FAILED_DOCUMENT,
			},
			select: { id: true },
		}),
		db.projectDocument.findFirst({
			where: {
				projectId,
				type: "DESIGN_SYSTEM",
				isActive: true,
				status: { in: ["QUEUED", "GENERATING"] },
			},
			select: { id: true },
		}),
		db.projectCodeIndex.findFirst({
			where: { projectId, lastFullIndexAt: { not: null } },
			select: { id: true },
		}),
		db.projectRepositoryIntegration.count({
			where: { projectId, status: "ACTIVE" },
		}),
		db.projectRagSettings.findUnique({
			where: { projectId },
			select: { codeSearchMode: true },
		}),
	]);
	return {
		usesFabricUiKit: project?.usesFabricUiKit ?? false,
		designDoc: designDoc
			? { id: designDoc.id, markdown: designDoc.content }
			: null,
		designDocPresence: generatingDesignDoc
			? "generating"
			: anyDesignDoc
				? "exists"
				: "none",
		// Only RAG code search reads the index; a project switched away keeps
		// its old index, which the design document's code search then skips.
		repoIndexed:
			Boolean(codeIndex) &&
			activeRepositories > 0 &&
			ragSettings?.codeSearchMode === "RAG",
	};
}

/**
 * A run for one requester and story that has not finished yet, so a second
 * click joins it instead of paying for a duplicate generation. A first
 * generation (`baseFrameId` null) and a new version of one page are never the
 * same run, so neither joins the other.
 */
export async function findActivePrototypeRun(input: {
	userId: string;
	storyId: string;
	baseFrameId: string | null;
}) {
	return await db.prototypeRun.findFirst({
		where: {
			userId: input.userId,
			storyId: input.storyId,
			baseFrameId: input.baseFrameId,
			status: { in: ["PENDING", "RUNNING"] },
		},
		orderBy: { startedAt: "desc" },
		select: { id: true, status: true },
	});
}

/** How a new version of a prototype page is made from its feedback. */
export type PrototypeIterationMode = "edit" | "rebuild";

/** One comment a new version is built from, as snapshotted on the run. */
export interface PrototypeFeedbackItem {
	commentId: string;
	text: string;
	author: string;
}

export async function createPrototypeRun(input: {
	organizationId: string;
	userId: string;
	projectId: string;
	storyId: string;
	idea: string | null;
	baseFrameId?: string;
	mode?: PrototypeIterationMode;
	feedback?: PrototypeFeedbackItem[];
}) {
	const { feedback, ...rest } = input;
	return await db.prototypeRun.create({
		data: {
			...rest,
			...(feedback
				? { feedback: feedback as unknown as Prisma.InputJsonValue }
				: {}),
		},
		select: { id: true, status: true },
	});
}

/**
 * The feature a prototype page was generated from: the latest run in the
 * organization and project that wrote or updated that page. Null for a page no
 * run produced (a copy of a prototype, for one).
 */
export async function findPrototypeRunStoryForFrame(input: {
	frameId: string;
	projectId: string;
	organizationId: string;
}): Promise<{ storyId: string } | null> {
	return await db.prototypeRun.findFirst({
		where: {
			frameId: input.frameId,
			projectId: input.projectId,
			organizationId: input.organizationId,
		},
		orderBy: { startedAt: "desc" },
		select: { storyId: true },
	});
}

export async function setPrototypeRunWorkflowId(input: {
	runId: string;
	workflowId: string;
}): Promise<void> {
	await db.prototypeRun.update({
		where: { id: input.runId },
		data: { workflowId: input.workflowId },
	});
}

/** Fail a run that never reached RUNNING (its workflow did not start). */
export async function failPendingPrototypeRun(input: {
	runId: string;
	error: string;
}): Promise<boolean> {
	const res = await db.prototypeRun.updateMany({
		where: { id: input.runId, status: "PENDING" },
		data: {
			status: "FAILED",
			error: input.error.slice(0, MAX_RUN_ERROR_LENGTH),
			completedAt: new Date(),
		},
	});
	return res.count === 1;
}

/** A run as its project's readers see it; scoped to project and organization. */
const PROTOTYPE_RUN_VIEW_FIELDS = {
	id: true,
	storyId: true,
	status: true,
	error: true,
	frameId: true,
	styleSource: true,
	styleReason: true,
	startedAt: true,
	completedAt: true,
} as const;

/** How many of a requester's runs on one story a reader is shown, latest first. */
/**
 * The feature a prototype page was generated from, for a viewer who can open
 * that feature's project; null otherwise. Lets the page link back to the
 * feature without naming a project or feature to anyone outside it.
 */
export async function getPrototypeOriginForViewer(input: {
	frameId: string;
	organizationId: string;
	userId: string;
}) {
	const run = await db.prototypeRun.findFirst({
		where: { frameId: input.frameId, organizationId: input.organizationId },
		orderBy: { startedAt: "desc" },
		select: {
			project: { select: { id: true, name: true } },
			story: { select: { id: true, title: true } },
		},
	});
	if (!run || !(await hasProjectAccess(run.project.id, input.userId))) {
		return null;
	}
	return { project: run.project, story: run.story };
}

const MAX_LISTED_PROTOTYPE_RUNS = 10;

/**
 * The requester's own first generations on one story, latest first, within the
 * organization. A new version of a page is followed on that page, not here.
 */
export async function listPrototypeRunsForStory(input: {
	storyId: string;
	projectId: string;
	organizationId: string;
	userId: string;
}) {
	return await db.prototypeRun.findMany({
		where: {
			storyId: input.storyId,
			projectId: input.projectId,
			organizationId: input.organizationId,
			userId: input.userId,
			baseFrameId: null,
		},
		orderBy: { startedAt: "desc" },
		take: MAX_LISTED_PROTOTYPE_RUNS,
		select: PROTOTYPE_RUN_VIEW_FIELDS,
	});
}

export async function getPrototypeRunInProject(input: {
	runId: string;
	projectId: string;
	organizationId: string;
}) {
	return await db.prototypeRun.findFirst({
		where: {
			id: input.runId,
			projectId: input.projectId,
			organizationId: input.organizationId,
		},
		select: PROTOTYPE_RUN_VIEW_FIELDS,
	});
}

export async function getPrototypeRunForWorker(runId: string) {
	return await db.prototypeRun.findUnique({
		where: { id: runId },
		select: {
			id: true,
			organizationId: true,
			userId: true,
			projectId: true,
			storyId: true,
			status: true,
			idea: true,
			frameId: true,
			baseFrameId: true,
			mode: true,
			feedback: true,
		},
	});
}

/** PENDING → RUNNING. False when the run was cancelled before a worker picked it up. */
export async function markPrototypeRunRunning(runId: string): Promise<boolean> {
	const res = await db.prototypeRun.updateMany({
		where: { id: runId, status: "PENDING" },
		data: { status: "RUNNING", startedAt: new Date() },
	});
	return res.count === 1;
}

export async function recordPrototypeRunStyle(input: {
	runId: string;
	styleSource: string;
	styleReason: string;
	defaultedFields: string[];
	designDocumentId: string | null;
}): Promise<boolean> {
	const res = await db.prototypeRun.updateMany({
		where: { id: input.runId, status: "RUNNING" },
		data: {
			styleSource: input.styleSource,
			styleReason: input.styleReason,
			defaultedFields: input.defaultedFields as Prisma.InputJsonValue,
			// A run that generated its own design document keeps pointing at it
			// even when the style it ended with did not come from it.
			...(input.designDocumentId
				? { designDocumentId: input.designDocumentId }
				: {}),
		},
	});
	return res.count === 1;
}

export async function setPrototypeRunFrame(input: {
	runId: string;
	frameId: string;
}): Promise<boolean> {
	const res = await db.prototypeRun.updateMany({
		where: { id: input.runId, status: "RUNNING" },
		data: { frameId: input.frameId },
	});
	return res.count === 1;
}

/** RUNNING → terminal. False when the run already left RUNNING (cancelled). */
export async function completePrototypeRun(input: {
	runId: string;
	status: "SUCCEEDED" | "FAILED";
	error?: string | null;
}): Promise<boolean> {
	const res = await db.prototypeRun.updateMany({
		where: { id: input.runId, status: "RUNNING" },
		data: {
			status: input.status,
			error: input.error
				? input.error.slice(0, MAX_RUN_ERROR_LENGTH)
				: null,
			completedAt: new Date(),
		},
	});
	return res.count === 1;
}

/** PENDING or RUNNING → CANCELLED, when the run's workflow was cancelled. */
export async function cancelPrototypeRun(runId: string): Promise<boolean> {
	const res = await db.prototypeRun.updateMany({
		where: { id: runId, status: { in: ["PENDING", "RUNNING"] } },
		data: { status: "CANCELLED", completedAt: new Date() },
	});
	return res.count === 1;
}

/**
 * Fail a run whose workflow can no longer be running: still PENDING or RUNNING
 * after `startedBefore`. Compare-and-set, so a run that finished meanwhile
 * keeps its own outcome.
 */
export async function failStalePrototypeRun(input: {
	runId: string;
	startedBefore: Date;
	error: string;
}): Promise<boolean> {
	const res = await db.prototypeRun.updateMany({
		where: {
			id: input.runId,
			status: { in: ["PENDING", "RUNNING"] },
			startedAt: { lt: input.startedBefore },
		},
		data: {
			status: "FAILED",
			error: input.error,
			completedAt: new Date(),
		},
	});
	return res.count === 1;
}

/**
 * The DESIGN_SYSTEM document a run generates before its page (Fizzy #2611):
 * the one an earlier attempt of the same workflow created, an earlier failed
 * generation that wrote nothing (taken over, so failures do not pile up), or a
 * new row GENERATING under that workflow id. Linked on the run either way.
 */
export async function ensurePrototypeDesignDocument(input: {
	runId: string;
	projectId: string;
	userId: string;
	organizationId: string;
	workflowId: string;
	title: string;
}): Promise<{ id: string }> {
	const document = await db.$transaction(async (tx) => {
		const existing = await tx.projectDocument.findFirst({
			where: {
				projectId: input.projectId,
				type: "DESIGN_SYSTEM",
				workflowId: input.workflowId,
			},
			orderBy: { createdAt: "asc" },
			select: { id: true },
		});
		if (existing) {
			return existing;
		}
		const failed = await tx.projectDocument.findFirst({
			where: {
				projectId: input.projectId,
				type: "DESIGN_SYSTEM",
				isActive: true,
				...EMPTY_FAILED_DOCUMENT,
			},
			orderBy: { createdAt: "asc" },
			select: { id: true },
		});
		if (failed) {
			const claimed = await tx.projectDocument.updateMany({
				where: { id: failed.id, ...EMPTY_FAILED_DOCUMENT },
				data: {
					status: "GENERATING",
					generationError: null,
					generationProgress: 0,
					generationStartedAt: new Date(),
					workflowId: input.workflowId,
				},
			});
			if (claimed.count === 1) {
				return failed;
			}
		}
		return await tx.projectDocument.create({
			data: {
				projectId: input.projectId,
				type: "DESIGN_SYSTEM",
				title: input.title,
				content: "",
				status: "GENERATING",
				generationProgress: 0,
				generationStartedAt: new Date(),
				userId: input.userId,
				organizationId: input.organizationId,
				workflowId: input.workflowId,
			},
			select: { id: true },
		});
	});
	await db.prototypeRun.updateMany({
		where: { id: input.runId, status: "RUNNING" },
		data: { designDocumentId: document.id },
	});
	return document;
}
