import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { patchRows } from "../LoopInlineReview";
import { LoopReviewWorkbench } from "../LoopReviewWorkbench";

vi.mock("next-intl", async () =>
	(await import("../../../__tests__/en-copy")).nextIntlMock(),
);
vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({
		organizationId: "example-tenant",
		isOrgContext: true,
		basePath: "/app/example",
	}),
}));
vi.mock("@saas/organizations/lib/organization-guest-context", () => ({
	useSeededGuestFlag: () => false,
}));
const mocks = vi.hoisted(() => ({ get: vi.fn(), create: vi.fn() }));
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		codingRuns: { get: mocks.get },
		projects: { stories: { tasks: { create: mocks.create } } },
	},
}));
vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		projects: {
			stories: {
				get: { queryKey: () => ["example"] },
				board: { queryKey: () => ["example-board"] },
			},
		},
	},
}));
const base = "a".repeat(40);
const head = "b".repeat(40);
const finding = {
	source: "reviewer",
	state: "open",
	evidence: "Quote commas",
	where: "src/export.ts:10",
	head,
};
const run = {
	id: "example-run",
	loopSharedRun: true,
	projectId: "example-project",
	storyId: "example-story",
	organizationId: "example-tenant",
	repositoryOwner: "example-org",
	repositoryName: "example-repo",
	pullRequestNumber: 7,
	pullRequestUrl: "https://github.com/example-org/example-repo/pull/7",
	providerMetadata: {
		loop: { base, head, revision: 3 },
		executionTarget: {
			kind: "FABRIC_LOOP",
			connectionId: "example-machine",
		},
	},
	loopEvidence: {
		head,
		summary: { total: 1, verified: 0 },
		checks: [],
		criteria: [],
		findings: [finding],
	},
};
const patch = "@@ -9,2 +9,2 @@\n context\n-old\n+new";
const files = [
	{
		path: "logo.png",
		status: "added",
		additions: 0,
		deletions: 0,
		patch: null,
	},
	{
		path: "src/export.ts",
		status: "modified",
		additions: 1,
		deletions: 1,
		patch,
	},
];
const loaded = {
	...run,
	loopComparison: { state: "ready", head, base, files },
};
function mount(data = run) {
	const client = new QueryClient();
	return render(
		<QueryClientProvider client={client}>
			<LoopReviewWorkbench run={data} />
		</QueryClientProvider>,
	);
}
beforeEach(() => {
	vi.resetAllMocks();
	mocks.get.mockResolvedValue(loaded);
	mocks.create.mockResolvedValue({ task: { identifier: "TASK-009" } });
});
it("opens the exact hunk on demand, supports arrow navigation and returns to the finding", async () => {
	mount();
	expect(mocks.get).not.toHaveBeenCalled();
	const trigger = screen.getByRole("button", { name: "View in diff" });
	await userEvent.click(trigger);
	const button = await screen.findByRole("button", {
		name: "Select new line 10",
	});
	expect(button).toHaveAttribute("aria-pressed", "true");
	expect(screen.getByText("+new")).toBeInTheDocument();
	expect(screen.getByRole("combobox")).toHaveValue("src/export.ts");
	expect(mocks.get).toHaveBeenCalledWith(
		expect.objectContaining({
			id: run.id,
			organizationId: run.organizationId,
			comparison: {
				projectId: run.projectId,
				storyId: run.storyId,
				build: {
					owner: run.repositoryOwner,
					repo: run.repositoryName,
					number: 7,
					base,
					head,
					revision: 3,
					connectionId: "example-machine",
				},
			},
		}),
	);
	fireEvent.keyDown(button, { key: "ArrowUp" });
	expect(
		screen.getByRole("button", { name: "Select old line 10" }),
	).toHaveAttribute("aria-pressed", "true");
	await userEvent.selectOptions(screen.getByRole("combobox"), "logo.png");
	expect(screen.getByText(/No text patch/)).toBeInTheDocument();
	await userEvent.click(
		screen.getByRole("button", { name: /Back to finding/ }),
	);
	await waitFor(() => expect(trigger).toHaveFocus());
	expect(mocks.create).not.toHaveBeenCalled();
});
it("requires an explicit confirmation and sends only the current finding plus its run references", async () => {
	mount();
	const start = screen.getByRole("button", { name: "Create follow-up" });
	await userEvent.click(start);
	expect(mocks.create).not.toHaveBeenCalled();
	await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
	expect(mocks.create).not.toHaveBeenCalled();
	await userEvent.click(start);
	fireEvent.change(screen.getByLabelText("Task title"), {
		target: { value: "Fix CSV export" },
	});
	await userEvent.click(
		screen.getByRole("button", { name: "Create linked task" }),
	);
	expect(await screen.findByText(/Linked task TASK-009/)).toBeInTheDocument();
	expect(mocks.create).toHaveBeenCalledTimes(1);
	expect(mocks.create.mock.calls[0][0]).toMatchObject({
		title: "Fix CSV export",
		storyId: run.storyId,
		reviewFinding: {
			runId: run.id,
			build: { head, base },
			evidence: finding.evidence,
			where: finding.where,
		},
	});
	expect(mocks.get).not.toHaveBeenCalled();
});
it("does not attach older or settled findings to a newer build", () => {
	mount({
		...run,
		loopEvidence: {
			...run.loopEvidence,
			findings: [
				{ ...finding, head: base },
				{ ...finding, state: "fixed" },
			],
		},
	});
	expect(
		screen.queryByRole("button", { name: "Create follow-up" }),
	).toBeNull();
	expect(screen.queryByRole("button", { name: "View in diff" })).toBeNull();
});
it("drops rendered code on failed verification and keeps the live link", async () => {
	mount();
	await userEvent.click(screen.getByRole("button", { name: "View in diff" }));
	expect(await screen.findByText("+new")).toBeInTheDocument();
	mocks.get.mockRejectedValueOnce(new Error("Revoked"));
	await userEvent.click(screen.getByRole("button", { name: "Recheck PR" }));
	expect(await screen.findByText(/Could not verify/)).toBeInTheDocument();
	expect(screen.queryByText("+new")).toBeNull();
	expect(
		screen.getByRole("link", { name: /View current PR/ }),
	).toHaveAttribute("href", `${run.pullRequestUrl}/files`);
});
it.each(["changed", "unavailable", "connect"])(
	"keeps code hidden for %s",
	async (state) => {
		mocks.get.mockResolvedValueOnce({ ...run, loopComparison: { state } });
		mount();
		await userEvent.click(
			screen.getByRole("button", { name: "View in diff" }),
		);
		expect(
			await screen.findByRole("button", { name: "Retry diff" }),
		).toBeInTheDocument();
		expect(screen.queryByText("+new")).toBeNull();
		expect(
			Boolean(screen.queryByRole("link", { name: "GitHub settings" })),
		).toBe(state === "connect");
	},
);
it("resets line numbers at each hunk and skips marker lines", () => {
	expect(
		patchRows(
			`${patch}\n\\ No newline at end of file\n@@ -30 +44 @@\n unchanged`,
		).map((row) => [row.left, row.right]),
	).toEqual([
		[null, null],
		[9, 9],
		[10, null],
		[null, 10],
		[null, null],
		[null, null],
		[30, 44],
	]);
});

