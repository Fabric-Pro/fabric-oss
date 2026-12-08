/**
 * Internal Code Search Endpoint
 *
 * Called by LangGraph agents to search repository code, fetch file contents,
 * and list directory structures via GitHub/Azure DevOps APIs.
 *
 * Auth: Uses X-AI-Token JWT. Validates tenant isolation and project access,
 * then requires the caller's `REPOSITORY_READ` on the project — the
 * permission the repository's native Git routes enforce — before any
 * repository credential is resolved.
 *
 * Pattern: Same as /api/internal/project-context-search
 */

import { AI_TOKEN_HEADER, verifyAIToken } from "@repo/ai-token";
import {
	Permissions,
	userHasProjectPermission,
} from "@repo/api/orpc/procedures";
import {
	type CodeSearchResponse,
	type CodeSearchResult,
	type FileContentResult,
	getRepositoryFile,
	listRepositoryStructure,
	type RepositoryReadError,
	type RepositoryStructure,
	searchRepositoryCode,
} from "@repo/connectors";
import {
	db,
	getProjectAccessContext,
	getProjectReposForCodeSearch,
	getProjectUnhealthyRepos,
	parseRepoUrl,
} from "@repo/database";
import type { WorkflowIntegrationProvider } from "@repo/database/prisma/zod";
import { getGitHubAccessToken } from "@repo/integrations";
import { resolveFreshRepoTokenForRow } from "@repo/integrations/repo-auth";
import { logger } from "@repo/logs";
import { decryptApiKey } from "@repo/utils";
import { NextResponse } from "next/server";
import { extractAdoProject } from "./ado-project";

/**
 * Concurrency is strictly capped at 2 to prevent triggering GitHub Code Search
 * secondary rate limits (10 req/min quota and aggressive 403 abuse detection
 * on concurrent bursts) while still providing parallel speedup across repositories.
 */
const MAX_CONCURRENT_REPO_REQUESTS = 2;

async function settledWithConcurrency<T, R>(
	items: T[],
	concurrency: number,
	worker: (item: T) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
	if (items.length === 0) {
		return [];
	}
	const results = new Array<PromiseSettledResult<R>>(items.length);
	let nextIndex = 0;
	const runner = async () => {
		while (nextIndex < items.length) {
			const index = nextIndex++;
			const item = items[index];
			if (item === undefined) {
				continue;
			}
			try {
				const value = await worker(item);
				results[index] = { status: "fulfilled", value };
			} catch (reason) {
				results[index] = { status: "rejected", reason };
			}
		}
	};
	const pool = Array.from(
		{ length: Math.min(concurrency, items.length) },
		() => runner(),
	);
	await Promise.all(pool);
	return results;
}

function curatedUnhealthyReason(status: string): string {
	switch (status) {
		case "TOKEN_EXPIRED":
			return "Repository connection status is TOKEN_EXPIRED — reconnect required";
		case "REPO_UNAVAILABLE":
			return "Repository connection status is REPO_UNAVAILABLE — repository not found or access denied";
		default:
			return `Repository connection status is ${status} — check repository settings or reconnect`;
	}
}

function curateFailureError(err: unknown): string {
	const msg = err instanceof Error ? err.message : String(err);
	if (/certificate|tls|ssl/i.test(msg)) {
		return "Network or TLS certificate verification failed";
	}
	if (
		/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ECONNRESET|fetch failed|socket/i.test(
			msg,
		)
	) {
		return "Failed to connect to repository endpoint";
	}
	if (/not valid JSON|Unexpected token/i.test(msg)) {
		return "Repository returned an unreadable response";
	}
	return "Repository request failed";
}

/** A connector-reported read or search failure, as text for the model. */
function describeReadError(error: RepositoryReadError): string {
	return (
		error.message ??
		`Repository read failed (${error.kind}${error.status ? `, HTTP ${error.status}` : ""})`
	);
}

function formatRepoLabel(repo: string, roleTag?: string | null): string {
	return `${repo}${roleTag ? ` [Role: ${roleTag}]` : ""}`;
}

export const runtime = "nodejs";

/** A temporary failure, so the answer is "try again", not "connect one". */
const CONNECTION_LOAD_FAILED =
	"Could not load this repository's connection; try again shortly";

