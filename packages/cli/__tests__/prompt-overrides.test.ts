import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildPromptsCommand } from "../src/commands/prompts/index.js";

const {
	clearAllOverrides,
	setSystemEnforcement,
	listSystemEnforcement,
	printOutput,
} = vi.hoisted(() => ({
	clearAllOverrides: vi.fn(),
	setSystemEnforcement: vi.fn(),
	listSystemEnforcement: vi.fn(),
	printOutput: vi.fn(),
}));

vi.mock("../src/lib/client.js", () => ({
	getClient: () => ({
		prompts: {
			clearAllOverrides,
			setSystemEnforcement,
			listSystemEnforcement,
		},
	}),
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

describe("CLI System enforcement", () => {
	async function runEnforcement(args: string[]) {
		const command = buildPromptsCommand().exitOverride();
		for (const group of command.commands) {
			group.exitOverride();
			for (const child of group.commands) child.exitOverride();
		}
		return command.parseAsync(["system-enforcement", ...args], {
			from: "user",
		});
	}
	const options = [
		"set",
		"example-binding",
		"--version",
		"example-version",
		"--updated-at",
		"2026-11-30T12:00:00.000Z",
		"--state",
		"enabled",
	];
	beforeEach(() => {
		setSystemEnforcement.mockReset().mockResolvedValue({
			enabled: true,
			clearedOrganizationBindings: 1,
		});
		listSystemEnforcement.mockReset().mockResolvedValue([]);
	});
	it("requires explicit confirmation and a nonnegative expected count", async () => {
		await expect(runEnforcement(options)).rejects.toThrow();
		await expect(
			runEnforcement([
				...options,
				"--confirm",
				"--expected-cleared",
				"-1",
			]),
		).rejects.toThrow();
		expect(setSystemEnforcement).not.toHaveBeenCalled();
	});
	it("forwards the exact System binding freshness and count guard", async () => {
		await runEnforcement([
			...options,
			"--confirm",
			"--expected-cleared",
			"1",
		]);
		expect(setSystemEnforcement).toHaveBeenCalledWith({
			bindingId: "example-binding",
			expectedPromptVersionId: "example-version",
			expectedUpdatedAt: "2026-11-30T12:00:00.000Z",
			enabled: true,
			confirm: true,
			expectedClearedOrganizationBindings: 1,
		});
		await runEnforcement(["list"]);
		expect(listSystemEnforcement).toHaveBeenCalledOnce();
	});
});
