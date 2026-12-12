/**
 * The relay for a Fabric Loop server without a public address (behind NAT,
 * on a laptop): the server keeps asking here for Fabric's requests, runs each
 * against its own API, and sends the answer back. Nothing ever connects to
 * the server.
 *
 * Every message is signed like the server's notifications (the connection's
 * notification secret over `<t>.<body>`, `t` recent), and is one of:
 *
 * - `loop.relay.poll`: waits up to 25 s for requests and answers them
 *   (method, path, headers with the token, body), each taken once;
 * - `loop.relay.answer`: the answer to one request it took.
 *
 * Answers: 404 while the Loop is off; one 401 for every message that can't
 * be verified (an unknown, inactive, bridge or direct connection, an
 * unreadable secret, a bad or old signature, a poll no later than the last),
 * so it says nothing about which connections exist; 400 for a verified message of another shape; 413 past
 * the size limit; 200 with the requests for a poll; 202 for an answer kept,
 * 410 for one nobody waits for any more.
 */

import { createHash } from "node:crypto";
import { checkRateLimit } from "@repo/api/lib/rate-limit";
import {
	acceptLoopRelayPoll,
	answerLoopRelayRequest,
	claimLoopRelayRequests,
	deleteExpiredLoopRelayRequests,
	getLoopRelayConnection,
	isLatestLoopRelayPoll,
} from "@repo/database";
import { isFabricLoopProviderEnabled } from "@repo/temporal/coding-execution-rollout";
import { decryptApiKey, encryptApiKey } from "@repo/utils";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
	parseLoopSignature,
	readBody,
	signatureMatches,
} from "../../events/lib";

export const maxDuration = 60;

/** An answer's body, and some room for the rest of the message. */
const MAX_ANSWER_BYTES = 1024 * 1024;
const MAX_BODY_BYTES = MAX_ANSWER_BYTES + 16 * 1024;
const MAX_WAIT_MS = 25_000;
const CLAIM_EVERY_MS = 500;
/** Polls and answers a minute, per connection, once verified. */
const RELAY_LIMIT = 600;
/** Messages a minute from one client address before anything is checked. */
const CLIENT_LIMIT = 1200;
/** How far a poll's own time may be from Fabric's. */
const POLL_SKEW_MS = 60_000;

const pollSchema = z.object({
	type: z.literal("loop.relay.poll"),
	id: z.string().min(1).max(300),
	/** The server's clock, in ms: each poll later than the last (no replay). */
	at: z.number().int().positive(),
	waitMs: z.number().int().min(0).max(MAX_WAIT_MS).optional(),
});

const answerSchema = z.object({
	type: z.literal("loop.relay.answer"),
	id: z.string().min(1).max(300),
	requestId: z.string().min(1).max(100),
	status: z.number().int().min(200).max(599),
	contentType: z.string().max(200).optional(),
	body: z.string().max(MAX_ANSWER_BYTES),
});

function unauthorized() {
	return NextResponse.json({ accepted: false }, { status: 401 });
}

function plain(encrypted: string): string | null {
	try {
		return decryptApiKey(encrypted);
	} catch {
		return null;
	}
}

/** Waits, or less once the request is gone (the server hung up). */
const sleep = (ms: number, signal: AbortSignal) =>
	new Promise<void>((resolve) => {
		if (signal.aborted) {
			return resolve();
		}
		const timer = setTimeout(done, ms);
		function done() {
			clearTimeout(timer);
			signal.removeEventListener("abort", done);
			resolve();
		}
		signal.addEventListener("abort", done, { once: true });
	});

/**
 * The caller, as the deployment's trusted proxy names it; null with none
 * configured (anything else, its user agent say, the caller chooses).
 */
function clientKey(request: Request): string | null {
	const trustedHeader = process.env.TRUSTED_PROXY_IP_HEADER?.toLowerCase();
	let client: string | null = null;
	if (trustedHeader === "cf-connecting-ip") {
		client = request.headers.get("cf-connecting-ip");
	} else if (trustedHeader === "x-real-ip") {
		client = request.headers.get("x-real-ip");
	} else if (trustedHeader === "x-forwarded-for") {
		client =
			request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
			null;
	}
	return client ? createHash("sha256").update(client).digest("hex") : null;
}

function limited(rateLimit: { statusCode?: number; resetInSeconds: number }) {
	return NextResponse.json(
		{ accepted: false },
		{
			status: rateLimit.statusCode ?? 429,
			headers: { "Retry-After": String(rateLimit.resetInSeconds) },
		},
	);
}

