/**
 * Proves the interceptor hook choice, end to end, through the REAL
 * `@orpc/server` `RPCHandler` — not a re-implementation of its internals.
 *
 * Two things under test: that `interceptors` (not `clientInterceptors`) sees
 * an input-decode failure (malformed body → BAD_REQUEST, thrown before any
 * procedure runs), and that classification is read from the FINAL response
 * status via `rootInterceptors`, not guessed from the raw thrown error's
 * type — a procedure that itself raises a raw `SyntaxError` must log as a
 * 500, the same as any other procedure bug, not as a 400. A throwaway router
 * keeps this fast and decoupled from the production one.
 *
 * Run with:
 *   pnpm --filter @repo/api test orpc/__tests__/rpc-error-logging.test.ts
 */

import { OpenAPIHandler } from "@orpc/openapi/fetch";
import {
	type AnyRouter,
	lazy,
	ORPCError,
	os,
	setHiddenRouterContract,
} from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { ResponseHeadersPlugin } from "@orpc/server/plugins";
import { logger } from "@repo/logs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import {
	__resetAnonymous401BucketForTests,
	createRpcErrorCaptureInterceptor,
	createRpcErrorLoggingInterceptor,
	createRpcProcedureIndex,
	createRpcRouteTemplateCaptureInterceptor,
} from "../rpc-error-logging";

// Reporter/log-entry types derived from `@repo/logs`'s own `logger` rather
// than importing `consola` directly — this package does not depend on it,
// and importing it here would be a phantom dependency.
type Reporter = Parameters<typeof logger.addReporter>[0];
type LogEntry = Parameters<Reporter["log"]>[0];

// consola can default to a level below warn/error in this test environment
// (see packages/logs/__tests__/correlation-binding.test.ts for the same
// note) — raised for the duration of this file so every call reaches the
// reporter this suite attaches below.
const originalLevel = logger.level;
beforeAll(() => {
	logger.level = 5;
});
afterAll(() => {
	logger.level = originalLevel;
});

// Shaped like a base64url share token, which holds "-" and "_".
const PATH_TOKEN = "example-share_token-0123456789-ABCDEF";

const testRouter = {
	ping: os
		.input(z.object({ name: z.string() }))
		.handler(({ input }) => ({ ok: true, name: input.name })),
	boom: os.handler(() => {
		throw new Error("unexpected failure");
	}),
	forbidden: os.handler(() => {
		throw new ORPCError("FORBIDDEN", { message: "not a member" });
	}),
	unauthorized: os.handler(() => {
		throw new ORPCError("UNAUTHORIZED");
	}),
	openApiFailure: os
		.route({ method: "GET", path: "/widgets/{slug}" })
		.handler(() => {
			throw new Error("unexpected openapi failure");
		}),
	// Refused by middleware, as the public rate limit and the session check are.
	shareRateLimited: os
		.use(() => {
			throw new ORPCError("TOO_MANY_REQUESTS");
		})
		.route({ method: "GET", path: "/shares/{token}/rate-limited" })
		.handler(() => ({ ok: true })),
	shareUnauthorized: os
		.use(() => {
			throw new ORPCError("UNAUTHORIZED");
		})
		.route({ method: "GET", path: "/shares/{token}/unauthorized" })
		.handler(() => ({ ok: true })),
	shareForbidden: os
		.use(() => {
			throw new ORPCError("FORBIDDEN");
		})
		.route({ method: "GET", path: "/shares/{token}/forbidden" })
		.handler(() => ({ ok: true })),
	shareGrant: os
		.route({ method: "POST", path: "/shares/{token}/grant" })
		.input(z.object({ token: z.string() }))
		.handler(() => ({ ok: true })),
	// A procedure raising a raw SyntaxError itself (e.g. JSON.parse on stored
	// data) — `createProcedureClient` rethrows a non-ORPCError unchanged
	// (node_modules/@orpc/server/dist/shared/server.DEBcqOjg.mjs:104-109,
	// 147-148), so this is indistinguishable BY TYPE from a decode failure;
	// only the final status (500, since it is not the `decode_input` step)
	// tells the two apart.
	parsesStoredJson: os.handler(() => {
		JSON.parse("{not valid json");
		return { ok: true };
	}),
	// An AI SDK `APICallError`-shaped refusal: the provider rejected the key.
	providerKeyRefused: os.handler(() => {
		throw Object.assign(new Error("invalid x-api-key"), {
			statusCode: 401,
			url: "https://api.example.com/v1/messages?key=secret",
		});
	}),
	// A procedure that wraps the refusal into its own 500, copying its words.
	wrappedProviderRefusal: os.handler(() => {
		throw new ORPCError("INTERNAL_SERVER_ERROR", {
			message: "Failed to generate AI response: invalid x-api-key",
		});
	}),
};

