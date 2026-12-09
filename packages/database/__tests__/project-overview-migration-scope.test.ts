/**
 * Scope guard for the Overview refresh migration (Fizzy #2188).
 *
 * The migration may only CREATE its four tables and hang indexes (partial
 * unique ones included) and foreign keys off them. `prisma migrate dev` also
 * emits statements for drift that already exists between schema.prisma and
 * hand-authored migrations, and one of those slipping in would alter a live
 * table. So the file is split into statements and every statement must match
 * an allowed shape; anything else (DML, DROP, GRANT, RENAME, ALTER TYPE, a
 * CHECK, CREATE TABLE … AS/LIKE/INHERITS, or a reference to any relation other
 * than the named parents) fails.
 *
 * It also pins the hand-written parts: the three partial unique indexes and
 * the composite target reference whose delete action nulls only the target.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stripSqlNoise } from "../scripts/lint-migrations";

const MIGRATIONS_DIR = join(__dirname, "../prisma/migrations");

/** Pre-existing relations an Overview foreign key may reference. */
const ALLOWED_PARENTS = new Set(["project", "organization", "user"]);

const EXPECTED_TABLES = [
	"project_overview_settings",
	"project_overview_item",
	"project_overview_refresh_run",
	"project_overview_recommendation",
];

/**
 * Split SQL into statements with comments and string literals blanked out, so
 * neither prose nor a literal can hide or fake a keyword.
 */
function statements(sql: string): string[] {
	return stripSqlNoise(sql)
		.split(";")
		.map((statement) => statement.replace(/\s+/g, " ").trim())
		.filter(Boolean);
}

/** Whether `body` has a comma outside any parentheses (a second action). */
function hasTopLevelComma(body: string): boolean {
	let depth = 0;
	for (const ch of body) {
		if (ch === "(") {
			depth++;
		} else if (ch === ")") {
			depth--;
		} else if (ch === "," && depth === 0) {
			return true;
		}
	}
	return false;
}

/** Every violation in a migration; empty when it stays in scope. */
function overviewMigrationViolations(sql: string): string[] {
	const all = statements(sql);
	const created = new Set<string>();
	for (const statement of all) {
		const match = statement.match(/^CREATE TABLE "([a-z_]+)" \(/);
		if (match) {
			created.add(match[1]);
		}
	}

	const violations: string[] = [];
	for (const statement of all) {
		const fail = (why: string) =>
			violations.push(`${why}: ${statement.slice(0, 120)}`);

		if (/^CREATE TABLE /.test(statement)) {
			if (!/^CREATE TABLE "[a-z_]+" \(.*\)$/.test(statement)) {
				fail("CREATE TABLE is not a plain column list");
			} else if (
				/\b(AS|LIKE|INHERITS|REFERENCES|SELECT|PARTITION|CHECK)\b/i.test(
					statement,
				)
			) {
				fail("CREATE TABLE copies, inherits, checks or references");
			}
			continue;
		}

		// A partial index's predicate may only compare one of the row's own
		// columns with a literal, which `statements` has blanked out, so the
		// whole predicate reads `"column" =`.
		const index = statement.match(
			/^CREATE (?:UNIQUE )?INDEX "[^"]+" ON "([a-z_]+)" ?\(([^()]*)\)(?: WHERE (.*))?$/,
		);
		if (index) {
			const [, table, , predicate] = index;
			if (!created.has(table)) {
				fail(`index on pre-existing table "${table}"`);
			} else if (
				predicate !== undefined &&
				!/^"[A-Za-z]+" =$/.test(predicate)
			) {
				fail("index predicate is not a column-equals-literal test");
			}
			continue;
		}

		const constraint = statement.match(
			/^ALTER TABLE "([a-z_]+)" ADD CONSTRAINT "[^"]+" FOREIGN KEY (.*)$/,
		);
		if (constraint) {
			const [, table, body] = constraint;
			if (!created.has(table)) {
				fail(`constraint on pre-existing table "${table}"`);
				continue;
			}
			if (hasTopLevelComma(body)) {
				fail("ALTER TABLE carries more than one action");
				continue;
			}
			if (/\b(SELECT|DROP|RENAME|ALTER)\b/i.test(body)) {
				fail("constraint body reaches beyond its table");
				continue;
			}
			if (/\bRESTRICT\b/i.test(body)) {
				fail("RESTRICT would block a permanent project delete");
				continue;
			}
			for (const ref of body.matchAll(/REFERENCES "([a-z_]+)"/g)) {
				if (!created.has(ref[1]) && !ALLOWED_PARENTS.has(ref[1])) {
					fail(`foreign key to non-allowlisted relation "${ref[1]}"`);
				}
			}
			continue;
		}

		fail("statement shape not allowed");
	}
	return violations;
}

