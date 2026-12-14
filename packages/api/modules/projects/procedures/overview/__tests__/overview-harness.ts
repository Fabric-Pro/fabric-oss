/**
 * Shared world for the Project Overview procedure tests (Fizzy #2188).
 *
 * Three organizations whose PROJECT_OVERVIEW_REFRESH flag a test can flip,
 * and one user per access path to project A (owned by organization A):
 *
 *  - `owner`         — org A owner, creator of project A (org-role path);
 *  - `admin`         — org A member with a PROJECT_ADMIN row on project A;
 *  - `editor`        — org A member with an EDITOR row;
 *  - `viewer`        — org A member with a VIEWER row;
 *  - `commenter`     — org A member with a COMMENTER row;
 *  - `guestEditor`   — an EDITOR row on project A, no org A membership; their
 *                      session names their own organization, G;
 *  - `guestViewer`   — a VIEWER row on project A, likewise;
 *  - `orgStranger`   — org A member with no row on project A (cannot open it);
 *  - `outsider`      — org B owner, no tie to project A at all.
 *
 * Project T is a trashed org A project with the same rows as project A.
 *
 * The decisions are the real ones: the rollout gate middleware, the project
 * permission check, the effective-permission resolver, the admin-settings
 * rule and the evidence resolver run against this world through a fake `db`.
 * The Overview read's loader and the write queries are mocks the tests drive;
 * the read's in-memory merge (`buildProjectOverviewSnapshot`) is the real one.
 *
 * Each test file wires this in with its own `vi.mock` calls; the factories
 * import this module lazily.
 */

import { ORPCError } from "@orpc/client";
import type {
	OverviewReadRows,
	OverviewRecommendationRecord,
	OverviewRunRecord,
} from "@repo/database";
import { Permissions } from "@repo/permissions";
import { vi } from "vitest";

export const ORG_A = "org-a";
export const ORG_B = "org-b";
export const ORG_GUEST = "org-guest";
export const PROJECT_A = "proj-a";
export const PROJECT_T = "proj-trashed";
export const PROJECT_B = "proj-b";

export const USERS = {
	owner: "user-owner",
	admin: "user-admin",
	editor: "user-editor",
	viewer: "user-viewer",
	commenter: "user-commenter",
	guestEditor: "user-guest-editor",
	guestViewer: "user-guest-viewer",
	orgStranger: "user-org-stranger",
	outsider: "user-outsider",
} as const;

export const BASE_TIME = new Date("2026-11-20T10:00:00.000Z");

interface World {
	projects: Map<
		string,
		{
			organizationId: string;
			userId: string;
			name: string;
			deletedAt: Date | null;
		}
	>;
	/** `${organizationId}:${userId}` → org role. */
	orgMembers: Map<string, string>;
	/** `${projectId}:${userId}` → project role (accepted, not expiring). */
	projectMembers: Map<string, string>;
	/** PROJECT_OVERVIEW_REFRESH per organization. */
	flags: Map<string, boolean>;
	/** The Overview rows the loader returns, per project. */
	rows: Map<string, OverviewReadRows>;
	contexts: Map<string, { projectId: string; type: string; title: string }>;
	documents: Map<string, { projectId: string; title: string }>;
	stories: Map<
		string,
		{ projectId: string; identifier: string; title: string }
	>;
	/** Atlas analyses (the stack detected from manifests), by id. */
	analyses: Map<string, { projectId: string }>;
	/** Parlume sessions: transcript context id and verified attendees. */
	parlumeSessions: Array<{
		projectId: string;
		transcriptContextId: string;
		attendeeUserIds: string[];
	}>;
}

