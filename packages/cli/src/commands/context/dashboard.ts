import type { DashboardDraftKind } from "@fabricorg/sdk";
import { type Command, Option } from "commander";
import { getClient } from "../../lib/client.js";
import { printError, printOutput } from "../../lib/output.js";

export function registerDashboardCommands(context: Command) {
	const dashboard = context
		.command("dashboard")
		.description(
			"Read a private dashboard source after fabric auth login --project <id> --dashboard",
		);
	for (const name of ["status", "draft"] as const) {
		const command = dashboard
			.command(name)
			.description(
				name === "status"
					? "Read connection state"
					: "Preview a private draft from fresh authorized metrics",
			)
			.requiredOption(
				"--project <id>",
				"Project ID used for fabric auth login --project",
			)
			.option("--org <slug>", "Organization context");
		if (name === "draft") {
			command.addOption(
				new Option(
					"--kind <kind>",
					"Draft summary, report or proposed requirements",
				).choices(["summary", "report", "requirements"]),
			);
		}
		command.action(
			async (options: {
				project: string;
				org?: string;
				kind?: DashboardDraftKind;
			}) => {
				try {
					const contexts = getClient({
						project: options.project,
						timeoutMs: 45_000,
					}).withoutContext().contexts;
					const result =
						name === "status"
							? await contexts.dashboardStatus(options.project, {
									org: options.org,
								})
							: await contexts.dashboardDraft(options.project, {
									org: options.org,
									...(options.kind
										? { kind: options.kind }
										: {}),
								});
					printOutput(result, { format: "json" });
				} catch (error) {
					printError(
						error instanceof Error
							? error.message
							: "Could not read the dashboard source.",
						1,
					);
				}
			},
		);
	}
}
