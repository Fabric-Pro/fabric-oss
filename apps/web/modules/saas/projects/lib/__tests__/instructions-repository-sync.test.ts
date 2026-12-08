import { SNAPSHOT_LIMITS } from "@repo/instructions";
import { describe, expect, it } from "vitest";
import {
	cloneDirectoryName,
	configureErrorMessage,
	instructionSyncIntegrations,
	type LocalSetupRoute,
	latestSyncRunChanged,
	localSetupRouteFor,
	offersSyncFromRepository,
	offersSyncNow,
	quoteShellArgIfNeeded,
	REPOSITORY_SYNC_IDLE_POLL_MS,
	type RepositorySyncConfiguration,
	type RepositorySyncState,
	repositorySyncOwnsSnapshotProgress,
	repositorySyncPollInterval,
	repositorySyncTreeErrorKey,
	repositorySyncTreeSelection,
	type SyncRunView,
	settledByRetry,
	shortCommit,
	syncErrorMessage,
	syncNowResultMessage,
	syncOutcomeMessage,
	syncRunEnded,
	syncRunOutcome,
	syncRunProgress,
	triggerLabelKey,
} from "../instructions-repository-sync";

const failure = (
	error: Parameters<typeof syncErrorMessage>[0]["error"],
	extra: {
		limit?: NonNullable<Parameters<typeof syncErrorMessage>[0]["limit"]>;
		snapshotVersion?: number;
	} = {},
) => ({
	error,
	limit: extra.limit ?? null,
	snapshotVersion: extra.snapshotVersion ?? null,
});

const IDLE: RepositorySyncState = {
	sourceOfTruth: "UPLOAD",
	canConfigure: true,
	running: false,
	configured: null,
	latestRun: null,
	availableIntegrations: [
		{
			id: "int_1",
			provider: "GITHUB",
			repositoryOwner: "example-org",
			repositoryName: "instructions",
			defaultBranch: "main",
		},
	],
};

const CONFIGURED: RepositorySyncState = {
	...IDLE,
	sourceOfTruth: "REPOSITORY",
	configured: {
		syncId: "sync_1",
		repositoryIntegrationId: "int_1",
		provider: "GITHUB",
		repositoryOwner: "example-org",
		repositoryName: "instructions",
		repositoryUrl: "https://github.com/example-org/instructions.git",
		integrationStatus: "ACTIVE",
		ref: "main",
		rootPath: "agents",
		automatic: false,
		automaticPausedReason: null,
		automaticPausedAt: null,
		delegateName: "Example Member",
	},
};

function run(overrides: Partial<SyncRunView>): SyncRunView {
	return {
		id: "sync_1:run_a",
		trigger: "MANUAL",
		startedAt: "2026-09-23T10:00:00.000Z",
		finishedAt: "2026-09-23T10:01:00.000Z",
		status: "SUCCEEDED",
		error: null,
		note: null,
		commitSha: "0123456789abcdef0123456789abcdef01234567",
		snapshotId: "snap_1",
		snapshotVersion: 4,
		userName: "Example Member",
		fromCurrentConfiguration: true,
		...overrides,
	};
}

describe("which button the tab offers (§7.1)", () => {
	it("offers Sync from repository only to a configurer with an ACTIVE integration and nothing configured", () => {
		expect(offersSyncFromRepository(IDLE)).toBe(true);
		expect(
			offersSyncFromRepository({ ...IDLE, availableIntegrations: [] }),
		).toBe(false);
		expect(offersSyncFromRepository({ ...IDLE, canConfigure: false })).toBe(
			false,
		);
		expect(offersSyncFromRepository(CONFIGURED)).toBe(false);
	});

	it("leaves Bitbucket repositories out of what coding instructions can sync from", () => {
		const bitbucket = {
			...IDLE.availableIntegrations[0],
			id: "int_bb",
			provider: "BITBUCKET",
		};

		expect(
			instructionSyncIntegrations([
				...IDLE.availableIntegrations,
				bitbucket,
			]).map((i) => i.id),
		).toEqual(["int_1"]);
		expect(
			offersSyncFromRepository({
				...IDLE,
				availableIntegrations: [bitbucket],
			}),
		).toBe(false);
	});

	it("offers Sync now to a configurer once configured, and never to a reader", () => {
		expect(offersSyncNow(CONFIGURED)).toBe(true);
		expect(offersSyncNow({ ...CONFIGURED, canConfigure: false })).toBe(
			false,
		);
		expect(offersSyncNow(IDLE)).toBe(false);
	});
});

