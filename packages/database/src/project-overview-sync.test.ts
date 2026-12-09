import type { OverviewItemSection } from "@repo/utils/project-overview";
import { describe, expect, it } from "vitest";
import {
	canonicalGoals,
	EMPTY_GOALS_COLUMN_VALUE,
	goalsCanonicallyEqual,
	isEmptyOverviewSyncPlan,
	type OverviewProjectableItem,
	type OverviewSyncColumns,
	type OverviewSyncItem,
	type OverviewSyncPlan,
	planOverviewSync,
	projectFeatures,
	projectGoals,
	projectProjectTypes,
	projectTechStack,
} from "./project-overview-sync";

// Fizzy #2188 — the pure planner that keeps Overview items and the legacy
// `Project` columns from diverging. Every value here is synthetic.

const NO_COLUMNS: OverviewSyncColumns = {
	goals: null,
	techStack: [],
	features: [],
	projectTypes: [],
};

let idCounter = 0;

function item(
	section: OverviewItemSection,
	label: string,
	position: number,
	overrides: Partial<OverviewSyncItem> = {},
): OverviewSyncItem {
	idCounter += 1;
	return {
		id: `item-${idCounter}`,
		section,
		label,
		classification: "NONE",
		horizon: section === "goals" ? "UNSPECIFIED" : null,
		position,
		revision: 1,
		...overrides,
	};
}

function plan(
	columns: Partial<OverviewSyncColumns>,
	items: readonly OverviewSyncItem[],
	pending: readonly string[] = [],
): OverviewSyncPlan {
	return planOverviewSync({
		columns: { ...NO_COLUMNS, ...columns },
		items,
		pendingRecommendationItemIds: pending,
	});
}

let createdCounter = 0;

/** What the caller does with a plan: the rows the next sync reads. */
function apply(
	items: readonly OverviewSyncItem[],
	result: OverviewSyncPlan,
): OverviewSyncItem[] {
	const deleted = new Set(result.deletes.map((d) => d.id));
	const moved = new Map(result.repositions.map((r) => [r.id, r.toPosition]));
	const kept = items
		.filter((i) => !deleted.has(i.id))
		.map((i) => ({ ...i, position: moved.get(i.id) ?? i.position }));
	const created = result.creates.map((c) => {
		createdCounter += 1;
		return {
			id: `created-${createdCounter}`,
			section: c.section,
			label: c.label,
			classification: c.classification,
			horizon: c.horizon,
			position: c.position,
			revision: 1,
		};
	});
	return [...kept, ...created];
}

function byId(items: readonly OverviewSyncItem[], id: string) {
	const found = items.find((i) => i.id === id);
	if (!found) {
		throw new Error(`no item ${id}`);
	}
	return found;
}

function projectAll(items: readonly OverviewProjectableItem[]) {
	return {
		goals: projectGoals(items),
		techStack: projectTechStack(items),
		features: projectFeatures(items),
		projectTypes: projectProjectTypes(items),
	};
}

