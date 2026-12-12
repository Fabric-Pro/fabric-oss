import { db } from "../../client";

/**
 * The relay for Fabric Loop servers without a public address. Fabric queues a
 * request; the server collects it over its own signed long poll, runs it
 * against its API and sends the answer back; Fabric reads the answer and the
 * row goes. Request and answer arrive here already encrypted.
 */

/**
 * The address a relay connection is kept under. `.invalid` never resolves, so
 * nothing can reach a server through it by mistake: Fabric sends its requests
 * through the relay instead.
 */
export const LOOP_RELAY_ORIGIN = "https://loop-relay.invalid";

export function isLoopRelayOrigin(url: string): boolean {
	try {
		return new URL(url).origin === LOOP_RELAY_ORIGIN;
	} catch {
		return false;
	}
}

/**
 * Server-only, for the relay route: an active relay connection, with what the
 * route needs to check its signature (as `getLoopNotifyConfiguration`). Plain
 * `db`.
 */
export async function getLoopRelayConnection(connectionId: string) {
	const row = await db.projectRemoteAgentServer.findUnique({
		where: { id: connectionId },
		select: {
			id: true,
			kind: true,
			isActive: true,
			url: true,
			projectId: true,
			userId: true,
			scope: true,
			encryptedNotifySecret: true,
		},
	});
	if (
		!row ||
		row.kind !== "FABRIC_LOOP" ||
		!row.isActive ||
		row.url !== LOOP_RELAY_ORIGIN ||
		!row.encryptedNotifySecret
	) {
		return null;
	}
	return {
		connectionId: row.id,
		projectId: row.projectId,
		userId: row.userId,
		scope: (row.scope === "TEAM" ? "TEAM" : "PRIVATE") as
			| "PRIVATE"
			| "TEAM",
		encryptedNotifySecret: row.encryptedNotifySecret,
	};
}

/**
 * Takes a verified poll only if it is later than the connection's last one
 * (by the server's own signed clock), in one conditional write: a poll copied
 * from a log or a proxy, or sent twice, collects nothing. False otherwise.
 */
export async function acceptLoopRelayPoll(
	connectionId: string,
	at: Date,
): Promise<boolean> {
	const { count } = await db.projectRemoteAgentServer.updateMany({
		where: {
			id: connectionId,
			OR: [
				{ loopRelayPolledAt: null },
				{ loopRelayPolledAt: { lt: at } },
			],
		},
		data: { loopRelayPolledAt: at },
	});
	return count === 1;
}

/** Whether a poll is still the connection's latest (no newer one replaced it). */
export async function isLatestLoopRelayPoll(
	connectionId: string,
	at: Date,
): Promise<boolean> {
	const row = await db.projectRemoteAgentServer.findUnique({
		where: { id: connectionId },
		select: { loopRelayPolledAt: true },
	});
	return row?.loopRelayPolledAt?.getTime() === at.getTime();
}

/** How long a request waits to be collected and answered. */
export const LOOP_RELAY_REQUEST_TTL_MS = 60_000;

/** Requests waiting for one server at most: a server that is off fills no table. */
export const LOOP_RELAY_MAX_WAITING = 64;

/** Too many requests already wait for this server. */
export class LoopRelayBusy extends Error {
	constructor() {
		super("Too many requests are waiting for this Loop server");
		this.name = "LoopRelayBusy";
	}
}

export interface LoopRelayConnection {
	connectionId: string;
	projectId: string;
	userId: string;
	scope: "PRIVATE" | "TEAM";
}

/**
 * Queues a request for the connection's server; its id. Expired rows go first
 * (every connection's: a worker that died leaves its row behind), and a
 * server with too many waiting already is refused (`LoopRelayBusy`).
 */
export async function enqueueLoopRelayRequest(
	connection: LoopRelayConnection,
	encryptedRequest: string,
	now: Date = new Date(),
): Promise<string> {
	await deleteExpiredLoopRelayRequests(undefined, now);
	const waiting = await db.projectLoopRelayRequest.count({
		where: { connectionId: connection.connectionId },
	});
	if (waiting >= LOOP_RELAY_MAX_WAITING) {
		throw new LoopRelayBusy();
	}
	const row = await db.projectLoopRelayRequest.create({
		data: {
			connectionId: connection.connectionId,
			projectId: connection.projectId,
			userId: connection.userId,
			scope: connection.scope,
			request: encryptedRequest,
			expiresAt: new Date(now.getTime() + LOOP_RELAY_REQUEST_TTL_MS),
		},
		select: { id: true },
	});
	return row.id;
}

/**
 * Takes up to `max` of the connection's waiting requests, oldest first, for
 * the server that asked. Each is claimed by one conditional write, so two
 * polls (two portal replicas, a poll repeated) never both take one.
 */
export async function claimLoopRelayRequests(
	connectionId: string,
	max = 8,
	now: Date = new Date(),
): Promise<Array<{ id: string; request: string }>> {
	const waiting = await db.projectLoopRelayRequest.findMany({
		where: { connectionId, claimedAt: null, expiresAt: { gt: now } },
		orderBy: { createdAt: "asc" },
		take: max,
		select: { id: true, request: true },
	});
	const claimed: Array<{ id: string; request: string }> = [];
	for (const row of waiting) {
		const { count } = await db.projectLoopRelayRequest.updateMany({
			where: { id: row.id, connectionId, claimedAt: null },
			data: { claimedAt: now },
		});
		if (count === 1) {
			claimed.push(row);
		}
	}
	return claimed;
}

/**
 * Keeps the server's answer to a request it collected: only once, only for
 * this connection, and only while the request is still waited for. False
 * otherwise.
 */
export async function answerLoopRelayRequest(
	connectionId: string,
	id: string,
	status: number,
	encryptedResponse: string,
	now: Date = new Date(),
): Promise<boolean> {
	const { count } = await db.projectLoopRelayRequest.updateMany({
		where: {
			id,
			connectionId,
			claimedAt: { not: null },
			respondedAt: null,
			expiresAt: { gt: now },
		},
		data: { status, response: encryptedResponse, respondedAt: now },
	});
	return count === 1;
}

/** The answer once there is one (and the row is gone); null until then. */
export async function takeLoopRelayAnswer(
	id: string,
): Promise<{ status: number; response: string } | null> {
	const row = await db.projectLoopRelayRequest.findUnique({
		where: { id },
		select: { status: true, response: true, respondedAt: true },
	});
	if (!row?.respondedAt || row.status === null || row.response === null) {
		return null;
	}
	await db.projectLoopRelayRequest.deleteMany({ where: { id } });
	return { status: row.status, response: row.response };
}

/** Drops every request queued for a connection (it was disconnected). */
export async function dropLoopRelayRequestsOf(
	connectionId: string,
): Promise<void> {
	await db.projectLoopRelayRequest.deleteMany({ where: { connectionId } });
}

/** Drops a request nobody waits for any more (it timed out). */
export async function dropLoopRelayRequest(id: string): Promise<void> {
	await db.projectLoopRelayRequest.deleteMany({ where: { id } });
}

/**
 * Drops expired requests (each is waited for a minute at most): a
 * connection's, or every one. Its waiter dropped it already unless it died.
 */
export async function deleteExpiredLoopRelayRequests(
	connectionId?: string,
	now: Date = new Date(),
): Promise<number> {
	const { count } = await db.projectLoopRelayRequest.deleteMany({
		where: {
			expiresAt: { lte: now },
			...(connectionId ? { connectionId } : {}),
		},
	});
	return count;
}
