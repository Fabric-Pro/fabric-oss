/**
 * Unit tests for `retryStalledContextProcedure` (Fizzy #2886).
 *
 * Covers:
 *   - Each dispatch branch starts the workflow that produced the row, under a
 *     fresh workflow id — a stored original is re-extracted as a retry, a link
 *     is crawled again, a row holding its own text is embedded again.
 *   - A row still moving is refused (CONFLICT), so a live run is never doubled.
 *   - A live integration, whose status never moves, is refused.
 *   - NOT_FOUND for cross-tenant addressing; the org comes from the session.
 *   - A dead run's job rows are closed, so the banner's clock restarts.
 *   - A link crawl restarts with the scraper `processLink` would choose —
 *     any enabled scrape-capable provider, with its endpoint — from the
 *     organization's providers, or the user's own with no organization.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
	mockCanEditProject,
	mockLatestJob,
	mockHasProjectAccess,
	mockGetContextById,
	mockGetEnabledOrgProviders,
	mockGetEnabledUserProviders,
	mockUpdateContextExtractionStatus,
	mockOrgFindUnique,
	mockProjectContextUpdate,
	mockProjectContextUpdateMany,
	mockBackgroundJobFindMany,
	mockCreateBackgroundJob,
	mockFailBackgroundJob,
	mockTemporalWorkflowStart,
	mockDescribe,
	mockDecryptApiKey,
} = vi.hoisted(() => ({
	mockCanEditProject: vi.fn(),
	mockLatestJob: vi.fn(),
	mockHasProjectAccess: vi.fn(),
	mockGetContextById: vi.fn(),
	mockGetEnabledOrgProviders: vi.fn(),
	mockGetEnabledUserProviders: vi.fn(),
	mockUpdateContextExtractionStatus: vi.fn(),
	mockOrgFindUnique: vi.fn(),
	mockProjectContextUpdate: vi.fn(),
	mockProjectContextUpdateMany: vi.fn(),
	mockBackgroundJobFindMany: vi.fn(),
	mockCreateBackgroundJob: vi.fn(),
	mockFailBackgroundJob: vi.fn(),
	mockTemporalWorkflowStart: vi.fn(),
	mockDescribe: vi.fn(),
	mockDecryptApiKey: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	db: {
		organization: { findUnique: mockOrgFindUnique },
		projectContext: {
			update: mockProjectContextUpdate,
			updateMany: mockProjectContextUpdateMany,
		},
		backgroundJob: {
			findFirst: mockLatestJob,
			findMany: mockBackgroundJobFindMany,
		},
	},
	createBackgroundJob: mockCreateBackgroundJob,
	failBackgroundJob: mockFailBackgroundJob,
	getContextById: mockGetContextById,
	getEnabledOrganizationSearchProviders: mockGetEnabledOrgProviders,
	getEnabledUserSearchProviders: mockGetEnabledUserProviders,
	canEditProject: mockCanEditProject,
	hasProjectAccess: mockHasProjectAccess,
	seedSteps: (keys: string[]) => keys.map((key) => ({ key })),
	UPLOADED_TRANSCRIPT_PROVIDER: "file-upload",
	updateContextExtractionStatus: mockUpdateContextExtractionStatus,
}));

vi.mock("@repo/logs", () => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@repo/temporal", () => ({
	getTemporalClient: vi.fn(async () => ({
		workflow: {
			start: mockTemporalWorkflowStart,
			getHandle: () => ({ describe: mockDescribe }),
		},
	})),
}));

vi.mock("@repo/utils", async (importOriginal) => ({
	// The real provider check: which rows go back to the upload's ingest is
	// what the dispatch tests below are about.
	isTranscriptFileProvider: (
		await importOriginal<typeof import("@repo/utils")>()
	).isTranscriptFileProvider,
	decryptApiKey: mockDecryptApiKey,
}));

vi.mock("../../../../../orpc/procedures", () => {
	const builder: Record<string, unknown> = {};
	builder.use = () => builder;
	builder.route = () => builder;
	builder.input = () => builder;
	builder.handler = (fn: unknown) => ({ handler: fn });
	return {
		tenantProtectedProcedure: builder,
		resolveOrganizationId: (
			input: string | null | undefined,
			session: { activeOrganizationId?: string | null },
		) => input ?? session?.activeOrganizationId ?? undefined,
		Permissions: new Proxy({}, { get: (_t, p) => String(p) }),
		requireProjectPermission: () => (c: unknown) => c,
	};
});

type Handler = (args: {
	input: { contextId: string; projectId: string };
	context: {
		user: { id: string };
		session: { activeOrganizationId?: string };
	};
}) => Promise<{ contextId: string; dispatch: string; workflowId: string }>;

async function loadHandler(): Promise<Handler> {
	const mod = await import("../retry-stalled-context");
	return (mod.retryStalledContextProcedure as unknown as { handler: Handler })
		.handler;
}

const ORG_ID = "org_example";
const orgCtx = {
	user: { id: "user-1" },
	session: { activeOrganizationId: ORG_ID },
};
const input = { contextId: "ctx-1", projectId: "proj-1" };

/** Well past the 40-minute stall window. */
const LONG_AGO = new Date(Date.now() - 2 * 60 * 60 * 1000);

