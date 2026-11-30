/**
 * `integrations.oauth` for Dropbox — each member's sign-in writes their own
 * `WorkflowIntegration(DROPBOX)`, and a folder-picker sign-in leaves the
 * organization's knowledge-connector `DataConnection` alone.
 *
 * The knowledge connector's `DataConnection` is one row per organization
 * (`getDataConnectionByProvider` filters by organization only), so a callback
 * that upserts it on every sign-in lets any member who connects from a folder
 * picker re-point the organization's connector at their own drive. A start
 * with the `document-folders` purpose signs that purpose into the state, and
 * the callback then writes the person's workflow integration only.
 *
 * Workflow integrations live in the in-memory store that applies the real
 * `where` clauses, with a `DROPBOX_OAUTH_APP` row seeded first so a selector
 * that does not exclude it would find it. Data connections live in a small
 * store keyed the way the real query keys them. The real state codec, nonce
 * store, callback guard and provider mapping run.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type DataConnectionRow = {
	id: string;
	userId: string;
	organizationId: string | null;
	provider: string;
	name: string;
	accessToken?: string | null;
	status?: string;
};

const {
	store,
	dataConnections,
	mockExchangeCodeForTokens,
	mockGetUserInfo,
	mockGetOrganizationMembership,
	mockResolveOrganizationIdForCaller,
	mockGenerateAuthorizationUrl,
	authorizeCalls,
} = await vi.hoisted(async () => {
	process.env.ENCRYPTION_KEY = "test-encryption-key-for-oauth-state";
	const { createWorkflowIntegrationStore } = await import(
		"./workflow-integration-store"
	);
	return {
		store: createWorkflowIntegrationStore(),
		dataConnections: [] as DataConnectionRow[],
		mockExchangeCodeForTokens: vi.fn(),
		mockGetUserInfo: vi.fn(),
		mockGetOrganizationMembership: vi.fn(),
		mockResolveOrganizationIdForCaller: vi.fn(),
		mockGenerateAuthorizationUrl: vi.fn(),
		authorizeCalls: [] as unknown[][],
	};
});

vi.mock("@repo/database", () => {
	let nextId = 1;
	return {
		db: {
			workflowIntegration: store.delegate,
			dataConnection: {
				updateMany: vi.fn(
					async ({
						where,
						data,
					}: {
						where: Partial<DataConnectionRow>;
						data: Partial<DataConnectionRow>;
					}) => {
						const hit = dataConnections.filter(
							(row) =>
								row.userId === where.userId &&
								row.provider === where.provider &&
								row.organizationId === where.organizationId,
						);
						for (const row of hit) {
							Object.assign(row, data);
						}
						return { count: hit.length };
					},
				),
			},
		},
		// Organization context: one row per provider and organization.
		getDataConnectionByProvider: async ({
			provider,
			organizationId,
		}: {
			provider: string;
			organizationId: string | null;
		}) =>
			dataConnections.find(
				(row) =>
					row.provider === provider &&
					row.organizationId === organizationId,
			) ?? null,
		createDataConnection: async (data: Omit<DataConnectionRow, "id">) => {
			const row = { id: `dc-${nextId++}`, ...data };
			dataConnections.push(row);
			return row;
		},
		updateDataConnection: async ({
			id,
			data,
		}: {
			id: string;
			data: Partial<DataConnectionRow>;
		}) => {
			const row = dataConnections.find(
				(candidate) => candidate.id === id,
			);
			if (!row) {
				throw new Error(`data connection ${id} missing`);
			}
			Object.assign(row, data);
			return row;
		},
		getOrganizationMembership: mockGetOrganizationMembership,
	};
});

vi.mock("@repo/logs", () => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@repo/temporal", () => ({
	triggerOAuthServerIngestion: vi.fn().mockResolvedValue(undefined),
	triggerOAuthToolIngestion: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@repo/utils", async (importOriginal) => ({
	...(await importOriginal<object>()),
	encryptApiKey: (v: string) => `enc_${v}`,
	decryptApiKey: (v: string) => v.replace(/^enc_/, ""),
}));

vi.mock("../../../../lib/redis-client", () => ({
	getRedisClient: () => null,
}));

// The real provider table and workflow-provider mapping; only the network
// (code exchange, user info) and the client-credential lookup are stubbed.
vi.mock("../../lib/oauth-providers", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../../lib/oauth-providers")>();
	return {
		...actual,
		exchangeCodeForTokens: mockExchangeCodeForTokens,
		generateAuthorizationUrl: mockGenerateAuthorizationUrl,
		getOAuthCredentialsWithDb: async () => ({
			clientId: "client-id",
			clientSecret: "client-secret",
		}),
		getOAuthProvider: (type: string) => {
			const provider = actual.getOAuthProvider(
				type as Parameters<typeof actual.getOAuthProvider>[0],
			);
			return provider
				? { ...provider, getUserInfo: mockGetUserInfo }
				: null;
		},
	};
});

vi.mock("../../../../orpc/procedures", () => {
	const chain: Record<string, unknown> = {};
	Object.assign(chain, {
		use: () => chain,
		route: () => chain,
		input: () => chain,
		output: () => chain,
		handler: (fn: unknown) => ({ handler: fn }),
	});
	return {
		tenantProtectedProcedure: chain,
		protectedProcedure: chain,
		publicProcedure: chain,
		requirePermission: () => ({}),
		requireInputOrgPermission: () => ({}),
		requireOrganizationMembership: vi.fn(),
		authorizeInputOrganization: async (
			permission: string,
			orgId: string | null | undefined,
			ctx: { session?: { activeOrganizationId?: string | null } },
			opts?: { requireOrganization?: boolean },
		) => {
			authorizeCalls.push([permission, orgId, opts]);
			return orgId ?? ctx.session?.activeOrganizationId ?? undefined;
		},
		resolveOrganizationId: vi.fn(),
		resolveOrganizationIdForCaller: mockResolveOrganizationIdForCaller,
		Permissions: {
			INTEGRATION_USE: "integration:use",
			INTEGRATION_READ: "integration:read",
			INTEGRATION_DISCONNECT: "integration:disconnect",
			MCP_CONNECT: "mcp:connect",
		},
	};
});

import {
	decodeOAuthState,
	encodeOAuthState,
	type OAuthStartPurpose,
} from "../../lib/oauth-state";
import { __resetInMemoryOAuthStateStoreForTests } from "../../lib/oauth-state-store";
import {
	genericOAuthProcedures,
	oauthStartInputSchema,
} from "../../procedures/oauth";

type Context = {
	user: { id: string };
	session: { id: string; activeOrganizationId: string | null };
};
type Handler<I, O> = {
	handler: (args: { input: I; context: Context }) => Promise<O>;
};

const callback = genericOAuthProcedures.callback as unknown as Handler<
	{ code: string; state: string },
	{ success: boolean; message: string }
>;
const start = genericOAuthProcedures.start as unknown as Handler<
	{
		provider: string;
		redirectUri: string;
		organizationId: string;
		purpose?: string;
	},
	{ authorizationUrl: string }
>;
const status = genericOAuthProcedures.status as unknown as Handler<
	{ provider: string; organizationId: string },
	{ connected: boolean; login?: string }
>;
const disconnect = genericOAuthProcedures.disconnect as unknown as Handler<
	{ provider: string; organizationId: string },
	{ success: boolean }
>;

const ORG = "example-org";
const MEMBER_A = "user-a";
const MEMBER_B = "user-b";
const REDIRECT_URI = "https://app.example.com/api/integrations/oauth/callback";

const contextFor = (userId: string): Context => ({
	user: { id: userId },
	session: { id: `session-${userId}`, activeOrganizationId: ORG },
});

const appCredentials = () =>
	`enc_${JSON.stringify({
		client_id: "client-id",
		client_secret: "client-secret",
	})}`;

function seedAppRow(provider: string) {
	store.rows.push({
		id: "app-row",
		userId: MEMBER_A,
		organizationId: ORG,
		provider,
		name: `${provider}_OAUTH_APP`,
		workflowId: null,
		isActive: true,
		credentials: appCredentials(),
	});
}

function connectionRows(provider: string) {
	return store.rows.filter(
		(row) =>
			row.provider === provider && row.name !== `${provider}_OAUTH_APP`,
	);
}

function accessTokenOf(credentials: string | null): unknown {
	return JSON.parse((credentials ?? "").replace(/^enc_/, "")).access_token;
}

/** Finish a sign-in as `userId`, whose provider account and token are named after them. */
async function signIn(
	userId: string,
	provider: string,
	options: { token?: string; purpose?: OAuthStartPurpose } = {},
) {
	const token = options.token ?? `${userId}-token`;
	mockExchangeCodeForTokens.mockResolvedValueOnce({
		access_token: token,
		token_type: "bearer",
		scope: "files.content.read",
		refresh_token: `${token}-refresh`,
		expires_in: 14_400,
	});
	mockGetUserInfo.mockResolvedValueOnce({
		id: `${userId}-account`,
		login: `${userId}@example.com`,
		name: userId,
		email: `${userId}@example.com`,
		avatarUrl: null,
	});
	return callback.handler({
		input: {
			code: "code",
			state: encodeOAuthState({
				userId,
				organizationId: ORG,
				provider,
				redirectUri: REDIRECT_URI,
				purpose: options.purpose,
			}),
		},
		context: contextFor(userId),
	});
}

