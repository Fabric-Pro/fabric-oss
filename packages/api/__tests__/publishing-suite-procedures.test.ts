/**
 * Publishing Suite oRPC procedures (Phase 1A Plan 3 Task 2).
 *
 * Two harnesses are used, mirroring existing repo conventions:
 *
 *  1. A faked `tenantProtectedProcedure` / `requireProjectPermission` chain
 *     builder (identical technique to
 *     `packages/api/modules/projects/procedures/test-cases/__tests__/*.test.ts`)
 *     that exposes each procedure's raw `.handler` for direct invocation and
 *     records the declared permission key on `__permission`. This covers
 *     handler behavior: flag gating, forwarding the raw client org to
 *     `createManualPublishingTopic` as an F2 guard input (tenant columns are
 *     derived atomically under a Project row lock INSIDE the helper, never from
 *     client input — P1/N1, C-High), and mapping the helper's typed outcomes
 *     (project-not-found -> NOT_FOUND, tenant-mismatch -> BAD_REQUEST, P2002 ->
 *     CONFLICT).
 *
 *  2. The REAL `requireProjectPermission` middleware (imported directly from
 *     `../orpc/middleware/require-permission`, unmocked — same technique as
 *     `packages/api/__tests__/require-project-permission.test.ts`) composed
 *     with the REAL `@repo/permissions` role tables. This proves the
 *     security-critical claim that a project-scoped Viewer is actually
 *     denied `PUBLISHING_TOPIC_UPDATE` — the fake chain in (1) only records
 *     which permission key a procedure declares, it does not enforce it.
 */

import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";

const dbMocks = vi.hoisted(() => ({
	projectFindUnique: vi.fn(),
	projectMemberFindUnique: vi.fn(),
	memberFindFirst: vi.fn(),
}));

/**
 * A REAL, hand-written tuple — never `vi.fn()` — for the same construction-time
 * reason as the other module-scope values in the big `@repo/database` mock
 * below. Named and hoisted separately (rather than inlined into that mock's
 * returned object) so the parity test further down can compare it against the
 * ACTUAL `@repo/database` export without comparing the mock against itself.
 */
const postTypeMocks = vi.hoisted(() => ({
	MOCK_PUBLISHING_TOPIC_POST_TYPES: [
		"TWEET",
		"LINKEDIN_POST",
		"BLOG_POST",
		"CASE_STUDY",
		"STAKEHOLDER_EMAIL",
		"WEBINAR_SCRIPT",
		"NEWSLETTER_BLURB",
		"VIDEO_WALKTHROUGH_SCRIPT",
	],
}));

const flagMocks = vi.hoisted(() => ({
	isFeatureEnabled: vi.fn(),
	resolveProjectTenant: vi.fn(),
}));

// generateNow's handler delegates to this helper after its own project lookup
// + org guard; its own dedicated test coverage
// (request-publishing-generation.test.ts) already exercises the cooldown/
// in-flight/unavailable/started logic inside it, so it is mocked here the
// same way createManualPublishingTopic is mocked for createTopic below.
const generateNowMocks = vi.hoisted(() => ({
	requestPublishingGeneration: vi.fn(),
}));

// 2A-2 (#1851): the planning-analysis pair. The DB helpers own the Project-row
// lock, the version sequence and the terminal compare-and-set — all covered by
// `packages/database/__tests__/publishing-planning-analysis.test.ts` — so here
// they are mocked and what is exercised is the HANDLER: the ratchet, the
// ordering of the availability check against row creation, and the rollback.
const planningMocks = vi.hoisted(() => ({
	startPlanningAnalysisAttempt: vi.fn(),
	getLatestPlanningAnalysis: vi.fn(),
	// Task 7 (#1851): `getPlanningAnalysisProcedure` now also resolves the
	// effective (AI-or-revision) analysis alongside the two raw rows. Left
	// unconfigured in the tests below that predate the revision feature — an
	// unconfigured `vi.fn()` resolves to `undefined`, and spreading that into
	// the handler's return object is a no-op, so those tests keep asserting
	// exactly the two-row shape they always have.
	getEffectivePlanningAnalysis: vi.fn(),
	failPlanningAnalysis: vi.fn(),
	isTemporalAvailable: vi.fn(),
	workflowStart: vi.fn(),
}));

// Fizzy #2651: selecting a topic schedules its analysis start instead of
// awaiting it. Both ends are mocked so a case can hold the start pending and
// see whether the status response waits on it, and see what was handed to
// `runInBackground` — a local wrapper precisely so "scheduled" can be asserted
// without mocking `@vercel/functions`.
const autostartMocks = vi.hoisted(() => ({
	autoStartPlanningAnalysis: vi.fn(),
	runInBackground: vi.fn(),
}));

const {
	FakePrismaClientKnownRequestError,
	FakePublishingTopicProjectNotFoundError,
	FakePublishingTopicTenantMismatchError,
} = vi.hoisted(() => {
	class FakePrismaClientKnownRequestError extends Error {
		code: string;
		constructor(message: string, opts: { code: string }) {
			super(message);
			this.name = "PrismaClientKnownRequestError";
			this.code = opts.code;
		}
	}
	// Mirror the real typed errors createManualPublishingTopic now throws (C-High
	// atomic tenant re-lock). The procedure maps them to NOT_FOUND / BAD_REQUEST;
	// tests reject the mocked helper with instances of these SAME classes so the
	// procedure's `instanceof` checks resolve.
	class FakePublishingTopicProjectNotFoundError extends Error {
		constructor(readonly projectId: string) {
			super(`Project ${projectId} not found`);
			this.name = "PublishingTopicProjectNotFoundError";
		}
	}
	class FakePublishingTopicTenantMismatchError extends Error {
		constructor(readonly projectId: string) {
			super(`organizationId does not match project ${projectId}`);
			this.name = "PublishingTopicTenantMismatchError";
		}
	}
	return {
		FakePrismaClientKnownRequestError,
		FakePublishingTopicProjectNotFoundError,
		FakePublishingTopicTenantMismatchError,
	};
});

// The publishing-suite barrel these tests import now re-exports
// `update-topic-assignees`, which imports `fanOut` (A8's in-app assignee
// nudge). Left real, that one import drags @repo/payments, @repo/mail and the
// notification payload registry into this file's module graph, and each would
// then need its own entry in the `@repo/database` mock below — none of which
// any procedure under test touches. Mocking the boundary keeps the graph the
// size these tests are actually about. The fan-out's own behaviour is pinned by
// `modules/projects/procedures/publishing-suite/__tests__/update-topic-assignees.test.ts`.
vi.mock("../lib/notification-service", () => ({
	fanOut: { publishingTopicAssigned: vi.fn() },
}));

vi.mock("@repo/database", async () => ({
	publishingAssetStatusSchema: (await import("zod")).z.enum([
		"CANDIDATE",
		"NEEDS_APPROVAL",
		"INTERNAL_ONLY",
		"CONTEXT_ONLY",
		"NEEDS_CLEANUP",
		"DO_NOT_USE_EXTERNALLY",
		"CONFIRMED",
		"REJECTED",
	]),
	db: {
		// generate-now.ts looks up the project via `findFirst` (it adds a
		// status/deletedAt eligibility filter alongside the id, so it is not a
		// pure unique lookup) — backed by the same mock fn as `findUnique`,
		// which the other procedures below and the real-middleware describe
		// use for their own plain id lookups.
		project: {
			findUnique: dbMocks.projectFindUnique,
			findFirst: dbMocks.projectFindUnique,
		},
		projectMember: { findUnique: dbMocks.projectMemberFindUnique },
		member: { findFirst: dbMocks.memberFindFirst },
	},
	grantProjectAccess: vi.fn(),
	getOrganizationMembership: vi.fn(),
	getTenantContext: vi.fn(() => ({})),
	getPublishingTopic: vi.fn(),
	listPublishingTopics: vi.fn(),
	getLatestPublishingCycle: vi.fn(),
	// 1C-4a: the cycle-history reader and its matching count.
	listPublishingCycles: vi.fn(),
	countPublishingCycles: vi.fn(),
	// Per-cycle reach, counted in people rather than in ledger rows.
	countPublishingCycleRecipients: vi.fn(),
	// 1C-4b: the per-channel ledger reader and the channel-name resolver.
	listPublishingChatDeliveriesForProjectCycle: vi.fn(),
	getLinkedChannelNames: vi.fn(),
	createManualPublishingTopic: vi.fn(),
	updatePublishingTopicStatus: vi.fn(),
	updatePublishingTopicPostTypes: vi.fn(),
	setPublishingTopicSnooze: vi.fn(),
	setPublishingTopicReadState: vi.fn(),
	// A REAL array, never vi.fn(): set-topic-snooze.ts builds
	// `z.enum(PUBLISHING_SNOOZE_PRESETS)` at MODULE scope, and
	// `z.enum(undefined)` throws at construction — which fails this file at
	// collection with an error three files away from its cause.
	PUBLISHING_SNOOZE_PRESETS: ["ONE_WEEK", "ONE_MONTH", "THREE_MONTHS"],
	// Ours: the gate resolves the flag per organization and derives the tenant
	// from the Project row. `resolveProjectTenant` MUST point at flagMocks, not a
	// bare vi.fn(): the gate reads a null return as "project not resolvable" and
	// throws NOT_FOUND, so an unconfigured mock would fail every test in this file
	// for the wrong reason.
	isFeatureEnabled: flagMocks.isFeatureEnabled,
	resolveProjectTenant: flagMocks.resolveProjectTenant,
	startPlanningAnalysisAttempt: planningMocks.startPlanningAnalysisAttempt,
	getLatestPlanningAnalysis: planningMocks.getLatestPlanningAnalysis,
	getEffectivePlanningAnalysis: planningMocks.getEffectivePlanningAnalysis,
	failPlanningAnalysis: planningMocks.failPlanningAnalysis,
	// 2A-3 (#1851): the decision thread — read it, and answer an open question
	// on it. `listTopicDecisionsProcedure` (a read) carries NO
	// `requireEligibleProjectForTopic()` ratchet — see the "reads don't ratchet
	// like writes do" test below. `answerTopicQuestionProcedure` (a write) DOES,
	// and that ratchet runs for REAL in this file (backed by
	// `dbMocks.projectFindUnique` above) — only the DB calls themselves are
	// mocked here.
	listTopicDecisions: vi.fn(),
	answerTopicQuestion: vi.fn(),
	// Outcome measurement (Fizzy #1851 A9). The barrel these tests import now
	// pulls in `lib/publishing-outcome.ts`, which destructures these from
	// `@repo/database` at import time — a factory mock missing any one of them
	// throws before a single test runs.
	recordAiOutcome: vi.fn(),
	resolvePromptVersionId: vi.fn(),
	getAiOutcomesForSubjects: vi.fn(() => ({})),
	getAnalysisRevisionSnapshot: vi.fn(),
	getWorkingDraftSourceSnapshot: vi.fn(),
	getLatestReadyDraft: vi.fn(),
	PublishingTopicProjectNotFoundError:
		FakePublishingTopicProjectNotFoundError,
	PublishingTopicTenantMismatchError: FakePublishingTopicTenantMismatchError,
	Prisma: {
		PrismaClientKnownRequestError: FakePrismaClientKnownRequestError,
	},
	// Settings read/write procedures now share this barrel (Task 4), so their
	// module-scope `z.enum(PUBLISHING_CADENCES)` / `.min(MIN_...).max(MAX_...)`
	// need these to resolve even though this file doesn't exercise them.
	//
	// THE OBLIGATION IS ON THE BARREL, NOT ON THIS FILE'S SUBJECT MATTER: every
	// module-scope value any procedure in `procedures/publishing-suite` reads at
	// IMPORT time has to be a real value here, because the whole barrel loads
	// before a single case runs. A missing one is not a failing assertion — it is
	// the entire file failing to collect. So when a sibling procedure grows a
	// module-scope schema, this mock grows with it, and the way to notice is to
	// run the WHOLE `@repo/api` suite rather than the file you edited.
	//
	// The values must also be REAL, never `vi.fn()`: `z.enum(undefined)` throws
	// at construction, which is exactly the shape of the 1C-3 breakage.
	getPublishingSuiteSettings: vi.fn(),
	upsertPublishingSuiteSettings: vi.fn(),
	PublishingSettingsProjectNotFoundError: class extends Error {},
	PublishingSettingsTenantMismatchError: class extends Error {},
	PUBLISHING_CADENCES: ["MANUAL", "WEEKLY", "BIWEEKLY", "MONTHLY"],
	MIN_PUBLISHING_LOOKBACK_DAYS: 1,
	MAX_PUBLISHING_LOOKBACK_DAYS: 365,
	// 1C-3: update-settings.ts builds `z.enum(PUBLISHING_CHAT_PLATFORMS)` at
	// module scope, and its handler resolves the project's live linked channels.
	PUBLISHING_CHAT_PLATFORMS: ["TEAMS", "SLACK"],
	getLinkedTeamsChannels: vi.fn(),
	getLinkedSlackChannels: vi.fn(),
	// 1C-2: the recommendation-preference fields, whose bounds and vocabulary
	// update-settings.ts also reads at module scope — the case the warning above
	// describes, arriving for real. Real numbers rather than 0 or 1: a bound of 0
	// builds a schema that rejects everything, so a later case added to this file
	// would fail against a limit no reviewer would think to suspect.
	PUBLISHING_TOPIC_POST_TYPES: postTypeMocks.MOCK_PUBLISHING_TOPIC_POST_TYPES,
	MAX_PUBLISHING_PREFERENCE_ITEMS: 25,
	MAX_PUBLISHING_PREFERENCE_ITEM_LENGTH: 60,
	MAX_PUBLISHING_STRATEGIC_PRIORITIES_LENGTH: 2000,
	// A REAL function, not vi.fn(): update-settings.ts passes this straight to
	// `.transform()` while BUILDING its schema at module load, so a mock
	// returning undefined would make every theme fail the piped `.min(1)` —
	// a suite-wide failure whose cause is three files away.
	normalizePreferenceLabel: (value: unknown) =>
		typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "",
}));

