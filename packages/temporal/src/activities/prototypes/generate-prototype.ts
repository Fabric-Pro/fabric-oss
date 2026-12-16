import { getBoundPromptForAgent } from "@repo/database";
import { logger } from "@repo/logs";
import { renderTemplate, type TemplateFormat } from "@repo/utils";
import { ApplicationFailure } from "@temporalio/activity";
import {
	PROTOTYPE_FALLBACK_BODY,
	PROTOTYPE_PROMPT_AGENT_KEY,
} from "@repo/utils/prototype-prompt";
import {
	applyPagePatches,
	parsePatchReply,
} from "../../lib/prototype/page-patches";
import {
	PROTOTYPE_PATCH_SYSTEM_PROMPT,
	PROTOTYPE_REQUIRED_RULES,
	PROTOTYPE_SPEC_SYSTEM_PROMPT,
	prototypeModeFor,
	prototypePromptVariables,
} from "../../lib/prototype/prototype-prompt-parts";
import type { ResolvedPrototypeStyle } from "../../lib/prototype/style-resolver";
import {
	stripHabitualMeta,
	validatePrototypeHtml,
} from "../../lib/prototype/validate-prototype";
import {
	generatePrototypeHtml,
	generatePrototypePatch,
	generatePrototypeSpec,
	PROTOTYPE_GENERATION_EMPTY_TYPE,
	PROTOTYPE_GENERATION_FAILED_TYPE,
	PROTOTYPE_HTML_ABORT_MS,
} from "../shared/frame-generation";
import { untrustedBlock } from "../shared/untrusted";
import { MAX_PAGE_TO_SEND_CHARS, pageToEdit } from "./base-page";
import { loadPrototypeRunAccess } from "./run-access";

const PROTOTYPE_TRUNCATED_PROBLEM =
	"The page was cut off before it ended. Keep every screen and write more compact code: small helper functions, sample data generated in loops, and icons and repeated markup defined once.";

/** The plan of a new version that edits the current page: no model call needed. */
const EDIT_PROTOTYPE_PLAN =
	"Keep the current page: its screens, navigation, sample data, layout and style. Change only what the page comments and the note ask for, and nothing else.";

export interface DraftPrototypeSpecInput {
	runId: string;
	context: string;
}

/**
 * The plan the page is built from: screens, navigation and synthetic data
 * (Fizzy #2611). Returns null when the run is no longer RUNNING, so a cancelled
 * run spends nothing more. A new version that edits the current page has a
 * fixed plan, so it spends no model call here.
 */
export async function draftPrototypeSpec(
	input: DraftPrototypeSpecInput,
): Promise<string | null> {
	const access = await loadPrototypeRunAccess(input.runId);
	if (access.status !== "RUNNING") {
		return null;
	}
	if (await pageToEdit(access)) {
		return EDIT_PROTOTYPE_PLAN;
	}
	const ask = access.iteration
		? "Plan the next version of a prototype for this feature. People commented on the current version: the plan must answer their comments and the note."
		: "Plan a prototype for this feature.";
	const { text: spec } = await generatePrototypeSpec({
		userId: access.userId,
		organizationId: access.organizationId,
		projectId: access.projectId,
		systemPrompt: PROTOTYPE_SPEC_SYSTEM_PROMPT,
		userPrompt: `${ask}\n\n${input.context}`,
	});
	return spec;
}

export interface GeneratePrototypeInput {
	runId: string;
	context: string;
	spec: string;
	style: ResolvedPrototypeStyle;
	/** Set on the one repair attempt: what the checks found in the previous page. */
	repair?: { problems: string[]; previousHtml: string };
}

export interface GeneratePrototypeResult {
	html: string;
	problems: string[];
}

async function prototypeSystemPrompt(input: {
	userId: string;
	organizationId: string;
	projectId: string;
	style: ResolvedPrototypeStyle;
}): Promise<{ systemPrompt: string; promptVersionId?: string }> {
	const bound = await getBoundPromptForAgent({
		agentName: PROTOTYPE_PROMPT_AGENT_KEY,
		documentType: "GENERAL",
		storyKind: null,
		userId: input.userId,
		organizationId: input.organizationId,
		projectId: input.projectId,
	});
	const rendered = await renderTemplate({
		format: (bound?.format as TemplateFormat | undefined) ?? "HANDLEBARS",
		template: bound?.version?.content ?? PROTOTYPE_FALLBACK_BODY,
		variables: prototypePromptVariables(input.style),
		escape: false,
	});
	if (rendered.error) {
		logger.warn("[prototype] prompt render failed; using raw body", {
			error: rendered.error,
		});
	}
	return {
		systemPrompt: `${rendered.rendered}\n\n${PROTOTYPE_REQUIRED_RULES}`,
		promptVersionId: bound?.version?.id,
	};
}

function repairInstructions(
	repair: NonNullable<GeneratePrototypeInput["repair"]>,
): string {
	const problems = repair.problems
		.map((problem) => `- ${problem}`)
		.join("\n");
	const previous =
		repair.previousHtml.length <= MAX_PAGE_TO_SEND_CHARS
			? `\n\nYour previous page, to fix rather than rewrite:\n\n${untrustedBlock("previous-page", repair.previousHtml)}`
			: "\n\nYour previous page was too large to send back; write a smaller one.";
	return `\n\nThe previous page failed these checks. Fix every one:\n${problems}${previous}`;
}

