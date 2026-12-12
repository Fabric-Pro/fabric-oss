import { randomBytes } from "node:crypto";
import { ORPCError } from "@orpc/client";
import {
	createLoopPairing,
	createRemoteAgentServer,
	db,
	deleteExpiredLoopPairings,
	disableRemoteAgentServer,
	dropLoopRelayRequestsOf,
	LOOP_RELAY_ORIGIN,
	listRemoteAgentServers,
	type RemoteAgentServerKindName,
	retireOpenLoopPairings,
	rotateLoopNotifySecret,
} from "@repo/database";
import {
	isFabricAgentsBridgeEnabled,
	isFabricLoopProviderEnabled,
} from "@repo/temporal/coding-execution-rollout";
import { toAbsoluteUrl } from "@repo/utils/base-url";
import { z } from "zod";
import { recordAuditFromRequest } from "../../../lib/audit";
import { checkRateLimit } from "../../../lib/rate-limit";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";
import { requireOrgMembership } from "../../organizations/lib/membership";
import {
	connectLoopServerAs,
	LOOP_NOTIFY_FILES,
	LOOP_PAIRING_MINUTES,
	LOOP_TOKEN,
	loopNotifyUrl,
	loopPairingCodeHash,
	newLoopPairingCode,
	trustedServerOrigin,
} from "../lib/loop-connect";
import {
	checksFor,
	isLoopRepo,
	loopReadinessError,
	projectLoopRepos,
	readLoopReadiness,
} from "../lib/loop-readiness";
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
		// (a relay server collects nothing more: what waited for it goes now)
		if (server.url === LOOP_RELAY_ORIGIN) {
			await dropLoopRelayRequestsOf(input.id).catch(() => undefined);
		}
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

function requireLoopEnabled() {
	if (!isFabricLoopProviderEnabled()) {
		throw new ORPCError("PRECONDITION_FAILED", {
			message: "Fabric Loop runs are not enabled on this deployment.",
		});
	}
}

async function requireTeamAdmin(
	userId: string,
	organizationId: string,
	scope: "PRIVATE" | "TEAM",
) {
	if (
		scope === "TEAM" &&
		!(await requireOrgMembership(userId, organizationId, [
			"owner",
			"admin",
		]))
	) {
		throw new ORPCError("FORBIDDEN", {
			message:
				"An organization administrator must connect a team server.",
		});
	}
}

/** Connect a Fabric Loop server by its address and a pasted API token. */
async function connectLoopServer(input: ConnectInput, context: ConnectContext) {
	requireLoopEnabled();
	if (!input.token) {
		throw new ORPCError("BAD_REQUEST", {
			message: "Enter a Fabric Agents API token (it starts with fab_).",
		});
	}
	const organizationId = await projectOrganization(input.projectId);
	await requireTeamAdmin(context.user.id, organizationId, input.scope);
	return connectLoopServerAs({
		organizationId,
		projectId: input.projectId,
		actor: context.user,
		name: input.name,
		scope: input.scope,
		origin: trustedServerOrigin(input.url),
		token: input.token,
	});
}

/**
 * A one-use code that pairs a Fabric Loop server with this project, valid for
 * ten minutes: `fabric-cli loop pair <portal> <code> --server-url <server>` on the
 * server makes its own token and sends it with the code
 * (`/api/loop/pair`), and gets the notification address and secret back.
 * The connection is created as the code's maker, with the name and scope
 * given here, so the same people may make one as may connect a server.
 */
export const createLoopPairingProcedure = base
	.route({
		method: "POST",
		path: "/coding-runs/remote-servers/pairings",
		tags: ["CodingRuns"],
	})
	.input(
		projectInput.extend({
			name: z.string().trim().min(1).max(80),
			scope: z.enum(["PRIVATE", "TEAM"]),
		}),
	)
	.handler(async ({ input, context }) => {
		requireLoopEnabled();
		const organizationId = await projectOrganization(input.projectId);
		await requireTeamAdmin(context.user.id, organizationId, input.scope);
		await deleteExpiredLoopPairings().catch(() => 0);
		// (a new code retires the maker's earlier ones for this project: only
		// the one on screen works)
		await retireOpenLoopPairings(input.projectId, context.user.id);
		const code = newLoopPairingCode();
		const pairing = await createLoopPairing({
			projectId: input.projectId,
			userId: context.user.id,
			name: input.name,
			scope: input.scope,
			codeHash: loopPairingCodeHash(code),
			expiresAt: new Date(Date.now() + LOOP_PAIRING_MINUTES * 60_000),
		});
		recordAuditFromRequest(context, {
			action: "project.updated",
			category: "project",
			organizationId,
			projectId: input.projectId,
			resource: { type: "project", id: input.projectId },
			metadata: {
				operation: "remote_server_pairing_created",
				pairingId: pairing.id,
				scope: input.scope,
			},
		});
		const portal = new URL(toAbsoluteUrl("/")).origin;
		return {
			code,
			expiresAt: pairing.expiresAt.toISOString(),
			portal,
			command: `fabric-cli loop pair ${portal} ${code} --server-url https://<this server>`,
		};
	});

