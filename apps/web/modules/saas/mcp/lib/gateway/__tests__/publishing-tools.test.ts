import { describe, expect, it, vi } from "vitest";

const commands = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }));
vi.mock("@repo/api/modules/projects/lib/publishing-transport", () => ({
	readPublishingAction: commands.read,
	writePublishingAction: commands.write,
}));

import { bindToolCall } from "../project-binding";
import { createPublishingTools } from "../tools/publishing-tools";
import type { GatewaySession } from "../types";

const session: GatewaySession = {
	sessionId: "session",
	userId: "owner",
	organizationId: "org",
	projectId: "project",
	userName: "Contributor",
	email: "contributor@example.com",
	role: "user",
	credential: "organization-key",
	credentialId: "credential",
	scopes: ["projects:read", "projects:write"],
	createdAt: new Date("2026-11-28T15:00:00Z"),
	expiresAt: new Date("2026-11-29T15:00:00Z"),
};

describe("Publishing Suite MCP routing", () => {
	it("uses the pinned project for a project connection and refuses another one", () => {
		expect(
			bindToolCall(
				"fabric_read_publishing_topic",
				{ topicId: "topic", action: "status" },
				session,
			),
		).toMatchObject({ ok: true, args: { projectId: "project" } });
		expect(
			bindToolCall(
				"fabric_update_publishing_topic",
				{ projectId: "foreign", topicId: "topic" },
				session,
			),
		).toMatchObject({ ok: false });
	});

	it("uses the authenticated actor and organization when capturing a still", async () => {
		const authorize = vi.fn(async () => ({
			status: "allowed" as const,
			organizationId: "org",
		}));
		const tool = createPublishingTools(authorize).handlers.get(
			"fabric_update_publishing_topic",
		);
		expect(tool).toBeDefined();
		commands.write.mockResolvedValueOnce({ id: "candidate" });
		await tool?.(
			{
				projectId: "project",
				topicId: "topic",
				action: "capture-still",
				input: { sourceAssetId: "image" },
			},
			session,
		);
		expect(authorize).toHaveBeenCalledWith(
			"project",
			session,
			"PUBLISHING_TOPIC_UPDATE",
		);
		expect(commands.write).toHaveBeenCalledWith(
			"capture-still",
			{ projectId: "project", topicId: "topic", organizationId: "org" },
			{ sourceAssetId: "image" },
			expect.objectContaining({
				userId: "owner",
				via: "mcp",
				type: "api_key",
				interactive: false,
			}),
		);
	});
});