interface ResolvedCredentials {
	provider: "GITHUB" | "AZURE_DEVOPS" | "BITBUCKET";
	token: string;
	email?: string;
	owner: string;
	repo: string;
	/** Undefined when the default branch is unknown — the connector then lets
	 * the provider resolve its own default (never a hardcoded "main"). */
	branch?: string;
	roleTag?: string | null;
	description?: string | null;
	azureProject?: string;
}

interface UnavailableRepository {
	repository: string;
	roleTag?: string;
	reason: string;
}

interface FailedRepository {
	repository: string;
	roleTag?: string;
	error: string;
}

function withCoverage<T extends Record<string, unknown>>(
	body: T,
	unavailableRepos?: UnavailableRepository[],
	failedRepositories?: FailedRepository[],
) {
	return {
		...body,
		failedRepositories:
			failedRepositories && failedRepositories.length > 0
				? failedRepositories
				: undefined,
		unavailableRepositories:
			unavailableRepos && unavailableRepos.length > 0
				? unavailableRepos
				: undefined,
	};
}

interface CredentialsResolutionResult {
	credentials: ResolvedCredentials[];
	unavailable: UnavailableRepository[];
}

/**
 * Fetch personal OAuth token for a provider from user's WorkflowIntegration.
 */
async function getUserOAuthToken(
	provider: "GITHUB" | "AZURE_DEVOPS",
	userId: string,
	organizationId: string | undefined,
): Promise<string | null> {
	if (provider === "GITHUB") {
		return await getGitHubAccessToken(userId, organizationId);
	}
	if (provider === "AZURE_DEVOPS") {
		const orgFilter = organizationId
			? { organizationId }
			: { organizationId: null };

		const integration = await db.workflowIntegration.findFirst({
			where: {
				userId,
				...orgFilter,
				provider: "AZURE_DEVOPS" as WorkflowIntegrationProvider,
				isActive: true,
				NOT: { name: "AZURE_DEVOPS_OAUTH_APP" },
			},
			select: { credentials: true },
			orderBy: { updatedAt: "desc" },
		});

		if (!integration?.credentials) {
			return null;
		}

		let creds: Record<string, unknown>;
		try {
			const credString =
				typeof integration.credentials === "string"
					? integration.credentials
					: JSON.stringify(integration.credentials);
			const decrypted = decryptApiKey(credString);
			creds = JSON.parse(decrypted) as Record<string, unknown>;
		} catch {
			try {
				creds = (
					typeof integration.credentials === "object"
						? integration.credentials
						: JSON.parse(integration.credentials as string)
				) as Record<string, unknown>;
			} catch {
				return null;
			}
		}

		const token =
			(creds.access_token as string) ||
			(creds.token as string) ||
			(creds.apiKey as string);

		return token || null;
	}
	return null;
}

function dropResolved(
	unavailable: UnavailableRepository[],
	credentials: ResolvedCredentials[],
): UnavailableRepository[] {
	if (unavailable.length === 0 || credentials.length === 0) {
		return unavailable;
	}
	const resolvedKeys = new Set(
		credentials.map(
			(c) => `${c.owner.toLowerCase()}/${c.repo.toLowerCase()}`,
		),
	);
	return unavailable.filter(
		(u) => !resolvedKeys.has(u.repository.toLowerCase()),
	);
}

/**
 * Resolve credentials for all connected repositories with fallback chain:
 * 1. Project-level integrations (ProjectRepositoryIntegration — team shared credentials)
 * 2. User's OAuth integration (WorkflowIntegration — personal GitHub/ADO OAuth fallback)
 *
 * Both branches refresh expired GitHub access tokens on demand so a day-old
 * connection does not silently 401 the next time the AI Assistant runs.
 * If a repo's project-level token is stale, attempts Strategy 2 fallback for that repo.
 * Repositories that cannot be resolved are tracked in `unavailable`.
 */
