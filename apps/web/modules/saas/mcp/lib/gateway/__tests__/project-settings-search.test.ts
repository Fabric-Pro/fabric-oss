import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewaySession } from "../types";

const mocks = vi.hoisted(() => ({
	access: vi.fn(),
	search: vi.fn(),
	deleted: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	isOrganizationLive: async () => true,
	isProjectSoftDeleted: mocks.deleted,
	getProjectAccessContext: mocks.access,
}));
vi.mock("@repo/api/modules/projects/procedures/search-settings", () => ({
	searchProjectSettings: mocks.search,
}));
vi.mock("@repo/api/modules/v1/instruction-direct-repository", () => ({
	getDirectRepositoryState: vi
		.fn()
		.mockResolvedValue({ availability: "UPLOAD", readState: "DIRECT" }),
}));

import {
	executePlatformTool,
	PLATFORM_TOOL_DEFINITIONS,
} from "../platform-tools";

const session: GatewaySession = {
	sessionId: "session_example",
	userId: "user_example",
	organizationId: "org_example",
	userName: "Example",
	email: "dev@example.com",
	role: "user",
	credential: "organization-key",
	scopes: ["projects:read"],
	createdAt: new Date(),
	expiresAt: new Date(),
};
const args = { projectId: "project_example", query: "invite a teammate" };
const call = (
	input: Record<string, unknown> = args,
	caller: GatewaySession = session,
) => executePlatformTool("fabric_search_project_settings", input, caller);

beforeEach(() => {
	vi.clearAllMocks();
	mocks.access.mockResolvedValue({ organizationId: "org_example" });
	mocks.deleted.mockResolvedValue(false);
	mocks.search.mockResolvedValue({
		results: [{ id: "members", label: "Members" }],
	});
});

describe("hosted MCP settings search", () => {
	it("offers a bounded read-only tool and uses the shared authorized query", async () => {
		expect(
			PLATFORM_TOOL_DEFINITIONS.find(
				(tool) => tool.name === "fabric_search_project_settings",
			),
		).toMatchObject({
			annotations: { readOnlyHint: true },
			inputSchema: { required: ["projectId", "query"] },
		});
		const result = await call();
		expect(result.isError).toBeUndefined();
		expect(mocks.search).toHaveBeenCalledWith(
			{ ...args, organizationId: "org_example" },
			"user_example",
		);
	});

	it("refuses a missing scope before project or AI work", async () => {
		expect((await call(args, { ...session, scopes: [] })).isError).toBe(
			true,
		);
		expect(mocks.access).not.toHaveBeenCalled();
		expect(mocks.search).not.toHaveBeenCalled();
	});

	it("keeps a project-bound credential on its own project", async () => {
		expect(
			(await call(args, { ...session, projectId: "project_other" }))
				.isError,
		).toBe(true);
		expect(mocks.search).not.toHaveBeenCalled();
	});

	it.each([{ organizationId: "org_other" }, { organizationId: null }, null])(
		"refuses an unreachable project host %j",
		async (access) => {
			mocks.access.mockResolvedValue(access);
			expect((await call()).isError).toBe(true);
			expect(mocks.search).not.toHaveBeenCalled();
		},
	);

	it("refuses trashed projects and preserves shared permission refusals", async () => {
		mocks.deleted.mockResolvedValue(true);
		expect((await call()).isError).toBe(true);
		expect(mocks.search).not.toHaveBeenCalled();
		mocks.deleted.mockResolvedValue(false);
		mocks.search.mockRejectedValue(new Error("permission revoked"));
		expect((await call()).isError).toBe(true);
	});

	it("distinguishes a successful empty result from failure", async () => {
		mocks.search.mockResolvedValue({ results: [] });
		const empty = await call();
		expect(empty.isError).toBeUndefined();
		expect(JSON.parse(empty.content[0].text)).toEqual({ results: [] });
		mocks.search.mockRejectedValue(new Error("provider_detail_canary"));
		const failure = await call();
		expect(failure.isError).toBe(true);
		expect(JSON.stringify(failure)).not.toContain("provider_detail_canary");
	});

	it.each(["", " ", "x".repeat(501)])(
		"refuses invalid query input before AI",
		async (query) => {
			expect((await call({ ...args, query })).isError).toBe(true);
			expect(mocks.search).not.toHaveBeenCalled();
		},
	);
});
