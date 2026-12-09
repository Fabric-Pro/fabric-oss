import { getFrameById } from "@repo/database";
import { logger } from "@repo/logs";
import {
	isPrototypeFrame,
	type PrototypeStyleSource,
} from "@repo/utils/frame-surfaces";
import { ApplicationFailure } from "@temporalio/activity";
import { withoutPrototypeTokens } from "../../lib/prototype/style-resolver";
import { PROTOTYPE_FAILURE_TYPES } from "../../workflows/prototype-failure-message";
import type { PrototypeRunAccess, PrototypeRunIteration } from "./run-access";

/** A page larger than this is not sent to the model, which then builds it again instead. */
export const MAX_PAGE_TO_SEND_CHARS = 200_000;

export interface BasePrototypePage {
	frameId: string;
	/** The page's first html block, as saved (with its token overrides). */
	html: string;
	blockTitle: string | undefined;
	blockIds: string[];
	styleSource: PrototypeStyleSource | undefined;
}

/**
 * The page a new version is made of (Fizzy #2611), read as the run's
 * requester: it must still be theirs, in the run's organization and project,
 * and still a prototype. Anything else ends the run, since waiting changes
 * none of it.
 */
export async function loadBasePrototypePage(
	access: PrototypeRunAccess,
	iteration: PrototypeRunIteration,
): Promise<BasePrototypePage> {
	const frame = await getFrameById({
		id: iteration.baseFrameId,
		userId: access.userId,
		organizationId: access.organizationId,
		projectId: access.projectId,
	});
	if (!frame || !isPrototypeFrame(frame)) {
		throw ApplicationFailure.nonRetryable(
			`Prototype run ${access.runId} cannot reach the page it was for`,
			PROTOTYPE_FAILURE_TYPES.basePageUnavailable,
		);
	}
	const block = frame.document.blocks.find((entry) => entry.type === "html");
	return {
		frameId: frame.id,
		html: block?.content ?? "",
		blockTitle: block?.title,
		blockIds: frame.document.blocks.map((entry) => entry.id),
		styleSource: frame.document.metadata?.styleSource,
	};
}

/**
 * The current page an "edit" run changes, without the token overrides the
 * save puts back. Null when the run does not edit, or when the page is too
 * large to send, in which case the run builds the page again from the feature
 * and the feedback.
 */
export async function pageToEdit(
	access: PrototypeRunAccess,
): Promise<string | null> {
	if (access.iteration?.mode !== "edit") {
		return null;
	}
	const base = await loadBasePrototypePage(access, access.iteration);
	const html = withoutPrototypeTokens(base.html);
	if (!html.trim() || html.length > MAX_PAGE_TO_SEND_CHARS) {
		logger.warn(
			"[prototype] current page not sent for editing; building it again",
			{ runId: access.runId, chars: html.length },
		);
		return null;
	}
	return html;
}
