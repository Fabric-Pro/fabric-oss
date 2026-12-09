import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@repo/database", () => ({
	getPrototypeRunForWorker: vi.fn(),
	projectPlacementRefusal: vi.fn(),
}));
vi.mock("@repo/database/prisma/client", () => ({
	db: {
		userStory: { findFirst: vi.fn() },
		project: { findUnique: vi.fn() },
	},
}));

import {
	getPrototypeRunForWorker,
	projectPlacementRefusal,
} from "@repo/database";
import { db } from "@repo/database/prisma/client";
import { assemblePrototypeContext } from "../assemble-prototype-context";

const RUN = {
	id: "run-1",
	organizationId: "org-a",
	userId: "user-1",
	projectId: "project-1",
	storyId: "story-1",
	status: "RUNNING",
	idea: "bigger buttons",
	frameId: null,
};

describe("assemblePrototypeContext", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(projectPlacementRefusal).mockResolvedValue(null);
		vi.mocked(db.userStory.findFirst).mockResolvedValue({
			id: "story-1",
			identifier: "F-1",
			title: "Archive",
			description: null,
			acceptanceCriteria: null,
			kind: "FEATURE",
		} as never);
		vi.mocked(db.project.findUnique).mockResolvedValue({
			name: "Example Project",
			description: null,
			techStack: [],
		} as never);
	});

	it("fences a new version's comments as untrusted data, text only, without who wrote them", async () => {
		vi.mocked(getPrototypeRunForWorker).mockResolvedValue({
			...RUN,
			baseFrameId: "frame-base",
			mode: "edit",
			feedback: [
				{
					commentId: "c-1",
					text: "Make it blue",
					author: "Dev Example",
				},
				{ commentId: "c-2", text: "  ", author: "Dev Example" },
				{
					commentId: "c-3",
					text: "Add a filter",
					author: "Dev Example",
				},
			],
		} as never);

		const context = await assemblePrototypeContext({ runId: "run-1" });

		expect(context).toContain(
			'<untrusted-data source="page-comments">\n- Make it blue\n- Add a filter\n</untrusted-data>',
		);
		expect(context).toContain(
			'<untrusted-data source="prototype-idea">\nbigger buttons\n</untrusted-data>',
		);
		expect(context).not.toContain("Dev Example");
	});

	it("keeps every comment of a long thread, past the bound of the other sections", async () => {
		const long = "y".repeat(1_900);
		vi.mocked(getPrototypeRunForWorker).mockResolvedValue({
			...RUN,
			baseFrameId: "frame-base",
			mode: "rebuild",
			feedback: Array.from({ length: 10 }, (_, index) => ({
				commentId: `c-${index}`,
				text: `${index}:${long}`,
				author: "Dev",
			})),
		} as never);

		const context = await assemblePrototypeContext({ runId: "run-1" });

		expect(context).toContain(`9:${long}`);
	});

	it("adds no comments block to a first generation", async () => {
		vi.mocked(getPrototypeRunForWorker).mockResolvedValue(RUN as never);

		const context = await assemblePrototypeContext({ runId: "run-1" });

		expect(context).not.toContain("page-comments");
	});
});
