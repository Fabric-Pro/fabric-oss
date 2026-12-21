import { ORPCError } from "@orpc/server";
import {
	deleteSavedTimeQuery,
	insertSavedTimeQuery,
	listSavedTimeQueries,
	setSavedTimeQueryFavorite,
} from "@repo/database";
import {
	PROJECT_BILLING_MODEL_VALUES,
	TIME_ACTIVITY_VALUES,
} from "@repo/utils/time-tracking";
import { z } from "zod";
import {
	type AuditRequestContext,
	type RecordAuditFromRequestInput,
	recordAuditFromRequest,
} from "../../../lib/audit";
import { INPUT_BOUNDS } from "../../../lib/zod-bounds";
import { workDateSchema } from "./entry-input";
import { REPORT_RANGE_ERROR, reportRangeWithinCap } from "./report-input";

const id = z.string().trim().min(1).max(INPUT_BOUNDS.name);
const base = z.strictObject({ organizationId: id });
const target = base.extend({ id: z.uuid() });
export const listSavedQueriesInput = base.extend({
	projectId: id.optional(),
	cursor: z.uuid().optional(),
});
export const removeQueryInput = target;
export const favoriteQueryInput = target.extend({ favorite: z.boolean() });
const savedTimeFilters = z
	.strictObject({
		from: workDateSchema,
		to: workDateSchema,
		scope: z.enum(["mine", "project", "all-accessible"]),
		person: z.literal("me").optional(),
		userIds: z.array(id).length(1).optional(),
		storyIds: z.array(id).length(1).optional(),
		activity: z.enum(TIME_ACTIVITY_VALUES).optional(),
		billable: z.boolean().optional(),
		billingModel: z.enum(PROJECT_BILLING_MODEL_VALUES).optional(),
	})
	.refine(reportRangeWithinCap, REPORT_RANGE_ERROR)
	.refine((f) => !f.userIds || (!f.person && f.scope !== "mine"), {
		message: "Choose either a specific person or your own time.",
	})
	.refine((f) => !f.storyIds || f.scope === "project", {
		message: "Choose a project to filter by work item.",
	});

export const saveQueryInput = base
	.extend({
		name: z.string().trim().min(1).max(80),
		visibility: z.enum(["private", "project"]),
		projectId: id.optional(),
		filters: savedTimeFilters,
	})
	.refine((q) => Boolean(q.projectId) === (q.filters.scope === "project"), {
		message:
			"Project queries require one project, and other scopes cannot specify one.",
	})
	.refine(
		(q) =>
			q.visibility === "private" ||
			(q.filters.scope === "project" &&
				!q.filters.userIds &&
				!q.filters.storyIds),
		{
			message:
				"A shared query must stay in one project and cannot name a specific person or work item.",
		},
	);

function notFound() {
	return new ORPCError("NOT_FOUND", {
		message: "Time query or project not found.",
	});
}

export async function listSavedQueries(
	actorId: string,
	input: z.infer<typeof listSavedQueriesInput>,
) {
	const { organizationId, projectId, cursor } =
		listSavedQueriesInput.parse(input);
	const rows = await listSavedTimeQueries(
		{ organizationId, userId: actorId },
		projectId,
		cursor,
	);
	const queries = rows.slice(0, 200).map(({ shared, filters, ...row }) => ({
		...row,
		visibility: shared ? ("project" as const) : ("private" as const),
		filters: savedTimeFilters.parse(filters),
	}));
	return {
		queries,
		nextCursor:
			rows.length > 200
				? (queries[queries.length - 1]?.id ?? null)
				: null,
	};
}

type Actor = RecordAuditFromRequestInput["actor"];
function audit(
	action:
		| "time.query_saved"
		| "time.query_deleted"
		| "time.query_favorite_changed",
	input: { organizationId: string; id: string },
	request: AuditRequestContext,
	actor?: Actor,
) {
	recordAuditFromRequest(request, {
		action,
		category: "audit",
		organizationId: input.organizationId,
		resource: { type: "time_query", id: input.id, name: null },
		actor,
	});
}

export async function saveQuery(
	actorId: string,
	input: z.infer<typeof saveQueryInput>,
	request: AuditRequestContext,
	actor?: Actor,
) {
	const { organizationId, projectId, visibility, name, filters } =
		saveQueryInput.parse(input);
	const result = await insertSavedTimeQuery(
		{ organizationId, userId: actorId },
		{ projectId, name, shared: visibility === "project", filters },
	);
	if (result.status === "duplicate") {
		throw new ORPCError("CONFLICT", {
			message: "You already have a time query with that name here.",
		});
	}
	if (result.status !== "created") {
		throw notFound();
	}
	audit(
		"time.query_saved",
		{ organizationId, id: result.id },
		request,
		actor,
	);
	return { id: result.id };
}
export async function removeQuery(
	actorId: string,
	input: z.infer<typeof removeQueryInput>,
	request: AuditRequestContext,
	actor?: Actor,
) {
	const { organizationId, id } = removeQueryInput.parse(input);
	if (
		!(await deleteSavedTimeQuery({ organizationId, userId: actorId }, id))
	) {
		throw notFound();
	}
	audit("time.query_deleted", { organizationId, id }, request, actor);
	return { id };
}
export async function favoriteQuery(
	actorId: string,
	input: z.infer<typeof favoriteQueryInput>,
	request: AuditRequestContext,
	actor?: Actor,
) {
	const { organizationId, id, favorite } = favoriteQueryInput.parse(input);
	if (
		!(await setSavedTimeQueryFavorite(
			{ organizationId, userId: actorId },
			id,
			favorite,
		))
	) {
		throw notFound();
	}
	audit(
		"time.query_favorite_changed",
		{ organizationId, id },
		request,
		actor,
	);
	return { id };
}
