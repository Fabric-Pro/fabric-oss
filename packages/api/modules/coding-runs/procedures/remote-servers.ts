import { randomBytes } from "node:crypto";
import { ORPCError } from "@orpc/client";
import {
	createCredential,
	createLoopServer,
	createRemoteAgentServer,
	db,
	disableRemoteAgentServer,
	listRemoteAgentServers,
	type RemoteAgentServerKindName,
	recordAuditTx,
	rotateLoopNotifySecret,
} from "@repo/database";
import {
	isFabricAgentsBridgeEnabled,
	isFabricLoopProviderEnabled,
} from "@repo/temporal/coding-execution-rollout";
import { agentEndpointRefusal } from "@repo/utils/agent-endpoint";
import { toAbsoluteUrl } from "@repo/utils/base-url";
import { z } from "zod";
import { recordAuditFromRequest } from "../../../lib/audit";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";
import { credentialAuditMetadata } from "../../credential-manager/lib/context";
import { requireOrgMembership } from "../../organizations/lib/membership";
import { requireRemoteServerAccess } from "../lib/remote-server-access";

const projectInput = z.object({
	projectId: z.string(),
	organizationId: z.string().nullable().optional(),
});
const base = tenantProtectedProcedure.use(
	requireProjectPermission(Permissions.AGENT_EXECUTE),
);

const KNOWN_READINESS_CHECKS = new Set([
	"workspace",
	"registry",
	"wholeRunCancellation",
	"permissionPolicy",
	"git",
	"provider",
]);

const GENERIC_VERIFICATION_FAILURE_MESSAGE =
	"Could not verify this server. Check its URL, service secret, protocol version, and network access.";

function describeRemoteServerVerificationError(err: unknown): string {
	const code =
		typeof err === "object" && err !== null && "code" in err
			? (err as { code?: unknown }).code
			: undefined;
	const message = err instanceof Error ? err.message : "";

	if (
		code === "AUTH_ERROR" ||
		/Execution readiness authorization failed/i.test(message)
	) {
		return "The server rejected the execution service secret. Confirm that BACKGROUND_AGENTS_INTERNAL_SECRET on the server matches this secret (the Web UI token FABRIC_SERVER_TOKEN is separate) and try again.";
	}

	const readinessChecksMatch =
		/^Execution readiness checks failed(?::\s*(.+))?$/.exec(message);
	if (readinessChecksMatch) {
		const rawChecks = readinessChecksMatch[1]
			? readinessChecksMatch[1]
					.split(",")
					.map((item) => item.trim())
					.filter((item) => KNOWN_READINESS_CHECKS.has(item))
			: [];
		const uniqueChecks = Array.from(new Set(rawChecks));
		const missingWorkspace = uniqueChecks.includes("workspace");
		const otherChecks = uniqueChecks.filter((item) => item !== "workspace");

		if (missingWorkspace && otherChecks.length === 0) {
			return "This Fabric Agents server is reachable, but it has no workspace yet. Open the server Web UI or Fabric Agents Desktop, create a workspace, and verify again.";
		}
		if (missingWorkspace && otherChecks.length > 0) {
			return `This Fabric Agents server is reachable, but it has no workspace yet and failed readiness checks (${otherChecks.join(", ")}). Create a workspace on the server, check its configuration, and verify again.`;
		}
		if (otherChecks.length > 0) {
			return `This Fabric Agents server is reachable, but readiness checks failed (${otherChecks.join(", ")}). Check the server configuration and version, then verify again.`;
		}
		return "This Fabric Agents server is reachable, but its readiness check reported not ready. Create a workspace on the server, check its configuration, and verify again.";
	}

	return GENERIC_VERIFICATION_FAILURE_MESSAGE;
}

async function projectOrganization(projectId: string) {
	const project = await db.project.findUnique({
		where: { id: projectId },
		select: { organizationId: true },
	});
	if (!project?.organizationId) {
		throw new ORPCError("NOT_FOUND", {
			message: "Organization project not found",
		});
	}
	return project.organizationId;
}

