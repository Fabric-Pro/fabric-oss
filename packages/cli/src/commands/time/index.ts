import { Command } from "commander";
import { getClient } from "../../lib/client.js";
import { resolveContext } from "../../lib/context.js";
import { printError } from "../../lib/output.js";
import { addTimeReportCommands } from "./reports.js";

export function buildTimeCommand(): Command {
	const time = new Command("time").description("Work with time entries");
	time.command("export")
		.description("Write your own time as CSV to standard output")
		.requiredOption("--from <date>", "First work date (YYYY-MM-DD)")
		.requiredOption("--to <date>", "Last work date (YYYY-MM-DD)")
		.option("--org <slug>", "Organization context")
		.action(async (opts: { from: string; to: string; org?: string }) => {
			try {
				const ctx = resolveContext(false, opts.org, false);
				const { csv } = await getClient().timeTracking.exportOwnCsv({
					from: opts.from,
					to: opts.to,
					org: ctx?.slug,
				});
				process.stdout.write(csv);
			} catch (error) {
				printError(
					error instanceof Error
						? error.message
						: "Could not export time",
					1,
				);
			}
		});
	addTimeReportCommands(time);
	return time;
}