function seedDropboxDataConnection() {
	dataConnections.push({
		id: "existing-dropbox",
		userId: MEMBER_A,
		organizationId: ORG,
		provider: "DROPBOX",
		name: "Shared Dropbox",
		accessToken: "user-a-token",
		status: "CONNECTED",
	});
}

beforeEach(() => {
	store.reset();
	dataConnections.length = 0;
	authorizeCalls.length = 0;
	__resetInMemoryOAuthStateStoreForTests();
	mockExchangeCodeForTokens.mockReset();
	mockGetUserInfo.mockReset();
	mockGenerateAuthorizationUrl.mockReset();
	mockResolveOrganizationIdForCaller.mockReset();
	mockGetOrganizationMembership.mockImplementation(
		async (organizationId: string) =>
			organizationId === ORG
				? { organization: { id: ORG }, role: "member" }
				: null,
	);
});

describe("integrations.oauth.callback — Dropbox workflow integration", () => {
	it("creates member A's own integration without writing a data connection", async () => {
		await expect(signIn(MEMBER_A, "DROPBOX")).resolves.toMatchObject({
			success: true,
		});

		const rows = connectionRows("DROPBOX");
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			userId: MEMBER_A,
			organizationId: ORG,
			provider: "DROPBOX",
			isActive: true,
		});
		expect(accessTokenOf(rows[0]?.credentials ?? null)).toBe(
			"user-a-token",
		);
		// The issuing client, so a refresh uses the same one; never its secret.
		const stored = JSON.parse(
			(rows[0]?.credentials ?? "").replace(/^enc_/, ""),
		);
		expect(stored.client_id).toBe("client-id");
		expect(stored).not.toHaveProperty("client_secret");
		expect(dataConnections).toEqual([]);
	});

	it("gives member B a second row and leaves A's row and credentials unchanged", async () => {
		await signIn(MEMBER_A, "DROPBOX");
		const rowA = { ...connectionRows("DROPBOX")[0] };

		await expect(signIn(MEMBER_B, "DROPBOX")).resolves.toMatchObject({
			success: true,
		});

		const rows = connectionRows("DROPBOX");
		expect(rows).toHaveLength(2);
		expect(store.row(rowA.id as string)).toMatchObject({
			userId: MEMBER_A,
			name: rowA.name,
			credentials: rowA.credentials,
		});
		const rowB = rows.find((row) => row.userId === MEMBER_B);
		expect(rowB?.organizationId).toBe(ORG);
		expect(accessTokenOf(rowB?.credentials ?? null)).toBe("user-b-token");
	});

	it("updates member A's row in place on a second sign-in", async () => {
		await signIn(MEMBER_A, "DROPBOX", { token: "first" });
		const rowId = connectionRows("DROPBOX")[0]?.id as string;

		await signIn(MEMBER_A, "DROPBOX", { token: "second" });

		const rows = connectionRows("DROPBOX");
		expect(rows).toHaveLength(1);
		expect(rows[0]?.id).toBe(rowId);
		expect(accessTokenOf(rows[0]?.credentials ?? null)).toBe("second");
	});

	it("neither matches nor overwrites the DROPBOX_OAUTH_APP row", async () => {
		seedAppRow("DROPBOX");

		await signIn(MEMBER_A, "DROPBOX");

		expect(store.row("app-row")).toMatchObject({
			name: "DROPBOX_OAUTH_APP",
			isActive: true,
			credentials: appCredentials(),
		});
		const rows = connectionRows("DROPBOX");
		expect(rows).toHaveLength(1);
		expect(rows[0]?.id).not.toBe("app-row");
	});
});