function createWorld(): World {
	const projectRoles: Array<[string, string]> = [
		[USERS.admin, "PROJECT_ADMIN"],
		[USERS.editor, "EDITOR"],
		[USERS.viewer, "VIEWER"],
		[USERS.commenter, "COMMENTER"],
		[USERS.guestEditor, "EDITOR"],
		[USERS.guestViewer, "VIEWER"],
	];
	const projectMembers = new Map<string, string>();
	for (const projectId of [PROJECT_A, PROJECT_T]) {
		for (const [userId, role] of projectRoles) {
			projectMembers.set(`${projectId}:${userId}`, role);
		}
	}
	return {
		projects: new Map([
			[
				PROJECT_A,
				{
					organizationId: ORG_A,
					userId: USERS.owner,
					name: "Example project",
					deletedAt: null,
				},
			],
			[
				PROJECT_T,
				{
					organizationId: ORG_A,
					userId: USERS.owner,
					name: "Example trashed project",
					deletedAt: new Date("2026-11-25T00:00:00.000Z"),
				},
			],
			[
				PROJECT_B,
				{
					organizationId: ORG_B,
					userId: USERS.outsider,
					name: "Other example project",
					deletedAt: null,
				},
			],
		]),
		orgMembers: new Map([
			[`${ORG_A}:${USERS.owner}`, "owner"],
			[`${ORG_A}:${USERS.admin}`, "member"],
			[`${ORG_A}:${USERS.editor}`, "member"],
			[`${ORG_A}:${USERS.viewer}`, "member"],
			[`${ORG_A}:${USERS.commenter}`, "member"],
			[`${ORG_A}:${USERS.orgStranger}`, "member"],
			[`${ORG_B}:${USERS.outsider}`, "owner"],
			[`${ORG_GUEST}:${USERS.guestEditor}`, "owner"],
			[`${ORG_GUEST}:${USERS.guestViewer}`, "owner"],
		]),
		projectMembers,
		flags: new Map([
			[ORG_A, true],
			[ORG_B, true],
			[ORG_GUEST, false],
		]),
		rows: new Map(),
		contexts: new Map(),
		documents: new Map(),
		stories: new Map(),
		analyses: new Map(),
		parlumeSessions: [],
	};
}

export const world: World = createWorld();

export function resetWorld(): void {
	Object.assign(world, createWorld());
	for (const projectId of [PROJECT_A, PROJECT_T, PROJECT_B]) {
		world.rows.set(projectId, overviewRows(projectId));
	}
}

// ---------------------------------------------------------------------------
// Row builders
// ---------------------------------------------------------------------------

let sequence = 0;

/** A project's Overview rows: legacy content only, never refreshed. */
export function overviewRows(
	projectId: string,
	overrides: Partial<Omit<OverviewReadRows, "project">> & {
		project?: Partial<OverviewReadRows["project"]>;
	} = {},
): OverviewReadRows {
	const project = world.projects.get(projectId);
	return {
		project: {
			id: projectId,
			organizationId: project?.organizationId ?? ORG_A,
			description: "An example brief.",
			goals: "Ship the pilot",
			techStack: ["React", "Postgres"],
			features: ["Sign in"],
			projectTypes: [],
			status: "ACTIVE",
			deletedAt: project?.deletedAt ?? null,
			...overrides.project,
		},
		refreshMode: overrides.refreshMode ?? null,
		items: overrides.items ?? [],
		runs: overrides.runs ?? {
			lastCompleted: null,
			active: null,
			failedSinceLastCompleted: null,
		},
		pending: overrides.pending ?? [],
		recentlyClosed: overrides.recentlyClosed ?? [],
	};
}

/** A persisted item. */
export function item(
	fields: Partial<OverviewReadRows["items"][number]> & {
		section: string;
		label: string;
		position: number;
	},
): OverviewReadRows["items"][number] {
	sequence += 1;
	return {
		id: `item-${sequence}`,
		classification: "NONE",
		horizon: fields.section === "goals" ? "UNSPECIFIED" : null,
		origin: "EXISTING_FIELD",
		revision: 1,
		...fields,
	};
}

/** A recommendation row; a STALE flag on nothing unless told otherwise. */
export function recommendation(
	fields: Partial<OverviewRecommendationRecord> = {},
): OverviewRecommendationRecord {
	sequence += 1;
	return {
		id: `rec-${sequence}`,
		section: "techStack",
		kind: "FLAG_ITEM",
		targetItemId: null,
		targetLabelSnapshot: null,
		baseRevision: 1,
		proposedValue: null,
		flagDetail: {
			flagType: "STALE",
			conflictSubject: "TEXT",
			suggestedValue: "Postgres 17",
		},
		rationale: "The repository moved on.",
		confidence: 0.7,
		evidence: [],
		status: "PENDING",
		statusReason: null,
		firstRunId: null,
		lastRunId: null,
		createdAt: BASE_TIME,
		updatedAt: BASE_TIME,
		...fields,
	};
}

export function completedRun(
	fields: Partial<OverviewRunRecord> = {},
): OverviewRunRecord {
	sequence += 1;
	return {
		id: `run-${sequence}`,
		trigger: "MANUAL",
		mode: "DO_BOTH",
		modeOverridden: false,
		status: "COMPLETED",
		startedById: USERS.editor,
		leaseExpiresAt: new Date(BASE_TIME.getTime() + 60 * 60 * 1000),
		errorCode: null,
		sectionOutcomes: {
			brief: { outcome: "DETERMINED" },
			goals: { outcome: "DETERMINED" },
			featureSnapshot: { outcome: "DETERMINED" },
			techStack: { outcome: "DETERMINED" },
			projectTypes: { outcome: "DETERMINED" },
		},
		sourceCategories: ["CONTEXT_SOURCE"],
		startedAt: BASE_TIME,
		completedAt: new Date(BASE_TIME.getTime() + 5 * 60 * 1000),
		...fields,
	};
}

