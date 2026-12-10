/**
 * Pre-investigation: everything Fabric can settle about a backlog item before
 * a person takes it. Many items hold a preparatory step that needs no
 * developer: find where something lives, list the places a change touches,
 * read what a prompt or rule says, check what blocks it. Fabric does that
 * step and hands the item on with the answer.
 *
 *   1. Assessment: one call scores each item 0-100 for how much a lookup in
 *      the project's sources would settle, with the reason and the questions.
 *   2. Selection: automatically every item at or above the project's
 *      threshold, or on request exactly the items a person picked.
 *   3. Investigation: per selected item, a read-only agent searches the
 *      project's code, Living Memory, decisions, documents and work items,
 *      starting from what an earlier run already found.
 *   4. Structure: its report becomes the stored shape, with file and line
 *      references pinned to the indexed commits.
 *
 * Additive and degradation-safe: it never changes the proposal's changes,
 * and a failure returns a "failed" result instead of throwing, so the
 * proposal stays as it was.
 */

import type {
	ChangeInvestigation,
	InvestigationAssessment,
	InvestigationSnapshot,
	ProposalInvestigation,
} from "@repo/agent-types";
import { extractProposalInvestigation } from "@repo/agent-types";
import type { AiJobKey, ToolSet } from "@repo/ai";
import {
	generateText,
	getAIModelWithMetadata,
	isStepCount,
	NoObjectGeneratedError,
	Output,
} from "@repo/ai";
import { computeScaledOutputTokenBudget } from "@repo/ai/lib/output-token-budget";
import { requireStructuredOutput } from "@repo/ai/lib/structured-output";
import { makeStepCacheBreakpoint } from "@repo/ai/prompt-cache";
import { logger } from "@repo/logs";
import { z } from "zod";
import { loadCodeSnapshots } from "./snapshot";
import { buildInvestigationTools } from "./tools";

export interface InvestigationChangeInput {
	/** Position in `proposal.changes`. */
	index: number;
	type: string;
	action: string;
	title: string;
	description?: string | null;
	acceptanceCriteria?: string | null;
	reasoning?: string | null;
}

export interface RunProposalInvestigationInput {
	projectId: string;
	userId: string;
	organizationId?: string;
	jobType?: AiJobKey;
	projectName?: string;
	changes: InvestigationChangeInput[];
	/** The discussion the proposal came from (for example the transcript). */
	sourceText?: string | null;
	/** Called after every agent step, so a long run keeps its activity alive. */
	heartbeat?: () => void;
	/**
	 * Automatic run: investigate the items whose need score reaches this
	 * (0-100; 101 investigates nothing). Ignored when `only` is set.
	 */
	threshold?: number;
	/** A person's request: investigate exactly these item indexes. */
	only?: number[];
	/**
	 * The earlier result: its findings are kept for items not investigated
	 * again, and given to the agent as what is already known.
	 */
	previous?: ProposalInvestigation | null;
}

/** The project setting's default: investigate automatically from 80. */
export const DEFAULT_PRE_INVESTIGATE_THRESHOLD = 80;

/** How much of a report is kept when it could not be structured. */
const UNSTRUCTURED_REPORT_CHARS = 12_000;

export {
	effectiveThreshold,
	INVESTIGATE_NONE_THRESHOLD,
} from "./threshold";
/** Below this an item gets no questions and shows no score badge. */
export const MIN_USEFUL_SCORE = 30;

/** At most this many changes are investigated per proposal. */
export const MAX_INVESTIGATED_CHANGES = 5;
const AGENT_MAX_STEPS = 14;
const AGENT_TIMEOUT_MS = 180_000;
const STRUCTURE_TIMEOUT_MS = 60_000;
const TRIAGE_TIMEOUT_MS = 45_000;
const SOURCE_TEXT_CHARS = 12_000;
/** Changes investigated at the same time. */
const INVESTIGATION_CONCURRENCY = 3;
const FINAL_REPORT_REQUEST =
	"Stop using tools. Write the final report now from what you found, in the format the instructions ask for. Say plainly which questions the sources did not answer.";
