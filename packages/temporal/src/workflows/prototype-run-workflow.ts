/**
 * Prototype Run Workflow (Fizzy #2611)
 *
 * Generates a clickable prototype page for one feature, off the request path.
 * The PrototypeRun row is the ledger the UI polls; this workflow advances it.
 *
 * Its input is the run id, plus the AI token for the design document when the
 * run needs one (the worker cannot sign tokens). Every activity loads the run and derives the
 * requester, organization, project and story from it, re-checking that the
 * requester may still place a page in the project, so nothing here trusts an
 * id a caller handed the workflow.
 *
 * When the project's repository is indexed but no design document can style
 * the page, the run first generates one (a document-generation child) and
 * resolves the style again. That step never fails the run: if it does not
 * produce a usable document, the page uses the default style and says why.
 *
 * Thin and deterministic: model calls, checks and writes are activities.
 */

import {
	ApplicationFailure,
	CancellationScope,
	ChildWorkflowFailure,
	executeChild,
	isCancellation,
	log,
	patched,
	proxyActivities,
	type RetryPolicy,
	workflowInfo,
} from "@temporalio/workflow";
import type {
	issueGenerationToken as IssueGenerationTokenFn,
	updateProjectDocumentStatus as UpdateProjectDocumentStatusFn,
} from "../activities/project-document-generation";
import type { assemblePrototypeContext as AssemblePrototypeContextFn } from "../activities/prototypes/assemble-prototype-context";
import type {
	draftPrototypeSpec as DraftPrototypeSpecFn,
	generatePrototype as GeneratePrototypeFn,
} from "../activities/prototypes/generate-prototype";
import type { preparePrototypeDesignDocument as PreparePrototypeDesignDocumentFn } from "../activities/prototypes/prototype-design-document";
import type {
	beginPrototypeRun as BeginPrototypeRunFn,
	cancelPrototypeRun as CancelPrototypeRunFn,
	finalizePrototypeRun as FinalizePrototypeRunFn,
} from "../activities/prototypes/prototype-run-job";
import type { resolvePrototypeStyle as ResolvePrototypeStyleFn } from "../activities/prototypes/resolve-prototype-style";
import type { savePrototypeFrame as SavePrototypeFrameFn } from "../activities/prototypes/save-prototype-frame";
import type { ResolvedPrototypeStyle } from "../lib/prototype/style-resolver";
import { PROJECT_DOCUMENT_GENERATION_ACTIVITY_TASK_QUEUE } from "../task-queues";
import { AI_NON_RETRYABLE_ERROR_TYPES } from "./ai-non-retryable-errors";
import { documentGenerationChildWorkflow } from "./document-generation-child";
import {
	PROTOTYPE_FAILURE_TYPES,
	PROTOTYPE_VALIDATION_FAILED_MESSAGE,
	prototypeFailureDetail,
} from "./prototype-failure-message";

/**
 * The billable steps. `maximumAttempts: 1`: a retry re-runs the generation and
 * bills it again, and the one repair the workflow allows is a decision made on
 * the checks' findings, not a blind retry. Liveness is the heartbeat.
 */
const { draftPrototypeSpec, generatePrototype } = proxyActivities<{
	draftPrototypeSpec: typeof DraftPrototypeSpecFn;
	generatePrototype: typeof GeneratePrototypeFn;
}>({
	startToCloseTimeout: "10 minutes",
	heartbeatTimeout: "60 seconds",
	retry: {
		maximumAttempts: 1,
		nonRetryableErrorTypes: [...AI_NON_RETRYABLE_ERROR_TYPES],
	},
});

const BOOKEND_RETRY: RetryPolicy = {
	initialInterval: "2s",
	backoffCoefficient: 2,
	maximumAttempts: 3,
	nonRetryableErrorTypes: [
		PROTOTYPE_FAILURE_TYPES.notPlaceable,
		PROTOTYPE_FAILURE_TYPES.storyUnavailable,
	],
};

