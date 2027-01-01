/**
 * OAuth refusals through the API's own middleware chain. The oRPC
 * handlers and Better Auth are replaced; what the provider answers is pinned in
 * packages/auth/lib/__tests__/oauth-security-events-flow.test.ts.
 */

import { auditOAuthRegistration } from "@repo/auth/lib/oauth-audit";
import { markAuthorizationRefused } from "@repo/auth/lib/oauth-refusal";
import { logger } from "@repo/logs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	authHandler: vi.fn<(request: Request) => Promise<Response>>(),
	recordAudit: vi.fn(),
	background: [] as Promise<unknown>[],
	allowance: undefined as (() => Promise<{ allowed: boolean }>) | undefined,
	realBackground: false,
}));

vi.mock("@repo/auth", () => ({ auth: { handler: mocks.authHandler } }));
vi.mock("@repo/database", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	recordAudit: mocks.recordAudit,
}));
vi.mock("../../orpc/handler", () => ({ openApiHandler: {}, rpcHandler: {} }));
vi.mock("../provider-registry-sync", () => ({
	syncProviderRegistryOnce: vi.fn(),
}));
// Kept to await the work, except where a test asks for the real helper.
vi.mock("../../modules/weave/lib/run-in-background", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("../../modules/weave/lib/run-in-background")
		>();
	return {
		runInBackground: (work: Promise<unknown>) => {
			if (mocks.realBackground) {
				actual.runInBackground(work);
				return;
			}
			mocks.background.push(work.catch(() => undefined));
		},
	};
});
vi.mock("../rate-limit", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../rate-limit")>();
	return {
		...actual,
		checkRateLimit: (...args: Parameters<typeof actual.checkRateLimit>) =>
			mocks.allowance && args[0].startsWith("audit:")
				? mocks.allowance()
				: actual.checkRateLimit(...args),
	};
});

import { app } from "../../index";
import { AUTH_RATE_LIMITS } from "../auth-rate-limit";

/** Refusals recorded for one address in a window. */
const ALLOWANCE = 10;
const AUTHORIZE = "https://app.example.com/api/auth/oauth2/authorize";
const REFUSED_LOCATION =
	"https://app.example.com/api/auth/error?error=invalid_client&error_description=client+not+found";

let lastOctet = 0;
/** A fresh documentation address, so no test inherits another's allowance. */
const nextAddress = () => `203.0.113.${++lastOctet}`;

function authorize(address: string | null, userAgent = "example-agent/1.0") {
	return app.request(
		`${AUTHORIZE}?client_id=client-1&state=private-state&code_challenge=private-challenge`,
		{
			headers: {
				"user-agent": userAgent,
				...(address ? { "x-vercel-forwarded-for": address } : {}),
			},
		},
	);
}

/** Let the work left behind by answered requests finish. */
const settled = () => Promise.all(mocks.background.splice(0));

beforeEach(() => {
	vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://app.example.com");
	vi.clearAllMocks();
	mocks.background.length = 0;
	mocks.allowance = undefined;
	mocks.realBackground = false;
	mocks.authHandler.mockImplementation(
		async () =>
			new Response(null, {
				status: 302,
				headers: { location: REFUSED_LOCATION },
			}),
	);
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
});

