/**
 * Registration and refused authorizations through Better Auth's real request
 * cycle: which hook sees a registration, and what answer a refusal produces.
 * A provider upgrade that signals either differently fails here.
 */

import { recordAudit } from "@repo/database";
import { logger } from "@repo/logs";
import {
	OAUTH_DISPLAYED_BINDING_FIELD,
	OAUTH_DISPLAYED_ORGANIZATION_FIELD,
} from "@repo/utils/oauth-project-resource";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	recordOAuthAuthorizationRefused,
	recordOAuthRegistrationRefused,
} from "../oauth-audit";
import {
	readAuthorizeRefusal,
	readRegistrationRefusal,
} from "../oauth-refusal";
import {
	ORGANIZATION_ID,
	oauthFixtures,
	resetOAuthFixtures,
} from "./support/oauth-database-mock";
import {
	APP_URL,
	authorizeUrl,
	boot,
	type Harness,
	REDIRECT_URI,
	register,
} from "./support/oauth-flow-harness";

vi.mock("@repo/database", async () =>
	(await import("./support/oauth-database-mock")).createDatabaseMock(),
);

beforeEach(() => {
	// The address the harness mounts the provider at.
	vi.stubEnv("NEXT_PUBLIC_SITE_URL", APP_URL);
	resetOAuthFixtures();
	vi.mocked(recordAudit).mockClear();
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.useRealTimers();
});

function registerRaw(
	call: Harness["call"],
	body: string,
	contentType = "application/json",
) {
	return call("/oauth2/register", {
		method: "POST",
		headers: { "content-type": contentType, cookie: "" },
		body,
	});
}

describe("a registration through the provider", () => {
	it("records the client that was created", async () => {
		const ctx = await boot();

		const { response, body } = await register(ctx.call);

		expect(response.status).toBe(201);
		expect(recordAudit).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				action: "account.oauth.client_registered",
				actor: { type: "system" },
				organizationId: null,
				resource: {
					type: "oauth_client",
					id: body.client_id,
					name: "Example Agent",
				},
				metadata: {
					clientType: "native",
					scopes: expect.arrayContaining(["mcp:read"]),
					redirectUriHosts: ["127.0.0.1:49152"],
				},
			}),
		);
	});

	it("is known to have succeeded, whatever answer the request ends with", async () => {
		const ctx = await boot();
		const request = new Request(`${APP_URL}/api/auth/oauth2/register`, {
			method: "POST",
			headers: { "content-type": "application/json", origin: APP_URL },
			body: JSON.stringify({ redirect_uris: [REDIRECT_URI] }),
		});
		expect((await ctx.auth.handler(request)).status).toBe(201);

		recordOAuthRegistrationRefused("invalid_request", request);

		expect(recordAudit).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				action: "account.oauth.client_registered",
			}),
		);
	});

	const valid = { redirect_uris: [REDIRECT_URI] };

	it.each([
		[
			"the registration policy",
			{ redirect_uris: ["http://agent.example.com/callback"] },
			"invalid_redirect_uri",
		],
		[
			"the endpoint",
			{ ...valid, scope: "example:unknown" },
			"invalid_scope",
		],
		[
			"the endpoint's own validation",
			{ ...valid, subject_type: "example" },
			"invalid_client_metadata",
		],
		// The next two are refused before the policy and before the endpoint.
		[
			"the DPoP policy",
			{ ...valid, oauth_query: "dpop_jkt=example" },
			"invalid_request",
		],
		[
			"the provider's signature check",
			{ ...valid, oauth_query: "client_id=client-1&sig=example" },
			"invalid_signature",
		],
	])(
		"is read as refused by %s, with no row from the hooks",
		async (_by, body, reason) => {
			const ctx = await boot();

			const response = await registerRaw(ctx.call, JSON.stringify(body));

			expect(response.status).toBe(400);
			expect(await readRegistrationRefusal(response)).toBe(reason);
			expect(recordAudit).not.toHaveBeenCalled();
		},
	);

	it.each([
		["a created client", JSON.stringify(valid), "application/json", 201],
		["a body that is not JSON", "{", "application/json", 400],
		["another media type", "a=b", "application/x-www-form-urlencoded", 415],
	])("is not read as refused for %s", async (_case, body, type, status) => {
		const ctx = await boot();

		const response = await registerRaw(ctx.call, body, type);

		expect(response.status).toBe(status);
		expect(await readRegistrationRefusal(response)).toBeNull();
	});

	it("is read as refused without a code when the answer names none", async () => {
		expect(
			await readRegistrationRefusal(
				Response.json({ code: "INVALID_ORIGIN" }, { status: 403 }),
			),
		).toBe("unspecified");
	});

	it.each([404, 429, 500])(
		"is not read as refused for a %d",
		async (status) => {
			expect(
				await readRegistrationRefusal(
					Response.json({ error: "server_error" }, { status }),
				),
			).toBeNull();
		},
	);

	it("still registers the client when the audit write throws", async () => {
		const ctx = await boot();
		vi.mocked(recordAudit).mockImplementationOnce(() => {
			throw new Error("audit unavailable");
		});

		const { response, body } = await register(ctx.call);

		expect(recordAudit).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				action: "account.oauth.client_registered",
			}),
		);
		expect(vi.mocked(recordAudit).mock.results[0]?.type).toBe("throw");
		expect(response.status).toBe(201);
		expect(body.client_id).toEqual(expect.any(String));
	});
});

