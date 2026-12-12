import type {
	OverviewRecommendationView,
	OverviewView,
} from "@repo/api/modules/projects/lib/overview/view-schema";
import {
	OVERVIEW_ITEM_SECTIONS,
	type OverviewEvidenceKind,
} from "@repo/utils/project-overview";
import { z } from "zod";
import { errorResult, jsonResult } from "../tool-results";
import { scopeSatisfied, type ToolScope } from "../tool-scope";
import type { GatewaySession, ToolCallResult } from "../types";
import type { PlatformToolHandler } from "./tool-family";

/**
 * The Project Overview's MCP reads (Fizzy #2188): thin adapters over the
 * shared `readOverview` command, which every transport uses.
 *
 * The command decides everything about the person: the rollout flag for the
 * organization that owns the project, their live tie to it, `PROJECT_READ`,
 * and whether they may decide recommendations. The gateway adds what only it
 * knows, and asks it first: the session's project binding, the credential's
 * organization, a trashed project or a host organization being deleted. Both
 * refusals answer the same not-found words, so an organization key learns
 * nothing about another organization's projects, and a project whose
 * organization has the flag off reads as one that does not exist.
 *
 * Tenant context: the command reads under the RLS wrapper with no tenant set,
 * as the context-quality adapters do; the gateway's database role reads
 * across tenants, and the access checks above are what scope the read.
 */

const NOT_FOUND = "Project not found or access denied";
const RECOMMENDATIONS_FORBIDDEN =
	"Overview recommendations are shown only to people who may edit this project. The person this credential acts for does not have that permission. fabric_get_project_overview still gives the accepted Overview and how many recommendations are undecided; someone who may edit the project reviews them in the app.";
const OVERVIEW_FORBIDDEN =
	"The person this credential acts for may not read this project's Overview.";

const input = z.strictObject({ projectId: z.string().min(1) });

/** The injected gateway read gate: the host organization, or null. */
type ProjectOverviewReadAccess = (
	projectId: string,
	session: GatewaySession,
) => Promise<{ organizationId: string | null } | null>;

/**
 * The shared read, loaded on first use: the command module reaches the AI
 * provider and usage-limit code, which the gateway's other tools never need
 * at load. Parsed through the wire schema the app's route declares as its
 * output, so a field the command adds by mistake never reaches an agent
 * either; the schema module is loaded lazily too, as it reads the database
 * package's schemas. `skipEvidence` is for the accepted-Overview tool only:
 * it shows no recommendation content, so it does not make the command resolve
 * evidence for it.
 */
async function readOverviewFor(
	projectId: string,
	session: GatewaySession,
	{ skipEvidence = false }: { skipEvidence?: boolean } = {},
): Promise<OverviewView> {
	const [{ readOverview }, { overviewViewSchema }] = await Promise.all([
		import("@repo/api/modules/projects/lib/overview/commands"),
		import("@repo/api/modules/projects/lib/overview/view-schema"),
	]);
	return overviewViewSchema.parse(
		await readOverview(
			{ projectId, userId: session.userId },
			{ skipEvidence },
		),
	);
}

/** Answer a refusal the command throws; rethrow anything else. */
function refusal(error: unknown, forbidden: string): ToolCallResult {
	const code = (error as { code?: unknown } | null)?.code;
	if (code === "NOT_FOUND") {
		return errorResult(NOT_FOUND);
	}
	if (code === "FORBIDDEN") {
		return errorResult(forbidden);
	}
	throw error;
}

type SectionOutcomes = NonNullable<OverviewView["sectionOutcomes"]>["outcomes"];
type SectionOutcome = SectionOutcomes[keyof SectionOutcomes];

/** A section's last refresh outcome, with its reasons when it has any. */
function acceptedOutcome(entry: SectionOutcome) {
	return {
		outcome: entry.outcome,
		...("reasons" in entry ? { reasons: entry.reasons } : {}),
	};
}

/**
 * Accepted state only, named field by field down to each item, so nothing the
 * portal view adds later (decider content above all) reaches an agent through
 * this tool unless it is added here on purpose.
 */
function acceptedOverview(view: OverviewView) {
	const sections = Object.fromEntries(
		OVERVIEW_ITEM_SECTIONS.map((section) => [
			section,
			view.sections[section].items.map((item) => ({
				itemId: item.itemId,
				label: item.label,
				position: item.position,
				displayState: item.displayState,
				classification: item.classification,
				horizon: item.horizon,
				origin: item.origin,
			})),
		]),
	);
	const last = view.lastCompletedRun;
	return {
		projectId: view.projectId,
		brief: view.brief.text,
		sections,
		refreshMode: {
			mode: view.refreshMode.mode,
			isDefault: view.refreshMode.isDefault,
		},
		lastRefresh: last
			? {
					startedAt: last.startedAt,
					completedAt: last.completedAt,
					mode: last.mode,
					trigger: last.trigger,
				}
			: null,
		refreshInProgress: view.activeRun !== null,
		sectionOutcomes: view.sectionOutcomes
			? {
					refreshedAt: view.sectionOutcomes.refreshedAt,
					outcomes: Object.fromEntries(
						Object.entries(view.sectionOutcomes.outcomes).map(
							([section, entry]) => [
								section,
								acceptedOutcome(entry),
							],
						),
					),
				}
			: null,
		undecidedCount: view.undecidedCount,
	};
}

