/**
 * The repository import writes the project's fields under the project row
 * lock (Fizzy #2188).
 *
 * The apply step reads `description`, `goals`, `techStack` and `features`,
 * unions what the import found into them and writes them back. Without a lock,
 * a write that commits between that read and the update is undone by it. The
 * read and the update now share one transaction that first takes the bare row
 * lock, so a concurrent writer either finishes before the read or waits until
 * the import's write commits.
 *
 * The database is a fake that records every call in order and applies a
 * transaction's writes only when its callback resolves, so "writes nothing"
 * means what it says. The lock helper and the lock-timeout recognition run for
 * real against it. A gated real-Postgres case at the bottom proves the lock
 * against the database itself.
 */

import { randomUUID } from "node:crypto";
import type { ProjectImportAppliedCounts } from "@repo/database";
import { ApplicationFailure } from "@temporalio/common";
import { MockActivityEnvironment } from "@temporalio/testing";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

type Row = {
	description: string | null;
	goals: string | null;
	techStack: string[];
	features: string[];
	status: string;
	deletedAt: Date | null;
};

const h = vi.hoisted(() => ({
	/** The project row as the fake database holds it, or null when absent. */
	row: null as Row | null,
	/** Every database call and every outside call, in order. */
	log: [] as string[],
	/** Raw SQL text each `$queryRaw` / `$executeRaw` received. */
	sql: [] as string[],
	/** Options each `$transaction` was opened with. */
	transactionOptions: [] as unknown[],
	/** Lock attempts that fail with 55P03 before one succeeds. */
	lockFailures: 0,
	/** Runs right after a lock attempt fails, before the next one. */
	betweenAttempts: undefined as (() => void) | undefined,
	updates: [] as unknown[],
	/** The `select` each project read asked for. */
	selects: [] as unknown[],
	/** The import run's stored findings, as the field transaction reads them. */
	runFindings: null as Record<string, unknown> | null,
	getProjectImportRun: vi.fn(),
	updateProjectImportRun: vi.fn(),
	updateProjectImportStep: vi.fn(),
	recordAudit: vi.fn(),
	resolveFreshRepoToken: vi.fn(),
	getTemporalClient: vi.fn(),
	access: vi.fn(),
	canEdit: vi.fn(),
	canCreate: vi.fn(),
	upsertSync: vi.fn(),
	getSync: vi.fn(async (): Promise<unknown> => null),
}));