describe("polling", () => {
	it("polls every 3 s while a run is open and not at all otherwise", () => {
		expect(repositorySyncPollInterval({ running: true })).toBe(3_000);
		expect(repositorySyncPollInterval({ running: false })).toBe(false);
		expect(repositorySyncPollInterval(undefined)).toBe(false);
	});

	it("reports the end of a run exactly on the running → idle transition", () => {
		expect(syncRunEnded(true, false)).toBe(true);
		expect(syncRunEnded(false, false)).toBe(false);
		expect(syncRunEnded(false, true)).toBe(false);
		expect(syncRunEnded(true, true)).toBe(false);
	});
});

describe("a run's outcome (§7.3)", () => {
	it.each([
		[run({}), false, { kind: "published", version: 4 }],
		[
			run({
				status: "UNCHANGED",
				snapshotId: null,
				snapshotVersion: null,
			}),
			false,
			{ kind: "unchanged" },
		],
		[
			run({ status: "NOT_PUBLISHED", error: "CONFIGURATION_CHANGED" }),
			false,
			{ kind: "not_published", reason: "configuration_changed" },
		],
		[
			run({ status: "NOT_PUBLISHED", error: "PERMISSION_DENIED" }),
			false,
			{ kind: "not_published", reason: "permission_revoked" },
		],
		[
			run({ status: "NOT_PUBLISHED", error: null }),
			false,
			{ kind: "not_published", reason: "older" },
		],
		[run({ status: "REJECTED" }), false, { kind: "rejected" }],
		[run({ status: "SKIPPED", error: null }), false, { kind: "skipped" }],
		[
			run({ status: "FAILED", error: "REF_MISSING" }),
			false,
			{
				kind: "failed",
				error: "REF_MISSING",
				limit: null,
				snapshotVersion: 4,
			},
		],
		[run({ finishedAt: null, status: null }), true, { kind: "running" }],
		// Decision 24: an unfinished row with no workflow open was interrupted.
		[
			run({ finishedAt: null, status: null }),
			false,
			{ kind: "interrupted" },
		],
	])("%#", (row, running, expected) => {
		expect(syncRunOutcome(row, running)).toEqual(expected);
	});

	it("names each outcome by a key under the repositorySync namespace", () => {
		expect(syncOutcomeMessage({ kind: "published", version: 4 })).toEqual({
			key: "outcomes.published",
			values: { version: 4 },
		});
		expect(
			syncOutcomeMessage({ kind: "published", version: null }),
		).toEqual({
			key: "outcomes.publishedNoVersion",
		});
		expect(
			syncOutcomeMessage({
				kind: "not_published",
				reason: "configuration_changed",
			}),
		).toEqual({ key: "outcomes.notPublished.configuration_changed" });
	});
});

describe("a finished run's outcome, said as git says it (Fizzy #2878)", () => {
	const SHA = "0123456789abcdef0123456789abcdef01234567";

	it("names the commit a published run took", () => {
		expect(
			syncOutcomeMessage({ kind: "published", version: 4 }, SHA),
		).toEqual({
			key: "outcomes.publishedCommit",
			values: { sha7: "0123456" },
		});
	});

	it("names the commit a refused run refused", () => {
		expect(syncOutcomeMessage({ kind: "rejected" }, SHA)).toEqual({
			key: "outcomes.rejectedCommit",
			values: { sha7: "0123456" },
		});
	});

	it("keeps the version and generic wording when the run recorded no commit", () => {
		expect(
			syncOutcomeMessage({ kind: "published", version: 4 }, null),
		).toEqual({ key: "outcomes.published", values: { version: 4 } });
		expect(syncOutcomeMessage({ kind: "rejected" }, null)).toEqual({
			key: "outcomes.rejected",
		});
	});

	it("leaves every other outcome as it was, commit or not", () => {
		expect(syncOutcomeMessage({ kind: "unchanged" }, SHA)).toEqual({
			key: "outcomes.unchanged",
		});
		expect(
			syncOutcomeMessage({ kind: "not_published", reason: "older" }, SHA),
		).toEqual({ key: "outcomes.notPublished.older" });
	});
});

