import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildPromptsCommand } from "../src/commands/prompts/index.js";

const { clearAllOverrides, printOutput } = vi.hoisted(() => ({
	clearAllOverrides: vi.fn(),
	printOutput: vi.fn(),
}));

vi.mock("../src/lib/client.js", () => ({
	getClient: () => ({ prompts: { clearAllOverrides } }),
}));
vi.mock("../src/lib/output.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../src/lib/output.js")>()),
	printOutput,
}));

function run(options: string[]) {
	const command = buildPromptsCommand().exitOverride();
	for (const child of command.commands) {
		child.exitOverride();
	}
	return command.parseAsync(["clear-all-overrides", ...options], {
		from: "user",
	});
}

describe("CLI clear prompt overrides", () => {
	beforeEach(() => {
		clearAllOverrides.mockReset().mockResolvedValue({
			personalCleared: 1,
			organizationCleared: 0,
		});
		printOutput.mockReset();
	});

	it.each(["personal", "organization"])(
		"forwards confirmed %s scope and prints server counts",
		async (scope) => {
			await run(["--org", "example-org", "--scope", scope]);
			expect(clearAllOverrides).toHaveBeenCalledExactlyOnceWith({
				org: "example-org",
				confirmOrganization: scope === "organization",
			});
			expect(printOutput).toHaveBeenCalledWith(
				{ personalCleared: 1, organizationCleared: 0 },
				{ format: "json" },
			);
		},
	);

	it.each([
		{ options: ["--org", "example-org"] },
		{ options: ["--org", "example-org", "--scope", "both"] },
		{ options: ["--scope", "organization"] },
	])(
		"stops before any SDK call with missing workspace or invalid confirmation",
		async ({ options }) => {
			await expect(run(options)).rejects.toThrow();
			expect(clearAllOverrides).not.toHaveBeenCalled();
		},
	);
});