function overviewMigration(): { name: string; sql: string } {
	const folders = readdirSync(MIGRATIONS_DIR).filter((name) =>
		name.endsWith("_add_project_overview_refresh"),
	);
	expect(folders).toHaveLength(1);
	const name = folders[0];
	return {
		name,
		sql: readFileSync(join(MIGRATIONS_DIR, name, "migration.sql"), "utf8"),
	};
}

describe("Overview refresh migration scope", () => {
	const { sql } = overviewMigration();
	const flat = sql.replace(/\s+/g, " ");

	it("stays within its own tables", () => {
		expect(overviewMigrationViolations(sql)).toEqual([]);
	});

	it("creates exactly the four Overview tables", () => {
		const created = statements(sql)
			.map(
				(statement) =>
					statement.match(/^CREATE TABLE "([a-z_]+)"/)?.[1],
			)
			.filter(Boolean);
		expect(created.sort()).toEqual([...EXPECTED_TABLES].sort());
	});

	it("gives every table a non-null organizationId and projectId, and no userId", () => {
		for (const table of EXPECTED_TABLES) {
			const create = statements(sql).find((statement) =>
				statement.startsWith(`CREATE TABLE "${table}"`),
			);
			expect(create).toContain('"organizationId" TEXT NOT NULL');
			expect(create).toContain('"projectId" TEXT NOT NULL');
			expect(create).not.toContain('"userId"');
		}
	});

	it("cascades every table from its project and organization", () => {
		for (const table of EXPECTED_TABLES) {
			for (const [column, parent] of [
				["projectId", "project"],
				["organizationId", "organization"],
			]) {
				expect(flat).toMatch(
					new RegExp(
						`ALTER TABLE "${table}" ADD CONSTRAINT "[^"]+" FOREIGN KEY \\("${column}"\\) REFERENCES "${parent}"\\("id"\\) ON DELETE CASCADE`,
					),
				);
			}
		}
	});

	it("carries the three partial unique indexes", () => {
		expect(flat).toContain(
			`CREATE UNIQUE INDEX "project_overview_refresh_run_one_running" ON "project_overview_refresh_run"("projectId") WHERE "status" = 'RUNNING'`,
		);
		expect(flat).toContain(
			`CREATE UNIQUE INDEX "project_overview_recommendation_pending_identity" ON "project_overview_recommendation"("projectId", "identityKey") WHERE "status" = 'PENDING'`,
		);
		expect(flat).toContain(
			`CREATE UNIQUE INDEX "project_overview_recommendation_pending_target" ON "project_overview_recommendation"("targetItemId") WHERE "status" = 'PENDING'`,
		);
	});

	it("references the target item with its project and nulls only the target", () => {
		expect(flat).toContain(
			`ADD CONSTRAINT "project_overview_recommendation_target_item_fkey" FOREIGN KEY ("targetItemId", "projectId") REFERENCES "project_overview_item"("id", "projectId") ON DELETE SET NULL ("targetItemId") ON UPDATE CASCADE`,
		);
	});
});

