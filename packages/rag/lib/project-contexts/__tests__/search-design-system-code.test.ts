import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, searchCodeMock, permissionsMock } = vi.hoisted(() => ({
	db: {
		projectRagSettings: { findUnique: vi.fn() },
		projectRepositoryIntegration: { findMany: vi.fn() },
	},
	searchCodeMock: vi.fn(),
	permissionsMock: vi.fn(),
}));

vi.mock("@repo/ai", () => ({ getEmbeddingRAGProviderConfig: vi.fn() }));
vi.mock("@repo/database", () => ({ db }));
vi.mock("@repo/logs", () => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@repo/utils/feature-flag", () => ({
	isProjectDatabricksKnowledgeEnabled: vi.fn(() => false),
}));
vi.mock("../code-search", () => ({ searchProjectCodeIndex: searchCodeMock }));
vi.mock("../../context-quality/project-access", () => ({
	resolveEffectiveProjectPermissions: permissionsMock,
}));

import { Permissions } from "@repo/permissions";
import { searchDesignSystemCode } from "../retrieve-for-spec";

const PARAMS = {
	projectId: "proj-1",
	userId: "user-1",
	organizationId: "org-a",
};

const hit = (filePath: string, repositoryIntegrationId = "repo-1") => ({
	filePath,
	content: `/* ${filePath} */`,
	score: 0.9,
	language: "css",
	symbolName: null,
	symbolType: null,
	repositoryIntegrationId,
	contextType: "CODE_FILE",
});

describe("searchDesignSystemCode (Fizzy #2611)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		permissionsMock.mockResolvedValue({
			permissions: [Permissions.REPOSITORY_READ],
		});
		db.projectRagSettings.findUnique.mockResolvedValue({
			codeSearchMode: "RAG",
		});
		db.projectRepositoryIntegration.findMany.mockResolvedValue([
			{ id: "repo-1", status: "ACTIVE", includedInCodeSearch: true },
			{ id: "repo-2", status: "ACTIVE", includedInCodeSearch: false },
			{
				id: "repo-3",
				status: "TOKEN_EXPIRED",
				includedInCodeSearch: true,
			},
		]);
		searchCodeMock.mockResolvedValue([]);
	});

	it("runs bounded style queries over ACTIVE, included repositories only", async () => {
		await searchDesignSystemCode(PARAMS);

		expect(searchCodeMock).toHaveBeenCalledTimes(4);
		for (const [call] of searchCodeMock.mock.calls) {
			expect(call).toMatchObject({
				projectId: "proj-1",
				userId: "user-1",
				organizationId: "org-a",
				limit: 4,
				repositoryIntegrationIds: ["repo-1"],
			});
		}
	});

	it("keeps distinct files, at most eight, each excerpt capped", async () => {
		searchCodeMock.mockImplementation(
			async ({ query }: { query: string }) =>
				[0, 1, 2, 3].map((i) => ({
					...hit(
						i === 0
							? "src/theme.css"
							: `src/${query.length}-${i}.css`,
					),
					content: "x".repeat(5_000),
				})),
		);

		const excerpts = await searchDesignSystemCode(PARAMS);

		expect(excerpts).toHaveLength(8);
		expect(
			excerpts.filter((excerpt) => excerpt.filePath === "src/theme.css"),
		).toHaveLength(1);
		expect(
			excerpts.every((excerpt) => excerpt.content.length === 3_000),
		).toBe(true);
	});

	it("searches nothing for a caller without REPOSITORY_READ", async () => {
		permissionsMock.mockResolvedValue({ permissions: [] });
		expect(await searchDesignSystemCode(PARAMS)).toEqual([]);
		expect(searchCodeMock).not.toHaveBeenCalled();
	});

	it("searches nothing outside RAG code search mode, or with no searchable repository", async () => {
		db.projectRagSettings.findUnique.mockResolvedValue({
			codeSearchMode: "MCP",
		});
		expect(await searchDesignSystemCode(PARAMS)).toEqual([]);

		db.projectRagSettings.findUnique.mockResolvedValue({
			codeSearchMode: "RAG",
		});
		db.projectRepositoryIntegration.findMany.mockResolvedValue([
			{ id: "repo-2", status: "ACTIVE", includedInCodeSearch: false },
		]);
		expect(await searchDesignSystemCode(PARAMS)).toEqual([]);
		expect(searchCodeMock).not.toHaveBeenCalled();
	});

	it("returns nothing, rather than failing the document, when the search throws", async () => {
		searchCodeMock.mockRejectedValue(new Error("qdrant down"));
		expect(await searchDesignSystemCode(PARAMS)).toEqual([]);
	});
});
