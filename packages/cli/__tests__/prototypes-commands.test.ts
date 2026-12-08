import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	client: vi.fn(),
	withoutContext: vi.fn(),
	generate: vi.fn(),
	getRun: vi.fn(),
	output: vi.fn(),
	record: vi.fn(),
	success: vi.fn(),
}));
vi.mock("../src/lib/client.js", () => ({ getClient: mocks.client }));
vi.mock("../src/lib/output.js", () => ({
	printOutput: mocks.output,
	printRecord: mocks.record,
	printSuccess: mocks.success,
	resolveOutputFormat: (value: string) => value,
	printError: (message: string) => {
		throw new Error(message);
	},
}));

import { buildPrototypesCommand } from "../src/commands/prototypes/index.js";

function run(args: string[]) {
	const command = buildPrototypesCommand().exitOverride();
	for (const subcommand of command.commands) {
		subcommand.exitOverride();
	}
	return command.parseAsync(args, { from: "user" });
}

beforeEach(() => {
	vi.resetAllMocks();
	mocks.client.mockReturnValue({ withoutContext: mocks.withoutContext });
	mocks.withoutContext.mockReturnValue({
		prototypes: { generate: mocks.generate, getRun: mocks.getRun },
	});
	mocks.generate.mockResolvedValue({ runId: "run-1", status: "PENDING" });
	vi.spyOn(process.stdout, "write").mockImplementation(() => true);
});

describe("fabric prototypes (Fizzy #2611)", () => {
	it("starts a run with the disclosure off unless it is acknowledged", async () => {
		await run(["generate", "story-1", "--project", "project-1"]);

		expect(mocks.client).toHaveBeenCalledWith({ project: "project-1" });
		expect(mocks.generate).toHaveBeenCalledWith("project-1", {
			storyId: "story-1",
			acknowledgeStyleDisclosure: false,
		});
		expect(mocks.success).toHaveBeenCalledWith(
			"Prototype run run-1 started.",
		);
	});

	it("forwards the idea and the acknowledgement", async () => {
		await run([
			"generate",
			"story-1",
			"--project",
			"project-1",
			"--idea",
			"An archive view",
			"--acknowledge-style-disclosure",
			"--format",
			"json",
		]);

		expect(mocks.generate).toHaveBeenCalledWith("project-1", {
			storyId: "story-1",
			idea: "An archive view",
			acknowledgeStyleDisclosure: true,
		});
		expect(mocks.output).toHaveBeenCalledWith(
			{ runId: "run-1", status: "PENDING" },
			{ format: "json" },
		);
	});

	it("reports the server's refusal", async () => {
		mocks.generate.mockRejectedValue(
			new Error("Prototypes are not enabled for this organization."),
		);
		await expect(
			run(["generate", "story-1", "--project", "project-1"]),
		).rejects.toThrow("Prototypes are not enabled for this organization.");
	});

	it("requires the project", async () => {
		await expect(run(["generate", "story-1"])).rejects.toThrow();
		expect(mocks.generate).not.toHaveBeenCalled();
	});

	it("shows a run", async () => {
		mocks.getRun.mockResolvedValue({
			id: "run-1",
			storyId: "story-1",
			status: "SUCCEEDED",
			error: null,
			frameId: "frame-1",
			styleSource: "fabric-kit",
			styleReason: "The project is built on the Fabric UI kit",
			startedAt: "2026-12-07T12:00:00.000Z",
			completedAt: "2026-12-07T12:03:00.000Z",
		});

		await run(["show", "run-1", "--project", "project-1"]);

		expect(mocks.getRun).toHaveBeenCalledWith("project-1", "run-1");
		expect(mocks.record).toHaveBeenCalledWith(
			expect.objectContaining({
				ID: "run-1",
				Status: "SUCCEEDED",
				Page: "frame-1",
				Style: "fabric-kit",
			}),
		);
	});
});
