/**
 * Proposal investigation result types.
 *
 * Before a person takes a backlog proposal, Fabric investigates the changes
 * that ask for an investigation (and every reported bug) against the
 * project's own context: its code, Living Memory, decisions and backlog. The
 * result is review material stored under `sourceMetadata.investigation`: what
 * was found, where (file and lines at a pinned commit), what is wrong, the
 * proposed text, blockers and open questions. It never changes code.
 *
 * Kept here so the producing activity and the web review surfaces share one
 * definition and one narrower.
 */

export type InvestigationStatus = "running" | "done" | "failed";

/** A bug change's verdict after reading the code and the rules. */
export type InvestigationVerdict =
	| "confirmed_bug"
	| "works_as_designed"
	| "rule_conflict"
	| "already_fixed"
	| "duplicate"
	| "cannot_tell";

export const INVESTIGATION_VERDICTS: readonly InvestigationVerdict[] = [
	"confirmed_bug",
	"works_as_designed",
	"rule_conflict",
	"already_fixed",
	"duplicate",
	"cannot_tell",
];

/** Where a finding was seen. File references carry lines and a description. */
export interface InvestigationEvidence {
	/** "code", "living_memory", "work_item", "decision" or "document". */
	source: string;
	/** Repository path, work item identifier or document title. */
	ref: string;
	/** "120-134" for code, when known. */
	lines?: string;
	/** What the place is, in words, so it can be found after lines move. */
	describes?: string;
	/** A short quote of the relevant text. */
	quote?: string;
}

/** One place the change affects, with the proposed text. */
export interface InvestigationAffectedItem {
	ref: string;
	lines?: string;
	describes?: string;
	problem: string;
	current?: string;
	proposed?: string;
}

export interface InvestigationAnswer {
	question: string;
	answer: string;
	evidence: InvestigationEvidence[];
}

export interface InvestigationConflict {
	first: string;
	second: string;
}

export interface InvestigationOpenQuestion {
	question: string;
	askWhom?: string;
}

/** The investigation of one proposal change. */
export interface ChangeInvestigation {
	ref: { index: number; title?: string };
	summary: string;
	verdict?: InvestigationVerdict;
	answers: InvestigationAnswer[];
	affected: InvestigationAffectedItem[];
	conflicts: InvestigationConflict[];
	blockers: string[];
	openQuestions: InvestigationOpenQuestion[];
	/** What the work item should now ask for, given the findings. */
	proposedAction?: string;
}

/** The code state the investigation read. */
export interface InvestigationSnapshot {
	repository: string;
	branch?: string;
	commitSha: string;
}

/**
 * How much an item needs a pre-investigation: 0-100, the AI's estimate that
 * a lookup in the project's sources settles something before anyone works
 * on it (find, list, check, research). An item at or above the project's
 * threshold is investigated automatically; below it a person decides.
 */
export interface InvestigationAssessment {
	ref: { index: number; title?: string };
	score: number;
	/** One sentence: why this score. */
	reason: string;
	/** What a pre-investigation would answer. */
	questions: string[];
}

export interface ProposalInvestigation {
	status: InvestigationStatus;
	/** ISO time the run started (running) or finished (done / failed). */
	checkedAt: string;
	snapshots: InvestigationSnapshot[];
	changes: ChangeInvestigation[];
	/** The need score of every item the last run assessed. */
	assessments?: InvestigationAssessment[];
	/** The project's automatic-run threshold when the run happened. */
	threshold?: number;
	/** Set when status is "failed". */
	error?: string;
}

const MAX_CHANGES = 50;
const MAX_LIST = 30;
const MAX_TEXT = 4000;

function text(value: unknown, max = MAX_TEXT): string | undefined {
	if (typeof value !== "string") {
		return undefined;
	}
	const trimmed = value.trim();
	if (!trimmed) {
		return undefined;
	}
	return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

function list<T>(
	value: unknown,
	map: (raw: Record<string, unknown>) => T | null,
): T[] {
	if (!Array.isArray(value)) {
		return [];
	}
	const out: T[] = [];
	for (const raw of value) {
		if (out.length >= MAX_LIST) {
			break;
		}
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
			continue;
		}
		const item = map(raw as Record<string, unknown>);
		if (item) {
			out.push(item);
		}
	}
	return out;
}

