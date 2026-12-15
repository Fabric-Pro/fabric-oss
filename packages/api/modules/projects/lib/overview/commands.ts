import { ORPCError } from "@orpc/client";
import {
	addOverviewItem,
	buildProjectOverviewSnapshot,
	claimOverviewRefreshRun,
	classifyOverviewItem,
	db,
	decideOverviewRecommendations as decideOverviewRecommendationRows,
	editOverviewItemText,
	failOverviewRefreshRun,
	isOrganizationMember,
	isOverviewTransientError,
	loadProjectOverviewRows,
	OVERVIEW_REFRESH_WORKFLOW_TIMEOUT_MS,
	type OverviewDecisionResult,
	type OverviewEvidenceReference,
	type OverviewFlagDetail,
	type OverviewItemCommandResult,
	type OverviewItemRecord,
	type OverviewItemRef,
	type OverviewItemRefusal,
	type OverviewProjectRefusal,
	type OverviewProposedValue,
	type OverviewReadEntry,
	type OverviewRecommendationRecord,
	type OverviewRunRecord,
	type OverviewSectionOutcomes,
	type OverviewWriteUnavailable,
	overviewEvidenceSchema,
	overviewFlagDetailSchema,
	overviewSectionOutcomesSchema,
	parseOverviewProposedValue,
	parseOverviewRefreshMode,
	readOverviewRefreshRun,
	removeOverviewItem,
	setOverviewGoalHorizon,
	setOverviewRefreshMode,
} from "@repo/database";
import { logger } from "@repo/logs";
import { hasPermission, type Permission, Permissions } from "@repo/permissions";
import {
	OVERVIEW_CLASSIFICATIONS,
	OVERVIEW_DECISIONS,
	OVERVIEW_GOAL_HORIZONS,
	OVERVIEW_ITEM_ORIGINS,
	OVERVIEW_ITEM_SECTIONS,
	OVERVIEW_RECOMMENDATION_KINDS,
	OVERVIEW_REFRESH_MODES,
	OVERVIEW_REFRESH_RUN_STATUSES,
	OVERVIEW_REFRESH_TRIGGERS,
	OVERVIEW_SECTION_COLUMNS,
	OVERVIEW_SECTIONS,
	OVERVIEW_VIEWABLE_RECOMMENDATION_STATUSES,
	type OverviewClassification,
	type OverviewFlagType,
	type OverviewGoalHorizon,
	type OverviewItemSection,
	type OverviewRefreshMode,
	oneOf,
	resolveOverviewDisplayState,
	resolveOverviewRefreshMode,
} from "@repo/utils/project-overview";
import {
	type AuditRequestContext,
	recordAuditFromRequest,
} from "../../../../lib/audit";
import {
	type EffectiveProjectAccess,
	resolveEffectiveProjectPermissions,
} from "../../../../lib/effective-project-permissions";
import { holdsProjectAdminSettings } from "../../../../lib/project-admin-settings";
import { withCorrelationMemo } from "../../../../lib/temporal-correlation";
import { INPUT_BOUNDS } from "../../../../lib/zod-bounds";
import { isRoadmapRecommendationProviderAvailable } from "../roadmap-recommendations/availability";
import { resolveOverviewEvidence, seesProject } from "./evidence";
import {
	assertOverviewRefreshEnabled,
	overviewProjectNotFound,
} from "./feature";
import type {
	OverviewDecideOutput,
	OverviewDecisionInput,
	OverviewDisplayItem,
	OverviewItemCommandOutput,
	OverviewRecommendationView,
	OverviewRefreshModeOutput,
	OverviewRefreshRunOutput,
	OverviewRefreshStartOutput,
	OverviewRunSummary,
	OverviewView,
} from "./view-schema";

/**
 * The Project Overview's authorized commands (Fizzy #2188): reading it,
 * editing its items by hand and setting its refresh mode. Every transport
 * (the portal procedures today, MCP later) is a thin adapter over these, so
 * each command authorizes the caller itself, in this order:
 *
 *  1. the rollout gate, for the organization that OWNS the project (read from
 *     the project row, never the session): off → NOT_FOUND;
 *  2. the caller's tie to the project: none → NOT_FOUND, in the same words a
 *     project id that names nothing gets;
 *  3. the permission the command needs: lacking → FORBIDDEN.
 *
 * Deciders. Whoever may edit the project (`PROJECT_UPDATE`) edits items and,
 * from the next phase, decides recommendations and starts refreshes; see
 * {@link canDecideOverview}. Everyone else who reads the project sees that
 * recommendations are pending and which items carry an undecided flag, never
 * a recommendation's content.
 *
 * Writes are session-only in this phase: the portal procedures run behind a
 * browser session, and no API-key surface calls a write command.
 */

/** Who is calling, on which project. */
export interface OverviewActor {
	projectId: string;
	userId: string;
}

export interface ReadOverviewOptions {
	/**
	 * Skip resolving recommendation evidence, for a caller that shows only the
	 * accepted Overview. Everything that needs evidence is left out, so a
	 * decider then gets the undecided count and no recommended additions,
	 * exactly like a reader who cannot decide.
	 */
	skipEvidence?: boolean;
}

/** A writer, with the request its audit rows are attributed to. */
export interface OverviewWriteActor extends OverviewActor {
	request: AuditRequestContext;
}

function holds(
	access: EffectiveProjectAccess | null,
	permission: Permission,
): boolean {
	return (
		seesProject(access) &&
		(access.source === "owner" ||
			hasPermission(access.permissions, permission))
	);
}