describe("planOverviewSync (Fizzy #2188)", () => {
	it("materializes an entry written outside the item path as a NONE item without outdating an unchanged item's recommendation", () => {
		const react = item("techStack", "React", 0, {
			classification: "AS_IS",
		});
		const postgres = item("techStack", "Postgres", 1);
		const columns = { techStack: ["React", "Postgres", "Redis"] };

		const result = plan(columns, [react, postgres], [react.id]);

		expect(result.creates).toEqual([
			{
				section: "techStack",
				label: "Redis",
				ordinal: 0,
				position: 2,
				classification: "NONE",
				horizon: null,
				origin: "EXISTING_FIELD",
			},
		]);
		expect(result.deletes).toEqual([]);
		expect(result.outdatedRecommendationItemIds).toEqual([]);

		const after = apply([react, postgres], result);
		expect(projectTechStack(after)).toEqual(["React", "Postgres", "Redis"]);
		expect(byId(after, react.id).classification).toBe("AS_IS");
	});

	it("materializes legacy goals with irregular blank lines and a stack holding React and react with every projection matching its column", () => {
		const columns: OverviewSyncColumns = {
			goals: "  Ship the beta to example-org.\r\n\r\n\r\n\nReduce churn.\n   \n\n\n\nHire two engineers.  \n",
			techStack: ["React", "react", "TypeScript"],
			features: ["Sign in", "Reports"],
			projectTypes: ["WEB_APP"],
		};

		const result = plan(columns, []);

		// The planner returns operations only; it has nothing that writes a column.
		expect(Object.keys(result).sort()).toEqual([
			"creates",
			"deletes",
			"outdatedRecommendationItemIds",
			"repositions",
			"view",
		]);
		const goalCreates = result.creates.filter((c) => c.section === "goals");
		expect(goalCreates).toHaveLength(1);
		expect(goalCreates[0]?.label).toBe(columns.goals);
		expect(goalCreates[0]?.horizon).toBe("UNSPECIFIED");

		const after = apply([], result);
		const projected = projectAll(after);
		expect(projected.goals).toBe(columns.goals);
		expect(projected.techStack).toEqual(columns.techStack);
		expect(projected.features).toEqual(columns.features);
		expect(projected.projectTypes).toEqual(columns.projectTypes);

		expect(isEmptyOverviewSyncPlan(plan(columns, after))).toBe(true);
	});

	it("keeps the first and third goal when a whole-string write changes the second", () => {
		const first = item("goals", "Launch in the example market.", 0, {
			classification: "AS_IS",
			horizon: "CURRENT",
			revision: 3,
		});
		const second = item("goals", "Cut onboarding to one day.", 1, {
			classification: "TO_BE",
			horizon: "SHORT_TERM",
		});
		const third = item("goals", "Reach 99.9% uptime.", 2, {
			classification: "TO_BE",
			horizon: "LONG_TERM",
			revision: 2,
		});
		const items = [first, second, third];
		const goals =
			"Launch in the example market.\n\nCut onboarding to two days.\n\nReach 99.9% uptime.";

		const result = plan({ goals }, items);

		expect(result.deletes.map((d) => d.id)).toEqual([second.id]);
		expect(result.creates).toEqual([
			{
				section: "goals",
				label: "Cut onboarding to two days.",
				ordinal: 0,
				position: 1,
				classification: "NONE",
				horizon: "UNSPECIFIED",
				origin: "EXISTING_FIELD",
			},
		]);
		expect(result.repositions).toEqual([]);

		const after = apply(items, result);
		expect(byId(after, first.id)).toEqual(first);
		expect(byId(after, third.id)).toEqual(third);

		const again = plan({ goals }, after);
		expect(again.creates).toEqual([]);
		expect(isEmptyOverviewSyncPlan(again)).toBe(true);
	});

	it("removes an item whose entry was removed outside the item path and reports its pending recommendation", () => {
		const react = item("techStack", "React", 0);
		const vue = item("techStack", "Vue", 1, { classification: "TO_BE" });
		const unrelated = item("featureSnapshot", "Sign in", 0);

		const result = plan(
			{ techStack: ["React"], features: ["Sign in"] },
			[react, vue, unrelated],
			[vue.id, unrelated.id],
		);

		expect(result.deletes).toEqual([
			{
				id: vue.id,
				section: "techStack",
				label: "Vue",
				hadPendingRecommendation: true,
			},
		]);
		expect(result.outdatedRecommendationItemIds).toEqual([vue.id]);
	});

	it.each([
		["null", null],
		["an empty string", ""],
		["whitespace only", "  \r\n\t\n  "],
	])("reads goals stored as %s as no goals", (_name, goals) => {
		const result = plan({ goals }, []);
		expect(result.creates).toEqual([]);
		expect(isEmptyOverviewSyncPlan(result)).toBe(true);
		expect(
			isEmptyOverviewSyncPlan(plan({ goals }, apply([], result))),
		).toBe(true);
		expect(goalsCanonicallyEqual(goals, EMPTY_GOALS_COLUMN_VALUE)).toBe(
			true,
		);
	});

	describe("goal delimiter irregularities keep unchanged goals", () => {
		const variants: Array<[string, string]> = [
			["a trailing newline", "Goal one.\n\nGoal two.\n"],
			["three newlines between", "Goal one.\n\n\nGoal two."],
			["four newlines between", "Goal one.\n\n\n\nGoal two."],
			["a leading delimiter", "\n\nGoal one.\n\nGoal two."],
			["CRLF line endings", "Goal one.\r\n\r\nGoal two.\r\n"],
		];

		function twoGoals() {
			return [
				item("goals", "Goal one.", 0, {
					classification: "AS_IS",
					horizon: "CURRENT",
				}),
				item("goals", "Goal two.", 1, {
					classification: "TO_BE",
					horizon: "MILESTONE",
				}),
			];
		}

		it.each(variants)("as a no-op with %s", (_name, goals) => {
			const items = twoGoals();
			const result = plan({ goals }, items);
			expect(isEmptyOverviewSyncPlan(result)).toBe(true);
			expect(
				result.view.goals.map((e) => e.kind === "existing" && e.id),
			).toEqual(items.map((i) => i.id));
		});

		it.each(variants)("with %s and an appended goal", (_name, goals) => {
			const items = twoGoals();
			const changed = `${goals.replace(/\r?\n$/, "")}\r\n\r\n\r\nGoal three.\n`;
			const result = plan({ goals: changed }, items);

			expect(result.deletes).toEqual([]);
			expect(result.repositions).toEqual([]);
			expect(result.creates.map((c) => [c.label, c.position])).toEqual([
				["Goal three.", 2],
			]);

			const after = apply(items, result);
			for (const original of items) {
				expect(byId(after, original.id)).toEqual(original);
			}
			const again = plan({ goals: changed }, after);
			expect(again.creates).toEqual([]);
			expect(isEmptyOverviewSyncPlan(again)).toBe(true);
		});
	});

	it("repositions goals an outside write reordered, keeping their ids", () => {
		const first = item("goals", "First goal.", 0, {
			classification: "AS_IS",
		});
		const second = item("goals", "Second goal.", 1, { horizon: "CURRENT" });
		const goals = "Second goal.\n\nFirst goal.";

		const result = plan({ goals }, [first, second]);

		expect(result.creates).toEqual([]);
		expect(result.deletes).toEqual([]);
		expect(result.repositions).toEqual([
			{ id: second.id, section: "goals", fromPosition: 1, toPosition: 0 },
			{ id: first.id, section: "goals", fromPosition: 0, toPosition: 1 },
		]);
		const after = apply([first, second], result);
		expect(projectGoals(after)).toBe(goals);
		expect(isEmptyOverviewSyncPlan(plan({ goals }, after))).toBe(true);
	});

	it("keeps a verbatim multi-paragraph goal after an outside write appends a paragraph", () => {
		const legacy =
			"Grow the example-org pilot.\n\nThen open it to\nevery region.";
		const verbatim = item("goals", legacy, 0, { classification: "TO_BE" });

		const appended = `${legacy}\n\nRetire the old portal.`;
		const result = plan({ goals: appended }, [verbatim]);

		expect(result.deletes).toEqual([]);
		expect(result.creates.map((c) => c.label)).toEqual([
			"Retire the old portal.",
		]);

		const after = apply([verbatim], result);
		expect(byId(after, verbatim.id)).toEqual(verbatim);
		expect(goalsCanonicallyEqual(projectGoals(after), appended)).toBe(true);
		expect(isEmptyOverviewSyncPlan(plan({ goals: appended }, after))).toBe(
			true,
		);
	});

	it("splits only the unmatched remainder, keeping a multi-line paragraph as one goal", () => {
		const kept = item("goals", "Keep this goal.", 0);
		const goals =
			"Keep this goal.\n\nA new goal written\nover two lines.\n\nAnother new goal.";

		const result = plan({ goals }, [kept]);

		expect(result.creates.map((c) => c.label)).toEqual([
			"A new goal written\nover two lines.",
			"Another new goal.",
		]);
	});

	it("materializes empty, whitespace-only and over-long list entries and a null array without throwing", () => {
		const columns: OverviewSyncColumns = {
			goals: null,
			techStack: ["", "   ", "x".repeat(5_000), "Go"],
			features: null,
			projectTypes: [""],
		};

		const result = plan(columns, []);
		expect(
			result.creates.filter((c) => c.section === "techStack"),
		).toHaveLength(4);
		expect(
			result.creates.filter((c) => c.section === "featureSnapshot"),
		).toEqual([]);

		const after = apply([], result);
		expect(projectTechStack(after)).toEqual(columns.techStack);
		expect(projectFeatures(after)).toEqual([]);
		expect(projectProjectTypes(after)).toEqual([""]);
		expect(isEmptyOverviewSyncPlan(plan(columns, after))).toBe(true);
	});

	it("matches list entries as a multiset of raw bytes", () => {
		const columns = { techStack: ["Go", "Go", "go", "Go "] };
		const result = plan(columns, []);
		expect(result.creates.map((c) => [c.label, c.ordinal])).toEqual([
			["Go", 0],
			["Go", 1],
			["go", 0],
			["Go ", 0],
		]);

		const after = apply([], result);
		expect(projectTechStack(after)).toEqual(columns.techStack);
		expect(isEmptyOverviewSyncPlan(plan(columns, after))).toBe(true);

		const one = item("techStack", "Go", 0);
		const twice = plan({ techStack: ["Go", "Go"] }, [one]);
		expect(twice.deletes).toEqual([]);
		expect(twice.creates.map((c) => [c.label, c.position])).toEqual([
			["Go", 1],
		]);
	});

	it("follows a reordered array by repositioning without touching ids or revisions", () => {
		const a = item("featureSnapshot", "Sign in", 0, { revision: 4 });
		const b = item("featureSnapshot", "Reports", 1, { revision: 2 });
		const c = item("featureSnapshot", "Export", 2, { revision: 7 });

		const result = plan(
			{ features: ["Export", "Sign in", "Reports"] },
			[a, b, c],
			[a.id, c.id],
		);

		expect(result.creates).toEqual([]);
		expect(result.deletes).toEqual([]);
		expect(result.outdatedRecommendationItemIds).toEqual([]);
		expect(result.repositions).toEqual(
			expect.arrayContaining([
				{
					id: c.id,
					section: "featureSnapshot",
					fromPosition: 2,
					toPosition: 0,
				},
				{
					id: a.id,
					section: "featureSnapshot",
					fromPosition: 0,
					toPosition: 1,
				},
				{
					id: b.id,
					section: "featureSnapshot",
					fromPosition: 1,
					toPosition: 2,
				},
			]),
		);
		expect(
			result.view.featureSnapshot.map(
				(e) => e.kind === "existing" && [e.id, e.revision, e.position],
			),
		).toEqual([
			[c.id, 7, 0],
			[a.id, 4, 1],
			[b.id, 2, 2],
		]);
	});

	it("removes the unclassified copy when duplicate entries collapse into one", () => {
		const unclassified = item("techStack", "React", 0);
		const classified = item("techStack", "React", 1, {
			classification: "AS_IS",
		});

		const result = plan({ techStack: ["React"] }, [
			unclassified,
			classified,
		]);

		expect(result.deletes.map((d) => d.id)).toEqual([unclassified.id]);
		expect(result.repositions).toEqual([
			{
				id: classified.id,
				section: "techStack",
				fromPosition: 1,
				toPosition: 0,
			},
		]);
	});

	it("removes the unclassified copy without a pending recommendation first", () => {
		const idle = item("projectTypes", "WEB_APP", 0);
		const awaiting = item("projectTypes", "WEB_APP", 1);

		const result = plan(
			{ projectTypes: ["WEB_APP"] },
			[idle, awaiting],
			[awaiting.id],
		);

		expect(result.deletes.map((d) => d.id)).toEqual([idle.id]);
		expect(result.outdatedRecommendationItemIds).toEqual([]);
	});

	it("removes an accepted item when a stale whole array is written after the accept", () => {
		const vue = item("techStack", "Vue", 0);
		const accepted = item("techStack", "Postgres", 1, {
			classification: "AS_IS",
			revision: 2,
		});

		const result = plan({ techStack: ["Vue"] }, [vue, accepted]);

		// The caller logs this removal with the project and the section.
		expect(result.deletes).toEqual([
			{
				id: accepted.id,
				section: "techStack",
				label: "Postgres",
				hadPendingRecommendation: false,
			},
		]);
	});

	it("projects every accepted item, To Be included, and keeps item count equal to column length", () => {
		const items = [
			item("goals", "Current goal.", 0, { classification: "AS_IS" }),
			item("goals", "Future goal.", 1, { classification: "TO_BE" }),
			item("techStack", "Rust", 1, { classification: "TO_BE" }),
			item("techStack", "Go", 0, { classification: "AS_IS" }),
			item("featureSnapshot", "Audit log", 0, {
				classification: "TO_BE",
			}),
			item("projectTypes", "API", 0),
		];

		const projected = projectAll(items);
		expect(projected.goals).toBe("Current goal.\n\nFuture goal.");
		expect(projected.techStack).toEqual(["Go", "Rust"]);
		expect(projected.features).toEqual(["Audit log"]);
		expect(projected.projectTypes).toEqual(["API"]);

		const columns = {
			goals: projected.goals,
			techStack: [...projected.techStack, "Elixir"],
			features: [],
			projectTypes: projected.projectTypes,
		};
		const after = apply(items, plan(columns, items));
		expect(after.filter((i) => i.section === "techStack")).toHaveLength(3);
		expect(
			after.filter((i) => i.section === "featureSnapshot"),
		).toHaveLength(0);
		expect(projectTechStack(after)).toEqual(columns.techStack);
	});

	it("projects no goals as the value a cleared field stores", () => {
		expect(projectGoals([])).toBe("");
		expect(EMPTY_GOALS_COLUMN_VALUE).toBe("");
		const last = item("goals", "Only goal.", 0);
		const result = plan({ goals: "" }, [last], [last.id]);
		expect(result.deletes.map((d) => d.id)).toEqual([last.id]);
		expect(result.outdatedRecommendationItemIds).toEqual([last.id]);
		expect(projectGoals(apply([last], result))).toBe(
			EMPTY_GOALS_COLUMN_VALUE,
		);
	});

	it("compares goals canonically", () => {
		expect(canonicalGoals(" A \r\n\r\n\r\nB\n")).toBe("A\nB");
		expect(goalsCanonicallyEqual("A\n\nB", "A\r\n\r\n\r\n  B  ")).toBe(
			true,
		);
		expect(goalsCanonicallyEqual("A\n\nB", "A\n\nB C")).toBe(false);
		expect(goalsCanonicallyEqual(null, "   ")).toBe(true);
	});

	it("re-plans to zero operations after applying the operations, for generated combinations", () => {
		let seed = 2188;
		const next = () => {
			seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
			return seed / 2_147_483_648;
		};
		const pick = <T>(values: readonly T[]): T =>
			values[Math.floor(next() * values.length)] as T;

		const listPool = [
			"React",
			"react",
			"Go",
			"",
			"  ",
			"Go",
			"x".repeat(600),
		];
		const goalPool = [
			"Ship it.",
			"Ship it.",
			"Line one\nline two",
			"Para A.\n\nPara B.",
			"  padded  ",
		];
		const separators = ["\n", "\n\n", "\r\n\r\n", "\n\n\n\n", "\n \n"];
		const listSections = [
			"techStack",
			"featureSnapshot",
			"projectTypes",
		] as const;

		for (let round = 0; round < 60; round += 1) {
			const items: OverviewSyncItem[] = [];
			for (const section of listSections) {
				const count = Math.floor(next() * 4);
				for (let i = 0; i < count; i += 1) {
					items.push(
						item(section, pick(listPool), Math.floor(next() * 6), {
							classification: pick(["NONE", "AS_IS", "TO_BE"]),
						}),
					);
				}
			}
			const goalCount = Math.floor(next() * 4);
			for (let i = 0; i < goalCount; i += 1) {
				items.push(
					item("goals", pick(goalPool), i * 2, {
						classification: pick(["NONE", "TO_BE"]),
						horizon: pick(["UNSPECIFIED", "CURRENT"]),
					}),
				);
			}
			const list = () =>
				next() < 0.15
					? null
					: Array.from({ length: Math.floor(next() * 5) }, () =>
							pick(listPool),
						);
			const goalParts = Array.from(
				{ length: Math.floor(next() * 4) },
				() => pick(goalPool),
			);
			const columns: OverviewSyncColumns = {
				goals:
					next() < 0.1
						? null
						: `${pick(["", "\n"])}${goalParts.join(pick(separators))}${pick(["", "\r\n"])}`,
				techStack: list(),
				features: list(),
				projectTypes: list(),
			};
			const pending = items.filter(() => next() < 0.3).map((i) => i.id);

			const first = plan(columns, items, pending);
			const after = apply(items, first);
			const second = plan(columns, after, pending);

			expect(second.creates).toEqual([]);
			expect(second.deletes).toEqual([]);
			expect(second.repositions).toEqual([]);

			// The merged view reads exactly as the applied rows do.
			const view = Object.values(first.view).flat();
			expect(projectAll(view)).toEqual(projectAll(after));
			for (const entry of view) {
				if (entry.kind === "existing") {
					expect(byId(after, entry.id).position).toBe(entry.position);
				}
			}
			expect(view).toHaveLength(after.length);

			const projected = projectAll(after);
			expect(projected.techStack).toEqual(columns.techStack ?? []);
			expect(projected.features).toEqual(columns.features ?? []);
			expect(projected.projectTypes).toEqual(columns.projectTypes ?? []);
			expect(goalsCanonicallyEqual(projected.goals, columns.goals)).toBe(
				true,
			);
		}
	});
});
