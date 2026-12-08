import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
	project: { findUnique: vi.fn() },
	projectDocument: {
		findFirst: vi.fn(),
		create: vi.fn(),
		updateMany: vi.fn(),
	},
	projectCodeIndex: { findFirst: vi.fn() },
	projectRepositoryIntegration: { count: vi.fn() },
	projectRagSettings: { findUnique: vi.fn() },
	prototypeRun: { updateMany: vi.fn(), findFirst: vi.fn() },
	$transaction: vi.fn(),
}));

vi.mock("../prisma/client", () => ({ db }));
const hasProjectAccess = vi.hoisted(() => vi.fn());
vi.mock("../prisma/queries/projects/projects", () => ({ hasProjectAccess }));

import {
	cancelPrototypeRun,
	ensurePrototypeDesignDocument,
	failStalePrototypeRun,
	getPrototypeOriginForViewer,
	getPrototypeStyleSignals,
} from "../prisma/queries/projects/prototype-runs";

describe("getPrototypeStyleSignals (Fizzy #2611)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		db.project.findUnique.mockResolvedValue({ usesFabricUiKit: false });
		db.projectDocument.findFirst.mockResolvedValue(null);
		db.projectCodeIndex.findFirst.mockResolvedValue(null);
		db.projectRepositoryIntegration.count.mockResolvedValue(0);
		db.projectRagSettings.findUnique.mockResolvedValue({
			codeSearchMode: "RAG",
		});
	});

	it("reads the latest usable DESIGN_SYSTEM document, counting a re-run that still has content", async () => {
		db.projectDocument.findFirst.mockResolvedValue({
			id: "doc-1",
			content: "# Design",
		});

		const signals = await getPrototypeStyleSignals("project-1");

		expect(signals.designDoc).toEqual({
			id: "doc-1",
			markdown: "# Design",
		});
		expect(db.projectDocument.findFirst).toHaveBeenCalledWith({
			where: {
				projectId: "project-1",
				type: "DESIGN_SYSTEM",
				isActive: true,
				OR: [
					{ status: { in: ["COMPLETE", "REVIEW"] } },
					{
						status: { in: ["QUEUED", "GENERATING", "FAILED"] },
						content: { not: "" },
					},
				],
			},
			orderBy: { updatedAt: "desc" },
			select: { id: true, content: true },
		});
	});

	it("needs both a completed full index and an ACTIVE repository", async () => {
		db.projectCodeIndex.findFirst.mockResolvedValue({ id: "index-1" });
		expect((await getPrototypeStyleSignals("project-1")).repoIndexed).toBe(
			false,
		);

		db.projectRepositoryIntegration.count.mockResolvedValue(1);
		expect((await getPrototypeStyleSignals("project-1")).repoIndexed).toBe(
			true,
		);
		expect(db.projectCodeIndex.findFirst).toHaveBeenCalledWith({
			where: { projectId: "project-1", lastFullIndexAt: { not: null } },
			select: { id: true },
		});
		expect(db.projectRepositoryIntegration.count).toHaveBeenCalledWith({
			where: { projectId: "project-1", status: "ACTIVE" },
		});
	});

	it("does not count a generation that failed before writing anything as a document", async () => {
		await getPrototypeStyleSignals("project-1");

		expect(db.projectDocument.findFirst).toHaveBeenCalledWith({
			where: {
				projectId: "project-1",
				type: "DESIGN_SYSTEM",
				isActive: true,
				NOT: { status: "FAILED", content: "" },
			},
			select: { id: true },
		});
	});

	it("tells a project with no design document from one that has or is generating one", async () => {
		expect(
			(await getPrototypeStyleSignals("project-1")).designDocPresence,
		).toBe("none");

		db.projectDocument.findFirst
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce({ id: "doc-failed" })
			.mockResolvedValueOnce(null);
		expect(
			(await getPrototypeStyleSignals("project-1")).designDocPresence,
		).toBe("exists");

		db.projectDocument.findFirst
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce({ id: "doc-running" })
			.mockResolvedValueOnce({ id: "doc-running" });
		expect(
			(await getPrototypeStyleSignals("project-1")).designDocPresence,
		).toBe("generating");
		expect(db.projectDocument.findFirst).toHaveBeenCalledWith({
			where: {
				projectId: "project-1",
				type: "DESIGN_SYSTEM",
				isActive: true,
				status: { in: ["QUEUED", "GENERATING"] },
			},
			select: { id: true },
		});
	});

	it("counts the index only while the project searches code through it (RAG)", async () => {
		db.projectCodeIndex.findFirst.mockResolvedValue({ id: "index-1" });
		db.projectRepositoryIntegration.count.mockResolvedValue(1);

		db.projectRagSettings.findUnique.mockResolvedValue({
			codeSearchMode: "CODE_SEARCH",
		});
		expect((await getPrototypeStyleSignals("project-1")).repoIndexed).toBe(
			false,
		);

		db.projectRagSettings.findUnique.mockResolvedValue(null);
		expect((await getPrototypeStyleSignals("project-1")).repoIndexed).toBe(
			false,
		);

		db.projectRagSettings.findUnique.mockResolvedValue({
			codeSearchMode: "RAG",
		});
		expect((await getPrototypeStyleSignals("project-1")).repoIndexed).toBe(
			true,
		);
		expect(db.projectRagSettings.findUnique).toHaveBeenCalledWith({
			where: { projectId: "project-1" },
			select: { codeSearchMode: true },
		});
	});

	it("reports the project's Fabric UI kit setting", async () => {
		db.project.findUnique.mockResolvedValue({ usesFabricUiKit: true });
		expect(
			(await getPrototypeStyleSignals("project-1")).usesFabricUiKit,
		).toBe(true);
	});
});