// Imported OUTSIDE the vi.mock factory above, so this is the REAL tuple —
// comparing it against a value the factory itself produced would be a test
// that cannot fail. An incomplete-but-non-empty mock tuple loads fine and
// silently strips the missing post type via output validation; Task 2's
// `packages/database` pin catches that class in its own package but runs in a
// different vitest project and cannot see this file's `vi.mock` factory,
// which is why this file needs its own copy of the check.
const actualDatabaseModule =
	await vi.importActual<typeof import("@repo/database")>("@repo/database");

it("the mocked post-type tuple matches the real one", () => {
	expect(new Set(postTypeMocks.MOCK_PUBLISHING_TOPIC_POST_TYPES)).toEqual(
		new Set(actualDatabaseModule.PUBLISHING_TOPIC_POST_TYPES),
	);
});

// `generateNow` (Task 7) now shares this barrel. Its own helper,
// `requestPublishingGeneration`, imports `isTemporalAvailable` from
// `@repo/temporal` — replace the whole package rather than chase every export
// its real (huge) module graph transitively touches via @repo/ai /
// @repo/payments. The generateNow tests below mock the helper itself (see
// generateNowMocks), so this mock is never actually exercised by them; it
// stays so the OTHER procedures in this file, which only load the barrel and
// never call generateNow's handler, still resolve `@repo/temporal` cleanly.
vi.mock("@repo/temporal", () => ({
	isTemporalAvailable: planningMocks.isTemporalAvailable,
	getTemporalClient: async () => ({
		workflow: { start: planningMocks.workflowStart },
	}),
}));

vi.mock("../modules/projects/lib/request-publishing-generation", () => ({
	requestPublishingGeneration: generateNowMocks.requestPublishingGeneration,
}));

// The helper's own paths (existing analysis, the per-project bound, a failed
// start) are out of scope here, and no test pins them yet. What this file
// checks is what `updateTopicStatus` owns: WHEN the helper is called, and
// whether the response waits for it. See `autostartMocks` above.
vi.mock("../modules/projects/lib/publishing-analysis-autostart", () => ({
	autoStartPlanningAnalysis: autostartMocks.autoStartPlanningAnalysis,
}));

vi.mock("../modules/weave/lib/run-in-background", () => ({
	runInBackground: autostartMocks.runInBackground,
}));

vi.mock("../orpc/procedures", () => {
	const chain: Record<string, unknown> = {};
	for (const m of ["use", "route", "output", "meta"]) {
		chain[m] = () => chain;
	}
	chain.input = (schema: unknown) => {
		chain.__input = schema;
		return chain;
	};
	chain.handler = (fn: unknown) => {
		const permission = chain.__permission;
		// RESET after snapshotting. One `chain` is shared by every procedure
		// module in this mock, and `requireProjectPermission` mutates it, so
		// without this `__permission` is a global that survives across module
		// boundaries: a procedure declaring NO gate inherits whatever the module
		// evaluated before it left behind, and its gating assertion passes
		// vacuously. Under the barrel's ordering that inherited value is often
		// the very constant the assertion expects.
		chain.__permission = undefined;
		const input = chain.__input;
		// Same reset, same reason: without it a procedure that declares no
		// schema inherits whichever schema the previously-loaded module left
		// behind, and the schema-boundary assertion passes vacuously against
		// someone else's schema.
		chain.__input = undefined;
		return { handler: fn, __permission: permission, __input: input };
	};
	return {
		tenantProtectedProcedure: chain,
		requireProjectPermission: (p: string) => {
			chain.__permission = p;
			return () => chain;
		},
		Permissions: {
			PUBLISHING_TOPIC_READ: "publishing-topic:read",
			PUBLISHING_TOPIC_CREATE: "publishing-topic:create",
			PUBLISHING_TOPIC_UPDATE: "publishing-topic:update",
		},
	};
});

import {
	answerTopicQuestion,
	countPublishingCycleRecipients,
	countPublishingCycles,
	createManualPublishingTopic,
	getLatestPublishingCycle,
	getLinkedChannelNames,
	getPublishingSuiteSettings,
	getPublishingTopic,
	listPublishingChatDeliveriesForProjectCycle,
	listPublishingCycles,
	listPublishingTopics,
	listTopicDecisions,
	Prisma,
	PublishingTopicProjectNotFoundError,
	PublishingTopicTenantMismatchError,
	setPublishingTopicReadState,
	setPublishingTopicSnooze,
	updatePublishingTopicPostTypes,
	updatePublishingTopicStatus,
} from "@repo/database";
import { Permissions } from "@repo/permissions";
import {
	answerTopicQuestionProcedure,
	createPublishingTopicProcedure,
	generatePlanningAnalysisProcedure,
	generatePublishingTopicsNowProcedure,
	getPlanningAnalysisProcedure,
	getPublishingTopicProcedure,
	latestPublishingCycleProcedure,
	listCycleChatDeliveriesProcedure,
	listPublishingCyclesProcedure,
	listPublishingTopicsProcedure,
	listTopicDecisionsProcedure,
	setTopicReadStateProcedure,
	setTopicSnoozeProcedure,
	updatePublishingTopicPostTypesProcedure,
	updatePublishingTopicStatusProcedure,
} from "../modules/projects/procedures/publishing-suite";

type HandlerBearing = {
	handler: Function;
	__permission: string;
	__input: { safeParse: (v: unknown) => { success: boolean } };
};

const listHandler = (listPublishingTopicsProcedure as unknown as HandlerBearing)
	.handler;
const latestHandler = (
	latestPublishingCycleProcedure as unknown as HandlerBearing
).handler;
const createHandler = (
	createPublishingTopicProcedure as unknown as HandlerBearing
).handler;
const updateHandler = (
	updatePublishingTopicStatusProcedure as unknown as HandlerBearing
).handler;
const updatePostTypesHandler = (
	updatePublishingTopicPostTypesProcedure as unknown as HandlerBearing
).handler;
const generateNowHandler = (
	generatePublishingTopicsNowProcedure as unknown as HandlerBearing
).handler;
const generatePlanningHandler = (
	generatePlanningAnalysisProcedure as unknown as HandlerBearing
).handler;
const getPlanningHandler = (
	getPlanningAnalysisProcedure as unknown as HandlerBearing
).handler;
const listDecisionsHandler = (
	listTopicDecisionsProcedure as unknown as HandlerBearing
).handler;
const answerQuestionHandler = (
	answerTopicQuestionProcedure as unknown as HandlerBearing
).handler;
const listCyclesHandler = (
	listPublishingCyclesProcedure as unknown as HandlerBearing
).handler;
const chatDeliveriesHandler = (
	listCycleChatDeliveriesProcedure as unknown as HandlerBearing
).handler;
const snoozeHandler = setTopicSnoozeProcedure as unknown as HandlerBearing;
const readStateHandler =
	setTopicReadStateProcedure as unknown as HandlerBearing;

