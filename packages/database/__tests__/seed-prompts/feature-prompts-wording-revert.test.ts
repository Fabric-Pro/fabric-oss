/**
 * `20261201100000_feature_prompts_no_code_line_references` changed the
 * wording of five feature prompts and was applied on some environments before
 * the wording had product review. `20261201180000_revert_...` takes it back.
 *
 * This pins the revert to the original: every statement must be the exact
 * inverse of its counterpart (same prompt keys, SYSTEM scope, from/to swapped),
 * and the seed must hold the earlier wording again. An environment that runs
 * both migrations then ends where it started, and a fresh one seeds the same
 * text.
 *
 * The seed file does NOT export its prompt array (it self-invokes on import),
 * so this reads the source text, the same way `feature-placeholder.test.ts`
 * does.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const prismaDir = join(here, "..", "..", "prisma");

const seedSource = readFileSync(
	join(prismaDir, "seed-prompts-only.ts"),
	"utf8",
);

function readMigration(name: string): string {
	return readFileSync(
		join(prismaDir, "migrations", name, "migration.sql"),
		"utf8",
	);
}

const forwardSource = readMigration(
	"20261201100000_feature_prompts_no_code_line_references",
);
const revertSource = readMigration(
	"20261201180000_revert_feature_prompts_no_code_line_references",
);

/** The source block of one SYSTEM_PROMPTS entry, key line to next key line. */
function promptBlock(key: string): string {
	const start = seedSource.indexOf(`key: "${key}"`);
	if (start === -1) {
		throw new Error(
			`Could not find prompt with key "${key}" in seed source`,
		);
	}
	const next = seedSource.indexOf('key: "', start + 1);
	return seedSource.slice(start, next === -1 ? undefined : next);
}

interface Replacement {
	keys: string[];
	from: string;
	to: string;
}

function replacements(sql: string): Replacement[] {
	return sql
		.split(/;\s*\n/)
		.filter((s) => s.includes('UPDATE "prompt_version"'))
		.map((statement) => {
			const replace = statement.match(
				/REPLACE\(\s*pv\.content,\s*'((?:[^']|'')*)',\s*'((?:[^']|'')*)'\s*\)/,
			);
			if (!replace) {
				throw new Error(`No REPLACE found in statement:\n${statement}`);
			}
			expect(statement).toContain("p.scope = 'SYSTEM'");
			const single = statement.match(/p\.key = '([a-z_]+)'/);
			const list = statement.match(/p\.key IN \(([^)]*)\)/);
			const keys = single
				? [single[1] as string]
				: [...(list?.[1] ?? "").matchAll(/'([a-z_]+)'/g)].map(
						(m) => m[1] as string,
					);
			return {
				keys,
				from: (replace[1] as string).replaceAll("''", "'"),
				to: (replace[2] as string).replaceAll("''", "'"),
			};
		});
}

describe("feature prompt wording revert", () => {
	const forward = replacements(forwardSource);
	const revert = replacements(revertSource);

	it("reverts every statement of the forward migration, in order, as its exact inverse", () => {
		expect(revert).toHaveLength(forward.length);
		forward.forEach((f, i) => {
			const r = revert[i] as Replacement;
			expect(r.keys).toEqual(f.keys);
			expect(r.from).toBe(f.to);
			expect(r.to).toBe(f.from);
		});
	});

	it.each(forward.flatMap((f) => f.keys.map((key) => ({ key, ...f }))))(
		"$key: the seed holds the earlier wording again",
		({ key, from, to }) => {
			const block = promptBlock(key);
			expect(block).toContain(from);
			expect(block).not.toContain(to);
		},
	);
});
