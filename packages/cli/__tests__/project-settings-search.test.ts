import { Command } from "commander";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildProjectsCommand } from "../src/commands/projects/index.js";

const mocks = vi.hoisted(() => ({
	searchSettings: vi.fn(),
	printOutput: vi.fn(),
	printError: vi.fn(),
	resolveContext: vi.fn(),
}));
vi.mock("../src/lib/client.js", () => ({
	getClient: () => ({ projects: { searchSettings: mocks.searchSettings } }),
}));
vi.mock("../src/lib/context.js", () => ({
	resolveContext: mocks.resolveContext,
}));
vi.mock("../src/lib/output.js", () => ({
	printOutput: mocks.printOutput,
	printError: mocks.printError,
	printRecord: vi.fn(),
	printSuccess: vi.fn(),
	resolveOutputFormat: (format: string) => format,
}));

beforeEach(() => {
	vi.clearAllMocks();
	mocks.resolveContext.mockReturnValue({ type: "org", slug: "org_example" });
	mocks.searchSettings.mockResolvedValue({
		results: [{ id: "members", label: "Members" }],
	});
});

function run() {
	const program = new Command();
	program.addCommand(buildProjectsCommand());
	return program.parseAsync(
		[
			"projects",
			"search-settings",
			"project_example",
			"invite a teammate",
			"--org",
			"org_example",
			"--format",
			"json",
		],
		{ from: "user" },
	);
}

describe("fabric projects search-settings", () => {
	it("passes the project, query and resolved organization to the SDK", async () => {
		await run();
		expect(mocks.resolveContext).toHaveBeenCalledWith(
			false,
			"org_example",
			false,
		);
		expect(mocks.searchSettings).toHaveBeenCalledWith(
			"project_example",
			"invite a teammate",
			{ org: "org_example" },
		);
		expect(mocks.printOutput).toHaveBeenCalledWith(
			[{ id: "members", label: "Members" }],
			{ format: "json", columns: ["id", "label"] },
		);
	});

	it("reports search failure without presenting an empty successful response", async () => {
		mocks.searchSettings.mockRejectedValue(
			new Error("Settings search is unavailable."),
		);
		await run();
		expect(mocks.printError).toHaveBeenCalledWith(
			"Settings search is unavailable.",
			1,
		);
		expect(mocks.printOutput).not.toHaveBeenCalled();
	});
});
