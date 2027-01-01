/**
 * Records registrations and authorization requests that were refused.
 *
 * Both endpoints are open to callers who are not signed in. Refused
 * registrations leave one row each and have no allowance of their own: they are
 * as many as the request limits let through. The limit for authorization is
 * looser, so those rows have an allowance, kept by the shared limiter. Its
 * sliding window is approximate.
 */

import {
	auditedClientAddress,
	recordOAuthAuthorizationRefused,
	recordOAuthRegistrationRefused,
} from "@repo/auth/lib/oauth-audit";
import {
	readAuthorizeRefusal,
	readRegistrationRefusal,
} from "@repo/auth/lib/oauth-refusal";
import { logger } from "@repo/logs";
import type { MiddlewareHandler } from "hono";
import { runInBackground } from "../modules/weave/lib/run-in-background";
import { checkRateLimit } from "./rate-limit";

/** About how many refusals are recorded for one client address in a window. */
const REFUSED_AUTHORIZATION_AUDIT_LIMIT = 10;
const REFUSED_AUTHORIZATION_AUDIT_WINDOW_MS = 60_000;

/**
 * How long the limiter may take. Below the five seconds after which the Upstash
 * client stops waiting and reports the request as allowed.
 */
const ALLOWANCE_TIMEOUT_MS = 1_000;

/** False when the limiter refuses, is unavailable or does not answer in time. */
async function withinAllowance(request: Request): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<{ allowed: boolean }>((resolve) => {
		timer = setTimeout(
			() => resolve({ allowed: false }),
			ALLOWANCE_TIMEOUT_MS,
		);
	});
	try {
		const { allowed } = await Promise.race([
			// The address as the row records it. Callers without one share an
			// allowance: a key made from headers they choose would not bound
			// them.
			checkRateLimit(
				`audit:oauth-authorize-refused:${auditedClientAddress(request)}`,
				REFUSED_AUTHORIZATION_AUDIT_LIMIT,
				REFUSED_AUTHORIZATION_AUDIT_WINDOW_MS,
			),
			timeout,
		]);
		return allowed;
	} finally {
		clearTimeout(timer);
	}
}

async function auditAuthorization(
	request: Request,
	response: Response,
): Promise<void> {
	const refusal = await readAuthorizeRefusal(request, response);
	if (refusal && (await withinAllowance(request))) {
		recordOAuthAuthorizationRefused(refusal, request);
	}
}

async function auditRegistration(
	request: Request,
	response: Response,
): Promise<void> {
	const reason = await readRegistrationRefusal(response);
	if (reason) {
		recordOAuthRegistrationRefused(reason, request);
	}
}

/** The exact routes, by the methods the provider serves them for. */
const AUDITED_ROUTES: ReadonlyMap<string, typeof auditAuthorization> = new Map([
	["GET /api/auth/oauth2/authorize", auditAuthorization],
	["POST /api/auth/oauth2/authorize", auditAuthorization],
	["POST /api/auth/oauth2/register", auditRegistration],
]);

/**
 * Hono middleware, mounted around the Better Auth handler. It works in the
 * background, so the client does not wait for it, and a failure here is logged
 * rather than answered. Reading an answer and asking the limiter each have a
 * time limit, and only a bounded JSON answer is read.
 */
export function auditOAuthRefusals(): MiddlewareHandler {
	return async (c, next) => {
		await next();
		const audit = AUDITED_ROUTES.get(`${c.req.method} ${c.req.path}`);
		if (!audit) {
			return;
		}
		try {
			runInBackground(audit(c.req.raw, c.res));
		} catch (error) {
			logger.error("[Auth] Failed to audit an OAuth refusal:", error);
		}
	};
}
