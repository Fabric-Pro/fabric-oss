/**
 * A prototype page never declares Fabric tools (Fizzy #2611).
 *
 * A prototype runs generated script on sample data. Every path that can write
 * a page's `metadata.runtime.tools` refuses to give one any, so its script can
 * never read or write real data as whoever opens it: create, full update,
 * duplicate, string edit, a raw workspace-file write, and restore. Pages that
 * are not prototypes keep the behaviour they had.
 *
 * Run with: pnpm --filter @repo/database test __tests__/prototype-frame-guards
 */

import { PROTOTYPE_RUNTIME_TOOLS_REFUSAL } from "@repo/utils/frame-surfaces";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	create: vi.fn(),
	findFirst: vi.fn(),
	findUnique: vi.fn(),
	update: vi.fn(),
	historyCreate: vi.fn(),
	historyFindMany: vi.fn(),
}));

vi.mock("../prisma/client", async (importOriginal) => {
	const agentWorkspaceFile = {
		create: mocks.create,
		findFirst: mocks.findFirst,
		findUnique: mocks.findUnique,
		update: mocks.update,
	};
	const frameEditHistory = {
		create: mocks.historyCreate,
		findMany: mocks.historyFindMany,
	};
	return {
		...(await importOriginal<typeof import("../prisma/client")>()),
		db: {
			agentWorkspaceFile,
			frameEditHistory,
			$transaction: async <T>(body: (tx: unknown) => Promise<T>) =>
				body({
					agentWorkspaceFile,
					frameEditHistory,
					$queryRaw: async () => [],
				}),
		},
	};
});

import {
	editFrameString,
	revertFrameToVersion,
} from "../prisma/queries/frame-edit-history";
import {
	createFrame,
	duplicateFrame,
	type FrameRecord,
	updateFrame,
} from "../prisma/queries/frames";
import { PrototypeFrameToolsRefusedError } from "../prisma/queries/prototype-frame-guard";
import { updateWorkspaceFile } from "../prisma/queries/workspace";

const NOW = new Date("2026-12-07T10:00:00Z");
const blocks = [{ id: "page", type: "html" as const, content: "<p>hi</p>" }];

function documentJson(tools?: string[]) {
	return JSON.stringify(
		{
			version: 1,
			kind: "frame",
			title: "Checkout",
			blocks,
			metadata: tools ? { runtime: { tools } } : {},
		},
		null,
		2,
	);
}

function row(overrides: Record<string, unknown> = {}) {
	return {
		id: "frame-1",
		userId: "user-1",
		organizationId: "org-1",
		projectId: null,
		storyId: null,
		conversationId: null,
		path: "/frames/checkout.frame.json",
		name: "Checkout.frame.json",
		mimeType: "application/vnd.fabric.frame",
		fileType: "FRAME",
		status: "COMPLETE",
		version: 1,
		isPublic: false,
		shareToken: null,
		shareScope: "PRIVATE",
		sourceRunType: "prototype",
		sourceRunId: "run-1",
		authoritySessionId: null,
		providerKeys: [],
		metadata: { frameVersion: 1 },
		content: documentJson(),
		createdAt: NOW,
		updatedAt: NOW,
		...overrides,
	};
}

function record(overrides: Partial<FrameRecord> = {}): FrameRecord {
	return {
		id: "frame-1",
		conversationId: null,
		userId: "user-1",
		organizationId: "org-1",
		projectId: undefined,
		storyId: undefined,
		path: "/frames/checkout.frame.json",
		name: "Checkout.frame.json",
		title: "Checkout",
		description: undefined,
		kind: "frame",
		contentType: "application/vnd.fabric.frame",
		fileType: "FRAME",
		status: "COMPLETE",
		version: 1,
		isPublic: false,
		shareToken: null,
		shareScope: "PRIVATE",
		sourceRunType: "prototype",
		sourceRunId: "run-1",
		authoritySessionId: null,
		providerKeys: [],
		surface: "workspace",
		runtimeTools: [],
		document: { version: 1, kind: "frame", title: "Checkout", blocks },
		createdAt: NOW,
		updatedAt: NOW,
		...overrides,
	} as FrameRecord;
}