/** Postgres-only and idempotent, so these retry freely. */
const {
	beginPrototypeRun,
	resolvePrototypeStyle,
	assemblePrototypeContext,
	finalizePrototypeRun,
	cancelPrototypeRun,
} = proxyActivities<{
	beginPrototypeRun: typeof BeginPrototypeRunFn;
	resolvePrototypeStyle: typeof ResolvePrototypeStyleFn;
	assemblePrototypeContext: typeof AssemblePrototypeContextFn;
	finalizePrototypeRun: typeof FinalizePrototypeRunFn;
	cancelPrototypeRun: typeof CancelPrototypeRunFn;
}>({
	startToCloseTimeout: "1 minute",
	retry: BOOKEND_RETRY,
});

/** Writes a page of up to 1.5 MB and its version row, so it gets longer than the other bookends. */
const { savePrototypeFrame } = proxyActivities<{
	savePrototypeFrame: typeof SavePrototypeFrameFn;
}>({
	startToCloseTimeout: "3 minutes",
	retry: BOOKEND_RETRY,
});

/** The design-document bookends, on the queue the document setup uses for them. */
const {
	preparePrototypeDesignDocument,
	issueGenerationToken,
	updateProjectDocumentStatus,
} = proxyActivities<{
	preparePrototypeDesignDocument: typeof PreparePrototypeDesignDocumentFn;
	issueGenerationToken: typeof IssueGenerationTokenFn;
	updateProjectDocumentStatus: typeof UpdateProjectDocumentStatusFn;
}>({
	taskQueue: PROJECT_DOCUMENT_GENERATION_ACTIVITY_TASK_QUEUE,
	startToCloseTimeout: "1 minute",
	retry: BOOKEND_RETRY,
});

/** Same budget as a document in the project setup. */
const DESIGN_DOCUMENT_CHILD_TIMEOUT_MS = 20 * 60_000;
/** Outlives the child, so a token is still valid for its last attempt. */
const DESIGN_DOCUMENT_TOKEN_EXPIRY_SECONDS = 3600;

/** Placement refusals end the run; anything else in the chain falls back. */
const RUN_ENDING_FAILURES: ReadonlySet<string> = new Set([
	PROTOTYPE_FAILURE_TYPES.notPlaceable,
	PROTOTYPE_FAILURE_TYPES.storyUnavailable,
]);

/**
 * Generates the project's design document, then resolves the style again
 * (Fizzy #2611). Writes the document's COMPLETE or FAILED bookend itself, as
 * the project setup does for its children. Returns null when the run was
 * cancelled meanwhile.
 */
async function styleAfterDesignDocument(
	runId: string,
	designDocumentAiToken: string | undefined,
): Promise<ResolvedPrototypeStyle | null> {
	const { workflowId } = workflowInfo();
	let documentId: string | undefined;
	try {
		const prepared = await preparePrototypeDesignDocument({
			runId,
			workflowId,
		});
		if (prepared === null) {
			return null;
		}
		documentId = prepared.documentId;
		// A run started before the API minted the token mints it here, which
		// needs the signing secret on the worker.
		const aiToken =
			designDocumentAiToken ??
			(
				await issueGenerationToken({
					userId: prepared.userId,
					organizationId: prepared.organizationId,
					expirySeconds: DESIGN_DOCUMENT_TOKEN_EXPIRY_SECONDS,
				})
			).aiToken;
		const child = await executeChild(documentGenerationChildWorkflow, {
			workflowId: `${workflowId}-design-doc`,
			// Where the API starts document generations, and their activities.
			taskQueue: "project-documents",
			workflowExecutionTimeout: DESIGN_DOCUMENT_CHILD_TIMEOUT_MS,
			args: [
				{
					projectId: prepared.projectId,
					documentId,
					documentType: "DESIGN_SYSTEM",
					userId: prepared.userId,
					organizationId: prepared.organizationId,
					aiToken,
				},
			],
		});
		await updateProjectDocumentStatus({
			documentId,
			status: "COMPLETE",
			progress: 100,
			...(child.liveRunId !== undefined && {
				liveRunId: child.liveRunId,
			}),
		});
		return await resolvePrototypeStyle({ runId });
	} catch (error) {
		if (isCancellation(error)) {
			throw error;
		}
		const { errorClass, detail } = prototypeFailureDetail(error);
		if (RUN_ENDING_FAILURES.has(errorClass)) {
			throw error;
		}
		log.warn(
			"Design document for the prototype failed; using the default style",
			{
				runId,
				errorClass,
				detail,
			},
		);
		// A child that failed on its own has already marked the document
		// FAILED with the real cause; overwriting it would hide that cause.
		const childRecordedFailure =
			error instanceof ChildWorkflowFailure &&
			error.cause instanceof ApplicationFailure;
		const keepChildError = patched("prototype-keep-child-document-error");
		if (documentId && !(keepChildError && childRecordedFailure)) {
			try {
				await updateProjectDocumentStatus({
					documentId,
					status: "FAILED",
					progress: 0,
					error: "The design document could not be generated.",
				});
			} catch {
				// Best effort: the run goes on with the default style.
			}
		}
		return await resolvePrototypeStyle({
			runId,
			designDocumentFailed: true,
		});
	}
}