// ---------------------------------------------------------------------------
// Mocks the tests drive
// ---------------------------------------------------------------------------

export const mocks = {
	loadProjectOverviewRows: vi.fn(),
	addOverviewItem: vi.fn(),
	editOverviewItemText: vi.fn(),
	classifyOverviewItem: vi.fn(),
	setOverviewGoalHorizon: vi.fn(),
	removeOverviewItem: vi.fn(),
	setOverviewRefreshMode: vi.fn(),
	/** Refresh runs: the claim and the guarded failure write, and the read. */
	claimOverviewRefreshRun: vi.fn(),
	failOverviewRefreshRun: vi.fn(),
	readOverviewRefreshRun: vi.fn(),
	/** Deciding recommendations: one locked transaction per call. */
	decideOverviewRecommendations: vi.fn(),
	/** The sync writer every write runs; a read must never reach it. */
	withOverviewProjectLock: vi.fn(),
	/** The live availability query; the read must never make it. */
	getProjectContextAvailability: vi.fn(),
	/** The flag store, over `world.flags`, spied. */
	isFeatureEnabled: vi.fn(),
	isRoadmapRecommendationProviderAvailable: vi.fn(),
	recordAudit: vi.fn(),
};

export function resetMocks(): void {
	for (const mock of Object.values(mocks)) {
		mock.mockReset();
	}
	mocks.loadProjectOverviewRows.mockImplementation(
		async (projectId: string) => world.rows.get(projectId) ?? null,
	);
	mocks.isFeatureEnabled.mockImplementation(
		async (flag: string, organizationId?: string) =>
			flag === "PROJECT_OVERVIEW_REFRESH" &&
			Boolean(organizationId) &&
			(world.flags.get(organizationId as string) ?? false),
	);
	mocks.isRoadmapRecommendationProviderAvailable.mockResolvedValue(true);
}

/** Every audit row the commands handed to the writer, in order. */
export function auditRows(): Array<Record<string, unknown>> {
	return mocks.recordAudit.mock.calls.map(
		([row]) => row as Record<string, unknown>,
	);
}

/** Every database write mock: none may be called by a read. */
export function writeMocks() {
	return [
		mocks.addOverviewItem,
		mocks.editOverviewItemText,
		mocks.classifyOverviewItem,
		mocks.setOverviewGoalHorizon,
		mocks.removeOverviewItem,
		mocks.setOverviewRefreshMode,
		mocks.claimOverviewRefreshRun,
		mocks.failOverviewRefreshRun,
		mocks.decideOverviewRecommendations,
		mocks.withOverviewProjectLock,
	];
}

// ---------------------------------------------------------------------------
// Module factories
// ---------------------------------------------------------------------------

function idsIn(where: { id?: { in?: string[] } }): string[] {
	return where.id?.in ?? [];
}

