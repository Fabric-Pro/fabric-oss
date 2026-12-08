/**
 * Tests for `startExistingSetupProcedure` — Azure DevOps repo-URL handling
 * (Task Group 4.3 of the Azure DevOps code-repository spec).
 *
 * This procedure historically auto-created `ProjectRepositoryIntegration` rows
 * for GitHub and GitLab only; Azure DevOps URLs fell through both branches and
 * were silently dropped. ADO authenticates with a per-repo PAT (no stored OAuth
 * `workflowIntegration`), so the shared `AzureDevOpsPatRepoPicker` now creates
 * the integration up front via `repositoryIntegrations.connect`.
 *
 * These tests lock the fixed contract:
 *   - ADO repo URLs are PASSED THROUGH to `existingProjectSetupWorkflow`
 *     (the `repoUrls` arg is provider-agnostic — never provider-filtered).
 *   - The ADO branch is gated to project OWNERs (parity with GitHub/GitLab).
 *   - The procedure NEVER recreates an ADO integration here
 *     (`createProjectRepoIntegration` is never called for AZURE_DEVOPS) — it is
 *     a deliberate no-op, because the picker already created it.
 */

import { encryptApiKey } from "@repo/utils";
import { beforeEach, describe, expect, it, vi } from "vitest";

// ---------------------------------------------------------------------------
// Hoisted mock factories
// ---------------------------------------------------------------------------
const mockProjectFindUnique = vi.fn();
const mockProjectUpdate = vi.fn();
const mockRepoIntegrationFindFirst = vi.fn();
const mockRepoIntegrationUpdate = vi.fn();
const mockWorkflowIntegrationFindFirst = vi.fn();
const mockCreateProjectRepoIntegration = vi.fn();
const mockSyncLegacyProjectRepoOnConnect = vi.fn();
const mockGetProjectMemberRole = vi.fn();
const mockLogRepoIntegrationActivity = vi.fn();
const mockParseRepoUrl = vi.fn();
const mockIssueAIToken = vi.fn();
const mockWorkflowStart = vi.fn();
const mockGetTemporalClient = vi.fn();
const mockAssertSafeOutboundUrlResolved = vi.fn();

const mockRepoIntegrationFindMany = vi.fn();

vi.mock("@repo/database", () => ({
	db: {
		project: {
			findUnique: (...args: unknown[]) => mockProjectFindUnique(...args),
			update: (...args: unknown[]) => mockProjectUpdate(...args),
		},
		projectRepositoryIntegration: {
			findFirst: (...args: unknown[]) =>
				mockRepoIntegrationFindFirst(...args),
			findMany: (...args: unknown[]) =>
				mockRepoIntegrationFindMany(...args),
			update: (...args: unknown[]) => mockRepoIntegrationUpdate(...args),
		},
		workflowIntegration: {
			findFirst: (...args: unknown[]) =>
				mockWorkflowIntegrationFindFirst(...args),
		},
	},
	createProjectRepoIntegration: (...args: unknown[]) =>
		mockCreateProjectRepoIntegration(...args),
	syncLegacyProjectRepoOnConnect: (...args: unknown[]) =>
		mockSyncLegacyProjectRepoOnConnect(...args),
	getProjectMemberRole: (...args: unknown[]) =>
		mockGetProjectMemberRole(...args),
	logRepoIntegrationActivity: (...args: unknown[]) =>
		mockLogRepoIntegrationActivity(...args),
	parseRepoUrl: (...args: unknown[]) => mockParseRepoUrl(...args),
	ProjectMemberRole: { OWNER: "OWNER", ADMIN: "ADMIN", MEMBER: "MEMBER" },
}));

// The person's GitLab connection, read through the connection service. The
// double derives it from the same seeded rows the GitHub arm reads, the way
// the service's evidence-based adoption classifies a stored credential: PAT
// fields alone are a personal access token, anything with an OAuth
// `access_token` an OAuth grant.
vi.mock("@repo/integrations/gitlab", () => ({
	getGitLabConnectionToken: async (tenant: {
		userId: string;
		organizationId: string | null;
	}) => {
		const row = (await mockWorkflowIntegrationFindFirst({
			where: {
				userId: tenant.userId,
				provider: "GITLAB",
				NOT: { name: "GITLAB_OAUTH_APP" },
				isActive: true,
				organizationId: tenant.organizationId,
			},
		})) as { credentials?: string } | null;
		if (!row?.credentials) {
			return {
				ok: false,
				reason: "not-connected",
				message: "not connected",
			};
		}
		const { decryptApiKey } = await import("@repo/utils");
		let cred: Record<string, string | undefined>;
		try {
			cred = JSON.parse(decryptApiKey(row.credentials));
		} catch {
			// The service reports an unreadable credential as a failure.
			return { ok: false, reason: "transient", message: "unreadable" };
		}
		const pat = cred.GITLAB_ACCESS_TOKEN || cred.apiToken || cred.pat;
		const isPat = !cred.access_token && !cred.refresh_token && Boolean(pat);
		const accessToken = isPat ? pat : cred.access_token;
		if (!accessToken) {
			return {
				ok: false,
				reason: "not-connected",
				message: "not connected",
			};
		}
		return {
			ok: true,
			accessToken,
			issuer: isPat
				? { kind: "pat", origin: "https://gitlab.com" }
				: {
						kind: "app",
						clientId: "app-client",
						origin: "https://gitlab.com",
					},
			origin: "https://gitlab.com",
			integrationId: "wi-gitlab",
			generation: 1,
			settings: {},
		};
	},
}));

vi.mock("@repo/ai-token", () => ({
	issueAIToken: (...args: unknown[]) => mockIssueAIToken(...args),
}));

vi.mock("@repo/temporal", () => ({
	getTemporalClient: (...args: unknown[]) => mockGetTemporalClient(...args),
}));

const mockProjectSetupIsPaused = vi.fn();
const mockCancelPausedSetupsOfProject = vi.fn();
vi.mock("../../lib/paused-setup", () => ({
	projectSetupIsPaused: (...args: unknown[]) =>
		mockProjectSetupIsPaused(...args),
	cancelPausedSetupsOfProject: (...args: unknown[]) =>
		mockCancelPausedSetupsOfProject(...args),
}));

vi.mock("@repo/utils", () => ({
	encryptApiKey: (value: string | undefined) => {
		if (!value) {
			throw new Error("API key cannot be empty");
		}
		return `encrypted:${value}`;
	},
	decryptApiKey: (value: string) => value.replace(/^encrypted:/, ""),
}));
vi.mock("@repo/utils/url-security", () => ({
	assertSafeOutboundUrlResolved: (...args: unknown[]) =>
		mockAssertSafeOutboundUrlResolved(...args),
}));

// withCorrelationMemo just augments + returns its options object.
vi.mock("../../../../lib/temporal-correlation", () => ({
	withCorrelationMemo: (options: unknown) => options,
}));

const mockResolveDefaultBranch = vi.fn();
// The GitHub auto-populate arm probes the repository itself (Fizzy #2252);
// outcomes drive skip-vs-create. GitLab PATs still use their dedicated
// validator, unchanged.
const mockVerifyRepositoryAccess = vi
	.fn()
	.mockResolvedValue({ outcome: "accessible" });
const mockValidateGitLabPat = vi.fn().mockResolvedValue({ ok: true });
vi.mock("@repo/connectors", () => ({
	resolveDefaultBranch: (...args: unknown[]) =>
		mockResolveDefaultBranch(...args),
	verifyRepositoryAccess: (...args: unknown[]) =>
		mockVerifyRepositoryAccess(...args),
	validateGitLabPat: (...args: unknown[]) => mockValidateGitLabPat(...args),
}));

// A GitHub token the import form saved in the credential manager.
const mockResolveCredential = vi.fn();
const mockResolveCredentialActor = vi.fn();
vi.mock("@repo/integrations/credential-manager", () => ({
	resolveCredential: (...args: unknown[]) => mockResolveCredential(...args),
}));
vi.mock("@repo/integrations/repo-auth", () => ({
	REPOSITORY_CREDENTIAL_KINDS: ["PAT", "OAUTH", "GITHUB_APP_USER"],
}));
vi.mock("../../../credential-manager/lib/context", () => ({
	resolveCredentialActor: (...args: unknown[]) =>
		mockResolveCredentialActor(...args),
}));

