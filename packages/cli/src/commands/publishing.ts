import { readFile } from "node:fs/promises";
import {
	PUBLISHING_READ_ACTIONS,
	PUBLISHING_WRITE_ACTIONS,
} from "@fabricorg/sdk";
import { Command } from "commander";
import { getClient } from "../lib/client.js";
import { printError, printOutput } from "../lib/output.js";

function readData(value: string): Record<string, unknown> {
	const parsed: unknown = JSON.parse(value);
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error("Publishing Suite input must be a JSON object.");
	}
	return Object.fromEntries(Object.entries(parsed));
}

export function buildPublishingCommand(): Command {
	const command = new Command("publishing").description(
		"Draft scripts and review topic assets",
	);
	for (const action of PUBLISHING_READ_ACTIONS) {
		const read = command
			.command(`${action} <projectId> <topicId>`)
			.option("--org <slug>", "Organization context")
			.option("--asset-id <id>", "Asset to open");
		if (action === "open-asset") {
			read.option(
				"--export-image",
				"Read confirmed raster bytes as a data URL for export",
			);
		}
		read.action(
			async (
				projectId: string,
				topicId: string,
				options: {
					org?: string;
					assetId?: string;
					exportImage?: boolean;
				},
			) => {
				try {
					const result = await getClient().publishing.read(
						projectId,
						topicId,
						action,
						{
							org: options.org,
							assetId: options.assetId,
							purpose: options.exportImage
								? "export-image"
								: undefined,
						},
					);
					printOutput(result, { format: "json" });
				} catch (error) {
					printError(
						error instanceof Error
							? error.message
							: "Publishing Suite request failed.",
						1,
					);
				}
			},
		);
	}
	for (const action of PUBLISHING_WRITE_ACTIONS) {
		command
			.command(`${action} <projectId> <topicId>`)
			.option("--org <slug>", "Organization context")
			.option("--input <json>", "Action fields as a JSON object")
			.option(
				"--input-file <path>",
				"Read action fields from a JSON file",
			)
			.action(
				async (
					projectId: string,
					topicId: string,
					options: {
						org?: string;
						input?: string;
						inputFile?: string;
					},
				) => {
					try {
						if (options.input !== undefined && options.inputFile) {
							throw new Error(
								"Choose either --input or --input-file.",
							);
						}
						const input = options.inputFile
							? await readFile(options.inputFile, "utf8")
							: (options.input ?? "{}");
						const result = await getClient().publishing.write(
							projectId,
							topicId,
							action,
							readData(input),
							options,
						);
						printOutput(result, { format: "json" });
					} catch (error) {
						printError(
							error instanceof Error
								? error.message
								: "Publishing Suite request failed.",
							1,
						);
					}
				},
			);
	}
	return command;
}
