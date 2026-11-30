import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	assertDataConnectionOwner,
	resolveDataConnectionSignIn,
} from "../data-connection-sign-in";

const mocks = vi.hoisted(() => ({
	findUnique: vi.fn(),
	member: vi.fn(),
	updateMany: vi.fn(),
	lock: vi.fn(),
	client: vi.fn(),
	exchange: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	db: {
		workflowIntegration: {
			findUnique: mocks.findUnique,
			updateMany: mocks.updateMany,
		},
		member: { findUnique: mocks.member },
	},
}));
vi.mock("@repo/database/prisma/queries/lib/refresh-lock", () => ({
	withRefreshLock: mocks.lock,
}));
vi.mock("@repo/utils", async (original) => ({
	...(await original<typeof import("@repo/utils")>()),
	decryptApiKey: (value: string) => value,
	encryptApiKey: (value: string) => value,
}));
vi.mock("../github", () => ({
	resolveGitHubRefreshClient: mocks.client,
	exchangeGitHubRefreshToken: mocks.exchange,
}));

const connection = {
	id: "example-connection",
	organizationId: "example-org",
	provider: "GITHUB",
	boundWorkflowIntegrationId: "example-sign-in",
	boundProviderAccountId: "123",
};

const signIn = {
	id: "example-sign-in",
	organizationId: "example-org",
	userId: "example-owner",
	provider: "GITHUB",
	workflowId: null,
	isActive: true,
	name: "GitHub: example",
	settings: { githubUserId: 123 },
	credentials: JSON.stringify({ access_token: "example-access-token" }),
	updatedAt: new Date(),
};

