import { OVERVIEW_ITEM_EDIT_BOUNDS } from "@repo/utils/project-overview";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@repo/database", async () =>
	(await import("./overview-harness")).databaseModule(),
);
vi.mock("../../../../../orpc/procedures", async () =>
	(await import("./overview-harness")).proceduresModule(),
);
vi.mock("../../../lib/roadmap-recommendations/availability", async () => ({
	isRoadmapRecommendationProviderAvailable: (
		await import("./overview-harness")
	).mocks.isRoadmapRecommendationProviderAvailable,
}));

import { INPUT_BOUNDS } from "../../../../../lib/zod-bounds";
import { PROJECT_NOT_FOUND_MESSAGE } from "../../../../../orpc/middleware/project-visibility";
import { assertProjectPermission } from "../../../../../orpc/middleware/require-permission";
import { runOverviewItemCommand } from "../../../lib/overview/commands";
import {
	addOverviewItemProcedure,
	classifyOverviewItemProcedure,
	editOverviewItemTextProcedure,
	removeOverviewItemProcedure,
	setOverviewGoalHorizonProcedure,
} from "../item-commands";
import {
	auditRows,
	BASE_TIME,
	call,
	declaredPermission,
	mocks,
	ORG_A,
	PROJECT_A,
	PROJECT_T,
	refusal,
	resetMocks,
	resetWorld,
	USERS,
	usePermissionCheck,
	world,
} from "./overview-harness";

usePermissionCheck(assertProjectPermission);

const ITEM_ID = "item-react";

function storedItem(fields: Record<string, unknown> = {}) {
	return {
		id: ITEM_ID,
		section: "techStack",
		label: "React",
		classification: "NONE",
		horizon: null,
		origin: "PERSON",
		position: 0,
		revision: 2,
		confidence: null,
		rationale: null,
		evidence: null,
		sourceRecommendationId: null,
		createdAt: BASE_TIME,
		updatedAt: BASE_TIME,
		...fields,
	};
}

function ok(fields: Record<string, unknown> = {}) {
	return {
		status: "ok",
		section: "techStack",
		itemId: ITEM_ID,
		item: storedItem(),
		changed: true,
		columnWritten: true,
		outdatedRecommendationIds: [],
		...fields,
	};
}

/** Every item procedure with a valid input and the query it runs. */
const COMMANDS = [
	{
		name: "addItem",
		procedure: addOverviewItemProcedure,
		input: { projectId: PROJECT_A, section: "techStack", label: "React" },
		query: () => mocks.addOverviewItem,
	},
	{
		name: "editItemText",
		procedure: editOverviewItemTextProcedure,
		input: {
			projectId: PROJECT_A,
			item: { itemId: ITEM_ID },
			label: "React 19",
		},
		query: () => mocks.editOverviewItemText,
	},
	{
		name: "classifyItem",
		procedure: classifyOverviewItemProcedure,
		input: {
			projectId: PROJECT_A,
			item: { itemId: ITEM_ID },
			classification: "AS_IS",
		},
		query: () => mocks.classifyOverviewItem,
	},
	{
		name: "setGoalHorizon",
		procedure: setOverviewGoalHorizonProcedure,
		input: {
			projectId: PROJECT_A,
			item: { itemId: ITEM_ID },
			horizon: "SHORT_TERM",
		},
		query: () => mocks.setOverviewGoalHorizon,
	},
	{
		name: "removeItem",
		procedure: removeOverviewItemProcedure,
		input: { projectId: PROJECT_A, item: { itemId: ITEM_ID } },
		query: () => mocks.removeOverviewItem,
	},
] as const;

beforeEach(() => {
	resetWorld();
	vi.clearAllMocks();
	resetMocks();
	mocks.addOverviewItem.mockResolvedValue(ok());
	mocks.editOverviewItemText.mockResolvedValue(ok());
	mocks.classifyOverviewItem.mockResolvedValue(
		ok({
			columnWritten: false,
			item: storedItem({ classification: "AS_IS" }),
		}),
	);
	mocks.setOverviewGoalHorizon.mockResolvedValue(
		ok({
			section: "goals",
			columnWritten: false,
			item: storedItem({ section: "goals", horizon: "SHORT_TERM" }),
		}),
	);
	mocks.removeOverviewItem.mockResolvedValue(ok({ item: null }));
});