const ctx = {
	user: { id: "u1", name: "U", email: "u@example.com" },
	session: {},
};

beforeEach(() => {
	vi.clearAllMocks();
	flagMocks.isFeatureEnabled.mockResolvedValue(true);
	// ADR-018 ("An organization is the only tenant context"): the default
	// tenant here is org-scoped, not personal — assertPublishingSuiteFeatureEnabled
	// now refuses a project with no organization outright (see
	// publishing-suite-org-gate.test.ts), so a null-organization default would
	// make every procedure test below fail the gate before reaching what it
	// actually means to exercise. Tests specifically about the gate's own
	// personal-project refusal live in publishing-suite-org-gate.test.ts.
	flagMocks.resolveProjectTenant.mockResolvedValue({
		organizationId: "org1",
		userId: null,
	});
	// 1C-4b: `listCycles` now reads the settings row for `chatChannelsConfigured`.
	// A default RETURN, not just a `vi.fn()` — every pre-existing listCycles case
	// would otherwise receive undefined and throw on `settings.chatChannels`,
	// turning a whole describe block red for a reason that is not a finding.
	vi.mocked(getPublishingSuiteSettings).mockResolvedValue({
		chatChannels: [],
	} as never);
	// The real helper resolves void and never rejects. Re-set on every case:
	// `vi.clearAllMocks()` keeps implementations, so a start one case holds
	// pending would otherwise leak into the next.
	autostartMocks.autoStartPlanningAnalysis.mockResolvedValue(undefined);
});

describe("publishing-suite procedures — permission gating", () => {
	it("listTopics is gated on PUBLISHING_TOPIC_READ", () => {
		expect(
			(listPublishingTopicsProcedure as unknown as HandlerBearing)
				.__permission,
		).toBe(Permissions.PUBLISHING_TOPIC_READ);
	});

	it("latestCycle is gated on PUBLISHING_TOPIC_READ", () => {
		expect(
			(latestPublishingCycleProcedure as unknown as HandlerBearing)
				.__permission,
		).toBe(Permissions.PUBLISHING_TOPIC_READ);
	});

	it("createTopic is gated on PUBLISHING_TOPIC_CREATE", () => {
		expect(
			(createPublishingTopicProcedure as unknown as HandlerBearing)
				.__permission,
		).toBe(Permissions.PUBLISHING_TOPIC_CREATE);
	});

	it("updateTopicStatus is gated on PUBLISHING_TOPIC_UPDATE", () => {
		expect(
			(updatePublishingTopicStatusProcedure as unknown as HandlerBearing)
				.__permission,
		).toBe(Permissions.PUBLISHING_TOPIC_UPDATE);
	});

	it("updateTopicPostTypes is gated on PUBLISHING_TOPIC_UPDATE", () => {
		expect(
			(
				updatePublishingTopicPostTypesProcedure as unknown as HandlerBearing
			).__permission,
		).toBe(Permissions.PUBLISHING_TOPIC_UPDATE);
	});

	it("generateNow is gated on PUBLISHING_TOPIC_CREATE", () => {
		expect(
			(generatePublishingTopicsNowProcedure as unknown as HandlerBearing)
				.__permission,
		).toBe(Permissions.PUBLISHING_TOPIC_CREATE);
	});
});

describe("getTopic", () => {
	const getHandler = (
		getPublishingTopicProcedure as unknown as HandlerBearing
	).handler;

	it("is gated on PUBLISHING_TOPIC_READ", () => {
		expect(
			(getPublishingTopicProcedure as unknown as HandlerBearing)
				.__permission,
		).toBe(Permissions.PUBLISHING_TOPIC_READ);
	});

	it("returns the topic and passes the viewer through", async () => {
		vi.mocked(getPublishingTopic).mockResolvedValue({
			topic: { id: "t1", title: "A topic" },
		} as never);

		const res = await getHandler({
			input: { projectId: "p1", topicId: "t1", organizationId: null },
			context: ctx,
		});

		expect(getPublishingTopic).toHaveBeenCalledWith({
			id: "t1",
			projectId: "p1",
			viewerUserId: "u1",
		});
		expect(res).toEqual({ topic: { id: "t1", title: "A topic" } });
	});

	it("throws NOT_FOUND when the topic is not in this project", async () => {
		// DV16: a topic id from another project must be indistinguishable from
		// a topic that does not exist, so the page cannot be used to probe for
		// topics in projects the viewer cannot see.
		vi.mocked(getPublishingTopic).mockResolvedValue(null as never);

		await expect(
			getHandler({
				input: {
					projectId: "p1",
					topicId: "foreign",
					organizationId: null,
				},
				context: ctx,
			}),
		).rejects.toThrow(/not found/i);
	});
});

describe("listTopics", () => {
	it("returns items from listPublishingTopics", async () => {
		vi.mocked(listPublishingTopics).mockResolvedValue({
			items: [{ id: "t1" }],
		} as never);

		const res = await listHandler({
			input: { projectId: "p1", organizationId: null },
			context: ctx,
		});

		expect(listPublishingTopics).toHaveBeenCalledWith({
			projectId: "p1",
			status: undefined,
			viewerUserId: "u1",
		});
		expect(res).toEqual({ items: [{ id: "t1" }] });
	});

	it("passes the authenticated user's id as viewerUserId", async () => {
		vi.mocked(listPublishingTopics).mockResolvedValue({
			items: [],
		} as never);

		await listHandler({
			input: { projectId: "p1", organizationId: null },
			context: {
				user: { id: "viewer-1", name: "V", email: "v@example.com" },
				session: {},
			},
		});

		expect(listPublishingTopics).toHaveBeenCalledWith(
			expect.objectContaining({ viewerUserId: "viewer-1" }),
		);
	});
});

describe("latestCycle", () => {
	it("returns the latest cycle", async () => {
		vi.mocked(getLatestPublishingCycle).mockResolvedValue({
			id: "c1",
			status: "READY",
			startedAt: new Date("2026-07-01"),
			completedAt: new Date("2026-07-01"),
		} as never);

		const res = await latestHandler({
			input: { projectId: "p1", organizationId: null },
			context: ctx,
		});

		expect(getLatestPublishingCycle).toHaveBeenCalledWith("p1");
		expect(res).toMatchObject({ cycle: { id: "c1" } });
	});
});

