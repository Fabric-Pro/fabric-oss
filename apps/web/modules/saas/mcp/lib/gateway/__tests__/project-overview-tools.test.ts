/**
 * The Project Overview MCP reads (Fizzy #2188), end to end through the
 * gateway: session binding, the key's scope, the gateway's project gate, the
 * handler, and the real `readOverview` command with its real rollout gate,
 * effective-permission resolver and evidence resolver.
 *
 * The world is the Phase 1 procedure tests' harness: three organizations with
 * a flag each, and one user per access path to project A. Only the snapshot
 * loader and the database are stand-ins.
 */
import { PARLUME_GRANT_SCOPES } from "@repo/api/lib/agent-service-auth";
import { FABRIC_CHAT_TOOL_DEFINITIONS } from "@repo/temporal/fabric-gateway-tools";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@repo/database", async () => {
	const harness = await import(
		"@repo/api/modules/projects/procedures/overview/__tests__/overview-harness"
	);
	const { world } = harness;
	return {
		...(await harness.databaseModule()),
		// The gateway's project gate, over the same world: the project's
		// creator or a member with a project row reaches it.
		getProjectAccessContext: async (projectId: string, userId: string) => {
			const project = world.projects.get(projectId);
			if (
				!project ||
				(project.userId !== userId &&
					!world.projectMembers.has(`${projectId}:${userId}`))
			) {
				return null;
			}
			return { organizationId: project.organizationId };
		},
		isProjectSoftDeleted: async (projectId: string) =>
			Boolean(world.projects.get(projectId)?.deletedAt),
		isOrganizationLive: async () => true,
	};
});
vi.mock(
	"@repo/api/modules/projects/lib/roadmap-recommendations/availability",
	async () => ({
		isRoadmapRecommendationProviderAvailable: (
			await import(
				"@repo/api/modules/projects/procedures/overview/__tests__/overview-harness"
			)
		).mocks.isRoadmapRecommendationProviderAvailable,
	}),
);
vi.mock("@repo/api/modules/v1/instruction-direct-repository", () => ({
	getDirectRepositoryState: vi.fn(),
}));

import {
	decideOverviewRecommendations,
	readOverview,
} from "@repo/api/modules/projects/lib/overview/commands";
import {
	completedRun,
	evidenceQueries,
	item,
	mocks,
	ORG_A,
	ORG_GUEST,
	overviewRows,
	PROJECT_A,
	PROJECT_T,
	recommendation,
	resetMocks,
	resetWorld,
	USERS,
	world,
} from "@repo/api/modules/projects/procedures/overview/__tests__/overview-harness";
import {
	executePlatformTool,
	PLATFORM_TOOL_DEFINITIONS,
} from "../platform-tools";
import { pinnedSessionTools } from "../project-binding";
import { serviceSessionScopes } from "../tool-scope";
import type { GatewaySession, ToolCallResult } from "../types";

const OVERVIEW = "fabric_get_project_overview";
const RECOMMENDATIONS = "fabric_list_project_overview_recommendations";
const NOT_FOUND = { error: "Project not found or access denied" };

function key(
	userId: string,
	scopes: string[],
	overrides: Partial<GatewaySession> = {},
): GatewaySession {
	return {
		sessionId: "session-example",
		userId,
		organizationId: ORG_A,
		userName: "Example User",
		email: "dev@example.com",
		role: "user",
		credential: "organization-key",
		scopes,
		createdAt: new Date("2026-11-20T00:00:00Z"),
		expiresAt: new Date("2026-11-21T00:00:00Z"),
		...overrides,
	};
}

function body(result: ToolCallResult): Record<string, unknown> {
	return JSON.parse(result.content[0].text as string);
}

async function call(
	tool: string,
	session: GatewaySession,
	args: Record<string, unknown> = { projectId: PROJECT_A },
) {
	const result = await executePlatformTool(tool, args, session);
	return { result, body: body(result) };
}

const EVIDENCE_AT = "2026-11-19T09:00:00.000Z";