const CHANGE_TEXT_CHARS = 4_000;

/**
 * A failure message with the underlying reason, so the person (and whoever
 * they ask) sees why without the worker's logs: a timeout, a model the
 * provider refused, a missing tool.
 */
export function withReason(message: string, reason: string | null): string {
	const detail = reason?.replace(/\s+/g, " ").trim();
	return detail ? `${message} ${clip(detail, 300)}` : message;
}

function clip(text: string | null | undefined, max: number): string {
	const value = (text ?? "").trim();
	return value.length > max ? `${value.slice(0, max)}\n[… cut …]` : value;
}

function describeChange(change: InvestigationChangeInput): string {
	return [
		`Change ${change.index} (${change.action} ${change.type}): ${change.title}`,
		change.description
			? `Description:\n${clip(change.description, CHANGE_TEXT_CHARS)}`
			: "",
		change.acceptanceCriteria
			? `Acceptance criteria:\n${clip(change.acceptanceCriteria, CHANGE_TEXT_CHARS)}`
			: "",
		change.reasoning
			? `Why it was proposed:\n${clip(change.reasoning, CHANGE_TEXT_CHARS)}`
			: "",
	]
		.filter(Boolean)
		.join("\n");
}

/** The change as the agent and the stored text see it: by title, no index. */
function describeItem(change: InvestigationChangeInput): string {
	return describeChange(change).replace(/^Change \d+ /, "Item ");
}

async function withTimeout<T>(
	run: (signal: AbortSignal) => Promise<T>,
	ms: number,
	label: string,
): Promise<T> {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			controller.abort();
			reject(new Error(`${label} timed out after ${ms}ms`));
		}, ms);
	});
	try {
		return await Promise.race([run(controller.signal), timeout]);
	} finally {
		if (timer) {
			clearTimeout(timer);
		}
	}
}

// -----------------------------------------------------------------------------
// Assessment
// -----------------------------------------------------------------------------

const AssessmentSchema = z
	.object({
		changes: z
			.array(
				z.object({
					changeIndex: z.union([z.number(), z.string()]),
					score: z.union([z.number(), z.string()]).optional(),
					reason: z.string().optional(),
					questions: z.array(z.string()).default([]),
				}),
			)
			.default([]),
	})
	.default({ changes: [] });

export interface TriagedChange {
	change: InvestigationChangeInput;
	questions: string[];
}

const GENERIC_QUESTION =
	"What can be settled from the project's sources before anyone works on this item: where it lives, what it affects, what the relevant code, prompts, rules or documents say now, and what blocks it?";

export function buildAssessmentPrompt(
	input: RunProposalInvestigationInput,
): string {
	return [
		"You prepare backlog items so the next person starts from ready answers instead of a task to go and look.",
		"Many items hold a preparatory step that needs no developer: find where something is implemented, list the places a change touches (files, prompts, settings, documents), read what a prompt, rule or document says now, check what blocks it, confirm whether a reported problem is real, research how something works. Fabric can do such a step now by reading the project's code, Living Memory, decisions, documents and backlog.",
		"Score every item 0-100 for how much such a pre-investigation would settle:",
		"- 90-100: the item itself asks to find, look up, list, check, research or investigate something in the code or documents, or its first step is exactly that.",
		"- 60-89: the work clearly depends on facts in the code or documents that the item does not state, or it reports a problem that the code or rules can confirm or refute.",
		"- 30-59: a lookup could help, but the item can go ahead without it.",
		"- 0-29: nothing to look up: a new build, a product or design decision, a meeting note.",
		"For every item scored 30 or more, write 1 to 4 concrete questions the pre-investigation must answer from the project's sources. Give each item a one-sentence reason.",
		"",
		input.sourceText
			? `DISCUSSION THE ITEMS CAME FROM:\n${clip(input.sourceText, SOURCE_TEXT_CHARS)}\n`
			: "",
		"ITEMS:",
		input.changes.map(describeChange).join("\n\n---\n\n"),
		"",
		"Return one entry per item: changeIndex (the Change number), score, reason, questions.",
	]
		.filter((line) => line !== "")
		.join("\n");
}