export async function POST(
	request: Request,
	context: { params: Promise<{ connectionId: string }> },
) {
	const { connectionId } = await context.params;
	if (!isFabricLoopProviderEnabled()) {
		return NextResponse.json({ accepted: false }, { status: 404 });
	}
	// by the caller before anything is checked; by the connection only once
	// verified, so nobody can use up a server's own limit (Gemini 4 Neon
	// review, phase 3 round 1)
	const client = clientKey(request);
	if (client) {
		const byClient = await checkRateLimit(
			`loop-relay-client:${client}`,
			CLIENT_LIMIT,
			60_000,
		);
		if (!byClient.allowed) {
			return limited(byClient);
		}
	}
	// (a header alone: checked before any body is read)
	const signature = parseLoopSignature(
		request.headers.get("x-fabric-loop-signature"),
		Date.now(),
	);
	if (!signature) {
		return unauthorized();
	}
	// (and a relay connection to check it with, before any body is read)
	const connection = await getLoopRelayConnection(connectionId);
	const secret = connection ? plain(connection.encryptedNotifySecret) : null;
	if (!connection || !secret) {
		return unauthorized();
	}
	if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
		return NextResponse.json({ accepted: false }, { status: 413 });
	}
	let body: string | null;
	try {
		body = await readBody(request, MAX_BODY_BYTES);
	} catch {
		return NextResponse.json({ accepted: false }, { status: 400 });
	}
	if (body === null) {
		return NextResponse.json({ accepted: false }, { status: 413 });
	}
	if (!signatureMatches(signature, body, secret)) {
		return unauthorized();
	}
	const byConnection = await checkRateLimit(
		`loop-relay:${connection.connectionId}`,
		RELAY_LIMIT,
		60_000,
	);
	if (!byConnection.allowed) {
		return limited(byConnection);
	}

	let json: unknown;
	try {
		json = JSON.parse(body);
	} catch {
		return NextResponse.json({ accepted: false }, { status: 400 });
	}

	const answer = answerSchema.safeParse(json);
	if (answer.success) {
		const kept = await answerLoopRelayRequest(
			connection.connectionId,
			answer.data.requestId,
			answer.data.status,
			encryptApiKey(
				JSON.stringify({
					contentType: answer.data.contentType,
					body: answer.data.body,
				}),
			),
		);
		return NextResponse.json(
			{ accepted: kept },
			{ status: kept ? 202 : 410 },
		);
	}

	const poll = pollSchema.safeParse(json);
	if (!poll.success) {
		return NextResponse.json({ accepted: false }, { status: 400 });
	}
	// each poll once: a copy of a signed poll (a log, a proxy) would otherwise
	// collect requests, with their tokens, for as long as its signature is
	// recent (Gemini 4 Neon review, phase 3 round 1)
	const pollAt = new Date(poll.data.at);
	if (
		Math.abs(Date.now() - poll.data.at) > POLL_SKEW_MS ||
		!(await acceptLoopRelayPoll(connection.connectionId, pollAt))
	) {
		return unauthorized();
	}
	// (rows whose waiter died: nobody reads them any more)
	await deleteExpiredLoopRelayRequests().catch(() => undefined);
	const deadline = Date.now() + (poll.data.waitMs ?? MAX_WAIT_MS);
	while (true) {
		// a server gone takes nothing: what it would have taken waits for its
		// next poll (Gemini 4 Neon review, phase 3 round 1)
		// nor does a poll the server has replaced with a newer one (its
		// connection dropped without a word, behind NAT)
		if (
			request.signal.aborted ||
			!(await isLatestLoopRelayPoll(connection.connectionId, pollAt))
		) {
			return NextResponse.json({ requests: [] }, { status: 200 });
		}
		const claimed = await claimLoopRelayRequests(connection.connectionId);
		const requests = claimed.flatMap((row) => {
			const text = plain(row.request);
			if (!text) {
				return [];
			}
			try {
				return [{ ...(JSON.parse(text) as object), id: row.id }];
			} catch {
				return [];
			}
		});
		if (requests.length > 0 || Date.now() + CLAIM_EVERY_MS > deadline) {
			return NextResponse.json(
				{ requests },
				{ status: 200, headers: { "Cache-Control": "no-store" } },
			);
		}
		await sleep(CLAIM_EVERY_MS, request.signal);
	}
}
