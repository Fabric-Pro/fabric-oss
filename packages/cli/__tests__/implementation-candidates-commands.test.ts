import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	client: vi.fn(),
	withoutContext: vi.fn(),
	list: vi.fn(),
	dismiss: vi.fn(),
	output: vi.fn(),
}));
vi.mock("../src/lib/client.js", () => ({ getClient: mocks.client }));
vi.mock("../src/lib/context.js", () => ({ resolveContext: vi.fn() }));
vi.mock("../src/lib/output.js", () => ({
	printOutput: mocks.output,
	printRecord: vi.fn(),
	printSuccess: vi.fn(),
	resolveOutputFormat: (value: string) => value,
	printError: (message: string) => {
		throw new Error(message);
	},
}));

import { buildFeaturesCommand } from "../src/commands/features/index.js";

function run(args: string[]) {
	const command = buildFeaturesCommand().exitOverride();
	for (const subcommand of command.commands) {
		subcommand.exitOverride();
	}
	return command.parseAsync(args, { from: "user" });
}

beforeEach(() => {
	vi.resetAllMocks();
	mocks.client.mockReturnValue({ withoutContext: mocks.withoutContext });
	mocks.withoutContext.mockReturnValue({
		projects: {
			listImplementationCandidates: mocks.list,
			dismissImplementationCandidate: mocks.dismiss,
		},
	});
	mocks.list.mockResolvedValue({ candidates: [] });
	mocks.dismiss.mockResolvedValue({ dismissed: false });
});

describe("implementation candidate CLI", () => {
	it("uses exact-project login without an inherited organization selector", async () => {
		await run(["implementation-candidates", "--project", "project"]);
		expect(mocks.client).toHaveBeenCalledWith({ project: "project" });
		expect(mocks.withoutContext).toHaveBeenCalledOnce();
		expect(mocks.list).toHaveBeenCalledWith("project", { org: undefined });
	});

	it("forwards exact evidence and reports a stale no-op", async () => {
		const sha = "a".repeat(40);
		const time = "2026-11-20T12:00:00.123Z";
		await run([
			"dismiss-implementation-candidate",
			"candidate",
			"--project",
			"project",
			"--org",
			"example-org",
			"--merge-commit-sha",
			sha,
			"--merged-at",
			time,
		]);
		expect(mocks.dismiss).toHaveBeenCalledWith("project", "candidate", {
			org: "example-org",
			mergeCommitSha: sha,
			mergedAt: time,
		});
		expect(mocks.output).toHaveBeenCalledWith(
			{ dismissed: false },
			{ format: "json" },
		);
	});

	it("requires the reviewed evidence before a call", async () => {
		await expect(
			run([
				"dismiss-implementation-candidate",
				"candidate",
				"--project",
				"project",
			]),
		).rejects.toMatchObject({
			code: "commander.missingMandatoryOptionValue",
		});
		expect(mocks.dismiss).not.toHaveBeenCalled();
	});
});
