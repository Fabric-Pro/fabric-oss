import type { TimeReportFilters, TimeReportSelection } from "@fabricorg/sdk";
import { type Command, Option } from "commander";
import { getClient } from "../../lib/client.js";
import { resolveContext } from "../../lib/context.js";
import { printError, printOutput } from "../../lib/output.js";

interface DateOptions {
	from: string;
	to: string;
	project?: string;
	allAccessible?: boolean;
	person?: string[];
	workItem?: string[];
	billable?: string;
	activity?: TimeReportFilters["activity"];
	billingModel?: TimeReportFilters["billingModel"];
}
const dateOptions = (cmd: Command, saved = false) =>
	cmd
		.requiredOption("--from <date>", "First work date")
		.requiredOption("--to <date>", "Last work date")
		.addOption(
			saved
				? new Option(
						"--person <id>",
						"Filter a private query by one person",
					).argParser((id) => [id])
				: new Option("--person <ids...>", "Filter by person IDs"),
		)
		.addOption(
			saved
				? new Option(
						"--work-item <id>",
						"Filter a private project query by one work item",
					).argParser((id) => [id])
				: new Option("--work-item <ids...>", "Filter by work item IDs"),
		)
		.addOption(
			new Option("--billable <value>", "Filter billable entries").choices(
				["true", "false"],
			),
		)
		.addOption(
			new Option("--activity <activity>", "Filter by activity").choices([
				"PLANNING_REQUIREMENTS",
				"DESIGN_UX",
				"DEVELOPMENT",
				"CODE_REVIEW",
				"TESTING",
				"MEETINGS_COLLABORATION",
				"OTHER",
			]),
		)
		.addOption(
			new Option(
				"--billing-model <model>",
				"Current project billing model",
			).choices(["FIXED_BID", "TIME_AND_MATERIALS"]),
		);
const filters = (o: DateOptions): TimeReportFilters => ({
	from: o.from,
	to: o.to,
	activity: o.activity,
	billingModel: o.billingModel,
	billable: o.billable === undefined ? undefined : o.billable === "true",
	userIds: o.person,
	storyIds: o.workItem,
});
const context = (o: { org?: string }) => ({
	org: resolveContext(false, o.org, false)?.slug,
});
function selection(o: DateOptions): TimeReportSelection {
	if (o.project && !o.allAccessible) {
		return { ...filters(o), scope: "project", projectId: o.project };
	}
	if (o.allAccessible && !o.project) {
		return { ...filters(o), scope: "all-accessible" };
	}
	return printError(
		"Choose exactly one of --project or --all-accessible.",
		2,
	);
}
const target = (cmd: Command) =>
	cmd.option("--org <slug>", "Organization selected at sign-in");
const table = () => getClient().timeTracking;
async function execute(fn: () => Promise<unknown>, csv = false) {
	try {
		const result = await fn();
		if (csv) {
			const r = result as { csv: string; excludedRowCount: number };
			process.stdout.write(r.csv);
			if (r.excludedRowCount) {
				process.stderr.write(
					`${r.excludedRowCount} view-only rows not exported.\n`,
				);
			}
		} else {
			printOutput(result, { format: "json" });
		}
	} catch (error) {
		printError(
			error instanceof Error
				? error.message
				: "Time tracking request failed.",
			1,
		);
	}
}
export function addTimeReportCommands(time: Command) {
	const report = time
		.command("report")
		.description("Run and export time reports");
	for (const csv of [false, true]) {
		const cmd = target(dateOptions(report.command(csv ? "export" : "run")))
			.description(
				csv
					? "Export permitted report rows as CSV"
					: "Show time entries you can view",
			)
			.option("--project <id>", "One project")
			.option(
				"--all-accessible",
				"All projects you can access in this organization",
			);
		cmd.action((o) =>
			execute(() => {
				const input = { ...selection(o as DateOptions), ...context(o) };
				return csv
					? table().exportReportCsv(input)
					: table().runReport(input);
			}, csv),
		);
	}
	const queries = time
		.command("queries")
		.description("Manage saved time filters");
	target(queries.command("list"))
		.option("--project <id>")
		.option("--cursor <id>")
		.action((o) =>
			execute(() =>
				table().listQueries({
					...context(o),
					projectId: o.project,
					cursor: o.cursor,
				}),
			),
		);
	target(dateOptions(queries.command("save <name>"), true))
		.addOption(
			new Option("--scope <scope>")
				.choices(["mine", "project", "all-accessible"])
				.makeOptionMandatory(),
		)
		.option("--project <id>")
		.option("--shared", "Share this definition with this project")
		.option("--me", "Resolve person to whoever runs the query")
		.action((name, o) =>
			execute(() =>
				table().saveQuery({
					...context(o),
					name,
					visibility: o.shared ? "project" : "private",
					projectId: o.project,
					filters: {
						...filters(o),
						scope: o.scope,
						person: o.me ? "me" : undefined,
					},
				}),
			),
		);
	target(queries.command("remove <id>"))
		.requiredOption("--yes", "Confirm deletion")
		.action((id, o) =>
			execute(() => table().removeQuery({ ...context(o), id })),
		);
	target(queries.command("favorite <id>"))
		.option("--off", "Remove from favorites")
		.action((id, o) =>
			execute(() =>
				table().favoriteQuery({ ...context(o), id, favorite: !o.off }),
			),
		);
	const access = time
		.command("access")
		.description(
			"Request access or end sharing; approve requests in Fabric",
		);
	const scoped = (cmd: Command) =>
		target(cmd).requiredOption(
			"--project <id>",
			"Project shared by both members",
		);
	scoped(access.command("list"))
		.option("--cursor <id>")
		.action((o) =>
			execute(() =>
				table().listAccess({
					...context(o),
					projectId: o.project,
					cursor: o.cursor,
				}),
			),
		);
	scoped(access.command("people"))
		.option("--search <name>")
		.option("--cursor <id>")
		.action((o) =>
			execute(() =>
				table().findPeople({
					...context(o),
					projectId: o.project,
					search: o.search,
					cursor: o.cursor,
				}),
			),
		);
	scoped(access.command("request <owner-id>")).action((ownerId, o) =>
		execute(() =>
			table().requestAccess({
				...context(o),
				projectId: o.project,
				ownerId,
			}),
		),
	);
	scoped(access.command("revoke <id>"))
		.requiredOption("--yes", "Confirm ending access")
		.action((id, o) =>
			execute(() =>
				table().revokeAccess({
					...context(o),
					projectId: o.project,
					id,
				}),
			),
		);
}
