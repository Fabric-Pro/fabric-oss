import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// db is mocked structurally — only the methods the helper uses.
vi.mock("@repo/database", () => ({
	db: {
		workflowIntegration: {
			findFirst: vi.fn(),
			updateMany: vi.fn(),
		},
	},
}));

// Decrypt returns what the test queued for each ciphertext; encrypt tags its
// input so a test can read back what was stored.
const state = vi.hoisted(() => ({
	decrypted: {} as Record<string, string>,
}));
vi.mock("@repo/utils", () => ({
	decryptApiKey: vi.fn((value: string) => {
		const plain = state.decrypted[value];
		if (plain === undefined) {
			throw new Error("bad ciphertext");
		}
		return plain;
	}),
	encryptApiKey: vi.fn((s: string) => `enc:${s}`),
}));

import { db } from "@repo/database";
import { DROPBOX_REQUEST_TIMEOUT_MS } from "../request-timeout";
import {
	DropboxNotConnectedError,
	DropboxTokenExpiredError,
	getDropboxAccessToken,
	isDropboxNotConnectedError,
} from "../token";

const findFirst = db.workflowIntegration.findFirst as ReturnType<typeof vi.fn>;
const updateMany = db.workflowIntegration.updateMany as ReturnType<
	typeof vi.fn
>;
const fetchMock = vi.fn();

const ROW_CIPHERTEXT = "encrypted-row";
const input = { userId: "u1", organizationId: "org1", connectionId: "i1" };

function storeCreds(overrides: Record<string, unknown> = {}) {
	state.decrypted[ROW_CIPHERTEXT] = JSON.stringify({
		access_token: "valid-token",
		token_type: "bearer",
		refresh_token: "refresh-token",
		scope: "account_info.read files.metadata.read files.content.read",
		token_obtained_at: new Date().toISOString(),
		expires_in: 14_400,
		...overrides,
	});
}

const expired = {
	token_obtained_at: new Date(Date.now() - 20_000_000).toISOString(),
	expires_in: 14_400,
};

function row() {
	return { id: "i1", credentials: ROW_CIPHERTEXT, settings: {} };
}

