import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFindUnique = vi.fn();
const mockFetchCredentialsByProvider = vi.fn();
const mockIsFeatureEnabled = vi.fn();
const mockResolveCredential = vi.fn();

vi.mock("@repo/database", () => ({
	db: {
		projectRepositoryIntegration: {
			findUnique: (...args: unknown[]) => mockFindUnique(...args),
		},
	},
	fetchCredentialsByProvider: (...args: unknown[]) =>
		mockFetchCredentialsByProvider(...args),
	isFeatureEnabled: (...args: unknown[]) => mockIsFeatureEnabled(...args),
}));

vi.mock("../credential-manager", () => ({
	resolveCredential: (...args: unknown[]) => mockResolveCredential(...args),
}));

import { resolveBitbucketRepoCredential } from "../bitbucket-credential";

beforeEach(() => {
	vi.resetAllMocks();
	mockFindUnique.mockResolvedValue({
		configuredByUserId: "user-1",
		project: { organizationId: "org-1" },
	});
	mockIsFeatureEnabled.mockResolvedValue(true);
	mockFetchCredentialsByProvider.mockResolvedValue(null);
	mockResolveCredential.mockResolvedValue({
		ok: false,
		failure: { code: "not-found" },
	});
});

describe("resolveBitbucketRepoCredential", () => {
	it("uses the bound BASIC credential first when the credential manager is on", async () => {
		mockResolveCredential.mockResolvedValueOnce({
			ok: true,
			value: {
				token: "bb-bound-token",
				username: "bound@example.com",
				expiresAt: null,
				credential: { id: "cred-1", kind: "BASIC" },
			},
		});

		const result = await resolveBitbucketRepoCredential({
			integrationId: "int-1",
			credentialId: "cred-1",
			configuredByUserId: "user-1",
			organizationId: "org-1",
		});

		expect(result).toEqual({
			email: "bound@example.com",
			token: "bb-bound-token",
		});
		expect(mockResolveCredential).toHaveBeenCalledWith({
			credentialId: "cred-1",
			actor: { type: "system", organizationId: "org-1" },
			requirement: {
				provider: "BITBUCKET",
				kinds: ["BASIC"],
				origin: "https://bitbucket.org",
			},
		});
		expect(mockFetchCredentialsByProvider).not.toHaveBeenCalled();
	});

	it("returns null for a bound repo credential when the credential manager is off (no silent fallback)", async () => {
		mockIsFeatureEnabled.mockResolvedValueOnce(false);
		mockFetchCredentialsByProvider.mockResolvedValueOnce({
			BITBUCKET_EMAIL: "dev@example.com",
			BITBUCKET_API_TOKEN: "bb-connection-token",
		});

		const result = await resolveBitbucketRepoCredential({
			integrationId: "int-1",
			credentialId: "cred-1",
			configuredByUserId: "user-1",
			organizationId: "org-1",
		});

		expect(result).toBeNull();
		expect(mockResolveCredential).not.toHaveBeenCalled();
		expect(mockFetchCredentialsByProvider).not.toHaveBeenCalled();
	});

	it("returns null when an integrationId belongs to org A but caller passes org B", async () => {
		mockFindUnique.mockResolvedValueOnce({
			configuredByUserId: "user-1",
			project: { organizationId: "org-a" },
		});
		mockFetchCredentialsByProvider.mockResolvedValueOnce({
			BITBUCKET_EMAIL: "dev@example.com",
			BITBUCKET_API_TOKEN: "bb-other-org-token",
		});

		const result = await resolveBitbucketRepoCredential({
			integrationId: "int-org-a",
			credentialId: null,
			configuredByUserId: "user-1",
			organizationId: "org-b",
		});

		expect(result).toBeNull();
		expect(mockResolveCredential).not.toHaveBeenCalled();
		expect(mockFetchCredentialsByProvider).not.toHaveBeenCalled();
	});

	it("refuses a client-supplied credentialId with no integrationId and no actor", async () => {
		const result = await resolveBitbucketRepoCredential({
			credentialId: "cred-1",
			configuredByUserId: "user-1",
			organizationId: "org-1",
		});

		expect(result).toBeNull();
		expect(mockResolveCredential).not.toHaveBeenCalled();
		expect(mockFetchCredentialsByProvider).not.toHaveBeenCalled();
	});

	it("forwards an explicit user actor to resolveCredential instead of escalating to system", async () => {
		mockResolveCredential.mockResolvedValueOnce({
			ok: false,
			failure: { code: "forbidden" },
		});

		const userActor = {
			type: "user" as const,
			userId: "user-1",
			organizationId: "org-1",
			canManageOrganizationIntegrations: false,
		};

		const result = await resolveBitbucketRepoCredential({
			credentialId: "cred-colleague-private",
			actor: userActor,
			configuredByUserId: "user-1",
			organizationId: "org-1",
		});

		expect(result).toBeNull();
		expect(mockResolveCredential).toHaveBeenCalledWith({
			credentialId: "cred-colleague-private",
			actor: userActor,
			requirement: {
				provider: "BITBUCKET",
				kinds: ["BASIC"],
				origin: "https://bitbucket.org",
			},
		});
		expect(mockFetchCredentialsByProvider).not.toHaveBeenCalled();
	});

	it("returns null when resolveCredential rejects a wrong origin or kind", async () => {
		mockResolveCredential.mockResolvedValueOnce({
			ok: false,
			failure: {
				code: "requirement",
				failures: [
					{
						code: "origin-mismatch",
						origin: "https://self-hosted.example.com",
					},
				],
			},
		});

		const result = await resolveBitbucketRepoCredential({
			integrationId: "int-1",
			credentialId: "cred-wrong-origin",
			configuredByUserId: "user-1",
			organizationId: "org-1",
		});

		expect(result).toBeNull();
		expect(mockFetchCredentialsByProvider).not.toHaveBeenCalled();
	});

	it("returns null when configuredByUserId is null and no bound credential is set", async () => {
		mockFindUnique.mockResolvedValueOnce({
			configuredByUserId: null,
			project: { organizationId: "org-1" },
		});

		const result = await resolveBitbucketRepoCredential({
			integrationId: "int-1",
			credentialId: null,
			configuredByUserId: null,
			organizationId: "org-1",
		});

		expect(result).toBeNull();
		expect(mockFetchCredentialsByProvider).not.toHaveBeenCalled();
	});

	it("falls back to the Connections-page connection when no credentialId is bound", async () => {
		mockFetchCredentialsByProvider.mockResolvedValueOnce({
			BITBUCKET_EMAIL: "dev@example.com",
			BITBUCKET_API_TOKEN: "bb-connection-token",
		});

		const result = await resolveBitbucketRepoCredential({
			integrationId: "int-1",
			credentialId: null,
			configuredByUserId: "user-1",
			organizationId: "org-1",
		});

		expect(result).toEqual({
			email: "dev@example.com",
			token: "bb-connection-token",
		});
		expect(mockResolveCredential).not.toHaveBeenCalled();
		expect(mockFetchCredentialsByProvider).toHaveBeenCalledWith(
			"BITBUCKET",
			"user-1",
			"org-1",
		);
	});

	it("returns null when no bound credential or connection exists", async () => {
		mockFetchCredentialsByProvider.mockResolvedValueOnce(null);

		const result = await resolveBitbucketRepoCredential({
			integrationId: "int-1",
			credentialId: null,
			configuredByUserId: "user-1",
			organizationId: "org-1",
		});

		expect(result).toBeNull();
	});
});
