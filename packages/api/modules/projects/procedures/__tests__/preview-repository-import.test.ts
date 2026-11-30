/**
 * `projects.previewRepositoryImport`: the phase it proposes from the
 * repository's file list, and the membership check in the resolved
 * organization that guards the GitHub read, and the GitLab and Azure DevOps
 * reads (their credential, and the URL that must name that provider).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
	verifyMembership: vi.fn(),
	credential: vi.fn(),
	listTree: vi.fn(),
	readFile: vi.fn(),
	getModel: vi.fn(),
	gitlabToken: vi.fn(),
	defaultBranch: vi.fn(),
	branchHead: vi.fn(),
	listTreeAtCommit: vi.fn(),
	readFileAtCommit: vi.fn(),
	verifyAccess: vi.fn(),
	resolveCredential: vi.fn(),
	credentialActor: vi.fn(),
}));

vi.mock("../../../organizations/lib/membership", () => ({
	verifyOrganizationMembership: m.verifyMembership,
}));
vi.mock("@repo/integrations/github", () => ({
	getGitHubWorkflowCredential: m.credential,
}));
vi.mock("@repo/integrations/gitlab", () => ({
	getGitLabConnectionToken: m.gitlabToken,
}));
vi.mock("@repo/connectors", () => ({
	listRepositoryTree: m.listTree,
	readRepositoryFile: m.readFile,
	fetchProviderDefaultBranch: m.defaultBranch,
	resolveRepositoryBranchHead: m.branchHead,
	listRepositoryTreeAtCommit: m.listTreeAtCommit,
	readRepositoryFileAtCommit: m.readFileAtCommit,
	verifyRepositoryAccess: m.verifyAccess,
}));
vi.mock("@repo/integrations/credential-manager", () => ({
	resolveCredential: m.resolveCredential,
}));
vi.mock("@repo/integrations/repo-auth", () => ({
	REPOSITORY_CREDENTIAL_KINDS: ["PAT", "OAUTH", "GITHUB_APP_USER"],
}));
vi.mock("../../../credential-manager/lib/context", () => ({
	resolveCredentialActor: m.credentialActor,
}));
vi.mock("@repo/ai", () => ({
	getAIModelWithMetadata: m.getModel,
	generateText: vi.fn(),
}));
vi.mock("@repo/logs", () => ({
	logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));
vi.mock("../../../../orpc/procedures", () => {
	const builder: Record<string, unknown> = {};
	builder.use = () => builder;
	builder.route = () => builder;
	builder.input = () => builder;
	builder.handler = (fn: unknown) => ({ handler: fn });
	return {
		tenantProtectedProcedure: builder,
		resolveOrganizationId: (orgId: string | null | undefined) =>
			orgId ?? null,
		Permissions: new Proxy({}, { get: (_t, p) => String(p) }),
		requirePermission: () => (c: unknown) => c,
	};
});

import { repositoryProfile } from "@repo/instructions";
import {
	previewRepositoryImportProcedure,
	proposedPhaseOf,
} from "../preview-repository-import";

type Handler = (args: {
	input: Record<string, unknown>;
	context: { user: { id: string }; session: { id: string } };
}) => Promise<{ projectPhase: string | null; name: string }>;

const handler = (
	previewRepositoryImportProcedure as unknown as { handler: Handler }
).handler;

const context = { user: { id: "user-1" }, session: { id: "s-1" } };

function files(...paths: string[]) {
	return {
		ok: true,
		entries: paths.map((path) => ({ path, type: "file" })),
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	m.verifyMembership.mockResolvedValue(true);
	m.credential.mockResolvedValue({ kind: "pat", token: "test-token" });
	m.readFile.mockResolvedValue({ ok: true, state: "missing" });
	m.getModel.mockRejectedValue(new Error("no model in tests"));
	m.gitlabToken.mockResolvedValue({
		ok: true,
		accessToken: "gitlab-token",
		issuer: { kind: "oauth" },
		origin: "https://gitlab.com",
	});
	m.defaultBranch.mockResolvedValue("develop");
	m.branchHead.mockResolvedValue({ ok: true, commitSha: "a".repeat(40) });
	m.readFileAtCommit.mockResolvedValue({ ok: true, state: "missing" });
	m.verifyAccess.mockResolvedValue({ outcome: "accessible" });
	m.credentialActor.mockResolvedValue({
		userId: "user-1",
		organizationId: "org-1",
		canManageOrganizationIntegrations: false,
	});
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => ({
			ok: true,
			status: 200,
			json: async () => ({
				name: "booking-app",
				owner: { login: "example-org" },
				html_url: "https://github.com/example-org/booking-app",
				default_branch: "main",
				description: null,
				language: null,
			}),
		})),
	);
});

describe("proposedPhaseOf", () => {
	it("proposes development for a repository with application code", () => {
		expect(
			proposedPhaseOf(
				repositoryProfile(["README.md", "src/app.ts", "docs/a.md"]),
			),
		).toBe("DEVELOPMENT_EXECUTION");
	});

	it("proposes planning for a repository of documents only", () => {
		expect(
			proposedPhaseOf(repositoryProfile(["README.md", "docs/vision.md"])),
		).toBe("DISCOVERY_PLANNING");
	});

	it("proposes nothing for an empty or unread repository", () => {
		expect(proposedPhaseOf(repositoryProfile([]))).toBeNull();
		expect(proposedPhaseOf(null)).toBeNull();
	});
});

describe("previewRepositoryImport", () => {
	const input = {
		organizationId: "org-1",
		owner: "example-org",
		repo: "booking-app",
	};

	it("returns the phase the file list suggests", async () => {
		m.listTree.mockResolvedValue(files("README.md", "src/Program.cs"));
		const result = await handler({ input, context });
		expect(result.projectPhase).toBe("DEVELOPMENT_EXECUTION");
		expect(result.name).toBe("booking-app");
	});

	it("proposes planning for a docs repository", async () => {
		m.listTree.mockResolvedValue(files("README.md", "docs/roadmap.md"));
		const result = await handler({ input, context });
		expect(result.projectPhase).toBe("DISCOVERY_PLANNING");
	});

	it("proposes no phase when the file list could not be read", async () => {
		m.listTree.mockResolvedValue({ ok: false, outcome: "timeout" });
		const result = await handler({ input, context });
		expect(result.projectPhase).toBeNull();
	});

	it("refuses an organization the caller is not a member of, before reading GitHub", async () => {
		m.verifyMembership.mockResolvedValue(false);
		await expect(
			handler({
				input: { ...input, organizationId: "org-other" },
				context,
			}),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(m.verifyMembership).toHaveBeenCalledWith("org-other", "user-1");
		expect(m.credential).not.toHaveBeenCalled();
		expect(fetch).not.toHaveBeenCalled();
	});

	it("reads with the caller's credential in the resolved organization", async () => {
		m.listTree.mockResolvedValue(files("src/app.ts"));
		await handler({ input, context });
		expect(m.credential).toHaveBeenCalledWith("user-1", "org-1");
	});
});

describe("previewRepositoryImport — GitLab and Azure DevOps", () => {
	const gitlab = {
		organizationId: "org-1",
		provider: "GITLAB",
		repositoryUrl: "https://gitlab.com/example-group/sub/booking-app",
	};
	const ado = {
		organizationId: "org-1",
		provider: "AZURE_DEVOPS",
		repositoryUrl:
			"https://dev.azure.com/example-org/Example/_git/booking-app",
		azureDevOpsPat: "ado-pat",
	};

	it("reads a GitLab repository with the caller's GitLab connection, at its default branch's head", async () => {
		m.listTreeAtCommit.mockResolvedValue(files("README.md", "src/app.ts"));
		const result = (await handler({
			input: gitlab,
			context,
		})) as unknown as {
			name: string;
			projectPhase: string | null;
			repository: {
				owner: string;
				htmlUrl: string;
				defaultBranch: string;
			};
		};
		expect(m.gitlabToken).toHaveBeenCalledWith(
			{ userId: "user-1", organizationId: "org-1" },
			{ mode: "strict" },
		);
		expect(m.listTreeAtCommit).toHaveBeenCalledWith(
			expect.objectContaining({
				provider: "GITLAB",
				owner: "example-group/sub",
				repo: "booking-app",
				token: "gitlab-token",
				gitlabAuth: "bearer",
				sha: "a".repeat(40),
			}),
		);
		expect(result.name).toBe("booking-app");
		expect(result.projectPhase).toBe("DEVELOPMENT_EXECUTION");
		expect(result.repository).toEqual({
			owner: "example-group/sub",
			name: "booking-app",
			htmlUrl: "https://gitlab.com/example-group/sub/booking-app",
			defaultBranch: "develop",
		});
		expect(m.credential).not.toHaveBeenCalled();
		expect(fetch).not.toHaveBeenCalled();
	});

	it("sends a GitLab PAT as PRIVATE-TOKEN", async () => {
		m.gitlabToken.mockResolvedValue({
			ok: true,
			accessToken: "gitlab-pat",
			issuer: { kind: "pat" },
			origin: "https://gitlab.com",
		});
		m.listTreeAtCommit.mockResolvedValue(files("README.md"));
		await handler({ input: gitlab, context });
		expect(m.defaultBranch).toHaveBeenCalledWith(
			expect.objectContaining({ gitlabAuth: "private-token" }),
		);
	});

	it("asks for a GitLab connection when there is none", async () => {
		m.gitlabToken.mockResolvedValue({ ok: false, reason: "not-connected" });
		await expect(handler({ input: gitlab, context })).rejects.toMatchObject(
			{
				code: "PRECONDITION_FAILED",
				data: { code: "GITLAB_NOT_CONNECTED" },
			},
		);
		expect(m.defaultBranch).not.toHaveBeenCalled();
	});

	it("never sends a self-hosted GitLab connection's token to gitlab.com", async () => {
		m.gitlabToken.mockResolvedValue({
			ok: true,
			accessToken: "self-hosted-token",
			issuer: { kind: "oauth" },
			origin: "https://gitlab.example.com",
		});
		await expect(handler({ input: gitlab, context })).rejects.toMatchObject(
			{
				code: "BAD_REQUEST",
			},
		);
		expect(m.defaultBranch).not.toHaveBeenCalled();
	});

	it("reads an Azure DevOps repository with the PAT the form sends, as Basic", async () => {
		m.listTreeAtCommit.mockResolvedValue(
			files("README.md", "docs/plan.md"),
		);
		const result = (await handler({ input: ado, context })) as unknown as {
			projectPhase: string | null;
		};
		expect(m.listTreeAtCommit).toHaveBeenCalledWith(
			expect.objectContaining({
				provider: "AZURE_DEVOPS",
				owner: "example-org",
				repo: "booking-app",
				azureOrganization: "example-org",
				azureDevOpsAuth: "basic",
				token: "ado-pat",
			}),
		);
		expect(result.projectPhase).toBe("DISCOVERY_PLANNING");
		expect(m.gitlabToken).not.toHaveBeenCalled();
	});

	it("refuses a URL that is not the chosen provider's, before any read", async () => {
		await expect(
			handler({
				input: {
					...ado,
					repositoryUrl: "https://dev.azure.example.com/x/_git/y",
				},
				context,
			}),
		).rejects.toMatchObject({ data: { code: "REPOSITORY_URL_INVALID" } });
		await expect(
			handler({
				input: {
					...gitlab,
					repositoryUrl: "https://github.com/example-org/booking-app",
				},
				context,
			}),
		).rejects.toMatchObject({ data: { code: "REPOSITORY_URL_INVALID" } });
		expect(m.defaultBranch).not.toHaveBeenCalled();
	});

	it("says the repository is unreadable when the provider will not name its default branch", async () => {
		m.defaultBranch.mockResolvedValue(null);
		await expect(handler({ input: ado, context })).rejects.toMatchObject({
			data: { code: "REPOSITORY_UNREADABLE" },
		});
		expect(m.listTreeAtCommit).not.toHaveBeenCalled();
	});

	it("checks membership before reading another provider", async () => {
		m.verifyMembership.mockResolvedValue(false);
		await expect(
			handler({
				input: { ...gitlab, organizationId: "org-other" },
				context,
			}),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(m.gitlabToken).not.toHaveBeenCalled();
	});
});

describe("previewRepositoryImport — a saved credential", () => {
	const ado = {
		organizationId: "org-1",
		provider: "AZURE_DEVOPS",
		repositoryUrl:
			"https://dev.azure.com/example-org/Example/_git/booking-app",
		credentialId: "cred-ado",
	};
	const gitlab = {
		organizationId: "org-1",
		provider: "GITLAB",
		repositoryUrl: "https://gitlab.com/example-group/booking-app",
		credentialId: "cred-gl",
	};

	it("reads Azure DevOps with a saved PAT, resolved as the caller and probed first", async () => {
		m.resolveCredential.mockResolvedValue({
			ok: true,
			value: { token: "saved-ado-pat", credential: { kind: "PAT" } },
		});
		m.listTreeAtCommit.mockResolvedValue(files("README.md"));
		await handler({ input: ado, context });

		expect(m.credentialActor).toHaveBeenCalledWith("org-1", "user-1");
		expect(m.resolveCredential).toHaveBeenCalledWith(
			expect.objectContaining({
				credentialId: "cred-ado",
				requirement: { provider: "AZURE_DEVOPS", kinds: ["PAT"] },
			}),
		);
		expect(m.verifyAccess).toHaveBeenCalledWith(
			expect.objectContaining({
				provider: "AZURE_DEVOPS",
				azureOrganization: "example-org",
			}),
		);
		expect(m.listTreeAtCommit).toHaveBeenCalledWith(
			expect.objectContaining({
				token: "saved-ado-pat",
				azureDevOpsAuth: "basic",
			}),
		);
		expect(m.gitlabToken).not.toHaveBeenCalled();
	});

	it("reads GitLab with a saved OAuth credential as Bearer, without the GitLab connection", async () => {
		m.resolveCredential.mockResolvedValue({
			ok: true,
			value: { token: "saved-gitlab", credential: { kind: "OAUTH" } },
		});
		m.listTreeAtCommit.mockResolvedValue(files("README.md"));
		await handler({ input: gitlab, context });

		expect(m.resolveCredential).toHaveBeenCalledWith(
			expect.objectContaining({
				requirement: expect.objectContaining({
					provider: "GITLAB",
					origin: "https://gitlab.com",
				}),
			}),
		);
		expect(m.listTreeAtCommit).toHaveBeenCalledWith(
			expect.objectContaining({
				token: "saved-gitlab",
				gitlabAuth: "bearer",
			}),
		);
		expect(m.gitlabToken).not.toHaveBeenCalled();
	});

	it("says the repository is unreadable when the caller may not use the credential", async () => {
		m.resolveCredential.mockResolvedValue({
			ok: false,
			failure: { code: "forbidden" },
		});
		await expect(handler({ input: ado, context })).rejects.toMatchObject({
			code: "BAD_REQUEST",
			data: { code: "REPOSITORY_UNREADABLE" },
		});
		expect(m.defaultBranch).not.toHaveBeenCalled();
	});

	it("says the repository is unreadable when the credential cannot read it", async () => {
		m.resolveCredential.mockResolvedValue({
			ok: true,
			value: { token: "saved-ado-pat", credential: { kind: "PAT" } },
		});
		m.verifyAccess.mockResolvedValue({ outcome: "not-found" });
		await expect(handler({ input: ado, context })).rejects.toMatchObject({
			data: { code: "REPOSITORY_UNREADABLE" },
		});
		expect(m.defaultBranch).not.toHaveBeenCalled();
	});

	it("refuses a saved credential while the credential manager is off", async () => {
		m.credentialActor.mockRejectedValue(
			Object.assign(new Error("Not found"), { code: "NOT_FOUND" }),
		);
		await expect(handler({ input: gitlab, context })).rejects.toMatchObject(
			{
				code: "NOT_FOUND",
			},
		);
		expect(m.resolveCredential).not.toHaveBeenCalled();
	});
});
