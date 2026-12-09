import { ORPCError } from "@orpc/client";
import { isAiImpersonatedRequest } from "@repo/ai/lib/chatgpt-plan/interactive-context";
import { issueAIToken } from "@repo/ai-token";
import {
	db,
	failStalePrototypeRun,
	findPrototypeRunStoryForFrame,
	getAccessibleFrameById,
	getFrameById,
	getPrototypeRunInProject,
	listPageRecords,
	listPrototypeRunsForStory,
	type PrototypeFeedbackItem,
	type PrototypeIterationMode,
} from "@repo/database";
import { isPrototypeFrame } from "@repo/utils/frame-surfaces";
import {
	COMMENTS_COLLECTION,
	PAGE_COMMENT_MAX_CHARS,
	PAGE_LIST_MAX,
} from "@repo/utils/page-limits";
import { resolveProjectPrototypeStyle } from "./project-prototype-style";
import { assertPrototypeProjectAccess } from "./prototype-access";
import { MAX_PROTOTYPE_FEEDBACK_COMMENTS } from "./prototype-idea";
import {
	PROTOTYPE_RUN_TIMEOUT_MINUTES,
	startPrototypeRun,
} from "./start-prototype-run";

/**
 * The prototype operations every transport shares (Fizzy #2611): the API's
 * procedures and the MCP gateway's tools call these, so both apply the same
 * flag, placement, story and disclosure rules. Each transport checks the
 * caller's project permission first and supplies the organization from its
 * own session, never from the input. Refusals are `ORPCError`s.
 */
export interface PrototypeCaller {
	organizationId: string | null;
	userId: string;
	userEmail: string;
}

/** The workflow's own timeout plus slack for a worker that is slow to report. */
const STALE_RUN_AFTER_MS = (PROTOTYPE_RUN_TIMEOUT_MINUTES + 5) * 60_000;
const TIMED_OUT_MESSAGE = "The run timed out";
/** Outlives the design document child's 20-minute budget and its queueing. */
const DESIGN_DOCUMENT_TOKEN_EXPIRY_SECONDS = 3600;

export interface RequestPrototypeInput {
	projectId: string;
	storyId: string;
	idea?: string;
	acknowledgeStyleDisclosure: boolean;
}

async function assertPrototypeableStory(
	projectId: string,
	storyId: string,
): Promise<{ id: string }> {
	const story = await db.userStory.findFirst({
		where: { id: storyId, projectId },
		select: { id: true, kind: true },
	});
	if (!story) {
		throw new ORPCError("NOT_FOUND", {
			message: "Feature not found in this project",
		});
	}
	if (story.kind === "BUG") {
		throw new ORPCError("BAD_REQUEST", {
			message: "Prototypes are generated for features, not bugs.",
		});
	}
	return story;
}

function assertDisclosureAcknowledged(
	required: boolean,
	acknowledged: boolean,
): void {
	if (required && !acknowledged) {
		throw new ORPCError("BAD_REQUEST", {
			message:
				"Confirm that the project's style material may be sent to your organization's AI model.",
		});
	}
}

async function issueDesignDocumentToken(
	caller: PrototypeCaller,
	organizationId: string,
): Promise<string> {
	return await issueAIToken({
		userId: caller.userId,
		organizationId,
		impersonated: isAiImpersonatedRequest(),
		source: "project-document-generation",
		expirySeconds: DESIGN_DOCUMENT_TOKEN_EXPIRY_SECONDS,
	});
}

function startedOrThrow(
	started: Awaited<ReturnType<typeof startPrototypeRun>>,
): { runId: string; status: "PENDING" | "RUNNING" } {
	if (!started.started) {
		throw new ORPCError("INTERNAL_SERVER_ERROR", {
			message: "Could not start the prototype. Please try again.",
		});
	}
	return { runId: started.runId, status: started.status };
}

