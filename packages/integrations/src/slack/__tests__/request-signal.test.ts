/**
 * `executeSlackTool`'s `signal` option reaches every Slack request the call
 * makes, so a caller with a deadline (the Advisor's Slack search) can end a
 * request Slack never answers. A name lookup the caller gave up on is not
 * remembered as the user's name.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { canUseWorkflowIntegrations, findFirst, fetchMock } = vi.hoisted(() => ({
	canUseWorkflowIntegrations: vi.fn(),
	findFirst: vi.fn(),
	fetchMock: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	canUseWorkflowIntegrations,
	db: { workflowIntegration: { findFirst } },
}));

vi.mock("@repo/utils", () => ({
	decryptApiKey: (value: string) => value,
}));

import { executeSlackTool, resolveUserName } from "../index";

const row = {
	id: "integration-example-1",
	credentials: JSON.stringify({
		access_token: "xoxb-test",
		user_access_token: "xoxp-test",
		team_id: "T-example",
		team_name: "Example workspace",
	}),
};

function slackResponse(body: unknown) {
	return { ok: true, json: async () => body };
}

function initOf(call: number): RequestInit {
	return (fetchMock.mock.calls[call] as [string, RequestInit])[1];
}

beforeEach(() => {
	vi.clearAllMocks();
	// Drops queued one-off answers too, so a test cannot inherit them.
	fetchMock.mockReset();
	canUseWorkflowIntegrations.mockResolvedValue(true);
	findFirst.mockResolvedValue(row);
	globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
});

describe("executeSlackTool signal", () => {
	it("sends the signal with the search and with each author lookup", async () => {
		fetchMock.mockImplementation(async (url: string) =>
			url.includes("users.info")
				? slackResponse({
						ok: true,
						user: { profile: { display_name: "Example Person" } },
					})
				: slackResponse({
						ok: true,
						messages: {
							matches: [
								{
									iid: "example-iid",
									ts: "1700000000.000100",
									text: "Example message",
									user: "U-search-author",
									channel: {
										id: "C-example",
										name: "general",
									},
								},
							],
							total: 1,
						},
					}),
		);
		const controller = new AbortController();

		const result = (await executeSlackTool(
			"search_messages",
			{ query: "example" },
			"user-example-1",
			"org-example-1",
			{ signal: controller.signal },
		)) as { messages: Array<{ from: string }> };

		expect(result.messages[0]?.from).toBe("Example Person");
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
			"search.messages",
		);
		expect(initOf(0).signal).toBe(controller.signal);
		expect(String(fetchMock.mock.calls[1]?.[0])).toContain("users.info");
		expect(initOf(1).signal).toBe(controller.signal);
	});

	it("sends the signal from the other methods too", async () => {
		fetchMock.mockResolvedValue(slackResponse({ ok: true, channels: [] }));
		const controller = new AbortController();

		await executeSlackTool(
			"list_channels",
			{},
			"user-example-1",
			"org-example-1",
			{ signal: controller.signal },
		);

		expect(initOf(0).signal).toBe(controller.signal);
	});

	it("sends no signal when the caller gives none, as before", async () => {
		fetchMock.mockResolvedValue(slackResponse({ ok: true, channels: [] }));

		await executeSlackTool(
			"list_channels",
			{},
			"user-example-1",
			"org-example-1",
		);

		expect("signal" in initOf(0)).toBe(false);
	});

	it("rejects the search when the signal ends it", async () => {
		const controller = new AbortController();
		fetchMock.mockImplementation(
			(_url: string, init: RequestInit) =>
				new Promise((_resolve, reject) => {
					init.signal?.addEventListener("abort", () =>
						reject(init.signal?.reason),
					);
				}),
		);

		const search = executeSlackTool(
			"search_messages",
			{ query: "example" },
			"user-example-1",
			"org-example-1",
			{ signal: controller.signal },
		);
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
		controller.abort(new DOMException("Deadline passed", "TimeoutError"));

		await expect(search).rejects.toMatchObject({ name: "TimeoutError" });
	});

	it("rejects the search when the signal ends it during the author lookups", async () => {
		const controller = new AbortController();
		fetchMock.mockImplementation((url: string, init: RequestInit) => {
			if (url.includes("search.messages")) {
				return Promise.resolve(
					slackResponse({
						ok: true,
						messages: {
							matches: [
								{
									ts: "1700000000.000100",
									text: "Example message",
									user: "U-slow-author",
									channel: {
										id: "C-example",
										name: "general",
									},
								},
							],
							total: 1,
						},
					}),
				);
			}
			// Slack answered the search, then the deadline passes while the
			// author's name is still being looked up.
			const lookup = new Promise((_resolve, reject) => {
				init.signal?.addEventListener("abort", () =>
					reject(init.signal?.reason),
				);
			});
			controller.abort(
				new DOMException("Deadline passed", "TimeoutError"),
			);
			return lookup;
		});

		await expect(
			executeSlackTool(
				"search_messages",
				{ query: "example" },
				"user-example-1",
				"org-example-1",
				{ signal: controller.signal },
			),
		).rejects.toMatchObject({ name: "TimeoutError" });
	});
});

describe("resolveUserName", () => {
	it("rejects a lookup the caller gave up on, and does not remember the id as the name", async () => {
		const controller = new AbortController();
		controller.abort();
		fetchMock.mockRejectedValueOnce(
			new DOMException("Aborted", "AbortError"),
		);

		await expect(
			resolveUserName(
				"U-gave-up",
				"xoxp-example-cache",
				controller.signal,
			),
		).rejects.toMatchObject({ name: "AbortError" });

		fetchMock.mockResolvedValueOnce(
			slackResponse({
				ok: true,
				user: { profile: { display_name: "Example Name" } },
			}),
		);
		await expect(
			resolveUserName("U-gave-up", "xoxp-example-cache"),
		).resolves.toBe("Example Name");
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("still remembers the id after a lookup that failed on its own", async () => {
		fetchMock.mockRejectedValueOnce(new Error("network down"));

		await expect(
			resolveUserName("U-failed", "xoxp-example-cache"),
		).resolves.toBe("U-failed");
		await expect(
			resolveUserName("U-failed", "xoxp-example-cache"),
		).resolves.toBe("U-failed");
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
});