/**
 * Wired as the RPC handler in `../handler.ts` is, plugin included: it hands
 * everything below the logging interceptor a copy of the context.
 */
function makeHandler(router: AnyRouter = testRouter) {
	const procedures = createRpcProcedureIndex();
	return new RPCHandler(router, {
		plugins: [new ResponseHeadersPlugin()],
		filter: procedures.filter,
		interceptors: [createRpcErrorCaptureInterceptor()],
		rootInterceptors: [
			createRpcErrorLoggingInterceptor({
				findProcedure: procedures.find,
			}),
		],
	});
}

/** Wired as the REST handler in `../handler.ts` is. */
function makeOpenApiHandler(router: AnyRouter = testRouter) {
	return new OpenAPIHandler(router, {
		plugins: [new ResponseHeadersPlugin()],
		interceptors: [createRpcErrorCaptureInterceptor()],
		clientInterceptors: [createRpcRouteTemplateCaptureInterceptor()],
		rootInterceptors: [createRpcErrorLoggingInterceptor()],
	});
}

/** Runs `fn` with a reporter attached, capturing every entry it sees, and
 *  removes the reporter afterward regardless of outcome. */
async function withCapturedLogs(
	fn: (entries: LogEntry[]) => Promise<void>,
): Promise<void> {
	const entries: LogEntry[] = [];
	const reporter: Reporter = {
		log: (entry) => entries.push(entry),
	};
	logger.addReporter(reporter);
	try {
		await fn(entries);
	} finally {
		logger.removeReporter(reporter);
	}
}

function fieldsOf(entry: LogEntry | undefined): Record<string, unknown> {
	const meta = entry?.args.find(
		(a) =>
			a &&
			typeof a === "object" &&
			!Array.isArray(a) &&
			!(a instanceof Error),
	);
	return (meta as Record<string, unknown>) ?? {};
}

function errorOf(entry: LogEntry | undefined): Error | undefined {
	return entry?.args.find((a) => a instanceof Error) as Error | undefined;
}

/** Every argument of every entry, with an Error's message and stack. */
function serialized(entries: LogEntry[]): string {
	return JSON.stringify(
		entries.map((entry) => entry.args),
		(_key, value) =>
			value instanceof Error
				? { message: value.message, stack: value.stack }
				: value,
	);
}

/** JSON body encoding a valid RPC input, matching StandardRPCSerializer's
 *  `{ json, meta }` envelope for a plain object with no special types. */
function rpcBody(input: unknown): string {
	return JSON.stringify({ json: input });
}

