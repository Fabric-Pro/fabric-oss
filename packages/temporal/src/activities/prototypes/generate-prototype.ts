import { getBoundPromptForAgent } from "@repo/database";
import { logger } from "@repo/logs";
import { renderTemplate, type TemplateFormat } from "@repo/utils";
import {
	PROTOTYPE_FALLBACK_BODY,
	PROTOTYPE_PROMPT_AGENT_KEY,
} from "@repo/utils/prototype-prompt";
import {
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
	generatePrototypeSpec,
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

/**
 * Generates the page and runs the checks on it (Fizzy #2611). Returns null
 * when the run is no longer RUNNING. The workflow decides whether the problems
 * buy a repair; a page with problems is never saved. A new version that edits
 * the current page gets that page to change; its repair gets the attempt to fix
 * instead.
 */
export async function generatePrototype(
	input: GeneratePrototypeInput,
): Promise<GeneratePrototypeResult | null> {
	const access = await loadPrototypeRunAccess(input.runId);
	if (access.status !== "RUNNING") {
		return null;
	}
	const { systemPrompt, promptVersionId } = await prototypeSystemPrompt({
		userId: access.userId,
		organizationId: access.organizationId,
		projectId: access.projectId,
		style: input.style,
	});
	const current = await pageToEdit(access);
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
	});
	const html = stripHabitualMeta(page.text);
	const { problems } = validatePrototypeHtml(
		html,
		prototypeModeFor(input.style),
	);
	return {
		html,
		problems: page.truncated
			? [PROTOTYPE_TRUNCATED_PROBLEM, ...problems]
			: problems,
	};
}