describe("a refused authorization at the API", () => {
	it("is recorded with the client address and answered unchanged", async () => {
		const address = nextAddress();

		const response = await authorize(address);
		await settled();

		expect(response.status).toBe(302);
		expect(response.headers.get("location")).toBe(REFUSED_LOCATION);
		expect(mocks.recordAudit).toHaveBeenCalledExactlyOnceWith({
			action: "account.oauth.authorization_refused",
			category: "account",
			actor: { type: "system" },
			organizationId: null,
			resource: { type: "oauth_client", id: "client-1", name: null },
			outcome: "failure",
			severity: "warning",
			metadata: { parameter: "client_id", reason: "invalid_client" },
			ipAddress: address,
			userAgent: "example-agent/1.0",
			requestId: null,
		});
	});

	it("records no more than the allowance for one address, and keeps answering", async () => {
		const address = nextAddress();
		const requests = ALLOWANCE + 5;
		expect(requests).toBeLessThan(
			AUTH_RATE_LIMITS["/oauth2/authorize"].limit,
		);

		for (let i = 0; i < requests; i++) {
			expect((await authorize(address)).status).toBe(302);
		}
		await settled();
		expect(mocks.recordAudit).toHaveBeenCalledTimes(ALLOWANCE);

		await authorize(nextAddress());
		await settled();
		expect(mocks.recordAudit).toHaveBeenCalledTimes(ALLOWANCE + 1);
	});

	it("gives callers without a valid address one allowance, whatever headers they send", async () => {
		const addresses = [
			null,
			"unknown",
			"not-an-address",
			"203.0.113.250:443",
			"fe80::1%example-zone",
		];
		for (let i = 0; i < ALLOWANCE + 5; i++) {
			await authorize(
				addresses[i % addresses.length],
				`example-agent/${i}`,
			);
		}
		await settled();

		expect(mocks.recordAudit).toHaveBeenCalledTimes(ALLOWANCE);
		for (const [row] of mocks.recordAudit.mock.calls) {
			expect(row.ipAddress).toBe("unknown");
		}
	});

	it.each([
		[
			"2001:db8::1",
			["2001:db8::1", "2001:0db8::1", "2001:DB8:0:0:0:0:0:1"],
		],
		[
			"203.0.113.251",
			["203.0.113.251", "::ffff:203.0.113.251", "::ffff:cb00:71fb"],
		],
	])("counts every spelling of %s as one address", async (address, sent) => {
		for (let i = 0; i < ALLOWANCE + 5; i++) {
			await authorize(sent[i % sent.length]);
		}
		await settled();

		expect(mocks.recordAudit).toHaveBeenCalledTimes(ALLOWANCE);
		for (const [row] of mocks.recordAudit.mock.calls) {
			expect(row.ipAddress).toBe(address);
		}
	});

	it("is recorded from Fabric's own decision when the answer goes to the client", async () => {
		mocks.authHandler.mockImplementation(async (request) => {
			markAuthorizationRefused(request, "access_denied");
			return new Response(null, {
				status: 302,
				headers: {
					location:
						"https://agent.example.com/callback?error=private_error&code=private-code",
				},
			});
		});

		await authorize(nextAddress());
		await settled();

		expect(mocks.recordAudit).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				metadata: { parameter: null, reason: "access_denied" },
			}),
		);
	});

	it("is answered while its body is still being sent, and stops reading it", async () => {
		vi.useFakeTimers();
		mocks.authHandler.mockImplementation(
			async () =>
				new Response(new ReadableStream({ type: "bytes" }), {
					status: 400,
					headers: { "content-type": "application/json" },
				}),
		);

		const response = await authorize(nextAddress());

		expect(response.status).toBe(400);
		expect(mocks.background).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(999);
		expect(mocks.recordAudit).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		await settled();
		expect(mocks.recordAudit).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				metadata: { parameter: null, reason: "unspecified" },
			}),
		);
	});

	it("is answered at once and not recorded when the limiter reports a timeout as allowed", async () => {
		vi.useFakeTimers();
		mocks.allowance = () =>
			new Promise((resolve) => {
				setTimeout(() => resolve({ allowed: true }), 5_000);
			});

		const response = await authorize(nextAddress());

		expect(response.status).toBe(302);
		expect(mocks.background).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1_000);
		await settled();
		await vi.advanceTimersByTimeAsync(5_000);
		expect(mocks.recordAudit).not.toHaveBeenCalled();
	});

	it("does not wait for an upload the provider did not read", async () => {
		let upload: ReadableStreamDefaultController<Uint8Array> | undefined;
		mocks.authHandler.mockImplementation(async () =>
			Response.json({ error: "invalid_request" }, { status: 400 }),
		);

		const response = await app.request(
			new Request(AUTHORIZE, {
				method: "POST",
				headers: {
					"content-type": "application/x-www-form-urlencoded",
					"x-vercel-forwarded-for": nextAddress(),
				},
				body: new ReadableStream<Uint8Array>({
					start(controller) {
						upload = controller;
						controller.enqueue(
							new TextEncoder().encode("client_id=client-2"),
						);
					},
				}),
				duplex: "half",
			} as RequestInit),
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: "invalid_request" });
		await settled();
		expect(mocks.recordAudit).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				resource: { type: "oauth_client", id: null, name: null },
				metadata: { parameter: null, reason: "invalid_request" },
			}),
		);
		upload?.close();
	});

	it("hands the provider the request as it arrived, body unread", async () => {
		const request = new Request(AUTHORIZE, {
			method: "POST",
			headers: {
				"content-type": "application/x-www-form-urlencoded",
				"x-vercel-forwarded-for": nextAddress(),
			},
			body: "client_id=client-2",
		});
		const clone = vi.spyOn(request, "clone");

		await app.request(request);

		expect(mocks.authHandler.mock.calls[0][0]).toBe(request);
		expect(request.bodyUsed).toBe(false);
		expect(clone).not.toHaveBeenCalled();
	});

	it("is answered unchanged when the audit write throws", async () => {
		mocks.recordAudit.mockImplementationOnce(() => {
			throw new Error("audit unavailable");
		});

		const response = await authorize(nextAddress());
		await settled();

		expect(mocks.recordAudit).toHaveBeenCalledTimes(1);
		expect(response.status).toBe(302);
		expect(response.headers.get("location")).toBe(REFUSED_LOCATION);
	});

	it("is answered unchanged, with no rejection left unhandled, when the write throws in the real background helper", async () => {
		mocks.realBackground = true;
		const failure = new Error("audit unavailable");
		mocks.recordAudit.mockImplementationOnce(() => {
			throw failure;
		});
		const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
		const unhandled = vi.fn();
		process.on("unhandledRejection", unhandled);

		const response = await authorize(nextAddress());
		await vi.waitFor(() => expect(mocks.recordAudit).toHaveBeenCalled());
		// A rejection nothing handles is reported before the next macrotask.
		await new Promise(setImmediate);
		process.off("unhandledRejection", unhandled);

		expect(unhandled).not.toHaveBeenCalled();
		expect(warn).toHaveBeenCalledWith(
			"background continuation failed",
			failure,
		);
		expect(response.status).toBe(302);
		expect(response.headers.get("location")).toBe(REFUSED_LOCATION);
		warn.mockRestore();
	});

	it.each([
		["GET", "/callback/example"],
		["GET", "/oauth2/authorize/"],
		["GET", "/example/oauth2/authorize"],
		["HEAD", "/oauth2/authorize"],
		["GET", "/oauth2/register"],
		["POST", "/oauth2/register/"],
	])("is not looked for in the answer to %s %s", async (method, path) => {
		await app.request(`https://app.example.com/api/auth${path}`, {
			method,
			headers: { "x-vercel-forwarded-for": nextAddress() },
		});

		expect(mocks.authHandler).toHaveBeenCalledTimes(1);
		expect(mocks.background).toHaveLength(0);
	});
});

