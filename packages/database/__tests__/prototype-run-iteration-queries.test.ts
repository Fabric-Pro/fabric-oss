/**
 * The PrototypeRun queries a new version of a prototype page depends on
 * (Fizzy #2611): the worker reads the iteration fields, a first generation and
 * a new version never join each other, the story's run list holds first
 * generations only, and the feedback snapshot is written only when given.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
	prototypeRun: {
		findFirst: vi.fn(),
		findMany: vi.fn(),
		findUnique: vi.fn(),
		create: vi.fn(),
	},
}));

vi.mock("../prisma/client", () => ({ db }));
vi.mock("../prisma/queries/projects/projects", () => ({
	hasProjectAccess: vi.fn(),
}));

import {
	createPrototypeRun,
	findActivePrototypeRun,
	findPrototypeRunStoryForFrame,
	getPrototypeRunForWorker,
	listPrototypeRunsForStory,
} from "../prisma/queries/projects/prototype-runs";

const BASE_RUN = {
	organizationId: "org-a",
	userId: "user-1",
	projectId: "project-1",
	storyId: "story-1",
	idea: null,
};

beforeEach(() => {
	vi.clearAllMocks();
	db.prototypeRun.findFirst.mockResolvedValue(null);
	db.prototypeRun.findMany.mockResolvedValue([]);
	db.prototypeRun.create.mockResolvedValue({
		id: "run-1",
		status: "PENDING",
	});
});

describe("prototype run queries for a new version of a page", () => {
	it("gives the worker the page, mode and feedback a run was asked for", async () => {
		await getPrototypeRunForWorker("run-1");

		expect(db.prototypeRun.findUnique).toHaveBeenCalledWith({
			where: { id: "run-1" },
			select: expect.objectContaining({
				baseFrameId: true,
				mode: true,
				feedback: true,
			}),
		});
	});

	it("keys the in-flight run on the page, so a first generation and a new version never join", async () => {
		await findActivePrototypeRun({
			userId: "user-1",
			storyId: "story-1",
			baseFrameId: null,
		});
		await findActivePrototypeRun({
			userId: "user-1",
			storyId: "story-1",
			baseFrameId: "frame-1",
		});

		expect(db.prototypeRun.findFirst.mock.calls[0][0].where).toEqual({
			userId: "user-1",
			storyId: "story-1",
			baseFrameId: null,
			status: { in: ["PENDING", "RUNNING"] },
		});
		expect(db.prototypeRun.findFirst.mock.calls[1][0].where).toMatchObject({
			baseFrameId: "frame-1",
		});
	});

	it("lists a story's first generations only", async () => {
		await listPrototypeRunsForStory({
			storyId: "story-1",
			projectId: "project-1",
			organizationId: "org-a",
			userId: "user-1",
		});

		expect(db.prototypeRun.findMany.mock.calls[0][0].where).toEqual({
			storyId: "story-1",
			projectId: "project-1",
			organizationId: "org-a",
			userId: "user-1",
			baseFrameId: null,
		});
	});

	it("writes no iteration fields for a first generation, and the snapshot for a new version", async () => {
		await createPrototypeRun(BASE_RUN);
		const feedback = [{ commentId: "c-1", text: "bigger", author: "Dev" }];
		await createPrototypeRun({
			...BASE_RUN,
			baseFrameId: "frame-1",
			mode: "edit",
			feedback,
		});

		expect(db.prototypeRun.create.mock.calls[0][0].data).toEqual(BASE_RUN);
		expect(db.prototypeRun.create.mock.calls[1][0].data).toEqual({
			...BASE_RUN,
			baseFrameId: "frame-1",
			mode: "edit",
			feedback,
		});
	});

	it("finds a page's feature from the latest run that wrote it, in that project and organization", async () => {
		db.prototypeRun.findFirst.mockResolvedValue({ storyId: "story-1" });

		await expect(
			findPrototypeRunStoryForFrame({
				frameId: "frame-1",
				projectId: "project-1",
				organizationId: "org-a",
			}),
		).resolves.toEqual({ storyId: "story-1" });
		expect(db.prototypeRun.findFirst).toHaveBeenCalledWith({
			where: {
				frameId: "frame-1",
				projectId: "project-1",
				organizationId: "org-a",
			},
			orderBy: { startedAt: "desc" },
			select: { storyId: true },
		});
	});
});
