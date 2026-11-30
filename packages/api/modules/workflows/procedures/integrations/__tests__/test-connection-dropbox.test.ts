/**
 * The Dropbox connection tests read the account and also list one entry of
 * the files root, so a token without file access fails the test rather than
 * a later sync. Neither request follows a redirect with the token. A saved
 * connection is tested with the token the folder reads use, refreshed when
 * due.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	listWorkflowIntegrations: vi.fn(),
	fetch: vi.fn(),
	getDropboxAccessToken: vi.fn(),
}));

vi.mock("@repo/integrations/dropbox", () => ({
	getDropboxAccessToken: h.getDropboxAccessToken,
	isDropboxNotConnectedError: (message: string) =>
		message.includes("Dropbox session expired"),
}));

vi.mock("@repo/database", () => ({
	listWorkflowIntegrations: h.listWorkflowIntegrations,
}));

vi.mock("@repo/utils", async (importOriginal) => ({
	...(await importOriginal<object>()),
	decryptApiKey: (value: string) => value,
}));

vi.mock("../../../../organizations/lib/membership", () => ({
	verifyOrganizationMembership: async () => ({ role: "member" }),
}));

vi.mock("../../../../../orpc/procedures", () => {
	const builder: Record<string, unknown> = {};
	builder.use = () => builder;
	builder.route = () => builder;
	builder.input = () => builder;
	builder.handler = (fn: unknown) => ({ handler: fn });
	return {
		tenantProtectedProcedure: builder,
		protectedProcedure: builder,
		resolveOrganizationId: (orgId: string | null | undefined) =>
			orgId ?? null,
		Permissions: new Proxy({}, { get: (_t, p) => String(p) }),
		requirePermission: () => (c: unknown) => c,
		requireInputOrgPermission: () => (c: unknown) => c,
	};
});

vi.stubGlobal("fetch", h.fetch);

const { testIntegrationConnectionProcedure } = await import(
	"../test-connection"
);
const { testSavedConnectionProcedure } = await import(
	"../test-saved-connection"
);

type Result = { success: boolean; error?: string };
const testEntered = (
	testIntegrationConnectionProcedure as unknown as {
		handler: (args: {
			input: { type: string; credentials: Record<string, string> };
		}) => Promise<Result>;
	}
).handler;
const testSaved = (
	testSavedConnectionProcedure as unknown as {
		handler: (args: {
			input: { type: string; organizationId?: string | null };
			context: {
				user: { id: string };
				session: { activeOrganizationId: string | null };
			};
		}) => Promise<Result>;
	}
).handler;

const context = {
	user: { id: "user-1" },
	session: { activeOrganizationId: "org-1" },
};

function answer(status: number, body: unknown): Response {
	return new Response(JSON.stringify(body), { status });
}

const ACCOUNT = { name: { display_name: "Example Person" } };

const runs = [
	[
		"entered",
		() =>
			testEntered({
				input: {
					type: "DROPBOX",
					credentials: { access_token: "token-example" },
				},
			}),
	],
	[
		"saved",
		() => {
			h.listWorkflowIntegrations.mockResolvedValue([
				{
					id: "wi-1",
					credentials: JSON.stringify({
						access_token: "stale-token-example",
					}),
				},
			]);
			return testSaved({
				input: { type: "DROPBOX", organizationId: "org-1" },
				context,
			});
		},
	],
] as const;

beforeEach(() => {
	h.fetch.mockReset();
	h.listWorkflowIntegrations.mockReset();
	h.getDropboxAccessToken.mockReset();
	h.getDropboxAccessToken.mockResolvedValue("token-example");
	vi.spyOn(console, "log").mockImplementation(() => {});
});

describe.each(runs)("testing %s Dropbox credentials", (_kind, run) => {
	it("passes when the token reads the account and lists the files root", async () => {
		h.fetch
			.mockResolvedValueOnce(answer(200, ACCOUNT))
			.mockResolvedValueOnce(answer(200, { entries: [] }));

		await expect(run()).resolves.toMatchObject({
			success: true,
			message: "Connected as Example Person",
		});
		const [accountCall, filesCall] = h.fetch.mock.calls as [
			string,
			RequestInit,
		][];
		expect(accountCall?.[0]).toBe(
			"https://api.dropboxapi.com/2/users/get_current_account",
		);
		expect(filesCall?.[0]).toBe(
			"https://api.dropboxapi.com/2/files/list_folder",
		);
		expect(JSON.parse(String(filesCall?.[1].body))).toEqual({
			path: "",
			limit: 1,
		});
		for (const [, init] of [accountCall, filesCall]) {
			expect(init?.redirect).toBe("error");
			expect(new Headers(init?.headers).get("authorization")).toBe(
				"Bearer token-example",
			);
		}
	});

	it("asks to try again, not to reconnect, when listing files is throttled or fails", async () => {
		h.fetch
			.mockResolvedValueOnce(answer(200, ACCOUNT))
			.mockResolvedValueOnce(answer(503, {}));

		const result = await run();
		expect(result.success).toBe(false);
		expect(result.error).toMatch(/Try again/);
	});

	it("fails a token that reads the account but cannot read files", async () => {
		h.fetch
			.mockResolvedValueOnce(answer(200, ACCOUNT))
			.mockResolvedValueOnce(
				answer(401, {
					error_summary: "missing_scope/",
					error: {
						".tag": "missing_scope",
						required_scope: "files.metadata.read",
					},
				}),
			);

		const result = await run();
		expect(result.success).toBe(false);
		expect(result.error).toMatch(/cannot read files/);
	});

	it("fails a token Dropbox refuses, without listing files", async () => {
		h.fetch.mockResolvedValueOnce(answer(401, {}));

		const result = await run();
		expect(result.success).toBe(false);
		expect(h.fetch).toHaveBeenCalledTimes(1);
	});
});

describe("testing a saved Dropbox connection", () => {
	beforeEach(() => {
		h.listWorkflowIntegrations.mockResolvedValue([
			{
				id: "wi-1",
				credentials: JSON.stringify({ access_token: "stale-token" }),
			},
		]);
	});
	const testSavedDropbox = () =>
		testSaved({
			input: { type: "DROPBOX", organizationId: "org-1" },
			context,
		});

	it("reads the caller's own connection through the refreshing token helper", async () => {
		h.fetch
			.mockResolvedValueOnce(answer(200, ACCOUNT))
			.mockResolvedValueOnce(answer(200, { entries: [] }));

		await expect(testSavedDropbox()).resolves.toMatchObject({
			success: true,
		});
		expect(h.getDropboxAccessToken).toHaveBeenCalledWith({
			userId: "user-1",
			organizationId: "org-1",
			connectionId: "wi-1",
		});
	});

	it("asks for a reconnect when the session cannot be renewed, without calling Dropbox", async () => {
		h.getDropboxAccessToken.mockRejectedValue(
			new Error("Dropbox session expired"),
		);

		const result = await testSavedDropbox();
		expect(result).toEqual({
			success: false,
			error: "The Dropbox session expired. Reconnect Dropbox.",
		});
		expect(h.fetch).not.toHaveBeenCalled();
	});

	it("asks to try again when the refresh fails for another reason", async () => {
		h.getDropboxAccessToken.mockRejectedValue(
			new Error("Dropbox token refresh failed; try again later."),
		);

		const result = await testSavedDropbox();
		expect(result.success).toBe(false);
		expect(result.error).toMatch(/Try again/);
		expect(h.fetch).not.toHaveBeenCalled();
	});
});
