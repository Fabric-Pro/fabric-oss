/**
 * Behavioral suite for the Tier-1 admin step-up gate
 * (../admin-step-up.ts, SOC 2 CC6.1 follow-up to issue #2827), driven
 * against Better Auth's own public test harness (`better-auth/test`'s
 * `getTestInstance`, an in-memory `node:sqlite` instance running a real
 * request/response cycle in-process) — never `better-auth/dist/**`.
 *
 * The hook stack is mounted exactly as `../../auth.ts` mounts it for the
 * 2FA paths (lockout + management grant) plus the admin gate beside them,
 * so these exercise the real dispatch semantics: the grant cookie minted
 * by a session-present verification, the peek (non-consuming) admission
 * for admin actions, and the observe/enforce rollout mode.
 *
 * THE GRANT STORE IS A DOUBLE over the instance's own adapter, for the
 * same reason as the management-step-up suite: the harness has no Prisma
 * client. It reads the REAL `user`, `two_factor` and `session` rows and
 * keeps only `session.twoFactorStepUpGrantedAt` in memory. The Prisma
 * query shapes are asserted separately in `admin-step-up-store.test.ts`
 * and the existing management store suite.
 *
 * Run with: pnpm --filter @repo/auth test lib/__tests__/admin-step-up.test.ts
 */

import { createAuthMiddleware } from "better-auth/api";
import { admin, twoFactor } from "better-auth/plugins";
import { getTestInstance } from "better-auth/test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	ADMIN_TIER1_PATHS,
	ADMIN_TWO_FACTOR_REQUIRED_ERROR_CODE,
	type AdminStepUpMode,
	enforceAdminStepUp,
	resolveAdminStepUpMode,
} from "../admin-step-up";
import {
	recordStepUpGrantOutcome,
	requireStepUpGrant,
	STEP_UP_GRANT_TTL_MS,
	type StepUpGrantStore,
} from "../two-factor-management-step-up";
import { TWO_FACTOR_ACCOUNT_LOCKOUT } from "../two-factor-policy";
import {
	enforceStepUpLockout,
	recordStepUpVerificationOutcome,
	type StepUpLockoutStore,
} from "../two-factor-step-up-lockout";
import {
	currentTOTPFor,
	enrollTwoFactorAndAuthenticate,
	expectAPIErrorCode,
	extractCookie,
} from "./two-factor-test-helpers";

const mocks = vi.hoisted(() => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@repo/logs", async (importOriginal) => ({
	...(await importOriginal<typeof import("@repo/logs")>()),
	logger: mocks.logger,
}));

// The instance type varies with the plugin list passed to getTestInstance;
// narrowing it fully isn't worth it for the handful of `auth.api.*` calls
// this file makes.
type TestAuth = any;

const STEP_UP_COOKIE = "two_factor_step_up";

let clock = new Date();

function advance(ms: number) {
	clock = new Date(clock.getTime() + ms);
}

/** Better Auth's adapters hand booleans back in adapter-specific shapes. */
function isTrue(value: unknown): boolean {
	return value === true || value === 1 || value === "1";
}

function errorCodeOf(error: unknown): string | undefined {
	const e = error as { body?: { code?: unknown }; status?: unknown } | null;
	if (typeof e?.body?.code === "string") {
		return e.body.code;
	}
	return typeof e?.status === "string" ? e.status : undefined;
}

