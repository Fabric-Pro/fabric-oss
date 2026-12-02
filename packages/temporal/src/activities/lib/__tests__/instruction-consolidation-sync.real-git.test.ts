/**
 * `runConsolidationSync` against real git over file:// (specs/2026-12-01-
 * copy-ai-files): the copied files follow the code repository one way.
 * A changed file is overwritten, a file gone from the code repository is
 * deleted, a file the copy did not create is left alone, an equal tree pushes
 * nothing, and the code repository is never written.
 */
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const repos = vi.hoisted(() => ({ source: "", target: "" }));

vi.mock("@repo/database", () => ({
	getProjectRepoIntegration: async (id: string) => ({
		id,
		provider: "GITHUB",
		repositoryUrl: id === "int-code" ? repos.source : repos.target,
		defaultBranch: "main",
		authMethod: "PAT",
	}),
}));
vi.mock("@repo/integrations", () => ({
	resolveFreshRepoToken: async () => ({
		token: "example-token",
		authMethod: "PAT",
	}),
}));
vi.mock("@repo/integrations/instruction-pull-requests", () => ({
	credentialFreeUrl: (url: string) => url,
	repositoryIdentity: () => ({
		provider: "GITHUB",
		owner: "example-org",
		repo: "example-app",
	}),
}));
vi.mock("../instruction-sync-git", async (importOriginal) => {
	const original =
		await importOriginal<typeof import("../instruction-sync-git")>();
	return {
		...original,
		// The production env, plus the file protocol for this test only; a
		// file:// URL has no host, so the credential is scoped to a stand-in.
		buildGitEnv: (input: Parameters<typeof original.buildGitEnv>[0]) => ({
			...original.buildGitEnv({
				...input,
				host: input.host || "localhost",
			}),
			GIT_CONFIG_COUNT: "1",
			GIT_CONFIG_KEY_0: "protocol.file.allow",
			GIT_CONFIG_VALUE_0: "always",
		}),
	};
});

import { runConsolidationSync } from "../instruction-consolidation-git";

let hasGit = true;
try {
	execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
	hasGit = false;
}

const MAIL = ["dev", "example.com"].join("@");
const PERSON = { name: "Example Person", email: MAIL };
const FABRIC = { name: "Fabric", email: ["noreply", "example.com"].join("@") };

let work: string;

function git(cwd: string, args: string[]): string {
	return execFileSync("git", args, {
		cwd,
		env: {
			PATH: process.env.PATH,
			HOME: work,
			GIT_CONFIG_NOSYSTEM: "1",
			GIT_CONFIG_GLOBAL: "/dev/null",
		},
		encoding: "utf8",
	}).trim();
}

/** A bare repository seeded with `files`; returns its path. */
async function bareWith(
	name: string,
	files: Record<string, string>,
): Promise<string> {
	const seed = path.join(work, `${name}-seed`);
	for (const [file, text] of Object.entries(files)) {
		await mkdir(path.dirname(path.join(seed, file)), { recursive: true });
		await writeFile(path.join(seed, file), text);
	}
	git(seed, ["init", "-q", "-b", "main"]);
	git(seed, ["add", "-A"]);
	commit(seed, "Initial commit");
	const bare = path.join(work, `${name}.git`);
	git(work, ["clone", "-q", "--bare", seed, bare]);
	git(bare, ["config", "uploadpack.allowFilter", "true"]);
	git(bare, ["config", "uploadpack.allowAnySHA1InWant", "true"]);
	return bare;
}

function commit(dir: string, message: string) {
	git(dir, [
		"-c",
		"user.name=Example",
		"-c",
		`user.email=${MAIL}`,
		"commit",
		"-q",
		"-m",
		message,
	]);
}

function show(bare: string, file: string): string | null {
	try {
		return git(bare, ["show", `main:${file}`]);
	} catch {
		return null;
	}
}

const FILES = [
	{ from: "CLAUDE.md", to: "CLAUDE.md" },
	{ from: ".claude/rules/style.md", to: "rules/style.md" },
	{ from: ".claude/rules/gone.md", to: "rules/gone.md" },
	// An identical duplicate the copy left out: never written.
	{ from: ".cursor/rules/style.md", to: null },
];