export async function requestPrototype(
	caller: PrototypeCaller,
	input: RequestPrototypeInput,
): Promise<{ runId: string; status: "PENDING" | "RUNNING" }> {
	const { organizationId } = await assertPrototypeProjectAccess({
		organizationId: caller.organizationId,
		userId: caller.userId,
		projectId: input.projectId,
	});

	const story = await assertPrototypeableStory(
		input.projectId,
		input.storyId,
	);

	const style = await resolveProjectPrototypeStyle(input.projectId);
	assertDisclosureAcknowledged(
		style.disclosureRequired,
		input.acknowledgeStyleDisclosure,
	);

	const designDocumentAiToken = style.designDocumentNeeded
		? await issueDesignDocumentToken(caller, organizationId)
		: undefined;

	return startedOrThrow(
		await startPrototypeRun({
			organizationId,
			userId: caller.userId,
			projectId: input.projectId,
			storyId: story.id,
			idea: input.idea || null,
			designDocumentAiToken,
		}),
	);
}

export interface RequestPrototypeIterationInput {
	projectId: string;
	frameId: string;
	commentIds: string[];
	note?: string;
	mode: PrototypeIterationMode;
	acknowledgeStyleDisclosure: boolean;
}

/**
 * The page's shared comments with the requested ids, read through every page
 * of the list (oldest first) so a recent comment on a long thread is found.
 * Ids that are not comments on this page are ignored.
 */
async function loadRequestedComments(input: {
	frameId: string;
	organizationId: string;
	viewerUserId: string;
	commentIds: string[];
}): Promise<PrototypeFeedbackItem[]> {
	const wanted = new Set(input.commentIds);
	const found: PrototypeFeedbackItem[] = [];
	let cursor: string | undefined;
	while (wanted.size > 0) {
		const page = await listPageRecords({
			frameId: input.frameId,
			organizationId: input.organizationId,
			viewerUserId: input.viewerUserId,
			collection: COMMENTS_COLLECTION,
			scope: "shared",
			cursor,
			limit: PAGE_LIST_MAX,
		});
		for (const record of page.records) {
			const value = record.value;
			const text =
				value &&
				typeof value === "object" &&
				!Array.isArray(value) &&
				typeof value.text === "string"
					? value.text.trim()
					: "";
			if (wanted.delete(record.key) && text) {
				found.push({
					commentId: record.key,
					text: text.slice(0, PAGE_COMMENT_MAX_CHARS),
					author: record.createdBy.name,
				});
			}
		}
		if (!page.nextCursor) {
			break;
		}
		cursor = page.nextCursor;
	}
	return found;
}

/**
 * Starts a run that makes the next version of a prototype page from the
 * comments people left on it (Fizzy #2611). Only the page's owner may: every
 * page edit in Fabric is the owner's. "edit" changes the current page as the
 * feedback asks; "rebuild" generates it again from the feature with the
 * feedback as extra material. The comments are read here, as the caller, and
 * snapshotted on the run, so the worker never reads the page's store.
 */
