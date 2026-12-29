import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const state = vi.hoisted((): { client?: Client } => ({}));
vi.mock("../prisma/client", async (original) => ({
	...(await original<typeof import("../prisma/client")>()),
	db: {
		async $queryRaw(query: { text: string; values: unknown[] }) {
			if (!state.client) {
				throw new Error("Local search fixture is unavailable");
			}
			return (await state.client.query(query.text, query.values)).rows;
		},
	},
}));

import {
	countHiddenRoadmapItems,
	findAccessibleRecent,
	searchProjects,
	searchRoadmapItems,
} from "../prisma/queries/projects/global-search";

describe.skipIf(process.env.RUN_DB_INTEGRATION !== "1")(
	"global project search against Postgres",
	() => {
		const input = {
			organizationId: "org",
			userId: "reader",
			currentProjectId: "current",
		};

		beforeAll(async () => {
			const connectionString =
				process.env.GLOBAL_SEARCH_TEST_DATABASE_URL;
			const url = new URL(connectionString ?? "");
			if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
				throw new Error("Local database required");
			}
			const client = new Client({ connectionString });
			await client.connect();
			state.client = client;
			await client.query(`
				CREATE TEMP TABLE organization (id text, "deletedAt" timestamp);
				CREATE TEMP TABLE project (id text, name text, "organizationId" text, "userId" text,
					"deletedAt" timestamp, status text, "initiativesEnabled" boolean,
					"projectTabConfig" jsonb);
				CREATE TEMP TABLE project_user_preference ("projectId" text, "userId" text,
					"projectTabPrefs" jsonb, "lastVisitedAt" timestamp);
				CREATE TEMP TABLE project_member (id text, "projectId" text, "userId" text,
					role text, "acceptedAt" timestamp, "expiresAt" timestamp);
				CREATE TEMP TABLE member (id text, "organizationId" text, "userId" text, role text);
				CREATE TEMP TABLE project_story_status (id text, "projectId" text, name text);
				CREATE TEMP TABLE user_story (id text, "projectId" text, title text, identifier text,
					kind text, "externalId" text, "externalUrl" text, description text,
					"draftingStage" text DEFAULT 'DRAFT', "statusId" text, "updatedAt" timestamp);

				INSERT INTO organization VALUES ('org', NULL), ('foreign-org', NULL), ('deleted-org', NOW());
				INSERT INTO member VALUES ('org-reader', 'org', 'reader', 'admin'),
					('foreign-reader', 'foreign-org', 'reader', 'admin'),
					('deleted-reader', 'deleted-org', 'reader', 'admin');
				INSERT INTO project VALUES
					('current', 'Current project', 'org', 'owner', NULL, 'ACTIVE', false),
					('mine', 'Another project', 'org', 'reader', NULL, 'ACTIVE', true),
					('unshared', 'Unshared project', 'org', 'owner', NULL, 'ACTIVE', true),
					('trash', 'Deleted project', 'org', 'reader', NOW(), 'ACTIVE', true),
					('draft', 'Draft project', 'org', 'reader', NULL, 'DRAFT', true),
					('foreign', 'Foreign project', 'foreign-org', 'reader', NULL, 'ACTIVE', true),
					('deactivated', 'Deactivated project', 'deleted-org', 'reader', NULL, 'ACTIVE', true);
				INSERT INTO project_member VALUES
					('reader-current', 'current', 'reader', 'VIEWER', NOW(), NULL),
					('guest-current', 'current', 'guest', 'VIEWER', NOW(), NULL),
					('pending-unshared', 'unshared', 'reader', 'VIEWER', NULL, NULL),
					('expired-unshared', 'unshared', 'guest', 'VIEWER', NOW(), '2000-01-01');
				INSERT INTO user_story VALUES
					('imported', 'current', 'Imported card', '11', 'FEATURE', 'stable-card-id',
						'https://app.fizzy.do/example/cards/42?source=test', NULL),
					('linked', 'mine', 'Linked ticket', '938', 'FEATURE', 'US-123', NULL, NULL),
					('other-linked', 'mine', 'Other ticket', '939', 'FEATURE', 'US-1230', NULL, NULL),
					('legacy', 'mine', 'Legacy work item', 'B-042', 'BUG', NULL, NULL, NULL),
					('plain', 'mine', 'Local work item', '42', 'FEATURE', NULL, NULL, NULL),
					('external-id', 'mine', 'Synced work item', '10', 'FEATURE', '#42', NULL, NULL),
					('external-other-number', 'current', 'Card 142', '142', 'FEATURE', '#142',
						'https://app.fizzy.do/example/cards/142', NULL),
					('external-other-host', 'current', 'Unrelated host', '12', 'FEATURE', 'PM-42',
						'https://example.com/cards/42', NULL),
					('external-edit', 'current', 'Card subpage', '13', 'FEATURE', NULL,
						'https://app.fizzy.do/example/cards/42/edit', NULL),
					('feature', 'current', 'Search design', '1', 'FEATURE', NULL, NULL, NULL),
					('title-match', 'current', 'Design notes for search', '3', 'FEATURE', NULL, NULL, NULL),
					('keyword', 'current', 'Search cookbook', '2', 'FEATURE', NULL, NULL, 'The design notes'),
					('initiative', 'current', 'Hidden search design', '42', 'INITIATIVE', NULL, NULL, NULL),
					('other-project-title-match', 'mine', 'Search design', '15', 'FEATURE', NULL, NULL, NULL),
					('literal', 'current', '90% complete_under review', '14', 'FEATURE', NULL, NULL, NULL);
				INSERT INTO user_story
					SELECT id, id, 'Search design', '42', 'FEATURE', NULL, NULL, NULL
					FROM project WHERE id IN ('unshared', 'trash', 'draft', 'foreign', 'deactivated');
				INSERT INTO user_story VALUES
					('closed', 'mine', 'Zebra search design', '16', 'FEATURE', NULL, NULL, NULL, 'CLOSED');
				-- Projects whose Roadmap tab the reader cannot see: hidden by the
				-- admin override, or by the reader's own preferences.
				INSERT INTO project VALUES
					('admin-hidden', 'Admin hidden roadmap', 'org', 'reader', NULL, 'ACTIVE', true,
						'{"overrides":{"stories":false}}'),
					('pref-hidden', 'Personally hidden roadmap', 'org', 'reader', NULL, 'ACTIVE', true, NULL);
				INSERT INTO project_user_preference VALUES
					('pref-hidden', 'reader', '{"hidden":["stories"]}'),
					('mine', 'reader', '{"hidden":["documents"]}');
				INSERT INTO user_story VALUES
					('admin-hidden-item', 'admin-hidden', 'Search design', '17', 'FEATURE', NULL, NULL, NULL, DEFAULT),
					('admin-hidden-closed', 'admin-hidden', 'Search design', '18', 'FEATURE', NULL, NULL, NULL, 'CLOSED'),
					('pref-hidden-item', 'pref-hidden', 'Search design', '19', 'FEATURE', NULL, NULL, NULL, DEFAULT);
				INSERT INTO project_story_status VALUES ('live', 'current', 'In review'), ('other', 'mine', 'Private label');
				UPDATE user_story SET "updatedAt" = '2026-06-07', "statusId" = 'live' WHERE id = 'feature';
				UPDATE user_story SET "statusId" = 'other' WHERE id = 'title-match';
			`);
		});

		it("ranks a literal project name above recent partial matches before limiting", async () => {
			await state.client?.query(`
				INSERT INTO project VALUES
					('archive', 'Orders_1 archive', 'org', 'reader', NULL, 'ACTIVE', false),
					('orders', 'Orders_1', 'org', 'reader', NULL, 'ACTIVE', false),
					('wildcard', 'OrdersX1', 'org', 'reader', NULL, 'ACTIVE', false),
					('outside', 'Orders_1', 'foreign-org', 'reader', NULL, 'ACTIVE', false);
				INSERT INTO project_user_preference VALUES ('archive', 'reader', NULL, NOW());
			`);
			const lookup = { ...input, query: "orders_1", limit: 1 };
			const recent = await searchProjects(lookup);
			expect(recent.map((p) => p.id)).toEqual(["archive"]);
			expect(recent[0]).not.toHaveProperty("exactName");
			const named = { ...lookup, preferExactName: true };
			expect(await searchProjects(named)).toMatchObject([
				{ id: "orders", exactName: true },
			]);
			await state.client?.query(`
				INSERT INTO project VALUES
					('orders-copy', 'Orders_1', 'org', 'reader', NULL, 'ACTIVE', false)
			`);
			expect(await searchProjects({ ...named, limit: 5 })).toMatchObject([
				{ id: "orders", exactName: true },
				{ id: "orders-copy", exactName: true },
				{ id: "archive", exactName: false },
			]);
		});

		afterAll(async () => state.client?.end());

		it("ranks recent equal matches and reads status only inside the authorized project", async () => {
			const request = {
				...input,
				discovery: true,
				query: "search design",
			};
			const candidates = await searchRoadmapItems({
				...request,
				currentProjectId: undefined,
			});
			expect(candidates.map((row) => row.id)).toEqual([
				"feature",
				"other-project-title-match",
				"title-match",
				"keyword",
			]);
			expect(candidates[0]).not.toHaveProperty("status");
			const visible = await searchRoadmapItems({
				...request,
				scopeProjectId: "current",
			});
			expect(visible[0]).toMatchObject({
				status: "In review",
				updatedAt: expect.any(Date),
			});
			expect(visible[1]).toMatchObject({
				id: "title-match",
				status: null,
			});
			expect(
				await searchRoadmapItems({
					...request,
					scopeProjectId: "foreign",
				}),
			).toEqual([]);
		});
		it.each([
			["F-001", "feature"],
			["B-42", "legacy"],
			["TASK-001", "feature"],
			["us-0123", "linked"],
		])("matches migrated identifiers exactly for %s", async (query, id) => {
			const hits = await searchRoadmapItems({
				...input,
				discovery: true,
				query,
			});
			if (query === "B-42") {
				expect(hits.map((row) => row.id)).toEqual(["legacy", "plain"]);
			} else {
				expect(hits.map((row) => row.id)).toEqual([id]);
			}
		});

		it.each([
			["current", "F-001", true],
			["current", "TASK-001", false],
			["current", "B-001", false],
			["mine", "us-0123", true],
		] as const)(
			"verifies scoped identifiers only for the requested kind or link (%s, %s)",
			async (scopeProjectId, query, exactTicket) => {
				const request = { ...input, query, discovery: true };
				const [hit] = await searchRoadmapItems({
					...request,
					scopeProjectId,
				});
				expect(hit.exactTicket).toBe(exactTicket);
				expect(hit).not.toHaveProperty("externalId");
				expect(
					(await searchRoadmapItems(request))[0],
				).not.toHaveProperty("exactTicket");
			},
		);

		it.each(["42", "#42", "#042"])(
			"finds exact ticket numbers in project order for %s",
			async (query) => {
				const hits = await searchRoadmapItems({ ...input, query });
				expect(hits.map(({ id }) => id)).toEqual([
					"imported",
					"legacy",
					"plain",
					"external-id",
				]);
				expect(hits[0]).toEqual({
					id: "imported",
					projectId: "current",
					projectName: "Current project",
					title: "Imported card",
					identifier: "11",
					hidden: false,
					ticketNumber: "42",
				});
			},
		);

		it("hides closed matches until asked, then lists them first", async () => {
			const query = "Search design";
			const visible = await searchRoadmapItems({ ...input, query });
			expect(visible.map(({ id }) => id)).not.toContain("closed");
			const hiddenCount = await countHiddenRoadmapItems({
				...input,
				query,
			});
			expect(hiddenCount).toBe(1);
			const included = await searchRoadmapItems({
				...input,
				query,
				includeHidden: true,
			});
			expect(included[0]).toMatchObject({ id: "closed", hidden: true });
		});

		it("leaves out work items and hidden counts of projects whose Roadmap tab is hidden", async () => {
			const query = "Search design";
			const hits = await searchRoadmapItems({
				...input,
				query,
				includeHidden: true,
			});
			const projects = hits.map(({ projectId }) => projectId);
			expect(projects).not.toContain("admin-hidden");
			expect(projects).not.toContain("pref-hidden");
			// Hiding another tab leaves the project's work items in place.
			expect(projects).toContain("mine");
			// The closed match in the admin-hidden project is not counted.
			expect(await countHiddenRoadmapItems({ ...input, query })).toBe(1);
		});

		it("limits matches to the scoped project", async () => {
			const hits = await searchRoadmapItems({
				...input,
				query: "Search design",
				scopeProjectId: "mine",
			});
			expect(hits.map(({ id }) => id)).toEqual([
				"other-project-title-match",
			]);
		});

		it("ranks project context first, then title relevance over body matches", async () => {
			const hits = await searchRoadmapItems({
				...input,
				query: "Search design",
			});
			expect(hits.map(({ id }) => id)).toEqual([
				"feature",
				"title-match",
				"keyword",
				"other-project-title-match",
			]);
		});

		it("limits a project guest to current accepted grants", async () => {
			const hits = await searchRoadmapItems({
				...input,
				userId: "guest",
				query: "#42",
			});
			expect(hits.map(({ id }) => id)).toEqual(["imported"]);
		});

		it("never lets the ranking hint select or add another tenant", async () => {
			const hits = await searchRoadmapItems({
				...input,
				currentProjectId: "foreign",
				query: "42",
			});
			expect(hits.map(({ id }) => id).sort()).toEqual([
				"external-id",
				"imported",
				"legacy",
				"plain",
			]);
			await expect(
				searchRoadmapItems({
					...input,
					organizationId: "deleted-org",
					query: "42",
				}),
			).resolves.toEqual([]);
		});

		it("treats LIKE metacharacters as literal query text", async () => {
			for (const query of ["%", "_"]) {
				const hits = await searchRoadmapItems({ ...input, query });
				expect(hits.map(({ id }) => id)).toEqual(["literal"]);
			}
		});

		it("keeps only recent projects and work items the caller can still open", async () => {
			const recent = await findAccessibleRecent({
				organizationId: "org",
				userId: "reader",
				projectIds: [
					"current",
					"mine",
					"unshared",
					"trash",
					"draft",
					"foreign",
				],
				storyIds: [
					"imported",
					"legacy",
					"initiative",
					"unshared",
					"foreign",
				],
			});
			expect(recent.projects.map(({ id }) => id).sort()).toEqual([
				"current",
				"mine",
			]);
			expect(recent.stories.map(({ id }) => id).sort()).toEqual([
				"imported",
				"legacy",
			]);
			// A work item on a hidden Roadmap tab no longer resolves.
			const hiddenRoadmap = await findAccessibleRecent({
				organizationId: "org",
				userId: "reader",
				projectIds: [],
				storyIds: ["admin-hidden-item", "pref-hidden-item", "legacy"],
			});
			expect(hiddenRoadmap.stories.map(({ id }) => id)).toEqual([
				"legacy",
			]);
			const guest = await findAccessibleRecent({
				organizationId: "org",
				userId: "guest",
				projectIds: ["current", "mine"],
				storyIds: ["imported", "legacy"],
			});
			expect(guest.projects.map(({ id }) => id)).toEqual(["current"]);
			expect(guest.stories.map(({ id }) => id)).toEqual(["imported"]);
		});
	},
);
