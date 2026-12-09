/**
 * Notifications from a connected Fabric Loop server: "this item changed".
 *
 * The message is only a hint. It is checked (the connection's notification
 * secret signs `<t>.<body>`, and `t` must be recent) and then wakes the run's
 * workflow, which reads the item itself with its own token. Nothing in the
 * message is written anywhere, so a replayed or repeated message only causes
 * an earlier read, and a lost one only a later one (the workflow polls too).
 *
 * Answers: 404 while the Loop is off; one 401 for every message that can't
 * be verified (an unknown, inactive or bridge connection, an unreadable
 * secret, a bad or old signature), so it says nothing about which
 * connections exist; 400 for a verified message of another shape; 202 once
 * accepted, whether or not a run was woken (a message whose `external` ids
 * aren't the run's wakes nothing); 503 when Temporal can't be reached, so
 * the Loop sends it again.
 */

import { createHash } from "node:crypto";
import { checkRateLimit, RATE_LIMIT_PRESETS } from "@repo/api/lib/rate-limit";
import { codingRunWorkflowId } from "@repo/api/modules/coding-runs/lib/workflow-id";
import { db, getLoopNotifyConfiguration } from "@repo/database";
import { getTemporalClient } from "@repo/temporal";
import { isFabricLoopProviderEnabled } from "@repo/temporal/coding-execution-rollout";
import { decryptApiKey } from "@repo/utils";
import { NextResponse } from "next/server";
import { z } from "zod";
import { parseLoopSignature, signatureMatches } from "../lib";

const MAX_BODY_BYTES = 64 * 1024;
const ACTIVE_STATUSES = [
	"QUEUED",
	"STARTING",
	"RUNNING",
	"AWAITING_APPROVAL",
	"AWAITING_REVIEW",
	"PR_OPENED",
] as const;

const eventSchema = z.object({
	type: z.literal("loop.item.changed"),
	id: z.string().min(1).max(300),
	item: z.object({
		id: z.string().min(1).max(200),
		external: z
			.object({
				runId: z.string().optional(),
				projectId: z.string().optional(),
			})
			.passthrough()
			.optional(),
	}),
});

function accepted() {
	return NextResponse.json({ accepted: true }, { status: 202 });
}

function unauthorized() {
	return NextResponse.json({ accepted: false }, { status: 401 });
}

function secretOf(encrypted: string): string | null {
	try {
		return decryptApiKey(encrypted);
	} catch {
		return null;
	}
}

function rateLimitKey(request: Request, connectionId: string): string {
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
	return `loop-events:${connectionId}:${
		client ??
		createHash("sha256")
			.update(request.headers.get("user-agent") ?? "")
			.digest("hex")
			.slice(0, 16)
	}`;
}

async function readBody(request: Request): Promise<string | null> {
	if (!request.body) {
		return "";
	}
	const reader = request.body.getReader();
	const decoder = new TextDecoder();
	let size = 0;
	let body = "";
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) {
				return body + decoder.decode();
			}
			size += value.byteLength;
			if (size > MAX_BODY_BYTES) {
				await reader.cancel();
				return null;
			}
			body += decoder.decode(value, { stream: true });
		}
	} finally {
		reader.releaseLock();
	}
}

export async function POST(
	request: Request,
	context: { params: Promise<{ connectionId: string }> },
) {
	const { connectionId } = await context.params;
	if (!isFabricLoopProviderEnabled()) {
		return NextResponse.json({ accepted: false }, { status: 404 });
	}
	const { limit, windowMs } = RATE_LIMIT_PRESETS.webhook;
	const rateLimit = await checkRateLimit(
		rateLimitKey(request, connectionId),
		limit,
		windowMs,
	);
	if (!rateLimit.allowed) {
		return NextResponse.json(
			{ accepted: false },
			{
				status: rateLimit.statusCode ?? 429,
				headers: { "Retry-After": String(rateLimit.resetInSeconds) },
			},
		);
	}
	if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
		return NextResponse.json({ accepted: false }, { status: 413 });
	}
	const body = await readBody(request);
	if (body === null) {
		return NextResponse.json({ accepted: false }, { status: 413 });
	}

	// A malformed or old signature is refused before anything is looked up.
	const signature = parseLoopSignature(
		request.headers.get("x-fabric-loop-signature"),
		Date.now(),
	);
	if (!signature) {
		return unauthorized();
	}
	const config = await getLoopNotifyConfiguration(connectionId);
	const secret = config ? secretOf(config.encryptedNotifySecret) : null;
	if (!config || !secret || !signatureMatches(signature, body, secret)) {
		return unauthorized();
	}

	let event: z.infer<typeof eventSchema>;
	try {
		const parsed = eventSchema.safeParse(JSON.parse(body));
		if (!parsed.success) {
			return NextResponse.json({ accepted: false }, { status: 400 });
		}
		event = parsed.data;
	} catch {
		return NextResponse.json({ accepted: false }, { status: 400 });
	}

	// Item ids are the Loop server's own, so the run is found within this
	// connection only: its project, then its pinned server.
	const runs = await db.codingRun.findMany({
		where: {
			organizationId: config.organizationId,
			projectId: config.projectId,
			provider: "LOOP",
			providerSessionId: event.item.id,
			status: { in: [...ACTIVE_STATUSES] },
		},
		select: { id: true, workflowId: true, providerMetadata: true },
		take: 5,
	});
	const run = runs.find(
		(candidate) =>
			(
				candidate.providerMetadata as {
					executionTarget?: { connectionId?: unknown };
				} | null
			)?.executionTarget?.connectionId === config.connectionId,
	);
	// The message must name this run and project too (the Loop echoes the
	// ids it was given), or nothing is woken.
	const external = event.item.external;
	if (
		!run ||
		external?.runId !== run.id ||
		external?.projectId !== config.projectId
	) {
		return accepted();
	}
	try {
		const temporal = await getTemporalClient();
		// The id is derivable from the row if persisting it failed.
		await temporal.workflow
			.getHandle(run.workflowId ?? codingRunWorkflowId(run.id))
			.signal("loopNudge");
	} catch (error) {
		// A workflow that ended has nothing to wake; anything else, the Loop
		// sends again (and the workflow polls meanwhile).
		if (
			!(error instanceof Error && error.name === "WorkflowNotFoundError")
		) {
			return NextResponse.json({ accepted: false }, { status: 503 });
		}
	}
	return accepted();
}