async function resolveAllCodeSearchCredentials(
	projectId: string,
	project: {
		repositoryUrl: string | null;
		repositoryOwner: string | null;
		repositoryName: string | null;
		defaultBranch: string | null;
	},
	userId: string,
	organizationId: string | undefined,
): Promise<CredentialsResolutionResult> {
	const results: ResolvedCredentials[] = [];
	const unavailable: UnavailableRepository[] = [];

	// Capture any non-disconnected integrations that are in an unhealthy state
	// (e.g. TOKEN_EXPIRED, ERROR, REPO_UNAVAILABLE) so coverage reporting never omits them,
	// even when NO integrations are currently in ACTIVE status.
	const unhealthyIntegrations = await getProjectUnhealthyRepos(projectId);
	for (const unh of unhealthyIntegrations) {
		unavailable.push({
			repository: `${unh.repositoryOwner}/${unh.repositoryName}`,
			roleTag: unh.roleTag ?? undefined,
			reason: curatedUnhealthyReason(unh.status),
		});
	}

	// Strategy 1: Project-level integrations (all active connections included in code search)
	const allRepos = await getProjectReposForCodeSearch(projectId);

	if (allRepos.length > 0) {
		const repos = allRepos.filter((r) => r.includedInCodeSearch !== false);
		// Every connected repository is switched off for code search: do not
		// fall back to legacy project.repositoryUrl (mirrors code-indexing-trigger).
		if (repos.length === 0) {
			return { credentials: [], unavailable };
		}
		const userTokens: Partial<
			Record<"GITHUB" | "AZURE_DEVOPS", string | null>
		> = {};

		for (const repo of repos) {
			const repoDesc = `${repo.owner}/${repo.repo}`;
			if (
				repo.provider !== "GITHUB" &&
				repo.provider !== "AZURE_DEVOPS" &&
				repo.provider !== "BITBUCKET"
			) {
				unavailable.push({
					repository: repoDesc,
					roleTag: repo.roleTag ?? undefined,
					reason: `Provider ${repo.provider} not supported for code search`,
				});
				continue;
			}
			const provider = repo.provider as
				| "GITHUB"
				| "AZURE_DEVOPS"
				| "BITBUCKET";

			// One repository's failed lookup must not fail the others.
			let resolvedToken: string | null = null;
			let resolvedEmail: string | undefined;
			let stale = false;
			try {
				const {
					token,
					username,
					stale: rowStale,
				} = await resolveFreshRepoTokenForRow(repo, {
					userId,
					organizationId,
				});
				resolvedToken = token && !rowStale ? token : null;
				resolvedEmail =
					provider === "BITBUCKET"
						? username?.trim() || undefined
						: undefined;

				if (!resolvedToken && provider !== "BITBUCKET") {
					// Strategy 2 fallback: Try user's OAuth integration for this repo
					if (userTokens[provider] === undefined) {
						userTokens[provider] = await getUserOAuthToken(
							provider,
							userId,
							organizationId,
						);
					}
					resolvedToken = userTokens[provider] ?? null;
				}
				stale = Boolean(rowStale);
			} catch (error) {
				logger.warn(
					"[Internal Code Search] Credential resolution failed",
					{
						repository: repoDesc,
						errorClass:
							error instanceof Error ? error.name : typeof error,
					},
				);
				unavailable.push({
					repository: repoDesc,
					roleTag: repo.roleTag ?? undefined,
					reason: CONNECTION_LOAD_FAILED,
				});
				continue;
			}

			if (
				resolvedToken &&
				(provider !== "BITBUCKET" || Boolean(resolvedEmail))
			) {
				results.push({
					provider,
					token: resolvedToken,
					...(resolvedEmail ? { email: resolvedEmail } : {}),
					owner: repo.owner,
					repo: repo.repo,
					branch: repo.branch,
					roleTag: repo.roleTag,
					description: repo.description ?? null,
					azureProject:
						extractAdoProject(repo.repositoryUrl) ??
						repo.azureOrganization ??
						undefined,
				});
			} else {
				unavailable.push({
					repository: repoDesc,
					roleTag: repo.roleTag ?? undefined,
					reason:
						provider === "BITBUCKET"
							? "No Bitbucket connection available for this repository"
							: stale
								? "Repository token expired and refresh failed; user OAuth fallback unavailable"
								: "No repository token found and user OAuth fallback unavailable",
				});
			}
		}

		return {
			credentials: results,
			unavailable: dropResolved(unavailable, results),
		};
	}

	const repoUrl = project.repositoryUrl;
	const repoOwner = project.repositoryOwner;
	const repoName = project.repositoryName;
	if (!repoUrl || !repoOwner || !repoName) {
		return { credentials: [], unavailable };
	}

	const parsed = parseRepoUrl(repoUrl);
	if (!parsed) {
		return { credentials: [], unavailable };
	}

	const provider = parsed.provider;
	const userToken = await getUserOAuthToken(
		provider as "GITHUB" | "AZURE_DEVOPS",
		userId,
		organizationId,
	);
	const repoDesc = `${repoOwner}/${repoName}`;

	if (!userToken) {
		unavailable.push({
			repository: repoDesc,
			reason: "No credentials found for legacy repository in project settings or user OAuth",
		});
		return { credentials: [], unavailable };
	}

	const credentials: ResolvedCredentials[] = [
		{
			provider: provider as "GITHUB" | "AZURE_DEVOPS",
			token: userToken,
			owner: repoOwner,
			repo: repoName,
			branch: project.defaultBranch ?? undefined,
			azureProject:
				provider === "AZURE_DEVOPS"
					? (extractAdoProject(repoUrl) ?? undefined)
					: undefined,
		},
	];

	return {
		credentials,
		unavailable: dropResolved(unavailable, credentials),
	};
}

