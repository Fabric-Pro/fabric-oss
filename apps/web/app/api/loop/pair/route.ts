/**
 * Pairing a Fabric Loop server by the code the portal showed
 * (`fabric-cli loop pair <portal> <code> --server-url <server>`).
 *
 * The server sends the code, its address and an API token it made for the
 * Loop alone. The code is spent at once (one try, whatever follows), and
 * the connection is created as the person who made the code, only if they may
 * still make it: not banned, still able to run agents on the project (its
 * organization not deleted), and an organization administrator for a team
 * server. The server is checked with the token as
 * connecting by hand checks it; the answer is the connection and its
 * notification address and secret, once.
 *
 * Answers: 404 while the Loop is off; 429 past 5 attempts a minute from one
 * client (or from all, with no trusted proxy) or 60 from everyone; 404 for any code that is malformed,
 * unknown, used or expired, all alike; 403 when the maker may no longer
 * connect it; 400 for a bad body or server address; 409 when the server
 * refuses the Loop; 502 when it can't be reached; 201 once connected.
 */

import { createHash } from "node:crypto";
import { ORPCError } from "@orpc/client";
import { checkRateLimit, RATE_LIMIT_PRESETS } from "@repo/api/lib/rate-limit";
import {
	connectLoopServerAs,
	LOOP_TOKEN,
	loopPairingCodeHash,
	normalizeLoopPairingCode,
	trustedServerOrigin,
} from "@repo/api/modules/coding-runs/lib/loop-connect";
import {
	deviceProof,
	inspectDevice,
} from "@repo/api/modules/coding-runs/lib/loop-device";
import { requireOrgMembership } from "@repo/api/modules/organizations/lib/membership";
import { assertProjectPermission } from "@repo/api/orpc/middleware/require-permission";
import { consumeLoopPairing, db, LOOP_RELAY_ORIGIN } from "@repo/database";
import { Permissions } from "@repo/permissions";
import { isFabricLoopProviderEnabled } from "@repo/temporal/coding-execution-rollout";
import { NextResponse } from "next/server";
import { z } from "zod";
import { readBody } from "../events/lib";

const MAX_BODY_BYTES = 16 * 1024;

// A server with a public address sends it; one without (behind NAT, on a
// laptop) sends `relay: true` and its own status instead, and collects
// Fabric's requests over the relay.
const bodySchema = z.object({
	code: z.string().min(1).max(20).optional(),
	device: deviceProof.optional(),
	repo: z.string().min(3).max(201).optional(),
	server: z.union([
		z
			.object({
				url: z.string().min(1).max(500),
				token: z.string().regex(LOOP_TOKEN),
				name: z.string().trim().min(1).max(80).optional(),
			})
			.strict(),
		// (exactly one of the two: an address and `relay` together is refused,
		// never read as either: Gemini 4 Neon review, phase 3 round 1)
		z
			.object({
				relay: z.literal(true),
				status: z.unknown(),
				token: z.string().regex(LOOP_TOKEN),
				name: z.string().trim().min(1).max(80).optional(),
			})
			.strict(),
	]),
});

function refuse(status: number, message: string) {
	return NextResponse.json({ message }, { status });
}

const NOT_VALID =
	"This pairing code is not valid: it may be mistyped, used or expired. Make a new one in the portal.";

/**
 * The client a pairing attempt is counted against: the trusted proxy's
 * address, or, with none configured, one bucket for every caller. Keying on
 * something the caller chooses (its user agent) would give a code-guesser a
 * fresh bucket per request (Gemini 4 Neon review, phase 2 round 1).
 */
function rateLimitKey(request: Request): string {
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
	return `loop-pair:${client ? createHash("sha256").update(client).digest("hex").slice(0, 16) : "unknown"}`;
}

/** Pairing attempts the whole deployment takes per minute, whoever sends them. */
const DEPLOYMENT_LIMIT = { limit: 60, windowMs: 60_000 };

function statusOf(error: ORPCError<string, unknown>): number {
	switch (error.code) {
		case "SERVICE_UNAVAILABLE":
			return 502;
		case "PRECONDITION_FAILED":
			return 409;
		case "FORBIDDEN":
			return 403;
		default:
			return 400;
	}
}

