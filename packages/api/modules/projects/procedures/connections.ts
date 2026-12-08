/**
 * Project Settings → Connections: everything this project uses to reach an
 * external system in one list, and a check of the rows bound to a saved
 * credential against their provider.
 */

import { ORPCError } from "@orpc/server";
import {
	db,
	listProjectConnections,
	type Prisma,
	readCredentialSecret,
	recordCredentialCheckIfGeneration,
} from "@repo/database";
import {
	gitHubProjectsCredentialMessage,
	PM_CREDENTIAL_CONTEXT_KEY,
	resolveGitHubProjectsCredential,
} from "@repo/integrations/github/projects-credential";
import {
	GITHUB_PROJECTS_PM_SERVER_KEY,
	getGitHubProjectBoard,
} from "@repo/integrations/github/projects-pm-adapter";
import { z } from "zod";
import { recordAuditFromRequest } from "../../../lib/audit";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";
import { checkCredentialWithProvider } from "../../credential-manager/lib/verify-credential";
import { resolveProjectOrganizationId } from "../lib/project-organization";

const projectInput = z.object({
	projectId: z.string(),
	organizationId: z.string().nullable().optional(),
});

export const listProjectConnectionsProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_SETTINGS_READ))
	.route({
		method: "GET",
		path: "/projects/{projectId}/connections",
		tags: ["Projects", "Connections"],
		summary: "List the external connections a project uses",
	})
	.input(projectInput)
	.handler(async ({ input }) => {
		const organizationId = await resolveProjectOrganizationId(
			input.organizationId,
			input.projectId,
		);
		const connections = await listProjectConnections({
			projectId: input.projectId,
			organizationId,
		});
		return {
			connections,
			needsAttention: connections.filter((c) => c.state === "attention")
				.length,
		};
	});

/**
 * Check every saved credential this project's connections use. A project
 * editor may check them even when a teammate owns them: the answer is only
 * whether the provider still accepts the secret, never the secret itself.
 */
export const checkProjectConnectionsProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_SETTINGS_EDIT))
	.route({
		method: "POST",
		path: "/projects/{projectId}/connections/check",
		tags: ["Projects", "Connections"],
		summary: "Check the saved credentials a project's connections use",
	})
	.input(projectInput)
	.handler(async ({ input }) => {
		const organizationId = await resolveProjectOrganizationId(
			input.organizationId,
			input.projectId,
		);
		const connections = await listProjectConnections({
			projectId: input.projectId,
			organizationId,
		});
		const credentialIds = [
			...new Set(
				connections
					.map((c) => c.credential?.id)
					.filter((id): id is string => Boolean(id)),
			),
		];
		const tokens = new Map<string, string>();
		const results: {
			credentialId: string;
			outcome: "valid" | "rejected" | "unreachable" | "unsupported";
			message: string;
			account: string | null;
		}[] = [];
		for (const credentialId of credentialIds) {
			const stored = await readCredentialSecret({
				id: credentialId,
				organizationId,
			});
			if (!stored) {
				continue;
			}
			const check = await checkCredentialWithProvider(
				stored.credential,
				stored.secret,
			);
			const token = stored.secret?.token ?? stored.secret?.accessToken;
			if (check.outcome === "valid" && typeof token === "string") {
				tokens.set(credentialId, token);
			}
			if (check.outcome === "valid" || check.outcome === "rejected") {
				await recordCredentialCheckIfGeneration({
					id: credentialId,
					organizationId,
					generation: stored.credential.generation,
					outcome: check.outcome,
					lastError:
						check.outcome === "rejected"
							? check.message
							: undefined,
				});
			}
			results.push({
				credentialId,
				outcome: check.outcome,
				message:
					check.outcome === "valid"
						? check.account
							? `Works. It acts as ${check.account}.`
							: "Works."
						: check.message,
				account: check.outcome === "valid" ? check.account : null,
			});
		}
		// A token GitHub accepts may still belong to an account that cannot
		// see the bound board (a personal board is visible only to its owner),
		// so the PM row is checked by reading that board with the token.
		const rows: {
			rowId: string;
			state: "ok" | "attention";
			message: string;
		}[] = [];
		const pm = connections.find((c) => c.kind === "pm");
		if (
			pm?.credential &&
			pm.pmServerKey === GITHUB_PROJECTS_PM_SERVER_KEY &&
			pm.pmContainerId
		) {
			const result = results.find(
				(r) => r.credentialId === pm.credential?.id,
			);
			const token = tokens.get(pm.credential.id);
			if (result?.outcome === "rejected") {
				rows.push({
					rowId: pm.id,
					state: "attention",
					message: result.message,
				});
			} else if (token) {
				try {
					await getGitHubProjectBoard(token, pm.pmContainerId);
					rows.push({
						rowId: pm.id,
						state: "ok",
						message: "The credential reads the connected board.",
					});
				} catch (error) {
					const text = error instanceof Error ? error.message : "";
					rows.push({
						rowId: pm.id,
						state: "attention",
						message: /not found|could not resolve/i.test(text)
							? `The connected board is not visible to ${result?.account ?? "the credential's account"}. Use a credential of the board's owner or choose another board.`
							: "GitHub did not return the connected board. Try again later.",
					});
				}
			}
		}
		return { checked: results, rows };
	});

