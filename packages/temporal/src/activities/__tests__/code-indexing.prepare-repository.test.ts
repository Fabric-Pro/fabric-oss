import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { MockActivityEnvironment } from "@temporalio/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectPrivateCodeIndexPath } from "./helpers/code-index-privacy";

const credentials = vi.hoisted(() => ({
	project: vi.fn(),
	repo: vi.fn(),
	member: vi.fn(),
	github: vi.fn(),
	fresh: vi.fn(),
	refresh: vi.fn(),
	markReauth: vi.fn(),
}));

vi.mock("@repo/database", async (original) => ({
	...(await original<typeof import("@repo/database")>()),
	db: {
		project: { findUnique: credentials.project },
		projectRepositoryIntegration: { findUnique: credentials.repo },
	},
	isOrganizationMember: credentials.member,
}));

vi.mock("@repo/integrations/github", async (original) => ({
	...(await original<typeof import("@repo/integrations/github")>()),
	getGitHubAccessToken: credentials.github,
}));

vi.mock("@repo/integrations/repo-auth", async (original) => ({
	...(await original<typeof import("@repo/integrations/repo-auth")>()),
	resolveFreshRepoToken: credentials.fresh,
	forceReExchangeRepoCredentials: credentials.refresh,
	markRepoReauthRequired: credentials.markReauth,
}));

// The clone is host-local temp (`os.tmpdir()/fabric-code-index-<runId>`). When
// clone, secret scan and walk were separate activities, Temporal could run the
// scan or walk on a different worker host than the clone, where the directory
// does not exist — ENOENT on every retry, and the index stuck "indexing".
// `prepareRepositoryActivity` runs all three in one execution.

// Even fixtures for the old predictable layout live under a private temp root.
const temporary = vi.hoisted(() => ({ root: "" }));
vi.mock("node:os", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:os")>();
	return { ...actual, tmpdir: () => temporary.root || actual.tmpdir() };
});

const jobCalls = vi.hoisted(() => [] as string[]);

vi.mock("../lib/job-progress", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../lib/job-progress")>();
	return {
		...actual,
		jobStep: vi.fn(async (step: string, status: string) => {
			jobCalls.push(`${step}:${status}`);
		}),
		jobSetCounts: vi.fn(async (counts: { totalFiles?: number }) => {
			jobCalls.push(`counts:${counts.totalFiles}`);
		}),
		jobEnsure: vi.fn(async () => undefined),
		jobIncrement: vi.fn(async () => undefined),
		jobHeartbeat: vi.fn(async () => undefined),
		jobComplete: vi.fn(async () => undefined),
		jobFail: vi.fn(async () => undefined),
	};
});

// Assembled from fragments so no source literal looks like a real AWS key to a
// secret scanner; the runtime string still matches the activity's pattern.
const FAKE_AWS_KEY = `${"AK"}${"IA"}${"Q".repeat(16)}`;

const REPO_FILES: Record<string, string> = {
	"src/app.ts": "export const app = 1;\n",
	"src/config.ts": `export const key = "${FAKE_AWS_KEY}";\n`,
	"README.md": "# example\n",
	"logo.png": "not really a png",
	"node_modules/dep/index.js": "module.exports = 1;\n",
};

function writeRepo(dir: string): void {
	gitControl.clonePaths.push(dir);
	for (const [rel, content] of Object.entries(REPO_FILES)) {
		const full = path.join(dir, rel);
		fs.mkdirSync(path.dirname(full), { recursive: true });
		fs.writeFileSync(full, content);
	}
}

// Per-test hooks into the simple-git stand-in.
const gitControl = vi.hoisted(() => ({
	clonePaths: [] as string[],
	/** Runs after a clone has materialised its files, before git "returns". */
	afterClone: null as null | ((clonePath: string) => Promise<void>),
	/** When set, reading the cloned commit fails with this error. */
	logError: null as null | Error,
	/** Every URL git was handed, and the env each git instance ran with. */
	urls: [] as string[],
	envs: [] as Record<string, string>[],
}));