export async function requestPrototypeIteration(
	caller: PrototypeCaller,
	input: RequestPrototypeIterationInput,
): Promise<{ runId: string; status: "PENDING" | "RUNNING" }> {
	const { organizationId } = await assertPrototypeProjectAccess({
		organizationId: caller.organizationId,
		userId: caller.userId,
		projectId: input.projectId,
	});

	const frame = await getFrameById({
		id: input.frameId,
		userId: caller.userId,
		organizationId,
		projectId: input.projectId,
	});
	if (!frame || !isPrototypeFrame(frame)) {
		throw new ORPCError("NOT_FOUND", {
			message: "Prototype page not found, or it is not yours to change.",
		});
	}

	const origin = await findPrototypeRunStoryForFrame({
		frameId: frame.id,
		projectId: input.projectId,
		organizationId,
	});
	if (!origin) {
		throw new ORPCError("BAD_REQUEST", {
			message:
				"This page was not generated from a feature, so a new version cannot be built for it. Generate a prototype from the feature instead.",
		});
	}
	const story = await assertPrototypeableStory(
		input.projectId,
		origin.storyId,
	);

	const note = input.note?.trim() || null;
	const feedback = await loadRequestedComments({
		frameId: frame.id,
		organizationId,
		viewerUserId: caller.userId,
		commentIds: input.commentIds.slice(0, MAX_PROTOTYPE_FEEDBACK_COMMENTS),
	});
	if (feedback.length === 0 && !note) {
		throw new ORPCError("BAD_REQUEST", {
			message: "Pick at least one comment or write a note.",
		});
	}

	// An edit keeps the page's own style, so only a page styled from the
	// design document sends the project's style material; a rebuild resolves
	// the style again, as a first generation does.
	const style =
		input.mode === "rebuild"
			? await resolveProjectPrototypeStyle(input.projectId)
			: null;
	assertDisclosureAcknowledged(
		style
			? style.disclosureRequired
			: frame.document.metadata?.styleSource === "design-system",
		input.acknowledgeStyleDisclosure,
	);
	const designDocumentAiToken = style?.designDocumentNeeded
		? await issueDesignDocumentToken(caller, organizationId)
		: undefined;

	return startedOrThrow(
		await startPrototypeRun({
			organizationId,
			userId: caller.userId,
			projectId: input.projectId,
			storyId: story.id,
			idea: note,
			designDocumentAiToken,
			iteration: {
				baseFrameId: frame.id,
				mode: input.mode,
				feedback,
			},
		}),
	);
}

type StoredRun = NonNullable<
	Awaited<ReturnType<typeof getPrototypeRunInProject>>
>;

/**
 * A run as a reader sees it. A run still PENDING or RUNNING past its
 * workflow's timeout can no longer finish (a worker that died, a cancel that
 * never landed), so reading it marks it FAILED, compare-and-set, instead of
 * leaving a watcher polling forever. The page is returned only when the
 * caller may open it: the run's `frameId` is never trusted on its own.
 */
async function presentRun(
	caller: PrototypeCaller & { organizationId: string },
	run: StoredRun,
) {
	const startedBefore = new Date(Date.now() - STALE_RUN_AFTER_MS);
	const timedOut =
		(run.status === "PENDING" || run.status === "RUNNING") &&
		run.startedAt < startedBefore &&
		(await failStalePrototypeRun({
			runId: run.id,
			startedBefore,
			error: TIMED_OUT_MESSAGE,
		}));

	const frame = run.frameId
		? await getAccessibleFrameById({
				id: run.frameId,
				userId: caller.userId,
				userEmail: caller.userEmail,
				organizationId: caller.organizationId,
			})
		: null;

	return {
		id: run.id,
		storyId: run.storyId,
		status: timedOut ? ("FAILED" as const) : run.status,
		error: timedOut ? TIMED_OUT_MESSAGE : run.error,
		frameId: frame ? frame.id : null,
		styleSource: run.styleSource,
		styleReason: run.styleReason,
		startedAt: run.startedAt,
		completedAt: run.completedAt,
	};
}

export type PrototypeRunView = Awaited<ReturnType<typeof presentRun>>;

export async function readPrototypeRun(
	caller: PrototypeCaller,
	input: { projectId: string; runId: string },
): Promise<PrototypeRunView> {
	const { organizationId } = caller;
	const run = organizationId
		? await getPrototypeRunInProject({
				runId: input.runId,
				projectId: input.projectId,
				organizationId,
			})
		: null;
	if (!run || !organizationId) {
		throw new ORPCError("NOT_FOUND", {
			message: "Prototype run not found",
		});
	}
	return await presentRun({ ...caller, organizationId }, run);
}

/** The caller's own runs on one feature, latest first, for a watcher to find again after a reload. */
export async function listStoryPrototypeRuns(
	caller: PrototypeCaller,
	input: { projectId: string; storyId: string },
): Promise<PrototypeRunView[]> {
	const { organizationId } = caller;
	if (!organizationId) {
		return [];
	}
	const runs = await listPrototypeRunsForStory({
		storyId: input.storyId,
		projectId: input.projectId,
		organizationId,
		userId: caller.userId,
	});
	return await Promise.all(
		runs.map((run) => presentRun({ ...caller, organizationId }, run)),
	);
}
