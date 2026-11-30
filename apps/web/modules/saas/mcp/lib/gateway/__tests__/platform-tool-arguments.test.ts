import { readFileSync } from "node:fs";
import { RETIRED_TYPE_MESSAGE } from "@repo/utils/document-type-catalog";
import { generationOwnedStatusMessage } from "@repo/utils/generation-run-guard";
import { beforeEach, expect, it, vi } from "vitest";

const recordRefusalAudit = vi.hoisted(() => vi.fn());
const scheduleAudit = vi.hoisted(() =>
	vi.fn<(write: Promise<unknown>) => void>(),
);
vi.mock("@repo/api/modules/weave/lib/run-in-background", () => ({
	runInBackground: scheduleAudit,
}));

const mocks = vi.hoisted(() => ({
	getProjectAccessContext: vi.fn(),
	listStoryStatuses: vi.fn(),
	resolveProjectAccess: vi.fn(),
	createDocument: vi.fn(),
	checkAuthority: vi.fn(),
	consumeRequestGrant: vi.fn(),
	getStorySummaryById: vi.fn(),
	getFeatureVersions: vi.fn(),
	getFeatureVersion: vi.fn(),
	listDecisionLogThreads: vi.fn(),
	listAgentRuns: vi.fn(),
	searchAgentRuns: vi.fn(),
	listQualityRuns: vi.fn(),
	assemble: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	recordAuditForPlatformArgumentRefusal: recordRefusalAudit,
	...mocks,
	isOrganizationLive: async () => true,
	hasPermission: () => true,
	Permissions: { PROJECT_UPDATE: "project:update" },
	findOpenBacklogTitleCollision: vi.fn(),
	isProjectSoftDeleted: async () => false,
}));

vi.mock("@repo/api/modules/v1/instruction-direct-repository", () => ({
	getDirectRepositoryState: vi.fn(),
}));

vi.mock("@repo/api/modules/agent-deployments/lib/run-commands", () => ({
	listAgentRunCommand: mocks.listAgentRuns,
}));
vi.mock("@repo/api/modules/agent-deployments/lib/run-history", () => ({
	searchAgentRunCommand: mocks.searchAgentRuns,
}));
vi.mock("@repo/api/modules/context-quality/lib/saved-commands", () => ({
	listContextQualityRuns: mocks.listQualityRuns,
}));
vi.mock("@repo/rag/lib/context-continuity", () => ({
	assembleSelectedContext: mocks.assemble,
}));

import {
	authorizePlatformToolCall,
	executePlatformTool,
	PLATFORM_TOOL_DEFINITIONS,
} from "../platform-tools";
import { recordPlatformArgumentRefusal } from "../record-platform-argument-refusal";
import type { GatewaySession } from "../types";

const session: GatewaySession = {
	sessionId: "example-session",
	userId: "example-user",
	organizationId: "example-org",
	userName: "Example Developer",
	email: "dev@example.com",
	role: "user",
	credential: "organization-key",
	scopes: ["*"],
	createdAt: new Date("2026-01-01T00:00:00Z"),
	expiresAt: new Date("2026-01-02T00:00:00Z"),
};
const projectId = "example-project";
const featureId = "example-story";
const invalidId = { in: ["example-a", "example-b"] };

beforeEach(() => {
	vi.resetAllMocks();
	mocks.getProjectAccessContext.mockResolvedValue({
		organizationId: session.organizationId,
	});
	mocks.listStoryStatuses.mockResolvedValue([]);
	mocks.resolveProjectAccess.mockResolvedValue({
		isVisible: true,
		organizationId: session.organizationId,
		source: "owner",
	});
});

function warningFields(calls: unknown[][]): unknown {
	expect(calls).toHaveLength(1);
	const [[line, ...extra]] = calls;
	expect(extra).toEqual([]);
	expect(line).toEqual(expect.any(String));
	const prefix = "[Fabric MCP] Platform tool argument type refused ";
	expect(line).toEqual(expect.stringContaining(prefix));
	expect(line).not.toMatch(/[\r\n]/);
	return JSON.parse((line as string).slice(prefix.length));
}

