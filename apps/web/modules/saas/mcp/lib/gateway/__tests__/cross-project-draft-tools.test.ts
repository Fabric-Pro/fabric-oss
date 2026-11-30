import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	crossProjectDraftScopeAllowed,
	crossProjectDraftToolVisible,
} from "../tools/cross-project-draft-policy";
import { CROSS_PROJECT_DRAFT_TOOLS } from "../tools/cross-project-draft-tools";
import type { GatewaySession } from "../types";

const mocks = vi.hoisted(() => ({
	listCrossProjectDraftSources: vi.fn(),
	generateCrossProjectDraftCommand: vi.fn(),
	crossProjectDraftRefusal: vi.fn(),
}));
vi.mock("@repo/api/modules/agents/lib/cross-project-draft", () => mocks);

const session: GatewaySession = {
	sessionId: "example-session",
	userId: "example-user",
	organizationId: "example-org",
	userName: "Example User",
	email: "dev@example.com",
	role: "user",
	credential: "organization-key",
	scopes: ["projects:read", "workspaces:read"],
	createdAt: new Date(),
	expiresAt: new Date(Date.now() + 60_000),
};
const listTool = "fabric_list_cross_project_draft_sources";
const draftTool = "fabric_generate_cross_project_draft";
const input = { projectIds: ["project-a", "project-b"], prompt: "Draft." };

function invoke(
	tool: string,
	args: Record<string, unknown>,
	override: Partial<GatewaySession> = {},
) {
	const handler = CROSS_PROJECT_DRAFT_TOOLS.handlers.get(tool);
	if (!handler) {
		throw new Error("Missing cross-project tool");
	}
	return handler(args, { ...session, ...override });
}

beforeEach(() => {
	vi.resetAllMocks();
});

describe("cross-project drafting MCP", () => {
	it("uses the server-owned actor and organization for both commands", async () => {
		mocks.listCrossProjectDraftSources.mockResolvedValue({
			projects: [],
			nextOffset: null,
			maxProjects: 6,
		});
		mocks.generateCrossProjectDraftCommand.mockResolvedValue({
			text: "Draft",
			sources: [],
		});
		expect((await invoke(listTool, {})).isError).not.toBe(true);
		expect((await invoke(draftTool, input)).isError).not.toBe(true);
		const actor = { userId: "example-user", organizationId: "example-org" };
		expect(mocks.listCrossProjectDraftSources).toHaveBeenCalledWith(actor, {
			search: "",
			offset: 0,
		});
		expect(mocks.generateCrossProjectDraftCommand).toHaveBeenCalledWith(
			actor,
			input,
		);
	});

	it.each(["mcp:read", "mcp:write", "projects:read"])(
		"requires the credential's explicit source scopes",
		async (scope) => {
			const scopes = [scope];
			expect(
				crossProjectDraftScopeAllowed(draftTool, {
					...session,
					scopes,
				}),
			).toBe(false);
			expect((await invoke(draftTool, input, { scopes })).isError).toBe(
				true,
			);
			expect(
				mocks.generateCrossProjectDraftCommand,
			).not.toHaveBeenCalled();
		},
	);

	it("filters both discovery entries against the current credential and binding", () => {
		const read = { ...session, scopes: ["projects:read"] };
		expect(crossProjectDraftToolVisible(listTool, read)).toBe(true);
		expect(crossProjectDraftToolVisible(draftTool, read)).toBe(false);
		expect(
			crossProjectDraftToolVisible(listTool, {
				...read,
				scopes: ["mcp:read"],
			}),
		).toBe(false);
		expect(crossProjectDraftToolVisible(draftTool, session)).toBe(true);
		expect(
			crossProjectDraftToolVisible(draftTool, {
				...session,
				pageProjectId: "project-a",
			}),
		).toBe(false);
	});

	it.each([
		{ projectId: "project-a" },
		{ pinnedProjectId: "project-a" },
		{ pageProjectId: "project-a" },
		{ credential: "service" as const },
		{ organizationId: null },
	])(
		"refuses non-organization credentials and bindings %j",
		async (bound) => {
			const override = { ...bound, scopes: ["*"] };
			expect((await invoke(listTool, {}, override)).isError).toBe(true);
			expect((await invoke(draftTool, input, override)).isError).toBe(
				true,
			);
			expect(mocks.listCrossProjectDraftSources).not.toHaveBeenCalled();
			expect(
				mocks.generateCrossProjectDraftCommand,
			).not.toHaveBeenCalled();
		},
	);

	it("preserves the shared current-access refusal for wildcard keys", async () => {
		const denial = new Error("Access denied.");
		mocks.generateCrossProjectDraftCommand.mockRejectedValue(denial);
		mocks.crossProjectDraftRefusal.mockReturnValue({
			code: "FORBIDDEN",
			message: "Access denied.",
		});
		const result = await invoke(draftTool, input, { scopes: ["*"] });
		expect(result.isError).toBe(true);
		expect(mocks.crossProjectDraftRefusal).toHaveBeenCalledWith(denial);
	});
});