/**
 * The answer to an authorize request with `changes` applied: null removes a
 * parameter, and a list sends it repeatedly.
 */
async function answer(
	ctx: Harness,
	clientId: string,
	changes: Record<string, string | string[] | null> = {},
	headers: Record<string, string> = {},
	method: "GET" | "POST" = "GET",
) {
	const [path, query] = (await authorizeUrl(clientId)).split("?");
	const parameters = new URLSearchParams(query);
	for (const [name, value] of Object.entries(changes)) {
		parameters.delete(name);
		for (const entry of [value ?? []].flat()) {
			parameters.append(name, entry);
		}
	}
	const isForm = method === "POST";
	const request = new Request(
		`${APP_URL}/api/auth${path}${isForm ? "" : `?${parameters}`}`,
		{
			method,
			redirect: "manual",
			headers: {
				origin: APP_URL,
				cookie: ctx.cookie,
				accept: "text/html",
				...(isForm
					? { "content-type": "application/x-www-form-urlencoded" }
					: {}),
				...headers,
			},
			...(isForm ? { body: parameters.toString() } : {}),
		},
	);
	const response: Response = await ctx.auth.handler(request);
	const refusal = await readAuthorizeRefusal(request, response);
	return { request, response, refusal };
}

/** Register a client for one redirect URI. */
async function registered(ctx: Harness, redirectUri: string) {
	const response = await registerRaw(
		ctx.call,
		JSON.stringify({
			redirect_uris: [redirectUri],
			application_type: "native",
		}),
	);
	expect(response.status).toBe(201);
	return ((await response.json()) as { client_id: string }).client_id;
}

/** Where an answer sends the caller, as a redirect or as JSON. */
async function targetOf(response: Response): Promise<URL> {
	const location =
		response.headers.get("location") ??
		((await response.json()) as { url: string }).url;
	return new URL(location, APP_URL);
}

const JSON_ANSWER = { accept: "application/json" };
const PROJECT = `${APP_URL}/api/mcp-gateway/projects/project-example-one`;