describe("projects.overview item commands", () => {
	it.each(COMMANDS)("$name declares PROJECT_UPDATE", ({ procedure }) => {
		expect(declaredPermission(procedure)).toBe("project:update");
	});

	it("adds an item for an Editor and audits it as project.updated with the section's column", async () => {
		const result = await call(
			addOverviewItemProcedure,
			{
				projectId: PROJECT_A,
				section: "techStack",
				label: "React",
				classification: "AS_IS",
			},
			USERS.editor,
		);

		expect(mocks.addOverviewItem).toHaveBeenCalledWith({
			projectId: PROJECT_A,
			section: "techStack",
			label: "React",
			classification: "AS_IS",
			horizon: undefined,
		});
		expect(result).toMatchObject({
			itemId: ITEM_ID,
			changed: true,
			item: { itemId: ITEM_ID, label: "React", revision: 2 },
		});
		expect(auditRows()).toEqual([
			expect.objectContaining({
				action: "project.updated",
				organizationId: ORG_A,
				projectId: PROJECT_A,
				resource: {
					type: "project",
					id: PROJECT_A,
					name: "Example project",
				},
				metadata: {
					changedFields: ["techStack"],
					overviewItem: {
						itemId: ITEM_ID,
						section: "techStack",
						change: "added",
						columnWritten: true,
					},
				},
			}),
		]);
	});

	it("lets a guest Editor from another organization edit an item, audited in the project's organization", async () => {
		await call(
			classifyOverviewItemProcedure,
			{
				projectId: PROJECT_A,
				item: { section: "techStack", label: "React", ordinal: 0 },
				classification: "TO_BE",
			},
			USERS.guestEditor,
		);

		expect(mocks.classifyOverviewItem).toHaveBeenCalledWith({
			projectId: PROJECT_A,
			item: { section: "techStack", label: "React", ordinal: 0 },
			classification: "TO_BE",
		});
		expect(auditRows()).toEqual([
			expect.objectContaining({
				action: "project.updated",
				organizationId: ORG_A,
				metadata: expect.objectContaining({
					changedFields: [],
					overviewItem: expect.objectContaining({
						change: "classified",
						classification: "TO_BE",
						columnWritten: false,
					}),
				}),
			}),
		]);
	});

	it("names the Feature Snapshot's legacy column, features, in changedFields", async () => {
		mocks.removeOverviewItem.mockResolvedValue(
			ok({ section: "featureSnapshot", item: null }),
		);

		await call(
			removeOverviewItemProcedure,
			{ projectId: PROJECT_A, item: { itemId: ITEM_ID } },
			USERS.editor,
		);

		expect(auditRows()[0]?.metadata).toMatchObject({
			changedFields: ["features"],
			overviewItem: { change: "removed", section: "featureSnapshot" },
		});
	});

	it("addresses an entry that has no item yet by its exact bytes, empty included", async () => {
		await call(
			editOverviewItemTextProcedure,
			{
				projectId: PROJECT_A,
				item: { section: "featureSnapshot", label: "  ", ordinal: 1 },
				label: "Sign in",
			},
			USERS.editor,
		);

		expect(mocks.editOverviewItemText).toHaveBeenCalledWith({
			projectId: PROJECT_A,
			item: { section: "featureSnapshot", label: "  ", ordinal: 1 },
			label: "Sign in",
		});
	});

	it("records nothing for a no-op", async () => {
		mocks.setOverviewGoalHorizon.mockResolvedValue(
			ok({
				section: "goals",
				changed: false,
				columnWritten: false,
				item: storedItem({ section: "goals", horizon: "SHORT_TERM" }),
			}),
		);

		const result = await call(
			setOverviewGoalHorizonProcedure,
			{
				projectId: PROJECT_A,
				item: { itemId: ITEM_ID },
				horizon: "SHORT_TERM",
			},
			USERS.editor,
		);

		expect(result).toMatchObject({ changed: false });
		expect(mocks.recordAudit).not.toHaveBeenCalled();
	});

	it.each(COMMANDS)(
		"$name refuses a Viewer, a Commenter and a guest Viewer with FORBIDDEN",
		async ({ procedure, input, query }) => {
			for (const userId of [
				USERS.viewer,
				USERS.commenter,
				USERS.guestViewer,
			]) {
				expect(
					await refusal(call(procedure, input, userId)),
				).toMatchObject({
					code: "FORBIDDEN",
				});
			}
			expect(query()).not.toHaveBeenCalled();
		},
	);

	it.each(COMMANDS)(
		"$name answers NOT_FOUND to a caller with no tie to the project",
		async ({ procedure, input, query }) => {
			for (const userId of [USERS.outsider, USERS.orgStranger]) {
				expect(
					await refusal(call(procedure, input, userId)),
				).toMatchObject({
					code: "NOT_FOUND",
					message: PROJECT_NOT_FOUND_MESSAGE,
				});
			}
			expect(query()).not.toHaveBeenCalled();
		},
	);

	it.each(COMMANDS)(
		"$name answers NOT_FOUND to everyone when the flag is off",
		async ({ procedure, input, query }) => {
			world.flags.set(ORG_A, false);

			for (const userId of [USERS.owner, USERS.editor, USERS.viewer]) {
				expect(
					await refusal(call(procedure, input, userId)),
				).toMatchObject({
					code: "NOT_FOUND",
					message: PROJECT_NOT_FOUND_MESSAGE,
				});
			}
			expect(query()).not.toHaveBeenCalled();
		},
	);

	it.each(COMMANDS)(
		"$name refuses a trashed project with CONFLICT",
		async ({ procedure, input, query }) => {
			query().mockResolvedValue({ status: "refused", reason: "trashed" });

			const result = await refusal(
				call(
					procedure,
					{ ...input, projectId: PROJECT_T },
					USERS.editor,
				),
			);

			expect(result).toMatchObject({
				code: "CONFLICT",
				data: { code: "PROJECT_TRASHED", retryable: false },
			});
			expect(query()).toHaveBeenCalledWith(
				expect.objectContaining({ projectId: PROJECT_T }),
			);
			expect(mocks.recordAudit).not.toHaveBeenCalled();
		},
	);

	it("refuses a draft project with CONFLICT", async () => {
		mocks.addOverviewItem.mockResolvedValue({
			status: "refused",
			reason: "not_active",
		});

		expect(
			await refusal(
				call(COMMANDS[0].procedure, COMMANDS[0].input, USERS.editor),
			),
		).toMatchObject({
			code: "CONFLICT",
			data: { code: "PROJECT_NOT_ACTIVE", retryable: false },
		});
	});

	it("answers a held project lock with a retryable CONFLICT", async () => {
		mocks.editOverviewItemText.mockResolvedValue({ status: "busy" });

		expect(
			await refusal(
				call(COMMANDS[1].procedure, COMMANDS[1].input, USERS.editor),
			),
		).toMatchObject({
			code: "CONFLICT",
			data: { code: "OVERVIEW_BUSY", retryable: true },
		});
	});

	it("answers an invalid value with BAD_REQUEST naming the reason", async () => {
		mocks.addOverviewItem.mockResolvedValue({
			status: "invalid",
			reason: "label_too_long",
		});

		expect(
			await refusal(
				call(COMMANDS[0].procedure, COMMANDS[0].input, USERS.editor),
			),
		).toMatchObject({
			code: "BAD_REQUEST",
			data: { code: "OVERVIEW_ITEM_INVALID", reason: "label_too_long" },
		});
		expect(mocks.recordAudit).not.toHaveBeenCalled();
	});

	it("refuses a stale text edit with CONFLICT naming the current revision, and records nothing", async () => {
		mocks.editOverviewItemText.mockResolvedValue({
			status: "conflict",
			target: "item",
			revision: 3,
		});

		const error = await refusal(
			call(
				editOverviewItemTextProcedure,
				{
					projectId: PROJECT_A,
					item: { itemId: ITEM_ID },
					label: "Preact",
					expectedRevision: 2,
				},
				USERS.editor,
			),
		);

		expect(mocks.editOverviewItemText).toHaveBeenCalledWith({
			projectId: PROJECT_A,
			item: { itemId: ITEM_ID },
			label: "Preact",
			expectedRevision: 2,
		});
		expect(error).toMatchObject({
			code: "CONFLICT",
			data: { code: "OVERVIEW_ITEM_CHANGED", revision: 3 },
		});
		expect(mocks.recordAudit).not.toHaveBeenCalled();
	});

	it.each(
		COMMANDS.filter((command) =>
			["classifyItem", "setGoalHorizon", "removeItem"].includes(
				command.name,
			),
		),
	)(
		"passes the read revision of $name on and refuses a stale one with CONFLICT, Fizzy #2188",
		async ({ procedure, input, query }) => {
			query().mockResolvedValue({
				status: "conflict",
				target: "item",
				revision: 3,
			});

			const error = await refusal(
				call(
					procedure,
					{ ...input, expectedRevision: 2 },
					USERS.editor,
				),
			);

			expect(query()).toHaveBeenCalledWith(
				expect.objectContaining({ expectedRevision: 2 }),
			);
			expect(error).toMatchObject({
				code: "CONFLICT",
				data: { code: "OVERVIEW_ITEM_CHANGED", revision: 3 },
			});
			expect(mocks.recordAudit).not.toHaveBeenCalled();
		},
	);

	it("answers an item that no longer exists with NOT_FOUND", async () => {
		mocks.removeOverviewItem.mockResolvedValue({
			status: "not_found",
			target: "item",
		});

		expect(
			await refusal(
				call(COMMANDS[4].procedure, COMMANDS[4].input, USERS.editor),
			),
		).toMatchObject({
			code: "NOT_FOUND",
			data: { code: "OVERVIEW_ITEM_NOT_FOUND" },
		});
	});

	it("refuses an item address with extra keys, a negative ordinal or an empty id at the schema", async () => {
		for (const item of [
			{ itemId: ITEM_ID, label: "React" },
			{ section: "techStack", label: "React", ordinal: -1 },
			{ itemId: "" },
		]) {
			expect(
				await refusal(
					call(
						removeOverviewItemProcedure,
						{ projectId: PROJECT_A, item },
						USERS.editor,
					),
				),
			).toMatchObject({ code: "BAD_REQUEST" });
		}
		expect(mocks.removeOverviewItem).not.toHaveBeenCalled();
	});
});

