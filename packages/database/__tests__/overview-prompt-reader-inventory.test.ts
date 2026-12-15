/**
 * Ratchet: every file that reads the legacy Overview columns is classified
 * (Fizzy #2188).
 *
 * WHY. Accepted To Be Overview items are projected into `Project.goals`,
 * `techStack`, `features` and `projectTypes`. A reader that turns those
 * columns into model or agent text must pass them through
 * `markPlannedOverviewFieldsForPrompt`, or a planned item reaches the model
 * as if it were current. A reader that counts, compares, matches keywords,
 * writes or only displays them must stay raw. Nothing else connects the
 * thirty-odd readers, so a new one would silently skip the marking.
 *
 * WHAT COUNTS. A source file (tests, generated and build output excluded)
 * under the scanned roots that contains either
 *  - a Prisma select or include entry for one of the four columns
 *    (`techStack: true`, nested `project: { select: { goals: true } }`
 *    included), or
 *  - a property read of one of them on a value named `project` or
 *    `projectContext` (`project.techStack`, `projectContext?.goals`), which
 *    catches full-row reads, pass-through without a join, and agents that
 *    receive the values in a `projectContext` payload.
 *
 * Every matched file must appear in the baseline as `marked` or `raw` with a
 * reason, and every baseline entry must still match. Classify a new reader
 * rather than loosening the patterns.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

import baseline from "./overview-prompt-reader-inventory-baseline.json";

const repoRoot = resolve(__dirname, "../../..");

const SCANNED_ROOTS = [
	"apps/web",
	"packages/api",
	"packages/temporal",
	"packages/database",
	"agents",
];

const SKIPPED_DIRECTORIES = new Set([
	"node_modules",
	"dist",
	".next",
	".turbo",
	"__tests__",
	"__mocks__",
	"e2e",
	"zod",
	"coverage",
]);

const COLUMN_SELECT =
	/\b(?:goals|techStack|features|projectTypes)\s*:\s*true\b/;
const PROJECT_PROPERTY_READ =
	/\b(?:project|projectContext)\??\.(?:goals|techStack|features|projectTypes)\b/;

type Decision = { decision: "marked" | "raw"; reason: string };

/** Whether a source text reads one of the four Overview columns. */
function readsOverviewColumns(source: string): boolean {
	return COLUMN_SELECT.test(source) || PROJECT_PROPERTY_READ.test(source);
}

function isSourceFile(name: string): boolean {
	return (
		/\.(?:ts|tsx)$/.test(name) &&
		!/\.(?:test|spec)\.tsx?$/.test(name) &&
		!name.endsWith(".d.ts")
	);
}

function walk(directory: string, out: string[]): void {
	let entries: string[];
	try {
		entries = readdirSync(directory);
	} catch {
		return;
	}
	for (const name of entries) {
		if (SKIPPED_DIRECTORIES.has(name)) {
			continue;
		}
		const path = join(directory, name);
		const stats = statSync(path);
		if (stats.isDirectory()) {
			walk(path, out);
		} else if (isSourceFile(name)) {
			out.push(path);
		}
	}
}

function currentReaders(): string[] {
	const files: string[] = [];
	for (const root of SCANNED_ROOTS) {
		walk(resolve(repoRoot, root), files);
	}
	return files
		.filter((file) => readsOverviewColumns(readFileSync(file, "utf8")))
		.map((file) => relative(repoRoot, file).split(sep).join("/"))
		.sort();
}

const classified = baseline as Record<string, Decision>;

describe("Overview column reader inventory (Fizzy #2188)", () => {
	const readers = currentReaders();

	it("classifies every file that reads the Overview columns", () => {
		const unclassified = readers.filter((file) => !(file in classified));
		expect(
			unclassified,
			"Classify each new reader in overview-prompt-reader-inventory-baseline.json: mark prompt text with markPlannedOverviewFieldsForPrompt, or record why it stays raw.",
		).toEqual([]);
	});

	it("has no stale baseline entries", () => {
		const current = new Set(readers);
		const stale = Object.keys(classified).filter(
			(file) => !current.has(file),
		);
		expect(
			stale,
			"Remove entries whose file no longer reads the columns.",
		).toEqual([]);
	});

	it("gives every entry a decision and a reason", () => {
		for (const [file, entry] of Object.entries(classified)) {
			expect(["marked", "raw"], file).toContain(entry.decision);
			expect(entry.reason.trim().length, file).toBeGreaterThan(0);
		}
	});

	it("files tagged marked call the marking helper", () => {
		const missing = Object.entries(classified)
			.filter(([, entry]) => entry.decision === "marked")
			.map(([file]) => file)
			.filter(
				(file) =>
					!/markPlannedOverviewFields(?:ForPrompt)?\b/.test(
						readFileSync(resolve(repoRoot, file), "utf8"),
					),
			);
		expect(missing).toEqual([]);
	});

	describe("readsOverviewColumns", () => {
		it("matches a select that passes the value through unjoined", () => {
			const fixture = `
				const row = await db.project.findUnique({ where: { id }, select: { techStack: true } });
				return { techStack: row.techStack };
			`;
			expect(readsOverviewColumns(fixture)).toBe(true);
		});

		it("matches a nested project select", () => {
			expect(
				readsOverviewColumns(
					"include: { project: { select: { goals: true } } }",
				),
			).toBe(true);
		});

		it("matches a full-row property read", () => {
			expect(
				readsOverviewColumns(
					"prompt += project?.projectTypes.join(', ')",
				),
			).toBe(true);
		});

		it("does not match an unrelated features property on another value", () => {
			expect(
				readsOverviewColumns("const n = backlog.features.length;"),
			).toBe(false);
		});
	});
});
