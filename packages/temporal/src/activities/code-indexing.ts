/**
 * Code Indexing Activities
 *
 * Temporal activities for the code indexing workflow (Phase 2).
 * Handles: shallow clone, secret scan, AST chunking, embedding,
 * Qdrant upsert, file summary generation, and cleanup.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
	type CodeIndexFailOutcome,
	db,
	failCodeIndexUnlessOwnReady,
	parseRepoUrl,
	updateCodeIndexProgress,
	updateCodeIndexStats,
	updateCodeIndexStatus,
	upsertProjectCodeIndex,
} from "@repo/database";
import {
	forceReExchangeRepoCredentials,
	GIT_AUTH_OPTIONS,
	gitAuthForClone,
	isGitAuthError,
	markRepoReauthRequired,
	resolveFreshRepoToken,
	resolveLegacyCodeIndexCredential,
} from "@repo/integrations/repo-auth";
import { logger } from "@repo/logs";
import type { TenantContext } from "@repo/rag/lib/embedding/types";
import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import type { SimpleGit } from "simple-git";
import {
	CODE_INDEX_REPOSITORY_NOT_AUTHORIZED,
	CODE_INDEX_REPOSITORY_TOKEN_MISSING,
	isCodeIndexRepositoryUrl,
	NO_CODE_INDEX_REPOSITORY_TOKEN,
} from "../code-indexing-repository";
import {
	JOB_SOURCE,
	JOB_STEPS,
	jobComplete,
	jobEnsure,
	jobFail,
	jobHeartbeat,
	jobIncrement,
	jobSetCounts,
	jobStep,
	seedJobSteps,
} from "./lib/job-progress";
import {
	createPrivateCodeIndexDirectory,
	writePrivateCodeIndexFile,
} from "./lib/private-code-index-path";
import { resolveRepositoryAuthContext } from "./lib/repository-auth-context";

/**
 * Throw a non-retryable ApplicationFailure for errors that should not be retried.
 * (auth failures, repo not found, invalid input, etc.)
 */
function nonRetryable(message: string, type?: string): never {
	throw ApplicationFailure.nonRetryable(message, type ?? "NON_RETRYABLE");
}

/**
 * Strip credentials from any clone URL embedded in a message before it is
 * thrown / persisted. Git echoes the full `//user:token@host` URL in some fatal
 * messages (e.g. repository-not-found), which would otherwise land in the DB,
 * Temporal history, and worker logs.
 */
export function redactCloneUrl(message: string): string {
	// Consume even an unterminated run once, so embedded slashes don't
	// restart the same search. Only an @ ends a credential match.
	return message.replace(/\/\/[^@\s]*@?/g, (part) =>
		part.endsWith("@") ? "//***@" : part,
	);
}

/**
 * Classify git clone errors as retryable or non-retryable.
 */
function classifyCloneError(msg: string): never {
	// Auth failures
	if (
		msg.includes("Authentication failed") ||
		msg.includes("401") ||
		msg.includes("403") ||
		msg.includes("could not read Username")
	) {
		nonRetryable(`Authentication failed: ${msg}`, "AUTH_FAILURE");
	}
	// Repo not found
	if (
		msg.includes("not found") ||
		msg.includes("404") ||
		msg.includes("does not exist") ||
		msg.includes("Repository not found")
	) {
		nonRetryable(`Repository not found: ${msg}`, "NOT_FOUND");
	}
	// Branch not found
	if (msg.includes("Remote branch") && msg.includes("not found")) {
		nonRetryable(`Branch not found: ${msg}`, "BRANCH_NOT_FOUND");
	}
	// Invalid URL
	if (msg.includes("Invalid URL") || msg.includes("ERR_INVALID_URL")) {
		nonRetryable(`Invalid repository URL: ${msg}`, "INVALID_INPUT");
	}
	// Everything else is retryable (network timeouts, transient failures)
	throw new Error(msg);
}

/** True when a clone failed because the requested branch does not exist. */
function isBranchNotFoundError(error: unknown): boolean {
	const msg = error instanceof Error ? error.message : String(error);
	return msg.includes("Remote branch") && msg.includes("not found");
}

/**
 * Parse a repo's default branch out of `git ls-remote --symref <url> HEAD`
 * output, e.g. `ref: refs/heads/master\tHEAD`. Returns null if not present.
 */
export function parseDefaultBranchFromSymref(output: string): string | null {
	const match = output.match(/^ref:\s+refs\/heads\/(\S+)\s+HEAD/m);
	return match?.[1] ?? null;
}

/**
 * Resolve a repository's real default branch via `git ls-remote --symref`, so
 * we never assume "main" (a master-default repo would 404 on `--branch main`).
 * Falls back to "main" only if the lookup itself fails.
 */
async function resolveDefaultBranch(
	git: SimpleGit,
	url: string,
): Promise<string> {
	try {
		const output = await git.listRemote(["--symref", url, "HEAD"]);
		const branch = parseDefaultBranchFromSymref(output);
		if (branch) {
			return branch;
		}
	} catch {
		// Deliberately not logging the error: git's stderr is not ours to
		// publish. Fall back to the conventional default.
		logger.warn(
			"[CodeIndexing] Could not resolve default branch via ls-remote; falling back to main.",
		);
	}
	return "main";
}

/** Shallow, single-branch clone of one branch. */
async function cloneBranch(
	git: SimpleGit,
	url: string,
	clonePath: string,
	branch: string,
): Promise<void> {
	await git.clone(url, clonePath, [
		"--depth",
		"1",
		"--single-branch",
		"--branch",
		branch,
	]);
}

// =============================================================================
// Types
// =============================================================================

export interface CloneRepositoryInput {
	repositoryUrl: string;
	branch?: string;
	/** Legacy activity payload field. Credential resolution ignores it. */
	token?: string;
	provider: "GITHUB" | "AZURE_DEVOPS" | "GITLAB" | "BITBUCKET";
	workflowRunId: string;
	/** Pin clone to a specific commit (for continuation consistency) */
	commitSha?: string;
	/**
	 * Project-repo integration coordinates. When present, the clone proactively
	 * refreshes a near-expiry OAuth token and self-heals a mid-clone auth failure
	 * via a forced re-exchange + retry before failing reconnect-required.
	 */
	integrationId?: string;
	projectId?: string;
	userId?: string;
	organizationId?: string | null;
	/** Chain that owns this run's writes; fences its Job Hub writes. */
	owner?: CodeIndexRunOwner;
}

type CodeIndexRepositoryReference = Pick<
	CloneRepositoryInput,
	| "repositoryUrl"
	| "integrationId"
	| "projectId"
	| "userId"
	| "organizationId"
>;

type AuthorizedCodeIndexRepository = {
	repositoryUrl: string;
	projectId: string;
	organizationId: string;
	provider: CloneRepositoryInput["provider"];
} & (
	| { integrationId: string; userId: string | null }
	| { integrationId?: undefined; userId: string }
);

function refuseCodeIndexRepository(): never {
	nonRetryable(
		"Repository is no longer connected to this project or the starting user no longer has access.",
		CODE_INDEX_REPOSITORY_NOT_AUTHORIZED,
	);
}

async function authorizeCodeIndexRepository(
	input: CodeIndexRepositoryReference,
): Promise<AuthorizedCodeIndexRepository> {
	const { projectId, organizationId, repositoryUrl, integrationId } = input;
	if (
		!projectId ||
		!organizationId ||
		!isCodeIndexRepositoryUrl(repositoryUrl)
	) {
		refuseCodeIndexRepository();
	}
	if (integrationId !== undefined) {
		const repo = await db.projectRepositoryIntegration.findUnique({
			where: { id: integrationId },
			select: {
				projectId: true,
				repositoryUrl: true,
				provider: true,
				configuredByUserId: true,
				project: { select: { organizationId: true } },
			},
		});
		if (
			!repo ||
			repo.projectId !== projectId ||
			repo.project.organizationId !== organizationId ||
			repo.repositoryUrl !== repositoryUrl
		) {
			refuseCodeIndexRepository();
		}
		return {
			projectId,
			organizationId,
			integrationId,
			repositoryUrl: repo.repositoryUrl,
			provider: repo.provider,
			userId: input.userId ?? repo.configuredByUserId,
		};
	}

	const project = await db.project.findUnique({
		where: { id: projectId },
		select: { organizationId: true, repositoryUrl: true },
	});
	if (
		!project ||
		project.organizationId !== organizationId ||
		project.repositoryUrl !== repositoryUrl ||
		!input.userId
	) {
		refuseCodeIndexRepository();
	}
	const parsed = parseRepoUrl(project.repositoryUrl);
	if (!parsed) {
		refuseCodeIndexRepository();
	}
	if (parsed.provider === "BITBUCKET") {
		nonRetryable(
			"Code indexing is not supported for Bitbucket yet.",
			CODE_INDEX_REPOSITORY_NOT_AUTHORIZED,
		);
	}
	return {
		projectId,
		organizationId,
		repositoryUrl: project.repositoryUrl,
		provider: parsed.provider,
		userId: input.userId,
	};
}

async function readCodeIndexRepositoryToken(
	repo: AuthorizedCodeIndexRepository,
): Promise<string | null> {
	let credential: Awaited<
		ReturnType<typeof resolveLegacyCodeIndexCredential>
	>;
	try {
		if (repo.integrationId !== undefined) {
			const { token } = await resolveFreshRepoToken({
				integrationId: repo.integrationId,
				projectId: repo.projectId,
				userId: repo.userId,
				organizationId: repo.organizationId,
				expectedRepository: {
					url: repo.repositoryUrl,
					organizationId: repo.organizationId,
				},
			});
			return token;
		}
		credential = await resolveLegacyCodeIndexCredential(repo);
	} catch {
		// Credential/provider errors may contain request details. Leave transient
		// lookup errors retryable without serializing the original error or cause.
		throw new Error(
			"Could not read the code indexing repository credential",
		);
	}
	if (credential.status === "not-member") {
		refuseCodeIndexRepository();
	}
	return credential.status === "resolved" ? credential.token : null;
}

export async function checkCodeIndexRepositoryCredentialActivity(
	input: CodeIndexRepositoryReference,
): Promise<boolean> {
	const repository = await authorizeCodeIndexRepository(input);
	return Boolean(await readCodeIndexRepositoryToken(repository));
}

/** Reconstruct a sanitized pinned checkout inside the consuming activity. */
export interface RepositoryMaterializationInput extends CloneRepositoryInput {
	commitSha: string;
}

export interface RepositoryBatchSlice {
	startIndex: number;
	count: number;
	changedFiles?: string[];
}

export interface CloneRepositoryOutput {
	clonePath: string;
	commitSha: string;
	branch: string;
}

export interface ScanForSecretsInput {
	clonePath: string;
	/** Chain that owns this run's writes; fences its Job Hub writes. */
	owner?: CodeIndexRunOwner;
}

export interface ScanForSecretsOutput {
	secretsFound: number;
	redactionManifest: Array<{ path: string; type: string; count: number }>;
}

export interface WalkFileTreeInput {
	clonePath: string;
	/** Chain that owns this run's writes; fences its Job Hub writes. */
	owner?: CodeIndexRunOwner;
}