describe("createTopic", () => {
	// C-High: the handler no longer resolves the tenant itself — tenant
	// resolution + the F2 client-org guard now happen ATOMICALLY inside
	// createManualPublishingTopic (Project row re-locked FOR UPDATE, tuple
	// re-derived under lock). The handler forwards the raw client org as an F2
	// guard input (NEVER stamped) and maps the helper's typed outcomes to ORPC
	// error codes. These unit tests assert that mapping; the atomic tenant
	// derivation itself is proven against real Postgres in
	// packages/database/__tests__/publishing-suite-queries.test.ts.
	it("forwards the client org as an F2 guard input (never stamped) and returns the created MANUAL/SELECTED topic", async () => {
		vi.mocked(createManualPublishingTopic).mockResolvedValue({
			topic: { id: "t1", status: "SELECTED", origin: "MANUAL" },
		} as never);

		const res = await createHandler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				title: "New topic",
				description: null,
			},
			context: ctx,
		});

		expect(createManualPublishingTopic).toHaveBeenCalledWith({
			projectId: "p1",
			clientOrganizationId: "org-1", // F2 guard only — tenant columns are Project-derived inside the helper
			createdById: "u1",
			title: "New topic",
			description: null,
		});
		expect(res).toEqual({
			topic: { id: "t1", status: "SELECTED", origin: "MANUAL" },
		});
	});

	it("F2a: an invited guest sending organizationId:null forwards clientOrganizationId:null and succeeds — NOT BAD_REQUEST", async () => {
		// The guest's session has no active org (personal-context page), so the
		// client sends `organizationId: null`. requireProjectPermission already
		// authorized them before the handler runs. null/omitted must pass — the
		// helper derives the tenant from the Project row regardless.
		vi.mocked(createManualPublishingTopic).mockResolvedValue({
			topic: { id: "t2", status: "SELECTED", origin: "MANUAL" },
		} as never);

		const res = await createHandler({
			input: {
				projectId: "p1",
				organizationId: null,
				title: "Guest topic",
			},
			context: ctx,
		});

		expect(createManualPublishingTopic).toHaveBeenCalledWith(
			expect.objectContaining({ clientOrganizationId: null }),
		);
		expect(res).toEqual({
			topic: { id: "t2", status: "SELECTED", origin: "MANUAL" },
		});
	});

	it("F2b: a PublishingTopicTenantMismatchError (positively-wrong non-null org) maps to BAD_REQUEST", async () => {
		vi.mocked(createManualPublishingTopic).mockRejectedValue(
			new PublishingTopicTenantMismatchError("p1"),
		);

		await expect(
			createHandler({
				input: {
					projectId: "p1",
					organizationId: "org-wrong",
					title: "New topic",
				},
				context: ctx,
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
	});

	it("maps PublishingTopicProjectNotFoundError to NOT_FOUND", async () => {
		vi.mocked(createManualPublishingTopic).mockRejectedValue(
			new PublishingTopicProjectNotFoundError("missing"),
		);

		await expect(
			createHandler({
				input: {
					projectId: "missing",
					organizationId: null,
					title: "T",
				},
				context: ctx,
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
	});

	it("maps a P2002 dedupe conflict to CONFLICT", async () => {
		vi.mocked(createManualPublishingTopic).mockRejectedValue(
			new Prisma.PrismaClientKnownRequestError(
				"Unique constraint failed",
				{
					code: "P2002",
				} as never,
			),
		);

		await expect(
			createHandler({
				input: { projectId: "p1", organizationId: null, title: "Dup" },
				context: ctx,
			}),
		).rejects.toMatchObject({ code: "CONFLICT" });
	});

	it("rethrows non-typed, non-P2002 errors from createManualPublishingTopic", async () => {
		vi.mocked(createManualPublishingTopic).mockRejectedValue(
			new Error("boom"),
		);

		await expect(
			createHandler({
				input: { projectId: "p1", organizationId: null, title: "T" },
				context: ctx,
			}),
		).rejects.toThrow("boom");
	});
});

describe("updateTopicStatus", () => {
	it("updates status and returns the topic", async () => {
		vi.mocked(updatePublishingTopicStatus).mockResolvedValue({
			topic: { id: "t1", status: "DECLINED" },
		} as never);

		const res = await updateHandler({
			input: {
				projectId: "p1",
				topicId: "t1",
				status: "DECLINED",
				declineReason: "not a fit",
			},
			context: ctx,
		});

		expect(updatePublishingTopicStatus).toHaveBeenCalledWith({
			id: "t1",
			projectId: "p1",
			status: "DECLINED",
			declineReason: "not a fit",
		});
		expect(res).toEqual({ topic: { id: "t1", status: "DECLINED" } });
	});

	it("NOT_FOUND when the topic does not resolve in the project", async () => {
		vi.mocked(updatePublishingTopicStatus).mockResolvedValue(null);

		await expect(
			updateHandler({
				input: {
					projectId: "p1",
					topicId: "missing",
					status: "DECLINED",
				},
				context: ctx,
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
	});

	it("forwards publishedUrl to the DB helper when publishing", async () => {
		vi.mocked(updatePublishingTopicStatus).mockResolvedValue({
			topic: {
				id: "t1",
				status: "PUBLISHED",
				publishedUrl: "https://example.com/post",
			},
		} as never);

		const res = await updateHandler({
			input: {
				projectId: "p1",
				topicId: "t1",
				status: "PUBLISHED",
				publishedUrl: "https://example.com/post",
			},
			context: ctx,
		});

		expect(updatePublishingTopicStatus).toHaveBeenCalledWith({
			id: "t1",
			projectId: "p1",
			status: "PUBLISHED",
			declineReason: undefined,
			publishedUrl: "https://example.com/post",
		});
		expect(res).toEqual({
			topic: {
				id: "t1",
				status: "PUBLISHED",
				publishedUrl: "https://example.com/post",
			},
		});
	});

	// Fizzy #2651: a change to SELECTED used to hold its response until the
	// analysis start — database and Temporal round trips — had settled, which
	// kept "Saving…" on screen for exactly that change.
	it("SELECTED returns while the analysis start is still pending", async () => {
		const pending = new Promise<void>(() => {});
		autostartMocks.autoStartPlanningAnalysis.mockReturnValue(pending);
		vi.mocked(updatePublishingTopicStatus).mockResolvedValue({
			topic: { id: "t1", status: "SELECTED" },
		} as never);

		// Raced against a real timer, so a handler that waits on the start
		// fails here instead of hanging until the test timeout.
		const stillWaiting = Symbol("handler still waiting after 200 ms");
		let timer: ReturnType<typeof setTimeout> | undefined;
		const outcome = await Promise.race([
			updateHandler({
				input: { projectId: "p1", topicId: "t1", status: "SELECTED" },
				context: ctx,
			}),
			new Promise((resolve) => {
				timer = setTimeout(() => resolve(stillWaiting), 200);
			}),
		]);
		clearTimeout(timer);

		expect(outcome).toEqual({ topic: { id: "t1", status: "SELECTED" } });
		expect(autostartMocks.autoStartPlanningAnalysis).toHaveBeenCalledTimes(
			1,
		);
		expect(autostartMocks.autoStartPlanningAnalysis).toHaveBeenCalledWith({
			projectId: "p1",
			topicId: "t1",
			requestedById: ctx.user.id,
		});
		// The helper's own promise, handed over as-is: the start is kept alive
		// on Vercel, not merely fired and left floating.
		expect(autostartMocks.runInBackground).toHaveBeenCalledTimes(1);
		expect(autostartMocks.runInBackground.mock.calls[0]?.[0]).toBe(pending);
	});

	it("SELECTED schedules the start only after the status write has resolved", async () => {
		let resolveWrite: (value: unknown) => void = () => {};
		vi.mocked(updatePublishingTopicStatus).mockReturnValue(
			new Promise((resolve) => {
				resolveWrite = resolve;
			}) as never,
		);
		autostartMocks.autoStartPlanningAnalysis.mockReturnValue(
			Promise.resolve(),
		);

		const call = updateHandler({
			input: { projectId: "p1", topicId: "t1", status: "SELECTED" },
			context: ctx,
		});
		await new Promise((resolve) => setTimeout(resolve, 0));

		// Precondition: the handler is parked ON the write, not still before it.
		expect(updatePublishingTopicStatus).toHaveBeenCalledTimes(1);
		expect(autostartMocks.autoStartPlanningAnalysis).not.toHaveBeenCalled();
		expect(autostartMocks.runInBackground).not.toHaveBeenCalled();

		resolveWrite({ topic: { id: "t1", status: "SELECTED" } });
		await expect(call).resolves.toEqual({
			topic: { id: "t1", status: "SELECTED" },
		});

		expect(autostartMocks.autoStartPlanningAnalysis).toHaveBeenCalledTimes(
			1,
		);
		expect(autostartMocks.runInBackground).toHaveBeenCalledTimes(1);
	});

	it("SELECTED on a topic that does not resolve is NOT_FOUND and starts nothing", async () => {
		vi.mocked(updatePublishingTopicStatus).mockResolvedValue(null);

		await expect(
			updateHandler({
				input: {
					projectId: "p1",
					topicId: "missing",
					status: "SELECTED",
				},
				context: ctx,
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });

		expect(autostartMocks.autoStartPlanningAnalysis).not.toHaveBeenCalled();
		expect(autostartMocks.runInBackground).not.toHaveBeenCalled();
	});

	it("SELECTED whose status write fails rethrows and starts nothing", async () => {
		vi.mocked(updatePublishingTopicStatus).mockRejectedValue(
			new Error("db down"),
		);

		await expect(
			updateHandler({
				input: { projectId: "p1", topicId: "t1", status: "SELECTED" },
				context: ctx,
			}),
		).rejects.toThrow("db down");

		expect(autostartMocks.autoStartPlanningAnalysis).not.toHaveBeenCalled();
		expect(autostartMocks.runInBackground).not.toHaveBeenCalled();
	});

	it.each(["SUGGESTION", "IN_PROGRESS", "PUBLISHED", "DECLINED"] as const)(
		"%s starts no analysis",
		async (status) => {
			vi.mocked(updatePublishingTopicStatus).mockResolvedValue({
				topic: { id: "t1", status },
			} as never);

			await expect(
				updateHandler({
					input: { projectId: "p1", topicId: "t1", status },
					context: ctx,
				}),
			).resolves.toEqual({ topic: { id: "t1", status } });

			expect(
				autostartMocks.autoStartPlanningAnalysis,
			).not.toHaveBeenCalled();
			expect(autostartMocks.runInBackground).not.toHaveBeenCalled();
		},
	);
});

describe("updateTopicPostTypes", () => {
	it("forwards a non-empty override and returns the topic", async () => {
		vi.mocked(updatePublishingTopicPostTypes).mockResolvedValue({
			topic: { id: "t1" },
		} as never);
		const res = await updatePostTypesHandler({
			input: {
				projectId: "p1",
				topicId: "t1",
				postTypes: ["TWEET", "BLOG_POST"],
			},
			context: ctx,
		});
		expect(updatePublishingTopicPostTypes).toHaveBeenCalledWith({
			id: "t1",
			projectId: "p1",
			postTypes: ["TWEET", "BLOG_POST"],
		});
		expect(res).toEqual({ topic: { id: "t1" } });
	});

	it("forwards null to reset the override to the AI suggestion", async () => {
		vi.mocked(updatePublishingTopicPostTypes).mockResolvedValue({
			topic: { id: "t1" },
		} as never);
		await updatePostTypesHandler({
			input: { projectId: "p1", topicId: "t1", postTypes: null },
			context: ctx,
		});
		expect(updatePublishingTopicPostTypes).toHaveBeenCalledWith(
			expect.objectContaining({ postTypes: null }),
		);
	});

	it("forwards an empty array (clear) — distinct from null", async () => {
		vi.mocked(updatePublishingTopicPostTypes).mockResolvedValue({
			topic: { id: "t1" },
		} as never);
		await updatePostTypesHandler({
			input: { projectId: "p1", topicId: "t1", postTypes: [] },
			context: ctx,
		});
		expect(updatePublishingTopicPostTypes).toHaveBeenCalledWith(
			expect.objectContaining({ postTypes: [] }),
		);
	});

	it("NOT_FOUND when the topic does not resolve in the project", async () => {
		vi.mocked(updatePublishingTopicPostTypes).mockResolvedValue(null);
		await expect(
			updatePostTypesHandler({
				input: {
					projectId: "p1",
					topicId: "missing",
					postTypes: ["TWEET"],
				},
				context: ctx,
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
	});
});

describe("generateNow", () => {
	it("looks up the project, then dispatches through requestPublishingGeneration", async () => {
		dbMocks.projectFindUnique.mockResolvedValue({
			id: "p1",
			organizationId: null,
			userId: "owner-1",
		});
		generateNowMocks.requestPublishingGeneration.mockResolvedValue({
			status: "started",
		});

		const res = await generateNowHandler({
			input: { projectId: "p1", organizationId: null },
			context: ctx,
		});

		expect(
			generateNowMocks.requestPublishingGeneration,
		).toHaveBeenCalledWith({
			projectId: "p1",
			triggeredByUserId: "u1",
		});
		expect(res).toEqual({ status: "started" });
	});

	it("F3: scopes the project lookup with the eligibility filter (status ACTIVE, deletedAt null) so an archived or soft-deleted project reads as NOT_FOUND instead of a false start", async () => {
		dbMocks.projectFindUnique.mockResolvedValue({
			id: "p1",
			organizationId: null,
			userId: "owner-1",
		});
		generateNowMocks.requestPublishingGeneration.mockResolvedValue({
			status: "started",
		});

		await generateNowHandler({
			input: { projectId: "p1", organizationId: null },
			context: ctx,
		});

		expect(dbMocks.projectFindUnique).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: "p1", status: "ACTIVE", deletedAt: null },
			}),
		);
	});

	it("NOT_FOUND when the project lookup finds nothing", async () => {
		dbMocks.projectFindUnique.mockResolvedValue(null);

		await expect(
			generateNowHandler({
				input: { projectId: "missing", organizationId: null },
				context: ctx,
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(
			generateNowMocks.requestPublishingGeneration,
		).not.toHaveBeenCalled();
	});

	// Mirrors the F2a/F2b org-guard cases in the createTopic describe above —
	// the only non-trivial branch in generate-now.ts (`!= null` / `?? null`).
	it("F2a: a null organizationId passes for an org-owned project — the guest case must not regress", async () => {
		dbMocks.projectFindUnique.mockResolvedValue({
			id: "p1",
			organizationId: "org-1",
			userId: "owner-1",
		});
		generateNowMocks.requestPublishingGeneration.mockResolvedValue({
			status: "started",
		});

		const res = await generateNowHandler({
			input: { projectId: "p1", organizationId: null },
			context: ctx,
		});

		expect(res).toEqual({ status: "started" });
		// The guard passed (no BAD_REQUEST) and the call reached through with
		// the resolved project's id — requestPublishingGeneration no longer
		// takes a `project` field; it re-reads the project itself.
		expect(
			generateNowMocks.requestPublishingGeneration,
		).toHaveBeenCalledWith(expect.objectContaining({ projectId: "p1" }));
	});

	it("F2b: a non-null organizationId that does not match the project's own organizationId is rejected as BAD_REQUEST", async () => {
		dbMocks.projectFindUnique.mockResolvedValue({
			id: "p1",
			organizationId: "org-1",
			userId: "owner-1",
		});

		await expect(
			generateNowHandler({
				input: { projectId: "p1", organizationId: "org-wrong" },
				context: ctx,
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(
			generateNowMocks.requestPublishingGeneration,
		).not.toHaveBeenCalled();
	});
});

describe("feature flag gating — flag OFF is NOT_FOUND for every procedure", () => {
	beforeEach(() => {
		flagMocks.isFeatureEnabled.mockResolvedValue(false);
	});

	it("listTopics", async () => {
		await expect(
			listHandler({
				input: { projectId: "p1", organizationId: null },
				context: ctx,
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(listPublishingTopics).not.toHaveBeenCalled();
	});

	it("latestCycle", async () => {
		await expect(
			latestHandler({
				input: { projectId: "p1", organizationId: null },
				context: ctx,
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(getLatestPublishingCycle).not.toHaveBeenCalled();
	});

	it("createTopic", async () => {
		await expect(
			createHandler({
				input: { projectId: "p1", organizationId: null, title: "T" },
				context: ctx,
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(createManualPublishingTopic).not.toHaveBeenCalled();
	});

	it("updateTopicStatus", async () => {
		await expect(
			updateHandler({
				input: { projectId: "p1", topicId: "t1", status: "DECLINED" },
				context: ctx,
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(updatePublishingTopicStatus).not.toHaveBeenCalled();
	});

	it("updateTopicPostTypes", async () => {
		await expect(
			updatePostTypesHandler({
				input: {
					projectId: "p1",
					topicId: "t1",
					postTypes: ["TWEET"],
				},
				context: ctx,
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(updatePublishingTopicPostTypes).not.toHaveBeenCalled();
	});

	it("generateNow", async () => {
		await expect(
			generateNowHandler({
				input: { projectId: "p1", organizationId: null },
				context: ctx,
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(
			generateNowMocks.requestPublishingGeneration,
		).not.toHaveBeenCalled();
	});

	it("listTopicDecisions", async () => {
		await expect(
			listDecisionsHandler({
				input: { projectId: "p1", topicId: "t1", organizationId: null },
				context: ctx,
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(listTopicDecisions).not.toHaveBeenCalled();
	});

	it("answerTopicQuestion", async () => {
		// The gate runs BEFORE the eligibility ratchet — flag off must never
		// reach the project lookup at all, the same ordering
		// generatePlanningAnalysis uses.
		await expect(
			answerQuestionHandler({
				input: {
					projectId: "p1",
					topicId: "t1",
					organizationId: null,
					questionId: "q1",
					answer: "Yes.",
					answerSource: "MANUAL",
				},
				context: ctx,
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(dbMocks.projectFindUnique).not.toHaveBeenCalled();
		expect(answerTopicQuestion).not.toHaveBeenCalled();
	});
});

describe("requireProjectPermission — PUBLISHING_TOPIC_UPDATE real enforcement", () => {
	// This block deliberately bypasses the faked chain above and exercises the
	// REAL middleware (mirrors packages/api/__tests__/require-project-permission.test.ts)
	// composed with the REAL @repo/permissions role tables, so the FORBIDDEN
	// claim is backed by actual role-resolution logic, not a stub.
	const PROJECT_ID = "proj-1";
	const ORG_ID = "org-A";
	const OWNER_ID = "user-owner";
	const VIEWER_ID = "user-viewer";
	const EDITOR_ID = "user-editor";

	type MwContext = {
		user: { id: string };
		tenantContext: {
			userId: string;
			type: "organization" | "personal" | "none";
			organizationId: string | null;
		};
		activeOrganizationRole: string | null;
		allowedProjectIds: string[];
	};

	async function loadMiddleware() {
		const mod = await import("../orpc/middleware/require-permission");
		return mod.requireProjectPermission;
	}

	async function invokeMw(mw: unknown, context: MwContext, input: unknown) {
		const next = vi.fn().mockResolvedValue({ output: "ok" });
		await (
			mw as (
				arg: { context: MwContext; next: typeof next },
				input: unknown,
			) => Promise<unknown>
		)({ context, next }, input);
		return { next };
	}

	beforeEach(() => {
		dbMocks.projectFindUnique.mockReset();
		dbMocks.projectMemberFindUnique.mockReset();
		dbMocks.memberFindFirst.mockReset();
	});

	it("an active project VIEWER is denied PUBLISHING_TOPIC_UPDATE (FORBIDDEN)", async () => {
		dbMocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
		});
		dbMocks.projectMemberFindUnique.mockResolvedValue({
			role: "VIEWER",
			acceptedAt: new Date(),
			expiresAt: null,
		});

		const requireProjectPermission = await loadMiddleware();
		const mw = requireProjectPermission(
			Permissions.PUBLISHING_TOPIC_UPDATE,
		);

		await expect(
			invokeMw(
				mw,
				{
					user: { id: VIEWER_ID },
					tenantContext: {
						userId: VIEWER_ID,
						type: "organization",
						organizationId: ORG_ID,
					},
					activeOrganizationRole: null,
					allowedProjectIds: [],
				},
				{ projectId: PROJECT_ID },
			),
		).rejects.toThrow(/FORBIDDEN|Missing required permission/);
		// Path C (active ProjectMember) is authoritative and short-circuits
		// before the org-role fallback is ever consulted.
		expect(dbMocks.memberFindFirst).not.toHaveBeenCalled();
	});

	it("an active project EDITOR is granted PUBLISHING_TOPIC_UPDATE", async () => {
		dbMocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
		});
		dbMocks.projectMemberFindUnique.mockResolvedValue({
			role: "EDITOR",
			acceptedAt: new Date(),
			expiresAt: null,
		});

		const requireProjectPermission = await loadMiddleware();
		const mw = requireProjectPermission(
			Permissions.PUBLISHING_TOPIC_UPDATE,
		);

		const { next } = await invokeMw(
			mw,
			{
				user: { id: EDITOR_ID },
				tenantContext: {
					userId: EDITOR_ID,
					type: "organization",
					organizationId: ORG_ID,
				},
				activeOrganizationRole: null,
				allowedProjectIds: [],
			},
			{ projectId: PROJECT_ID },
		);
		expect(next).toHaveBeenCalled();
	});
});

describe("listCycles — the cycle history reader (Fizzy #1850, 1C-4a)", () => {
	const page = (over: Record<string, unknown> = {}) => ({
		input: {
			projectId: "p1",
			organizationId: null,
			limit: 15,
			offset: 0,
			status: "all",
			...over,
		},
		context: ctx,
	});

	// The reach query always resolves to an object — an empty one when no cycle
	// on the page owed anybody a notification, which is the common case. The
	// default belongs here rather than as a `?? {}` inside the procedure: the
	// return type is not nullable, so coalescing there would defend against
	// nothing except this mock.
	beforeEach(() => {
		vi.mocked(countPublishingCycleRecipients).mockResolvedValue({});
	});

	it("is gated on PUBLISHING_TOPIC_READ", () => {
		expect(
			(listPublishingCyclesProcedure as unknown as HandlerBearing)
				.__permission,
		).toBe(Permissions.PUBLISHING_TOPIC_READ);
	});

	it("behaves as if the route does not exist when the feature flag is off", async () => {
		flagMocks.isFeatureEnabled.mockResolvedValue(false);
		await expect(listCyclesHandler(page())).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		// NOT_FOUND alone would also pass if the gate ran AFTER the read. The
		// point of a flag gate is that the data is never touched.
		expect(listPublishingCycles).not.toHaveBeenCalled();
		expect(countPublishingCycles).not.toHaveBeenCalled();
	});

	it("maps the trigger breadcrumb to a label and never returns the user id", async () => {
		vi.mocked(listPublishingCycles).mockResolvedValue([
			{
				id: "c1",
				status: "READY",
				startedAt: new Date("2026-08-01"),
				completedAt: new Date("2026-08-01"),
				triggeredByUserId: "acting-user-77",
				_count: { topics: 3 },
			},
			{
				id: "c2",
				status: "NO_TOPICS",
				startedAt: new Date("2026-07-01"),
				completedAt: new Date("2026-07-01"),
				triggeredByUserId: null,
				_count: { topics: 0 },
			},
		] as never);
		vi.mocked(countPublishingCycles).mockResolvedValue(2);

		const res = await listCyclesHandler(page());

		expect(res.cycles[0].trigger).toBe("manual");
		expect(res.cycles[1].trigger).toBe("scheduled");
		expect(res.cycles[0].topicCount).toBe(3);
		expect(res.total).toBe(2);
		// Structural rather than field-by-field: a later refactor that spreads
		// the row would put the id back, and a per-field assertion would not
		// notice because every field it names would still be correct.
		expect(JSON.stringify(res)).not.toContain("acting-user-77");
	});

	it("passes the notification outcome through to the row", async () => {
		// The row projection is rebuilt field by field on purpose, so a column
		// reaches the client only if someone names it here. The type system
		// catches its removal at the consuming component, but only while a
		// consumer still reads it — this asserts the contract at its source.
		//
		// NO_RECIPIENTS rather than SENT: it is the outcome that motivated the
		// column, and the one a reader most needs, because it is what a refresh
		// looks like when chat was broadcast and nobody was attributed.
		vi.mocked(listPublishingCycles).mockResolvedValue([
			{
				id: "c1",
				status: "READY",
				startedAt: new Date("2026-08-01"),
				completedAt: new Date("2026-08-01"),
				triggeredByUserId: null,
				notificationOutcome: "NO_RECIPIENTS",
				_count: { topics: 2 },
			},
		] as never);
		vi.mocked(countPublishingCycles).mockResolvedValue(1);

		const res = await listCyclesHandler(page());

		expect(res.cycles[0].notificationOutcome).toBe("NO_RECIPIENTS");
	});

	it("merges per-cycle reach onto the right row, and reads an absent entry as zero", async () => {
		// Two rows, counts for only one. The absent entry is the ordinary case,
		// not an error: six of the nine outcomes write no ledger row at all, so
		// a cycle that owed nobody anything simply has nothing to group.
		vi.mocked(listPublishingCycles).mockResolvedValue([
			{
				id: "c1",
				status: "READY",
				startedAt: new Date("2026-08-01"),
				completedAt: new Date("2026-08-01"),
				triggeredByUserId: null,
				notificationOutcome: "SENT",
				_count: { topics: 2 },
			},
			{
				id: "c2",
				status: "NO_TOPICS",
				startedAt: new Date("2026-07-01"),
				completedAt: new Date("2026-07-01"),
				triggeredByUserId: null,
				notificationOutcome: "NOT_APPLICABLE",
				_count: { topics: 0 },
			},
		] as never);
		vi.mocked(countPublishingCycles).mockResolvedValue(2);
		vi.mocked(countPublishingCycleRecipients).mockResolvedValue({
			c1: { owed: 5, delivered: 2 },
		});

		const res = await listCyclesHandler(page());

		// Keyed by cycle id, so a row cannot inherit its neighbour's reach —
		// which an index-based merge would do the moment the two queries
		// disagree about ordering.
		expect(res.cycles[0].notifiedRecipients).toEqual({
			owed: 5,
			delivered: 2,
		});
		expect(res.cycles[1].notifiedRecipients).toEqual({
			owed: 0,
			delivered: 0,
		});
		// Scoped to the project as well as the ids: the reach query must not be
		// answerable for a cycle id the caller was never authorized to read.
		expect(countPublishingCycleRecipients).toHaveBeenCalledWith("p1", [
			"c1",
			"c2",
		]);
	});

	it("reads the page and the count with the SAME status filter", async () => {
		vi.mocked(listPublishingCycles).mockResolvedValue([] as never);
		vi.mocked(countPublishingCycles).mockResolvedValue(0);

		await listCyclesHandler(
			page({ status: "failed", limit: 50, offset: 100 }),
		);

		expect(listPublishingCycles).toHaveBeenCalledWith("p1", {
			limit: 50,
			offset: 100,
			status: "failed",
		});
		// Two different filters would give a total that does not describe the
		// rows, and the pager would then offer pages that hold nothing.
		expect(countPublishingCycles).toHaveBeenCalledWith("p1", "failed");
	});

	it("scopes the read to the project in the input, not the org", async () => {
		vi.mocked(listPublishingCycles).mockResolvedValue([] as never);
		vi.mocked(countPublishingCycles).mockResolvedValue(0);

		// A caller naming an organization they do not belong to changes nothing:
		// the read is keyed on projectId, which requireProjectPermission has
		// already authorized on (projectId, userId).
		await listCyclesHandler(page({ organizationId: "org-not-mine" }));

		expect(listPublishingCycles).toHaveBeenCalledWith(
			"p1",
			expect.objectContaining({ status: "all" }),
		);
	});

	it("reports the delivery count and whether the project targets any channel", async () => {
		vi.mocked(listPublishingCycles).mockResolvedValue([
			{
				id: "c1",
				status: "READY",
				startedAt: new Date("2026-08-01"),
				completedAt: new Date("2026-08-01"),
				triggeredByUserId: null,
				_count: { topics: 3, chatDeliveries: 2 },
			},
		] as never);
		vi.mocked(countPublishingCycles).mockResolvedValue(1);
		vi.mocked(getPublishingSuiteSettings).mockResolvedValue({
			chatChannels: [
				{ platform: "SLACK", teamId: "T1", channelId: "C1" },
			],
		} as never);

		const res = await listCyclesHandler(page());

		expect(res.cycles[0].chatDeliveryCount).toBe(2);
		// The discriminator that separates "the broadcast wrote no rows" from
		// "this project never targeted a channel" — six whole-run gates in the
		// activity write no ledger row at all, so a count of zero alone conflates
		// a refused broadcast with an unconfigured one.
		expect(res.chatChannelsConfigured).toBe(true);
	});

	// BOTH negative shapes, because they come from different places: `[]` is the
	// stored OFF switch, `null` is what `publishingSuiteSettingsDefaults` returns
	// for a project with no settings row at all. Without these, a handler that
	// hardcoded `true` passes the whole block.
	// `"SLACK"` is the case that distinguishes `Array.isArray` from a cast plus
	// `.length`: a STRING has a length, so the cast reads it as five configured
	// channels. `[]` and `null` do not tell the two apart — every other non-array
	// scalar degrades to `undefined > 0` and happens to be safe, which is what
	// makes the cast look correct until it is not. The column is `Json?` with no
	// CHECK.
	it.each([[[]], [null], ["SLACK"], [{}]])(
		"reports no configured channels for %s",
		async (chatChannels) => {
			vi.mocked(listPublishingCycles).mockResolvedValue([] as never);
			vi.mocked(countPublishingCycles).mockResolvedValue(0);
			vi.mocked(getPublishingSuiteSettings).mockResolvedValue({
				chatChannels,
			} as never);

			const res = await listCyclesHandler(page());
			expect(res.chatChannelsConfigured).toBe(false);
		},
	);
});

describe("cycleChatDeliveries — the per-channel ledger reader (Fizzy #1850, 1C-4b)", () => {
	const call = () => ({
		input: { projectId: "p1", organizationId: null, cycleId: "c1" },
		context: ctx,
	});

	it("is gated on PUBLISHING_TOPIC_READ", () => {
		expect(
			(listCycleChatDeliveriesProcedure as unknown as HandlerBearing)
				.__permission,
		).toBe(Permissions.PUBLISHING_TOPIC_READ);
	});

	it("behaves as if the route does not exist when the feature flag is off", async () => {
		flagMocks.isFeatureEnabled.mockResolvedValue(false);
		await expect(chatDeliveriesHandler(call())).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		// NOT_FOUND alone would also pass if the gate ran AFTER the read. The
		// point of a flag gate is that the data is never touched.
		expect(
			listPublishingChatDeliveriesForProjectCycle,
		).not.toHaveBeenCalled();
	});

	it("binds the untrusted cycle id to the project", async () => {
		vi.mocked(
			listPublishingChatDeliveriesForProjectCycle,
		).mockResolvedValue([] as never);
		await chatDeliveriesHandler(call());
		// Argument ORDER matters and is not symmetric: swapped, the reader would
		// look for a cycle whose id is a project id and return nothing, which
		// renders identically to "this refresh reached no channel".
		expect(
			listPublishingChatDeliveriesForProjectCycle,
		).toHaveBeenCalledWith("c1", "p1");
	});

	it("skips the channel-name read entirely when the ledger is empty", async () => {
		vi.mocked(
			listPublishingChatDeliveriesForProjectCycle,
		).mockResolvedValue([] as never);
		const res = await chatDeliveriesHandler(call());
		expect(res).toEqual({ deliveries: [] });
		expect(getLinkedChannelNames).not.toHaveBeenCalled();
	});

	it("never returns the raw provider text", async () => {
		// A NAMED sentinel, and an UNRECOGNISED one on purpose. Without a
		// distinctive value `not.toContain` passes trivially on a null or absent
		// errorMessage while a spread would ship the whole provider body; and an
		// unrecognised string additionally exercises the fail-closed path. The
		// positive assertion below is what makes the negative one mean something.
		vi.mocked(
			listPublishingChatDeliveriesForProjectCycle,
		).mockResolvedValue([
			{
				platform: "TEAMS",
				externalTeamId: "T1",
				channelId: "C1",
				status: "FAILED",
				reason: "POST_FAILED",
				errorMessage:
					'Microsoft Graph API error: 500 - {"tenantId":"LEAK-SENTINEL"}',
			},
		] as never);
		vi.mocked(getLinkedChannelNames).mockResolvedValue(new Map());

		const res = await chatDeliveriesHandler(call());

		expect(JSON.stringify(res)).not.toContain("LEAK-SENTINEL");
		expect(res.deliveries[0].reason).toContain("Check the worker logs");
	});

	// The ONLY test that pins the wiring of `reason` vs `errorMessage` at the
	// call site. Both columns are `String?`, so transposing the two arguments
	// compiles and every other case here still passes — SENT rows have both
	// null, and the FAILED sentinel case degrades to the same generic sentence
	// either way. Swapped, this one collapses both skip classifications into
	// "This channel was skipped for this refresh", which is exactly the
	// information the slice exists to surface.
	it.each([
		["CHANNEL_NOT_LINKED", "no longer linked"],
		["LINKER_NOT_AUTHORIZED", "no longer has access"],
	])("maps the %s skip reason through to the panel", async (reason, copy) => {
		vi.mocked(
			listPublishingChatDeliveriesForProjectCycle,
		).mockResolvedValue([
			{
				platform: "SLACK",
				externalTeamId: "T1",
				channelId: "C1",
				status: "SKIPPED",
				reason,
				errorMessage: "LEAK-SENTINEL",
			},
		] as never);
		vi.mocked(getLinkedChannelNames).mockResolvedValue(new Map());

		const res = await chatDeliveriesHandler(call());

		expect(res.deliveries[0].reason).toContain(copy);
		// The writer never sets errorMessage on a SKIPPED row; reading it would
		// be reading a column with no writer, and echoing it would defeat the
		// fail-closed rule.
		expect(JSON.stringify(res)).not.toContain("LEAK-SENTINEL");
	});

	it("falls back to the raw channel id when a channel was unlinked since", async () => {
		vi.mocked(
			listPublishingChatDeliveriesForProjectCycle,
		).mockResolvedValue([
			{
				platform: "SLACK",
				externalTeamId: "T1",
				channelId: "C1",
				status: "SENT",
				reason: null,
				errorMessage: null,
			},
		] as never);
		vi.mocked(getLinkedChannelNames).mockResolvedValue(new Map());

		const res = await chatDeliveriesHandler(call());
		// The ledger is a historical record: a row disappearing because someone
		// unlinked a channel afterwards would misreport what happened.
		expect(res.deliveries[0].channelName).toBe("C1");
		expect(res.deliveries[0].reason).toBeNull();
	});

	it("resolves a display name through the ledger's full identity", async () => {
		vi.mocked(
			listPublishingChatDeliveriesForProjectCycle,
		).mockResolvedValue([
			{
				platform: "SLACK",
				externalTeamId: "T1",
				channelId: "C1",
				status: "SENT",
				reason: null,
				errorMessage: null,
			},
		] as never);
		vi.mocked(getLinkedChannelNames).mockResolvedValue(
			new Map([["SLACK:T1:C1", "release-notes"]]),
		);

		const res = await chatDeliveriesHandler(call());
		expect(res.deliveries[0].channelName).toBe("release-notes");
		expect(res.deliveries[0].externalTeamId).toBe("T1");
	});
});

describe("setTopicSnooze", () => {
	beforeEach(() => vi.clearAllMocks());

	it("declares the update permission", () => {
		expect(snoozeHandler.__permission).toBe(
			Permissions.PUBLISHING_TOPIC_UPDATE,
		);
	});

	it("is invisible when the feature flag is off", async () => {
		flagMocks.isFeatureEnabled.mockResolvedValueOnce(false);
		await expect(
			snoozeHandler.handler({
				input: { projectId: "p1", topicId: "t1", preset: "ONE_WEEK" },
				context: { user: { id: "u1" } },
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
	});

	// NEGATIVE CONTROL (spec 6.3): the wake time must be derived server-side
	// from the preset. Asserting only that `snoozedUntil` is absent is NOT
	// enough — the helper takes an injectable `now`, so a broken procedure
	// could forward a caller timestamp as `now` and still pass that check while
	// accepting an arbitrary wake time. This asserts the WHOLE argument shape:
	// the only keys that may reach the helper are the four below.
	it("forwards only preset and reason — no caller timestamp by any name", async () => {
		(setPublishingTopicSnooze as unknown as Mock).mockResolvedValue({
			topic: { id: "t1" },
		});
		await snoozeHandler.handler({
			input: {
				projectId: "p1",
				topicId: "t1",
				preset: "ONE_WEEK",
				snoozedUntil: "1999-01-01T00:00:00.000Z",
				now: "1999-01-01T00:00:00.000Z",
			},
			context: { user: { id: "u1" } },
		});
		const passed = (setPublishingTopicSnooze as unknown as Mock).mock
			.calls[0][0];
		expect(Object.keys(passed).sort()).toEqual([
			"id",
			"preset",
			"projectId",
			"reason",
		]);
		expect(passed.preset).toBe("ONE_WEEK");
	});

	// The schema boundary, which the raw-handler cases above bypass entirely.
	// A public REST caller reaches the Zod schema, not the handler, so this is
	// where "no custom durations" is actually enforced. Requires the one-line
	// harness change in Step 1b, because the fake chain otherwise discards the
	// schema `.input()` was called with.
	it("rejects a duration the preset enum does not contain", () => {
		const schema = snoozeHandler.__input;
		expect(
			schema.safeParse({
				projectId: "p1",
				topicId: "t1",
				preset: "TWO_DAYS",
			}).success,
		).toBe(false);
		// And accepts the three it does.
		for (const preset of ["ONE_WEEK", "ONE_MONTH", "THREE_MONTHS"]) {
			expect(
				schema.safeParse({ projectId: "p1", topicId: "t1", preset })
					.success,
			).toBe(true);
		}
	});

	it("maps a missing topic to NOT_FOUND", async () => {
		(setPublishingTopicSnooze as unknown as Mock).mockResolvedValue(null);
		await expect(
			snoozeHandler.handler({
				input: { projectId: "p1", topicId: "nope", preset: null },
				context: { user: { id: "u1" } },
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
	});
});

describe("setTopicReadState", () => {
	beforeEach(() => vi.clearAllMocks());

	// Marking your own copy read is not editing the topic. Gating it behind
	// edit rights would make the Inbox lie for a read-only member.
	it("declares the READ permission, not update", () => {
		expect(readStateHandler.__permission).toBe(
			Permissions.PUBLISHING_TOPIC_READ,
		);
	});

	it("passes the authenticated user, never a caller-supplied id", async () => {
		(setPublishingTopicReadState as unknown as Mock).mockResolvedValue(
			true,
		);
		await readStateHandler.handler({
			input: {
				projectId: "p1",
				topicId: "t1",
				read: true,
				userId: "impersonated",
			},
			context: { user: { id: "u1" } },
		});
		const passed = (setPublishingTopicReadState as unknown as Mock).mock
			.calls[0][0];
		expect(passed.userId).toBe("u1");
	});

	it("maps a missing topic to NOT_FOUND", async () => {
		(setPublishingTopicReadState as unknown as Mock).mockResolvedValue(
			false,
		);
		await expect(
			readStateHandler.handler({
				input: { projectId: "p1", topicId: "nope", read: true },
				context: { user: { id: "u1" } },
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
	});
});

describe("planning analysis — permission gates", () => {
	it("generatePlanningAnalysis is gated on PUBLISHING_TOPIC_UPDATE", () => {
		expect(
			(generatePlanningAnalysisProcedure as unknown as HandlerBearing)
				.__permission,
		).toBe(Permissions.PUBLISHING_TOPIC_UPDATE);
	});

	it("getPlanningAnalysis is gated on PUBLISHING_TOPIC_READ", () => {
		expect(
			(getPlanningAnalysisProcedure as unknown as HandlerBearing)
				.__permission,
		).toBe(Permissions.PUBLISHING_TOPIC_READ);
	});
});

describe("generatePlanningAnalysis", () => {
	beforeEach(() => {
		dbMocks.projectFindUnique.mockResolvedValue({
			id: "p1",
			organizationId: "org-1",
		});
		planningMocks.isTemporalAvailable.mockResolvedValue(true);
		planningMocks.startPlanningAnalysisAttempt.mockResolvedValue({
			status: "started",
			analysisId: "pa-1",
			version: 1,
		});
		planningMocks.workflowStart.mockResolvedValue(undefined);
		planningMocks.failPlanningAnalysis.mockResolvedValue({
			persisted: true,
		});
	});

	const call = (input: Record<string, unknown> = {}) =>
		generatePlanningHandler({
			input: {
				projectId: "p1",
				topicId: "t1",
				organizationId: null,
				...input,
			},
			context: ctx,
		});

	it("applies the eligibility ratchet to the project lookup", async () => {
		await call();

		expect(dbMocks.projectFindUnique).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: "p1", status: "ACTIVE", deletedAt: null },
			}),
		);
	});

	it("NOT_FOUND when the project is archived, deleted or absent", async () => {
		dbMocks.projectFindUnique.mockResolvedValue(null);

		await expect(call()).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(
			planningMocks.startPlanningAnalysisAttempt,
		).not.toHaveBeenCalled();
	});

	it("rejects a positively-wrong organizationId, and only that", async () => {
		await expect(call({ organizationId: "org-2" })).rejects.toMatchObject({
			code: "BAD_REQUEST",
		});
		// A guest on a personal-context page sends null for an org-owned project.
		// That must keep working, or the ratchet becomes a bug.
		await expect(call({ organizationId: null })).resolves.toMatchObject({
			started: true,
		});
	});

	it("checks Temporal BEFORE creating the row", async () => {
		// Order is the whole point. Creating the row first and discovering the
		// outage second strands a GENERATING row holding the partial unique index,
		// so the button refuses for ten minutes over an outage that may already be
		// over.
		planningMocks.isTemporalAvailable.mockResolvedValue(false);

		await expect(call()).resolves.toEqual({
			started: false,
			reason: "unavailable",
		});
		expect(
			planningMocks.startPlanningAnalysisAttempt,
		).not.toHaveBeenCalled();
	});

	it("NOT_FOUND when the topic is not in this project", async () => {
		// The helper re-scopes to { id, projectId } under its Project lock, so a
		// real topic id from another project answers exactly as a missing one does.
		planningMocks.startPlanningAnalysisAttempt.mockResolvedValue({
			status: "not_found",
		});

		await expect(call()).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(planningMocks.workflowStart).not.toHaveBeenCalled();
	});

	it("reports in-progress on a double click without starting a second run", async () => {
		planningMocks.startPlanningAnalysisAttempt.mockResolvedValue({
			status: "in_flight",
		});

		await expect(call()).resolves.toEqual({
			started: false,
			reason: "in-progress",
		});
		expect(planningMocks.workflowStart).not.toHaveBeenCalled();
	});

	it("starts the workflow keyed on the attempt, with the tenant from the project row", async () => {
		await call();

		const [name, opts] = planningMocks.workflowStart.mock.calls[0];
		expect(name).toBe("generatePublishingPlanningAnalysisWorkflow");
		expect(opts.workflowId).toBe("publishing-topic-pa:pa-1");
		expect(opts.taskQueue).toBe("fabric-worker");
		expect(opts.workflowIdConflictPolicy).toBe("FAIL");
		expect(opts.args[0]).toEqual({
			analysisId: "pa-1",
			topicId: "t1",
			projectId: "p1",
			// From the LOADED project row, never from client input — the request
			// above passed organizationId: null for this org-owned project.
			organizationId: "org-1",
			actorUserId: "u1",
			// A person's click: it may run on their ChatGPT plan, and
			// `planUserId` names them for the plan header (Fizzy #2770).
			planEligible: true,
			planUserId: "u1",
		});
	});

	it("rolls the row back when the workflow cannot be started", async () => {
		// Otherwise the UI polls a GENERATING row no workflow will ever complete,
		// and the partial unique index refuses every retry until the deadline
		// sweep clears it.
		planningMocks.workflowStart.mockRejectedValue(
			new Error("temporal down"),
		);

		await expect(call()).rejects.toMatchObject({
			code: "INTERNAL_SERVER_ERROR",
		});
		expect(planningMocks.failPlanningAnalysis).toHaveBeenCalledWith(
			expect.objectContaining({ id: "pa-1", projectId: "p1" }),
		);
	});

	it("treats an already-started workflow as in-progress, not as a failure", async () => {
		const err = new Error("already started");
		err.name = "WorkflowExecutionAlreadyStartedError";
		planningMocks.workflowStart.mockRejectedValue(err);

		await expect(call()).resolves.toEqual({
			started: false,
			reason: "in-progress",
		});
		// Emphatically NOT rolled back: a run for this attempt exists and is
		// filling the very row the UI is about to poll.
		expect(planningMocks.failPlanningAnalysis).not.toHaveBeenCalled();
	});
});

describe("getPlanningAnalysis", () => {
	it("returns the attempt scoped by projectId, and never the raw READY row", async () => {
		// `latestAttempt` is what to SAY about the analysis — running, failed,
		// stranded. What to RENDER comes from the effective-analysis resolver
		// spread in below. The newest READY row itself is deliberately absent
		// from the response since Fizzy #1851 Task 11: returning it would keep a
		// supported path to the un-overridden AI text, and a caller that
		// rendered it would silently ignore the author's own edit.
		const ready = { id: "pa-1", version: 1, status: "READY" };
		const attempt = { id: "pa-2", version: 2, status: "FAILED" };
		planningMocks.getLatestPlanningAnalysis.mockResolvedValue({
			latestAttempt: attempt,
			latestReady: ready,
		});
		planningMocks.getEffectivePlanningAnalysis.mockResolvedValue({});

		const res = await getPlanningHandler({
			input: { projectId: "p1", topicId: "t1", organizationId: null },
			context: ctx,
		});

		expect(planningMocks.getLatestPlanningAnalysis).toHaveBeenCalledWith({
			topicId: "t1",
			projectId: "p1",
		});
		expect(res).toEqual({
			latestAttempt: attempt,
			aiModel: null,
			aiPromptSource: null,
			// The third scalar off the READY row, added by the follow-up to
			// #1851: the Planning & Analysis tab needs to know WHEN the
			// analysis was written, because comparing versions cannot see an
			// amended answer. It travels the same way the provenance pair
			// does, for the same reason — a scalar says something about the
			// row without being the row.
			aiCreatedAt: null,
		});
		// Said twice on purpose: the equality above already fails on an extra
		// key, but this names WHICH key must never come back.
		expect(res).not.toHaveProperty("latestReady");
	});

	it("carries the READY row's provenance as scalars when the newest attempt FAILED", async () => {
		// The row is withheld; its provenance is not. `latestAttempt` here is a
		// failed regeneration sitting on top of a good analysis — and FAILED is
		// terminal, so a client that read the model name and the prompt note
		// off the attempt would lose both until somebody retried, on exactly
		// the analysis a reader has most reason to scrutinise. Scalars say how
		// the text was produced without carrying the text.
		const readyCreatedAt = new Date("2026-09-01T12:00:00Z");
		planningMocks.getLatestPlanningAnalysis.mockResolvedValue({
			latestAttempt: {
				id: "pa-2",
				version: 2,
				status: "FAILED",
				model: null,
				promptSource: null,
			},
			latestReady: {
				id: "pa-1",
				version: 1,
				status: "READY",
				model: "test-model",
				promptSource: "DEFAULT_RENDER_FAILED",
				createdAt: readyCreatedAt,
			},
		});
		planningMocks.getEffectivePlanningAnalysis.mockResolvedValue({
			aiVersion: 1,
		});

		const res = await getPlanningHandler({
			input: { projectId: "p1", topicId: "t1", organizationId: null },
			context: ctx,
		});

		expect(res).toMatchObject({
			aiModel: "test-model",
			aiPromptSource: "DEFAULT_RENDER_FAILED",
			// Off the READY row, NOT the attempt — same rule as the two above,
			// and it matters more here: the tab compares answers against this
			// timestamp to say the analysis is behind them, so reading it off
			// a failed regeneration would move the baseline forward every time
			// a run failed and quietly stop the banner firing.
			aiCreatedAt: readyCreatedAt,
		});
		// Still no path to the un-overridden AI text: three scalars, not a row.
		expect(res).not.toHaveProperty("latestReady");
	});

	it("spreads every field the effective-analysis resolver returns, not a hand-picked subset", async () => {
		// Task 7 (#1851): the resolver returns SIX fields, and a prior draft of
		// this handler enumerated only four — silently dropping `author` and
		// `revisionCreatedAt`. Spreading the resolver's result, rather than
		// naming its fields one by one, is what this test pins: it fails the
		// moment the handler goes back to picking fields by name and one of
		// them is missed.
		planningMocks.getLatestPlanningAnalysis.mockResolvedValue({
			latestAttempt: null,
			latestReady: null,
		});
		const revisionCreatedAt = new Date("2026-09-01T00:00:00Z");
		planningMocks.getEffectivePlanningAnalysis.mockResolvedValue({
			effective: { body: "Edited prose.", isStale: false },
			aiVersion: 2,
			revisionVersion: 1,
			sourceAnalysisVersion: 2,
			author: { id: "user-1", name: "Author Name" },
			revisionCreatedAt,
		});

		const res = await getPlanningHandler({
			input: { projectId: "p1", topicId: "t1", organizationId: null },
			context: ctx,
		});

		expect(planningMocks.getEffectivePlanningAnalysis).toHaveBeenCalledWith(
			{
				topicId: "t1",
				projectId: "p1",
			},
		);
		expect(res).toEqual({
			latestAttempt: null,
			aiModel: null,
			aiPromptSource: null,
			aiCreatedAt: null,
			effective: { body: "Edited prose.", isStale: false },
			aiVersion: 2,
			revisionVersion: 1,
			sourceAnalysisVersion: 2,
			author: { id: "user-1", name: "Author Name" },
			revisionCreatedAt,
		});
	});

	it("answers a topic from another project exactly as it answers a topic with no analysis", async () => {
		// DV16. The helper's projectId filter makes both cases produce two nulls,
		// so this endpoint cannot be used to probe for topics elsewhere.
		planningMocks.getLatestPlanningAnalysis.mockResolvedValue({
			latestAttempt: null,
			latestReady: null,
		});
		planningMocks.getEffectivePlanningAnalysis.mockResolvedValue({
			effective: null,
			aiVersion: null,
			revisionVersion: null,
			sourceAnalysisVersion: null,
			author: null,
			revisionCreatedAt: null,
		});

		await expect(
			getPlanningHandler({
				input: {
					projectId: "p1",
					topicId: "elsewhere",
					organizationId: null,
				},
				context: ctx,
			}),
		).resolves.toEqual({
			latestAttempt: null,
			aiModel: null,
			aiPromptSource: null,
			aiCreatedAt: null,
			effective: null,
			aiVersion: null,
			revisionVersion: null,
			sourceAnalysisVersion: null,
			author: null,
			revisionCreatedAt: null,
		});
	});
});

describe("listTopicDecisions", () => {
	it("scopes the read to the project, never the topic id alone", async () => {
		listTopicDecisions.mockResolvedValue([]);

		await listDecisionsHandler({
			input: { projectId: "p1", topicId: "t1", organizationId: null },
			context: ctx,
		});

		expect(listTopicDecisions).toHaveBeenCalledWith({
			projectId: "p1",
			topicId: "t1",
		});
	});

	it("returns a topic's thread even when the project is archived — reads don't ratchet like writes do", async () => {
		// Unlike generatePlanningAnalysis (a write), this read carries no
		// requireEligibleProjectForTopic() call: an archived project must not
		// 404 this ONE tab of the Topic Item Page while the header and the
		// Planning & Analysis tab render normally. `dbMocks.projectFindUnique`
		// is set to what the ACTIVE-only ratchet would see for an archived
		// project (nothing found) precisely so that a reintroduced ratchet call
		// would throw NOT_FOUND here and redden this test.
		dbMocks.projectFindUnique.mockResolvedValue(null);
		listTopicDecisions.mockResolvedValue([]);

		await expect(
			listDecisionsHandler({
				input: { projectId: "p1", topicId: "t1", organizationId: null },
				context: ctx,
			}),
		).resolves.toEqual({ threads: [] });
		expect(dbMocks.projectFindUnique).not.toHaveBeenCalled();
	});
});

describe("answerTopicQuestion", () => {
	beforeEach(() => {
		dbMocks.projectFindUnique.mockResolvedValue({
			id: "p1",
			organizationId: "org-1",
		});
		answerTopicQuestion.mockResolvedValue({
			status: "resolved",
			root: { id: "root-1", status: "RESOLVED" },
		});
	});

	const call = (input: Record<string, unknown> = {}) =>
		answerQuestionHandler({
			input: {
				projectId: "p1",
				topicId: "t1",
				organizationId: null,
				questionId: "q1",
				answer: "Yes.",
				answerSource: "MANUAL",
				...input,
			},
			context: ctx,
		});

	it("is gated on PUBLISHING_TOPIC_UPDATE", () => {
		expect(
			(answerTopicQuestionProcedure as unknown as HandlerBearing)
				.__permission,
		).toBe(Permissions.PUBLISHING_TOPIC_UPDATE);
	});

	it("applies the eligibility ratchet — a write, unlike listTopicDecisions above", async () => {
		await call();

		expect(dbMocks.projectFindUnique).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: "p1", status: "ACTIVE", deletedAt: null },
			}),
		);
	});

	it("NOT_FOUND when the project is archived, deleted or absent", async () => {
		dbMocks.projectFindUnique.mockResolvedValue(null);

		await expect(call()).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(answerTopicQuestion).not.toHaveBeenCalled();
	});

	it("rejects a positively-wrong organizationId, and only that", async () => {
		await expect(call({ organizationId: "org-2" })).rejects.toMatchObject({
			code: "BAD_REQUEST",
		});
		// A guest on a personal-context page sends null for an org-owned project.
		// That must keep working, or the ratchet becomes a bug.
		await expect(call({ organizationId: null })).resolves.toMatchObject({
			status: "resolved",
		});
	});

	it("re-scopes the write to the project, never the topic id alone", async () => {
		await call();

		expect(answerTopicQuestion).toHaveBeenCalledWith(
			expect.objectContaining({ projectId: "p1", topicId: "t1" }),
		);
	});

	it("passes the caller as the author, never a client-supplied id", async () => {
		await call({ authorUserId: "someone-else" });

		expect(answerTopicQuestion).toHaveBeenCalledWith(
			expect.objectContaining({ authorUserId: "u1" }),
		);
	});

	it("surfaces an unknown question as NOT_FOUND", async () => {
		answerTopicQuestion.mockResolvedValue({
			status: "not_found",
			root: null,
		});

		await expect(call()).rejects.toMatchObject({ code: "NOT_FOUND" });
	});

	it("returns the helper's status and root unchanged", async () => {
		answerTopicQuestion.mockResolvedValue({
			status: "deduped",
			root: { id: "root-1", status: "RESOLVED" },
		});

		await expect(call()).resolves.toEqual({
			status: "deduped",
			root: { id: "root-1", status: "RESOLVED" },
		});
	});
});