export async function POST(request: Request) {
	if (!isFabricLoopProviderEnabled()) {
		return refuse(404, "Fabric Loop runs are not enabled here.");
	}
	if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
		return refuse(413, "The request is too large.");
	}
	let text: string | null;
	try {
		text = await readBody(request, MAX_BODY_BYTES);
	} catch {
		return refuse(400, "The request could not be read.");
	}
	if (text === null) {
		return refuse(413, "The request is too large.");
	}
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch {
		return refuse(400, "The request could not be read.");
	}
	const check = z.object({ probe: deviceProof }).strict().safeParse(data);
	const parsed = bodySchema.safeParse(data);
	// Only strict high-entropy device exchanges share this bucket. Never
	// move a legacy one-use code out of its smaller auth allowance.
	const guided =
		check.success ||
		(parsed.success &&
			parsed.data.device &&
			parsed.data.code === undefined);
	const { limit, windowMs } = guided
		? { limit: 30, windowMs: 60000 }
		: RATE_LIMIT_PRESETS.auth;
	let rateLimit = await checkRateLimit(
		guided ? `device-${rateLimitKey(request)}` : rateLimitKey(request),
		limit,
		windowMs,
	);
	if (rateLimit.allowed) {
		rateLimit = await checkRateLimit(
			"loop-pair:deployment",
			DEPLOYMENT_LIMIT.limit,
			DEPLOYMENT_LIMIT.windowMs,
		);
	}
	if (!rateLimit.allowed) {
		return NextResponse.json(
			{ message: "Too many pairing attempts. Wait a minute." },
			{
				status: rateLimit.statusCode ?? 429,
				headers: { "Retry-After": String(rateLimit.resetInSeconds) },
			},
		);
	}

	let body: z.infer<typeof bodySchema>;
	try {
		if (check.success) {
			const answer = await inspectDevice(check.data.probe);
			if (!answer) {
				return refuse(404, NOT_VALID);
			}
			return NextResponse.json(
				answer.pending ? { pending: true } : { grant: answer.grant },
				{ headers: { "Cache-Control": "no-store" } },
			);
		}

		if (!parsed.success) {
			return refuse(
				400,
				"Send the code and the server's address and token.",
			);
		}
		body = parsed.data;
	} catch {
		return refuse(400, "Send the code and the server's address and token.");
	}

	if (body.device && (body.code || !body.repo || !("relay" in body.server))) {
		return refuse(400, NOT_VALID);
	}
	const device = body.device
		? await inspectDevice(body.device, body.repo, body.server.token)
		: null;
	const code = body.code && normalizeLoopPairingCode(body.code);
	const pairing =
		device && !device.pending && device.claim
			? device.pairing
			: code
				? await consumeLoopPairing(loopPairingCodeHash(code))
				: null;
	if (!pairing) {
		return refuse(404, NOT_VALID);
	}

	try {
		const user = await db.user.findUnique({
			where: { id: pairing.userId },
			select: {
				id: true,
				email: true,
				name: true,
				banned: true,
				banExpires: true,
			},
		});
		// As the connect procedure checks its caller: may run agents on the
		// project (which also refuses a deleted organization), and an
		// administrator for a team server. Any refusal is the same 403.
		let organizationId: string | null = null;
		if (
			user &&
			!(user.banned && (!user.banExpires || user.banExpires > new Date()))
		) {
			try {
				organizationId = (
					await assertProjectPermission(
						pairing.projectId,
						user.id,
						Permissions.AGENT_EXECUTE,
					)
				).organizationId;
			} catch (error) {
				// (a refusal is a 403; anything else, a database that failed say,
				// is the 500 below, not a claim about the maker)
				if (!(error instanceof ORPCError)) {
					throw error;
				}
				organizationId = null;
			}
			if (
				organizationId &&
				pairing.scope === "TEAM" &&
				!(await requireOrgMembership(user.id, organizationId, [
					"owner",
					"admin",
				]))
			) {
				organizationId = null;
			}
		}
		if (!user || !organizationId) {
			return refuse(
				403,
				"The person who made this code can no longer connect a server to the project.",
			);
		}
		const connected = await connectLoopServerAs({
			organizationId,
			projectId: pairing.projectId,
			actor: { id: user.id, email: user.email, name: user.name ?? "" },
			name: pairing.name,
			scope: pairing.scope,
			...("relay" in body.server
				? {
						origin: LOOP_RELAY_ORIGIN,
						reportedStatus: body.server.status,
					}
				: { origin: trustedServerOrigin(body.server.url) }),
			token: body.server.token,
			pairingId: pairing.id,
			...(device && !device.pending && device.claim
				? { deviceClaim: device.claim }
				: {}),
		});
		return NextResponse.json(
			{
				connection: { id: connected.id, name: connected.name },
				notify: {
					url: connected.notify.url,
					secret: connected.notify.secret,
				},
				...(connected.relay ? { relay: connected.relay } : {}),
			},
			{ status: 201, headers: { "Cache-Control": "no-store" } },
		);
	} catch (error) {
		if (error instanceof ORPCError) {
			return refuse(statusOf(error), error.message);
		}
		return refuse(500, "Pairing failed. Make a new code and try again.");
	}
}
