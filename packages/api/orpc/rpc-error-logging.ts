/**
 * One log line per oRPC error response — 4xx as a warning, 5xx as an error
 * with the original `Error` attached so its stack survives — logged from the
 * FINAL response status, never guessed from the raw thrown error.
 *
 * Two interceptors, because no single hook both sees the raw error (with its
 * stack) AND knows the status oRPC will finally answer with:
 *
 *   - `createRpcErrorCaptureInterceptor`, wired as `interceptors`
 *     (deliberately NOT `clientInterceptors` — installed oRPC 1.15.2,
 *     node_modules/@orpc/server/dist/shared/server.CMf4nKky.mjs,
 *     `StandardHandler.handle`): `clientInterceptors` wrap only
 *     `createProcedureClient(...)`'s call, AFTER the request body has
 *     already been matched to a procedure and decoded. An input-decode
 *     failure (malformed body → BAD_REQUEST) throws from `codec.decode()`
 *     before that call ever happens, so `clientInterceptors` never see it —
 *     the exact gap in the two bare `logger.error(error)` calls this
 *     replaces. `interceptors` wrap matching + decode + the procedure call
 *     together, so a decode failure OR a procedure error both reach it, with
 *     the original `Error` and stack. It only CAPTURES that error (keyed by
 *     the request) and rethrows — it does not log, because at this point the
 *     final status is not decided yet (see below).
 *   - `createRpcErrorLoggingInterceptor`, wired as `rootInterceptors`: runs
 *     AFTER `handle()`'s own outer catch has already converted whatever the
 *     interceptors layer threw into a real response (`try { return await
 *     intercept(this.interceptors, …) } catch (e) { … return { matched:
 *     true, response }; }`), so `next()` here always resolves — never
 *     rejects — with the FINAL `response.status`. That status is the one
 *     source of truth for 4xx-vs-5xx and for BAD_REQUEST-vs-other: a
 *     procedure that raises a raw (non-`ORPCError`) `SyntaxError` itself —
 *     say, `JSON.parse` on stored data — is rethrown UNCHANGED by
 *     `createProcedureClient` (node_modules/@orpc/server/dist/shared/
 *     server.DEBcqOjg.mjs:104-109,147-148, `validateError` only transforms
 *     `instanceof ORPCError`) and becomes a 500, exactly like any other
 *     procedure bug — indistinguishable, by error TYPE alone, from the
 *     `SyntaxError` `codec.decode()` throws for a malformed body, which
 *     becomes a 400. Classifying by the thrown error's type (an earlier
 *     version of this file did) got that case backwards; classifying by the
 *     status oRPC actually decided cannot.
 *
 * The two share a `WeakMap` keyed by `options.request` (`StandardLazyRequest`
 * — the SAME object reference the fetch adapter constructs once per request
 * and threads through `rootInterceptors` → `runWithSpan` → `interceptors`
 * unchanged, verified in the source above) to carry the captured error from
 * where it is thrown to where the status is known.
 *
 * Never logs the input payload — only the endpoint, the client address, the
 * error's code/status, and a message truncated to 300 characters. The
 * endpoint is a string the router declares, never text from the request URL:
 * a pathname can hold an id or a share token, and can reach this log without
 * having matched anything, because a lazy module router is chosen by path
 * prefix and may fail to load before the exact lookup
 * (`StandardRPCMatcher.match`). Each handler has one source for the string:
 *
 *   - RPC: `createRpcProcedureIndex`, filled from the router definition.
 *   - OpenAPI: `createRpcRouteTemplateCaptureInterceptor`, which runs only
 *     for a matched procedure.
 *
 * With nothing from that source, `procedure` is "unknown" and `path` is left
 * out (`rpc-error-logging.test.ts` covers each point of failure).
 * `correlationId` is not added explicitly: `@repo/logs`'s own
 * AsyncLocalStorage reporter stamps it onto every entry (see
 * `packages/logs/lib/logger.ts`).
 */

import { ORPCError } from "@orpc/client";
import { toHttpPath } from "@orpc/client/standard";
import type { Context, ProcedureClientInterceptorOptions } from "@orpc/server";
import type {
	StandardHandleResult,
	StandardHandlerInterceptorOptions,
} from "@orpc/server/standard";
import { getTrustedClientIp } from "@repo/auth/lib/client-ip";
import { toLoggableIp } from "@repo/auth/lib/loggable-ip";
import { logger } from "@repo/logs";
import {
	findProviderCredentialRejection,
	providerCredentialMessage,
} from "@repo/utils/provider-credential-error";