/** The model's scores, one per known item, clamped to 0-100. */
export function readAssessments(
	changes: InvestigationChangeInput[],
	raw: z.infer<typeof AssessmentSchema>,
): InvestigationAssessment[] {
	const byIndex = new Map(changes.map((c) => [c.index, c]));
	const out = new Map<number, InvestigationAssessment>();
	for (const entry of raw.changes) {
		const index = Number(entry.changeIndex);
		const change = byIndex.get(index);
		const value = Number(entry.score);
		if (!change || out.has(index) || !Number.isFinite(value)) {
			continue;
		}
		const score = Math.min(100, Math.max(0, Math.round(value)));
		out.set(index, {
			ref: { index, title: change.title },
			score,
			reason: (entry.reason ?? "").trim(),
			questions:
				score >= MIN_USEFUL_SCORE
					? entry.questions
							.map((q) => q.trim())
							.filter(Boolean)
							.slice(0, 4)
					: [],
		});
	}
	return [...out.values()].sort((a, b) => a.ref.index - b.ref.index);
}

/**
 * The items to investigate: exactly `only` when a person asked, otherwise
 * the items at or above the threshold, highest score first, within the
 * per-proposal limit.
 */
export function selectForInvestigation(
	changes: InvestigationChangeInput[],
	assessments: InvestigationAssessment[],
	options: { threshold: number; only?: number[] },
): TriagedChange[] {
	const assessed = new Map(assessments.map((a) => [a.ref.index, a]));
	const questionsOf = (index: number) => {
		const questions = assessed.get(index)?.questions ?? [];
		return questions.length > 0 ? questions : [GENERIC_QUESTION];
	};
	if (options.only) {
		const wanted = new Set(options.only);
		return changes
			.filter((change) => wanted.has(change.index))
			.slice(0, MAX_INVESTIGATED_CHANGES)
			.map((change) => ({
				change,
				questions: questionsOf(change.index),
			}));
	}
	return changes
		.map((change) => ({
			change,
			score: assessed.get(change.index)?.score ?? 0,
		}))
		.filter((entry) => entry.score >= options.threshold)
		.sort((a, b) => b.score - a.score)
		.slice(0, MAX_INVESTIGATED_CHANGES)
		.map(({ change }) => ({
			change,
			questions: questionsOf(change.index),
		}));
}

/** What an earlier run found about this item, as context for the agent. */
export function describePreviousFindings(
	previous: ProposalInvestigation | null | undefined,
	change: InvestigationChangeInput,
): string {
	const found = previous?.changes.find(
		(c) =>
			c.ref.index === change.index &&
			(!c.ref.title || c.ref.title === change.title),
	);
	if (!previous || !found) {
		return "";
	}
	const commits = previous.snapshots
		.map((s) => `${s.repository}@${s.commitSha.slice(0, 12)}`)
		.join(", ");
	const lines = [
		`ALREADY KNOWN from the pre-investigation on ${previous.checkedAt.slice(0, 10)}${commits ? ` at ${commits}` : ""}:`,
		found.summary,
		...found.answers.map((a) => `- ${a.question} ${a.answer}`),
		...found.affected.map(
			(a) =>
				`- ${a.ref}${a.lines ? `:${a.lines}` : ""}${a.describes ? ` (${a.describes})` : ""}: ${a.problem}`,
		),
		...found.blockers.map((b) => `- Blocker: ${b}`),
		"Start from this. Check whether it still holds (the item or the code may have changed), look only into what is new or still open, and say in the report what changed since then.",
	];
	return clip(lines.filter(Boolean).join("\n"), 8_000);
}