const fakeDb = vi.hoisted(() => {
	function lockTimeoutError(): Error {
		// The shape the Postgres driver adapter gives a raw query that ran out
		// of `lock_timeout` (as in packages/database/__tests__/advisor-tool-results-read.test.ts).
		return Object.assign(
			new Error(
				"Raw query failed. Code: `55P03`. Message: `canceling statement due to lock timeout`",
			),
			{
				name: "PrismaClientKnownRequestError",
				code: "P2010",
				meta: {
					driverAdapterError: {
						name: "DriverAdapterError",
						cause: {
							code: "55P03",
							originalCode: "55P03",
							kind: "postgres",
							message: "canceling statement due to lock timeout",
						},
					},
				},
			},
		);
	}

	function pick(row: Row) {
		return {
			description: row.description,
			goals: row.goals,
			techStack: [...row.techStack],
			features: [...row.features],
		};
	}

	function projectDelegate(prefix: string, pending?: Partial<Row>[]) {
		return {
			findUnique: vi.fn(async (args: { select: unknown }) => {
				h.log.push(`${prefix}.project.findUnique`);
				h.selects.push(args.select);
				return h.row ? pick(h.row) : null;
			}),
			update: vi.fn(async (args: { data: Partial<Row> }) => {
				h.log.push(`${prefix}.project.update`);
				h.updates.push(args.data);
				if (pending) {
					pending.push(args.data);
				} else if (h.row) {
					Object.assign(h.row, args.data);
				}
				return {};
			}),
		};
	}

	function sqlText(strings: TemplateStringsArray | string): string {
		return typeof strings === "string" ? strings : strings.join("?");
	}

	return {
		project: projectDelegate("db"),
		$transaction: vi.fn(
			async (
				fn: (tx: unknown) => Promise<unknown>,
				options?: unknown,
			): Promise<unknown> => {
				h.log.push("tx.begin");
				h.transactionOptions.push(options);
				const pending: Partial<Row>[] = [];
				const runWrites: Record<string, unknown>[] = [];
				const tx = {
					$executeRaw: vi.fn(
						async (strings: TemplateStringsArray) => {
							h.sql.push(sqlText(strings));
							h.log.push("tx.executeRaw");
							return 0;
						},
					),
					$queryRaw: vi.fn(
						async (
							strings: TemplateStringsArray,
							...values: unknown[]
						) => {
							const text = sqlText(strings);
							h.sql.push(text);
							if (/FOR NO KEY UPDATE/.test(text)) {
								h.log.push(`tx.lock:${String(values[0])}`);
								if (h.lockFailures > 0) {
									h.lockFailures -= 1;
									throw lockTimeoutError();
								}
								return h.row ? [{ id: values[0] }] : [];
							}
							h.log.push("tx.queryRaw");
							return [];
						},
					),
					project: projectDelegate("tx", pending),
					projectImportRun: {
						findFirst: vi.fn(async () => {
							h.log.push("tx.projectImportRun.findFirst");
							return h.runFindings
								? { findings: structuredClone(h.runFindings) }
								: null;
						}),
						updateMany: vi.fn(
							async (args: {
								data: { findings: Record<string, unknown> };
							}) => {
								h.log.push("tx.projectImportRun.updateMany");
								runWrites.push(args.data.findings);
								return { count: 1 };
							},
						),
					},
				};
				try {
					const result = await fn(tx);
					for (const data of pending) {
						if (h.row) {
							Object.assign(h.row, data);
						}
					}
					for (const written of runWrites) {
						h.runFindings = written;
					}
					h.log.push("tx.commit");
					return result;
				} catch (error) {
					h.log.push("tx.rollback");
					h.betweenAttempts?.();
					throw error;
				}
			},
		),
		projectContext: { findMany: vi.fn(async () => []) },
		architectureDecision: { findMany: vi.fn(async () => []) },
		pendingBacklogProposal: {
			findMany: vi.fn(async () => []),
			updateMany: vi.fn(),
		},
		user: { findUnique: vi.fn(async () => null) },
	};
});

const PROJECT_SELECT = {
	description: true,
	goals: true,
	techStack: true,
	features: true,
};

vi.mock("@repo/database", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@repo/database")>();
	return {
		...actual,
		db: fakeDb,
		getProjectImportRun: h.getProjectImportRun,
		updateProjectImportRun: h.updateProjectImportRun,
		updateProjectImportStep: h.updateProjectImportStep,
		recordAudit: h.recordAudit,
		getProjectRepoIntegration: vi.fn(async () => {
			h.log.push("outside.getProjectRepoIntegration");
			return {
				id: "integration-1",
				provider: "GITHUB",
				repositoryUrl: "https://example.com/example-org/example-repo",
				repositoryOwner: "example-org",
				repositoryName: "example-repo",
				azureOrganization: null,
				defaultBranch: "main",
			};
		}),
		getContextRepositorySync: h.getSync,
		getProjectAccessContext: h.access,
		canEditProject: h.canEdit,
		canCreateProjectContexts: h.canCreate,
		upsertContextRepositorySync: h.upsertSync,
	};
});

vi.mock("@repo/integrations", () => ({
	resolveFreshRepoToken: h.resolveFreshRepoToken,
}));

vi.mock("@repo/ai", () => ({
	generateText: vi.fn(),
	getAIModelWithMetadata: vi.fn(),
}));

vi.mock("@repo/rag/lib/knowledge/embed", () => ({
	embedKnowledgeEntry: vi.fn(),
}));

vi.mock("../src/client", () => ({
	getTemporalClient: h.getTemporalClient,
}));

vi.mock("../src/activities/project-document-generation", () => ({
	createImportedDocument: vi.fn(),
}));

import { applyProjectImportActivity } from "../src/activities/project-import";

const PROJECT_ID = "project-import-lock-1";

const findings = {
	repository: {
		provider: "GITHUB",
		url: "https://example.com/example-org/example-repo",
		name: "example-org/example-repo",
		branch: "main",
	},
	profile: {
		fileCount: 1,
		documentCount: 0,
		codeFileCount: 1,
		kind: "application",
		languages: [],
		topFolders: [],
	},
	stack: [
		{ name: "React", category: "frontend", evidence: [] },
		{ name: "Postgres", category: "database", evidence: [] },
	],
	summary: {
		description: "An example service for example-org.",
		goals: "Ship the example.",
		features: ["Sign in", "Reports"],
		generated: true,
	},
	documents: [],
	unreadDocumentCount: 0,
	aiFileCount: 0,
	contextSyncConfigured: false,
	instructionsRepository: null,
};

