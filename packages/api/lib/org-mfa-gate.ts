/**
 * Organization-wide MFA gate for the API layer (SOC 2 CC6.1, audit AUTH-1).
 *
 * The web organization layout already redirects a member who has not
 * enrolled in two-factor authentication when their organization requires
 * it. That redirect is not a boundary: a direct session oRPC call never
 * crosses the layout, so the same requirement is re-evaluated here, at the
 * server-side choke points that resolve an organization for a request:
 *
 *  1. `tenantContextMiddleware` — the SESSION organization, whose
 *     `requireTwoFactor` flag rides the membership lookup it already runs.
 *  2. `authorizeInputOrganization` — the TARGET organization named by the
 *     input, which may differ from the session organization.
 *  3. `assertProjectPermission` — the PROJECT's host organization, again
 *     possibly different from the session organization.
 *  4. `assertSessionOrganizationPermission` — the session organization for
 *     requests without an oRPC tenant context (the atlas runtime door),
 *     whose flag rides the membership lookup it already runs.
 *  5. The audit-log middleware (`require-audit-log-read.ts`) — the TARGET
 *     organization named in the input. Those procedures deliberately use
 *     `protectedProcedure`, so (1) never sees them; the flag rides that
 *     gate's own membership lookup. Its deployment-admin bypass and
 *     personal pass-through return before the gate, by design.
 *
 * The decision itself is the shared pure predicate
 * `shouldEnforceOrgTwoFactor` (`@repo/config/mfa-enforcement`, imported by
 * subpath so partial `@repo/config` doubles in unit tests cannot stub it
 * away), imported by both the web layout and this module, so the redirect
 * and the API gate cannot drift apart. Callers pass already-resolved
 * facts; this helper does no DB work
 * of its own. In particular it does NOT reuse
 * `getOrganizationRequireTwoFactor`, which fails OPEN on a lookup error —
 * the folded lookups at the choke points propagate a DB error exactly as
 * they did before this gate existed (fail closed).
 *
 * ## Rollout mode: `ORG_MFA_MODE`
 *
 *  - `observe` — the DEFAULT when the variable is unset. A request that
 *    would be refused is recorded (ids only, through the same logger
 *    channel the tenant middleware's workspace record uses) and ALLOWED.
 *    This is the blast-radius measurement that precedes enforcement:
 *    flipping straight to refusing would lock out members whose sessions
 *    predate their organization's opt-in with no warning period.
 *  - `enforce` — the exact string, and only the exact string, refuses:
 *    FORBIDDEN carrying `ORG_TWO_FACTOR_REQUIRED`.
 *
 * Anything else — unset, empty, misspelled — is observe. That is
 * deliberate: a typo must degrade to "keep measuring", never to "lock
 * everyone out", and never silently to a mode nobody chose. Operators
 * flip staging to `enforce` once the observe record decays, then
 * production the same way.
 *
 * ## Exemptions
 *
 *  - Impersonated sessions (`session.impersonatedBy`): an administrator
 *    acting as a member is not the member; gating the impersonated
 *    account's lack of enrollment would lock support out of the very
 *    account they are inspecting.
 *  - Project-member guests (`isGuest`): governed by their project
 *    relationship, not by the host organization's member policy — the
 *    same rule the layout predicate encodes. A GUEST here is strictly
 *    `!orgMembership && projectMembership` (the layout's definition): an
 *    org member who also holds a ProjectMember row on a host project is
 *    NOT a guest and is gated as a member. The project resolver reports
 *    source "project-member" for both, so the project gate classifies
 *    hybrids with a narrow membership lookup that runs only when the
 *    gate could apply.
 *  - No organization / personal context: there is no org flag to
 *    evaluate; callers simply do not gate (ADR-018 makes this the
 *    fail-closed default arm, not a supported context).
 *  - The MFA-setting procedures themselves
 *    (`organizations.requireTwoFactor.get` / `.update`, matched by exact
 *    oRPC path in the tenant middleware): a member without 2FA must still
 *    be able to READ the setting and an admin must still be able to turn
 *    it OFF — otherwise an over-eager opt-in could not be undone from the
 *    API. Their own authorization (membership / admin role in the target
 *    org) still runs inside the handlers.
 *  - By construction, surfaces that never reach these choke points:
 *    API-key authentication (`requireApiKey`, a separate Hono tree with
 *    its own scope + live-permission checks), the MCP gateway, public and
 *    self-auth procedures, and the Better Auth enrollment routes (not
 *    oRPC calls at all).
 *
 * ## Phase-2 residuals (deliberately not gated here)
 *
 *  - The MCP gateway's session branch, which builds its own authenticated
 *    context outside the oRPC tenant middleware.
 *  - The API-key owner check: a key minted by a user who has since fallen
 *    out of 2FA compliance in a requiring organization. Gating it needs
 *    the key-creator's enrollment resolved at key-auth time, a separate
 *    change from this session-surface gate.
 *  - The legacy cross-org shape: `tenantProtectedProcedure` +
 *    `requirePermission` (SESSION-org role) + handler-side
 *    `resolveOrganizationId(input.organizationId, session)`, with no
 *    `requireInputOrgPermission` / `assertProjectPermission` in the file.
 *    The tenant gate evaluates the SESSION org's flag only, so a member
 *    of requiring org B with their session in A can name B in the input
 *    and act there without B's requirement applying. Surveyed
 *    2026-12-14: **116 files / 128 `resolveOrganizationId` calls** match
 *    this shape at file level (66 also verify target membership in the
 *    handler — which checks membership, not B's MFA flag — and 50 carry
 *    no membership-verification token at all). Examples:
 *    `modules/skills/procedures/create.ts`, `modules/frames/procedures/*`,
 *    `modules/agent-memory/procedures/*`, `modules/prompts/procedures/*`,
 *    `modules/workflows/procedures/integrations/*`. Far too many sites
 *    to patch one by one in this batch; the follow-up is a ratchet (in
 *    the family of `input-org-unverified-ratchet.test.ts` /
 *    `inert-permission-guard.test.ts`) that fails when a new procedure
 *    adopts the shape, plus migration of existing sites to
 *    `requireInputOrgPermission`, whose target-org gate above then
 *    covers them.
 *
 * All are recorded as residuals rather than silently omitted.
 */