describe("a failed run's message (§7.3)", () => {
	const configuration = { ref: "main", rootPath: "agents" };

	it("names the branch for REF_MISSING and the folder for ROOT_MISSING", () => {
		expect(syncErrorMessage(failure("REF_MISSING"), configuration)).toEqual(
			{
				key: "errors.REF_MISSING",
				values: { ref: "main" },
			},
		);
		expect(
			syncErrorMessage(failure("ROOT_MISSING"), configuration),
		).toEqual({
			key: "errors.ROOT_MISSING",
			values: { ref: "main", rootPath: "agents" },
		});
	});

	it("states all three limits for a LIMITS_EXCEEDED run recorded before the detail existed", () => {
		expect(
			syncErrorMessage(failure("LIMITS_EXCEEDED"), configuration),
		).toEqual({
			key: "errors.LIMITS_EXCEEDED",
			values: {
				maxFiles: SNAPSHOT_LIMITS.maxFiles.toLocaleString("en-US"),
				maxFileMb: Math.round(SNAPSHOT_LIMITS.maxFileBytes / 1_048_576),
				maxTotalMb: Math.round(
					SNAPSHOT_LIMITS.maxTotalBytes / 1_048_576,
				),
			},
		});
	});

	it.each([
		[
			{ kind: "fileCount", actual: 6000, max: 5000 },
			{
				key: "errors.limit.fileCount",
				values: { actual: "6,000", max: "5,000" },
			},
		],
		[
			{ kind: "fileSize", actual: 7_340_032, max: 5_242_880 },
			{
				key: "errors.limit.fileSize",
				values: { actual: "7 MB", max: "5 MB" },
			},
		],
		[
			{ kind: "totalSize", actual: 60_000_000, max: 52_428_800 },
			{
				key: "errors.limit.totalSize",
				values: { actual: "57.2 MB", max: "50 MB" },
			},
		],
		[
			{ kind: "fileSize", actual: 5_243_904, max: 5_242_880 },
			{
				key: "errors.limit.fileSize",
				values: { actual: "5.001 MB", max: "5 MB" },
			},
		],
		[
			{ kind: "totalSize", actual: 52_428_801, max: 52_428_800 },
			{
				key: "errors.limit.totalSize",
				values: { actual: "52,428,801 bytes", max: "50 MB" },
			},
		],
		[
			{
				kind: "fileSize",
				actual: 6_291_456,
				max: 5_242_880,
				atLeast: true,
			},
			{
				key: "errors.limit.fileSizeAtLeast",
				values: { actual: "6 MB", max: "5 MB" },
			},
		],
		[
			{ kind: "inventory", max: 200_000 },
			{ key: "errors.limit.inventory", values: { max: "200,000" } },
		],
		[
			{ kind: "repositorySize", max: 171_966_464 },
			{
				key: "errors.limit.repositorySize",
				values: { max: "164 MB" },
			},
		],
	] as const)("names the recorded limit: %j", (limit, expected) => {
		expect(
			syncErrorMessage(
				failure("LIMITS_EXCEEDED", { limit }),
				configuration,
			),
		).toEqual(expected);
	});

	it.each([
		{ kind: "fileCount", max: 5000 },
		{ kind: "fileSize", max: 5_242_880 },
		{ kind: "totalSize", max: 52_428_800 },
	] as const)(
		"falls back to the three folder limits when a folder limit has no measured value: %j",
		(limit) => {
			expect(
				syncErrorMessage(
					failure("LIMITS_EXCEEDED", { limit }),
					configuration,
				),
			).toEqual(
				syncErrorMessage(failure("LIMITS_EXCEEDED"), configuration),
			);
		},
	);

	it("names the version a CHILD_ABORTED run staged, and keeps the plain wording when it is unknown", () => {
		expect(
			syncErrorMessage(
				failure("CHILD_ABORTED", { snapshotVersion: 12 }),
				configuration,
			),
		).toEqual({
			key: "errors.CHILD_ABORTED_VERSION",
			values: { version: 12 },
		});
		expect(
			syncErrorMessage(failure("CHILD_ABORTED"), configuration),
		).toEqual({ key: "errors.CHILD_ABORTED" });
	});

	it("settles a CHILD_ABORTED run whose version was retried to publication, and nothing else", () => {
		const aborted = {
			kind: "failed" as const,
			...failure("CHILD_ABORTED", { snapshotVersion: 12 }),
		};
		expect(settledByRetry(aborted, 12)).toEqual({
			key: "outcomes.retriedPublished",
			values: { version: 12 },
		});
		for (const published of [11, null]) {
			expect(settledByRetry(aborted, published)).toBeNull();
		}
		expect(
			settledByRetry(
				{ kind: "failed", ...failure("CHILD_ABORTED") },
				null,
			),
		).toBeNull();
		expect(
			settledByRetry(
				{
					kind: "failed",
					...failure("CLONE_FAILED", { snapshotVersion: 12 }),
				},
				12,
			),
		).toBeNull();
		expect(
			settledByRetry({ kind: "published", version: 12 }, 12),
		).toBeNull();
	});

	it("maps every other code to its own key, and no code to nothing", () => {
		expect(
			syncErrorMessage(failure("CLONE_FAILED"), configuration),
		).toEqual({
			key: "errors.CLONE_FAILED",
		});
		expect(syncErrorMessage(failure(null), configuration)).toBeNull();
	});
});