it("closes confirmation if a new finding only differs after a long shared prefix", async () => {
	const client = new QueryClient();
	const renderReview = (suffix: string) => (
		<QueryClientProvider client={client}>
			<LoopReviewWorkbench
				run={{
					...run,
					loopEvidence: {
						...run.loopEvidence,
						findings: [
							{
								...finding,
								evidence: "Common prefix ".repeat(12) + suffix,
							},
						],
					},
				}}
			/>
		</QueryClientProvider>
	);
	const { rerender } = render(renderReview("first"));
	await userEvent.click(
		screen.getByRole("button", { name: "Create follow-up" }),
	);
	expect(screen.getByRole("dialog")).toBeInTheDocument();
	rerender(renderReview("replacement"));
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(mocks.create).not.toHaveBeenCalled();
});

it.each([true, false])(
	"shows both full commit ids once in the diff with expanded=%s",
	async (expanded) => {
		const client = new QueryClient();
		render(
			<QueryClientProvider client={client}>
				<LoopReviewWorkbench run={run} expanded={expanded} />
			</QueryClientProvider>,
		);
		await userEvent.click(screen.getByRole("tab", { name: "Diff" }));
		await screen.findByRole("combobox");
		expect(screen.getAllByText(base)).toHaveLength(1);
		expect(screen.getAllByText(head)).toHaveLength(1);
	},
);

