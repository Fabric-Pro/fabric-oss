import { call } from "@orpc/server";
import { expect, it, vi } from "vitest";
import {
	getRoadmapViewProcedure,
	updateRoadmapViewProcedure,
} from "../roadmap-view";

type RequestContext = {
	user: { id: string };
	session: { activeOrganizationId: string | null };
};

const { findUnique, upsert, getProjectAccessById } = vi.hoisted(() => ({
	findUnique: vi.fn(),
	upsert: vi.fn(),
	getProjectAccessById: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	db: { projectUserPreference: { findUnique, upsert } },
	getProjectAccessById,
}));

vi.mock("../../../../orpc/procedures", async () => {
	const { os } = await import("@orpc/server");
	return {
		tenantProtectedProcedure: os.$context<RequestContext>(),
		Permissions: { PROJECT_READ: "PROJECT_READ" },
		requirePermission: () => os.middleware(({ next }) => next()),
		resolveOrganizationId: () => null,
	};
});

it("persists the explicit Tags setting through the roadmap view API", async () => {
	const context: RequestContext = {
		user: { id: "example-user" },
		session: { activeOrganizationId: null },
	};
	const input = { projectId: "example-project", organizationId: null };
	const where = {
		projectId_userId: {
			projectId: input.projectId,
			userId: context.user.id,
		},
	};
	const roadmapStoryOrder = { "example-story": 1 };
	let storedView: unknown = null;

	getProjectAccessById.mockResolvedValue({ organizationId: null });
	upsert.mockImplementation(
		async ({ update }: { update: { roadmapView: unknown } }) => {
			storedView = update.roadmapView;
			return { roadmapView: storedView, roadmapStoryOrder };
		},
	);
	findUnique.mockImplementation(async () => ({
		roadmapView: storedView,
		roadmapStoryOrder,
	}));

	for (const tags of [true, false]) {
		const roadmapView = { columns: { stage: true, tags } };

		const saved = await call(
			updateRoadmapViewProcedure,
			{ ...input, roadmapView },
			{ context },
		);
		expect(saved).toEqual({ roadmapView });
		expect(upsert).toHaveBeenLastCalledWith(
			expect.objectContaining({
				where,
				create: {
					projectId: input.projectId,
					userId: context.user.id,
					organizationId: null,
					roadmapView,
				},
				update: { organizationId: null, roadmapView },
			}),
		);
		const loaded = await call(getRoadmapViewProcedure, input, { context });
		expect(findUnique).toHaveBeenLastCalledWith(
			expect.objectContaining({ where }),
		);
		expect(loaded).toEqual({ roadmapView, roadmapStoryOrder });
	}
});