function sync() {
	return runConsolidationSync({
		projectId: "proj-1",
		userId: "user-1",
		organizationId: "org-1",
		sourceIntegrationId: "int-code",
		targetIntegrationId: "int-target",
		files: FILES,
		author: PERSON,
		committer: FABRIC,
		date: "2026-12-01T10:00:00Z",
		signal: new AbortController().signal,
	});
}

describe.skipIf(!hasGit)("consolidation copy sync against real git", () => {
	let sourceBare: string;
	let targetBare: string;

	beforeAll(async () => {
		work = await mkdtemp(path.join(tmpdir(), "consolidation-sync-git-"));
		sourceBare = await bareWith("code", {
			"CLAUDE.md": "use pnpm\n",
			".claude/rules/style.md": "tabs\n",
			".claude/rules/gone.md": "old rule\n",
			"src/index.ts": "export {};\n",
		});
		targetBare = await bareWith("instructions", {
			"README.md": "managed by Fabric\n",
			"CLAUDE.md": "use pnpm\n",
			"rules/style.md": "tabs\n",
			"rules/gone.md": "old rule\n",
			"rules/added-in-fabric.md": "kept\n",
		});
		repos.source = pathToFileURL(sourceBare).href;
		repos.target = pathToFileURL(targetBare).href;
	}, 120_000);

	afterAll(async () => {
		await rm(work, { recursive: true, force: true });
	});

	it("pushes nothing while the copy equals the code repository", async () => {
		const before = git(targetBare, ["rev-parse", "main"]);
		await expect(sync()).resolves.toMatchObject({
			syncedCommitSha: null,
			changed: 0,
			deleted: 0,
		});
		expect(git(targetBare, ["rev-parse", "main"])).toBe(before);
	}, 60_000);

	it("updates changed files, deletes removed ones and keeps the rest", async () => {
		const checkout = path.join(work, "code-checkout");
		git(work, ["clone", "-q", sourceBare, checkout]);
		await writeFile(path.join(checkout, "CLAUDE.md"), "use pnpm 11\n");
		git(checkout, ["rm", "-q", ".claude/rules/gone.md"]);
		git(checkout, ["add", "-A"]);
		commit(checkout, "Change the rules");
		git(checkout, ["push", "-q", "origin", "main"]);
		const sourceTip = git(sourceBare, ["rev-parse", "main"]);

		const result = await sync();

		expect(result).toMatchObject({
			sourceCommitSha: sourceTip,
			changed: 1,
			deleted: 1,
		});
		expect(result.syncedCommitSha).toBe(
			git(targetBare, ["rev-parse", "main"]),
		);
		expect(show(targetBare, "CLAUDE.md")).toBe("use pnpm 11");
		expect(show(targetBare, "rules/gone.md")).toBeNull();
		expect(show(targetBare, "rules/style.md")).toBe("tabs");
		expect(show(targetBare, "rules/added-in-fabric.md")).toBe("kept");
		expect(show(targetBare, "README.md")).toBe("managed by Fabric");
		expect(show(targetBare, "src/index.ts")).toBeNull();
		expect(git(targetBare, ["log", "-1", "--format=%s", "main"])).toBe(
			"Sync AI instructions from example-org/example-app",
		);
		// The code repository is only read.
		expect(git(sourceBare, ["rev-parse", "main"])).toBe(sourceTip);
	}, 60_000);

	it("overwrites a copied file edited in the instructions repository", async () => {
		const checkout = path.join(work, "instructions-checkout");
		git(work, ["clone", "-q", targetBare, checkout]);
		await writeFile(path.join(checkout, "rules", "style.md"), "spaces\n");
		git(checkout, ["add", "-A"]);
		commit(checkout, "Edit in the instructions repository");
		git(checkout, ["push", "-q", "origin", "main"]);

		await expect(sync()).resolves.toMatchObject({ changed: 1, deleted: 0 });
		expect(show(targetBare, "rules/style.md")).toBe("tabs");
	}, 60_000);
});
