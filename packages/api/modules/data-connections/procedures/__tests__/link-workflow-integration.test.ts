import { ORPCError } from "@orpc/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { handlers } = vi.hoisted(() => {
	const handlers: Record<string, (...args: unknown[]) => unknown> = {};
	return { handlers };
});

vi.mock("@repo/database", () => ({
	createDataConnection: vi.fn(),
	db: { workflowIntegration: { findFirst: vi.fn() } },
	getDataConnectionByProvider: vi.fn(),
	updateDataConnection: vi.fn(),
}));

vi.mock("@repo/integrations/gitlab", () => ({
	findUsableGitLabConnection: vi.fn(),
}));

vi.mock("@repo/utils", () => ({
	decryptApiKey: vi.fn((value: string) => value),
}));

vi.mock("../../../../orpc/procedures", () => {
	const chainable: any = {
		use: () => chainable,
		route: () => chainable,
		input: () => chainable,
		output: () => chainable,
		handler: (fn: (...args: unknown[]) => unknown) => {
			handlers.link = fn;
			return { _handler: fn };
		},
	};
	return {
		tenantProtectedProcedure: chainable,
		Permissions: new Proxy({}, { get: (_t, p) => String(p) }),
		requireInputOrgPermission: () => (c: unknown) => c,
		// The real resolver's rule for the organization a request names (the
		// input's, else the session's; an explicit null suppresses the session
		// fallback; none refused when required). Membership and role are
		// exercised for real in gitlab-request-authorization.test.ts.
		authorizeInputOrganization: async (
			_permission: string,
			orgId: string | null | undefined,
			ctx: { session?: { activeOrganizationId?: string | null } },
			opts?: { requireOrganization?: boolean },
		) => {
			const resolved =
				orgId ||
				(orgId === null
					? undefined
					: ctx.session?.activeOrganizationId || undefined);
			if (!resolved && opts?.requireOrganization) {
				throw new Error(
					"This operation requires an organization context",
				);
			}
			return resolved;
		},
		resolveOrganizationId: vi.fn(
			(organizationId: string | null) => organizationId,
		),
	};
});

vi.mock("../../../organizations/lib/membership", () => ({
	verifyOrganizationMembership: vi.fn().mockResolvedValue(true),
}));

import {
	createDataConnection,
	db,
	getDataConnectionByProvider,
	updateDataConnection,
} from "@repo/database";
import { findUsableGitLabConnection } from "@repo/integrations/gitlab";

import "../link-workflow-integration";

const context = {
	user: { id: "user-1" },
	session: { activeOrganizationId: "org-1" },
};

const EXISTING = {
	id: "conn-gl",
	provider: "GITLAB",
	config: { baseUrl: "https://gitlab.example.com", projects: ["a/b"] },
};

