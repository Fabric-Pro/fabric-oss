import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@repo/database", () => ({
	createFrame: vi.fn(),
	findFrameForSourceRun: vi.fn(),
	getFrameById: vi.fn(),
	updateFrame: vi.fn(),
	setPrototypeRunFrame: vi.fn(),
	getPrototypeRunForWorker: vi.fn(),
	projectPlacementRefusal: vi.fn(),
}));
vi.mock("@repo/logs", () => ({
	logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));
vi.mock("@repo/database/prisma/client", () => ({
	db: { userStory: { findFirst: vi.fn() } },
}));

import {
	createFrame,
	findFrameForSourceRun,
	getFrameById,
	getPrototypeRunForWorker,
	projectPlacementRefusal,
	setPrototypeRunFrame,
	updateFrame,
} from "@repo/database";
import { db } from "@repo/database/prisma/client";
import {
	DEFAULT_PROTOTYPE_TOKENS,
	withPrototypeTokens,
} from "../../../lib/prototype/style-resolver";
import { savePrototypeFrame } from "../save-prototype-frame";

const RUN = {
	id: "run-1",
	organizationId: "org-a",
	userId: "user-1",
	projectId: "project-1",
	storyId: "story-1",
	status: "RUNNING",
	idea: null,
	frameId: null,
};

const STORY = {
	id: "story-1",
	identifier: "F-12",
	title: "Bulk archive",
	description: null,
	acceptanceCriteria: null,
	kind: "FEATURE",
};

const KIT_STYLE = {
	source: "fabric-kit" as const,
	reason: "kit",
	tokens: null,
	defaultedFields: [],
	designDocumentNeeded: false,
};

const DEFAULT_STYLE = {
	source: "default" as const,
	reason: "none",
	tokens: DEFAULT_PROTOTYPE_TOKENS,
	defaultedFields: [],
	designDocumentNeeded: false,
};

const HTML = "<html><head></head><body><button>Go</button></body></html>";

describe("savePrototypeFrame", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(getPrototypeRunForWorker).mockResolvedValue(RUN as never);
		vi.mocked(projectPlacementRefusal).mockResolvedValue(null);
		vi.mocked(db.userStory.findFirst).mockResolvedValue(STORY as never);
		vi.mocked(findFrameForSourceRun).mockResolvedValue(null);
		vi.mocked(createFrame).mockResolvedValue({ id: "frame-1" } as never);
		vi.mocked(setPrototypeRunFrame).mockResolvedValue(true);
	});

	it("creates the story's prototype frame from the run row, with no runtime tools", async () => {
		const result = await savePrototypeFrame({
			runId: "run-1",
			html: HTML,
			style: KIT_STYLE,
		});

		expect(result).toEqual({ frameId: "frame-1" });
		expect(createFrame).toHaveBeenCalledWith({
			userId: "user-1",
			organizationId: "org-a",
			projectId: "project-1",
			storyId: "story-1",
			title: "Prototype: Bulk archive",
			description:
				'Clickable prototype of "Bulk archive" on sample data.',
			blocks: [
				{
					id: "prototype-run-1",
					type: "html",
					title: "Bulk archive",
					content: HTML,
					language: "html",
				},
			],
			surface: "workspace",
			shareScope: "EMAILS_ONLY",
			sourceRunType: "prototype",
			sourceRunId: "run-1",
			sourceNodeId: "prototype",
			styleSource: "fabric-kit",
		});
		expect(
			vi.mocked(createFrame).mock.calls[0][0].runtimeTools,
		).toBeUndefined();
		expect(setPrototypeRunFrame).toHaveBeenCalledWith({
			runId: "run-1",
			frameId: "frame-1",
		});
	});

	it("puts the resolved tokens on the page when the style has them", async () => {
		await savePrototypeFrame({
			runId: "run-1",
			html: HTML,
			style: DEFAULT_STYLE,
		});

		const [{ blocks, styleSource }] = vi.mocked(createFrame).mock.calls[0];
		expect(styleSource).toBe("default");
		expect(blocks[0].content).toMatch(
			/^<html><head><style data-prototype-tokens>:root\{--primary:/,
		);
	});

	it("reuses the frame a previous attempt created instead of writing a second", async () => {
		vi.mocked(findFrameForSourceRun).mockResolvedValue({
			id: "frame-0",
		} as never);

		const result = await savePrototypeFrame({
			runId: "run-1",
			html: HTML,
			style: KIT_STYLE,
		});

		expect(result).toEqual({ frameId: "frame-0" });
		expect(findFrameForSourceRun).toHaveBeenCalledWith({
			userId: "user-1",
			organizationId: "org-a",
			projectId: "project-1",
			sourceRunType: "prototype",
			sourceRunId: "run-1",
			sourceNodeId: "prototype",
		});
		expect(createFrame).not.toHaveBeenCalled();
		expect(setPrototypeRunFrame).toHaveBeenCalledWith({
			runId: "run-1",
			frameId: "frame-0",
		});
	});

	it("re-checks placement against the run's own organization before writing", async () => {
		vi.mocked(projectPlacementRefusal).mockResolvedValue("not_found");

		await expect(
			savePrototypeFrame({
				runId: "run-1",
				html: HTML,
				style: KIT_STYLE,
			}),
		).rejects.toMatchObject({
			type: "PROTOTYPE_NOT_PLACEABLE",
			nonRetryable: true,
		});
		expect(projectPlacementRefusal).toHaveBeenCalledWith({
			userId: "user-1",
			organizationId: "org-a",
			projectId: "project-1",
		});
		expect(createFrame).not.toHaveBeenCalled();
	});

	it("refuses a story that is no longer in the run's project", async () => {
		vi.mocked(db.userStory.findFirst).mockResolvedValue(null);

		await expect(
			savePrototypeFrame({
				runId: "run-1",
				html: HTML,
				style: KIT_STYLE,
			}),
		).rejects.toMatchObject({ type: "PROTOTYPE_STORY_UNAVAILABLE" });
		expect(db.userStory.findFirst).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: "story-1", projectId: "project-1" },
			}),
		);
		expect(createFrame).not.toHaveBeenCalled();
	});

	it("refuses a bug", async () => {
		vi.mocked(db.userStory.findFirst).mockResolvedValue({
			...STORY,
			kind: "BUG",
		} as never);

		await expect(
			savePrototypeFrame({
				runId: "run-1",
				html: HTML,
				style: KIT_STYLE,
			}),
		).rejects.toMatchObject({ type: "PROTOTYPE_STORY_UNAVAILABLE" });
		expect(createFrame).not.toHaveBeenCalled();
	});

	it("writes nothing for a run that is no longer RUNNING", async () => {
		vi.mocked(getPrototypeRunForWorker).mockResolvedValue({
			...RUN,
			status: "CANCELLED",
		} as never);

		expect(
			await savePrototypeFrame({
				runId: "run-1",
				html: HTML,
				style: KIT_STYLE,
			}),
		).toBeNull();
		expect(findFrameForSourceRun).not.toHaveBeenCalled();
		expect(createFrame).not.toHaveBeenCalled();
	});

	it("does not report success when the run was cancelled while the page was written", async () => {
		vi.mocked(setPrototypeRunFrame).mockResolvedValue(false);

		expect(
			await savePrototypeFrame({
				runId: "run-1",
				html: HTML,
				style: KIT_STYLE,
			}),
		).toBeNull();
		expect(createFrame).toHaveBeenCalledTimes(1);
	});
});