vi.mock("../../../../orpc/procedures", () => {
	const builder: Record<string, unknown> = {};
	builder.use = () => builder;
	builder.route = () => builder;
	builder.input = (schema: unknown) => {
		builder.inputSchema = schema;
		return builder;
	};
	builder.handler = (fn: unknown) => ({
		handler: fn,
		inputSchema: builder.inputSchema,
	});
	return {
		tenantProtectedProcedure: builder,
		resolveOrganizationId: (orgId: string | null | undefined) =>
			orgId ?? null,
		Permissions: new Proxy({}, { get: (_t, p) => String(p) }),
		requirePermission: () => (c: unknown) => c,
		requireProjectPermission: () => (c: unknown) => c,
	};
});

interface HandlerInput {
	projectId: string;
	organizationId?: string | null;
	repoUrls?: string[];
	selectedDocumentTypes?: string[];
	projectTypes?: string[];
	projectName: string;
	credentialId?: string;
}

type Handler = (args: {
	input: HandlerInput;
	context: {
		user: { id: string; name: string };
		session: { id: string };
	};
}) => Promise<{ workflowId: string; status: string }>;

async function loadHandler(): Promise<Handler> {
	const mod = await import("../start-existing-setup");
	return (mod.startExistingSetupProcedure as unknown as { handler: Handler })
		.handler;
}

const baseContext = {
	user: { id: "user-1", name: "User One" },
	session: { id: "session-1" },
};

const ADO_URL = "https://dev.azure.com/my-org/Proj/_git/repo";

beforeEach(() => {
	vi.resetAllMocks();
	mockRepoIntegrationFindMany.mockResolvedValue([]);
	mockVerifyRepositoryAccess.mockResolvedValue({ outcome: "accessible" });
	mockValidateGitLabPat.mockResolvedValue({ ok: true });
	mockProjectFindUnique.mockResolvedValue({
		id: "p1",
		organizationId: "org-1",
		name: "Proj",
		codeAnalysisStatus: "NOT_STARTED",
		defaultBranch: "main",
		projectManagementMcpConfigId: null,
		projectManagementContainerId: null,
		projectManagementAdditionalContext: null,
	});
	mockProjectUpdate.mockResolvedValue(undefined);
	// No prior ADO integration row by default (picker is assumed to have made it,
	// but the lookup is what we assert — the recreation must never happen).
	mockRepoIntegrationFindFirst.mockResolvedValue({ id: "existing-int" });
	// No stored OAuth integration for GitHub/GitLab.
	mockWorkflowIntegrationFindFirst.mockResolvedValue(null);
	mockGetProjectMemberRole.mockResolvedValue("OWNER");
	mockLogRepoIntegrationActivity.mockResolvedValue(undefined);
	mockIssueAIToken.mockResolvedValue("ai-token-123");
	mockAssertSafeOutboundUrlResolved.mockResolvedValue(undefined);
	// parseRepoUrl returns AZURE_DEVOPS for our ADO fixture URL.
	mockParseRepoUrl.mockReturnValue({
		provider: "AZURE_DEVOPS",
		owner: "my-org",
		name: "repo",
		url: ADO_URL,
	});
	mockWorkflowStart.mockResolvedValue({ workflowId: "wf-1" });
	mockGetTemporalClient.mockResolvedValue({
		workflow: { start: mockWorkflowStart },
	});
});

describe("startExistingSetupProcedure — input", () => {
	it("drops the retired Features type from a draft's selection (Fizzy #2776)", async () => {
		const mod = await import("../start-existing-setup");
		const { inputSchema } = mod.startExistingSetupProcedure as unknown as {
			inputSchema: {
				parse: (v: unknown) => { selectedDocumentTypes: string[] };
			};
		};

		const parsed = inputSchema.parse({
			projectId: "proj-1",
			projectName: "Example Project",
			selectedDocumentTypes: ["PRD", "USER_STORY", "ARCHITECTURE"],
		});

		expect(parsed.selectedDocumentTypes).toEqual(["PRD", "ARCHITECTURE"]);
	});
});

describe("startExistingSetupProcedure — Azure DevOps repo URLs", () => {
	it("rejects a repository URL whose host resolves to a non-public address", async () => {
		mockAssertSafeOutboundUrlResolved.mockRejectedValueOnce(
			new Error("Private network access is not allowed"),
		);
		const handler = await loadHandler();

		await expect(
			handler({
				input: {
					projectId: "p1",
					organizationId: "org-1",
					repoUrls: [ADO_URL],
					selectedDocumentTypes: [],
					projectTypes: ["web"],
					projectName: "Proj",
				},
				context: baseContext,
			}),
		).rejects.toMatchObject({
			code: "BAD_REQUEST",
			message: `Repository URL must resolve to a public address: ${ADO_URL}`,
		});

		expect(mockIssueAIToken).not.toHaveBeenCalled();
		expect(mockWorkflowStart).not.toHaveBeenCalled();
	});

	it("passes Azure DevOps repo URLs through to existingProjectSetupWorkflow (no provider filter)", async () => {
		const handler = await loadHandler();
		const result = await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: [ADO_URL],
				selectedDocumentTypes: [],
				projectTypes: ["web"],
				projectName: "Proj",
			},
			context: baseContext,
		});

		expect(result.status).toBe("SCANNING");
		expect(mockWorkflowStart).toHaveBeenCalledTimes(1);

		const [workflowName, options] = mockWorkflowStart.mock.calls[0];
		expect(workflowName).toBe("existingProjectSetupWorkflow");

		const args = (options as { args: unknown[] }).args[0] as {
			repoUrls: string[];
		};
		// The ADO URL survives — it is NOT dropped.
		expect(args.repoUrls).toEqual([ADO_URL]);
		// Bulk work: the run and its agents' token are the setup job, on the
		// shared plans, never the clicker's own (Fizzy #2770).
		expect(args).toMatchObject({
			userId: expect.any(String),
			jobType: "project-setup",
		});
		expect(args).not.toHaveProperty("planEligible");
		expect(mockIssueAIToken).toHaveBeenCalledWith(
			expect.objectContaining({ jobType: "project-setup" }),
		);
		expect(mockIssueAIToken.mock.calls[0]?.[0]).not.toHaveProperty(
			"planEligible",
		);
	});

	it("does NOT recreate the ADO integration (deliberate no-op; the picker already created it)", async () => {
		const handler = await loadHandler();
		await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: [ADO_URL],
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		// The ADO branch runs the existence lookup (OWNER gate satisfied) ...
		expect(mockRepoIntegrationFindFirst).toHaveBeenCalledWith({
			where: {
				projectId: "p1",
				provider: "AZURE_DEVOPS",
				repositoryOwner: "my-org",
				repositoryName: "repo",
			},
		});
		// ... but NEVER recreates an integration for ADO.
		expect(mockCreateProjectRepoIntegration).not.toHaveBeenCalled();
	});

	it("warns (but still passes the URL through) when no ADO integration exists yet", async () => {
		mockRepoIntegrationFindFirst.mockResolvedValue(null);
		const warnSpy = vi
			.spyOn(console, "warn")
			.mockImplementation(() => undefined);

		const handler = await loadHandler();
		await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: [ADO_URL],
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		expect(warnSpy).toHaveBeenCalledTimes(1);
		expect(warnSpy.mock.calls[0][0]).toContain("Azure DevOps");
		// No auto-creation even on the missing-integration path.
		expect(mockCreateProjectRepoIntegration).not.toHaveBeenCalled();
		// The URL still reaches the workflow.
		const [, options] = mockWorkflowStart.mock.calls[0];
		const args = (options as { args: unknown[] }).args[0] as {
			repoUrls: string[];
		};
		expect(args.repoUrls).toEqual([ADO_URL]);

		warnSpy.mockRestore();
	});

	it("OWNER gate: a non-owner skips the ADO branch entirely (no lookup, no create) but the URL still flows", async () => {
		mockGetProjectMemberRole.mockResolvedValue("MEMBER");

		const handler = await loadHandler();
		await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: [ADO_URL],
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		// Non-owner → the ADO branch (and GitHub/GitLab branches) never query.
		expect(mockRepoIntegrationFindFirst).not.toHaveBeenCalled();
		expect(mockCreateProjectRepoIntegration).not.toHaveBeenCalled();

		// The workflow still starts with the ADO URL — the gate only governs
		// integration auto-population, not whether URLs reach the workflow.
		const [, options] = mockWorkflowStart.mock.calls[0];
		const args = (options as { args: unknown[] }).args[0] as {
			repoUrls: string[];
		};
		expect(args.repoUrls).toEqual([ADO_URL]);
	});
});

