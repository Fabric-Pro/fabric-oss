import { db } from "../../client";
import type { Prisma } from "../../generated/client";

/**
 * Pairing codes for Fabric Loop servers (`fabric-cli loop pair`). Only a
 * code's hash is kept; a code is used once, before it expires.
 */

export interface LoopPairing {
	id: string;
	projectId: string;
	userId: string;
	name: string;
	scope: "PRIVATE" | "TEAM";
	expiresAt: Date;
}

/**
 * Retires a person's unused codes for a project (spent now, never redeemable),
 * so making a new one leaves only that one open.
 */
export async function retireOpenLoopPairings(
	projectId: string,
	userId: string,
	now: Date = new Date(),
): Promise<number> {
	const { count } = await db.projectLoopPairing.updateMany({
		where: { projectId, userId, consumedAt: null },
		data: { consumedAt: now },
	});
	return count;
}

/** A new code for this project; the caller has checked who may make it. */
export async function createLoopPairing(input: {
	projectId: string;
	userId: string;
	name: string;
	scope: "PRIVATE" | "TEAM";
	codeHash: string;
	expiresAt: Date;
}): Promise<{ id: string; expiresAt: Date }> {
	return db.projectLoopPairing.create({
		data: input,
		select: { id: true, expiresAt: true },
	});
}

/**
 * Takes the code whose hash this is, if it is unused and unexpired: one
 * caller wins, every other gets null. A code is spent even if pairing then
 * fails, so it is never tried twice.
 */
export async function consumeLoopPairing(
	codeHash: string,
	now: Date = new Date(),
): Promise<LoopPairing | null> {
	const { count } = await db.projectLoopPairing.updateMany({
		where: { codeHash, consumedAt: null, expiresAt: { gt: now } },
		data: { consumedAt: now },
	});
	if (count !== 1) {
		return null;
	}
	const row = await db.projectLoopPairing.findUnique({
		where: { codeHash },
		select: {
			id: true,
			projectId: true,
			userId: true,
			name: true,
			scope: true,
			expiresAt: true,
		},
	});
	return row
		? { ...row, scope: row.scope === "TEAM" ? "TEAM" : "PRIVATE" }
		: null;
}

/** Records the connection a pairing created, in the same transaction. */
export async function completeLoopPairing(
	id: string,
	connectionId: string,
	client: Prisma.TransactionClient | typeof db = db,
): Promise<void> {
	await client.projectLoopPairing.update({
		where: { id },
		data: { connectionId },
	});
}

/** Removes codes that expired more than a day ago (any caller may sweep). */
export async function deleteExpiredLoopPairings(
	now: Date = new Date(),
): Promise<number> {
	const { count } = await db.projectLoopPairing.deleteMany({
		where: { expiresAt: { lt: new Date(now.getTime() - 86_400_000) } },
	});
	return count;
}