// simple-git stand-in: a "clone" materialises REPO_FILES at the target path.
vi.mock("simple-git", () => ({
	simpleGit: ({ baseDir: dir }: { baseDir?: string } = {}) => ({
		clone: async (url: string, clonePath: string) => {
			gitControl.urls.push(url);
			writeRepo(clonePath);
			await gitControl.afterClone?.(clonePath);
		},
		env(env: Record<string, string>) {
			gitControl.envs.push(env);
			return this;
		},
		listRemote: async () => "ref: refs/heads/main\tHEAD\n",
		log: async () => {
			if (gitControl.logError) {
				throw gitControl.logError;
			}
			return { latest: { hash: "0123456789abcdef" } };
		},
		init: async () => undefined,
		addRemote: async () => undefined,
		fetch: async () => undefined,
		checkout: async () => writeRepo(dir as string),
	}),
}));

const {
	cleanupCloneDirActivity,
	cloneRepositoryActivity,
	prepareRepositoryActivity,
	scanForSecretsActivity,
	walkFileTreeActivity,
} = await import("../code-indexing");

/** Run an activity as Temporal attempt `attempt` in a mock activity context. */
function runAttempt<A extends unknown[], R>(
	attempt: number,
	fn: (...args: A) => Promise<R>,
	...args: A
): Promise<R> {
	return new MockActivityEnvironment({ attempt }).run(
		fn,
		...args,
	) as Promise<R>;
}

/** Run an activity as attempt 1. */
function runActivity<A extends unknown[], R>(
	fn: (...args: A) => Promise<R>,
	...args: A
): Promise<R> {
	return runAttempt(1, fn, ...args);
}

let runSeq = 0;
let runId: string;

/** The pre-prepare clone path `cloneRepositoryActivity` has always used. */
function legacyClonePathFor(id: string): string {
	return path.join(os.tmpdir(), `fabric-code-index-${id}`);
}

/** A prepare attempt's own clone path. */
function clonePathFor(id: string, attempt = 1): string {
	return `${legacyClonePathFor(id)}-a${attempt}`;
}

function artifactsExist(clonePath: string): boolean {
	return (
		fs.existsSync(clonePath) ||
		fs.existsSync(`${clonePath}.code-index-manifest.json`) ||
		fs.existsSync(`${clonePath}.code-index-changed-manifest.json`)
	);
}

function removeRunArtifacts(id: string): void {
	for (const clonePath of [
		legacyClonePathFor(id),
		clonePathFor(id, 1),
		clonePathFor(id, 2),
	]) {
		fs.rmSync(clonePath, { recursive: true, force: true });
		fs.rmSync(`${clonePath}.code-index-manifest.json`, { force: true });
		fs.rmSync(`${clonePath}.code-index-changed-manifest.json`, {
			force: true,
		});
	}
}

function cloneInput(changedFiles?: string[]) {
	return {
		repositoryUrl: "https://github.com/example-org/example-repo",
		branch: "main",
		provider: "GITHUB" as const,
		workflowRunId: runId,
		projectId: "proj-1",
		userId: "user-1",
		organizationId: "org-1",
		...(changedFiles ? { changedFiles } : {}),
	};
}

const connected = {
	projectId: "proj-1",
	project: { organizationId: "org-1" },
	repositoryUrl: "https://github.com/example-org/example-repo",
	provider: "GITHUB",
};
const legacy = {
	organizationId: "org-1",
	repositoryUrl: connected.repositoryUrl,
};

beforeEach(() => {
	for (const mock of Object.values(credentials)) {
		mock.mockReset();
	}
	credentials.repo.mockResolvedValue(connected);
	credentials.project.mockResolvedValue(legacy);
	credentials.member.mockResolvedValue(true);
	credentials.github.mockResolvedValue("example-token");
	credentials.fresh.mockResolvedValue({ token: "example-token" });
	credentials.refresh.mockResolvedValue({ refreshed: false });
	temporary.root = fs.mkdtempSync(
		path.join(os.tmpdir(), "fabric-code-index-test-"),
	);
	runId = `prepare-test-${process.pid}-${runSeq++}`;
	jobCalls.length = 0;
	gitControl.clonePaths.length = 0;
	gitControl.afterClone = null;
	gitControl.logError = null;
	gitControl.urls.length = 0;
	gitControl.envs.length = 0;
});

