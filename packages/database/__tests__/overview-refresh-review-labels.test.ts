/**
 * The refresh prompt lists the additions already waiting for review and the
 * ones a reviewer rejected, so the model stops re-proposing near-duplicates
 * and reworded rejects (Fizzy #2188). These tests cover the read behind those
 * lists: per section, newest first, bounded, tenant-scoped, and without a
 * label whose evidence names a meeting transcript the refresh starter did not
 * attend.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const recommendationFindMany = vi.fn();
const sessionFindMany = vi.fn();

vi.mock("../prisma/client", () => ({
	db: {
		projectOverviewRecommendation: {
			findMany: (...a: unknown[]) => recommendationFindMany(...a),
		},
		parlumeMeetingSession: {
			findMany: (...a: unknown[]) => sessionFindMany(...a),
		},
	},
	Prisma: {},
}));

import {
	loadOverviewRefreshReviewLabels,
	OVERVIEW_REVIEW_LABELS_PER_LIST,
} from "../prisma/queries/projects/overview-refresh-context";

const PROJECT_ID = "project-1";
const ORGANIZATION_ID = "org-1";
const USER_ID = "user-1";

interface Row {
	id: string;
	projectId: string;
	organizationId: string;
	section: string;
	kind: string;
	status: string;
	decision: string | null;
	createdAt: Date;
	decidedAt: Date | null;
	proposedValue: unknown;
	evidence: unknown;
}

let rows: Row[] = [];
let sequence = 0;

function reference(kind: string, sourceId: string) {
	return {
		kind,
		sourceId,
		label: "Example source",
		sourceUpdatedAt: "2026-12-01T00:00:00.000Z",
	};
}

/** An ADD_ITEM row; later calls are newer unless `at` says otherwise. */
function addition(
	section: string,
	label: string,
	options: {
		status?: "PENDING" | "REJECTED" | "ACCEPTED";
		at?: number;
		evidence?: unknown;
		proposedValue?: unknown;
		kind?: string;
		organizationId?: string;
	} = {},
): Row {
	sequence += 1;
	const at = new Date(
		Date.UTC(2026, 11, 1) + (options.at ?? sequence) * 60_000,
	);
	const status = options.status ?? "PENDING";
	const row: Row = {
		id: `rec-${String(sequence).padStart(4, "0")}`,
		projectId: PROJECT_ID,
		organizationId: options.organizationId ?? ORGANIZATION_ID,
		section,
		kind: options.kind ?? "ADD_ITEM",
		status: status === "PENDING" ? "PENDING" : "DECIDED",
		decision:
			status === "REJECTED"
				? "REJECT"
				: status === "ACCEPTED"
					? "ACCEPT"
					: null,
		createdAt: status === "PENDING" ? at : new Date(Date.UTC(2026, 10, 1)),
		decidedAt: status === "PENDING" ? null : at,
		proposedValue:
			"proposedValue" in options
				? options.proposedValue
				: {
						kind: "ADD_ITEM",
						item: { label, classification: "AS_IS" },
					},
		evidence:
			"evidence" in options
				? options.evidence
				: [reference("CONTEXT_SOURCE", "ctx-spec")],
	};
	rows.push(row);
	return row;
}

type Where = Record<string, unknown>;
type OrderBy = Array<Record<string, unknown>> | Record<string, unknown>;

/** A comparable value: dates by time, ids as strings, null as lowest. */
function comparable(value: unknown): number | string {
	if (value instanceof Date) {
		return value.getTime();
	}
	return typeof value === "string" ? value : Number.NEGATIVE_INFINITY;
}

/** Prisma's `where` subset the loader uses: equality, null, `lt`, `OR`. */
function matches(row: Row, where: Where): boolean {
	return Object.entries(where).every(([key, condition]) => {
		if (key === "OR") {
			return (condition as Where[]).some((arm) => matches(row, arm));
		}
		const value = row[key as keyof Row];
		if (condition instanceof Date) {
			return (
				value instanceof Date && value.getTime() === condition.getTime()
			);
		}
		if (condition !== null && typeof condition === "object") {
			const { lt } = condition as { lt?: unknown };
			return (
				value !== null &&
				lt !== undefined &&
				comparable(value) < comparable(lt)
			);
		}
		return value === condition;
	});
}

/** A stand-in for Prisma: the filters above, a descending sort per key, `take`. */
function fakeFindMany(args: {
	where: Where;
	orderBy?: OrderBy;
	take?: number;
}): Row[] {
	const matching = rows.filter((row) => matches(row, args.where));
	const order = Array.isArray(args.orderBy)
		? args.orderBy
		: args.orderBy
			? [args.orderBy]
			: [];
	const fields = order.flatMap((entry) => Object.keys(entry));
	const sorted = [...matching].sort((a, b) => {
		for (const field of fields) {
			const left = comparable(a[field as keyof Row]);
			const right = comparable(b[field as keyof Row]);
			if (left !== right) {
				return left < right ? 1 : -1;
			}
		}
		return 0;
	});
	return args.take === undefined ? sorted : sorted.slice(0, args.take);
}