// -----------------------------------------------------------------------------
// Investigation agent
// -----------------------------------------------------------------------------

export function buildAgentInstructions(
	snapshots: InvestigationSnapshot[],
): string {
	const codeState =
		snapshots.length > 0
			? snapshots
					.map(
						(s) =>
							`- ${s.repository}${s.branch ? ` (${s.branch})` : ""} at commit ${s.commitSha.slice(0, 12)}`,
					)
					.join("\n")
			: "- No code index is ready; code_tree and code_file_get may still read the connected repository.";
	return [
		"You do the preparatory step of one backlog item in a software project before any person works on it: find, list, read, check or research what the item needs from the project's sources. Your answers go into the item so the next person starts from ready material instead of a task to go and look.",
		"",
		"Rules:",
		"- Use the tools. Read the code, Living Memory, decisions, documents and existing work items. Never guess: when the sources do not answer a question, say so.",
		"- Read only. You never change code, prompts or work items.",
		"- Cite every code finding with the repository path and line numbers. Read files with code_file_get and startLine so the lines are numbered. Also say in words what the place is (function, prompt section, setting), because lines move.",
		"- Quote the exact current text you found (code lines, prompt text, rule text) and, when a text change solves the problem, give the replacement text. For behavior changes describe the fix in words; do not write code.",
		"- Only for a reported bug or problem, decide: confirmed bug (the code breaks a rule or the docs), works as designed (quote the rule it follows), rule conflict (quote both rules), already fixed or duplicate (name it), or cannot tell (say what is missing).",
		"- Name blockers and open questions only a person can answer, and the role that must answer (for example product, design, a developer).",
		"- Refer to the item by its title, never by a number.",
		"- Stop searching when the questions are answered or the sources are exhausted, and always end with the report.",
		"",
		"Code state you are reading:",
		codeState,
		"",
		"Finish with a plain-text report: answers to each question with evidence, the affected places (path, lines, what it is, current text, proposed text), conflicts, blockers, open questions, the verdict for a bug, and what the work item should ask for now.",
	].join("\n");
}

const StructureSchema = z
	.object({
		summary: z.string().default(""),
		verdict: z.string().optional(),
		answers: z
			.array(
				z.object({
					question: z.string(),
					answer: z.string(),
					evidence: z
						.array(
							z.object({
								source: z.string().optional(),
								ref: z.string(),
								lines: z
									.union([z.string(), z.number()])
									.optional(),
								describes: z.string().optional(),
								quote: z.string().optional(),
							}),
						)
						.default([]),
				}),
			)
			.default([]),
		affected: z
			.array(
				z.object({
					ref: z.string(),
					lines: z.union([z.string(), z.number()]).optional(),
					describes: z.string().optional(),
					problem: z.string(),
					current: z.string().optional(),
					proposed: z.string().optional(),
				}),
			)
			.default([]),
		conflicts: z
			.array(z.object({ first: z.string(), second: z.string() }))
			.default([]),
		blockers: z.array(z.string()).default([]),
		openQuestions: z
			.array(
				z.object({
					question: z.string(),
					askWhom: z.string().optional(),
				}),
			)
			.default([]),
		proposedAction: z.string().optional(),
	})
	.default({
		summary: "",
		answers: [],
		affected: [],
		conflicts: [],
		blockers: [],
		openQuestions: [],
	});