function row(overrides: Record<string, unknown> = {}) {
	return {
		id: "ctx-1",
		projectId: "proj-1",
		organizationId: ORG_ID,
		type: "FILE",
		extractionStatus: "EXTRACTING",
		updatedAt: LONG_AGO,
		s3Path: "contexts/proj-1/example-brief.pdf",
		sourceTitle: null,
		originalFilename: "example-brief.pdf",
		sourceUrl: null,
		content: "",
		metadata: null,
		urlScope: null,
		urlMaxPages: null,
		urlRefreshMode: null,
		...overrides,
	};
}

function providerRow(
	providerName: string,
	overrides: Record<string, unknown> = {},
) {
	return {
		providerName,
		encryptedApiKey: `enc-${providerName}`,
		endpoint: null,
		enabled: true,
		isDefault: false,
		priority: 1,
		createdAt: new Date("2026-01-01T00:00:00.000Z"),
		...overrides,
	};
}

const linkRow = (overrides: Record<string, unknown> = {}) =>
	row({
		type: "LINK",
		s3Path: null,
		sourceUrl: "https://example.com/docs",
		...overrides,
	});

afterEach(() => vi.unstubAllEnvs());

beforeEach(() => {
	vi.stubEnv("URL_CRAWL_OMIT_SCRAPER_KEY", undefined);
	vi.clearAllMocks();
	mockCanEditProject.mockResolvedValue(true);
	mockLatestJob.mockResolvedValue({
		workflowId: "project-context-processing-ctx-1",
	});
	mockHasProjectAccess.mockResolvedValue(true);
	mockGetContextById.mockResolvedValue(row());
	mockBackgroundJobFindMany.mockResolvedValue([]);
	mockDecryptApiKey.mockReturnValue("decrypted-fc-key");
	mockGetEnabledOrgProviders.mockResolvedValue([providerRow("firecrawl")]);
	mockGetEnabledUserProviders.mockResolvedValue([]);
	mockUpdateContextExtractionStatus.mockResolvedValue(undefined);
	mockTemporalWorkflowStart.mockResolvedValue(undefined);
	mockDescribe.mockResolvedValue({ status: { name: "COMPLETED" } });
	mockProjectContextUpdate.mockResolvedValue(undefined);
	mockProjectContextUpdateMany.mockResolvedValue({ count: 1 });
	mockCreateBackgroundJob.mockResolvedValue("job-1");
	mockFailBackgroundJob.mockResolvedValue(undefined);
});

