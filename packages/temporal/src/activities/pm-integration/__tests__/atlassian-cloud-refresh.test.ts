/**
 * Atlassian Cloud token refresh: never throws, records every failure it
 * returns null for, retries once only when another replica has rotated the
 * single-use refresh token, and collapses concurrent refreshes of one config
 * into one call to the token endpoint.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	getConfig: vi.fn(),
	recordFailure: vi.fn(),
	updateTokens: vi.fn(),
	fetch: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	getMcpConfigByIdInternal: mocks.getConfig,
	recordMcpAtlassianCloudRefreshFailure: mocks.recordFailure,
	updateMcpAtlassianCloudTokens: mocks.updateTokens,
}));
vi.mock("@repo/logs", () => ({
	logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@repo/utils", () => ({
	decryptApiKey: (value: string) => `plain:${value}`,
	encryptApiKey: (value: string) => `enc:${value}`,
}));
vi.mock("@repo/utils/url-security", () => ({
	assertSafeOutboundUrl: () => undefined,
	safeFetchOutbound: mocks.fetch,
}));

import { refreshAtlassianCloudToken } from "../atlassian-cloud-refresh";

const CONFIG_ID = "mcp-config-1";

function config(encryptedRefreshToken: string | null) {
	return {
		id: CONFIG_ID,
		encryptedAtlassianCloudRefreshToken: encryptedRefreshToken,
		atlassianCloudCloudId: "cloud-1",
		atlassianCloudSiteUrl: "https://example.atlassian.net",
		atlassianCloudScopes: ["write:jira-work"],
	};
}

function jsonResponse(status: number, body: unknown) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

function granted(accessToken: string, refreshToken = "rotated-refresh") {
	return jsonResponse(200, {
		access_token: accessToken,
		refresh_token: refreshToken,
		expires_in: 3600,
	});
}

function invalidGrant() {
	return jsonResponse(400, {
		error: "invalid_grant",
		error_description: "Unknown or invalid refresh token.",
	});
}

/** The refresh token the call at `index` sent to the token endpoint. */
function sentRefreshToken(index: number): string | null {
	const body = mocks.fetch.mock.calls[index]?.[1]?.body;
	return body instanceof URLSearchParams ? body.get("refresh_token") : null;
}

function recordedErrors(): string[] {
	return mocks.recordFailure.mock.calls.map((call) => call[0].error);
}

