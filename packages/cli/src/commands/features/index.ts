/**
 * fabric features
 *
 *   fabric features list --project <id>           List features in a project
 *   fabric features show --project <id> <id>      Show feature details
 *   fabric features create --project <id> <title> Create a feature
 *   fabric features categories --project <id>     List categories and values
 *   fabric features set-category --project <id> <id> -v <name>  Set a feature's area
 *   fabric features fill-categories --project <id> <id>        Fill a feature's categories with AI
 *   fabric features refill-categories --project <id> [--wait]  Refill existing features' categories with AI
 *   fabric features category-instruction --project <id> -c area --goal "<text>"  Suggest or set an instruction
 *   fabric features investigate-proposal --project <id> <proposalId> [--wait]  Investigate a pending proposal
 *   fabric features pre-investigate --project <id> <featureId> [--wait]        Pre-investigate a feature or bug
 */

import type { FabricCategory, FabricFeature } from "@fabricorg/sdk";
import { Command } from "commander";
import { getClient } from "../../lib/client.js";
import { resolveContext } from "../../lib/context.js";
import {
	printError,
	printOutput,
	printRecord,
	printSuccess,
	resolveOutputFormat,
} from "../../lib/output.js";

const LIST_KINDS = ["FEATURE", "BUG", "INITIATIVE"] as const;
const CREATE_KINDS = ["FEATURE", "INITIATIVE"] as const;

function parseKind<T extends readonly string[]>(
	raw: string | undefined,
	allowed: T,
): T[number] | undefined {
	if (!raw) {
		return undefined;
	}
	const kind = raw.toUpperCase();
	if (!allowed.includes(kind as T[number])) {
		printError(
			`--kind must be one of: ${allowed.join(", ").toLowerCase()}`,
			1,
		);
	}
	return kind as T[number];
}