export interface PrototypeRunWorkflowInput {
	runId: string;
	/** Minted by the API when the run must generate the design document first. */
	designDocumentAiToken?: string;
}

export type PrototypeRunOutcome =
	| { status: "SUCCEEDED"; frameId: string }
	| { status: "FAILED"; message: string }
	| { status: "CANCELLED" };

export async function prototypeRunWorkflow(
	input: PrototypeRunWorkflowInput,
): Promise<PrototypeRunOutcome> {
	const { runId } = input;
	const started = await beginPrototypeRun({ runId });
	if (!started) {
		return { status: "CANCELLED" };
	}

	const fail = async (message: string): Promise<PrototypeRunOutcome> => {
		await finalizePrototypeRun({ runId, status: "FAILED", error: message });
		return { status: "FAILED", message };
	};

	try {
		const resolved = await resolvePrototypeStyle({ runId });
		const style = resolved.designDocumentNeeded
			? await styleAfterDesignDocument(runId, input.designDocumentAiToken)
			: resolved;
		if (style === null) {
			return { status: "CANCELLED" };
		}
		const context = await assemblePrototypeContext({ runId });
		const spec = await draftPrototypeSpec({ runId, context });
		if (spec === null) {
			return { status: "CANCELLED" };
		}

		let page = await generatePrototype({ runId, context, spec, style });
		if (page === null) {
			return { status: "CANCELLED" };
		}
		if (page.problems.length > 0) {
			log.info("Prototype failed its checks; repairing once", {
				runId,
				problems: page.problems,
			});
			page = await generatePrototype({
				runId,
				context,
				spec,
				style,
				repair: { problems: page.problems, previousHtml: page.html },
			});
			if (page === null) {
				return { status: "CANCELLED" };
			}
			if (page.problems.length > 0) {
				log.warn("Prototype failed its checks after the repair", {
					runId,
					problems: page.problems,
				});
				return await fail(PROTOTYPE_VALIDATION_FAILED_MESSAGE);
			}
		}

		const saved = await savePrototypeFrame({
			runId,
			html: page.html,
			style,
		});
		if (saved === null) {
			return { status: "CANCELLED" };
		}
		const finished = await finalizePrototypeRun({
			runId,
			status: "SUCCEEDED",
		});
		return finished
			? { status: "SUCCEEDED", frameId: saved.frameId }
			: { status: "CANCELLED" };
	} catch (error) {
		if (isCancellation(error)) {
			await CancellationScope.nonCancellable(() =>
				cancelPrototypeRun({ runId }),
			);
			throw error;
		}
		const { message, errorClass, detail } = prototypeFailureDetail(error);
		log.error("Prototype run failed", { runId, errorClass, detail });
		return await fail(message);
	}
}
