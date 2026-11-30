import { type Command, InvalidArgumentError } from "commander";
import { getClient } from "../../lib/client.js";
import { printError, printOutput } from "../../lib/output.js";

function parseOffset(value: string): number {
	const offset = Number(value);
	if (!/^\d+$/.test(value) || offset > 1_000_000) {
		throw new InvalidArgumentError("Offset must be between 0 and 1000000.");
	}
	return offset;
}

export function registerCrossProjectDraftCommands(context: Command) {
	const group = context
		.command("cross-project")
		.description(
			"Read-only cross-project drafting in an enrolled organization",
		);

	group
		.command("list")
		.description("List eligible projects with a projects:read API key")
		.option("--org <slug>", "Organization context")
		.option("--search <text>", "Filter project names")
		.option(
			"--offset <number>",
			"Resume at the returned offset",
			parseOffset,
		)
		.action(
			async (options: {
				org?: string;
				search?: string;
				offset?: number;
			}) => {
				try {
					const result = await getClient()
						.withoutContext()
						.contexts.listCrossProjectDraftSources(options);
					printOutput(result, { format: "json" });
				} catch (error) {
					printError(
						error instanceof Error
							? error.message
							: "Could not list projects.",
						1,
					);
				}
			},
		);

	group
		.command("draft")
		.description(
			"Draft from two to six projects with a projects:read and workspaces:read API key",
		)
		.requiredOption("--project <id...>", "Two to six distinct project IDs")
		.requiredOption("--prompt <text>", "Draft request")
		.option("--org <slug>", "Organization context")
		.action(
			async (options: {
				org?: string;
				project: string[];
				prompt: string;
			}) => {
				const projectIds = options.project.map((id) => id.trim());
				const prompt = options.prompt.trim();
				if (
					projectIds.length < 2 ||
					projectIds.length > 6 ||
					projectIds.some((id) => !id || id.length > 200) ||
					new Set(projectIds).size !== projectIds.length ||
					!prompt ||
					prompt.length > 8_000
				) {
					return printError(
						"Select two to six distinct project IDs and enter a prompt of up to 8000 characters.",
						7,
					);
				}
				try {
					const result = await getClient({ timeoutMs: 120_000 })
						.withoutContext()
						.contexts.generateCrossProjectDraft(
							{ projectIds, prompt },
							{ org: options.org },
						);
					printOutput(result, { format: "json" });
				} catch (error) {
					printError(
						error instanceof Error
							? error.message
							: "Could not generate a draft.",
						1,
					);
				}
			},
		);
}
