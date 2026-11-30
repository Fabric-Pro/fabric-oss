import { createHash, timingSafeEqual } from "node:crypto";
import type { HttpBindings } from "@hono/node-server";
import type { Context, MiddlewareHandler } from "hono";
import { formatLogEvent } from "../log-event";

function logKeyRefusal(c: Context, reason: string): void {
	const env: HttpBindings | undefined = c.env;
	console.warn(
		formatLogEvent("[MCP Key Refusal]", {
			path: c.req.path,
			reason,
			remoteAddress: env?.incoming?.socket.remoteAddress,
			clientSuppliedForwardedFor: c.req.header("x-forwarded-for"),
		}),
	);
}

/**
 * Hash both values to fixed-length digests for the timing-safe comparison.
 */
function constantTimeEqual(provided: string, expected: string): boolean {
	const a = createHash("sha256").update(provided).digest();
	const b = createHash("sha256").update(expected).digest();
	return timingSafeEqual(a, b);
}

/**
 * Require the configured key on protected routes. Unkeyed access is available
 * outside production for local development.
 */
export function internalOnlyMiddleware(
	apiKey = process.env.MCP_WRAPPER_API_KEY,
): MiddlewareHandler {
	if (apiKey) {
		return async (c, next) => {
			const providedKey = c.req.header("x-internal-api-key") ?? "";
			if (!constantTimeEqual(providedKey, apiKey)) {
				logKeyRefusal(c, providedKey ? "wrong_key" : "missing_key");
				return c.json(
					{
						error: "Unauthorized",
						message: "Invalid or missing API key",
					},
					401,
				);
			}

			return next();
		};
	}

	if (process.env.NODE_ENV === "production") {
		return async (c) => {
			logKeyRefusal(c, "no_production_key");
			return c.json(
				{
					error: "Service unavailable",
					message: "MCP STDIO wrapper is not configured",
				},
				503,
			);
		};
	}

	return (_c, next) => next();
}