/** A Fabric Agents API token: `fab_` and its body (fabric-agents `tokens.ts`). */
const LOOP_TOKEN = /^fab_[A-Za-z0-9_-]{20,200}$/;

/** The Loop server's files for notifications, in its data folder. */
const LOOP_NOTIFY_FILES = {
	config: "notify.json",
	secret: "notify-secret",
} as const;

function loopNotifyUrl(connectionId: string): string {
	return toAbsoluteUrl(`/api/loop/events/${connectionId}`);
}

/** A server's origin under the bridge's rules, or BAD_REQUEST. */
function trustedServerOrigin(raw: string): string {
	const url = new URL(raw);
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
		agentEndpointRefusal(url.href)
	) {
		throw new ORPCError("BAD_REQUEST", {
			message:
				"Use a trusted HTTPS server origin. Private networks must be allowed by the deployment administrator.",
		});
	}
	return url.origin;
}

function describeLoopVerificationError(error: unknown): string {
	const name = error instanceof Error ? error.name : "";
	if (name === "AuthError") {
		return "The Loop server refused the token. Check that it is a Fabric Agents API token with loop:submit, loop:read and loop:approve.";
	}
	if (name === "LoopItemUnavailable") {
		return "The Loop is off on that server, or the token is for another workspace. Turn the Loop on and check the token.";
	}
	return "Could not reach the Loop server. Check its URL and network access.";
}

export const listRemoteServersProcedure = base
	.route({
		method: "GET",
		path: "/coding-runs/remote-servers",
		tags: ["CodingRuns"],
	})
	.input(projectInput)
	.handler(async ({ input, context }) => {
		const bridgeEnabled = isFabricAgentsBridgeEnabled();
		const loopEnabled = isFabricLoopProviderEnabled();
		if (!bridgeEnabled && !loopEnabled) {
			return {
				enabled: false,
				bridgeEnabled,
				loopEnabled,
				hasDefaultServer: false,
				canShare: false,
				servers: [],
			};
		}
		const organizationId = await projectOrganization(input.projectId);
		const admin = await requireOrgMembership(
			context.user.id,
			organizationId,
			["owner", "admin"],
		);
		const { getBackgroundAgentsUrl, getBackgroundAgentsSecret } =
			await import("@repo/temporal/coding-execution");
		// The default is the bridge's own environment server: with only the
		// Loop on, a server must be chosen.
		let hasDefaultServer = false;
		if (bridgeEnabled) {
			try {
				hasDefaultServer = Boolean(
					getBackgroundAgentsUrl() && getBackgroundAgentsSecret(),
				);
			} catch {
				// Missing or invalid deployment configuration requires a registered server.
			}
		}
		const kinds: RemoteAgentServerKindName[] = [
			...(bridgeEnabled ? (["SESSIONS_BRIDGE"] as const) : []),
			...(loopEnabled ? (["FABRIC_LOOP"] as const) : []),
		];
		return {
			hasDefaultServer,
			enabled: true,
			bridgeEnabled,
			loopEnabled,
			canShare: !!admin,
			servers: (
				await listRemoteAgentServers(
					input.projectId,
					context.user.id,
					kinds,
				)
			).map(({ userId, ...row }) => ({
				...row,
				ownedByCaller: userId === context.user.id,
			})),
		};
	});

