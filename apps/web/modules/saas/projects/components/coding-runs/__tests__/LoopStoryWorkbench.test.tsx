import {
	onlineManager,
	QueryClient,
	QueryClientProvider,
} from "@tanstack/react-query";
import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LoopStoryWorkbench } from "../LoopStoryWorkbench";

const api = vi.hoisted(() => ({
	get: vi.fn(),
	list: vi.fn(),
	decideLoopCheckpoint: vi.fn(),
}));
vi.mock("@shared/lib/orpc-client", () => ({ orpcClient: { codingRuns: api } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const head = "b".repeat(40);
const base = "a".repeat(40);
const run = {
	id: "first",
	organizationId: "organization",
	projectId: "project",
	storyId: "story",
	provider: "LOOP",
	status: "PR_OPENED",
	createdAt: new Date("2026-01-01T00:00:00Z"),
	events: [],
	storyTask: { title: "Generate report" },
	pullRequestNumber: 5,
	repositoryOwner: "example",
	repositoryName: "reports",
	pullRequestUrl: "https://github.com/example/reports/pull/5",
	providerMetadata: {
		executionTarget: { name: "Review runner" },
		loop: {
			head,
			base,
			state: "reviewing",
			criteria: [{ id: "AC1", text: "Quote each name" }],
		},
	},
	loopEvidence: {
		head,
		summary: { total: 1, verified: 0 },
		checks: [],
		criteria: [],
		findings: [
			{
				source: "reviewer",
				state: "open",
				evidence: "Inspect the report",
			},
		],
	},
};
const other = {
	...run,
	id: "other",
	status: "AWAITING_APPROVAL",
	storyTask: { title: "Add an export" },
	providerMetadata: {
		loop: {
			criteria: [{ id: "AC2", text: "Export rows" }],
			checkpoint: { id: "plan-1", stage: "plan" },
		},
	},
	pullRequestNumber: null,
	pullRequestUrl: null,
	loopEvidence: null,
};
const privateRun = {
	...run,
	id: "hidden",
	providerMetadata: { privateSession: true },
	storyTask: { title: "Private title" },
};
const defaults = {
	stories: [{ id: "story", identifier: "F-1", title: "Reporting" }],
	projectId: "project",
	organizationId: "organization",
	loopStory: "story",
	loopRun: "first",
	onSelect: vi.fn(),
	onSession: vi.fn(),
};
function setup(props: Partial<Parameters<typeof LoopStoryWorkbench>[0]> = {}) {
	const client = new QueryClient();
	const view = (next: typeof props) => (
		<QueryClientProvider client={client}>
			<LoopStoryWorkbench {...defaults} {...next} />
		</QueryClientProvider>
	);
	const { rerender } = render(view(props));
	return { client, update: (next: typeof props) => rerender(view(next)) };
}
beforeEach(() => {
	vi.resetAllMocks();
	api.list.mockResolvedValue([
		run,
		other,
		privateRun,
		{ ...run, id: "native", provider: "BACKGROUND_AGENTS" },
		{ ...run, id: "wrong", storyId: "s2" },
		{ ...run, id: "different", projectId: "p2" },
	]);
	api.get.mockImplementation(async ({ id }) => (id === run.id ? run : other));
});
const savedClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
const savedLocation = window.location.href;
afterEach(async () => {
	await act(async () => {
		onlineManager.setOnline(true);
	});
	if (savedClipboard) {
		Object.defineProperty(navigator, "clipboard", savedClipboard);
	} else {
		Reflect.deleteProperty(navigator, "clipboard");
	}
	window.history.replaceState({}, "", savedLocation);
});

it("opens only the requested public run and copies a scoped, reloadable link", async () => {
	const writeText = vi.fn().mockResolvedValue(undefined);
	Object.defineProperty(navigator, "clipboard", {
		value: { writeText },
		configurable: true,
	});
	window.history.replaceState(
		{},
		"",
		"/app/example/projects/project?q=filter&proposal=drop#section",
	);
	setup();
	await screen.findByText(/Inspect the report/);
	const rail = within(screen.getByRole("navigation", { name: "Story runs" }));
	expect(rail.getAllByRole("button")).toHaveLength(2);
	expect(rail.getByText("Needs attention · 1")).toBeTruthy();
	expect(rail.getByText("Review · 1")).toBeTruthy();
	expect(rail.queryByText("Private title")).toBeNull();
	expect(api.list).toHaveBeenCalledWith({
		storyId: "story",
		organizationId: "organization",
	});
	expect(api.get).toHaveBeenCalledTimes(1);
	expect(api.get).toHaveBeenCalledWith({
		id: "first",
		organizationId: "organization",
	});
	expect(screen.getByText("Review only", { exact: false })).toBeTruthy();
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: "Copy run link" }));
	});
	expect(writeText).toHaveBeenCalledWith(
		window.location.origin +
			"/app/example/projects/project?tab=stories&loopStory=story&loopRun=first",
	);
	fireEvent.mouseDown(screen.getByRole("tab", { name: "Diff" }), {
		button: 0,
	});
	expect(screen.getByText(head)).toBeTruthy();
	expect(screen.getByText(base)).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: "Open session" }));
	expect(defaults.onSession).toHaveBeenCalledWith("first");
	fireEvent.click(screen.getByRole("button", { name: "Close" }));
	expect(defaults.onSelect).toHaveBeenCalledWith({
		loopStory: null,
		loopRun: null,
	});
});