function buildStructurePrompt(triaged: TriagedChange, report: string): string {
	return [
		"Convert this investigation report into the requested structure. Copy facts, paths, line numbers and quotes exactly; add nothing that is not in the report.",
		"verdict only for a bug: confirmed_bug, works_as_designed, rule_conflict, already_fixed, duplicate or cannot_tell.",
		'lines as text such as "120-134".',
		'Refer to the item by its title, never as "Change N" or "Item N".',
		"",
		"ITEM:",
		describeItem(triaged.change),
		"",
		"QUESTIONS:",
		triaged.questions.map((q, i) => `${i + 1}. ${q}`).join("\n"),
		"",
		"REPORT:",
		clip(report, 30_000),
	].join("\n");
}

async function investigateChange(
	input: RunProposalInvestigationInput,
	triaged: TriagedChange,
	instructions: string,
	tools: Record<string, unknown>,
): Promise<ChangeInvestigation> {
	const operation = {
		userId: input.userId,
		organizationId: input.organizationId,
		projectId: input.projectId,
		...(input.jobType ? { jobType: input.jobType } : {}),
		featureKey: "backlog-update" as const,
	};
	const { model, metadata, trackUsage } = await getAIModelWithMetadata(
		{ taskType: "COMPLEX" },
		operation,
	);
	// Every agent step resends the whole conversation (tools, instructions,
	// earlier tool results). One rolling cache breakpoint on the last message
	// lets each step reuse the prefix the previous step wrote, on providers
	// that take it (Anthropic direct and Claude through the gateway).
	const prepareStep = makeStepCacheBreakpoint({
		provider: metadata.provider,
		modelString: metadata.modelString,
		hasTools: true,
	});
	const prompt = [
		input.projectName ? `Project: ${input.projectName}` : "",
		describeItem(triaged.change),
		"",
		"Answer these questions from the project's sources:",
		triaged.questions.map((q, i) => `${i + 1}. ${q}`).join("\n"),
		input.sourceText
			? `\nThe discussion it came from (for context):\n${clip(input.sourceText, 6_000)}`
			: "",
		describePreviousFindings(input.previous, triaged.change),
	]
		.filter((line) => line !== "")
		.join("\n");

	const agentRun = await withTimeout(
		(abortSignal) =>
			generateText({
				model,
				instructions,
				prompt,
				tools: tools as ToolSet,
				stopWhen: isStepCount(AGENT_MAX_STEPS),
				...(prepareStep ? { prepareStep } : {}),
				abortSignal,
				onStepFinish: () => input.heartbeat?.(),
			}),
		AGENT_TIMEOUT_MS,
		"proposal investigation agent",
	);
	trackUsage();
	let report = agentRun.text?.trim() ?? "";
	if (!report) {
		// The agent used its steps on tools without writing the report: ask
		// for it once, from what it found, with no more tools.
		const followUp = await withTimeout(
			(abortSignal) =>
				generateText({
					model,
					instructions,
					messages: [
						{ role: "user", content: prompt },
						...agentRun.response.messages,
						{ role: "user", content: FINAL_REPORT_REQUEST },
					],
					abortSignal,
				}),
			STRUCTURE_TIMEOUT_MS,
			"proposal investigation report",
		);
		trackUsage();
		report = followUp.text?.trim() ?? "";
	}
	if (!report) {
		throw new Error("The investigation produced no report.");
	}

	const structurePrompt = buildStructurePrompt(triaged, report);
	// The structured copy restates the report, so its output tracks the
	// report's length. Without an explicit budget some providers cut it at
	// their default (4,096 or 8,192 tokens) and the JSON no longer parses.
	const maxOutputTokens = computeScaledOutputTokenBudget(metadata, {
		inputChars: report.length,
		promptChars: structurePrompt.length,
	});
	let raw: z.infer<typeof StructureSchema>;
	try {
		const structured = await withTimeout(
			(abortSignal) =>
				requireStructuredOutput(
					generateText({
						model,
						output: Output.object({ schema: StructureSchema }),
						prompt: structurePrompt,
						...(maxOutputTokens !== undefined
							? { maxOutputTokens }
							: {}),
						abortSignal,
					}),
				),
			STRUCTURE_TIMEOUT_MS,
			"proposal investigation structuring",
		);
		trackUsage();
		raw = structured.output as z.infer<typeof StructureSchema>;
	} catch (error) {
		if (!NoObjectGeneratedError.isInstance(error)) {
			throw error;
		}
		// The investigation is done; only its structured copy failed. Keep
		// the report itself so the findings are not lost.
		logger.warn("[ProposalInvestigation] report kept unstructured", {
			projectId: input.projectId,
			changeIndex: triaged.change.index,
			finishReason: error.finishReason ?? null,
		});
		raw = {
			summary: clip(report, UNSTRUCTURED_REPORT_CHARS),
			answers: [],
			affected: [],
			conflicts: [],
			blockers: [],
			openQuestions: [],
		};
	}
	return {
		ref: { index: triaged.change.index, title: triaged.change.title },
		summary: raw.summary,
		...(raw.verdict
			? { verdict: raw.verdict as ChangeInvestigation["verdict"] }
			: {}),
		answers: raw.answers.map((a) => ({
			question: a.question,
			answer: a.answer,
			evidence: a.evidence.map((e) => ({
				source: e.source ?? "code",
				ref: e.ref,
				...(e.lines !== undefined ? { lines: String(e.lines) } : {}),
				...(e.describes ? { describes: e.describes } : {}),
				...(e.quote ? { quote: e.quote } : {}),
			})),
		})),
		affected: raw.affected.map((a) => ({
			ref: a.ref,
			problem: a.problem,
			...(a.lines !== undefined ? { lines: String(a.lines) } : {}),
			...(a.describes ? { describes: a.describes } : {}),
			...(a.current ? { current: a.current } : {}),
			...(a.proposed ? { proposed: a.proposed } : {}),
		})),
		conflicts: raw.conflicts,
		blockers: raw.blockers,
		openQuestions: raw.openQuestions,
		...(raw.proposedAction ? { proposedAction: raw.proposedAction } : {}),
	};
}

