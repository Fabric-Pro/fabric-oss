import { ORPCError } from "@orpc/client";
import {
	addOverviewItem,
	buildProjectOverviewSnapshot,
	classifyOverviewItem,
	db,
	editOverviewItemText,
	loadProjectOverviewRows,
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
	removeOverviewItem,
	setOverviewGoalHorizon,
	setOverviewRefreshMode,
} from "@repo/database";
import { logger } from "@repo/logs";
import { hasPermission, type Permission, Permissions } from "@repo/permissions";
import {
	OVERVIEW_CLASSIFICATIONS,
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
import { isRoadmapRecommendationProviderAvailable } from "../roadmap-recommendations/availability";
import { resolveOverviewEvidence, seesProject } from "./evidence";
import {
	assertOverviewRefreshEnabled,
	overviewProjectNotFound,
} from "./feature";
import type {
	OverviewDisplayItem,
	OverviewItemCommandOutput,
	OverviewRecommendationView,
	OverviewRefreshModeOutput,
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

function oneOf<T extends string>(
	values: readonly T[],
	value: string | null | undefined,
): T | null {
	return values.find((candidate) => candidate === value) ?? null;
}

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
): OverviewView["sections"][OverviewItemSection]["recommendedAdditions"] {
	return undecided.flatMap((recommendation) => {
		const { proposedValue } = recommendation;
		if (
			recommendation.section !== section ||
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
 */
export async function readOverview(
	actor: OverviewActor,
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
			recommendedAdditions: canDecide
				? recommendedAdditions(undecided, section)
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
		recommendations: canDecide
			? await deciderRecommendations(actor, access, snapshot, undecided)
			: { access: "count_only" },
	};
}

/** The recommendations with their content, for a decider only. */
async function deciderRecommendations(
	actor: OverviewActor,
	access: EffectiveProjectAccess,
	snapshot: ReturnType<typeof buildProjectOverviewSnapshot>,
	undecided: ParsedRecommendation[],
): Promise<Extract<OverviewView["recommendations"], { access: "decider" }>> {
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
	const views = all.map(
		(recommendation, index): OverviewRecommendationView => {
			const { record } = recommendation;
			return {
				id: record.id,
				section: recommendation.section,
				kind: recommendation.kind,
				status:
					oneOf(
						OVERVIEW_VIEWABLE_RECOMMENDATION_STATUSES,
						record.status,
					) ?? "OUTDATED",
				statusReason: record.statusReason,
				targetItemId: record.targetItemId,
				targetLabel:
					(record.targetItemId
						? labelById.get(record.targetItemId)
						: undefined) ?? record.targetLabelSnapshot,
				baseRevision: record.baseRevision,
				proposedValue: recommendation.proposedValue,
				flagDetail: recommendation.flagDetail,
				rationale: record.rationale,
				confidence: record.confidence,
				evidence: evidence[index] ?? [],
				createdAt: record.createdAt,
				updatedAt: record.updatedAt,
			};
		},
	);
	return {
		access: "decider",
		undecided: views.slice(0, undecided.length),
		superseded: views.slice(
			undecided.length,
			undecided.length + superseded.length,
		),
		outdated: views.slice(undecided.length + superseded.length),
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
	  }
	| {
			action: "setHorizon";
			item: OverviewItemRef;
			horizon: OverviewGoalHorizon;
	  }
	| { action: "remove"; item: OverviewItemRef };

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
			});
		case "setHorizon":
			return setOverviewGoalHorizon({
				projectId,
				item: command.item,
				horizon: command.horizon,
			});
		case "remove":
			return removeOverviewItem({ projectId, item: command.item });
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
			resource: {
				type: "project",
				id: actor.projectId,
				name: await projectName(actor.projectId, organizationId),
			},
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
			resource: {
				type: "project",
				id: actor.projectId,
				name: await projectName(actor.projectId, organizationId),
			},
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
