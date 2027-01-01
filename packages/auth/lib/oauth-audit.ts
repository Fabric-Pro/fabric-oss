/**
 * Audit rows for the authorization server: a person approving an agent, a
 * client registering itself, and a registration or authorization refused.
 *
 * Consent and registration are emitted from the global `hooks.after` rather
 * than from the plugin, because the plugin has no event for them. Refusals are
 * recorded by the API's HTTP layer once the request is answered; see
 * `./oauth-refusal`. Revocation is audited where it happens, in the API
 * procedure behind the Connected agents page.
 */

import { isIP, SocketAddress } from "node:net";
import { recordAudit } from "@repo/database";
import { logger } from "@repo/logs";
import { getCorrelationIdFromContext } from "@repo/utils/correlation-id";
import {
	type AuthRequestContext,
	extractAuthRequestContext,
} from "./audit-events";
import { getTrustedClientIpFromRequest } from "./client-ip";
import {
	issuedGrantOfConsent,
	type OAuthIssuedGrantContext,
} from "./oauth-project-binding";
import { type AuthorizeRefusal, auditText } from "./oauth-refusal";

export interface OAuthConsentHookContext {
	path: string;
	body?: unknown;
	context: {
		session?: {
			user?: { id?: string; email?: string | null; name?: string | null };
		} | null;
		returned?: unknown;
	};
}

function acceptedBody(body: unknown): { oauth_query?: string } | null {
	if (
		!body ||
		typeof body !== "object" ||
		!("accept" in body) ||
		body.accept !== true
	) {
		return null;
	}
	return {
		oauth_query:
			"oauth_query" in body && typeof body.oauth_query === "string"
				? body.oauth_query
				: undefined,
	};
}

/**
 * What the consent issued: the organization, and the one project when it was
 * bound to one. A project whose organization could not be read back has none.
 */
export interface OAuthConsentAuditGrant {
	organizationId: string | null;
	projectId: string | null;
}

/**
 * Record `account.oauth.consent_granted` for a successful, accepted consent.
 * A denial writes nothing, and neither does a failed request: `returned` is the
 * error itself when the endpoint threw.
 *
 * A project grant is recorded in the organization hosting the project, with the
 * project in the metadata.
 */
export function emitOAuthConsentAudit(
	ctx: OAuthConsentHookContext,
	grant: OAuthConsentAuditGrant | null,
): void {
	if (ctx.path !== "/oauth2/consent") {
		return;
	}
	const accepted = acceptedBody(ctx.body);
	if (!accepted || ctx.context.returned instanceof Error) {
		return;
	}

	const user = ctx.context.session?.user;
	if (!user?.id) {
		return;
	}

	const clientId = accepted.oauth_query
		? new URLSearchParams(accepted.oauth_query).get("client_id")
		: null;
	const scope = accepted.oauth_query
		? new URLSearchParams(accepted.oauth_query).get("scope")
		: null;

	recordAudit({
		action: "account.oauth.consent_granted",
		category: "account",
		actor: {
			type: "user",
			userId: user.id,
			emailSnapshot: user.email ?? null,
			nameSnapshot: user.name ?? null,
		},
		organizationId: grant?.organizationId ?? null,
		resource: { type: "oauth_client", id: clientId, name: null },
		metadata: {
			scopes: scope ? scope.split(" ") : [],
			...(grant?.projectId ? { projectId: grant.projectId } : {}),
		},
	});
}

/**
 * Audit an approved consent with the grant it actually issued. A grant that
 * cannot be read back is still audited as an approval, in no organization.
 */
export async function auditOAuthConsent(
	ctx: OAuthConsentHookContext & OAuthIssuedGrantContext,
): Promise<void> {
	const consenting = ctx.context.session?.user;
	const grant = consenting?.id
		? await issuedGrantOfConsent(ctx, consenting.id).catch(() => null)
		: null;
	emitOAuthConsentAudit(ctx, grant);
}

const MAX_AUDITED_SCOPES = 50;
const MAX_AUDITED_TEXT_LENGTH = 255;
const MAX_USER_AGENT_LENGTH = 512;
const MAX_REQUEST_ID_LENGTH = 128;

export interface OAuthRegistrationHookContext {
	path?: string;
	body?: unknown;
	request?: Request;
	context: { returned?: unknown };
}

/**
 * Requests whose registration already has a success row. An after-hook may
 * still replace that answer with an error, which is not a refused registration.
 */
const registeredRequests = new WeakSet<Request>();

/**
 * The client address as the rows and their allowance use it: one spelling for
 * each IPv4 or IPv6 address, and `unknown` for anything else.
 */