afterEach(async () => {
	for (const clonePath of gitControl.clonePaths) {
		await cleanupCloneDirActivity({ clonePath });
	}
	removeRunArtifacts(runId);
	fs.rmSync(temporary.root, { recursive: true, force: true });
	temporary.root = "";
});

describe("prepareRepositoryActivity", () => {
	it("clones, redacts secrets and writes the manifest in one execution", async () => {
		const out = await runActivity(prepareRepositoryActivity, cloneInput());

		const clonePath = out.clone.clonePath;
		expect(out.clone).toEqual({
			clonePath,
			commitSha: "0123456789abcdef",
			branch: "main",
		});

		expect(out.scan.secretsFound).toBe(1);
		expect(out.scan.redactionManifest).toEqual([
			{ path: "src/config.ts", type: "secret", count: 1 },
		]);
		const redacted = fs.readFileSync(
			path.join(clonePath, "src/config.ts"),
			"utf8",
		);
		expect(redacted).not.toContain(FAKE_AWS_KEY);
		expect(redacted).toContain("[REDACTED]");

		expect(out.tree).toEqual({
			manifestPath: `${clonePath}.code-index-manifest.json`,
			totalFiles: 3,
			skippedFiles: 1,
		});
		// Counts and a path only — never a file list across the payload boundary.
		expect(out.tree).not.toHaveProperty("files");
		const manifest = JSON.parse(
			fs.readFileSync(out.tree.manifestPath, "utf8"),
		) as Array<{ relativePath: string }>;
		expect(manifest.map((e) => e.relativePath).sort()).toEqual([
			"README.md",
			"src/app.ts",
			"src/config.ts",
		]);

		// Full run: no changed-subset manifest.
		expect(out.changed).toBeUndefined();
		expect(
			fs.existsSync(`${clonePath}.code-index-changed-manifest.json`),
		).toBe(false);

		// Job Hub sees the same step sequence the split activities produced.
		expect(jobCalls).toEqual([
			"clone:running",
			"clone:completed",
			"secretScan:completed",
			"walk:completed",
			"counts:3",
		]);
	});

	it("writes the changed-subset manifest only when changedFiles are passed", async () => {
		const out = await runActivity(
			prepareRepositoryActivity,
			cloneInput(["src/app.ts", "src/deleted.ts"]),
		);

		const clonePath = out.clone.clonePath;
		expect(out.changed).toEqual({
			manifestPath: `${clonePath}.code-index-changed-manifest.json`,
			count: 1,
		});
		const subset = JSON.parse(
			fs.readFileSync(out.changed?.manifestPath as string, "utf8"),
		) as Array<{ relativePath: string }>;
		expect(subset.map((e) => e.relativePath)).toEqual(["src/app.ts"]);
	});

	it("a retry on a fresh host, where attempt 1's clone never existed, re-creates the clone and manifest", async () => {
		const first = await runAttempt(
			1,
			prepareRepositoryActivity,
			cloneInput(),
		);

		// The next attempt lands on a host that has none of it.
		await cleanupCloneDirActivity({ clonePath: first.clone.clonePath });

		const retry = await runAttempt(
			2,
			prepareRepositoryActivity,
			cloneInput(),
		);
		expect(retry.clone.clonePath).not.toBe(first.clone.clonePath);
		expect(
			fs.existsSync(path.join(retry.clone.clonePath, "src/app.ts")),
		).toBe(true);
		expect(retry.tree.totalFiles).toBe(3);
		expect(fs.existsSync(retry.tree.manifestPath)).toBe(true);
		expect(retry.scan.secretsFound).toBe(1);
	});

	it("re-running the same attempt keeps its earlier checkout isolated until cleanup", async () => {
		const first = await runActivity(
			prepareRepositoryActivity,
			cloneInput(["src/app.ts"]),
		);
		const changedPath = first.changed?.manifestPath as string;
		expect(fs.existsSync(changedPath)).toBe(true);
		fs.writeFileSync(first.tree.manifestPath, "[]");

		const again = await runActivity(
			prepareRepositoryActivity,
			cloneInput(),
		);
		const manifest = JSON.parse(
			fs.readFileSync(again.tree.manifestPath, "utf8"),
		) as unknown[];
		expect(manifest).toHaveLength(3);
		expect(again.clone.clonePath).not.toBe(first.clone.clonePath);
		expect(fs.existsSync(changedPath)).toBe(true);
		await cleanupCloneDirActivity({ clonePath: first.clone.clonePath });
		expect(fs.existsSync(path.dirname(first.clone.clonePath))).toBe(false);
		expect(fs.existsSync(again.tree.manifestPath)).toBe(true);
	});

	it("overlapping attempts on one host use separate checkouts, and a late failure removes only its own", async () => {
		// Attempt 1 materialises its checkout, then stalls inside git past the
		// heartbeat timeout; Temporal starts attempt 2 on the same host.
		let releaseAttempt1!: () => void;
		const attempt1Released = new Promise<void>((resolve) => {
			releaseAttempt1 = resolve;
		});
		let markAttempt1Stalled!: () => void;
		const attempt1Stalled = new Promise<void>((resolve) => {
			markAttempt1Stalled = resolve;
		});
		let firstClonePath: string | undefined;
		gitControl.afterClone = async (clonePath) => {
			if (!firstClonePath) {
				firstClonePath = clonePath;
				markAttempt1Stalled();
				await attempt1Released;
				throw new Error("connection reset by peer");
			}
		};
		const attempt1 = runAttempt(1, prepareRepositoryActivity, cloneInput());
		// Start attempt 2 only once attempt 1 is stuck inside git. (Also keeps
		// the two attempts' lazy simple-git imports from overlapping: vitest was
		// seen resolving the real module for the second of two in-flight
		// first-time imports.)
		await attempt1Stalled;

		const attempt2 = await runAttempt(
			2,
			prepareRepositoryActivity,
			cloneInput(["src/app.ts"]),
		);
		expect(attempt2.clone.clonePath).not.toBe(firstClonePath);

		// Attempt 1 resumes and fails; its cleanup must not touch attempt 2.
		releaseAttempt1();
		await expect(attempt1).rejects.toThrow("connection reset by peer");

		expect(artifactsExist(firstClonePath as string)).toBe(false);
		expect(fs.existsSync(path.dirname(firstClonePath as string))).toBe(
			false,
		);
		expect(
			fs.existsSync(path.join(attempt2.clone.clonePath, "src/app.ts")),
		).toBe(true);
		expect(fs.existsSync(attempt2.tree.manifestPath)).toBe(true);
		expect(fs.existsSync(attempt2.changed?.manifestPath as string)).toBe(
			true,
		);
	});

	it("leaves no checkout behind when the clone lands on disk but reading its commit fails", async () => {
		gitControl.logError = new Error("fatal: bad object HEAD");

		await expect(
			runActivity(prepareRepositoryActivity, cloneInput()),
		).rejects.toThrow("bad object HEAD");

		for (const clonePath of gitControl.clonePaths) {
			expect(artifactsExist(clonePath)).toBe(false);
			expect(fs.existsSync(path.dirname(clonePath))).toBe(false);
		}
	});
});

