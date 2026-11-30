import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@repo/utils", () => ({
	encryptApiKey: (v: string) => `enc_${v}`,
	decryptApiKey: (v: string) => v.replace("enc_", ""),
}));

const createProjectRepo = vi.fn().mockResolvedValue({ id: "pri_1" });
const updateProjectRepo = vi.fn().mockResolvedValue({ id: "pri_1" });

// The repo-access probe the callback consults before deciding what the row's
// status should be. Each test sets the outcome it simulates.
const verifyRepositoryAccess = vi
	.fn()
	.mockResolvedValue({ outcome: "accessible" });

vi.mock("@repo/connectors", async (importOriginal) => ({
	...(await importOriginal<typeof import("@repo/connectors")>()),
	resolveDefaultBranch: vi
		.fn()
		.mockImplementation(
			async (input: { providedBranch?: string | null }) =>
				input.providedBranch ? input.providedBranch : "main",
		),
	verifyRepositoryAccess,
}));

const saveGitHubGrantAsCredential = vi.fn().mockResolvedValue("cred_1");
const verifyGitHubState = vi.fn();
const exchangeGitHubCode = vi.fn();
const fetchGitHubUser = vi.fn();

vi.mock("../lib/github-grant-credential", () => ({
	saveGitHubGrantAsCredential,
}));

vi.mock("../lib/oauth-callback-guard", async (importOriginal) => ({
	...(await importOriginal<typeof import("../lib/oauth-callback-guard")>()),
	assertOAuthStateBoundToCaller: vi.fn().mockResolvedValue(undefined),
	consumeOAuthStateOnce: vi.fn().mockResolvedValue(null),
}));

vi.mock("../lib/oauth-state", () => ({
	decodeOAuthState: verifyGitHubState,
	encodeOAuthState: vi.fn(),
}));

vi.mock("../lib/github-oauth", async (importOriginal) => ({
	...(await importOriginal<typeof import("../lib/github-oauth")>()),
	exchangeCodeForToken: exchangeGitHubCode,
	getGitHubUser: fetchGitHubUser,
}));

vi.mock("../../projects/lib/code-indexing-trigger", () => ({
	startCodeIndexingForProject: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@repo/database", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@repo/database")>();
	return {
		...actual,
		db: {
			projectRepositoryIntegration: {
				findFirst: vi.fn().mockResolvedValue(null),
				upsert: vi.fn(),
				update: updateProjectRepo,
				create: createProjectRepo,
			},
			workflowIntegration: {
				findFirst: vi.fn().mockResolvedValue(null),
				create: vi.fn(),
				update: vi.fn(),
			},
			mCPConfig: { findMany: vi.fn().mockResolvedValue([]) },
			dataConnection: { updateMany: vi.fn() },
		},
		logRepoIntegrationActivity: vi.fn(),
		syncLegacyProjectRepoOnConnect: vi.fn(),
		createProjectRepoIntegration: createProjectRepo,
		getProjectMemberRole: vi.fn().mockResolvedValue("admin"),
		// The callback guard's live organization check. `@repo/permissions`
		// is stubbed permissive below, so any membership row passes it.
		getOrganizationMembership: vi.fn().mockResolvedValue({
			organization: { id: "org_1" },
			role: "admin",
		}),
	};
});

vi.mock("../../../lib/project-permission-decision", () => ({
	getProjectPermissionDecision: vi.fn().mockResolvedValue({
		allowed: true,
		organizationId: "org_1",
	}),
}));

vi.mock("@repo/permissions", () => ({
	hasPermission: vi.fn().mockReturnValue(true),
	Permissions: {},
	resolveOrgPermissions: vi.fn().mockReturnValue({}),
	resolveProjectPermissions: vi.fn().mockReturnValue({}),
}));

vi.mock("../../../orpc/procedures", () => ({
	tenantProtectedProcedure: {
		use: vi.fn().mockReturnThis(),
		route: vi.fn().mockReturnThis(),
		input: vi.fn().mockReturnThis(),
		output: vi.fn().mockReturnThis(),
		handler: vi.fn((fn: unknown) => ({ handler: fn })),
	},
	protectedProcedure: {
		use: vi.fn().mockReturnThis(),
		route: vi.fn().mockReturnThis(),
		input: vi.fn().mockReturnThis(),
		output: vi.fn().mockReturnThis(),
		handler: vi.fn((fn: unknown) => ({ handler: fn })),
	},
	requireOrganizationMembership: vi.fn(),
	resolveOrganizationIdForCaller: vi.fn(),
	requirePermission: vi
		.fn()
		.mockReturnValue({ use: vi.fn().mockReturnThis() }),
	requireInputOrgPermission: vi
		.fn()
		.mockReturnValue({ use: vi.fn().mockReturnThis() }),
	Permissions: {},
}));

