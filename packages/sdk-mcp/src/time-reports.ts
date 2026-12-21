import type { FabricClient } from "@fabricorg/sdk";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

type Methods = Partial<
	Pick<
		FabricClient["timeTracking"],
		| "runReport"
		| "exportReportCsv"
		| "listQueries"
		| "saveQuery"
		| "removeQuery"
		| "favoriteQuery"
		| "listAccess"
		| "findPeople"
		| "requestAccess"
		| "revokeAccess"
	>
>;
export type { Methods as TimeReportMethods };
const id = z.string().min(1).max(255);
const org = id.optional();
const project = { projectId: id, org };
const dates = {
	from: z.iso.date(),
	to: z.iso.date(),
	billable: z.boolean().optional(),
	activity: z
		.enum([
			"PLANNING_REQUIREMENTS",
			"DESIGN_UX",
			"DEVELOPMENT",
			"CODE_REVIEW",
			"TESTING",
			"MEETINGS_COLLABORATION",
			"OTHER",
		])
		.optional(),
	billingModel: z.enum(["FIXED_BID", "TIME_AND_MATERIALS"]).optional(),
	userIds: z.array(id).min(1).max(500).optional(),
	storyIds: z.array(id).min(1).max(500).optional(),
};
const selection = {
	...dates,
	scope: z.enum(["project", "all-accessible"]),
	projectId: id.optional(),
	org,
};
type Selection = Parameters<NonNullable<Methods["runReport"]>>[0];
function select(input: z.infer<z.ZodObject<typeof selection>>): Selection {
	const { projectId, scope, ...filters } = input;
	if (scope === "project" && projectId) {
		return { ...filters, scope, projectId };
	}
	if (scope === "all-accessible" && !projectId) {
		return { ...filters, scope };
	}
	throw new Error(
		"A project report requires a project ID; All accessible must not specify one.",
	);
}
function register<T extends Record<string, z.ZodType>>(
	server: McpServer,
	name: string,
	description: string,
	shape: T,
	readOnlyHint: boolean,
	call: (args: z.infer<z.ZodObject<T>>) => Promise<object>,
) {
	const inputSchema: Record<string, z.ZodType> = shape;
	server.registerTool(
		name,
		{ description, inputSchema, annotations: { readOnlyHint } },
		async (input) => {
			const result = await call(z.strictObject(shape).parse(input));
			return {
				content: [{ type: "text", text: JSON.stringify(result) }],
			};
		},
	);
}
export function registerTimeReportTools(server: McpServer, api: Methods) {
	const runReport = api.runReport?.bind(api);
	if (runReport) {
		register(
			server,
			"fabric_run_time_report",
			"Run a time report for one project or all accessible entries in this organization.",
			selection,
			true,
			(i) => runReport(select(i)),
		);
	}
	const exportReportCsv = api.exportReportCsv?.bind(api);
	if (exportReportCsv) {
		register(
			server,
			"fabric_export_time_report",
			"Download exportable rows from the time report, with a count of excluded view-only rows.",
			selection,
			true,
			(i) => exportReportCsv(select(i)),
		);
	}
	const listQueries = api.listQueries?.bind(api);
	if (listQueries) {
		register(
			server,
			"fabric_list_time_queries",
			"List your saved filters and, for a project, its shared filters.",
			{ projectId: id.optional(), cursor: z.uuid().optional(), org },
			true,
			(i) => listQueries(i),
		);
	}
	const saveQuery = api.saveQuery?.bind(api);
	if (saveQuery) {
		register(
			server,
			"fabric_save_time_query",
			"Save filters, not report rows or permission to read them.",
			{
				visibility: z.enum(["private", "project"]),
				name: z.string().min(1).max(80),
				projectId: id.optional(),
				filters: z.strictObject({
					...dates,
					userIds: z.array(id).length(1).optional(),
					storyIds: z.array(id).length(1).optional(),
					scope: z.enum(["project", "all-accessible", "mine"]),
					person: z.literal("me").optional(),
				}),
				org,
			},
			false,
			(i) => saveQuery(i),
		);
	}
	const removeQuery = api.removeQuery?.bind(api);
	if (removeQuery) {
		register(
			server,
			"fabric_remove_time_query",
			"Delete a time query you created.",
			{ id: z.uuid(), org },
			false,
			(i) => removeQuery(i),
		);
	}
	const favoriteQuery = api.favoriteQuery?.bind(api);
	if (favoriteQuery) {
		register(
			server,
			"fabric_favorite_time_query",
			"Set or clear your favorite on a saved time query.",
			{ id: z.uuid(), favorite: z.boolean(), org },
			false,
			(i) => favoriteQuery(i),
		);
	}
	const listAccess = api.listAccess?.bind(api);
	if (listAccess) {
		register(
			server,
			"fabric_list_time_access",
			"List only your own incoming and outgoing requests on this project.",
			{ ...project, cursor: id.optional() },
			true,
			(i) => listAccess(i),
		);
	}
	const findPeople = api.findPeople?.bind(api);
	if (findPeople) {
		register(
			server,
			"fabric_find_time_access_people",
			"Find project members you can ask to share time with you.",
			{
				...project,
				search: z.string().trim().max(100).optional(),
				cursor: id.optional(),
			},
			true,
			(i) => findPeople(i),
		);
	}
	const requestAccess = api.requestAccess?.bind(api);
	if (requestAccess) {
		register(
			server,
			"fabric_request_time_access",
			"Ask a member for access to their time on this project. Does not grant access.",
			{ ...project, ownerId: id },
			false,
			(i) => requestAccess(i),
		);
	}
	const revokeAccess = api.revokeAccess?.bind(api);
	if (revokeAccess) {
		register(
			server,
			"fabric_revoke_time_access",
			"Withdraw an access request or end sharing for this project.",
			{ ...project, id },
			false,
			(i) => revokeAccess(i),
		);
	}
}