/**
 * Evidence kinds whose sources an agent reads through a scope other than
 * `projects:read`: roadmap items and PM records are features, read with
 * `features:read`. Contexts, transcripts, documents and code contexts are
 * read through `projects:read`, which the tool already requires.
 */
const FEATURES_READ: ToolScope = { scope: "features:read", kind: "read" };
const EVIDENCE_SCOPE: Partial<Record<OverviewEvidenceKind, ToolScope>> = {
	ROADMAP_ITEM: FEATURES_READ,
	PM_RECORD: FEATURES_READ,
};

/**
 * A key never reads more than its scopes allow, whatever its creator may open
 * in the app. A reference to a source behind a scope the key lacks comes back
 * as its kind alone, as the app shows a source its viewer may not open; that
 * holds for a deleted source too, so the key does not learn it was removed.
 * A recommendation that cites such a source was written from it, so its text
 * (rationale, proposed value, flag detail, status reason) is withheld as well:
 * the key sees that the recommendation exists, never what the source said.
 * A source the person may not open, such as a meeting transcript they did not
 * attend, comes back restricted with its text already withheld by the command,
 * for every transport; here it gets the same `content: "restricted"` answer.
 */
function withinKeyScope(
	recommendation: OverviewRecommendationView,
	session: GatewaySession,
	standingItemIds: ReadonlySet<string>,
) {
	let citesUnreadable = false;
	const evidence = recommendation.evidence.map((reference) => {
		if (reference.access === "restricted") {
			citesUnreadable = true;
			return reference;
		}
		const scope = EVIDENCE_SCOPE[reference.kind];
		if (
			!scope ||
			scopeSatisfied(session.scopes, scope, session.credential)
		) {
			return reference;
		}
		citesUnreadable = true;
		return { kind: reference.kind, access: "restricted" as const };
	});
	if (!citesUnreadable) {
		return { ...recommendation, evidence };
	}
	return {
		id: recommendation.id,
		section: recommendation.section,
		kind: recommendation.kind,
		status: recommendation.status,
		content: "restricted" as const,
		targetItemId: recommendation.targetItemId,
		// Only the label of an item that still stands: a removed item's
		// saved label is not the accepted Overview's any more.
		targetLabel:
			recommendation.targetItemId &&
			standingItemIds.has(recommendation.targetItemId)
				? recommendation.targetLabel
				: null,
		evidence,
		createdAt: recommendation.createdAt,
		updatedAt: recommendation.updatedAt,
	};
}

export function createProjectOverviewTools(
	authorize: ProjectOverviewReadAccess,
) {
	const handlers = new Map<string, PlatformToolHandler>();
	handlers.set("fabric_get_project_overview", async (args, session) => {
		const parsed = input.safeParse(args);
		if (!parsed.success) {
			return errorResult("Use a projectId from fabric_list_projects.");
		}
		const access = await authorize(parsed.data.projectId, session);
		if (!access?.organizationId) {
			return errorResult(NOT_FOUND);
		}
		try {
			const view = await readOverviewFor(parsed.data.projectId, session, {
				skipEvidence: true,
			});
			return jsonResult(acceptedOverview(view));
		} catch (error) {
			return refusal(error, OVERVIEW_FORBIDDEN);
		}
	});
	handlers.set(
		"fabric_list_project_overview_recommendations",
		async (args, session) => {
			const parsed = input.safeParse(args);
			if (!parsed.success) {
				return errorResult(
					"Use a projectId from fabric_list_projects.",
				);
			}
			const access = await authorize(parsed.data.projectId, session);
			if (!access?.organizationId) {
				return errorResult(NOT_FOUND);
			}
			let view: OverviewView;
			try {
				view = await readOverviewFor(parsed.data.projectId, session);
			} catch (error) {
				return refusal(error, RECOMMENDATIONS_FORBIDDEN);
			}
			// A reader who cannot decide gets the count from the command,
			// never the content: refuse in words a scope refusal never uses.
			if (view.recommendations.access !== "decider") {
				return errorResult(RECOMMENDATIONS_FORBIDDEN);
			}
			const { undecided, superseded, outdated } = view.recommendations;
			const standing = new Set(
				OVERVIEW_ITEM_SECTIONS.flatMap((section) =>
					view.sections[section].items.flatMap(({ itemId }) =>
						itemId ? [itemId] : [],
					),
				),
			);
			const scoped = (r: OverviewRecommendationView) =>
				withinKeyScope(r, session, standing);
			return jsonResult({
				projectId: view.projectId,
				undecidedCount: view.undecidedCount,
				undecided: undecided.map(scoped),
				superseded: superseded.map(scoped),
				outdated: outdated.map(scoped),
			});
		},
	);
	return handlers;
}
