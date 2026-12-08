import { ORPCError } from "@orpc/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
	request: vi.fn(),
	read: vi.fn(),
	rateLimit: vi.fn(),
}));

vi.mock("@repo/api/modules/prototypes/lib/prototype-runs", () => ({
	requestPrototype: m.request,
	readPrototypeRun: m.read,
}));
vi.mock("@repo/api/orpc/procedures", () => ({
	enforceAiRateLimit: m.rateLimit,
}));

import { createPrototypeTools } from "../tools/prototype-tools";
import type { GatewaySession } from "../types";

const session = {
	userId: "user-1",
	email: "dev@example.com",
} as GatewaySession;

function family(
	status: "allowed" | "not-found" | "forbidden",
	organizationId: string | null = "org-1",
) {
	const gate = vi.fn(async () =>
		status === "allowed" ? { status, organizationId } : { status },
	);
	return {
		gate,
		tools: createPrototypeTools({
			resolveGatewayProjectWriteAccessWithHost: gate,
		}),
	};
}

async function call(
	tools: ReturnType<typeof family>["tools"],
	name: string,
	args: Record<string, unknown>,
) {
	const handler = tools.handlers.get(name);
	if (!handler) {
		throw new Error("tool not registered");
	}
	const result = await handler(args, session);
	const text = (result.content[0] as { text: string }).text;
	return { isError: result.isError === true, text };
}

const START = {
	projectId: "project-1",
	featureId: "story-1",
	acknowledgeStyleDisclosure: true,
};

describe("prototype gateway tools (Fizzy #2611)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		m.request.mockResolvedValue({ runId: "run-1", status: "PENDING" });
	});

	it("starts under frames:write, after the person confirms, and reads under frames:read", () => {
		const { tools } = family("allowed");
		expect(
			tools.definitions.find(
				(tool) => tool.name === "fabric_generate_prototype",
			)?._meta,
		).toEqual({ "fabric/confirm": true });
		expect(tools.scopes.fabric_generate_prototype).toEqual({
			scope: "frames:write",
			kind: "write",
		});
		expect(tools.scopes.fabric_get_prototype_run).toEqual({
			scope: "frames:read",
			kind: "read",
		});
	});

	it("starts a run with STORY_UPDATE in the project's host organization", async () => {
		const { tools, gate } = family("allowed");
		const result = await call(tools, "fabric_generate_prototype", {
			...START,
			idea: "  An archive view  ",
		});

		expect(result.isError).toBe(false);
		expect(JSON.parse(result.text)).toMatchObject({
			runId: "run-1",
			status: "PENDING",
		});
		expect(gate).toHaveBeenCalledWith("project-1", session, "STORY_UPDATE");
		expect(m.rateLimit).toHaveBeenCalledWith("user-1", [
			"prototypes",
			"generate",
		]);
		expect(m.request).toHaveBeenCalledWith(
			{
				organizationId: "org-1",
				userId: "user-1",
				userEmail: "dev@example.com",
			},
			{
				projectId: "project-1",
				storyId: "story-1",
				idea: "An archive view",
				acknowledgeStyleDisclosure: true,
			},
		);
	});

	it("requires the disclosure answer as a boolean", async () => {
		const { tools, gate } = family("allowed");
		const result = await call(tools, "fabric_generate_prototype", {
			projectId: "project-1",
			featureId: "story-1",
		});
		expect(result.isError).toBe(true);
		expect(gate).not.toHaveBeenCalled();
		expect(m.request).not.toHaveBeenCalled();
	});

	it("starts nothing for a caller the gate refuses", async () => {
		for (const status of ["not-found", "forbidden"] as const) {
			const { tools } = family(status);
			const result = await call(
				tools,
				"fabric_generate_prototype",
				START,
			);
			expect(result.isError).toBe(true);
		}
		expect(m.rateLimit).not.toHaveBeenCalled();
		expect(m.request).not.toHaveBeenCalled();
	});

	it("refuses a project with no hosting organization", async () => {
		const { tools } = family("allowed", null);
		const result = await call(tools, "fabric_generate_prototype", START);
		expect(result).toEqual({
			isError: true,
			text: expect.stringContaining("organization"),
		});
		expect(m.request).not.toHaveBeenCalled();
	});

	it("reports the shared rules' refusal as the tool's error", async () => {
		m.request.mockRejectedValue(
			new ORPCError("BAD_REQUEST", {
				message:
					"Confirm that the project's style material may be sent to your organization's AI model.",
			}),
		);
		const { tools } = family("allowed");
		const result = await call(tools, "fabric_generate_prototype", {
			...START,
			acknowledgeStyleDisclosure: false,
		});
		expect(result.isError).toBe(true);
		expect(result.text).toContain(
			"Confirm that the project's style material",
		);
	});

	it("reads a run under STORY_READ and points at the page", async () => {
		m.read.mockResolvedValue({
			id: "run-1",
			status: "SUCCEEDED",
			frameId: "frame-1",
		});
		const { tools, gate } = family("allowed");
		const result = await call(tools, "fabric_get_prototype_run", {
			projectId: "project-1",
			runId: "run-1",
		});

		expect(gate).toHaveBeenCalledWith("project-1", session, "STORY_READ");
		expect(m.read).toHaveBeenCalledWith(
			expect.objectContaining({ organizationId: "org-1" }),
			{ projectId: "project-1", runId: "run-1" },
		);
		expect(JSON.parse(result.text)).toMatchObject({
			frameId: "frame-1",
			message: expect.stringContaining("fabric_get_frame"),
		});
	});

	it("sends a project connection to no page tool it does not have", async () => {
		m.read.mockResolvedValue({
			id: "run-1",
			status: "SUCCEEDED",
			frameId: "frame-1",
		});
		const { tools } = family("allowed");
		const handler = tools.handlers.get("fabric_get_prototype_run");
		const result = await handler?.(
			{ projectId: "project-1", runId: "run-1" },
			{ ...session, projectId: "project-1" },
		);
		const body = JSON.parse((result?.content[0] as { text: string }).text);
		expect(body.frameId).toBe("frame-1");
		expect(body.message).toBeUndefined();
	});
});