describe("prototype run terminal writes (Fizzy #2611)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		db.prototypeRun.updateMany.mockResolvedValue({ count: 1 });
	});

	it("cancels only a run that has not finished", async () => {
		expect(await cancelPrototypeRun("run-1")).toBe(true);
		expect(db.prototypeRun.updateMany).toHaveBeenCalledWith({
			where: { id: "run-1", status: { in: ["PENDING", "RUNNING"] } },
			data: { status: "CANCELLED", completedAt: expect.any(Date) },
		});
	});

	it("fails a stale run only while it is still unfinished and older than the cutoff", async () => {
		const startedBefore = new Date("2026-12-07T11:35:00Z");
		db.prototypeRun.updateMany.mockResolvedValue({ count: 0 });
		expect(
			await failStalePrototypeRun({
				runId: "run-1",
				startedBefore,
				error: "The run timed out",
			}),
		).toBe(false);
		expect(db.prototypeRun.updateMany).toHaveBeenCalledWith({
			where: {
				id: "run-1",
				status: { in: ["PENDING", "RUNNING"] },
				startedAt: { lt: startedBefore },
			},
			data: {
				status: "FAILED",
				error: "The run timed out",
				completedAt: expect.any(Date),
			},
		});
	});
});

describe("ensurePrototypeDesignDocument (Fizzy #2611)", () => {
	const input = {
		runId: "run-1",
		projectId: "project-1",
		userId: "user-1",
		organizationId: "org-a",
		workflowId: "prototype-run-run-1",
		title: "Design System",
	};

	beforeEach(() => {
		vi.clearAllMocks();
		db.$transaction.mockImplementation(
			async (fn: (tx: typeof db) => unknown) => fn(db),
		);
		db.prototypeRun.updateMany.mockResolvedValue({ count: 1 });
	});

	it("takes over an earlier generation that failed empty instead of adding another document", async () => {
		db.projectDocument.findFirst
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce({ id: "doc-failed" });
		db.projectDocument.updateMany.mockResolvedValue({ count: 1 });

		await expect(ensurePrototypeDesignDocument(input)).resolves.toEqual({
			id: "doc-failed",
		});

		expect(db.projectDocument.updateMany).toHaveBeenCalledWith({
			where: { id: "doc-failed", status: "FAILED", content: "" },
			data: expect.objectContaining({
				status: "GENERATING",
				generationError: null,
				workflowId: "prototype-run-run-1",
			}),
		});
		expect(db.projectDocument.create).not.toHaveBeenCalled();
		expect(db.prototypeRun.updateMany).toHaveBeenCalledWith({
			where: { id: "run-1", status: "RUNNING" },
			data: { designDocumentId: "doc-failed" },
		});
	});

	it("creates a new document when the failed one was claimed by another run meanwhile", async () => {
		db.projectDocument.findFirst
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce({ id: "doc-failed" });
		db.projectDocument.updateMany.mockResolvedValue({ count: 0 });
		db.projectDocument.create.mockResolvedValue({ id: "doc-new" });

		await expect(ensurePrototypeDesignDocument(input)).resolves.toEqual({
			id: "doc-new",
		});
	});

	it("creates a GENERATING document under the run's workflow and links it on the running run", async () => {
		db.projectDocument.findFirst.mockResolvedValue(null);
		db.projectDocument.create.mockResolvedValue({ id: "doc-new" });

		await expect(ensurePrototypeDesignDocument(input)).resolves.toEqual({
			id: "doc-new",
		});

		expect(db.projectDocument.create).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					projectId: "project-1",
					type: "DESIGN_SYSTEM",
					status: "GENERATING",
					organizationId: "org-a",
					workflowId: "prototype-run-run-1",
				}),
			}),
		);
		expect(db.prototypeRun.updateMany).toHaveBeenCalledWith({
			where: { id: "run-1", status: "RUNNING" },
			data: { designDocumentId: "doc-new" },
		});
	});

	it("reuses the document an earlier attempt of the same workflow created", async () => {
		db.projectDocument.findFirst.mockResolvedValue({ id: "doc-earlier" });

		await expect(ensurePrototypeDesignDocument(input)).resolves.toEqual({
			id: "doc-earlier",
		});
		expect(db.projectDocument.findFirst).toHaveBeenCalledWith(
			expect.objectContaining({
				where: {
					projectId: "project-1",
					type: "DESIGN_SYSTEM",
					workflowId: "prototype-run-run-1",
				},
			}),
		);
		expect(db.projectDocument.create).not.toHaveBeenCalled();
	});
});