describe("a request the origin check refuses, naming no OAuth error", () => {
	const origin = "https://other.example.com";

	it("is read as refused at the authorization endpoint", async () => {
		const ctx = await boot({ originCheck: true });
		const { body: client } = await register(ctx.call);

		const { response, refusal } = await answer(
			ctx,
			client.client_id,
			{},
			{ origin },
			"POST",
		);

		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ code: "INVALID_ORIGIN" });
		expect(refusal).toEqual({
			clientId: null,
			parameter: null,
			reason: "unspecified",
		});
	});

	it("is read the same way at the registration endpoint", async () => {
		const ctx = await boot({ originCheck: true });

		const response = await ctx.call("/oauth2/register", {
			method: "POST",
			headers: { "content-type": "application/json", origin },
			body: JSON.stringify({ redirect_uris: [REDIRECT_URI] }),
		});

		expect(response.status).toBe(403);
		expect(await readRegistrationRefusal(response)).toBe("unspecified");
	});
});

describe("an authorization request the provider answers", () => {
	it.each([
		[
			"an unregistered redirect URI",
			{ redirect_uri: "https://other.example.com/callback" },
			"redirect_uri",
			"invalid_redirect",
		],
		[
			"an unsupported prompt",
			{ prompt: "select_account" },
			"prompt",
			"unsupported_prompt_select_account",
		],
		[
			// The description quotes the value, which is not what is recorded.
			"a prompt that names another parameter, without a valid redirect URI",
			{
				prompt: "scope",
				redirect_uri: "https://other.example.com/callback",
			},
			"prompt",
			"invalid_request",
		],
		[
			// Answered by the plugin's onRequest, before any hook runs.
			"a DPoP binding",
			{ dpop_jkt: "example" },
			"dpop",
			"invalid_request",
		],
		[
			// Thrown by the global before hook, so the after hook never runs.
			"a malformed project resource",
			{ resource: `${APP_URL}/api/mcp-gateway/projects/` },
			"resource",
			"invalid_target",
		],
	])("reads the refusal of %s", async (_case, changes, parameter, reason) => {
		const ctx = await boot();
		const { body: client } = await register(ctx.call);

		const expected = { clientId: client.client_id, parameter, reason };
		expect((await answer(ctx, client.client_id, changes)).refusal).toEqual(
			expected,
		);
		// A caller that asks for JSON gets the same refusal without a redirect.
		const json = await answer(ctx, client.client_id, changes, JSON_ANSWER);
		expect(json.response.headers.get("location")).toBeNull();
		expect(json.refusal).toEqual(expected);
	});

	it("bounds the client id, which need not be registered", async () => {
		const ctx = await boot();

		const { refusal } = await answer(ctx, `\u0000${"c".repeat(300)}`);

		expect(refusal).toEqual({
			clientId: "c".repeat(255),
			parameter: "client_id",
			reason: "invalid_client",
		});
	});

	it("names no client when the query repeats it, since the provider uses neither", async () => {
		const ctx = await boot();
		const { body: client } = await register(ctx.call);

		const { refusal } = await answer(ctx, client.client_id, {
			client_id: ["client-other", client.client_id],
		});

		expect(refusal).toEqual({
			clientId: null,
			parameter: "client_id",
			reason: "invalid_request",
		});
	});

	it("names no client for a form POST, whose last repeated value is the one used", async () => {
		const ctx = await boot();
		const { body: client } = await register(ctx.call);

		const { refusal } = await answer(
			ctx,
			client.client_id,
			{
				client_id: ["client-other", client.client_id],
				redirect_uri: "https://other.example.com/callback",
			},
			{},
			"POST",
		);

		expect(refusal).toEqual({
			clientId: null,
			parameter: "redirect_uri",
			reason: "invalid_redirect",
		});
	});

	it("does not take a sign-in page for a refusal, whatever the request carried", async () => {
		const ctx = await boot();
		const { body: client } = await register(ctx.call);

		const { response, refusal } = await answer(
			ctx,
			client.client_id,
			{ error: "invalid_scope" },
			{ cookie: "" },
		);

		expect(response.headers.get("location")).toMatch(/^\/auth\/login\?/);
		expect(response.headers.get("location")).toContain(
			"error=invalid_scope",
		);
		expect(refusal).toBeNull();
	});

	it.each([
		["a trailing slash", "GET", "/oauth2/authorize/"],
		["a method the endpoint does not serve", "PUT", "/oauth2/authorize"],
	])("is not a refusal for %s", async (_case, method, path) => {
		const ctx = await boot();
		const request = new Request(`${APP_URL}/api/auth${path}`, { method });

		const response = await ctx.auth.handler(request);

		expect(response.status).toBe(404);
		expect(await readAuthorizeRefusal(request, response)).toBeNull();
	});
});