describe("integrations.oauth.callback — document-folders purpose", () => {
	it("leaves the organization's existing Dropbox data connection unchanged when member B signs in from a folder picker", async () => {
		seedDropboxDataConnection();
		const before = dataConnections.map((row) => ({ ...row }));

		await expect(
			signIn(MEMBER_B, "DROPBOX", { purpose: "document-folders" }),
		).resolves.toMatchObject({ success: true });

		expect(dataConnections).toEqual(before);
		expect(dataConnections[0]).toMatchObject({
			userId: MEMBER_A,
			accessToken: "user-a-token",
		});
		const rowB = connectionRows("DROPBOX").find(
			(row) => row.userId === MEMBER_B,
		);
		expect(accessTokenOf(rowB?.credentials ?? null)).toBe("user-b-token");
	});

	it.each([
		["GOOGLE_DRIVE", "GOOGLE_DRIVE"],
		["MICROSOFT_GRAPH", "MICROSOFT_GRAPH"],
	])(
		"skips the %s data connection with the purpose and still writes the integration",
		async (provider, workflowProvider) => {
			await signIn(MEMBER_B, provider, { purpose: "document-folders" });

			expect(dataConnections).toEqual([]);
			expect(connectionRows(workflowProvider)).toEqual([
				expect.objectContaining({
					userId: MEMBER_B,
					organizationId: ORG,
				}),
			]);
		},
	);
});