describe("startExistingSetupProcedure — Bitbucket repo URLs", () => {
	const BITBUCKET_URL = "https://bitbucket.org/example-ws/widgets";
	const input = {
		projectId: "p1",
		organizationId: "org-1",
		repoUrls: [BITBUCKET_URL],
		selectedDocumentTypes: [],
		projectTypes: [],
		projectName: "Proj",
	};

	beforeEach(() => {
		mockParseRepoUrl.mockReturnValue({
			provider: "BITBUCKET",
			owner: "example-ws",
			name: "widgets",
			url: BITBUCKET_URL,
		});
	});

	it("passes a connected Bitbucket repository through to the workflow and creates nothing", async () => {
		const handler = await loadHandler();
		const result = await handler({ input, context: baseContext });

		expect(result).toMatchObject({ status: "SCANNING" });
		expect(result.skippedRepos).toBeUndefined();
		expect(mockRepoIntegrationFindFirst).toHaveBeenCalledWith({
			where: {
				projectId: "p1",
				provider: "BITBUCKET",
				repositoryOwner: "example-ws",
				repositoryName: "widgets",
				status: "ACTIVE",
			},
		});
		expect(mockCreateProjectRepoIntegration).not.toHaveBeenCalled();
		const [, options] = mockWorkflowStart.mock.calls[0];
		const args = (options as { args: unknown[] }).args[0] as {
			repoUrls: string[];
		};
		expect(args.repoUrls).toEqual([BITBUCKET_URL]);
	});

	it("reports a Bitbucket repository with no ACTIVE connection as skipped, and still starts", async () => {
		mockRepoIntegrationFindFirst.mockResolvedValue(null);

		const handler = await loadHandler();
		const result = await handler({ input, context: baseContext });

		expect(result.skippedRepos).toEqual(["Bitbucket: example-ws/widgets"]);
		expect(mockCreateProjectRepoIntegration).not.toHaveBeenCalled();
		expect(mockWorkflowStart).toHaveBeenCalledTimes(1);
	});
});

