import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetProjectRepoIntegration = vi.fn();
const mockUpdateMany = vi.fn();
const mockProjectFindUnique = vi.fn();
const mockLogRepoIntegrationActivity = vi.fn();
const mockRecordAudit = vi.fn();
const mockResolveBitbucketRepoCredential = vi.fn();
const mockValidateBitbucketToken = vi.fn();

vi.mock("@repo/database", () => ({
	getProjectRepoIntegration: (...args: unknown[]) =>
		mockGetProjectRepoIntegration(...args),
	db: {
		project: {
			findUnique: (...args: unknown[]) => mockProjectFindUnique(...args),
		},
		projectRepositoryIntegration: {
			updateMany: (...args: unknown[]) => mockUpdateMany(...args),
		},
	},
	logRepoIntegrationActivity: (...args: unknown[]) =>
		mockLogRepoIntegrationActivity(...args),
}));

vi.mock("@repo/connectors", () => ({
	validateBitbucketToken: (...args: unknown[]) =>
		mockValidateBitbucketToken(...args),
}));

vi.mock("@repo/integrations/bitbucket-credential", () => ({
	resolveBitbucketRepoCredential: (...args: unknown[]) =>
		mockResolveBitbucketRepoCredential(...args),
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

async function run(input: Record<string, unknown> = {}) {
	const mod = await import("../reconnect-bitbucket");
	const raw = (
		mod.reconnectBitbucketProcedure as unknown as {
			handler: (args: {
				input: Record<string, unknown>;
				context: unknown;
			}) => Promise<{ integration: { id: string; status: string } }>;
		}
	).handler;
	return raw({
		input: { projectId: "p1", integrationId: "int-1", ...input },
		context: {
			user: { id: "user-2", name: "User Two" },
			session: { id: "session-1" },
		},
	});
}

const row = {
	id: "int-1",
	provider: "BITBUCKET",
	status: "TOKEN_EXPIRED",
	repositoryOwner: "example-ws",
	repositoryName: "billing",
	roleTag: "Backend",
	description: "Billing service",
	defaultBranch: "develop",
	configuredByUserId: "user-1",
	credentialId: "cred-old",
};

beforeEach(() => {
	vi.clearAllMocks();
	mockProjectFindUnique.mockResolvedValue({ organizationId: "org-1" });
	mockGetProjectRepoIntegration.mockResolvedValue({ ...row });
	mockResolveBitbucketRepoCredential.mockResolvedValue({
		email: "dev@example.com",
		token: "bb-secret-token",
	});
	mockValidateBitbucketToken.mockResolvedValue({ ok: true });
	mockUpdateMany.mockResolvedValue({ count: 1 });
});

describe("reconnectBitbucketProcedure", () => {
	it("checks the caller's connection can read the repository, then switches to it", async () => {
		const result = await run();

		expect(result).toEqual({
			integration: { id: "int-1", status: "ACTIVE" },
		});
		expect(mockGetProjectRepoIntegration).toHaveBeenCalledWith(
			"int-1",
			"p1",
		);
		expect(mockResolveBitbucketRepoCredential).toHaveBeenCalledWith({
			configuredByUserId: "user-2",
			organizationId: "org-1",
		});
		expect(mockValidateBitbucketToken).toHaveBeenCalledWith({
			email: "dev@example.com",
			token: "bb-secret-token",
			workspace: "example-ws",
			repo: "billing",
		});
		// Tag, description, branch and code search setting are not written.
		expect(mockUpdateMany).toHaveBeenCalledWith({
			where: {
				id: "int-1",
				projectId: "p1",
				status: { not: "DISCONNECTED" },
			},
			data: {
				configuredByUserId: "user-2",
				credentialId: null,
				status: "ACTIVE",
				lastError: null,
				probeFailCount: 0,
			},
		});
		expect(mockLogRepoIntegrationActivity).toHaveBeenCalledTimes(1);
		expect(mockRecordAudit).toHaveBeenCalledTimes(1);
		expect(mockRecordAudit.mock.calls[0][1]).toMatchObject({
			action: "org.integration.credential_rebound",
			organizationId: "org-1",
			projectId: "p1",
			resource: { id: "int-1", name: "example-ws/billing" },
			metadata: {
				provider: "BITBUCKET",
				source: "connection",
				previousConfiguredByUserId: "user-1",
				hadSavedBinding: true,
			},
		});
		const written = JSON.stringify([
			mockLogRepoIntegrationActivity.mock.calls,
			mockRecordAudit.mock.calls,
		]);
		expect(written).not.toContain("bb-secret-token");
		expect(written).not.toContain("dev@example.com");
	});

	it.each([
		[
			"the project is gone",
			() => mockProjectFindUnique.mockResolvedValue(null),
			"NOT_FOUND",
			"Project not found",
		],
		[
			"the repository is not in the project",
			() => mockGetProjectRepoIntegration.mockResolvedValue(null),
			"NOT_FOUND",
			"Repository integration not found",
		],
		[
			"the repository is not Bitbucket",
			() =>
				mockGetProjectRepoIntegration.mockResolvedValue({
					...row,
					provider: "GITHUB",
				}),
			"BAD_REQUEST",
			"Only Bitbucket",
		],
		[
			"the caller has no Bitbucket connection",
			() => mockResolveBitbucketRepoCredential.mockResolvedValue(null),
			"BAD_REQUEST",
			"Connect Bitbucket in Connections first",
		],
		[
			"Bitbucket rejects the connection",
			() =>
				mockValidateBitbucketToken.mockResolvedValue({
					ok: false,
					status: 401,
				}),
			"BAD_REQUEST",
			"was rejected",
		],
		[
			"the connection can't read the repository",
			() =>
				mockValidateBitbucketToken.mockResolvedValue({
					ok: false,
					status: 404,
				}),
			"BAD_REQUEST",
			"can't read this repository",
		],
		[
			"Bitbucket can't be reached",
			() =>
				mockValidateBitbucketToken.mockRejectedValue(
					new Error("bb-secret-token"),
				),
			"BAD_REQUEST",
			"could not be reached",
		],
	])("changes nothing when %s", async (_, setup, code, message) => {
		setup();
		const error = await run().catch(
			(e: { code: string; message: string }) => e,
		);
		expect(error).toMatchObject({ code });
		expect((error as { message: string }).message).toContain(message);
		expect((error as { message: string }).message).not.toContain(
			"bb-secret-token",
		);
		expect(mockUpdateMany).not.toHaveBeenCalled();
		expect(mockLogRepoIntegrationActivity).not.toHaveBeenCalled();
		expect(mockRecordAudit).not.toHaveBeenCalled();
	});

	it("does not bring back a repository disconnected during the request", async () => {
		mockUpdateMany.mockResolvedValue({ count: 0 });
		await expect(run()).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(mockRecordAudit).not.toHaveBeenCalled();
	});
});