function strings(value: unknown): string[] {
	if (!Array.isArray(value)) {
		return [];
	}
	return value
		.map((entry) => text(entry))
		.filter((entry): entry is string => !!entry)
		.slice(0, MAX_LIST);
}

function evidenceOf(
	raw: Record<string, unknown>,
): InvestigationEvidence | null {
	const ref = text(raw.ref, 500);
	if (!ref) {
		return null;
	}
	return {
		source: text(raw.source, 40) ?? "code",
		ref,
		...(text(raw.lines, 40) ? { lines: text(raw.lines, 40) } : {}),
		...(text(raw.describes, 500)
			? { describes: text(raw.describes, 500) }
			: {}),
		...(text(raw.quote, 1000) ? { quote: text(raw.quote, 1000) } : {}),
	};
}

function changeOf(raw: Record<string, unknown>): ChangeInvestigation | null {
	const ref = raw.ref as Record<string, unknown> | undefined;
	const index = ref?.index;
	if (typeof index !== "number" || !Number.isInteger(index) || index < 0) {
		return null;
	}
	const verdict = INVESTIGATION_VERDICTS.find((v) => v === raw.verdict);
	const title = text(ref?.title, 300);
	return {
		ref: title ? { index, title } : { index },
		summary: text(raw.summary) ?? "",
		...(verdict ? { verdict } : {}),
		answers: list(raw.answers, (a) => {
			const question = text(a.question, 500);
			const answer = text(a.answer);
			return question && answer
				? { question, answer, evidence: list(a.evidence, evidenceOf) }
				: null;
		}),
		affected: list(raw.affected, (a) => {
			const itemRef = text(a.ref, 500);
			const problem = text(a.problem);
			if (!itemRef || !problem) {
				return null;
			}
			return {
				ref: itemRef,
				problem,
				...(text(a.lines, 40) ? { lines: text(a.lines, 40) } : {}),
				...(text(a.describes, 500)
					? { describes: text(a.describes, 500) }
					: {}),
				...(text(a.current) ? { current: text(a.current) } : {}),
				...(text(a.proposed) ? { proposed: text(a.proposed) } : {}),
			};
		}),
		conflicts: list(raw.conflicts, (c) => {
			const first = text(c.first);
			const second = text(c.second);
			return first && second ? { first, second } : null;
		}),
		blockers: strings(raw.blockers),
		openQuestions: list(raw.openQuestions, (q) => {
			const question = text(q.question, 1000);
			if (!question) {
				return null;
			}
			const askWhom = text(q.askWhom, 100);
			return askWhom ? { question, askWhom } : { question };
		}),
		...(text(raw.proposedAction)
			? { proposedAction: text(raw.proposedAction) }
			: {}),
	};
}

/** A 0-100 integer, or null. */
function score(value: unknown): number | null {
	const n = typeof value === "string" ? Number(value) : value;
	if (typeof n !== "number" || !Number.isFinite(n)) {
		return null;
	}
	return Math.min(100, Math.max(0, Math.round(n)));
}

function assessmentOf(
	raw: Record<string, unknown>,
): InvestigationAssessment | null {
	const ref = raw.ref as Record<string, unknown> | undefined;
	const index = ref?.index;
	const value = score(raw.score);
	if (
		typeof index !== "number" ||
		!Number.isInteger(index) ||
		index < 0 ||
		value === null
	) {
		return null;
	}
	const title = text(ref?.title, 300);
	return {
		ref: title ? { index, title } : { index },
		score: value,
		reason: text(raw.reason, 500) ?? "",
		questions: strings(raw.questions).slice(0, 4),
	};
}

/**
 * Narrow a persisted `sourceMetadata.investigation` value. Returns null when
 * it is absent or not shaped like an investigation, so every reader shows
 * nothing instead of throwing on malformed data.
 */
