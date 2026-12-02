/**
 * `fabric instructions ai-files`: move or copy a code repository's AI files
 * into a separate instructions repository Fabric creates, and sync a copy one
 * way from its code repository (the Coding Instructions tab's "Move AI files
 * out of the code repository" and "Copy", through the v1 API).
 *
 *   status      the newest move or copy, and a copy's last sync
 *   preview     the AI files of a connected code repository, as planned
 *   copy|move   create the instructions repository and copy or move the files
 *   sync        sync a completed copy from its code repository
 *   retry       run a failed move or copy again
 *   cleanup-pr  a move's cleanup pull request, read live
 *   merge-cleanup <number>  merge it, after you checked it
 *
 * A GitHub token that may create the repository is read from the environment
 * variable `--github-token-env` names, never from the command line; without
 * one, your stored GitHub credential in Fabric is used.
 */
import type { AiFilesPlan, FabricClient } from "@fabricorg/sdk";
import type { Command } from "commander";
import { getClient } from "../../lib/client.js";
import { CliFailure, describeError } from "../../lib/command-boundary.js";
import { printOutput } from "../../lib/output.js";

interface CommonOptions {
	project: string;
	baseUrl?: string;
	org?: string;
}

interface StartOptions extends CommonOptions {
	name?: string;
	owner?: string;
	public?: boolean;
	include?: string[];
	all?: boolean;
	githubTokenEnv?: string;
}

function common(command: Command): Command {
	return command
		.requiredOption("--project <id>", "Project ID")
		.option(
			"--base-url <origin>",
			"Deployment to talk to (default: the one you are signed in to)",
		)
		.option("--org <slug>", "Organization context");
}

function clientFor(opts: CommonOptions): FabricClient {
	return getClient({ baseUrl: opts.baseUrl, project: opts.project });
}

async function run(task: () => Promise<unknown>): Promise<void> {
	try {
		printOutput(await task(), { format: "json" });
	} catch (error) {
		process.stderr.write(
			`fabric: ai-files failed: ${error instanceof CliFailure ? error.message : describeError(error)}\n`,
		);
		process.exit(error instanceof CliFailure ? error.exitCode : 1);
	}
}

/**
 * The `from` paths to send: the files named with `--include`, or with
 * `--all` every file the plan selects by default. Exactly one of the two.
 */
export function chooseIncludedFiles(
	plan: Pick<AiFilesPlan, "files">,
	opts: { include?: string[]; all?: boolean },
): string[] {
	const named = opts.include ?? [];
	if (opts.all && named.length > 0) {
		throw new CliFailure("pass --include or --all, not both", 2);
	}
	if (opts.all) {
		const selected = plan.files
			.filter((f) => f.selected)
			.map((f) => f.from);
		if (selected.length === 0) {
			throw new CliFailure(
				"the plan selects no AI files; name them with --include",
				2,
			);
		}
		return selected;
	}
	if (named.length === 0) {
		throw new CliFailure(
			"name the files with --include <path> (repeatable) or pass --all; `ai-files preview` lists them",
			2,
		);
	}
	const planned = new Set(plan.files.map((f) => f.from));
	const unknown = named.filter((path) => !planned.has(path));
	if (unknown.length > 0) {
		throw new CliFailure(
			`not an AI file of the plan: ${unknown.join(", ")}; \`ai-files preview\` lists them`,
			2,
		);
	}
	return named;
}

/** The token from the named environment variable, never from argv. */
export function tokenFromEnv(name: string | undefined): string | undefined {
	if (name === undefined) {
		return undefined;
	}
	if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
		throw new CliFailure("--github-token-env takes a variable name", 2);
	}
	const value = process.env[name]?.trim();
	if (!value) {
		throw new CliFailure(`the environment variable ${name} is empty`, 2);
	}
	return value;
}

function collect(value: string, previous: string[] = []): string[] {
	return [...previous, value];
}