export interface WalkFileTreeOutput {
	/**
	 * Legacy: the full walked file list. Only present on results recorded before
	 * the on-disk-manifest patch; new runs write the manifest to disk and return
	 * only `manifestPath`. Kept optional so the workflow's pre-patch replay branch
	 * can still read it. Do NOT populate on new runs — a full file list on a large
	 * repo blows past Temporal's per-payload size limit.
	 */
	files?: Array<{
		relativePath: string;
		absolutePath: string;
		sizeBytes: number;
		language: string | null;
	}>;
	/**
	 * Path to the on-disk file manifest (a sibling of the clone dir). New runs
	 * iterate it by index via `readFileManifestSliceActivity` so no file list ever
	 * crosses the workflow boundary. Absent on legacy replay results.
	 */
	manifestPath?: string;
	totalFiles: number;
	skippedFiles: number;
}

/** One entry in the on-disk file manifest. absolutePath is reconstructed on read. */
interface FileManifestDiskEntry {
	relativePath: string;
	language: string | null;
}

/** A manifest slice hydrated with a reconstructed absolutePath, for activities. */
export interface FileManifestEntry {
	relativePath: string;
	absolutePath: string;
	language: string | null;
}

export interface ReadFileManifestSliceInput {
	manifestPath: string;
	/** Clone dir the manifest was walked from — absolutePath is derived from it. */
	clonePath: string;
	startIndex: number;
	count: number;
}

export interface SelectChangedFilesFromManifestInput {
	manifestPath: string;
	clonePath: string;
	changedFiles: string[];
}

export interface SelectChangedFilesFromManifestOutput {
	/** On-disk manifest of just the changed indexable files. */
	manifestPath: string;
	count: number;
}

export interface PrepareRepositoryInput extends CloneRepositoryInput {
	/** New worker-local consumers recreate their own checkout; dispose on its owner. */
	disposeAfterPrepare?: boolean;
	/** Stable ordering for independently reconstructed batches. */
	sortManifest?: boolean;
	/**
	 * Incremental runs only: the pushed changed-file list. When present, the
	 * activity also writes the changed-subset manifest the embed phase iterates.
	 */
	changedFiles?: string[];
}

export interface PrepareRepositoryOutput {
	clone: CloneRepositoryOutput;
	scan: ScanForSecretsOutput;
	/** Counts and the on-disk manifest path only — never a file list. */
	tree: { manifestPath: string; totalFiles: number; skippedFiles: number };
	/** Present only when `changedFiles` was passed. */
	changed?: SelectChangedFilesFromManifestOutput;
}

/**
 * The indexing chain a run-scoped activity acts for — the workflow's
 * `firstExecutionRunId` (the same across continueAsNew) and the current run's
 * start time (ISO string). The workflow id is stable per repo and a re-index
 * terminates the previous run without stopping its in-flight activities, so
 * the ProjectCodeIndex writers use this to keep a superseded chain's late
 * write off its successor's row (see `CodeIndexOwner` in @repo/database).
 *
 * `runId` also fences every Job Hub write (`jobFence`). The Job Hub row is per
 * repo, not per branch. Every start path labels the open row with the new
 * chain's first run id right after `workflow.start`, and the chain's init then
 * makes an ordered claim on it (`startedAt`; see `initCodeIndexActivity`), so
 * a terminated chain's late write — even one whose own index row it still
 * owns, as after a branch change — no longer matches the row.
 *
 * Optional: activity tasks scheduled before this field existed carry none and
 * keep the unconditional writes.
 */
export interface CodeIndexRunOwner {
	runId: string;
	startedAt: string;
}

/** The Job Hub fence for a run-scoped activity: its chain, when known. */
function jobFence(owner: CodeIndexRunOwner | undefined): { runId?: string } {
	return owner ? { runId: owner.runId } : {};
}

export interface CodeIndexBatchInput {
	repository?: RepositoryMaterializationInput;
	repositoryBatch?: RepositoryBatchSlice;
	files: Array<{ relativePath: string; absolutePath: string }>;
	projectId: string;
	userId: string;
	organizationId?: string | null;
	repoName: string;
	/** Repository integration this batch belongs to (null = default repo). */
	repositoryIntegrationId?: string | null;
	/** Override embedding model from project RAG settings (e.g., "VOYAGE_CODE_3") */
	codeEmbeddingModel?: string | null;
	/**
	 * Live-progress inputs (embed loop only, replay-safe additive fields). The
	 * branch keys the ProjectCodeIndex row; `filesProcessedSoFar` + this batch's
	 * file count is written as `indexedFileCount` after embedding, against
	 * `totalFileCount`. Absent (undefined) on the legacy path and other callers,
	 * where the progress write is skipped.
	 */
	branch?: string;
	filesProcessedSoFar?: number;
	totalFileCount?: number;
	/**
	 * Chain that owns this run's writes: fences the batch's Job Hub writes and
	 * (chunk + embed) the live-progress write to the index row.
	 */
	owner?: CodeIndexRunOwner;
}

export interface ChunkAndEmbedBatchOutput {
	chunksCreated: number;
	filesProcessed: number;
	errors: string[];
}

export interface GenerateFileSummariesOutput {
	summariesCreated: number;
	errors: string[];
	/**
	 * Files in the batch left without a summary. Not `errors.length`: one
	 * failed embed call is one error for every file in the batch. Absent from
	 * results recorded before it existed.
	 */
	failedFiles?: number;
}

/** @deprecated Use CodeIndexBatchInput */
export type ChunkAndEmbedBatchInput = CodeIndexBatchInput;
/** @deprecated Use CodeIndexBatchInput */
export type GenerateFileSummariesInput = CodeIndexBatchInput;

export interface UpdateCodeIndexInput {
	repository?: RepositoryMaterializationInput;
	projectId: string;
	repositoryIntegrationId?: string | null;
	branch?: string;
	userId: string;
	organizationId?: string | null;
	commitSha: string;
	filesIndexed: number;
	chunksCreated: number;
	summariesCreated: number;
	indexDurationMs: number;
	/**
	 * Precomputed manifest (legacy path). Ignored when `manifestPath` is set —
	 * the activity then reads the on-disk manifest instead, so the file list
	 * never crosses the payload boundary.
	 */
	fileManifest?: Array<{
		path: string;
		sha: string;
		language: string | null;
	}>;
	/** On-disk manifest to build fileManifest from (new path). */
	manifestPath?: string;
	redactionManifest?: Array<{ path: string; type: string; count: number }>;
	workflowId?: string;
	/** Incremental run — preserve index totals, stamp lastIncrementalAt. */
	incremental?: boolean;
	/** Chain that owns this run's writes; see CodeIndexRunOwner. */
	owner?: CodeIndexRunOwner;
	/**
	 * Files still without a summary after the workflow's re-pass, out of
	 * `summariesTotal`. Absent from runs recorded before the workflow counted
	 * them.
	 */
	summariesFailed?: number;
	summariesTotal?: number;
}

export interface CleanupCloneDirInput {
	clonePath: string;
}

/**
 * Deterministic context id for a code vector. Folding the repository integration
 * id in keeps two repos that share a file path from colliding on the same Qdrant
 * point id. Legacy rows (null integration — the project's default repo) keep the
 * original id shape so their existing vectors stay addressable.
 */
function codeContextId(
	kind: "code" | "code-summary",
	projectId: string,
	repositoryIntegrationId: string | null | undefined,
	relativePath: string,
	chunkIndex = 0,
): string {
	const repoSegment = repositoryIntegrationId
		? `${repositoryIntegrationId}:`
		: "";
	const suffix = kind === "code" ? `:${chunkIndex}` : "";
	return `${kind}:${projectId}:${repoSegment}${relativePath}${suffix}`;
}

// =============================================================================
// File filtering
// =============================================================================

const MAX_FILE_SIZE = 500 * 1024; // 500KB

const SKIP_EXTENSIONS = new Set([
	".png",
	".jpg",
	".jpeg",
	".gif",
	".svg",
	".ico",
	".bmp",
	".webp",
	".mp3",
	".mp4",
	".wav",
	".avi",
	".mov",
	".pdf",
	".zip",
	".tar",
	".gz",
	".rar",
	".7z",
	".exe",
	".dll",
	".so",
	".dylib",
	".woff",
	".woff2",
	".ttf",
	".eot",
	".min.js",
	".min.css",
	".map",
	".lock",
	".sum",
]);

const SKIP_DIRS = new Set([
	"node_modules",
	".git",
	".next",
	".nuxt",
	"dist",
	"build",
	"out",
	"__pycache__",
	".venv",
	"venv",
	"vendor",
	"target",
	".idea",
	".vscode",
	"coverage",
	".turbo",
]);

function detectLanguageFromExt(ext: string): string | null {
	const map: Record<string, string> = {
		".ts": "typescript",
		".tsx": "typescript",
		".js": "javascript",
		".jsx": "javascript",
		".mjs": "javascript",
		".cjs": "javascript",
		".py": "python",
		".rs": "rust",
		".go": "go",
		".java": "java",
		".rb": "ruby",
		".php": "php",
		".cs": "csharp",
		".cpp": "cpp",
		".c": "c",
		".h": "c",
		".hpp": "cpp",
		".swift": "swift",
		".kt": "kotlin",
		".scala": "scala",
		".sh": "bash",
		".yaml": "yaml",
		".yml": "yaml",
		".json": "json",
		".toml": "toml",
		".md": "markdown",
		".sql": "sql",
		".css": "css",
		".scss": "scss",
		".html": "html",
		".vue": "vue",
		".svelte": "svelte",
		".prisma": "prisma",
		".graphql": "graphql",
		".proto": "protobuf",
		".tf": "terraform",
	};
	return map[ext] ?? null;
}

function shouldSkipFile(relativePath: string, sizeBytes: number): boolean {
	if (sizeBytes > MAX_FILE_SIZE || sizeBytes === 0) {
		return true;
	}

	const ext = path.extname(relativePath).toLowerCase();
	if (SKIP_EXTENSIONS.has(ext)) {
		return true;
	}

	const parts = relativePath.split("/");
	for (const part of parts) {
		if (SKIP_DIRS.has(part)) {
			return true;
		}
	}

	const filename = path.basename(relativePath);
	if (
		filename.startsWith(".") &&
		!filename.startsWith(".env") &&
		filename !== ".gitignore"
	) {
		return true;
	}

	return false;
}

// =============================================================================
// Shared helpers
// =============================================================================

/** Context types for code index vectors. */
const CODE_CONTEXT_TYPES = ["CODE_FILE", "CODE_FILE_SUMMARY"] as const;

/**
 * Walk a directory tree, calling `onFile` for each non-skipped file.
 * `relativePath` is always forward-slashed, whatever the host OS: it is stored
 * and matched against the webhook's `changedFiles` and split on "/" by
 * `shouldSkipFile`, and `path.join` would yield backslashes on native Windows.
 */
export function walkDirWith(
	rootDir: string,
	onFile: (fullPath: string, relativePath: string, entry: fs.Dirent) => void,
): void {
	function walk(dir: string, basePath: string) {
		const entries = fs.readdirSync(dir, { withFileTypes: true });
		for (const entry of entries) {
			if (entry.isSymbolicLink()) {
				continue;
			}
			const fullPath = path.join(dir, entry.name);
			const relativePath =
				basePath === "" ? entry.name : `${basePath}/${entry.name}`;
			if (entry.isDirectory()) {
				if (!SKIP_DIRS.has(entry.name)) {
					walk(fullPath, relativePath);
				}
			} else if (entry.isFile()) {
				onFile(fullPath, relativePath, entry);
			}
		}
	}
	walk(rootDir, "");
}