function createStores() {
	const dbRef: { db: any } = { db: null };
	const lockoutState = new Map<
		string,
		{ count: number; lockedUntil: Date | null; epoch: number }
	>();
	const grants = new Map<string, Date>();

	async function readSession(sessionId: string) {
		return (await dbRef.db.findOne({
			model: "session",
			where: [{ field: "id", value: sessionId }],
		})) as { id: string; userId: string; expiresAt: Date } | null;
	}

	const lockoutStore: StepUpLockoutStore = {
		async findRowByUserId(userId) {
			const row = (await dbRef.db.findOne({
				model: "twoFactor",
				where: [{ field: "userId", value: userId }],
			})) as { id: string; verified: unknown } | null;
			if (!row) {
				return null;
			}
			const state = lockoutState.get(row.id) ?? {
				count: 0,
				lockedUntil: null,
				epoch: 0,
			};
			lockoutState.set(row.id, state);
			return {
				id: row.id,
				stepUpFailedCount: state.count,
				stepUpLockedUntil: state.lockedUntil,
				stepUpEpoch: state.epoch,
				verified: isTrue(row.verified),
			};
		},
		async clearExpiredLock(rowId) {
			const state = lockoutState.get(rowId);
			if (state) {
				state.count = 0;
				state.lockedUntil = null;
				state.epoch += 1;
			}
		},
		async incrementFailure(rowId) {
			const state = lockoutState.get(rowId);
			if (!state) {
				return null;
			}
			state.count += 1;
			return { count: state.count, epoch: state.epoch };
		},
		async restoreReservation(rowId, epoch) {
			const state = lockoutState.get(rowId);
			if (state && state.epoch === epoch && state.count > 0) {
				state.count -= 1;
			}
		},
		async lockConditionally() {
			return false;
		},
		async resetOnSuccess(rowId) {
			const state = lockoutState.get(rowId);
			if (state) {
				state.count = 0;
				state.lockedUntil = null;
				state.epoch += 1;
			}
		},
	};

	const grantStore: StepUpGrantStore & {
		peek: NonNullable<StepUpGrantStore["peek"]>;
	} = {
		async isTwoFactorActive(userId) {
			const user = (await dbRef.db.findOne({
				model: "user",
				where: [{ field: "id", value: userId }],
			})) as { twoFactorEnabled?: unknown } | null;
			const row = (await dbRef.db.findOne({
				model: "twoFactor",
				where: [{ field: "userId", value: userId }],
			})) as { verified?: unknown } | null;
			return isTrue(user?.twoFactorEnabled) || isTrue(row?.verified);
		},
		async grant(sessionId, userId, grantedAt) {
			const session = await readSession(sessionId);
			if (
				!session ||
				session.userId !== userId ||
				new Date(session.expiresAt).getTime() <= grantedAt.getTime()
			) {
				return false;
			}
			grants.set(sessionId, grantedAt);
			return true;
		},
		async consume(sessionId, userId, grantedAt, now) {
			const session = await readSession(sessionId);
			if (
				!session ||
				session.userId !== userId ||
				new Date(session.expiresAt).getTime() <= now.getTime()
			) {
				return false;
			}
			const current = grants.get(sessionId);
			if (!current || current.getTime() !== grantedAt.getTime()) {
				return false;
			}
			grants.delete(sessionId);
			return true;
		},
		async peek(sessionId, userId, grantedAt, now) {
			const session = await readSession(sessionId);
			if (
				!session ||
				session.userId !== userId ||
				new Date(session.expiresAt).getTime() <= now.getTime()
			) {
				return false;
			}
			const current = grants.get(sessionId);
			return !!current && current.getTime() === grantedAt.getTime();
		},
		async restore(sessionId, grantedAt, now) {
			const session = await readSession(sessionId);
			if (
				!session ||
				new Date(session.expiresAt).getTime() <= now.getTime()
			) {
				return false;
			}
			if (grants.has(sessionId)) {
				return false;
			}
			grants.set(sessionId, grantedAt);
			return true;
		},
	};

	return { dbRef, lockoutStore, grantStore, grants };
}