it("records only schema diagnostics and the authenticated actor for a nested argument refusal", async () => {
	using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	const toolName = "fabric_assemble_project_context";
	const result = await executePlatformTool(
		toolName,
		{
			projectId: "example-project-value",
			selections: [
				{
					sourceKind: "workspace_document",
					sourceId: { example: "example-offending-value" },
				},
			],
		},
		{ ...session, userId: "example-nested-actor" },
	);
	const metadata = {
		toolName,
		argumentPath: "selections[].sourceId",
		expectedType: "string",
		receivedType: "object",
		transport: "mcp-gateway",
		authKind: "organization-key",
	};
	expect(result.isError).toBe(true);
	expect(mocks.assemble).not.toHaveBeenCalled();
	await vi.waitFor(() => expect(recordRefusalAudit).toHaveBeenCalledTimes(1));
	expect(recordRefusalAudit).toHaveBeenCalledWith({
		action: "mcp.tool.argument_type_denied",
		category: "mcp",
		severity: "warning",
		outcome: "failure",
		organizationId: "example-org",
		actor: {
			type: "api_key",
			userId: "example-nested-actor",
			emailSnapshot: "dev@example.com",
			nameSnapshot: "Example Developer",
		},
		metadata,
	});
	expect(warningFields(warn.mock.calls)).toEqual({
		...metadata,
		userId: "example-nested-actor",
	});
	expect(
		JSON.stringify([recordRefusalAudit.mock.calls, warn.mock.calls]),
	).not.toMatch(/example-(?:offending|project)-value/);
});

it("keeps the tool error when audit dispatch fails", async () => {
	using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	const write = Promise.withResolvers<void>();
	recordRefusalAudit.mockReturnValueOnce(write.promise);
	const result = await executePlatformTool(
		"fabric_get_project_statuses",
		{
			projectId: false,
		},
		{ ...session, userId: "example-write-failure" },
	);
	expect(JSON.parse(result.content[0].text).error).toBe(
		"Invalid arguments: data/projectId must be string",
	);
	await vi.waitFor(() => expect(recordRefusalAudit).toHaveBeenCalledTimes(1));
	expect(scheduleAudit).toHaveBeenCalledTimes(1);
	const [[scheduledWrite]] = scheduleAudit.mock.calls;
	write.reject(new TypeError("example-secret-query-parameter"));
	await expect(scheduledWrite).resolves.toBeUndefined();
	expect(warn).toHaveBeenCalledTimes(2);
	expect(warn.mock.calls[1]).toEqual([
		"[Fabric MCP] mcp.tool.argument_type_denied audit dispatch failed: TypeError",
	]);
});

it.each([
	{ error: "example-secret", expected: "NonError" },
	{
		error: Object.assign(new Error("example-secret"), {
			constructor: { name: "example-secret" },
		}),
		expected: "Error",
	},
])(
	"limits the reported class for an unrecognized rejection",
	async ({ error, expected }) => {
		using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		recordRefusalAudit.mockRejectedValueOnce(error);
		recordPlatformArgumentRefusal(session, {
			toolName: "example_tool",
			argumentPath: "examplePath",
			expectedType: "string",
			receivedType: "object",
			transport: "mcp-gateway",
		});
		await vi.waitFor(() => expect(scheduleAudit).toHaveBeenCalledTimes(1));
		await expect(scheduleAudit.mock.calls[0][0]).resolves.toBeUndefined();
		expect(warn.mock.calls[1]).toEqual([
			`[Fabric MCP] mcp.tool.argument_type_denied audit dispatch failed: ${expected}`,
		]);
	},
);

function assemblyRefusal(index: number, userId: string) {
	return executePlatformTool(
		"fabric_assemble_project_context",
		{
			projectId,
			selections: [
				...Array.from({ length: index }, () => ({
					sourceKind: "project_context",
					sourceId: "example-source",
				})),
				{ sourceKind: "project_context", sourceId: false },
			],
		},
		{ ...session, userId },
	);
}

async function flushRefusals() {
	await Promise.all(scheduleAudit.mock.calls.map(([write]) => write));
}

