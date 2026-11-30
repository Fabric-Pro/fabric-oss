import { beforeEach, describe, expect, it, vi } from "vitest";

const mockHasProjectAccess = vi.fn();
const mockProjectFindUnique = vi.fn();
const mockIsFeatureEnabled = vi.fn();
const mockFetchCredentialsByProvider = vi.fn();
const mockResolveCredentialActor = vi.fn();
const mockGetCredentialMetadata = vi.fn();
const mockReadCredentialSecret = vi.fn();
const mockTouchCredentialUsed = vi.fn();

vi.mock("@repo/database", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@repo/database")>();
	return {
		...actual,
		db: {
			project: {
				findUnique: (...args: unknown[]) =>
					mockProjectFindUnique(...args),
			},
			projectRepositoryIntegration: {
				findUnique: vi.fn(),
			},
		},
		hasProjectAccess: (...args: unknown[]) => mockHasProjectAccess(...args),
		isFeatureEnabled: (...args: unknown[]) => mockIsFeatureEnabled(...args),
		fetchCredentialsByProvider: (...args: unknown[]) =>
			mockFetchCredentialsByProvider(...args),
		getCredentialMetadata: (...args: unknown[]) =>
			mockGetCredentialMetadata(...args),
		readCredentialSecret: (...args: unknown[]) =>
			mockReadCredentialSecret(...args),
		touchCredentialUsed: (...args: unknown[]) =>
			mockTouchCredentialUsed(...args),
	};
});

vi.mock("../../../../credential-manager/lib/context", () => ({
	resolveCredentialActor: (...args: unknown[]) =>
		mockResolveCredentialActor(...args),
}));

vi.mock("../../../../../orpc/procedures", () => {
	const makeBuilder = () => {
		const b: Record<string, unknown> = {};
		b.use = () => b;
		b.route = () => b;
		b.input = () => b;
		b.output = () => b;
		b.handler = (fn: unknown) => ({ handler: fn });
		return b;
	};
	return {
		Permissions: { INTEGRATION_READ: "INTEGRATION_READ" },
		requirePermission: () => () => {},
		requireInputOrgPermission: () => () => {},
		resolveOrganizationId: (
			inputOrgId: string | null | undefined,
			session: { activeOrganizationId?: string | null },
		) => inputOrgId ?? session?.activeOrganizationId ?? null,
		tenantProtectedProcedure: makeBuilder(),
	};
});

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

const baseContext = {
	user: { id: "user-1", name: "Example Dev", email: "dev@example.com" },
	session: { activeOrganizationId: "org-1" },
};

async function loadHandler() {
	const mod = await import("../list-repos");
	return (
		mod.listBitbucketReposProcedure as unknown as {
			handler: (args: {
				input: Record<string, unknown>;
				context: typeof baseContext;
			}) => Promise<{ repos: unknown[] }>;
		}
	).handler;
}

function mockBitbucketReposResponse() {
	mockFetch
		.mockResolvedValueOnce({
			ok: true,
			status: 200,
			json: async () => ({
				values: [{ workspace: { slug: "example-ws" } }],
			}),
		})
		.mockResolvedValueOnce({
			ok: true,
			status: 200,
			json: async () => ({
				values: [
					{
						slug: "api-service",
						name: "API Service",
						full_name: "example-ws/api-service",
						is_private: true,
						mainbranch: { name: "main" },
					},
				],
			}),
		});
}

beforeEach(() => {
	vi.clearAllMocks();
	mockHasProjectAccess.mockResolvedValue(true);
	mockProjectFindUnique.mockResolvedValue({ organizationId: "org-1" });
	mockIsFeatureEnabled.mockResolvedValue(true);
	mockFetchCredentialsByProvider.mockResolvedValue({
		BITBUCKET_EMAIL: "dev@example.com",
		BITBUCKET_API_TOKEN: "bb_token_123",
	});
	mockResolveCredentialActor.mockResolvedValue({
		userId: "user-1",
		organizationId: "org-1",
		canManageOrganizationIntegrations: false,
	});
	mockGetCredentialMetadata.mockResolvedValue(null);
	mockReadCredentialSecret.mockResolvedValue(null);
	mockTouchCredentialUsed.mockResolvedValue(undefined);
});