describe("clone credentials", () => {
	it("hands git a token-free URL and carries the token only in git's environment", async () => {
		const out = await runActivity(prepareRepositoryActivity, cloneInput());

		expect(gitControl.urls).toEqual([
			"https://github.com/example-org/example-repo",
		]);
		const basic = Buffer.from("x-access-token:example-token").toString(
			"base64",
		);
		expect(gitControl.envs.length).toBeGreaterThan(0);
		for (const env of gitControl.envs) {
			expect(env).toMatchObject({
				GIT_TERMINAL_PROMPT: "0",
				GIT_CONFIG_KEY_1: "http.https://github.com/.extraHeader",
				GIT_CONFIG_VALUE_1: `Authorization: Basic ${basic}`,
			});
		}
		expect(JSON.stringify(out)).not.toContain("example-token");
	});

	const perRepoInput = () => ({
		...cloneInput(),
		integrationId: "example-integration",
	});
	const refused = {
		type: "CODE_INDEX_REPOSITORY_NOT_AUTHORIZED",
		nonRetryable: true,
	};

	it.each([
		["an absent integration", null],
		[
			"an integration of another project",
			{ ...connected, projectId: "other-project" },
		],
		[
			"an integration in another organization",
			{ ...connected, project: { organizationId: "other-org" } },
		],
		[
			"a different integration destination",
			{
				...connected,
				repositoryUrl: "https://github.com/example-org/other",
			},
		],
	])("refuses %s before reading credentials", async (_name, repo) => {
		credentials.repo.mockResolvedValue(repo);
		await expect(
			runActivity(prepareRepositoryActivity, perRepoInput()),
		).rejects.toMatchObject(refused);
		expect(credentials.fresh).not.toHaveBeenCalled();
		expect(credentials.github).not.toHaveBeenCalled();
		expect(gitControl.urls).toEqual([]);
	});

	it.each([
		["an absent project", null],
		[
			"a legacy project in another organization",
			{ ...legacy, organizationId: "other-org" },
		],
		[
			"a different legacy destination",
			{
				...legacy,
				repositoryUrl: "https://github.com/example-org/other",
			},
		],
	])(
		"refuses %s before reading the person's credential",
		async (_name, project) => {
			credentials.project.mockResolvedValue(project);
			await expect(
				runActivity(prepareRepositoryActivity, cloneInput()),
			).rejects.toMatchObject(refused);
			expect(credentials.member).not.toHaveBeenCalled();
			expect(credentials.github).not.toHaveBeenCalled();
			expect(gitControl.urls).toEqual([]);
		},
	);

	it.each(["projectId", "organizationId", "userId"] as const)(
		"refuses a legacy input without %s",
		async (key) => {
			if (key === "organizationId") {
				credentials.project.mockResolvedValue({
					...legacy,
					organizationId: null,
				});
			}
			await expect(
				runActivity(prepareRepositoryActivity, {
					...cloneInput(),
					[key]: key === "organizationId" ? null : undefined,
				}),
			).rejects.toMatchObject(refused);
			expect(credentials.github).not.toHaveBeenCalled();
			expect(gitControl.urls).toEqual([]);
		},
	);

	const usernameUrl = new URL("https://github.com/example-org/example-repo");
	usernameUrl.username = "example-user";
	const passwordUrl = new URL("https://github.com/example-org/example-repo");
	passwordUrl.password = "example-password";

	it.each([
		"http://github.com/example-org/example-repo",
		usernameUrl.href,
		passwordUrl.href,
		"https://github.com/example-org/example-repo?token=example",
		"https://github.com/example-org/example-repo#example",
		"not a URL",
	])(
		"refuses unsafe clone URL %s before reading credentials",
		async (repositoryUrl) => {
			credentials.repo.mockResolvedValue({ ...connected, repositoryUrl });
			await expect(
				runActivity(prepareRepositoryActivity, {
					...perRepoInput(),
					repositoryUrl,
				}),
			).rejects.toMatchObject(refused);
			expect(credentials.fresh).not.toHaveBeenCalled();
			expect(gitControl.urls).toEqual([]);
		},
	);

	it("clones a connected Bitbucket repository with Bitbucket's Git username", async () => {
		const repositoryUrl = "https://bitbucket.org/example-ws/example-repo";
		credentials.repo.mockResolvedValue({
			...connected,
			repositoryUrl,
			provider: "BITBUCKET",
		});
		credentials.fresh.mockResolvedValue({
			token: "example-token",
			username: "dev@example.com",
		});

		await runActivity(prepareRepositoryActivity, {
			...perRepoInput(),
			repositoryUrl,
			provider: "BITBUCKET",
		});

		expect(gitControl.urls).toEqual([repositoryUrl]);
		const basic = Buffer.from(
			"x-bitbucket-api-token-auth:example-token",
		).toString("base64");
		for (const env of gitControl.envs) {
			expect(env).toMatchObject({
				GIT_CONFIG_KEY_1: "http.https://bitbucket.org/.extraHeader",
				GIT_CONFIG_VALUE_1: `Authorization: Basic ${basic}`,
			});
		}
	});

	it("refuses a legacy Bitbucket repository, which has no connection to read", async () => {
		const repositoryUrl = "https://bitbucket.org/example-ws/example-repo";
		credentials.project.mockResolvedValue({ ...legacy, repositoryUrl });
		await expect(
			runActivity(prepareRepositoryActivity, {
				...cloneInput(),
				repositoryUrl,
				provider: "BITBUCKET",
			}),
		).rejects.toMatchObject(refused);
		expect(gitControl.urls).toEqual([]);
	});

	it("refuses a legacy repository with an unsupported provider", async () => {
		const repositoryUrl = "https://example.com/example-org/example-repo";
		credentials.project.mockResolvedValue({ ...legacy, repositoryUrl });
		await expect(
			runActivity(prepareRepositoryActivity, {
				...cloneInput(),
				repositoryUrl,
			}),
		).rejects.toMatchObject(refused);
		expect(credentials.member).not.toHaveBeenCalled();
		expect(gitControl.urls).toEqual([]);
	});

	it("refuses a starting user who no longer belongs to the legacy project's organization", async () => {
		credentials.member.mockResolvedValue(false);
		await expect(
			runActivity(prepareRepositoryActivity, cloneInput()),
		).rejects.toMatchObject(refused);
		expect(credentials.member).toHaveBeenCalledWith("user-1", "org-1");
		expect(credentials.github).not.toHaveBeenCalled();
		expect(gitControl.urls).toEqual([]);
	});

	it.each([false, true])(
		"fails without a current credential even with an old inline token (integration: %s)",
		async (perRepo) => {
			credentials.fresh.mockResolvedValue({ token: null });
			credentials.github.mockResolvedValue(null);
			await expect(
				runActivity(prepareRepositoryActivity, {
					...(perRepo ? perRepoInput() : cloneInput()),
					token: "example-old-token",
				}),
			).rejects.toMatchObject({
				type: "CODE_INDEX_REPOSITORY_TOKEN_MISSING",
				message: "No repository token available",
				nonRetryable: true,
			});
			expect(gitControl.urls).toEqual([]);
		},
	);

	it("accepts an old workflow's inline token field and clones with the current credential", async () => {
		await runActivity(prepareRepositoryActivity, {
			...perRepoInput(),
			token: "example-old-token",
		});
		expect(credentials.fresh).toHaveBeenCalledWith({
			integrationId: "example-integration",
			projectId: "proj-1",
			organizationId: "org-1",
			userId: "user-1",
			expectedRepository: {
				url: connected.repositoryUrl,
				organizationId: "org-1",
			},
		});
		expect(JSON.stringify(gitControl.envs)).toContain(
			Buffer.from("x-access-token:example-token").toString("base64"),
		);
		expect(JSON.stringify(gitControl.envs)).not.toContain(
			Buffer.from("x-access-token:example-old-token").toString("base64"),
		);
	});

	it("re-exchanges and retries once on a connected repo's git auth failure", async () => {
		credentials.refresh.mockResolvedValue({ refreshed: true });
		credentials.fresh
			.mockResolvedValueOnce({ token: "example-before-refresh" })
			.mockResolvedValueOnce({ token: "example-after-refresh" });
		gitControl.afterClone = async () => {
			if (gitControl.urls.length === 1) {
				throw new Error("Authentication failed");
			}
		};
		await runActivity(prepareRepositoryActivity, perRepoInput());
		expect(gitControl.urls).toHaveLength(2);
		expect(credentials.refresh).toHaveBeenCalledTimes(1);
		expect(credentials.fresh).toHaveBeenCalledTimes(2);
		expect(credentials.markReauth).not.toHaveBeenCalled();
	});

	it("marks a connected repo for reauthentication after git refuses the token", async () => {
		gitControl.afterClone = async () => {
			throw new Error("Authentication failed");
		};
		await expect(
			runActivity(prepareRepositoryActivity, perRepoInput()),
		).rejects.toMatchObject({
			type: "REAUTH_REQUIRED",
			nonRetryable: true,
		});
		expect(credentials.markReauth).toHaveBeenCalledWith(
			expect.objectContaining({ integrationId: "example-integration" }),
		);
	});

	it("redacts raw and Basic tokens and drops the cause of a git error", async () => {
		const basic = Buffer.from("x-access-token:example-token").toString(
			"base64",
		);
		gitControl.logError = new Error(
			`git failed: example-token Basic ${basic}`,
			{
				cause: new Error("example-token"),
			},
		);
		const attempt = runActivity(prepareRepositoryActivity, cloneInput());
		await expect(attempt).rejects.toThrow(
			"git failed: [REDACTED] Basic [REDACTED]",
		);
		await expect(attempt).rejects.not.toHaveProperty("cause");
	});
});

