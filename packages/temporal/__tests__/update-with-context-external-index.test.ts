/**
 * EXTERNAL_INDEX (project Databricks knowledge) labeling in the
 * "Update using context" source assembly.
 *
 * The load-bearing assertions: an external Databricks hit must NOT fall
 * through to the generic "DOC" / "Project Document" labels — the spec-editor
 * system prompt ranks internal Fabric artifacts above other sources, so
 * mislabeling external customer-corpus text as an internal document would
 * promote it to the highest precedence tier. And it must be explicitly
 * undated, never silently blank, so the model can't treat it as current.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	retrieveRelevantContextsForSpec: vi.fn(),
	listUnreadableCodebasesForSpec: vi.fn(),
	fetchLiveIntegrationContext: vi.fn(),
}));

vi.mock("@repo/rag", () => ({
	EXTERNAL_INDEX_CONTEXT_TYPE: "EXTERNAL_INDEX",
	retrieveRelevantContextsForSpec: mocks.retrieveRelevantContextsForSpec,
	listUnreadableCodebasesForSpec: mocks.listUnreadableCodebasesForSpec,
	listCodebaseOverviewForSpec: vi.fn().mockResolvedValue(""),
}));
vi.mock("@repo/rag/lib/project-contexts/live-integration-context", () => ({
	fetchLiveIntegrationContext: mocks.fetchLiveIntegrationContext,
}));

const { fetchProjectContextSources, UPDATE_WITH_CONTEXT_SYSTEM_PROMPT } =
	await import("../src/lib/update-with-context-core");

const BASE = {
	projectId: "proj_1",
	userId: "user_1",
	baselineDate: new Date("2026-06-01T00:00:00Z"),
	specMarkdown: "# Spec",
};

beforeEach(() => {
	vi.clearAllMocks();
	mocks.listUnreadableCodebasesForSpec.mockResolvedValue([]);
	mocks.fetchLiveIntegrationContext.mockResolvedValue({
		teamsMessages: [],
		slackMessages: [],
		teamsMessageCount: 0,
		slackMessageCount: 0,
		hasTeams: false,
		hasSlack: false,
	});
});

describe("fetchProjectContextSources — EXTERNAL_INDEX attribution", () => {
	it("reports a failed lookup to the caller without exposing the exception in source data", async () => {
		const error = new Error("unavailable");
		const onRetrievalError = vi.fn();
		mocks.retrieveRelevantContextsForSpec.mockRejectedValueOnce(error);
		const sources = await fetchProjectContextSources({
			...BASE,
			failOnRetrievalError: true,
			onRetrievalError,
		});
		expect(onRetrievalError).toHaveBeenCalledWith(error);
		expect(sources.retrievalFailed).toBe(true);
		expect(sources).not.toHaveProperty("error");
	});
	it("labels a Databricks hit as EXTERNAL_INDEX with its index title and an explicit undated marker", async () => {
		mocks.retrieveRelevantContextsForSpec.mockResolvedValue([
			{
				id: "databricks:int_1:cat.schema.idx_a:7",
				type: "EXTERNAL_INDEX",
				content: "external corpus text",
				score: 0.02,
				sourceTitle: "Databricks: cat.schema.idx_a",
				metadata: {
					isExternalIndex: true,
					integrationId: "int_1",
					indexName: "cat.schema.idx_a",
					externalId: "7",
				},
			},
		]);

		const sources = await fetchProjectContextSources(BASE);

		expect(sources.contextItems).toHaveLength(1);
		const item = sources.contextItems[0];
		expect(item.sourceType).toBe("EXTERNAL_INDEX");
		expect(item.sourceLabel).toBe("Databricks: cat.schema.idx_a");
		expect(item.sourceDate).toBe("undated (external index)");
		expect(item.sourceLinkOrId).toBe("databricks:int_1:cat.schema.idx_a:7");
	});

	it("distinguishes an upload date from a meeting date", async () => {
		const ingestedAt = "2026-02-03T00:00:00.000Z";
		mocks.retrieveRelevantContextsForSpec.mockResolvedValue([
			{ id: "a", type: "DOCUMENT", content: "New upload", ingestedAt },
			{
				id: "h",
				type: "SLACK_HUDDLE_NOTES",
				content: "Call",
				metadata: { huddleDateStart: "2026-01-02T12:00:00Z" },
				ingestedAt,
			},
			{
				id: "b",
				type: "MEETING_TRANSCRIPT",
				content: "Original decision",
				metadata: { meetingDate: "2026-01-01" },
				ingestedAt,
			},
		]);
		const sources = await fetchProjectContextSources(BASE);
		expect(sources.contextItems.map((item) => item.sourceDate)).toEqual([
			`added ${ingestedAt}`,
			"2026-01-02T12:00:00Z",
			"2026-01-01",
		]);
	});
	it("still labels internal documents as before (no regression)", async () => {
		mocks.retrieveRelevantContextsForSpec.mockResolvedValue([
			{
				id: "ctx_1",
				type: "DOCUMENT_PRD",
				content: "internal doc",
				score: 0.03,
				sourceTitle: "PRD v2",
				metadata: {},
			},
		]);

		const sources = await fetchProjectContextSources(BASE);

		expect(sources.contextItems[0].sourceType).toBe("DOC");
		expect(sources.contextItems[0].sourceLabel).toBe("PRD v2");
		expect(sources.contextItems[0].sourceDate).toBe("");
	});

	it("does not prepend roleTag prefix to non-code sources even when metadata.roleTag is present", async () => {
		mocks.retrieveRelevantContextsForSpec.mockResolvedValue([
			{
				id: "ctx_role_1",
				type: "DOCUMENT_PRD",
				content: "legacy doc",
				score: 0.05,
				sourceTitle: "Architecture Overview",
				metadata: {
					roleTag: "Legacy",
				},
			},
		]);

		const sources = await fetchProjectContextSources(BASE);

		expect(sources.contextItems[0].sourceLabel).toBe(
			"Architecture Overview",
		);
	});

	it("labels CODE_FILE contexts as CODE (not DOC) with roleTag attribution", async () => {
		mocks.retrieveRelevantContextsForSpec.mockResolvedValue([
			{
				id: "code:proj_1:repo_1:src/pay.ts:0",
				type: "CODE_FILE",
				content: "class PaymentHandler {}",
				score: 0.9,
				filename: "src/pay.ts",
				metadata: {
					roleTag: "Legacy",
				},
			},
		]);

		const sources = await fetchProjectContextSources(BASE);

		expect(mocks.retrieveRelevantContextsForSpec).toHaveBeenCalledWith(
			expect.objectContaining({ includeRepositoryCode: true }),
		);
		expect(sources.contextItems[0].sourceType).toBe("CODE");
		expect(sources.contextItems[0].sourceLabel).toBe(
			"[Role: Legacy] src/pay.ts",
		);
		expect(sources.contextItems[0].sourceLinkOrId).toBe("src/pay.ts");
	});

	it("passes includeRepositoryCode: false through when a caller opts out", async () => {
		mocks.retrieveRelevantContextsForSpec.mockResolvedValue([]);

		await fetchProjectContextSources({
			...BASE,
			includeRepositoryCode: false,
		});

		expect(mocks.retrieveRelevantContextsForSpec).toHaveBeenCalledWith(
			expect.objectContaining({ includeRepositoryCode: false }),
		);
		expect(mocks.listUnreadableCodebasesForSpec).not.toHaveBeenCalled();
	});

	it("emits a CODE item for an unreadable codebase alongside other context when includeRepositoryCode is true", async () => {
		mocks.retrieveRelevantContextsForSpec.mockResolvedValue([
			{
				id: "ctx_1",
				type: "DOCUMENT_PRD",
				content: "product notes",
				score: 0.8,
				sourceTitle: "PRD v2",
				metadata: {},
			},
		]);
		mocks.listUnreadableCodebasesForSpec.mockResolvedValue([
			{
				repository: "example-org/legacy-app",
				roleTag: "Legacy",
				status: "TOKEN_EXPIRED",
			},
		]);

		const sources = await fetchProjectContextSources(BASE);

		expect(sources.contextItems).toHaveLength(2);
		expect(sources.contextItems[1]).toMatchObject({
			sourceLabel: "[Role: Legacy] example-org/legacy-app",
			sourceType: "CODE",
			sourceLinkOrId: "example-org/legacy-app",
			unavailable: true,
		});
		expect(sources.contextItems[1].content).toContain("TOKEN_EXPIRED");
	});

	it("emits an unavailable notice item even when there is no other context", async () => {
		mocks.retrieveRelevantContextsForSpec.mockResolvedValue([]);
		mocks.listUnreadableCodebasesForSpec.mockResolvedValue([
			{
				repository: "example-org/legacy-app",
				roleTag: "Legacy",
				status: "TOKEN_EXPIRED",
			},
		]);

		const sources = await fetchProjectContextSources(BASE);

		expect(sources.contextItems).toHaveLength(1);
		expect(sources.contextItems[0]).toMatchObject({
			sourceLabel: "[Role: Legacy] example-org/legacy-app",
			sourceType: "CODE",
			sourceLinkOrId: "example-org/legacy-app",
			unavailable: true,
		});
	});
});

describe("fetchProjectContextSources — synced file path", () => {
	it("labels a synced file by its full repository path", async () => {
		mocks.retrieveRelevantContextsForSpec.mockResolvedValue([
			{
				id: "ctx_2",
				type: "TEXT",
				content: "architecture notes",
				score: 0.03,
				sourceTitle: "architecture.md",
				sourcePath: "docs/architecture.md",
				metadata: {},
			},
		]);

		const sources = await fetchProjectContextSources(BASE);

		expect(sources.contextItems[0].sourceLabel).toBe(
			"docs/architecture.md",
		);
	});
});

describe("system prompt — external-source precedence", () => {
	it("ranks EXTERNAL_INDEX below every internal artifact tier and warns about undated externals", () => {
		expect(UPDATE_WITH_CONTEXT_SYSTEM_PROMPT).toContain(
			"External indexed knowledge (source_type EXTERNAL_INDEX)",
		);
		expect(UPDATE_WITH_CONTEXT_SYSTEM_PROMPT).toContain(
			"undated (external index)",
		);
		// The external tier must come after the chat tier and code tier in the precedence
		// list (lowest priority).
		const chatTier = UPDATE_WITH_CONTEXT_SYSTEM_PROMPT.indexOf(
			"4) Team chats/messages",
		);
		const codeTier =
			UPDATE_WITH_CONTEXT_SYSTEM_PROMPT.indexOf("source_type CODE");
		const externalTier = UPDATE_WITH_CONTEXT_SYSTEM_PROMPT.indexOf(
			"source_type EXTERNAL_INDEX",
		);
		expect(chatTier).toBeGreaterThan(-1);
		expect(codeTier).toBeGreaterThan(chatTier);
		expect(externalTier).toBeGreaterThan(codeTier);
	});
});