beforeEach(() => {
	vi.resetAllMocks();
	mocks.create.mockImplementation(async ({ data }) => row(data));
	mocks.update.mockImplementation(async ({ data }) => row(data));
	mocks.historyCreate.mockImplementation(async ({ data }) => ({
		id: "edit-1",
		editedAt: NOW,
		...data,
	}));
});

describe("createFrame", () => {
	it("refuses a prototype that declares tools, before writing", async () => {
		await expect(
			createFrame({
				userId: "user-1",
				organizationId: "org-1",
				title: "Checkout",
				blocks,
				sourceRunType: "prototype",
				runtimeTools: ["fabric_page_data_get"],
			}),
		).rejects.toBeInstanceOf(PrototypeFrameToolsRefusedError);
		expect(mocks.create).not.toHaveBeenCalled();
	});

	it("still writes tools for a page that is not a prototype", async () => {
		await createFrame({
			userId: "user-1",
			organizationId: "org-1",
			title: "Checkout",
			blocks,
			sourceRunType: "MCP_GATEWAY",
			runtimeTools: ["fabric_page_data_get"],
		});
		const content = JSON.parse(mocks.create.mock.calls[0][0].data.content);
		expect(content.metadata.runtime.tools).toEqual([
			"fabric_page_data_get",
		]);
	});
});

describe("updateFrame", () => {
	it("refuses tools on a prototype and writes nothing", async () => {
		mocks.findFirst.mockResolvedValue(row());
		await expect(
			updateFrame({
				id: "frame-1",
				userId: "user-1",
				organizationId: "org-1",
				runtimeTools: ["connected:github/list_issues"],
			}),
		).rejects.toBeInstanceOf(PrototypeFrameToolsRefusedError);
		expect(mocks.update).not.toHaveBeenCalled();
	});

	it("lets a prototype be edited without tools", async () => {
		mocks.findFirst.mockResolvedValue(row());
		const updated = await updateFrame({
			id: "frame-1",
			userId: "user-1",
			organizationId: "org-1",
			title: "Checkout v2",
			runtimeTools: [],
		});
		expect(updated?.runtimeTools).toEqual([]);
		expect(mocks.update).toHaveBeenCalledTimes(1);
	});

	it("still gives tools to a page that is not a prototype", async () => {
		mocks.findFirst.mockResolvedValue(
			row({ sourceRunType: "MCP_GATEWAY" }),
		);
		const updated = await updateFrame({
			id: "frame-1",
			userId: "user-1",
			organizationId: "org-1",
			runtimeTools: ["fabric_page_data_get"],
		});
		expect(updated?.runtimeTools).toEqual(["fabric_page_data_get"]);
	});
});

describe("duplicateFrame", () => {
	it("keeps a prototype's copy a prototype with no tools", async () => {
		await duplicateFrame({
			original: record(),
			userId: "user-2",
			organizationId: "org-1",
			sourceRunType: "MCP_GATEWAY",
		});
		const data = mocks.create.mock.calls[0][0].data;
		expect(data.sourceRunType).toBe("prototype");
		expect(JSON.parse(data.content).metadata.runtime).toBeUndefined();
	});

	it("refuses a prototype copy asked to declare tools", async () => {
		await expect(
			duplicateFrame({
				original: record(),
				userId: "user-2",
				organizationId: "org-1",
				runtimeTools: ["fabric_page_data_get"],
			}),
		).rejects.toBeInstanceOf(PrototypeFrameToolsRefusedError);
		expect(mocks.create).not.toHaveBeenCalled();
	});

	it("leaves a copy of any other page to its caller", async () => {
		await duplicateFrame({
			original: record({ sourceRunType: "MCP_GATEWAY" }),
			userId: "user-2",
			organizationId: "org-1",
			sourceRunType: "MCP_GATEWAY",
			runtimeTools: ["fabric_page_data_get"],
		});
		const data = mocks.create.mock.calls[0][0].data;
		expect(data.sourceRunType).toBe("MCP_GATEWAY");
		expect(JSON.parse(data.content).metadata.runtime.tools).toEqual([
			"fabric_page_data_get",
		]);
	});
});

