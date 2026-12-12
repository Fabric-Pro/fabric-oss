import {
	OVERVIEW_CLASSIFICATIONS,
	OVERVIEW_GOAL_HORIZONS,
	OVERVIEW_ITEM_SECTIONS,
} from "@repo/utils/project-overview";
import { z } from "zod";
import type { AuditRequestContext } from "../../../../lib/audit";
import { INPUT_BOUNDS } from "../../../../lib/zod-bounds";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import {
	type OverviewItemCommand,
	runOverviewItemCommand,
} from "../../lib/overview/commands";
import { requireOverviewRefreshEnabled } from "../../lib/overview/feature";
import { overviewItemCommandOutputSchema } from "../../lib/overview/view-schema";

/**
 * Hand edits of Project Overview items (Fizzy #2188): add, change the text,
 * classify, set a goal's horizon, remove. One procedure per edit, each a thin
 * adapter over `runOverviewItemCommand`.
 *
 * An item is addressed by id, or, when the Overview shows a column entry that
 * has no item yet, by its section, exact label and ordinal; the write
 * persists it first. The label of an address is the entry's exact bytes, so
 * it is neither trimmed nor required to be non-empty: legacy entries can be.
 *
 * AUTHORIZATION: the rollout gate first (off → NOT_FOUND for every caller),
 * then `PROJECT_UPDATE` on the project (no tie → NOT_FOUND, a Viewer or
 * Commenter → FORBIDDEN); the command checks both again. Browser sessions
 * only. A trashed or draft project is refused with CONFLICT, a held project
 * lock with a retryable CONFLICT, an invalid value with BAD_REQUEST naming
 * the reason. Audited as `project.updated`.
 */

const itemRefSchema = z.union([
	z.strictObject({ itemId: z.string().min(1) }),
	z.strictObject({
		section: z.enum(OVERVIEW_ITEM_SECTIONS),
		// Legacy entries materialize verbatim, over the item path's bounds
		// included, so the address takes the wider ceiling.
		label: z.string().max(INPUT_BOUNDS.text),
		ordinal: z.number().int().min(0),
	}),
]);

/** Item text: bounded here as an abuse ceiling, per section by the write. */
const itemLabelSchema = z.string().max(INPUT_BOUNDS.description);

const projectIdSchema = z.string().min(1);

/**
 * The revision the item was read at. Sent, the write is refused with a
 * CONFLICT (`OVERVIEW_ITEM_CHANGED`) when someone changed the item since;
 * omitted for an entry that has no item yet.
 */
const expectedRevisionSchema = z.number().int().min(1).optional();

const STALE_WRITE_NOTE =
	" Send the revision the item was read at as expectedRevision to refuse the change with a conflict when someone changed the item since.";

function overviewItemProcedure() {
	return tenantProtectedProcedure
		.use(requireOverviewRefreshEnabled())
		.use(requireProjectPermission(Permissions.PROJECT_UPDATE));
}

function run(
	input: { projectId: string },
	context: AuditRequestContext & { user: { id: string } },
	command: OverviewItemCommand,
) {
	return runOverviewItemCommand(
		{
			projectId: input.projectId,
			userId: context.user.id,
			request: context,
		},
		command,
	);
}

export const addOverviewItemProcedure = overviewItemProcedure()
	.route({
		method: "POST",
		path: "/projects/{projectId}/overview/items",
		tags: ["Projects", "Overview"],
		summary: "Add an Overview item",
		description:
			"Add an item by hand at the end of an Overview section. It is Not classified unless a classification is given; a goal's horizon is Unspecified unless given.",
	})
	.input(
		z.object({
			projectId: projectIdSchema,
			section: z.enum(OVERVIEW_ITEM_SECTIONS),
			label: itemLabelSchema,
			classification: z.enum(OVERVIEW_CLASSIFICATIONS).optional(),
			horizon: z.enum(OVERVIEW_GOAL_HORIZONS).optional(),
		}),
	)
	.output(overviewItemCommandOutputSchema)
	.handler(async ({ input, context }) =>
		run(input, context, {
			action: "add",
			section: input.section,
			label: input.label,
			classification: input.classification,
			horizon: input.horizon,
		}),
	);

export const editOverviewItemTextProcedure = overviewItemProcedure()
	.route({
		method: "PATCH",
		path: "/projects/{projectId}/overview/items/text",
		tags: ["Projects", "Overview"],
		summary: "Edit an Overview item's text",
		description:
			"Replace an item's text by hand. Its classification and horizon are kept; its evidence, confidence and rationale are cleared, and its undecided recommendations become outdated. Send the revision the item was read at as expectedRevision to refuse the edit with a conflict when someone changed the item since.",
	})
	.input(
		z.object({
			projectId: projectIdSchema,
			item: itemRefSchema,
			label: itemLabelSchema,
			expectedRevision: expectedRevisionSchema,
		}),
	)
	.output(overviewItemCommandOutputSchema)
	.handler(async ({ input, context }) =>
		run(input, context, {
			action: "editText",
			item: input.item,
			label: input.label,
			expectedRevision: input.expectedRevision,
		}),
	);

export const classifyOverviewItemProcedure = overviewItemProcedure()
	.route({
		method: "PATCH",
		path: "/projects/{projectId}/overview/items/classification",
		tags: ["Projects", "Overview"],
		summary: "Classify an Overview item",
		description: `Mark an item As Is, To Be, or Not classified. Marking it As Is is the person's confirmation that it is current.${STALE_WRITE_NOTE}`,
	})
	.input(
		z.object({
			projectId: projectIdSchema,
			item: itemRefSchema,
			classification: z.enum(OVERVIEW_CLASSIFICATIONS),
			expectedRevision: expectedRevisionSchema,
		}),
	)
	.output(overviewItemCommandOutputSchema)
	.handler(async ({ input, context }) =>
		run(input, context, {
			action: "classify",
			item: input.item,
			classification: input.classification,
			expectedRevision: input.expectedRevision,
		}),
	);

export const setOverviewGoalHorizonProcedure = overviewItemProcedure()
	.route({
		method: "PATCH",
		path: "/projects/{projectId}/overview/items/horizon",
		tags: ["Projects", "Overview"],
		summary: "Set a goal's horizon",
		description: `Set the horizon of a goal. Goals only.${STALE_WRITE_NOTE}`,
	})
	.input(
		z.object({
			projectId: projectIdSchema,
			item: itemRefSchema,
			horizon: z.enum(OVERVIEW_GOAL_HORIZONS),
			expectedRevision: expectedRevisionSchema,
		}),
	)
	.output(overviewItemCommandOutputSchema)
	.handler(async ({ input, context }) =>
		run(input, context, {
			action: "setHorizon",
			item: input.item,
			horizon: input.horizon,
			expectedRevision: input.expectedRevision,
		}),
	);

export const removeOverviewItemProcedure = overviewItemProcedure()
	.route({
		method: "DELETE",
		path: "/projects/{projectId}/overview/items",
		tags: ["Projects", "Overview"],
		summary: "Remove an Overview item",
		description: `Remove an item by hand. Its undecided recommendations become outdated; removing nothing else.${STALE_WRITE_NOTE}`,
	})
	.input(
		z.object({
			projectId: projectIdSchema,
			item: itemRefSchema,
			expectedRevision: expectedRevisionSchema,
		}),
	)
	.output(overviewItemCommandOutputSchema)
	.handler(async ({ input, context }) =>
		run(input, context, {
			action: "remove",
			item: input.item,
			expectedRevision: input.expectedRevision,
		}),
	);