export const fakeDb = {
	project: {
		findUnique: async ({ where }: { where: { id: string } }) => {
			const project = world.projects.get(where.id);
			return project
				? {
						id: where.id,
						organizationId: project.organizationId,
						userId: project.userId,
						organization: { deletedAt: null },
					}
				: null;
		},
		findFirst: async ({
			where,
		}: {
			where: { id: string; organizationId: string };
		}) => {
			const project = world.projects.get(where.id);
			return project && project.organizationId === where.organizationId
				? { name: project.name }
				: null;
		},
	},
	projectMember: {
		findUnique: async ({
			where,
		}: {
			where: { projectId_userId: { projectId: string; userId: string } };
		}) => {
			const role = world.projectMembers.get(
				`${where.projectId_userId.projectId}:${where.projectId_userId.userId}`,
			);
			return role
				? { role, acceptedAt: new Date("2026-09-01"), expiresAt: null }
				: null;
		},
	},
	member: {
		findFirst: async ({
			where,
		}: {
			where: { organizationId: string; userId: string };
		}) => {
			const role = world.orgMembers.get(
				`${where.organizationId}:${where.userId}`,
			);
			return role ? { role } : null;
		},
	},
	organization: {
		findUnique: async ({ where }: { where: { id: string } }) => ({
			id: where.id,
			slug: where.id,
			deletedAt: null,
		}),
	},
	projectContext: {
		findMany: vi.fn(
			async ({
				where,
			}: {
				where: { id: { in: string[] }; projectId: string };
			}) =>
				idsIn(where).flatMap((id) => {
					const row = world.contexts.get(id);
					return row && row.projectId === where.projectId
						? [
								{
									id,
									type: row.type,
									sourceTitle: row.title,
									originalFilename: null,
									sourcePath: null,
								},
							]
						: [];
				}),
		),
	},
	projectDocument: {
		findMany: vi.fn(
			async ({
				where,
			}: {
				where: { id: { in: string[] }; projectId: string };
			}) =>
				idsIn(where).flatMap((id) => {
					const row = world.documents.get(id);
					return row && row.projectId === where.projectId
						? [{ id, title: row.title }]
						: [];
				}),
		),
	},
	userStory: {
		findMany: vi.fn(
			async ({
				where,
			}: {
				where: { id: { in: string[] }; projectId: string };
			}) =>
				idsIn(where).flatMap((id) => {
					const row = world.stories.get(id);
					return row && row.projectId === where.projectId
						? [{ id, identifier: row.identifier, title: row.title }]
						: [];
				}),
		),
	},
	atlasAnalysis: {
		findMany: vi.fn(
			async ({
				where,
			}: {
				where: { id: { in: string[] }; projectId: string };
			}) =>
				idsIn(where).flatMap((id) => {
					const row = world.analyses.get(id);
					return row && row.projectId === where.projectId
						? [{ id }]
						: [];
				}),
		),
	},
	parlumeMeetingSession: {
		findMany: vi.fn(
			async ({
				where,
			}: {
				where: {
					projectId: string;
					NOT?: { attendeeUserIds?: { has?: string } };
				};
			}) =>
				world.parlumeSessions
					.filter(
						(session) =>
							session.projectId === where.projectId &&
							!session.attendeeUserIds.includes(
								where.NOT?.attendeeUserIds?.has ?? "",
							),
					)
					.map((session) => ({
						id: `session-${session.transcriptContextId}`,
						transcriptContextId: session.transcriptContextId,
					})),
		),
	},
};

/** The evidence lookups, for batching assertions. */
export const evidenceQueries = {
	contexts: fakeDb.projectContext.findMany,
	documents: fakeDb.projectDocument.findMany,
	stories: fakeDb.userStory.findMany,
	analyses: fakeDb.atlasAnalysis.findMany,
	parlume: fakeDb.parlumeMeetingSession.findMany,
};

export async function databaseModule() {
	const actual =
		await vi.importActual<typeof import("@repo/database")>(
			"@repo/database",
		);
	return {
		...actual,
		db: fakeDb,
		isFeatureEnabled: mocks.isFeatureEnabled,
		resolveProjectTenant: async (projectId: string) => {
			const project = world.projects.get(projectId);
			return project
				? { organizationId: project.organizationId, userId: null }
				: null;
		},
		hasProjectAccess: async (projectId: string, userId: string) => {
			const project = world.projects.get(projectId);
			if (!project) {
				return false;
			}
			const member = world.projectMembers.get(`${projectId}:${userId}`);
			return project.userId === userId || Boolean(member);
		},
		loadProjectOverviewRows: mocks.loadProjectOverviewRows,
		addOverviewItem: mocks.addOverviewItem,
		editOverviewItemText: mocks.editOverviewItemText,
		classifyOverviewItem: mocks.classifyOverviewItem,
		setOverviewGoalHorizon: mocks.setOverviewGoalHorizon,
		removeOverviewItem: mocks.removeOverviewItem,
		setOverviewRefreshMode: mocks.setOverviewRefreshMode,
		claimOverviewRefreshRun: mocks.claimOverviewRefreshRun,
		failOverviewRefreshRun: mocks.failOverviewRefreshRun,
		readOverviewRefreshRun: mocks.readOverviewRefreshRun,
		decideOverviewRecommendations: mocks.decideOverviewRecommendations,
		withOverviewProjectLock: mocks.withOverviewProjectLock,
		getProjectContextAvailability: mocks.getProjectContextAvailability,
		recordAudit: mocks.recordAudit,
	};
}

/**
 * A stand-in for the oRPC builder that records each procedure's middleware
 * chain in order — the real rollout gate middleware, and a marker for the
 * permission middleware — plus its route, schemas and handler.
 */