describe("retryStalled — dispatch", () => {
	it("re-extracts a row with a stored original, as a retry, under a fresh id", async () => {
		const handler = await loadHandler();
		const result = await handler({ input, context: orgCtx });

		expect(result.dispatch).toBe("processing");
		const [name, options] = mockTemporalWorkflowStart.mock.calls[0];
		expect(name).toBe("projectContextProcessingWorkflow");
		expect(options.workflowId).toMatch(
			/^project-context-processing-ctx-1-retry-\d+$/,
		);
		expect(options.args[0]).toMatchObject({
			contextId: "ctx-1",
			projectId: "proj-1",
			userId: "user-1",
			organizationId: ORG_ID,
			isRetry: true,
		});
		// A job row for the Job Hub and for the stall clock, on the new id.
		expect(mockCreateBackgroundJob).toHaveBeenCalledWith(
			expect.objectContaining({
				kind: "CONTEXT_PROCESSING",
				workflowId: options.workflowId,
				sourceType: "projectContext",
				sourceId: "ctx-1",
				title: "example-brief.pdf",
			}),
		);
		expect(result.workflowId).toBe(options.workflowId);
	});

	it("reads an uploaded transcript again with its own workflow", async () => {
		// The document pipeline would finish the row with no transcript behind
		// it, and the digest would never show the meeting.
		mockGetContextById.mockResolvedValue(
			row({
				type: "MEETING_TRANSCRIPT",
				metadata: { provider: "file-upload" },
				s3Path: "projects/proj-1/ctx.vtt",
			}),
		);
		const handler = await loadHandler();
		const result = await handler({ input, context: orgCtx });

		expect(result.dispatch).toBe("transcript");
		const [name, options] = mockTemporalWorkflowStart.mock.calls[0];
		expect(name).toBe("uploadedTranscriptIngestWorkflow");
		expect(options.workflowId).toMatch(
			/^uploaded-transcript-ingest-ctx-1-retry-\d+$/,
		);
		expect(options.args[0]).toEqual({
			contextId: "ctx-1",
			projectId: "proj-1",
			userId: "user-1",
			organizationId: ORG_ID,
		});
	});

	it("reads a transcript from a OneDrive folder again with the same workflow (#3507)", async () => {
		mockGetContextById.mockResolvedValue(
			row({
				type: "MEETING_TRANSCRIPT",
				metadata: { provider: "onedrive-folder" },
				s3Path: "projects/proj-1/ctx.vtt",
			}),
		);
		const handler = await loadHandler();
		const result = await handler({ input, context: orgCtx });

		expect(result.dispatch).toBe("transcript");
		expect(mockTemporalWorkflowStart.mock.calls[0]?.[0]).toBe(
			"uploadedTranscriptIngestWorkflow",
		);
	});

	it("treats a Google Doc as a stored original, not a live integration", async () => {
		mockGetContextById.mockResolvedValue(
			row({
				type: "INTEGRATION",
				metadata: { source: "google-docs" },
				s3Path: "contexts/proj-1/google-doc.md",
			}),
		);
		const handler = await loadHandler();
		const result = await handler({ input, context: orgCtx });

		expect(result.dispatch).toBe("processing");
	});

	it("crawls a link again and stamps the crawl for the cancel door", async () => {
		mockGetContextById.mockResolvedValue(
			row({
				type: "LINK",
				s3Path: null,
				sourceUrl: "https://example.com/docs",
				sourceTitle: "Example docs",
				urlScope: "PATH_PREFIX",
				urlMaxPages: 50,
			}),
		);
		const handler = await loadHandler();
		const result = await handler({ input, context: orgCtx });

		expect(result.dispatch).toBe("crawl");
		const [name, options] = mockTemporalWorkflowStart.mock.calls[0];
		expect(name).toBe("urlSourceCrawlWorkflow");
		expect(options.workflowId).toMatch(/^url-crawl-ctx-1-retry-\d+$/);
		expect(options.args[0]).toMatchObject({
			contextId: "ctx-1",
			url: "https://example.com/docs",
			scope: "PATH_PREFIX",
			maxPages: 50,
			apiKey: "decrypted-fc-key",
			providerName: "firecrawl",
			mode: "manual-resync",
		});
		expect(mockProjectContextUpdate).toHaveBeenCalledWith({
			where: { id: "ctx-1" },
			data: { urlActiveWorkflowId: options.workflowId },
		});
		expect(mockCreateBackgroundJob).not.toHaveBeenCalled();
	});

	it("refuses a link retry while the crawl the row names is still running", async () => {
		mockGetContextById.mockResolvedValue(
			row({
				type: "LINK",
				s3Path: null,
				sourceUrl: "https://example.com/docs",
				urlActiveWorkflowId: "url-crawl-ctx-1-resync-1",
			}),
		);
		mockDescribe.mockResolvedValue({ status: { name: "RUNNING" } });
		const handler = await loadHandler();

		await expect(handler({ input, context: orgCtx })).rejects.toMatchObject(
			{ code: "CONFLICT" },
		);
		expect(mockProjectContextUpdateMany).not.toHaveBeenCalled();
		expect(mockTemporalWorkflowStart).not.toHaveBeenCalled();
	});

	it("crawls again when the named crawl is gone from Temporal", async () => {
		mockGetContextById.mockResolvedValue(
			row({
				type: "LINK",
				s3Path: null,
				sourceUrl: "https://example.com/docs",
				urlActiveWorkflowId: "url-crawl-ctx-1-resync-1",
			}),
		);
		mockDescribe.mockRejectedValue(new Error("workflow not found"));
		const handler = await loadHandler();

		const result = await handler({ input, context: orgCtx });

		expect(result.dispatch).toBe("crawl");
	});

	it("refuses a link retry with no scrape provider, leaving the row untouched", async () => {
		mockGetContextById.mockResolvedValue(linkRow());
		mockGetEnabledOrgProviders.mockResolvedValue([]);
		const handler = await loadHandler();

		await expect(handler({ input, context: orgCtx })).rejects.toMatchObject(
			{
				code: "BAD_REQUEST",
				data: { code: "SCRAPE_PROVIDER_NOT_CONFIGURED" },
			},
		);
		expect(mockProjectContextUpdateMany).not.toHaveBeenCalled();
		expect(mockTemporalWorkflowStart).not.toHaveBeenCalled();
	});

	it("restarts a single-page link with a non-Firecrawl provider when it is the only one", async () => {
		mockGetContextById.mockResolvedValue(
			linkRow({ urlScope: "SINGLE_PAGE" }),
		);
		mockGetEnabledOrgProviders.mockResolvedValue([providerRow("jina")]);
		mockDecryptApiKey.mockImplementation((v: string) => `dec:${v}`);
		const handler = await loadHandler();

		const result = await handler({ input, context: orgCtx });

		expect(result.dispatch).toBe("crawl");
		const [, options] = mockTemporalWorkflowStart.mock.calls[0];
		expect(options.args[0]).toMatchObject({
			apiKey: "dec:enc-jina",
			providerName: "jina",
		});
		expect(options.args[0]).not.toHaveProperty("providerEndpoint");
	});

	it.each([undefined, "true"])(
		"forwards Cloudflare fields to the stalled crawl retry (switch %s)",
		async (setting) => {
			vi.stubEnv("URL_CRAWL_OMIT_SCRAPER_KEY", setting);
			mockGetContextById.mockResolvedValue(
				linkRow({ urlScope: "SINGLE_PAGE" }),
			);
			mockGetEnabledOrgProviders.mockResolvedValue([
				providerRow("cloudflare", { endpoint: "account-123" }),
			]);
			const handler = await loadHandler();

			await handler({ input, context: orgCtx });

			expect(mockTemporalWorkflowStart.mock.calls[0]?.[0]).toBe(
				"urlSourceCrawlWorkflow",
			);
			const args =
				mockTemporalWorkflowStart.mock.calls[0]?.[1]?.args?.[0];
			expect(args).toHaveProperty("providerName", "cloudflare");
			if (setting === "true") {
				expect(args).not.toHaveProperty("apiKey");
				expect(args).not.toHaveProperty("providerEndpoint");
			} else {
				expect(args).toHaveProperty("apiKey", "decrypted-fc-key");
				expect(args).toHaveProperty("providerEndpoint", "account-123");
			}
			if (setting === "true") {
				expect(mockDecryptApiKey).not.toHaveBeenCalled();
			}
		},
	);

	it("refuses a path-prefix link retry when only a scrape-only provider is enabled", async () => {
		mockGetContextById.mockResolvedValue(
			linkRow({ urlScope: "PATH_PREFIX" }),
		);
		mockGetEnabledOrgProviders.mockResolvedValue([providerRow("jina")]);
		const handler = await loadHandler();

		await expect(handler({ input, context: orgCtx })).rejects.toMatchObject(
			{
				code: "BAD_REQUEST",
				data: { code: "CRAWL_PROVIDER_NOT_CONFIGURED" },
			},
		);
		expect(mockProjectContextUpdateMany).not.toHaveBeenCalled();
		expect(mockTemporalWorkflowStart).not.toHaveBeenCalled();
	});

	it("reads the user's providers, never the organization's, with no organization", async () => {
		mockGetContextById.mockResolvedValue(
			linkRow({ organizationId: null, urlScope: "SINGLE_PAGE" }),
		);
		mockGetEnabledOrgProviders.mockResolvedValue([
			providerRow("firecrawl"),
		]);
		mockGetEnabledUserProviders.mockResolvedValue([providerRow("exa")]);
		const handler = await loadHandler();

		await handler({
			input,
			context: { user: { id: "user-1" }, session: {} },
		});

		expect(mockGetEnabledUserProviders).toHaveBeenCalledWith("user-1");
		expect(mockGetEnabledOrgProviders).not.toHaveBeenCalled();
		const [, options] = mockTemporalWorkflowStart.mock.calls[0];
		expect(options.args[0]).toMatchObject({ providerName: "exa" });
	});

	it("embeds a row holding its own text again, without shipping the body", async () => {
		mockGetContextById.mockResolvedValue(
			row({ type: "TEXT", s3Path: null, content: "Example notes" }),
		);
		const handler = await loadHandler();
		const result = await handler({ input, context: orgCtx });

		expect(result.dispatch).toBe("embedding");
		const [name, options] = mockTemporalWorkflowStart.mock.calls[0];
		expect(name).toBe("contextEmbeddingWorkflow");
		expect(options.workflowId).toMatch(/^context-embedding-ctx-1-\d+$/);
		expect(options.args[0]).toMatchObject({
			contextId: "ctx-1",
			type: "TEXT",
		});
		expect(options.args[0]).not.toHaveProperty("content");
	});

	it("refuses a row with nothing stored to retry from", async () => {
		mockGetContextById.mockResolvedValue(
			row({ type: "TEXT", s3Path: null, content: "  " }),
		);
		const handler = await loadHandler();

		await expect(handler({ input, context: orgCtx })).rejects.toMatchObject(
			{ code: "BAD_REQUEST" },
		);
		expect(mockTemporalWorkflowStart).not.toHaveBeenCalled();
	});

	it("uses a fresh id on every retry", async () => {
		const handler = await loadHandler();
		const nowSpy = vi.spyOn(Date, "now");
		nowSpy.mockReturnValueOnce(1_000);
		await handler({ input, context: orgCtx });
		nowSpy.mockReturnValueOnce(2_000);
		await handler({ input, context: orgCtx });
		nowSpy.mockRestore();

		const ids = mockTemporalWorkflowStart.mock.calls.map(
			([, options]) => options.workflowId,
		);
		expect(ids[0]).not.toBe(ids[1]);
	});
});

