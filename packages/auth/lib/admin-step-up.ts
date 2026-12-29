/**
 * Step-up gate for the Tier-1 platform-admin endpoints (SOC 2 CC6.1; the
 * admin-surface sibling of the 2FA-MANAGEMENT gate in
 * `./two-factor-management-step-up.ts`, issue #2827).
 *
 * Better Auth's `admin()` plugin authorizes its endpoints on the caller's
 * SESSION ROLE alone: any session whose user carries the `admin` role may
 * impersonate, remove, re-role, ban, re-password or mint users (and revoke
 * their sessions). A stolen admin session is therefore all an attacker
 * needs — no fresh factor proof — to take over the deployment. This gate
 * adds the missing precondition, in `hooks.before`, for the destructive
 * Tier-1 paths only (`ADMIN_TIER1_PATHS`, pinned against the installed
 * better-auth@1.7.16 admin plugin):
 *
 *  - the caller must have an ACTIVE second factor (the shared
 *    `isTwoFactorActive` predicate: user flag OR verified enrolment row,
 *    read fresh from the store), and
 *  - the caller must present a FRESH step-up grant — the same signed
 *    cookie + session-row grant the 2FA-management gate consumes, here
 *    PEEKED instead of consumed (see below).
 *
 * PEEK, NOT CONSUME, is deliberate. The management endpoints are
 * one-shot settings changes, so single-use fits them. An admin session
 * performing a burst of Tier-1 actions (impersonate, then remove, then
 * set-role) would otherwise need a fresh TOTP verification per click;
 * peeking admits every Tier-1 action inside the same 5-minute TTL the
 * grant already carries. The accepted trade-off is recorded under
 * Phase-2 residuals.
 *
 * ## Rollout mode: `FABRIC_ADMIN_STEPUP_MODE`
 *
 * Mirrors `ORG_MFA_MODE` (`packages/api/lib/org-mfa-gate.ts`) exactly:
 *
 *  - `observe` — the DEFAULT when the variable is unset. A call that
 *    would be refused is recorded (ids only: user, path, mode, reason —
 *    never an email, name, token or payload) and ALLOWED. This gate
 *    NEVER throws in observe mode, including when its own lookups fail:
 *    a failed lookup is recorded (`auth.admin.step_up_lookup_failed`)
 *    and the request proceeds exactly as it would have without the gate.
 *  - `enforce` — the exact string, and only the exact string, refuses:
 *    `ADMIN_TWO_FACTOR_REQUIRED` when the admin has no active factor,
 *    `STEP_UP_REQUIRED` when enrolled but presenting no fresh grant.
 *    Store failures propagate (fail closed) — the call is unwrapped by
 *    its caller in `../auth.ts` for the same reason as
 *    `requireStepUpGrant`.
 *
 * A typo degrades to observe, never to a lockout and never silently to a
 * mode nobody chose. Flip staging to `enforce` once the observe record
 * decays, then production. Preconditions for the flip (operator-owned,
 * not code): at least two enrolled admins, backup codes distributed,
 * and an out-of-band account-recovery runbook — otherwise enforcement
 * can lock the last admin out of the deployment.
 *
 * ## Who is gated — and who falls through
 *
 *  - Only callers whose resolved session user ACTUALLY carries the
 *    `admin` role. The role check mirrors the plugin's own: it splits
 *    the session user's comma-joined `role` string
 *    (`hasPermission` in better-auth 1.7.16 falls back to the default
 *    `"user"` role), and this deployment mounts `admin()` with no
 *    options (`../auth.ts`), so no `adminUserIds` shortcut exists to
 *    mirror. A non-admin caller is left to the endpoint's own 403 —
 *    gating them here would replace it with a step-up code that leaks
 *    enrolment state about an account that was never going to pass.
 *  - Anonymous / no-session calls fall through untouched: the endpoint
 *    answers 401 (or, for `create-user` only, proceeds — see below).
 *    Header-less server-side calls (`auth.api.*` with no headers, the
 *    plugin's trusted-caller shape) also fall through before any
 *    session resolution is attempted.
 *  - `/admin/create-user` is gated ONLY when a session is present. The
 *    plugin deliberately allows session-less server-side creation
 *    (trusted server callers seeding users); that path is unchanged.
 *  - `/admin/stop-impersonating` is exempt ALWAYS (it is not in
 *    `ADMIN_TIER1_PATHS`): an administrator who is locked out of their
 *    second factor mid-impersonation must still be able to exit the
 *    impersonated session.
 *  - Impersonated sessions: the session user is the TARGET account
 *    (non-admin in every supported flow), so Tier-1 calls from inside
 *    an impersonation fall through to the endpoint's own 403, and the
 *    exit above stays open. The impersonating admin's own enrolment
 *    is evaluated at impersonation START, not per-action inside it.
 *
 * ## Phase-2 residuals (deliberately not gated here)
 *
 *  - READ endpoints (`list-users`, `get-user`, `list-user-sessions`,
 *    `has-permission`): a stolen admin session can still enumerate
 *    users and sessions without a fresh grant. Reads are the audit /
 *    support surface and the observe phase needs them unobstructed;
 *    gating them is a separate flip decision.
 *  - The peek window: inside the 5-minute grant TTL, a stolen session
 *    PLUS the grant cookie admits repeated Tier-1 actions. The cookie
 *    is only delivered to the browser that proved the factor, so this
 *    needs live browser presence, not just a cookie snapshot — but it
 *    is strictly weaker than the management gate's single-use grant.
 *  - Surfaces outside the Better Auth `admin()` HTTP endpoints: the
 *    oRPC `admin.users.list` read used by the web admin UI (a phase-1
 *    read, above), API-key and MCP administration, and any future
 *    admin procedure that does not cross these exact paths. The web
 *    UI's Tier-1 actions all go through `authClient.admin.*`, i.e.
 *    these paths.
 *
 * All are recorded as residuals rather than silently omitted.
 */