it("keeps another caller's first refusal eligible after repeated refusals", async () => {
	using _now = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
	using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	for (let index = 0; index < 256; index++) {
		await assemblyRefusal(index, "example-repeat-actor");
	}
	const result = await assemblyRefusal(0, "example-independent-actor");
	expect(result.isError).toBe(true);
	await flushRefusals();
	expect(recordRefusalAudit).toHaveBeenCalledWith(
		expect.objectContaining({
			actor: expect.objectContaining({
				userId: "example-independent-actor",
			}),
		}),
	);
	expect(warn).toHaveBeenCalledTimes(257);
});

it("uses the same ledger identity and warning path for different array positions", async () => {
	using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	for (const index of [0, 2]) {
		const result = await assemblyRefusal(index, "example-array-actor");
		expect(result.isError).toBe(true);
	}
	await flushRefusals();
	expect(recordRefusalAudit).toHaveBeenCalledTimes(2);
	expect(recordRefusalAudit.mock.calls[0]).toEqual(
		recordRefusalAudit.mock.calls[1],
	);
	for (const call of warn.mock.calls) {
		expect(warningFields([call])).toMatchObject({
			argumentPath: "selections[].sourceId",
		});
	}
});

it("dispatches distinct callers without retaining their refusal keys in process memory", async () => {
	using _now = vi.spyOn(Date, "now").mockReturnValue(1_800_000_120_000);
	using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	using setAdd = vi.spyOn(Set.prototype, "add");
	using mapSet = vi.spyOn(Map.prototype, "set");
	for (let index = 0; index < 300; index++) {
		await executePlatformTool(
			"fabric_get_project_statuses",
			{ projectId: false },
			{
				...session,
				userId: `example-memory-actor-${index}`,
			},
		);
	}
	await flushRefusals();
	expect(
		[...setAdd.mock.calls, ...mapSet.mock.calls].filter(
			([key]) =>
				typeof key === "string" &&
				key.includes("example-memory-actor-"),
		),
	).toHaveLength(0);
	expect(recordRefusalAudit).toHaveBeenCalledTimes(300);
	expect(warn).toHaveBeenCalledTimes(300);
});

it("bounds tool and path labels and removes control characters", async () => {
	using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	recordPlatformArgumentRefusal(
		{ ...session, userId: "example-label-actor" },
		{
			toolName: `fabric_\n${"x".repeat(300)}`,
			argumentPath: `fields.\n${"x".repeat(300)}`,
			expectedType: "string",
			receivedType: "object",
			transport: "mcp-gateway",
		},
	);
	await Promise.all(scheduleAudit.mock.calls.map(([write]) => write));
	const labels = {
		toolName: `fabric__${"x".repeat(120)}`,
		argumentPath: `fields._${"x".repeat(248)}`,
	};
	expect(recordRefusalAudit).toHaveBeenCalledWith(
		expect.objectContaining({ metadata: expect.objectContaining(labels) }),
	);
	expect(warningFields(warn.mock.calls)).toMatchObject(labels);
});

it.each([
	{
		label: "bound project",
		toolName: "fabric_get_project_statuses",
		binding: { projectId },
		credential: "organization-key" as const,
		scopes: ["*"],
	},
	{
		label: "OAuth approval",
		toolName: "fabric_complete_task",
		binding: {},
		credential: "oauth" as const,
		scopes: ["mcp:read"],
	},
])(
	"records an argument refusal during $label authorization",
	async ({ toolName, binding, credential, scopes }) => {
		using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const userId = `example-${credential}-actor`;
		const result = await executePlatformTool(
			toolName,
			{ projectId: false },
			{
				...session,
				...binding,
				credential,
				scopes,
				userId,
			},
		);
		expect(result.isError).toBe(true);
		await Promise.all(scheduleAudit.mock.calls.map(([write]) => write));
		expect(recordRefusalAudit).toHaveBeenCalledWith(
			expect.objectContaining({
				actor: expect.objectContaining({
					type: credential === "oauth" ? "user" : "api_key",
					userId,
				}),
				metadata: expect.objectContaining({
					toolName,
					argumentPath: "projectId",
					authKind: credential,
				}),
			}),
		);
		expect(warn).toHaveBeenCalledTimes(1);
	},
);