describe("savePrototypeFrame for a new version of a page", () => {
	const ITERATION_RUN = {
		...RUN,
		baseFrameId: "frame-base",
		mode: "edit",
		feedback: [{ commentId: "c-1", text: "bigger", author: "Dev" }],
	};
	const SAVED = withPrototypeTokens(HTML, DEFAULT_PROTOTYPE_TOKENS);
	const baseFrame = (blockId = "prototype-run-0") => ({
		id: "frame-base",
		sourceRunType: "prototype",
		document: {
			blocks: [
				{
					id: blockId,
					type: "html",
					title: "Archive v1",
					content: SAVED,
				},
			],
			metadata: { styleSource: "default" },
		},
	});

	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(getPrototypeRunForWorker).mockResolvedValue(
			ITERATION_RUN as never,
		);
		vi.mocked(projectPlacementRefusal).mockResolvedValue(null);
		vi.mocked(db.userStory.findFirst).mockResolvedValue(STORY as never);
		vi.mocked(getFrameById).mockResolvedValue(baseFrame() as never);
		vi.mocked(updateFrame).mockResolvedValue({ id: "frame-base" } as never);
		vi.mocked(setPrototypeRunFrame).mockResolvedValue(true);
	});

	it("writes the page over the one it was made of, as its owner, with the tokens exactly once", async () => {
		const result = await savePrototypeFrame({
			runId: "run-1",
			html: SAVED,
			style: DEFAULT_STYLE,
		});

		expect(result).toEqual({ frameId: "frame-base" });
		expect(getFrameById).toHaveBeenCalledWith({
			id: "frame-base",
			userId: "user-1",
			organizationId: "org-a",
			projectId: "project-1",
		});
		expect(updateFrame).toHaveBeenCalledWith({
			id: "frame-base",
			userId: "user-1",
			organizationId: "org-a",
			projectId: "project-1",
			blocks: [
				{
					id: "prototype-run-1",
					type: "html",
					title: "Archive v1",
					content: SAVED,
					language: "html",
				},
			],
			styleSource: "default",
		});
		expect(createFrame).not.toHaveBeenCalled();
		expect(findFrameForSourceRun).not.toHaveBeenCalled();
		expect(setPrototypeRunFrame).toHaveBeenCalledWith({
			runId: "run-1",
			frameId: "frame-base",
		});
	});

	it("records a rebuilt page's new style source on the page", async () => {
		vi.mocked(getPrototypeRunForWorker).mockResolvedValue({
			...ITERATION_RUN,
			mode: "rebuild",
		} as never);

		await savePrototypeFrame({
			runId: "run-1",
			html: HTML,
			style: KIT_STYLE,
		});

		expect(updateFrame).toHaveBeenCalledWith(
			expect.objectContaining({ styleSource: "fabric-kit" }),
		);
		expect(
			vi.mocked(updateFrame).mock.calls[0][0].blocks?.[0].content,
		).toBe(HTML);
	});

	it("does not write the page again when a previous attempt of the run already did", async () => {
		vi.mocked(getFrameById).mockResolvedValue(
			baseFrame("prototype-run-1") as never,
		);

		await expect(
			savePrototypeFrame({
				runId: "run-1",
				html: HTML,
				style: DEFAULT_STYLE,
			}),
		).resolves.toEqual({ frameId: "frame-base" });
		expect(updateFrame).not.toHaveBeenCalled();
		expect(setPrototypeRunFrame).toHaveBeenCalledWith({
			runId: "run-1",
			frameId: "frame-base",
		});
	});

	it("ends the run when the page is gone or no longer the requester's", async () => {
		vi.mocked(getFrameById).mockResolvedValue(null);
		await expect(
			savePrototypeFrame({
				runId: "run-1",
				html: HTML,
				style: KIT_STYLE,
			}),
		).rejects.toMatchObject({
			type: "PROTOTYPE_BASE_PAGE_UNAVAILABLE",
			nonRetryable: true,
		});

		vi.mocked(getFrameById).mockResolvedValue(baseFrame() as never);
		vi.mocked(updateFrame).mockResolvedValue(null);
		await expect(
			savePrototypeFrame({
				runId: "run-1",
				html: HTML,
				style: KIT_STYLE,
			}),
		).rejects.toMatchObject({
			type: "PROTOTYPE_BASE_PAGE_UNAVAILABLE",
			nonRetryable: true,
		});
		expect(setPrototypeRunFrame).not.toHaveBeenCalled();
	});
});