async function setup(mode: AdminStepUpMode) {
	const stores = createStores();
	const lockoutDeps = { store: stores.lockoutStore, now: () => clock };
	const grantDeps = { store: stores.grantStore, now: () => clock };
	const adminDeps = {
		store: stores.grantStore,
		now: () => clock,
		mode,
	};

	const instance = await getTestInstance({
		plugins: [
			twoFactor({
				accountLockout: TWO_FACTOR_ACCOUNT_LOCKOUT,
				skipVerificationOnEnable: true,
			}),
			admin(),
		],
		hooks: {
			before: createAuthMiddleware(async (ctx) => {
				await enforceStepUpLockout(ctx, lockoutDeps);
				await requireStepUpGrant(ctx as never, grantDeps);
				await enforceAdminStepUp(ctx as never, adminDeps);
			}),
			after: createAuthMiddleware(async (ctx) => {
				await recordStepUpVerificationOutcome(ctx, lockoutDeps);
				await recordStepUpGrantOutcome(ctx as never, grantDeps);
			}),
		},
	});
	stores.dbRef.db = instance.db;

	return { ...instance, stores };
}

type Instance = Awaited<ReturnType<typeof setup>>;

/** Promote the instance's test user to the platform `admin` role. */
async function promoteTestUserToAdmin(instance: Instance): Promise<string> {
	const auth = instance.auth as TestAuth;
	const signIn = await auth.api.signInEmail({
		body: {
			email: instance.testUser.email,
			password: instance.testUser.password,
		},
		returnHeaders: true,
	});
	const userId = signIn.response.user.id as string;
	await instance.db.update({
		model: "user",
		where: [{ field: "id", value: userId }],
		update: { role: "admin" },
	});
	return userId;
}

/**
 * An enrolled admin with a live session. Promotion happens before the
 * enrolment helper signs in, so the session that authorizes Tier-1 calls
 * carries the admin role.
 */
async function enrolledAdmin(instance: Instance) {
	const userId = await promoteTestUserToAdmin(instance);
	const base = await enrollTwoFactorAndAuthenticate(instance);
	const session = await (instance.auth as TestAuth).api.getSession({
		headers: new Headers({ cookie: base.sessionCookie }),
	});
	return { ...base, userId, sessionId: session.session.id as string };
}

/** An unenrolled admin with a live session (signed in after promotion). */
async function unenrolledAdmin(instance: Instance) {
	const userId = await promoteTestUserToAdmin(instance);
	const auth = instance.auth as TestAuth;
	const signIn = await auth.api.signInEmail({
		body: {
			email: instance.testUser.email,
			password: instance.testUser.password,
		},
		returnHeaders: true,
	});
	return {
		userId,
		sessionCookie: extractCookie(signIn.headers, "session_token"),
	};
}

/** A second user, created the server-side way (no session). */
async function createTargetUser(instance: Instance): Promise<string> {
	const auth = instance.auth as TestAuth;
	const created = await auth.api.createUser({
		body: {
			email: "target@example.com",
			password: "Target-password-123!",
			name: "Target User",
		},
	});
	return created.user.id as string;
}

async function stepUpWithTOTP(
	instance: Instance,
	userId: string,
	sessionCookie: string,
): Promise<string> {
	const auth = instance.auth as TestAuth;
	const res = await auth.api.verifyTOTP({
		body: { code: await currentTOTPFor(instance, userId) },
		headers: new Headers({ cookie: sessionCookie }),
		returnHeaders: true,
	});
	return extractCookie(res.headers, STEP_UP_COOKIE);
}

function withGrant(sessionCookie: string, stepUpCookie: string): Headers {
	return new Headers({ cookie: `${sessionCookie}; ${stepUpCookie}` });
}

function callApi(
	auth: TestAuth,
	method: string,
	args: Record<string, unknown>,
) {
	return auth.api[method](args).catch((e: unknown) => e);
}

beforeEach(() => {
	clock = new Date();
	vi.clearAllMocks();
});

describe("admin step-up — rollout mode resolution", () => {
	it("enforces only on the exact string 'enforce'", () => {
		expect(resolveAdminStepUpMode("enforce")).toBe("enforce");
		expect(resolveAdminStepUpMode("observe")).toBe("observe");
		expect(resolveAdminStepUpMode("enforc")).toBe("observe");
		expect(resolveAdminStepUpMode("ENFORCE")).toBe("observe");
		expect(resolveAdminStepUpMode("")).toBe("observe");
		expect(resolveAdminStepUpMode(undefined)).toBe("observe");
	});
});