describe("configure errors (§7.2: branch verification renders inline)", () => {
	const orpcError = (code: string) =>
		Object.assign(new Error(code), { data: { code } });

	it.each([
		["BRANCH_NOT_FOUND", true],
		["REPOSITORY_CREDENTIALS_EXPIRED", true],
		["REPOSITORY_UNAVAILABLE", true],
		["REPOSITORY_NOT_FOUND", true],
		["INVALID_ROOT_PATH", true],
		["PROVIDER_UNSUPPORTED", true],
		["REPOSITORY_UNREACHABLE", false],
	])("%s → inline %s", (code, inline) => {
		expect(configureErrorMessage(orpcError(code))).toEqual({
			key: `configureDialog.errors.${code}`,
			inline,
		});
	});

	it("falls back to a generic toast for anything else", () => {
		expect(configureErrorMessage(new Error("boom"))).toEqual({
			key: "configureDialog.errors.generic",
			inline: false,
		});
	});
});

describe("folder browser (Fizzy #2725)", () => {
	const orpcError = (code: string) =>
		Object.assign(new Error(code), { data: { code } });

	it.each([
		"BRANCH_NOT_FOUND",
		"REPOSITORY_CREDENTIALS_EXPIRED",
		"REPOSITORY_UNAVAILABLE",
		"REPOSITORY_NOT_FOUND",
		"REPOSITORY_UNREACHABLE",
	])("words a listing refused with %s as configure does", (code) => {
		expect(repositorySyncTreeErrorKey(orpcError(code))).toBe(
			`configureDialog.errors.${code}`,
		);
	});

	it("gives an unmapped listing failure the tree's own message, not the save failure", () => {
		expect(repositorySyncTreeErrorKey(new Error("boom"))).toBe(
			"tree.error",
		);
	});

	it.each([
		["", ""],
		["   ", ""],
		["agents", "agents"],
		["  agents/  ", "agents"],
		["tools/claude//", "tools/claude"],
		// Canonicalised as configure stores it (`validateRelativePath`).
		["tools\\claude\\", "tools/claude"],
		["tools\\claude", "tools/claude"],
		["./agents", "agents"],
		["././agents/skills", "agents/skills"],
		["tools//claude", "tools/claude"],
		[" ./tools//claude\\ ", "tools/claude"],
		// Refused by configure: the trimmed spelling, which names no row.
		["  ../escape  ", "../escape"],
		["/abs", "/abs"],
	])("reads the typed folder %j as the row %j", (typed, row) => {
		expect(repositorySyncTreeSelection(typed)).toBe(row);
	});
});

