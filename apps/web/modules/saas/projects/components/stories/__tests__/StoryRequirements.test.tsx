import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { StoryRequirements } from "../StoryRequirements";

const api = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn() }));
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: { projects: { stories: api } },
}));
vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		projects: {
			stories: {
				get: { queryKey: () => ["get"] },
				board: { key: () => ["board"] },
				maturation: {
					getEditorState: { queryKey: () => ["maturation"] },
				},
			},
		},
	},
}));
const story = {
	id: "item",
	version: 2,
	title: "Stock",
	description: "Count bundles",
	acceptanceCriteria: "Report a shortfall",
};
const mount = (canEdit = true, initial = story) => {
	const client = new QueryClient();
	const invalidate = vi.spyOn(client, "invalidateQueries");
	render(
		<QueryClientProvider client={client}>
			<StoryRequirements
				projectId="project"
				organizationId="org"
				story={initial}
				canEdit={canEdit}
			>
				Setup
			</StoryRequirements>
		</QueryClientProvider>,
	);
	return { user: userEvent.setup(), invalidate };
};
beforeEach(() => {
	vi.clearAllMocks();
	api.get.mockResolvedValue({ canEdit: true, story });
	api.update.mockResolvedValue({ story });
});
describe("Work item without assisted grooming", () => {
	it("keeps saved requirements visible for a viewer with no edit action", () => {
		mount(false);
		expect(screen.getByText("Count bundles")).toBeVisible();
		expect(screen.getByText("Report a shortfall")).toBeVisible();
		expect(screen.queryByRole("button")).toBeNull();
	});
	it("sends only the edited criteria and refreshes the project board", async () => {
		const { user, invalidate } = mount();
		await user.click(screen.getByRole("button", { name: "edit" }));
		await user.type(screen.getByLabelText("criteria"), " of 35");
		await user.click(screen.getByRole("button", { name: "save" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(api.update).toHaveBeenCalledWith({
			storyId: "item",
			organizationId: "org",
			projectId: "project",
			acceptanceCriteria: "Report a shortfall of 35",
		});
		expect(invalidate).toHaveBeenCalledWith({ queryKey: ["board"] });
	});
	it.each([
		{ canEdit: false, story },
		{
			canEdit: true,
			story: { ...story, codingRuns: [{ status: "RUNNING" }] },
		},
		{
			canEdit: true,
			story: {
				...story,
				tasks: [{ codingRuns: [{ status: "QUEUED" }] }],
			},
		},
		{ canEdit: true, story: { ...story, version: 3 } },
		{ canEdit: true, story: { ...story, title: "Renamed" } },
	])("refuses stale changes and revoked access", async (fresh) => {
		api.get.mockResolvedValue(fresh);
		const { user } = mount();
		await user.click(screen.getByRole("button", { name: "edit" }));
		await user.type(screen.getByLabelText("requirements"), " now");
		await user.click(screen.getByRole("button", { name: "save" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("conflict");
		expect(api.update).not.toHaveBeenCalled();
		expect(screen.getByLabelText("requirements")).toHaveValue(
			"Count bundles now",
		);
	});
	it("retains the draft on failure, without copying signed media into the patch", async () => {
		api.update.mockRejectedValueOnce(new Error("offline"));
		const { user } = mount(true, {
			...story,
			description: '<img src="example" data-s3-key="story-media/test" />',
		});
		await user.click(screen.getByRole("button", { name: "edit" }));
		expect(screen.getByLabelText("requirements")).toHaveAttribute(
			"readonly",
		);
		await user.type(screen.getByLabelText("criteria"), " now");
		await user.click(screen.getByRole("button", { name: "save" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("failed");
		expect(api.update.mock.calls[0]?.[0]).not.toHaveProperty("description");
		expect(screen.getByLabelText("criteria")).toHaveValue(
			"Report a shortfall now",
		);
	});
	it("reads legacy embedded criteria once", () => {
		mount(false, {
			...story,
			description: `${story.description}\n\n## Acceptance Criteria\n\n${story.acceptanceCriteria}`,
		});
		expect(screen.getAllByText(story.acceptanceCriteria)).toHaveLength(1);
	});
});