describe("admin step-up — gated path set", () => {
	it("pins the Tier-1 admin paths against the installed plugin", () => {
		expect([...ADMIN_TIER1_PATHS].sort()).toEqual(
			[
				"/admin/ban-user",
				"/admin/create-user",
				"/admin/impersonate-user",
				"/admin/remove-user",
				"/admin/revoke-user-session",
				"/admin/revoke-user-sessions",
				"/admin/set-role",
				"/admin/set-user-password",
				"/admin/unban-user",
				"/admin/update-user",
			].sort(),
		);
		// Reads (phase 1) and the impersonation exit stay ungated.
		expect(ADMIN_TIER1_PATHS).not.toContain("/admin/list-users");
		expect(ADMIN_TIER1_PATHS).not.toContain("/admin/get-user");
		expect(ADMIN_TIER1_PATHS).not.toContain("/admin/list-user-sessions");
		expect(ADMIN_TIER1_PATHS).not.toContain("/admin/has-permission");
		expect(ADMIN_TIER1_PATHS).not.toContain("/admin/stop-impersonating");
	});
});

describe("admin step-up — observe mode never throws", () => {
	// The seam: `ctx.path` and the mode resolution happen BEFORE any
	// store lookup, so they must live inside the gate's own try/catch
	// for the "observe NEVER throws" contract to hold. A throwing path
	// getter stands in for any hostile ctx shape (null-ish ctx, throwing
	// accessors) that wired Better Auth dispatch never produces.
	function throwingPathCtx() {
		const ctx: Record<string, unknown> = {};
		Object.defineProperty(ctx, "path", {
			get() {
				throw new Error("boom-path");
			},
		});
		return ctx as never;
	}

	function stubStore() {
		return {
			isTwoFactorActive: vi.fn(async () => true),
			peek: vi.fn(async () => true),
			grant: vi.fn(async () => true),
			consume: vi.fn(async () => true),
			restore: vi.fn(async () => true),
		};
	}

	it("resolves without throwing in observe mode when ctx.path throws", async () => {
		await expect(
			enforceAdminStepUp(throwingPathCtx(), {
				store: stubStore(),
				mode: "observe",
			}),
		).resolves.toBeUndefined();
		expect(mocks.logger.warn).toHaveBeenCalledWith(
			expect.objectContaining({
				event: "auth.admin.step_up_lookup_failed",
				mode: "observe",
			}),
			expect.any(String),
		);
	});

	it("still throws in enforce mode when ctx.path throws (fail closed)", async () => {
		await expect(
			enforceAdminStepUp(throwingPathCtx(), {
				store: stubStore(),
				mode: "enforce",
			}),
		).rejects.toThrow("boom-path");
	});
});

describe("admin step-up — unenrolled admin", () => {
	it("blocks Tier-1 in enforce mode with ADMIN_TWO_FACTOR_REQUIRED", async () => {
		const instance = await setup("enforce");
		const auth = instance.auth as TestAuth;
		const { sessionCookie } = await unenrolledAdmin(instance);
		const targetId = await createTargetUser(instance);

		expectAPIErrorCode(
			await callApi(auth, "impersonateUser", {
				body: { userId: targetId },
				headers: new Headers({ cookie: sessionCookie }),
			}),
			ADMIN_TWO_FACTOR_REQUIRED_ERROR_CODE,
		);
		expect(ADMIN_TWO_FACTOR_REQUIRED_ERROR_CODE).toBe(
			"ADMIN_TWO_FACTOR_REQUIRED",
		);
		expect(mocks.logger.warn).toHaveBeenCalledWith(
			expect.objectContaining({
				event: "auth.admin.twofactor_missing",
				mode: "enforce",
				path: "/admin/impersonate-user",
			}),
			expect.any(String),
		);
	});

	it("logs and allows Tier-1 in observe mode", async () => {
		const instance = await setup("observe");
		const auth = instance.auth as TestAuth;
		const { sessionCookie, userId } = await unenrolledAdmin(instance);
		const targetId = await createTargetUser(instance);

		const result = await callApi(auth, "impersonateUser", {
			body: { userId: targetId },
			headers: new Headers({ cookie: sessionCookie }),
			returnHeaders: true,
		});
		expect(result).not.toBeInstanceOf(Error);

		// Ids only: user, path, mode — never an email or session token.
		expect(mocks.logger.warn).toHaveBeenCalledWith(
			expect.objectContaining({
				event: "auth.admin.twofactor_missing",
				mode: "observe",
				userId,
				path: "/admin/impersonate-user",
			}),
			expect.any(String),
		);
		const logged = mocks.logger.warn.mock.calls
			.map(([record]) => JSON.stringify(record))
			.join("\n");
		expect(logged).not.toContain("target@example.com");
		expect(logged).not.toContain(instance.testUser.email);
	});
});