describe("Sync now results", () => {
	it("announces a start, an already-running refusal and the two blocked states", () => {
		expect(syncNowResultMessage({ started: true })).toEqual({
			key: "syncNowResult.started",
			tone: "success",
		});
		expect(
			syncNowResultMessage({ started: false, reason: "already_running" }),
		).toEqual({
			key: "syncNowResult.already_running",
			tone: "info",
		});
		expect(
			syncNowResultMessage({
				started: false,
				reason: "integration_unavailable",
			}),
		).toEqual({
			key: "syncNowResult.integration_unavailable",
			tone: "error",
		});
	});

	it("shortens a commit to seven characters", () => {
		expect(shortCommit("0123456789abcdef")).toBe("0123456");
		expect(shortCommit(null)).toBeNull();
	});
});

describe("automatic sync copy (§7.3, PR 2)", () => {
	it.each([
		["MANUAL", "triggers.MANUAL"],
		["POLL", "triggers.POLL"],
		["WEBHOOK", "triggers.WEBHOOK"],
		// Fizzy #2563: a merged suggestion's pull request starts its own run.
		["PULL_REQUEST_MERGED", "triggers.PULL_REQUEST_MERGED"],
	] as const)("labels a %s run with %s", (trigger, key) => {
		expect(triggerLabelKey(trigger)).toBe(key);
	});

	it("labels a trigger this build does not know with the generic label instead of throwing (Decision 47)", () => {
		// A value a later migration might add to the enum.
		expect(triggerLabelKey("FUTURE_AUTOMATIC_TRIGGER")).toBe(
			"triggers.OTHER",
		);
	});

	it("says a failed fetch is being retried only while automatic sync is on and not paused", () => {
		const base = { ref: "main", rootPath: "agents" };
		expect(
			syncErrorMessage(failure("CLONE_FAILED"), {
				...base,
				automatic: true,
				automaticPausedReason: null,
			}),
		).toEqual({ key: "errors.CLONE_FAILED_RETRYING" });
		expect(
			syncErrorMessage(failure("CLONE_FAILED"), {
				...base,
				automatic: false,
				automaticPausedReason: null,
			}),
		).toEqual({ key: "errors.CLONE_FAILED" });
		expect(
			syncErrorMessage(failure("CLONE_FAILED"), {
				...base,
				automatic: true,
				automaticPausedReason: "PERMISSION_REVOKED",
			}),
		).toEqual({ key: "errors.CLONE_FAILED" });
		expect(syncErrorMessage(failure("CLONE_FAILED"), null)).toEqual({
			key: "errors.CLONE_FAILED",
		});
	});
});

describe("idle discovery of automatic runs (Decision 39)", () => {
	const automatic = { automatic: true, automaticPausedReason: null };

	it("reads an idle automatic sync every 60 s, and an open run every 3 s", () => {
		expect(REPOSITORY_SYNC_IDLE_POLL_MS).toBe(60_000);
		expect(
			repositorySyncPollInterval({
				running: false,
				configured: automatic,
			}),
		).toBe(60_000);
		expect(
			repositorySyncPollInterval({
				running: true,
				configured: automatic,
			}),
		).toBe(3_000);
	});

	it("does not poll an idle sync that is manual, paused or not configured", () => {
		expect(
			repositorySyncPollInterval({
				running: false,
				configured: { ...automatic, automatic: false },
			}),
		).toBe(false);
		expect(
			repositorySyncPollInterval({
				running: false,
				configured: {
					...automatic,
					automaticPausedReason: "REF_MISSING",
				},
			}),
		).toBe(false);
		expect(
			repositorySyncPollInterval({ running: false, configured: null }),
		).toBe(false);
		expect(repositorySyncPollInterval(undefined)).toBe(false);
	});

	it("reports a new latest run only once both ids are known", () => {
		expect(latestSyncRunChanged("sync_1:run_a", "sync_1:run_b")).toBe(true);
		// The first run of a sync that had none.
		expect(latestSyncRunChanged(null, "sync_1:run_a")).toBe(true);
		expect(latestSyncRunChanged("sync_1:run_a", "sync_1:run_a")).toBe(
			false,
		);
		// Not loaded yet: the first read is never a change.
		expect(latestSyncRunChanged(undefined, "sync_1:run_a")).toBe(false);
		expect(latestSyncRunChanged("sync_1:run_a", undefined)).toBe(false);
	});
});

