import { Command } from "commander";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerCrossProjectDraftCommands } from "../src/commands/context/cross-project.js";
import { printError, printOutput } from "../src/lib/output.js";

const mock = vi.hoisted(() => ({
	listCrossProjectDraftSources: vi.fn(),
	generateCrossProjectDraft: vi.fn(),
}));
vi.mock("../src/lib/client.js", () => ({
	getClient: () => ({ withoutContext: () => ({ contexts: mock }) }),
}));
vi.mock("../src/lib/output.js", () => ({
	printError: vi.fn(),
	printOutput: vi.fn(),
}));

async function run(...args: string[]) {
	const command = new Command("context");
	registerCrossProjectDraftCommands(command);
	await command.parseAsync(["cross-project", ...args], { from: "user" });
}

beforeEach(() => {
	vi.resetAllMocks();
});

describe("fabric context cross-project", () => {
	it("prints the eligible project page for the requested organization", async () => {
		const page = { projects: [], nextOffset: null, maxProjects: 6 };
		mock.listCrossProjectDraftSources.mockResolvedValue(page);
		await run("list", "--org", "team", "--offset", "100");
		expect(mock.listCrossProjectDraftSources).toHaveBeenCalledWith({
			org: "team",
			offset: 100,
		});
		expect(printOutput).toHaveBeenCalledWith(page, { format: "json" });
	});

	it("requires two distinct projects before calling the SDK", async () => {
		await run(
			"draft",
			"--project",
			"example",
			"example",
			"--prompt",
			"Draft.",
		);
		expect(printError).toHaveBeenCalledWith(expect.any(String), 7);
		expect(mock.generateCrossProjectDraft).not.toHaveBeenCalled();
	});

	it("keeps the server's access refusal distinct from an empty draft", async () => {
		mock.generateCrossProjectDraft.mockRejectedValue(
			new Error("Access denied."),
		);
		await run("draft", "--project", "one", "two", "--prompt", "Draft.");
		expect(mock.generateCrossProjectDraft).toHaveBeenCalledWith(
			{ projectIds: ["one", "two"], prompt: "Draft." },
			{ org: undefined },
		);
		expect(printError).toHaveBeenCalledWith("Access denied.", 1);
		expect(printOutput).not.toHaveBeenCalled();
	});
});