describe("linkWorkflow — GitLab", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(findUsableGitLabConnection).mockResolvedValue({
			integrationId: "wi-1",
			origin: "https://gitlab.example.com",
		});
		vi.mocked(updateDataConnection).mockResolvedValue({ count: 1 } as any);
		vi.mocked(createDataConnection).mockImplementation(
			async (input: any) => ({ id: "conn-new", ...input }),
		);
	});

	it("links an existing connection without copying a token, keeping its config", async () => {
		vi.mocked(getDataConnectionByProvider).mockResolvedValue(
			EXISTING as any,
		);

		await handlers.link({
			input: {
				provider: "GITLAB",
				name: "GitLab",
				organizationId: "org-1",
			},
			context,
		});

		expect(findUsableGitLabConnection).toHaveBeenCalledWith({
			userId: "user-1",
			organizationId: "org-1",
		});
		// The person's GitLab credential is never read here.
		expect(db.workflowIntegration.findFirst).not.toHaveBeenCalled();
		expect(updateDataConnection).toHaveBeenCalledOnce();
		const { data } = vi.mocked(updateDataConnection).mock.calls[0]![0];
		expect(data).toEqual({
			name: "GitLab",
			status: "CONNECTED",
			accessToken: null,
			refreshToken: null,
			tokenExpiresAt: null,
			credentialId: null,
		});
		expect("config" in data).toBe(false);
	});

	it("replaces the config only when one is sent", async () => {
		vi.mocked(getDataConnectionByProvider).mockResolvedValue(
			EXISTING as any,
		);

		await handlers.link({
			input: {
				provider: "GITLAB",
				name: "GitLab",
				organizationId: "org-1",
				config: { projects: ["c/d"] },
			},
			context,
		});

		const { data } = vi.mocked(updateDataConnection).mock.calls[0]![0];
		expect(data.config).toEqual({ projects: ["c/d"] });
	});

	it("creates a new connection with no token", async () => {
		vi.mocked(getDataConnectionByProvider).mockResolvedValue(null);

		await handlers.link({
			input: {
				provider: "GITLAB",
				name: "GitLab",
				organizationId: "org-1",
			},
			context,
		});

		const written = vi.mocked(createDataConnection).mock.calls[0]![0];
		expect(written).toMatchObject({
			provider: "GITLAB",
			status: "CONNECTED",
			config: { includeIssues: true, includeMergeRequests: true },
		});
		expect(written.accessToken).toBeUndefined();
		expect(written.refreshToken).toBeUndefined();
		expect(written.credentials).toBeUndefined();
	});

	it("refuses when the caller has no usable GitLab connection", async () => {
		vi.mocked(findUsableGitLabConnection).mockResolvedValue(null);

		const error = await handlers
			.link({
				input: {
					provider: "GITLAB",
					name: "GitLab",
					organizationId: "org-1",
				},
				context,
			})
			.catch((e: unknown) => e);

		expect(error).toBeInstanceOf(ORPCError);
		expect((error as ORPCError<string, unknown>).code).toBe("NOT_FOUND");
		expect(updateDataConnection).not.toHaveBeenCalled();
		expect(createDataConnection).not.toHaveBeenCalled();
	});
});

describe("linkWorkflow — OAuth credential storage", () => {
	it("binds GitHub to the caller’s account-level sign-in without copying credentials", async () => {
		vi.clearAllMocks();
		vi.mocked(db.workflowIntegration.findFirst).mockResolvedValue({
			credentials: JSON.stringify({ access_token: "gh-token" }),
			id: "example-sign-in",
			settings: { login: "example", githubUserId: 123 },
		} as any);
		vi.mocked(getDataConnectionByProvider).mockResolvedValue(null);
		vi.mocked(createDataConnection).mockImplementation(
			async (input: any) => ({ id: "conn-gh", ...input }),
		);

		await handlers.link({
			input: {
				provider: "GITHUB",
				name: "GitHub",
				organizationId: "org-1",
			},
			context,
		});

		expect(createDataConnection).toHaveBeenCalledWith(
			expect.objectContaining({
				provider: "GITHUB",
				signIn: {
					boundWorkflowIntegrationId: "example-sign-in",
					boundProviderAccountId: "123",
				},
			}),
		);
		expect(createDataConnection).toHaveBeenCalledWith(
			expect.not.objectContaining({ accessToken: expect.anything() }),
		);
		expect(db.workflowIntegration.findFirst).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({
					userId: "user-1",
					organizationId: "org-1",
					workflowId: null,
				}),
			}),
		);
		expect(findUsableGitLabConnection).not.toHaveBeenCalled();
	});

	it("keeps legacy copying for a provider outside the bound sign-in list", async () => {
		vi.clearAllMocks();
		vi.mocked(db.workflowIntegration.findFirst).mockResolvedValue({
			credentials: JSON.stringify({
				access_token: "example-legacy-access",
			}),
			settings: {},
		} as Awaited<ReturnType<typeof db.workflowIntegration.findFirst>>);
		vi.mocked(getDataConnectionByProvider).mockResolvedValue(null);
		await handlers.link({
			input: {
				provider: "ASANA",
				name: "Example Asana connection",
				organizationId: "org-1",
			},
			context,
		});
		const written = vi.mocked(createDataConnection).mock.calls[0]?.[0];
		expect(written).toMatchObject({
			provider: "ASANA",
			accessToken: "example-legacy-access",
		});
		expect(written).not.toHaveProperty("signIn");
	});
});