/**
 * What a redirect URI registers in its own query has no say in whether its
 * authorization is recorded, or in what is recorded.
 */
describe("an answer sent to a redirect URI with a query of its own", () => {
	const OWN = [
		"code=private-code",
		"error=invalid_scope",
		"error_description=scope+private-description",
		"state=private-state",
		"iss=private-iss",
	];
	const CALLBACK = "https://agent.example.com/callback";
	const callbacks = [
		CALLBACK,
		`${CALLBACK}?error=private_error&code=private-code`,
		`${CALLBACK}?code=private-code&error=private_query&error_description=scope&code=private-other`,
		// Each of the five in every position.
		...OWN.map(
			(_, i) =>
				`${CALLBACK}?${[...OWN.slice(i), ...OWN.slice(0, i)].join("&")}`,
		),
		// The server's own error page, as a client may register it.
		`${APP_URL}/api/auth/error`,
		`${APP_URL}/api/auth/error?error=invalid_scope&error_description=scope+private-description`,
		`${APP_URL}/api/auth/error?error_description=scope+private-description&error=invalid_scope`,
	];

	/** Everything recording this refusal stores or logs, as text. */
	function recorded(
		refusal: Parameters<typeof recordOAuthAuthorizationRefused>[0],
		request: Request,
	): string {
		const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
		vi.mocked(recordAudit).mockClear();
		recordOAuthAuthorizationRefused(refusal, request);
		expect(recordAudit).toHaveBeenCalledOnce();
		expect(warn).toHaveBeenCalledOnce();
		const text = JSON.stringify([
			vi.mocked(recordAudit).mock.calls,
			warn.mock.calls,
		]);
		warn.mockRestore();
		return text;
	}

	it.each(callbacks)(
		"is recorded when Fabric refuses the project: %s",
		async (redirectUri) => {
			oauthFixtures.readableProjects.clear();
			const ctx = await boot();
			const clientId = await registered(ctx, redirectUri);

			for (const [method, headers] of [
				["GET", {}],
				["GET", JSON_ANSWER],
				["POST", {}],
			] as const) {
				const { request, response, refusal } = await answer(
					ctx,
					clientId,
					{ redirect_uri: redirectUri, resource: PROJECT },
					headers,
					method,
				);

				expect(response.status).toBe(
					headers === JSON_ANSWER ? 403 : 302,
				);
				expect(refusal).toEqual({
					clientId: method === "GET" ? clientId : null,
					parameter: null,
					reason: "access_denied",
				});
				expect(refusal && recorded(refusal, request)).not.toMatch(
					/private|scope/,
				);
			}
		},
	);

	it.each(callbacks)(
		"is not recorded when a code is issued: %s",
		async (redirectUri) => {
			const ctx = await boot();
			const clientId = await registered(ctx, redirectUri);
			const changes = {
				redirect_uri: redirectUri,
				scope: "mcp:read",
			};
			const page = await answer(ctx, clientId, changes);
			const consent = await ctx.call("/oauth2/consent", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					accept: true,
					oauth_query: page.response.headers
						.get("location")
						?.split("?")[1],
					[OAUTH_DISPLAYED_BINDING_FIELD]: null,
					[OAUTH_DISPLAYED_ORGANIZATION_FIELD]: ORGANIZATION_ID,
				}),
			});
			expect(consent.status).toBe(200);

			for (const headers of [{}, JSON_ANSWER]) {
				const { response, refusal } = await answer(
					ctx,
					clientId,
					changes,
					headers,
				);

				expect(
					(await targetOf(response)).searchParams.getAll("code"),
				).toEqual([expect.stringMatching(/^[A-Za-z0-9]{32}$/)]);
				expect(refusal).toBeNull();
			}
		},
	);

	it.each([
		["an unknown scope", { scope: "example:unknown" }],
		// Delivered in the fragment, after a query that is all the client's.
		["an unsupported response type", { response_type: "token" }],
		[
			"a missing challenge",
			{ code_challenge: null, code_challenge_method: null },
		],
		["an unknown resource", { resource: "https://other.example.com/api" }],
		["a prompt the session cannot meet", { prompt: "none" }],
	])(
		"is not recorded when the provider refuses %s",
		async (_case, changes) => {
			const ctx = await boot();
			for (const redirectUri of callbacks) {
				const clientId = await registered(ctx, redirectUri);

				for (const headers of [{}, JSON_ANSWER]) {
					const { response, refusal } = await answer(
						ctx,
						clientId,
						{ ...changes, redirect_uri: redirectUri },
						headers,
					);

					const target = await targetOf(response);
					expect(target.href).toContain(redirectUri);
					expect(target.search + target.hash).toMatch(
						/[#&?]error=[a-z_]+&error_description=.*&iss=/,
					);
					expect(refusal).toBeNull();
				}
			}
		},
	);
});

