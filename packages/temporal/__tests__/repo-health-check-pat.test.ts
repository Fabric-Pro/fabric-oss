/**
 * PAT health-check coverage for GitHub and GitLab repository integrations.
 *
 * These combinations shipped via PAT-connect but the health check only knew
 * GITHUB+OAUTH, GITLAB+OAUTH and AZURE_DEVOPS+PAT — so every PAT-connected
 * GitHub/GitLab repo fell through to "Unknown provider/authMethod combination"
 * and was flipped to ERROR on the next 30-minute cycle, surfacing
 * "Connection error — reconnect to restore access" in the UI for a credential
 * that was working. Observed live on staging: a GitLab PAT that had just
 * cloned and indexed the repository was marked broken minutes later.
 *
 * Run with: pnpm --filter @repo/temporal test repo-health-check-pat
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockProjectRepositoryIntegrationUpdate = vi.fn();
const mockProjectRepositoryIntegrationFindUnique = vi.fn();
const mockSetIntegrationStatus = vi.fn();
const mockLogRepoIntegrationActivity = vi.fn();
const mockUserFindUnique = vi.fn();

vi.mock("@repo/database", () => ({
	db: {
		projectRepositoryIntegration: {
			update: (...args: unknown[]) =>
				mockProjectRepositoryIntegrationUpdate(...args),
			findUnique: (...args: unknown[]) =>
				mockProjectRepositoryIntegrationFindUnique(...args),
		},
		user: {
			findUnique: (...args: unknown[]) => mockUserFindUnique(...args),
		},
		project: { findUnique: vi.fn() },
	},
	getActiveIntegrations: vi.fn(),
	logRepoIntegrationActivity: (...args: unknown[]) =>
		mockLogRepoIntegrationActivity(...args),
	setIntegrationStatus: (...args: unknown[]) =>
		mockSetIntegrationStatus(...args),
	restoreIntegrationActive: vi.fn(),
	createRepoIntegrationCredentialNotification: vi.fn(),
}));

vi.mock("@repo/integrations/gitlab", async () => {
	const actual = await vi.importActual<
		typeof import("@repo/integrations/gitlab")
	>("@repo/integrations/gitlab");
	return {
		...actual,
		gitlabRequest: vi.fn(),
		getValidGitLabAccessToken: vi.fn(),
	};
});

const mockResolveBitbucketRepoCredential = vi.fn();

vi.mock("@repo/integrations", () => ({
	refreshProjectRepoGitHubTokenWithOutcome: vi
		.fn()
		.mockResolvedValue({ token: null, platformFault: "INTERNAL" }),
	resolveBitbucketRepoCredential: (...args: unknown[]) =>
		mockResolveBitbucketRepoCredential(...args),
}));

vi.mock("@repo/utils", () => ({
	decryptApiKey: (token: string) => `decrypted:${token}`,
}));

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

import {
	type CheckIntegrationHealthInput,
	checkRepoIntegrationHealth,
} from "../src/activities/repo-health-check";

function buildInput(
	overrides: Partial<CheckIntegrationHealthInput> = {},
): CheckIntegrationHealthInput {
	return {
		integrationId: "int-pat-1",
		provider: "GITHUB",
		authMethod: "PAT",
		encryptedAccessToken: null,
		encryptedRefreshToken: null,
		encryptedPat: "enc-pat",
		tokenExpiresAt: null,
		updatedAt: new Date("2026-01-01T00:00:00Z"),
		configuredByUserId: "user-1",
		projectId: "project-1",
		projectName: "Project One",
		organizationId: "org-1",
		repositoryOwner: "owner",
		repositoryName: "repo",
		...overrides,
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	mockUserFindUnique.mockResolvedValue({ name: "Test User" });
	mockProjectRepositoryIntegrationFindUnique.mockResolvedValue({
		status: "ACTIVE",
	});
	mockProjectRepositoryIntegrationUpdate.mockResolvedValue({});
	mockSetIntegrationStatus.mockResolvedValue({
		status: "TOKEN_EXPIRED",
		statusChanged: true,
		previousStatus: "ACTIVE",
	});
});

describe("checkRepoIntegrationHealth — PAT-connected repositories", () => {
	it("GITHUB+PAT with a valid token is healthy, not an unknown combination", async () => {
		mockFetch.mockResolvedValueOnce({
			ok: true,
			status: 200,
			headers: new Headers(),
		});

		const result = await checkRepoIntegrationHealth(buildInput());

		expect(result.healthy).toBe(true);
		// The regression: this used to be flipped to ERROR without any probe.
		expect(mockSetIntegrationStatus).not.toHaveBeenCalled();
		const [url, init] = mockFetch.mock.calls[0];
		// The probe is REPOSITORY-scoped, not account-level: a scoped PAT can
		// be valid at account level yet unable to read this one repository, and
		// that distinction decides the status.
		expect(url).toBe("https://api.github.com/repos/owner/repo");
		expect(
			(init as { headers: Record<string, string> }).headers.Authorization,
		).toBe("Bearer decrypted:enc-pat");
	});

	it("GITLAB+PAT with a valid token is healthy and uses the PRIVATE-TOKEN header", async () => {
		mockFetch.mockResolvedValueOnce({
			ok: true,
			status: 200,
			headers: new Headers(),
		});

		const result = await checkRepoIntegrationHealth(
			buildInput({ provider: "GITLAB" }),
		);

		expect(result.healthy).toBe(true);
		expect(mockSetIntegrationStatus).not.toHaveBeenCalled();
		const [url, init] = mockFetch.mock.calls[0];
		expect(url).toBe("https://gitlab.com/api/v4/projects/owner%2Frepo");
		// GitLab PATs authenticate with PRIVATE-TOKEN, not a bearer header.
		expect(
			(init as { headers: Record<string, string> }).headers[
				"PRIVATE-TOKEN"
			],
		).toBe("decrypted:enc-pat");
	});

	it("BITBUCKET with a valid credential stays ACTIVE and authenticates with Basic(email:token)", async () => {
		mockProjectRepositoryIntegrationFindUnique.mockResolvedValueOnce({
			status: "ACTIVE",
			credentialId: null,
		});
		mockResolveBitbucketRepoCredential.mockResolvedValueOnce({
			email: "dev@example.com",
			token: "bb-live-token",
		});
		mockFetch.mockResolvedValueOnce({
			ok: true,
			status: 200,
			headers: new Headers(),
			json: async () => ({ mainbranch: { name: "main" } }),
		});

		const result = await checkRepoIntegrationHealth(
			buildInput({ provider: "BITBUCKET", encryptedPat: null }),
		);

		expect(result.healthy).toBe(true);
		expect(mockSetIntegrationStatus).not.toHaveBeenCalled();
		expect(mockResolveBitbucketRepoCredential).toHaveBeenCalledWith({
			integrationId: "int-pat-1",
			credentialId: null,
			configuredByUserId: "user-1",
			organizationId: "org-1",
		});
		const [url, init] = mockFetch.mock.calls[0];
		expect(url).toBe(
			"https://api.bitbucket.org/2.0/repositories/owner/repo",
		);
		const expectedBase64 = Buffer.from(
			"dev@example.com:bb-live-token",
		).toString("base64");
		expect(
			(init as { headers: Record<string, string> }).headers.Authorization,
		).toBe(`Basic ${expectedBase64}`);
	});

	it("BITBUCKET moves to TOKEN_EXPIRED when no credential is available", async () => {
		mockProjectRepositoryIntegrationFindUnique.mockResolvedValueOnce({
			status: "ACTIVE",
			credentialId: null,
		});
		mockResolveBitbucketRepoCredential.mockResolvedValueOnce(null);

		const result = await checkRepoIntegrationHealth(
			buildInput({ provider: "BITBUCKET", encryptedPat: null }),
		);

		expect(result.healthy).toBe(false);
		expect(mockFetch).not.toHaveBeenCalled();
		expect(mockSetIntegrationStatus).toHaveBeenCalledWith(
			"int-pat-1",
			"TOKEN_EXPIRED",
			"No Bitbucket credentials configured",
			undefined,
			new Date("2026-01-01T00:00:00Z"),
		);
	});

	it("an expired BITBUCKET repo is restored once its credential works again", async () => {
		const { restoreIntegrationActive } = await import("@repo/database");
		vi.mocked(restoreIntegrationActive).mockResolvedValueOnce(true);
		mockProjectRepositoryIntegrationFindUnique.mockResolvedValueOnce({
			status: "TOKEN_EXPIRED",
			credentialId: null,
		});
		mockResolveBitbucketRepoCredential.mockResolvedValueOnce({
			email: "dev@example.com",
			token: "bb-fixed-token",
		});
		mockFetch.mockResolvedValueOnce({
			ok: true,
			status: 200,
			headers: new Headers(),
			json: async () => ({ mainbranch: { name: "main" } }),
		});

		const result = await checkRepoIntegrationHealth(
			buildInput({ provider: "BITBUCKET", encryptedPat: null }),
		);

		expect(result).toMatchObject({
			healthy: true,
			statusChanged: true,
			newStatus: "ACTIVE",
		});
		expect(restoreIntegrationActive).toHaveBeenCalledWith("int-pat-1");
		expect(mockSetIntegrationStatus).not.toHaveBeenCalled();
	});

	it("an expired BITBUCKET repo with no credential stays expired without a new notice", async () => {
		const { createRepoIntegrationCredentialNotification } = await import(
			"@repo/database"
		);
		mockProjectRepositoryIntegrationFindUnique.mockResolvedValueOnce({
			status: "TOKEN_EXPIRED",
			credentialId: null,
		});
		mockResolveBitbucketRepoCredential.mockResolvedValueOnce(null);
		mockSetIntegrationStatus.mockResolvedValueOnce({
			status: "TOKEN_EXPIRED",
			statusChanged: false,
			previousStatus: "TOKEN_EXPIRED",
		});

		const result = await checkRepoIntegrationHealth(
			buildInput({ provider: "BITBUCKET", encryptedPat: null }),
		);

		expect(result).toMatchObject({ healthy: false, statusChanged: false });
		expect(mockFetch).not.toHaveBeenCalled();
		expect(mockLogRepoIntegrationActivity).not.toHaveBeenCalled();
		expect(
			createRepoIntegrationCredentialNotification,
		).not.toHaveBeenCalled();
	});

	it("a stale BITBUCKET verdict that was not written sends no notice", async () => {
		const { createRepoIntegrationCredentialNotification } = await import(
			"@repo/database"
		);
		mockProjectRepositoryIntegrationFindUnique.mockResolvedValueOnce({
			status: "ACTIVE",
			credentialId: null,
		});
		mockResolveBitbucketRepoCredential.mockResolvedValueOnce(null);
		// Reconnected during the sweep: the pinned write misses.
		mockSetIntegrationStatus.mockResolvedValueOnce({
			status: "ACTIVE",
			statusChanged: false,
			previousStatus: "ACTIVE",
			written: false,
		});

		const result = await checkRepoIntegrationHealth(
			buildInput({ provider: "BITBUCKET", encryptedPat: null }),
		);

		expect(result).toMatchObject({
			statusChanged: false,
			newStatus: "ACTIVE",
		});
		expect(mockLogRepoIntegrationActivity).not.toHaveBeenCalled();
		expect(
			createRepoIntegrationCredentialNotification,
		).not.toHaveBeenCalled();
	});

	it("BITBUCKET moves to TOKEN_EXPIRED on 401", async () => {
		mockProjectRepositoryIntegrationFindUnique.mockResolvedValueOnce({
			status: "ACTIVE",
			credentialId: null,
		});
		mockResolveBitbucketRepoCredential.mockResolvedValueOnce({
			email: "dev@example.com",
			token: "bb-expired-token",
		});
		mockSetIntegrationStatus.mockResolvedValueOnce({
			written: true,
			status: "TOKEN_EXPIRED",
			statusChanged: true,
			previousStatus: "ACTIVE",
		});
		mockFetch.mockResolvedValueOnce({
			ok: false,
			status: 401,
			headers: new Headers(),
		});

		const result = await checkRepoIntegrationHealth(
			buildInput({ provider: "BITBUCKET", encryptedPat: null }),
		);

		expect(result.healthy).toBe(false);
		expect(result.newStatus).toBe("TOKEN_EXPIRED");
		expect(mockSetIntegrationStatus).toHaveBeenCalledWith(
			"int-pat-1",
			"TOKEN_EXPIRED",
			expect.stringContaining("rejected the connected credentials"),
			undefined,
			expect.any(Date),
		);
	});

	it("BITBUCKET moves to REPO_UNAVAILABLE on 403 or 404", async () => {
		for (const status of [403, 404]) {
			vi.clearAllMocks();
			mockUserFindUnique.mockResolvedValue({ name: "Test User" });
			mockProjectRepositoryIntegrationUpdate.mockResolvedValue({});
			mockProjectRepositoryIntegrationFindUnique.mockResolvedValueOnce({
				status: "ACTIVE",
				credentialId: null,
			});
			mockResolveBitbucketRepoCredential.mockResolvedValueOnce({
				email: "dev@example.com",
				token: "bb-no-access-token",
			});
			mockSetIntegrationStatus.mockResolvedValueOnce({
				written: true,
				status: "REPO_UNAVAILABLE",
				statusChanged: true,
				previousStatus: "ACTIVE",
			});
			mockFetch.mockResolvedValueOnce({
				ok: false,
				status,
				headers: new Headers(),
			});

			const result = await checkRepoIntegrationHealth(
				buildInput({ provider: "BITBUCKET", encryptedPat: null }),
			);

			expect(result.healthy).toBe(false);
			expect(result.newStatus).toBe("REPO_UNAVAILABLE");
			expect(mockSetIntegrationStatus).toHaveBeenCalledWith(
				"int-pat-1",
				"REPO_UNAVAILABLE",
				expect.any(String),
				undefined,
				expect.any(Date),
			);
		}
	});

	it("a revoked PAT is reported as TOKEN_EXPIRED, not a generic error", async () => {
		mockFetch.mockResolvedValueOnce({
			ok: false,
			status: 401,
			headers: new Headers(),
		});

		const result = await checkRepoIntegrationHealth(
			buildInput({ provider: "GITLAB" }),
		);

		expect(result.healthy).toBe(false);
		expect(mockSetIntegrationStatus).toHaveBeenCalledWith(
			"int-pat-1",
			"TOKEN_EXPIRED",
			expect.stringContaining("rejected the connected credentials"),
		);
	});

	// A quota wall is not a dead credential. Flipping a working PAT to
	// TOKEN_EXPIRED because the org was busy notifies the user to reconnect a
	// credential that is fine — the exact false positive the OAuth branch was
	// already hardened against.
	it("a GitHub 403 rate-limit response does NOT mark the PAT expired", async () => {
		mockFetch.mockResolvedValueOnce({
			ok: false,
			status: 403,
			headers: new Headers({ "x-ratelimit-remaining": "0" }),
		});

		const result = await checkRepoIntegrationHealth(buildInput());

		expect(result.healthy).toBe(true);
		expect(mockSetIntegrationStatus).not.toHaveBeenCalled();
	});

	it("a GitLab 429 rate-limit response does NOT mark the PAT expired", async () => {
		mockFetch.mockResolvedValueOnce({
			ok: false,
			status: 429,
			headers: new Headers(),
		});

		const result = await checkRepoIntegrationHealth(
			buildInput({ provider: "GITLAB" }),
		);

		expect(result.healthy).toBe(true);
		expect(mockSetIntegrationStatus).not.toHaveBeenCalled();
	});

	// A 403 that is NOT a quota wall means the PAT authenticated but cannot
	// read THIS repository — deliberately NOT TOKEN_EXPIRED (reconnect fixes
	// nothing there); the row becomes REPO_UNAVAILABLE with the grant-remedy
	// wording. Deliberate behaviour change with the repo-scoped probe.
	it("a 403 with quota remaining is REPO_UNAVAILABLE, not expired", async () => {
		mockFetch.mockResolvedValueOnce({
			ok: false,
			status: 403,
			headers: new Headers({ "x-ratelimit-remaining": "4999" }),
		});

		const result = await checkRepoIntegrationHealth(buildInput());

		expect(result.healthy).toBe(false);
		expect(mockSetIntegrationStatus).toHaveBeenCalledWith(
			"int-pat-1",
			"REPO_UNAVAILABLE",
			expect.stringContaining("refused this repository"),
		);
	});

	it("a 404 (repo invisible to the PAT) is REPO_UNAVAILABLE", async () => {
		mockFetch.mockResolvedValueOnce({
			ok: false,
			status: 404,
			headers: new Headers(),
		});
		mockSetIntegrationStatus.mockResolvedValueOnce({
			written: true,
			statusChanged: true,
			status: "REPO_UNAVAILABLE",
		});

		const result = await checkRepoIntegrationHealth(
			buildInput({ provider: "GITLAB" }),
		);

		expect(result.healthy).toBe(false);
		expect(mockSetIntegrationStatus).toHaveBeenCalledWith(
			"int-pat-1",
			"REPO_UNAVAILABLE",
			expect.stringContaining("not visible"),
		);
		// The PAT lane must feed the same retirement budget as the OAuth
		// lanes, or a deleted repo connected by PAT gets probed forever.
		expect(mockProjectRepositoryIntegrationUpdate).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: "int-pat-1" },
				data: { probeFailCount: { increment: 1 } },
			}),
		);
	});

	it("a transient 5xx makes no transition — status stays as it was", async () => {
		mockFetch.mockResolvedValueOnce({
			ok: false,
			status: 502,
			headers: new Headers(),
		});
		mockProjectRepositoryIntegrationUpdate.mockResolvedValue({});

		const result = await checkRepoIntegrationHealth(buildInput());

		expect(result.healthy).toBe(true);
		expect(result.statusChanged).toBe(false);
		expect(mockSetIntegrationStatus).not.toHaveBeenCalled();
		// The sweep is still stamped so the cadence advances.
		expect(mockProjectRepositoryIntegrationUpdate).toHaveBeenCalled();
	});

	it("a PAT row with no stored token is TOKEN_EXPIRED without probing", async () => {
		const result = await checkRepoIntegrationHealth(
			buildInput({ encryptedPat: null }),
		);

		expect(result.healthy).toBe(false);
		expect(mockFetch).not.toHaveBeenCalled();
		expect(mockSetIntegrationStatus).toHaveBeenCalledWith(
			"int-pat-1",
			"TOKEN_EXPIRED",
			"No PAT configured",
		);
	});
});

describe("checkRepoIntegrationHealth — Azure DevOps PAT sign-in page", () => {
	it("treats ADO's 203 sign-in page as an expired token, with no second probe", async () => {
		mockProjectRepositoryIntegrationFindUnique.mockResolvedValue({
			status: "ACTIVE",
			azureOrganization: "example-org",
		});
		// `ok` is true for 203, so without a status check this took the
		// "alive" branch.
		mockFetch.mockResolvedValueOnce(
			new Response("<html>sign in</html>", {
				status: 203,
				headers: { "content-type": "text/html" },
			}),
		);

		const result = await checkRepoIntegrationHealth(
			buildInput({
				provider: "AZURE_DEVOPS",
				repositoryUrl:
					"https://dev.azure.com/example-org/Proj/_git/repo",
			}),
		);

		expect(mockFetch).toHaveBeenCalledTimes(1);
		expect(mockSetIntegrationStatus).toHaveBeenCalledWith(
			"int-pat-1",
			"TOKEN_EXPIRED",
			"Azure DevOps API returned 401",
		);
		expect(result).toMatchObject({
			healthy: false,
			newStatus: "TOKEN_EXPIRED",
		});
	});

	it("a real 401 yields the same outcome", async () => {
		mockProjectRepositoryIntegrationFindUnique.mockResolvedValue({
			status: "ACTIVE",
			azureOrganization: "example-org",
		});
		mockFetch.mockResolvedValueOnce(
			new Response("unauthorized", { status: 401 }),
		);

		const result = await checkRepoIntegrationHealth(
			buildInput({
				provider: "AZURE_DEVOPS",
				repositoryUrl:
					"https://dev.azure.com/example-org/Proj/_git/repo",
			}),
		);

		expect(mockSetIntegrationStatus).toHaveBeenCalledWith(
			"int-pat-1",
			"TOKEN_EXPIRED",
			"Azure DevOps API returned 401",
		);
		expect(result).toMatchObject({
			healthy: false,
			newStatus: "TOKEN_EXPIRED",
		});
	});
});