type CodeSearchAction = "search" | "get-file" | "list-structure";

export async function POST(req: Request) {
	try {
		const body = await req.json();
		const { projectId, action, ...params } = body as {
			projectId: string;
			action: CodeSearchAction;
			query?: string;
			path?: string;
			language?: string;
			directory?: string;
			maxResults?: number;
			branch?: string;
			repository?: string;
		};

		if (!projectId || !action) {
			return NextResponse.json(
				{ error: "Missing required fields: projectId, action" },
				{ status: 400 },
			);
		}

		// Auth: Extract user/org context from AI token
		const aiToken = req.headers.get(AI_TOKEN_HEADER);
		if (!aiToken) {
			return NextResponse.json(
				{ error: "Authentication required: X-AI-Token header missing" },
				{ status: 401 },
			);
		}

		const payload = await verifyAIToken(aiToken);
		if (!payload || !payload.valid) {
			return NextResponse.json(
				{ error: "Invalid AI token" },
				{ status: 401 },
			);
		}

		const userId = payload.claims.sub;
		const organizationId = payload.claims.org;

		// Verify user has access AND tenant context matches (XOR isolation).
		// This resolves organizationId too, so the repo-info fetch below no
		// longer needs to re-select it from the same row.
		const accessContext = await getProjectAccessContext(projectId, userId);
		if (!accessContext) {
			return NextResponse.json(
				{ error: "You do not have access to this project" },
				{ status: 403 },
			);
		}

		// Repo info isn't part of the access context — still need this fetch,
		// just without the duplicate organizationId column.
		const project = await db.project.findUnique({
			where: { id: projectId },
			select: {
				repositoryUrl: true,
				repositoryOwner: true,
				repositoryName: true,
				defaultBranch: true,
			},
		});
		if (!project) {
			return NextResponse.json(
				{ error: "Project not found" },
				{ status: 404 },
			);
		}
		const projectOrgId = accessContext.organizationId ?? undefined;
		if (projectOrgId !== organizationId) {
			return NextResponse.json(
				{ error: "Tenant context mismatch" },
				{ status: 403 },
			);
		}

		// Project access is not repository access. The credential resolved
		// below is usually the project's shared one, connected by an
		// organization member, so without this a Viewer or Commenter — member
		// or project guest — could have the assistant read code that the
		// repository's native Git routes refuse them. Same permission
		// (`REPOSITORY_READ`, deliberately apart from the viewer-safe
		// `INSTRUCTION_READ`), same project-authoritative resolution (an
		// active ProjectMember role decides, the organization role is the
		// fallback), checked before any credential is touched.
		const mayReadRepository = await userHasProjectPermission({
			userId,
			projectId,
			permission: Permissions.REPOSITORY_READ,
		});
		if (!mayReadRepository) {
			console.warn("[Internal Code Search] Repository read refused", {
				projectId,
				userId,
			});
			return NextResponse.json(
				{
					error: "Your project role does not allow reading the connected repository",
					code: "REPOSITORY_READ_REQUIRED",
				},
				{ status: 403 },
			);
		}

		// Resolve repo credentials for all connected repositories:
		// 1. Project-level integrations (shared team credentials)
		// 2. User's GitHub/ADO OAuth integration (workflow_integration)
		const { credentials: allResolved, unavailable: unavailableRepos } =
			await resolveAllCodeSearchCredentials(
				projectId,
				project,
				userId,
				organizationId,
			);
		if (allResolved.length === 0) {
			const unavailableMsg =
				unavailableRepos.length > 0
					? ` Unavailable repositories: ${unavailableRepos.map((u) => `${formatRepoLabel(u.repository, u.roleTag)} (${u.reason})`).join(", ")}.`
					: "";
			const onlyLoadFailures =
				unavailableRepos.length > 0 &&
				unavailableRepos.every(
					(u) => u.reason === CONNECTION_LOAD_FAILED,
				);
			return NextResponse.json(
				{
					error: onlyLoadFailures
						? `Could not load the repository connections.${unavailableMsg} Try again shortly.`
						: `No repository credentials found.${unavailableMsg} Connect a repository in project settings or set up a GitHub integration.`,
					unavailableRepositories:
						unavailableRepos.length > 0
							? unavailableRepos
							: undefined,
				},
				{ status: 404 },
			);
		}

		// Filter by requested repository or roleTag if provided
		let targets = allResolved;
		if (params.repository) {
			const target = params.repository.toLowerCase().trim();
			const matched = allResolved.filter(
				(c) =>
					`${c.owner}/${c.repo}`.toLowerCase() === target ||
					c.repo.toLowerCase() === target ||
					c.roleTag?.toLowerCase() === target,
			);
			if (matched.length === 0) {
				const unavailableMatch = unavailableRepos.find(
					(u) =>
						u.repository.toLowerCase() === target ||
						u.repository.split("/").pop()?.toLowerCase() ===
							target ||
						u.roleTag?.toLowerCase() === target,
				);
				if (unavailableMatch) {
					return NextResponse.json(
						{
							error: `Repository "${params.repository}" is connected but currently unavailable: ${unavailableMatch.reason}`,
							unavailableRepositories: [unavailableMatch],
						},
						{ status: 404 },
					);
				}
				const available = allResolved
					.map((c) =>
						formatRepoLabel(`${c.owner}/${c.repo}`, c.roleTag),
					)
					.join(", ");
				return NextResponse.json(
					{
						error: `No connected repository matches "${params.repository}". Connected repositories: ${available}`,
					},
					{ status: 404 },
				);
			}
			targets = matched;
		}

		switch (action) {
			case "search": {
				if (!params.query) {
					return NextResponse.json(
						{ error: "Missing required field: query" },
						{ status: 400 },
					);
				}
				const requestedMax = Math.min(params.maxResults ?? 10, 30);

				const settled = await settledWithConcurrency(
					targets,
					MAX_CONCURRENT_REPO_REQUESTS,
					async (creds) => {
						const { results, error, notice }: CodeSearchResponse =
							await searchRepositoryCode({
								...creds,
								query: params.query as string,
								path: params.path,
								language: params.language,
								maxResults: requestedMax,
							});
						return {
							error,
							notice,
							hits: results.map((hit) => ({
								...hit,
								repository: `${creds.owner}/${creds.repo}`,
								roleTag: creds.roleTag ?? undefined,
							})),
						};
					},
				);

				const perRepoHits: Array<
					Array<
						CodeSearchResult & {
							repository: string;
							roleTag?: string;
						}
					>
				> = [];
				const repositoriesSearched: Array<{
					repository: string;
					roleTag?: string;
					description?: string;
					matchesFound: number;
					notice?: string;
				}> = [];
				const failedRepositories: FailedRepository[] = [];
				// The first connector-reported failure, kept so a search that
				// could not run anywhere still answers with the connector's `error`.
				let firstSearchError: RepositoryReadError | undefined;

				for (let i = 0; i < settled.length; i++) {
					const outcome = settled[i];
					const creds = targets[i];
					if (!outcome || !creds) {
						continue;
					}
					const repoDesc = {
						repository: `${creds.owner}/${creds.repo}`,
						roleTag: creds.roleTag ?? undefined,
					};
					if (outcome.status === "fulfilled" && outcome.value.error) {
						// Every kind is a failure, `not_found` included (#2916).
						firstSearchError ??= outcome.value.error;
						failedRepositories.push({
							...repoDesc,
							error: describeReadError(outcome.value.error),
						});
					} else if (outcome.status === "fulfilled") {
						const repoHits = outcome.value.hits;
						perRepoHits.push(repoHits);
						repositoriesSearched.push({
							...repoDesc,
							...(creds.description
								? { description: creds.description }
								: {}),
							matchesFound: repoHits.length,
							...(outcome.value.notice
								? { notice: outcome.value.notice }
								: {}),
						});
					} else {
						logger.warn(
							"[Internal Code Search] Search failed on target repo",
							{
								repository: repoDesc.repository,
								roleTag: repoDesc.roleTag,
								error:
									outcome.reason instanceof Error
										? outcome.reason.message
										: String(outcome.reason),
							},
						);
						failedRepositories.push({
							...repoDesc,
							error: curateFailureError(outcome.reason),
						});
					}
				}

				// Fair round-robin interleave across repositories with results, so no
				// single repository or provider (e.g. GitHub scored vs ADO unscored) starves siblings.
				const queues = perRepoHits.filter((q) => q.length > 0);

				const trimmedResults: Array<
					CodeSearchResult & { repository: string; roleTag?: string }
				> = [];

				while (
					trimmedResults.length < requestedMax &&
					queues.some((q) => q.length > 0)
				) {
					for (const queue of queues) {
						if (trimmedResults.length >= requestedMax) {
							break;
						}
						const nextHit = queue.shift();
						if (nextHit) {
							trimmedResults.push(nextHit);
						}
					}
				}

				return NextResponse.json(
					withCoverage(
						{
							results: trimmedResults,
							totalCount: trimmedResults.length,
							repositoriesSearched,
							// No repository could be searched: HTTP 200 with the connector's `error`, as for one repository.
							...(repositoriesSearched.length === 0 &&
							firstSearchError
								? { error: firstSearchError }
								: {}),
						},
						unavailableRepos,
						failedRepositories,
					),
				);
			}

			case "get-file": {
				if (!params.path) {
					return NextResponse.json(
						{ error: "Missing required field: path" },
						{ status: 400 },
					);
				}
				const settled = await settledWithConcurrency(
					targets,
					MAX_CONCURRENT_REPO_REQUESTS,
					async (creds) => {
						const file: FileContentResult = await getRepositoryFile(
							{
								...creds,
								path: params.path as string,
							},
						);
						return {
							...file,
							repository: `${creds.owner}/${creds.repo}`,
							roleTag: creds.roleTag ?? undefined,
						};
					},
				);

				const resolvedFiles: Array<
					FileContentResult & {
						repository: string;
						roleTag?: string;
					}
				> = [];
				const failedRepositories: FailedRepository[] = [];

				for (let i = 0; i < settled.length; i++) {
					const outcome = settled[i];
					const creds = targets[i];
					if (!outcome || !creds) {
						continue;
					}
					if (outcome.status === "fulfilled") {
						const file = outcome.value;
						// No error means the repository answered, including a
						// binary or too-large file; only `error` means it failed.
						const fetchSucceeded = Boolean(file && !file.error);
						if (fetchSucceeded || targets.length === 1) {
							// One repository: pass the connector's result through,
							// `error` included (#2917).
							resolvedFiles.push(file);
						} else if (
							file?.error &&
							file.error.kind !== "not_found"
						) {
							// A denied or failed read is not "file absent here".
							failedRepositories.push({
								repository: file.repository,
								roleTag: file.roleTag,
								error: describeReadError(file.error),
							});
						}
					} else {
						logger.warn(
							"[Internal Code Search] get-file failed on target repo",
							{
								repository: `${creds.owner}/${creds.repo}`,
								roleTag: creds.roleTag ?? undefined,
								path: params.path,
								error:
									outcome.reason instanceof Error
										? outcome.reason.message
										: String(outcome.reason),
							},
						);
						failedRepositories.push({
							repository: `${creds.owner}/${creds.repo}`,
							roleTag: creds.roleTag ?? undefined,
							error: curateFailureError(outcome.reason),
						});
					}
				}

				if (resolvedFiles.length > 0) {
					return NextResponse.json(
						withCoverage(
							{
								file: resolvedFiles[0],
								files: resolvedFiles,
							},
							unavailableRepos,
							failedRepositories,
						),
					);
				}

				// Only the repositories that answered can say the file is missing.
				const failed = new Set(
					failedRepositories.map((f) => f.repository),
				);
				const checkedRepos = targets
					.filter((t) => !failed.has(`${t.owner}/${t.repo}`))
					.map((t) =>
						formatRepoLabel(`${t.owner}/${t.repo}`, t.roleTag),
					)
					.join(", ");
				const someUnread =
					failed.size > 0 || unavailableRepos.length > 0;
				return NextResponse.json(
					withCoverage(
						{
							error: !checkedRepos
								? `Could not read ${params.path} from any connected repository. This is a read failure, not proof that the file does not exist.`
								: `File not found: ${params.path} across connected repositories: ${checkedRepos}${someUnread ? ". Other connected repositories could not be read, so this is not proof that the file does not exist there." : ""}`,
						},
						unavailableRepos,
						failedRepositories,
					),
					{ status: 404 },
				);
			}

			case "list-structure": {
				const settled = await settledWithConcurrency(
					targets,
					MAX_CONCURRENT_REPO_REQUESTS,
					async (creds) => ({
						repository: `${creds.owner}/${creds.repo}`,
						roleTag: creds.roleTag ?? undefined,
						...(creds.description
							? { description: creds.description }
							: {}),
						structure: await listRepositoryStructure({
							...creds,
							directory: params.directory,
						}),
					}),
				);

				const structures: Array<{
					repository: string;
					roleTag?: string;
					description?: string;
					structure: RepositoryStructure;
				}> = [];
				const failedRepositories: FailedRepository[] = [];

				for (let i = 0; i < settled.length; i++) {
					const outcome = settled[i];
					const creds = targets[i];
					if (!outcome || !creds) {
						continue;
					}
					if (outcome.status === "fulfilled") {
						structures.push(outcome.value);
					} else {
						logger.warn(
							"[Internal Code Search] list-structure failed on target repo",
							{
								repository: `${creds.owner}/${creds.repo}`,
								roleTag: creds.roleTag ?? undefined,
								directory: params.directory,
								error:
									outcome.reason instanceof Error
										? outcome.reason.message
										: String(outcome.reason),
							},
						);
						failedRepositories.push({
							repository: `${creds.owner}/${creds.repo}`,
							roleTag: creds.roleTag ?? undefined,
							error: curateFailureError(outcome.reason),
						});
					}
				}

				if (structures.length === 0 && failedRepositories.length > 0) {
					return NextResponse.json(
						{
							error: `Failed to list repository structure: ${failedRepositories.map((f) => `${f.repository} (${f.error})`).join(", ")}`,
							failedRepositories,
						},
						{ status: 502 },
					);
				}

				return NextResponse.json(
					withCoverage(
						{
							structures,
							structure: structures[0]?.structure,
							totalFiles: structures.reduce(
								(sum, s) =>
									sum + (s.structure?.totalFiles ?? 0),
								0,
							),
							totalDirectories: structures.reduce(
								(sum, s) =>
									sum + (s.structure?.totalDirectories ?? 0),
								0,
							),
							repositoriesSearched: structures.map((s) => ({
								repository: s.repository,
								roleTag: s.roleTag,
								...(s.description
									? { description: s.description }
									: {}),
							})),
						},
						unavailableRepos,
						failedRepositories,
					),
				);
			}

			default:
				return NextResponse.json(
					{
						error: `Unknown action: ${action}. Valid actions: search, get-file, list-structure`,
					},
					{ status: 400 },
				);
		}
	} catch (error) {
		const errorMessage =
			error instanceof Error ? error.message : "Unknown error";
		logger.error("[Internal Code Search] Handler error", {
			error: errorMessage,
		});

		return NextResponse.json(
			{ error: "Internal server error" },
			{ status: 500 },
		);
	}
}