/**
 * The shape oRPC's own `intercept()` helper (`@orpc/shared`, not a direct
 * dependency of this package — a phantom import would fail to resolve)
 * passes to each `interceptors`/`rootInterceptors` entry:
 * `StandardHandlerInterceptorOptions<T>` plus the `next()` continuation.
 * Defined inline rather than importing `@orpc/shared`'s `Interceptor` type;
 * structurally identical, so it slots into `RPCHandlerOptions.interceptors` /
 * `.rootInterceptors` (and the OpenAPI equivalents) the same way.
 */
type RpcInterceptor<T extends Context> = (
	options: StandardHandlerInterceptorOptions<T> & {
		next: (
			options?: StandardHandlerInterceptorOptions<T>,
		) => Promise<StandardHandleResult>;
	},
) => Promise<StandardHandleResult>;

type RpcClientInterceptor<T extends Context> = (
	options: ProcedureClientInterceptorOptions<
		T,
		Record<never, never>,
		Record<never, never>
	> & {
		next: () => Promise<unknown>;
	},
) => Promise<unknown>;

const MAX_MESSAGE_CHARS = 300;
const ANONYMOUS_401_LIMIT = 20;
const ANONYMOUS_401_WINDOW_MS = 60_000;
let anonymous401Bucket = { windowStart: 0, count: 0 };

function truncateMessage(message: string): string {
	return message.length > MAX_MESSAGE_CHARS
		? `${message.slice(0, MAX_MESSAGE_CHARS - 1)}…`
		: message;
}

/**
 * The trusted client address, or nothing when the request carries no headers.
 * oRPC's fetch adapter hands interceptors a plain object of lower-cased
 * header names, not a `Headers`.
 */
function clientAddress(
	request: StandardHandlerInterceptorOptions<Context>["request"] | undefined,
): { ip?: string } {
	const headers = request?.headers;
	if (!headers) {
		return {};
	}
	const ip = getTrustedClientIp({
		get: (name) => {
			const value = headers[name];
			return Array.isArray(value) ? value.join(", ") : value;
		},
	});
	return { ip: toLoggableIp(ip) };
}

/**
 * The procedures an `RPCHandler` has registered. Pass `filter` to the handler:
 * its matcher calls it once per procedure, for a lazy module router only after
 * that module loads. `find` looks a request up by the matcher's own key and
 * returns the router's string for it, so an unregistered pathname yields
 * nothing, and the lookup cannot load a module.
 */
export function createRpcProcedureIndex() {
	const procedures = new Map<string, string>();
	return {
		filter: ({ path }: { path: readonly string[] }): boolean => {
			procedures.set(toHttpPath(path), path.join("/"));
			return true;
		},
		find: (url: URL, prefix: string | undefined): string | undefined => {
			const pathname = prefix
				? url.pathname.replace(prefix, "")
				: url.pathname;
			return procedures.get(`/${pathname.replace(/^\/|\/$/g, "")}`);
		},
	};
}

/**
 * Where the capture interceptor leaves the endpoint for the logging
 * interceptor: one holder per request, carried in the context. A holder rather
 * than a plain context value, because a plugin between the two may pass on a
 * copy of the context, as `ResponseHeadersPlugin` does.
 */
const MATCHED_ENDPOINT = Symbol("matchedEndpoint");

interface MatchedEndpoint {
	name?: string;
}

/**
 * Names the matched procedure before its middleware runs: the route template
 * it declares, or its path in the router. Both come from the router's
 * definition, never from the request.
 */
export function createRpcRouteTemplateCaptureInterceptor<
	T extends Context = Context,
>(): RpcClientInterceptor<T> {
	return async (options) => {
		const { [MATCHED_ENDPOINT]: matched } = options.context as {
			[MATCHED_ENDPOINT]?: MatchedEndpoint;
		};
		if (matched) {
			matched.name =
				options.procedure["~orpc"].route.path ?? options.path.join("/");
		}
		return await options.next();
	};
}

function shouldLogAnonymous401(now = Date.now()): boolean {
	if (now - anonymous401Bucket.windowStart >= ANONYMOUS_401_WINDOW_MS) {
		anonymous401Bucket = { windowStart: now, count: 0 };
	}
	if (anonymous401Bucket.count >= ANONYMOUS_401_LIMIT) {
		return false;
	}
	anonymous401Bucket.count++;
	return true;
}

function resetAnonymous401Bucket(): void {
	anonymous401Bucket = { windowStart: 0, count: 0 };
}

export function __resetAnonymous401BucketForTests(): void {
	resetAnonymous401Bucket();
}

/**
 * Carries the raw thrown error (if any) from the `interceptors`-level
 * capture to the `rootInterceptors`-level logger, keyed by the shared
 * `StandardLazyRequest` object — see the file header for why that reference
 * is stable across the two levels for one request. A `WeakMap` so an entry
 * for a request that somehow never reaches the logging step (it always
 * should) is not a leak.
 */