const allFields = {
	description: true,
	goals: true,
	techStack: true,
	features: true,
};

function input(
	projectFields: typeof allFields = allFields,
): Parameters<typeof applyProjectImportActivity>[0] {
	return {
		runId: "run-1",
		projectId: PROJECT_ID,
		organizationId: "org-example",
		userId: "user-example",
		selection: { projectFields, documents: [] },
	};
}

function apply(
	projectFields?: typeof allFields,
): Promise<ProjectImportAppliedCounts> {
	return new MockActivityEnvironment().run(
		applyProjectImportActivity,
		input(projectFields),
	) as Promise<ProjectImportAppliedCounts>;
}

function baseRow(overrides: Partial<Row> = {}): Row {
	return {
		description: "Old description",
		goals: null,
		techStack: ["TypeScript", "React"],
		features: ["Sign in"],
		status: "ACTIVE",
		deletedAt: null,
		...overrides,
	};
}

/** Today's union, written out by hand: existing entries first, new ones after, no duplicates. */
const UNION_OF_BASE = {
	description: "An example service for example-org.",
	goals: "Ship the example.",
	techStack: ["TypeScript", "React", "Postgres"],
	features: ["Sign in", "Reports"],
};

function locked() {
	const begin = h.log.indexOf("tx.begin");
	const commit = h.log.indexOf("tx.commit", begin);
	return h.log.slice(begin, commit + 1);
}

beforeEach(() => {
	h.row = baseRow();
	h.log = [];
	h.sql = [];
	h.transactionOptions = [];
	h.updates = [];
	h.selects = [];
	h.runFindings = structuredClone(findings);
	h.lockFailures = 0;
	h.betweenAttempts = undefined;
	vi.clearAllMocks();
	h.getProjectImportRun.mockResolvedValue({
		id: "run-1",
		repositoryIntegrationId: "integration-1",
		findings,
	});
	h.updateProjectImportRun.mockResolvedValue(undefined);
	h.updateProjectImportStep.mockResolvedValue(undefined);
	h.resolveFreshRepoToken.mockImplementation(async () => {
		h.log.push("outside.resolveFreshRepoToken");
		return { token: "example-token" };
	});
	h.getTemporalClient.mockImplementation(async () => {
		h.log.push("outside.getTemporalClient");
		return { workflow: { start: vi.fn() } };
	});
});

