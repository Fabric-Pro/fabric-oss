import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@repo/database", () => ({
	db: {
		project: { findUnique: vi.fn(), update: vi.fn() },
		userStory: { findFirst: vi.fn() },
	},
	isFeatureEnabled: vi.fn(),
	projectPlacementRefusal: vi.fn(),
	getPrototypeStyleSignals: vi.fn(),
	findActivePrototypeRun: vi.fn(),
	createPrototypeRun: vi.fn(),
	setPrototypeRunWorkflowId: vi.fn(),
	failPendingPrototypeRun: vi.fn(),
	getPrototypeRunInProject: vi.fn(),
	getAccessibleFrameById: vi.fn(),
	failStalePrototypeRun: vi.fn(),
	listPrototypeRunsForStory: vi.fn(),
	getFrameById: vi.fn(),
	findPrototypeRunStoryForFrame: vi.fn(),
	listPageRecords: vi.fn(),
}));
const workflowStart = vi.fn();
const issueAIToken = vi.hoisted(() => vi.fn());
vi.mock("@repo/ai-token", () => ({ issueAIToken }));
vi.mock("@repo/ai/lib/chatgpt-plan/interactive-context", () => ({
	isAiImpersonatedRequest: () => false,
}));
vi.mock("../../../../lib/effective-project-permissions", () => ({
	resolveEffectiveProjectPermissions: vi.fn(),
}));
vi.mock("@repo/temporal", () => ({
	getTemporalClient: vi.fn(async () => ({
		workflow: { start: workflowStart },
	})),
}));
vi.mock("../../../../lib/temporal-correlation", () => ({
	withCorrelationMemo: (options: unknown) => options,
}));
vi.mock("../../../../orpc/procedures", () => {
	const make = () => {
		const chain: Record<string, unknown> = {};
		for (const m of ["route", "input", "output"]) {
			chain[m] = () => chain;
		}
		chain.use = (mw: unknown) => {
			if (typeof mw === "object" && mw && "permission" in mw) {
				chain.__permission = (mw as { permission: string }).permission;
			}
			return chain;
		};
		chain.handler = (fn: unknown) => ({
			handler: fn,
			__permission: chain.__permission,
		});
		return chain;
	};
	return {
		get tenantProtectedProcedure() {
			return make();
		},
		requireProjectPermission: (permission: string) => ({ permission }),
		enforceAiRateLimit: vi.fn(),
		getOrganizationIdFromContext: (tenantContext: {
			type: string;
			organizationId?: string;
		}) =>
			tenantContext.type === "organization"
				? (tenantContext.organizationId ?? null)
				: null,
		Permissions: {
			STORY_UPDATE: "story:update",
			STORY_READ: "story:read",
			PROJECT_UPDATE: "project:update",
			PROJECT_SETTINGS_EDIT: "project:settings:edit",
		},
	};
});

import {
	createPrototypeRun,
	db,
	failPendingPrototypeRun,
	failStalePrototypeRun,
	findActivePrototypeRun,
	findPrototypeRunStoryForFrame,
	getAccessibleFrameById,
	getFrameById,
	getPrototypeRunInProject,
	getPrototypeStyleSignals,
	isFeatureEnabled,
	listPageRecords,
	listPrototypeRunsForStory,
	projectPlacementRefusal,
	setPrototypeRunWorkflowId,
} from "@repo/database";
import { resolveEffectiveProjectPermissions } from "../../../../lib/effective-project-permissions";
import { generatePrototypeProcedure } from "../generate";
import { getPrototypeRunProcedure } from "../get-run";
import { iteratePrototypeProcedure } from "../iterate";
import { listPrototypeRunsProcedure } from "../list-runs";
import { resolvePrototypeStyleProcedure } from "../resolve-style";
import { setFabricUiKitProcedure } from "../set-fabric-ui-kit";

type Handler = (args: { input: unknown; context: unknown }) => Promise<unknown>;
const handlerOf = (procedure: unknown) =>
	(procedure as { handler: Handler }).handler;
const permissionOf = (procedure: unknown) =>
	(procedure as { __permission: string }).__permission;