/**
 * THE predicate for "may decide Overview recommendations and edit Overview
 * items": whoever may edit the project, `PROJECT_UPDATE` by the same
 * project-authoritative precedence as `requireProjectPermission` (an active
 * project role decides alone, so a guest Editor qualifies and an organization
 * admin holding a Viewer row does not). Later phases (starting a refresh,
 * deciding, the MCP recommendations tool) reuse it, so reviewers stay one
 * rule.
 */
export function canDecideOverview(
	access: EffectiveProjectAccess | null,
): boolean {
	return holds(access, Permissions.PROJECT_UPDATE);
}

/**
 * Steps 1 and 2 of every command: the gate, then the caller's tie to the
 * project. Returns the owning organization and the caller's access.
 */
async function authorizeOverviewCaller(
	actor: OverviewActor,
): Promise<{ organizationId: string; access: EffectiveProjectAccess }> {
	const organizationId = await assertOverviewRefreshEnabled(actor.projectId);
	const access = await resolveEffectiveProjectPermissions(
		actor.projectId,
		actor.userId,
	);
	if (!seesProject(access)) {
		throw overviewProjectNotFound();
	}
	return { organizationId, access };
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

type OverviewWriteRefusal = OverviewWriteUnavailable | OverviewItemRefusal;

/** A project an Overview write refuses, by why. */
function refusedProjectError(
	reason: OverviewProjectRefusal,
): ORPCError<string, unknown> {
	switch (reason) {
		case "trashed":
			return new ORPCError("CONFLICT", {
				message:
					"This project is in the trash. Restore it to change its Overview.",
				data: { code: "PROJECT_TRASHED", retryable: false },
			});
		case "not_active":
			return new ORPCError("CONFLICT", {
				message:
					"Only an active project's Overview can be changed. This project is a draft or archived.",
				data: { code: "PROJECT_NOT_ACTIVE", retryable: false },
			});
		case "no_organization":
			return overviewProjectNotFound();
		default: {
			const unreachable: never = reason;
			return unreachable;
		}
	}
}

/**
 * Map a database write refusal to the API error every transport answers.
 * `busy` is retryable; a trashed or draft project is a state the caller can
 * see and change, so a CONFLICT that is not retryable.
 */
function overviewWriteError(
	result: OverviewWriteRefusal,
): ORPCError<string, unknown> {
	switch (result.status) {
		case "busy":
			return new ORPCError("CONFLICT", {
				message:
					"Someone else is changing this project's Overview. Try again in a moment.",
				data: { code: "OVERVIEW_BUSY", retryable: true },
			});
		case "not_found":
			if (result.target === "item") {
				return new ORPCError("NOT_FOUND", {
					message:
						"That Overview item no longer exists. Reload the Overview and try again.",
					data: { code: "OVERVIEW_ITEM_NOT_FOUND" },
				});
			}
			return overviewProjectNotFound();
		case "conflict":
			return new ORPCError("CONFLICT", {
				message:
					"This Overview item was changed by someone else. Reload the Overview and try again.",
				data: {
					code: "OVERVIEW_ITEM_CHANGED",
					revision: result.revision,
				},
			});
		case "refused":
			return refusedProjectError(result.reason);
		case "invalid":
			return new ORPCError("BAD_REQUEST", {
				message: "The Overview item value is not valid.",
				data: { code: "OVERVIEW_ITEM_INVALID", reason: result.reason },
			});
		default: {
			const unreachable: never = result;
			return unreachable;
		}
	}
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

interface ParsedRecommendation {
	record: OverviewRecommendationRecord;
	section: (typeof OVERVIEW_SECTIONS)[number];
	kind: (typeof OVERVIEW_RECOMMENDATION_KINDS)[number];
	proposedValue: OverviewProposedValue | null;
	flagDetail: OverviewFlagDetail | null;
	evidence: OverviewEvidenceReference[];
}

/**
 * Parse a stored recommendation's vocabulary and JSON. A row that does not
 * parse is left out of the read, count included, and logged by id only: it
 * cannot be rendered or decided safely, and its content is never echoed.
 */
function parseRecommendation(
	record: OverviewRecommendationRecord,
): ParsedRecommendation | null {
	const section = oneOf(OVERVIEW_SECTIONS, record.section);
	const kind = oneOf(OVERVIEW_RECOMMENDATION_KINDS, record.kind);
	try {
		if (!section || !kind) {
			throw new Error("unknown section or kind");
		}
		const proposedValue = parseOverviewProposedValue(
			kind,
			record.proposedValue,
		);
		const flagDetail =
			kind === "FLAG_ITEM"
				? overviewFlagDetailSchema.parse(record.flagDetail)
				: null;
		const evidence =
			record.evidence === null
				? []
				: overviewEvidenceSchema.parse(record.evidence);
		return { record, section, kind, proposedValue, flagDetail, evidence };
	} catch {
		logger.warn("[project-overview] unreadable recommendation left out", {
			recommendationId: record.id,
		});
		return null;
	}
}

function summarizeRun(
	run: OverviewRunRecord | null,
): OverviewRunSummary | null {
	if (!run) {
		return null;
	}
	const status = oneOf(OVERVIEW_REFRESH_RUN_STATUSES, run.status);
	const trigger = oneOf(OVERVIEW_REFRESH_TRIGGERS, run.trigger);
	const mode = oneOf(OVERVIEW_REFRESH_MODES, run.mode);
	if (!status || !trigger || !mode) {
		logger.warn("[project-overview] unreadable refresh run left out", {
			runId: run.id,
		});
		return null;
	}
	return {
		id: run.id,
		status,
		trigger,
		mode,
		modeOverridden: run.modeOverridden,
		startedAt: run.startedAt,
		completedAt: run.completedAt,
		errorCode: run.errorCode,
	};
}

function parseSectionOutcomes(
	run: OverviewRunRecord | null,
): OverviewSectionOutcomes | null {
	if (!run?.sectionOutcomes) {
		return null;
	}
	const parsed = overviewSectionOutcomesSchema.safeParse(run.sectionOutcomes);
	if (!parsed.success) {
		logger.warn("[project-overview] unreadable section outcomes", {
			runId: run.id,
		});
		return null;
	}
	return parsed.data;
}

function displayItem(
	entry: OverviewReadEntry,
	pendingFlags: readonly OverviewFlagType[],
	outcomes: OverviewSectionOutcomes | null,
): OverviewDisplayItem {
	const classification: OverviewClassification =
		oneOf(OVERVIEW_CLASSIFICATIONS, entry.classification) ?? "NONE";
	return {
		itemId: entry.itemId,
		address: {
			section: entry.section,
			label: entry.label,
			ordinal: entry.ordinal,
		},
		label: entry.label,
		position: entry.position,
		classification,
		horizon:
			entry.section === "goals"
				? (oneOf(OVERVIEW_GOAL_HORIZONS, entry.horizon) ??
					"UNSPECIFIED")
				: null,
		origin: oneOf(OVERVIEW_ITEM_ORIGINS, entry.origin) ?? "EXISTING_FIELD",
		revision: entry.revision,
		pendingFlags: [...pendingFlags],
		displayState: resolveOverviewDisplayState({
			item: { classification, pendingFlagTypes: pendingFlags },
			lastSectionOutcome: outcomes?.[entry.section]?.outcome ?? null,
		}),
	};
}

/**
 * A section's undecided additions, each shown by its proposed label. An
 * addition has no item yet, so it always displays as Recommended.
 */
function recommendedAdditions(
	undecided: readonly ParsedRecommendation[],
	section: OverviewItemSection,
	withheld: ReadonlySet<string>,
): OverviewView["sections"][OverviewItemSection]["recommendedAdditions"] {
	return undecided.flatMap((recommendation) => {
		const { proposedValue } = recommendation;
		if (
			recommendation.section !== section ||
			withheld.has(recommendation.record.id) ||
			proposedValue?.kind !== "ADD_ITEM"
		) {
			return [];
		}
		return [
			{
				recommendationId: recommendation.record.id,
				label: proposedValue.item.label,
				displayState: "RECOMMENDED" as const,
				proposedClassification: proposedValue.item.classification,
				proposedHorizon: proposedValue.item.horizon ?? null,
			},
		];
	});
}

/**
 * Read the Overview for a caller who reads the project (Fizzy #2188).
 *
 * Writes nothing and starts nothing: one snapshot, merged with the legacy
 * columns in memory, so a never-refreshed project shows its existing content
 * as Not classified and gains no row. No availability query runs: a section
 * outcome is the one the last completed refresh recorded, with its time.
 *
 * Deciders get the undecided recommendations with their evidence resolved for
 * them, and those the last completed refresh superseded or that became
 * outdated since, with their reasons. Everyone else gets the undecided count
 * and the flag badges only.
 *
 * A recommendation that cites a source the caller may not open (a meeting
 * transcript they did not attend, code without repository read, a kind their
 * role cannot read) was written from that source, so its text is withheld from
 * them: no rationale, proposed value, flag detail or status reason, and no
 * recommended addition carrying its label. The same rule holds for every
 * transport, so the portal and MCP agree.
 */
export async function readOverview(
	actor: OverviewActor,
	options: ReadOverviewOptions = {},
): Promise<OverviewView> {
	const { organizationId, access } = await authorizeOverviewCaller(actor);
	if (!holds(access, Permissions.PROJECT_READ)) {
		throw new ORPCError("FORBIDDEN", {
			message:
				"You don't have permission to read this project's Overview.",
		});
	}
	// The provider check never throws and opens no transaction.
	const [rows, aiProviderAvailable] = await Promise.all([
		loadProjectOverviewRows(actor.projectId),
		isRoadmapRecommendationProviderAvailable({
			projectId: actor.projectId,
			organizationId,
		}),
	]);
	if (!rows || rows.project.organizationId !== organizationId) {
		throw overviewProjectNotFound();
	}
	const snapshot = buildProjectOverviewSnapshot(rows);
	const canDecide = canDecideOverview(access);
	const canChangeMode = holdsProjectAdminSettings(access);

	const undecided = snapshot.pending.flatMap(
		(record) => parseRecommendation(record) ?? [],
	);
	const outcomes = parseSectionOutcomes(snapshot.runs.lastCompleted);

	const flagsByItem = new Map<string, OverviewFlagType[]>();
	for (const recommendation of undecided) {
		const itemId = recommendation.record.targetItemId;
		if (recommendation.flagDetail && itemId) {
			const flags = flagsByItem.get(itemId) ?? [];
			if (!flags.includes(recommendation.flagDetail.flagType)) {
				flags.push(recommendation.flagDetail.flagType);
			}
			flagsByItem.set(itemId, flags);
		}
	}

	// Resolved before the sections: a withheld addition's label stays out of
	// them. Skipping evidence leaves out everything that needs it.
	const content =
		canDecide && !options.skipEvidence
			? await deciderRecommendations(actor, access, snapshot, undecided)
			: null;

	const sections = {} as OverviewView["sections"];
	for (const section of OVERVIEW_ITEM_SECTIONS) {
		sections[section] = {
			items: snapshot.sections[section].map((entry) =>
				displayItem(
					entry,
					entry.itemId ? (flagsByItem.get(entry.itemId) ?? []) : [],
					outcomes,
				),
			),
			// An undecided addition shows its proposed label: deciders only.
			recommendedAdditions: content
				? recommendedAdditions(undecided, section, content.withheld)
				: [],
		};
	}

	const storedMode = parseOverviewRefreshMode(snapshot.refreshMode);
	const lastCompletedRun = summarizeRun(snapshot.runs.lastCompleted);

	return {
		projectId: snapshot.projectId,
		brief: { text: snapshot.description },
		sections,
		refreshMode: {
			mode: resolveOverviewRefreshMode(storedMode),
			isDefault: storedMode === null,
			canChange: canChangeMode,
		},
		canDecide,
		lastCompletedRun,
		activeRun: summarizeRun(snapshot.runs.active),
		failedRun: summarizeRun(snapshot.runs.failedSinceLastCompleted),
		sectionOutcomes:
			outcomes && snapshot.runs.lastCompleted
				? {
						refreshedAt:
							snapshot.runs.lastCompleted.completedAt ??
							snapshot.runs.lastCompleted.startedAt,
						outcomes,
					}
				: null,
		undecidedCount: undecided.length,
		aiProviderAvailable,
		recommendations: content?.view ?? { access: "count_only" },
	};
}

/**
 * The recommendations with their content, for a decider only, and the ids of
 * those whose text is withheld because they cite a source the decider may not
 * open.
 */
async function deciderRecommendations(
	actor: OverviewActor,
	access: EffectiveProjectAccess,
	snapshot: ReturnType<typeof buildProjectOverviewSnapshot>,
	undecided: ParsedRecommendation[],
): Promise<{
	view: Extract<OverviewView["recommendations"], { access: "decider" }>;
	withheld: Set<string>;
}> {
	const superseded = snapshot.superseded.flatMap(
		(record) => parseRecommendation(record) ?? [],
	);
	const outdated = snapshot.outdated.flatMap(
		(record) => parseRecommendation(record) ?? [],
	);
	const all = [...undecided, ...superseded, ...outdated];
	const evidence = await resolveOverviewEvidence(
		{ projectId: actor.projectId, userId: actor.userId, access },
		all.map((recommendation) => recommendation.evidence),
	);
	const labelById = new Map<string, string>();
	for (const section of OVERVIEW_ITEM_SECTIONS) {
		for (const entry of snapshot.sections[section]) {
			if (entry.itemId) {
				labelById.set(entry.itemId, entry.label);
			}
		}
	}
	const withheld = new Set<string>();
	const views = all.map(
		(recommendation, index): OverviewRecommendationView => {
			const { record } = recommendation;
			const resolved = evidence[index] ?? [];
			const hidden = resolved.some(
				(reference) => reference.access === "restricted",
			);
			if (hidden) {
				withheld.add(record.id);
			}
			return {
				id: record.id,
				section: recommendation.section,
				kind: recommendation.kind,
				status:
					oneOf(
						OVERVIEW_VIEWABLE_RECOMMENDATION_STATUSES,
						record.status,
					) ?? "OUTDATED",
				statusReason: hidden ? null : record.statusReason,
				targetItemId: record.targetItemId,
				// A withheld card names only an item that still stands.
				targetLabel:
					(record.targetItemId
						? labelById.get(record.targetItemId)
						: undefined) ??
					(hidden ? null : record.targetLabelSnapshot),
				baseRevision: record.baseRevision,
				proposedValue: hidden ? null : recommendation.proposedValue,
				flagDetail: hidden ? null : recommendation.flagDetail,
				rationale: hidden ? null : record.rationale,
				confidence: record.confidence,
				evidence: resolved,
				createdAt: record.createdAt,
				updatedAt: record.updatedAt,
			};
		},
	);
	return {
		view: {
			access: "decider",
			undecided: views.slice(0, undecided.length),
			superseded: views.slice(
				undecided.length,
				undecided.length + superseded.length,
			),
			outdated: views.slice(undecided.length + superseded.length),
		},
		withheld,
	};
}

// ---------------------------------------------------------------------------
// Item edits
// ---------------------------------------------------------------------------

/** A hand edit of one Overview item. */
export type OverviewItemCommand =
	| {
			action: "add";
			section: OverviewItemSection;
			label: string;
			classification?: OverviewClassification;
			horizon?: OverviewGoalHorizon;
	  }
	| {
			action: "editText";
			item: OverviewItemRef;
			label: string;
			expectedRevision?: number;
	  }
	| {
			action: "classify";
			item: OverviewItemRef;
			classification: OverviewClassification;
			expectedRevision?: number;
	  }
	| {
			action: "setHorizon";
			item: OverviewItemRef;
			horizon: OverviewGoalHorizon;
			expectedRevision?: number;
	  }
	| { action: "remove"; item: OverviewItemRef; expectedRevision?: number };

/** What the audit row says changed, by command. */
const AUDIT_CHANGE = {
	add: "added",
	editText: "label_edited",
	classify: "classified",
	setHorizon: "horizon_set",
	remove: "removed",
} as const satisfies Record<OverviewItemCommand["action"], string>;

function runItemCommand(
	projectId: string,
	command: OverviewItemCommand,
): Promise<OverviewItemCommandResult> {
	switch (command.action) {
		case "add":
			return addOverviewItem({
				projectId,
				section: command.section,
				label: command.label,
				classification: command.classification,
				horizon: command.horizon,
			});
		case "editText":
			return editOverviewItemText({
				projectId,
				item: command.item,
				label: command.label,
				expectedRevision: command.expectedRevision,
			});
		case "classify":
			return classifyOverviewItem({
				projectId,
				item: command.item,
				classification: command.classification,
				expectedRevision: command.expectedRevision,
			});
		case "setHorizon":
			return setOverviewGoalHorizon({
				projectId,
				item: command.item,
				horizon: command.horizon,
				expectedRevision: command.expectedRevision,
			});
		case "remove":
			return removeOverviewItem({
				projectId,
				item: command.item,
				expectedRevision: command.expectedRevision,
			});
		default: {
			const unreachable: never = command;
			return unreachable;
		}
	}
}

function presentItem(
	item: OverviewItemRecord | null,
): OverviewItemCommandOutput["item"] {
	if (!item) {
		return null;
	}
	const section = oneOf(OVERVIEW_ITEM_SECTIONS, item.section);
	if (!section) {
		throw new Error(`Overview item in unknown section ${item.section}`);
	}
	return {
		itemId: item.id,
		section,
		label: item.label,
		classification:
			oneOf(OVERVIEW_CLASSIFICATIONS, item.classification) ?? "NONE",
		horizon:
			section === "goals"
				? (oneOf(OVERVIEW_GOAL_HORIZONS, item.horizon) ?? "UNSPECIFIED")
				: null,
		origin: oneOf(OVERVIEW_ITEM_ORIGINS, item.origin) ?? "PERSON",
		position: item.position,
		revision: item.revision,
	};
}

/**
 * The project's name for an audit row. Read after the write has committed,
 * so a failure here must not turn a change that landed into an error: the
 * row is then recorded without the name.
 */
async function projectName(
	projectId: string,
	organizationId: string,
): Promise<string | null> {
	try {
		const project = await db.project.findFirst({
			where: { id: projectId, organizationId },
			select: { name: true },
		});
		return project?.name ?? null;
	} catch {
		return null;
	}
}

/** The project an Overview audit row is about, named as {@link projectName} reads it. */
async function projectAuditResource(
	projectId: string,
	organizationId: string,
): Promise<{ type: "project"; id: string; name: string | null }> {
	return {
		type: "project",
		id: projectId,
		name: await projectName(projectId, organizationId),
	};
}

/**
 * The refresh and its decisions run from a browser session only. Each caller
 * keeps its own message; the code is shared.
 */
function requireOverviewSession(
	actor: OverviewWriteActor,
	message: string,
): void {
	if (!actor.request.session?.id) {
		throw new ORPCError("FORBIDDEN", {
			message,
			data: { code: "OVERVIEW_SESSION_REQUIRED" },
		});
	}
}

/**
 * Edit one Overview item by hand (Fizzy #2188): add, change its text,
 * classify it, set a goal's horizon, or remove it. Deciders only
 * ({@link canDecideOverview}). The write locks the project row, syncs the
 * items with the legacy columns, acts, and rewrites only that section's
 * column; a trashed or draft project is refused.
 *
 * Audited as `project.updated`, like any other change of the project's
 * fields, with the section's legacy column in `changedFields` and the item
 * change in `overviewItem`. A no-op (the value the item already has) records
 * nothing.
 */
export async function runOverviewItemCommand(
	actor: OverviewWriteActor,
	command: OverviewItemCommand,
): Promise<OverviewItemCommandOutput> {
	const { organizationId, access } = await authorizeOverviewCaller(actor);
	if (!canDecideOverview(access)) {
		throw new ORPCError("FORBIDDEN", {
			message:
				"You don't have permission to edit this project's Overview.",
		});
	}
	const result = await runItemCommand(actor.projectId, command);
	if (result.status !== "ok") {
		throw overviewWriteError(result);
	}

	if (result.changed) {
		recordAuditFromRequest(actor.request, {
			action: "project.updated",
			category: "project",
			organizationId,
			projectId: actor.projectId,
			resource: await projectAuditResource(
				actor.projectId,
				organizationId,
			),
			metadata: {
				// A classification or a horizon lives only on the item: name
				// the legacy column only when this command rewrote it.
				changedFields: result.columnWritten
					? [OVERVIEW_SECTION_COLUMNS[result.section]]
					: [],
				overviewItem: {
					itemId: result.itemId,
					section: result.section,
					change: AUDIT_CHANGE[command.action],
					...(command.action === "classify"
						? { classification: command.classification }
						: {}),
					...(command.action === "setHorizon"
						? { horizon: command.horizon }
						: {}),
					columnWritten: result.columnWritten,
				},
			},
		});
	}

	return {
		item: presentItem(result.item),
		itemId: result.itemId,
		section: result.section,
		changed: result.changed,
		outdatedRecommendationIds: result.outdatedRecommendationIds,
	};
}

// ---------------------------------------------------------------------------
// Refresh mode
// ---------------------------------------------------------------------------

/**
 * Set the project's default Overview refresh mode (Fizzy #2188). Project
 * admins only: owner or `PROJECT_SETTINGS_EDIT`, the rule of every admin-only
 * project setting (`holdsProjectAdminSettings`), so an Editor is refused.
 * Never starts a refresh. Audited as `project.overview.refresh_mode_changed`
 * with the previous and the new mode; setting the mode already in effect
 * writes and records nothing.
 *
 * The audit row is recorded after the write commits, as `projects.update`
 * records its settings changes: the settings row itself names who changed
 * the mode, so a lost audit row loses no attribution.
 */
export async function changeOverviewRefreshMode(
	actor: OverviewWriteActor,
	mode: OverviewRefreshMode,
): Promise<OverviewRefreshModeOutput> {
	const { organizationId, access } = await authorizeOverviewCaller(actor);
	if (!holdsProjectAdminSettings(access)) {
		throw new ORPCError("FORBIDDEN", {
			message:
				"Only a project admin can change the Overview refresh mode.",
		});
	}
	const result = await setOverviewRefreshMode({
		projectId: actor.projectId,
		mode,
		changedById: actor.userId,
	});
	if (result.status !== "ok") {
		throw overviewWriteError(result);
	}
	if (result.changed) {
		recordAuditFromRequest(actor.request, {
			action: "project.overview.refresh_mode_changed",
			category: "project",
			organizationId,
			projectId: actor.projectId,
			resource: await projectAuditResource(
				actor.projectId,
				organizationId,
			),
			metadata: {
				previousMode: result.previousMode,
				refreshMode: result.mode,
			},
		});
	}
	return {
		mode: result.mode,
		previousMode: result.previousMode,
		changed: result.changed,
	};
}

// ---------------------------------------------------------------------------
// Refresh runs
// ---------------------------------------------------------------------------

/** The refresh workflow, and the task queue its AI work shares. */
const OVERVIEW_REFRESH_WORKFLOW = "overviewRefreshWorkflow";
const OVERVIEW_REFRESH_TASK_QUEUE = "ai-chat";

/**
 * The refresh workflow's id: one per project, so Temporal itself refuses a
 * second execution while one runs.
 */
function overviewRefreshWorkflowId(projectId: string): string {
	return `overview-refresh-${projectId}`;
}

function isNamed(error: unknown, name: string): boolean {
	return error instanceof Error && error.name === name;
}

/** The part of the Temporal client that describes an execution by id. */
interface DescribableClient {
	workflow: {
		getHandle(workflowId: string): {
			describe(): Promise<{
				status: { name: string };
				memo?: Record<string, unknown>;
			}>;
		};
	};
}

/** The memo key naming the run an execution serves. */
const OVERVIEW_RUN_MEMO_KEY = "overviewRunId";

/**
 * Whether the execution running under `workflowId` serves this run. A start
 * can throw after Temporal accepted it (a deadline, a lost response), and a
 * retried start then meets its own execution; failing the run would leave a
 * live workflow on a FAILED run. Compared through the memo: the execution's
 * own run id is Temporal's, not the Overview run's. Any doubt (describe
 * fails, the execution ended or serves another run) answers false.
 */
async function isThisRunsExecution(
	client: DescribableClient,
	workflowId: string,
	runId: string,
): Promise<boolean> {
	try {
		const execution = await client.workflow
			.getHandle(workflowId)
			.describe();
		return (
			execution.status.name === "RUNNING" &&
			execution.memo?.[OVERVIEW_RUN_MEMO_KEY] === runId
		);
	} catch (error) {
		logger.warn(
			"[project-overview] could not describe the refresh workflow",
			{
				runId,
				workflowId,
				error: error instanceof Error ? error.name : String(error),
			},
		);
		return false;
	}
}

function overviewBusyError(): ORPCError<string, unknown> {
	return overviewWriteError({ status: "busy" });
}

/**
 * End a claimed run whose workflow did not start, so it does not hold the
 * project until its lease expires. A failure here is logged, not thrown: the
 * lease still frees the project.
 */
async function failUnstartedRun(
	runId: string,
	projectId: string,
): Promise<void> {
	try {
		await failOverviewRefreshRun({
			runId,
			projectId,
			errorCode: "WORKFLOW_START_FAILED",
		});
	} catch (error) {
		logger.error("[project-overview] could not fail an unstarted run", {
			runId,
			projectId,
			error: error instanceof Error ? error.message : String(error),
		});
	}
}

/**
 * Start one Overview refresh (Fizzy #2188): Refresh now, with the project's
 * default mode or a one-time `mode` for this run only.
 *
 * Refuses before any row exists when the caller is not a browser session,
 * the rollout flag is off for the project's owning organization (NOT_FOUND),
 * the caller cannot edit the project ({@link canDecideOverview}; FORBIDDEN),
 * or no AI provider is configured (PRECONDITION_FAILED,
 * `AI_PROVIDER_NOT_CONFIGURED`). Then the claim, under the project row lock:
 * a run in progress refuses with its id and mode (CONFLICT,
 * `OVERVIEW_REFRESH_IN_PROGRESS`), whatever mode this caller chose. The
 * claim commits before the workflow starts; a start that throws ends the run
 * FAILED, unless the execution running under the workflow id is this run's
 * (the start was accepted despite the error), which keeps it RUNNING.
 *
 * The workflow runs for the organization read from the locked project row,
 * never the session's, and carries ids only. Audited as
 * `project.overview.refresh_started` with the run, its mode and whether that
 * mode was a one-time override.
 */
/**
 * Whether a refresh's model calls may run on a ChatGPT plan: the starter's
 * own, or one the organization shares (Fizzy #2188). The person who clicked
 * Refresh waits for the result and every call resolves as them, so a member's
 * run counts as their interactive work; without it the run is background
 * work, which the shared plans do not serve. A guest invited to the project
 * is not a member, and the plan pool does not check membership, so a guest's
 * run stays on the organization's provider. A failed lookup answers no, which
 * is that same provider.
 */
async function mayUseOrganizationPlans(
	userId: string,
	organizationId: string,
): Promise<boolean> {
	try {
		return await isOrganizationMember(userId, organizationId, db);
	} catch (error) {
		logger.warn(
			"[project-overview] membership lookup failed; the refresh runs on the organization's provider",
			{
				organizationId,
				error: error instanceof Error ? error.message : String(error),
			},
		);
		return false;
	}
}

export async function startOverviewRefresh(
	actor: OverviewWriteActor,
	input: { mode?: OverviewRefreshMode },
): Promise<OverviewRefreshStartOutput> {
	requireOverviewSession(
		actor,
		"Starting an Overview refresh needs a signed-in session.",
	);
	const { organizationId, access } = await authorizeOverviewCaller(actor);
	if (!canDecideOverview(access)) {
		throw new ORPCError("FORBIDDEN", {
			message:
				"You don't have permission to refresh this project's Overview.",
		});
	}
	// The organization's provider, even for a starter whose ChatGPT plan would
	// serve the model calls: the refresh reads the project's sources by
	// embedding search, and embeddings never run on a plan.
	if (
		!(await isRoadmapRecommendationProviderAvailable({
			projectId: actor.projectId,
			organizationId,
		}))
	) {
		throw new ORPCError("PRECONDITION_FAILED", {
			message:
				"Refreshing the Overview needs an AI provider for this organization, which also reads the project's sources. A ChatGPT plan alone is not enough. Add one in AI settings, then try again.",
			data: { code: "AI_PROVIDER_NOT_CONFIGURED" },
		});
	}

	const workflowId = overviewRefreshWorkflowId(actor.projectId);
	const claim = await claimOverviewRefreshRun({
		projectId: actor.projectId,
		startedById: actor.userId,
		mode: input.mode,
		workflowId,
	});
	switch (claim.status) {
		case "ok":
			break;
		case "in_progress":
			throw new ORPCError("CONFLICT", {
				message: "An Overview refresh is already in progress.",
				data: {
					code: "OVERVIEW_REFRESH_IN_PROGRESS",
					runId: claim.runId,
					mode: claim.mode,
					retryable: false,
				},
			});
		default:
			throw overviewWriteError(claim);
	}

	const { run } = claim;
	const mode = parseOverviewRefreshMode(run.mode);
	if (!mode) {
		await failUnstartedRun(run.id, actor.projectId);
		throw new Error(`Overview refresh run ${run.id} has no known mode`);
	}
	const planEligible = await mayUseOrganizationPlans(
		actor.userId,
		run.organizationId,
	);
	let client: DescribableClient | null = null;
	try {
		const { getTemporalClient } = await import("@repo/temporal");
		const temporal = await getTemporalClient();
		client = temporal;
		await temporal.workflow.start(
			OVERVIEW_REFRESH_WORKFLOW,
			withCorrelationMemo({
				taskQueue: OVERVIEW_REFRESH_TASK_QUEUE,
				workflowId,
				workflowIdReusePolicy: "ALLOW_DUPLICATE",
				workflowIdConflictPolicy: "FAIL",
				workflowExecutionTimeout: OVERVIEW_REFRESH_WORKFLOW_TIMEOUT_MS,
				memo: { [OVERVIEW_RUN_MEMO_KEY]: run.id },
				args: [
					{
						runId: run.id,
						projectId: actor.projectId,
						// The locked row's organization, never the session's.
						organizationId: run.organizationId,
						userId: actor.userId,
						mode,
						planEligible,
					},
				],
			}),
		);
	} catch (error) {
		const started =
			client !== null &&
			(await isThisRunsExecution(client, workflowId, run.id));
		if (started) {
			logger.warn(
				"[project-overview] refresh workflow start threw, but this run's execution is running",
				{
					runId: run.id,
					projectId: actor.projectId,
					error: error instanceof Error ? error.name : String(error),
				},
			);
		} else {
			await failUnstartedRun(run.id, actor.projectId);
			logger.error("[project-overview] refresh workflow did not start", {
				runId: run.id,
				projectId: actor.projectId,
				error: error instanceof Error ? error.name : String(error),
			});
			if (isNamed(error, "WorkflowExecutionAlreadyStartedError")) {
				throw overviewBusyError();
			}
			throw new ORPCError("INTERNAL_SERVER_ERROR", {
				message:
					"The Overview refresh could not be started. Try again.",
				data: { code: "OVERVIEW_REFRESH_START_FAILED" },
			});
		}
	}

	recordAuditFromRequest(actor.request, {
		action: "project.overview.refresh_started",
		category: "project",
		organizationId: run.organizationId,
		projectId: actor.projectId,
		resource: await projectAuditResource(
			actor.projectId,
			run.organizationId,
		),
		metadata: {
			runId: run.id,
			mode,
			modeOverridden: run.modeOverridden,
		},
	});

	return {
		runId: run.id,
		status: "RUNNING",
		mode,
		modeOverridden: run.modeOverridden,
		startedAt: run.startedAt,
	};
}

/**
 * One refresh run of the project, for polling (Fizzy #2188): its status,
 * mode, trigger, timestamps, error code and section outcomes. Anyone who
 * reads the project may poll it; it carries no recommendation content.
 *
 * A RUNNING run past its lease has no live workflow: it reads as FAILED with
 * `LEASE_EXPIRED`, as the next start will record it, so a poller stops
 * waiting. Derived here; the read writes nothing.
 */
export async function getOverviewRefreshRun(
	actor: OverviewActor,
	runId: string,
): Promise<OverviewRefreshRunOutput> {
	const { organizationId, access } = await authorizeOverviewCaller(actor);
	if (!holds(access, Permissions.PROJECT_READ)) {
		throw new ORPCError("FORBIDDEN", {
			message:
				"You don't have permission to read this project's Overview.",
		});
	}
	const run = await readOverviewRefreshRun({
		runId,
		projectId: actor.projectId,
		organizationId,
	});
	const summary = summarizeRun(run);
	if (!run || !summary) {
		throw new ORPCError("NOT_FOUND", {
			message: "That Overview refresh was not found.",
			data: { code: "OVERVIEW_REFRESH_RUN_NOT_FOUND" },
		});
	}
	const expired =
		summary.status === "RUNNING" && run.leaseExpiresAt <= new Date();
	return {
		...summary,
		...(expired
			? { status: "FAILED" as const, errorCode: "LEASE_EXPIRED" }
			: {}),
		sectionOutcomes: parseSectionOutcomes(run),
	};
}

// ---------------------------------------------------------------------------
// Deciding recommendations
// ---------------------------------------------------------------------------

const DECISION_BY_ACTION = {
	accept: "ACCEPT",
	reject: "REJECT",
	keep: "KEEP",
	remove: "REMOVE",
} as const satisfies Record<OverviewDecisionInput["decision"], string>;

/** The outcomes that record a decision; the rest refuse it. */
const DECIDED_OUTCOMES = new Set(["APPLIED", "REJECTED", "KEPT", "REMOVED"]);

/** Per id, what the audit row records: never a proposed or edited value. */
function auditedDecision(
	request: OverviewDecisionInput,
	result: OverviewDecisionResult,
): Record<string, unknown> {
	return {
		recommendationId: result.recommendationId,
		decision: DECISION_BY_ACTION[request.decision],
		outcome: result.outcome,
		...("section" in result ? { section: result.section } : {}),
		...(result.outcome === "APPLIED"
			? {
					itemId: result.itemId,
					classification: result.classification,
					edited: result.edited,
					confirmedAsCurrent: result.confirmedAsCurrent,
				}
			: {}),
		...(result.outcome === "REMOVED" ? { itemId: result.itemId } : {}),
		...(result.outcome === "INVALID" ? { reason: result.reason } : {}),
	};
}

/**
 * Decide Overview recommendations by explicit id (Fizzy #2188): accept (as
 * proposed or edited), reject, keep a flag, or remove a flagged item.
 *
 * Refuses before any write when the caller is not a browser session, the
 * rollout flag is off for the project's owning organization (NOT_FOUND), or
 * the caller cannot edit the project ({@link canDecideOverview}; FORBIDDEN),
 * re-checked on every call. Then ONE transaction under the project row lock:
 * sync, a compare-and-set per id, each touched section's legacy column
 * rewritten once. Each id gets a typed outcome; a refusal of one id
 * (outdated, already decided, superseded, invalid) is an outcome, not an
 * HTTP error, and the other ids still apply. A busy project is a retryable
 * CONFLICT `OVERVIEW_BUSY`; a trashed or draft project the same CONFLICTs as
 * the item commands.
 *
 * Every write uses the organization read from the locked project row, never
 * the session's, so a guest Editor's accept lands in the project's
 * organization. Audited as `project.overview.recommendations_decided` with,
 * per id, the decision and its outcome, the landed classification, the
 * edited marker and the "confirm as current" marker; never a proposed or
 * edited value.
 */
export async function decideOverviewRecommendations(
	actor: OverviewWriteActor,
	decisions: readonly OverviewDecisionInput[],
): Promise<OverviewDecideOutput> {
	requireOverviewSession(
		actor,
		"Deciding Overview recommendations needs a signed-in session.",
	);
	const { access } = await authorizeOverviewCaller(actor);
	if (!canDecideOverview(access)) {
		throw new ORPCError("FORBIDDEN", {
			message:
				"You don't have permission to decide this project's Overview recommendations.",
		});
	}

	let result: Awaited<ReturnType<typeof decideOverviewRecommendationRows>>;
	try {
		result = await decideOverviewRecommendationRows({
			projectId: actor.projectId,
			decidedById: actor.userId,
			decisions: decisions.map((entry) => ({
				recommendationId: entry.recommendationId,
				decision: DECISION_BY_ACTION[entry.decision],
				...(entry.editedValue
					? { editedValue: entry.editedValue }
					: {}),
				...(entry.confirmAsCurrent ? { confirmAsCurrent: true } : {}),
			})),
			// The Brief keeps the bound `projects.update` applies to it.
			briefMaxLength: INPUT_BOUNDS.description,
			// The same rule the read uses to withhold a recommendation's text.
			// Asked under the project lock, through the locked transaction.
			citesWithheldEvidence: async (tx, lists) =>
				(
					await resolveOverviewEvidence(
						{
							projectId: actor.projectId,
							userId: actor.userId,
							access,
						},
						lists,
						tx,
					)
				).map((resolved) =>
					resolved.some(
						(reference) => reference.access === "restricted",
					),
				),
		});
	} catch (error) {
		if (isOverviewTransientError(error)) {
			throw overviewBusyError();
		}
		throw error;
	}
	if (result.status !== "ok") {
		throw overviewWriteError(result);
	}

	if (result.results.some((entry) => DECIDED_OUTCOMES.has(entry.outcome))) {
		recordAuditFromRequest(actor.request, {
			action: "project.overview.recommendations_decided",
			category: "project",
			organizationId: result.organizationId,
			projectId: actor.projectId,
			resource: await projectAuditResource(
				actor.projectId,
				result.organizationId,
			),
			metadata: {
				changedFields: [
					...result.columnsWritten.map(
						(section) => OVERVIEW_SECTION_COLUMNS[section],
					),
					...(result.briefWritten ? ["description"] : []),
				],
				decisions: result.results.map((entry, index) =>
					auditedDecision(
						decisions[index] as OverviewDecisionInput,
						entry,
					),
				),
			},
		});
	}

	return {
		results: result.results.map((entry) =>
			entry.outcome === "ALREADY_DECIDED"
				? {
						...entry,
						decision: oneOf(OVERVIEW_DECISIONS, entry.decision),
					}
				: entry,
		),
		columnsWritten: result.columnsWritten,
		briefWritten: result.briefWritten,
	};
}