describe("cloneDirectoryName (Fizzy #2721)", () => {
	it("takes the last path segment and drops a trailing .git", () => {
		expect(
			cloneDirectoryName(
				"https://github.com/example-org/instructions.git",
			),
		).toBe("instructions");
		expect(
			cloneDirectoryName("https://github.com/example-org/instructions"),
		).toBe("instructions");
	});

	it("ignores a trailing slash", () => {
		expect(
			cloneDirectoryName(
				"https://github.com/example-org/instructions.git/",
			),
		).toBe("instructions");
	});

	it("returns null when the URL has no usable segment", () => {
		expect(cloneDirectoryName("")).toBeNull();
		expect(cloneDirectoryName("   ")).toBeNull();
		expect(cloneDirectoryName("https://github.com/")).toBeNull();
		expect(cloneDirectoryName("https://github.com/.git")).toBeNull();
	});
});

describe("quoteShellArgIfNeeded (Fizzy #2721)", () => {
	it("returns a plain path unchanged", () => {
		expect(quoteShellArgIfNeeded("instructions")).toBe("instructions");
		expect(quoteShellArgIfNeeded("instructions/agents")).toBe(
			"instructions/agents",
		);
	});

	it("single-quotes a path with whitespace or a shell metacharacter", () => {
		expect(quoteShellArgIfNeeded("my project")).toBe("'my project'");
		expect(quoteShellArgIfNeeded("agents$HOME")).toBe("'agents$HOME'");
		expect(quoteShellArgIfNeeded("agents;rm")).toBe("'agents;rm'");
	});

	it("escapes an embedded single quote as '\\''", () => {
		expect(quoteShellArgIfNeeded("agent's rules")).toBe(
			"'agent'\\''s rules'",
		);
	});
});