export function buildFeaturesCommand(): Command {
	const features = new Command("features").description(
		"Manage project features",
	);

	features
		.command("implementation-candidates")
		.description("Review linked implementation merge evidence")
		.requiredOption("-p, --project <id>", "Project ID")
		.option("--org <slug>", "Organization context")
		.option(
			"--format <format>",
			"Output format: table|json|yaml|csv",
			"table",
		)
		.action(
			async (opts: { project: string; org?: string; format: string }) => {
				try {
					const result = await getClient({ project: opts.project })
						.withoutContext()
						.projects.listImplementationCandidates(opts.project, {
							org: opts.org,
						});
					printOutput(result.candidates, {
						format: resolveOutputFormat(opts.format),
						columns: [
							"id",
							"storyId",
							"pullRequestUrl",
							"integrationBranch",
							"mergeCommitSha",
							"mergedAt",
						],
					});
				} catch (error) {
					printError(
						error instanceof Error
							? error.message
							: "Implementation evidence could not be read",
						1,
					);
				}
			},
		);

	features
		.command("dismiss-implementation-candidate <id>")
		.description("Dismiss the exact reviewed implementation evidence")
		.requiredOption("-p, --project <id>", "Project ID")
		.requiredOption("--merge-commit-sha <sha>", "Reviewed merge SHA")
		.requiredOption("--merged-at <ISO>", "Reviewed ISO merge timestamp")
		.option("--org <slug>", "Organization context")
		.option(
			"--format <format>",
			"Output format: table|json|yaml|csv",
			"json",
		)
		.action(
			async (
				id: string,
				opts: {
					project: string;
					mergeCommitSha: string;
					mergedAt: string;
					org?: string;
					format: string;
				},
			) => {
				try {
					const result = await getClient({ project: opts.project })
						.withoutContext()
						.projects.dismissImplementationCandidate(
							opts.project,
							id,
							{
								org: opts.org,
								mergeCommitSha: opts.mergeCommitSha,
								mergedAt: opts.mergedAt,
							},
						);
					printOutput(result, {
						format: resolveOutputFormat(opts.format),
					});
				} catch (error) {
					printError(
						error instanceof Error
							? error.message
							: "Implementation evidence could not be dismissed",
						1,
					);
				}
			},
		);

	// -- list ----------------------------------------------------------------
	features
		.command("list")
		.description("List features in a project")
		.requiredOption("-p, --project <id>", "Project ID")
		.option("--org <slug>", "Organization context")
		.option("--personal", "Retired — context is organization-only")
		.option(
			"--priority <priority>",
			"Filter: P0_CRITICAL|P1_HIGH|P2_MEDIUM|P3_LOW",
		)
		.option("--kind <kind>", "Filter: feature|bug|initiative")
		.option("--search <query>", "Search by title")
		.option("--limit <n>", "Max results (default 50)", "50")
		.option(
			"--format <format>",
			"Output format: table|json|yaml|csv",
			"table",
		)
		.option("-q, --quiet", "Print IDs only")
		.action(
			async (opts: {
				project: string;
				org?: string;
				personal?: boolean;
				priority?: string;
				kind?: string;
				search?: string;
				limit: string;
				format: string;
				quiet?: boolean;
			}) => {
				const ctx = resolveContext(opts.personal, opts.org, false);
				const client = getClient();
				let list: FabricFeature[];
				try {
					list = await client.projects.listFeatures(opts.project, {
						org: ctx?.type === "org" ? ctx.slug : undefined,
						priority: opts.priority as
							| FabricFeature["priority"]
							| undefined,
						kind: parseKind(opts.kind, LIST_KINDS),
						search: opts.search,
						limit: Number(opts.limit),
					});
				} catch (err: unknown) {
					printError((err as Error).message, 1);
				}

				if (opts.quiet) {
					for (const f of list) {
						process.stdout.write(`${f.id}\n`);
					}
					return;
				}

				printOutput(list, {
					format: opts.format as "table" | "json" | "yaml" | "csv",
					columns: [
						"identifier",
						"title",
						"priority",
						"createdAt",
						"kind",
					],
				});
			},
		);

	// -- show ----------------------------------------------------------------
	features
		.command("show <id>")
		.description("Show feature details")
		.requiredOption("-p, --project <projectId>", "Project ID")
		.option("--org <slug>", "Organization context")
		.option("--personal", "Retired — context is organization-only")
		.option("--format <format>", "Output format: table|json|yaml", "table")
		.action(
			async (
				id: string,
				opts: {
					project: string;
					org?: string;
					personal?: boolean;
					format: string;
				},
			) => {
				const ctx = resolveContext(opts.personal, opts.org, false);
				const client = getClient();
				let feature: FabricFeature;
				try {
					feature = await client.projects.getFeature(
						opts.project,
						id,
						{
							org: ctx?.type === "org" ? ctx.slug : undefined,
						},
					);
				} catch (err: unknown) {
					printError((err as Error).message, 1);
				}

				const fmt = opts.format as "table" | "json" | "yaml";
				if (fmt === "json" || fmt === "yaml") {
					printOutput(feature, { format: fmt });
					return;
				}

				printRecord({
					ID: feature.id,
					Identifier: feature.identifier,
					Title: feature.title,
					Priority: feature.priority,
					Description: feature.description ?? "(none)",
					"Acceptance Criteria":
						feature.acceptanceCriteria ?? "(none)",
					Project: feature.projectId,
					Assignee: feature.assigneeId ?? "(none)",
					Created: feature.createdAt.slice(0, 10),
				});
			},
		);

	// -- create --------------------------------------------------------------
	features
		.command("create <title>")
		.description("Create a feature in a project")
		.requiredOption("-p, --project <projectId>", "Project ID")
		.option("--org <slug>", "Organization context")
		.option("--personal", "Retired — context is organization-only")
		.option("-d, --description <text>", "Feature description")
		.option(
			"--priority <priority>",
			"Priority: P0_CRITICAL|P1_HIGH|P2_MEDIUM|P3_LOW (default: P2_MEDIUM)",
		)
		.option(
			"--kind <kind>",
			"Work item type: feature|initiative (default: feature)",
		)
		.option("--format <format>", "Output format: table|json|yaml", "table")
		.action(
			async (
				title: string,
				opts: {
					project: string;
					org?: string;
					personal?: boolean;
					description?: string;
					priority?: string;
					kind?: string;
					format: string;
				},
			) => {
				const ctx = resolveContext(opts.personal, opts.org, false);
				const client = getClient();
				let feature: FabricFeature;
				try {
					feature = await client.projects.createFeature(
						opts.project,
						{
							title,
							description: opts.description,
							priority: opts.priority as
								| FabricFeature["priority"]
								| undefined,
							kind: parseKind(opts.kind, CREATE_KINDS),
							org: ctx?.type === "org" ? ctx.slug : undefined,
						},
					);
				} catch (err: unknown) {
					printError((err as Error).message, 1);
				}

				const fmt = opts.format as "table" | "json" | "yaml";
				if (fmt === "json" || fmt === "yaml") {
					printOutput(feature, { format: fmt });
					return;
				}

				printSuccess(
					`${feature.kind === "INITIATIVE" ? "Initiative" : "Feature"} ${feature.identifier} created`,
				);
				printRecord({
					ID: feature.id,
					Identifier: feature.identifier,
					Kind: feature.kind,
					Title: feature.title,
					Priority: feature.priority,
					Project: feature.projectId,
					Created: feature.createdAt.slice(0, 10),
				});
			},
		);

	// -- tasks ---------------------------------------------------------------
	features
		.command("tasks")
		.description("List tasks (sub-items) for a feature")
		.requiredOption("-p, --project <projectId>", "Project ID")
		.requiredOption("-f, --feature <featureId>", "Feature ID")
		.option("--org <slug>", "Organization context")
		.option("--personal", "Retired — context is organization-only")
		.option(
			"--format <format>",
			"Output format: table|json|yaml|csv",
			"table",
		)
		.option("-q, --quiet", "Print IDs only")
		.action(
			async (opts: {
				project: string;
				feature: string;
				org?: string;
				personal?: boolean;
				format: string;
				quiet?: boolean;
			}) => {
				const ctx = resolveContext(opts.personal, opts.org, false);
				const client = getClient();
				let tasks: import("@fabricorg/sdk").FabricTask[];
				try {
					tasks = await client.projects.listTasks(
						opts.project,
						opts.feature,
						{
							org: ctx?.type === "org" ? ctx.slug : undefined,
						},
					);
				} catch (err: unknown) {
					printError((err as Error).message, 1);
				}

				if (opts.quiet) {
					for (const t of tasks) {
						process.stdout.write(`${t.id}\n`);
					}
					return;
				}

				printOutput(tasks, {
					format: opts.format as "table" | "json" | "yaml" | "csv",
					columns: [
						"identifier",
						"title",
						"status",
						"estimatedHours",
					],
				});
			},
		);

	// -- categories ----------------------------------------------------------
	features
		.command("categories")
		.description("List the project's work item categories and their values")
		.requiredOption("-p, --project <projectId>", "Project ID")
		.option("--org <slug>", "Organization context")
		.option("--personal", "Retired — context is organization-only")
		.option("--format <format>", "Output format: table|json|yaml", "table")
		.action(
			async (opts: {
				project: string;
				org?: string;
				personal?: boolean;
				format: string;
			}) => {
				const ctx = resolveContext(opts.personal, opts.org, false);
				const client = getClient();
				let categories: FabricCategory[];
				try {
					categories = await client.projects.listCategories(
						opts.project,
						{
							org: ctx?.type === "org" ? ctx.slug : undefined,
						},
					);
				} catch (err: unknown) {
					printError((err as Error).message, 1);
				}
				const fmt = opts.format as "table" | "json" | "yaml";
				if (fmt === "json" || fmt === "yaml") {
					printOutput(categories, { format: fmt });
					return;
				}
				printOutput(
					categories.flatMap((category) =>
						category.values.map((value) => ({
							category: category.key,
							value: value.name,
							items: value.usageCount ?? 0,
							spellings: value.aliases.join(", "),
						})),
					),
					{
						format: "table",
						columns: ["category", "value", "items", "spellings"],
					},
				);
			},
		);

	features
		.command("fill-categories <id>")
		.description(
			"Fill a feature's categories with AI, by each category's instruction (values a person set are kept)",
		)
		.requiredOption("-p, --project <projectId>", "Project ID")
		.option(
			"-c, --category <key>",
			"Only this category; repeat for several",
			(v: string, acc: string[]) => [...acc, v],
			[] as string[],
		)
		.option("--org <slug>", "Organization context")
		.option("--personal", "Retired — context is organization-only")
		.option("--format <format>", "Output format: table|json|yaml", "table")
		.action(
			async (
				id: string,
				opts: {
					project: string;
					category: string[];
					org?: string;
					personal?: boolean;
					format: string;
				},
			) => {
				const ctx = resolveContext(opts.personal, opts.org, false);
				const client = getClient();
				let result: Awaited<
					ReturnType<typeof client.projects.fillFeatureCategories>
				>;
				try {
					result = await client.projects.fillFeatureCategories(
						opts.project,
						id,
						{
							org: ctx?.type === "org" ? ctx.slug : undefined,
							categoryKeys:
								opts.category.length > 0
									? opts.category
									: undefined,
						},
					);
				} catch (err: unknown) {
					printError((err as Error).message, 1);
				}
				const fmt = opts.format as "table" | "json" | "yaml";
				if (fmt === "json" || fmt === "yaml") {
					printOutput(result, { format: fmt });
					return;
				}
				printOutput(
					result.results.map((r) => ({
						category: r.categoryKey,
						values: r.skipped
							? "(kept: set by a person)"
							: r.values.join(", ") || "(none fits)",
					})),
					{ format: "table", columns: ["category", "values"] },
				);
			},
		);

	features
		.command("refill-categories")
		.description(
			"Fill the categories of the project's existing features again with AI, in the background (values a person set are kept)",
		)
		.requiredOption("-p, --project <projectId>", "Project ID")
		.option(
			"-c, --category <key>",
			"Only this category; repeat for several",
			(v: string, acc: string[]) => [...acc, v],
			[] as string[],
		)
		.option("--include-closed", "Also closed and declined features")
		.option("--status", "Only show the latest refill, start nothing")
		.option("--wait", "Wait until the refill finishes")
		.option("--org <slug>", "Organization context")
		.option("--personal", "Retired — context is organization-only")
		.option("--format <format>", "Output format: table|json|yaml", "table")
		.action(
			async (opts: {
				project: string;
				category: string[];
				includeClosed?: boolean;
				status?: boolean;
				wait?: boolean;
				org?: string;
				personal?: boolean;
				format: string;
			}) => {
				const ctx = resolveContext(opts.personal, opts.org, false);
				const org = ctx?.type === "org" ? ctx.slug : undefined;
				const client = getClient();
				type Job = Awaited<
					ReturnType<typeof client.projects.getCategoryRefill>
				>["job"];
				let job: Job;
				try {
					job = opts.status
						? (
								await client.projects.getCategoryRefill(
									opts.project,
									{ org },
								)
							).job
						: (
								await client.projects.refillCategories(
									opts.project,
									{
										org,
										categoryKeys:
											opts.category.length > 0
												? opts.category
												: undefined,
										includeClosed: opts.includeClosed,
									},
								)
							).job;
					while (opts.wait && job?.status === "RUNNING") {
						await new Promise((resolve) =>
							setTimeout(resolve, 3000),
						);
						job = (
							await client.projects.getCategoryRefill(
								opts.project,
								{
									org,
								},
							)
						).job;
					}
				} catch (err: unknown) {
					printError((err as Error).message, 1);
				}
				const fmt = opts.format as "table" | "json" | "yaml";
				if (fmt === "json" || fmt === "yaml") {
					printOutput({ job }, { format: fmt });
					return;
				}
				if (!job) {
					printOutput([{ status: "No refill has run yet" }], {
						format: "table",
						columns: ["status"],
					});
					return;
				}
				printOutput(
					[
						{
							status: job.status,
							items: `${job.itemsProcessed}/${job.itemsTotal ?? "?"}`,
							values: job.valuesAssigned,
							error: job.error ?? "",
						},
					],
					{
						format: "table",
						columns: ["status", "items", "values", "error"],
					},
				);
			},
		);

	features
		.command("investigate-proposal")
		.description(
			"Investigate a pending proposal against the project's code, Living Memory, decisions and backlog, in the background; the findings are stored on the proposal",
		)
		.argument("<proposalId>", "Pending proposal ID")
		.requiredOption("-p, --project <projectId>", "Project ID")
		.option(
			"-i, --item <index>",
			"Investigate only this item (its index in the proposal); repeat for several",
			(v: string, acc: number[]) => [...acc, Number.parseInt(v, 10)],
			[] as number[],
		)
		.option("--status", "Only show the stored investigation, start nothing")
		.option("--wait", "Wait until the investigation finishes")
		.option("--org <slug>", "Organization context")
		.option("--personal", "Retired — context is organization-only")
		.option("--format <format>", "Output format: table|json|yaml", "table")
		.action(
			async (
				proposalId: string,
				opts: {
					project: string;
					item: number[];
					status?: boolean;
					wait?: boolean;
					org?: string;
					personal?: boolean;
					format: string;
				},
			) => {
				const ctx = resolveContext(opts.personal, opts.org, false);
				const org = ctx?.type === "org" ? ctx.slug : undefined;
				const client = getClient();
				type Investigation = Awaited<
					ReturnType<typeof client.projects.getProposalInvestigation>
				>["investigation"];
				const read = async (): Promise<Investigation> =>
					(
						await client.projects.getProposalInvestigation(
							opts.project,
							proposalId,
							{ org },
						)
					).investigation;
				let investigation: Investigation;
				try {
					investigation = opts.status
						? await read()
						: (
								await client.projects.investigateProposal(
									opts.project,
									proposalId,
									{
										org,
										...(opts.item.length > 0
											? { changeIndexes: opts.item }
											: {}),
									},
								)
							).investigation;
					while (opts.wait && investigation?.status === "running") {
						await new Promise((resolve) =>
							setTimeout(resolve, 5000),
						);
						investigation = await read();
					}
				} catch (err: unknown) {
					printError((err as Error).message, 1);
				}
				const fmt = opts.format as "table" | "json" | "yaml";
				if (fmt === "json" || fmt === "yaml") {
					printOutput({ investigation }, { format: fmt });
					return;
				}
				if (!investigation) {
					printOutput([{ status: "No investigation has run yet" }], {
						format: "table",
						columns: ["status"],
					});
					return;
				}
				if (investigation.status !== "done") {
					printOutput(
						[
							{
								status: investigation.status,
								error: investigation.error ?? "",
							},
						],
						{ format: "table", columns: ["status", "error"] },
					);
					return;
				}
				printOutput(
					investigation.changes.map((change) => ({
						item: change.ref.index,
						title: change.ref.title ?? "",
						verdict: change.verdict ?? "",
						finding: change.summary,
						places: change.affected.length,
					})),
					{
						format: "table",
						columns: [
							"item",
							"title",
							"verdict",
							"finding",
							"places",
						],
					},
				);
				const commits = investigation.snapshots
					.map(
						(snap) =>
							`${snap.repository}@${snap.commitSha.slice(0, 7)}`,
					)
					.join(", ");
				printSuccess(
					`Investigated ${investigation.checkedAt}${commits ? ` at ${commits}` : ""}. Use --format json for the evidence and proposed text.`,
				);
			},
		);

	features
		.command("pre-investigate")
		.description(
			"Pre-investigate a feature or bug against the project's code, Living Memory, decisions and backlog, in the background; the findings are stored on the item",
		)
		.argument("<featureId>", "Feature or bug ID")
		.requiredOption("-p, --project <projectId>", "Project ID")
		.option(
			"--auto",
			"Investigate only when the AI-assessed need reaches the project's threshold",
		)
		.option(
			"--status",
			"Only show the stored pre-investigation, start nothing",
		)
		.option("--wait", "Wait until it finishes")
		.option("--org <slug>", "Organization context")
		.option("--personal", "Retired — context is organization-only")
		.option("--format <format>", "Output format: table|json|yaml", "table")
		.action(
			async (
				featureId: string,
				opts: {
					project: string;
					auto?: boolean;
					status?: boolean;
					wait?: boolean;
					org?: string;
					personal?: boolean;
					format: string;
				},
			) => {
				const ctx = resolveContext(opts.personal, opts.org, false);
				const org = ctx?.type === "org" ? ctx.slug : undefined;
				const client = getClient();
				type Investigation = Awaited<
					ReturnType<
						typeof client.projects.getFeaturePreInvestigation
					>
				>["investigation"];
				const read = async (): Promise<Investigation> =>
					(
						await client.projects.getFeaturePreInvestigation(
							opts.project,
							featureId,
							{ org },
						)
					).investigation;
				let investigation: Investigation;
				try {
					investigation = opts.status
						? await read()
						: (
								await client.projects.preInvestigateFeature(
									opts.project,
									featureId,
									{
										org,
										...(opts.auto ? { force: false } : {}),
									},
								)
							).investigation;
					while (opts.wait && investigation?.status === "running") {
						await new Promise((resolve) =>
							setTimeout(resolve, 5000),
						);
						investigation = await read();
					}
				} catch (err: unknown) {
					printError((err as Error).message, 1);
				}
				const fmt = opts.format as "table" | "json" | "yaml";
				if (fmt === "json" || fmt === "yaml") {
					printOutput({ investigation }, { format: fmt });
					return;
				}
				if (!investigation) {
					printOutput(
						[{ status: "No pre-investigation has run yet" }],
						{
							format: "table",
							columns: ["status"],
						},
					);
					return;
				}
				const assessment = investigation.assessments?.[0];
				const change = investigation.changes[0];
				printOutput(
					[
						{
							status: investigation.status,
							need: assessment ? `${assessment.score}%` : "",
							verdict: change?.verdict ?? "",
							finding:
								change?.summary ?? assessment?.reason ?? "",
							error: investigation.error ?? "",
						},
					],
					{
						format: "table",
						columns: [
							"status",
							"need",
							"verdict",
							"finding",
							"error",
						],
					},
				);
			},
		);

	features
		.command("category-instruction")
		.description(
			"Set a category's instruction for AI, or suggest one from a goal (--goal)",
		)
		.requiredOption("-p, --project <projectId>", "Project ID")
		.option("-c, --category <key>", "Category key", "area")
		.option("--goal <text>", "Suggest an instruction from this goal")
		.option("--instruction <text>", "Save this instruction")
		.option("--clear", "Remove the instruction (turns auto-fill off)")
		.option("--auto-fill <on|off>", "Fill the category after PM pulls")
		.option("--allow-new-values <on|off>", "Let AI add values")
		.option("--org <slug>", "Organization context")
		.option("--personal", "Retired — context is organization-only")
		.option("--format <format>", "Output format: table|json|yaml", "table")
		.action(
			async (opts: {
				project: string;
				category: string;
				goal?: string;
				instruction?: string;
				clear?: boolean;
				autoFill?: string;
				allowNewValues?: string;
				org?: string;
				personal?: boolean;
				format: string;
			}) => {
				const ctx = resolveContext(opts.personal, opts.org, false);
				const org = ctx?.type === "org" ? ctx.slug : undefined;
				const client = getClient();
				const fmt = opts.format as "table" | "json" | "yaml";
				const toggle = (v?: string) =>
					v === undefined ? undefined : v === "on" || v === "true";
				try {
					if (opts.goal) {
						const suggestion =
							await client.projects.suggestCategoryInstruction(
								opts.project,
								opts.category,
								opts.goal,
								{ org },
							);
						if (fmt === "json" || fmt === "yaml") {
							printOutput(suggestion, { format: fmt });
							return;
						}
						console.log(suggestion.instruction);
						printOutput(
							suggestion.values.map((v) => ({
								value: v.isNew ? `${v.name} (new)` : v.name,
								description: v.description,
							})),
							{
								format: "table",
								columns: ["value", "description"],
							},
						);
						return;
					}
					const result = await client.projects.updateCategory(
						opts.project,
						opts.category,
						{
							instruction: opts.clear ? null : opts.instruction,
							autoFill: toggle(opts.autoFill),
							allowNewValues: toggle(opts.allowNewValues),
						},
						{ org },
					);
					if (fmt === "json" || fmt === "yaml") {
						printOutput(result, { format: fmt });
						return;
					}
					printSuccess(
						`${result.category.name}: instruction ${result.category.instruction ? "set" : "empty"}, auto-fill ${result.category.autoFill ? "on" : "off"}`,
					);
				} catch (err: unknown) {
					printError((err as Error).message, 1);
				}
			},
		);

	features
		.command("set-category <id>")
		.description(
			"Set a feature's values for one category (replaces its current values)",
		)
		.requiredOption("-p, --project <projectId>", "Project ID")
		.option("-c, --category <key>", "Category key", "area")
		.option(
			"-v, --value <name>",
			"Value name; repeat for several, omit to clear",
			(v: string, acc: string[]) => [...acc, v],
			[] as string[],
		)
		.option(
			"--no-create",
			"Fail instead of adding a name that matches nothing",
		)
		.option("--org <slug>", "Organization context")
		.option("--personal", "Retired — context is organization-only")
		.option("--format <format>", "Output format: table|json|yaml", "table")
		.action(
			async (
				id: string,
				opts: {
					project: string;
					category: string;
					value: string[];
					create: boolean;
					org?: string;
					personal?: boolean;
					format: string;
				},
			) => {
				const ctx = resolveContext(opts.personal, opts.org, false);
				const client = getClient();
				let result: Awaited<
					ReturnType<typeof client.projects.setFeatureCategories>
				>;
				try {
					result = await client.projects.setFeatureCategories(
						opts.project,
						id,
						opts.category,
						opts.value.map((name) => ({ name })),
						{
							org: ctx?.type === "org" ? ctx.slug : undefined,
							allowCreate: opts.create,
						},
					);
				} catch (err: unknown) {
					printError((err as Error).message, 1);
				}
				const fmt = opts.format as "table" | "json" | "yaml";
				if (fmt === "json" || fmt === "yaml") {
					printOutput(result, { format: fmt });
					return;
				}
				printSuccess(
					result.values.length > 0
						? `${result.categoryKey}: ${result.values.map((v) => v.name).join(", ")}`
						: `${result.categoryKey}: cleared`,
				);
			},
		);

	// -- update --------------------------------------------------------------
	features
		.command("update <id>")
		.description("Update a feature")
		.requiredOption("-p, --project <projectId>", "Project ID")
		.option("--org <slug>", "Organization context")
		.option("--personal", "Retired — context is organization-only")
		.option("--title <title>", "New title")
		.option("-d, --description <text>", "New description")
		.option(
			"--priority <priority>",
			"Priority: P0_CRITICAL|P1_HIGH|P2_MEDIUM|P3_LOW",
		)
		.option("--format <format>", "Output format: table|json|yaml", "table")
		.action(
			async (
				id: string,
				opts: {
					project: string;
					org?: string;
					personal?: boolean;
					title?: string;
					description?: string;
					priority?: string;
					format: string;
				},
			) => {
				const ctx = resolveContext(opts.personal, opts.org, false);
				const client = getClient();
				let feature: FabricFeature;
				try {
					feature = await client.projects.updateFeature(
						opts.project,
						id,
						{
							title: opts.title,
							description: opts.description,
							priority: opts.priority as
								| FabricFeature["priority"]
								| undefined,
							org: ctx?.type === "org" ? ctx.slug : undefined,
						},
					);
				} catch (err: unknown) {
					printError((err as Error).message, 1);
				}

				const fmt = opts.format as "table" | "json" | "yaml";
				if (fmt === "json" || fmt === "yaml") {
					printOutput(feature, { format: fmt });
					return;
				}

				printRecord({
					ID: feature.id,
					Identifier: feature.identifier,
					Title: feature.title,
					Priority: feature.priority,
					Updated: feature.updatedAt.slice(0, 10),
				});
			},
		);

	return features;
}