import { ORPCError } from "@orpc/server";
import { config } from "@repo/config";
import { shouldEnforceOrgTwoFactor } from "@repo/config/mfa-enforcement";
import { logger } from "@repo/logs";

/**
 * The machine-readable cause of a refusal raised because the caller's
 * organization requires two-factor authentication and the user has not
 * enabled it. Declared once here so the gate sites cannot invent their
 * own spelling of it; clients branch on `data.errorCode`.
 */
export const ORG_TWO_FACTOR_REQUIRED_ERROR_CODE = "ORG_TWO_FACTOR_REQUIRED";

export type OrgMfaMode = "observe" | "enforce";

/**
 * Resolve the rollout mode from an env value. Only the exact string
 * `"enforce"` enforces; every other value — including unset — observes.
 * See the module docblock for why a misspelling degrades to observe.
 */
export function resolveOrgMfaMode(
	value: string | undefined = process.env.ORG_MFA_MODE,
): OrgMfaMode {
	return value === "enforce" ? "enforce" : "observe";
}

/**
 * Procedure paths exempt from the session-organization gate, matched
 * exactly on the dot-joined oRPC path: the MFA setting's own read and
 * write (see the module docblock).
 */
const ORG_MFA_EXEMPT_PATHS: ReadonlySet<string> = new Set([
	"organizations.requireTwoFactor.get",
	"organizations.requireTwoFactor.update",
]);

export function isOrgMfaExemptPath(path: readonly string[]): boolean {
	return ORG_MFA_EXEMPT_PATHS.has(path.join("."));
}

/**
 * Evaluate the gate for one resolved organization. Returns normally when
 * the request may proceed (compliant, not required, exempt, or observe
 * mode); throws FORBIDDEN with `ORG_TWO_FACTOR_REQUIRED` in enforce mode.
 *
 * `userHasTwoFactor` is the caller's `twoFactorEnabled === true` at the
 * call site, so a null/false/absent session value reads as "no 2FA".
 * The record carries ids and the mode only — user, organization, procedure
 * path — never an email, name, URL or input payload, matching the tenant
 * middleware's workspace record.
 */
export function enforceOrganizationTwoFactor(input: {
	userId: string;
	organizationId: string;
	path?: readonly string[];
	isGuest: boolean;
	impersonated?: boolean;
	userHasTwoFactor: boolean;
	orgRequiresTwoFactor: boolean;
}): void {
	if (input.impersonated) {
		return;
	}
	if (
		!shouldEnforceOrgTwoFactor({
			// The shipped config always defines auth.enableTwoFactor; the
			// safe access keeps partial @repo/config test doubles (which
			// supply `config: {}`) from crashing every gated request, and
			// defaults to the shipped value.
			twoFactorGloballyEnabled: config.auth?.enableTwoFactor ?? true,
			isGuest: input.isGuest,
			userHasTwoFactor: input.userHasTwoFactor,
			orgRequiresTwoFactor: input.orgRequiresTwoFactor,
		})
	) {
		return;
	}

	const mode = resolveOrgMfaMode();
	try {
		logger.warn("organization.two_factor_required", {
			userId: input.userId,
			organizationId: input.organizationId,
			procedurePath: input.path?.join(".") ?? null,
			mode,
		});
	} catch {
		// Swallow — recording is best-effort and must not break (or, in
		// enforce mode, soften) the request. The refusal below still runs.
	}

	if (mode === "enforce") {
		throw new ORPCError("FORBIDDEN", {
			message:
				"Two-factor authentication is required for this organization",
			data: { errorCode: ORG_TWO_FACTOR_REQUIRED_ERROR_CODE },
		});
	}
}

/**
 * Record a gate-only fallback lookup that failed (the user-row read when
 * a caller supplied no session user, or the hybrid-guest membership
 * read). These lookups exist only to evaluate this gate; they did not
 * exist before it, so their failure must not become a new way for a
 * request to fail:
 *
 *  - OBSERVE: the caller records here and proceeds exactly as it would
 *    have before the gate — no gate outcome is known, and observe allows
 *    anyway. The record (ids only) keeps the failure visible without
 *    inventing a would-block that may not be one.
 *  - ENFORCE: callers rethrow the original error (fail closed) and do
 *    not record here — the propagated failure is the signal.
 */
export function recordOrgMfaLookupFailure(input: {
	userId: string;
	organizationId: string;
}): void {
	try {
		logger.warn("organization.two_factor_lookup_failed", {
			userId: input.userId,
			organizationId: input.organizationId,
			mode: "observe",
		});
	} catch {
		// Swallow — recording is best-effort, as in the gate itself.
	}
}