interface PatchAttempt {
	access: { userId: string; organizationId: string; projectId: string };
	runId: string;
	context: string;
	current: string;
}

/**
 * The next version of the page as edits to the current one (Fizzy #2611).
 * Null whenever the edits cannot make it: the model asked to rewrite, the
 * reply was cut off or had no usable edits, an edit's text was missing or
 * repeated, or the call failed. The caller then writes the whole page, as
 * before. A usage limit or a cancelled run still ends the run.
 */
async function pageFromPatches(input: PatchAttempt): Promise<string | null> {
	let reply: Awaited<ReturnType<typeof generatePrototypePatch>>;
	try {
		reply = await generatePrototypePatch({
			userId: input.access.userId,
			organizationId: input.access.organizationId,
			projectId: input.access.projectId,
			systemPrompt: PROTOTYPE_PATCH_SYSTEM_PROMPT,
			userPrompt: [
				"Make the next version of this prototype by editing the current page.",
				input.context,
				untrustedBlock("current-page", input.current),
			].join("\n\n"),
		});
	} catch (error) {
		if (
			error instanceof ApplicationFailure &&
			(error.type === PROTOTYPE_GENERATION_FAILED_TYPE ||
				error.type === PROTOTYPE_GENERATION_EMPTY_TYPE)
		) {
			logger.warn(
				"[prototype] edit call failed; writing the whole page",
				{
					runId: input.runId,
					type: error.type,
				},
			);
			return null;
		}
		throw error;
	}
	const parsed = reply.truncated
		? ({ kind: "unusable", reason: "the reply was cut off" } as const)
		: parsePatchReply(reply.text);
	if (parsed.kind === "document") {
		logger.info("[prototype] new version returned as a whole page", {
			runId: input.runId,
		});
		return parsed.html;
	}
	if (parsed.kind === "patches") {
		const applied = applyPagePatches(input.current, parsed.patches);
		if (applied.ok) {
			logger.info("[prototype] new version made from edits", {
				runId: input.runId,
				edits: parsed.patches.length,
			});
			return applied.html;
		}
		logger.warn("[prototype] edits did not apply; writing the whole page", {
			runId: input.runId,
			reason: applied.reason,
		});
		return null;
	}
	logger.info("[prototype] no edits to apply; writing the whole page", {
		runId: input.runId,
		reason:
			parsed.kind === "rewrite"
				? "the model asked to rewrite"
				: parsed.reason,
	});
	return null;
}

function checked(
	html: string,
	style: ResolvedPrototypeStyle,
	truncated: boolean,
): GeneratePrototypeResult {
	const page = stripHabitualMeta(html);
	const { problems } = validatePrototypeHtml(page, prototypeModeFor(style));
	return {
		html: page,
		problems: truncated
			? [PROTOTYPE_TRUNCATED_PROBLEM, ...problems]
			: problems,
	};
}

/**
 * Generates the page and runs the checks on it (Fizzy #2611). Returns null
 * when the run is no longer RUNNING. The workflow decides whether the problems
 * buy a repair; a page with problems is never saved. A new version that edits
 * the current page is first tried as edits to it, and written whole only when
 * the edits cannot make it; its repair gets the attempt to fix instead.
 */
export async function generatePrototype(
	input: GeneratePrototypeInput,
): Promise<GeneratePrototypeResult | null> {
	const access = await loadPrototypeRunAccess(input.runId);
	if (access.status !== "RUNNING") {
		return null;
	}
	const current = await pageToEdit(access);
	let spentOnEdits = 0;
	if (current && !input.repair) {
		const startedAt = Date.now();
		const patched = await pageFromPatches({
			access,
			runId: input.runId,
			context: input.context,
			current,
		});
		if (patched !== null) {
			return checked(patched, input.style, false);
		}
		spentOnEdits = Date.now() - startedAt;
	}
	const { systemPrompt, promptVersionId } = await prototypeSystemPrompt({
		userId: access.userId,
		organizationId: access.organizationId,
		projectId: access.projectId,
		style: input.style,
	});
	const userPrompt = [
		current
			? "Make the next version of this prototype."
			: "Build the prototype for this feature.",
		input.context,
		untrustedBlock("prototype-plan", input.spec),
		current && !input.repair
			? `The current page, to change rather than rewrite. Change only what the page comments and the note ask for, keep everything else as it is, and return the whole page:\n\n${untrustedBlock("current-page", current)}`
			: null,
	]
		.filter((part): part is string => part !== null)
		.join("\n\n");

	const page = await generatePrototypeHtml({
		userId: access.userId,
		organizationId: access.organizationId,
		projectId: access.projectId,
		systemPrompt,
		userPrompt: input.repair
			? `${userPrompt}${repairInstructions(input.repair)}`
			: userPrompt,
		promptVersionId,
		...(spentOnEdits > 0
			? { abortAfterMs: PROTOTYPE_HTML_ABORT_MS - spentOnEdits }
			: {}),
	});
	return checked(page.text, input.style, page.truncated);
}
