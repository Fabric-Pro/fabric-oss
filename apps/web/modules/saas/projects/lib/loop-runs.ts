/**
 * Fabric Loop runs as the web app reads them: the snapshot the workflow keeps
 * in `providerMetadata.loop`, and the plan answers recorded as
 * `loop_decision` events. Both are read defensively (stored JSON).
 */

export interface LoopRunView {
	id: string;
	status: string;
	providerMetadata?: unknown;
	events?: Array<{ eventType: string; payloadJson?: unknown }> | null;
}

/** An answer not sent within this is dropped by the workflow (and the API). */
const LOOP_DECISION_TTL_MS = 15 * 60_000;

export interface LoopSnapshotView {
	state: string | null;
	unmet: string[];
	/** The item's criteria (the whole plan's, when it has no parts). */
	criteria: string[];
	checkpoint: { id: string; stage: string } | null;
	risk: string | null;
	fileScope: string[];
	parts: Array<{ title: string; criteria: string[] }>;
	part: number | null;
	unreachable: boolean;
}

type LoopDecisionState = "queued" | "sent" | "stale" | "refused" | "expired";

export interface LoopDecisionView {
	state: LoopDecisionState;
	decision: "approve" | "revise" | "reject";
	checkpoint: string;
	reason: string | null;
	createdAt: string | null;
}

