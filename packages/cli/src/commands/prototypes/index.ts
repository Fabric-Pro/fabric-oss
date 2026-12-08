/**
 * fabric prototypes (Fizzy #2611)
 *
 *   fabric prototypes generate <featureId> --project <id>   Start generating a prototype page of a feature
 *   fabric prototypes show <runId> --project <id>           Show a prototype run
 */

import type { FabricPrototypeRun } from "@fabricorg/sdk";
import { Command } from "commander";
import { getClient } from "../../lib/client.js";
import {
	printError,
	printOutput,
	printRecord,
	printSuccess,
	resolveOutputFormat,
} from "../../lib/output.js";

export function buildPrototypesCommand(): Command {
	const prototypes = new Command("prototypes").description(
		"Generate clickable prototype pages of features",
	);

	prototypes
		.command("generate <featureId>")
		.description("Start generating a prototype page of a feature")
		.requiredOption("--project <id>", "Project ID")
		.option("--idea <text>", "Direction for the page (optional)")
		.option(
			"--acknowledge-style-disclosure",
			"Allow the project's style material (its design document, or code it is generated from) to be sent to your organization's AI model",
			false,
		)
		.option("--format <format>", "Output format: table|json|yaml", "table")
		.action(
			async (
				featureId: string,
				opts: {
					project: string;
					idea?: string;
					acknowledgeStyleDisclosure: boolean;
					format: string;
				},
			) => {
				let started: { runId: string; status: string };
				try {
					started = await getClient({ project: opts.project })
						.withoutContext()
						.prototypes.generate(opts.project, {
							storyId: featureId,
							...(opts.idea ? { idea: opts.idea } : {}),
							acknowledgeStyleDisclosure:
								opts.acknowledgeStyleDisclosure,
						});
				} catch (error) {
					printError((error as Error).message, 1);
				}

				const format = resolveOutputFormat(opts.format);
				if (format === "json" || format === "yaml") {
					printOutput(started, { format });
					return;
				}
				printSuccess(`Prototype run ${started.runId} started.`);
				process.stdout.write(
					`  Follow it with: fabric prototypes show ${started.runId} --project ${opts.project}\n`,
				);
			},
		);

	prototypes
		.command("show <runId>")
		.description("Show a prototype run")
		.requiredOption("--project <id>", "Project ID")
		.option("--format <format>", "Output format: table|json|yaml", "table")
		.action(
			async (
				runId: string,
				opts: { project: string; format: string },
			) => {
				let run: FabricPrototypeRun;
				try {
					run = await getClient({ project: opts.project })
						.withoutContext()
						.prototypes.getRun(opts.project, runId);
				} catch (error) {
					printError((error as Error).message, 1);
				}

				const format = resolveOutputFormat(opts.format);
				if (format === "json" || format === "yaml") {
					printOutput(run, { format });
					return;
				}
				printRecord({
					ID: run.id,
					Feature: run.storyId,
					Status: run.status,
					Page: run.frameId ?? "(none)",
					Style: run.styleSource ?? "(not resolved yet)",
					"Style Reason": run.styleReason ?? "(none)",
					Error: run.error ?? "(none)",
					Started: run.startedAt,
					Completed: run.completedAt ?? "(running)",
				});
			},
		);

	return prototypes;
}