function projectState() {
	return {
		userId: "u1",
		organizationId: "org_1",
		projectId: "proj_1",
		repositoryUrl: "https://github.com/acme/widgets",
		repositoryOwner: "acme",
		repositoryName: "widgets",
		defaultBranch: "main",
		targetType: "project" as const,
	};
}

function tokenResponse() {
	return {
		access_token: "a-token",
		token_type: "bearer",
		scope: "repo,read:user",
		refresh_token: "r-token",
		expires_in: 28800,
	};
}

describe("GitHub OAuth callback — project target", () => {
	beforeEach(() => {
		createProjectRepo.mockClear();
		updateProjectRepo.mockClear();
		verifyRepositoryAccess.mockClear();
		verifyRepositoryAccess.mockResolvedValue({ outcome: "accessible" });
	});

	it("writes an ACTIVE row when the fresh token can read the repository", async () => {
		const { handleProjectTargetCallback } = await import(
			"../procedures/github-oauth"
		);
		await handleProjectTargetCallback({
			state: projectState(),
			tokenResponse: tokenResponse(),
			githubUser: { id: 1, login: "u", name: "U", avatar_url: "" },
		});

		expect(verifyRepositoryAccess).toHaveBeenCalledTimes(1);
		expect(createProjectRepo).toHaveBeenCalledTimes(1);
		expect(createProjectRepo.mock.calls[0][0].status).toBe("ACTIVE");
		expect(createProjectRepo.mock.calls[0][0].lastError).toBeNull();
	});

	// Fizzy #2252 AC1. Before the probe existed this was the defect: the row was
	// written ACTIVE from the token exchange alone, while every later read of
	// the repository 404'd.
	it("does not write ACTIVE when the credential cannot see the repository (404)", async () => {
		verifyRepositoryAccess.mockResolvedValue({ outcome: "not-found" });
		const { handleProjectTargetCallback } = await import(
			"../procedures/github-oauth"
		);
		await handleProjectTargetCallback({
			state: projectState(),
			tokenResponse: tokenResponse(),
			githubUser: { id: 1, login: "u", name: "U", avatar_url: "" },
		});

		expect(createProjectRepo).toHaveBeenCalledTimes(1);
		const args = createProjectRepo.mock.calls[0][0];
		expect(args.status).toBe("REPO_UNAVAILABLE");
		expect(args.lastError).toMatch(/can(?:not|')t read|not visible/i);
	});

	it("maps authenticated-but-refused (403) to REPO_UNAVAILABLE with the install-app remedy", async () => {
		verifyRepositoryAccess.mockResolvedValue({ outcome: "forbidden" });
		const { handleProjectTargetCallback } = await import(
			"../procedures/github-oauth"
		);
		await handleProjectTargetCallback({
			state: projectState(),
			tokenResponse: tokenResponse(),
			githubUser: { id: 1, login: "u", name: "U", avatar_url: "" },
		});

		const args = createProjectRepo.mock.calls[0][0];
		expect(args.status).toBe("REPO_UNAVAILABLE");
		expect(args.lastError).toMatch(/app|install|grant/i);
	});

	it("keeps a rejected credential (401) on TOKEN_EXPIRED, not REPO_UNAVAILABLE", async () => {
		verifyRepositoryAccess.mockResolvedValue({ outcome: "unauthorized" });
		const { handleProjectTargetCallback } = await import(
			"../procedures/github-oauth"
		);
		await handleProjectTargetCallback({
			state: projectState(),
			tokenResponse: tokenResponse(),
			githubUser: { id: 1, login: "u", name: "U", avatar_url: "" },
		});

		const args = createProjectRepo.mock.calls[0][0];
		expect(args.status).toBe("TOKEN_EXPIRED");
		expect(args.status).not.toBe("REPO_UNAVAILABLE");
	});

	it("leaves the row ACTIVE when the probe is inconclusive (network/5xx)", async () => {
		verifyRepositoryAccess.mockResolvedValue("unreachable");
		const { handleProjectTargetCallback } = await import(
			"../procedures/github-oauth"
		);
		await handleProjectTargetCallback({
			state: projectState(),
			tokenResponse: tokenResponse(),
			githubUser: { id: 1, login: "u", name: "U", avatar_url: "" },
		});

		// Inconclusive ≠ cannot-read: the token exchange succeeded seconds
		// earlier, so today's behaviour stands and the sweep re-classifies.
		expect(createProjectRepo.mock.calls[0][0].status).toBe("ACTIVE");
	});

	it("reconnecting over a PAT-connected row converts it honestly to OAuth", async () => {
		const db = (await import("@repo/database")).db;
		vi.mocked(db.projectRepositoryIntegration.findFirst).mockResolvedValue({
			id: "pri_existing",
		} as never);

		const { handleProjectTargetCallback } = await import(
			"../procedures/github-oauth"
		);
		await handleProjectTargetCallback({
			state: projectState(),
			tokenResponse: tokenResponse(),
			githubUser: { id: 1, login: "u", name: "U", avatar_url: "" },
		});

		expect(updateProjectRepo).toHaveBeenCalledTimes(1);
		const data = updateProjectRepo.mock.calls[0][0].data;
		expect(data.authMethod).toBe("OAUTH");
		expect(data.encryptedPat).toBeNull();
		// Reconnect must hand the row a full retirement budget, not inherit
		// whatever count the previous credential accumulated.
		expect(data.probeFailCount).toBe(0);
	});

	// Fizzy #2662: the URL signed into `state` at OAuth start is caller-supplied
	// and was never re-validated before this write.
	it("stores the canonical form of a caller-supplied repositoryUrl (trailing .git removed)", async () => {
		// The previous test left `findFirst` resolving an existing row (it is a
		// module-level mock, not reset by this file's `beforeEach`); reset it so
		// this test takes the CREATE branch it means to exercise.
		const db = (await import("@repo/database")).db;
		vi.mocked(db.projectRepositoryIntegration.findFirst).mockResolvedValue(
			null,
		);

		const { handleProjectTargetCallback } = await import(
			"../procedures/github-oauth"
		);
		await handleProjectTargetCallback({
			state: {
				...projectState(),
				repositoryUrl: "https://github.com/acme/widgets.git",
			},
			tokenResponse: tokenResponse(),
			githubUser: { id: 1, login: "u", name: "U", avatar_url: "" },
		});

		expect(createProjectRepo.mock.calls[0][0].repositoryUrl).toBe(
			"https://github.com/acme/widgets",
		);
	});

	it("refuses a caller-supplied repositoryUrl carrying a query string, before writing anything", async () => {
		const { handleProjectTargetCallback } = await import(
			"../procedures/github-oauth"
		);
		await expect(
			handleProjectTargetCallback({
				state: {
					...projectState(),
					repositoryUrl: "https://github.com/acme/widgets?ref=main",
				},
				tokenResponse: tokenResponse(),
				githubUser: { id: 1, login: "u", name: "U", avatar_url: "" },
			}),
		).rejects.toMatchObject({ message: "Cannot parse repository URL" });

		expect(createProjectRepo).not.toHaveBeenCalled();
	});

	// Codex follow-up on Fizzy #2662: `repositoryUrl` is optional on the OAuth
	// start schema. When it's omitted, the fallback built from
	// `repositoryOwner`/`repositoryName` (also unvalidated strings on that
	// schema) used to be interpolated straight into the stored URL without
	// ever going through `parseRepoUrl`.
	it("refuses a query string carried in repositoryName when repositoryUrl is omitted", async () => {
		const { handleProjectTargetCallback } = await import(
			"../procedures/github-oauth"
		);
		const repositoryNameWithQuery = ["widgets", "ref=main"].join("?");
		await expect(
			handleProjectTargetCallback({
				state: {
					...projectState(),
					repositoryUrl: undefined,
					repositoryName: repositoryNameWithQuery,
				},
				tokenResponse: tokenResponse(),
				githubUser: { id: 1, login: "u", name: "U", avatar_url: "" },
			}),
		).rejects.toMatchObject({ message: "Cannot parse repository URL" });

		expect(createProjectRepo).not.toHaveBeenCalled();
	});

	it("refuses a fragment carried in repositoryName when repositoryUrl is omitted", async () => {
		const { handleProjectTargetCallback } = await import(
			"../procedures/github-oauth"
		);
		const repositoryNameWithFragment = ["widgets", "readme"].join("#");
		await expect(
			handleProjectTargetCallback({
				state: {
					...projectState(),
					repositoryUrl: undefined,
					repositoryName: repositoryNameWithFragment,
				},
				tokenResponse: tokenResponse(),
				githubUser: { id: 1, login: "u", name: "U", avatar_url: "" },
			}),
		).rejects.toMatchObject({ message: "Cannot parse repository URL" });

		expect(createProjectRepo).not.toHaveBeenCalled();
	});

	// Codex follow-up on Fizzy #2662: `repositoryUrl`, `repositoryOwner`, and
	// `repositoryName` are three independent, unvalidated fields on the signed
	// state. Without this check, a state naming repository A in
	// owner/name but carrying a URL for repository B would probe and store a
	// row for A using B's URL — a mismatch nothing upstream catches.
	it("refuses when repositoryUrl names a different repository than repositoryOwner/repositoryName", async () => {
		const { handleProjectTargetCallback } = await import(
			"../procedures/github-oauth"
		);
		await expect(
			handleProjectTargetCallback({
				state: {
					...projectState(),
					repositoryUrl: "https://github.com/other-org/other-repo",
					repositoryOwner: "acme",
					repositoryName: "widgets",
				},
				tokenResponse: tokenResponse(),
				githubUser: { id: 1, login: "u", name: "U", avatar_url: "" },
			}),
		).rejects.toMatchObject({
			message: "Repository URL does not match the selected repository",
		});

		expect(createProjectRepo).not.toHaveBeenCalled();
		expect(verifyRepositoryAccess).not.toHaveBeenCalled();
	});

	it("rejects a role tag held by another repository before saving the credential", async () => {
		const { db } = await import("@repo/database");
		const { githubOAuthProcedures } = await import(
			"../procedures/github-oauth"
		);
		process.env.FABRIC_GITHUB_CLIENT_ID = "client-id";
		process.env.FABRIC_GITHUB_CLIENT_SECRET = "client-secret";
		verifyGitHubState.mockReturnValue({
			...projectState(),
			provider: "github",
			roleTag: "Legacy",
		});
		exchangeGitHubCode.mockResolvedValue(tokenResponse());
		fetchGitHubUser.mockResolvedValue({
			id: 1,
			login: "u",
			name: "U",
			avatar_url: "",
		});
		vi.mocked(
			db.projectRepositoryIntegration.findFirst,
		).mockResolvedValueOnce({
			id: "pri_other",
			repositoryOwner: "example-org",
			repositoryName: "other-repo",
		} as any);

		const callbackHandler = (
			githubOAuthProcedures.callback as unknown as {
				handler: (args: unknown) => Promise<{
					success: boolean;
					message?: string;
				}>;
			}
		).handler;
		const result = await callbackHandler({
			input: { code: "oauth-code", state: "signed-state" },
			context: { user: { id: "u1" } },
		});

		expect(result).toEqual({
			success: false,
			message:
				'The role tag "Legacy" is already assigned to example-org/other-repo',
		});
		expect(saveGitHubGrantAsCredential).not.toHaveBeenCalled();
		expect(createProjectRepo).not.toHaveBeenCalled();
	});

	it("allows reconnecting the same repository with its own role tag", async () => {
		const { db } = await import("@repo/database");
		const { githubOAuthProcedures } = await import(
			"../procedures/github-oauth"
		);
		process.env.FABRIC_GITHUB_CLIENT_ID = "client-id";
		process.env.FABRIC_GITHUB_CLIENT_SECRET = "client-secret";
		verifyGitHubState.mockReturnValue({
			...projectState(),
			provider: "github",
			roleTag: "Legacy",
		});
		exchangeGitHubCode.mockResolvedValue(tokenResponse());
		fetchGitHubUser.mockResolvedValue({
			id: 1,
			login: "u",
			name: "U",
			avatar_url: "",
		});
		vi.mocked(db.projectRepositoryIntegration.findFirst)
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce({ id: "pri_existing" } as any);

		const callbackHandler = (
			githubOAuthProcedures.callback as unknown as {
				handler: (args: unknown) => Promise<{ success: boolean }>;
			}
		).handler;
		const result = await callbackHandler({
			input: { code: "oauth-code", state: "signed-state" },
			context: { user: { id: "u1" } },
		});

		expect(result.success).toBe(true);
		expect(
			vi.mocked(db.projectRepositoryIntegration.findFirst),
		).toHaveBeenCalledWith(
			expect.objectContaining({
				where: {
					projectId: "proj_1",
					roleTag: { equals: "Legacy", mode: "insensitive" },
					NOT: {
						provider: "GITHUB",
						repositoryOwner: {
							equals: "acme",
							mode: "insensitive",
						},
						OR: [
							{
								repositoryName: {
									equals: "widgets",
									mode: "insensitive",
								},
							},
						],
					},
				},
			}),
		);
		expect(saveGitHubGrantAsCredential).toHaveBeenCalledTimes(1);
	});

	it("updates roleTag when reconnecting an existing repository with a new tag", async () => {
		const { db } = await import("@repo/database");
		const { handleProjectTargetCallback } = await import(
			"../procedures/github-oauth"
		);
		vi.mocked(
			db.projectRepositoryIntegration.findFirst,
		).mockResolvedValueOnce({ id: "pri_existing" } as any);

		await handleProjectTargetCallback({
			state: { ...projectState(), roleTag: "  NewTag  " },
			tokenResponse: tokenResponse(),
			githubUser: { id: 1, login: "u", name: "U", avatar_url: "" },
		});

		expect(updateProjectRepo).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: "pri_existing" },
				data: expect.objectContaining({ roleTag: "NewTag" }),
			}),
		);
	});

	it("preserves the existing roleTag when reconnecting with no tag", async () => {
		const { db } = await import("@repo/database");
		const { handleProjectTargetCallback } = await import(
			"../procedures/github-oauth"
		);
		vi.mocked(
			db.projectRepositoryIntegration.findFirst,
		).mockResolvedValueOnce({ id: "pri_existing" } as any);

		await handleProjectTargetCallback({
			state: { ...projectState(), roleTag: undefined },
			tokenResponse: tokenResponse(),
			githubUser: { id: 1, login: "u", name: "U", avatar_url: "" },
		});

		expect(updateProjectRepo).toHaveBeenCalledTimes(1);
		expect(updateProjectRepo.mock.calls[0][0].data.roleTag).toBeUndefined();
	});

	it("returns the role-tag conflict message when the write hits P2002 in a race", async () => {
		const { db } = await import("@repo/database");
		const { githubOAuthProcedures } = await import(
			"../procedures/github-oauth"
		);
		process.env.FABRIC_GITHUB_CLIENT_ID = "client-id";
		process.env.FABRIC_GITHUB_CLIENT_SECRET = "client-secret";
		verifyGitHubState.mockReturnValue({
			...projectState(),
			provider: "github",
			roleTag: "Legacy",
		});
		exchangeGitHubCode.mockResolvedValue(tokenResponse());
		fetchGitHubUser.mockResolvedValue({
			id: 1,
			login: "u",
			name: "U",
			avatar_url: "",
		});
		vi.mocked(db.projectRepositoryIntegration.findFirst)
			.mockResolvedValueOnce(null) // pre-check
			.mockResolvedValueOnce({ id: "pri_existing" } as any) // existing row inside handleProjectTargetCallback
			.mockResolvedValueOnce({
				id: "pri_other",
				repositoryOwner: "example-org",
				repositoryName: "other-repo",
			} as any); // holder lookup on P2002
		updateProjectRepo.mockRejectedValueOnce(
			Object.assign(new Error("Unique constraint failed"), {
				code: "P2002",
			}),
		);

		const callbackHandler = (
			githubOAuthProcedures.callback as unknown as {
				handler: (args: unknown) => Promise<{
					success: boolean;
					message?: string;
				}>;
			}
		).handler;
		const result = await callbackHandler({
			input: { code: "oauth-code", state: "signed-state" },
			context: { user: { id: "u1" } },
		});

		expect(result).toEqual({
			success: false,
			message:
				'The role tag "Legacy" is already assigned to example-org/other-repo',
		});
	});
});
