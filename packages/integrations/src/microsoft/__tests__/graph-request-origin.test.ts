import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@repo/database", () => ({
	canUseWorkflowIntegrations: vi.fn().mockResolvedValue(true),
	resolveWorkflowIntegrationForProvider: vi.fn().mockResolvedValue({
		id: "example-integration",
		credentials: JSON.stringify({ access_token: "example-access-token" }),
	}),
	workflowIntegrationAccessWhere: vi.fn(),
	db: { workflowIntegration: { update: vi.fn() } },
}));
vi.mock("@repo/utils", () => ({
	decryptApiKey: (value: string) => value,
	encryptApiKey: (value: string) => value,
}));
vi.mock("@repo/ai", () => ({ extractRelevantExcerpts: vi.fn() }));

import { graphSegment } from "../graph-segment";
import { executeMicrosoftTeamsTool } from "../index";

const fetchMock = vi.fn();
const tools = ["list_channel_threads", "list_chat_messages_for_monitor"];
const args = {
	teamId: "example-team",
	channelId: "example-channel",
	chatId: "example-chat",
};

beforeEach(() => {
	fetchMock
		.mockReset()
		.mockImplementation(async () => Response.json({ value: [] }));
	vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe.each(tools)("%s Graph request origin", (tool) => {
	it.each([
		"https://example.com/page",
		"http://127.0.0.1/page",
		"https://graph.microsoft.com.example.com/page",
		"https://graph.microsoft.com@example.com/page",
		"https://graph.microsoft.com:8443/page",
		"https://user:password@graph.microsoft.com/v1.0/page",
	])(
		"rejects a supplied cursor before sending credentials: %s",
		async (nextPageToken) => {
			await expect(
				executeMicrosoftTeamsTool(
					tool,
					{ ...args, nextPageToken },
					"example-user",
					"example-org",
				),
			).rejects.toThrow("Microsoft Graph");
			expect(fetchMock).not.toHaveBeenCalled();
		},
	);

	it("rejects a provider nextLink before sending a second request", async () => {
		fetchMock.mockResolvedValueOnce(
			Response.json({
				value: [],
				"@odata.nextLink": "https://example.com/page",
			}),
		);
		await expect(
			executeMicrosoftTeamsTool(
				tool,
				args,
				"example-user",
				"example-org",
			),
		).rejects.toThrow("Microsoft Graph");
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("keeps a double-slash path on the Graph host and drops fragments", async () => {
		const nextPageToken =
			"https://graph.microsoft.com//evil.example/x?cursor=example#fragment";
		await executeMicrosoftTeamsTool(
			tool,
			{ ...args, nextPageToken },
			"example-user",
			"example-org",
		);
		expect(fetchMock).toHaveBeenCalledWith(
			"https://graph.microsoft.com//evil.example/x?cursor=example",
			expect.objectContaining({ redirect: "error" }),
		);
	});

	it.each([
		"graph.microsoft.com",
		"graph.microsoft.us",
		"graph.microsoft.de",
		"graph.microsoft.com/",
	])(
		"keeps supported Graph pagination on %s and refuses redirects",
		async (host) => {
			const nextPageToken = `https://${host}/v1.0/me/chats?$skiptoken=example`;
			await executeMicrosoftTeamsTool(
				tool,
				{ ...args, nextPageToken },
				"example-user",
				"example-org",
			);
			expect(fetchMock).toHaveBeenCalledWith(
				nextPageToken,
				expect.objectContaining({
					redirect: "error",
					headers: expect.objectContaining({
						Authorization: "Bearer example-access-token",
					}),
				}),
			);
		},
	);
});

describe("Graph path segments", () => {
	it.each([
		["19:abc@thread.v2", "../../other/messages/1"],
		["../other/chat?#", "12345"],
		["example-chat", "a/b?query#fragment"],
		["example-chat", "..\\other%2Fmessages"],
	])(
		"keeps chat %s and message %s in separate segments",
		async (chatId, messageId) => {
			await executeMicrosoftTeamsTool(
				"get_full_message",
				{ chatId, messageId },
				"example-user",
				"example-org",
			);
			expect(fetchMock.mock.calls[0][0]).toBe(
				`https://graph.microsoft.com/v1.0/me/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}`,
			);
		},
	);

	it("keeps the channel scope for a reply lookup", async () => {
		await executeMicrosoftTeamsTool(
			"list_message_replies",
			{
				teamId: "example/team",
				channelId: "19:abc@thread.tacv2",
				messageId: "../other?#",
			},
			"example-user",
			"example-org",
		);
		expect(new URL(fetchMock.mock.calls[0][0]).pathname).toBe(
			"/v1.0/teams/example%2Fteam/channels/19%3Aabc%40thread.tacv2/messages/..%2Fother%3F%23/replies",
		);
	});

	it.each([
		[{ chatId: "example-chat" }, "me/chats/example-chat"],
		[
			{ teamId: "example-team", channelId: "example-channel" },
			"teams/example-team/channels/example-channel",
		],
	] as const)(
		"keeps hosted content under %s for a traversal ID",
		async (scope, path) => {
			await executeMicrosoftTeamsTool(
				"get_message_hosted_content",
				{ ...scope, messageId: "../../x" },
				"example-user",
				"example-org",
			);
			const message = `https://graph.microsoft.com/v1.0/${path}/messages/..%2F..%2Fx`;
			expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
				message,
				`${message}/hostedContents`,
			]);
		},
	);

	it.each(["", ".", ".."])("rejects the bare segment %j", (id) => {
		expect(() => graphSegment(id)).toThrow("Invalid Microsoft Graph ID");
	});

	it.each([".", "..", [".."]].map((messageId) => ({ messageId })))(
		"rejects a non-segment %j before fetching",
		async ({ messageId }) => {
			await expect(
				executeMicrosoftTeamsTool(
					"get_full_message",
					{ chatId: "example-chat", messageId },
					"example-user",
					"example-org",
				),
			).rejects.toThrow();
			expect(fetchMock).not.toHaveBeenCalled();
		},
	);
});