export function auditedClientAddress(request: Request): string {
	const address = getTrustedClientIpFromRequest(request);
	// `isIP` admits any text after an IPv6 zone separator.
	const family = address.includes("%") ? 0 : isIP(address);
	if (family !== 6) {
		return family === 4 ? address : "unknown";
	}
	const canonical = new SocketAddress({ address, family: "ipv6" }).address;
	// An IPv4 address in its IPv6 form is the same client.
	const mapped = canonical.replace(/^::ffff:/, "");
	return isIP(mapped) === 4 ? mapped : canonical;
}

/** Where a request came from, with every header value it carried bounded. */
function boundedRequestContext(
	request: Request | undefined,
): AuthRequestContext {
	const { userAgent, requestId } = extractAuthRequestContext({ request });
	return {
		ipAddress: request ? auditedClientAddress(request) : "unknown",
		userAgent: userAgent && auditText(userAgent, MAX_USER_AGENT_LENGTH),
		requestId: requestId && auditText(requestId, MAX_REQUEST_ID_LENGTH),
	};
}

function recordOf(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null
		? (value as Record<string, unknown>)
		: {};
}

/** The host a redirect goes to, or the scheme when the URI names no host. */
function redirectUriHost(uri: string): string | null {
	try {
		const url = new URL(uri);
		return auditText(url.host || url.protocol, MAX_AUDITED_TEXT_LENGTH);
	} catch {
		return null;
	}
}

/**
 * Record a refused registration, unless the same request already registered a
 * client.
 */
export function recordOAuthRegistrationRefused(
	reason: string,
	request: Request,
): void {
	if (registeredRequests.has(request)) {
		return;
	}
	recordAudit({
		action: "account.oauth.client_registration_refused",
		category: "account",
		actor: { type: "system" },
		organizationId: null,
		resource: { type: "oauth_client", id: null, name: null },
		outcome: "failure",
		severity: "warning",
		metadata: { reason },
		...boundedRequestContext(request),
	});
}

/**
 * The after-hook for `/oauth2/register`: record the client that was created.
 * Fields are picked one by one, so a credential in the response is not copied
 * into the row. An audit gap must not change the answer the client gets.
 */
export function auditOAuthRegistration(
	ctx: OAuthRegistrationHookContext,
): void {
	if (ctx.path !== "/oauth2/register") {
		return;
	}
	try {
		const client = recordOf(ctx.context.returned);
		if (typeof client.client_id !== "string") {
			return;
		}
		if (ctx.request) {
			registeredRequests.add(ctx.request);
		}
		const requestedScope = recordOf(ctx.body).scope;
		const scopes =
			typeof requestedScope === "string"
				? requestedScope.split(/\s+/).filter(Boolean)
				: [];
		const redirectUris = Array.isArray(client.redirect_uris)
			? client.redirect_uris.filter((uri) => typeof uri === "string")
			: [];
		recordAudit({
			action: "account.oauth.client_registered",
			category: "account",
			actor: { type: "system" },
			organizationId: null,
			resource: {
				type: "oauth_client",
				id: client.client_id,
				name:
					typeof client.client_name === "string"
						? auditText(client.client_name, MAX_AUDITED_TEXT_LENGTH)
						: null,
			},
			metadata: {
				clientType:
					typeof client.application_type === "string"
						? auditText(
								client.application_type,
								MAX_AUDITED_TEXT_LENGTH,
							)
						: null,
				scopes: [...new Set(scopes)]
					.slice(0, MAX_AUDITED_SCOPES)
					.map((scope) => auditText(scope, MAX_AUDITED_TEXT_LENGTH)),
				redirectUriHosts: [
					...new Set(
						redirectUris
							.map(redirectUriHost)
							.filter((host) => host !== null),
					),
				],
			},
			...boundedRequestContext(ctx.request),
		});
	} catch (error) {
		logger.error("[Auth] Failed to audit OAuth registration:", error);
	}
}

/**
 * Record a refused authorization request, as an audit row and one warning. The
 * caller bounds how often this runs for one address.
 */
export function recordOAuthAuthorizationRefused(
	refusal: AuthorizeRefusal,
	request: Request,
): void {
	const context = boundedRequestContext(request);
	const correlationId = getCorrelationIdFromContext() ?? context.requestId;
	logger.warn(
		{
			event: "auth.oauth.authorization_refused",
			security: true,
			ip: context.ipAddress,
			clientId: refusal.clientId,
			parameter: refusal.parameter,
			reason: refusal.reason,
			// Set here because the logger otherwise adds the header as sent.
			correlationId:
				correlationId &&
				auditText(correlationId, MAX_REQUEST_ID_LENGTH),
		},
		"OAuth authorization request refused",
	);
	recordAudit({
		action: "account.oauth.authorization_refused",
		category: "account",
		actor: { type: "system" },
		organizationId: null,
		resource: { type: "oauth_client", id: refusal.clientId, name: null },
		outcome: "failure",
		severity: "warning",
		metadata: { parameter: refusal.parameter, reason: refusal.reason },
		...context,
	});
}