import { logger } from "@repo/logs";
import { APIError } from "better-auth/api";
import {
	checkStepUpGrantCookie,
	STEP_UP_REQUIRED_CODE,
	type StepUpGrantCtx,
	type StepUpGrantPeekStore,
} from "./two-factor-management-step-up";
import {
	resolveSessionOrThrow,
	type StepUpResolvedSession,
} from "./two-factor-step-up-lockout";

/**
 * The refusal raised when an admin without an active second factor calls
 * a Tier-1 endpoint in enforce mode. Declared once here so wiring sites
 * and clients cannot invent their own spelling; the web client branches
 * on it to route the caller to 2FA enrolment.
 */
export const ADMIN_TWO_FACTOR_REQUIRED_ERROR_CODE = "ADMIN_TWO_FACTOR_REQUIRED";

/**
 * The Tier-1 `/admin/*` paths: every destructive or account-affecting
 * admin endpoint in better-auth 1.7.16, pinned by the drift/behavioral
 * suites. Reads (`list-users`, `get-user`, `list-user-sessions`,
 * `has-permission`) and `/admin/stop-impersonating` are deliberately
 * absent (see the module docblock).
 */
export const ADMIN_TIER1_PATHS = [
	"/admin/impersonate-user",
	"/admin/remove-user",
	"/admin/set-role",
	"/admin/update-user",
	"/admin/set-user-password",
	"/admin/ban-user",
	"/admin/unban-user",
	"/admin/revoke-user-session",
	"/admin/revoke-user-sessions",
	"/admin/create-user",
] as const;

type AdminTier1Path = (typeof ADMIN_TIER1_PATHS)[number];

export type AdminStepUpMode = "observe" | "enforce";

/**
 * Resolve the rollout mode from an env value. Only the exact string
 * `"enforce"` enforces; every other value — including unset — observes.
 * See the module docblock for why a misspelling degrades to observe.
 */
export function resolveAdminStepUpMode(
	value: string | undefined = process.env.FABRIC_ADMIN_STEPUP_MODE,
): AdminStepUpMode {
	return value === "enforce" ? "enforce" : "observe";
}

export interface AdminStepUpDeps {
	/** Grant store with peek (the production Prisma store always has it). */
	store: StepUpGrantPeekStore;
	/** Injected so tests can advance time without faking timers globally. */
	now?: () => Date;
	/**
	 * Injected only by tests, to drive the resolution-failure path.
	 * Production uses the lockout module's `resolveSessionOrThrow`.
	 */
	resolveSession?: (ctx: {
		context: { session?: unknown };
	}) => Promise<StepUpResolvedSession | null>;
	/**
	 * Rollout mode override for tests. Production leaves this unset and
	 * the mode is resolved from `FABRIC_ADMIN_STEPUP_MODE` per call.
	 */
	mode?: AdminStepUpMode;
}

