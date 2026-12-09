import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@repo/database", () => ({
	getPrototypeRunForWorker: vi.fn(),
	getPrototypeStyleSignals: vi.fn(),
	getFrameById: vi.fn(),
	projectPlacementRefusal: vi.fn(),
	recordPrototypeRunStyle: vi.fn(),
	ensurePrototypeDesignDocument: vi.fn(),
}));
vi.mock("@repo/database/prisma/client", () => ({
	db: { userStory: { findFirst: vi.fn() } },
}));

import {
	ensurePrototypeDesignDocument,
	getFrameById,
	getPrototypeRunForWorker,
	getPrototypeStyleSignals,
	projectPlacementRefusal,
	recordPrototypeRunStyle,
} from "@repo/database";
import { db } from "@repo/database/prisma/client";
import {
	DEFAULT_PROTOTYPE_TOKENS,
	withPrototypeTokens,
} from "../../../lib/prototype/style-resolver";
import { preparePrototypeDesignDocument } from "../prototype-design-document";
import { resolvePrototypeStyle } from "../resolve-prototype-style";

const DESIGN_DOC = `## Color Palette & Roles

### Primary

- **Brand** (\`#0F766E\`): actions

## Typography Rules

### Font Families

- **Primary:** Inter, sans-serif
`;

describe("resolvePrototypeStyle", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(getPrototypeRunForWorker).mockResolvedValue({
			id: "run-1",
			organizationId: "org-a",
			userId: "user-1",
			projectId: "project-1",
			storyId: "story-1",
			status: "RUNNING",
			idea: null,
			frameId: null,
		} as never);
		vi.mocked(projectPlacementRefusal).mockResolvedValue(null);
		vi.mocked(db.userStory.findFirst).mockResolvedValue({
			id: "story-1",
			identifier: "F-1",
			title: "Archive",
			description: null,
			acceptanceCriteria: null,
			kind: "FEATURE",
		} as never);
		vi.mocked(getPrototypeStyleSignals).mockResolvedValue({
			usesFabricUiKit: false,
			designDoc: null,
			designDocPresence: "none",
			repoIndexed: false,
		});
	});

	it("resolves the run's own project and records the verdict with the document it used", async () => {
		vi.mocked(getPrototypeStyleSignals).mockResolvedValue({
			usesFabricUiKit: false,
			designDoc: { id: "doc-1", markdown: DESIGN_DOC },
			designDocPresence: "exists",
			repoIndexed: true,
		});

		const style = await resolvePrototypeStyle({ runId: "run-1" });

		expect(getPrototypeStyleSignals).toHaveBeenCalledWith("project-1");
		expect(style.source).toBe("design-system");
		expect(recordPrototypeRunStyle).toHaveBeenCalledWith({
			runId: "run-1",
			styleSource: "design-system",
			styleReason: style.reason,
			defaultedFields: style.defaultedFields,
			designDocumentId: "doc-1",
		});
	});

	it("asks for a design document when the repository is indexed but has none", async () => {
		vi.mocked(getPrototypeStyleSignals).mockResolvedValue({
			usesFabricUiKit: false,
			designDoc: null,
			designDocPresence: "none",
			repoIndexed: true,
		});
		const style = await resolvePrototypeStyle({ runId: "run-1" });
		expect(style).toMatchObject({
			source: "default",
			designDocumentNeeded: true,
		});
	});

	it("says the design document could not be generated after a failed attempt", async () => {
		vi.mocked(getPrototypeStyleSignals).mockResolvedValue({
			usesFabricUiKit: false,
			designDoc: null,
			designDocPresence: "none",
			repoIndexed: true,
		});
		const style = await resolvePrototypeStyle({
			runId: "run-1",
			designDocumentFailed: true,
		});
		expect(style).toMatchObject({
			source: "default",
			reason: "The design document could not be generated, so the default style is used",
			designDocumentNeeded: false,
		});
		expect(recordPrototypeRunStyle).toHaveBeenCalledWith(
			expect.objectContaining({
				styleReason:
					"The design document could not be generated, so the default style is used",
			}),
		);
	});

	it("records no document when the style did not come from one", async () => {
		vi.mocked(getPrototypeStyleSignals).mockResolvedValue({
			usesFabricUiKit: true,
			designDoc: { id: "doc-1", markdown: DESIGN_DOC },
			designDocPresence: "exists",
			repoIndexed: true,
		});
		const style = await resolvePrototypeStyle({ runId: "run-1" });
		expect(style.source).toBe("fabric-kit");
		expect(
			vi.mocked(recordPrototypeRunStyle).mock.calls[0][0]
				.designDocumentId,
		).toBeNull();
	});

	it("reads nothing when the requester can no longer place a page in the project", async () => {
		vi.mocked(projectPlacementRefusal).mockResolvedValue("not_editable");
		await expect(
			resolvePrototypeStyle({ runId: "run-1" }),
		).rejects.toMatchObject({ type: "PROTOTYPE_NOT_PLACEABLE" });
		expect(getPrototypeStyleSignals).not.toHaveBeenCalled();
	});
});

