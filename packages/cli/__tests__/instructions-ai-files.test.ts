/**
 * `fabric instructions ai-files`: which files a copy or move sends, where a
 * GitHub token may come from, and that every action is registered.
 */
import { Command } from "commander";
import { afterEach, describe, expect, it } from "vitest";
import {
	chooseIncludedFiles,
	registerAiFilesCommand,
	tokenFromEnv,
} from "../src/commands/instructions/ai-files.js";
import { CliFailure } from "../src/lib/command-boundary.js";

const plan = {
	files: [
		{ from: "CLAUDE.md", selected: true },
		{ from: ".claude/skills/x/SKILL.md", selected: true },
		{ from: ".claude-plugin/skills/y/SKILL.md", selected: false },
	],
} as Parameters<typeof chooseIncludedFiles>[0];

describe("chooseIncludedFiles", () => {
	it("sends the plan's default selection with --all", () => {
		expect(chooseIncludedFiles(plan, { all: true })).toEqual([
			"CLAUDE.md",
			".claude/skills/x/SKILL.md",
		]);
	});

	it("sends exactly the named files, product files included", () => {
		expect(
			chooseIncludedFiles(plan, {
				include: [".claude-plugin/skills/y/SKILL.md"],
			}),
		).toEqual([".claude-plugin/skills/y/SKILL.md"]);
	});

	it("refuses a file the plan does not have", () => {
		expect(() =>
			chooseIncludedFiles(plan, { include: ["src/index.ts"] }),
		).toThrow(CliFailure);
	});

	it("refuses neither and both", () => {
		expect(() => chooseIncludedFiles(plan, {})).toThrow(CliFailure);
		expect(() =>
			chooseIncludedFiles(plan, { all: true, include: ["CLAUDE.md"] }),
		).toThrow(CliFailure);
	});
});

describe("tokenFromEnv", () => {
	afterEach(() => {
		delete process.env.EXAMPLE_GITHUB_TOKEN;
	});

	it("reads the named variable", () => {
		process.env.EXAMPLE_GITHUB_TOKEN = " example-token ";
		expect(tokenFromEnv("EXAMPLE_GITHUB_TOKEN")).toBe("example-token");
	});

	it("is undefined without the option", () => {
		expect(tokenFromEnv(undefined)).toBeUndefined();
	});

	it("refuses an empty variable and a name that is not one", () => {
		expect(() => tokenFromEnv("EXAMPLE_GITHUB_TOKEN")).toThrow(CliFailure);
		expect(() => tokenFromEnv("ghp_value-not-a-name!")).toThrow(CliFailure);
	});
});

describe("registerAiFilesCommand", () => {
	it("registers every action", () => {
		const instructions = new Command("instructions");
		registerAiFilesCommand(instructions);
		const aiFiles = instructions.commands.find(
			(c) => c.name() === "ai-files",
		);
		expect(aiFiles?.commands.map((c) => c.name()).sort()).toEqual([
			"cleanup-pr",
			"copy",
			"merge-cleanup",
			"move",
			"preview",
			"retry",
			"status",
			"sync",
		]);
	});
});