describe("startExistingSetupProcedure — GitHub and GitLab auto-populate", () => {
	it("auto-detects default branch from GitHub API if project.defaultBranch is null", async () => {
		const GITHUB_URL = "https://github.com/my-org/my-repo";
		mockProjectFindUnique.mockResolvedValue({
			id: "p1",
			organizationId: "org-1",
			name: "Proj",
			codeAnalysisStatus: "NOT_STARTED",
			defaultBranch: null,
			projectManagementMcpConfigId: null,
			projectManagementContainerId: null,
			projectManagementAdditionalContext: null,
		});

		mockWorkflowIntegrationFindFirst.mockResolvedValue({
			id: "wi-1",
			credentials: encryptApiKey(
				JSON.stringify({
					access_token: "fake-github-token",
					scope: "repo",
				}),
			),
		});

		mockParseRepoUrl.mockReturnValue({
			provider: "GITHUB",
			owner: "my-org",
			name: "my-repo",
			url: "https://github.com/my-org/my-repo",
		});
		mockRepoIntegrationFindFirst.mockResolvedValue(null);

		mockVerifyRepositoryAccess.mockResolvedValueOnce({
			outcome: "accessible",
			defaultBranch: "github-dev",
		});
		mockResolveDefaultBranch.mockResolvedValueOnce("github-dev");

		const handler = await loadHandler();
		await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: [GITHUB_URL],
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		expect(mockCreateProjectRepoIntegration).toHaveBeenCalledWith(
			expect.objectContaining({ defaultBranch: "github-dev" }),
		);

		expect(mockSyncLegacyProjectRepoOnConnect).toHaveBeenCalledWith(
			"p1",
			GITHUB_URL,
			"my-org",
			"my-repo",
			"github-dev",
		);
	});

	it("keeps the project's branch for its own repository only", async () => {
		mockProjectFindUnique.mockResolvedValue({
			id: "p1",
			organizationId: "org-1",
			name: "Proj",
			codeAnalysisStatus: "NOT_STARTED",
			repositoryOwner: "my-org",
			repositoryName: "product",
			defaultBranch: "master",
			projectManagementMcpConfigId: null,
			projectManagementContainerId: null,
			projectManagementAdditionalContext: null,
		});
		mockWorkflowIntegrationFindFirst.mockResolvedValue({
			id: "wi-1",
			credentials: encryptApiKey(
				JSON.stringify({
					access_token: "fake-github-token",
					scope: "repo",
				}),
			),
		});
		mockParseRepoUrl.mockImplementation((url: string) => {
			const name = url.split("/").pop() ?? "";
			return { provider: "GITHUB", owner: "my-org", name, url };
		});
		mockRepoIntegrationFindFirst.mockResolvedValue(null);
		mockVerifyRepositoryAccess.mockResolvedValue({
			outcome: "accessible",
			defaultBranch: "main",
		});
		mockResolveDefaultBranch.mockImplementation(
			async ({ providedBranch }: { providedBranch?: string }) =>
				providedBranch ?? "main",
		);

		const handler = await loadHandler();
		await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: [
					"https://github.com/my-org/product",
					"https://github.com/my-org/ai-rules",
				],
				repoTags: {
					"https://github.com/my-org/ai-rules": "instructions",
				},
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		expect(mockCreateProjectRepoIntegration).toHaveBeenCalledWith(
			expect.objectContaining({
				repositoryName: "product",
				defaultBranch: "master",
			}),
		);
		expect(mockCreateProjectRepoIntegration).toHaveBeenCalledWith(
			expect.objectContaining({
				repositoryName: "ai-rules",
				defaultBranch: "main",
			}),
		);
	});

	it("resolves the GitLab default branch with the PAT if project.defaultBranch is null", async () => {
		const GITLAB_URL = "https://gitlab.com/my-org/my-repo";
		mockProjectFindUnique.mockResolvedValue({
			id: "p1",
			organizationId: "org-1",
			name: "Proj",
			codeAnalysisStatus: "NOT_STARTED",
			defaultBranch: null,
			projectManagementMcpConfigId: null,
			projectManagementContainerId: null,
			projectManagementAdditionalContext: null,
		});

		mockWorkflowIntegrationFindFirst
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce({
				id: "wi-2",
				credentials: encryptApiKey(
					JSON.stringify({ GITLAB_ACCESS_TOKEN: "glpat-example" }),
				),
			});

		mockParseRepoUrl.mockReturnValue({
			provider: "GITLAB",
			owner: "my-org",
			name: "my-repo",
			url: "https://gitlab.com/my-org/my-repo",
		});
		mockRepoIntegrationFindFirst.mockResolvedValue(null);
		mockResolveDefaultBranch.mockResolvedValueOnce("gitlab-dev");

		const handler = await loadHandler();
		await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: [GITLAB_URL],
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		expect(mockResolveDefaultBranch).toHaveBeenCalledWith({
			providedBranch: undefined,
			provider: "GITLAB",
			token: "glpat-example",
			repositoryUrl: GITLAB_URL,
			owner: "my-org",
			repo: "my-repo",
		});

		expect(mockCreateProjectRepoIntegration).toHaveBeenCalledWith(
			expect.objectContaining({ defaultBranch: "gitlab-dev" }),
		);

		expect(mockSyncLegacyProjectRepoOnConnect).toHaveBeenCalledWith(
			"p1",
			GITLAB_URL,
			"my-org",
			"my-repo",
			"gitlab-dev",
		);
	});

	it("auto-populates PAT credential when apiKey is present", async () => {
		mockParseRepoUrl.mockReturnValue({
			provider: "GITHUB",
			owner: "my-org",
			name: "my-repo",
			url: "https://github.com/my-org/my-repo",
		});
		mockWorkflowIntegrationFindFirst.mockResolvedValue({
			credentials: encryptApiKey(
				JSON.stringify({ apiKey: "ghp_pat123" }),
			),
		});
		mockRepoIntegrationFindFirst.mockResolvedValue(null);
		mockResolveDefaultBranch.mockResolvedValueOnce("main");
		const handler = await loadHandler();
		await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: ["https://github.com/my-org/my-repo"],
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		expect(mockCreateProjectRepoIntegration).toHaveBeenCalledWith(
			expect.objectContaining({
				authMethod: "PAT",
				encryptedPat: "encrypted:ghp_pat123",
				encryptedAccessToken: undefined,
				tokenScopes: [],
			}),
		);
		expect(mockSyncLegacyProjectRepoOnConnect).toHaveBeenCalledWith(
			"p1",
			"https://github.com/my-org/my-repo",
			"my-org",
			"my-repo",
			"main",
		);
	});

	it("prefers OAuth credential when access_token and apiKey are both present", async () => {
		mockParseRepoUrl.mockReturnValue({
			provider: "GITHUB",
			owner: "my-org",
			name: "my-repo",
			url: "https://github.com/my-org/my-repo",
		});
		mockWorkflowIntegrationFindFirst.mockResolvedValue({
			credentials: encryptApiKey(
				JSON.stringify({
					access_token: "gho_123",
					apiKey: "ghp_pat123",
					refresh_token: "ghr_456",
					expires_in: 3600,
					scope: "repo,read:user",
					token_obtained_at: new Date(
						"2024-01-01T00:00:00Z",
					).getTime(),
				}),
			),
		});
		mockRepoIntegrationFindFirst.mockResolvedValue(null);
		mockResolveDefaultBranch.mockResolvedValueOnce("main");

		const handler = await loadHandler();
		await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: ["https://github.com/my-org/my-repo"],
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		expect(mockCreateProjectRepoIntegration).toHaveBeenCalledWith(
			expect.objectContaining({
				authMethod: "OAUTH",
				encryptedAccessToken: "encrypted:gho_123",
				encryptedPat: undefined,
				encryptedRefreshToken: "encrypted:ghr_456",
				tokenExpiresAt: expect.any(Date),
				tokenScopes: ["repo", "read:user"],
			}),
		);
	});

	it("auto-populates GitLab PAT credential when apiToken is present", async () => {
		mockParseRepoUrl.mockReturnValue({
			provider: "GITLAB",
			owner: "my-org",
			name: "my-repo",
			url: "https://gitlab.com/my-org/my-repo",
		});
		mockWorkflowIntegrationFindFirst.mockResolvedValue({
			credentials: encryptApiKey(
				JSON.stringify({ apiToken: "glpat_123" }),
			),
		});
		mockRepoIntegrationFindFirst.mockResolvedValue(null);
		mockResolveDefaultBranch.mockResolvedValueOnce("main");

		const handler = await loadHandler();
		await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: ["https://gitlab.com/my-org/my-repo"],
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		expect(mockValidateGitLabPat).toHaveBeenCalledWith({
			pat: "glpat_123",
			host: "https://gitlab.com",
			projectPath: "my-org/my-repo",
		});

		expect(mockCreateProjectRepoIntegration).toHaveBeenCalledWith(
			expect.objectContaining({
				authMethod: "PAT",
				encryptedPat: "encrypted:glpat_123",
			}),
		);
		const created = mockCreateProjectRepoIntegration.mock.calls[0][0];
		expect(created.encryptedAccessToken).toBeUndefined();
		expect(created.encryptedRefreshToken).toBeUndefined();
		expect(mockSyncLegacyProjectRepoOnConnect).toHaveBeenCalledWith(
			"p1",
			"https://gitlab.com/my-org/my-repo",
			"my-org",
			"my-repo",
			"main",
		);
	});

	// The connection read can classify (write) a row in the organization it is
	// given, so it runs in the project's organization (the tenant
	// `requireProjectPermission` authorized), never one the input names. A
	// project with no organization is refused before any read (see "tenant
	// comes from the project" below).
	it.each([{ projectOrg: "org-1", inputOrg: "org-other", reads: ["org-1"] }])(
		"reads the GitLab connection in the project's organization ($projectOrg), not the input's ($inputOrg)",
		async ({ projectOrg, inputOrg, reads }) => {
			mockProjectFindUnique.mockResolvedValue({
				id: "p1",
				organizationId: projectOrg,
				name: "Proj",
				codeAnalysisStatus: "NOT_STARTED",
				defaultBranch: "main",
				projectManagementMcpConfigId: null,
				projectManagementContainerId: null,
				projectManagementAdditionalContext: null,
			});
			mockParseRepoUrl.mockReturnValue({
				provider: "GITLAB",
				owner: "my-org",
				name: "my-repo",
				url: "https://gitlab.com/my-org/my-repo",
			});
			mockWorkflowIntegrationFindFirst.mockResolvedValue({
				credentials: encryptApiKey(
					JSON.stringify({ apiToken: "glpat_123" }),
				),
			});
			mockRepoIntegrationFindFirst.mockResolvedValue(null);

			const handler = await loadHandler();
			await handler({
				input: {
					projectId: "p1",
					organizationId: inputOrg,
					repoUrls: ["https://gitlab.com/my-org/my-repo"],
					selectedDocumentTypes: [],
					projectTypes: [],
					projectName: "Proj",
				},
				context: baseContext,
			});

			const gitlabReads = mockWorkflowIntegrationFindFirst.mock.calls
				.map(
					(call) =>
						call[0] as {
							where?: {
								provider?: string;
								organizationId?: unknown;
							};
						},
				)
				.filter((arg) => arg.where?.provider === "GITLAB")
				.map((arg) => arg.where?.organizationId);
			expect(gitlabReads).toEqual(reads);
		},
	);

	it("skips GitHub repo integration but continues project setup when the repo probe says the credential cannot read it", async () => {
		mockParseRepoUrl.mockReturnValue({
			provider: "GITHUB",
			owner: "my-org",
			name: "my-repo",
			url: "https://github.com/my-org/my-repo",
		});
		mockWorkflowIntegrationFindFirst.mockResolvedValue({
			credentials: encryptApiKey(
				JSON.stringify({ apiKey: "ghp_invalid_token" }),
			),
		});
		mockRepoIntegrationFindFirst.mockResolvedValue(null);
		mockVerifyRepositoryAccess.mockResolvedValueOnce({
			outcome: "unauthorized",
		});

		const handler = await loadHandler();
		const result = await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: ["https://github.com/my-org/my-repo"],
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		expect(result).toEqual({
			workflowId: expect.any(String),
			status: "SCANNING",
			skippedRepos: ["GitHub: my-org/my-repo"],
		});
		expect(mockVerifyRepositoryAccess).toHaveBeenCalledWith({
			provider: "GITHUB",
			token: "ghp_invalid_token",
			repositoryUrl: "https://github.com/my-org/my-repo",
			owner: "my-org",
			repo: "my-repo",
		});
		expect(mockResolveDefaultBranch).not.toHaveBeenCalled();
		expect(mockCreateProjectRepoIntegration).not.toHaveBeenCalled();
		expect(mockWorkflowStart).toHaveBeenCalled();
	});

	it("attaches roleTag from repoTags when creating repo integration", async () => {
		const GITHUB_URL = "https://github.com/my-org/legacy-repo";
		mockProjectFindUnique.mockResolvedValue({
			id: "p1",
			organizationId: "org-1",
			name: "Proj",
			codeAnalysisStatus: "NOT_STARTED",
			defaultBranch: null,
			projectManagementMcpConfigId: null,
			projectManagementContainerId: null,
			projectManagementAdditionalContext: null,
		});

		mockWorkflowIntegrationFindFirst.mockResolvedValue({
			id: "wi-1",
			credentials: encryptApiKey(
				JSON.stringify({
					access_token: "fake-github-token",
					scope: "repo",
				}),
			),
		});

		mockParseRepoUrl.mockReturnValue({
			provider: "GITHUB",
			owner: "my-org",
			name: "legacy-repo",
			url: GITHUB_URL,
		});
		mockRepoIntegrationFindFirst.mockResolvedValue(null);
		mockResolveDefaultBranch.mockResolvedValueOnce("main");

		const handler = await loadHandler();
		await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: [GITHUB_URL],
				repoTags: { [GITHUB_URL]: "Legacy" },
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		expect(mockCreateProjectRepoIntegration).toHaveBeenCalledWith(
			expect.objectContaining({
				roleTag: "Legacy",
			}),
		);
	});

	it("rejects submission when multiple repos are assigned the same roleTag in repoTags", async () => {
		const handler = await loadHandler();
		await expect(
			handler({
				input: {
					projectId: "p1",
					organizationId: "org-1",
					repoUrls: [
						"https://github.com/my-org/repo-a",
						"https://github.com/my-org/repo-b",
					],
					repoTags: {
						"https://github.com/my-org/repo-a": "Legacy",
						"https://github.com/my-org/repo-b": "Legacy",
					},
					selectedDocumentTypes: [],
					projectTypes: [],
					projectName: "Proj",
				},
				context: baseContext,
			}),
		).rejects.toMatchObject({
			code: "CONFLICT",
			message: "Each repository must have a unique role tag",
		});
	});

	it("rejects submission when repoTags conflicts with an already existing tagged repo in the project", async () => {
		mockRepoIntegrationFindMany.mockResolvedValue([
			{
				roleTag: "Legacy",
				repositoryUrl: "https://github.com/my-org/existing-legacy-repo",
				repositoryOwner: "my-org",
				repositoryName: "existing-legacy-repo",
			},
		]);
		const handler = await loadHandler();
		await expect(
			handler({
				input: {
					projectId: "p1",
					organizationId: "org-1",
					repoUrls: ["https://github.com/my-org/repo-new"],
					repoTags: {
						"https://github.com/my-org/repo-new": "Legacy",
					},
					selectedDocumentTypes: [],
					projectTypes: [],
					projectName: "Proj",
				},
				context: baseContext,
			}),
		).rejects.toMatchObject({
			code: "CONFLICT",
			message:
				'The role tag "Legacy" is already assigned to my-org/existing-legacy-repo',
		});
	});

	it("creates the row anyway when the probe is inconclusive (5xx) — the sweep re-classifies later", async () => {
		mockParseRepoUrl.mockReturnValue({
			provider: "GITHUB",
			owner: "my-org",
			name: "my-repo",
			url: "https://github.com/my-org/my-repo",
		});
		mockWorkflowIntegrationFindFirst.mockResolvedValue({
			credentials: encryptApiKey(
				JSON.stringify({ apiKey: "ghp_pat123" }),
			),
		});
		mockRepoIntegrationFindFirst.mockResolvedValue(null);
		mockResolveDefaultBranch.mockResolvedValueOnce("main");
		mockVerifyRepositoryAccess.mockResolvedValueOnce("unreachable");

		const handler = await loadHandler();
		const result = await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: ["https://github.com/my-org/my-repo"],
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		// Inconclusive ≠ cannot-read: a provider blip must not block a bulk
		// import; the scheduled health check owns the verdict.
		expect(result.skippedRepos).toBeUndefined();
		expect(mockCreateProjectRepoIntegration).toHaveBeenCalledTimes(1);
		expect(mockWorkflowStart).toHaveBeenCalled();
	});

	it("skips GitLab repo integration but continues project setup if PAT validation returns 404", async () => {
		mockParseRepoUrl.mockReturnValue({
			provider: "GITLAB",
			owner: "my-org",
			name: "my-repo",
			url: "https://gitlab.com/my-org/my-repo",
		});
		mockWorkflowIntegrationFindFirst.mockResolvedValue({
			credentials: encryptApiKey(
				JSON.stringify({ apiToken: "glpat_private_repo" }),
			),
		});
		mockRepoIntegrationFindFirst.mockResolvedValue(null);
		mockValidateGitLabPat.mockResolvedValueOnce({ ok: false, status: 404 });

		const handler = await loadHandler();
		const result = await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: ["https://gitlab.com/my-org/my-repo"],
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		expect(result).toEqual({
			workflowId: expect.any(String),
			status: "SCANNING",
			skippedRepos: ["GitLab: my-org/my-repo"],
		});
		expect(mockValidateGitLabPat).toHaveBeenCalled();
		expect(mockCreateProjectRepoIntegration).not.toHaveBeenCalled();
		expect(mockWorkflowStart).toHaveBeenCalled();
	});

	it("connects successful repos and skips failing repos across providers when one credential fails its probe", async () => {
		mockParseRepoUrl.mockImplementation((url: string) => {
			if (url.includes("github.com")) {
				return {
					provider: "GITHUB",
					owner: "gh-org",
					name: "gh-repo",
					url,
				};
			}
			if (url.includes("gitlab.com")) {
				return {
					provider: "GITLAB",
					owner: "gl-org",
					name: "gl-repo",
					url,
				};
			}
			return null;
		});

		mockWorkflowIntegrationFindFirst.mockImplementation(
			async (args: { where: { provider: string } }) => {
				if (args.where.provider === "GITHUB") {
					return {
						credentials: encryptApiKey(
							JSON.stringify({ apiKey: "ghp_valid_token" }),
						),
					};
				}
				if (args.where.provider === "GITLAB") {
					return {
						credentials: encryptApiKey(
							JSON.stringify({ apiToken: "glpat_bad_token" }),
						),
					};
				}
				return null;
			},
		);

		mockRepoIntegrationFindFirst.mockResolvedValue(null);
		mockVerifyRepositoryAccess.mockResolvedValueOnce({
			outcome: "accessible",
		});
		mockValidateGitLabPat.mockResolvedValueOnce({ ok: false, status: 404 });

		const handler = await loadHandler();
		const result = await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: [
					"https://github.com/gh-org/gh-repo",
					"https://gitlab.com/gl-org/gl-repo",
				],
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		expect(result).toEqual({
			workflowId: expect.any(String),
			status: "SCANNING",
			skippedRepos: ["GitLab: gl-org/gl-repo"],
		});
		expect(mockVerifyRepositoryAccess).toHaveBeenCalledWith({
			provider: "GITHUB",
			token: "ghp_valid_token",
			repositoryUrl: "https://github.com/gh-org/gh-repo",
			owner: "gh-org",
			repo: "gh-repo",
		});
		expect(mockValidateGitLabPat).toHaveBeenCalled();
		expect(mockCreateProjectRepoIntegration).toHaveBeenCalledTimes(1);
		expect(mockCreateProjectRepoIntegration).toHaveBeenCalledWith(
			expect.objectContaining({
				provider: "GITHUB",
				repositoryOwner: "gh-org",
				repositoryName: "gh-repo",
			}),
		);
		expect(mockSyncLegacyProjectRepoOnConnect).toHaveBeenCalled();
		expect(mockWorkflowStart).toHaveBeenCalled();
	});

	it("probes each GitHub repo separately, skipping only the one the credential cannot read", async () => {
		mockParseRepoUrl.mockImplementation((url: string) => {
			if (url.includes("repo-1")) {
				return {
					provider: "GITHUB",
					owner: "org-a",
					name: "repo-1",
					url,
				};
			}
			if (url.includes("repo-2")) {
				return {
					provider: "GITHUB",
					owner: "org-a",
					name: "repo-2",
					url,
				};
			}
			return null;
		});
		mockWorkflowIntegrationFindFirst.mockResolvedValue({
			credentials: encryptApiKey(
				JSON.stringify({ apiKey: "ghp_multi_pat" }),
			),
		});
		mockRepoIntegrationFindFirst.mockResolvedValue(null);
		mockResolveDefaultBranch.mockResolvedValue("main");
		mockVerifyRepositoryAccess
			.mockResolvedValueOnce({ outcome: "accessible" })
			.mockResolvedValueOnce({ outcome: "not-found" });

		const handler = await loadHandler();
		const result = await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: [
					"https://github.com/org-a/repo-1",
					"https://github.com/org-a/repo-2",
				],
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		expect(result).toEqual({
			workflowId: expect.any(String),
			status: "SCANNING",
			skippedRepos: ["GitHub: org-a/repo-2"],
		});
		expect(mockVerifyRepositoryAccess).toHaveBeenCalledTimes(2);
		expect(mockVerifyRepositoryAccess).toHaveBeenNthCalledWith(1, {
			provider: "GITHUB",
			token: "ghp_multi_pat",
			repositoryUrl: "https://github.com/org-a/repo-1",
			owner: "org-a",
			repo: "repo-1",
		});
		expect(mockVerifyRepositoryAccess).toHaveBeenNthCalledWith(2, {
			provider: "GITHUB",
			token: "ghp_multi_pat",
			repositoryUrl: "https://github.com/org-a/repo-2",
			owner: "org-a",
			repo: "repo-2",
		});
		expect(mockCreateProjectRepoIntegration).toHaveBeenCalledTimes(1);
		expect(mockCreateProjectRepoIntegration).toHaveBeenCalledWith(
			expect.objectContaining({
				provider: "GITHUB",
				repositoryOwner: "org-a",
				repositoryName: "repo-1",
			}),
		);
		expect(mockSyncLegacyProjectRepoOnConnect).toHaveBeenCalled();
		expect(mockWorkflowStart).toHaveBeenCalled();
	});

	it("skips GitLab repo integration when createProjectRepoIntegration rejects, returning skippedRepos and continuing workflow start", async () => {
		mockParseRepoUrl.mockReturnValue({
			provider: "GITLAB",
			owner: "my-org",
			name: "my-repo",
			url: "https://gitlab.com/my-org/my-repo",
		});
		mockWorkflowIntegrationFindFirst.mockResolvedValue({
			credentials: encryptApiKey(
				JSON.stringify({ apiToken: "glpat_valid_token" }),
			),
		});
		mockRepoIntegrationFindFirst.mockResolvedValue(null);
		mockValidateGitLabPat.mockResolvedValueOnce({ ok: true });
		mockCreateProjectRepoIntegration.mockRejectedValueOnce(
			new Error("DB write failure"),
		);

		const handler = await loadHandler();
		const result = await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: ["https://gitlab.com/my-org/my-repo"],
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		expect(result).toEqual({
			workflowId: expect.any(String),
			status: "SCANNING",
			skippedRepos: ["GitLab: my-org/my-repo"],
		});
		expect(mockCreateProjectRepoIntegration).toHaveBeenCalled();
		expect(mockWorkflowStart).toHaveBeenCalled();
	});

	it("skips auto-population when a project repository integration row already exists", async () => {
		mockParseRepoUrl.mockReturnValue({
			provider: "GITHUB",
			owner: "my-org",
			name: "my-repo",
			url: "https://github.com/my-org/my-repo",
		});
		mockWorkflowIntegrationFindFirst.mockResolvedValue({
			credentials: encryptApiKey(
				JSON.stringify({ apiKey: "ghp_valid_token" }),
			),
		});
		mockRepoIntegrationFindFirst.mockResolvedValue({
			id: "int_existing_1",
			status: "ACTIVE",
		});

		const handler = await loadHandler();
		const result = await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: ["https://github.com/my-org/my-repo"],
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		expect(result.skippedRepos).toBeUndefined();
		expect(mockCreateProjectRepoIntegration).not.toHaveBeenCalled();
		expect(mockWorkflowStart).toHaveBeenCalled();
	});

	it("skips a self-hosted GitLab repo when the credential is a PAT", async () => {
		mockParseRepoUrl.mockReturnValue({
			provider: "GITLAB",
			owner: "example-org",
			name: "example-repo",
			url: "https://gitlab.example.com/example-org/example-repo",
		});
		mockWorkflowIntegrationFindFirst.mockResolvedValue({
			credentials: encryptApiKey(
				JSON.stringify({ apiToken: "glpat_valid_token" }),
			),
		});
		mockRepoIntegrationFindFirst.mockResolvedValue(null);

		const handler = await loadHandler();
		const result = await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: [
					"https://gitlab.example.com/example-org/example-repo",
				],
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		expect(result.skippedRepos).toEqual([
			"GitLab: example-org/example-repo",
		]);
		expect(mockCreateProjectRepoIntegration).not.toHaveBeenCalled();
		expect(mockWorkflowStart).toHaveBeenCalled();
	});

	it.each([
		"https://gitlab.com/example-org/example-repo",
		"https://gitlab.example.com/example-org/example-repo",
	])(
		"never copies a personal OAuth grant into a repository link (%s is skipped for its own authorization)",
		async (repoUrl) => {
			mockParseRepoUrl.mockReturnValue({
				provider: "GITLAB",
				owner: "example-org",
				name: "example-repo",
				url: repoUrl,
			});
			mockWorkflowIntegrationFindFirst.mockImplementation(
				async (args: { where: { provider: string } }) =>
					args.where.provider === "GITLAB"
						? {
								credentials: encryptApiKey(
									JSON.stringify({
										access_token: "gl_oauth_token",
										refresh_token: "gl_oauth_refresh",
									}),
								),
							}
						: null,
			);
			mockRepoIntegrationFindFirst.mockResolvedValue(null);

			const handler = await loadHandler();
			const result = await handler({
				input: {
					projectId: "p1",
					organizationId: "org-1",
					repoUrls: [repoUrl],
					selectedDocumentTypes: [],
					projectTypes: [],
					projectName: "Proj",
				},
				context: baseContext,
			});

			expect(result.skippedRepos).toEqual([
				"GitLab: example-org/example-repo",
			]);
			expect(mockCreateProjectRepoIntegration).not.toHaveBeenCalled();
			// The grant was not even used to probe the repository.
			for (const [args] of mockVerifyRepositoryAccess.mock.calls) {
				expect(JSON.stringify(args)).not.toContain("gl_oauth_token");
			}
			expect(mockWorkflowStart).toHaveBeenCalled();
		},
	);

	it("auto-populates GitHub PAT credential when only `pat` fallback key is present", async () => {
		mockParseRepoUrl.mockReturnValue({
			provider: "GITHUB",
			owner: "example-org",
			name: "example-repo",
			url: "https://github.com/example-org/example-repo",
		});
		mockWorkflowIntegrationFindFirst.mockResolvedValue({
			credentials: encryptApiKey(
				JSON.stringify({ pat: "ghp_fallback_token" }),
			),
		});
		mockRepoIntegrationFindFirst.mockResolvedValue(null);

		const handler = await loadHandler();
		const result = await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: ["https://github.com/example-org/example-repo"],
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		expect(result.skippedRepos).toBeUndefined();
		expect(mockCreateProjectRepoIntegration).toHaveBeenCalledWith(
			expect.objectContaining({
				provider: "GITHUB",
				authMethod: "PAT",
			}),
		);
	});

	it("auto-populates GitHub PAT credential from a token pasted in Integrations (`GITHUB_TOKEN`)", async () => {
		mockParseRepoUrl.mockReturnValue({
			provider: "GITHUB",
			owner: "example-org",
			name: "example-repo",
			url: "https://github.com/example-org/example-repo",
		});
		mockWorkflowIntegrationFindFirst.mockResolvedValue({
			credentials: encryptApiKey(
				JSON.stringify({ GITHUB_TOKEN: "ghp_pasted_token" }),
			),
		});
		mockRepoIntegrationFindFirst.mockResolvedValue(null);

		const handler = await loadHandler();
		const result = await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: ["https://github.com/example-org/example-repo"],
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		expect(result.skippedRepos).toBeUndefined();
		expect(mockCreateProjectRepoIntegration).toHaveBeenCalledWith(
			expect.objectContaining({
				provider: "GITHUB",
				authMethod: "PAT",
				encryptedPat: encryptApiKey("ghp_pasted_token"),
			}),
		);
	});

	it("auto-populates GitLab PAT credential when only `pat` fallback key is present", async () => {
		mockParseRepoUrl.mockReturnValue({
			provider: "GITLAB",
			owner: "example-org",
			name: "example-repo",
			url: "https://gitlab.com/example-org/example-repo",
		});
		mockWorkflowIntegrationFindFirst.mockResolvedValue({
			credentials: encryptApiKey(
				JSON.stringify({ pat: "glpat_fallback_token" }),
			),
		});
		mockRepoIntegrationFindFirst.mockResolvedValue(null);

		const handler = await loadHandler();
		const result = await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: ["https://gitlab.com/example-org/example-repo"],
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		expect(result.skippedRepos).toBeUndefined();
		expect(mockCreateProjectRepoIntegration).toHaveBeenCalledWith(
			expect.objectContaining({
				provider: "GITLAB",
				authMethod: "PAT",
			}),
		);
	});

	it("skips repos and continues setup when stored credential decryption or parsing fails", async () => {
		mockParseRepoUrl.mockReturnValue({
			provider: "GITHUB",
			owner: "example-org",
			name: "example-repo",
			url: "https://github.com/example-org/example-repo",
		});
		mockWorkflowIntegrationFindFirst.mockResolvedValue({
			credentials: "invalid_encrypted_data",
		});
		mockRepoIntegrationFindFirst.mockResolvedValue(null);

		const handler = await loadHandler();
		const result = await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: ["https://github.com/example-org/example-repo"],
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		expect(result.skippedRepos).toEqual([
			"GitHub: example-org/example-repo",
		]);
		expect(mockCreateProjectRepoIntegration).not.toHaveBeenCalled();
		expect(mockWorkflowStart).toHaveBeenCalled();
	});

	// Fizzy #2662: this procedure stored the caller-supplied `repoUrl.trim()`
	// verbatim rather than `parseRepoUrl`'s canonical form. Userinfo is built at
	// runtime (never a literal `user@host`) so it isn't mistaken for a real
	// credential/email by the OSS relay's identifier scan.
	it("stores the canonical form of a caller-supplied GitHub repositoryUrl (userinfo stripped, trailing .git removed)", async () => {
		const rawGitHubUrl = new URL("https://github.com/my-org/my-repo.git");
		rawGitHubUrl.username = "someuser";

		mockParseRepoUrl.mockReturnValue({
			provider: "GITHUB",
			owner: "my-org",
			name: "my-repo",
			url: "https://github.com/my-org/my-repo",
		});
		mockWorkflowIntegrationFindFirst.mockResolvedValue({
			credentials: encryptApiKey(
				JSON.stringify({
					access_token: "fake-github-token",
					scope: "repo",
				}),
			),
		});
		mockRepoIntegrationFindFirst.mockResolvedValue(null);
		mockResolveDefaultBranch.mockResolvedValueOnce("main");

		const handler = await loadHandler();
		await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: [rawGitHubUrl.toString()],
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		expect(mockCreateProjectRepoIntegration).toHaveBeenCalledWith(
			expect.objectContaining({
				repositoryUrl: "https://github.com/my-org/my-repo",
			}),
		);
		expect(mockSyncLegacyProjectRepoOnConnect).toHaveBeenCalledWith(
			"p1",
			"https://github.com/my-org/my-repo",
			"my-org",
			"my-repo",
			"main",
		);
	});

	it("stores the canonical form of a caller-supplied GitLab repositoryUrl (userinfo stripped, trailing .git removed)", async () => {
		const rawGitLabUrl = new URL("https://gitlab.com/my-org/my-repo.git");
		rawGitLabUrl.username = "someuser";

		mockParseRepoUrl.mockReturnValue({
			provider: "GITLAB",
			owner: "my-org",
			name: "my-repo",
			url: "https://gitlab.com/my-org/my-repo",
		});
		mockWorkflowIntegrationFindFirst.mockResolvedValue({
			credentials: encryptApiKey(
				JSON.stringify({ GITLAB_ACCESS_TOKEN: "glpat-example" }),
			),
		});
		mockRepoIntegrationFindFirst.mockResolvedValue(null);
		mockResolveDefaultBranch.mockResolvedValueOnce("main");

		const handler = await loadHandler();
		await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: [rawGitLabUrl.toString()],
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		// The PAT's own validation reads the canonical project path.
		expect(mockValidateGitLabPat).toHaveBeenCalledWith({
			pat: "glpat-example",
			host: "https://gitlab.com",
			projectPath: "my-org/my-repo",
		});
		expect(mockResolveDefaultBranch).toHaveBeenCalledWith(
			expect.objectContaining({
				repositoryUrl: "https://gitlab.com/my-org/my-repo",
			}),
		);
		expect(mockCreateProjectRepoIntegration).toHaveBeenCalledWith(
			expect.objectContaining({
				repositoryUrl: "https://gitlab.com/my-org/my-repo",
			}),
		);
		expect(mockSyncLegacyProjectRepoOnConnect).toHaveBeenCalledWith(
			"p1",
			"https://gitlab.com/my-org/my-repo",
			"my-org",
			"my-repo",
			"main",
		);
	});

	// Fizzy #2662 Codex follow-up: the integration writes were canonicalized,
	// but the workflow-start args and the repo_scan_triggered audit metadata
	// still forwarded the raw caller string — which the workflow then echoes
	// verbatim into its analysis prompt and `ProjectContext.sourceUrl`.
	it("forwards each repository's role to the workflow under its canonical url, leaving code unnamed", async () => {
		const raw = "https://github.com/my-org/handbook.git";
		mockParseRepoUrl.mockImplementation((url: string) => ({
			provider: "GITHUB",
			owner: "my-org",
			name: url.includes("handbook") ? "handbook" : "my-repo",
			url: url.includes("handbook")
				? "https://github.com/my-org/handbook"
				: "https://github.com/my-org/my-repo",
		}));
		mockWorkflowIntegrationFindFirst.mockResolvedValue(null);

		const handler = await loadHandler();
		await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: ["https://github.com/my-org/my-repo", raw],
				repoRoles: {
					"https://github.com/my-org/my-repo": "code",
					[raw]: "knowledge",
				},
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		const [, options] = mockWorkflowStart.mock.calls[0];
		const workflowArgs = (options as { args: unknown[] }).args[0] as {
			repoRoles?: Record<string, string>;
		};
		expect(workflowArgs.repoRoles).toEqual({
			"https://github.com/my-org/handbook": "knowledge",
		});
	});

	it("starts the workflow without roles when none is given", async () => {
		mockParseRepoUrl.mockReturnValue({
			provider: "GITHUB",
			owner: "my-org",
			name: "my-repo",
			url: "https://github.com/my-org/my-repo",
		});
		mockWorkflowIntegrationFindFirst.mockResolvedValue(null);

		const handler = await loadHandler();
		await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: ["https://github.com/my-org/my-repo"],
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		const [, options] = mockWorkflowStart.mock.calls[0];
		expect(
			(options as { args: Array<Record<string, unknown>> }).args[0],
		).not.toHaveProperty("repoRoles");
	});

	it("passes the canonical url — not the raw userinfo/`.git` string — to the workflow-start args and the repo_scan_triggered audit metadata", async () => {
		const rawUrl = new URL("https://github.com/my-org/my-repo.git");
		rawUrl.username = "someuser";
		rawUrl.password = "somepassword";

		mockParseRepoUrl.mockReturnValue({
			provider: "GITHUB",
			owner: "my-org",
			name: "my-repo",
			url: "https://github.com/my-org/my-repo",
		});
		// No stored GitHub/GitLab credential — this test is only about the
		// workflow-start args and audit metadata, not integration
		// auto-population, so it deliberately skips that path.
		mockWorkflowIntegrationFindFirst.mockResolvedValue(null);

		const handler = await loadHandler();
		await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: [rawUrl.toString()],
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		const [, options] = mockWorkflowStart.mock.calls[0];
		const workflowArgs = (options as { args: unknown[] }).args[0] as {
			repoUrls: string[];
		};
		expect(workflowArgs.repoUrls).toEqual([
			"https://github.com/my-org/my-repo",
		]);

		const auditCall = mockLogRepoIntegrationActivity.mock.calls.find(
			(call) =>
				(call[0] as { activityType?: string }).activityType ===
				"repo_scan_triggered",
		);
		expect(
			(auditCall?.[0] as { metadata: { repoUrls: string[] } })?.metadata
				.repoUrls,
		).toEqual(["https://github.com/my-org/my-repo"]);
	});
});

