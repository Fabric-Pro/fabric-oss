/**
 * The front door every per-project pull-request webhook shares: a rate limit,
 * a body cap, and the raw body read once.
 *
 * Both guards sit in front of the read because these endpoints are
 * unauthenticated until the secret is checked, and the secret cannot be checked
 * before the body is buffered (GitHub signs the exact bytes). They mirror the
 * CI-results webhook deliberately.
 */

import { createHash } from "node:crypto";
import { checkRateLimit, RATE_LIMIT_PRESETS } from "@repo/api/lib/rate-limit";
import {
	type RouteRefusalReason,
	recordRouteRefusalDelivery,
} from "@repo/api/modules/projects/procedures/pr-review/pull-request-webhook-deliveries";
import { type NextRequest, NextResponse } from "next/server";

/** Same ceiling as the CI-results webhook. A pull-request payload is far under it. */
const MAX_BODY_BYTES = 1024 * 1024;

/**
 * Per project AND per client, so one noisy sender cannot exhaust another
 * project's allowance. Falls back to a hash of two request headers when no
 * trusted proxy header is configured — a weak key, but a shared one is worse.
 */
function rateLimitKey(
	request: NextRequest,
	prefix: string,
	projectId: string,
): string {
	const trustedHeader = process.env.TRUSTED_PROXY_IP_HEADER?.toLowerCase();
	let client = "unknown";
	if (trustedHeader === "cf-connecting-ip") {
		client = request.headers.get("cf-connecting-ip") ?? client;
	} else if (trustedHeader === "x-real-ip") {
		client = request.headers.get("x-real-ip") ?? client;
	} else if (trustedHeader === "x-forwarded-for") {
		client =
			request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
			client;
	}
	if (client === "unknown") {
		client = createHash("sha256")
			.update(
				`${request.headers.get("user-agent") ?? ""}\x1f${request.headers.get("accept-language") ?? ""}`,
			)
			.digest("hex")
			.slice(0, 16);
	}
	return `${prefix}:${projectId}:${client}`;
}

/** Who sent a delivery, as far as the route can tell before the body is read. */
export interface PullRequestWebhookSender {
	provider: "GITHUB" | "AZURE_DEVOPS";
	/** The sender's event name from a header; "unknown" when it has none. */
	eventType: string;
	/** The sender's delivery id from a header, when it sends one. */
	deliveryId: string | null;
}

/**
 * Rate-limit, cap and read a delivery. Answers with the refusal to send when
 * any guard says no; otherwise with the raw body and its parsed JSON.
 *
 * A refusal is also logged to the project's delivery list (when the project
 * has a webhook configured), so a sender seeing 429, 413 or 400 can match it
 * against Fabric's own record. The log write is scheduled, never awaited, and
 * the answer to the sender is unchanged.
 */
export async function readPullRequestWebhook(
	request: NextRequest,
	projectId: string,
	rateLimitPrefix: string,
	sender: PullRequestWebhookSender,
): Promise<
	| { ok: false; response: NextResponse }
	| { ok: true; rawBody: string; payload: unknown }
> {
	const refuse = (reason: RouteRefusalReason, response: NextResponse) => {
		recordRouteRefusalDelivery({
			projectId,
			...sender,
			reason,
			httpStatus: response.status,
		});
		return { ok: false as const, response };
	};

	const { limit, windowMs } = RATE_LIMIT_PRESETS.webhook;
	const rateLimit = await checkRateLimit(
		rateLimitKey(request, rateLimitPrefix, projectId),
		limit,
		windowMs,
	);
	if (!rateLimit.allowed) {
		return refuse(
			"rate-limited",
			NextResponse.json(
				{ handled: false, reason: "rate-limited" },
				{
					status: rateLimit.statusCode ?? 429,
					headers: {
						"Retry-After": String(rateLimit.resetInSeconds),
					},
				},
			),
		);
	}

	// Refuse an oversized body from its declared length, before buffering it.
	const declared = Number(request.headers.get("content-length") ?? 0);
	if (declared > MAX_BODY_BYTES) {
		return refuse(
			"payload-too-large",
			NextResponse.json(
				{ handled: false, reason: "payload-too-large" },
				{ status: 413 },
			),
		);
	}

	// Raw body first: GitHub's signature is over the exact bytes the sender
	// sent, and re-serialising parsed JSON would not reproduce them.
	const rawBody = await request.text();
	// A missing or lying content-length is why this is checked twice.
	if (Buffer.byteLength(rawBody, "utf8") > MAX_BODY_BYTES) {
		return refuse(
			"payload-too-large",
			NextResponse.json(
				{ handled: false, reason: "payload-too-large" },
				{ status: 413 },
			),
		);
	}

	try {
		return { ok: true, rawBody, payload: JSON.parse(rawBody) };
	} catch {
		return refuse(
			"invalid-json",
			NextResponse.json(
				{ error: "Invalid JSON payload" },
				{ status: 400 },
			),
		);
	}
}