// -----------------------------------------------------------------------------
// Entry point
// -----------------------------------------------------------------------------

export async function assessChanges(
	input: RunProposalInvestigationInput,
): Promise<InvestigationAssessment[]> {
	const { model, trackUsage } = await getAIModelWithMetadata(
		{ taskType: "SIMPLE" },
		{
			userId: input.userId,
			organizationId: input.organizationId,
			projectId: input.projectId,
			...(input.jobType ? { jobType: input.jobType } : {}),
			featureKey: "backlog-update",
		},
	);
	const result = await withTimeout(
		(abortSignal) =>
			requireStructuredOutput(
				generateText({
					model,
					output: Output.object({ schema: AssessmentSchema }),
					prompt: buildAssessmentPrompt(input),
					abortSignal,
				}),
			),
		TRIAGE_TIMEOUT_MS,
		"pre-investigation assessment",
	);
	trackUsage();
	return readAssessments(
		input.changes,
		result.output as z.infer<typeof AssessmentSchema>,
	);
}

/**
 * Assess every item and investigate the selected ones. Never throws: any
 * failure is returned as `status: "failed"` with a short reason. An item
 * whose own investigation fails is left out; earlier findings for items not
 * investigated again are kept.
 */
export async function runProposalInvestigation(
	input: RunProposalInvestigationInput,
): Promise<ProposalInvestigation> {
	const startedAt = Date.now();
	const threshold = input.threshold ?? DEFAULT_PRE_INVESTIGATE_THRESHOLD;
	let snapshots: InvestigationSnapshot[] = [];
	let assessments: InvestigationAssessment[] = [];
	try {
		snapshots = await loadCodeSnapshots(input.projectId).catch(() => []);
		if (input.changes.length === 0) {
			return done(snapshots, keptFindings(input, []), [], threshold);
		}
		assessments = await assessChanges(input);
		input.heartbeat?.();
		const selected = selectForInvestigation(input.changes, assessments, {
			threshold,
			...(input.only ? { only: input.only } : {}),
		});
		if (selected.length === 0) {
			return done(
				snapshots,
				keptFindings(input, []),
				assessments,
				threshold,
			);
		}
		const tools = await buildInvestigationTools({
			projectId: input.projectId,
			userId: input.userId,
			organizationId: input.organizationId,
		});
		const instructions = buildAgentInstructions(snapshots);
		const results: ChangeInvestigation[] = [];
		// The first item failure, so a run where every item fails says why.
		let firstFailure: string | null = null;
		const queue = [...selected];
		const worker = async () => {
			for (let entry = queue.shift(); entry; entry = queue.shift()) {
				try {
					results.push(
						await investigateChange(
							input,
							entry,
							instructions,
							tools,
						),
					);
				} catch (error) {
					const reason =
						error instanceof Error ? error.message : String(error);
					firstFailure ??= reason;
					logger.warn(
						"[ProposalInvestigation] change investigation failed",
						{
							projectId: input.projectId,
							changeIndex: entry.change.index,
							reason,
						},
					);
				}
				input.heartbeat?.();
			}
		};
		await Promise.all(
			Array.from(
				{
					length: Math.min(
						INVESTIGATION_CONCURRENCY,
						selected.length,
					),
				},
				worker,
			),
		);
		logger.info("[ProposalInvestigation] finished", {
			projectId: input.projectId,
			assessed: assessments.length,
			selected: selected.length,
			investigated: results.length,
			durationMs: Date.now() - startedAt,
		});
		if (results.length === 0) {
			return failed(
				snapshots,
				withReason("No item could be investigated.", firstFailure),
				input,
				assessments,
				threshold,
			);
		}
		return done(
			snapshots,
			keptFindings(input, results),
			assessments,
			threshold,
		);
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		logger.warn("[ProposalInvestigation] investigation failed", {
			projectId: input.projectId,
			reason,
		});
		return failed(
			snapshots,
			withReason("The investigation could not run.", reason),
			input,
			assessments,
			threshold,
		);
	}
}