describe("admin step-up — enrolled admin without a fresh grant", () => {
	it("blocks Tier-1 in enforce mode with STEP_UP_REQUIRED", async () => {
		const instance = await setup("enforce");
		const auth = instance.auth as TestAuth;
		const { sessionCookie } = await enrolledAdmin(instance);
		const targetId = await createTargetUser(instance);

		expectAPIErrorCode(
			await callApi(auth, "setRole", {
				body: { userId: targetId, role: "admin" },
				headers: new Headers({ cookie: sessionCookie }),
			}),
			"STEP_UP_REQUIRED",
		);

		const target = await instance.db.findOne({
			model: "user",
			where: [{ field: "id", value: targetId }],
		});
		expect((target as { role?: unknown }).role).not.toBe("admin");
	});

	it("refuses a grant that has aged past its TTL", async () => {
		const instance = await setup("enforce");
		const auth = instance.auth as TestAuth;
		const { sessionCookie, userId } = await enrolledAdmin(instance);
		const targetId = await createTargetUser(instance);

		const stepUpCookie = await stepUpWithTOTP(
			instance,
			userId,
			sessionCookie,
		);
		advance(STEP_UP_GRANT_TTL_MS + 1000);

		expectAPIErrorCode(
			await callApi(auth, "setRole", {
				body: { userId: targetId, role: "admin" },
				headers: withGrant(sessionCookie, stepUpCookie),
			}),
			"STEP_UP_REQUIRED",
		);
	});

	it("refuses a grant minted for a different session", async () => {
		const instance = await setup("enforce");
		const auth = instance.auth as TestAuth;
		const { sessionCookie, userId, startChallenge } =
			await enrolledAdmin(instance);
		const targetId = await createTargetUser(instance);

		const stepUpCookie = await stepUpWithTOTP(
			instance,
			userId,
			sessionCookie,
		);

		const challengeCookie = await startChallenge();
		const signedIn = await auth.api.verifyTOTP({
			body: { code: await currentTOTPFor(instance, userId) },
			headers: new Headers({ cookie: challengeCookie }),
			returnHeaders: true,
		});
		const otherSessionCookie = extractCookie(
			signedIn.headers,
			"session_token",
		);

		expectAPIErrorCode(
			await callApi(auth, "setRole", {
				body: { userId: targetId, role: "admin" },
				headers: withGrant(otherSessionCookie, stepUpCookie),
			}),
			"STEP_UP_REQUIRED",
		);
	});
});