it("records the argument refusal only when it is the tool's response", async () => {
	using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	const actor = { ...session, userId: "example-scope-actor" };
	const args = { projectId: false };
	const blocked = await executePlatformTool(
		"fabric_get_project_statuses",
		args,
		{ ...actor, scopes: [] },
	);
	expect(JSON.parse(blocked.content[0].text).error).toContain(
		"scope required",
	);
	expect(scheduleAudit).not.toHaveBeenCalled();
	expect(warn).not.toHaveBeenCalled();
	const refused = await executePlatformTool(
		"fabric_get_project_statuses",
		args,
		actor,
	);
	expect(JSON.parse(refused.content[0].text).error).toContain(
		"Invalid arguments",
	);
	await Promise.all(scheduleAudit.mock.calls.map(([write]) => write));
	expect(recordRefusalAudit).toHaveBeenCalledTimes(1);
	expect(warn).toHaveBeenCalledTimes(1);
});

it.each([
	{
		args: { expectedVersion: 2, documentId: false },
		field: "documentId",
		expectedType: "string",
		receivedType: "boolean",
	},
	{
		args: { documentId: [] },
		field: "documentId",
		expectedType: "string",
		receivedType: "array",
	},
	{
		args: { documentId: null },
		field: "documentId",
		expectedType: "string",
		receivedType: "null",
	},
	{
		args: { expectedVersion: 1.5 },
		field: "expectedVersion",
		expectedType: "null | integer",
		receivedType: "number",
	},
])(
	"labels the refused $receivedType at $field after checking allowed types",
	async ({ args, field, expectedType, receivedType }) => {
		using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const result = await executePlatformTool(
			"fabric_update_document",
			args,
			{
				...session,
				userId: `example-type-${receivedType}`,
			},
		);
		expect(result.isError).toBe(true);
		await Promise.all(scheduleAudit.mock.calls.map(([write]) => write));
		const details = { argumentPath: field, expectedType, receivedType };
		expect(recordRefusalAudit).toHaveBeenCalledWith(
			expect.objectContaining({
				metadata: expect.objectContaining(details),
			}),
		);
		expect(warningFields(warn.mock.calls)).toMatchObject(details);
	},
);

const invalidCalls: [string, string, Record<string, unknown>][] = [
	["fabric_get_project_statuses", "projectId", { projectId: invalidId }],
	[
		"fabric_get_feature_versions",
		"featureId",
		{ projectId, featureId: invalidId },
	],
	[
		"fabric_get_feature_versions",
		"version",
		{ projectId, featureId, version: "2" },
	],
	[
		"fabric_update_document",
		"expectedVersion",
		{ documentId: "example-doc", expectedVersion: 1.5 },
	],
	[
		"fabric_complete_task",
		"completed",
		{ projectId, taskId: "example-task", completed: "false" },
	],
	["fabric_request_authority", "providers", { providers: {} }],
	["fabric_request_authority", "/providers/0", { providers: [[]] }],
	[
		"fabric_request_authority",
		"accessLevel",
		{
			providers: [
				{ providerKey: "example-provider", accessLevel: false },
			],
		},
	],
	[
		"fabric_assemble_project_context",
		"/selections/0/offset",
		{
			projectId,
			selections: [
				{
					sourceKind: "workspace_document",
					workspaceId: "example-workspace",
					documentId: "example-document",
					offset: "1",
				},
			],
		},
	],
	[
		"fabric_assemble_project_context",
		"/selections/0/sourceId",
		{
			projectId,
			selections: [
				{ sourceKind: "project_context", sourceId: invalidId },
			],
		},
	],
];

it.each(invalidCalls)(
	"refuses %s with invalid %s",
	async (tool, field, args) => {
		const result = await executePlatformTool(tool, args, session);
		expect(result.isError).toBe(true);
		expect(JSON.parse(result.content[0].text).error).toContain(
			"Invalid arguments",
		);
		expect(JSON.parse(result.content[0].text).error).toContain(field);
		expect(mocks.getProjectAccessContext).not.toHaveBeenCalled();
	},
);

it.each(
	PLATFORM_TOOL_DEFINITIONS.map(({ name, inputSchema }) => ({
		name,
		field: Object.keys(inputSchema?.properties ?? {}).find((key) =>
			/(?:^id$|Ids?$)/.test(key),
		),
	})),
)("validates arguments to $name", async ({ name, field }) => {
	const args = field
		? { [field]: 37 }
		: ([] as unknown as Record<string, unknown>);
	const result = await executePlatformTool(name, args, session);
	expect(result.isError).toBe(true);
	expect(JSON.parse(result.content[0].text).error).toContain(
		"Invalid arguments",
	);
	expect(JSON.parse(result.content[0].text).error).toContain(
		field ?? "must be object",
	);
});

