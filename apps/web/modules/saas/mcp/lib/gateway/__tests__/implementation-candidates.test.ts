import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	access: vi.fn(),
	deleted: vi.fn(),
	list: vi.fn(),
	dismiss: vi.fn(),
}));
vi.mock("@repo/database", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@repo/database")>();
	return {
		...actual,
		getProjectAccessContext: mocks.access,
		isProjectSoftDeleted: mocks.deleted,
		isOrganizationLive: async () => true,
	};
});
vi.mock("@repo/api/modules/projects/lib/implementation-candidates", () => ({
	listImplementationCandidates: mocks.list,
	dismissImplementationCandidate: mocks.dismiss,
}));

import { executePlatformTool } from "../platform-tools";
import type { GatewaySession } from "../types";

const session: GatewaySession = {
	sessionId: "session",
	userId: "user",
	organizationId: "org",
	userName: "Example",
	email: "user@example.com",
	role: "user",
	credential: "organization-key",
	scopes: ["features:read", "features:write"],
	createdAt: new Date(),
	expiresAt: new Date("2030-01-01"),
};
const args = {
	projectId: "project",
	candidateId: "candidate",
	mergeCommitSha: "a".repeat(40),
	mergedAt: "2026-11-20T12:00:00.123Z",
};
beforeEach(() => {
	vi.clearAllMocks();
	mocks.access.mockResolvedValue({ organizationId: "org" });
	mocks.deleted.mockResolvedValue(false);
	mocks.list.mockResolvedValue({ candidates: [] });
	mocks.dismiss.mockResolvedValue({ dismissed: false });
});

describe("implementation candidate MCP transport", () => {
	it("refuses missing scope before object lookup", async () => {
		const result = await executePlatformTool(
			"fabric_list_implementation_candidates",
			{ projectId: "project" },
			{ ...session, scopes: ["projects:read"] },
		);
		expect(result.isError).toBe(true);
		expect(mocks.access).not.toHaveBeenCalled();
	});

	it("binds a project login and refuses another host or null organization", async () => {
		await executePlatformTool(
			"fabric_list_implementation_candidates",
			{ projectId: "other" },
			{ ...session, projectId: "project" },
		);
		expect(mocks.access).not.toHaveBeenCalled();
		mocks.access.mockResolvedValue({ organizationId: "other" });
		expect(
			(
				await executePlatformTool(
					"fabric_list_implementation_candidates",
					{ projectId: "project" },
					session,
				)
			).isError,
		).toBe(true);
		mocks.access.mockResolvedValue({ organizationId: null });
		expect(
			(
				await executePlatformTool(
					"fabric_list_implementation_candidates",
					{ projectId: "project" },
					session,
				)
			).isError,
		).toBe(true);
		expect(mocks.list).not.toHaveBeenCalled();
	});

	it("forwards exact merge evidence and the key actor to the shared command", async () => {
		await executePlatformTool(
			"fabric_dismiss_implementation_candidate",
			args,
			session,
		);
		expect(mocks.dismiss).toHaveBeenCalledWith(
			{
				...args,
				organizationId: "org",
				mergedAt: new Date(args.mergedAt),
			},
			"user",
			expect.objectContaining({
				actor: { type: "api_key", userId: "user" },
			}),
		);
	});
});