describe("editFrameString", () => {
	const injectTools = {
		frameId: "frame-1",
		userId: "user-1",
		organizationId: "org-1",
		oldString: '"metadata": {}',
		newString:
			'"metadata": {"runtime": {"tools": ["fabric_page_data_get"]}}',
	};

	it("refuses an edit that would give a prototype tools", async () => {
		mocks.findFirst.mockResolvedValue(row());
		const result = await editFrameString(injectTools);
		expect(result).toMatchObject({
			success: false,
			error: PROTOTYPE_RUNTIME_TOOLS_REFUSAL,
		});
		expect(mocks.update).not.toHaveBeenCalled();
		expect(mocks.historyCreate).not.toHaveBeenCalled();
	});

	it("applies the same edit to a page that is not a prototype", async () => {
		mocks.findFirst.mockResolvedValue(
			row({ sourceRunType: "MCP_GATEWAY" }),
		);
		const result = await editFrameString(injectTools);
		expect(result.success).toBe(true);
		expect(mocks.update).toHaveBeenCalledTimes(1);
	});
});

describe("updateWorkspaceFile", () => {
	it("refuses content that gives a prototype frame row tools", async () => {
		mocks.findUnique.mockResolvedValue({
			fileType: "FRAME",
			sourceRunType: "prototype",
		});
		await expect(
			updateWorkspaceFile("frame-1", {
				content: documentJson(["fabric_page_data_get"]),
			}),
		).rejects.toBeInstanceOf(PrototypeFrameToolsRefusedError);
		expect(mocks.update).not.toHaveBeenCalled();
	});

	it("writes a prototype frame row whose content declares no tools", async () => {
		mocks.findUnique.mockResolvedValue({
			fileType: "FRAME",
			sourceRunType: "prototype",
		});
		await updateWorkspaceFile("frame-1", { content: documentJson() });
		expect(mocks.update).toHaveBeenCalledTimes(1);
	});

	it("writes the same content to a frame row that is not a prototype", async () => {
		mocks.findUnique.mockResolvedValue({
			fileType: "FRAME",
			sourceRunType: "MCP_GATEWAY",
		});
		await updateWorkspaceFile("frame-1", {
			content: documentJson(["fabric_page_data_get"]),
		});
		expect(mocks.update).toHaveBeenCalledTimes(1);
	});

	it("does not read the row for a rename", async () => {
		await updateWorkspaceFile("frame-1", { name: "Renamed" });
		expect(mocks.findUnique).not.toHaveBeenCalled();
		expect(mocks.update).toHaveBeenCalledTimes(1);
	});
});

describe("revertFrameToVersion", () => {
	it("restores a prototype with no tools, even from a version that had some", async () => {
		mocks.findFirst.mockResolvedValue(row());
		mocks.historyFindMany.mockResolvedValue([
			{
				id: "edit-0",
				frameId: "frame-1",
				editType: "full_update",
				contentSnapshot: documentJson(["fabric_page_data_get"]),
				editedBy: "user-1",
				editedAt: NOW,
			},
		]);
		const result = await revertFrameToVersion({
			frameId: "frame-1",
			userId: "user-1",
			organizationId: "org-1",
			toVersion: 1,
		});
		expect(result.success).toBe(true);
		const written = mocks.update.mock.calls[0][0].data.content;
		expect(JSON.parse(written).metadata.runtime).toBeUndefined();
	});
});