describe("localSetupRouteFor (Fizzy #2721)", () => {
	const configured: RepositorySyncConfiguration = {
		syncId: "sync_1",
		repositoryIntegrationId: "int_1",
		provider: "GITHUB",
		repositoryOwner: "example-org",
		repositoryName: "instructions",
		repositoryUrl: "https://github.com/example-org/instructions.git",
		integrationStatus: "ACTIVE",
		ref: "main",
		rootPath: "agents",
		automatic: false,
		automaticPausedReason: null,
		automaticPausedAt: null,
		delegateName: "Example Member",
	};

	it("returns null while a repository project's settings have not been confirmed yet", () => {
		expect(
			localSetupRouteFor({
				repositoryBacked: true,
				repositoryConfirmed: false,
				configured,
			}),
		).toBeNull();
	});

	it("offers the upload route for an upload project", () => {
		const route = localSetupRouteFor({
			repositoryBacked: false,
			repositoryConfirmed: false,
			configured: null,
		});
		expect(route).toEqual<LocalSetupRoute>({ kind: "upload" });
	});

	it("offers the repository route once a sync names a repository", () => {
		const route = localSetupRouteFor({
			repositoryBacked: true,
			repositoryConfirmed: true,
			configured,
		});
		expect(route).toEqual<LocalSetupRoute>({
			kind: "repository",
			provider: "GITHUB",
			repositoryLabel: "example-org/instructions",
			cloneUrl: "https://github.com/example-org/instructions.git",
			directory: "instructions",
			ref: "main",
			rootPath: "agents",
		});
	});

	it("falls back to the repository's own name when the URL has no usable segment", () => {
		const route = localSetupRouteFor({
			repositoryBacked: true,
			repositoryConfirmed: true,
			configured: {
				...configured,
				repositoryUrl: "https://github.com/",
			},
		});
		expect(route).toMatchObject({ directory: "instructions" });
	});

	it("normalises an empty, '.' or '/' rootPath to null", () => {
		for (const rootPath of ["", ".", "/", "  "]) {
			const route = localSetupRouteFor({
				repositoryBacked: true,
				repositoryConfirmed: true,
				configured: { ...configured, rootPath },
			});
			expect(route).toMatchObject({ rootPath: null });
		}
	});

	it("strips leading and trailing slashes from a real rootPath", () => {
		const route = localSetupRouteFor({
			repositoryBacked: true,
			repositoryConfirmed: true,
			configured: { ...configured, rootPath: "/agents/" },
		});
		expect(route).toMatchObject({ rootPath: "agents" });
	});

	it("returns null for a repository project with no configured sync", () => {
		expect(
			localSetupRouteFor({
				repositoryBacked: true,
				repositoryConfirmed: true,
				configured: null,
			}),
		).toBeNull();
	});

	it("returns null for a repository project whose sync carries no clone URL", () => {
		expect(
			localSetupRouteFor({
				repositoryBacked: true,
				repositoryConfirmed: true,
				configured: { ...configured, repositoryUrl: "" },
			}),
		).toBeNull();
	});

	it("offers the repository route for GITHUB, GITLAB and AZURE_DEVOPS", () => {
		for (const provider of ["GITHUB", "GITLAB", "AZURE_DEVOPS"]) {
			expect(
				localSetupRouteFor({
					repositoryBacked: true,
					repositoryConfirmed: true,
					configured: { ...configured, provider },
				}),
			).toMatchObject({ kind: "repository", provider });
		}
	});

	it("names an Azure DevOps repository by its organization and repository, with the clone URL it stored", () => {
		const route = localSetupRouteFor({
			repositoryBacked: true,
			repositoryConfirmed: true,
			configured: {
				...configured,
				provider: "AZURE_DEVOPS",
				repositoryOwner: "example-org",
				repositoryName: "rules",
				repositoryUrl:
					"https://dev.azure.com/example-org/platform/_git/rules",
			},
		});

		expect(route).toMatchObject({
			kind: "repository",
			provider: "AZURE_DEVOPS",
			repositoryLabel: "example-org/rules",
			cloneUrl: "https://dev.azure.com/example-org/platform/_git/rules",
			directory: "rules",
		});
	});

	it("returns null for a provider string this build does not recognise", () => {
		expect(
			localSetupRouteFor({
				repositoryBacked: true,
				repositoryConfirmed: true,
				configured: { ...configured, provider: "BITBUCKET" },
			}),
		).toBeNull();
	});

	it("offers the route when the derived directory starts with a dash", () => {
		const route = localSetupRouteFor({
			repositoryBacked: true,
			repositoryConfirmed: true,
			configured: {
				...configured,
				repositoryUrl: "https://github.com/example-org/-rules.git",
			},
		});
		// A leading `-` is not rejected here — the dialog's `--` terminators
		// are what make it safe to paste, not this check.
		expect(route).toMatchObject({ directory: "-rules" });
	});

	// `cloneDirectoryName` reads a URL's normalised `pathname`, so a literal
	// `.` or `..` path segment can never survive to become its own return
	// value — the platform `URL` parser removes dot segments before this
	// code ever sees them. The real source of an empty/`.`/`..` directory is
	// the defensive `repositoryName` FALLBACK (used only when the URL has no
	// usable segment at all, e.g. a bare host with nothing after it), so
	// these three hold `repositoryUrl` at that shape and vary `repositoryName`.
	it.each(["", ".", ".."])(
		"returns null when the repositoryName fallback is %j",
		(repositoryName) => {
			expect(
				localSetupRouteFor({
					repositoryBacked: true,
					repositoryConfirmed: true,
					configured: {
						...configured,
						repositoryUrl: "https://github.com/",
						repositoryName,
					},
				}),
			).toBeNull();
		},
	);

	it("returns null when rootPath is exactly '..'", () => {
		expect(
			localSetupRouteFor({
				repositoryBacked: true,
				repositoryConfirmed: true,
				configured: { ...configured, rootPath: ".." },
			}),
		).toBeNull();
	});

	it("returns null when rootPath contains a '..' segment", () => {
		expect(
			localSetupRouteFor({
				repositoryBacked: true,
				repositoryConfirmed: true,
				configured: { ...configured, rootPath: "agents/../etc" },
			}),
		).toBeNull();
	});
});