describe("retryStalled — the row is restarted cleanly", () => {
	it("claims the row back to PENDING, only as it was read, and clears the dead run's message", async () => {
		const handler = await loadHandler();
		await handler({ input, context: orgCtx });

		expect(mockProjectContextUpdateMany).toHaveBeenCalledWith({
			where: {
				id: "ctx-1",
				updatedAt: LONG_AGO,
				extractionStatus: { in: ["PENDING", "EXTRACTING"] },
			},
			data: { extractionStatus: "PENDING", extractionError: null },
		});
		expect(
			mockProjectContextUpdateMany.mock.invocationCallOrder[0],
		).toBeLessThan(mockTemporalWorkflowStart.mock.invocationCallOrder[0]);
	});

	it("refuses a second retry that lost the claim, starting nothing", async () => {
		// Two presses both passed the checks; the other one's claim moved
		// `updatedAt` first, so this one matches no row.
		mockProjectContextUpdateMany.mockResolvedValue({ count: 0 });
		mockBackgroundJobFindMany.mockResolvedValue([
			{
				workflowId: "project-context-processing-ctx-1",
				heartbeatAt: LONG_AGO,
			},
		]);
		const handler = await loadHandler();

		await expect(handler({ input, context: orgCtx })).rejects.toMatchObject(
			{ code: "CONFLICT" },
		);
		expect(mockTemporalWorkflowStart).not.toHaveBeenCalled();
		expect(mockCreateBackgroundJob).not.toHaveBeenCalled();
		// Claimed before the stale jobs are closed, so a loser closes none.
		expect(mockFailBackgroundJob).not.toHaveBeenCalled();
	});

	it("closes the dead run's job rows, whose heartbeat would keep the banner up", async () => {
		mockGetContextById.mockResolvedValue(row({ updatedAt: new Date() }));
		mockBackgroundJobFindMany.mockResolvedValue([
			{
				workflowId: "project-context-processing-ctx-1",
				heartbeatAt: LONG_AGO,
			},
		]);
		const handler = await loadHandler();
		await handler({ input, context: orgCtx });

		expect(mockBackgroundJobFindMany.mock.calls[0][0].where).toMatchObject({
			projectId: "proj-1",
			kind: "CONTEXT_PROCESSING",
			status: "RUNNING",
			sourceType: "projectContext",
			sourceId: "ctx-1",
		});
		expect(mockFailBackgroundJob).toHaveBeenCalledWith(
			{
				workflowId: "project-context-processing-ctx-1",
				sourceId: "ctx-1",
			},
			expect.objectContaining({ errorClass: "TimedOut" }),
		);
	});

	it("marks the row failed, not processing, when the workflow cannot start", async () => {
		mockTemporalWorkflowStart.mockRejectedValue(new Error("temporal down"));
		const handler = await loadHandler();

		await expect(handler({ input, context: orgCtx })).rejects.toMatchObject(
			{ code: "INTERNAL_SERVER_ERROR" },
		);
		expect(mockUpdateContextExtractionStatus).toHaveBeenLastCalledWith(
			"ctx-1",
			"FAILED",
			expect.objectContaining({
				extractionError: expect.stringContaining("temporal down"),
			}),
		);
	});
});

