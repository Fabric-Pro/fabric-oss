import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	lookup: vi.fn(),
	canRead: vi.fn(),
	authorize: vi.fn(),
	eventStream: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	db: { agentDeploymentExecution: { findFirst: h.lookup } },
}));
vi.mock("../get-execution", () => ({
	canReadAgentExecution: h.canRead,
	authorizeAgentExecutionStream: h.authorize,
}));
vi.mock("../../lib/execution-stream", () => ({
	createExecutionEventStream: h.eventStream,
}));

import type { ExternalApiContext, ExternalApiVariables } from "../../types";
import { createExecutionStreamHandler } from "../stream-execution";

const actor: ExternalApiContext = {
	userId: "example-user",
	organizationId: "example-org",
	keyType: "organization",
	keyId: "example-key",
	keyPrefix: "example",
	scopes: ["agents:stream"],
};
const tenantWhere = {
	id: "example-execution",
	organizationId: "example-org",
	userId: "example-user",
};

function textStream(text: string) {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(new TextEncoder().encode(text));
			controller.close();
		},
	});
}

function requestStream() {
	const app = new Hono<{ Variables: ExternalApiVariables }>();
	app.use(async (c, next) => {
		c.set("externalApiContext", actor);
		await next();
	});
	app.get("/executions/:executionId/stream", createExecutionStreamHandler());
	return app.request("/executions/example-execution/stream");
}

beforeEach(() => {
	vi.clearAllMocks();
	h.canRead.mockResolvedValue(true);
	h.authorize.mockImplementation((stream: ReadableStream) => stream);
	h.eventStream.mockReturnValue(textStream("event: example\n\n"));
});

describe("execution stream access", () => {
	it("answers 404 before reading when access is denied", async () => {
		h.canRead.mockResolvedValue(false);

		const response = await requestStream();

		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({
			error: "Execution not found",
		});
		expect(h.canRead).toHaveBeenCalledWith("example-execution", actor);
		expect(h.lookup).not.toHaveBeenCalled();
		expect(h.eventStream).not.toHaveBeenCalled();
		expect(h.authorize).not.toHaveBeenCalled();
	});

	it("answers 404 when the tenant-scoped row is missing", async () => {
		h.lookup.mockResolvedValue(null);

		const response = await requestStream();

		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({
			error: "Execution not found",
		});
		expect(h.lookup).toHaveBeenCalledWith(
			expect.objectContaining({ where: tenantWhere }),
		);
		expect(h.eventStream).not.toHaveBeenCalled();
		expect(h.authorize).not.toHaveBeenCalled();
	});

	it("streams a running execution through the revocation guard", async () => {
		h.lookup.mockResolvedValue({
			id: "example-execution",
			executionId: "example-execution-uuid",
			status: "RUNNING",
			workflowId: "example-workflow",
		});

		const response = await requestStream();

		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toBe("text/event-stream");
		expect(await response.text()).toBe("event: example\n\n");
		expect(h.eventStream).toHaveBeenCalledWith(
			"example-execution-uuid",
			"example-workflow",
		);
		expect(h.authorize).toHaveBeenCalledWith(
			expect.any(ReadableStream),
			"example-execution",
			actor,
		);
	});

	it("replays a completed execution from the tenant-scoped row", async () => {
		h.lookup
			.mockResolvedValueOnce({
				id: "example-execution",
				executionId: "example-execution-uuid",
				status: "COMPLETED",
				workflowId: "example-workflow",
			})
			.mockResolvedValueOnce({
				status: "COMPLETED",
				output: { text: "Example" },
				error: null,
				duration: 700,
				inputTokens: 3,
				outputTokens: 5,
			});

		const response = await requestStream();
		const body = await response.text();

		expect(response.status).toBe(200);
		expect(body).toContain("event: execution.completed");
		expect(body).toContain('"output":{"text":"Example"}');
		expect(h.lookup).toHaveBeenCalledTimes(2);
		for (const [query] of h.lookup.mock.calls) {
			expect(query.where).toEqual(tenantWhere);
		}
		expect(h.eventStream).not.toHaveBeenCalled();
		expect(h.authorize).toHaveBeenCalledOnce();
	});
});