export async function proceduresModule() {
	const { userHasProjectPermission } = await import(
		"../../../../../lib/project-permission-decision"
	);
	const state: {
		chain: unknown[];
		route?: unknown;
		input?: unknown;
		output?: unknown;
	} = { chain: [] };
	const builder: Record<string, unknown> = {};
	Object.assign(builder, {
		use: (middleware: unknown) => {
			state.chain.push(middleware);
			return builder;
		},
		route: (route: unknown) => {
			state.route = route;
			return builder;
		},
		input: (schema: unknown) => {
			state.input = schema;
			return builder;
		},
		output: (schema: unknown) => {
			state.output = schema;
			return builder;
		},
		handler: (fn: unknown) => {
			const wired = {
				__handler: fn,
				__chain: state.chain,
				__route: state.route,
				__input: state.input,
				__output: state.output,
			};
			state.chain = [];
			state.route = undefined;
			state.input = undefined;
			state.output = undefined;
			return wired;
		},
	});
	return {
		tenantProtectedProcedure: builder,
		requireProjectPermission: (permission: string) => ({
			__permission: permission,
		}),
		userHasProjectPermission,
		Permissions,
	};
}

// ---------------------------------------------------------------------------
// Calling a procedure
// ---------------------------------------------------------------------------

type Schema = {
	parse: (value: unknown) => unknown;
	safeParse: (
		value: unknown,
	) =>
		| { success: true; data: unknown }
		| { success: false; error: { issues: unknown[] } };
};

type Wired = {
	__handler: (args: {
		input: Record<string, unknown>;
		context: unknown;
	}) => Promise<unknown>;
	__chain: unknown[];
	__route: { method?: string; path?: string } | undefined;
	__input: Schema;
	__output: Schema;
};

type AssertProjectPermission = (
	projectId: string,
	userId: string,
	permission: never,
) => Promise<unknown>;

let assertProjectPermission: AssertProjectPermission | null = null;

/** The real permission decision, handed in by each test file. */
export function usePermissionCheck(check: AssertProjectPermission): void {
	assertProjectPermission = check;
}

/** The session organization each user works from. */
function sessionOrganizationFor(userId: string): string {
	switch (userId) {
		case USERS.outsider:
			return ORG_B;
		case USERS.guestEditor:
		case USERS.guestViewer:
			return ORG_GUEST;
		default:
			return ORG_A;
	}
}

/**
 * Run a procedure as `userId`: its middleware chain in declared order (the
 * real gate, then the real permission decision), its input schema, the
 * handler, and its output schema, so a field the schema does not declare
 * never reaches the test.
 */
export async function call(
	procedure: unknown,
	rawInput: Record<string, unknown>,
	userId: string,
): Promise<unknown> {
	if (!assertProjectPermission) {
		throw new Error(
			"Call usePermissionCheck(assertProjectPermission) first",
		);
	}
	const check = assertProjectPermission;
	const wired = procedure as Wired;
	const parsed = wired.__input.safeParse(rawInput);
	if (!parsed.success) {
		throw new ORPCError("BAD_REQUEST", {
			message: "Input validation failed",
			cause: parsed.error,
		});
	}
	const input = parsed.data as Record<string, unknown>;
	const context = {
		user: { id: userId, name: userId, email: `${userId}@example.com` },
		session: {
			id: "session-1",
			activeOrganizationId: sessionOrganizationFor(userId),
		},
	};
	const run = async (index: number): Promise<unknown> => {
		if (index === wired.__chain.length) {
			return wired.__handler({ input, context });
		}
		const middleware = wired.__chain[index];
		if (
			middleware &&
			typeof middleware === "object" &&
			"__permission" in middleware
		) {
			await check(
				input.projectId as string,
				userId,
				(middleware as { __permission: string }).__permission as never,
			);
			return run(index + 1);
		}
		const result = (await (
			middleware as (
				options: { next: () => Promise<unknown>; context: unknown },
				input: unknown,
			) => Promise<unknown>
		)(
			{
				context,
				next: async () => ({ output: await run(index + 1) }),
			},
			input,
		)) as { output: unknown };
		return result.output;
	};
	return wired.__output.parse(await run(0));
}

/** The declared permission of a procedure's permission middleware. */
export function declaredPermission(procedure: unknown): string | undefined {
	const marker = (procedure as Wired).__chain.find(
		(middleware) =>
			middleware !== null &&
			typeof middleware === "object" &&
			"__permission" in middleware,
	) as { __permission: string } | undefined;
	return marker?.__permission;
}

/** The thrown oRPC error's code, message and data; fails when nothing threw. */
export async function refusal(
	promise: Promise<unknown>,
): Promise<{ code?: string; message?: string; data?: unknown }> {
	try {
		await promise;
	} catch (error) {
		const { code, message, data } = error as {
			code?: string;
			message?: string;
			data?: unknown;
		};
		return { code, message, data };
	}
	throw new Error("Expected the call to throw");
}