describe("integrations.oauth.start — purpose", () => {
	it("refuses an unknown purpose", () => {
		const base = {
			provider: "DROPBOX",
			redirectUri: REDIRECT_URI,
			organizationId: ORG,
		};
		expect(
			oauthStartInputSchema.safeParse({ ...base, purpose: "knowledge" })
				.success,
		).toBe(false);
		expect(
			oauthStartInputSchema.safeParse({
				...base,
				purpose: "document-folders",
			}).success,
		).toBe(true);
		expect(oauthStartInputSchema.safeParse(base).success).toBe(true);
	});

	it.each([
		["document-folders", "document-folders"],
		[undefined, undefined],
	] as const)(
		"signs purpose %s into the state",
		async (purpose, expected) => {
			mockResolveOrganizationIdForCaller.mockResolvedValue(ORG);
			mockGenerateAuthorizationUrl.mockReturnValue(
				"https://www.dropbox.com/oauth2/authorize?state=x",
			);

			await start.handler({
				input: {
					provider: "DROPBOX",
					redirectUri: REDIRECT_URI,
					organizationId: ORG,
					...(purpose ? { purpose } : {}),
				},
				context: contextFor(MEMBER_A),
			});

			const signed = decodeOAuthState(
				mockGenerateAuthorizationUrl.mock.calls[0]?.[3] as string,
			);
			expect(signed).toMatchObject({
				provider: "DROPBOX",
				userId: MEMBER_A,
			});
			expect(signed?.purpose).toBe(expected);
		},
	);
});

describe("integrations.oauth status and disconnect — Dropbox", () => {
	it("reports a member's own Dropbox integration and not another member's", async () => {
		await signIn(MEMBER_A, "DROPBOX");

		await expect(
			status.handler({
				input: { provider: "DROPBOX", organizationId: ORG },
				context: contextFor(MEMBER_A),
			}),
		).resolves.toMatchObject({
			connected: true,
			login: "user-a@example.com",
		});
		await expect(
			status.handler({
				input: { provider: "DROPBOX", organizationId: ORG },
				context: contextFor(MEMBER_B),
			}),
		).resolves.toMatchObject({ connected: false });
	});

	it("deactivates only the caller's integration, behind INTEGRATION_DISCONNECT", async () => {
		seedAppRow("DROPBOX");
		await signIn(MEMBER_A, "DROPBOX");
		await signIn(MEMBER_B, "DROPBOX");
		seedDropboxDataConnection();

		await expect(
			disconnect.handler({
				input: { provider: "DROPBOX", organizationId: ORG },
				context: contextFor(MEMBER_A),
			}),
		).resolves.toEqual({ success: true });

		expect(authorizeCalls).toContainEqual([
			"integration:disconnect",
			ORG,
			expect.objectContaining({ requireOrganization: true }),
		]);
		const rows = connectionRows("DROPBOX");
		expect(rows.find((row) => row.userId === MEMBER_A)?.isActive).toBe(
			false,
		);
		expect(rows.find((row) => row.userId === MEMBER_B)?.isActive).toBe(
			true,
		);
		expect(store.row("app-row")).toMatchObject({
			isActive: true,
			credentials: appCredentials(),
		});
		// As for Google: the caller's own Dropbox data connection in the
		// organization is marked expired with it.
		expect(dataConnections).toEqual([
			expect.objectContaining({
				userId: MEMBER_A,
				provider: "DROPBOX",
				status: "EXPIRED",
			}),
		]);
	});
});