const generate = handlerOf(generatePrototypeProcedure);
const getRun = handlerOf(getPrototypeRunProcedure);
const listRuns = handlerOf(listPrototypeRunsProcedure);
const resolveStyle = handlerOf(resolvePrototypeStyleProcedure);
const setFabricUiKit = handlerOf(setFabricUiKitProcedure);
const iterate = handlerOf(iteratePrototypeProcedure);

const ctx = {
	user: { id: "user-1", email: "dev@example.com" },
	tenantContext: { type: "organization", organizationId: "org-a" },
};
const input = {
	projectId: "project-1",
	storyId: "story-1",
	acknowledgeStyleDisclosure: false,
};

const KIT_SIGNALS = {
	usesFabricUiKit: true,
	designDoc: null,
	designDocPresence: "none",
	repoIndexed: true,
};
const DESIGN_DOC_SIGNALS = {
	usesFabricUiKit: false,
	designDoc: {
		id: "doc-1",
		markdown:
			"## Color Palette\n\n### Primary\n\n- **Brand** (`#0F766E`): x\n\n## Typography\n\n- **Primary:** Inter, sans-serif\n",
	},
	designDocPresence: "exists",
	repoIndexed: true,
};

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(db.project.findUnique).mockResolvedValue({
		organizationId: "org-a",
	} as never);
	vi.mocked(isFeatureEnabled).mockResolvedValue(true);
	vi.mocked(projectPlacementRefusal).mockResolvedValue(null);
	vi.mocked(db.userStory.findFirst).mockResolvedValue({
		id: "story-1",
		kind: "FEATURE",
	} as never);
	vi.mocked(getPrototypeStyleSignals).mockResolvedValue(KIT_SIGNALS);
	vi.mocked(findActivePrototypeRun).mockResolvedValue(null);
	vi.mocked(createPrototypeRun).mockResolvedValue({
		id: "run-1",
		status: "PENDING",
	} as never);
	workflowStart.mockResolvedValue(undefined);
	issueAIToken.mockResolvedValue("minted-token");
});