export function extractProposalInvestigation(
	value: unknown,
): ProposalInvestigation | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return null;
	}
	const bag = value as Record<string, unknown>;
	if (
		bag.status !== "running" &&
		bag.status !== "done" &&
		bag.status !== "failed"
	) {
		return null;
	}
	const checkedAt = text(bag.checkedAt, 40);
	if (!checkedAt) {
		return null;
	}
	const changes = list(bag.changes, changeOf).slice(0, MAX_CHANGES);
	const snapshots = list(bag.snapshots, (s) => {
		const repository = text(s.repository, 300);
		const commitSha = text(s.commitSha, 80);
		if (!repository || !commitSha) {
			return null;
		}
		const branch = text(s.branch, 200);
		return branch
			? { repository, branch, commitSha }
			: { repository, commitSha };
	});
	const error = text(bag.error, 500);
	const assessments = list(bag.assessments, assessmentOf).slice(
		0,
		MAX_CHANGES,
	);
	const threshold = score(bag.threshold);
	return {
		status: bag.status,
		checkedAt,
		snapshots,
		changes,
		...(assessments.length > 0 ? { assessments } : {}),
		...(threshold !== null ? { threshold } : {}),
		...(error ? { error } : {}),
	};
}

/** The need assessment of one change, or null. */
export function assessmentForChange(
	investigation: ProposalInvestigation | null | undefined,
	index: number,
): InvestigationAssessment | null {
	return (
		investigation?.assessments?.find((a) => a.ref.index === index) ?? null
	);
}

/** The investigation of one change, or null. */
export function investigationForChange(
	investigation: ProposalInvestigation | null | undefined,
	index: number,
): ChangeInvestigation | null {
	return investigation?.changes.find((c) => c.ref.index === index) ?? null;
}

// -----------------------------------------------------------------------------
// Findings as prompt context (drafting, bug re-evaluation)
// -----------------------------------------------------------------------------

const VERDICT_TEXT: Record<
	NonNullable<ChangeInvestigation["verdict"]>,
	string
> = {
	confirmed_bug: "confirmed bug",
	works_as_designed: "works as designed",
	rule_conflict: "conflict between rules",
	already_fixed: "already fixed",
	duplicate: "duplicate",
	cannot_tell: "cannot tell from the sources",
};

function place(ref: string, lines?: string, describes?: string): string {
	return `${ref}${lines ? `:${lines}` : ""}${describes ? ` (${describes})` : ""}`;
}

/**
 * One item's findings as context for a drafting or re-evaluation prompt: the
 * work item then builds on them instead of asking to investigate again.
 */
export function formatInvestigationForDrafting(
	investigation: ProposalInvestigation,
	change: ChangeInvestigation,
): string {
	const commits = investigation.snapshots
		.map((s) => `${s.repository}@${s.commitSha.slice(0, 12)}`)
		.join(", ");
	const lines: string[] = [
		`Investigation done before review on ${investigation.checkedAt.slice(0, 10)}${commits ? ` against ${commits}` : ""}. These findings are already established: the work item must build on them and must not ask to investigate them again. File and line references are valid for that commit.`,
	];
	if (change.summary) {
		lines.push(`Findings: ${change.summary}`);
	}
	if (change.verdict) {
		lines.push(`Verdict: ${VERDICT_TEXT[change.verdict]}.`);
	}
	if (change.affected.length > 0) {
		lines.push("Affected places:");
		for (const item of change.affected) {
			lines.push(
				`- ${place(item.ref, item.lines, item.describes)}: ${item.problem}${item.current ? `\n  Current: ${item.current}` : ""}${item.proposed ? `\n  Proposed: ${item.proposed}` : ""}`,
			);
		}
	}
	if (change.conflicts.length > 0) {
		lines.push("Conflicting rules:");
		for (const conflict of change.conflicts) {
			lines.push(`- ${conflict.first} / ${conflict.second}`);
		}
	}
	if (change.blockers.length > 0) {
		lines.push(
			`Blockers:\n${change.blockers.map((b) => `- ${b}`).join("\n")}`,
		);
	}
	if (change.openQuestions.length > 0) {
		lines.push(
			`Open questions:\n${change.openQuestions
				.map(
					(q) =>
						`- ${q.question}${q.askWhom ? ` (ask: ${q.askWhom})` : ""}`,
				)
				.join("\n")}`,
		);
	}
	if (change.proposedAction) {
		lines.push(
			`What the work item should ask for: ${change.proposedAction}`,
		);
	}
	return lines.join("\n");
}