describe("retryStalled — refusals", () => {
	it("refuses a row still being written, so a live run is never doubled", async () => {
		mockGetContextById.mockResolvedValue(row({ updatedAt: new Date() }));
		const handler = await loadHandler();

		await expect(handler({ input, context: orgCtx })).rejects.toMatchObject(
			{ code: "CONFLICT" },
		);
		expect(mockProjectContextUpdateMany).not.toHaveBeenCalled();
		expect(mockTemporalWorkflowStart).not.toHaveBeenCalled();
	});

	it("refuses a stale row whose job is still heartbeating", async () => {
		mockBackgroundJobFindMany.mockResolvedValue([
			{
				workflowId: "project-context-processing-ctx-1",
				heartbeatAt: new Date(),
			},
		]);
		const handler = await loadHandler();

		await expect(handler({ input, context: orgCtx })).rejects.toMatchObject(
			{ code: "CONFLICT" },
		);
		expect(mockFailBackgroundJob).not.toHaveBeenCalled();
	});

	it("refuses a live integration, whose status never moves", async () => {
		mockGetContextById.mockResolvedValue(
			row({
				type: "INTEGRATION",
				s3Path: null,
				extractionStatus: "PENDING",
				metadata: { provider: "SLACK" },
			}),
		);
		const handler = await loadHandler();

		await expect(handler({ input, context: orgCtx })).rejects.toMatchObject(
			{ code: "BAD_REQUEST" },
		);
		expect(mockTemporalWorkflowStart).not.toHaveBeenCalled();
	});

	it("refuses a row that already settled", async () => {
		mockGetContextById.mockResolvedValue(
			row({ extractionStatus: "COMPLETED" }),
		);
		const handler = await loadHandler();

		await expect(handler({ input, context: orgCtx })).rejects.toMatchObject(
			{ code: "BAD_REQUEST" },
		);
	});

	it("returns NOT_FOUND for a row outside the caller's tenant, filtered by the session's org", async () => {
		mockGetContextById.mockResolvedValue(null);
		const handler = await loadHandler();

		await expect(handler({ input, context: orgCtx })).rejects.toMatchObject(
			{ code: "NOT_FOUND" },
		);
		expect(mockGetContextById).toHaveBeenCalledWith("ctx-1", "proj-1", {
			userId: "user-1",
			organizationId: ORG_ID,
		});
		expect(mockTemporalWorkflowStart).not.toHaveBeenCalled();
	});

	it("refuses a caller without project access", async () => {
		mockHasProjectAccess.mockResolvedValue(false);
		const handler = await loadHandler();

		await expect(handler({ input, context: orgCtx })).rejects.toMatchObject(
			{ code: "FORBIDDEN" },
		);
		expect(mockGetContextById).not.toHaveBeenCalled();
	});
});

