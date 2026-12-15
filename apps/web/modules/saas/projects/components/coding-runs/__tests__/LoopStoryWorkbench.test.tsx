import {
	SidebarCollapseProvider,
	useSidebarCollapse,
} from "@saas/shared/contexts/SidebarCollapseContext";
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
	start: vi.fn(),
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
	expect(screen.queryByRole("navigation", { name: "Story runs" })).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Runs" }));
	const rail = within(screen.getByRole("navigation", { name: "Story runs" }));
	expect(rail.getAllByRole("button")).toHaveLength(3);
	expect(rail.getByRole("button", { name: "Return to run" })).toBeTruthy();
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
	fireEvent.click(rail.getByRole("button", { name: "Return to run" }));
	fireEvent.mouseDown(screen.getByRole("tab", { name: "Guide" }), {
		button: 0,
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
	fireEvent.click(screen.getByRole("button", { name: "Back to roadmap" }));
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
	fireEvent.click(screen.getByRole("button", { name: "Runs" }));
	fireEvent.click(screen.getByRole("button", { name: /Add an export/ }));
	expect(defaults.onSelect).toHaveBeenCalledWith({
		loopStory: "story",
		loopRun: "other",
	});
	expect(screen.getByRole("navigation", { name: "Story runs" })).toBeTruthy();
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
	fireEvent.mouseDown(screen.getByRole("tab", { name: "Guide" }), {
		button: 0,
	});
	expect(screen.queryByRole("textbox")).toBeNull();
	fireEvent.mouseDown(screen.getByRole("tab", { name: "Overview" }), {
		button: 0,
	});
	expect(screen.getByDisplayValue("Only on the old plan")).toBeTruthy();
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
	fireEvent.mouseDown(screen.getByRole("tab", { name: "Checks" }), {
		button: 0,
	});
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
	fireEvent.mouseDown(screen.getByRole("tab", { name: "Checks" }), {
		button: 0,
	});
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
	fireEvent.mouseDown(screen.getByRole("tab", { name: "Checks" }), {
		button: 0,
	});
	await waitFor(() =>
		expect(document.activeElement).toBe(
			screen.getByRole("tab", { name: "Checks" }),
		),
	);
	fireEvent.mouseDown(screen.getByRole("tab", { name: "Activity" }), {
		button: 0,
	});
	await waitFor(() =>
		expect(document.activeElement).toBe(
			screen.getByRole("tab", { name: "Activity" }),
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

it("keeps the PR action in the header and only attaches an illustration to the matching verified revision", async () => {
	const example = {
		caption: "Sample",
		first: 7,
		second: 2,
		firstLabel: "quoted",
		secondLabel: "remaining",
		description: "Two names remain.",
	};
	const completed = {
		...run,
		updatedAt: new Date(),
		status: "COMPLETED",
		providerMetadata: {
			...run.providerMetadata,
			loop: {
				...run.providerMetadata.loop,
				state: "done",
				criteria: [
					{
						id: "AC1",
						text: "Quote each name",
						checks: [
							{
								command: "verify FABRIC_OUTCOME_V1 ",
								cwd: ".",
								timeoutSeconds: 60,
							},
						],
					},
				],
			},
		},
		loopEvidence: {
			head,
			summary: { total: 1, verified: 1 },
			criteria: [
				{
					id: "AC1",
					status: "verified",
					checks: [
						{
							ok: true,
							tail: `FABRIC_OUTCOME_V1 ${JSON.stringify(example)}`,
						},
					],
				},
			],
			checks: [],
			findings: [],
		},
	};
	api.list.mockResolvedValue([completed]);
	api.get.mockResolvedValue(completed);
	setup({});
	await screen.findByText("7 quoted · 2 remaining");
	expect(
		screen.getByRole("link", { name: /Review PR #5/ }).closest("header"),
	).toBeTruthy();
	expect(screen.getByText("1 of 1 criterion met")).toBeTruthy();
	fireEvent.mouseDown(screen.getByRole("tab", { name: "Checks" }), {
		button: 0,
	});
	expect(
		screen.getByText(/verify FABRIC_OUTCOME_V1/).closest("details")?.open,
	).toBe(false);
});

it("withdraws the result and next review instruction after a newer push", async () => {
	const completed = {
		...run,
		status: "COMPLETED",
		providerMetadata: {
			executionTarget: { kind: "FABRIC_LOOP", connectionId: "runner" },
			loop: { ...run.providerMetadata.loop, state: "done", revision: 1 },
		},
	};
	api.list.mockResolvedValue([completed]);
	api.get.mockImplementation(async ({ comparison }) =>
		comparison?.headOnly
			? { ...completed, loopComparison: { state: "changed" } }
			: completed,
	);
	setup({});
	await screen.findByText("New commits since review");
	expect(screen.queryByText("Request revision")).toBeNull();
	expect(screen.getByRole("alert").textContent).toContain(
		"pull request has changed",
	);
	expect(screen.queryByRole("link", { name: /Review PR/ })).toBeNull();
	expect(screen.getByRole("link", { name: /View PR/ })).toBeTruthy();
	fireEvent.mouseDown(screen.getByRole("tab", { name: "Checks" }), {
		button: 0,
	});
	expect(screen.queryByText("0 of 1 criterion met")).toBeNull();
	expect(screen.queryByText(/Inspect the report/)).toBeNull();
	expect(
		screen.getByText(/These results cover an earlier revision/),
	).toBeTruthy();
	fireEvent.mouseDown(screen.getByRole("tab", { name: "Diff" }), {
		button: 0,
	});
	expect(screen.getByText(/reviewed diff is outdated/)).toBeTruthy();
	expect(screen.queryByText(/Compare build commits/)).toBeNull();
	expect(
		api.get.mock.calls.some(
			([request]) => request.comparison && !request.comparison.headOnly,
		),
	).toBe(false);
});

it("keeps missing CI distinct from verified criteria and avoids inventing a business result", async () => {
	const completed = {
		...run,
		status: "COMPLETED",
		loopEvidence: {
			...run.loopEvidence,
			criteria: [{ id: "AC1", status: "verified", checks: [] }],
			checks: [{ name: "CI", state: "none", ok: true }],
			findings: [],
		},
	};
	api.list.mockResolvedValue([completed]);
	api.get.mockResolvedValue(completed);
	setup();
	const button = await screen.findByRole("button", {
		name: /1 of 1 criterion met.*No CI/,
	});
	expect(screen.queryByText(/Example ·/)).toBeNull();
	fireEvent.click(button);
	expect(
		screen.getByRole("tab", { name: "Checks", selected: true }),
	).toBeTruthy();
	expect(screen.queryByText(/CI passed/i)).toBeNull();
});

it("leaves slash available when writing checkpoint feedback", async () => {
	setup({ loopRun: "other" });
	fireEvent.click(
		await screen.findByRole("button", { name: "Ask for changes" }),
	);
	const feedback = screen.getByRole("textbox");
	expect(fireEvent.keyDown(feedback, { key: "/" })).toBe(true);
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(api.decideLoopCheckpoint).not.toHaveBeenCalled();
});

it("returns to the same tab when toggling Runs", async () => {
	setup();
	fireEvent.mouseDown(await screen.findByRole("tab", { name: "Guide" }), {
		button: 0,
	});
	const runs = screen.getByRole("button", { name: "Runs" });
	fireEvent.click(runs);
	fireEvent.click(runs);
	expect(
		screen.getByRole("tab", { name: "Guide", selected: true }),
	).toBeTruthy();
});

it.each(["cancellation_unknown", "continuation_recovery_required", null])(
	"describes a paused review accurately (%s)",
	async (eventType) => {
		const paused = {
			...run,
			status: "AWAITING_REVIEW",
			events: eventType ? [{ eventType }] : [],
		};
		api.list.mockResolvedValue([paused]);
		api.get.mockResolvedValue(paused);
		setup();
		await screen.findByText(
			eventType
				? /recover this run/
				: /Review the pull request before continuing/,
		);
		expect(screen.queryByText(/still in progress/)).toBeNull();
	},
);

it("explains missing plan data without offering approval", async () => {
	const pending = { ...other, providerMetadata: null };
	api.list.mockResolvedValue([pending]);
	api.get.mockResolvedValue(pending);
	setup({ loopRun: "other" });
	await screen.findByText(/The plan is unavailable/);
	expect(screen.queryByRole("button", { name: /Approve/ })).toBeNull();
});

it("releases the temporary rail on leaving a run", async () => {
	const client = new QueryClient();
	function Width() {
		return (
			<span>
				{useSidebarCollapse().isCollapsed
					? "Compact rail"
					: "Expanded rail"}
			</span>
		);
	}
	const view = (active: boolean) => (
		<SidebarCollapseProvider>
			<Width />
			{active && (
				<QueryClientProvider client={client}>
					<LoopStoryWorkbench {...defaults} />
				</QueryClientProvider>
			)}
		</SidebarCollapseProvider>
	);
	const { rerender } = render(view(true));
	await screen.findByText("Compact rail");
	rerender(view(false));
	await screen.findByText("Expanded rail");
});

it("keeps a revision draft across inspection and retries the same confirmed request", async () => {
	const completed = {
		...run,
		status: "COMPLETED",
		storyTaskId: "task",
		providerMetadata: {
			executionTarget: { kind: "FABRIC_LOOP", connectionId: "runner" },
			loop: { ...run.providerMetadata.loop, state: "done", revision: 1 },
		},
	};
	api.list.mockResolvedValue([completed]);
	api.get.mockResolvedValue({
		...completed,
		loopComparison: { state: "current", head },
	});
	api.start
		.mockRejectedValueOnce(new Error("response lost"))
		.mockResolvedValue({ codingRunId: "new" });
	const onSelect = vi.fn();
	setup({ onSelect });
	fireEvent.click(await screen.findByText("Request revision"));
	const cite = screen.getByLabelText("Cite review evidence");
	const finding = within(cite).getByText(
		/Inspect the report/,
	) as HTMLOptionElement;
	fireEvent.change(cite, { target: { value: finding.value } });
	expect(
		(screen.getByLabelText("Revision feedback") as HTMLTextAreaElement)
			.value,
	).toContain("Inspect the report");
	fireEvent.change(screen.getByLabelText("Revision feedback"), {
		target: { value: "Keep original sorting" },
	});
	for (const name of ["Checks", "Overview"]) {
		fireEvent.mouseDown(screen.getByRole("tab", { name }), { button: 0 });
	}
	expect(screen.getByLabelText("Revision feedback")).toHaveValue(
		"Keep original sorting",
	);
	fireEvent.click(screen.getByText("Review request"));
	expect(api.start).not.toHaveBeenCalled();
	fireEvent.click(screen.getByText("Request new plan"));
	fireEvent.click(await screen.findByText("Retry request"));
	await waitFor(() =>
		expect(onSelect).toHaveBeenCalledWith({
			loopStory: "story",
			loopRun: "new",
		}),
	);
	expect(api.start.mock.calls[0]).toEqual(api.start.mock.calls[1]);
	expect(api.start.mock.calls[0][0]).toMatchObject({
		serverId: "runner",
		taskId: "task",
		approvePlan: true,
		revisionOf: {
			runId: "first",
			feedback: "Keep original sorting",
			build: { head },
		},
	});
});

it("hides the revision action when GitHub reports a closed pull request at the reviewed commit", async () => {
	const completed = {
		...run,
		status: "COMPLETED",
		providerMetadata: {
			executionTarget: { kind: "FABRIC_LOOP", connectionId: "runner" },
			loop: { ...run.providerMetadata.loop, state: "done", revision: 1 },
		},
	};
	api.list.mockResolvedValue([completed]);
	api.get.mockResolvedValue({
		...completed,
		loopComparison: { state: "closed", head },
	});
	setup();
	await screen.findByText("Pull request closed on GitHub");
	expect(screen.queryByText(/before merging/)).toBeNull();
	expect(screen.queryByText("Request revision")).toBeNull();
	expect(screen.getByRole("link", { name: /View PR/ })).toBeVisible();
});
