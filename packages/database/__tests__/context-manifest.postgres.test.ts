import { createHash } from "node:crypto";
import { Client } from "pg";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

const m = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("../prisma/client", async () => ({
	Prisma: (await import("../prisma/generated/client")).Prisma,
	db: {
		projectContext: { findMany: vi.fn() },
		$queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) =>
			m.query(Prisma.sql(strings, ...values)),
	},
}));
vi.mock("../src/tenant-db", () => ({
	withRLSContext: (_db: unknown, callback: (tx: unknown) => unknown) =>
		callback({ $queryRaw: m.query }),
}));

import { db } from "../prisma/client";
import { Prisma } from "../prisma/generated/client";
import { listContextManifestMetadata } from "../prisma/queries/projects/context-manifest";
import { listContexts } from "../prisma/queries/projects/contexts";

const scope = {
	userId: "example-user",
	organizationId: "example-org",
	projectId: "example-project",
	limit: 20,
	offset: 0,
	includeCodeContexts: false,
};
const configuredUrl =
	process.env.CONTEXT_MANIFEST_SQL_TEST_URL ??
	(process.env.RUN_DB_INTEGRATION === "1"
		? process.env.DATABASE_URL
		: undefined);

describe("context manifest metadata admission", () => {
	beforeEach(() => m.query.mockReset());
	it.each([
		{ limit: 51 },
		{ limit: 0 },
		{ offset: -1 },
		{ offset: 1.5 },
		{ organizationId: "" },
	])("fails closed before SQL on invalid scope/page %j", async (change) => {
		await expect(
			listContextManifestMetadata({ ...scope, ...change }),
		).rejects.toThrow("Invalid context manifest");
		expect(m.query).not.toHaveBeenCalled();
	});
});
/** Production parameterized SQL on session-local TEMP tables; not a production-role RLS certification. */
describe.skipIf(!configuredUrl)(
	"Context manifest metadata SQL on PostgreSQL",
	() => {
		let client: Client;
		beforeAll(async () => {
			if (
				!configuredUrl ||
				!["localhost", "127.0.0.1", "[::1]"].includes(
					new URL(configuredUrl).hostname,
				)
			) {
				throw new Error(
					"Context manifest SQL tests require explicit loopback PostgreSQL.",
				);
			}
			client = new Client({ connectionString: configuredUrl });
			await client.connect();
			await client.query(`
			CREATE TEMP TABLE project_context (id text PRIMARY KEY, "projectId" text, "organizationId" text, type text DEFAULT 'TEXT', content text DEFAULT '', "sourceTitle" text, "originalFilename" text, "extractionStatus" text DEFAULT 'COMPLETED', "indexingExcluded" boolean DEFAULT false, "urlScope" text, metadata jsonb, "contentUpdatedAt" timestamptz, "extractedAt" timestamptz, "createdAt" timestamptz DEFAULT '2026-01-01', "updatedAt" timestamptz DEFAULT '2026-01-01');
			CREATE TEMP TABLE project_context_url_page (id text, "parentContextId" text, "projectId" text, "organizationId" text, content text, "pageUrl" text, "pageTitle" text);
			CREATE TEMP TABLE project_context_conversation_bundle (id text, "parentContextId" text, "projectId" text, "organizationId" text, content text, "createdAt" timestamptz DEFAULT now());
		`);
		});
		afterAll(async () => {
			await client?.end();
		});
		beforeEach(async () => {
			m.query.mockImplementation(
				async (sql: { text: string; values: unknown[] }) =>
					(await client.query(sql.text, sql.values)).rows,
			);
			await client.query(
				"TRUNCATE pg_temp.project_context, pg_temp.project_context_url_page, pg_temp.project_context_conversation_bundle",
			);
		});
		async function insert(
			id: string,
			content = "Exact 😀\n",
			fields: {
				type?: string;
				organizationId?: string;
				status?: string;
				metadata?: unknown;
				urlScope?: string;
				indexingExcluded?: boolean;
			} = {},
		) {
			await client.query(
				'INSERT INTO pg_temp.project_context (id,"projectId","organizationId",type,content,"sourceTitle","extractionStatus",metadata,"urlScope","indexingExcluded") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
				[
					id,
					scope.projectId,
					fields.organizationId ?? scope.organizationId,
					fields.type ?? "TEXT",
					content,
					"Example source",
					fields.status ?? "COMPLETED",
					fields.metadata ?? null,
					fields.urlScope ?? null,
					fields.indexingExcluded ?? false,
				],
			);
		}
		it("prioritizes newly edited sources for briefs without moving public pages", async () => {
			await insert("earlier");
			await insert("later");
			await insert("outside", "hidden", { organizationId: "other-org" });
			await client.query(`
				UPDATE pg_temp.project_context SET
					"createdAt" = CASE WHEN id = 'earlier' THEN '2025-01-01' ELSE '2025-06-01' END::timestamptz,
					"contentUpdatedAt" = CASE WHEN id = 'earlier' THEN '2025-12-01' END::timestamptz,
					"updatedAt" = CASE WHEN id = 'later' THEN '2026-03-01' ELSE '2025-12-01' END::timestamptz
			`);
			const first = { ...scope, limit: 1 };
			expect(await listContextManifestMetadata(first)).toMatchObject({
				rows: [{ sourceId: "later" }],
				total: 2,
				hasMore: true,
			});
			expect(
				await listContextManifestMetadata({
					...first,
					recentlyUpdated: true,
				}),
			).toMatchObject({
				rows: [{ sourceId: "earlier" }],
				total: 2,
				hasMore: true,
			});
		});
		it("returns exact inline UTF-8 hashes/bytes, bounded titles and no body/provider/storage bytes", async () => {
			const text = "Exact 😀\n";
			await insert("source-a", text, {
				metadata: { token: "private-example-token" },
				indexingExcluded: true,
			});
			await client.query(
				'UPDATE pg_temp.project_context SET "sourceTitle" = $1',
				["x".repeat(500)],
			);
			const result = await listContextManifestMetadata(scope);
			expect(result.rows[0]).toMatchObject({
				sourceId: "source-a",
				revision: createHash("sha256").update(text).digest("hex"),
				byteLength: Buffer.byteLength(text),
				hasText: true,
				indexingExcluded: true,
				hasLifecycle: true,
			});
			expect(result.rows[0]?.title).toHaveLength(240);
			expect(result.rows[0]).not.toHaveProperty("content");
			expect(result.rows[0]).not.toHaveProperty("metadata");
			expect(JSON.stringify(result)).not.toContain(text);
			expect(JSON.stringify(result)).not.toContain("private-example");
		});
		it("uses deterministic unique ordering and bounded continuation; code-index omission is explicit", async () => {
			await insert("source-a");
			await insert("source-b");
			await insert("source-code", "Indexed source", {
				type: "CODE_FILE",
			});
			const first = await listContextManifestMetadata({
				...scope,
				limit: 1,
			});
			const second = await listContextManifestMetadata({
				...scope,
				limit: 1,
				offset: 1,
			});
			expect(first).toMatchObject({
				total: 2,
				excludedCodeContexts: 1,
				hasMore: true,
			});
			expect(first.rows.map((row) => row.sourceId)).toEqual(["source-b"]);
			expect(second.rows.map((row) => row.sourceId)).toEqual([
				"source-a",
			]);
			expect(
				(
					await listContextManifestMetadata({
						...scope,
						type: "CODE_FILE",
					})
				).rows.map((row) => row.sourceId),
			).toEqual(["source-code"]);
		});
		it("does not hash partial, oversized or whitespace-only inline bodies; NULL LINK scope stays inline", async () => {
			await insert("source-pending", "Retained old content", {
				status: "PENDING",
			});
			await insert("source-big", "x".repeat(98305));
			await insert("source-big-space", " ".repeat(98305));
			await insert("source-empty", "\u00a0\uFEFF\n\t");
			await insert("source-link", "Single-page text", { type: "LINK" });
			const result = await listContextManifestMetadata(scope);
			for (const id of [
				"source-pending",
				"source-big",
				"source-big-space",
				"source-empty",
			]) {
				expect(
					result.rows.find((row) => row.sourceId === id)?.revision,
				).toBeNull();
			}
			// Oversized text is deferred to canonical inspection without trimming it.
			expect(
				result.rows.find((row) => row.sourceId === "source-big-space"),
			).toMatchObject({
				hasText: true,
				byteLength: 98305,
				revision: null,
			});
			expect(
				result.rows.find((row) => row.sourceId === "source-empty")
					?.hasText,
			).toBe(false);
			expect(
				result.rows.find((row) => row.sourceId === "source-link"),
			).toMatchObject({
				bodyKind: "inline",
				revision: createHash("sha256")
					.update("Single-page text")
					.digest("hex"),
			});
		});
		it("never uses parent hashes for child-backed sources and scopes children to exact tenant/project", async () => {
			await insert("source-bundle", "Parent fallback", {
				type: "INTEGRATION",
				status: "PENDING",
			});
			await client.query(
				"INSERT INTO pg_temp.project_context_conversation_bundle VALUES ($1,$2,$3,$4,$5)",
				[
					"bundle-example",
					"source-bundle",
					scope.projectId,
					scope.organizationId,
					"Captured source",
				],
			);
			await insert("source-crawl", "Parent should be ignored", {
				type: "LINK",
				urlScope: "PATH_PREFIX",
			});
			await client.query(
				"INSERT INTO pg_temp.project_context_url_page VALUES ($1,$2,$3,$4,$5)",
				[
					"page-example",
					"source-crawl",
					scope.projectId,
					"other-org",
					"Wrong tenant page",
				],
			);
			const result = await listContextManifestMetadata(scope);
			expect(
				result.rows.find((row) => row.sourceId === "source-bundle"),
			).toMatchObject({
				bodyKind: "composite",
				hasText: true,
				revision: null,
				byteLength: null,
				hasLifecycle: false,
			});
			expect(
				result.rows.find((row) => row.sourceId === "source-crawl"),
			).toMatchObject({
				bodyKind: "composite",
				hasText: false,
				revision: null,
			});
		});
		async function listSource(id: string) {
			// Only the ORM lookup is mocked. The production statistics statement
			// runs on the same PostgreSQL rows as manifest discovery.
			const { rows } = await client.query(
				"SELECT id,type FROM pg_temp.project_context WHERE id=$1",
				[id],
			);
			vi.mocked(db.projectContext.findMany).mockResolvedValueOnce(rows);
			return (
				await listContexts({
					projectId: scope.projectId,
					limit: "none",
				})
			).contexts[0];
		}
		it("correlates each mixed list row and excludes children of unscoped parents", async () => {
			await insert("note", "A note");
			await insert("channel", "", { type: "INTEGRATION" });
			await insert("crawl", "ignored", {
				type: "LINK",
				urlScope: "PATH_PREFIX",
			});
			await insert("unscoped", "", { type: "INTEGRATION" });
			await client.query(`UPDATE pg_temp.project_context SET "organizationId"=NULL WHERE id='unscoped';
				INSERT INTO pg_temp.project_context_conversation_bundle VALUES
				('one','channel','example-project','example-org','captured'),
				('two','unscoped','example-project',NULL,'outside')`);
			const { rows } = await client.query(
				"SELECT id,type FROM pg_temp.project_context ORDER BY id",
			);
			vi.mocked(db.projectContext.findMany).mockResolvedValueOnce(rows);
			const list = await listContexts({
				projectId: scope.projectId,
				limit: "none",
			});
			expect(
				list.contexts.map((row) => [row.id, row.directReadState]),
			).toEqual([
				["channel", "captured"],
				["crawl", "empty"],
				["note", "inline"],
				["unscoped", "empty"],
			]);
			expect((await listContextManifestMetadata(scope)).total).toBe(3);
		});
		it("measures UTF-8 bytes for direct inspection independently of preview length", async () => {
			await insert("note", "🌱".repeat(24577));
			expect(await listSource("note")).toMatchObject({
				directReadState: "too_large",
				contentLength: 24577,
			});
		});
		it("includes crawl titles, URLs and page separators in both size checks", async () => {
			await insert("crawl", "ignored", {
				type: "LINK",
				urlScope: "PATH_PREFIX",
			});
			await client.query(`INSERT INTO pg_temp.project_context_url_page VALUES
				('other','crawl','other-project','example-org','no','https://example.org',NULL),
				('outside','crawl','example-project','other-org','no','https://example.org',NULL),
				('one','crawl','example-project','example-org','a','https://example.org','🌱'),
				('two','crawl','example-project','example-org','b','https://example.org','')`);
			const overhead = Buffer.byteLength(
				"## 🌱\nhttps://example.org\n\na\n\n---\n\n## https://example.org\nhttps://example.org\n\n\n",
			);
			await client.query(
				"UPDATE pg_temp.project_context_url_page SET content=repeat('x',$1) WHERE id='two'",
				[98304 - overhead],
			);
			expect(
				(await listContextManifestMetadata(scope)).rows[0],
			).toMatchObject({
				bodyKind: "composite",
				hasText: true,
				compositeTooLarge: false,
			});
			expect(await listSource("crawl")).toMatchObject({
				directReadState: "crawl",
			});
			await client.query(
				"UPDATE pg_temp.project_context_url_page SET content=content||'y' WHERE id='two'",
			);
			expect(
				(await listContextManifestMetadata(scope)).rows[0],
			).toMatchObject({ compositeTooLarge: true });
			expect(await listSource("crawl")).toMatchObject({
				directReadState: "too_large",
			});
		});
		it("matches the channel picker for mixed-case metadata and whitespace-only captures", async () => {
			await insert("channel", "", {
				type: "INTEGRATION",
				metadata: {
					provider: "teams",
					chatType: "Channel",
					chatId: "example-chat",
					channelId: "example-channel",
				},
			});
			await client.query(
				"INSERT INTO pg_temp.project_context_conversation_bundle VALUES ('first','channel','example-project','example-org',$1)",
				[" \n\t\u00a0"],
			);
			expect(
				(await listContextManifestMetadata(scope)).rows[0],
			).toMatchObject({ hasText: false, privateConversation: false });
			expect(await listSource("channel")).toMatchObject({
				directReadState: "empty",
			});
		});
		it.each(["SLACK", "MICROSOFT_TEAMS"])(
			"accounts for %s channel text, not unrelated tenants or raw provider identifiers",
			async (provider) => {
				await insert("channel", "", {
					type: "INTEGRATION",
					metadata: {
						provider,
						channelId: "example-channel",
						channelName: "Release planning",
					},
				});
				await client.query(`UPDATE pg_temp.project_context SET "sourceTitle" = NULL;
                INSERT INTO pg_temp.project_context_conversation_bundle VALUES
                    ('foreign','channel','other-project','example-org','private'),
                    ('other','channel','example-project','other-org','private'),
                    ('zero','channel','example-project','example-org','')`);
				const read = async () =>
					(await listContextManifestMetadata(scope)).rows[0];
				expect(await read()).toMatchObject({
					title: "Release planning",
					hasText: false,
					bodyKind: "inline",
				});
				await client.query(`INSERT INTO pg_temp.project_context_conversation_bundle VALUES
                    ('first','channel','example-project','example-org',repeat('x',98304-7-4)),
                    ('second','channel','example-project','example-org','🌱')`);
				expect(await listSource("channel")).toMatchObject({
					directReadState: "captured",
					captureVersion: expect.stringMatching(/^2\//),
				});
				const exact = await read();
				expect(exact).toMatchObject({
					hasText: true,
					bodyKind: "composite",
					compositeTooLarge: false,
					revision: null,
				});
				expect(JSON.stringify(exact)).not.toContain("example-channel");
				await client.query(
					"UPDATE pg_temp.project_context_conversation_bundle SET content=content || 'y' WHERE id='first'",
				);
				expect(await listSource("channel")).toMatchObject({
					directReadState: "too_large",
				});
				expect(await read()).toMatchObject({
					compositeTooLarge: true,
					revision: null,
					byteLength: null,
				});
			},
		);
		it("recognizes private conversation omission and lifecycle-less pointers without copying chat IDs", async () => {
			await insert("source-private", "", {
				type: "INTEGRATION",
				status: "PENDING",
				metadata: { provider: "slack", chatId: "private-example-chat" },
			});
			await insert("source-channel", "", {
				type: "INTEGRATION",
				status: "PENDING",
				metadata: {
					provider: "SLACK",
					channelId: "private-example-channel",
					chatId: "private-example-chat",
					chatType: "channel",
				},
			});
			const result = await listContextManifestMetadata(scope);
			expect(
				result.rows.find((row) => row.sourceId === "source-private"),
			).toMatchObject({ privateConversation: true, hasLifecycle: false });
			expect(
				result.rows.find((row) => row.sourceId === "source-channel")
					?.privateConversation,
			).toBe(false);
			expect(JSON.stringify(result)).not.toContain("private-example");
		});
		it("applies tenant isolation in SQL and treats hostile type input as data", async () => {
			await insert("source-other", "Wrong tenant", {
				organizationId: "other-org",
			});
			expect(await listContextManifestMetadata(scope)).toMatchObject({
				rows: [],
				total: 0,
			});
			expect(
				await listContextManifestMetadata({
					...scope,
					type: "' OR TRUE --",
				}),
			).toMatchObject({ rows: [], total: 0 });
		});
	},
);