describe("Notion retries", () => {
	it.each(["PENDING", "FAILED"])(
		"embeds a %s Notion page",
		async (extractionStatus) => {
			mockGetContextById.mockResolvedValue(
				row({
					type: "INTEGRATION",
					extractionStatus,
					updatedAt: LONG_AGO,
					s3Path: null,
					content: "Example page",
					qdrantId: null,
					embeddedAt: null,
					metadata: {
						provider: "notion",
						notionPageId: "page-example",
						notionType: "page",
						dataConnectionId: "connection-example",
						sourceTitle: "Example",
						sourceUrl: "https://example.com/page",
					},
				}),
			);
			const handler = await loadHandler();
			await expect(
				handler({ input, context: orgCtx }),
			).resolves.toMatchObject({ dispatch: "embedding" });
			expect(mockProjectContextUpdateMany).toHaveBeenCalledWith(
				expect.objectContaining({
					where: expect.objectContaining({
						extractionStatus: {
							in:
								extractionStatus === "FAILED"
									? ["FAILED"]
									: ["PENDING"],
						},
					}),
				}),
			);

			expect(mockTemporalWorkflowStart).toHaveBeenCalledWith(
				"contextEmbeddingWorkflow",
				expect.objectContaining({
					taskQueue: "project-documents",
					args: [
						expect.objectContaining({
							organizationId: ORG_ID,
							content: "Example page",
							type: "INTEGRATION",
						}),
					],
				}),
			);
		},
	);
	it.each(["", " \n\t"])("refuses blank Notion %j", async (content) => {
		mockGetContextById.mockResolvedValue(
			row({
				type: "INTEGRATION",
				content,
				metadata: { provider: "notion" },
			}),
		);
		const handler = await loadHandler();
		await expect(handler({ input, context: orgCtx })).rejects.toMatchObject(
			{
				code: "BAD_REQUEST",
				message: expect.stringContaining(
					"Remove it and add the page again",
				),
			},
		);
		expect(mockTemporalWorkflowStart).not.toHaveBeenCalled();
	});
});