describe("split clone → scan → walk activities (histories recorded before prepare)", () => {
	it("fail with ENOENT when the scan or walk runs on a host without the clone", async () => {
		const { clonePath } = await runActivity(
			cloneRepositoryActivity,
			cloneInput(),
		);
		expect(path.dirname(clonePath)).not.toBe(os.tmpdir());
		expect(fs.existsSync(clonePath)).toBe(true);

		// Worker B never had worker A's host-local temp dir.
		fs.rmSync(clonePath, { recursive: true, force: true });

		await expect(
			runActivity(scanForSecretsActivity, { clonePath }),
		).rejects.toMatchObject({ code: "ENOENT" });
		await expect(
			runActivity(walkFileTreeActivity, { clonePath }),
		).rejects.toMatchObject({ code: "ENOENT" });
	});
});

describe("private code-index artifacts", () => {
	it("keeps the clone and both manifests inside one private directory", async () => {
		const out = await runActivity(
			prepareRepositoryActivity,
			cloneInput(["src/app.ts"]),
		);
		const parent = path.dirname(out.clone.clonePath);
		expect(parent).not.toBe(os.tmpdir());
		expectPrivateCodeIndexPath(parent, 0o700);
		expect(path.dirname(out.tree.manifestPath)).toBe(parent);
		expect(path.dirname(out.changed?.manifestPath as string)).toBe(parent);
	});

	it("does not replace an existing checkout at the old predictable path", async () => {
		const oldPath = clonePathFor(runId);
		fs.mkdirSync(oldPath, { recursive: true });
		fs.writeFileSync(path.join(oldPath, "sentinel.txt"), "keep me");
		const out = await runActivity(prepareRepositoryActivity, cloneInput());
		expect(out.clone.clonePath).not.toBe(oldPath);
		expect(
			fs.readFileSync(path.join(oldPath, "sentinel.txt"), "utf8"),
		).toBe("keep me");
	});
});

describe("legacy cleanup", () => {
	it("removes a recorded clone and manifests without removing its parent", async () => {
		const parent = fs.mkdtempSync(
			path.join(os.tmpdir(), "legacy-cleanup-test-"),
		);
		const clonePath = path.join(parent, "old-clone");
		fs.mkdirSync(clonePath);
		fs.writeFileSync(`${clonePath}.code-index-manifest.json`, "[]");
		fs.writeFileSync(`${clonePath}.code-index-changed-manifest.json`, "[]");
		try {
			await cleanupCloneDirActivity({ clonePath });
			expect(artifactsExist(clonePath)).toBe(false);
			expect(fs.existsSync(parent)).toBe(true);
		} finally {
			fs.rmSync(parent, { recursive: true, force: true });
		}
	});
});