/** A session user narrowed to the fields this gate needs. */
interface ResolvedAdminUser {
	id: string;
	role?: unknown;
}

function isTier1Path(path: unknown): path is AdminTier1Path {
	return (
		typeof path === "string" &&
		(ADMIN_TIER1_PATHS as readonly string[]).includes(path)
	);
}

/**
 * Mirror of the plugin's role test under this deployment's `admin()`
 * (no options): the session user's comma-joined `role` string, falling
 * back to the default `"user"` role when absent, contains `admin`.
 * If the plugin is ever mounted with `adminRoles`/`adminUserIds`
 * options, this check must be revisited in the same change.
 */
function hasAdminRole(role: unknown): boolean {
	const roles = (typeof role === "string" && role ? role : "user").split(",");
	return roles.includes("admin");
}

/**
 * Deliberately generic, like the management gate's message: it says a
 * fresh verification (or enrolment) is needed and nothing about WHY a
 * presented grant failed, so the response is no oracle.
 */
const ADMIN_TWO_FACTOR_REQUIRED_MESSAGE =
	"Two-factor authentication is required before performing administrator actions.";
const ADMIN_STEP_UP_REQUIRED_MESSAGE =
	"Verify your two-factor authentication code again before performing this administrator action.";

/**
 * The gate's own refusals — the only errors its observe catch rethrows.
 * Exception-safe by construction: it runs INSIDE the catch that upholds
 * the observe-mode never-throws contract, so reading `body.code` must
 * not itself throw (a hostile error shape with a throwing `body`
 * getter would otherwise escape the catch and break the contract).
 */
function isAdminStepUpRefusal(error: unknown): boolean {
	try {
		if (!(error instanceof APIError)) {
			return false;
		}
		const code = (error as { body?: { code?: unknown } }).body?.code;
		return (
			code === ADMIN_TWO_FACTOR_REQUIRED_ERROR_CODE ||
			code === STEP_UP_REQUIRED_CODE
		);
	} catch {
		return false;
	}
}

/**
 * Record a would-block (or, in observe mode, a failed gate lookup). Ids
 * and the mode only — user, path, reason — never an email, name, URL or
 * payload. Best-effort by design: a logging failure must neither break
 * an observed request nor soften an enforce refusal, so it is swallowed
 * here and the caller's decision proceeds.
 */
function recordAdminStepUpEvent(input: {
	event: string;
	mode: AdminStepUpMode;
	path: string;
	userId?: string | null;
	reason?: string;
}): void {
	try {
		logger.warn(
			{
				event: input.event,
				security: true,
				mode: input.mode,
				path: input.path,
				userId: input.userId ?? null,
				...(input.reason ? { reason: input.reason } : {}),
			},
			"Tier-1 admin action evaluated by the step-up gate",
		);
	} catch {
		// Swallow — recording is best-effort, as in the org-MFA gate.
	}
}

/**
 * `hooks.before` half: refuse a Tier-1 admin call from an admin session
 * that is not actively enrolled, or that presents no fresh step-up
 * grant — in enforce mode only. See the module docblock for the rollout
 * semantics, who falls through, and the residuals.
 *
 * MUST NOT be wrapped in a try/catch by its caller in enforce mode: a
 * store failure has to propagate so the endpoint never runs. In observe
 * mode this function never throws at all (its own catch below records
 * lookup failures and allows), so the unwrapped call site is safe for
 * both modes.
 */