it.each([
	{ qdrantId: "point-example" },
	{ embeddedAt: new Date() },
	{ extractionStatus: "COMPLETED" },
	{ extractionStatus: "EXTRACTING" },
])("refuses an ineligible Notion state %j", async (overrides) => {
	mockGetContextById.mockResolvedValue(
		row({
			type: "INTEGRATION",
			extractionStatus: "PENDING",
			content: "Example page",
			metadata: { provider: "notion" },
			...overrides,
		}),
	);
	const handler = await loadHandler();
	await expect(handler({ input, context: orgCtx })).rejects.toMatchObject({
		code: "BAD_REQUEST",
	});
	expect(mockTemporalWorkflowStart).not.toHaveBeenCalled();
});

it.each(["SLACK", "MICROSOFT_TEAMS"])(
	"keeps refusing %s integration retries",
	async (provider) => {
		mockGetContextById.mockResolvedValue(
			row({
				type: "INTEGRATION",
				extractionStatus: "FAILED",
				content: "Example text",
				metadata: { provider },
			}),
		);
		const handler = await loadHandler();
		await expect(handler({ input, context: orgCtx })).rejects.toMatchObject(
			{
				code: "BAD_REQUEST",
				message:
					"This source is a live connection with no processing to retry.",
			},
		);
		expect(mockTemporalWorkflowStart).not.toHaveBeenCalled();
	},
);
it("does not retry a Notion source with a live job heartbeat", async () => {
	mockGetContextById.mockResolvedValue(
		row({
			type: "INTEGRATION",
			extractionStatus: "PENDING",
			content: "Example page",
			metadata: { provider: "notion" },
		}),
	);
	mockBackgroundJobFindMany.mockResolvedValue([
		{ workflowId: "workflow-example", heartbeatAt: new Date() },
	]);
	const handler = await loadHandler();
	await expect(handler({ input, context: orgCtx })).rejects.toMatchObject({
		code: "CONFLICT",
	});
	expect(mockTemporalWorkflowStart).not.toHaveBeenCalled();
});

it.each(["PENDING", "FAILED"])(
	"refuses a recent %s Notion embedding",
	async (extractionStatus) => {
		mockGetContextById.mockResolvedValue(
			row({
				type: "INTEGRATION",
				extractionStatus,
				updatedAt: new Date(),
				content: "Example page",
				metadata: { provider: "notion" },
			}),
		);
		const handler = await loadHandler();
		await expect(handler({ input, context: orgCtx })).rejects.toMatchObject(
			{ code: "CONFLICT" },
		);
		expect(mockTemporalWorkflowStart).not.toHaveBeenCalled();
	},
);
it("refuses FAILED within the full 15-minute 3-second retry window", async () => {
	mockGetContextById.mockResolvedValue(
		row({
			type: "INTEGRATION",
			extractionStatus: "FAILED",
			updatedAt: new Date(Date.now() - 15 * 60 * 1000),
			content: "Example page",
			metadata: { provider: "notion" },
		}),
	);
	const handler = await loadHandler();
	await expect(handler({ input, context: orgCtx })).rejects.toMatchObject({
		code: "CONFLICT",
	});
});