export const connectRemoteServerProcedure = base
	.route({
		method: "POST",
		path: "/coding-runs/remote-servers",
		tags: ["CodingRuns"],
	})
	.input(
		projectInput.extend({
			name: z.string().trim().min(1).max(80),
			scope: z.enum(["PRIVATE", "TEAM"]),
			url: z.string().url().max(500),
			kind: z
				.enum(["SESSIONS_BRIDGE", "FABRIC_LOOP"])
				.default("SESSIONS_BRIDGE"),
			/** The bridge's service secret. */
			secret: z.string().min(32).max(4096).optional(),
			/** A Fabric Loop server's API token (`fab_…`). */
			token: z.string().regex(LOOP_TOKEN).optional(),
		}),
	)
	.handler(async ({ input, context }) => {
		if (input.kind === "FABRIC_LOOP") {
			return connectLoopServer(input, context);
		}
		if (!input.secret) {
			throw new ORPCError("BAD_REQUEST", {
				message: "Enter the server's execution service secret.",
			});
		}
		if (!isFabricAgentsBridgeEnabled()) {
			throw new ORPCError("PRECONDITION_FAILED", {
				message:
					"Fabric remote execution is not enabled on this deployment.",
			});
		}
		const organizationId = await projectOrganization(input.projectId);
		if (
			input.scope === "TEAM" &&
			!(await requireOrgMembership(context.user.id, organizationId, [
				"owner",
				"admin",
			]))
		) {
			throw new ORPCError("FORBIDDEN", {
				message:
					"An organization administrator must connect a team server.",
			});
		}
		const normalized = trustedServerOrigin(input.url);
		const { FabricBackgroundAdapter } = await import(
			"@repo/temporal/coding-execution"
		);
		let profileId: string;
		try {
			const result = await new FabricBackgroundAdapter(undefined, {
				url: normalized,
				secret: input.secret,
			}).executionReadiness();
			profileId = result.profileId;
		} catch (err) {
			throw new ORPCError("SERVICE_UNAVAILABLE", {
				message: describeRemoteServerVerificationError(err),
			});
		}
		const server = await createRemoteAgentServer({
			projectId: input.projectId,
			userId: context.user.id,
			name: input.name,
			scope: input.scope,
			url: normalized,
			profileId,
			secret: input.secret,
		});
		recordAuditFromRequest(context, {
			action: "project.updated",
			category: "project",
			organizationId,
			projectId: input.projectId,
			resource: { type: "project", id: input.projectId },
			metadata: {
				operation: "remote_server_connected",
				connectionId: server.id,
				scope: server.scope,
			},
		});
		const { userId: _owner, ...publicServer } = server;
		return publicServer;
	});

export const disconnectRemoteServerProcedure = base
	.route({
		method: "POST",
		path: "/coding-runs/remote-servers/{id}/disconnect",
		tags: ["CodingRuns"],
	})
	.input(projectInput.extend({ id: z.string() }))
	.handler(async ({ input, context }) => {
		const server = await requireRemoteServerAccess({
			...input,
			userId: context.user.id,
		});
		const organizationId = await projectOrganization(input.projectId);
		// Disconnecting keeps a Loop server's Credential: runs under way can
		// still read and cancel their items until they end.
		if (
			server.scope === "TEAM" &&
			!(await requireOrgMembership(context.user.id, organizationId, [
				"owner",
				"admin",
			]))
		) {
			throw new ORPCError("FORBIDDEN");
		}
		await disableRemoteAgentServer(input.id, input.projectId);
		recordAuditFromRequest(context, {
			action: "project.updated",
			category: "project",
			organizationId,
			projectId: input.projectId,
			resource: { type: "project", id: input.projectId },
			metadata: {
				operation: "remote_server_disconnected",
				connectionId: input.id,
			},
		});
		return { disconnected: true };
	});

type ConnectInput = {
	projectId: string;
	name: string;
	scope: "PRIVATE" | "TEAM";
	url: string;
	token?: string;
};
type ConnectContext = Parameters<typeof recordAuditFromRequest>[0] & {
	user: { id: string; email: string; name: string };
};

/**
 * Connect a Fabric Loop server. Its token becomes a Credential (ADR-026),
 * created with the server row and both audit rows in one transaction; only
 * the inbound notification secret is kept on the row, encrypted. The secret
 * and the notification address are returned once.
 */