/** New findings plus the earlier ones for items not investigated again. */
function keptFindings(
	input: RunProposalInvestigationInput,
	results: ChangeInvestigation[],
): ChangeInvestigation[] {
	const fresh = new Set(results.map((r) => r.ref.index));
	const current = new Map(input.changes.map((c) => [c.index, c.title]));
	const earlier = (input.previous?.changes ?? []).filter(
		(c) =>
			!fresh.has(c.ref.index) &&
			current.has(c.ref.index) &&
			(!c.ref.title || c.ref.title === current.get(c.ref.index)),
	);
	return [...earlier, ...results].sort((a, b) => a.ref.index - b.ref.index);
}

function done(
	snapshots: InvestigationSnapshot[],
	changes: ChangeInvestigation[],
	assessments: InvestigationAssessment[],
	threshold: number,
): ProposalInvestigation {
	// Narrow our own output too, so the stored shape is the one readers accept.
	return (
		extractProposalInvestigation({
			status: "done",
			checkedAt: new Date().toISOString(),
			snapshots,
			changes,
			assessments,
			threshold,
		}) ?? {
			status: "failed",
			checkedAt: new Date().toISOString(),
			snapshots,
			changes: [],
			error: "The investigation result was malformed.",
		}
	);
}

/** A failed run keeps the earlier findings and the fresh scores, if any. */
function failed(
	snapshots: InvestigationSnapshot[],
	error: string,
	input: RunProposalInvestigationInput,
	assessments: InvestigationAssessment[],
	threshold: number,
): ProposalInvestigation {
	return {
		status: "failed",
		checkedAt: new Date().toISOString(),
		snapshots,
		changes: keptFindings(input, []),
		...(assessments.length > 0 ? { assessments } : {}),
		threshold,
		error,
	};
}