describe("listBitbucketReposProcedure", () => {
	it("lists repositories when a Bitbucket connection exists", async () => {
		mockBitbucketReposResponse();

		const handler = await loadHandler();
		const result = await handler({
			input: { projectId: "proj-1", organizationId: "org-1" },
			context: baseContext,
		});

		expect(mockHasProjectAccess).toHaveBeenCalledWith(
			"proj-1",
			"user-1",
			"org-1",
		);
		expect(mockFetchCredentialsByProvider).toHaveBeenCalledWith(
			"BITBUCKET",
			"user-1",
			"org-1",
		);
		expect(result.repos).toEqual([
			{
				workspace: "example-ws",
				slug: "api-service",
				name: "API Service",
				fullName: "example-ws/api-service",
				isPrivate: true,
				mainBranch: "main",
				url: "https://bitbucket.org/example-ws/api-service",
			},
		]);
		expect(JSON.stringify(result)).not.toContain("bb_token_123");
	});

	it("refuses with NOT_FOUND when no Bitbucket credential is available", async () => {
		mockFetchCredentialsByProvider.mockResolvedValueOnce(null);

		const handler = await loadHandler();
		await expect(
			handler({
				input: { projectId: "proj-1", organizationId: "org-1" },
				context: baseContext,
			}),
		).rejects.toMatchObject({
			code: "NOT_FOUND",
			message: "Connect Bitbucket in Connections",
		});
		expect(mockFetch).not.toHaveBeenCalled();
	});

	it("refuses with FORBIDDEN when the caller lacks project access", async () => {
		mockHasProjectAccess.mockResolvedValueOnce(false);

		const handler = await loadHandler();
		await expect(
			handler({
				input: { projectId: "proj-1", organizationId: "org-1" },
				context: baseContext,
			}),
		).rejects.toMatchObject({
			code: "FORBIDDEN",
		});
		expect(mockFetchCredentialsByProvider).not.toHaveBeenCalled();
		expect(mockFetch).not.toHaveBeenCalled();
	});

	it("refuses with FORBIDDEN when the project belongs to another organization", async () => {
		mockProjectFindUnique.mockResolvedValueOnce({
			organizationId: "org-other",
		});

		const handler = await loadHandler();
		await expect(
			handler({
				input: { projectId: "proj-1", organizationId: "org-1" },
				context: baseContext,
			}),
		).rejects.toMatchObject({
			code: "FORBIDDEN",
		});
		expect(mockFetchCredentialsByProvider).not.toHaveBeenCalled();
		expect(mockFetch).not.toHaveBeenCalled();
	});

	it("refuses another user's private Bitbucket credential", async () => {
		mockGetCredentialMetadata.mockResolvedValueOnce({
			id: "cred-colleague",
			organizationId: "org-1",
			userId: "colleague-2",
			sharing: "PRIVATE",
			provider: "BITBUCKET",
			kind: "BASIC",
			principal: "USER",
			label: "Colleague Bitbucket",
			origin: "https://bitbucket.org",
			externalAccountLogin: null,
			scopes: [],
			status: "ACTIVE",
			generation: 1,
			expiresAt: null,
			lastUsedAt: null,
			lastCheckedAt: null,
			lastError: null,
			createdAt: new Date(),
		});

		const handler = await loadHandler();
		await expect(
			handler({
				input: {
					projectId: "proj-1",
					organizationId: "org-1",
					credentialId: "cred-colleague",
				},
				context: baseContext,
			}),
		).rejects.toMatchObject({
			code: "FORBIDDEN",
		});

		expect(mockResolveCredentialActor).toHaveBeenCalledWith(
			"org-1",
			"user-1",
		);
		expect(mockReadCredentialSecret).not.toHaveBeenCalled();
		expect(mockFetchCredentialsByProvider).not.toHaveBeenCalled();
		expect(mockFetch).not.toHaveBeenCalled();
	});

	it("refuses a Bitbucket credential belonging to another organization", async () => {
		// getCredentialMetadata scopes by organizationId and returns null for another org.
		mockGetCredentialMetadata.mockResolvedValueOnce(null);

		const handler = await loadHandler();
		await expect(
			handler({
				input: {
					projectId: "proj-1",
					organizationId: "org-1",
					credentialId: "cred-other-org",
				},
				context: baseContext,
			}),
		).rejects.toMatchObject({
			code: "FORBIDDEN",
		});

		expect(mockGetCredentialMetadata).toHaveBeenCalledWith({
			id: "cred-other-org",
			organizationId: "org-1",
		});
		expect(mockReadCredentialSecret).not.toHaveBeenCalled();
		expect(mockFetchCredentialsByProvider).not.toHaveBeenCalled();
		expect(mockFetch).not.toHaveBeenCalled();
	});

	it("ignores a supplied credentialId when the credential manager is off and falls back to the connection", async () => {
		mockIsFeatureEnabled.mockResolvedValue(false);
		mockBitbucketReposResponse();

		const handler = await loadHandler();
		const result = await handler({
			input: {
				projectId: "proj-1",
				organizationId: "org-1",
				credentialId: "cred-ignored",
			},
			context: baseContext,
		});

		expect(mockResolveCredentialActor).not.toHaveBeenCalled();
		expect(mockGetCredentialMetadata).not.toHaveBeenCalled();
		expect(mockFetchCredentialsByProvider).toHaveBeenCalledWith(
			"BITBUCKET",
			"user-1",
			"org-1",
		);
		expect(result.repos).toHaveLength(1);
	});
});