it("rejects a call whose tool has no schema", async () => {
	const result = await executePlatformTool(
		"fabric_example_unregistered",
		{},
		session,
	);
	expect(result.isError).toBe(true);
	expect(JSON.parse(result.content[0].text).error).toContain(
		"Unknown platform tool",
	);
});

it("accepts a string project ID and client metadata", async () => {
	const result = await executePlatformTool(
		"fabric_get_project_statuses",
		{
			projectId,
			clientContext: "example-client",
		},
		session,
	);
	expect(result.isError).toBeFalsy();
	expect(mocks.getProjectAccessContext).toHaveBeenCalledWith(
		projectId,
		session.userId,
	);
	expect(mocks.listStoryStatuses).toHaveBeenCalledWith(projectId);
});

it("uses the project binding when the project ID is omitted", async () => {
	const result = await executePlatformTool(
		"fabric_get_project_statuses",
		{},
		{ ...session, projectId },
	);
	expect(result.isError).toBeFalsy();
	expect(mocks.listStoryStatuses).toHaveBeenCalledWith(projectId);
});

it.each([invalidId, [], false, 37].map((id) => ({ id })))(
	"validates an explicit project ID on a bound connection",
	async ({ id }) => {
		const result = await executePlatformTool(
			"fabric_get_project_statuses",
			{ projectId: id },
			{ ...session, projectId },
		);
		expect(JSON.parse(result.content[0].text).error).toContain(
			"Invalid arguments",
		);
		expect(mocks.getProjectAccessContext).not.toHaveBeenCalled();
	},
);

it.each([[], "example-arguments", null].map((args) => ({ args })))(
	"refuses non-object arguments on a bound connection (%j)",
	async ({ args }) => {
		const result = await executePlatformTool(
			"fabric_get_project_statuses",
			args as unknown as Record<string, unknown>,
			{ ...session, projectId },
		);
		expect(JSON.parse(result.content[0].text).error).toMatch(
			/Invalid arguments:.*must be object/,
		);
		expect(mocks.getProjectAccessContext).not.toHaveBeenCalled();
	},
);

it("refuses invalid arguments before checking or consuming request approval", async () => {
	mocks.checkAuthority.mockResolvedValue({
		authorized: true,
		grant: { kind: "REQUEST", id: "example-grant" },
	});
	mocks.consumeRequestGrant.mockResolvedValue({ consumed: true });
	const result = await executePlatformTool(
		"fabric_complete_task",
		{ projectId: invalidId, taskId: "example-task" },
		{
			...session,
			credential: "oauth",
			scopes: ["mcp:read"],
		},
	);
	expect(JSON.parse(result.content[0].text).error).toContain(
		"Invalid arguments",
	);
	expect(mocks.checkAuthority).not.toHaveBeenCalled();
	expect(mocks.consumeRequestGrant).not.toHaveBeenCalled();
});

it.each([
	["modules/saas/mcp/lib/gateway-endpoint.ts", "toolName, toolArgs, session"],
	["app/mcp/route.ts", 'name, args, gatewaySession, "mcp-http"'],
	[
		"app/api/mcp-app/call-tool/route.ts",
		'toolName, toolArgs, gatewaySession, "mcp-app"',
	],
])(
	"routes both platform call paths in %s through shared authorization",
	async (file, call) => {
		const source = readFileSync(file, "utf8").replace(/\s+/g, " ");
		for (const dispatch of [
			"authorizePlatformToolCall",
			"executePlatformTool",
		]) {
			expect(source).toMatch(
				new RegExp(`\\b${dispatch}\\( ?${call}(?:, )?\\)`),
			);
		}
		const args = { projectId: invalidId };
		const direct = await executePlatformTool(
			"fabric_get_project_statuses",
			args,
			session,
		);
		const durable = await authorizePlatformToolCall(
			"fabric_get_project_statuses",
			args,
			session,
		);
		expect(direct.isError).toBe(true);
		expect(JSON.parse(direct.content[0].text).error).toMatch(
			/Invalid arguments:.*projectId/,
		);
		expect(durable).toEqual({ ok: false, result: direct });
		expect(mocks.getProjectAccessContext).not.toHaveBeenCalled();
	},
);