describe("createRpcErrorCaptureInterceptor + createRpcErrorLoggingInterceptor", () => {
	it("uses the matched OpenAPI route template rather than a raw path value", async () => {
		// Arrange
		const handler = makeOpenApiHandler();

		// Act
		await withCapturedLogs(async (entries) => {
			const { response } = await handler.handle(
				new Request("http://localhost/widgets/short-slug"),
				{ context: {} },
			);

			// Assert
			expect(response?.status).toBe(500);
			expect(fieldsOf(entries[0])).toMatchObject({
				procedure: "/widgets/{slug}",
			});
		});
	});

	it("bounds anonymous 401 logging before rpc.error is emitted", async () => {
		// Arrange
		__resetAnonymous401BucketForTests();
		const handler = makeHandler();
		const warn = vi.spyOn(logger, "warn").mockImplementation(() => logger);

		// Act
		try {
			for (let index = 0; index < 21; index++) {
				await handler.handle(
					new Request("http://localhost/unauthorized", {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: rpcBody(undefined),
					}),
					{ context: {} },
				);
			}

			// Assert
			expect(warn).toHaveBeenCalledTimes(20);
			expect(warn).toHaveBeenCalledWith(
				"rpc.error",
				expect.objectContaining({
					event: "rpc.error",
					procedure: "anonymous",
				}),
			);
		} finally {
			warn.mockRestore();
			__resetAnonymous401BucketForTests();
		}
	});
	it("logs exactly one warn line for a malformed request body (input-decode failure)", async () => {
		await withCapturedLogs(async (entries) => {
			const handler = makeHandler();
			const request = new Request("http://localhost/ping", {
				method: "POST",
				headers: { "content-type": "application/json" },
				// Invalid JSON — fails inside `toStandardBody`'s `JSON.parse`,
				// before the router ever touches an input schema.
				body: "{not valid json",
			});

			const { matched, response } = await handler.handle(request, {
				context: {},
			});

			expect(matched).toBe(true);
			expect(response?.status).toBe(400);
			const warns = entries.filter((e) => e.type === "warn");
			const errors = entries.filter((e) => e.type === "error");
			expect(warns).toHaveLength(1);
			expect(errors).toHaveLength(0);
			expect(fieldsOf(warns[0])).toMatchObject({
				event: "rpc.error",
				procedure: "ping",
				code: "BAD_REQUEST",
				status: 400,
			});
		});
	});

	it("logs exactly one error line, with the Error attached, for a 5xx procedure failure", async () => {
		await withCapturedLogs(async (entries) => {
			const handler = makeHandler();
			const request = new Request("http://localhost/boom", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: rpcBody(undefined),
			});

			const { matched, response } = await handler.handle(request, {
				context: {},
			});

			expect(matched).toBe(true);
			expect(response?.status).toBe(500);
			const warns = entries.filter((e) => e.type === "warn");
			const errors = entries.filter((e) => e.type === "error");
			expect(errors).toHaveLength(1);
			expect(warns).toHaveLength(0);
			expect(fieldsOf(errors[0])).toMatchObject({
				event: "rpc.error",
				procedure: "boom",
				code: "INTERNAL_SERVER_ERROR",
				status: 500,
			});
			const loggedError = errorOf(errors[0]);
			expect(loggedError).toBeInstanceOf(Error);
			expect(loggedError?.message).toBe("unexpected failure");
		});
	});

	it("answers a provider's refused credential as 412 with the reason, not a 500", async () => {
		await withCapturedLogs(async (entries) => {
			const { response } = await makeHandler().handle(
				new Request("http://localhost/providerKeyRefused", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: rpcBody(undefined),
				}),
				{ context: {} },
			);

			expect(response?.status).toBe(412);
			const body = JSON.stringify(await response?.json());
			expect(body).toContain("api.example.com rejected the credential");
			expect(body).toContain("provider_credential_rejected");
			expect(body).not.toContain("secret");
			expect(entries.filter((e) => e.type === "error")).toHaveLength(0);
			expect(fieldsOf(entries[0])).toMatchObject({
				code: "PRECONDITION_FAILED",
				status: 412,
			});
		});
	});

	it("unwraps a procedure's own 500 that only repeats a provider's refusal", async () => {
		const { response } = await makeHandler().handle(
			new Request("http://localhost/wrappedProviderRefusal", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: rpcBody(undefined),
			}),
			{ context: {} },
		);

		expect(response?.status).toBe(412);
	});

	it("logs a procedure's own raw SyntaxError as a 500 error, not a 400 warn", async () => {
		// The regression this suite exists to catch: classifying by the
		// thrown error's TYPE (SyntaxError → BAD_REQUEST) instead of the
		// final status would misfile this as a warn/400 — it is a genuine
		// procedure bug and must reach error-level alerting as a 500.
		await withCapturedLogs(async (entries) => {
			const handler = makeHandler();
			const request = new Request("http://localhost/parsesStoredJson", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: rpcBody(undefined),
			});

			const { matched, response } = await handler.handle(request, {
				context: {},
			});

			expect(matched).toBe(true);
			expect(response?.status).toBe(500);
			const warns = entries.filter((e) => e.type === "warn");
			const errors = entries.filter((e) => e.type === "error");
			expect(errors).toHaveLength(1);
			expect(warns).toHaveLength(0);
			expect(fieldsOf(errors[0])).toMatchObject({
				event: "rpc.error",
				procedure: "parsesStoredJson",
				code: "INTERNAL_SERVER_ERROR",
				status: 500,
			});
			expect(errorOf(errors[0])).toBeInstanceOf(SyntaxError);
		});
	});

	it("logs a defined ORPCError (FORBIDDEN) as a warn, not an error", async () => {
		await withCapturedLogs(async (entries) => {
			const handler = makeHandler();
			const request = new Request("http://localhost/forbidden", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: rpcBody(undefined),
			});

			const { response } = await handler.handle(request, {
				context: {},
			});

			expect(response?.status).toBe(403);
			const warns = entries.filter((e) => e.type === "warn");
			const errors = entries.filter((e) => e.type === "error");
			expect(warns).toHaveLength(1);
			expect(errors).toHaveLength(0);
			expect(fieldsOf(warns[0])).toMatchObject({
				event: "rpc.error",
				procedure: "forbidden",
				code: "FORBIDDEN",
				status: 403,
			});
		});
	});

	it("truncates the logged message to 300 characters", async () => {
		await withCapturedLogs(async (entries) => {
			const longMessageRouter = {
				tooLong: os.handler(() => {
					throw new ORPCError("BAD_REQUEST", {
						message: "x".repeat(500),
					});
				}),
			};
			const handler = new RPCHandler(longMessageRouter, {
				interceptors: [createRpcErrorCaptureInterceptor()],
				rootInterceptors: [createRpcErrorLoggingInterceptor()],
			});

			await handler.handle(
				new Request("http://localhost/tooLong", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: rpcBody(undefined),
				}),
				{ context: {} },
			);

			const warns = entries.filter((e) => e.type === "warn");
			const message = fieldsOf(warns[0]).message as string;
			expect(message.length).toBeLessThanOrEqual(300);
		});
	});

	it("does not log a successful call", async () => {
		await withCapturedLogs(async (entries) => {
			const handler = makeHandler();
			const request = new Request("http://localhost/ping", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: rpcBody({ name: "ok" }),
			});

			const { matched, response } = await handler.handle(request, {
				context: {},
			});

			expect(matched).toBe(true);
			expect(response?.status).toBe(200);
			expect(
				entries.filter((e) => e.type === "warn" || e.type === "error"),
			).toHaveLength(0);
		});
	});

	it.each([
		{ procedure: "unauthorized", status: 401 },
		{ procedure: "forbidden", status: 403 },
		{ procedure: "boom", status: 500 },
	])(
		"logs the procedure path without the query, and the client address, for a $status",
		async ({ procedure, status }) => {
			__resetAnonymous401BucketForTests();
			await withCapturedLogs(async (entries) => {
				const { response } = await makeHandler().handle(
					new Request(
						`http://localhost/api/rpc/${procedure}?token=example-token`,
						{
							method: "POST",
							headers: {
								"content-type": "application/json",
								"X-Real-IP": "203.0.113.7",
							},
							body: rpcBody(undefined),
						},
					),
					{ prefix: "/api/rpc", context: {} },
				);

				expect(response?.status).toBe(status);
				expect(entries).toHaveLength(1);
				expect(fieldsOf(entries[0])).toMatchObject({
					path: procedure,
					ip: "203.0.113.7",
				});
				expect(serialized(entries)).not.toContain("example-token");
			});
			__resetAnonymous401BucketForTests();
		},
	);

	it.each([
		{ refusal: "rate-limited", status: 429, procedure: undefined },
		{ refusal: "unauthorized", status: 401, procedure: "anonymous" },
		{ refusal: "forbidden", status: 403, procedure: undefined },
	])(
		"logs the route template, not the token in the path, for a $status",
		async ({ refusal, status, procedure }) => {
			__resetAnonymous401BucketForTests();
			await withCapturedLogs(async (entries) => {
				const { response } = await makeOpenApiHandler().handle(
					new Request(
						`http://localhost/api/shares/${PATH_TOKEN}/${refusal}`,
					),
					{ prefix: "/api", context: {} },
				);

				const template = `/shares/{token}/${refusal}`;
				expect(response?.status).toBe(status);
				expect(entries).toHaveLength(1);
				expect(fieldsOf(entries[0])).toMatchObject({
					path: template,
					procedure: procedure ?? template,
				});
				expect(serialized(entries)).not.toContain(PATH_TOKEN);
			});
			__resetAnonymous401BucketForTests();
		},
	);

	it("names no endpoint for a REST request refused while its body is decoded", async () => {
		await withCapturedLogs(async (entries) => {
			const { response } = await makeOpenApiHandler().handle(
				new Request(`http://localhost/api/shares/${PATH_TOKEN}/grant`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: "{not valid json",
				}),
				{ prefix: "/api", context: {} },
			);

			expect(response?.status).toBe(400);
			expect(entries).toHaveLength(1);
			expect(fieldsOf(entries[0])).toMatchObject({
				procedure: "unknown",
				status: 400,
			});
			expect(fieldsOf(entries[0])).not.toHaveProperty("path");
			expect(serialized(entries)).not.toContain(PATH_TOKEN);
		});
	});

	it.each([
		{ name: "a malformed header", addresses: ["example-host"] },
		{
			name: "a repeated header",
			addresses: ["203.0.113.7", "203.0.113.8"],
		},
	])("logs an unknown client address for $name", async ({ addresses }) => {
		await withCapturedLogs(async (entries) => {
			const headers = new Headers({ "content-type": "application/json" });
			for (const address of addresses) {
				headers.append("x-real-ip", address);
			}
			await makeHandler().handle(
				new Request("http://localhost/forbidden", {
					method: "POST",
					headers,
					body: rpcBody(undefined),
				}),
				{ context: {} },
			);

			expect(fieldsOf(entries[0])).toMatchObject({ ip: "unknown" });
		});
	});

	it("omits the path and client address when the request is absent", async () => {
		__resetAnonymous401BucketForTests();
		await withCapturedLogs(async (entries) => {
			const log = createRpcErrorLoggingInterceptor();
			const result = {
				matched: true,
				response: { status: 401, headers: {}, body: undefined },
			};
			await expect(
				log({
					request: undefined,
					context: {},
					next: async () => result,
				} as never),
			).resolves.toBe(result);

			const fields = fieldsOf(entries[0]);
			expect(fields).toMatchObject({ procedure: "anonymous" });
			expect(fields).not.toHaveProperty("path");
			expect(fields).not.toHaveProperty("ip");
		});
		__resetAnonymous401BucketForTests();
	});

	it("finds the procedure of a request under a prefix", async () => {
		await withCapturedLogs(async (entries) => {
			const handler = makeHandler();
			const request = new Request("http://localhost/api/rpc/forbidden", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: rpcBody(undefined),
			});

			await handler.handle(request, {
				prefix: "/api/rpc",
				context: {},
			});

			const warns = entries.filter((e) => e.type === "warn");
			expect(fieldsOf(warns[0])).toMatchObject({
				procedure: "forbidden",
			});
		});
	});
});