export async function enforceAdminStepUp(
	ctx: StepUpGrantCtx,
	deps: AdminStepUpDeps,
): Promise<void> {
	// Pre-declared so the catch below can always read them: `mode`
	// defaults to observe (the never-throws arm) until resolved inside
	// the try, and `path` stays "" until read. Everything that can
	// throw — mode resolution included — happens INSIDE the try, or
	// the observe contract ("NEVER throws from this gate") would have
	// a seam around exactly the code that precedes the first lookup.
	let mode: AdminStepUpMode = "observe";
	let path = "";
	let userIdForLog: string | null = null;

	try {
		// Mode FIRST, before `ctx.path` is touched: if reading the path
		// throws in enforce mode, the catch must already know to
		// rethrow (fail closed), not fall back to the observe default.
		mode = deps.mode ?? resolveAdminStepUpMode();
		path = ctx.path ?? "";
		if (!isTier1Path(path)) {
			return;
		}

		// Header-less server-side calls (e.g. `auth.api.createUser` from a
		// seed/operator script, which the plugin deliberately allows)
		// carry no session to resolve — `resolveSessionOrThrow` would
		// throw "Headers is required" instead of answering "anonymous".
		// Fall through untouched, exactly as the endpoint expects: it
		// makes the same no-headers distinction itself.
		const headerCarrier = ctx as unknown as {
			headers?: unknown;
			request?: unknown;
		};
		if (!headerCarrier.headers && !headerCarrier.request) {
			return;
		}

		const resolveSession = deps.resolveSession ?? resolveSessionOrThrow;
		// Fail-closed session resolution — see resolveSessionOrThrow: a
		// transient store failure must not read as "anonymous" here in
		// enforce mode, because anonymous is the fall-through branch
		// (where the endpoint would do its own resolution on the same
		// failing store). In observe mode the catch below records and
		// allows, preserving pre-gate behaviour.
		const resolved = (await resolveSession(ctx)) as {
			session?: unknown;
			user: ResolvedAdminUser;
		} | null;
		const sessionId = (
			resolved?.session as { id?: unknown } | null | undefined
		)?.id;
		if (typeof sessionId !== "string" || !resolved) {
			// No authenticated session. The endpoint's own middleware
			// answers 401 (or, for server-side create-user, proceeds);
			// gating here would only leak enrolment state. Fall through.
			return;
		}
		const user = resolved.user;
		userIdForLog = user.id;

		if (!hasAdminRole(user.role)) {
			// Not an admin caller: the endpoint's own permission check
			// (and its 403) stays authoritative. See the docblock.
			return;
		}

		if (!(await deps.store.isTwoFactorActive(user.id))) {
			recordAdminStepUpEvent({
				event: "auth.admin.twofactor_missing",
				mode,
				path,
				userId: user.id,
			});
			if (mode === "enforce") {
				throw new APIError("FORBIDDEN", {
					message: ADMIN_TWO_FACTOR_REQUIRED_MESSAGE,
					code: ADMIN_TWO_FACTOR_REQUIRED_ERROR_CODE,
				});
			}
			return;
		}

		const now = deps.now?.() ?? new Date();
		const cookieCheck = await checkStepUpGrantCookie(ctx, sessionId, now);
		if (!cookieCheck.ok) {
			recordAdminStepUpEvent({
				event: "auth.admin.step_up_missing",
				mode,
				path,
				userId: user.id,
				reason: cookieCheck.reason,
			});
			if (mode === "enforce") {
				throw new APIError("FORBIDDEN", {
					message: ADMIN_STEP_UP_REQUIRED_MESSAGE,
					code: STEP_UP_REQUIRED_CODE,
				});
			}
			return;
		}

		// PEEK: the same live-row + exact-grant predicates as consume,
		// without clearing the grant, so repeated Tier-1 actions inside
		// the TTL are admitted. See the module docblock.
		const granted = await deps.store.peek(
			sessionId,
			user.id,
			cookieCheck.grantedAt,
			now,
		);
		if (!granted) {
			recordAdminStepUpEvent({
				event: "auth.admin.step_up_missing",
				mode,
				path,
				userId: user.id,
				reason: "not_granted",
			});
			if (mode === "enforce") {
				throw new APIError("FORBIDDEN", {
					message: ADMIN_STEP_UP_REQUIRED_MESSAGE,
					code: STEP_UP_REQUIRED_CODE,
				});
			}
		}
	} catch (error) {
		if (isAdminStepUpRefusal(error) || mode === "enforce") {
			// Our own refusals, and every failure in enforce mode, fail
			// closed and propagate unwrapped.
			throw error;
		}
		// Observe mode NEVER throws from this gate: a lookup that failed
		// before any outcome was known proceeds exactly as it would have
		// without the gate, recorded ids-only so the failure stays
		// visible without inventing a would-block.
		recordAdminStepUpEvent({
			event: "auth.admin.step_up_lookup_failed",
			mode,
			path,
			userId: userIdForLog,
		});
	}
}