it.each(["decisions", "versions", "version"])(
	"uses the verified story ID to read %s",
	async (kind) => {
		const verifiedId = "example-verified-story";
		mocks.getStorySummaryById.mockResolvedValue({ id: verifiedId });
		mocks.listDecisionLogThreads.mockImplementation(
			async ({ userStoryId }) =>
				userStoryId === verifiedId
					? []
					: [{ root: { status: "OPEN" }, replies: [] }],
		);
		mocks.getFeatureVersions.mockImplementation(async (id) => ({
			versions: id === verifiedId ? [] : [{ version: 2 }],
			total: id === verifiedId ? 0 : 1,
			hasMore: false,
		}));
		mocks.getFeatureVersion.mockImplementation(async (id) =>
			id === verifiedId ? null : { version: 2 },
		);

		const result = await executePlatformTool(
			kind === "decisions"
				? "fabric_get_feature_decisions"
				: "fabric_get_feature_versions",
			{
				projectId,
				featureId,
				...(kind === "version" ? { version: 2 } : {}),
			},
			session,
		);
		expect(mocks.getStorySummaryById).toHaveBeenCalledWith(
			featureId,
			projectId,
		);
		const body = JSON.parse(result.content[0].text);
		if (kind === "decisions") {
			expect(body.threads).toEqual([]);
		} else if (kind === "versions") {
			expect(body.versions).toEqual([]);
		} else {
			expect(body.error).toContain("Version 2 not found");
		}
	},
);

it.each([
	{
		name: "fabric_list_agent_runs",
		args: { instanceId: "example-agent" },
		command: mocks.listAgentRuns,
		limit: 20,
	},
	{
		name: "fabric_search_agent_runs",
		args: {},
		command: mocks.searchAgentRuns,
		limit: 25,
	},
	{
		name: "fabric_list_context_quality_runs",
		args: { projectId },
		command: mocks.listQualityRuns,
		limit: 20,
	},
])(
	"$name applies the handler's default limit",
	async ({ name, args, command, limit }) => {
		command.mockResolvedValue({ runs: [] });
		const result = await executePlatformTool(name, args, session);
		expect(result.isError).toBeFalsy();
		expect(command).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ limit }),
		);
	},
);

it("applies context selection defaults and leaves durable metadata in the transport", async () => {
	const selections = [
		{ sourceKind: "project_context", sourceId: "example-source" },
		{
			sourceKind: "workspace_document",
			workspaceId: "example-workspace",
			documentId: "example-document",
		},
	];
	mocks.assemble.mockResolvedValue({ sources: [] });
	const result = await executePlatformTool(
		"fabric_assemble_project_context",
		{
			projectId,
			selections,
			_durable: true,
			_idempotencyKey: "example-key",
		},
		session,
	);
	expect(result.isError).toBeFalsy();
	expect(mocks.assemble).toHaveBeenCalledWith(
		{
			userId: session.userId,
			organizationId: session.organizationId,
			projectId,
		},
		{
			selections: [
				{ ...selections[0], required: true },
				{ ...selections[1], required: true, offset: 0 },
			],
		},
	);
});

it("uses the project binding for a null project ID", async () => {
	const result = await executePlatformTool(
		"fabric_get_project_statuses",
		{ projectId: null },
		{ ...session, projectId },
	);
	expect(result.isError).toBeFalsy();
	expect(mocks.getProjectAccessContext).toHaveBeenCalledWith(
		projectId,
		session.userId,
	);
	expect(mocks.listStoryStatuses).toHaveBeenCalledWith(projectId);
});

it("refuses a null project ID when the connection supplies no project", async () => {
	const result = await executePlatformTool(
		"fabric_get_project_statuses",
		{ projectId: null },
		session,
	);
	expect(JSON.parse(result.content[0].text).error).toMatch(
		/Invalid arguments:.*projectId/,
	);
	expect(mocks.getProjectAccessContext).not.toHaveBeenCalled();
});