it("allows an owner to inspect a private run without offering to publish a task", () => {
	mount({ ...run, loopSharedRun: false });
	expect(
		screen.getByRole("button", { name: "View in diff" }),
	).toBeInTheDocument();
	expect(
		screen.queryByRole("button", { name: "Create follow-up" }),
	).toBeNull();
});
it.each([
	" ./src/export.ts#L10-L20 ",
	"src/export.ts:10:3",
	"./src/export.ts:10-12",
])(
	"opens %s and leaves focus on the return control after rechecking",
	async (where) => {
		mount({
			...run,
			loopEvidence: {
				...run.loopEvidence,
				findings: [{ ...finding, where }],
			},
		});
		await userEvent.click(
			screen.getByRole("button", { name: "View in diff" }),
		);
		const newLine = () =>
			screen.getByRole("button", { name: "Select new line 10" });
		await waitFor(() => expect(newLine()).toHaveFocus());
		const back = screen.getByRole("button", { name: /Back to finding/ });
		back.focus();
		fireEvent.click(screen.getByRole("button", { name: "Recheck PR" }));
		await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(2));
		await waitFor(() =>
			expect(newLine()).toHaveAttribute("aria-pressed", "true"),
		);
		expect(back).toHaveFocus();
	},
);
it.each([
	["CONFLICT", /finding changed/],
	["FORBIDDEN", /shared run and project edit/],
] as const)("explains a %s on confirmation", async (code, message) => {
	mocks.create.mockRejectedValueOnce(Object.assign(new Error(), { code }));
	mount();
	await userEvent.click(
		screen.getByRole("button", { name: "Create follow-up" }),
	);
	await userEvent.click(
		screen.getByRole("button", { name: "Create linked task" }),
	);
	expect(await screen.findByRole("alert")).toHaveTextContent(message);
});

it("wraps by default and moves focus to the changed block", async () => {
	mount();
	await userEvent.click(screen.getByRole("button", { name: "View in diff" }));
	const wrap = await screen.findByRole("checkbox");
	expect(wrap).toBeChecked();
	expect(screen.getByText("+new")).toHaveClass("whitespace-pre-wrap");
	await userEvent.click(wrap);
	expect(screen.getByText("+new")).toHaveClass("whitespace-pre");
	await userEvent.click(
		screen.getByRole("button", { name: /Previous change/ }),
	);
	expect(
		screen.getByRole("button", { name: "Select old line 10" }),
	).toHaveFocus();
});
it("synchronizes the wide file list and compact file picker without reloading the PR", async () => {
	mount();
	await userEvent.click(screen.getByRole("button", { name: "View in diff" }));
	const binary = await screen.findByRole("button", { name: /logo.png/ });
	await userEvent.click(binary);
	expect(binary).toHaveAttribute("aria-current", "true");
	expect(screen.getByRole("combobox")).toHaveValue("logo.png");
	expect(screen.getByText(/No text patch/)).toBeVisible();
	await userEvent.selectOptions(
		screen.getByRole("combobox"),
		"src/export.ts",
	);
	expect(
		screen.getByRole("button", { name: /src\/export.ts/ }),
	).toHaveAttribute("aria-current", "true");
	expect(screen.getByText("+new")).toBeVisible();
	expect(mocks.get).toHaveBeenCalledTimes(1);
});

it("jumps across hunks and keeps the displayed revision", async () => {
	mocks.get.mockResolvedValueOnce({
		...run,
		loopComparison: {
			...loaded.loopComparison,
			files: [
				{
					...files[1],
					patch: `${patch}\n@@ -20 +21 @@\n-another\n+replacement`,
				},
			],
		},
	});
	mount();
	await userEvent.click(screen.getByRole("button", { name: "View in diff" }));
	const next = await screen.findByRole("button", { name: /Next change/ });
	await userEvent.click(next);
	expect(
		screen.getByRole("button", { name: "Select old line 20" }),
	).toHaveFocus();
	expect(next).toBeDisabled();
	await userEvent.click(
		screen.getByRole("button", { name: /Previous change/ }),
	);
	expect(
		screen.getByRole("button", { name: "Select old line 10" }),
	).toHaveFocus();
	expect(mocks.get).toHaveBeenCalledTimes(1);
});