/** A new notification secret for a Loop server, shown once. */
export const rotateLoopNotifySecretProcedure = base
	.route({
		method: "POST",
		path: "/coding-runs/remote-servers/{id}/rotate-notify-secret",
		tags: ["CodingRuns"],
	})
	.input(projectInput.extend({ id: z.string() }))
	.handler(async ({ input, context }) => {
		requireLoopEnabled();
		const server = await requireRemoteServerAccess({
			...input,
			userId: context.user.id,
		});
		if (server.kind !== "FABRIC_LOOP") {
			throw new ORPCError("BAD_REQUEST", {
				message: "Only a Fabric Loop server has a notification secret.",
			});
		}
		// A relay server signs its polls with this secret and keeps it from
		// pairing: a new one here would cut it off, with no way to give it the
		// new one (Gemini 4 Neon review, phase 3 round 1).
		if (server.url === LOOP_RELAY_ORIGIN) {
			throw new ORPCError("BAD_REQUEST", {
				message:
					"A server reached through the relay keeps the secret it paired with. To change it, pair the server again.",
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

/** A person's readiness reads of one server: at most this many a minute. */
const LOOP_READINESS_RATE_LIMIT = { limit: 20, windowMs: 60_000 };

/**
 * Whether a Fabric Loop server can turn work into pull requests now: its
 * checks for `repo` (`owner/name`) and its server-wide ones, each with its
 * fix. Read when a person asks (Check) or for the server chosen to send work
 * to; never for every server at once. `available: false` for a server that
 * doesn't answer it (an older version).
 */
export const loopServerReadinessProcedure = base
	.route({
		method: "GET",
		path: "/coding-runs/remote-servers/{id}/readiness",
		tags: ["CodingRuns"],
	})
	.input(
		projectInput.extend({
			id: z.string(),
			repo: z
				.string()
				.max(201)
				.refine(isLoopRepo, "repo is owner/name")
				.optional(),
		}),
	)
	.handler(async ({ input, context }) => {
		requireLoopEnabled();
		const server = await requireRemoteServerAccess({
			id: input.id,
			projectId: input.projectId,
			userId: context.user.id,
		});
		if (server.kind !== "FABRIC_LOOP") {
			throw new ORPCError("BAD_REQUEST", {
				message: "Only a Fabric Loop server has readiness checks.",
			});
		}
		const limited = await checkRateLimit(
			`loop-readiness:${context.user.id}:${server.id}`,
			LOOP_READINESS_RATE_LIMIT.limit,
			LOOP_READINESS_RATE_LIMIT.windowMs,
		);
		if (!limited.allowed) {
			// the limiter itself unavailable (fails closed) is not the person's doing
			if (limited.statusCode === 503) {
				throw new ORPCError("SERVICE_UNAVAILABLE", {
					message: "Rate limit service temporarily unavailable",
				});
			}
			throw new ORPCError("TOO_MANY_REQUESTS", {
				message: `Checked too often: try again in ${limited.resetInSeconds} seconds.`,
			});
		}
		// only this project's repositories: one named must be the project's, and
		// with none, the project's own (or none: then the server-wide checks)
		const repos = await projectLoopRepos(input.projectId);
		if (input.repo && !repos.includes(input.repo.toLowerCase())) {
			throw new ORPCError("FORBIDDEN", {
				message: "That repository is not one of this project's.",
			});
		}
		const repo =
			input.repo ?? (await projectDefaultLoopRepo(input.projectId));
		const organizationId = await projectOrganization(input.projectId);
		try {
			const answer = await readLoopReadiness(
				{
					kind: "FABRIC_LOOP",
					name: server.name,
					url: server.url,
					connectionId: server.id,
					projectId: input.projectId,
					organizationId,
					userId: context.user.id,
				},
				repo,
			);
			if (!answer.available) {
				return answer;
			}
			const checks = checksFor(answer.checks, repo);
			return {
				...answer,
				ready: !checks.some((check) => check.status === "error"),
				checks,
			};
		} catch (error) {
			throw loopReadinessError(error, repo);
		}
	});

/** The project's own repository, when it has one the Loop can name. */
async function projectDefaultLoopRepo(
	projectId: string,
): Promise<string | null> {
	const project = await db.project.findUnique({
		where: { id: projectId },
		select: { repositoryOwner: true, repositoryName: true },
	});
	const slug =
		project?.repositoryOwner && project.repositoryName
			? `${project.repositoryOwner}/${project.repositoryName}`
			: null;
	return slug && isLoopRepo(slug) ? slug : null;
}