/**
 * Choose the saved credential the project's GitHub Projects sync runs with,
 * or clear it to use each member's own connection. A chosen credential is
 * resolved as the caller and must read the connected board before it is
 * bound, so a token of an account that cannot see the board is refused.
 */
export const setProjectPmCredentialProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_SETTINGS_EDIT))
	.route({
		method: "PUT",
		path: "/projects/{projectId}/connections/pm/credential",
		tags: ["Projects", "Connections"],
		summary: "Choose the credential the project's PM sync runs with",
	})
	.input(
		projectInput.extend({
			credentialId: z.string().min(1).nullable(),
		}),
	)
	.handler(async ({ input, context }) => {
		const organizationId = await resolveProjectOrganizationId(
			input.organizationId,
			input.projectId,
		);
		const connections = await listProjectConnections({
			projectId: input.projectId,
			organizationId,
		});
		const pm = connections.find((c) => c.kind === "pm");
		if (!pm || pm.pmServerKey !== GITHUB_PROJECTS_PM_SERVER_KEY) {
			throw new ORPCError("BAD_REQUEST", {
				message:
					"Only a GitHub Projects connection can run with a saved credential.",
			});
		}
		if (input.credentialId) {
			const credential = await resolveGitHubProjectsCredential(
				context.user.id,
				organizationId,
				input.credentialId,
			);
			if (!credential.ok) {
				throw new ORPCError("BAD_REQUEST", {
					message: gitHubProjectsCredentialMessage(credential.reason),
				});
			}
			if (pm.pmContainerId) {
				try {
					await getGitHubProjectBoard(
						credential.token,
						pm.pmContainerId,
					);
				} catch {
					throw new ORPCError("BAD_REQUEST", {
						message:
							"This credential cannot see the connected board. Choose a credential of the board's owner, or choose another board in Project Management.",
					});
				}
			}
		}
		const project = await db.project.findFirst({
			where: { id: input.projectId, organizationId },
			select: { name: true, projectManagementAdditionalContext: true },
		});
		const current =
			project?.projectManagementAdditionalContext &&
			typeof project.projectManagementAdditionalContext === "object" &&
			!Array.isArray(project.projectManagementAdditionalContext)
				? (project.projectManagementAdditionalContext as Record<
						string,
						unknown
					>)
				: {};
		const { [PM_CREDENTIAL_CONTEXT_KEY]: _previous, ...rest } = current;
		await db.project.update({
			where: { id: input.projectId },
			data: {
				projectManagementAdditionalContext: (input.credentialId
					? {
							...rest,
							[PM_CREDENTIAL_CONTEXT_KEY]: input.credentialId,
						}
					: rest) as Prisma.InputJsonValue,
			},
		});
		recordAuditFromRequest(context, {
			action: "org.integration.credential_rebound",
			category: "org",
			organizationId,
			projectId: input.projectId,
			resource: {
				type: "project",
				id: input.projectId,
				name: project?.name ?? input.projectId,
			},
			metadata: {
				provider: "GITHUB",
				connection: "pm",
				source: input.credentialId ? "saved" : "member-connection",
			},
		});
		return { credentialId: input.credentialId };
	});
