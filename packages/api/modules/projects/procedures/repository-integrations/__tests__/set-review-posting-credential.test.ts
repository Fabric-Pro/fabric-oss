import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetProjectRepoIntegration = vi.fn();
const mockUpdate = vi.fn();
const mockProjectFindUnique = vi.fn();
const mockRecordAudit = vi.fn();
const mockResolveCredentialActor = vi.fn();
const mockResolveCredential = vi.fn();
const mockVerifyRepositoryAccess = vi.fn();

vi.mock("@repo/database", async (importOriginal) => ({
	...(await importOriginal<typeof import("@repo/database")>()),
	getProjectRepoIntegration: (...args: unknown[]) =>
		mockGetProjectRepoIntegration(...args),
	db: {
		project: {
			findUnique: (...args: unknown[]) => mockProjectFindUnique(...args),
		},
		projectRepositoryIntegration: {
			update: (...args: unknown[]) => mockUpdate(...args),
		},
	},
}));

vi.mock("@repo/connectors", () => ({
	verifyRepositoryAccess: (...args: unknown[]) =>
		mockVerifyRepositoryAccess(...args),
}));

vi.mock("@repo/integrations/repo-auth", () => ({
	REPOSITORY_CREDENTIAL_KINDS: ["PAT", "OAUTH", "GITHUB_APP_USER"],
}));

vi.mock("@repo/integrations/credential-manager", () => ({
	resolveCredential: (...args: unknown[]) => mockResolveCredential(...args),
}));

vi.mock("../../../../credential-manager/lib/context", () => ({
	resolveCredentialActor: (...args: unknown[]) =>
		mockResolveCredentialActor(...args),
}));

vi.mock("../../../../../lib/audit", () => ({
	recordAuditFromRequest: (...args: unknown[]) => mockRecordAudit(...args),
}));

vi.mock("../../../../../orpc/procedures", () => {
	const builder: Record<string, unknown> = {};
	builder.use = () => builder;
	builder.route = () => builder;
	builder.input = () => builder;
	builder.output = () => builder;
	builder.handler = (fn: unknown) => ({ handler: fn });
	return {
		tenantProtectedProcedure: builder,
		Permissions: new Proxy({}, { get: (_t, p) => String(p) }),
		requireProjectPermission: () => (c: unknown) => c,
	};
});

type Handler = (input: Record<string, unknown>) => Promise<unknown>;

async function loadHandler(): Promise<Handler> {
	const mod = await import("../set-review-posting-credential");
	const raw = (
		mod.setRepoIntegrationReviewPostingCredentialProcedure as unknown as {
			handler: (args: {
				input: Record<string, unknown>;
				context: unknown;
			}) => Promise<unknown>;
		}
	).handler;
	return (input) =>
		raw({
			input,
			context: {
				user: { id: "user-1", name: "User One" },
				session: { id: "session-1" },
			},
		});
}

const adoRow = {
	id: "int-1",
	provider: "AZURE_DEVOPS",
	repositoryUrl:
		"https://dev.azure.com/example-org/ExampleProject/_git/Example.Repo",
	repositoryOwner: "example-org",
	repositoryName: "Example.Repo",
};

const actor = {
	userId: "user-1",
	organizationId: "org-1",
	canManageOrganizationIntegrations: false,
};

beforeEach(() => {
	vi.clearAllMocks();
	mockProjectFindUnique.mockResolvedValue({ organizationId: "org-1" });
	mockResolveCredentialActor.mockResolvedValue(actor);
	mockGetProjectRepoIntegration.mockResolvedValue({ ...adoRow });
	mockUpdate.mockResolvedValue({
		id: "int-1",
		reviewPostingCredentialId: "cred-post",
	});
	mockResolveCredential.mockResolvedValue({
		ok: true,
		value: { token: "post-token", credential: { kind: "PAT" } },
	});
});

describe("setRepoIntegrationReviewPostingCredentialProcedure", () => {
	it("resolves the credential as the caller and binds it without probing a read", async () => {
		const handler = await loadHandler();
		await handler({
			projectId: "p1",
			integrationId: "int-1",
			credentialId: "cred-post",
		});

		expect(mockResolveCredential).toHaveBeenCalledWith(
			expect.objectContaining({
				credentialId: "cred-post",
				actor: { type: "user", ...actor },
				requirement: { provider: "AZURE_DEVOPS", kinds: ["PAT"] },
			}),
		);
		// A threads-only PAT cannot read the repository, so no read probe.
		expect(mockVerifyRepositoryAccess).not.toHaveBeenCalled();
		expect(mockUpdate).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: "int-1" },
				data: { reviewPostingCredentialId: "cred-post" },
			}),
		);
		expect(mockRecordAudit).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				action: "org.integration.credential_rebound",
				organizationId: "org-1",
				metadata: expect.objectContaining({
					purpose: "review-posting",
				}),
			}),
		);
	});

	it("refuses a credential the caller may not use and writes nothing", async () => {
		mockResolveCredential.mockResolvedValue({
			ok: false,
			failure: { code: "forbidden" },
		});
		const handler = await loadHandler();

		await expect(
			handler({
				projectId: "p1",
				integrationId: "int-1",
				credentialId: "cred-post",
			}),
		).rejects.toThrow(/cannot be used/);
		expect(mockUpdate).not.toHaveBeenCalled();
	});

	it("refuses while the credential manager is off", async () => {
		mockResolveCredentialActor.mockRejectedValue(
			new Error("Credential manager is not enabled"),
		);
		const handler = await loadHandler();

		await expect(
			handler({
				projectId: "p1",
				integrationId: "int-1",
				credentialId: "cred-post",
			}),
		).rejects.toThrow(/not enabled/);
		expect(mockUpdate).not.toHaveBeenCalled();
	});

	it("refuses a repository of another project", async () => {
		mockGetProjectRepoIntegration.mockResolvedValue(null);
		const handler = await loadHandler();

		await expect(
			handler({
				projectId: "p1",
				integrationId: "int-of-another-project",
				credentialId: "cred-post",
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(mockGetProjectRepoIntegration).toHaveBeenCalledWith(
			"int-of-another-project",
			"p1",
		);
		expect(mockUpdate).not.toHaveBeenCalled();
	});

	it("refuses a host that posts no reviews", async () => {
		mockGetProjectRepoIntegration.mockResolvedValue({
			...adoRow,
			provider: "BITBUCKET",
		});
		const handler = await loadHandler();

		await expect(
			handler({
				projectId: "p1",
				integrationId: "int-1",
				credentialId: "cred-post",
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
	});

	it("clears the choice without resolving anything", async () => {
		const handler = await loadHandler();
		await handler({
			projectId: "p1",
			integrationId: "int-1",
			credentialId: null,
		});

		expect(mockResolveCredential).not.toHaveBeenCalled();
		expect(mockUpdate).toHaveBeenCalledWith(
			expect.objectContaining({
				data: { reviewPostingCredentialId: null },
			}),
		);
	});
});