it("moves to the chosen run without reusing findings, review selection or a checkpoint draft", async () => {
	const { update, client } = setup();
	await screen.findByText(/Inspect the report/);
	fireEvent.mouseDown(screen.getByRole("tab", { name: "Guide" }), {
		button: 0,
	});
	fireEvent.click(screen.getByRole("button", { name: /Add an export/ }));
	expect(defaults.onSelect).toHaveBeenCalledWith({
		loopStory: "story",
		loopRun: "other",
	});
	update({ loopRun: "other" });
	await screen.findByText("Plan to approve");
	expect(
		screen
			.getByRole("tab", { name: "Overview" })
			.getAttribute("aria-selected"),
	).toBe("true");
	expect(screen.queryByText(/Inspect the report/)).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Ask for changes" }));
	fireEvent.change(screen.getByRole("textbox"), {
		target: { value: "Only on the old plan" },
	});
	api.get.mockResolvedValue({
		...other,
		providerMetadata: {
			loop: {
				...other.providerMetadata.loop,
				checkpoint: { stage: "plan", id: "plan-2" },
			},
		},
	});
	await act(async () => {
		await client.invalidateQueries({ queryKey: ["codingRun", "other"] });
	});
	await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
	expect(api.decideLoopCheckpoint).not.toHaveBeenCalled();
});
it.each(["hidden", "wrong", "different", "native", "missing"])(
	"never loads an excluded link %s",
	async (loopRun) => {
		setup({ loopRun });
		await screen.findByText("This run is unavailable.");
		expect(api.get).not.toHaveBeenCalled();
		expect(
			screen.queryByRole("button", { name: "Open session" }),
		).toBeNull();
	},
);
it("does not query a story absent from the project", () => {
	setup({ loopStory: "elsewhere" });
	expect(api.list).not.toHaveBeenCalled();
	expect(api.get).not.toHaveBeenCalled();
});
it.each([
	{ ...privateRun, id: run.id },
	{ ...run, storyId: "elsewhere" },
	{ ...run, id: "changed" },
	{ ...run, projectId: "another" },
])("withholds a mismatched detail response %#", async (result) => {
	api.get.mockResolvedValue(result);
	setup();
	await waitFor(() =>
		expect(
			screen.getAllByText("This run is unavailable.").length,
		).toBeGreaterThan(0),
	);
	expect(screen.queryByText(/Inspect the report/)).toBeNull();
	expect(screen.queryByText("Generate report")).toBeNull();
});
it("drops the previous evidence when a refetch loses access and allows a retry", async () => {
	const { client } = setup();
	await screen.findByText(/Inspect the report/);
	api.get.mockRejectedValueOnce(new Error("unavailable"));
	await act(async () => {
		await client.invalidateQueries({ queryKey: ["codingRun"] });
	});
	await waitFor(() =>
		expect(screen.queryByText(/Inspect the report/)).toBeNull(),
	);
	fireEvent.click(screen.getByRole("button", { name: "Retry" }));
	await screen.findByText(/Inspect the report/);
	api.list.mockResolvedValue([privateRun]);
	await act(async () => {
		await client.invalidateQueries({ queryKey: ["loopStoryRuns"] });
	});
	await waitFor(() =>
		expect(screen.queryByText(/Inspect the report/)).toBeNull(),
	);
	expect(screen.queryByText("Private title")).toBeNull();
});
it("shows an offline state instead of an approval", () => {
	onlineManager.setOnline(false);
	setup({ loopRun: "other" });
	expect(screen.getAllByText(/offline/).length).toBeGreaterThan(0);
	expect(screen.queryByRole("button", { name: "Approve plan" })).toBeNull();
});