export function registerAiFilesCommand(instructions: Command): void {
	const aiFiles = instructions
		.command("ai-files")
		.description(
			"Move or copy a code repository's AI files into an instructions repository, and sync a copy",
		);

	common(
		aiFiles
			.command("status")
			.description("The newest move or copy, and a copy's last sync"),
	).action((opts: CommonOptions) =>
		run(() =>
			clientFor(opts).instructions.getAiFilesRun(opts.project, {
				org: opts.org,
			}),
		),
	);

	common(
		aiFiles
			.command("preview <repositoryIntegrationId>")
			.description(
				"List a connected code repository's AI files as planned",
			),
	).action((repositoryIntegrationId: string, opts: CommonOptions) =>
		run(() =>
			clientFor(opts).instructions.previewAiFiles(
				opts.project,
				repositoryIntegrationId,
				{ org: opts.org },
			),
		),
	);

	for (const mode of ["copy", "move"] as const) {
		common(
			aiFiles
				.command(`${mode} <repositoryIntegrationId>`)
				.description(
					mode === "copy"
						? "Create an instructions repository and copy the AI files there; the code repository is not changed"
						: "Create an instructions repository, move the AI files there and open a pull request removing them from the code repository",
				),
		)
			.option(
				"--name <repository>",
				"Name of the new GitHub repository (default: <code repository>-ai-instructions)",
			)
			.option(
				"--owner <login>",
				"GitHub organization to create it in (default: the code repository's owner)",
			)
			.option("--public", "Create a public repository (default: private)")
			.option(
				"--include <path>",
				"An AI file to include, as `preview` lists it (repeatable)",
				collect,
			)
			.option("--all", "Include every file the plan selects by default")
			.option(
				"--github-token-env <name>",
				"Environment variable holding a GitHub token that may create the repository",
			)
			.action((repositoryIntegrationId: string, opts: StartOptions) =>
				run(async () => {
					const token = tokenFromEnv(opts.githubTokenEnv);
					const client = clientFor(opts);
					const plan = await client.instructions.previewAiFiles(
						opts.project,
						repositoryIntegrationId,
						{ org: opts.org },
					);
					const include = chooseIncludedFiles(plan, opts);
					return client.instructions.startAiFiles(
						opts.project,
						{
							repositoryIntegrationId,
							mode: mode === "copy" ? "COPY" : "MOVE",
							repository: {
								owner: opts.owner ?? plan.suggested.owner,
								name: opts.name ?? plan.suggested.name,
								private: !opts.public,
							},
							...(token ? { token } : {}),
							include,
						},
						{ org: opts.org },
					);
				}),
			);
	}

	common(
		aiFiles
			.command("sync")
			.description(
				"Sync a completed copy one way from its code repository into the instructions repository",
			),
	).action((opts: CommonOptions) =>
		run(() =>
			clientFor(opts).instructions.syncAiFilesCopy(opts.project, {
				org: opts.org,
			}),
		),
	);

	common(
		aiFiles.command("retry").description("Run a failed move or copy again"),
	).action((opts: CommonOptions) =>
		run(() =>
			clientFor(opts).instructions.retryAiFiles(opts.project, {
				org: opts.org,
			}),
		),
	);

	common(
		aiFiles
			.command("cleanup-pr")
			.description("A move's cleanup pull request, read live"),
	).action((opts: CommonOptions) =>
		run(() =>
			clientFor(opts).instructions.getAiFilesCleanupPullRequest(
				opts.project,
				{ org: opts.org },
			),
		),
	);

	common(
		aiFiles
			.command("merge-cleanup <pullRequestNumber>")
			.description(
				"Merge a move's cleanup pull request, after you checked it",
			),
	).action((pullRequestNumber: string, opts: CommonOptions) =>
		run(async () => {
			if (!/^[1-9][0-9]{0,9}$/.test(pullRequestNumber)) {
				throw new CliFailure(
					"the pull request number is not a number",
					2,
				);
			}
			return clientFor(opts).instructions.mergeAiFilesCleanupPullRequest(
				opts.project,
				pullRequestNumber,
				{ org: opts.org },
			);
		}),
	);
}