describe("getPrototypeOriginForViewer (Fizzy #2611)", () => {
	const input = {
		frameId: "page-1",
		organizationId: "org-1",
		userId: "user-1",
	};
	const run = {
		project: { id: "proj-1", name: "Example Project" },
		story: { id: "story-1", title: "Sign in" },
	};

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("names the feature for a viewer who can open its project, looking only inside the organization", async () => {
		db.prototypeRun.findFirst.mockResolvedValue(run);
		hasProjectAccess.mockResolvedValue(true);

		expect(await getPrototypeOriginForViewer(input)).toEqual(run);
		expect(db.prototypeRun.findFirst).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { frameId: "page-1", organizationId: "org-1" },
			}),
		);
		expect(hasProjectAccess).toHaveBeenCalledWith("proj-1", "user-1");
	});

	it("names nothing to a viewer who cannot open the project", async () => {
		db.prototypeRun.findFirst.mockResolvedValue(run);
		hasProjectAccess.mockResolvedValue(false);

		expect(await getPrototypeOriginForViewer(input)).toBeNull();
	});

	it("names nothing for a page no run produced", async () => {
		db.prototypeRun.findFirst.mockResolvedValue(null);

		expect(await getPrototypeOriginForViewer(input)).toBeNull();
		expect(hasProjectAccess).not.toHaveBeenCalled();
	});
});