function record(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function strings(value: unknown): string[] {
	return Array.isArray(value)
		? value.filter((entry): entry is string => typeof entry === "string")
		: [];
}

export function loopSnapshotOf(metadata: unknown): LoopSnapshotView | null {
	const loop = record(record(metadata)?.loop);
	if (!loop) {
		return null;
	}
	const checkpoint = record(loop.checkpoint);
	return {
		state: typeof loop.state === "string" ? loop.state : null,
		unmet: strings(loop.unmet),
		criteria: Array.isArray(loop.criteria)
			? loop.criteria.flatMap((entry) => {
					if (typeof entry === "string") {
						return [entry];
					}
					const text = record(entry)?.text;
					return typeof text === "string" ? [text] : [];
				})
			: [],
		checkpoint:
			checkpoint && typeof checkpoint.id === "string"
				? {
						id: checkpoint.id,
						stage:
							typeof checkpoint.stage === "string"
								? checkpoint.stage
								: "",
					}
				: null,
		risk: typeof loop.risk === "string" ? loop.risk : null,
		fileScope: strings(loop.fileScope),
		parts: Array.isArray(loop.parts)
			? loop.parts.flatMap((part) => {
					const entry = record(part);
					return entry && typeof entry.title === "string"
						? [
								{
									title: entry.title,
									criteria: strings(entry.criteria),
								},
							]
						: [];
				})
			: [],
		part: typeof loop.part === "number" ? loop.part : null,
		unreachable: loop.unreachable === true,
	};
}

const STATES = new Set(["queued", "sent", "stale", "refused", "expired"]);
const DECISIONS = new Set(["approve", "revise", "reject"]);

/**
 * The newest answer recorded for a checkpoint, or null. A queued answer
 * older than the TTL (or with no readable time) reads as expired: it will
 * never be sent, and a new answer is accepted.
 */
export function latestLoopDecision(
	events: LoopRunView["events"],
	checkpointId: string,
	nowMs: number = Date.now(),
): LoopDecisionView | null {
	let latest: LoopDecisionView | null = null;
	for (const event of events ?? []) {
		if (event.eventType !== "loop_decision") {
			continue;
		}
		const payload = record(event.payloadJson);
		if (
			!payload ||
			payload.checkpoint !== checkpointId ||
			!STATES.has(String(payload.state)) ||
			!DECISIONS.has(String(payload.decision))
		) {
			continue;
		}
		const createdAt =
			typeof payload.createdAt === "string" ? payload.createdAt : null;
		if (latest && (createdAt ?? "") < (latest.createdAt ?? "")) {
			continue;
		}
		latest = {
			state: payload.state as LoopDecisionState,
			decision: payload.decision as LoopDecisionView["decision"],
			checkpoint: checkpointId,
			reason: typeof payload.reason === "string" ? payload.reason : null,
			createdAt,
		};
	}
	if (latest?.state === "queued") {
		const at = Date.parse(latest.createdAt ?? "");
		if (!Number.isFinite(at) || nowMs - at > LOOP_DECISION_TTL_MS) {
			return { ...latest, state: "expired" };
		}
	}
	return latest;
}

/**
 * The id for an answer: the same answer retried keeps its id (the server
 * replays it); a different answer gets a new one.
 */
export function answerIdFor(
	previous: { id: string; key: string } | null,
	key: string,
	newId: () => string,
): { id: string; key: string } {
	return previous && previous.key === key ? previous : { id: newId(), key };
}

export type LoopCriterionStatus = "verified" | "unmet" | "claimed" | "pending";
export type LoopFindingState = "open" | "fixed" | "advisory";

export interface LoopEvidenceView {
	summary: { verified: number; total: number };
	criteria: Array<{
		id: string;
		text: string | null;
		status: LoopCriterionStatus;
		how: string | null;
		why: string | null;
	}>;
	requirements: Array<{ id: string; met: boolean; why: string | null }>;
	tests: string[];
	checks: Array<{
		name: string;
		ok: boolean;
		advisory: boolean;
		noTests: boolean;
		state: string | null;
	}>;
	findings: Array<{
		source: "reviewer" | "red_team";
		severity: string;
		kind: string;
		where: string;
		evidence: string;
		state: LoopFindingState;
	}>;
	builtBy: string[];
	checkedBy: string[];
}

const CRITERION_STATUSES = new Set<string>([
	"verified",
	"unmet",
	"claimed",
	"pending",
]);
const FINDING_STATES = new Set<string>(["open", "fixed", "advisory"]);

function text(value: unknown): string | null {
	return typeof value === "string" && value.trim() ? value : null;
}

/**
 * A Loop run's evidence (`loopEvidence`, as the workflow stored it), with each
 * criterion's text from the run's snapshot. Null when there is none (an older
 * server, a run not built yet, or one shown without its server's details).
 * Entries it can't read are left out, never the rest.
 */
export function loopEvidenceOf(
	evidence: unknown,
	metadata?: unknown,
): LoopEvidenceView | null {
	const value = record(evidence);
	const summary = record(value?.summary);
	if (
		!value ||
		!summary ||
		typeof summary.verified !== "number" ||
		typeof summary.total !== "number"
	) {
		return null;
	}
	const texts = new Map<string, string>();
	const loop = record(record(metadata)?.loop);
	if (Array.isArray(loop?.criteria)) {
		for (const entry of loop.criteria) {
			const criterion = record(entry);
			if (
				typeof criterion?.id === "string" &&
				typeof criterion.text === "string"
			) {
				texts.set(criterion.id, criterion.text);
			}
		}
	}
	const list = (raw: unknown) =>
		(Array.isArray(raw) ? raw : []).flatMap((entry) => {
			const item = record(entry);
			return item ? [item] : [];
		});
	return {
		summary: { verified: summary.verified, total: summary.total },
		criteria: list(value.criteria).flatMap((entry) =>
			typeof entry.id === "string" &&
			typeof entry.status === "string" &&
			CRITERION_STATUSES.has(entry.status)
				? [
						{
							id: entry.id,
							text: texts.get(entry.id) ?? null,
							status: entry.status as LoopCriterionStatus,
							how: text(entry.how),
							why: text(entry.why),
						},
					]
				: [],
		),
		requirements: list(value.requirements).flatMap((entry) =>
			typeof entry.id === "string" && typeof entry.met === "boolean"
				? [{ id: entry.id, met: entry.met, why: text(entry.why) }]
				: [],
		),
		tests: strings(value.tests),
		checks: list(value.checks).flatMap((entry) =>
			typeof entry.name === "string" && typeof entry.ok === "boolean"
				? [
						{
							name: entry.name,
							ok: entry.ok,
							advisory: entry.advisory === true,
							noTests: entry.noTests === true,
							state: text(entry.state),
						},
					]
				: [],
		),
		findings: list(value.findings).flatMap((entry) =>
			(entry.source === "reviewer" || entry.source === "red_team") &&
			typeof entry.state === "string" &&
			FINDING_STATES.has(entry.state) &&
			typeof entry.evidence === "string"
				? [
						{
							source: entry.source,
							severity: text(entry.severity) ?? "medium",
							kind: text(entry.kind) ?? "other",
							where: text(entry.where) ?? "",
							evidence: entry.evidence,
							state: entry.state as LoopFindingState,
						},
					]
				: [],
		),
		builtBy: strings(value.builtBy),
		checkedBy: strings(value.checkedBy),
	};
}
