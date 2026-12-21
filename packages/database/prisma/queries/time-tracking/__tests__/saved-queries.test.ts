import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import {
	buildTimeQueryFavoritePolicy,
	buildTimeQueryPolicies,
} from "../../../../scripts/rls-policy-sql";
import type { Prisma } from "../../../client";
import {
	deleteSavedTimeQuery,
	insertSavedTimeQuery,
	listSavedTimeQueries,
	setSavedTimeQueryFavorite,
} from "../saved-queries";

const sql = new PGlite();
vi.mock("../../../client", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../../client")>();
	return {
		...actual,
		db: {
			$transaction: <T>(fn: (tx: unknown) => Promise<T>) =>
				sql.transaction((pg) =>
					fn({
						$queryRaw: async (query: Prisma.Sql) =>
							(await pg.query(query.text, query.values)).rows,
					}),
				),
		},
	};
});

const owner = { organizationId: "example-org", userId: "owner" };
const peer = { ...owner, userId: "peer" };
const stranger = { ...owner, userId: "stranger" };
const projectId = "example-project";
const def = {
	name: "Open work",
	projectId,
	shared: true,
	filters: { scope: "project", from: "2026-12-01", to: "2026-12-07" },
};
beforeAll(async () => {
	await sql.exec(`
	CREATE TABLE organization (id text PRIMARY KEY,"deletedAt" timestamptz);
	CREATE TABLE "user" (id text PRIMARY KEY, banned boolean, "banExpires" timestamp);
	CREATE TABLE "member" ("organizationId" text,"userId" text);
	CREATE TABLE project(id text PRIMARY KEY,"userId" text,"organizationId" text,"deletedAt" timestamptz);
	CREATE TABLE project_member ("projectId" text,"userId" text,"acceptedAt" timestamp,"expiresAt" timestamp);
	INSERT INTO organization VALUES ('example-org',null),('other-org',null);
	INSERT INTO "user" (id) VALUES ('owner'),('peer'),('stranger');
	INSERT INTO "member" VALUES ('example-org','owner'),('example-org','peer'),('example-org','stranger'),('other-org','owner');
	INSERT INTO project VALUES ('example-project','owner','example-org',null);
	INSERT INTO project_member VALUES ('example-project','peer',now(),null);
	CREATE FUNCTION current_user_id() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_setting('app.user_id',true) $$;
	CREATE FUNCTION current_tenant_id() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_setting('app.tenant_id',true) $$;
	CREATE FUNCTION current_tenant_type() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_setting('app.tenant_type',true) $$;
	`);
	await sql.exec(
		readFileSync(
			new URL(
				"../../../migrations/20261218200000_saved_time_queries/migration.sql",
				import.meta.url,
			),
			"utf8",
		),
	);
	const { owner, shared } = buildTimeQueryPolicies();
	await sql.exec(`${owner};${shared};${buildTimeQueryFavoritePolicy()};
		CREATE ROLE example_time_reader;
		GRANT SELECT ON ALL TABLES IN SCHEMA public TO example_time_reader;
		GRANT INSERT, UPDATE, DELETE ON time_query_definition,time_query_favorite TO example_time_reader;
	`);
}, 30_000);
beforeEach(async () => {
	await sql.exec("TRUNCATE time_query_definition CASCADE");
});
afterAll(() => sql.close());