/** Build a Qdrant point vector respecting hybrid (dense+sparse) layout. */
function buildVector(
	layout: {
		supportsHybrid: boolean;
		denseVectorName: string | null;
		sparseVectorName: string | null;
	},
	embedding: number[],
	sparse: { indices: number[]; values: number[] },
):
	| number[]
	| Record<string, number[] | { indices: number[]; values: number[] }> {
	if (layout.supportsHybrid) {
		return {
			[layout.denseVectorName ?? ""]: embedding,
			[layout.sparseVectorName ?? "sparse"]: sparse,
		};
	}
	return layout.denseVectorName
		? { [layout.denseVectorName]: embedding }
		: embedding;
}

// =============================================================================
// Activities
// =============================================================================

/** The current activity context, or null when called outside an activity. */
function currentActivityContext(): Context | null {
	try {
		return Context.current();
	} catch {
		return null;
	}
}

/**
 * How many files the secret scan and file walk process between progress
 * checkpoints. Both phases are synchronous per-file work, so without a
 * periodic yield a large repo would block the event loop and no heartbeat
 * would reach the server within the heartbeat timeout.
 */
const PROGRESS_CHECKPOINT_EVERY = 250;

/**
 * Heartbeat, yield to the event loop so the heartbeat is flushed and any
 * cancellation (including a heartbeat timeout) is delivered, then stop if the
 * attempt was cancelled. A no-op outside an activity (direct unit-test calls).
 */
async function activityCheckpoint(
	details: string,
	repositoryHeartbeat?: () => void,
): Promise<void> {
	repositoryHeartbeat?.();
	const ctx = currentActivityContext();
	if (!ctx) {
		return;
	}
	ctx.heartbeat(details);
	await new Promise<void>((resolve) => setImmediate(resolve));
	if (ctx.cancellationSignal.aborted) {
		throw ctx.cancellationSignal.reason;
	}
}

/**
 * Clone a repository using simple-git (shallow, single-branch).
 */
export async function cloneRepositoryActivity(
	input: CloneRepositoryInput,
): Promise<CloneRepositoryOutput> {
	const clonePath = createCodeIndexClonePath();
	try {
		return await cloneRepository(input, clonePath);
	} catch (error) {
		await cleanupCloneDirActivity({ clonePath });
		throw error;
	}
}

/**
 * Keep the checkout and its sibling manifests in one private directory. Each
 * invocation gets a new parent, including repeated or overlapping attempts.
 * Git may remove/recreate the child checkout without exposing its parent.
 */
function createCodeIndexClonePath(): string {
	const parent = createPrivateCodeIndexDirectory(
		path.join(os.tmpdir(), "fabric-code-index-private-"),
	);
	return path.join(parent, "clone");
}