it("keeps a revoked run out of the rail when the user switches to another run", async () => {
	const { client, update } = setup();
	await screen.findByText(/Inspect the report/);
	api.get.mockResolvedValueOnce({ ...privateRun, id: "first" });
	await act(async () => {
		await client.invalidateQueries({ queryKey: ["codingRun"] });
	});
	await screen.findByText("This run is unavailable.");
	update({ loopRun: "other" });
	await screen.findByText("Plan to approve");
	expect(screen.queryByText("Generate report")).toBeNull();
	expect(screen.queryByText("Review · 1")).toBeNull();
});
it("keeps the last observed status in the rail across run changes", async () => {
	const { client, update } = setup({ loopRun: "other" });
	await screen.findByText("Plan to approve");
	api.get.mockResolvedValueOnce({
		...other,
		status: "RUNNING",
		providerMetadata: { loop: { state: "planned" } },
	});
	await act(async () => {
		await client.invalidateQueries({ queryKey: ["codingRun"] });
	});
	await screen.findByText("Running · 1");
	update({ loopRun: "first" });
	await screen.findByText(/Inspect the report/);
	expect(screen.getByText("Running · 1")).toBeTruthy();
	expect(screen.queryByText("Needs attention · 1")).toBeNull();
});
it("drops all rows if the list rejects and can reload from the persistent header", async () => {
	const { client } = setup();
	await screen.findByText(/Inspect the report/);
	fireEvent.click(screen.getByRole("button", { name: "Review" }));
	api.list.mockRejectedValueOnce(new Error("unavailable"));
	await act(async () => {
		await client.invalidateQueries({ queryKey: ["loopStoryRuns"] });
	});
	const retry = await screen.findByRole("button", { name: "Retry" });
	expect(retry.closest("section,nav")).toBeNull();
	expect(screen.queryByText(/Inspect the report/)).toBeNull();
	expect(screen.queryByText("Needs attention · 1")).toBeNull();
	fireEvent.click(retry);
	await screen.findByText(/Inspect the report/);
});
it("allows retry before a run is chosen and displays an empty story", async () => {
	api.list
		.mockRejectedValueOnce(new Error("unavailable"))
		.mockResolvedValueOnce([]);
	setup({ loopRun: null });
	fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
	await screen.findByText("No visible Loop runs for this story.");
	expect(api.get).not.toHaveBeenCalled();
});
it("withholds actions and the entire rail offline, then reconnects", async () => {
	setup();
	await screen.findByText(/Inspect the report/);
	fireEvent.click(screen.getByRole("button", { name: "Review" }));
	act(() => onlineManager.setOnline(false));
	await screen.findByText(/offline/);
	expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
	expect(screen.queryByText(/Inspect the report/)).toBeNull();
	expect(screen.queryByText("Needs attention · 1")).toBeNull();
	act(() => onlineManager.setOnline(true));
	await screen.findByText(/Inspect the report/);
});
it("returns focus to the selected row without leaving the review selected on a different story", async () => {
	const { update } = setup();
	await screen.findByText(/Inspect the report/);
	fireEvent.click(screen.getByRole("button", { name: "Review" }));
	await waitFor(() =>
		expect(document.activeElement?.getAttribute("aria-label")).toBe(
			"Run review",
		),
	);
	fireEvent.click(screen.getByRole("button", { name: "Activity" }));
	await waitFor(() =>
		expect(document.activeElement?.getAttribute("aria-label")).toBe(
			"Run activity",
		),
	);
	fireEvent.click(screen.getByRole("button", { name: "Runs" }));
	await waitFor(() =>
		expect(document.activeElement?.getAttribute("aria-current")).toBe(
			"true",
		),
	);
	update({
		loopStory: "second",
		stories: [{ id: "second", title: "Another story", identifier: "F-2" }],
		loopRun: null,
	});
	await screen.findByText("No visible Loop runs for this story.");
	expect(screen.queryByText(/Inspect the report/)).toBeNull();
});