describe("saved query storage", () => {
	it("enforces org, owner, live project and favorite visibility even with a bypass role", async () => {
		const q = await insertSavedTimeQuery(owner, def);
		expect(q.status).toBe("created");
		if (q.status !== "created") {
			throw new Error("fixture not created");
		}
		const mine = await insertSavedTimeQuery(owner, {
			...def,
			name: "private",
			shared: false,
		});
		expect(mine.status).toBe("created");
		expect(
			await insertSavedTimeQuery(owner, {
				...def,
				name: def.name.toUpperCase(),
			}),
		).toEqual({ status: "duplicate" });
		expect(await insertSavedTimeQuery(stranger, def)).toEqual({
			status: "not_found",
		});
		expect(
			await insertSavedTimeQuery(
				{ ...owner, organizationId: "other-org" },
				def,
			),
		).toEqual({ status: "not_found" });
		expect(await listSavedTimeQueries(peer)).toEqual([]);
		expect(
			(await listSavedTimeQueries(peer, projectId)).map((r) => r.id),
		).toEqual([q.id]);
		expect(await deleteSavedTimeQuery(peer, q.id)).toBeNull();
		expect(
			await setSavedTimeQueryFavorite(stranger, q.id, true),
		).toBeNull();
		expect(await setSavedTimeQueryFavorite(peer, q.id, true)).toEqual({
			id: q.id,
		});
		expect(
			(await listSavedTimeQueries(peer, projectId))[0]?.isFavorite,
		).toBe(true);
		expect(
			(await listSavedTimeQueries(owner, projectId)).every(
				(r) => !r.isFavorite,
			),
		).toBe(true);
		await sql.exec(
			`UPDATE project_member SET "expiresAt" = timezone('UTC', now()) - interval '1 minute'`,
		);
		expect(await listSavedTimeQueries(peer, projectId)).toEqual([]);
		expect(await setSavedTimeQueryFavorite(peer, q.id, true)).toBeNull();
		await sql.exec(`UPDATE project_member SET "expiresAt" = null`);
		await sql.exec(`UPDATE project SET "deletedAt" = now()`);
		expect(await listSavedTimeQueries(owner, projectId)).toEqual([]);
		expect(await deleteSavedTimeQuery(owner, q.id)).toBeNull();
		await sql.exec(`UPDATE project SET "deletedAt" = null`);
	});
	it("hides definitions for active bans and soft-deleted organizations", async () => {
		await insertSavedTimeQuery(owner, def);
		await sql.exec(`UPDATE "user" SET banned=true WHERE id='owner'`);
		expect(await listSavedTimeQueries(owner)).toEqual([]);
		await sql.exec(
			`UPDATE "user" SET "banExpires" = timezone('UTC', now()) - interval '1 minute' WHERE id='owner'`,
		);
		expect(await listSavedTimeQueries(owner)).toHaveLength(1);
		await sql.exec(
			`UPDATE organization SET "deletedAt" = now() WHERE id='example-org'`,
		);
		expect(await listSavedTimeQueries(owner)).toEqual([]);
		await sql.exec(
			`UPDATE organization SET "deletedAt" = null; UPDATE "user" SET banned = false, "banExpires"=null`,
		);
	});
	it("does not fall back to global private definitions on a project the caller cannot see", async () => {
		const global = await insertSavedTimeQuery(stranger, {
			name: "My time",
			shared: false,
			filters: { scope: "mine" },
		});
		expect(global.status).toBe("created");
		expect(await listSavedTimeQueries(stranger)).toHaveLength(1);
		expect(await listSavedTimeQueries(stranger, projectId)).toEqual([]);
	});
	it("binds every operation to the active organization and actor on a non-bypass connection", async () => {
		await sql.exec("SET ROLE example_time_reader");
		try {
			const saved = await insertSavedTimeQuery(owner, def);
			if (saved.status !== "created") {
				throw new Error("Expected a saved query under row policies");
			}
			expect(await insertSavedTimeQuery(owner, def)).toEqual({
				status: "duplicate",
			});
			expect(await listSavedTimeQueries(stranger, projectId)).toEqual([]);
			expect(await listSavedTimeQueries(peer, projectId)).toMatchObject([
				{ id: saved.id, isFavorite: false, isMine: false },
			]);
			expect(
				await setSavedTimeQueryFavorite(peer, saved.id, true),
			).toEqual({
				id: saved.id,
			});
			expect(await listSavedTimeQueries(peer, projectId)).toMatchObject([
				{ id: saved.id, isFavorite: true },
			]);
			expect(await listSavedTimeQueries(owner, projectId)).toMatchObject([
				{ id: saved.id, isFavorite: false, isMine: true },
			]);
			expect(
				await setSavedTimeQueryFavorite(peer, saved.id, false),
			).toEqual({
				id: saved.id,
			});
			expect(await listSavedTimeQueries(peer, projectId)).toMatchObject([
				{ id: saved.id, isFavorite: false },
			]);
			expect(await deleteSavedTimeQuery(peer, saved.id)).toBeNull();
			expect(
				(await sql.query("SELECT id FROM time_query_definition")).rows,
			).toEqual([]);
			expect(await deleteSavedTimeQuery(owner, saved.id)).toEqual({
				id: saved.id,
			});
			expect(await listSavedTimeQueries(peer, projectId)).toEqual([]);
		} finally {
			await sql.exec("RESET ROLE");
		}
	});
	it("interprets project membership and ban timestamps as UTC on a non-UTC connection", async () => {
		await insertSavedTimeQuery(owner, def);
		await sql.exec(`
			SET TIME ZONE 'America/Los_Angeles';
			UPDATE project_member SET "expiresAt" = timezone('UTC', now()) - interval '1 minute';
			UPDATE "user" SET banned=true, "banExpires"=timezone('UTC', now()) - interval '1 minute' WHERE id='owner';
			SET ROLE example_time_reader;
		`);
		try {
			expect(await listSavedTimeQueries(owner, projectId)).toHaveLength(
				1,
			);
			expect(await listSavedTimeQueries(peer, projectId)).toEqual([]);
		} finally {
			await sql.exec(`
				RESET ROLE;
				RESET TIME ZONE;
				UPDATE project_member SET "expiresAt" = null;
				UPDATE "user" SET banned=false, "banExpires"=null;
			`);
		}
	});
	it("restricts direct SQL as a non-bypass role to shared definitions in the current project", async () => {
		await insertSavedTimeQuery(owner, def);
		await insertSavedTimeQuery(owner, {
			...def,
			shared: false,
			name: "Private project filter",
		});
		await sql.exec(
			`SET ROLE example_time_reader; SET app.tenant_type='organization'; SET app.tenant_id='example-org'; SET app.user_id='peer'`,
		);
		try {
			expect(
				(await sql.query("SELECT name FROM time_query_definition"))
					.rows,
			).toEqual([{ name: def.name }]);
			expect(
				(
					await sql.query(
						"DELETE FROM time_query_definition RETURNING id",
					)
				).rows,
			).toEqual([]);
			expect(
				(
					await sql.query(
						"UPDATE time_query_definition SET shared=false RETURNING id",
					)
				).rows,
			).toEqual([]);
			await sql.exec(`SET app.user_id='stranger'`);
			expect(
				(await sql.query("SELECT id FROM time_query_definition")).rows,
			).toEqual([]);
			expect(
				(await sql.query("SELECT * FROM time_query_favorite")).rows,
			).toEqual([]);
			await sql.exec(
				`SET app.user_id='owner'; SET app.tenant_id='other-org'`,
			);
			expect(
				(await sql.query("SELECT id FROM time_query_definition")).rows,
			).toEqual([]);
		} finally {
			await sql.exec(
				"RESET ROLE; RESET app.tenant_type; RESET app.tenant_id; RESET app.user_id",
			);
		}
	});
});
