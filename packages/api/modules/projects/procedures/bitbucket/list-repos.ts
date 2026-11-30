// Lists the caller's Bitbucket workspaces and repositories for the repo picker.

import { ORPCError } from "@orpc/client";
import { BITBUCKET_API_BASE, bitbucketHeaders } from "@repo/connectors";
import { db, hasProjectAccess, isFeatureEnabled } from "@repo/database";
import { resolveBitbucketRepoCredential } from "@repo/integrations/bitbucket-credential";
import type { ResolveActor } from "@repo/integrations/credential-manager";
import { z } from "zod";
import {
	Permissions,
	requireInputOrgPermission,
	resolveOrganizationId,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import { resolveCredentialActor } from "../../../credential-manager/lib/context";

const PAGE_LEN = 100;
const MAX_WORKSPACE_PAGES = 5;
const MAX_WORKSPACES = 25;
const MAX_REPO_PAGES_PER_WORKSPACE = 5;
const MAX_REPOS = 500;

export interface BitbucketRepoItem {
	workspace: string;
	slug: string;
	name: string;
	fullName: string;
	isPrivate: boolean;
	mainBranch: string | null;
	url: string;
}

interface BitbucketWorkspaceEntryRaw {
	slug?: string;
	workspace?: {
		slug?: string;
		name?: string;
	};
}

interface BitbucketRepoRaw {
	slug?: string;
	name?: string;
	full_name?: string;
	is_private?: boolean;
	mainbranch?: {
		name?: string;
	} | null;
	workspace?: {
		slug?: string;
	};
	links?: {
		html?: {
			href?: string;
		};
	};
}

interface BitbucketPaginatedResponse<T> {
	values?: T[];
	next?: string;
}

function isBitbucketApiNextUrl(candidate: unknown): candidate is string {
	if (typeof candidate !== "string" || !candidate) {
		return false;
	}
	try {
		const parsed = new URL(candidate);
		return (
			parsed.protocol === "https:" &&
			parsed.origin === "https://api.bitbucket.org" &&
			parsed.pathname.startsWith("/2.0/")
		);
	} catch {
		return false;
	}
}

async function fetchUserWorkspaces(
	headers: Record<string, string>,
): Promise<string[]> {
	const workspaces: string[] = [];
	const seen = new Set<string>();
	let nextUrl: string | null =
		`${BITBUCKET_API_BASE}/user/workspaces?pagelen=${PAGE_LEN}`;
	let pages = 0;

	while (
		nextUrl &&
		pages < MAX_WORKSPACE_PAGES &&
		workspaces.length < MAX_WORKSPACES
	) {
		pages++;
		const response = await fetch(nextUrl, {
			headers,
			signal: AbortSignal.timeout(5000),
		});
		if (!response.ok) {
			if (response.status === 401) {
				throw new ORPCError("BAD_REQUEST", {
					message: "Bitbucket token invalid",
				});
			}
			throw new ORPCError("BAD_REQUEST", {
				message: `Bitbucket returned status ${response.status}`,
			});
		}

		const data =
			(await response.json()) as BitbucketPaginatedResponse<BitbucketWorkspaceEntryRaw>;
		for (const item of data.values ?? []) {
			const slug = (item.workspace?.slug ?? item.slug ?? "").trim();
			if (slug && !seen.has(slug)) {
				seen.add(slug);
				workspaces.push(slug);
				if (workspaces.length >= MAX_WORKSPACES) {
					break;
				}
			}
		}

		nextUrl = isBitbucketApiNextUrl(data.next) ? data.next : null;
	}

	return workspaces;
}

async function fetchWorkspaceRepos(
	workspace: string,
	headers: Record<string, string>,
	remainingCap: number,
): Promise<BitbucketRepoItem[]> {
	const repos: BitbucketRepoItem[] = [];
	let nextUrl: string | null =
		`${BITBUCKET_API_BASE}/repositories/${encodeURIComponent(workspace)}?pagelen=${PAGE_LEN}`;
	let pages = 0;

	while (
		nextUrl &&
		pages < MAX_REPO_PAGES_PER_WORKSPACE &&
		repos.length < remainingCap
	) {
		pages++;
		const response = await fetch(nextUrl, {
			headers,
			signal: AbortSignal.timeout(5000),
		});
		if (!response.ok) {
			if (response.status === 401) {
				throw new ORPCError("BAD_REQUEST", {
					message: "Bitbucket token invalid",
				});
			}
			throw new ORPCError("BAD_REQUEST", {
				message: `Bitbucket returned status ${response.status}`,
			});
		}

		const data =
			(await response.json()) as BitbucketPaginatedResponse<BitbucketRepoRaw>;
		for (const raw of data.values ?? []) {
			const fullParts = raw.full_name?.split("/") ?? [];
			const ws = (
				raw.workspace?.slug ||
				fullParts[0] ||
				workspace
			).trim();
			const slug = (raw.slug || fullParts[1] || raw.name || "").trim();
			if (!ws || !slug) {
				continue;
			}
			repos.push({
				workspace: ws,
				slug,
				name: raw.name?.trim() || slug,
				fullName: raw.full_name?.trim() || `${ws}/${slug}`,
				isPrivate: Boolean(raw.is_private),
				mainBranch: raw.mainbranch?.name?.trim() || null,
				url: `https://bitbucket.org/${ws}/${slug}`,
			});
			if (repos.length >= remainingCap) {
				break;
			}
		}

		nextUrl = isBitbucketApiNextUrl(data.next) ? data.next : null;
	}

	return repos;
}

export const listBitbucketReposProcedure = tenantProtectedProcedure
	.use(
		requireInputOrgPermission(Permissions.INTEGRATION_READ, {
			requireOrganization: true,
		}),
	)
	.route({
		method: "GET",
		path: "/projects/bitbucket/repos",
		tags: ["Projects", "Bitbucket"],
		summary: "List Bitbucket repositories, grouped by workspace",
	})
	.input(
		z.object({
			organizationId: z.string().nullable().optional(),
			projectId: z.string().optional(),
			credentialId: z.string().min(1).optional(),
		}),
	)
	.handler(async ({ input, context }) => {
		const user = context.user;
		const organizationId = resolveOrganizationId(
			input.organizationId,
			context.session,
		);

		let effectiveOrganizationId = organizationId;
		if (input.projectId) {
			const canAccess = await hasProjectAccess(
				input.projectId,
				user.id,
				organizationId ?? undefined,
			);
			if (!canAccess) {
				throw new ORPCError("FORBIDDEN", {
					message: "You do not have access to this project",
				});
			}
			const project = await db.project.findUnique({
				where: { id: input.projectId },
				select: { organizationId: true },
			});
			if (
				project?.organizationId &&
				organizationId &&
				project.organizationId !== organizationId
			) {
				throw new ORPCError("FORBIDDEN", {
					message: "Project does not belong to this organization",
				});
			}
			if (project?.organizationId) {
				effectiveOrganizationId = project.organizationId;
			}
		}

		let resolvedCredentialId: string | undefined;
		let credentialActor: ResolveActor | undefined;
		if (
			input.credentialId &&
			effectiveOrganizationId &&
			(await isFeatureEnabled(
				"CREDENTIAL_MANAGER",
				effectiveOrganizationId,
			).catch(() => false))
		) {
			const actor = await resolveCredentialActor(
				effectiveOrganizationId,
				user.id,
			);
			resolvedCredentialId = input.credentialId;
			credentialActor = { type: "user", ...actor };
		}

		const credentials = await resolveBitbucketRepoCredential({
			credentialId: resolvedCredentialId,
			actor: credentialActor,
			configuredByUserId: user.id,
			organizationId: effectiveOrganizationId,
		});

		if (!credentials) {
			if (resolvedCredentialId) {
				throw new ORPCError("FORBIDDEN", {
					message: "This credential cannot be used for Bitbucket.",
				});
			}
			throw new ORPCError("NOT_FOUND", {
				message: "Connect Bitbucket in Connections",
			});
		}

		const headers = bitbucketHeaders({
			email: credentials.email,
			token: credentials.token,
		});

		const workspaces = await fetchUserWorkspaces(headers);

		const repos: BitbucketRepoItem[] = [];
		const seenFullNames = new Set<string>();

		for (const workspace of workspaces) {
			const remaining = MAX_REPOS - repos.length;
			if (remaining <= 0) {
				break;
			}
			const workspaceRepos = await fetchWorkspaceRepos(
				workspace,
				headers,
				remaining,
			);
			for (const repo of workspaceRepos) {
				const key = repo.fullName.toLowerCase();
				if (!seenFullNames.has(key)) {
					seenFullNames.add(key);
					repos.push(repo);
				}
			}
		}

		return { repos };
	});