describe("an answer read on its own", () => {
	const request = new Request(
		`${APP_URL}/api/auth/oauth2/authorize?client_id=client-1`,
	);
	const read = (response: Response, method = "GET") =>
		readAuthorizeRefusal(new Request(request, { method }), response);

	it.each([404, 429, 500, 503])(
		"is not a refusal for a %d",
		async (status) => {
			expect(
				await read(
					Response.json({ error: "server_error" }, { status }),
				),
			).toBeNull();
		},
	);

	it("names no client from the query of a form POST, which the provider ignores", async () => {
		expect(
			await read(
				Response.json({ error: "invalid_target" }, { status: 400 }),
				"POST",
			),
		).toEqual({
			clientId: null,
			parameter: "resource",
			reason: "invalid_target",
		});
	});

	const json = (body: unknown, status: number) => () =>
		Response.json(body, { status });

	it.each([
		[
			"an origin check's answer",
			json({ code: "INVALID_ORIGIN" }, 403),
			"unspecified",
		],
		[
			"a validation failure",
			json({ code: "VALIDATION_ERROR" }, 400),
			"unspecified",
		],
		[
			"an OAuth error beside the router's code",
			json({ code: "BAD_REQUEST", error: "invalid_request" }, 400),
			"invalid_request",
		],
		[
			"a body that is not JSON",
			json({ code: "BAD_REQUEST" }, 400),
			undefined,
		],
		[
			"an unsupported media type",
			json({ code: "UNSUPPORTED_MEDIA_TYPE" }, 415),
			undefined,
		],
		["a missing route", json({ code: "NOT_FOUND" }, 404), undefined],
		["a rate limit", json({ code: "TOO_MANY" }, 429), undefined],
		[
			"an answer that is not JSON",
			() => new Response("Forbidden", { status: 403 }),
			undefined,
		],
	])("is read alike by both endpoints: %s", async (_case, make, reason) => {
		expect((await read(make()))?.reason).toBe(reason);
		expect((await readRegistrationRefusal(make())) ?? undefined).toBe(
			reason,
		);
	});

	it("records one fixed reason for a code that is not listed", async () => {
		const unlisted = { error: "private_code", error_description: "other" };
		const unspecified = {
			clientId: "client-1",
			parameter: null,
			reason: "unspecified",
		};

		expect(await read(Response.json(unlisted, { status: 400 }))).toEqual(
			unspecified,
		);
		expect(
			await read(
				new Response(null, {
					status: 302,
					headers: {
						location: `${APP_URL}/api/auth/error?${new URLSearchParams(unlisted)}`,
					},
				}),
			),
		).toEqual(unspecified);
		expect(
			await readRegistrationRefusal(
				Response.json(unlisted, { status: 400 }),
			),
		).toBe("unspecified");
	});

	const redirectTo = (location: string) =>
		read(new Response(null, { status: 302, headers: { location } }));
	const ERROR_PAGE = `${APP_URL}/api/auth/error`;

	it("names a parameter only where the description opens with it", async () => {
		const described = (text: string) =>
			redirectTo(
				`${ERROR_PAGE}?error=invalid_request&error_description=${text}`,
			);

		expect((await described("scope+is+required"))?.parameter).toBe("scope");
		expect(await described("Refused+value:+scope")).toMatchObject({
			parameter: null,
			reason: "invalid_request",
		});
	});

	it.each([
		"http://localhost:3001/api/auth/error?error=invalid_scope&error_description=own",
		`${ERROR_PAGE}s?error=invalid_scope&error_description=own`,
		`${ERROR_PAGE}?error=invalid_scope&error_description=own#added`,
		`${ERROR_PAGE}?error=invalid_scope&error_description=own&code=issued`,
		`${ERROR_PAGE}?error=invalid_scope&code=issued`,
		`${ERROR_PAGE}?code=issued&error_description=own`,
		`${ERROR_PAGE}?error=invalid_scope`,
		ERROR_PAGE,
	])("is not the provider's own error page: %s", async (location) => {
		expect(await redirectTo(location)).toBeNull();
	});

	/** A refusal whose JSON is exactly `length` bytes. */
	function refusalOf(length: number) {
		const head = '{"error":"invalid_scope","error_description":"';
		const tail = '"}';
		return new Response(
			head + "x".repeat(length - head.length - tail.length) + tail,
			{ status: 400, headers: { "content-type": "application/json" } },
		);
	}

	it.each([
		["of 64 KiB", 65_536, "invalid_scope"],
		["one byte longer than 64 KiB", 65_537, "unspecified"],
	])("reads the code of an answer %s: %i", async (_case, length, reason) => {
		expect((await read(refusalOf(length)))?.reason).toBe(reason);
		expect(await readRegistrationRefusal(refusalOf(length))).toBe(reason);
	});

	it("takes no more than 64 KiB and a byte of one very large chunk", async () => {
		const taken: number[] = [];
		const original = ReadableStreamBYOBReader.prototype.read;
		const spy = vi
			.spyOn(ReadableStreamBYOBReader.prototype, "read")
			.mockImplementation(async function (
				this: ReadableStreamBYOBReader,
				view,
			) {
				const result = await original.call(this, view);
				taken.push(result.value?.byteLength ?? 0);
				return result as never;
			});
		const response = refusalOf(1024 * 1024);

		const refusal = await read(response);
		spy.mockRestore();

		expect(refusal?.reason).toBe("unspecified");
		expect(taken).toEqual([65_537]);
		expect(await response.text()).toHaveLength(1024 * 1024);
	});

	/** A JSON answer from `source`; `sent` says what was asked of it. */
	function streamed(
		status: number,
		pull: (
			controller: {
				enqueue(chunk: Uint8Array): void;
				close(): void;
				error(reason: Error): void;
			},
			pulls: number,
		) => void | Promise<void>,
		type?: "bytes",
	) {
		const sent = { chunks: 0, cancelled: false };
		const source = {
			type,
			pull(controller: Parameters<typeof pull>[0]) {
				sent.chunks += 1;
				return pull(controller, sent.chunks);
			},
			cancel() {
				sent.cancelled = true;
			},
		};
		const response = new Response(
			new ReadableStream(source as UnderlyingDefaultSource<Uint8Array>),
			{ status, headers: { "content-type": "application/json" } },
		);
		return { response, sent };
	}

	describe("with a body that does not end", () => {
		const CHUNK = 16 * 1024;

		const endless = (status: number) =>
			streamed(
				status,
				(controller, pulls) => {
					if (pulls > 100) {
						// Fail, rather than hang, a reader without a limit.
						controller.error(new Error("read too far"));
						return;
					}
					controller.enqueue(new Uint8Array(CHUNK).fill(0x20));
				},
				"bytes",
			);
		const silent = (status: number) =>
			streamed(status, () => new Promise(() => undefined), "bytes");

		it.each([
			["a refusal", 400, "unspecified"],
			["any other answer", 200, undefined],
		])("stops at a size for %s", async (_case, status, reason) => {
			const { response, sent } = endless(status);

			expect((await read(response))?.reason).toBe(reason);

			expect(sent.chunks).toBeLessThan(10);
			// The client still gets its answer, from the start.
			const client = response.body?.getReader();
			expect((await client?.read())?.value).toHaveLength(CHUNK);
			// It is the only reader left, so nothing is kept for another.
			client?.cancel().catch(() => undefined);
			await new Promise(setImmediate);
			expect(sent.cancelled).toBe(true);
		});

		it.each([
			["a refusal", 400, "unspecified"],
			["any other answer", 200, undefined],
		])("stops after a second for %s", async (_case, status, reason) => {
			vi.useFakeTimers();
			const settled = vi.fn();
			read(silent(status).response).then((refusal) =>
				settled(refusal?.reason),
			);

			await vi.advanceTimersByTimeAsync(999);
			expect(settled).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1);
			expect(settled).toHaveBeenCalledExactlyOnceWith(reason);
			expect(vi.getTimerCount()).toBe(0);
		});

		// Reads answered in microtasks never let the timer run.
		it("stops after a second by the clock when the timer cannot run", async () => {
			let elapsed = 0;
			const clock = vi
				.spyOn(performance, "now")
				.mockImplementation(() => elapsed);
			const { response, sent } = streamed(
				400,
				(controller, pulls) => {
					elapsed += 100;
					if (pulls < 50) {
						controller.enqueue(new TextEncoder().encode(" "));
						return;
					}
					controller.enqueue(
						new TextEncoder().encode('{"error":"invalid_scope"}'),
					);
					controller.close();
				},
				"bytes",
			);

			const refusal = await read(response);
			clock.mockRestore();

			expect(refusal?.reason).toBe("unspecified");
			expect(sent.chunks).toBeLessThan(15);
		});

		it("does the same for a registration", async () => {
			const { response, sent } = endless(400);

			expect(await readRegistrationRefusal(response)).toBe("unspecified");
			expect(sent.chunks).toBeLessThan(10);
		});
	});

	// Only a byte stream is bounded by the reader's buffer: any other can hand
	// over empty chunks for ever, or one of any size.
	it("does not read a stream that is not a byte stream", async () => {
		const { response, sent } = streamed(400, (controller, pulls) => {
			if (pulls > 1000) {
				controller.error(new Error("read too far"));
				return;
			}
			controller.enqueue(new Uint8Array(0));
		});

		expect((await read(response))?.reason).toBe("unspecified");

		expect(sent.chunks).toBeLessThan(3);
		// The copy is gone, so the client's cancel reaches the source.
		response.body?.cancel().catch(() => undefined);
		await new Promise(setImmediate);
		expect(sent.cancelled).toBe(true);
	});

	it("takes no copy of an answer it does not read", async () => {
		const redirect = new Response("{}", {
			status: 302,
			headers: {
				location: "https://agent.example.com/callback?code=issued",
				"content-type": "application/json",
			},
		});
		const created = Response.json({ client_id: "c" }, { status: 201 });
		const copies = [redirect, created].map((answer) =>
			vi.spyOn(answer, "clone"),
		);

		expect(await read(redirect)).toBeNull();
		expect(await readRegistrationRefusal(created)).toBeNull();

		for (const copy of copies) {
			expect(copy).not.toHaveBeenCalled();
		}
	});
});
