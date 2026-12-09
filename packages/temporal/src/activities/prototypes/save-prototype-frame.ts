import {
	createFrame,
	findFrameForSourceRun,
	setPrototypeRunFrame,
	updateFrame,
} from "@repo/database";
import { logger } from "@repo/logs";
import { PROTOTYPE_FRAME_SOURCE_RUN_TYPE } from "@repo/utils/frame-surfaces";
import { ApplicationFailure } from "@temporalio/activity";
import {
	type ResolvedPrototypeStyle,
	withoutPrototypeTokens,
	withPrototypeTokens,
} from "../../lib/prototype/style-resolver";
import { PROTOTYPE_FAILURE_TYPES } from "../../workflows/prototype-failure-message";
import { loadBasePrototypePage } from "./base-page";
import {
	loadPrototypeRunAccess,
	type PrototypeRunAccess,
	type PrototypeRunIteration,
} from "./run-access";

/** The run's one page, so a retried save finds it instead of writing a second. */
const PROTOTYPE_SOURCE_NODE_ID = "prototype";

const MAX_TITLE_CHARS = 120;

export interface SavePrototypeFrameInput {
	runId: string;
	html: string;
	style: ResolvedPrototypeStyle;
}

/** The page as saved: with exactly one copy of the style's token overrides. */
function savedContent(html: string, style: ResolvedPrototypeStyle): string {
	return style.tokens
		? withPrototypeTokens(withoutPrototypeTokens(html), style.tokens)
		: html;
}

/**
 * Writes a new version's page over the page it was made of, as its owner, so
 * the page keeps its URL, sharing and comments and the version it replaces
 * goes to its history. The block id names the run: a retried save that finds
 * it already written does not write the page again.
 */
async function saveNextVersion(
	access: PrototypeRunAccess,
	iteration: PrototypeRunIteration,
	input: SavePrototypeFrameInput,
): Promise<string> {
	const base = await loadBasePrototypePage(access, iteration);
	const blockId = `prototype-${access.runId}`;
	if (base.blockIds.includes(blockId)) {
		return base.frameId;
	}
	const updated = await updateFrame({
		id: base.frameId,
		userId: access.userId,
		organizationId: access.organizationId,
		projectId: access.projectId,
		blocks: [
			{
				id: blockId,
				type: "html",
				title:
					base.blockTitle ??
					access.story.title.slice(0, MAX_TITLE_CHARS),
				content: savedContent(input.html, input.style),
				language: "html",
			},
		],
		styleSource: input.style.source,
	});
	if (!updated) {
		throw ApplicationFailure.nonRetryable(
			`Prototype run ${access.runId} lost the page it was for before saving`,
			PROTOTYPE_FAILURE_TYPES.basePageUnavailable,
		);
	}
	return updated.id;
}

/**
 * Saves the checked page as the story's prototype frame (Fizzy #2611) and
 * links it on the run. Returns null when the run is no longer RUNNING, before
 * or after the page is written.
 *
 * Tenancy is re-checked from the run row first. The frame declares no runtime
 * tools (the create path refuses a prototype that does), starts shared with
 * named people only, and carries the style tokens as a stylesheet of its own
 * so the kit components take the resolved look. A new version of a page is
 * written over that page instead of creating one.
 */
export async function savePrototypeFrame(
	input: SavePrototypeFrameInput,
): Promise<{ frameId: string } | null> {
	const access = await loadPrototypeRunAccess(input.runId);
	if (access.status !== "RUNNING") {
		return null;
	}

	const frameId = access.iteration
		? await saveNextVersion(access, access.iteration, input)
		: await saveNewFrame(access, input);

	const linked = await setPrototypeRunFrame({
		runId: access.runId,
		frameId,
	});
	if (!linked) {
		// Cancelled between the status check and the link: the page stays (it
		// is the requester's own), but the run is not moved to SUCCEEDED.
		logger.warn("[prototype] run left RUNNING before its page was linked", {
			runId: access.runId,
			frameId,
		});
		return null;
	}
	return { frameId };
}

async function saveNewFrame(
	access: PrototypeRunAccess,
	input: SavePrototypeFrameInput,
): Promise<string> {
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
					content: savedContent(input.html, input.style),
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
	return frame.id;
}