beforeEach(() => {
	vi.resetAllMocks();
	vi.stubEnv("ATLASSIAN_CLOUD_OAUTH_CLIENT_ID", "example-client-id");
	vi.stubEnv("ATLASSIAN_CLOUD_OAUTH_CLIENT_SECRET", "example-client-secret");
	mocks.recordFailure.mockResolvedValue(undefined);
	mocks.updateTokens.mockResolvedValue(undefined);
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("refreshAtlassianCloudToken", () => {
	it.each([
		["missing", ""],
		["a placeholder", "placeholder"],
	])(
		"returns null and records the failure when the client secret is %s",
		async (_label, secret) => {
			vi.stubEnv("ATLASSIAN_CLOUD_OAUTH_CLIENT_SECRET", secret);

			const result = await refreshAtlassianCloudToken(CONFIG_ID);

			expect(result).toBeNull();
			expect(mocks.recordFailure).toHaveBeenCalledExactlyOnceWith({
				configId: CONFIG_ID,
				error: expect.stringContaining(
					"OAuth client credentials are not configured",
				),
			});
			expect(mocks.getConfig).not.toHaveBeenCalled();
			expect(mocks.fetch).not.toHaveBeenCalled();
		},
	);

	it("returns null and records the failure when the config holds no refresh token", async () => {
		mocks.getConfig.mockResolvedValue(config(null));

		const result = await refreshAtlassianCloudToken(CONFIG_ID);

		expect(result).toBeNull();
		expect(mocks.recordFailure).toHaveBeenCalledExactlyOnceWith({
			configId: CONFIG_ID,
			error: expect.stringContaining("No Atlassian Cloud refresh token"),
		});
		expect(mocks.fetch).not.toHaveBeenCalled();
	});

	it("returns the new access token and persists the rotated refresh token", async () => {
		mocks.getConfig.mockResolvedValue(config("stored-refresh"));
		mocks.fetch.mockResolvedValue(granted("access-1"));

		const result = await refreshAtlassianCloudToken(CONFIG_ID);

		expect(result).toEqual({ accessToken: "access-1" });
		expect(sentRefreshToken(0)).toBe("plain:stored-refresh");
		expect(mocks.updateTokens).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				configId: CONFIG_ID,
				encryptedAccessToken: "enc:access-1",
				encryptedRefreshToken: "enc:rotated-refresh",
				cloudId: "cloud-1",
				siteUrl: "https://example.atlassian.net",
			}),
		);
		expect(mocks.recordFailure).not.toHaveBeenCalled();
	});

	it("retries once with the token another replica rotated after invalid_grant", async () => {
		mocks.getConfig
			.mockResolvedValueOnce(config("stored-refresh"))
			.mockResolvedValueOnce(config("rotated-elsewhere"))
			.mockResolvedValueOnce(config("rotated-elsewhere"));
		mocks.fetch
			.mockResolvedValueOnce(invalidGrant())
			.mockResolvedValueOnce(granted("access-2"));

		const result = await refreshAtlassianCloudToken(CONFIG_ID);

		expect(result).toEqual({ accessToken: "access-2" });
		expect(mocks.fetch).toHaveBeenCalledTimes(2);
		expect(sentRefreshToken(0)).toBe("plain:stored-refresh");
		expect(sentRefreshToken(1)).toBe("plain:rotated-elsewhere");
		expect(mocks.recordFailure).not.toHaveBeenCalled();
	});

	it("records a revoked token without retrying when invalid_grant leaves the stored token unchanged", async () => {
		mocks.getConfig.mockResolvedValue(config("stored-refresh"));
		mocks.fetch.mockResolvedValue(invalidGrant());

		const result = await refreshAtlassianCloudToken(CONFIG_ID);

		expect(result).toBeNull();
		expect(mocks.fetch).toHaveBeenCalledTimes(1);
		expect(recordedErrors()).toEqual(["Refresh token revoked"]);
		expect(mocks.updateTokens).not.toHaveBeenCalled();
	});

	it("records a revoked token when the retry with the rotated token is also refused", async () => {
		mocks.getConfig
			.mockResolvedValueOnce(config("stored-refresh"))
			.mockResolvedValueOnce(config("rotated-elsewhere"));
		mocks.fetch
			.mockResolvedValueOnce(invalidGrant())
			.mockResolvedValueOnce(invalidGrant());

		const result = await refreshAtlassianCloudToken(CONFIG_ID);

		expect(result).toBeNull();
		expect(mocks.fetch).toHaveBeenCalledTimes(2);
		expect(recordedErrors()).toEqual(["Refresh token revoked"]);
	});

	it("records an HTTP failure's description as fatal, without retrying", async () => {
		mocks.getConfig.mockResolvedValue(config("stored-refresh"));
		mocks.fetch.mockResolvedValue(
			jsonResponse(500, {
				error: "server_error",
				error_description: "Upstream unavailable",
			}),
		);

		const result = await refreshAtlassianCloudToken(CONFIG_ID);

		expect(result).toBeNull();
		expect(mocks.fetch).toHaveBeenCalledTimes(1);
		expect(recordedErrors()).toEqual(["Upstream unavailable"]);
	});

	it("records the HTTP status when a failed response has no JSON body", async () => {
		mocks.getConfig.mockResolvedValue(config("stored-refresh"));
		mocks.fetch.mockResolvedValue(
			new Response("gateway error", { status: 502 }),
		);

		const result = await refreshAtlassianCloudToken(CONFIG_ID);

		expect(result).toBeNull();
		expect(recordedErrors()).toEqual(["HTTP 502"]);
	});

	it("records a network failure instead of throwing", async () => {
		mocks.getConfig.mockResolvedValue(config("stored-refresh"));
		mocks.fetch.mockRejectedValue(new Error("socket hang up"));

		const result = await refreshAtlassianCloudToken(CONFIG_ID);

		expect(result).toBeNull();
		expect(recordedErrors()).toEqual(["socket hang up"]);
	});

	it("collapses concurrent refreshes of one config into one token request", async () => {
		mocks.getConfig.mockResolvedValue(config("stored-refresh"));
		let respond: (response: Response) => void = () => undefined;
		mocks.fetch.mockImplementationOnce(
			() =>
				new Promise<Response>((resolve) => {
					respond = resolve;
				}),
		);

		const first = refreshAtlassianCloudToken(CONFIG_ID);
		const second = refreshAtlassianCloudToken(CONFIG_ID);
		await vi.waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(1));
		respond(granted("access-shared"));

		await expect(first).resolves.toEqual({ accessToken: "access-shared" });
		await expect(second).resolves.toEqual({ accessToken: "access-shared" });
		expect(mocks.fetch).toHaveBeenCalledTimes(1);

		mocks.fetch.mockResolvedValueOnce(granted("access-next"));
		await expect(refreshAtlassianCloudToken(CONFIG_ID)).resolves.toEqual({
			accessToken: "access-next",
		});
		expect(mocks.fetch).toHaveBeenCalledTimes(2);
	});
});