// The AI token is exchanged by the workflow's agent for the named
// organization's decrypted provider key, and the GitHub credential copied into
// the project is read in that organization too. Both — and the workflow and its
// activity rows — use the project's own organization, the tenant
// `requireProjectPermission` authorized, never one the input names.
describe("startExistingSetupProcedure — tenant comes from the project", () => {
	it("issues the AI token, reads credentials and starts the workflow in the project's organization when the input names another", async () => {
		mockParseRepoUrl.mockReturnValue({
			provider: "GITHUB",
			owner: "my-org",
			name: "my-repo",
			url: "https://github.com/my-org/my-repo",
		});

		const handler = await loadHandler();
		await handler({
			input: {
				projectId: "p1",
				organizationId: "org-other",
				repoUrls: ["https://github.com/my-org/my-repo"],
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		expect(mockIssueAIToken).toHaveBeenCalledWith(
			expect.objectContaining({ organizationId: "org-1" }),
		);
		const [, options] = mockWorkflowStart.mock.calls[0];
		const args = (options as { args: unknown[] }).args[0] as {
			organizationId?: string;
		};
		expect(args.organizationId).toBe("org-1");

		const githubReads = mockWorkflowIntegrationFindFirst.mock.calls
			.map(
				(call) =>
					call[0] as {
						where?: { provider?: string; organizationId?: unknown };
					},
			)
			.filter((arg) => arg.where?.provider === "GITHUB")
			.map((arg) => arg.where?.organizationId);
		expect(githubReads).toEqual(["org-1"]);

		for (const call of mockLogRepoIntegrationActivity.mock.calls) {
			expect(
				(call[0] as { organizationId?: string }).organizationId,
			).toBe("org-1");
		}
	});

	it("refuses a project with no organization before any token, credential read, workflow start or write", async () => {
		mockProjectFindUnique.mockResolvedValue({
			id: "p1",
			organizationId: null,
			name: "Proj",
			codeAnalysisStatus: "NOT_STARTED",
			defaultBranch: "main",
			projectManagementMcpConfigId: null,
			projectManagementContainerId: null,
			projectManagementAdditionalContext: null,
		});
		mockParseRepoUrl.mockReturnValue({
			provider: "GITHUB",
			owner: "my-org",
			name: "my-repo",
			url: "https://github.com/my-org/my-repo",
		});

		const handler = await loadHandler();
		await expect(
			handler({
				input: {
					projectId: "p1",
					organizationId: "org-1",
					repoUrls: ["https://github.com/my-org/my-repo"],
					selectedDocumentTypes: [],
					projectTypes: [],
					projectName: "Proj",
				},
				context: baseContext,
			}),
		).rejects.toMatchObject({ code: "FORBIDDEN" });

		expect(mockIssueAIToken).not.toHaveBeenCalled();
		expect(mockWorkflowIntegrationFindFirst).not.toHaveBeenCalled();
		expect(mockCreateProjectRepoIntegration).not.toHaveBeenCalled();
		expect(mockWorkflowStart).not.toHaveBeenCalled();
		expect(mockProjectUpdate).not.toHaveBeenCalled();
		expect(mockLogRepoIntegrationActivity).not.toHaveBeenCalled();
	});
});

describe("startExistingSetupProcedure — a setup paused for a ChatGPT plan reset", () => {
	const input = {
		projectId: "p1",
		organizationId: "org-1",
		repoUrls: [ADO_URL],
		selectedDocumentTypes: [],
		projectTypes: ["web"],
		projectName: "Proj",
	};

	beforeEach(() => {
		mockProjectFindUnique.mockResolvedValue({
			id: "p1",
			organizationId: "org-1",
			name: "Proj",
			codeAnalysisStatus: "SCANNING",
			defaultBranch: "main",
			projectManagementMcpConfigId: null,
			projectManagementContainerId: null,
			projectManagementAdditionalContext: null,
		});
	});

	it("cancels the paused setup first, then starts the new one: the newer setup wins", async () => {
		mockProjectSetupIsPaused.mockResolvedValue(true);
		mockCancelPausedSetupsOfProject.mockResolvedValue(1);
		const handler = await loadHandler();

		await expect(
			handler({ input, context: baseContext }),
		).resolves.toMatchObject({ status: "SCANNING" });

		expect(mockCancelPausedSetupsOfProject).toHaveBeenCalledWith({
			projectId: "p1",
			organizationId: "org-1",
			userId: "user-1",
		});
		expect(
			mockCancelPausedSetupsOfProject.mock.invocationCallOrder[0],
		).toBeLessThan(mockWorkflowStart.mock.invocationCallOrder[0]);
	});

	it("still refuses while a setup is really running", async () => {
		mockProjectSetupIsPaused.mockResolvedValue(false);
		const handler = await loadHandler();

		await expect(
			handler({ input, context: baseContext }),
		).rejects.toMatchObject({ code: "CONFLICT" });
		expect(mockCancelPausedSetupsOfProject).not.toHaveBeenCalled();
		expect(mockWorkflowStart).not.toHaveBeenCalled();
	});
});

describe("startExistingSetupProcedure — a GitHub token saved by the import form", () => {
	const GITHUB_URL = "https://github.com/example-org/booking-app";

	beforeEach(() => {
		mockParseRepoUrl.mockReturnValue({
			provider: "GITHUB",
			owner: "example-org",
			name: "booking-app",
			url: GITHUB_URL,
		});
		mockRepoIntegrationFindFirst.mockResolvedValue(null);
		mockResolveDefaultBranch.mockResolvedValue("main");
		mockResolveCredentialActor.mockResolvedValue({
			userId: "user-1",
			organizationId: "org-1",
			canManageOrganizationIntegrations: false,
		});
		mockResolveCredential.mockResolvedValue({
			ok: true,
			value: {
				credential: { id: "cred-1", kind: "PAT" },
				token: "saved-token",
				expiresAt: null,
			},
		});
	});

	it("binds the saved credential by credentialId and never copies the token", async () => {
		const handler = await loadHandler();
		await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: [GITHUB_URL],
				projectName: "Proj",
				credentialId: "cred-1",
			},
			context: baseContext,
		});

		// Resolved as the caller in the project's organization.
		expect(mockResolveCredentialActor).toHaveBeenCalledWith(
			"org-1",
			"user-1",
		);
		expect(mockResolveCredential).toHaveBeenCalledWith(
			expect.objectContaining({
				credentialId: "cred-1",
				actor: expect.objectContaining({
					type: "user",
					userId: "user-1",
				}),
			}),
		);
		// The person's GitHub connection is not read.
		expect(mockWorkflowIntegrationFindFirst).not.toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({ provider: "GITHUB" }),
			}),
		);
		expect(mockVerifyRepositoryAccess).toHaveBeenCalledWith(
			expect.objectContaining({ token: "saved-token" }),
		);
		const created = mockCreateProjectRepoIntegration.mock.calls[0]?.[0];
		expect(created).toMatchObject({
			provider: "GITHUB",
			authMethod: "PAT",
			credentialId: "cred-1",
		});
		expect(created.encryptedPat).toBeUndefined();
		expect(created.encryptedAccessToken).toBeUndefined();
	});

	it("refuses a saved credential the caller may not use", async () => {
		mockResolveCredential.mockResolvedValue({
			ok: false,
			failure: { code: "forbidden" },
		});
		const handler = await loadHandler();
		await expect(
			handler({
				input: {
					projectId: "p1",
					organizationId: "org-1",
					repoUrls: [GITHUB_URL],
					projectName: "Proj",
					credentialId: "cred-other",
				},
				context: baseContext,
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(mockCreateProjectRepoIntegration).not.toHaveBeenCalled();
	});
});

describe("startExistingSetupProcedure — role tag uniqueness", () => {
	it("allows a repository that is already connected with the same roleTag", async () => {
		mockRepoIntegrationFindMany.mockResolvedValue([
			{
				roleTag: "api",
				repositoryUrl: ADO_URL,
				repositoryOwner: "my-org",
				repositoryName: "repo",
			},
		]);

		const handler = await loadHandler();
		const result = await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: [ADO_URL],
				repoTags: { [ADO_URL]: "api" },
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		expect(result.status).toBe("SCANNING");
		expect(mockWorkflowStart).toHaveBeenCalledTimes(1);
	});

	it("allows a repository with its own roleTag when the repoTags URL differs in trailing .git or case", async () => {
		mockRepoIntegrationFindMany.mockResolvedValue([
			{
				roleTag: "api",
				repositoryUrl: ADO_URL,
				repositoryOwner: "my-org",
				repositoryName: "repo",
			},
		]);
		mockParseRepoUrl.mockImplementation((rawUrl: string) => ({
			provider: "AZURE_DEVOPS",
			owner: "my-org",
			name: "repo",
			url: rawUrl.replace(/\.git$/i, "").replace(/\/$/, ""),
		}));

		const handler = await loadHandler();
		const result = await handler({
			input: {
				projectId: "p1",
				organizationId: "org-1",
				repoUrls: [ADO_URL],
				repoTags: { [`${ADO_URL.toUpperCase()}.git`]: "api" },
				selectedDocumentTypes: [],
				projectTypes: [],
				projectName: "Proj",
			},
			context: baseContext,
		});

		expect(result.status).toBe("SCANNING");
		expect(mockWorkflowStart).toHaveBeenCalledTimes(1);
	});

	it("throws CONFLICT when a different repository already holds the roleTag", async () => {
		mockRepoIntegrationFindMany.mockResolvedValue([
			{
				roleTag: "api",
				repositoryUrl: "https://github.com/example-org/other-repo",
				repositoryOwner: "example-org",
				repositoryName: "other-repo",
			},
		]);

		const handler = await loadHandler();
		await expect(
			handler({
				input: {
					projectId: "p1",
					organizationId: "org-1",
					repoUrls: [ADO_URL],
					repoTags: { [ADO_URL]: "api" },
					selectedDocumentTypes: [],
					projectTypes: [],
					projectName: "Proj",
				},
				context: baseContext,
			}),
		).rejects.toMatchObject({
			code: "CONFLICT",
			message:
				'The role tag "api" is already assigned to example-org/other-repo',
		});
		expect(mockWorkflowStart).not.toHaveBeenCalled();
	});
});
