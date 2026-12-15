import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import {
	buildIndex,
	CHUNK_MAX_CHARS,
	CHUNK_TARGET_CHARS,
	chunkFile,
	isSelected,
	OUTPUT_FILE,
	SELECTION,
} from "./build.mjs";

const BUILD = fileURLToPath(new URL("./build.mjs", import.meta.url));
const ROOT = mkdtempSync(join(tmpdir(), "fabric-knowledge-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));

// Synthetic only: the blocked term is invented for this test.
const TERMS = "ZephyrCorp";

/** @param {Record<string, string | Buffer>} files @param {string[]} [untracked] */
function fixtureRepo(files, untracked = []) {
	const repo = mkdtempSync(join(ROOT, "repo-"));
	for (const [path, content] of Object.entries(files)) {
		mkdirSync(dirname(join(repo, path)), { recursive: true });
		writeFileSync(join(repo, path), content);
	}
	execFileSync("git", ["init", "-q"], { cwd: repo });
	const tracked = Object.keys(files).filter(
		(path) => !untracked.includes(path),
	);
	execFileSync("git", ["add", "--", ...tracked], { cwd: repo });
	return repo;
}

/** @param {string} repo @param {Record<string, string>} env @param {string[]} [extra] */
function runBuild(repo, env, extra = []) {
	const out = join(repo, "..", `${repo.split(/[\\/]/).pop()}-out`);
	const result = spawnSync(
		process.execPath,
		[
			BUILD,
			"--source",
			repo,
			"--out",
			out,
			"--tag",
			"v1.2.3",
			"--commit",
			"a".repeat(40),
			...extra,
		],
		{
			env: { ...process.env, FABRIC_BLOCKED_TERMS: "", ...env },
			encoding: "utf8",
		},
	);
	return { ...result, out };
}

/** @param {string} out */
function readIndex(out) {
	const lines = gunzipSync(readFileSync(join(out, OUTPUT_FILE)))
		.toString("utf8")
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
	return { manifest: lines[0], chunks: lines.slice(1) };
}

const codeLine = (i) => `export const value${i} = "${"x".repeat(80)}";`;

describe("selection", () => {
	it("includes the documented source and documentation paths", () => {
		for (const path of [
			"packages/api/orpc/router.ts",
			"apps/web/modules/saas/Page.tsx",
			"agents/langchain/example/server.ts",
			"agents/python/agent.py",
			"agents/docs/protocol.md",
			"packages/database/prisma/schema.prisma",
			"docs/adr/001-example.md",
			"README.md",
			"packages/api/README.md",
			"tooling/identifier-guard/check.mjs",
			"tooling/fabric-knowledge/README.md",
			"scripts/changeset-gate.mjs",
			"scripts/release.ts",
			"scripts/setup.sh",
			"packages/database/scripts/generate-client.mts",
			"apps/web/scripts/report-function-sizes.mjs",
		]) {
			assert.ok(isSelected(path), path);
		}
	});

	it("excludes tests, generated output, deployment and secrets-shaped files", () => {
		for (const path of [
			"packages/api/__tests__/router.ts",
			"packages/api/router.test.ts",
			"apps/web/Page.spec.tsx",
			"apps/web/tests/e2e/flow.ts",
			"packages/api/tests/helper.ts",
			"agents/python/test/conftest.py",
			"packages/api/fixtures/data.ts",
			"packages/api/__mocks__/client.ts",
			"packages/api/__snapshots__/x.ts",
			"packages/api/types.d.ts",
			"packages/database/scripts/prisma-disposable.d.mts",
			"tooling/identifier-guard/__tests__/check.test.mjs",
			"tooling/fabric-knowledge/build.node-test.mjs",
			"tooling/web/fixtures.json",
			"packages/sdk/dist/index.ts",
			"packages/database/prisma/generated/client.ts",
			"packages/database/prisma/zod/index.ts",
			"apps/web/kit.generated.ts",
			"apps/web/.next/server.ts",
			"packages/database/migrations/001.sql",
			"pnpm-lock.yaml",
			".github/workflows/README.md",
			"deployment/azure/README.md",
			"deploy/helm/README.md",
			"apps/web/content/docs/guide.md",
			"packages/api/.env.example",
			"packages/api/package.json",
			"packages/api/notes.md",
		]) {
			assert.ok(!isSelected(path), path);
		}
	});

	it("exposes its rules as data", () => {
		assert.equal(SELECTION.maxBytes, 200 * 1024);
		assert.ok(!SELECTION.exclude.prefixes.includes("tooling/"));
	});
});

describe("chunking", () => {
	it("splits Markdown on headings with the heading path as title", () => {
		const chunks = chunkFile(
			"docs/guide.md",
			"# Guide\n\nIntro text.\n\n## Setup\n\n### Install\n\nRun it.\n\n```sh\n# not a heading\n```\n\n## Use\n\nUse it.\n",
		);
		assert.deepEqual(
			chunks.map(({ title, startLine, endLine, kind }) => ({
				title,
				startLine,
				endLine,
				kind,
			})),
			[
				{ title: "Guide", startLine: 1, endLine: 3, kind: "doc" },
				{
					title: "Guide > Setup > Install",
					startLine: 5,
					endLine: 13,
					kind: "doc",
				},
				{
					title: "Guide > Use",
					startLine: 15,
					endLine: 17,
					kind: "doc",
				},
			],
		);
		assert.match(chunks[1].text, /^## Setup\n\n### Install/);
		assert.match(chunks[1].text, /# not a heading/);
	});

	it("splits code at top-level declarations, keeps comments and decorators attached, and packs small ones", () => {
		const content = [
			'import { x } from "y";',
			"",
			"/** Docs for a. */",
			"export function a() {",
			"  const inner = 1;",
			"}",
			"",
			"@decorator()",
			"class B {}",
		].join("\n");
		const [chunk, ...rest] = chunkFile("packages/x/src/a.ts", content);
		assert.equal(rest.length, 0, "small declarations pack into one chunk");
		assert.deepEqual(
			[chunk.startLine, chunk.endLine, chunk.title, chunk.kind],
			[1, 9, "a", "code"],
		);

		const big = Array.from({ length: 30 }, (_, i) => codeLine(i)).join(
			"\n",
		);
		const chunks = chunkFile("packages/x/src/big.ts", big);
		assert.ok(chunks.length > 1);
		for (const piece of chunks) {
			assert.ok(
				piece.text.length <= CHUNK_TARGET_CHARS,
				"units pack to the target",
			);
			assert.equal(
				piece.text,
				big
					.split("\n")
					.slice(piece.startLine - 1, piece.endLine)
					.join("\n"),
			);
		}
		assert.equal(chunks[0].title, "value0");
	});

	it("keeps a declaration up to the cap whole and splits a longer one on line boundaries", () => {
		const body = (lines) =>
			[
				"export function long() {",
				...Array.from(
					{ length: lines },
					() => `  call("${"y".repeat(90)}");`,
				),
				"}",
			].join("\n");
		const whole = chunkFile("packages/x/src/w.ts", body(25));
		assert.equal(whole.length, 1);
		assert.ok(
			whole[0].text.length > CHUNK_TARGET_CHARS &&
				whole[0].text.length <= CHUNK_MAX_CHARS,
		);

		const split = chunkFile("packages/x/src/s.ts", body(80));
		assert.ok(split.length > 1);
		for (const piece of split) {
			assert.ok(piece.text.length <= CHUNK_MAX_CHARS);
			assert.equal(piece.title, "long");
		}
		assert.equal(split[0].startLine, 1);
		assert.equal(split.at(-1)?.endLine, 82);

		const minified = chunkFile(
			"packages/x/src/m.ts",
			"z".repeat(CHUNK_MAX_CHARS * 2 + 5),
		);
		assert.deepEqual(
			minified.map((piece) => piece.text.length),
			[CHUNK_MAX_CHARS, CHUNK_MAX_CHARS, 5],
		);
	});

	it("chunks Python and the Prisma schema at their declarations", () => {
		const py = chunkFile(
			"agents/a/agent.py",
			"import os\n\n@tool\ndef run():\n    pass\n",
		);
		assert.equal(py[0].title, "run");
		const prisma = chunkFile(
			"packages/database/prisma/schema.prisma",
			"/// A user.\nmodel User {\n  id String @id\n}\n",
		);
		assert.equal(prisma[0].title, "User");
	});

	it("gives chunk ids that depend on path, lines and text", () => {
		const [a] = chunkFile("packages/x/a.ts", "export const a = 1;");
		const [b] = chunkFile("packages/x/b.ts", "export const a = 1;");
		assert.match(a.id, /^[0-9a-f]{32}$/);
		assert.notEqual(a.id, b.id);
		assert.deepEqual(Object.keys(a), [
			"type",
			"id",
			"path",
			"startLine",
			"endLine",
			"kind",
			"title",
			"text",
		]);
	});
});

describe("the build", () => {
	const files = {
		"README.md": "# Example\n\nAn example repository.\n",
		"packages/api/b.ts": "export const b = 2;\n",
		"packages/api/a.ts": "export const a = 1;\n",
		"packages/api/a.test.ts": "export const t = 1;\n",
		"packages/api/client.ts": "// for ZephyrCorp\nexport const c = 3;\n",
		"packages/zephyr-corp/index.ts": "export const d = 4;\n",
		"packages/api/huge.ts": `export const h = "${"h".repeat(210 * 1024)}";\n`,
		"packages/api/blob.ts": Buffer.from([0x65, 0x00, 0x66]),
		"packages/api/untracked.ts": "export const u = 5;\n",
	};

	it("skips missing files, directories and symlinks to readable files", () => {
		const repo = fixtureRepo({
			"README.md": "# Example",
			"packages/link.ts": "tracked",
			"packages/missing.ts": "tracked",
			"packages/directory.ts": "tracked",
		});
		for (const name of ["link.ts", "missing.ts", "directory.ts"]) {
			rmSync(join(repo, "packages", name));
		}
		symlinkSync("../README.md", join(repo, "packages/link.ts"));
		mkdirSync(join(repo, "packages/directory.ts"));
		const result = runBuild(repo, { FABRIC_BLOCKED_TERMS: TERMS });
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(
			readIndex(result.out).chunks.map((chunk) => chunk.path),
			["README.md"],
		);
	});

	it("fails closed without blocked terms", () => {
		const repo = fixtureRepo(files, ["packages/api/untracked.ts"]);
		const result = runBuild(repo, {});
		assert.equal(result.status, 1);
		assert.match(result.stderr, /FABRIC_BLOCKED_TERMS is empty/);
		assert.ok(
			!existsSync(join(result.out, OUTPUT_FILE)),
			"no output written",
		);
	});

	it("drops files with a blocked term in their content or path and never prints either", () => {
		const repo = fixtureRepo(files, ["packages/api/untracked.ts"]);
		const result = runBuild(repo, { FABRIC_BLOCKED_TERMS: TERMS });
		assert.equal(result.status, 0, result.stderr);
		assert.match(
			result.stdout,
			/excluded: sensitive=2, secret=0, oversize=1/,
		);
		const output = `${result.stdout}${result.stderr}`;
		assert.doesNotMatch(output, /zephyr|client\.ts|huge\.ts/i);

		const { manifest, chunks } = readIndex(result.out);
		const raw = gunzipSync(
			readFileSync(join(result.out, OUTPUT_FILE)),
		).toString("utf8");
		assert.doesNotMatch(raw, /zephyr/i);
		assert.deepEqual(
			chunks.map((chunk) => chunk.path),
			["README.md", "packages/api/a.ts", "packages/api/b.ts"],
		);
		assert.deepEqual(
			{ ...manifest, builtAt: "" },
			{
				type: "manifest",
				schemaVersion: 1,
				repository: "Fabric-Pro/fabric-oss",
				tag: "v1.2.3",
				commit: "a".repeat(40),
				builtAt: "",
				fileCount: 3,
				chunkCount: 3,
				excluded: { sensitive: 2, secret: 0, oversize: 1 },
			},
		);
		assert.ok(!Number.isNaN(Date.parse(manifest.builtAt)));
	});

	it("drops every file a gitleaks report names, relative or absolute, and never prints it", () => {
		const repo = fixtureRepo(files, ["packages/api/untracked.ts"]);
		const report = `${repo}-gitleaks.json`;
		writeFileSync(
			report,
			JSON.stringify([
				{ File: "packages/api/a.ts", RuleID: "generic-api-key" },
				{ File: join(repo, "README.md"), RuleID: "generic-api-key" },
				{ File: "./packages/api/a.ts", RuleID: "generic-api-key" },
			]),
		);
		const result = runBuild(repo, { FABRIC_BLOCKED_TERMS: TERMS }, [
			"--secret-report",
			report,
		]);
		assert.equal(result.status, 0, result.stderr);
		assert.match(
			result.stdout,
			/excluded: sensitive=2, secret=2, oversize=1/,
		);
		assert.doesNotMatch(`${result.stdout}${result.stderr}`, /a\.ts|README/);
		assert.deepEqual(
			readIndex(result.out).chunks.map((chunk) => chunk.path),
			["packages/api/b.ts"],
		);
	});

	it("fails on a secret report that is not a gitleaks JSON report", () => {
		const repo = fixtureRepo(files, ["packages/api/untracked.ts"]);
		const report = `${repo}-not-a-report.json`;
		writeFileSync(report, JSON.stringify({ findings: [] }));
		const result = runBuild(repo, { FABRIC_BLOCKED_TERMS: TERMS }, [
			"--secret-report",
			report,
		]);
		assert.notEqual(result.status, 0);
		assert.ok(
			!existsSync(join(result.out, OUTPUT_FILE)),
			"no output written",
		);
	});

	it("builds without terms only when explicitly allowed", () => {
		const repo = fixtureRepo(files, ["packages/api/untracked.ts"]);
		const result = runBuild(repo, {}, ["--allow-missing-terms"]);
		assert.equal(result.status, 0, result.stderr);
		assert.equal(readIndex(result.out).manifest.fileCount, 5);
	});

	it("is deterministic apart from builtAt", () => {
		const repo = fixtureRepo(files, ["packages/api/untracked.ts"]);
		const rules = [
			{ index: 1, regex: /ZephyrCorp|zephyr-corp/i, warnOnly: false },
		];
		const once = buildIndex({
			source: repo,
			tag: "v1",
			commit: "c",
			rules,
			builtAt: "t",
		});
		const twice = buildIndex({
			source: repo,
			tag: "v1",
			commit: "c",
			rules,
			builtAt: "t",
		});
		assert.deepEqual(once, twice);
	});
});