/** Project A with React and Postgres accepted and Redis proposed. */
function seedUndecidedAddition() {
	world.contexts.set("ctx-arch", {
		projectId: PROJECT_A,
		type: "FILE",
		title: "Architecture notes",
	});
	world.stories.set("story-cache", {
		projectId: PROJECT_A,
		identifier: "F-12",
		title: "Add a cache",
	});
	const addition = recommendation({
		kind: "ADD_ITEM",
		flagDetail: null,
		proposedValue: {
			kind: "ADD_ITEM",
			item: { label: "Redis", classification: "TO_BE" },
		},
		rationale: "The roadmap plans a cache.",
		evidence: [
			{
				kind: "CONTEXT_SOURCE",
				sourceId: "ctx-arch",
				label: "Architecture notes",
				sourceUpdatedAt: EVIDENCE_AT,
			},
			{
				kind: "ROADMAP_ITEM",
				sourceId: "story-cache",
				label: "F-12 Add a cache",
				sourceUpdatedAt: EVIDENCE_AT,
			},
		],
	});
	world.rows.set(
		PROJECT_A,
		overviewRows(PROJECT_A, {
			items: [
				item({
					section: "techStack",
					label: "React",
					position: 0,
					classification: "AS_IS",
				}),
				item({ section: "techStack", label: "Postgres", position: 1 }),
			],
			pending: [addition],
			runs: {
				lastCompleted: completedRun(),
				active: null,
				failedSinceLastCompleted: null,
			},
		}),
	);
	return addition;
}

beforeEach(() => {
	resetWorld();
	vi.clearAllMocks();
	resetMocks();
});

