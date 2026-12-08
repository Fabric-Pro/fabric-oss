/**
 * Credential "Verify": who may check what, how each provider answer moves the
 * status, and that an unreachable provider or an unsupported kind leaves the
 * status alone. GitHub and GitLab are stubbed at `fetch`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
	isFeatureEnabled: vi.fn(),
	verifyMembership: vi.fn(),
	getCredentialMetadata: vi.fn(),
	readCredentialSecret: vi.fn(),
	recordCheck: vi.fn(),
	safeFetch: vi.fn(),
}));

vi.mock("@repo/database", async () => {
	const access = await import(
		"../../../../database/prisma/queries/lib/credential-access"
	);
	return {
		...access,
		isFeatureEnabled: m.isFeatureEnabled,
		getCredentialMetadata: m.getCredentialMetadata,
		readCredentialSecret: m.readCredentialSecret,
		recordCredentialCheckIfGeneration: m.recordCheck,
	};
});
vi.mock("@repo/utils/url-security", () => ({
	safeFetchOutbound: m.safeFetch,
}));
vi.mock("../../organizations/lib/membership", () => ({
	verifyOrganizationMembership: m.verifyMembership,
}));
vi.mock("../../../orpc/procedures", () => {
	const builder: Record<string, unknown> = {};
	builder.use = () => builder;
	builder.route = () => builder;
	builder.input = () => builder;
	builder.output = () => builder;
	builder.handler = (fn: unknown) => ({ handler: fn });
	return {
		tenantProtectedProcedure: builder,
		requireInputOrgPermission: () => (c: unknown) => c,
		Permissions: new Proxy({}, { get: (_t, p) => String(p) }),
	};
});

const { verifyCredentialProcedure } = await import("../procedures/verify");
const handler = (
	verifyCredentialProcedure as unknown as {
		handler: (args: unknown) => Promise<Record<string, unknown>>;
	}
).handler;

const context = {
	user: { id: "user-1", email: "dev@example.com", name: "Dev Example" },
};

function meta(overrides: Record<string, unknown> = {}) {
	return {
		id: "cred-1",
		organizationId: "org-1",
		userId: "user-1",
		sharing: "PRIVATE",
		provider: "GITHUB",
		kind: "PAT",
		principal: "USER",
		label: "CI token",
		origin: "https://github.com",
		externalAccountId: null,
		externalAccountLogin: null,
		installationId: null,
		installation: null,
		scopes: [],
		generation: 3,
		status: "ACTIVE",
		expiresAt: null,
		refreshRejectedAt: null,
		lastCheckedAt: null,
		lastUsedAt: null,
		lastError: null,
		createdByUserId: "user-1",
		createdAt: new Date("2026-10-31T00:00:00Z"),
		updatedAt: new Date("2026-10-31T00:00:00Z"),
		...overrides,
	};
}

function response(status: number, body: unknown = {}) {
	return {
		ok: status >= 200 && status < 300,
		status,
		json: async () => body,
		headers: { get: () => null },
	};
}

const fetchMock = vi.fn();

function given(credential = meta(), secret: unknown = { token: "tok" }) {
	m.getCredentialMetadata.mockResolvedValue(credential);
	m.readCredentialSecret.mockResolvedValue({ credential, secret });
}

const verify = () =>
	handler({ input: { organizationId: "org-1", id: "cred-1" }, context });

afterEach(() => {
	vi.unstubAllGlobals();
});

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubGlobal("fetch", fetchMock);
	m.isFeatureEnabled.mockResolvedValue(true);
	m.verifyMembership.mockResolvedValue({ role: "member" });
	m.recordCheck.mockResolvedValue(true);
});

describe("verify", () => {
	it("marks a working GitHub token active and names its account", async () => {
		given(meta({ status: "NEEDS_REAUTH" }));
		fetchMock.mockResolvedValue(
			response(200, { id: 7, login: "example-dev" }),
		);

		const result = await verify();

		expect(result).toMatchObject({
			outcome: "valid",
			account: "example-dev",
		});
		expect(m.recordCheck).toHaveBeenCalledWith({
			id: "cred-1",
			organizationId: "org-1",
			generation: 3,
			outcome: "valid",
			lastError: undefined,
		});
	});

	it("marks a rejected token as needing reauth", async () => {
		given();
		fetchMock.mockResolvedValue(response(401));

		const result = await verify();

		expect(result.outcome).toBe("rejected");
		expect(m.recordCheck).toHaveBeenCalledWith(
			expect.objectContaining({ outcome: "rejected" }),
		);
	});

	it("leaves the status alone when the provider cannot be reached", async () => {
		given();
		fetchMock.mockRejectedValue(new Error("network down"));

		const result = await verify();

		expect(result.outcome).toBe("unreachable");
		expect(m.recordCheck).not.toHaveBeenCalled();
	});

	it("checks a self-managed GitLab token through the guarded fetch", async () => {
		given(
			meta({ provider: "GITLAB", origin: "https://gitlab.example.com/" }),
		);
		m.safeFetch.mockResolvedValue(
			response(200, { username: "example-dev" }),
		);

		const result = await verify();

		expect(result).toMatchObject({
			outcome: "valid",
			account: "example-dev",
		});
		expect(m.safeFetch).toHaveBeenCalledWith(
			"https://gitlab.example.com/api/v4/user",
			expect.objectContaining({
				headers: { "PRIVATE-TOKEN": "tok" },
			}),
		);
	});

	it("says an unsupported kind cannot be checked yet", async () => {
		given(meta({ provider: "SLACK", kind: "OAUTH" }), { accessToken: "x" });

		const result = await verify();

		expect(result.outcome).toBe("unsupported");
		expect(m.recordCheck).not.toHaveBeenCalled();
	});

	it("hides another member's private credential as not found", async () => {
		given(meta({ userId: "someone-else" }));

		await expect(verify()).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(m.readCredentialSecret).not.toHaveBeenCalled();
		expect(fetchMock).not.toHaveBeenCalled();
	});
});