describe("admin step-up — enrolled admin with a fresh grant (peek)", () => {
	it("allows Tier-1, and a second action within the TTL too (peek pin)", async () => {
		const instance = await setup("enforce");
		const auth = instance.auth as TestAuth;
		const { sessionCookie, userId } = await enrolledAdmin(instance);
		const targetId = await createTargetUser(instance);

		const stepUpCookie = await stepUpWithTOTP(
			instance,
			userId,
			sessionCookie,
		);
		const headers = withGrant(sessionCookie, stepUpCookie);

		const promoted = await callApi(auth, "setRole", {
			body: { userId: targetId, role: "admin" },
			headers,
		});
		expect(promoted).not.toBeInstanceOf(Error);

		// PEEK, not consume: the same grant admits a second Tier-1 action
		// inside the TTL. A consuming gate would refuse this second call.
		const demoted = await callApi(auth, "setRole", {
			body: { userId: targetId, role: "user" },
			headers,
		});
		expect(demoted).not.toBeInstanceOf(Error);

		const target = await instance.db.findOne({
			model: "user",
			where: [{ field: "id", value: targetId }],
		});
		expect((target as { role?: unknown }).role).toBe("user");
	});

	it("leaves stop-impersonating ungated even with no grant", async () => {
		const instance = await setup("enforce");
		const auth = instance.auth as TestAuth;
		const { sessionCookie } = await enrolledAdmin(instance);

		const error = await callApi(auth, "stopImpersonating", {
			headers: new Headers({ cookie: sessionCookie }),
		});
		// The endpoint's own outcome (whatever it is for a session that is
		// not impersonating), never our step-up refusal.
		expect(errorCodeOf(error)).not.toBe("STEP_UP_REQUIRED");
		expect(errorCodeOf(error)).not.toBe("ADMIN_TWO_FACTOR_REQUIRED");
	});
});

describe("admin step-up — fall-through cases", () => {
	it("leaves anonymous calls to the endpoint's own 401", async () => {
		const instance = await setup("enforce");
		const auth = instance.auth as TestAuth;
		const targetId = await createTargetUser(instance);

		const error = await callApi(auth, "impersonateUser", {
			body: { userId: targetId },
			headers: new Headers(),
		});
		expect(errorCodeOf(error)).toBe("UNAUTHORIZED");
	});

	it("leaves non-admin callers to the endpoint's own 403", async () => {
		const instance = await setup("enforce");
		const auth = instance.auth as TestAuth;
		const { sessionCookie } =
			await enrollTwoFactorAndAuthenticate(instance);
		const targetId = await createTargetUser(instance);

		const error = await callApi(auth, "impersonateUser", {
			body: { userId: targetId },
			headers: new Headers({ cookie: sessionCookie }),
		});
		// The plugin's OWN refusal, untouched by the gate (which would
		// have answered STEP_UP_REQUIRED for an enrolled caller).
		expect(errorCodeOf(error)).toBe(
			"YOU_ARE_NOT_ALLOWED_TO_IMPERSONATE_USERS",
		);
	});

	it("blocks session-present create-user without a grant in enforce mode", async () => {
		const instance = await setup("enforce");
		const auth = instance.auth as TestAuth;
		const { sessionCookie } = await enrolledAdmin(instance);

		expectAPIErrorCode(
			await callApi(auth, "createUser", {
				body: {
					email: "created-by-admin@example.com",
					password: "Created-password-123!",
					name: "Created By Admin",
				},
				headers: new Headers({ cookie: sessionCookie }),
			}),
			"STEP_UP_REQUIRED",
		);
	});

	it("leaves server-side (no-session) create-user allowed", async () => {
		const instance = await setup("enforce");
		const auth = instance.auth as TestAuth;

		const created = await callApi(auth, "createUser", {
			body: {
				email: "server-created@example.com",
				password: "Server-password-123!",
				name: "Server Created",
			},
		});
		expect(created).not.toBeInstanceOf(Error);
		expect(created.user.email).toBe("server-created@example.com");
	});

	it("does not gate reads in phase 1 (list-users without a grant)", async () => {
		const instance = await setup("enforce");
		const auth = instance.auth as TestAuth;
		const { sessionCookie } = await enrolledAdmin(instance);
		await createTargetUser(instance);

		const result = await callApi(auth, "listUsers", {
			query: { limit: 10, offset: 0 },
			headers: new Headers({ cookie: sessionCookie }),
		});
		expect(result).not.toBeInstanceOf(Error);
		expect(result.users.length).toBeGreaterThanOrEqual(2);
	});
});