describe("Project Overview MCP reads (Fizzy #2188)", () => {
	it.each([OVERVIEW, RECOMMENDATIONS])(
		"refuses %s to a key without projects:read, naming the scope",
		async (tool) => {
			const { result, body } = await call(
				tool,
				key(USERS.editor, ["features:read"]),
			);
			expect(result.isError).toBe(true);
			expect(body.error).toContain(
				`does not have the "projects:read" scope required by ${tool}`,
			);
			expect(mocks.loadProjectOverviewRows).not.toHaveBeenCalled();
		},
	);

	it("lets a Viewer's mcp:write key read the Overview and refuses it the recommendations in permission words, not scope words", async () => {
		seedUndecidedAddition();
		const session = key(USERS.viewer, ["mcp:write"]);

		const overview = await call(OVERVIEW, session);
		expect(overview.result.isError).toBeFalsy();
		expect(overview.body.undecidedCount).toBe(1);

		const recommendations = await call(RECOMMENDATIONS, session);
		expect(recommendations.result.isError).toBe(true);
		expect(recommendations.body.error).toContain(
			"shown only to people who may edit this project",
		);
		expect(recommendations.body.error).not.toContain("scope");
	});

	it("answers not-found to an organization key on a project another organization hosts, before the command runs", async () => {
		// The guest Editor may open project A in the app, but their key is
		// bound to their own organization, which does not host it.
		const session = key(USERS.guestEditor, ["mcp:read"], {
			organizationId: ORG_GUEST,
		});
		for (const tool of [OVERVIEW, RECOMMENDATIONS]) {
			const { body } = await call(tool, session);
			expect(body).toEqual(NOT_FOUND);
		}
		expect(mocks.loadProjectOverviewRows).not.toHaveBeenCalled();
		expect(mocks.isFeatureEnabled).not.toHaveBeenCalled();
	});

	it("refuses a key whose creator was removed from the project after issuing it", async () => {
		const session = key(USERS.editor, ["mcp:read"]);
		expect((await call(OVERVIEW, session)).result.isError).toBeFalsy();

		world.projectMembers.delete(`${PROJECT_A}:${USERS.editor}`);

		for (const tool of [OVERVIEW, RECOMMENDATIONS]) {
			expect((await call(tool, session)).body).toEqual(NOT_FOUND);
		}
	});

	it("keeps an undecided tech stack addition out of the Overview and lists it as undecided for an Editor", async () => {
		const addition = seedUndecidedAddition();
		const session = key(USERS.editor, ["mcp:read"]);

		const overview = await call(OVERVIEW, session);
		const sections = overview.body.sections as Record<
			string,
			Array<{ label: string; displayState: string }>
		>;
		expect(sections.techStack.map(({ label }) => label)).toEqual([
			"React",
			"Postgres",
		]);
		expect(sections.techStack[0].displayState).toBe("AS_IS");
		expect(JSON.stringify(overview.body)).not.toContain("Redis");
		expect(overview.body.undecidedCount).toBe(1);

		const recommendations = await call(RECOMMENDATIONS, session);
		expect(recommendations.result.isError).toBeFalsy();
		expect(recommendations.body.undecided).toEqual([
			expect.objectContaining({
				id: addition.id,
				kind: "ADD_ITEM",
				status: "PENDING",
				proposedValue: {
					kind: "ADD_ITEM",
					item: { label: "Redis", classification: "TO_BE" },
				},
				rationale: "The roadmap plans a cache.",
			}),
		]);
	});

	it("agrees with the in-app read after an accept through the deciding command, over a stand-in for its transaction", async () => {
		const addition = seedUndecidedAddition();
		const seeded = world.rows.get(PROJECT_A);
		if (!seeded) {
			throw new Error("seedUndecidedAddition stores project A's rows");
		}
		world.rows.set(PROJECT_A, {
			...seeded,
			recentlyClosed: [
				recommendation({
					status: "SUPERSEDED",
					statusReason: "A newer refresh replaced it.",
				}),
				recommendation({
					kind: "ADD_ITEM",
					flagDetail: null,
					proposedValue: {
						kind: "ADD_ITEM",
						item: { label: "Memcached", classification: "TO_BE" },
					},
					status: "OUTDATED",
					statusReason: "The section changed after it was made.",
				}),
			],
		});
		// The locked decide transaction is stood in for: it writes what an
		// accept of an addition writes, into the rows the read loads (the
		// item, the legacy column, the recommendation no longer pending). So
		// this proves the command's wiring and both reads over that state,
		// not the transaction's writes, which the database package's Postgres
		// tests prove.
		mocks.decideOverviewRecommendations.mockImplementation(
			async (input: {
				projectId: string;
				decisions: Array<{
					recommendationId: string;
					decision: string;
				}>;
			}) => {
				const rows = world.rows.get(input.projectId);
				const [decision] = input.decisions;
				if (
					!rows ||
					decision?.decision !== "ACCEPT" ||
					decision.recommendationId !== addition.id
				) {
					throw new Error("unexpected decide call");
				}
				const accepted = item({
					section: "techStack",
					label: "Redis",
					position: 2,
					classification: "TO_BE",
					origin: "RECOMMENDATION",
				});
				world.rows.set(input.projectId, {
					...rows,
					project: {
						...rows.project,
						techStack: [...(rows.project.techStack ?? []), "Redis"],
					},
					items: [...rows.items, accepted],
					pending: rows.pending.filter(
						({ id }) => id !== addition.id,
					),
				});
				return {
					status: "ok",
					organizationId: ORG_A,
					results: [
						{
							recommendationId: addition.id,
							outcome: "APPLIED",
							section: "techStack",
							itemId: accepted.id,
							classification: "TO_BE",
							confirmedAsCurrent: false,
							edited: false,
						},
					],
					columnsWritten: ["techStack"],
					briefWritten: false,
				};
			},
		);

		const decided = await decideOverviewRecommendations(
			{
				projectId: PROJECT_A,
				userId: USERS.editor,
				request: {
					user: { id: USERS.editor, email: "dev@example.com" },
					session: { id: "session-example" },
				},
			},
			[{ recommendationId: addition.id, decision: "accept" }],
		);
		expect(decided.results).toEqual([
			expect.objectContaining({
				recommendationId: addition.id,
				outcome: "APPLIED",
			}),
		]);
		expect(mocks.decideOverviewRecommendations).toHaveBeenCalledWith(
			expect.objectContaining({
				projectId: PROJECT_A,
				decidedById: USERS.editor,
				decisions: [
					{ recommendationId: addition.id, decision: "ACCEPT" },
				],
			}),
		);

		const session = key(USERS.editor, ["mcp:read"]);
		const inApp = JSON.parse(
			JSON.stringify(
				await readOverview({
					projectId: PROJECT_A,
					userId: USERS.editor,
				}),
			),
		);

		const overview = (await call(OVERVIEW, session)).body;
		expect(overview.undecidedCount).toBe(inApp.undecidedCount);
		expect(overview.brief).toBe(inApp.brief.text);
		expect(overview.refreshMode).toEqual({
			mode: inApp.refreshMode.mode,
			isDefault: inApp.refreshMode.isDefault,
		});
		for (const section of [
			"goals",
			"featureSnapshot",
			"techStack",
			"projectTypes",
		]) {
			expect(
				(overview.sections as Record<string, unknown>)[section],
				section,
			).toEqual(
				inApp.sections[section].items.map(
					(entry: Record<string, unknown>) => ({
						itemId: entry.itemId,
						label: entry.label,
						position: entry.position,
						displayState: entry.displayState,
						classification: entry.classification,
						horizon: entry.horizon,
						origin: entry.origin,
					}),
				),
			);
		}
		// Read through the real merge with the legacy column: without the
		// column write the sync drops the item, and without the item write the
		// entry is an unclassified existing field.
		expect(
			(overview.sections as Record<string, Array<{ label: string }>>)
				.techStack,
		).toEqual([
			expect.objectContaining({ label: "React" }),
			expect.objectContaining({ label: "Postgres" }),
			expect.objectContaining({
				label: "Redis",
				displayState: "TO_BE",
				classification: "TO_BE",
				origin: "RECOMMENDATION",
			}),
		]);
		expect(overview.undecidedCount).toBe(0);

		const recommendations = (await call(RECOMMENDATIONS, session)).body;
		expect(inApp.recommendations.superseded).toHaveLength(1);
		expect(inApp.recommendations.outdated).toHaveLength(1);
		expect(recommendations.undecided).toEqual(
			inApp.recommendations.undecided,
		);
		expect(recommendations.superseded).toEqual(
			inApp.recommendations.superseded,
		);
		expect(recommendations.outdated).toEqual(
			inApp.recommendations.outdated,
		);
	});

	it("gives a decider exactly the accepted Overview's fields, at every depth", async () => {
		seedUndecidedAddition();
		const { body: overview } = await call(
			OVERVIEW,
			key(USERS.owner, ["mcp:read"]),
		);
		expect(Object.keys(overview).sort()).toEqual([
			"brief",
			"lastRefresh",
			"projectId",
			"refreshInProgress",
			"refreshMode",
			"sectionOutcomes",
			"sections",
			"undecidedCount",
		]);
		const sections = overview.sections as Record<string, object[]>;
		expect(Object.keys(sections).sort()).toEqual([
			"featureSnapshot",
			"goals",
			"projectTypes",
			"techStack",
		]);
		for (const entry of Object.values(sections).flat()) {
			expect(Object.keys(entry).sort()).toEqual([
				"classification",
				"displayState",
				"horizon",
				"itemId",
				"label",
				"origin",
				"position",
			]);
		}
		expect(Object.keys(overview.refreshMode as object).sort()).toEqual([
			"isDefault",
			"mode",
		]);
		expect(Object.keys(overview.lastRefresh as object).sort()).toEqual([
			"completedAt",
			"mode",
			"startedAt",
			"trigger",
		]);
		const outcomes = overview.sectionOutcomes as {
			outcomes: Record<string, object>;
		};
		expect(Object.keys(outcomes).sort()).toEqual([
			"outcomes",
			"refreshedAt",
		]);
		for (const entry of Object.values(outcomes.outcomes)) {
			expect(Object.keys(entry)).toEqual(["outcome"]);
		}
		const text = JSON.stringify(overview);
		for (const word of [
			"rationale",
			"evidence",
			"proposedValue",
			"recommendedAdditions",
			"canDecide",
			"The roadmap plans a cache.",
		]) {
			expect(text).not.toContain(word);
		}
	});

	it("withholds a recommendation's text from a key that may not read the feature it cites", async () => {
		const addition = seedUndecidedAddition();
		const rows = world.rows.get(PROJECT_A);
		if (!rows) {
			throw new Error("seedUndecidedAddition stores project A's rows");
		}
		const featureOnly = "Nimbus queue from F-12";
		world.rows.set(PROJECT_A, {
			...rows,
			pending: [
				{
					...addition,
					proposedValue: {
						kind: "ADD_ITEM",
						item: { label: featureOnly, classification: "TO_BE" },
					},
					rationale: `The roadmap item plans the ${featureOnly}.`,
				},
			],
		});

		const scoped = await call(
			RECOMMENDATIONS,
			key(USERS.editor, ["projects:read"]),
		);
		expect(scoped.result.isError).toBeFalsy();
		expect(JSON.stringify(scoped.body)).not.toContain("Nimbus");
		const [withheld] = (scoped.body as { undecided: unknown[] }).undecided;
		expect(withheld).toEqual(
			expect.objectContaining({
				id: addition.id,
				status: "PENDING",
				content: "restricted",
			}),
		);
		expect(withheld).not.toHaveProperty("rationale");
		expect(withheld).not.toHaveProperty("proposedValue");

		const featureKey = await call(
			RECOMMENDATIONS,
			key(USERS.editor, ["projects:read", "features:read"]),
		);
		expect(JSON.stringify(featureKey.body)).toContain(featureOnly);
	});

	it("names no removed item on a recommendation whose text is withheld", async () => {
		world.contexts.set("ctx-meeting", {
			projectId: PROJECT_A,
			type: "TRANSCRIPT",
			title: "Planning call",
		});
		world.parlumeSessions.push({
			projectId: PROJECT_A,
			transcriptContextId: "ctx-meeting",
			attendeeUserIds: [USERS.admin],
		});
		const flag = recommendation({
			targetItemId: "item-removed",
			targetLabelSnapshot: "Halcyon queue",
			status: "OUTDATED",
			statusReason: "The item was removed.",
			evidence: [
				{
					kind: "TRANSCRIPT",
					sourceId: "ctx-meeting",
					label: "Planning call",
					sourceUpdatedAt: EVIDENCE_AT,
				},
			],
		});
		world.rows.set(
			PROJECT_A,
			overviewRows(PROJECT_A, {
				recentlyClosed: [flag],
				runs: {
					lastCompleted: completedRun(),
					active: null,
					failedSinceLastCompleted: null,
				},
			}),
		);

		const inApp = await readOverview({
			projectId: PROJECT_A,
			userId: USERS.editor,
		});
		const overMcp = await call(
			RECOMMENDATIONS,
			key(USERS.editor, ["mcp:read"]),
		);
		const forAttendee = await readOverview({
			projectId: PROJECT_A,
			userId: USERS.admin,
		});

		expect(inApp.recommendations).toMatchObject({
			outdated: [{ id: flag.id, targetLabel: null }],
		});
		expect(JSON.stringify(inApp)).not.toContain("Halcyon");
		expect(JSON.stringify(overMcp.body)).not.toContain("Halcyon");
		expect(forAttendee.recommendations).toMatchObject({
			outdated: [{ id: flag.id, targetLabel: "Halcyon queue" }],
		});
	});

	it("names no removed item on a recommendation withheld from a key without features:read", async () => {
		world.stories.set("story-queue", {
			projectId: PROJECT_A,
			identifier: "F-31",
			title: "Queue rework",
		});
		const flag = recommendation({
			targetItemId: "item-removed",
			targetLabelSnapshot: "Halcyon queue",
			status: "OUTDATED",
			statusReason: "The item was removed.",
			evidence: [
				{
					kind: "ROADMAP_ITEM",
					sourceId: "story-queue",
					label: "F-31 Queue rework",
					sourceUpdatedAt: EVIDENCE_AT,
				},
			],
		});
		world.rows.set(
			PROJECT_A,
			overviewRows(PROJECT_A, {
				recentlyClosed: [flag],
				runs: {
					lastCompleted: completedRun(),
					active: null,
					failedSinceLastCompleted: null,
				},
			}),
		);

		const withoutFeatures = await call(
			RECOMMENDATIONS,
			key(USERS.editor, ["projects:read"]),
		);
		const withFeatures = await call(
			RECOMMENDATIONS,
			key(USERS.editor, ["projects:read", "features:read"]),
		);

		expect(withoutFeatures.body.outdated).toEqual([
			expect.objectContaining({
				id: flag.id,
				content: "restricted",
				targetLabel: null,
			}),
		]);
		expect(JSON.stringify(withoutFeatures.body)).not.toContain("Halcyon");
		expect(withFeatures.body.outdated).toEqual([
			expect.objectContaining({
				id: flag.id,
				targetLabel: "Halcyon queue",
			}),
		]);
	});

	it("reads the accepted Overview for a decider without resolving recommendation evidence", async () => {
		seedUndecidedAddition();
		const session = key(USERS.editor, ["mcp:read", "features:read"]);

		const overview = await call(OVERVIEW, session);

		expect(overview.result.isError).toBeFalsy();
		expect(overview.body.undecidedCount).toBe(1);
		for (const query of Object.values(evidenceQueries)) {
			expect(query).not.toHaveBeenCalled();
		}

		// The recommendations tool still resolves it for the same person.
		const recommendations = await call(RECOMMENDATIONS, session);
		expect(recommendations.result.isError).toBeFalsy();
		expect(evidenceQueries.contexts).toHaveBeenCalled();
	});

	it("withholds a recommendation's text from a person who may not open the transcript it cites", async () => {
		const addition = seedUndecidedAddition();
		const rows = world.rows.get(PROJECT_A);
		if (!rows) {
			throw new Error("seedUndecidedAddition stores project A's rows");
		}
		world.contexts.set("ctx-meeting", {
			projectId: PROJECT_A,
			type: "TRANSCRIPT",
			title: "Planning call",
		});
		world.parlumeSessions.push({
			projectId: PROJECT_A,
			transcriptContextId: "ctx-meeting",
			attendeeUserIds: [USERS.admin],
		});
		world.rows.set(PROJECT_A, {
			...rows,
			pending: [
				{
					...addition,
					rationale: "The planning call agreed on Halcyon.",
					evidence: [
						{
							kind: "TRANSCRIPT",
							sourceId: "ctx-meeting",
							label: "Planning call",
							sourceUpdatedAt: EVIDENCE_AT,
						},
					],
				},
			],
		});

		// The app marks the transcript restricted for the editor, who was
		// not at the meeting, and withholds the text written from it.
		const inApp = await readOverview({
			projectId: PROJECT_A,
			userId: USERS.editor,
		});
		if (inApp.recommendations.access !== "decider") {
			throw new Error("an editor decides recommendations");
		}
		expect(inApp.recommendations.undecided[0]).toMatchObject({
			rationale: null,
			proposedValue: null,
			evidence: [{ kind: "TRANSCRIPT", access: "restricted" }],
		});
		expect(JSON.stringify(inApp)).not.toContain("Halcyon");

		const absent = await call(
			RECOMMENDATIONS,
			key(USERS.editor, ["mcp:read"]),
		);
		expect(JSON.stringify(absent.body)).not.toContain("Halcyon");
		expect((absent.body as { undecided: unknown[] }).undecided[0]).toEqual(
			expect.objectContaining({ id: addition.id, content: "restricted" }),
		);

		const attendee = await call(
			RECOMMENDATIONS,
			key(USERS.admin, ["mcp:read"]),
		);
		expect(JSON.stringify(attendee.body)).toContain("Halcyon");
	});

	it("shows feature evidence only to a key whose scopes read features, on undecided, superseded and outdated recommendations alike", async () => {
		const addition = seedUndecidedAddition();
		world.stories.set("story-pm", {
			projectId: PROJECT_A,
			identifier: "PM-7",
			title: "Pilot rollout",
		});
		const pmRecord = {
			kind: "PM_RECORD" as const,
			sourceId: "story-pm",
			label: "PM-7 Pilot rollout",
			sourceUpdatedAt: EVIDENCE_AT,
		};
		// A cited roadmap item that was deleted: the app shows it unavailable.
		const deletedRoadmapItem = {
			kind: "ROADMAP_ITEM" as const,
			sourceId: "story-deleted",
			label: "F-9 Removed item",
			sourceUpdatedAt: EVIDENCE_AT,
		};
		const rows = world.rows.get(PROJECT_A);
		if (!rows) {
			throw new Error("seedUndecidedAddition stores project A's rows");
		}
		world.rows.set(PROJECT_A, {
			...rows,
			pending: [
				{
					...addition,
					evidence: [
						...addition.evidence,
						pmRecord,
						deletedRoadmapItem,
					],
				},
			],
			recentlyClosed: [
				recommendation({
					status: "SUPERSEDED",
					statusReason: "A newer refresh replaced it.",
					evidence: [deletedRoadmapItem],
				}),
				recommendation({
					status: "OUTDATED",
					statusReason: "The section changed after it was made.",
					evidence: [pmRecord],
				}),
			],
		});
		const evidenceFor = async (scopes: string[]) => {
			const { body } = await call(
				RECOMMENDATIONS,
				key(USERS.editor, scopes),
			);
			const lists = body as Record<
				"undecided" | "superseded" | "outdated",
				Array<{ evidence: unknown }>
			>;
			return {
				undecided: lists.undecided[0].evidence,
				superseded: lists.superseded[0].evidence,
				outdated: lists.outdated[0].evidence,
			};
		};

		expect(await evidenceFor(["projects:read"])).toEqual({
			undecided: [
				{
					kind: "CONTEXT_SOURCE",
					access: "open",
					sourceId: "ctx-arch",
					label: "Architecture notes",
					sourceUpdatedAt: EVIDENCE_AT,
					// Open evidence passes on as the app reads it, type included.
					contextType: "FILE",
				},
				{ kind: "ROADMAP_ITEM", access: "restricted" },
				{ kind: "PM_RECORD", access: "restricted" },
				// Not "unavailable": the key may not learn the item was deleted.
				{ kind: "ROADMAP_ITEM", access: "restricted" },
			],
			superseded: [{ kind: "ROADMAP_ITEM", access: "restricted" }],
			outdated: [{ kind: "PM_RECORD", access: "restricted" }],
		});

		const inApp = JSON.parse(
			JSON.stringify(
				await readOverview({
					projectId: PROJECT_A,
					userId: USERS.editor,
				}),
			),
		);
		const asInApp = {
			undecided: inApp.recommendations.undecided[0].evidence,
			superseded: inApp.recommendations.superseded[0].evidence,
			outdated: inApp.recommendations.outdated[0].evidence,
		};
		expect(asInApp).toEqual({
			undecided: [
				expect.objectContaining({
					kind: "CONTEXT_SOURCE",
					access: "open",
				}),
				expect.objectContaining({
					kind: "ROADMAP_ITEM",
					access: "open",
					sourceId: "story-cache",
				}),
				expect.objectContaining({
					kind: "PM_RECORD",
					access: "open",
					sourceId: "story-pm",
				}),
				{ kind: "ROADMAP_ITEM", access: "unavailable" },
			],
			superseded: [{ kind: "ROADMAP_ITEM", access: "unavailable" }],
			outdated: [
				expect.objectContaining({ kind: "PM_RECORD", access: "open" }),
			],
		});
		for (const scopes of [
			["projects:read", "features:read"],
			["mcp:read"],
		]) {
			expect(await evidenceFor(scopes), scopes.join(" ")).toEqual(
				asInApp,
			);
		}
	});

	it("holds a project-bound session to its project, and reads it when projectId is left out", async () => {
		// A second organization A project the same Editor may open, so only
		// the session's binding stands between them.
		const otherProject = "proj-a-second";
		world.projects.set(otherProject, {
			organizationId: ORG_A,
			userId: USERS.owner,
			name: "Second example project",
			deletedAt: null,
		});
		world.projectMembers.set(`${otherProject}:${USERS.editor}`, "EDITOR");
		world.rows.set(otherProject, overviewRows(otherProject));
		const unbound = key(USERS.editor, ["mcp:read"]);
		for (const tool of [OVERVIEW, RECOMMENDATIONS]) {
			const { result } = await call(tool, unbound, {
				projectId: otherProject,
			});
			expect(result.isError, tool).toBeFalsy();
		}
		mocks.loadProjectOverviewRows.mockClear();

		const bound = key(USERS.editor, ["mcp:read"], {
			credential: "oauth",
			projectId: PROJECT_A,
		});
		for (const tool of [OVERVIEW, RECOMMENDATIONS]) {
			expect(
				(await call(tool, bound, { projectId: otherProject })).body,
			).toEqual(NOT_FOUND);
		}
		expect(mocks.loadProjectOverviewRows).not.toHaveBeenCalled();

		const { result, body } = await call(OVERVIEW, bound, {});
		expect(result.isError).toBeFalsy();
		expect(body.projectId).toBe(PROJECT_A);
	});

	it("gives a meeting's agent the Overview of the meeting's project, and never the recommendations", async () => {
		const meeting = key(USERS.editor, [], {
			credential: "service",
			projectId: null,
			pinnedProjectId: PROJECT_A,
			scopes: serviceSessionScopes({
				projectId: PROJECT_A,
				scopes: PARLUME_GRANT_SCOPES,
			}),
			actingContext: {},
		});

		const overview = await call(OVERVIEW, meeting, {});
		expect(overview.result.isError).toBeFalsy();
		expect(overview.body.projectId).toBe(PROJECT_A);

		const recommendations = await call(RECOMMENDATIONS, meeting, {});
		expect(recommendations.result.isError).toBe(true);
		expect(recommendations.body.error).toContain("not available to");
		expect(mocks.loadProjectOverviewRows).toHaveBeenCalledTimes(1);
	});

	it("offers only these two Overview tools, both read-only, to keys, sign-ins, meetings and the in-app chat", () => {
		const overviewTools = (names: string[]) =>
			names.filter((name) => name.includes("overview")).sort();
		const platform = PLATFORM_TOOL_DEFINITIONS.filter(({ name }) =>
			name.includes("overview"),
		);
		expect(platform.map(({ name }) => name).sort()).toEqual([
			OVERVIEW,
			RECOMMENDATIONS,
		]);
		for (const tool of platform) {
			expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
		}
		expect(
			overviewTools(
				pinnedSessionTools(PLATFORM_TOOL_DEFINITIONS).map(
					({ name }) => name,
				),
			),
		).toEqual([OVERVIEW]);
		expect(
			overviewTools(FABRIC_CHAT_TOOL_DEFINITIONS.map(({ name }) => name)),
		).toEqual([OVERVIEW, RECOMMENDATIONS]);
	});

	it.each([OVERVIEW, RECOMMENDATIONS])(
		"answers %s with the flag off exactly as for a project that does not exist",
		async (tool) => {
			const session = key(USERS.owner, ["mcp:read"]);
			const unknown = await call(tool, session, {
				projectId: "proj-missing",
			});

			world.flags.set(ORG_A, false);
			const gated = await call(tool, session);

			expect(gated.body).toEqual(NOT_FOUND);
			expect(gated.result.content[0].text).toBe(
				unknown.result.content[0].text,
			);
			expect(mocks.isFeatureEnabled).toHaveBeenCalled();
		},
	);

	it("answers not-found for a trashed project the key's creator may otherwise open", async () => {
		// The command serves a trashed project (the app restores from it), so
		// the gateway's trash check is the only barrier here.
		const inApp = await readOverview({
			projectId: PROJECT_T,
			userId: USERS.editor,
		});
		expect(inApp.projectId).toBe(PROJECT_T);
		mocks.loadProjectOverviewRows.mockClear();

		const session = key(USERS.editor, ["mcp:read"]);
		for (const tool of [OVERVIEW, RECOMMENDATIONS]) {
			const { result } = await call(tool, session, {
				projectId: PROJECT_T,
			});
			expect(result.content[0].text, tool).toBe(
				JSON.stringify(NOT_FOUND),
			);
		}
		expect(mocks.loadProjectOverviewRows).not.toHaveBeenCalled();
	});

	it.each([OVERVIEW, RECOMMENDATIONS])(
		"surfaces an unexpected failure of %s as the gateway's internal error, not as not-found",
		async (tool) => {
			mocks.loadProjectOverviewRows.mockRejectedValueOnce(
				new Error("connection to db.example.com refused"),
			);
			const { result, body } = await call(
				tool,
				key(USERS.editor, ["mcp:read"]),
			);
			expect(result.isError).toBe(true);
			expect(body).toEqual({
				error: `${tool} failed because of an internal error. Nothing was confirmed; try again.`,
			});
		},
	);

	it.each([OVERVIEW, RECOMMENDATIONS])(
		"asks for a listed projectId when %s gets an empty one or an extra key",
		async (tool) => {
			const session = key(USERS.editor, ["mcp:read"]);
			for (const args of [
				{ projectId: "" },
				{ projectId: PROJECT_A, section: "techStack" },
			]) {
				const { result, body } = await call(tool, session, args);
				expect(result.isError, JSON.stringify(args)).toBe(true);
				expect(body, JSON.stringify(args)).toEqual({
					error: "Use a projectId from fabric_list_projects.",
				});
			}
			expect(mocks.loadProjectOverviewRows).not.toHaveBeenCalled();
		},
	);
});
