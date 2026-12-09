import {
	createPrototypeRun,
	failPendingPrototypeRun,
	findActivePrototypeRun,
	type PrototypeFeedbackItem,
	type PrototypeIterationMode,
	setPrototypeRunWorkflowId,
} from "@repo/database";
import { getTemporalClient } from "@repo/temporal";
import { withCorrelationMemo } from "../../../lib/temporal-correlation";

/**
 * How long a run's workflow may live. A run still PENDING or RUNNING well past
 * it can no longer finish, so reading it fails it (see `getPrototypeRun`).
 */
export const PROTOTYPE_RUN_TIMEOUT_MINUTES = 45;

export interface StartPrototypeRunInput {
	organizationId: string;
	userId: string;
	projectId: string;
	storyId: string;
	idea: string | null;
	/**
	 * Minted here when the run must generate the design document first: the
	 * worker has no token signing secret, so it cannot mint one itself.
	 */
	designDocumentAiToken?: string;
	/** Set when the run makes the next version of an existing prototype page. */
	iteration?: {
		baseFrameId: string;
		mode: PrototypeIterationMode;
		feedback: PrototypeFeedbackItem[];
	};
}

export type StartPrototypeRunResult =
	| { started: true; runId: string; status: "PENDING" | "RUNNING" }
	| { started: false; runId: string };

/**
 * Claims a PrototypeRun row and starts its workflow (Fizzy #2611). A run the
 * same requester already has in flight for the story (or, for a new version,
 * for the same page) is returned instead of a second one. When Temporal does not take the workflow the row is marked
 * FAILED, so the client never polls a PENDING run forever.
 */
export async function startPrototypeRun(
	input: StartPrototypeRunInput,
): Promise<StartPrototypeRunResult> {
	const active = await findActivePrototypeRun({
		userId: input.userId,
		storyId: input.storyId,
		baseFrameId: input.iteration?.baseFrameId ?? null,
	});
	if (active) {
		return {
			started: true,
			runId: active.id,
			status: active.status as "PENDING" | "RUNNING",
		};
	}

	const { designDocumentAiToken, iteration, ...runInput } = input;
	const run = await createPrototypeRun({ ...runInput, ...iteration });
	try {
		const client = await getTemporalClient();
		const workflowId = `prototype-run-${run.id}`;
		await client.workflow.start(
			"prototypeRunWorkflow",
			withCorrelationMemo({
				taskQueue: "ai-chat",
				workflowId,
				workflowExecutionTimeout: `${PROTOTYPE_RUN_TIMEOUT_MINUTES} minutes`,
				args: [
					{
						runId: run.id,
						...(designDocumentAiToken && { designDocumentAiToken }),
					},
				],
			}),
		);
		await setPrototypeRunWorkflowId({ runId: run.id, workflowId });
		return { started: true, runId: run.id, status: "PENDING" };
	} catch {
		await failPendingPrototypeRun({
			runId: run.id,
			error: "The prototype run could not be started. Try again.",
		});
		return { started: false, runId: run.id };
	}
}