describe("retry a failed direct upload", () => {
	beforeEach(() => {
		mockGetContextById.mockResolvedValue(
			row({
				extractionStatus: "FAILED",
				metadata: { uploadedBy: "user-1" },
				updatedAt: new Date(),
			}),
		);
		mockDescribe.mockResolvedValue({ status: { name: "FAILED" } });
	});
	it("reads the stored file again without clearing data or creating a second source", async () => {
		const handler = await loadHandler();
		await handler({ input, context: orgCtx });
		expect(mockLatestJob).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({
					projectId: input.projectId,
					organizationId: ORG_ID,
					sourceId: input.contextId,
				}),
			}),
		);
		expect(mockProjectContextUpdateMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({
					extractionStatus: { in: ["FAILED"] },
					content: "",
					updatedAt: expect.any(Date),
				}),
				data: {
					extractionStatus: "EXTRACTING",
					extractionError: null,
					metadata: {
						uploadedBy: "user-1",
						uploadRetryId: expect.stringMatching(
							/^project-context-processing-ctx-1-retry-/,
						),
					},
				},
			}),
		);
		expect(
			mockTemporalWorkflowStart.mock.calls[0][1].args[0],
		).toMatchObject({
			contextId: input.contextId,
			organizationId: ORG_ID,
			isRetry: false,
		});
	});
	it.each([
		"RUNNING",
		"COMPLETED",
		"unknown",
		"no job but running",
		"heartbeat",
		"viewer",
		"race",
		"document",
		"retained text",
		"excluded",
	])("refuses unsafe retry (%s)", async (reason) => {
		if (reason === "viewer") {
			mockCanEditProject.mockResolvedValue(false);
		}
		if (reason === "no job but running") {
			mockDescribe.mockResolvedValue({ status: { name: "RUNNING" } });
			mockLatestJob.mockResolvedValue(null);
		}
		if (reason === "unknown") {
			mockDescribe.mockRejectedValue(new Error("Unavailable"));
		}
		if (reason === "RUNNING" || reason === "COMPLETED") {
			mockDescribe.mockResolvedValue({ status: { name: reason } });
		}
		if (reason === "heartbeat") {
			mockBackgroundJobFindMany.mockResolvedValue([
				{ heartbeatAt: new Date() },
			]);
		}
		if (reason === "race") {
			mockProjectContextUpdateMany.mockResolvedValue({ count: 0 });
		}
		const invalid = ["document", "retained text", "excluded"].includes(
			reason,
		);
		if (invalid) {
			mockGetContextById.mockResolvedValue(
				row({
					extractionStatus: "FAILED",
					metadata: {
						uploadedBy: "user-1",
						documentTag: reason === "document" ? "PRD" : undefined,
					},
					content: reason === "retained text" ? "Retain" : "",
					indexingExcluded: reason === "excluded",
				}),
			);
		}
		const handler = await loadHandler();
		await expect(handler({ input, context: orgCtx })).rejects.toMatchObject(
			{
				code:
					reason === "viewer"
						? "FORBIDDEN"
						: invalid
							? "BAD_REQUEST"
							: "CONFLICT",
			},
		);
		expect(mockTemporalWorkflowStart).not.toHaveBeenCalled();
		if (reason !== "race") {
			expect(mockProjectContextUpdateMany).not.toHaveBeenCalled();
		}
	});
	it.each(["CANCELLED", "TERMINATED", "TIMED_OUT", "expired"])(
		"allows an explicit retry after %s even when job logging failed",
		async (reason) => {
			mockLatestJob.mockResolvedValue(null);
			if (reason === "expired") {
				mockDescribe.mockRejectedValue(
					Object.assign(new Error("Gone"), {
						name: "WorkflowNotFoundError",
					}),
				);
			} else {
				mockDescribe.mockResolvedValue({ status: { name: reason } });
			}
			await (await loadHandler())({ input, context: orgCtx });
			expect(mockDescribe).toHaveBeenCalledTimes(1);
			expect(mockTemporalWorkflowStart).toHaveBeenCalledTimes(1);
		},
	);

	it.each(["FAILED", "EXTRACTING"])(
		"checks a claimed retry missing from job history while %s",
		async (extractionStatus) => {
			mockGetContextById.mockResolvedValue(
				row({
					extractionStatus,
					metadata: {
						uploadedBy: "user-1",
						uploadRetryId:
							"project-context-processing-ctx-1-retry-123",
					},
				}),
			);
			mockDescribe
				.mockResolvedValueOnce({ status: { name: "FAILED" } })
				.mockResolvedValueOnce({ status: { name: "RUNNING" } });
			await expect(
				(await loadHandler())({ input, context: orgCtx }),
			).rejects.toMatchObject({ code: "CONFLICT" });
			expect(mockTemporalWorkflowStart).not.toHaveBeenCalled();
			expect(mockProjectContextUpdateMany).not.toHaveBeenCalled();
		},
	);

	it("does not overwrite the workflow status on a lost start acknowledgement", async () => {
		mockTemporalWorkflowStart.mockRejectedValueOnce(
			new Error("Connection lost"),
		);
		await expect(
			(await loadHandler())({ input, context: orgCtx }),
		).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
		expect(mockUpdateContextExtractionStatus).not.toHaveBeenCalled();
	});
});