it("clamps the page tool list limit", async () => {
	const run = (limit: number) =>
		executePlatformTool("fabric_list_page_tools", { limit }, session);
	const result = await run(999);
	expect(result.isError).toBeFalsy();
	expect(result).toEqual(await run(50));
});

const exampleChange = { op: "put", path: "example.md", content: "Example" };
const exampleDocument = { projectId, title: "Example", content: "Example" };
it.each([
	{
		label: "generation-owned status code",
		tool: "fabric_create_document",
		args: { ...exampleDocument, type: "PRD", status: "GENERATING" },
		message: `${generationOwnedStatusMessage("GENERATING")} (DOCUMENT_STATUS_GENERATION_OWNED)`,
	},
	{
		label: "retired document type",
		tool: "fabric_create_document",
		args: { ...exampleDocument, type: "USER_STORY" },
		message: RETIRED_TYPE_MESSAGE,
	},
	{
		label: "organization-only explanation",
		tool: "fabric_switch_organization",
		args: { organizationId: null },
		message:
			"organizationId is required. Fabric is organization-only: a session always runs inside one organization, and there is no personal context to switch back to. Call fabric_list_organizations and pass one of the organization IDs it returns.",
	},
	{
		label: "proposal item limit",
		tool: "fabric_propose_project_instruction_change",
		args: {
			projectId,
			baseSnapshotId: "example-snapshot",
			changes: Array.from({ length: 51 }, () => exampleChange),
		},
		message:
			"Too many changes (51 > 50). A change set this large is a replacement rather than an edit; upload the folder from the project's Coding Instructions tab.",
	},
	{
		label: "proposal base explanation",
		tool: "fabric_propose_project_instruction_change",
		args: { projectId, changes: [exampleChange] },
		message:
			"Pass nativeBase for repository instructions, or baseSnapshotId for uploaded instructions, from the read tools. Both cannot be supplied together.",
	},
	{
		label: "feature priority options",
		tool: "fabric_create_feature",
		args: { projectId, title: "Example", priority: "P1" },
		message:
			'priority must be one of P0_CRITICAL, P1_HIGH, P2_MEDIUM, P3_LOW (received "P1")',
	},
])("preserves the handler's $label", async ({ tool, args, message }) => {
	const callSession = { ...session };
	const result = await executePlatformTool(tool, args, callSession);
	expect(result.isError).toBe(true);
	expect(JSON.parse(result.content[0].text)).toEqual({ error: message });
	expect(callSession.organizationId).toBe(session.organizationId);
	expect(mocks.createDocument).not.toHaveBeenCalled();
});

it("uses the same ledger identity for different typed map keys", async () => {
	using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.resetModules();
	const platform = await import("../platform-tools");
	const tool = platform.PLATFORM_TOOL_DEFINITIONS.find(
		({ name }) => name === "fabric_list_organizations",
	);
	if (!tool) {
		throw new Error("Missing organizations tool");
	}
	const original = tool.inputSchema;
	try {
		tool.inputSchema = {
			type: "object",
			properties: {
				entries: {
					additionalProperties: { type: "string" },
				},
			},
		};
		for (const key of [
			"example-map-key-one",
			`example-map-key-two\n${"x".repeat(300)}`,
		]) {
			const result = await platform.executePlatformTool(
				tool.name,
				{ entries: { [key]: false } },
				{ ...session, userId: "example-map-actor" },
			);
			expect(result.isError).toBe(true);
		}
		expect(warn).toHaveBeenCalledTimes(2);
		await Promise.all(scheduleAudit.mock.calls.map(([write]) => write));
		const labels = {
			argumentPath: "entries[*]",
			expectedType: "string",
			receivedType: "boolean",
		};
		expect(recordRefusalAudit).toHaveBeenCalledWith(
			expect.objectContaining({
				metadata: expect.objectContaining(labels),
			}),
		);
		expect(recordRefusalAudit).toHaveBeenCalledTimes(2);
		expect(recordRefusalAudit.mock.calls[0]).toEqual(
			recordRefusalAudit.mock.calls[1],
		);
		for (const call of warn.mock.calls) {
			expect(warningFields([call])).toMatchObject(labels);
		}
		expect(
			JSON.stringify([recordRefusalAudit.mock.calls, warn.mock.calls]),
		).not.toContain("example-map-key");
	} finally {
		tool.inputSchema = original;
	}
});
