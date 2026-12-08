import {
	createFrame,
	findFrameForSourceRun,
	setPrototypeRunFrame,
} from "@repo/database";
import { logger } from "@repo/logs";
import { PROTOTYPE_FRAME_SOURCE_RUN_TYPE } from "@repo/utils/frame-surfaces";
import {
	type ResolvedPrototypeStyle,
	withPrototypeTokens,
} from "../../lib/prototype/style-resolver";
import { loadPrototypeRunAccess } from "./run-access";

/** The run's one page, so a retried save finds it instead of writing a second. */
const PROTOTYPE_SOURCE_NODE_ID = "prototype";

const MAX_TITLE_CHARS = 120;

export interface SavePrototypeFrameInput {
	runId: string;
	html: string;
	style: ResolvedPrototypeStyle;
}

/**
 * Saves the checked page as the story's prototype frame (Fizzy #2611) and
 * links it on the run. Returns null when the run is no longer RUNNING, before
 * or after the page is written.
 *
 * Tenancy is re-checked from the run row first. The frame declares no runtime
 * tools (the create path refuses a prototype that does), starts shared with
 * named people only, and carries the style tokens as a stylesheet of its own
 * so the kit components take the resolved look.
 */
export async function savePrototypeFrame(
	input: SavePrototypeFrameInput,
): Promise<{ frameId: string } | null> {
	const access = await loadPrototypeRunAccess(input.runId);
	if (access.status !== "RUNNING") {
		return null;
	}

	const existing = await findFrameForSourceRun({
		userId: access.userId,
		organizationId: access.organizationId,
		projectId: access.projectId,
		sourceRunType: PROTOTYPE_FRAME_SOURCE_RUN_TYPE,
		sourceRunId: access.runId,
		sourceNodeId: PROTOTYPE_SOURCE_NODE_ID,
	});
	const frame =
		existing ??
		(await createFrame({
			userId: access.userId,
			organizationId: access.organizationId,
			projectId: access.projectId,
			storyId: access.story.id,
			title: `Prototype: ${access.story.title}`.slice(0, MAX_TITLE_CHARS),
			description: `Clickable prototype of "${access.story.title.slice(0, MAX_TITLE_CHARS)}" on sample data.`,
			blocks: [
				{
					id: `prototype-${access.runId}`,
					type: "html",
					title: access.story.title.slice(0, MAX_TITLE_CHARS),
					content: input.style.tokens
						? withPrototypeTokens(input.html, input.style.tokens)
						: input.html,
					language: "html",
				},
			],
			surface: "workspace",
			shareScope: "EMAILS_ONLY",
			sourceRunType: PROTOTYPE_FRAME_SOURCE_RUN_TYPE,
			sourceRunId: access.runId,
			sourceNodeId: PROTOTYPE_SOURCE_NODE_ID,
			styleSource: input.style.source,
		}));

	const linked = await setPrototypeRunFrame({
		runId: access.runId,
		frameId: frame.id,
	});
	if (!linked) {
		// Cancelled between the status check and the link: the page stays (it
		// is the requester's own), but the run is not moved to SUCCEEDED.
		logger.warn("[prototype] run left RUNNING before its page was linked", {
			runId: access.runId,
			frameId: frame.id,
		});
		return null;
	}
	return { frameId: frame.id };
}
