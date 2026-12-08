import { ORPCError } from "@orpc/client";
import { isAiImpersonatedRequest } from "@repo/ai/lib/chatgpt-plan/interactive-context";
import { issueAIToken } from "@repo/ai-token";
import {
	db,
	failStalePrototypeRun,
	getAccessibleFrameById,
	getPrototypeRunInProject,
	listPrototypeRunsForStory,
} from "@repo/database";
import { resolveProjectPrototypeStyle } from "./project-prototype-style";
import { assertPrototypeProjectAccess } from "./prototype-access";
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

export async function requestPrototype(
	caller: PrototypeCaller,
	input: RequestPrototypeInput,
): Promise<{ runId: string; status: "PENDING" | "RUNNING" }> {
	const { organizationId } = await assertPrototypeProjectAccess({
		organizationId: caller.organizationId,
		userId: caller.userId,
		projectId: input.projectId,
	});

	const story = await db.userStory.findFirst({
		where: { id: input.storyId, projectId: input.projectId },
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

	const style = await resolveProjectPrototypeStyle(input.projectId);
	if (style.disclosureRequired && !input.acknowledgeStyleDisclosure) {
		throw new ORPCError("BAD_REQUEST", {
			message:
				"Confirm that the project's style material may be sent to your organization's AI model.",
		});
	}

	const designDocumentAiToken = style.designDocumentNeeded
		? await issueAIToken({
				userId: caller.userId,
				organizationId,
				impersonated: isAiImpersonatedRequest(),
				source: "project-document-generation",
				expirySeconds: DESIGN_DOCUMENT_TOKEN_EXPIRY_SECONDS,
			})
		: undefined;

	const started = await startPrototypeRun({
		organizationId,
		userId: caller.userId,
		projectId: input.projectId,
		storyId: story.id,
		idea: input.idea || null,
		designDocumentAiToken,
	});
	if (!started.started) {
		throw new ORPCError("INTERNAL_SERVER_ERROR", {
			message: "Could not start the prototype. Please try again.",
		});
	}
	return { runId: started.runId, status: started.status };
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
