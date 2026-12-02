import { beforeEach, expect, it, vi } from "vitest";
import { readPublishingPmComments } from "../publishing-pm-comments";

const mocks = vi.hoisted(() => ({ findStories: vi.fn(), readSource: vi.fn() }));

vi.mock("@repo/database", () => ({
	db: { userStory: { findMany: mocks.findStories } },
}));
vi.mock("../../procedures/shared/pm-comments-context", () => ({
	readStoryPmCommentSource: mocks.readSource,
}));

const input = {
	projectId: "project-1",
	userId: "reader-1",
	organizationId: "org-1",
	linkedStoryIds: ["story-1"],
};
const story = {
	id: "story-1",
	identifier: "F-001",
	externalId: "1",
	externalUrl: "https://example.com/work/1",
	externalPmTarget: "pm-target",
};
const source = {
	toolLabel: "A PM tool",
	comments: [
		{
			body: "Synthetic evidence",
			author: "Synthetic author",
			createdAt: "2026-11-30T12:00:00Z",
		},
	],
};

beforeEach(() => {
	vi.resetAllMocks();
	mocks.findStories.mockResolvedValue([story]);
	mocks.readSource.mockResolvedValue(source);
});

it("reads only linked tickets with the current actor and original PM target", async () => {
	const discovered = await readPublishingPmComments(input);
	const [reference] = discovered.keys();
	expect(reference).toMatch(/^pm:story-1:[0-9a-f]{64}$/);
	expect(mocks.findStories).toHaveBeenCalledWith(
		expect.objectContaining({
			where: expect.objectContaining({
				projectId: input.projectId,
				id: { in: input.linkedStoryIds },
				project: {
					organizationId: input.organizationId,
					status: "ACTIVE",
					deletedAt: null,
				},
			}),
		}),
	);
	expect(mocks.readSource).toHaveBeenCalledWith(
		{
			projectId: input.projectId,
			userId: input.userId,
			organizationId: input.organizationId,
			story,
		},
		story.externalPmTarget,
	);
	if (!reference) {
		throw new Error("Expected a PM source reference");
	}
	await expect(
		readPublishingPmComments({ ...input, references: [reference] }),
	).resolves.toEqual(discovered);
	await expect(
		readPublishingPmComments({
			...input,
			linkedStoryIds: [],
			references: [reference],
		}),
	).resolves.toEqual(new Map());
	mocks.readSource.mockResolvedValue({
		...source,
		comments: [{ ...source.comments[0], body: "Updated source text" }],
	});
	await expect(
		readPublishingPmComments({ ...input, references: [reference] }),
	).resolves.toEqual(new Map());
	mocks.readSource.mockResolvedValue(null);
	await expect(
		readPublishingPmComments({ ...input, references: [reference] }),
	).resolves.toEqual(new Map());
});