async function connectLoopServer(input: ConnectInput, context: ConnectContext) {
	if (!isFabricLoopProviderEnabled()) {
		throw new ORPCError("PRECONDITION_FAILED", {
			message: "Fabric Loop runs are not enabled on this deployment.",
		});
	}
	if (!input.token) {
		throw new ORPCError("BAD_REQUEST", {
			message: "Enter a Fabric Agents API token (it starts with fab_).",
		});
	}
	const organizationId = await projectOrganization(input.projectId);
	if (
		input.scope === "TEAM" &&
		!(await requireOrgMembership(context.user.id, organizationId, [
			"owner",
			"admin",
		]))
	) {
		throw new ORPCError("FORBIDDEN", {
			message:
				"An organization administrator must connect a team server.",
		});
	}
	const origin = trustedServerOrigin(input.url);
	const { LoopClient, loopStatusRefusal } = await import(
		"@repo/temporal/coding-execution"
	);
	let refusal: string | null;
	try {
		refusal = loopStatusRefusal(
			await new LoopClient(origin, input.token).status(),
		);
	} catch (error) {
		throw new ORPCError("SERVICE_UNAVAILABLE", {
			message: describeLoopVerificationError(error),
		});
	}
	if (refusal) {
		throw new ORPCError("PRECONDITION_FAILED", { message: refusal });
	}

	const notifySecret = randomBytes(32).toString("base64url");
	const ownerUserId = input.scope === "TEAM" ? null : context.user.id;
	const actor = {
		type: "user" as const,
		userId: context.user.id,
		emailSnapshot: context.user.email,
		nameSnapshot: context.user.name,
	};
	const server = await db.$transaction(async (tx) => {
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
				secret: { token: input.token as string },
				createdByUserId: context.user.id,
			},
			tx,
		);
		await recordAuditTx(tx, {
			action:
				ownerUserId === null
					? "org.credential.created"
					: "account.credential.created",
			actor,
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
				userId: context.user.id,
				name: input.name,
				scope: input.scope,
				url: origin,
				credentialId: credential.id,
				notifySecret,
			},
			tx,
		);
		await recordAuditTx(tx, {
			action: "project.updated",
			category: "project",
			actor,
			organizationId,
			projectId: input.projectId,
			resource: { type: "project", id: input.projectId },
			metadata: {
				operation: "remote_server_connected",
				connectionId: created.id,
				scope: created.scope,
				kind: "FABRIC_LOOP",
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
	};
}

/** A new notification secret for a Loop server, shown once. */
export const rotateLoopNotifySecretProcedure = base
	.route({
		method: "POST",
		path: "/coding-runs/remote-servers/{id}/rotate-notify-secret",
		tags: ["CodingRuns"],
	})
	.input(projectInput.extend({ id: z.string() }))
	.handler(async ({ input, context }) => {
		if (!isFabricLoopProviderEnabled()) {
			throw new ORPCError("PRECONDITION_FAILED", {
				message: "Fabric Loop runs are not enabled on this deployment.",
			});
		}
		const server = await requireRemoteServerAccess({
			...input,
			userId: context.user.id,
		});
		if (server.kind !== "FABRIC_LOOP") {
			throw new ORPCError("BAD_REQUEST", {
				message: "Only a Fabric Loop server has a notification secret.",
			});
		}
		const organizationId = await projectOrganization(input.projectId);
		if (
			server.scope === "TEAM"
				? !(await requireOrgMembership(
						context.user.id,
						organizationId,
						["owner", "admin"],
					))
				: server.userId !== context.user.id
		) {
			throw new ORPCError("FORBIDDEN");
		}
		const secret = randomBytes(32).toString("base64url");
		if (
			!(await rotateLoopNotifySecret(input.id, input.projectId, secret))
		) {
			throw new ORPCError("CONFLICT", {
				message: "This server was disconnected.",
			});
		}
		recordAuditFromRequest(context, {
			action: "project.updated",
			category: "project",
			organizationId,
			projectId: input.projectId,
			resource: { type: "project", id: input.projectId },
			metadata: {
				operation: "remote_server_notify_secret_rotated",
				connectionId: input.id,
			},
		});
		return {
			notify: {
				url: loopNotifyUrl(input.id),
				secret,
				files: LOOP_NOTIFY_FILES,
			},
		};
	});
