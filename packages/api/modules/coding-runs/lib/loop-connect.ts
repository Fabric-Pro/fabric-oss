import { createHash, randomBytes, randomInt } from "node:crypto";
import { ORPCError } from "@orpc/client";
import {
	completeLoopPairing,
	createCredential,
	createLoopServer,
	db,
	LOOP_RELAY_ORIGIN,
	recordAuditTx,
} from "@repo/database";
import { agentEndpointRefusal } from "@repo/utils/agent-endpoint";
import { toAbsoluteUrl } from "@repo/utils/base-url";
import { credentialAuditMetadata } from "../../credential-manager/lib/context";

/** A Fabric Agents API token: `fab_` and its body (fabric-agents `tokens.ts`). */
export const LOOP_TOKEN = /^fab_[A-Za-z0-9_-]{20,200}$/;

/** The Loop server's files for notifications, in its data folder. */
export const LOOP_NOTIFY_FILES = {
	config: "notify.json",
	secret: "notify-secret",
} as const;

export function loopNotifyUrl(connectionId: string): string {
	return toAbsoluteUrl(`/api/loop/events/${connectionId}`);
}

/** A server's origin under the bridge's rules, or BAD_REQUEST. */
/** Where a relay server collects Fabric's requests (signed like its notifications). */
function loopRelayUrl(connectionId: string): string {
	return toAbsoluteUrl(`/api/loop/relay/${connectionId}`);
}

export function trustedServerOrigin(raw: string): string {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new ORPCError("BAD_REQUEST", {
			message: "Use a trusted HTTPS server origin.",
		});
	}
	const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
	if (
		url.username ||
		url.password ||
		url.search ||
		url.hash ||
		url.pathname !== "/" ||
		(url.protocol !== "https:" &&
			!(
				url.protocol === "http:" &&
				loopback &&
				process.env.NODE_ENV !== "production"
			)) ||
		agentEndpointRefusal(url.href) ||
		// (the relay's own address: a relay connection is made only by pairing)
		url.origin === LOOP_RELAY_ORIGIN
	) {
		throw new ORPCError("BAD_REQUEST", {
			message:
				"Use a trusted HTTPS server origin. Private networks must be allowed by the deployment administrator.",
		});
	}
	return url.origin;
}

/**
 * Why a Loop server's status could not be read. Its 404 says nothing of why,
 * so its readiness is asked: the Loop off in the token's workspace is one of
 * its checks, and a server that answers neither hasn't the Loop set up (or is
 * an older version).
 */
async function describeLoopVerificationError(
	error: unknown,
	readiness: () => Promise<{
		checks: Array<{ id: string; status: string }>;
	} | null>,
): Promise<string> {
	const name = error instanceof Error ? error.name : "";
	if (name === "AuthError") {
		return "The Loop server refused the token. Check that it is a Fabric Agents API token with loop:submit, loop:read and loop:approve.";
	}
	if (name === "LoopItemUnavailable") {
		const answer = await readiness().catch(() => undefined);
		if (
			answer?.checks.some(
				(check) => check.id === "enabled" && check.status !== "ok",
			)
		) {
			return "The Loop is off in this token's workspace. Turn it on there (fabric-cli loop on), then connect again.";
		}
		return "The Loop isn't set up on that server (or it runs an older Fabric Agents). Set it up there (fabric-cli loop setup), then connect again.";
	}
	return "Could not reach the Loop server. Check its URL and network access.";
}

export interface LoopConnectActor {
	id: string;
	email: string;
	name: string;
}

/**
 * Connects a Fabric Loop server for `actor`, who may (the caller checked):
 * asks the server for its status with the token, then creates the token's
 * Credential (ADR-026), the server row and both audit rows in one
 * transaction (and, when pairing, marks the pairing done in it). Only the
 * inbound notification secret is kept on the row, encrypted; it and the
 * notification address are returned once.
 */
