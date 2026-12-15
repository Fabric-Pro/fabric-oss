import { decryptApiKey, encryptApiKey } from "@repo/utils";
import { db } from "../../client";
import type { Prisma } from "../../generated/client";

export type RemoteAgentServerKindName = "SESSIONS_BRIDGE" | "FABRIC_LOOP";

export interface RemoteAgentTarget {
	name?: string;
	url: string;
	profileId: string;
	connectionId?: string;
	projectId?: string;
	organizationId?: string;
	userId?: string;
}

/**
 * A Fabric Loop server pinned on a run (`providerMetadata.executionTarget`).
 * It has no profile: the Loop picks its own roles.
 */
export interface LoopServerTarget {
	kind: "FABRIC_LOOP";
	name?: string;
	url: string;
	connectionId: string;
	projectId: string;
	organizationId: string;
	userId: string;
}

/** Never a secret column: callers return this shape to browsers. */
const publicFields = {
	id: true,
	name: true,
	scope: true,
	kind: true,
	userId: true,
	url: true,
	profileId: true,
	isActive: true,
} as const;

function isDormant(server: {
	kind: string;
	url: string;
	createdAt: Date;
	loopRelayPolledAt: Date | null;
}) {
	return (
		server.kind === "FABRIC_LOOP" &&
		server.url === "https://loop-relay.invalid" &&
		(server.loopRelayPolledAt ?? server.createdAt).getTime() <
			Date.now() - 30 * 86400000
	);
}

export async function listRemoteAgentServers(
	projectId: string,
	userId: string,
	kinds: readonly RemoteAgentServerKindName[] = ["SESSIONS_BRIDGE"],
) {
	const servers = await db.projectRemoteAgentServer.findMany({
		where: {
			projectId,
			isActive: true,
			kind: { in: [...kinds] },
			OR: [{ userId }, { scope: "TEAM" }],
		},
		select: { ...publicFields, createdAt: true, loopRelayPolledAt: true },
		orderBy: { name: "asc" },
	});
	return servers.map(({ createdAt, loopRelayPolledAt, ...row }) => ({
		...row,
		...(loopRelayPolledAt
			? { lastContactAt: loopRelayPolledAt.toISOString() }
			: {}),
		...(isDormant({ ...row, createdAt, loopRelayPolledAt })
			? { dormant: true }
			: {}),
	}));
}

export async function getRemoteAgentServerForActor(
	id: string,
	projectId: string,
	userId: string,
) {
	const server = await db.projectRemoteAgentServer.findFirst({
		where: {
			id,
			projectId,
			isActive: true,
			OR: [{ userId }, { scope: "TEAM" }],
		},
		select: { ...publicFields, createdAt: true, loopRelayPolledAt: true },
	});
	if (!server) {
		return null;
	}
	const {
		createdAt: _createdAt,
		loopRelayPolledAt: _lastContact,
		...row
	} = server;
	return { ...row, ...(isDormant(server) ? { dormant: true } : {}) };
}

export async function createRemoteAgentServer(input: {
	projectId: string;
	userId: string;
	name: string;
	scope: "PRIVATE" | "TEAM";
	url: string;
	profileId: string;
	secret: string;
}) {
	const { secret, ...data } = input;
	return db.projectRemoteAgentServer.create({
		data: {
			...data,
			kind: "SESSIONS_BRIDGE",
			encryptedSecret: encryptApiKey(secret),
		},
		select: publicFields,
	});
}

/**
 * A Fabric Loop server. Its API token is the `Credential` the caller created in
 * the same transaction (ADR-026); only the inbound notification secret is kept
 * here, encrypted.
 */
export async function createLoopServer(
	input: {
		projectId: string;
		userId: string;
		name: string;
		scope: "PRIVATE" | "TEAM";
		url: string;
		credentialId: string;
		notifySecret: string;
	},
	client: Prisma.TransactionClient | typeof db = db,
) {
	const { notifySecret, ...data } = input;
	return client.projectRemoteAgentServer.create({
		data: {
			...data,
			kind: "FABRIC_LOOP",
			encryptedNotifySecret: encryptApiKey(notifySecret),
		},
		select: publicFields,
	});
}