describe("preparePrototypeDesignDocument", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(getPrototypeRunForWorker).mockResolvedValue({
			id: "run-1",
			organizationId: "org-a",
			userId: "user-1",
			projectId: "project-1",
			storyId: "story-1",
			status: "RUNNING",
			idea: null,
			frameId: null,
		} as never);
		vi.mocked(projectPlacementRefusal).mockResolvedValue(null);
		vi.mocked(db.userStory.findFirst).mockResolvedValue({
			id: "story-1",
			kind: "FEATURE",
		} as never);
		vi.mocked(ensurePrototypeDesignDocument).mockResolvedValue({
			id: "doc-1",
		});
	});

	it("creates the row in the run's own tenant, keyed on the workflow", async () => {
		await expect(
			preparePrototypeDesignDocument({
				runId: "run-1",
				workflowId: "prototype-run-run-1",
			}),
		).resolves.toEqual({
			documentId: "doc-1",
			projectId: "project-1",
			userId: "user-1",
			organizationId: "org-a",
		});
		expect(ensurePrototypeDesignDocument).toHaveBeenCalledWith(
			expect.objectContaining({
				runId: "run-1",
				projectId: "project-1",
				userId: "user-1",
				organizationId: "org-a",
				workflowId: "prototype-run-run-1",
			}),
		);
	});

	it("creates nothing once the run is no longer running", async () => {
		vi.mocked(getPrototypeRunForWorker).mockResolvedValue({
			id: "run-1",
			organizationId: "org-a",
			userId: "user-1",
			projectId: "project-1",
			storyId: "story-1",
			status: "CANCELLED",
			idea: null,
			frameId: null,
		} as never);
		await expect(
			preparePrototypeDesignDocument({
				runId: "run-1",
				workflowId: "prototype-run-run-1",
			}),
		).resolves.toBeNull();
		expect(ensurePrototypeDesignDocument).not.toHaveBeenCalled();
	});

	it("refuses when the requester can no longer place a page in the project", async () => {
		vi.mocked(projectPlacementRefusal).mockResolvedValue("not_editable");
		await expect(
			preparePrototypeDesignDocument({
				runId: "run-1",
				workflowId: "prototype-run-run-1",
			}),
		).rejects.toThrow();
		expect(ensurePrototypeDesignDocument).not.toHaveBeenCalled();
	});
});

describe("resolvePrototypeStyle for a new version of a page", () => {
	const TOKENS = { ...DEFAULT_PROTOTYPE_TOKENS, primary: "#0F766E" };
	const RUN = {
		id: "run-1",
		organizationId: "org-a",
		userId: "user-1",
		projectId: "project-1",
		storyId: "story-1",
		status: "RUNNING",
		idea: null,
		frameId: null,
		baseFrameId: "frame-base",
		feedback: [],
	};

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
		// The project would now need a design document generated first.
		vi.mocked(getPrototypeStyleSignals).mockResolvedValue({
			usesFabricUiKit: false,
			designDoc: null,
			designDocPresence: "none",
			repoIndexed: true,
		});
		vi.mocked(getFrameById).mockResolvedValue({
			id: "frame-base",
			sourceRunType: "prototype",
			document: {
				blocks: [
					{
						id: "prototype-run-0",
						type: "html",
						content: withPrototypeTokens(
							"<html><head></head><body></body></html>",
							TOKENS,
						),
					},
				],
				metadata: { styleSource: "design-system" },
			},
		} as never);
	});

	it("keeps the edited page's own style instead of resolving the project's again", async () => {
		vi.mocked(getPrototypeRunForWorker).mockResolvedValue({
			...RUN,
			mode: "edit",
		} as never);

		const style = await resolvePrototypeStyle({ runId: "run-1" });

		expect(style).toEqual({
			source: "design-system",
			reason: "Kept from the current version of the page",
			tokens: TOKENS,
			defaultedFields: [],
			designDocumentNeeded: false,
		});
		expect(getPrototypeStyleSignals).not.toHaveBeenCalled();
		expect(recordPrototypeRunStyle).toHaveBeenCalledWith({
			runId: "run-1",
			styleSource: "design-system",
			styleReason: "Kept from the current version of the page",
			defaultedFields: [],
			designDocumentId: null,
		});
	});

	it("resolves the project's style again for a rebuild, design document included", async () => {
		vi.mocked(getPrototypeRunForWorker).mockResolvedValue({
			...RUN,
			mode: "rebuild",
		} as never);

		const style = await resolvePrototypeStyle({ runId: "run-1" });

		expect(getPrototypeStyleSignals).toHaveBeenCalledWith("project-1");
		expect(style.designDocumentNeeded).toBe(true);
		expect(getFrameById).not.toHaveBeenCalled();
	});
});