describe("syncRunProgress", () => {
	const open = (
		progress: SyncRunView["progress"],
		overrides: Partial<SyncRunView> = {},
	) =>
		({
			id: "sync_1:run_a",
			trigger: "MANUAL",
			startedAt: new Date(),
			finishedAt: null,
			status: null,
			error: null,
			note: null,
			commitSha: null,
			snapshotId: null,
			snapshotVersion: null,
			userName: null,
			fromCurrentConfiguration: true,
			progress,
			...overrides,
		}) satisfies SyncRunView;

	it("names the phases that carry no count without inventing one", () => {
		expect(
			syncRunProgress({
				latestRun: open({ phase: "FETCHING", done: null, total: null }),
			}),
		).toEqual({ kind: "fetching" });
		expect(
			syncRunProgress({
				latestRun: open({
					phase: "PREPARING",
					done: null,
					total: null,
				}),
			}),
		).toEqual({ kind: "preparing" });
	});

	it("reports the copy as files uploaded out of files to copy", () => {
		expect(
			syncRunProgress({
				latestRun: open({ phase: "COPYING", done: 3, total: 8 }),
			}),
		).toEqual({ kind: "copying", done: 3, total: 8 });
	});

	it("continues into the snapshot's own pass once it reports one", () => {
		expect(
			syncRunProgress({
				latestRun: open({ phase: "COPYING", done: 8, total: 8 }),
				inFlightSnapshot: {
					status: "VALIDATING",
					version: 5,
					scanPending: false,
					progress: { phase: "SAVING", done: 4, total: 8 },
				},
			}),
		).toEqual({ kind: "checking", phase: "SAVING", done: 4, total: 8 });
	});

	it("stays on the run's own phase while the snapshot has reported nothing", () => {
		expect(
			syncRunProgress({
				latestRun: open({ phase: "COPYING", done: 8, total: 8 }),
				inFlightSnapshot: {
					status: "RECEIVING",
					version: 5,
					scanPending: false,
					progress: null,
				},
			}),
		).toEqual({ kind: "copying", done: 8, total: 8 });
	});

	it("says nothing for a finished run, or for one that has reported nothing", () => {
		expect(
			syncRunProgress({
				latestRun: open(
					{ phase: "COPYING", done: 8, total: 8 },
					{ finishedAt: new Date() },
				),
			}),
		).toBeNull();
		expect(syncRunProgress({ latestRun: open(null) })).toBeNull();
		expect(syncRunProgress({ latestRun: null })).toBeNull();
	});

	it("never reports a copy count that does not add up", () => {
		expect(
			syncRunProgress({
				latestRun: open({ phase: "COPYING", done: 9, total: 8 }),
			}),
		).toEqual({ kind: "preparing" });
	});
});

describe("repositorySyncOwnsSnapshotProgress", () => {
	it("uses the in-flight version while the run receipt has not recorded its snapshot id", () => {
		const state = {
			...CONFIGURED,
			running: true,
			latestRun: run({
				finishedAt: null,
				status: null,
				snapshotId: null,
				snapshotVersion: 8,
			}),
			inFlightSnapshot: {
				status: "VALIDATING",
				version: 8,
				scanPending: false,
				progress: { phase: "SAVING" as const, done: 3, total: 8 },
			},
		};

		expect(
			repositorySyncOwnsSnapshotProgress(state, {
				id: "snap_8",
				version: 8,
			}),
		).toBe(true);
		expect(
			repositorySyncOwnsSnapshotProgress(state, {
				id: "snap_9",
				version: 9,
			}),
		).toBe(false);
	});

	it("does not replace a recorded snapshot identity with a coincident in-flight version", () => {
		expect(
			repositorySyncOwnsSnapshotProgress(
				{
					...CONFIGURED,
					running: true,
					latestRun: run({
						finishedAt: null,
						snapshotId: "snap_old",
					}),
					inFlightSnapshot: {
						status: "VALIDATING",
						version: 8,
						scanPending: false,
						progress: { phase: "SAVING", done: 3, total: 8 },
					},
				},
				{ id: "snap_new", version: 8 },
			),
		).toBe(false);
	});

	it("does not take ownership after the matching run has finished", () => {
		expect(
			repositorySyncOwnsSnapshotProgress(
				{
					...CONFIGURED,
					running: true,
					latestRun: run({ finishedAt: new Date() }),
				},
				{ id: "snap_1", version: 4 },
			),
		).toBe(false);
	});
});