beforeEach(() => {
	vi.resetAllMocks();
	mocks.findUnique.mockResolvedValue(signIn);
	mocks.member.mockResolvedValue({ organization: { deletedAt: null } });
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

describe("bound data connection sign-ins", () => {
	it.each([
		["missing row", null, "MISSING_SIGN_IN"],
		[
			"other organization",
			{ organizationId: "other-org" },
			"MISSING_SIGN_IN",
		],
		["other provider", { provider: "GMAIL" }, "PROVIDER_MISMATCH"],
		[
			"workflow-level",
			{ workflowId: "example-workflow" },
			"MISSING_SIGN_IN",
		],
		["inactive", { isActive: false }, "NEEDS_RECONNECT"],
		["OAuth app", { name: "GITHUB_OAUTH_APP" }, "MISSING_SIGN_IN"],
		[
			"changed account",
			{ settings: { githubUserId: 456 } },
			"ACCOUNT_CHANGED",
		],
		["missing account", { settings: {} }, "ACCOUNT_CHANGED"],
		["missing token", { credentials: "{}" }, "NEEDS_RECONNECT"],
		[
			"blank token",
			{ credentials: '{"access_token":" "}' },
			"NEEDS_RECONNECT",
		],
		[
			"expired token",
			{
				credentials:
					'{"access_token":"old","expires_in":60,"token_obtained_at":"2020-01-01"}',
			},
			"NEEDS_RECONNECT",
		],
	] as const)(
		"refuses %s before an exchange",
		async (_name, override, code) => {
			mocks.findUnique.mockResolvedValue(
				override && { ...signIn, ...override },
			);
			await expect(
				resolveDataConnectionSignIn(connection, signIn.userId),
			).rejects.toMatchObject({ code });
			expect(mocks.findUnique).toHaveBeenCalledWith(
				expect.objectContaining({
					where: { id: connection.boundWorkflowIntegrationId },
				}),
			);
			expect(mocks.exchange).not.toHaveBeenCalled();
		},
	);

	it.each([
		[{ boundWorkflowIntegrationId: null }, "MISSING_SIGN_IN"],
		[{ organizationId: null }, "MISSING_SIGN_IN"],
		[{ boundProviderAccountId: null }, "ACCOUNT_CHANGED"],
	] as const)("refuses an incomplete binding %j", async (override, code) => {
		await expect(
			resolveDataConnectionSignIn(
				{ ...connection, ...override },
				signIn.userId,
			),
		).rejects.toMatchObject({ code });
		if (
			"boundWorkflowIntegrationId" in override ||
			"organizationId" in override
		) {
			expect(mocks.findUnique).not.toHaveBeenCalled();
		}
		expect(mocks.exchange).not.toHaveBeenCalled();
	});

	it("refuses a sign-in from a deleted organization before exchange", async () => {
		mocks.member.mockResolvedValue({
			organization: { deletedAt: new Date() },
		});
		await expect(
			resolveDataConnectionSignIn(connection, signIn.userId),
		).rejects.toMatchObject({ code: "OWNER_NOT_MEMBER" });
		expect(mocks.exchange).not.toHaveBeenCalled();
	});

	it.each(["NOTION", "SLACK"])(
		"does not refresh an expired %s token",
		async (provider) => {
			mocks.findUnique.mockResolvedValue({
				...signIn,
				provider,
				settings: { oderId: "123" },
				credentials:
					'{"access_token":"old","refresh_token":"unused","expires_in":10,"token_obtained_at":"2020-01-01"}',
			});
			await expect(
				resolveDataConnectionSignIn({ ...connection, provider }),
			).rejects.toMatchObject({ code: "NEEDS_RECONNECT" });
			expect(mocks.lock).not.toHaveBeenCalled();
			expect(mocks.exchange).not.toHaveBeenCalled();
		},
	);

	it("checks membership of the saved owner even when another member is using a shared sign-in", async () => {
		mocks.findUnique.mockResolvedValue({
			...signIn,
			provider: "NOTION",
			settings: { oderId: "123" },
		});
		mocks.member.mockImplementation(async ({ where }) =>
			where.organizationId_userId.userId === "example-manager"
				? { organization: { deletedAt: null } }
				: null,
		);
		await expect(
			resolveDataConnectionSignIn(
				{ ...connection, provider: "NOTION" },
				"example-manager",
			),
		).rejects.toMatchObject({ code: "OWNER_NOT_MEMBER" });
		expect(mocks.member).toHaveBeenCalledWith(
			expect.objectContaining({
				where: {
					organizationId_userId: {
						organizationId: connection.organizationId,
						userId: signIn.userId,
					},
				},
			}),
		);
		expect(mocks.exchange).not.toHaveBeenCalled();
	});

	it("refuses a removed owner before an exchange", async () => {
		mocks.member.mockResolvedValue(null);
		await expect(
			resolveDataConnectionSignIn(connection, signIn.userId),
		).rejects.toMatchObject({
			code: "OWNER_NOT_MEMBER",
		});
		expect(mocks.exchange).not.toHaveBeenCalled();
	});

	it("serializes independent requests with an exact-row lock and a conditional write", async () => {
		let row = {
			...signIn,
			credentials: JSON.stringify({
				access_token: "expired",
				refresh_token: "example-refresh",
				expires_in: 60,
				token_obtained_at: "2020-01-01",
			}),
		};
		mocks.findUnique.mockImplementation(async () => row);
		mocks.updateMany.mockImplementation(async ({ where, data }) => {
			expect(where).toMatchObject({
				id: row.id,
				credentials: row.credentials,
				updatedAt: row.updatedAt,
			});
			row = { ...row, ...data };
			return { count: 1 };
		});
		mocks.client.mockResolvedValue({
			clientId: "example-client",
			clientSecret: "example-secret",
		});
		const tx = {
			workflowIntegration: {
				findUnique: mocks.findUnique,
				updateMany: mocks.updateMany,
			},
			member: { findUnique: mocks.member },
		};
		let lockQueue = Promise.resolve();
		let locked = false;
		mocks.lock.mockImplementation((key, fn) => {
			expect(key).toBe("wfint:example-sign-in");
			const attempt = lockQueue.then(async () => {
				locked = true;
				try {
					return await fn(tx, vi.fn());
				} finally {
					locked = false;
				}
			});
			lockQueue = attempt.then(() => {});
			return attempt;
		});
		mocks.exchange.mockImplementation(async () => {
			expect(locked).toBe(true);
			return {
				ok: true,
				accessToken: "example-fresh-token",
				refreshToken: "example-rotated-token",
				expiresAt: new Date(Date.now() + 3_600_000),
				scope: null,
			};
		});
		await expect(
			Promise.all([
				resolveDataConnectionSignIn(connection, signIn.userId),
				resolveDataConnectionSignIn(connection, signIn.userId),
			]),
		).resolves.toEqual(["example-fresh-token", "example-fresh-token"]);
		expect(mocks.exchange).toHaveBeenCalledTimes(1);
		expect(mocks.updateMany).toHaveBeenCalledTimes(1);
	});

	it.each(["GITHUB", "GMAIL", "GOOGLE_DRIVE", "MICROSOFT_365", "TEAMS"])(
		"requires the bound owner for %s",
		async (provider) => {
			mocks.findUnique.mockResolvedValue({
				...signIn,
				provider:
					provider === "MICROSOFT_365" || provider === "TEAMS"
						? "MICROSOFT_GRAPH"
						: provider,
				settings: { oderId: "123" },
			});
			await expect(
				assertDataConnectionOwner(
					{ ...connection, provider },
					"other-manager",
				),
			).rejects.toMatchObject({ code: "OWNER_REQUIRED" });
			await expect(
				assertDataConnectionOwner(
					{ ...connection, provider },
					signIn.userId,
				),
			).resolves.toBeUndefined();
			expect(mocks.findUnique).toHaveBeenLastCalledWith(
				expect.objectContaining({
					select: expect.objectContaining({
						credentials: false,
						updatedAt: false,
					}),
				}),
			);
		},
	);
});

describe("refreshing a bound sign-in", () => {
	function seedExpired(provider: string, clientId: string) {
		mocks.findUnique.mockResolvedValue({
			...signIn,
			provider,
			settings: { oderId: "123" },
			credentials: JSON.stringify({
				access_token: "example-expired",
				refresh_token: "example-refresh",
				expires_in: 60,
				token_obtained_at: "2020-01-01",
				client_id: clientId,
			}),
		});
		mocks.client.mockResolvedValue({
			clientId,
			clientSecret: "example-secret",
		});
		mocks.updateMany.mockResolvedValue({ count: 1 });
		mocks.lock.mockImplementation(async (key, run) => {
			expect(key).toBe("wfint:example-sign-in");
			return run(
				{
					workflowIntegration: {
						findUnique: mocks.findUnique,
						updateMany: mocks.updateMany,
					},
					member: { findUnique: mocks.member },
				},
				vi.fn(),
			);
		});
	}

	it.each([
		["GMAIL", "GMAIL", "GOOGLE", "https://oauth2.googleapis.com/token"],
		[
			"GOOGLE_DRIVE",
			"GOOGLE_DRIVE",
			"GOOGLE",
			"https://oauth2.googleapis.com/token",
		],
		[
			"TEAMS",
			"MICROSOFT_GRAPH",
			"MICROSOFT_GRAPH",
			"https://login.microsoftonline.com/common/oauth2/v2.0/token",
		],
		[
			"MICROSOFT_365",
			"MICROSOFT_GRAPH",
			"MICROSOFT_GRAPH",
			"https://login.microsoftonline.com/common/oauth2/v2.0/token",
		],
	])(
		"refreshes %s on its exact %s row with the provider exchange",
		async (provider, rowProvider, clientPrefix, endpoint) => {
			const clientId = "example-client";
			seedExpired(rowProvider, clientId);
			vi.stubEnv(`${clientPrefix}_CLIENT_ID`, clientId);
			vi.stubEnv(`${clientPrefix}_CLIENT_SECRET`, "example-secret");
			const request = vi.fn(async () =>
				Response.json({
					access_token: "example-new-token",
					expires_in: 3600,
				}),
			);
			vi.stubGlobal("fetch", request);

			await expect(
				resolveDataConnectionSignIn(
					{ ...connection, provider },
					signIn.userId,
				),
			).resolves.toBe("example-new-token");
			expect(request).toHaveBeenCalledExactlyOnceWith(
				endpoint,
				expect.objectContaining({
					body: expect.any(URLSearchParams),
					signal: expect.any(AbortSignal),
				}),
			);
			expect(mocks.findUnique).toHaveBeenCalledTimes(2);
			expect(mocks.updateMany).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					where: expect.objectContaining({
						id: signIn.id,
						provider: rowProvider,
						workflowId: null,
					}),
					data: expect.objectContaining({
						credentials: expect.stringContaining(
							'"refresh_token":"example-refresh"',
						),
					}),
				}),
			);
		},
	);

	it("refuses an expired grant when its issuer is unavailable", async () => {
		seedExpired("GITHUB", "example-client");
		mocks.client.mockResolvedValue(null);
		await expect(
			resolveDataConnectionSignIn(connection, signIn.userId),
		).rejects.toMatchObject({ code: "NEEDS_RECONNECT" });
		expect(mocks.exchange).not.toHaveBeenCalled();
	});

	it("does not redeem with a client obtained before an issuer change", async () => {
		seedExpired("GITHUB", "example-client");
		mocks.findUnique
			.mockResolvedValueOnce({
				...signIn,
				credentials:
					'{"access_token":"old","refresh_token":"example-refresh","client_id":"example-client"}',
			})
			.mockResolvedValueOnce({
				...signIn,
				credentials:
					'{"access_token":"old","refresh_token":"other-refresh","client_id":"other-client"}',
			});
		await expect(
			resolveDataConnectionSignIn(connection, signIn.userId),
		).rejects.toMatchObject({ code: "TRANSIENT" });
		expect(mocks.exchange).not.toHaveBeenCalled();
	});

	it("does not store or return an already expired refresh response", async () => {
		seedExpired("GMAIL", "example-client");
		vi.stubEnv("GOOGLE_CLIENT_ID", "example-client");
		vi.stubEnv("GOOGLE_CLIENT_SECRET", "example-secret");
		vi.stubGlobal(
			"fetch",
			vi.fn(async () =>
				Response.json({
					access_token: "example-expired",
					expires_in: -1,
				}),
			),
		);
		await expect(
			resolveDataConnectionSignIn(
				{ ...connection, provider: "GMAIL" },
				signIn.userId,
			),
		).rejects.toMatchObject({ code: "TRANSIENT" });
		expect(mocks.updateMany).not.toHaveBeenCalled();
	});

	it.each([
		["rejected", "NEEDS_RECONNECT"],
		["unavailable", "TRANSIENT"],
	])(
		"returns a structured reason for a %s GitHub exchange",
		async (reason, code) => {
			seedExpired("GITHUB", "example-client");
			mocks.exchange.mockResolvedValue({ ok: false, reason });
			await expect(
				resolveDataConnectionSignIn(connection, signIn.userId),
			).rejects.toMatchObject({ code });
			expect(mocks.updateMany).not.toHaveBeenCalled();
		},
	);

	it("never serves the refreshed token when a concurrent sign-in wins the compare-and-swap", async () => {
		seedExpired("GITHUB", "example-client");
		mocks.exchange.mockResolvedValue({
			ok: true,
			accessToken: "example-new-token",
			refreshToken: null,
			expiresAt: new Date(Date.now() + 3600_000),
			scope: null,
		});
		mocks.updateMany.mockResolvedValue({ count: 0 });
		await expect(
			resolveDataConnectionSignIn(connection, signIn.userId),
		).rejects.toMatchObject({ code: "TRANSIENT" });
	});

	it("rechecks the provider account inside the lock before exchange", async () => {
		seedExpired("GITHUB", "example-client");
		mocks.findUnique
			.mockResolvedValueOnce({
				...signIn,
				credentials:
					'{"access_token":"old","refresh_token":"example-refresh"}',
			})
			.mockResolvedValueOnce({
				...signIn,
				settings: { githubUserId: 456 },
			});
		await expect(
			resolveDataConnectionSignIn(connection, signIn.userId),
		).rejects.toMatchObject({ code: "ACCOUNT_CHANGED" });
		expect(mocks.exchange).not.toHaveBeenCalled();
	});

	it.each([
		[{ error: "invalid_grant" }, 400, "NEEDS_RECONNECT"],
		[{ error: "temporarily_unavailable" }, 503, "TRANSIENT"],
	])(
		"classifies Google exchange failure %j without returning the old token",
		async (body, status, code) => {
			seedExpired("GMAIL", "example-client");
			vi.stubEnv("GOOGLE_CLIENT_ID", "example-client");
			vi.stubEnv("GOOGLE_CLIENT_SECRET", "example-secret");
			vi.stubGlobal(
				"fetch",
				vi.fn(async () => Response.json(body, { status })),
			);
			await expect(
				resolveDataConnectionSignIn(
					{ ...connection, provider: "GMAIL" },
					signIn.userId,
				),
			).rejects.toMatchObject({ code });
			expect(mocks.updateMany).not.toHaveBeenCalled();
		},
	);
});