export async function connectLoopServerAs(input: {
	organizationId: string;
	projectId: string;
	actor: LoopConnectActor;
	name: string;
	scope: "PRIVATE" | "TEAM";
	/**
	 * Already a trusted origin (`trustedServerOrigin`), or `LOOP_RELAY_ORIGIN`
	 * for a server without a public address.
	 */
	origin: string;
	/** A relay server's own status report: Fabric cannot ask it yet. */
	reportedStatus?: unknown;
	token: string;
	pairingId?: string;
	deviceClaim?: {
		codeHash: string;
		receipt: string;
		secret: string;
		connectionId: string | null;
	};
}) {
	const { organizationId, origin, actor } = input;
	const { LoopClient, loopSubmissionRefusal, parseLoopStatus } = await import(
		"@repo/temporal/coding-execution"
	);
	const relay = origin === LOOP_RELAY_ORIGIN;
	let refusal: string | null;
	if (relay) {
		// Fabric cannot reach this server: it checks what the server reported
		// instead. A server could say anything here, as it could answer
		// anything when asked; the check is that it is set up, not a proof.
		const reported = parseLoopStatus(input.reportedStatus);
		if (!reported) {
			throw new ORPCError("BAD_REQUEST", {
				message:
					"The server sent no status Fabric understands. Update Fabric Agents on the server.",
			});
		}
		refusal = loopSubmissionRefusal(reported);
	} else {
		const client = new LoopClient(origin, input.token);
		try {
			refusal = loopSubmissionRefusal(await client.status());
		} catch (error) {
			throw new ORPCError("SERVICE_UNAVAILABLE", {
				message: await describeLoopVerificationError(error, () =>
					client.readiness(),
				),
			});
		}
	}
	if (refusal) {
		throw new ORPCError("PRECONDITION_FAILED", { message: refusal });
	}

	const notifySecret =
		input.deviceClaim?.secret ?? randomBytes(32).toString("base64url");
	const ownerUserId = input.scope === "TEAM" ? null : actor.id;
	const auditActor = {
		type: "user" as const,
		userId: actor.id,
		emailSnapshot: actor.email,
		nameSnapshot: actor.name,
	};
	const server = await db.$transaction(async (tx) => {
		if (input.deviceClaim?.connectionId) {
			const prior = await tx.projectRemoteAgentServer.findFirst({
				where: {
					id: input.deviceClaim.connectionId,
					projectId: input.projectId,
					userId: actor.id,
					scope: input.scope,
					kind: "FABRIC_LOOP",
					isActive: true,
					url: LOOP_RELAY_ORIGIN,
				},
				select: {
					id: true,
					userId: true,
					name: true,
					scope: true,
					kind: true,
					url: true,
					profileId: true,
				},
			});
			if (!prior) {
				throw new ORPCError("NOT_FOUND");
			}
			return prior;
		}
		const credential = await createCredential(
			{
				organizationId,
				userId: ownerUserId,
				sharing: ownerUserId === null ? "ORGANIZATION" : "PRIVATE",
				provider: "CUSTOM",
				kind: "API_KEY",
				principal: "USER",
				label: `Fabric Loop: ${input.name}`.slice(0, 120),
				origin,
				scopes: [],
				secret: { token: input.token },
				createdByUserId: actor.id,
			},
			tx,
		);
		await recordAuditTx(tx, {
			action:
				ownerUserId === null
					? "org.credential.created"
					: "account.credential.created",
			actor: auditActor,
			organizationId,
			resource: {
				type: "credential",
				id: credential.id,
				name: credential.label,
			},
			metadata: credentialAuditMetadata(credential),
		});
		const created = await createLoopServer(
			{
				projectId: input.projectId,
				userId: actor.id,
				name: input.name,
				scope: input.scope,
				url: origin,
				credentialId: credential.id,
				notifySecret,
			},
			tx,
		);
		if (input.deviceClaim) {
			// Compare and spend inside the transaction. Concurrent cancellation,
			// expiry or another redemption rolls back the entire connection.
			const result = await tx.projectLoopPairing.updateMany({
				where: {
					id: input.pairingId,
					projectId: input.projectId,
					userId: actor.id,
					scope: input.scope,
					codeHash: input.deviceClaim.codeHash,
					consumedAt: null,
					expiresAt: { gt: new Date() },
				},
				data: {
					codeHash: input.deviceClaim.receipt,
					consumedAt: new Date(),
					connectionId: created.id,
				},
			});
			if (result.count !== 1) {
				throw new ORPCError("CONFLICT", {
					message: "Pairing changed. Check the request in Fabric.",
				});
			}
		} else if (input.pairingId) {
			await completeLoopPairing(input.pairingId, created.id, tx);
		}
		await recordAuditTx(tx, {
			action: "project.updated",
			category: "project",
			actor: auditActor,
			organizationId,
			projectId: input.projectId,
			resource: { type: "project", id: input.projectId },
			metadata: {
				operation: "remote_server_connected",
				connectionId: created.id,
				scope: created.scope,
				kind: "FABRIC_LOOP",
				...(input.pairingId ? { pairingId: input.pairingId } : {}),
			},
		});
		return created;
	});
	const { userId: _owner, ...publicServer } = server;
	return {
		...publicServer,
		notify: {
			url: loopNotifyUrl(server.id),
			secret: notifySecret,
			files: LOOP_NOTIFY_FILES,
		},
		...(relay ? { relay: { url: loopRelayUrl(server.id) } } : {}),
	};
}

/** Pairing codes: eight letters and digits a person reads aloud without mixing up (no 0/O, 1/I/L). */
const PAIRING_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const LOOP_PAIRING_MINUTES = 10;

export function newLoopPairingCode(): string {
	let code = "";
	for (let i = 0; i < 8; i++) {
		code += PAIRING_ALPHABET[randomInt(PAIRING_ALPHABET.length)];
	}
	return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** `ABCD-2345` from what a person or server typed, or null. */
export function normalizeLoopPairingCode(raw: string): string | null {
	const compact = raw.trim().toUpperCase().replace(/[\s-]/g, "");
	return /^[A-Z0-9]{8}$/.test(compact)
		? `${compact.slice(0, 4)}-${compact.slice(4)}`
		: null;
}

export function loopPairingCodeHash(code: string): string {
	return createHash("sha256").update(code).digest("hex");
}