function tokenAnswer(status: number, body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function appRow(ciphertext: string, clientId: string) {
	state.decrypted[ciphertext] = JSON.stringify({
		client_id: clientId,
		client_secret: `${clientId}-secret`,
	});
	return { credentials: ciphertext };
}

beforeEach(() => {
	state.decrypted = {};
	findFirst.mockReset();
	updateMany.mockReset();
	updateMany.mockResolvedValue({ count: 1 });
	fetchMock.mockReset();
	vi.stubGlobal("fetch", fetchMock);
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(console, "warn").mockImplementation(() => {});
	process.env.DROPBOX_CLIENT_ID = "client-id";
	process.env.DROPBOX_CLIENT_SECRET = "client-secret";
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	delete process.env.DROPBOX_CLIENT_ID;
	delete process.env.DROPBOX_CLIENT_SECRET;
});

describe("getDropboxAccessToken", () => {
	it("returns the stored token without a refresh while it is valid for more than 60 s", async () => {
		storeCreds({
			token_obtained_at: new Date(Date.now() - 14_300_000).toISOString(),
		});
		findFirst.mockResolvedValue(row());
		await expect(getDropboxAccessToken(input)).resolves.toBe("valid-token");
		expect(fetchMock).not.toHaveBeenCalled();
		expect(updateMany).not.toHaveBeenCalled();
	});

	it("reads only the calling person's own Dropbox row, never the OAuth app's", async () => {
		storeCreds();
		findFirst.mockResolvedValue(row());
		await getDropboxAccessToken(input);
		expect(findFirst).toHaveBeenCalledWith({
			where: {
				id: "i1",
				userId: "u1",
				organizationId: "org1",
				provider: "DROPBOX",
				isActive: true,
				NOT: { name: "DROPBOX_OAUTH_APP" },
			},
		});
	});

	it("reads a personal row with organizationId null when no organization is given", async () => {
		storeCreds();
		findFirst.mockResolvedValue(row());
		await getDropboxAccessToken({
			userId: "u1",
			organizationId: undefined,
		});
		expect(findFirst).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({
					userId: "u1",
					organizationId: null,
				}),
			}),
		);
	});

	it.each([
		["a missing, inactive, another person's or OAuth-app row", null],
		[
			"a row without credentials",
			{ id: "i1", credentials: "", settings: {} },
		],
		[
			"a row whose credentials cannot be decrypted",
			{ id: "i1", credentials: "garbage", settings: {} },
		],
	])("throws the not-connected error for %s", async (_label, answer) => {
		findFirst.mockResolvedValue(answer);
		await expect(getDropboxAccessToken(input)).rejects.toBeInstanceOf(
			DropboxNotConnectedError,
		);
	});

	it("refreshes a token about to expire once, persisting the new token and expiry encrypted and keeping the refresh token", async () => {
		storeCreds({
			token_obtained_at: new Date(Date.now() - 14_370_000).toISOString(),
		});
		findFirst.mockResolvedValue(row());
		fetchMock.mockResolvedValue(
			tokenAnswer(200, {
				access_token: "fresh-token",
				token_type: "bearer",
				expires_in: 14_400,
			}),
		);

		await expect(getDropboxAccessToken(input)).resolves.toBe("fresh-token");

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(new URL(url).hostname).toBe("api.dropboxapi.com");
		expect(url).toBe("https://api.dropboxapi.com/oauth2/token");
		expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({
			client_id: "client-id",
			client_secret: "client-secret",
			refresh_token: "refresh-token",
			grant_type: "refresh_token",
		});

		expect(updateMany).toHaveBeenCalledTimes(1);
		const { where, data } = updateMany.mock.calls[0][0] as {
			where: Record<string, unknown>;
			data: { credentials: string; settings: { tokenExpiresAt: string } };
		};
		// Written only over the credentials that were read.
		expect(where).toEqual({ id: "i1", credentials: ROW_CIPHERTEXT });
		expect(data.credentials.startsWith("enc:")).toBe(true);
		expect(JSON.parse(data.credentials.slice("enc:".length))).toMatchObject(
			{
				access_token: "fresh-token",
				refresh_token: "refresh-token",
				scope: "account_info.read files.metadata.read files.content.read",
				expires_in: 14_400,
			},
		);
		expect(
			Date.parse(data.settings.tokenExpiresAt) - Date.now(),
		).toBeGreaterThan(14_000_000);
	});

	it("keeps a sign-in that rewrote the row between the read and the write, and uses the refreshed token once", async () => {
		storeCreds(expired);
		findFirst.mockResolvedValue(row());
		fetchMock.mockResolvedValue(
			tokenAnswer(200, {
				access_token: "fresh-token",
				expires_in: 14_400,
			}),
		);
		// The row no longer holds the ciphertext that was read.
		updateMany.mockResolvedValue({ count: 0 });

		await expect(getDropboxAccessToken(input)).resolves.toBe("fresh-token");
		expect(updateMany).toHaveBeenCalledTimes(1);
		expect(updateMany.mock.calls[0][0].where).toEqual({
			id: "i1",
			credentials: ROW_CIPHERTEXT,
		});
	});

	it("refreshes with the organization's own Dropbox OAuth app when the environment has none", async () => {
		delete process.env.DROPBOX_CLIENT_ID;
		delete process.env.DROPBOX_CLIENT_SECRET;
		storeCreds(expired);
		findFirst
			.mockResolvedValueOnce(row())
			.mockResolvedValueOnce(appRow("org-app", "org-client"));
		fetchMock.mockResolvedValue(
			tokenAnswer(200, {
				access_token: "fresh-token",
				expires_in: 14_400,
			}),
		);

		await expect(getDropboxAccessToken(input)).resolves.toBe("fresh-token");
		expect(findFirst.mock.calls[1][0]).toEqual({
			where: {
				organizationId: "org1",
				provider: "DROPBOX",
				name: "DROPBOX_OAUTH_APP",
				isActive: true,
			},
			select: { credentials: true },
		});
		const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(Object.fromEntries(init.body as URLSearchParams)).toMatchObject({
			client_id: "org-client",
			client_secret: "org-client-secret",
		});
	});

	it("falls back to the person's own Dropbox OAuth app after the organization's", async () => {
		delete process.env.DROPBOX_CLIENT_ID;
		delete process.env.DROPBOX_CLIENT_SECRET;
		storeCreds(expired);
		findFirst
			.mockResolvedValueOnce(row())
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce(appRow("own-app", "own-client"));
		fetchMock.mockResolvedValue(
			tokenAnswer(200, {
				access_token: "fresh-token",
				expires_in: 14_400,
			}),
		);

		await expect(getDropboxAccessToken(input)).resolves.toBe("fresh-token");
		expect(findFirst.mock.calls[2][0]).toEqual({
			where: {
				userId: "u1",
				organizationId: null,
				provider: "DROPBOX",
				name: "DROPBOX_OAUTH_APP",
				isActive: true,
			},
			select: { credentials: true },
		});
		const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(Object.fromEntries(init.body as URLSearchParams)).toMatchObject({
			client_id: "own-client",
		});
	});

	it("prefers the environment's client over any app row", async () => {
		storeCreds(expired);
		findFirst.mockResolvedValueOnce(row());
		fetchMock.mockResolvedValue(
			tokenAnswer(200, {
				access_token: "fresh-token",
				expires_in: 14_400,
			}),
		);
		await getDropboxAccessToken(input);
		// The connection read only: no app row was looked up.
		expect(findFirst).toHaveBeenCalledTimes(1);
	});

	it("refreshes with the app row that issued the grant even when the environment has a client", async () => {
		storeCreds({ ...expired, client_id: "org-client" });
		findFirst
			.mockResolvedValueOnce(row())
			.mockResolvedValueOnce(appRow("org-app", "org-client"));
		fetchMock.mockResolvedValue(
			tokenAnswer(200, {
				access_token: "fresh-token",
				expires_in: 14_400,
			}),
		);

		await expect(getDropboxAccessToken(input)).resolves.toBe("fresh-token");
		const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(Object.fromEntries(init.body as URLSearchParams)).toMatchObject({
			client_id: "org-client",
			client_secret: "org-client-secret",
		});
		// The issuing client is kept on the refreshed row.
		const stored = JSON.parse(
			(
				updateMany.mock.calls[0][0] as {
					data: { credentials: string };
				}
			).data.credentials.replace(/^enc:/, ""),
		);
		expect(stored.client_id).toBe("org-client");
	});

	it("treats a grant whose issuing client is no longer configured as expired, without a refresh", async () => {
		storeCreds({ ...expired, client_id: "retired-client" });
		findFirst
			.mockResolvedValueOnce(row())
			.mockResolvedValueOnce(appRow("org-app", "org-client"))
			.mockResolvedValueOnce(appRow("own-app", "own-client"));

		await expect(getDropboxAccessToken(input)).rejects.toBeInstanceOf(
			DropboxTokenExpiredError,
		);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	// Rollout order: the web tier issues grants with the env client, so a
	// worker that does not have the env pair yet cannot refresh them through
	// an organization row that holds a different client.
	it("treats an env-issued grant as expired on a worker without the env pair when the organization's app is a different client", async () => {
		delete process.env.DROPBOX_CLIENT_ID;
		delete process.env.DROPBOX_CLIENT_SECRET;
		storeCreds({ ...expired, client_id: "client-id" });
		findFirst
			.mockResolvedValueOnce(row())
			.mockResolvedValueOnce(appRow("org-app", "org-client"))
			.mockResolvedValueOnce(null);

		await expect(getDropboxAccessToken(input)).rejects.toBeInstanceOf(
			DropboxTokenExpiredError,
		);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("refreshes an env-issued grant on a worker without the env pair when the organization's app is the same client", async () => {
		delete process.env.DROPBOX_CLIENT_ID;
		delete process.env.DROPBOX_CLIENT_SECRET;
		storeCreds({ ...expired, client_id: "client-id" });
		findFirst
			.mockResolvedValueOnce(row())
			.mockResolvedValueOnce(appRow("org-app", "client-id"));
		fetchMock.mockResolvedValue(
			tokenAnswer(200, {
				access_token: "fresh-token",
				expires_in: 14_400,
			}),
		);

		await expect(getDropboxAccessToken(input)).resolves.toBe("fresh-token");
		const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(Object.fromEntries(init.body as URLSearchParams)).toMatchObject({
			client_id: "client-id",
			client_secret: "client-id-secret",
		});
	});

	it("keeps the environment-first order for a grant stored without its client", async () => {
		storeCreds(expired);
		findFirst
			.mockResolvedValueOnce(row())
			.mockResolvedValue(appRow("org-app", "org-client"));
		fetchMock.mockResolvedValue(
			tokenAnswer(200, {
				access_token: "fresh-token",
				expires_in: 14_400,
			}),
		);

		await getDropboxAccessToken(input);
		const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(Object.fromEntries(init.body as URLSearchParams)).toMatchObject({
			client_id: "client-id",
		});
		expect(findFirst).toHaveBeenCalledTimes(1);
	});

	it.each([
		["cannot be decrypted", () => ({ credentials: "unreadable" })],
		[
			"has no client secret",
			() => {
				state.decrypted["org-app"] = JSON.stringify({
					client_id: "org-client",
				});
				return { credentials: "org-app" };
			},
		],
	])(
		"skips an organization app row that %s and uses the person's own",
		async (_case, orgRow) => {
			delete process.env.DROPBOX_CLIENT_ID;
			delete process.env.DROPBOX_CLIENT_SECRET;
			storeCreds(expired);
			findFirst
				.mockResolvedValueOnce(row())
				.mockResolvedValueOnce(orgRow())
				.mockResolvedValueOnce(appRow("own-app", "own-client"));
			fetchMock.mockResolvedValue(
				tokenAnswer(200, {
					access_token: "fresh-token",
					expires_in: 14_400,
				}),
			);

			await expect(getDropboxAccessToken(input)).resolves.toBe(
				"fresh-token",
			);
			const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
			expect(
				Object.fromEntries(init.body as URLSearchParams),
			).toMatchObject({
				client_id: "own-client",
			});
		},
	);

	it("does not borrow another tenant's app: with no env and no own app row the token is expired", async () => {
		delete process.env.DROPBOX_CLIENT_ID;
		delete process.env.DROPBOX_CLIENT_SECRET;
		storeCreds(expired);
		findFirst.mockResolvedValueOnce(row()).mockResolvedValue(null);

		await expect(getDropboxAccessToken(input)).rejects.toBeInstanceOf(
			DropboxTokenExpiredError,
		);
		// Only the organization's and the person's own app rows were asked.
		const scopes = findFirst.mock.calls
			.slice(1)
			.map(
				(call) => (call[0] as { where: Record<string, unknown> }).where,
			);
		expect(scopes).toEqual([
			expect.objectContaining({ organizationId: "org1" }),
			expect.objectContaining({ userId: "u1", organizationId: null }),
		]);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("throws the token-expired error when Dropbox refuses the refresh with 400 invalid_grant", async () => {
		storeCreds(expired);
		findFirst.mockResolvedValue(row());
		fetchMock.mockResolvedValue(
			tokenAnswer(400, {
				error: "invalid_grant",
				error_description: "refresh token is invalid or revoked",
			}),
		);
		await expect(getDropboxAccessToken(input)).rejects.toBeInstanceOf(
			DropboxTokenExpiredError,
		);
		expect(updateMany).not.toHaveBeenCalled();
	});

	it("throws a plain error, not a connection error, when the refresh is answered 503", async () => {
		storeCreds(expired);
		findFirst.mockResolvedValue(row());
		fetchMock.mockResolvedValue(tokenAnswer(503, { error: "unavailable" }));

		const error = await getDropboxAccessToken(input).catch((e) => e);
		expect(error).toBeInstanceOf(Error);
		expect(error).not.toBeInstanceOf(DropboxTokenExpiredError);
		expect(error).not.toBeInstanceOf(DropboxNotConnectedError);
		expect(isDropboxNotConnectedError(error.message)).toBe(false);
		expect(updateMany).not.toHaveBeenCalled();
	});

	it("throws a plain error when the refresh request does not reach Dropbox", async () => {
		storeCreds(expired);
		findFirst.mockResolvedValue(row());
		fetchMock.mockRejectedValue(new TypeError("fetch failed"));

		const error = await getDropboxAccessToken(input).catch((e) => e);
		expect(isDropboxNotConnectedError(error.message)).toBe(false);
	});

	it("aborts a hung refresh at its deadline as a retryable failure, not an expired session", async () => {
		vi.useFakeTimers();
		// Node runs AbortSignal.timeout on native timers; bridge it to the fake ones.
		vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
			const controller = new AbortController();
			setTimeout(
				() =>
					controller.abort(
						new DOMException("Deadline", "TimeoutError"),
					),
				ms,
			);
			return controller.signal;
		});
		try {
			storeCreds(expired);
			findFirst.mockResolvedValue(row());
			fetchMock.mockImplementation(
				(_url: string, init: RequestInit) =>
					new Promise((_resolve, reject) => {
						init.signal?.addEventListener("abort", () =>
							reject(init.signal?.reason),
						);
					}),
			);

			const result = getDropboxAccessToken(input).catch((e) => e);
			await vi.advanceTimersByTimeAsync(DROPBOX_REQUEST_TIMEOUT_MS);
			const error = await result;
			expect(error).toBeInstanceOf(Error);
			expect(error).not.toBeInstanceOf(DropboxTokenExpiredError);
			expect(isDropboxNotConnectedError(error.message)).toBe(false);
			expect(updateMany).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it("throws the token-expired error for an expired row without a refresh token", async () => {
		storeCreds({ ...expired, refresh_token: undefined });
		findFirst.mockResolvedValue(row());
		await expect(getDropboxAccessToken(input)).rejects.toBeInstanceOf(
			DropboxTokenExpiredError,
		);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("falls back to settings.tokenExpiresAt when the credentials lack expires_in", async () => {
		storeCreds({ expires_in: undefined, token_obtained_at: undefined });
		findFirst.mockResolvedValue({
			...row(),
			settings: {
				tokenExpiresAt: new Date(Date.now() - 1000).toISOString(),
			},
		});
		fetchMock.mockResolvedValue(
			tokenAnswer(200, {
				access_token: "fresh-token",
				expires_in: 14_400,
			}),
		);
		await expect(getDropboxAccessToken(input)).resolves.toBe("fresh-token");
	});
});

describe("isDropboxNotConnectedError", () => {
	it("recognises both connection errors by message", () => {
		expect(
			isDropboxNotConnectedError(new DropboxNotConnectedError().message),
		).toBe(true);
		expect(
			isDropboxNotConnectedError(new DropboxTokenExpiredError().message),
		).toBe(true);
	});

	it("does not match an unrelated error", () => {
		expect(isDropboxNotConnectedError("Dropbox answered 500")).toBe(false);
	});
});