describe("repository context enrollment", () => {
	const contextInput = (automatic?: boolean) => {
		const args = input();
		args.selection.automaticContextSync = automatic;
		args.selection.documents = [
			{ path: "guide.md", destination: "context" },
		];
		return args;
	};
	beforeEach(() => {
		h.access.mockResolvedValue({ organizationId: "org-example" });
		h.canEdit.mockResolvedValue(true);
		h.canCreate.mockResolvedValue(true);
		h.upsertSync.mockImplementation(async (args) => ({
			status: "configured",
			sync: { generation: 1, automatic: !!args.automatic },
		}));
		h.getProjectImportRun.mockResolvedValue({
			id: "run-1",
			repositoryIntegrationId: "integration-1",
			userId: "user-example",
			organizationId: "org-example",
			findings: {
				...findings,
				canStartContextSync: true,
				documents: [{ path: "guide.md", destination: "context" }],
			},
		});
	});
	it.each([true, false, undefined])(
		"keeps the reviewed schedule for automatic=%s",
		async (automatic) => {
			const start = vi.fn();
			h.getTemporalClient.mockResolvedValue({ workflow: { start } });
			await new MockActivityEnvironment().run(
				applyProjectImportActivity,
				contextInput(automatic),
			);
			expect(h.upsertSync).toHaveBeenCalledOnce();
			expect(h.upsertSync.mock.calls[0]?.[0]).toMatchObject({
				importBase: null,
				paths: ["guide.md"],
				organizationId: "org-example",
			});
			expect(h.upsertSync.mock.calls[0]?.[0].automatic).toBe(
				automatic || undefined,
			);
			expect(start).toHaveBeenCalledWith(
				"projectContextRepositorySyncWorkflow",
				expect.anything(),
			);
			expect(h.recordAudit).toHaveBeenCalledWith(
				expect.objectContaining({
					action: "project.context.repository_sync_configured",
					metadata: expect.objectContaining({
						automatic: !!automatic,
					}),
				}),
			);
		},
	);
	it.each(["tenant", "actor", "invisible", "editor", "creator"])(
		"rejects lost access before touching the repository (%s)",
		async (reason) => {
			const args = contextInput(true);
			if (reason === "tenant") {
				h.access.mockResolvedValue({ organizationId: "another-org" });
			}
			if (reason === "actor") {
				args.userId = "another-user";
			}
			if (reason === "invisible") {
				h.access.mockResolvedValue(null);
			}
			if (reason === "editor") {
				h.canEdit.mockResolvedValue(false);
			}
			if (reason === "creator") {
				h.canCreate.mockResolvedValue(false);
			}
			await expect(
				new MockActivityEnvironment().run(
					applyProjectImportActivity,
					args,
				),
			).rejects.toThrow(/no longer authorized/);
			expect(h.resolveFreshRepoToken).not.toHaveBeenCalled();
			expect(h.upsertSync).not.toHaveBeenCalled();
		},
	);
	it.each([true, false, undefined])(
		"never merges into a sync added after review (%s)",
		async (automatic) => {
			h.getSync.mockResolvedValueOnce({
				id: "new-sync",
				generation: 1,
				repositoryIntegrationId: "integration-1",
				paths: ["notes.md"],
				automatic: true,
			});
			const counts = await new MockActivityEnvironment().run(
				applyProjectImportActivity,
				contextInput(automatic),
			);
			expect(counts).toMatchObject({
				contextSynced: false,
				contextSyncFailed: true,
				failed: 1,
			});
			expect(h.upsertSync).not.toHaveBeenCalled();
		},
	);
	it.each([false, undefined])(
		"checks context permission before reading files for manual imports (%s)",
		async (automatic) => {
			h.canCreate.mockResolvedValue(false);
			await expect(
				new MockActivityEnvironment().run(
					applyProjectImportActivity,
					contextInput(automatic),
				),
			).rejects.toThrow(/no longer authorized/);
			expect(h.resolveFreshRepoToken).not.toHaveBeenCalled();
		},
	);
	it.each(["paths", "exclusions"])(
		"does not truncate reviewed %s at the sync limits",
		async (kind) => {
			const config = { id: "sync", generation: 3 };
			h.getSync.mockResolvedValueOnce({
				...config,
				repositoryIntegrationId: "integration-1",
				paths:
					kind === "paths"
						? Array.from({ length: 200 }, (_, i) => `file-${i}.md`)
						: ["notes"],
				excludedPaths:
					kind === "exclusions"
						? Array.from({ length: 400 }, (_, i) => `notes/${i}.md`)
						: [],
			});
			const selected = ["docs/a.md", "docs/b.md", "docs/c.md"];
			h.getProjectImportRun.mockResolvedValueOnce({
				id: "run-1",
				repositoryIntegrationId: "integration-1",
				userId: "user-example",
				organizationId: "org-example",
				findings: {
					...findings,
					canStartContextSync: false,
					contextSyncBase: config,
					documents: [...selected, "docs/private.md"].map((path) => ({
						path,
						destination: "context",
					})),
				},
			});
			const args = contextInput();
			args.selection.documents = selected.map((path) => ({
				path,
				destination: "context",
			}));
			const counts = await new MockActivityEnvironment().run(
				applyProjectImportActivity,
				args,
			);
			expect(counts).toMatchObject({
				contextSyncFailed: true,
				contextSynced: false,
			});
			expect(h.upsertSync).not.toHaveBeenCalled();
		},
	);
	it("rechecks context permission after preparing the import", async () => {
		h.canCreate.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
		await new MockActivityEnvironment().run(
			applyProjectImportActivity,
			contextInput(true),
		);
		expect(h.upsertSync).not.toHaveBeenCalled();
		expect(h.canCreate).toHaveBeenCalledTimes(2);
	});
});

