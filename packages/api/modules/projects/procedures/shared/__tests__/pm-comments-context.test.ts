import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	project: vi.fn(),
	server: vi.fn(),
	config: vi.fn(),
	capabilities: vi.fn(),
	comments: vi.fn(),
}));

// pm-comments-context imports db/utils/logs at module level for the
// orchestration helper; stub them so the pure-mapper test stays isolated.
vi.mock("@repo/database", () => ({
	db: {
		project: { findUnique: mocks.project },
		mCPServer: { findUnique: mocks.server },
	},
	resolvePMConfigForUser: vi.fn(),
	isPmServerIdKeySentinel: vi.fn(),
	readPmServerIdKeySentinel: vi.fn(),
}));
vi.mock("@repo/utils", () => ({
	pmServerKeyToDetectedType: (key: string) => key,
}));
vi.mock("../../../lib/gitlab-pm-source", () => ({
	resolveProjectPmConfig: mocks.config,
}));
vi.mock("@repo/temporal", () => ({
	discoverPMToolCapabilities: mocks.capabilities,
	fetchPmComments: mocks.comments,
}));
vi.mock("@repo/logs", () => ({
	logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() },
}));

import {
	pmCommentsToContextItems,
	readStoryPmCommentSource,
} from "../pm-comments-context";

describe("pmCommentsToContextItems", () => {
	it("maps comments to PM_COMMENT context items", () => {
		const items = pmCommentsToContextItems(
			[
				{
					author: "Dana",
					createdAt: "2026-05-26T10:00:00.000Z",
					body: "Decision: ship it",
				},
				{ author: null, createdAt: null, body: "follow-up" },
			],
			{
				toolLabel: "Azure DevOps",
				linkOrId: "https://dev.azure.com/x/42",
			},
		);
		expect(items).toEqual([
			{
				sourceLabel: "Azure DevOps comment",
				sourceType: "PM_COMMENT",
				sourceDate: "2026-05-26T10:00:00.000Z",
				sourceLinkOrId: "https://dev.azure.com/x/42",
				content: "From: Dana\nDecision: ship it",
			},
			{
				sourceLabel: "Azure DevOps comment",
				sourceType: "PM_COMMENT",
				sourceDate: "",
				sourceLinkOrId: "https://dev.azure.com/x/42",
				content: "follow-up",
			},
		]);
	});

	it("returns [] for no comments", () => {
		expect(
			pmCommentsToContextItems([], { toolLabel: "Fizzy", linkOrId: "1" }),
		).toEqual([]);
	});
});

it("requires the actual caller connector to match the linked PM ticket target", async () => {
	mocks.project.mockResolvedValue({
		organizationId: "org-1",
		projectManagementContainerId: "container-1",
		projectManagementMcpServerId: "expected-server",
		projectManagementMcpConfigId: "pinned-config",
	});
	mocks.server.mockResolvedValue({ key: "linear" });
	mocks.capabilities.mockResolvedValue({
		taskComments: {},
		detectedType: "linear",
	});
	mocks.comments.mockResolvedValue([
		{ author: null, body: "Evidence", createdAt: null },
	]);
	const input = {
		projectId: "project-1",
		organizationId: "org-1",
		userId: "reader",
		story: { externalId: "1" },
	};
	const target = 'pmt1:["expected-server","","container-1"]';
	mocks.config.mockResolvedValue({
		id: "pinned-config",
		mcpServerId: "other-server",
		enabled: true,
	});
	await expect(readStoryPmCommentSource(input, target)).resolves.toBeNull();
	expect(mocks.comments).not.toHaveBeenCalled();

	mocks.config.mockResolvedValue({
		id: "pinned-config",
		mcpServerId: "expected-server",
		enabled: true,
	});
	await expect(
		readStoryPmCommentSource(input, target),
	).resolves.toMatchObject({ toolLabel: "Linear" });
	expect(mocks.comments).toHaveBeenCalledWith(
		expect.objectContaining({ userId: "reader", organizationId: "org-1" }),
	);
});
