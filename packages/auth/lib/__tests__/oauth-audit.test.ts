import { logger } from "@repo/logs";
import { runWithCorrelationId } from "@repo/utils/correlation-id";
import { beforeEach, describe, expect, it, vi } from "vitest";

const recordAudit = vi.hoisted(() => vi.fn());
vi.mock("@repo/database", () => ({ recordAudit }));

const issuedGrantOfConsent = vi.hoisted(() => vi.fn());
vi.mock("../oauth-project-binding", () => ({ issuedGrantOfConsent }));

import {
	auditOAuthConsent,
	auditOAuthRegistration,
	emitOAuthConsentAudit,
	recordOAuthAuthorizationRefused,
	recordOAuthRegistrationRefused,
} from "../oauth-audit";

const CONSENTING = {
	id: "user-1",
	email: "dev@example.com",
	name: "Example Developer",
};

function consent(
	body: unknown,
	overrides: { returned?: unknown; path?: string } = {},
) {
	return {
		path: overrides.path ?? "/oauth2/consent",
		body,
		context: {
			session: { user: CONSENTING },
			returned: overrides.returned,
		},
	};
}

const ACCEPTED = {
	accept: true,
	oauth_query: "client_id=client-1&scope=mcp%3Aread+instructions%3Aread",
};

beforeEach(() => {
	vi.clearAllMocks();
});

describe("auditing an approved agent", () => {
	it("records an organization grant in its organization, without a project", () => {
		emitOAuthConsentAudit(consent(ACCEPTED), {
			organizationId: "org-example-alpha",
			projectId: null,
		});

		expect(recordAudit).toHaveBeenCalledWith(
			expect.objectContaining({
				action: "account.oauth.consent_granted",
				organizationId: "org-example-alpha",
				resource: { type: "oauth_client", id: "client-1", name: null },
				metadata: { scopes: ["mcp:read", "instructions:read"] },
			}),
		);
	});

	it("records a project grant in the organization hosting the project, naming the project", () => {
		emitOAuthConsentAudit(consent(ACCEPTED), {
			organizationId: "org-example-alpha",
			projectId: "project-example-one",
		});

		expect(recordAudit).toHaveBeenCalledWith(
			expect.objectContaining({
				organizationId: "org-example-alpha",
				metadata: {
					scopes: ["mcp:read", "instructions:read"],
					projectId: "project-example-one",
				},
			}),
		);
	});

	it("still records the approval, in no organization, when the grant could not be read back", () => {
		emitOAuthConsentAudit(consent(ACCEPTED), null);

		expect(recordAudit).toHaveBeenCalledWith(
			expect.objectContaining({ organizationId: null }),
		);
	});

	it("records nothing for a denial, a failed request or another endpoint", () => {
		const grant = { organizationId: "org-example-alpha", projectId: null };

		emitOAuthConsentAudit(consent({ accept: false }), grant);
		emitOAuthConsentAudit(
			consent(ACCEPTED, { returned: new Error("refused") }),
			grant,
		);
		emitOAuthConsentAudit(
			consent(ACCEPTED, { path: "/oauth2/token" }),
			grant,
		);

		expect(recordAudit).not.toHaveBeenCalled();
	});
});

describe("auditing the grant a consent issued", () => {
	function approval(options: { signedIn?: boolean } = {}) {
		const approved = consent(ACCEPTED);
		return {
			...approved,
			context: {
				...approved.context,
				session:
					options.signedIn === false ? null : { user: CONSENTING },
				internalAdapter: { findVerificationValue: vi.fn() },
				adapter: { findOne: vi.fn() },
			},
		};
	}

	it("records the grant read back from the response, for the person who consented", async () => {
		issuedGrantOfConsent.mockResolvedValue({
			organizationId: "org-example-alpha",
			projectId: "project-example-one",
		});
		const ctx = approval();

		await auditOAuthConsent(ctx);

		expect(issuedGrantOfConsent).toHaveBeenCalledWith(ctx, "user-1");
		expect(recordAudit).toHaveBeenCalledWith(
			expect.objectContaining({
				organizationId: "org-example-alpha",
				metadata: expect.objectContaining({
					projectId: "project-example-one",
				}),
			}),
		);
	});

	it("still records the approval, in no organization, when the grant cannot be read back", async () => {
		issuedGrantOfConsent.mockRejectedValue(new Error("lookup failed"));

		await auditOAuthConsent(approval());

		expect(recordAudit).toHaveBeenCalledWith(
			expect.objectContaining({ organizationId: null }),
		);
	});

	it("reads no grant for a consent nobody is signed in for", async () => {
		await auditOAuthConsent(approval({ signedIn: false }));

		expect(issuedGrantOfConsent).not.toHaveBeenCalled();
		expect(recordAudit).not.toHaveBeenCalled();
	});
});

const ORIGIN = {
	"x-vercel-forwarded-for": "203.0.113.7",
	"user-agent": "example-agent/1.0",
	"x-request-id": "request-1",
};
const RECORDED_ORIGIN = {
	ipAddress: "203.0.113.7",
	userAgent: "example-agent/1.0",
	requestId: "request-1",
};