describe("applyProjectImportActivity project fields (Fizzy #2188)", () => {
	it("writes today's union of the project fields when nothing contends", async () => {
		const counts = await apply();

		expect(counts.projectFields).toBe(true);
		expect(h.updates).toEqual([UNION_OF_BASE]);
		expect(h.row).toMatchObject(UNION_OF_BASE);
		expect(h.selects).toEqual([PROJECT_SELECT]);
	});

	it("keeps goals already written and writes only the kept fields", async () => {
		h.row = baseRow({ goals: "Existing goal" });

		const counts = await apply({
			description: false,
			goals: true,
			techStack: true,
			features: false,
		});

		expect(counts.projectFields).toBe(true);
		expect(h.updates).toEqual([
			{ techStack: ["TypeScript", "React", "Postgres"] },
		]);
		expect(h.row?.goals).toBe("Existing goal");
	});

	it("writes nothing and reports no field change when nothing is kept", async () => {
		const counts = await apply({
			description: false,
			goals: false,
			techStack: false,
			features: false,
		});

		expect(counts.projectFields).toBe(false);
		expect(h.updates).toEqual([]);
	});

	it("reads and updates inside one transaction that first locks the project row", async () => {
		await apply();

		const span = locked();
		expect(span[0]).toBe("tx.begin");
		const lockAt = span.indexOf(`tx.lock:${PROJECT_ID}`);
		expect(lockAt).toBeGreaterThan(0);
		expect(span.indexOf("tx.project.findUnique")).toBeGreaterThan(lockAt);
		expect(span.indexOf("tx.project.update")).toBeGreaterThan(
			span.indexOf("tx.project.findUnique"),
		);
		expect(span.at(-1)).toBe("tx.commit");
		// Nothing reaches the project row outside the transaction.
		expect(h.log).not.toContain("db.project.findUnique");
		expect(h.log).not.toContain("db.project.update");
		// No repository, credential or Temporal call while the lock is held.
		expect(span.filter((entry) => entry.startsWith("outside."))).toEqual(
			[],
		);
		// The bare row lock, at no-key-update strength, on the mapped table.
		const lockSql = h.sql.find((text) => /FOR NO KEY UPDATE/.test(text));
		expect(lockSql).toBe(
			'SELECT id FROM "project" WHERE id = ? FOR NO KEY UPDATE',
		);
		// The wait is bounded before the lock is asked for.
		const boundAt = span.indexOf("tx.executeRaw");
		expect(boundAt).toBeGreaterThan(0);
		expect(boundAt).toBeLessThan(lockAt);
		expect(h.sql.some((text) => text.includes("lock_timeout"))).toBe(true);
		expect(h.transactionOptions[0]).toMatchObject({
			timeout: expect.any(Number),
			maxWait: expect.any(Number),
		});
	});

	it("retries locally when the lock is held, then applies over the write that held it", async () => {
		h.lockFailures = 1;
		// The writer holding the lock commits while the import waits.
		h.betweenAttempts = () => {
			if (h.row && !h.row.techStack.includes("Go")) {
				h.row.techStack = [...h.row.techStack, "Go"];
			}
		};

		const counts = await apply();

		expect(counts.projectFields).toBe(true);
		expect(
			h.log.filter((entry) => entry === `tx.lock:${PROJECT_ID}`),
		).toHaveLength(2);
		expect(h.updates).toEqual([
			{
				...UNION_OF_BASE,
				techStack: ["TypeScript", "React", "Go", "Postgres"],
			},
		]);
	});

	it("throws a retryable error and writes nothing when the lock is never obtained", async () => {
		h.lockFailures = 100;

		const error = await apply().then(
			() => null,
			(caught: unknown) => caught,
		);

		expect(error).toBeInstanceOf(ApplicationFailure);
		expect((error as ApplicationFailure).nonRetryable).toBe(false);
		expect(h.updates).toEqual([]);
		expect(h.row).toEqual(baseRow());
		expect(
			h.log.filter((entry) => entry === `tx.lock:${PROJECT_ID}`).length,
		).toBeGreaterThan(1);
		// The later steps never ran: no document lookup, no Temporal client.
		expect(h.log).not.toContain("outside.getTemporalClient");
		expect(h.recordAudit).not.toHaveBeenCalled();
	});

	it("rethrows any other database error without retrying it", async () => {
		fakeDb.$transaction.mockImplementationOnce(async () => {
			h.log.push("tx.begin");
			throw new Error("connection reset");
		});

		await expect(apply()).rejects.toThrow("connection reset");
		expect(h.log.filter((entry) => entry === "tx.begin")).toHaveLength(1);
		expect(h.updates).toEqual([]);
	});

	it.each([
		["a draft project", { status: "DRAFT" }],
		["an archived project", { status: "ARCHIVED" }],
		["a trashed project", { deletedAt: new Date("2026-01-01T00:00:00Z") }],
	])("still writes the fields of %s", async (_label, overrides) => {
		h.row = baseRow(overrides);

		const counts = await apply();

		expect(counts.projectFields).toBe(true);
		expect(h.updates).toEqual([UNION_OF_BASE]);
	});

	it("writes nothing for a project row that is gone", async () => {
		h.row = null;

		const counts = await apply();

		expect(counts.projectFields).toBe(false);
		expect(h.updates).toEqual([]);
	});

	it("marks the run in the transaction that writes the fields", async () => {
		await apply();

		const span = locked();
		const markAt = span.indexOf("tx.projectImportRun.updateMany");
		expect(markAt).toBeGreaterThan(span.indexOf("tx.project.update"));
		expect(span.at(-1)).toBe("tx.commit");
		expect(h.runFindings).toMatchObject({ projectFieldsWritten: true });
	});

	it("does not write the fields again when Temporal retries the apply, so an edit made in between stands", async () => {
		await apply();
		// Between the attempts someone removes an imported entry and edits the
		// description; then a later step fails and Temporal retries the apply.
		if (h.row) {
			h.row.techStack = ["TypeScript", "React"];
			h.row.description = "Edited by hand";
		}
		h.updates = [];
		h.getProjectImportRun.mockResolvedValue({
			id: "run-1",
			repositoryIntegrationId: "integration-1",
			findings: structuredClone(h.runFindings),
		});

		const counts = await apply();

		expect(counts.projectFields).toBe(true);
		expect(h.updates).toEqual([]);
		expect(h.row).toMatchObject({
			techStack: ["TypeScript", "React"],
			description: "Edited by hand",
		});
	});
});