/** A new notification secret for an active Loop server; the old one stops at once. */
export async function rotateLoopNotifySecret(
	id: string,
	projectId: string,
	notifySecret: string,
	client: Prisma.TransactionClient | typeof db = db,
) {
	const { count } = await client.projectRemoteAgentServer.updateMany({
		where: { id, projectId, kind: "FABRIC_LOOP", isActive: true },
		data: { encryptedNotifySecret: encryptApiKey(notifySecret) },
	});
	return count === 1;
}

/** Connections are immutable: changing endpoint/profile requires a new connection. */
export async function disableRemoteAgentServer(id: string, projectId: string) {
	return db.projectRemoteAgentServer.updateMany({
		where: { id, projectId, isActive: true },
		data: { isActive: false },
	});
}

/** Server-only lookup. Never put this result in API responses or workflow history. */
export async function getRemoteAgentServerSecret(
	target: RemoteAgentTarget,
	requireActive = false,
) {
	if (
		!target.connectionId ||
		!target.projectId ||
		!target.organizationId ||
		!target.userId
	) {
		throw new Error("Remote server binding is incomplete");
	}
	const row = await db.projectRemoteAgentServer.findFirst({
		where: {
			id: target.connectionId,
			projectId: target.projectId,
			project: { organizationId: target.organizationId },
		},
	});
	// Disabled connections remain usable for observing/stopping existing sessions.
	// Admission and continuation independently require an active connection.
	if (
		!row ||
		row.kind !== "SESSIONS_BRIDGE" ||
		!row.encryptedSecret ||
		(requireActive && !row.isActive) ||
		row.url !== target.url ||
		row.profileId !== target.profileId ||
		(row.scope !== "TEAM" && row.userId !== target.userId)
	) {
		throw new Error(
			"Remote server binding changed; recover on the original server",
		);
	}
	return decryptApiKey(row.encryptedSecret);
}

/**
 * Server-only. The Loop server a run is pinned to, checked against the pin:
 * the same project, organization, kind and URL, and a PRIVATE server still its
 * starter's. Returns the credential to resolve, never the token itself.
 * Disabled servers still answer reads and cancels; admission and answers pass
 * `requireActive`.
 */
export async function getLoopServerBinding(
	target: LoopServerTarget,
	requireActive = false,
) {
	if (
		target.kind !== "FABRIC_LOOP" ||
		!target.connectionId ||
		!target.projectId ||
		!target.organizationId ||
		!target.userId
	) {
		throw new Error("Loop server binding is incomplete");
	}
	const row = await db.projectRemoteAgentServer.findFirst({
		where: {
			id: target.connectionId,
			projectId: target.projectId,
			project: { organizationId: target.organizationId },
		},
		select: {
			kind: true,
			isActive: true,
			url: true,
			scope: true,
			userId: true,
			credentialId: true,
		},
	});
	if (
		!row ||
		row.kind !== "FABRIC_LOOP" ||
		!row.credentialId ||
		(requireActive && !row.isActive) ||
		row.url !== target.url ||
		(row.scope !== "TEAM" && row.userId !== target.userId)
	) {
		throw new Error(
			"Loop server binding changed; recover on the original server",
		);
	}
	return {
		credentialId: row.credentialId,
		scope: row.scope as "PRIVATE" | "TEAM",
		ownerId: row.userId,
		isActive: row.isActive,
	};
}

/**
 * Server-only, for the unauthenticated notification route: what it needs to
 * check a signature and find the run, and nothing else. Plain `db`, as
 * `getProjectQaWebhookConfiguration` reads its webhook secret.
 */
export async function getLoopNotifyConfiguration(connectionId: string) {
	const row = await db.projectRemoteAgentServer.findUnique({
		where: { id: connectionId },
		select: {
			id: true,
			kind: true,
			isActive: true,
			projectId: true,
			encryptedNotifySecret: true,
			project: { select: { organizationId: true } },
		},
	});
	if (
		!row ||
		row.kind !== "FABRIC_LOOP" ||
		!row.isActive ||
		!row.encryptedNotifySecret ||
		!row.project.organizationId
	) {
		return null;
	}
	return {
		connectionId: row.id,
		projectId: row.projectId,
		organizationId: row.project.organizationId,
		encryptedNotifySecret: row.encryptedNotifySecret,
	};
}