describe("generatePrototypeProcedure", () => {
	it("is gated on the permission story editing uses", () => {
		expect(permissionOf(generatePrototypeProcedure)).toBe("story:update");
		expect(permissionOf(resolvePrototypeStyleProcedure)).toBe(
			"story:update",
		);
		expect(permissionOf(getPrototypeRunProcedure)).toBe("story:read");
	});

	it("claims a run in the session's organization and starts its workflow with the run id only", async () => {
		await expect(
			generate({
				input: { ...input, idea: "  a kanban  " },
				context: ctx,
			}),
		).resolves.toEqual({ runId: "run-1", status: "PENDING" });

		expect(createPrototypeRun).toHaveBeenCalledWith({
			organizationId: "org-a",
			userId: "user-1",
			projectId: "project-1",
			storyId: "story-1",
			idea: "  a kanban  ",
		});
		expect(workflowStart).toHaveBeenCalledWith("prototypeRunWorkflow", {
			taskQueue: "ai-chat",
			workflowId: "prototype-run-run-1",
			workflowExecutionTimeout: "45 minutes",
			args: [{ runId: "run-1" }],
		});
		expect(setPrototypeRunWorkflowId).toHaveBeenCalledWith({
			runId: "run-1",
			workflowId: "prototype-run-run-1",
		});
		expect(issueAIToken).not.toHaveBeenCalled();
	});

	it("mints the design document's AI token for a run that must generate one, since the worker cannot sign tokens", async () => {
		vi.mocked(getPrototypeStyleSignals).mockResolvedValue({
			usesFabricUiKit: false,
			designDoc: null,
			designDocPresence: "none",
			repoIndexed: true,
		});

		await generate({
			input: { ...input, acknowledgeStyleDisclosure: true },
			context: ctx,
		});

		expect(issueAIToken).toHaveBeenCalledWith({
			userId: "user-1",
			organizationId: "org-a",
			impersonated: false,
			source: "project-document-generation",
			expirySeconds: 3600,
		});
		expect(createPrototypeRun).toHaveBeenCalledWith(
			expect.not.objectContaining({
				designDocumentAiToken: expect.anything(),
			}),
		);
		expect(workflowStart).toHaveBeenCalledWith(
			"prototypeRunWorkflow",
			expect.objectContaining({
				args: [
					{ runId: "run-1", designDocumentAiToken: "minted-token" },
				],
			}),
		);
	});

	it("reads another organization's project as not found, before anything else", async () => {
		vi.mocked(db.project.findUnique).mockResolvedValue({
			organizationId: "org-b",
		} as never);

		await expect(generate({ input, context: ctx })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		expect(isFeatureEnabled).not.toHaveBeenCalled();
		expect(createPrototypeRun).not.toHaveBeenCalled();
	});

	it("refuses when the session has no organization", async () => {
		await expect(
			generate({
				input,
				context: { ...ctx, tenantContext: { type: "personal" } },
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(createPrototypeRun).not.toHaveBeenCalled();
	});

	it("refuses when the flag is off for the organization", async () => {
		vi.mocked(isFeatureEnabled).mockResolvedValue(false);

		await expect(generate({ input, context: ctx })).rejects.toMatchObject({
			code: "FORBIDDEN",
		});
		expect(isFeatureEnabled).toHaveBeenCalledWith(
			"PROTOTYPE_SANDBOX",
			"org-a",
		);
		expect(createPrototypeRun).not.toHaveBeenCalled();
	});

	it("refuses a caller who cannot add pages to the project", async () => {
		vi.mocked(projectPlacementRefusal).mockResolvedValue("not_editable");

		await expect(generate({ input, context: ctx })).rejects.toMatchObject({
			code: "FORBIDDEN",
		});
		expect(projectPlacementRefusal).toHaveBeenCalledWith({
			userId: "user-1",
			organizationId: "org-a",
			projectId: "project-1",
		});
		expect(createPrototypeRun).not.toHaveBeenCalled();
	});

	it("refuses a story outside the project", async () => {
		vi.mocked(db.userStory.findFirst).mockResolvedValue(null);

		await expect(generate({ input, context: ctx })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		expect(db.userStory.findFirst).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: "story-1", projectId: "project-1" },
			}),
		);
	});

	it("refuses a bug", async () => {
		vi.mocked(db.userStory.findFirst).mockResolvedValue({
			id: "story-1",
			kind: "BUG",
		} as never);

		await expect(generate({ input, context: ctx })).rejects.toMatchObject({
			code: "BAD_REQUEST",
		});
		expect(createPrototypeRun).not.toHaveBeenCalled();
	});

	it("needs the disclosure acknowledged for a design-system style", async () => {
		vi.mocked(getPrototypeStyleSignals).mockResolvedValue(
			DESIGN_DOC_SIGNALS,
		);

		await expect(generate({ input, context: ctx })).rejects.toMatchObject({
			code: "BAD_REQUEST",
			message: expect.stringContaining("AI model"),
		});
		expect(createPrototypeRun).not.toHaveBeenCalled();

		await expect(
			generate({
				input: { ...input, acknowledgeStyleDisclosure: true },
				context: ctx,
			}),
		).resolves.toMatchObject({ runId: "run-1" });
	});

	it("needs the disclosure for a default style on an indexed repository, but not without one", async () => {
		vi.mocked(getPrototypeStyleSignals).mockResolvedValue({
			usesFabricUiKit: false,
			designDoc: null,
			designDocPresence: "none",
			repoIndexed: true,
		});
		await expect(generate({ input, context: ctx })).rejects.toMatchObject({
			code: "BAD_REQUEST",
		});

		vi.mocked(getPrototypeStyleSignals).mockResolvedValue({
			usesFabricUiKit: false,
			designDoc: null,
			designDocPresence: "none",
			repoIndexed: false,
		});
		await expect(generate({ input, context: ctx })).resolves.toMatchObject({
			runId: "run-1",
		});
	});

	it("marks the run FAILED when the workflow does not start", async () => {
		workflowStart.mockRejectedValue(new Error("temporal unavailable"));

		await expect(generate({ input, context: ctx })).rejects.toMatchObject({
			code: "INTERNAL_SERVER_ERROR",
		});
		expect(failPendingPrototypeRun).toHaveBeenCalledWith({
			runId: "run-1",
			error: "The prototype run could not be started. Try again.",
		});
		expect(setPrototypeRunWorkflowId).not.toHaveBeenCalled();
	});

	it("returns the requester's run already in flight instead of starting a second", async () => {
		vi.mocked(findActivePrototypeRun).mockResolvedValue({
			id: "run-0",
			status: "RUNNING",
		} as never);

		await expect(generate({ input, context: ctx })).resolves.toEqual({
			runId: "run-0",
			status: "RUNNING",
		});
		expect(createPrototypeRun).not.toHaveBeenCalled();
		expect(workflowStart).not.toHaveBeenCalled();
	});

	it("only joins another first generation, never a new version of a page", async () => {
		await generate({ input, context: ctx });

		expect(findActivePrototypeRun).toHaveBeenCalledWith({
			userId: "user-1",
			storyId: "story-1",
			baseFrameId: null,
		});
	});
});

describe("iteratePrototypeProcedure", () => {
	const iterateInput = {
		projectId: "project-1",
		frameId: "frame-1",
		commentIds: ["c-2", "c-9"],
		mode: "edit",
		acknowledgeStyleDisclosure: false,
	};

	const prototypeFrame = (styleSource = "default") => ({
		id: "frame-1",
		sourceRunType: "prototype",
		document: { metadata: { sourceRunType: "prototype", styleSource } },
	});

	const comment = (key: string, text: string, name = "Dev Example") => ({
		key,
		value: { text },
		version: 1,
		scope: "shared",
		createdBy: { id: "user-2", name },
		updatedBy: { id: "user-2", name },
		updatedAt: new Date(),
	});

	beforeEach(() => {
		vi.mocked(getFrameById).mockResolvedValue(prototypeFrame() as never);
		vi.mocked(findPrototypeRunStoryForFrame).mockResolvedValue({
			storyId: "story-1",
		});
		vi.mocked(listPageRecords)
			.mockReset()
			.mockResolvedValueOnce({
				records: [
					comment("c-1", "older"),
					comment("c-2", "  Make it blue  "),
				],
				nextCursor: "page-2",
			} as never)
			.mockResolvedValueOnce({
				records: [comment("c-3", "unrelated")],
			} as never);
	});

	it("is gated on the permission story editing uses", () => {
		expect(permissionOf(iteratePrototypeProcedure)).toBe("story:update");
	});

	it("starts a run on the caller's own page with the requested comments snapshotted, ignoring unknown ids", async () => {
		await expect(
			iterate({
				input: { ...iterateInput, note: "  bigger buttons  " },
				context: ctx,
			}),
		).resolves.toEqual({ runId: "run-1", status: "PENDING" });

		expect(getFrameById).toHaveBeenCalledWith({
			id: "frame-1",
			userId: "user-1",
			organizationId: "org-a",
			projectId: "project-1",
		});
		expect(listPageRecords).toHaveBeenCalledTimes(2);
		expect(listPageRecords).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				frameId: "frame-1",
				organizationId: "org-a",
				viewerUserId: "user-1",
				collection: "$comments",
				scope: "shared",
				cursor: "page-2",
			}),
		);
		expect(createPrototypeRun).toHaveBeenCalledWith({
			organizationId: "org-a",
			userId: "user-1",
			projectId: "project-1",
			storyId: "story-1",
			idea: "bigger buttons",
			baseFrameId: "frame-1",
			mode: "edit",
			feedback: [
				{
					commentId: "c-2",
					text: "Make it blue",
					author: "Dev Example",
				},
			],
		});
		expect(workflowStart).toHaveBeenCalledWith(
			"prototypeRunWorkflow",
			expect.objectContaining({ args: [{ runId: "run-1" }] }),
		);
	});

	it("stops reading comments once every requested one is found", async () => {
		await iterate({
			input: { ...iterateInput, commentIds: ["c-1"] },
			context: ctx,
		});
		expect(listPageRecords).toHaveBeenCalledTimes(1);
	});

	it("refuses a page that is not the caller's own (or not in this project)", async () => {
		vi.mocked(getFrameById).mockResolvedValue(null);

		await expect(
			iterate({ input: iterateInput, context: ctx }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(createPrototypeRun).not.toHaveBeenCalled();
	});

	it("refuses a page that is not a prototype", async () => {
		vi.mocked(getFrameById).mockResolvedValue({
			...prototypeFrame(),
			sourceRunType: null,
		} as never);

		await expect(
			iterate({ input: iterateInput, context: ctx }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(createPrototypeRun).not.toHaveBeenCalled();
	});

	it("refuses a prototype no run produced, such as a copy", async () => {
		vi.mocked(findPrototypeRunStoryForFrame).mockResolvedValue(null);

		await expect(
			iterate({ input: iterateInput, context: ctx }),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(createPrototypeRun).not.toHaveBeenCalled();
	});

	it("reads another organization's project as not found before reading the page", async () => {
		vi.mocked(db.project.findUnique).mockResolvedValue({
			organizationId: "org-b",
		} as never);

		await expect(
			iterate({ input: iterateInput, context: ctx }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(getFrameById).not.toHaveBeenCalled();
	});

	it("refuses when the page's feature became a bug", async () => {
		vi.mocked(db.userStory.findFirst).mockResolvedValue({
			id: "story-1",
			kind: "BUG",
		} as never);

		await expect(
			iterate({ input: iterateInput, context: ctx }),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(createPrototypeRun).not.toHaveBeenCalled();
	});

	it("refuses when no requested comment exists and there is no note", async () => {
		await expect(
			iterate({
				input: { ...iterateInput, commentIds: ["c-9"], note: "   " },
				context: ctx,
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(createPrototypeRun).not.toHaveBeenCalled();
	});

	it("starts from a note alone without reading the comments", async () => {
		await iterate({
			input: { ...iterateInput, commentIds: [], note: "add a filter" },
			context: ctx,
		});
		expect(listPageRecords).not.toHaveBeenCalled();
		expect(createPrototypeRun).toHaveBeenCalledWith(
			expect.objectContaining({ idea: "add a filter", feedback: [] }),
		);
	});

	it("joins the caller's new version of the same page already in flight", async () => {
		vi.mocked(findActivePrototypeRun).mockResolvedValue({
			id: "run-0",
			status: "RUNNING",
		} as never);

		await expect(
			iterate({ input: iterateInput, context: ctx }),
		).resolves.toEqual({ runId: "run-0", status: "RUNNING" });
		expect(findActivePrototypeRun).toHaveBeenCalledWith({
			userId: "user-1",
			storyId: "story-1",
			baseFrameId: "frame-1",
		});
		expect(createPrototypeRun).not.toHaveBeenCalled();
	});

	it("in edit mode asks for the disclosure only for a page styled from the design document, and never mints a token", async () => {
		vi.mocked(getPrototypeStyleSignals).mockResolvedValue({
			usesFabricUiKit: false,
			designDoc: null,
			designDocPresence: "none",
			repoIndexed: true,
		});
		await expect(
			iterate({ input: iterateInput, context: ctx }),
		).resolves.toMatchObject({ runId: "run-1" });
		expect(issueAIToken).not.toHaveBeenCalled();

		vi.mocked(getFrameById).mockResolvedValue(
			prototypeFrame("design-system") as never,
		);
		vi.mocked(listPageRecords).mockResolvedValue({
			records: [comment("c-2", "x")],
		} as never);
		await expect(
			iterate({ input: iterateInput, context: ctx }),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
	});

	it("in rebuild mode resolves the project's style again, as a first generation does", async () => {
		vi.mocked(getPrototypeStyleSignals).mockResolvedValue({
			usesFabricUiKit: false,
			designDoc: null,
			designDocPresence: "none",
			repoIndexed: true,
		});
		const rebuild = { ...iterateInput, mode: "rebuild" };

		await expect(
			iterate({ input: rebuild, context: ctx }),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(createPrototypeRun).not.toHaveBeenCalled();

		vi.mocked(listPageRecords).mockResolvedValue({
			records: [comment("c-2", "x")],
		} as never);
		await iterate({
			input: { ...rebuild, acknowledgeStyleDisclosure: true },
			context: ctx,
		});
		expect(issueAIToken).toHaveBeenCalledTimes(1);
		expect(workflowStart).toHaveBeenCalledWith(
			"prototypeRunWorkflow",
			expect.objectContaining({
				args: [
					{ runId: "run-1", designDocumentAiToken: "minted-token" },
				],
			}),
		);
	});
});

describe("resolvePrototypeStyleProcedure", () => {
	it("returns the style and whether the disclosure is needed", async () => {
		vi.mocked(getPrototypeStyleSignals).mockResolvedValue(
			DESIGN_DOC_SIGNALS,
		);
		await expect(
			resolveStyle({ input: { projectId: "project-1" }, context: ctx }),
		).resolves.toMatchObject({
			source: "design-system",
			disclosureRequired: true,
		});
	});

	it("says a run will generate the design document first when the repository is indexed but has none", async () => {
		vi.mocked(getPrototypeStyleSignals).mockResolvedValue({
			...DESIGN_DOC_SIGNALS,
			designDoc: null,
			designDocPresence: "none",
		});
		await expect(
			resolveStyle({ input: { projectId: "project-1" }, context: ctx }),
		).resolves.toMatchObject({
			source: "default",
			disclosureRequired: true,
			designDocumentNeeded: true,
		});
	});

	it("reads another organization's project as not found", async () => {
		vi.mocked(db.project.findUnique).mockResolvedValue({
			organizationId: "org-b",
		} as never);
		await expect(
			resolveStyle({ input: { projectId: "project-1" }, context: ctx }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(getPrototypeStyleSignals).not.toHaveBeenCalled();
	});
});

describe("getPrototypeRunProcedure", () => {
	const run = {
		id: "run-1",
		storyId: "story-1",
		status: "SUCCEEDED",
		error: null,
		frameId: "frame-1",
		styleSource: "fabric-kit",
		styleReason: "kit",
		startedAt: new Date(0),
		completedAt: new Date(1),
	};

	it("scopes the run to the project and the session's organization", async () => {
		vi.mocked(getPrototypeRunInProject).mockResolvedValue(run as never);
		vi.mocked(getAccessibleFrameById).mockResolvedValue({
			id: "frame-1",
		} as never);

		await expect(
			getRun({
				input: { projectId: "project-1", runId: "run-1" },
				context: ctx,
			}),
		).resolves.toMatchObject({ status: "SUCCEEDED", frameId: "frame-1" });
		expect(getPrototypeRunInProject).toHaveBeenCalledWith({
			runId: "run-1",
			projectId: "project-1",
			organizationId: "org-a",
		});
		expect(getAccessibleFrameById).toHaveBeenCalledWith({
			id: "frame-1",
			userId: "user-1",
			userEmail: "dev@example.com",
			organizationId: "org-a",
		});
	});

	it("withholds a page the caller cannot open", async () => {
		vi.mocked(getPrototypeRunInProject).mockResolvedValue(run as never);
		vi.mocked(getAccessibleFrameById).mockResolvedValue(null);

		await expect(
			getRun({
				input: { projectId: "project-1", runId: "run-1" },
				context: ctx,
			}),
		).resolves.toMatchObject({ frameId: null });
	});

	it("reads a run of another project or organization as not found", async () => {
		vi.mocked(getPrototypeRunInProject).mockResolvedValue(null);
		await expect(
			getRun({
				input: { projectId: "project-1", runId: "run-9" },
				context: ctx,
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
	});

	it("fails a run stuck past the workflow timeout, compare-and-set, on read", async () => {
		vi.useFakeTimers({ now: new Date("2026-12-07T12:00:00Z") });
		try {
			vi.mocked(getPrototypeRunInProject).mockResolvedValue({
				...run,
				status: "RUNNING",
				frameId: null,
				startedAt: new Date("2026-12-07T11:00:00Z"),
			} as never);
			vi.mocked(failStalePrototypeRun).mockResolvedValue(true);

			await expect(
				getRun({
					input: { projectId: "project-1", runId: "run-1" },
					context: ctx,
				}),
			).resolves.toMatchObject({
				status: "FAILED",
				error: "The run timed out",
			});
			expect(failStalePrototypeRun).toHaveBeenCalledWith({
				runId: "run-1",
				startedBefore: new Date("2026-12-07T11:10:00Z"),
				error: "The run timed out",
			});
		} finally {
			vi.useRealTimers();
		}
	});

	it("leaves a run inside the timeout, and one that finished meanwhile, as they are", async () => {
		vi.useFakeTimers({ now: new Date("2026-12-07T12:00:00Z") });
		try {
			vi.mocked(getPrototypeRunInProject).mockResolvedValue({
				...run,
				status: "RUNNING",
				frameId: null,
				startedAt: new Date("2026-12-07T11:50:00Z"),
			} as never);
			await expect(
				getRun({
					input: { projectId: "project-1", runId: "run-1" },
					context: ctx,
				}),
			).resolves.toMatchObject({ status: "RUNNING" });
			expect(failStalePrototypeRun).not.toHaveBeenCalled();

			vi.mocked(getPrototypeRunInProject).mockResolvedValue({
				...run,
				status: "RUNNING",
				frameId: null,
				startedAt: new Date("2026-12-07T11:00:00Z"),
			} as never);
			vi.mocked(failStalePrototypeRun).mockResolvedValue(false);
			await expect(
				getRun({
					input: { projectId: "project-1", runId: "run-1" },
					context: ctx,
				}),
			).resolves.toMatchObject({ status: "RUNNING", error: null });
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("listPrototypeRunsProcedure", () => {
	const run = {
		id: "run-1",
		storyId: "story-1",
		status: "RUNNING",
		error: null,
		frameId: null,
		styleSource: null,
		styleReason: null,
		startedAt: new Date(),
		completedAt: null,
	};

	it("lists the caller's own runs on the feature in the session's organization, needing STORY_READ", async () => {
		vi.mocked(listPrototypeRunsForStory).mockResolvedValue([run] as never);

		await expect(
			listRuns({
				input: { projectId: "project-1", storyId: "story-1" },
				context: ctx,
			}),
		).resolves.toEqual([
			expect.objectContaining({ id: "run-1", status: "RUNNING" }),
		]);
		expect(listPrototypeRunsForStory).toHaveBeenCalledWith({
			storyId: "story-1",
			projectId: "project-1",
			organizationId: "org-a",
			userId: "user-1",
		});
		expect(permissionOf(listPrototypeRunsProcedure)).toBe("story:read");
	});

	it("lists nothing without an organization", async () => {
		await expect(
			listRuns({
				input: { projectId: "project-1", storyId: "story-1" },
				context: { ...ctx, tenantContext: { type: "personal" } },
			}),
		).resolves.toEqual([]);
		expect(listPrototypeRunsForStory).not.toHaveBeenCalled();
	});
});

describe("setFabricUiKitProcedure", () => {
	const kitInput = { projectId: "project-1", usesFabricUiKit: true };

	beforeEach(() => {
		vi.mocked(db.project.update).mockResolvedValue({
			usesFabricUiKit: true,
		} as never);
	});

	it("lets a project admin turn the kit on", async () => {
		vi.mocked(resolveEffectiveProjectPermissions).mockResolvedValue({
			source: "member",
			permissions: ["project:settings:edit"],
		} as never);

		await expect(
			setFabricUiKit({ input: kitInput, context: ctx }),
		).resolves.toEqual({ usesFabricUiKit: true });
		expect(db.project.update).toHaveBeenCalledWith({
			where: { id: "project-1" },
			data: { usesFabricUiKit: true },
			select: { usesFabricUiKit: true },
		});
		expect(permissionOf(setFabricUiKitProcedure)).toBe("project:update");
	});

	it("lets the owner turn it on without the settings grant", async () => {
		vi.mocked(resolveEffectiveProjectPermissions).mockResolvedValue({
			source: "owner",
			permissions: [],
		} as never);
		await expect(
			setFabricUiKit({ input: kitInput, context: ctx }),
		).resolves.toEqual({ usesFabricUiKit: true });
	});

	it("refuses an editor without PROJECT_SETTINGS_EDIT", async () => {
		vi.mocked(resolveEffectiveProjectPermissions).mockResolvedValue({
			source: "member",
			permissions: ["project:update"],
		} as never);
		await expect(
			setFabricUiKit({ input: kitInput, context: ctx }),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(db.project.update).not.toHaveBeenCalled();
	});

	it("refuses while the flag is off, and reads another organization's project as not found", async () => {
		vi.mocked(isFeatureEnabled).mockResolvedValue(false);
		await expect(
			setFabricUiKit({ input: kitInput, context: ctx }),
		).rejects.toMatchObject({ code: "FORBIDDEN" });

		vi.mocked(db.project.findUnique).mockResolvedValue({
			organizationId: "org-b",
		} as never);
		await expect(
			setFabricUiKit({ input: kitInput, context: ctx }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(db.project.update).not.toHaveBeenCalled();
	});
});