const requestFrom = (headers: Record<string, string> = ORIGIN) =>
	new Request("https://app.example.com/api/auth/oauth2/example", { headers });

describe("auditing client registration", () => {
	function registration(
		returned: unknown,
		body: Record<string, unknown> = {},
		path = "/oauth2/register",
	) {
		return { path, body, request: requestFrom(), context: { returned } };
	}

	it("records only the chosen fields of the new client, never a credential", () => {
		auditOAuthRegistration(
			registration(
				{
					client_id: "client-1",
					client_name: "Example Agent",
					client_secret: "synthetic-secret-value",
					registration_access_token: "synthetic-access-value",
					application_type: "native",
					redirect_uris: [
						"https://agent.example.com/callback?key=private-query",
						"https://agent.example.com/other",
						"com.example.agent:/callback",
					],
				},
				{ scope: "mcp:read mcp:read  instructions:read" },
			),
		);

		expect(recordAudit).toHaveBeenCalledExactlyOnceWith({
			action: "account.oauth.client_registered",
			category: "account",
			actor: { type: "system" },
			organizationId: null,
			resource: {
				type: "oauth_client",
				id: "client-1",
				name: "Example Agent",
			},
			metadata: {
				clientType: "native",
				scopes: ["mcp:read", "instructions:read"],
				redirectUriHosts: ["agent.example.com", "com.example.agent:"],
			},
			...RECORDED_ORIGIN,
		});
	});

	it("records the reason code alone for a refusal", () => {
		recordOAuthRegistrationRefused("invalid_scope", requestFrom());

		expect(recordAudit).toHaveBeenCalledExactlyOnceWith({
			action: "account.oauth.client_registration_refused",
			category: "account",
			actor: { type: "system" },
			organizationId: null,
			resource: { type: "oauth_client", id: null, name: null },
			outcome: "failure",
			severity: "warning",
			metadata: { reason: "invalid_scope" },
			...RECORDED_ORIGIN,
		});
	});

	it("records nothing for an error or another endpoint", () => {
		auditOAuthRegistration(registration(new Error("refused")));
		auditOAuthRegistration(
			registration({ client_id: "client-1" }, {}, "/oauth2/token"),
		);

		expect(recordAudit).not.toHaveBeenCalled();
	});
});

describe("auditing a refused authorization", () => {
	const refusal = {
		clientId: "client-1",
		parameter: "scope",
		reason: "invalid_scope",
	};

	it("writes one failure row and one warning", () => {
		const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});

		recordOAuthAuthorizationRefused(refusal, requestFrom());

		expect(recordAudit).toHaveBeenCalledExactlyOnceWith({
			action: "account.oauth.authorization_refused",
			category: "account",
			actor: { type: "system" },
			organizationId: null,
			resource: { type: "oauth_client", id: "client-1", name: null },
			outcome: "failure",
			severity: "warning",
			metadata: { parameter: "scope", reason: "invalid_scope" },
			...RECORDED_ORIGIN,
		});
		expect(warn).toHaveBeenCalledExactlyOnceWith(
			{
				event: "auth.oauth.authorization_refused",
				security: true,
				ip: "203.0.113.7",
				clientId: "client-1",
				parameter: "scope",
				reason: "invalid_scope",
				correlationId: "request-1",
			},
			"OAuth authorization request refused",
		);
		warn.mockRestore();
	});

	it("bounds what the request's headers can add to the row and the warning", () => {
		const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});

		runWithCorrelationId(`c\u0001${"c".repeat(1000)}`, () =>
			recordOAuthAuthorizationRefused(
				refusal,
				requestFrom({
					"x-vercel-forwarded-for": "not-an-address",
					"user-agent": `a\u0001${"a".repeat(1000)}`,
					"x-correlation-id": `r\u0001${"r".repeat(1000)}`,
				}),
			),
		);

		expect(recordAudit).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				ipAddress: "unknown",
				userAgent: "a".repeat(512),
				requestId: "r".repeat(128),
			}),
		);
		expect(warn).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				ip: "unknown",
				correlationId: "c".repeat(128),
			}),
			expect.any(String),
		);
		warn.mockRestore();
	});

	it.each([
		["2001:db8::1", "2001:db8::1"],
		["fe80::1%example-zone", "unknown"],
		["203.0.113.7:443", "unknown"],
		["2001:0DB8:0:0:0:0:0:1", "2001:db8::1"],
		["::ffff:203.0.113.7", "203.0.113.7"],
		["::ffff:cb00:7107", "203.0.113.7"],
		["[2001:db8::1]", "unknown"],
	])("records the address %s as %s", (sent, recorded) => {
		recordOAuthRegistrationRefused(
			"invalid_scope",
			requestFrom({ "x-vercel-forwarded-for": sent }),
		);

		expect(recordAudit).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ ipAddress: recorded }),
		);
	});
});