describe("Overview migration scope validator rejects out-of-scope statements", () => {
	const base = `CREATE TABLE "project_overview_item" ("id" TEXT NOT NULL, "status" TEXT NOT NULL, CONSTRAINT "project_overview_item_pkey" PRIMARY KEY ("id"));\n`;

	it("accepts the allowed shapes", () => {
		expect(
			overviewMigrationViolations(
				`${base}
				-- a comment mentioning DROP TABLE "project" is fine
				CREATE UNIQUE INDEX "project_overview_item_x_key" ON "project_overview_item"("id");
				CREATE UNIQUE INDEX "project_overview_item_open" ON "project_overview_item"("id") WHERE "status" = 'OPEN';
				ALTER TABLE "project_overview_item" ADD CONSTRAINT "project_overview_item_p_fkey" FOREIGN KEY ("id") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;`,
			),
		).toEqual([]);
	});

	it.each([
		[
			"DML insert",
			`INSERT INTO "project_overview_item" ("id") VALUES ('x');`,
		],
		["DML update", `UPDATE "project" SET "name" = 'x';`],
		["DROP table", `DROP TABLE "project";`],
		[
			"DROP index",
			`DROP INDEX "public"."publishing_topic_id_project_key";`,
		],
		[
			"DROP constraint",
			`ALTER TABLE "public"."publishing_topic_draft" DROP CONSTRAINT "publishing_topic_draft_topic_project_fkey";`,
		],
		[
			"DROP DEFAULT on an existing column",
			`ALTER TABLE "project_context" ALTER COLUMN "ownerKey" DROP DEFAULT;`,
		],
		["GRANT", `GRANT SELECT ON "project_overview_item" TO fabric_app;`],
		[
			"RENAME index",
			`ALTER INDEX "member_user_idx" RENAME TO "member_userId_idx";`,
		],
		["ALTER TYPE", `ALTER TYPE "BackgroundJobKind" ADD VALUE 'X';`],
		[
			"CREATE TABLE AS SELECT",
			`CREATE TABLE "copy" AS SELECT * FROM "project";`,
		],
		[
			"inline REFERENCES",
			`CREATE TABLE "child" ("id" TEXT NOT NULL REFERENCES "member"("id"));`,
		],
		[
			"a CHECK on a vocabulary column",
			`ALTER TABLE "project_overview_item" ADD CONSTRAINT "x" CHECK ("status" IN ('A'));`,
		],
		[
			"index on a pre-existing table",
			`CREATE INDEX "mcp_server_default_enabled_idx" ON "mcp_server"("defaultEnabled");`,
		],
		[
			"a partial index predicate that reads a relation",
			`CREATE UNIQUE INDEX "x" ON "project_overview_item"("id") WHERE "status" IN (SELECT 1);`,
		],
		[
			"constraint on a pre-existing table",
			`ALTER TABLE "project" ADD CONSTRAINT "x_fkey" FOREIGN KEY ("id") REFERENCES "project_overview_item"("id");`,
		],
		[
			"foreign key to a non-allowlisted relation",
			`ALTER TABLE "project_overview_item" ADD CONSTRAINT "x_fkey" FOREIGN KEY ("id") REFERENCES "member"("id");`,
		],
		[
			"a Restrict foreign key",
			`ALTER TABLE "project_overview_item" ADD CONSTRAINT "x_fkey" FOREIGN KEY ("id") REFERENCES "project"("id") ON DELETE RESTRICT;`,
		],
		[
			"a second action smuggled into ADD CONSTRAINT",
			`ALTER TABLE "project_overview_item" ADD CONSTRAINT "x_fkey" FOREIGN KEY ("id") REFERENCES "project"("id"), DROP COLUMN "id";`,
		],
		[
			"ADD COLUMN",
			`ALTER TABLE "project_overview_item" ADD COLUMN "extra" TEXT;`,
		],
		["function or DO block", "DO $$ BEGIN PERFORM 1; END $$;"],
	])("%s", (_label, statement) => {
		expect(overviewMigrationViolations(`${base}${statement}`)).not.toEqual(
			[],
		);
	});
});