const capturedErrors = new WeakMap<object, unknown>();

/** `code` when the thrown error is not an `ORPCError` — the final status is
 *  the only classification available at the logging level (see file
 *  header), so this is a status→code mapping, not a code guess. */
function deriveCode(error: unknown, status: number): string {
	if (error instanceof ORPCError) {
		return error.code;
	}
	return status === 400 ? "BAD_REQUEST" : "INTERNAL_SERVER_ERROR";
}

function deriveMessage(error: unknown, status: number): string {
	if (error instanceof Error) {
		return error.message;
	}
	return status >= 500 ? "Internal server error" : "Request failed";
}

/**
 * A refused provider credential is the organization's configuration, not a
 * Fabric defect: answer PRECONDITION_FAILED with a message that names the
 * service and where to fix it, never INTERNAL_SERVER_ERROR. Intentional
 * `ORPCError`s pass through unchanged, except an INTERNAL_SERVER_ERROR that
 * only wraps such a refusal (its `cause`, or the provider's words copied into
 * its message, as many procedures do).
 */
function toProviderCredentialError(error: unknown): unknown {
	if (error instanceof ORPCError && error.code !== "INTERNAL_SERVER_ERROR") {
		return error;
	}
	const rejection =
		error instanceof ORPCError
			? (findProviderCredentialRejection(error.cause) ??
				findProviderCredentialRejection({ message: error.message }))
			: findProviderCredentialRejection(error);
	if (!rejection) {
		return error;
	}
	return new ORPCError("PRECONDITION_FAILED", {
		message: providerCredentialMessage(rejection),
		data: {
			reason: "provider_credential_rejected",
			providerStatus: rejection.status,
			...(rejection.host ? { providerHost: rejection.host } : {}),
		},
		cause: error,
	});
}

/**
 * `interceptors` entry: captures the raw thrown error (matching or decode
 * failure, or a procedure error rethrown unchanged by `createProcedureClient`
 * — see file header) and rethrows it, translated only when an external
 * service refused its credential (`toProviderCredentialError`). Never logs —
 * see `createRpcErrorLoggingInterceptor` for why logging waits for the final
 * status.
 */
export function createRpcErrorCaptureInterceptor<
	T extends Context = Context,
>(): RpcInterceptor<T> {
	return async (options) => {
		try {
			return await options.next();
		} catch (error) {
			const answered = toProviderCredentialError(error);
			capturedErrors.set(options.request, answered);
			throw answered;
		}
	};
}

/**
 * `rootInterceptors` entry: runs after `handle()`'s own outer catch has
 * already turned any thrown error into a real response, so `next()` here
 * always resolves. Logs exactly once, from `response.status` — 4xx as
 * `logger.warn`, 5xx as `logger.error` with the captured `Error` (if the
 * failure originated as one) so its stack survives.
 *
 * `path` names the endpoint for every status. `procedure` does too, except on
 * a 401, where it stays "anonymous": Application Insights sampling keys on it
 * (`SAMPLING_KEY_DISCRIMINANT_FIELDS` in `packages/observability`), so signed
 * out traffic shares one budget however many endpoints it calls.
 *
 * `findProcedure` names an `RPCHandler`'s procedures
 * (`createRpcProcedureIndex`), a request refused while its input is decoded
 * included. Without it the name comes from
 * `createRpcRouteTemplateCaptureInterceptor`, which such a request never
 * reaches, so its entry names no endpoint.
 */
export function createRpcErrorLoggingInterceptor<T extends Context = Context>({
	findProcedure,
}: {
	findProcedure?: ReturnType<typeof createRpcProcedureIndex>["find"];
} = {}): RpcInterceptor<T> {
	return async (options) => {
		const matched: MatchedEndpoint = {};
		const result = await options.next({
			...options,
			context: { ...options.context, [MATCHED_ENDPOINT]: matched },
		});
		const status = result.response?.status;
		if (status === undefined || status < 400) {
			return result;
		}
		if (status === 401 && !shouldLogAnonymous401()) {
			return result;
		}

		const error = capturedErrors.get(options.request);
		capturedErrors.delete(options.request);
		const endpoint = findProcedure
			? findProcedure(options.request.url, options.prefix)
			: matched.name;
		const fields = {
			event: "rpc.error" as const,
			procedure: status === 401 ? "anonymous" : (endpoint ?? "unknown"),
			...(endpoint ? { path: endpoint } : {}),
			...clientAddress(options.request),
			code: deriveCode(error, status),
			status,
			message: truncateMessage(deriveMessage(error, status)),
		};

		if (status >= 500) {
			logger.error(
				"rpc.error",
				fields,
				error instanceof Error ? error : undefined,
			);
		} else {
			logger.warn("rpc.error", fields);
		}

		return result;
	};
}