/** Only new private checkouts own their parent; recorded legacy paths do not. */
function codeIndexPrivateParent(clonePath: string): string | null {
	const parent = path.dirname(clonePath);
	return path.basename(clonePath) === "clone" &&
		path.dirname(parent) === os.tmpdir() &&
		/^fabric-code-index-private-(?:[a-zA-Z0-9]{6}|[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/.test(
			path.basename(parent),
		)
		? parent
		: null;
}

/**
 * Shared clone implementation for `cloneRepositoryActivity` (histories recorded
 * before `prepareRepositoryActivity`) and `prepareRepositoryActivity`. Clones
 * into `clonePath`, replacing anything already there.
 */
async function cloneRepository(
	input: CloneRepositoryInput,
	clonePath: string,
	reportProgress = true,
): Promise<CloneRepositoryOutput> {
	const { branch } = input;
	const { simpleGit } = await import("simple-git");

	// Job Hub step tracking. Every code-indexing activity targets "the open row
	// of this workflow" without naming a source: the workflow id already encodes
	// the repo (`code-index-{project}-{integration}`), so there is exactly one.
	// On continueAsNew the clone re-runs against the same row and the step is
	// simply re-marked — `running` keeps its original start time.
	const fence = jobFence(input.owner);
	if (reportProgress) {
		await jobStep("clone", "running", fence);
	}

	// One clone attempt with a given plaintext token. Re-invoked once with a
	// freshly re-exchanged token when the first attempt fails with a git auth
	// error, so a token that died since it was minted can self-heal in place.
	const doClone = async (
		repository: AuthorizedCodeIndexRepository,
		token: string,
	): Promise<CloneRepositoryOutput> => {
		const { repositoryUrl, provider } = repository;
		if (fs.existsSync(clonePath)) {
			fs.rmSync(clonePath, { recursive: true, force: true });
		}

		// The token rides in git's environment, never in the URL, so it is not
		// in argv, the clone's `.git/config` or a git error.
		const auth = gitAuthForClone(provider, repositoryUrl, token);
		const basic = auth.env.GIT_CONFIG_VALUE_1?.replace(
			"Authorization: Basic ",
			"",
		);
		const redact = (message: string) => {
			const urlRedacted = redactCloneUrl(message);
			const headerRedacted = basic
				? urlRedacted.replaceAll(basic, "[REDACTED]")
				: urlRedacted;
			return headerRedacted.replaceAll(token, "[REDACTED]");
		};
		const gitAt = (baseDir?: string) =>
			simpleGit({ baseDir, ...GIT_AUTH_OPTIONS }).env(auth.env);

		try {
			const git = gitAt();

			// Resolve the repo's real default branch when none was given, instead of
			// assuming "main" (a master-default repo would 404 on `--branch main`).
			const targetBranch =
				branch || (await resolveDefaultBranch(git, auth.url));

			logger.info(
				redact(
					`[CodeIndexing] Cloning ${repositoryUrl} (branch: ${targetBranch}) to ${clonePath}`,
				),
			);

			if (input.commitSha) {
				// Continuation: fetch the exact commit to ensure all batches index the same revision
				Context.current().heartbeat(
					`fetching commit ${input.commitSha.slice(0, 8)}`,
				);
				fs.mkdirSync(clonePath, { recursive: true });
				const localGit = gitAt(clonePath);
				await localGit.init();
				await localGit.addRemote("origin", auth.url);
				await localGit.fetch([
					"--depth",
					"1",
					"origin",
					input.commitSha,
				]);
				await localGit.checkout("FETCH_HEAD");

				logger.info(
					`[CodeIndexing] Fetched pinned commit ${input.commitSha.slice(0, 8)} to ${clonePath}`,
				);
				return {
					clonePath,
					commitSha: input.commitSha,
					branch: targetBranch,
				};
			}

			// First run: shallow clone the branch head. If the requested branch doesn't
			// exist (e.g. a stale "main" stored for a master-default repo), fall back to
			// the repo's real default branch and retry once.
			let effectiveBranch = targetBranch;
			try {
				Context.current().heartbeat("cloning");
				await cloneBranch(git, auth.url, clonePath, effectiveBranch);
			} catch (error) {
				// Only a missing branch is worth retrying — auth/network/not-found
				// surface immediately (classifyCloneError throws).
				if (!isBranchNotFoundError(error)) {
					throw error;
				}
				// Stale stored branch (e.g. "main" for a master-default repo): resolve
				// the repo's real default and retry once.
				const fallback = await resolveDefaultBranch(git, auth.url);
				if (fallback === effectiveBranch) {
					throw error;
				}
				logger.warn(
					redact(
						`[CodeIndexing] Branch '${effectiveBranch}' not found; retrying with default '${fallback}'`,
					),
				);
				if (fs.existsSync(clonePath)) {
					fs.rmSync(clonePath, { recursive: true, force: true });
				}
				effectiveBranch = fallback;
				await cloneBranch(git, auth.url, clonePath, effectiveBranch);
			}

			Context.current().heartbeat("reading commit");
			const localGit = gitAt(clonePath);
			const log = await localGit.log({ maxCount: 1 });
			const resolvedCommitSha = log.latest?.hash ?? "unknown";

			logger.info(
				`[CodeIndexing] Cloned successfully. Commit: ${resolvedCommitSha.slice(0, 8)}`,
			);

			return {
				clonePath,
				commitSha: resolvedCommitSha,
				branch: effectiveBranch,
			};
		} catch (error) {
			classifyCloneError(
				redact(error instanceof Error ? error.message : String(error)),
			);
		}
	};

	const repository = await authorizeCodeIndexRepository(input);
	const token = await readCodeIndexRepositoryToken(repository);
	if (!token) {
		nonRetryable(
			NO_CODE_INDEX_REPOSITORY_TOKEN,
			CODE_INDEX_REPOSITORY_TOKEN_MISSING,
		);
	}

	try {
		const cloned = await doClone(repository, token);
		if (reportProgress) {
			await jobStep("clone", "completed", fence);
		}
		return cloned;
	} catch (error) {
		// Self-heal a git auth failure: the token was dead despite reading valid.
		// Force a real OAuth re-exchange, then retry the clone once with the fresh
		// token. If it still fails (or can't refresh), flag reconnect-required and
		// surface a clean, actionable error instead of a raw git failure.
		if (repository.integrationId !== undefined && isGitAuthError(error)) {
			const current = await authorizeCodeIndexRepository(input);
			const { refreshed } = await forceReExchangeRepoCredentials({
				integrationId: repository.integrationId,
				userId: current.userId ?? "",
				organizationId: current.organizationId,
			});
			if (refreshed) {
				const reauthorized = await authorizeCodeIndexRepository(input);
				const fresh = await readCodeIndexRepositoryToken(reauthorized);
				if (fresh) {
					try {
						const cloned = await doClone(reauthorized, fresh);
						if (reportProgress) {
							await jobStep("clone", "completed", fence);
						}
						return cloned;
					} catch {
						// Fall through to reconnect-required — the re-exchanged token
						// still couldn't clone.
					}
				}
			}
			await markRepoReauthRequired({
				integrationId: repository.integrationId,
				reason: "Repository authentication failed during code indexing; reconnect required.",
			});
			if (reportProgress) {
				await jobStep("clone", "failed", {
					error: "Authentication failed — reconnect the repository to retry.",
					...fence,
				});
			}
			nonRetryable(
				"Repository authentication failed — reconnect the repository in Settings, then re-run.",
				"REAUTH_REQUIRED",
			);
		}
		throw error;
	}
}

/**
 * Scan cloned repo for secrets using pattern matching.
 * Redacts detected secrets with [REDACTED] placeholders in-place.
 */
export async function scanForSecretsActivity(
	input: ScanForSecretsInput,
): Promise<ScanForSecretsOutput> {
	return scanRepositoryForSecrets(input.clonePath, input.owner);
}

/**
 * Shared secret-scan implementation for `scanForSecretsActivity` and
 * `prepareRepositoryActivity`. Throws ENOENT when `clonePath` does not exist on
 * this host.
 */
async function scanRepositoryForSecrets(
	clonePath: string,
	owner?: CodeIndexRunOwner,
	reportProgress = true,
	repositoryHeartbeat?: () => void,
): Promise<ScanForSecretsOutput> {
	const redactionManifest: Array<{
		path: string;
		type: string;
		count: number;
	}> = [];
	let totalSecrets = 0;

	const SECRET_PATTERNS = [
		{ name: "AWS Key", pattern: /AKIA[0-9A-Z]{16}/g },
		{
			name: "Generic Secret",
			pattern:
				/(?:secret|password|token|api_key|apikey)[\s]*[=:]\s*["']?[A-Za-z0-9+/=_-]{20,}["']?/gi,
		},
		{
			name: "Private Key",
			pattern: /-----BEGIN (?:RSA |EC |DSA )?PRIVATE KEY-----/g,
		},
		{ name: "GitHub Token", pattern: /gh[ps]_[A-Za-z0-9_]{36,}/g },
		// GitLab tokens — three families per GitLab docs:
		//   glpat-  : personal access tokens
		//   glptt-  : project / group access tokens (since GitLab 15.x)
		//   GR1348941… : runner registration tokens (legacy + 16.x)
		{ name: "GitLab PAT", pattern: /glpat-[A-Za-z0-9_-]{20,}/g },
		{ name: "GitLab Project Token", pattern: /glptt-[A-Za-z0-9_-]{20,}/g },
		{
			name: "GitLab Runner Token",
			pattern: /GR1348941[A-Za-z0-9_-]{20,}/g,
		},
	];

	function scanFile(filePath: string, relativePath: string) {
		try {
			const content = fs.readFileSync(filePath, "utf-8");
			let modified = content;
			let fileSecrets = 0;

			for (const { pattern } of SECRET_PATTERNS) {
				const matches = content.match(pattern);
				if (matches) {
					fileSecrets += matches.length;
					modified = modified.replace(pattern, "[REDACTED]");
				}
			}

			if (fileSecrets > 0) {
				fs.writeFileSync(filePath, modified, "utf-8");
				redactionManifest.push({
					path: relativePath,
					type: "secret",
					count: fileSecrets,
				});
				totalSecrets += fileSecrets;
			}
		} catch {
			// Skip binary files or read errors
		}
	}

	await activityCheckpoint("scanning for secrets", repositoryHeartbeat);
	const toScan: Array<{ fullPath: string; relativePath: string }> = [];
	walkDirWith(clonePath, (fullPath, relativePath) => {
		const ext = path.extname(relativePath).toLowerCase();
		if (!SKIP_EXTENSIONS.has(ext)) {
			toScan.push({ fullPath, relativePath });
		}
	});
	for (let i = 0; i < toScan.length; i++) {
		if (i > 0 && i % PROGRESS_CHECKPOINT_EVERY === 0) {
			await activityCheckpoint(
				`scanning for secrets: ${i}/${toScan.length} files`,
				repositoryHeartbeat,
			);
		}
		scanFile(toScan[i].fullPath, toScan[i].relativePath);
	}

	logger.info(
		`[CodeIndexing] Secret scan: ${totalSecrets} secrets found and redacted in ${redactionManifest.length} files`,
	);
	if (reportProgress) {
		await jobStep("secretScan", "completed", jobFence(owner));
	}
	return { secretsFound: totalSecrets, redactionManifest };
}

/**
 * Where the on-disk file manifest lives for a given clone. A *sibling* of the
 * clone dir (not inside it), so a re-walk after continueAsNew never picks it up
 * as an indexable file. `walkDirWith` starts at `clonePath`, so its parent's
 * entries are never visited.
 */
function codeIndexManifestPath(clonePath: string): string {
	return `${clonePath}.code-index-manifest.json`;
}

/**
 * Where the incremental changed-subset manifest lives — a sibling of the clone
 * dir, like the full manifest. The embed/summary phases iterate it by index so
 * even a mass-change push never returns a file list over the payload limit.
 */
function codeIndexChangedManifestPath(clonePath: string): string {
	return `${clonePath}.code-index-changed-manifest.json`;
}

/** Persist the walked manifest and return its path. */
function writeFileManifest(
	clonePath: string,
	entries: FileManifestDiskEntry[],
): string {
	const manifestPath = codeIndexManifestPath(clonePath);
	writeCodeIndexManifest(manifestPath, entries);
	// Keep the read-through cache coherent: a Temporal retry of the walk on the
	// same host rewrites this same path, and a first-run re-clone may resolve a
	// newer branch head than the attempt that populated the cache.
	lastReadManifest = { path: manifestPath, entries };
	return manifestPath;
}

/**
 * Publish through a private staging directory, then replace the directory entry.
 * Older histories can still supply clone paths directly under shared temp: an
 * existing sibling symlink must never redirect either manifest write.
 */
function writeCodeIndexManifest(
	manifestPath: string,
	entries: FileManifestDiskEntry[],
): void {
	const staging = createPrivateCodeIndexDirectory(
		path.join(path.dirname(manifestPath), ".fabric-code-index-manifest-"),
	);
	try {
		const stagedPath = path.join(staging, "manifest.json");
		writePrivateCodeIndexFile(stagedPath, JSON.stringify(entries));
		fs.renameSync(stagedPath, manifestPath);
	} finally {
		fs.rmSync(staging, { recursive: true, force: true });
	}
}

/** Remove the sibling on-disk manifests for a clone dir (best-effort). */
function removeCodeIndexManifests(clonePath: string): void {
	fs.rmSync(codeIndexManifestPath(clonePath), { force: true });
	fs.rmSync(codeIndexChangedManifestPath(clonePath), { force: true });
	if (
		lastReadManifest?.path === codeIndexManifestPath(clonePath) ||
		lastReadManifest?.path === codeIndexChangedManifestPath(clonePath)
	) {
		lastReadManifest = null;
	}
}

// Single-entry read-through cache. Within a run every slice read hits the same
// immutable manifest (its path embeds the invocation's private clone dir and it is
// written exactly once), so caching the last-parsed one turns ~O(files/BATCH)
// re-parses of a multi-MB JSON into O(1). Bounded to one manifest per worker
// process; callers never mutate the returned array.
let lastReadManifest: {
	path: string;
	entries: FileManifestDiskEntry[];
} | null = null;

/** Read the full on-disk manifest (memoised on its path). */
function readFileManifest(manifestPath: string): FileManifestDiskEntry[] {
	if (lastReadManifest?.path === manifestPath) {
		return lastReadManifest.entries;
	}
	const entries = JSON.parse(
		fs.readFileSync(manifestPath, "utf8"),
	) as FileManifestDiskEntry[];
	lastReadManifest = { path: manifestPath, entries };
	return entries;
}

/**
 * Reconstruct a manifest entry's absolute path from the clone dir. On the Linux
 * workers `path.join(clonePath, "a/b.ts")` reproduces the walk's original
 * `fullPath` exactly (relativePath is already forward-slashed).
 */
function hydrateManifestEntry(
	clonePath: string,
	entry: FileManifestDiskEntry,
): FileManifestEntry {
	return {
		relativePath: entry.relativePath,
		absolutePath: path.join(clonePath, entry.relativePath),
		language: entry.language,
	};
}

/**
 * Walk the file tree, write the indexable-file manifest to disk, and return only
 * counts + the manifest path. The workflow iterates the manifest by index (via
 * `readFileManifestSliceActivity`) so a large repo's file list never crosses the
 * Temporal payload boundary.
 */
export async function walkFileTreeActivity(
	input: WalkFileTreeInput,
): Promise<WalkFileTreeOutput> {
	return walkRepositoryFileTree(input.clonePath, input.owner);
}

/** Result of a file-tree walk: the on-disk manifest path and counts only. */
interface WalkedFileTree {
	manifestPath: string;
	totalFiles: number;
	skippedFiles: number;
}

/**
 * Shared walk implementation for `walkFileTreeActivity` and
 * `prepareRepositoryActivity`. Throws ENOENT when `clonePath` does not exist on
 * this host.
 */
async function walkRepositoryFileTree(
	clonePath: string,
	owner?: CodeIndexRunOwner,
	reportProgress = true,
	sortManifest = false,
	repositoryHeartbeat?: () => void,
): Promise<WalkedFileTree> {
	const entries: FileManifestDiskEntry[] = [];
	let skippedFiles = 0;

	await activityCheckpoint("walking file tree", repositoryHeartbeat);
	const found: Array<{ fullPath: string; relativePath: string }> = [];
	walkDirWith(clonePath, (fullPath, relativePath) => {
		found.push({ fullPath, relativePath });
	});

	for (let i = 0; i < found.length; i++) {
		if (i > 0 && i % PROGRESS_CHECKPOINT_EVERY === 0) {
			await activityCheckpoint(
				`walking file tree: ${i}/${found.length} files`,
				repositoryHeartbeat,
			);
		}
		const { fullPath, relativePath } = found[i];
		const stats = fs.lstatSync(fullPath);
		if (shouldSkipFile(relativePath, stats.size)) {
			skippedFiles++;
			continue;
		}
		const ext = path.extname(relativePath).toLowerCase();
		entries.push({
			relativePath,
			language: detectLanguageFromExt(ext),
		});
	}

	if (sortManifest) {
		entries.sort((a, b) =>
			a.relativePath < b.relativePath
				? -1
				: a.relativePath > b.relativePath
					? 1
					: 0,
		);
	}
	const manifestPath = writeFileManifest(clonePath, entries);

	logger.info(
		`[CodeIndexing] File tree: ${entries.length} indexable files, ${skippedFiles} skipped`,
	);
	// Job Hub: publish the denominator now, so the panel can show
	// "120/3400 files" from the very first embed batch rather than a bare count.
	if (reportProgress) {
		const fence = jobFence(owner);
		await jobStep("walk", "completed", fence);
		await jobSetCounts({ totalFiles: entries.length }, undefined, fence);
	}
	return { manifestPath, totalFiles: entries.length, skippedFiles };
}

/**
 * Return one slice of the on-disk manifest, hydrated with absolute paths. The
 * workflow calls this per batch so only ~BATCH_SIZE files ever cross the payload
 * boundary at a time.
 */
export async function readFileManifestSliceActivity(
	input: ReadFileManifestSliceInput,
): Promise<{ files: FileManifestEntry[] }> {
	const entries = readFileManifest(input.manifestPath);
	const slice = entries.slice(
		input.startIndex,
		input.startIndex + input.count,
	);
	return {
		files: slice.map((e) => hydrateManifestEntry(input.clonePath, e)),
	};
}

/**
 * The subset of the manifest to (re)embed on an incremental run: entries whose
 * repository-relative path is in the changed set. Mirrors `selectChangedFiles`
 * (order-preserving) but writes the subset to its own on-disk manifest and
 * returns only a path + count, so the workflow can iterate it by index — even a
 * mass-change push never crosses the payload boundary.
 */
export async function selectChangedFilesFromManifestActivity(
	input: SelectChangedFilesFromManifestInput,
): Promise<SelectChangedFilesFromManifestOutput> {
	return selectChangedFilesFromManifest(input);
}

/**
 * Shared changed-subset implementation for
 * `selectChangedFilesFromManifestActivity` and `prepareRepositoryActivity`.
 */
async function selectChangedFilesFromManifest(
	input: SelectChangedFilesFromManifestInput,
): Promise<SelectChangedFilesFromManifestOutput> {
	const entries = readFileManifest(input.manifestPath);
	const changed = new Set(input.changedFiles);
	const subset = entries.filter((e) => changed.has(e.relativePath));
	const manifestPath = codeIndexChangedManifestPath(input.clonePath);
	writeCodeIndexManifest(manifestPath, subset);
	return { manifestPath, count: subset.length };
}

/**
 * Clone, secret-scan, walk and (for an incremental run) select the changed
 * subset in ONE activity execution.
 *
 * The clone lives in host-local temp (`os.tmpdir()`), so these steps must run
 * on the same worker host. Run as separate activities, Temporal may schedule the
 * scan or walk on a different worker container (redeploy, scale-out, a
 * task-queue split) where the clone does not exist; the read then fails with
 * ENOENT on every retry and the index never finishes. Returns counts and
 * on-disk paths only — never a file list (see `WalkFileTreeOutput`).
 *
 * Idempotent under Temporal retry: each invocation gets its own private dir,
 * so an earlier attempt that outlived its heartbeat timeout
 * and fails late cleans up only its own checkout, never the retry's. Any
 * failure from clone through select removes this attempt's checkout and
 * manifests, so an unscanned checkout is never left on disk.
 */
export async function prepareRepositoryActivity(
	input: PrepareRepositoryInput,
): Promise<PrepareRepositoryOutput> {
	const { changedFiles, disposeAfterPrepare, sortManifest, ...cloneInput } =
		input;
	const clonePath = createCodeIndexClonePath();

	try {
		const clone = await cloneRepository(cloneInput, clonePath);

		await activityCheckpoint("prepare: scanning for secrets");
		const scan = await scanRepositoryForSecrets(clonePath, input.owner);

		await activityCheckpoint("prepare: walking file tree");
		const tree = await walkRepositoryFileTree(
			clonePath,
			input.owner,
			true,
			sortManifest,
		);

		let changed: SelectChangedFilesFromManifestOutput | undefined;
		if (changedFiles !== undefined) {
			await activityCheckpoint("prepare: selecting changed files");
			changed = await selectChangedFilesFromManifest({
				manifestPath: tree.manifestPath,
				clonePath,
				changedFiles,
			});
		}

		return { clone, scan, tree, ...(changed ? { changed } : {}) };
	} catch (error) {
		// Don't leave an unsanitized (possibly pre-scan) checkout behind on this
		// host; a retry re-clones from scratch anyway.
		await cleanupCloneDirActivity({ clonePath });
		throw error;
	} finally {
		if (disposeAfterPrepare) {
			await cleanupCloneDirActivity({ clonePath });
		}
	}
}

/** Validate nested coordinates before resolving credentials or reading tenant data. */
function assertRepositoryIdentity(
	repository: RepositoryMaterializationInput,
	owner: {
		projectId: string;
		userId: string;
		organizationId?: string | null;
	},
): void {
	if (
		!owner.organizationId ||
		repository.projectId !== owner.projectId ||
		repository.userId !== owner.userId ||
		repository.organizationId !== owner.organizationId
	) {
		nonRetryable(
			"Repository materialization context mismatch",
			"INVALID_INPUT",
		);
	}
}

/** A private checkout per invocation, including overlapping timed-out attempts. */
async function withMaterializedRepository<T>(
	repository: RepositoryMaterializationInput,
	consume: (clonePath: string, repositoryHeartbeat: () => void) => Promise<T>,
): Promise<T> {
	if (!/^[a-f0-9]{40,64}$/i.test(repository.commitSha)) {
		nonRetryable(
			"Repository materialization requires a pinned commit",
			"INVALID_INPUT",
		);
	}
	const clonePath = createCodeIndexClonePath();
	// Temporal heartbeats must not wait for progress telemetry. A connected DB
	// can stall indefinitely: keep one best-effort touch pending without blocking
	// reconstruction, cancellation checkpoints or private-checkout cleanup.
	const context = currentActivityContext();
	let heartbeatPending = false;
	const pulse = (): void => {
		try {
			context?.heartbeat("materializing repository");
		} catch {
			// Cancellation is observed by activityCheckpoint, independently of telemetry.
		}
		if (!heartbeatPending) {
			heartbeatPending = true;
			void Promise.resolve()
				.then(() =>
					jobHeartbeat(
						repository.integrationId ?? null,
						jobFence(repository.owner),
					),
				)
				.catch(() => {
					/* Progress never masks the operation. */
				})
				.finally(() => {
					heartbeatPending = false;
				});
		}
	};
	const timer = setInterval(() => {
		void pulse();
	}, 60_000);
	timer.unref();
	try {
		pulse();
		await cloneRepository(repository, clonePath, false);
		await scanRepositoryForSecrets(
			clonePath,
			repository.owner,
			false,
			pulse,
		);
		await activityCheckpoint("repository materialized", pulse);
		return await consume(clonePath, pulse);
	} finally {
		clearInterval(timer);
		await cleanupCloneDirActivity({ clonePath });
	}
}

/** Never hydrate paths outside the sanitized checkout, including through symlinks. */
function localRepositoryFile(clonePath: string, relativePath: string): string {
	if (
		!relativePath ||
		path.posix.isAbsolute(relativePath) ||
		path.win32.isAbsolute(relativePath) ||
		relativePath.includes("\\") ||
		relativePath
			.split("/")
			.some((part) => part === ".." || part === "." || !part)
	) {
		nonRetryable("Invalid repository-relative file path", "INVALID_INPUT");
	}
	let component = clonePath;
	for (const part of relativePath.split("/")) {
		component = path.join(component, part);
		if (fs.lstatSync(component).isSymbolicLink()) {
			nonRetryable(
				"Invalid repository-relative file path",
				"INVALID_INPUT",
			);
		}
	}
	const absolutePath = path.join(clonePath, relativePath);
	const resolved = fs.realpathSync(absolutePath);
	if (!resolved.startsWith(`${fs.realpathSync(clonePath)}${path.sep}`)) {
		nonRetryable("Invalid repository-relative file path", "INVALID_INPUT");
	}
	return absolutePath;
}

/** Rebuild and slice the manifest inside the consumer; no file list crosses history. */
export async function withMaterializedRepositoryBatch<T>(
	input: {
		repository?: RepositoryMaterializationInput;
		repositoryBatch?: RepositoryBatchSlice;
		files: Array<{
			relativePath: string;
			absolutePath: string;
			language?: string | null;
		}>;
		projectId: string;
		userId: string;
		organizationId?: string | null;
	},
	consume: (files: FileManifestEntry[]) => Promise<T>,
): Promise<T> {
	const repository = input.repository;
	if (!repository) {
		nonRetryable("Repository materialization missing", "INVALID_INPUT");
	}
	assertRepositoryIdentity(repository, input);
	return withMaterializedRepository(repository, async (clonePath, pulse) => {
		let entries: FileManifestDiskEntry[];
		if (input.repositoryBatch) {
			const { startIndex, count, changedFiles } = input.repositoryBatch;
			if (
				!Number.isSafeInteger(startIndex) ||
				startIndex < 0 ||
				!Number.isSafeInteger(count) ||
				count < 1 ||
				count > 50
			) {
				nonRetryable("Invalid repository batch slice", "INVALID_INPUT");
			}
			const tree = await walkRepositoryFileTree(
				clonePath,
				repository.owner,
				false,
				true,
				pulse,
			);
			entries = readFileManifest(tree.manifestPath);
			if (changedFiles !== undefined) {
				const changed = new Set(changedFiles);
				entries = entries.filter((entry) =>
					changed.has(entry.relativePath),
				);
			}
			entries = entries.slice(startIndex, startIndex + count);
		} else {
			entries = input.files.map((file) => ({
				relativePath: file.relativePath,
				language: file.language ?? null,
			}));
		}
		return consume(
			entries.map((entry) => ({
				...entry,
				absolutePath: localRepositoryFile(
					clonePath,
					entry.relativePath,
				),
			})),
		);
	});
}

/** Distinct names prevent older workers from accepting new metadata-only inputs. */
export async function prepareRepositoryMetadataActivity(
	input: PrepareRepositoryInput,
): Promise<PrepareRepositoryOutput> {
	return prepareRepositoryActivity({
		...input,
		disposeAfterPrepare: true,
		sortManifest: true,
	});
}

export function requireMaterializedRepositoryBatch(
	input: CodeIndexBatchInput,
): void {
	if (!input.repository || !input.repositoryBatch) {
		nonRetryable(
			"Materialized activity requires repository and batch descriptors",
			"INVALID_INPUT",
		);
	}
}

export async function chunkAndEmbedMaterializedBatchActivity(
	input: CodeIndexBatchInput,
): Promise<ChunkAndEmbedBatchOutput> {
	requireMaterializedRepositoryBatch(input);
	return chunkAndEmbedBatchActivity(input);
}

export async function generateMaterializedFileSummariesActivity(
	input: CodeIndexBatchInput,
): Promise<GenerateFileSummariesOutput> {
	requireMaterializedRepositoryBatch(input);
	return generateFileSummariesActivity(input);
}

export async function updateMaterializedCodeIndexActivity(
	input: UpdateCodeIndexInput,
): Promise<void> {
	if (!input.repository || input.repository.commitSha !== input.commitSha) {
		nonRetryable(
			"Materialized finalization requires the indexed repository revision",
			"INVALID_INPUT",
		);
	}
	return updateCodeIndexActivity(input);
}

/**
 * Run `task` over `items` with at most `limit` in flight at once. `shouldStop`
 * lets a fail-fast caller (e.g. a non-retryable config error) stop idle workers
 * from pulling further items. Order of completion is not guaranteed; the caller
 * accumulates results in shared state (safe because JS is single-threaded).
 */
export async function runWithConcurrency<T>(
	items: T[],
	limit: number,
	task: (item: T) => Promise<void>,
	shouldStop: () => boolean = () => false,
): Promise<void> {
	let cursor = 0;
	async function worker(): Promise<void> {
		while (!shouldStop()) {
			const idx = cursor++;
			if (idx >= items.length) {
				return;
			}
			await task(items[idx]);
		}
	}
	const workerCount = Math.max(1, Math.min(limit, items.length));
	await Promise.all(Array.from({ length: workerCount }, () => worker()));
}

/**
 * The embedding context for every code-index call: tagged with the project and
 * the `code-index` feature/job keys so AI Usage attributes the spend rather
 * than filing it under untagged embeddings.
 */
function codeIndexEmbeddingContext(params: {
	userId: string;
	organizationId?: string | null;
	projectId: string;
}): TenantContext {
	return {
		userId: params.userId,
		organizationId: params.organizationId ?? undefined,
		projectId: params.projectId,
		featureKey: "code-index",
		jobType: "code-index",
	};
}

/**
 * Chunk a batch of files using AST-aware chunking and embed + upsert to Qdrant.
 */
export async function chunkAndEmbedBatchActivity(
	input: ChunkAndEmbedBatchInput,
): Promise<ChunkAndEmbedBatchOutput> {
	if (input.repository) {
		return withMaterializedRepositoryBatch(input, (files) =>
			chunkAndEmbedBatchActivity({
				...input,
				repository: undefined,
				repositoryBatch: undefined,
				files,
			}),
		);
	}
	const {
		files,
		projectId,
		repositoryIntegrationId,
		userId,
		organizationId,
		repoName,
		codeEmbeddingModel,
	} = input;

	// Mark progress at the START of every attempt, not just on success. This
	// activity may be retried up to 5 times at 15 minutes each, and the counts
	// are only written when a batch finishes — without a heartbeat here, a
	// retrying batch looks dead to the watchdog for over an hour.
	const fence = jobFence(input.owner);
	await jobStep("embed", "running", {
		sourceId: repositoryIntegrationId ?? null,
		...fence,
	});
	await jobHeartbeat(repositoryIntegrationId ?? null, fence);
	const errors: string[] = [];
	let totalChunks = 0;

	if (codeEmbeddingModel && codeEmbeddingModel !== "TEXT_EMBEDDING_3_SMALL") {
		// TODO: Wire up per-call model override once @repo/ai supports it.
		// For now, the tenant's default embedding model is used.
		logger.warn(
			`[CodeIndexing] Project requests code embedding model ${codeEmbeddingModel}, but per-call model override is not yet supported. Using tenant default.`,
		);
	}

	const { chunkCodeFile, isAstChunkable, applyContextualRetrieval } =
		await import("@repo/rag/lib/chunking/code-chunker");
	const { codeFileSkipReason } = await import(
		"@repo/rag/lib/chunking/code-lines-chunker"
	);
	const { chunkRepositoryFile, repositoryFileKind } = await import(
		"@repo/rag/lib/chunking/repository-file-chunker"
	);
	const { findProjectCodeIndexId, upsertProjectCodeFile } = await import(
		"@repo/database"
	);
	// The index row the files' text is stored under; looked up once per batch.
	// Storing the text is secondary to the vectors: a failure here leaves
	// file reads to the provider, never the batch failed.
	const projectCodeIndexId = await findProjectCodeIndexId({
		projectId,
		repositoryIntegrationId: repositoryIntegrationId ?? null,
		branch: input.branch ?? "main",
	}).catch((error: unknown) => {
		logger.warn(
			`[CodeIndexing] Could not find the index row for file text: ${
				error instanceof Error ? error.message : String(error)
			}`,
		);
		return null;
	});
	const { generateEmbeddings } = await import("@repo/rag/lib/embedding");
	const { generateSparseVector } = await import(
		"@repo/rag/lib/embedding/sparse"
	);
	const { getCollectionLayout, getCollectionName } = await import(
		"@repo/rag/lib/collection-manager"
	);
	const { qdrantClient } = await import(
		"@repo/rag/lib/project-contexts/client"
	);
	const { generatePointId } = await import("@repo/rag/lib/utils");

	const collectionName = getCollectionName(
		"project-contexts",
		organizationId,
	);
	const tenantContext = codeIndexEmbeddingContext({
		userId,
		organizationId,
		projectId,
	});

	let filesProcessedSoFar = 0;
	// A config error (bad creds / missing embedding model) is deterministic —
	// every file would hit it — so the first one aborts the whole batch.
	let aborted = false;

	async function processFile(file: (typeof files)[number]): Promise<void> {
		try {
			// Heartbeat after each file so Temporal knows we're alive
			Context.current().heartbeat(
				`chunking file ${++filesProcessedSoFar}/${files.length}: ${file.relativePath}`,
			);

			const sourceCode = fs.readFileSync(file.absolutePath, "utf-8");
			// Generated, minified, binary or oversized content is left out;
			// the file tree still lists the file.
			const skipReason = codeFileSkipReason(
				file.relativePath,
				sourceCode,
			);
			if (skipReason) {
				logger.debug(
					`[CodeIndexing] Not indexing ${file.relativePath}: ${skipReason}`,
				);
				return;
			}

			const textsToEmbed: string[] = [];
			const pointPayloads: Array<Record<string, unknown>> = [];
			const language =
				detectLanguageFromExt(
					path.extname(file.relativePath).toLowerCase(),
				) ?? "text";

			// Code goes to AST where the grammar exists. Docs are cut at their
			// headings and config at its top-level keys; code without a grammar,
			// or whose AST yields nothing, is cut on line boundaries.
			const kind = repositoryFileKind(file.relativePath);
			const astChunks =
				kind === "code" && isAstChunkable(file.relativePath)
					? await chunkCodeFile(file.relativePath, sourceCode)
					: [];

			if (astChunks.length > 0) {
				for (const chunk of astChunks) {
					const textForEmbedding = applyContextualRetrieval(
						chunk.contextualizedContent,
						file.relativePath,
						repoName,
					);

					textsToEmbed.push(textForEmbedding);
					pointPayloads.push({
						contextId: codeContextId(
							"code",
							projectId,
							repositoryIntegrationId,
							file.relativePath,
							chunk.index,
						),
						projectId,
						repositoryIntegrationId:
							repositoryIntegrationId ?? null,
						userId,
						organizationId: organizationId ?? null,
						contextType: "CODE_FILE",
						type: "CODE_FILE",
						content: chunk.content,
						filePath: file.relativePath,
						language: chunk.codeMetadata.language,
						symbolName: chunk.codeMetadata.symbolName ?? null,
						symbolType: chunk.codeMetadata.symbolType ?? null,
						chunkIndex: chunk.index,
						startLine: chunk.codeMetadata.startLine ?? null,
						endLine: chunk.codeMetadata.endLine ?? null,
						entities: chunk.codeMetadata.entities,
						scopeChain: chunk.codeMetadata.scopeChain,
						fileKind: kind,
						createdAt: new Date().toISOString(),
					});
				}
			} else {
				// Every line of the file, in order: no part of it is left out
				// of search (it was cut at 8,000 characters before).
				for (const chunk of chunkRepositoryFile(
					file.relativePath,
					sourceCode,
				).chunks) {
					// A doc section's heading path tells the embedding what the
					// section is about when its own text does not say.
					const sectionPath = chunk.headings?.length
						? `Section: ${chunk.headings.join(" > ")}\n\n`
						: "";
					textsToEmbed.push(
						applyContextualRetrieval(
							`${sectionPath}${chunk.content}`,
							file.relativePath,
							repoName,
						),
					);
					pointPayloads.push({
						contextId: codeContextId(
							"code",
							projectId,
							repositoryIntegrationId,
							file.relativePath,
							chunk.index,
						),
						projectId,
						repositoryIntegrationId:
							repositoryIntegrationId ?? null,
						userId,
						organizationId: organizationId ?? null,
						contextType: "CODE_FILE",
						type: "CODE_FILE",
						content: chunk.content,
						filePath: file.relativePath,
						language,
						symbolName: null,
						symbolType: null,
						chunkIndex: chunk.index,
						startLine: chunk.startLine,
						endLine: chunk.endLine,
						fileKind: kind,
						headings: chunk.headings ?? null,
						configKeys: chunk.keys ?? null,
						createdAt: new Date().toISOString(),
					});
				}
			}

			if (textsToEmbed.length === 0) {
				return;
			}

			const embeddingResult = await generateEmbeddings(
				textsToEmbed,
				tenantContext,
			);

			const layout = await getCollectionLayout(
				"project-contexts",
				organizationId,
			);

			const points = embeddingResult.embeddings.map(
				(embedding: number[], i: number) => {
					const payload = pointPayloads[i];
					const pointId = generatePointId(
						payload.contextId as string,
					);
					const sparse = generateSparseVector(
						(payload.content as string) ?? "",
					);
					return {
						id: pointId,
						vector: buildVector(layout, embedding, sparse),
						payload,
					};
				},
			);

			for (let i = 0; i < points.length; i += 100) {
				const batch = points.slice(i, i + 100);
				await qdrantClient.upsert(collectionName, {
					wait: true,
					points: batch,
				});
			}

			totalChunks += points.length;

			// The file's text, for reading it from the index (RAG mode). After
			// the vectors, so a stored file always has its chunks.
			if (projectCodeIndexId) {
				await upsertProjectCodeFile({
					projectCodeIndexId,
					projectId,
					organizationId: organizationId ?? null,
					file: {
						path: file.relativePath,
						language,
						content: sourceCode,
					},
				}).catch((error: unknown) => {
					logger.warn(
						`[CodeIndexing] Storing the text of ${file.relativePath} failed (non-fatal): ${
							error instanceof Error
								? error.message
								: String(error)
						}`,
					);
				});
			}
		} catch (error) {
			const errMsg =
				error instanceof Error ? error.message : String(error);
			// Non-retryable: embedding API auth failure or missing config
			if (
				errMsg.includes("API key") ||
				errMsg.includes("Unauthorized") ||
				errMsg.includes("Configure an embedding model")
			) {
				aborted = true;
				nonRetryable(
					`Embedding configuration error: ${errMsg}`,
					"EMBEDDING_CONFIG_ERROR",
				);
			}
			const msg = `Failed to process ${file.relativePath}: ${errMsg}`;
			logger.warn(`[CodeIndexing] ${msg}`);
			errors.push(msg);
		}
	}

	// Embedding is the dominant cost and is I/O-bound (one provider round-trip
	// per file), so process files with bounded concurrency rather than strictly
	// one at a time. The cap keeps us within provider rate limits while cutting
	// wall-clock time several-fold. JS is single-threaded, so the shared counters
	// (`totalChunks`, `errors`, `filesProcessedSoFar`) mutate atomically between
	// awaits — no locking needed.
	const EMBED_CONCURRENCY = 5;
	await runWithConcurrency(
		await leaveOutContextCoveredFiles(files, {
			projectId,
			repositoryIntegrationId,
			organizationId,
		}),
		EMBED_CONCURRENCY,
		processFile,
		() => aborted,
	);

	// Best-effort live-progress write (embed loop only — gated on totalFileCount
	// being supplied). Never throws: a failed progress update must not fail the
	// batch or discard the chunks just embedded.
	if (input.totalFileCount !== undefined) {
		try {
			await updateCodeIndexProgress(
				{
					projectId,
					repositoryIntegrationId: repositoryIntegrationId ?? null,
					branch: input.branch,
				},
				{
					indexedFileCount:
						(input.filesProcessedSoFar ?? 0) + files.length,
					totalFileCount: input.totalFileCount,
				},
				input.owner,
			);
		} catch (error) {
			logger.warn(
				`[CodeIndexing] Progress update failed (non-fatal): ${
					error instanceof Error ? error.message : String(error)
				}`,
			);
		}
	}

	logger.info(
		`[CodeIndexing] Batch complete: ${totalChunks} chunks from ${files.length} files`,
	);

	// Job Hub: this is the near-real-time progress users watch during a long
	// index. Increments (not absolute writes) so concurrent batches compose.
	await jobIncrement(
		{
			filesProcessed: files.length,
			chunksCreated: totalChunks,
			...(errors.length > 0 ? { errors: errors.length } : {}),
		},
		repositoryIntegrationId ?? null,
		fence,
	);

	return { chunksCreated: totalChunks, filesProcessed: files.length, errors };
}

/**
 * The batch without the files Living Memory keeps in Context and indexes
 * there (`listContextCoveredCodePaths`): a document is searched once, as
 * context. Their earlier code vectors and stored text are removed, so a file
 * that joined Living Memory leaves the code index on its next run. Decided
 * per batch rather than in the walk, so the manifest slices every batch
 * rebuilds stay the same while the sync changes. A failed lookup indexes the
 * whole batch: a duplicate is better than a missing file.
 */
async function leaveOutContextCoveredFiles<T extends { relativePath: string }>(
	files: T[],
	scope: {
		projectId: string;
		repositoryIntegrationId?: string | null;
		organizationId?: string | null;
	},
): Promise<T[]> {
	if (!scope.repositoryIntegrationId || files.length === 0) {
		return files;
	}
	try {
		const { listContextCoveredCodePaths } = await import("@repo/database");
		const covered = await listContextCoveredCodePaths({
			projectId: scope.projectId,
			repositoryIntegrationId: scope.repositoryIntegrationId,
			paths: files.map((file) => file.relativePath),
		});
		if (covered.size === 0) {
			return files;
		}
		await deleteChangedCodeVectorsActivity({
			projectId: scope.projectId,
			repositoryIntegrationId: scope.repositoryIntegrationId,
			organizationId: scope.organizationId,
			filePaths: [...covered],
		});
		logger.info(
			`[CodeIndexing] Left ${covered.size} file(s) to Living Memory`,
		);
		return files.filter((file) => !covered.has(file.relativePath));
	} catch (error) {
		logger.warn(
			`[CodeIndexing] Could not check Living Memory files (indexing all): ${
				error instanceof Error ? error.message : String(error)
			}`,
		);
		return files;
	}
}

/**
 * Delete the code-index vectors (chunks + summaries) for a set of changed or
 * removed files, so an incremental re-index doesn't leave stale chunks behind
 * (a shrunk file's extra chunks, or a deleted file's chunks). Propagates Qdrant
 * failures so the Temporal retry policy runs — this is the only routine orphan
 * cleanup, so a swallowed failure would leave stale chunks in search results.
 */
export async function deleteChangedCodeVectorsActivity(input: {
	projectId: string;
	repositoryIntegrationId?: string | null;
	organizationId?: string | null;
	filePaths: string[];
}): Promise<{ deletedPaths: number }> {
	if (input.filePaths.length === 0) {
		return { deletedPaths: 0 };
	}
	const { deleteProjectCodeIndexVectorsForPaths } = await import(
		"@repo/rag/lib/project-contexts/store"
	);
	await deleteProjectCodeIndexVectorsForPaths(
		input.projectId,
		input.organizationId ?? null,
		input.filePaths,
		input.repositoryIntegrationId ?? null,
	);
	// Their stored text goes with them; a changed file is written again
	// when it is re-embedded.
	const { deleteProjectCodeFilesForPaths } = await import("@repo/database");
	await deleteProjectCodeFilesForPaths(
		{
			projectId: input.projectId,
			repositoryIntegrationId: input.repositoryIntegrationId ?? null,
		},
		input.filePaths,
	).catch((error: unknown) => {
		logger.warn(
			`[CodeIndexing] Removing stored file text failed (non-fatal): ${
				error instanceof Error ? error.message : String(error)
			}`,
		);
	});
	return { deletedPaths: input.filePaths.length };
}

/**
 * Generate file-level summaries (Layer 1) for broad code queries.
 */
export async function generateFileSummariesActivity(
	input: GenerateFileSummariesInput,
): Promise<GenerateFileSummariesOutput> {
	if (input.repository) {
		return withMaterializedRepositoryBatch(input, (files) =>
			generateFileSummariesActivity({
				...input,
				repository: undefined,
				repositoryBatch: undefined,
				files,
			}),
		);
	}
	const {
		projectId,
		repositoryIntegrationId,
		userId,
		organizationId,
		repoName,
	} = input;
	const files = await leaveOutContextCoveredFiles(input.files, {
		projectId,
		repositoryIntegrationId,
		organizationId,
	});

	// Before the work, not after: this is the longest phase of a large index,
	// and marking it `running` on the way out left it reading `pending` for the
	// whole time the panel most needed to show where the job was. Same retry
	// exposure as the embed batch, so it heartbeats too.
	const fence = jobFence(input.owner);
	await jobStep("embed", "completed", {
		sourceId: repositoryIntegrationId ?? null,
		...fence,
	});
	await jobStep("summaries", "running", {
		sourceId: repositoryIntegrationId ?? null,
		...fence,
	});
	await jobHeartbeat(repositoryIntegrationId ?? null, fence);
	const errors: string[] = [];
	let summariesCreated = 0;

	const { generateEmbeddings } = await import("@repo/rag/lib/embedding");
	const { generateSparseVector } = await import(
		"@repo/rag/lib/embedding/sparse"
	);
	const { getCollectionLayout, getCollectionName } = await import(
		"@repo/rag/lib/collection-manager"
	);
	const { qdrantClient } = await import(
		"@repo/rag/lib/project-contexts/client"
	);
	const { generatePointId } = await import("@repo/rag/lib/utils");

	const collectionName = getCollectionName(
		"project-contexts",
		organizationId,
	);
	const tenantContext = codeIndexEmbeddingContext({
		userId,
		organizationId,
		projectId,
	});

	// Collect all summaries first, then batch embed + upsert
	const summaryTexts: string[] = [];
	const summaryPayloads: Array<Record<string, unknown>> = [];

	for (const file of files) {
		try {
			Context.current().heartbeat(
				`summarizing file ${summaryTexts.length + 1}/${files.length}: ${file.relativePath}`,
			);

			const sourceCode = fs.readFileSync(file.absolutePath, "utf-8");
			if (!sourceCode.trim()) {
				continue;
			}

			const summary = generateStructuralSummary(
				file.relativePath,
				sourceCode,
			);
			summaryTexts.push(
				`File: ${file.relativePath} in ${repoName}\n${summary}`,
			);
			summaryPayloads.push({
				contextId: codeContextId(
					"code-summary",
					projectId,
					repositoryIntegrationId,
					file.relativePath,
				),
				projectId,
				repositoryIntegrationId: repositoryIntegrationId ?? null,
				userId,
				organizationId: organizationId ?? null,
				contextType: "CODE_FILE_SUMMARY",
				type: "CODE_FILE_SUMMARY",
				content: summary,
				filePath: file.relativePath,
				language:
					detectLanguageFromExt(
						path.extname(file.relativePath).toLowerCase(),
					) ?? "text",
				createdAt: new Date().toISOString(),
			});
		} catch (error) {
			const errMsg =
				error instanceof Error ? error.message : String(error);
			errors.push(`Failed to read ${file.relativePath}: ${errMsg}`);
		}
	}

	// Every error so far is one unreadable file.
	let failedFiles = errors.length;
	if (summaryTexts.length === 0) {
		return { summariesCreated: 0, errors, failedFiles };
	}

	// Batch embed all summaries at once
	try {
		Context.current().heartbeat(
			`embedding ${summaryTexts.length} summaries`,
		);
		const embeddingResult = await generateEmbeddings(
			summaryTexts,
			tenantContext,
		);

		const layout = await getCollectionLayout(
			"project-contexts",
			organizationId,
		);

		const points = embeddingResult.embeddings.map(
			(embedding: number[], i: number) => {
				const payload = summaryPayloads[i];
				const pointId = generatePointId(payload.contextId as string);
				const sparse = generateSparseVector(
					(payload.content as string) ?? "",
				);
				return {
					id: pointId,
					vector: buildVector(layout, embedding, sparse),
					payload,
				};
			},
		);

		// Upsert in batches of 100
		for (let i = 0; i < points.length; i += 100) {
			const batch = points.slice(i, i + 100);
			await qdrantClient.upsert(collectionName, {
				wait: true,
				points: batch,
			});
		}

		summariesCreated = points.length;
	} catch (error) {
		const errMsg = error instanceof Error ? error.message : String(error);
		if (
			errMsg.includes("API key") ||
			errMsg.includes("Unauthorized") ||
			errMsg.includes("Configure an embedding model")
		) {
			nonRetryable(
				`Embedding configuration error: ${errMsg}`,
				"EMBEDDING_CONFIG_ERROR",
			);
		}
		errors.push(`Batch embedding failed: ${errMsg}`);
		failedFiles += summaryTexts.length;
	}

	logger.info(`[CodeIndexing] Generated ${summariesCreated} file summaries`);
	await jobIncrement(
		{ summariesCreated },
		repositoryIntegrationId ?? null,
		fence,
	);
	return { summariesCreated, errors, failedFiles };
}

/**
 * Generate a structural summary of a source file without LLM.
 */
function generateStructuralSummary(
	filePath: string,
	sourceCode: string,
): string {
	const lines = sourceCode.split("\n");
	const parts: string[] = [];

	const exports = lines
		.filter((l) => /^export\s/.test(l.trim()))
		.map((l) => l.trim().slice(0, 100))
		.slice(0, 10);
	if (exports.length > 0) {
		parts.push(`Exports: ${exports.join("; ")}`);
	}

	const imports = lines
		.filter((l) => /^import\s/.test(l.trim()))
		.map((l) => {
			const m = l.match(/from\s+["']([^"']+)["']/);
			return m ? m[1] : l.trim().slice(0, 60);
		})
		.slice(0, 5);
	if (imports.length > 0) {
		parts.push(`Imports from: ${imports.join(", ")}`);
	}

	const declarations = lines
		.filter((l) =>
			/^\s*(export\s+)?(async\s+)?(?:function|class|interface|type|enum)\s+\w/.test(
				l,
			),
		)
		.map((l) => {
			const m = l.match(/(?:function|class|interface|type|enum)\s+(\w+)/);
			return m ? m[1] : null;
		})
		.filter(Boolean)
		.slice(0, 10);
	if (declarations.length > 0) {
		parts.push(`Declarations: ${declarations.join(", ")}`);
	}

	parts.push(`Lines: ${lines.length}`);
	return parts.join(". ") || `Source file: ${filePath}`;
}

/**
 * Read the code embedding model from project RAG settings.
 * Returns null if not set (use default).
 */
export async function getCodeEmbeddingModelActivity(input: {
	projectId: string;
}): Promise<string | null> {
	const { getProjectRagSettings } = await import("@repo/database");
	const settings = await getProjectRagSettings(input.projectId);
	return (settings as any)?.codeEmbeddingModel ?? null;
}

/**
 * Code indexing is always enabled in the worker. Whether a repository is
 * indexed is decided where the run is started: the project's code search
 * mode is RAG and the repository is included in AI code search (spec
 * 2026-10-29 code-index-sync §6a.6).
 *
 * Kept, returning true, because the code-indexing workflow calls it first:
 * removing the call would change that workflow's command sequence and break
 * the replay of runs already in flight. Histories recorded while the old
 * deployment flag was off replay their recorded `false` unchanged.
 */
export async function checkCodeIndexingEnabledActivity(): Promise<boolean> {
	return true;
}

/**
 * Update the ProjectCodeIndex record with final stats.
 */
export async function updateCodeIndexActivity(
	input: UpdateCodeIndexInput,
): Promise<void> {
	if (input.repository) {
		const repository = input.repository;
		assertRepositoryIdentity(repository, input);
		return withMaterializedRepository(
			repository,
			async (clonePath, pulse) => {
				const tree = await walkRepositoryFileTree(
					clonePath,
					repository.owner,
					false,
					true,
					pulse,
				);
				await updateCodeIndexActivity({
					...input,
					repository: undefined,
					manifestPath: tree.manifestPath,
				});
			},
		);
	}
	// New path passes `manifestPath`; read the file list off disk so it never
	// crosses the payload boundary. Legacy path passes `fileManifest` inline.
	const fileManifest = input.manifestPath
		? readFileManifest(input.manifestPath).map((e) => ({
				path: e.relativePath,
				sha: "",
				language: e.language,
			}))
		: (input.fileManifest ?? []);

	const outcome = await updateCodeIndexStats({
		projectId: input.projectId,
		repositoryIntegrationId: input.repositoryIntegrationId ?? null,
		branch: input.branch,
		filesIndexed: input.filesIndexed,
		chunksCreated: input.chunksCreated,
		summariesCreated: input.summariesCreated,
		indexDurationMs: input.indexDurationMs,
		fileManifest,
		redactionManifest: input.redactionManifest,
		incremental: input.incremental,
		owner: input.owner,
	});

	// A newer indexing chain owns the row, so this run was terminated by a
	// re-index and its finalize arrived late. The writes below are fenced to
	// this chain and would not land on the successor's Job Hub row anyway;
	// returning here just saves them.
	if (outcome === "superseded") {
		logger.info(
			`[CodeIndexing] Skipped stats for superseded run ${input.owner?.runId} of ${input.projectId}`,
		);
		return;
	}

	logger.info(
		`[CodeIndexing] Updated code index: ${input.filesIndexed} files, ${input.chunksCreated} chunks`,
	);

	// A full run rewrote the text of every file it still has; drop the rest.
	if (!input.incremental && fileManifest.length > 0) {
		try {
			const { findProjectCodeIndexId, pruneProjectCodeFiles } =
				await import("@repo/database");
			const indexId = await findProjectCodeIndexId({
				projectId: input.projectId,
				repositoryIntegrationId: input.repositoryIntegrationId ?? null,
				branch: input.branch ?? "main",
			});
			if (indexId) {
				await pruneProjectCodeFiles(
					indexId,
					fileManifest.map((entry) => entry.path),
				);
			}
		} catch (error) {
			logger.warn(
				`[CodeIndexing] Pruning stored file text failed (non-fatal): ${
					error instanceof Error ? error.message : String(error)
				}`,
			);
		}
	}

	// Job Hub: the workflow's terminal success step. Overwrite the running
	// increments with the authoritative totals — continueAsNew means a batch may
	// have been counted twice on retry, and these are the numbers the index row
	// itself reports.
	//
	// Name the source explicitly. A bare `jobComplete()` is workflow-scoped, and
	// this workflow id is stable per repo across runs — a superseded run's
	// in-flight finalize would otherwise close the successor's row. The chain
	// fence covers what the source cannot: after a branch change the
	// superseded run still owns its own branch's index row (so the stats write
	// above lands), yet the Job Hub row it shares with its successor is the
	// successor's.
	const sourceId = input.repositoryIntegrationId ?? null;
	const fence = jobFence(input.owner);
	const counts = {
		filesProcessed: input.filesIndexed,
		totalFiles: input.filesIndexed,
		chunksCreated: input.chunksCreated,
		summariesCreated: input.summariesCreated,
	};

	// A full run that walked files but embedded nothing leaves an index agents
	// will search and find nothing in. Reporting that as a green "Completed" is
	// the misreport this panel exists to remove, so say what happened; the usual
	// cause is a missing or rejected embedding provider key.
	//
	// Full runs only. On an incremental run `filesIndexed` is the whole repo
	// walk while only the changed subset is embedded, so zero chunks is the
	// normal outcome of a push that touched nothing indexable — docs, config, or
	// deletions. Failing those would put a confident, wrong diagnosis on a
	// healthy index, which is the very thing being fixed here.
	if (
		!input.incremental &&
		input.filesIndexed > 0 &&
		input.chunksCreated === 0
	) {
		// Mark the step that actually produced nothing, and leave the rest for
		// the close to sweep — claiming embed/summaries/finalize "completed"
		// above a red badge would be a fresh misreport.
		await jobStep("embed", "failed", {
			sourceId,
			error: "No chunks were produced.",
			...fence,
		});
		await jobSetCounts(counts, sourceId, fence);
		await jobFail(
			"No content was indexed — every file failed to embed. Check the AI provider key in Settings > AI Providers, then re-index.",
			{ sourceId, errorClass: "NothingIndexed", ...fence },
		);
		return;
	}

	await jobStep("embed", "completed", { sourceId, ...fence });
	// Missing summaries do not fail the run — code search works without them —
	// but a green step over them is the silent loss this panel exists to end.
	// The job still completes; the card shows this one step in red.
	const summariesFailed = input.summariesFailed ?? 0;
	if (summariesFailed > 0) {
		await jobStep("summaries", "failed", {
			sourceId,
			error: `${summariesFailed} of ${input.summariesTotal ?? summariesFailed} file summaries could not be generated. Code search still works; re-index to retry them.`,
			...fence,
		});
	} else {
		await jobStep("summaries", "completed", { sourceId, ...fence });
	}
	await jobStep("finalize", "completed", { sourceId, ...fence });
	await jobComplete({ sourceId, counts, ...fence });
}

/**
 * Initialize the code index record (set status to INDEXING).
 */
export async function initCodeIndexActivity(input: {
	projectId: string;
	repositoryIntegrationId?: string | null;
	branch?: string;
	userId: string;
	organizationId?: string | null;
	commitSha: string;
	workflowId?: string;
	/** Display name for the Job Hub row (owner/repo). */
	repoName?: string;
	/** Chain that owns this run's writes; see CodeIndexRunOwner. */
	owner?: CodeIndexRunOwner;
}): Promise<void> {
	// Job Hub: the API pre-creates this row when a user action starts the run,
	// so the panel shows the job the instant they click. This is the safety net
	// for the paths that start the workflow without one (webhooks); ensure()
	// adopts the pre-created row when it exists.
	//
	// With an owner it is also this chain's ORDERED claim on the row: the row
	// is relabeled to this chain unless a chain that started later already
	// holds it, and none is created once a later chain has claimed one. The
	// start path's label only covers the window before this runs, and a stale
	// start request can no longer take the row back afterwards.
	const ensureJob = () =>
		jobEnsure({
			kind: "CODE_INDEXING",
			title: input.repoName ?? "Repository indexing",
			projectId: input.projectId,
			userId: input.userId,
			organizationId: input.organizationId,
			sourceType: JOB_SOURCE.repositoryIntegration,
			sourceId: input.repositoryIntegrationId ?? null,
			steps: seedJobSteps([...JOB_STEPS.codeIndexing]),
			...(input.owner
				? {
						runId: input.owner.runId,
						runStartedAt: input.owner.startedAt,
					}
				: {}),
		});
	const claimRow = () =>
		upsertProjectCodeIndex({
			projectId: input.projectId,
			repositoryIntegrationId: input.repositoryIntegrationId ?? null,
			branch: input.branch,
			userId: input.userId,
			organizationId: input.organizationId,
			commitSha: input.commitSha,
			status: "INDEXING",
			workflowId: input.workflowId,
			owner: input.owner,
		});

	// A task scheduled before ownership existed: the original order and the
	// unconditional write.
	if (!input.owner) {
		await ensureJob();
		await claimRow();
		return;
	}

	// Claim the index row first. A rejected claim means a newer chain owns the
	// row: this run was terminated by a re-index and its init arrived late, so
	// skip the Job Hub claim too. The Job Hub claim is itself ordered, so this
	// is a cheap early exit rather than the protection — which matters after a
	// branch change, when this chain still owns its own branch's index row.
	if ((await claimRow()) === "superseded") {
		logger.info(
			`[CodeIndexing] Skipped init for superseded run ${input.owner.runId} of ${input.projectId}`,
		);
		return;
	}
	await ensureJob();
}

/**
 * Mark code index as failed.
 */
export async function failCodeIndexActivity(input: {
	projectId: string;
	repositoryIntegrationId?: string | null;
	branch?: string;
	error: string;
	/** Chain that owns this run's writes; see CodeIndexRunOwner. */
	owner?: CodeIndexRunOwner;
}): Promise<void> {
	// Job Hub: every failure path in the indexing workflow routes through here,
	// so this single call covers them all. `error` is rendered verbatim in the
	// panel. Fenced to this chain: a superseded run — including one that still
	// owns its own branch's index row after a branch change — cannot fail the
	// Job Hub row its successor has relabeled.
	//
	// Ordered (`runStartedAt`): a chain that fails before its init ever
	// claimed the row — no token, feature disabled — would otherwise match
	// nothing, since its start path keeps the terminated predecessor's claimed
	// label; the close takes over a row claimed by a chain that started no
	// later, and fails it with this run's real error.
	const failJob = () =>
		jobFail(input.error, {
			sourceId: input.repositoryIntegrationId ?? null,
			...jobFence(input.owner),
			...(input.owner ? { runStartedAt: input.owner.startedAt } : {}),
		});
	const key = {
		projectId: input.projectId,
		repositoryIntegrationId: input.repositoryIntegrationId ?? null,
		branch: input.branch,
	};

	// A task scheduled before ownership existed: the original order and the
	// unconditional write.
	if (!input.owner) {
		await failJob();
		try {
			await updateCodeIndexStatus(key, "FAILED", input.error);
		} catch {
			logger.warn(
				`[CodeIndexing] Could not mark index as failed for ${input.projectId}`,
			);
		}
		return;
	}

	// The row goes first, because it decides the job write: `kept-ready`
	// means this chain's finalize already landed READY and its attempt died
	// before reporting, so the workflow is failing a run that succeeded. The
	// job is completed instead — failing it would put a red card over a
	// searchable index, and leaving it would let the stale watchdog do the
	// same later. No counts: the finalize either set them or they are
	// unknown. Completing an already-COMPLETED row, or one failed for any
	// reason but the watchdog's `TimedOut`, is a no-op (`completableStatus`).
	// A row write that throws decides nothing — the job is still failed.
	let outcome: CodeIndexFailOutcome | null = null;
	try {
		outcome = await failCodeIndexUnlessOwnReady(
			key,
			input.error,
			input.owner,
		);
	} catch {
		logger.warn(
			`[CodeIndexing] Could not mark index as failed for ${input.projectId}`,
		);
	}
	if (outcome === "kept-ready") {
		logger.info(
			`[CodeIndexing] Kept READY index of ${input.projectId}: run ${input.owner.runId} already finalized it`,
		);
		await jobComplete({
			sourceId: input.repositoryIntegrationId ?? null,
			...jobFence(input.owner),
		});
		return;
	}
	await failJob();
}

/**
 * Clean up the temporary clone directory.
 */
export async function cleanupCloneDirActivity(
	input: CleanupCloneDirInput,
): Promise<void> {
	try {
		if (fs.existsSync(input.clonePath)) {
			fs.rmSync(input.clonePath, { recursive: true, force: true });
			logger.info(
				`[CodeIndexing] Cleaned up clone dir: ${input.clonePath}`,
			);
		}
		// Remove the sibling on-disk manifests (best-effort — absent on the
		// legacy path, if the walk never ran, or for a full (non-incremental) run).
		removeCodeIndexManifests(input.clonePath);
		const parent = codeIndexPrivateParent(input.clonePath);
		if (parent) {
			fs.rmSync(parent, { recursive: true, force: true });
		}
	} catch (error) {
		logger.warn(
			`[CodeIndexing] Failed to clean up: ${error instanceof Error ? error.message : error}`,
		);
	}
}

// Vector cleanup is handled by deleteProjectCodeIndexVectors in @repo/rag
// (called directly from API procedures, not via Temporal activity)

// =============================================================================
// Token resolution (for workflows started with integrationId instead of token)
// =============================================================================

export interface ResolveRepoTokenInput {
	integrationId: string;
	projectId: string;
}

export interface ResolveRepoTokenOutput {
	token: string | null;
	authMethod: string | null;
}

/** Legacy command. Keep its result shape for pre-change workflows and replay. */
export async function resolveRepoTokenActivity(
	input: ResolveRepoTokenInput,
): Promise<ResolveRepoTokenOutput> {
	// Keep historical activity arguments compatible: derive the tenant from
	// the project-bound repository rather than adding workflow commands/inputs.
	const authContext = await resolveRepositoryAuthContext(input);
	if (!authContext) {
		return { token: null, authMethod: null };
	}
	// Canonical resolver: refreshes a near-expiry GitHub/GitLab OAuth token
	// instead of decrypting a stored one that a GitHub App expires after 8h.
	const { token, authMethod } = await resolveFreshRepoToken({
		integrationId: input.integrationId,
		projectId: input.projectId,
		...authContext,
	});
	return { token, authMethod };
}

// Re-export symbol extraction from modular sub-module
export {
	deleteProjectCodeSymbolsActivity,
	type ExtractAndPersistSymbolsInput,
	type ExtractSymbolsActivityInput,
	type ExtractSymbolsActivityOutput,
	extractAndPersistMaterializedSymbolsActivity,
	extractAndPersistSymbolsActivity,
	extractSymbolsActivity,
	type PersistCodeSymbolsInput,
	type PersistCodeSymbolsOutput,
	persistCodeSymbolsActivity,
} from "./code-indexing/extract-symbols";