function load() {
	return loadOverviewRefreshReviewLabels({
		projectId: PROJECT_ID,
		organizationId: ORGANIZATION_ID,
		userId: USER_ID,
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	rows = [];
	sequence = 0;
	recommendationFindMany.mockImplementation(async (args) =>
		fakeFindMany(args),
	);
	sessionFindMany.mockResolvedValue([]);
});

describe("loadOverviewRefreshReviewLabels", () => {
	it("returns pending and rejected additions per section, newest first, capped per list", async () => {
		for (let index = 0; index < 25; index += 1) {
			addition("goals", `Pending goal ${index}`);
		}
		for (let index = 0; index < 25; index += 1) {
			addition("goals", `Rejected goal ${index}`, { status: "REJECTED" });
		}
		addition("techStack", "React");
		addition("techStack", "Accepted stack", { status: "ACCEPTED" });
		addition("techStack", "An update", { kind: "UPDATE_ITEM" });

		const labels = await load();

		expect(Object.keys(labels).sort()).toEqual(
			["featureSnapshot", "goals", "projectTypes", "techStack"].sort(),
		);
		expect(labels.goals.undecided).toHaveLength(
			OVERVIEW_REVIEW_LABELS_PER_LIST,
		);
		expect(labels.goals.undecided[0]).toBe("Pending goal 24");
		expect(labels.goals.undecided.at(-1)).toBe("Pending goal 5");
		expect(labels.goals.rejected).toHaveLength(
			OVERVIEW_REVIEW_LABELS_PER_LIST,
		);
		expect(labels.goals.rejected[0]).toBe("Rejected goal 24");
		expect(labels.techStack).toEqual({
			undecided: ["React"],
			rejected: [],
		});
		expect(labels.featureSnapshot).toEqual({ undecided: [], rejected: [] });
		expect(labels.projectTypes).toEqual({ undecided: [], rejected: [] });
		expect(JSON.parse(JSON.stringify(labels))).toEqual(labels);
	});

	it("reads past withheld rows to a visible label, up to a bound", async () => {
		sessionFindMany.mockResolvedValue([
			{ transcriptContextId: "ctx-hidden" },
		]);
		addition("goals", "Quote builder", { at: 1 });
		for (let index = 0; index < 45; index += 1) {
			addition("goals", `Hidden goal ${index}`, {
				at: 100 + index,
				evidence: [reference("TRANSCRIPT", "ctx-hidden")],
			});
		}

		const labels = await load();

		expect(labels.goals.undecided).toEqual(["Quote builder"]);
	});

	it("does not skip a label when a row is decided between two page reads", async () => {
		sessionFindMany.mockResolvedValue([
			{ transcriptContextId: "ctx-hidden" },
		]);
		addition("goals", "Quote builder", { at: 1 });
		for (let index = 0; index < 40; index += 1) {
			addition("goals", `Hidden goal ${index}`, {
				at: 100 + index,
				evidence: [reference("TRANSCRIPT", "ctx-hidden")],
			});
		}
		// A reviewer decides a first-page row before the second page is read.
		let reads = 0;
		recommendationFindMany.mockImplementation(async (args) => {
			const page = fakeFindMany(args);
			const where = (args as { where: Where }).where;
			if (where.section === "goals" && where.status === "PENDING") {
				reads += 1;
				if (reads === 1) {
					const decided = rows.find(
						(row) => row.proposedValue === page[0]?.proposedValue,
					);
					if (decided) {
						decided.status = "DECIDED";
						decided.decision = "ACCEPT";
					}
				}
			}
			return page;
		});

		const labels = await load();

		expect(labels.goals.undecided).toEqual(["Quote builder"]);
	});

	it("stops reading a list after five pages", async () => {
		sessionFindMany.mockResolvedValue([
			{ transcriptContextId: "ctx-hidden" },
		]);
		for (let index = 0; index < 400; index += 1) {
			addition("goals", `Hidden goal ${index}`, {
				at: 100 + index,
				evidence: [reference("TRANSCRIPT", "ctx-hidden")],
			});
		}

		const labels = await load();

		expect(labels.goals.undecided).toEqual([]);
		const pendingGoalReads = recommendationFindMany.mock.calls.filter(
			([args]) =>
				(args as { where: Where }).where.section === "goals" &&
				(args as { where: Where }).where.status === "PENDING",
		);
		expect(pendingGoalReads).toHaveLength(5);
	});

	it("lists a rejected label that is also pending past the pending cap as rejected", async () => {
		addition("goals", "Quote builder", { status: "REJECTED" });
		// The oldest pending row: read, but past the listed twenty.
		addition("goals", "Quote builder");
		for (let index = 0; index < 25; index += 1) {
			addition("goals", `Pending goal ${index}`);
		}

		const labels = await load();

		expect(labels.goals.undecided).not.toContain("Quote builder");
		expect(labels.goals.rejected).toEqual(["Quote builder"]);
	});

	it("filters the recommendation read on both project and organization", async () => {
		addition("goals", "Quote builder", { organizationId: "org-other" });

		const labels = await load();

		expect(labels.goals.undecided).toEqual([]);
		expect(recommendationFindMany).toHaveBeenCalled();
		for (const [args] of recommendationFindMany.mock.calls) {
			expect(args.where).toMatchObject({
				projectId: PROJECT_ID,
				organizationId: ORGANIZATION_ID,
				kind: "ADD_ITEM",
			});
		}
	});

	it("leaves out a label citing a transcript the starter did not attend", async () => {
		addition("featureSnapshot", "Quote builder", {
			evidence: [
				reference("ROADMAP_ITEM", "story-1"),
				reference("TRANSCRIPT", "ctx-meeting"),
			],
		});
		addition("featureSnapshot", "Order history", { status: "REJECTED" });
		sessionFindMany.mockResolvedValue([
			{ transcriptContextId: "ctx-meeting" },
		]);

		const labels = await load();

		expect(labels.featureSnapshot).toEqual({
			undecided: [],
			rejected: ["Order history"],
		});
		expect(sessionFindMany).toHaveBeenCalledWith({
			where: {
				projectId: PROJECT_ID,
				organizationId: ORGANIZATION_ID,
				transcriptContextId: { not: null },
				NOT: { attendeeUserIds: { has: USER_ID } },
			},
			select: { transcriptContextId: true },
		});
	});

	it("keeps the label for an attendee", async () => {
		addition("featureSnapshot", "Quote builder", {
			evidence: [reference("TRANSCRIPT", "ctx-meeting")],
		});

		const labels = await load();

		expect(labels.featureSnapshot.undecided).toEqual(["Quote builder"]);
	});

	it("leaves out a context source or code file reference naming a withheld transcript", async () => {
		addition("goals", "Quote builder", {
			evidence: [reference("CONTEXT_SOURCE", "ctx-meeting")],
		});
		addition("techStack", "Kubernetes", {
			status: "REJECTED",
			evidence: [reference("CODE_FILE", "ctx-meeting")],
		});
		// A row-backed kind that is not a context: the id is another table's.
		addition("goals", "Quote and order builder", {
			evidence: [reference("ROADMAP_ITEM", "ctx-meeting")],
		});
		sessionFindMany.mockResolvedValue([
			{ transcriptContextId: "ctx-meeting" },
			{ transcriptContextId: null },
		]);

		const labels = await load();

		expect(labels.goals.undecided).toEqual(["Quote and order builder"]);
		expect(labels.techStack.rejected).toEqual([]);
	});

	it("drops a row whose evidence or proposed value does not parse", async () => {
		addition("goals", "No evidence", { evidence: null });
		addition("goals", "Unknown kind", {
			evidence: [reference("SOMETHING_NEW", "ctx-1")],
		});
		addition("goals", "Wrong value kind", {
			proposedValue: { kind: "REPLACE_BRIEF", text: "Quote builder" },
		});
		addition("goals", "Empty value", { proposedValue: null });
		addition("goals", "Quote builder");

		const labels = await load();

		expect(labels.goals.undecided).toEqual(["Quote builder"]);
	});

	it("collapses normalized duplicates and keeps a pending-and-rejected label in undecided only", async () => {
		addition("featureSnapshot", "quote  BUILDER");
		addition("featureSnapshot", "Quote builder");
		addition("featureSnapshot", "Quote builder", { status: "REJECTED" });
		addition("featureSnapshot", "Quote and order builder", {
			status: "REJECTED",
		});
		addition("featureSnapshot", "quote and order builder", {
			status: "REJECTED",
		});

		const labels = await load();

		expect(labels.featureSnapshot).toEqual({
			undecided: ["Quote builder"],
			rejected: ["quote and order builder"],
		});
	});

	it("does not let a busy section crowd out another section", async () => {
		addition("projectTypes", "Web application", { at: 1 });
		addition("projectTypes", "Internal tool", {
			status: "REJECTED",
			at: 1,
		});
		for (let index = 0; index < 200; index += 1) {
			addition("goals", `Goal ${index}`, { at: 1_000 + index });
			addition("goals", `Rejected ${index}`, {
				status: "REJECTED",
				at: 1_000 + index,
			});
		}

		const labels = await load();

		expect(labels.projectTypes).toEqual({
			undecided: ["Web application"],
			rejected: ["Internal tool"],
		});
		expect(labels.goals.undecided).toHaveLength(
			OVERVIEW_REVIEW_LABELS_PER_LIST,
		);
	});
});