// ---------------------------------------------------------------------------
// Real Postgres: a write committed while the import waits is preserved.
// ---------------------------------------------------------------------------

const RUN_DB = process.env.RUN_DB_INTEGRATION === "1";

describe.skipIf(!RUN_DB)(
	"applyProjectImportActivity under a real project row lock (Fizzy #2188)",
	() => {
		const created: { orgId?: string; userId?: string; projectId?: string } =
			{};

		afterAll(async () => {
			const { db } =
				await vi.importActual<typeof import("@repo/database")>(
					"@repo/database",
				);
			if (created.projectId) {
				await db.project.deleteMany({
					where: { id: created.projectId },
				});
			}
			if (created.orgId) {
				await db.organization.deleteMany({
					where: { id: created.orgId },
				});
			}
			if (created.userId) {
				await db.user.deleteMany({ where: { id: created.userId } });
			}
		});

		it("keeps a tech stack entry another writer commits while the import waits for the lock", async () => {
			const { db, lockProjectRowBare } =
				await vi.importActual<typeof import("@repo/database")>(
					"@repo/database",
				);
			const suffix = randomUUID();
			const user = await db.user.create({
				data: {
					id: `user-${suffix}`,
					name: "Example Dev",
					// `User.createdAt` / `updatedAt` carry no Prisma default.
					email: `dev-${suffix}@example.com`,
					emailVerified: true,
					createdAt: new Date(),
					updatedAt: new Date(),
				},
			});
			created.userId = user.id;
			const org = await db.organization.create({
				data: {
					id: `org-${suffix}`,
					name: "Example Org",
					slug: `example-org-${suffix}`,
					createdAt: new Date(),
				},
			});
			created.orgId = org.id;
			const project = await db.project.create({
				data: {
					name: "Example project",
					userId: user.id,
					organizationId: org.id,
					status: "ACTIVE",
					techStack: ["TypeScript", "React"],
					features: ["Sign in"],
				},
			});
			created.projectId = project.id;

			// The real database stands in for the fake for this case.
			const real = db as unknown as typeof fakeDb;
			const saved = {
				project: fakeDb.project,
				$transaction: fakeDb.$transaction,
			};
			fakeDb.project = real.project;
			fakeDb.$transaction = real.$transaction.bind(
				db,
			) as unknown as typeof fakeDb.$transaction;
			try {
				let release: () => void = () => {};
				const held = new Promise<void>((resolve) => {
					release = resolve;
				});
				let lockTaken: () => void = () => {};
				const taken = new Promise<void>((resolve) => {
					lockTaken = resolve;
				});
				// Another writer holds the row lock and adds an entry.
				const writer = db.$transaction(
					async (tx) => {
						await lockProjectRowBare(tx, project.id);
						lockTaken();
						await held;
						await tx.project.update({
							where: { id: project.id },
							data: { techStack: ["TypeScript", "React", "Go"] },
						});
					},
					{ timeout: 20_000 },
				);
				await taken;
				const importing = new MockActivityEnvironment().run(
					applyProjectImportActivity,
					{ ...input(), projectId: project.id },
				);
				await new Promise((resolve) => setTimeout(resolve, 500));
				release();
				await writer;
				await importing;

				const after = await db.project.findUniqueOrThrow({
					where: { id: project.id },
					select: { techStack: true },
				});
				expect(after.techStack).toEqual([
					"TypeScript",
					"React",
					"Go",
					"Postgres",
				]);
			} finally {
				fakeDb.project = saved.project;
				fakeDb.$transaction = saved.$transaction;
			}
		}, 60_000);

		it("keeps an Overview item written while the import waits for the lock: a hand add stands in for the accept until the decide command exists (Fizzy #2188)", async () => {
			const {
				db,
				lockProjectRowBare,
				addOverviewItem,
				withOverviewProjectLock,
			} =
				await vi.importActual<typeof import("@repo/database")>(
					"@repo/database",
				);
			const suffix = randomUUID();
			const user = await db.user.create({
				data: {
					id: `user-${suffix}`,
					name: "Example Dev",
					email: `dev-${suffix}@example.com`,
					emailVerified: true,
					createdAt: new Date(),
					updatedAt: new Date(),
				},
			});
			const org = await db.organization.create({
				data: {
					id: `org-${suffix}`,
					name: "Example Org",
					slug: `example-org-${suffix}`,
					createdAt: new Date(),
				},
			});
			const project = await db.project.create({
				data: {
					name: "Example project",
					userId: user.id,
					organizationId: org.id,
					status: "ACTIVE",
					techStack: ["TypeScript", "React"],
					features: ["Sign in"],
				},
			});

			const real = db as unknown as typeof fakeDb;
			const saved = {
				project: fakeDb.project,
				$transaction: fakeDb.$transaction,
			};
			fakeDb.project = real.project;
			fakeDb.$transaction = real.$transaction.bind(
				db,
			) as unknown as typeof fakeDb.$transaction;
			try {
				let release: () => void = () => {};
				const held = new Promise<void>((resolve) => {
					release = resolve;
				});
				let lockTaken: () => void = () => {};
				const taken = new Promise<void>((resolve) => {
					lockTaken = resolve;
				});
				const pause = () =>
					new Promise((resolve) => setTimeout(resolve, 400));
				// A third party holds the row so both writers queue on it.
				const holder = db.$transaction(
					async (tx) => {
						await lockProjectRowBare(tx, project.id);
						lockTaken();
						await held;
					},
					{ timeout: 20_000 },
				);
				await taken;
				// The item write queues first, then the import. The import must
				// read only after the item write commits, or its union would
				// write back the stack it read before the item existed.
				const accepting = addOverviewItem({
					projectId: project.id,
					section: "techStack",
					label: "Go",
				});
				await pause();
				const importing = new MockActivityEnvironment().run(
					applyProjectImportActivity,
					{ ...input(), projectId: project.id },
				);
				await pause();
				release();
				await holder;
				const accepted = await accepting;
				await importing;
				expect(accepted.status).toBe("ok");

				// The next sync reconciles the import's column write with the items.
				expect(
					await withOverviewProjectLock(project.id, async () => ({
						status: "ok" as const,
					})),
				).toEqual({ status: "ok" });
				const after = await db.project.findUniqueOrThrow({
					where: { id: project.id },
					select: { techStack: true },
				});
				expect([...after.techStack].sort()).toEqual([
					"Go",
					"Postgres",
					"React",
					"TypeScript",
				]);
				const items = await db.projectOverviewItem.findMany({
					where: { projectId: project.id, section: "techStack" },
					orderBy: { position: "asc" },
				});
				expect(items.map((item) => item.label)).toEqual(
					after.techStack,
				);
				const go = items.find((item) => item.label === "Go");
				expect(go).toMatchObject({
					origin: "PERSON",
					organizationId: org.id,
				});
			} finally {
				fakeDb.project = saved.project;
				fakeDb.$transaction = saved.$transaction;
				await db.project.deleteMany({ where: { id: project.id } });
				await db.organization.deleteMany({ where: { id: org.id } });
				await db.user.deleteMany({ where: { id: user.id } });
			}
		}, 60_000);
	},
);