describe("a refused registration at the API", () => {
	const registration = (address: string) =>
		new Request("https://app.example.com/api/auth/oauth2/register", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-vercel-forwarded-for": address,
			},
			body: "{}",
		});

	beforeEach(() => {
		mocks.authHandler.mockImplementation(async () =>
			Response.json(
				{ error: "invalid_signature", detail: "private-detail" },
				{ status: 400 },
			),
		);
	});

	it("leaves one row for each request the rate limit lets through", async () => {
		const { limit } = AUTH_RATE_LIMITS["/oauth2/register"];
		const address = nextAddress();

		for (let i = 0; i < limit + 3; i++) {
			const response = await app.request(registration(address));
			expect(response.status).toBe(i < limit ? 400 : 429);
		}
		await settled();

		expect(mocks.recordAudit).toHaveBeenCalledTimes(limit);
		expect(mocks.recordAudit).toHaveBeenLastCalledWith({
			action: "account.oauth.client_registration_refused",
			category: "account",
			actor: { type: "system" },
			organizationId: null,
			resource: { type: "oauth_client", id: null, name: null },
			outcome: "failure",
			severity: "warning",
			metadata: { reason: "invalid_signature" },
			ipAddress: address,
			userAgent: null,
			requestId: null,
		});
	});

	it("leaves the success row alone when a later hook replaces the answer", async () => {
		mocks.authHandler.mockImplementation(async (request) => {
			auditOAuthRegistration({
				path: "/oauth2/register",
				request,
				context: { returned: { client_id: "client-1" } },
			});
			return Response.json({ error: "invalid_scope" }, { status: 400 });
		});

		await app.request(registration(nextAddress()));
		await settled();

		expect(mocks.recordAudit).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				action: "account.oauth.client_registered",
			}),
		);
	});
});