describe("runOverviewItemCommand without the transport middleware (Fizzy #2188)", () => {
	// Later transports call the command directly, so its own checks are the
	// only gate there.
	const remove = (userId: string) =>
		runOverviewItemCommand(
			{
				projectId: PROJECT_A,
				userId,
				request: {
					user: { id: userId, email: `${userId}@example.com` },
				},
			},
			{ action: "remove", item: { itemId: ITEM_ID } },
		);

	it("answers NOT_FOUND when the flag is off for the project's organization", async () => {
		world.flags.set(ORG_A, false);

		expect(await refusal(remove(USERS.editor))).toMatchObject({
			code: "NOT_FOUND",
			message: PROJECT_NOT_FOUND_MESSAGE,
		});
		expect(mocks.removeOverviewItem).not.toHaveBeenCalled();
	});

	it.each([
		["an outsider", USERS.outsider],
		[
			"an organization member with no row on the project",
			USERS.orgStranger,
		],
	])("answers NOT_FOUND to %s", async (_who, userId) => {
		expect(await refusal(remove(userId))).toMatchObject({
			code: "NOT_FOUND",
			message: PROJECT_NOT_FOUND_MESSAGE,
		});
		expect(mocks.removeOverviewItem).not.toHaveBeenCalled();
	});

	it.each([
		["a Viewer", USERS.viewer],
		["a guest Viewer", USERS.guestViewer],
	])("refuses %s with FORBIDDEN", async (_who, userId) => {
		expect(await refusal(remove(userId))).toMatchObject({
			code: "FORBIDDEN",
		});
		expect(mocks.removeOverviewItem).not.toHaveBeenCalled();
	});

	it("lets a guest Editor remove an item", async () => {
		await remove(USERS.guestEditor);

		expect(mocks.removeOverviewItem).toHaveBeenCalledWith({
			projectId: PROJECT_A,
			item: { itemId: ITEM_ID },
		});
	});
});

describe("Overview item edit bounds (Fizzy #2188)", () => {
	it("accept exactly what projects.update accepts for the same columns", () => {
		expect(OVERVIEW_ITEM_EDIT_BOUNDS).toEqual({
			goalsColumnLength: INPUT_BOUNDS.description,
			listLabelLength: INPUT_BOUNDS.name,
			listEntries: INPUT_BOUNDS.idArray,
		});
	});
});
