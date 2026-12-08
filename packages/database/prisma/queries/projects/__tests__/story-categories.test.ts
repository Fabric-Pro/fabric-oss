/**
 * Story categories against a small in-memory stand-in for the Prisma client:
 * enough of story_category, story_category_value, story_tag and user_story to
 * exercise resolution, tag replacement, merge and legacy-tag import.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown> & { id: string };

const { store, fakeDb } = vi.hoisted(() => {
	const store = {
		categories: [] as Row[],
		values: [] as Row[],
		tags: [] as Row[],
		stories: [] as Row[],
		seq: 0,
	};
	const id = (p: string) => `${p}${++store.seq}`;

	const startsWithCI = (v: string, p: string) =>
		v.toLowerCase().startsWith(p.toLowerCase());

	function tagMatches(t: Row, where: Record<string, any> = {}) {
		if (where.id?.in && !where.id.in.includes(t.id)) return false;
		if (where.storyId && t.storyId !== where.storyId) return false;
		if (
			where.value?.startsWith &&
			!startsWithCI(t.value as string, where.value.startsWith)
		)
			return false;
		if (
			where.value?.contains &&
			!(t.value as string).includes(where.value.contains)
		)
			return false;
		if (where.story?.projectId) {
			const s = store.stories.find((x) => x.id === t.storyId);
			if (!s || s.projectId !== where.story.projectId) return false;
		}
		return true;
	}
	function valueMatches(v: Row, where: Record<string, any> = {}) {
		if (where.id && v.id !== where.id) return false;
		if (where.projectId && v.projectId !== where.projectId) return false;
		if (where.categoryId && v.categoryId !== where.categoryId) return false;
		if (where.NOT?.id && v.id === where.NOT.id) return false;
		return true;
	}
	const withCategory = (v: Row) => ({
		...v,
		category: store.categories.find((c) => c.id === v.categoryId),
	});

	const fakeDb: any = {
		storyCategory: {
			upsert: vi.fn(async ({ where, create }: any) => {
				const k = where.projectId_key;
				const found = store.categories.find(
					(c) => c.projectId === k.projectId && c.key === k.key,
				);
				if (found) return found;
				const row = { id: id("cat"), isSystem: false, ...create };
				store.categories.push(row);
				return row;
			}),
			findUnique: vi.fn(async ({ where }: any) => {
				const k = where.projectId_key;
				return (
					store.categories.find(
						(c) => c.projectId === k.projectId && c.key === k.key,
					) ?? null
				);
			}),
			findUniqueOrThrow: vi.fn(async ({ where }: any) => {
				const c = store.categories.find((x) => x.id === where.id);
				if (!c) throw new Error("not found");
				return c;
			}),
			update: vi.fn(async ({ where, data }: any) => {
				const c = store.categories.find(
					(x) => x.id === where.id,
				) as Row;
				for (const [k, v] of Object.entries(data)) {
					if (v !== undefined) c[k] = v;
				}
				return c;
			}),
			findMany: vi.fn(async ({ where }: any) =>
				store.categories
					.filter((c) => c.projectId === where.projectId)
					.map((c) => ({
						...c,
						values: store.values.filter(
							(v) => v.categoryId === c.id,
						),
					})),
			),
		},
		storyCategoryValue: {
			findMany: vi.fn(async ({ where }: any) =>
				store.values.filter((v) => valueMatches(v, where)),
			),
			findFirst: vi.fn(async ({ where }: any) => {
				const v = store.values.find((x) => valueMatches(x, where));
				return v ? withCategory(v) : null;
			}),
			upsert: vi.fn(async ({ where, create }: any) => {
				const k = where.categoryId_slug;
				const found = store.values.find(
					(v) => v.categoryId === k.categoryId && v.slug === k.slug,
				);
				if (found) return found;
				const row = { id: id("val"), aliases: [], ...create };
				store.values.push(row);
				return row;
			}),
			update: vi.fn(async ({ where, data }: any) => {
				const v = store.values.find((x) => x.id === where.id) as Row;
				Object.assign(v, data);
				return v;
			}),
			delete: vi.fn(async ({ where }: any) => {
				store.values = store.values.filter((v) => v.id !== where.id);
			}),
		},
		storyTag: {
			findMany: vi.fn(async ({ where }: any) =>
				store.tags.filter((t) => tagMatches(t, where)),
			),
			deleteMany: vi.fn(async ({ where }: any) => {
				const before = store.tags.length;
				store.tags = store.tags.filter((t) => !tagMatches(t, where));
				return { count: before - store.tags.length };
			}),
			create: vi.fn(async ({ data }: any) => {
				const row = { id: id("tag"), assignedByAi: false, ...data };
				store.tags.push(row);
				return row;
			}),
			updateMany: vi.fn(async ({ where, data }: any) => {
				const hit = store.tags.filter((t) => tagMatches(t, where));
				for (const t of hit) Object.assign(t, data);
				return { count: hit.length };
			}),
			upsert: vi.fn(async ({ where, create }: any) => {
				const k = where.storyId_value;
				const found = store.tags.find(
					(t) => t.storyId === k.storyId && t.value === k.value,
				);
				if (found) return found;
				const row = { id: id("tag"), ...create };
				store.tags.push(row);
				return row;
			}),
		},
		userStory: {
			findFirst: vi.fn(
				async ({ where }: any) =>
					store.stories.find(
						(s) =>
							s.id === where.id &&
							s.projectId === where.projectId,
					) ?? null,
			),
			update: vi.fn(async () => ({})),
		},
		$queryRaw: vi.fn(async () => []),
		$transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(fakeDb)),
	};
	return { store, fakeDb };
});

vi.mock("../../../client", () => ({ db: fakeDb }));

const {
	ensureDefaultStoryCategories,
	listStoryCategories,
	mergeStoryCategoryValues,
	resolveOrCreateStoryCategoryValue,
	setStoryCategoryValueDescription,
	setStoryCategoryValues,
	StoryCategoryError,
	updateStoryCategorySettings,
} = await import("../story-categories");

const tagsOf = (storyId: string) =>
	store.tags
		.filter((t) => t.storyId === storyId)
		.map((t) => t.value)
		.sort();

beforeEach(() => {
	fakeDb.userStory.update.mockClear();
	store.categories = [];
	store.values = [];
	store.tags = [];
	store.stories = [
		{ id: "s1", projectId: "p1" },
		{ id: "s2", projectId: "p1" },
		{ id: "other", projectId: "p2" },
	];
	store.seq = 0;
});

describe("ensureDefaultStoryCategories", () => {
	it("creates the built-in Area and imports legacy area tags once per value", async () => {
		store.tags.push(
			{ id: "t1", storyId: "s1", value: "area:Payments" },
			{ id: "t2", storyId: "s2", value: "area:payment" },
			{ id: "t3", storyId: "other", value: "area:Elsewhere" },
		);

		await ensureDefaultStoryCategories("p1");
		await ensureDefaultStoryCategories("p1");

		expect(store.categories).toHaveLength(1);
		expect(store.categories[0]).toMatchObject({
			key: "area",
			isSystem: true,
		});
		// "Payments" and "payment" are one value; the other project's tag is ignored.
		expect(store.values.map((v) => v.slug)).toEqual(["payments"]);
	});
});

describe("listStoryCategories", () => {
	it("counts each work item once per value across spellings", async () => {
		store.tags.push(
			{ id: "t1", storyId: "s1", value: "area:Payments" },
			{ id: "t2", storyId: "s2", value: "area:payment" },
			{ id: "t3", storyId: "s2", value: "frontend" },
		);
		const [area] = await listStoryCategories("p1");
		expect(area?.values).toEqual([
			expect.objectContaining({ slug: "payments", usageCount: 2 }),
		]);
	});
});

describe("resolveOrCreateStoryCategoryValue", () => {
	it("returns the existing value for another spelling instead of creating one", async () => {
		await ensureDefaultStoryCategories("p1");
		const first = await resolveOrCreateStoryCategoryValue({
			projectId: "p1",
			categoryKey: "area",
			name: "AI Assistant",
			createdById: "u1",
		});
		const second = await resolveOrCreateStoryCategoryValue({
			projectId: "p1",
			categoryKey: "area",
			name: "ai-assistants",
			createdById: "u1",
		});
		expect(first.created).toBe(true);
		expect(second).toEqual({ value: first.value, created: false });
		expect(store.values).toHaveLength(1);
	});
});

describe("setStoryCategoryValues", () => {
	it("replaces the category's tags, rewriting a legacy spelling to the slug", async () => {
		store.tags.push(
			{ id: "t1", storyId: "s1", value: "area:Payments" },
			{ id: "t2", storyId: "s1", value: "frontend" },
		);
		await ensureDefaultStoryCategories("p1");

		const result = await setStoryCategoryValues({
			projectId: "p1",
			storyId: "s1",
			categoryKey: "area",
			values: [{ name: "payment" }, { name: "Roadmap" }],
			allowCreate: true,
			actorId: "u1",
			actorName: "Dev",
		});

		expect(result.values.map((v) => v.slug)).toEqual([
			"payments",
			"roadmap",
		]);
		expect(tagsOf("s1")).toEqual([
			"area:payments",
			"area:roadmap",
			"frontend",
		]);
	});

	it("refuses an unknown name when creating is not allowed", async () => {
		await ensureDefaultStoryCategories("p1");
		await expect(
			setStoryCategoryValues({
				projectId: "p1",
				storyId: "s1",
				categoryKey: "area",
				values: [{ name: "Unknown" }],
				allowCreate: false,
				actorId: "u1",
				actorName: null,
			}),
		).rejects.toBeInstanceOf(StoryCategoryError);
		expect(tagsOf("s1")).toEqual([]);
	});

	it("does not touch a work item of another project", async () => {
		await ensureDefaultStoryCategories("p1");
		await expect(
			setStoryCategoryValues({
				projectId: "p1",
				storyId: "other",
				categoryKey: "area",
				values: [{ name: "Payments" }],
				allowCreate: true,
				actorId: "u1",
				actorName: null,
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
	});
});

describe("setStoryCategoryValues from the AI classifier", () => {
	const aiSet = (storyId: string, names: string[]) =>
		setStoryCategoryValues({
			projectId: "p1",
			storyId,
			categoryKey: "area",
			values: names.map((name) => ({ name })),
			allowCreate: true,
			actorId: "u1",
			actorName: null,
			source: "ai",
		});

	it("marks its values as the classifier's and leaves the item's edit history alone", async () => {
		await ensureDefaultStoryCategories("p1");
		const result = await aiSet("s1", ["Payments"]);
		expect(result.skipped).toBe(false);
		expect(store.tags).toEqual([
			expect.objectContaining({
				value: "area:payments",
				assignedByAi: true,
			}),
		]);
		expect(fakeDb.userStory.update).not.toHaveBeenCalled();
	});

	it("never replaces a value a person set", async () => {
		store.tags.push({
			id: "t1",
			storyId: "s1",
			value: "area:payments",
			assignedByAi: false,
		});
		await ensureDefaultStoryCategories("p1");
		const result = await aiSet("s1", ["Roadmap"]);
		expect(result).toMatchObject({ skipped: true, values: [] });
		expect(tagsOf("s1")).toEqual(["area:payments"]);
	});

	it("replaces its own earlier values", async () => {
		await ensureDefaultStoryCategories("p1");
		await aiSet("s1", ["Payments"]);
		await aiSet("s1", ["Roadmap"]);
		expect(tagsOf("s1")).toEqual(["area:roadmap"]);
	});

	it("makes a kept value the person's once a person saves the category", async () => {
		await ensureDefaultStoryCategories("p1");
		await aiSet("s1", ["Payments"]);
		await setStoryCategoryValues({
			projectId: "p1",
			storyId: "s1",
			categoryKey: "area",
			values: [{ name: "Payments" }],
			allowCreate: false,
			actorId: "u2",
			actorName: "Dev",
		});
		expect(store.tags[0]).toMatchObject({ assignedByAi: false });
		expect((await aiSet("s1", ["Roadmap"])).skipped).toBe(true);
	});
});

describe("updateStoryCategorySettings", () => {
	beforeEach(() => ensureDefaultStoryCategories("p1"));

	it("refuses auto-fill without an instruction", async () => {
		await expect(
			updateStoryCategorySettings({
				projectId: "p1",
				categoryKey: "area",
				autoFill: true,
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
	});

	it("saves a trimmed instruction and turns auto-fill off when it is cleared", async () => {
		await updateStoryCategorySettings({
			projectId: "p1",
			categoryKey: "area",
			instruction: "  Pick the product area.  ",
			autoFill: true,
		});
		expect(store.categories[0]).toMatchObject({
			instruction: "Pick the product area.",
			autoFill: true,
		});
		await updateStoryCategorySettings({
			projectId: "p1",
			categoryKey: "area",
			instruction: "  ",
		});
		expect(store.categories[0]).toMatchObject({
			instruction: null,
			autoFill: false,
		});
	});
});

describe("setStoryCategoryValueDescription", () => {
	it("stores a trimmed description, clears an empty one, and refuses a long one", async () => {
		await ensureDefaultStoryCategories("p1");
		const { value } = await resolveOrCreateStoryCategoryValue({
			projectId: "p1",
			categoryKey: "area",
			name: "Payments",
			createdById: "u1",
		});
		await setStoryCategoryValueDescription({
			projectId: "p1",
			valueId: value.id,
			description: " Billing and refunds ",
		});
		expect(store.values[0]).toMatchObject({
			description: "Billing and refunds",
		});
		await setStoryCategoryValueDescription({
			projectId: "p1",
			valueId: value.id,
			description: "",
		});
		expect(store.values[0]).toMatchObject({ description: null });
		await expect(
			setStoryCategoryValueDescription({
				projectId: "p1",
				valueId: value.id,
				description: "x".repeat(501),
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
	});
});

describe("mergeStoryCategoryValues", () => {
	it("moves items to the target and keeps the source spellings as aliases", async () => {
		await ensureDefaultStoryCategories("p1");
		const billing = await resolveOrCreateStoryCategoryValue({
			projectId: "p1",
			categoryKey: "area",
			name: "Billing",
			createdById: "u1",
		});
		const payments = await resolveOrCreateStoryCategoryValue({
			projectId: "p1",
			categoryKey: "area",
			name: "Payments",
			createdById: "u1",
		});
		store.tags.push(
			{ id: "t1", storyId: "s1", value: "area:billing" },
			{ id: "t2", storyId: "s2", value: "area:billing" },
			{ id: "t3", storyId: "s2", value: "area:payments" },
		);

		const result = await mergeStoryCategoryValues({
			projectId: "p1",
			sourceId: billing.value.id,
			targetId: payments.value.id,
			actorId: "u1",
		});

		expect(result.movedItems).toBe(2);
		expect(tagsOf("s1")).toEqual(["area:payments"]);
		expect(tagsOf("s2")).toEqual(["area:payments"]);
		expect(store.values).toHaveLength(1);
		expect(store.values[0]?.aliases).toContain("billing");
		const again = await resolveOrCreateStoryCategoryValue({
			projectId: "p1",
			categoryKey: "area",
			name: "Billing",
			createdById: "u1",
		});
		expect(again.created).toBe(false);
		expect(again.value.id).toBe(payments.value.id);
	});
});