/** A request value no router below declares. */
const REQUEST_VALUE = "example-value";

const failingModule = () =>
	lazy(() => Promise.reject(new Error("module failed to load")));

const contractOnly = {
	"~orpc": {
		errorMap: {},
		meta: {},
		route: { method: "POST", path: "/contract-only/{token}" },
	},
};

/** One procedure per point at which a matched request can fail. */
const stages = {
	decode: os
		.route({ method: "POST", path: "/decode/{token}" })
		.handler(() => "ok"),
	validate: os
		.route({ method: "POST", path: "/validate/{token}" })
		.input(z.object({ required: z.string() }))
		.handler(() => "ok"),
	middleware: os
		.use(() => {
			throw new ORPCError("FORBIDDEN");
		})
		.route({ method: "POST", path: "/middleware/{token}" })
		.handler(() => "ok"),
	handler: os
		.route({ method: "POST", path: "/handler/{token}" })
		.handler(() => {
			throw new Error("unexpected failure");
		}),
	encode: os
		.route({ method: "POST", path: "/encode/{token}" })
		.handler(() => ({
			get value(): string {
				throw new Error("cannot be serialized");
			},
		})),
};

const stagesRouter = { stages: lazy(async () => ({ default: stages })) };

const post = (url: string, body = rpcBody({})) =>
	new Request(`http://localhost${url}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body,
	});

describe("the endpoint an rpc.error entry names, by where the request failed", () => {
	it.each([
		{
			point: "loading the module router",
			router: { records: failingModule() },
			url: `/api/rpc/records/${REQUEST_VALUE}`,
			status: 500,
			name: undefined,
		},
		{
			point: "loading the module router, with extra path segments",
			router: { records: failingModule() },
			url: `/api/rpc/records/list/${REQUEST_VALUE}`,
			status: 500,
			name: undefined,
		},
		{
			point: "loading a module router whose key only starts the path",
			router: { records: failingModule(), recordsArchive: stages },
			url: "/api/rpc/recordsArchive/handler",
			status: 500,
			name: "recordsArchive/handler",
		},
		{
			point: "loading that router, with extra segments after a procedure",
			router: { records: failingModule(), recordsArchive: stages },
			url: `/api/rpc/recordsArchive/handler/${REQUEST_VALUE}`,
			status: 500,
			name: undefined,
		},
		{
			point: "matching a procedure that has no implementation",
			router: setHiddenRouterContract({}, {
				contractOnly,
			} as never) as AnyRouter,
			url: "/api/rpc/contractOnly",
			status: 500,
			name: "contractOnly",
		},
		{
			point: "decoding the input",
			router: stagesRouter,
			url: "/api/rpc/stages/decode",
			body: "{not valid json",
			status: 400,
			name: "stages/decode",
		},
		{
			point: "validating the input",
			router: stagesRouter,
			url: "/api/rpc/stages/validate",
			status: 400,
			name: "stages/validate",
		},
		{
			point: "middleware",
			router: stagesRouter,
			url: "/api/rpc/stages/middleware",
			status: 403,
			name: "stages/middleware",
		},
		{
			point: "the procedure",
			router: stagesRouter,
			url: "/api/rpc/stages/handler",
			status: 500,
			name: "stages/handler",
		},
		{
			point: "encoding the output",
			router: stagesRouter,
			url: "/api/rpc/stages/encode",
			status: 500,
			name: "stages/encode",
		},
	])("RPC: $point", async ({ router, url, body, status, name }) => {
		await withCapturedLogs(async (entries) => {
			const { response } = await makeHandler(router).handle(
				post(url, body),
				{ prefix: "/api/rpc", context: {} },
			);

			expect(response?.status).toBe(status);
			expect(entries).toHaveLength(1);
			const fields = fieldsOf(entries[0]);
			expect(fields.procedure).toBe(name ?? "unknown");
			expect(fields.path).toBe(name);
			expect(serialized(entries)).not.toContain(REQUEST_VALUE);
		});
	});

	it.each([
		{
			point: "loading the module router",
			router: { records: failingModule() },
			url: `/api/records/${REQUEST_VALUE}`,
			status: 500,
			name: undefined,
		},
		{
			point: "matching a procedure that has no implementation",
			router: setHiddenRouterContract({}, {
				contractOnly,
			} as never) as AnyRouter,
			url: `/api/contract-only/${REQUEST_VALUE}`,
			status: 500,
			name: undefined,
		},
		{
			point: "decoding the input",
			router: stagesRouter,
			url: `/api/decode/${REQUEST_VALUE}`,
			body: "{not valid json",
			status: 400,
			name: undefined,
		},
		{
			point: "validating the input",
			router: stagesRouter,
			url: `/api/validate/${REQUEST_VALUE}`,
			status: 400,
			name: "/validate/{token}",
		},
		{
			point: "middleware",
			router: stagesRouter,
			url: `/api/middleware/${REQUEST_VALUE}`,
			status: 403,
			name: "/middleware/{token}",
		},
		{
			point: "the procedure",
			router: stagesRouter,
			url: `/api/handler/${REQUEST_VALUE}`,
			status: 500,
			name: "/handler/{token}",
		},
		{
			point: "encoding the output",
			router: stagesRouter,
			url: `/api/encode/${REQUEST_VALUE}`,
			status: 500,
			name: "/encode/{token}",
		},
	])("OpenAPI: $point", async ({ router, url, body, status, name }) => {
		await withCapturedLogs(async (entries) => {
			const { response } = await makeOpenApiHandler(router).handle(
				post(url, body ?? "{}"),
				{ prefix: "/api", context: {} },
			);

			expect(response?.status).toBe(status);
			expect(entries).toHaveLength(1);
			const fields = fieldsOf(entries[0]);
			expect(fields.procedure).toBe(name ?? "unknown");
			expect(fields.path).toBe(name);
			expect(serialized(entries)).not.toContain(REQUEST_VALUE);
		});
	});

	it.each([
		{ name: "an unregistered procedure", url: `stages/${REQUEST_VALUE}` },
		{
			name: "extra segments after a procedure",
			url: `stages/handler/${REQUEST_VALUE}`,
		},
	])("RPC: logs no entry for $name", async ({ url }) => {
		await withCapturedLogs(async (entries) => {
			const { matched } = await makeHandler(stagesRouter).handle(
				post(`/api/rpc/${url}`),
				{ prefix: "/api/rpc", context: {} },
			);

			expect(matched).toBe(false);
			expect(entries).toHaveLength(0);
		});
	});

	it("keeps concurrent requests that share a context object apart", async () => {
		await withCapturedLogs(async (entries) => {
			const handler = makeOpenApiHandler(stagesRouter);
			const options = { prefix: "/api" as const, context: {} };
			await Promise.all([
				handler.handle(post("/api/handler/a", "{}"), options),
				handler.handle(post("/api/middleware/b", "{}"), options),
				handler.handle(post("/api/decode/c", "{not json"), options),
			]);

			expect(
				entries.map((entry) => fieldsOf(entry).procedure).sort(),
			).toEqual(["/handler/{token}", "/middleware/{token}", "unknown"]);
		});
	});
});