describe("linkWorkflow — provider config", () => {
	function link(provider: string, config?: Record<string, unknown>) {
		return handlers.link({
			input: {
				provider,
				name: "Example connection",
				organizationId: "org-1",
				config,
			},
			context,
		});
	}

	function seedWorkflowGrant(settings: Record<string, unknown>) {
		vi.mocked(db.workflowIntegration.findFirst).mockResolvedValue({
			credentials: JSON.stringify({ access_token: "example-token" }),
			id: "example-sign-in",
			settings: { oderId: "123", ...settings },
		} as Awaited<ReturnType<typeof db.workflowIntegration.findFirst>>);
	}

	beforeEach(() => {
		vi.clearAllMocks();
		seedWorkflowGrant({});
		vi.mocked(updateDataConnection).mockResolvedValue({ count: 1 });
		vi.mocked(getDataConnectionByProvider).mockResolvedValue(null);
		vi.mocked(createDataConnection).mockImplementation(
			async (input) =>
				({ id: "conn-new", ...input }) as Awaited<
					ReturnType<typeof createDataConnection>
				>,
		);
	});

	it.each([
		["GMAIL", { labelIds: ["INBOX"], includeSpamTrash: false }],
		[
			"GITHUB",
			{
				owner: "example-account",
				includeIssues: true,
				includePullRequests: true,
				includeDiscussions: false,
				includeCode: false,
			},
		],
		[
			"MICROSOFT_365",
			{
				includeSharePoint: true,
				includeOneDrive: true,
				includeTeams: false,
			},
		],
		["GOOGLE_DRIVE", { includeSharedDrives: true }],
	])(
		"creates %s with the OAuth setup defaults when config is omitted",
		async (provider, defaults) => {
			if (provider === "GITHUB") {
				seedWorkflowGrant({ login: "example-account" });
			}
			await link(provider);

			expect(createDataConnection).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ provider, config: defaults }),
			);
		},
	);

	it("uses githubLogin from a dedicated GitHub sign-in", async () => {
		seedWorkflowGrant({ githubLogin: "dedicated-account" });

		await link("GITHUB");

		expect(createDataConnection).toHaveBeenCalledWith(
			expect.objectContaining({
				config: expect.objectContaining({ owner: "dedicated-account" }),
			}),
		);
	});

	it.each([{}, { login: " ", githubLogin: "" }])(
		"refuses default GitHub creation without a known login (%j)",
		async (settings) => {
			seedWorkflowGrant(settings);
			await expect(link("GITHUB")).rejects.toMatchObject({
				code: "BAD_REQUEST",
			});
			expect(createDataConnection).not.toHaveBeenCalled();
		},
	);

	it("accepts explicit config instead of defaults on create", async () => {
		seedWorkflowGrant({});
		await link("GITHUB", { owner: "selected-owner" });

		expect(createDataConnection).toHaveBeenCalledWith(
			expect.objectContaining({ config: { owner: "selected-owner" } }),
		);
	});

	it.each([undefined, {}, { labelIds: ["IMPORTANT"] }])(
		"relinks without resetting stored config when config is %j",
		async (config) => {
			const existing = {
				id: "conn-existing",
				provider: "GMAIL",
				config: { labelIds: ["STARRED"] },
			};
			vi.mocked(getDataConnectionByProvider).mockResolvedValue(
				existing as Awaited<
					ReturnType<typeof getDataConnectionByProvider>
				>,
			);

			await link("GMAIL", config);

			expect(updateDataConnection).toHaveBeenCalledExactlyOnceWith({
				id: existing.id,
				userId: "user-1",
				organizationId: "org-1",
				signIn: {
					boundWorkflowIntegrationId: "example-sign-in",
					boundProviderAccountId: "123",
				},
				expectedSignInId: null,
				data: {
					name: "Example connection",
					status: "CONNECTED",
					lastSyncError: null,
					...(config !== undefined && { config }),
				},
			});
			expect(createDataConnection).not.toHaveBeenCalled();
		},
	);
});
