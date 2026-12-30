import en from "@repo/i18n/translations/en.json";
import { contextSelectionInputSchema } from "@repo/rag/lib/context-continuity/contracts";
import { readProjectEvidence } from "@saas/prompts/lib/project-evidence";
import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

const m = vi.hoisted(() => ({
	assemble: vi.fn(),
	open: vi.fn(),
	execute: vi.fn(),
	configs: vi.fn(),
	download: vi.fn(),
	queries: vi.fn(),
}));
vi.mock("@saas/get-started/components/PageTourButton", () => ({
	PageTourButton: () => <button type="button">Tour</button>,
}));
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		mcp: { tools: { execute: m.execute }, configs: { list: m.configs } },
		projects: { contexts: { assemble: m.assemble } },
	},
}));
vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		documentWorkspaces: {
			list: {
				queryOptions: (options: object) => ({
					name: "workspaces",
					...options,
				}),
			},
			documents: {
				list: {
					queryOptions: (options: object) => ({
						name: "documents",
						...options,
					}),
				},
			},
		},
	},
}));
vi.mock("@tanstack/react-query", () => ({
	useQuery: (options: unknown) => m.queries(options),
}));
vi.mock("../../lib/markdown-to-document", () => ({
	triggerBlobDownload: m.download,
}));
vi.mock("@saas/agents/components/FabricAgentLauncher", () => ({
	useOptionalFabricAgentLauncher: () => ({ openLauncher: m.open }),
}));
vi.mock("@saas/shared/components/FeatureFlagProvider", () => ({
	useFeatureFlag: () => true,
}));
vi.mock("next-intl", () => ({
	useTranslations:
		(namespace: string) =>
		(key: string, values?: Record<string, unknown>) => {
			if (namespace === "contextBrief") {
				if (key.startsWith("taskState.")) {
					return en.contextBrief.taskState[
						key.slice(10) as keyof typeof en.contextBrief.taskState
					];
				}
				return (
					en.contextBrief[key as keyof typeof en.contextBrief] ?? key
				);
			}
			const value =
				en.projects.contexts.selection[
					key as keyof typeof en.projects.contexts.selection
				];
			return (
				value?.replace(/\{(\w+)\}/g, (_, name) =>
					String(values?.[name] ?? name),
				) ?? key
			);
		},
}));

import { ContextSelectionPanel } from "../ContextSelectionPanel";
import { ProjectSectionHero } from "../ProjectSectionHero";

const copy = en.projects.contexts.selection;
const props = {
	projectId: "example-project",
	organizationId: "example-org",
	sources: [
		{ id: "example-source", title: "Example source", version: "one" },
		{ id: "example-other", title: "Other source", version: "one" },
	],
};
const revision = "a".repeat(64);
function packet() {
	return {
		version: 1,
		contentRole: "reference_data",
		currentRead: true,
		snapshotConsistent: false,
		historicalVersionsAvailable: false,
		selectionHash: "b".repeat(64),
		organizationId: props.organizationId,
		projectId: props.projectId,
		sources: [
			{
				selectionIndex: 0,
				ref: {
					sourceKind: "project_context",
					sourceId: "example-source",
					required: true,
					expectedRevision: revision,
				},
				title: "Example source",
				sourceRevision: revision,
				excerptHash: revision,
				content: "Example private reference text",
				byteLength: 30,
				truncated: true,
				contentRole: "reference_data",
				range: {
					offset: 0,
					returnedCharacters: 30,
					nextOffset: 30,
					offsetUnit: "unicode_code_points",
				},
			},
		],
		omissions: [],
	};
}
beforeEach(() => {
	sessionStorage.clear();
	vi.clearAllMocks();
	m.assemble.mockResolvedValue(packet());
	m.queries.mockReturnValue({
		data: undefined,
		isFetching: false,
		isError: false,
	});
});
async function select() {
	await userEvent.click(screen.getByRole("button", { name: copy.title }));
	await userEvent.click(
		screen.getByRole("checkbox", { name: "Example source" }),
	);
}
describe("selected context panel", () => {
	it("reuses the same pinned references across CLI, API, SDK and MCP without disclosing content", async () => {
		render(<ContextSelectionPanel {...props} />);
		await select();
		expect(screen.queryByText(copy.reuse)).toBeNull();
		await userEvent.click(
			screen.getByRole("button", { name: copy.inspect }),
		);
		await userEvent.click(await screen.findByText(copy.reuse));
		expect(
			screen.getByText(
				"fabric context assemble --project example-project --selection-file fabric-selection-bbbbbbbbbbbb.json",
			),
		).toBeVisible();
		await userEvent.click(
			screen.getByRole("button", {
				name: "fabric-selection-bbbbbbbbbbbb.json",
			}),
		);
		expect(m.download).toHaveBeenCalledWith(
			expect.any(Blob),
			"fabric-selection-bbbbbbbbbbbb.json",
		);
		const expected = { selections: [packet().sources[0].ref] };
		const file = await new Promise<string>((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = () => resolve(String(reader.result));
			reader.onerror = () => reject(reader.error);
			reader.readAsText(m.download.mock.calls[0][0]);
		});
		expect(contextSelectionInputSchema.parse(JSON.parse(file))).toEqual(
			expected,
		);
		const user = userEvent.setup();
		for (const target of ["MCP", "API"]) {
			await user.click(screen.getByRole("button", { name: target }));
			await user.click(
				screen.getByRole("button", { name: copy.copyRequest }),
			);
			expect(JSON.parse(await navigator.clipboard.readText())).toEqual(
				target === "API"
					? expected
					: { ...expected, projectId: props.projectId },
			);
		}
		await user.click(screen.getByRole("button", { name: "SDK" }));
		await user.click(
			screen.getByRole("button", { name: copy.copyRequest }),
		);
		expect(await navigator.clipboard.readText()).toBe(
			`await client.withoutContext().contexts.assemble("example-project", ${file})`,
		);
		expect(m.assemble).toHaveBeenCalledTimes(1);
		expect(m.execute).not.toHaveBeenCalled();
		await user.click(
			screen.getByRole("checkbox", { name: "Example source" }),
		);
		expect(screen.queryByText(copy.reuse)).toBeNull();
	});
	it.each([190, 200])(
		"bounds Workspace exports by encoded bytes for IDs of length %i",
		async (length) => {
			const data = packet();
			const sources = Array.from({ length: 12 }, (_, i) => ({
				...props.sources[0],
				id: `s${i}`,
				title: `Source ${i}`,
			}));
			const selections = sources.map((_, i) => ({
				sourceKind: "workspace_document",
				workspaceId: "注".repeat(length),
				documentId: "件".repeat(length - 2) + i,
				offset: i,
				required: true,
				expectedRevision: revision,
			}));
			contextSelectionInputSchema.parse({ selections });
			m.assemble.mockResolvedValue({
				...data,
				sources: selections.map((ref, selectionIndex) => ({
					...data.sources[0],
					selectionIndex,
					ref,
				})),
			});
			render(<ContextSelectionPanel {...props} sources={sources} />);
			await userEvent.click(
				screen.getByRole("button", { name: copy.title }),
			);
			for (const source of sources) {
				fireEvent.click(
					screen.getByRole("checkbox", { name: source.title }),
				);
			}
			await userEvent.click(
				screen.getByRole("button", { name: copy.inspect }),
			);
			await screen.findAllByText("Example private reference text");
			if (length === 200) {
				expect(screen.queryByText(copy.reuse)).toBeNull();
				return;
			}
			await userEvent.click(screen.getByText(copy.reuse));
			expect(screen.getByText(copy.workspaceAccess)).toBeVisible();
			for (const target of ["API", "MCP"]) {
				await userEvent.click(
					screen.getByRole("button", { name: target }),
				);
				expect(
					screen.getByText(
						JSON.stringify(
							target === "API"
								? { selections }
								: { projectId: props.projectId, selections },
						),
					),
				).toBeVisible();
			}
		},
	);
	it("does not offer a partial selection for reuse", async () => {
		m.assemble.mockResolvedValue({
			...packet(),
			omissions: [{ selectionIndex: 1 }],
		});
		render(<ContextSelectionPanel {...props} />);
		await select();
		await userEvent.click(
			screen.getByRole("button", { name: copy.inspect }),
		);
		await screen.findByText("Example private reference text");
		expect(screen.queryByText(copy.reuse)).toBeNull();
	});
	it("reads only on inspection; displays escaped content, exact revision and truncation", async () => {
		render(<ContextSelectionPanel {...props} />);
		expect(m.assemble).not.toHaveBeenCalled();
		expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
		await select();
		expect(m.assemble).not.toHaveBeenCalled();
		await userEvent.click(
			screen.getByRole("button", { name: copy.inspect }),
		);
		await screen.findByText("Example private reference text");
		expect(screen.getByText(revision)).toBeVisible();
		expect(screen.getByText(copy.excerpt)).toBeVisible();
		expect(m.assemble).toHaveBeenCalledWith({
			projectId: props.projectId,
			organizationId: props.organizationId,
			selections: [
				{ sourceKind: "project_context", sourceId: "example-source" },
			],
		});
	});
	it("rechecks displayed pins before export; denial removes excerpts and no file is exported", async () => {
		render(<ContextSelectionPanel {...props} />);
		await select();
		await userEvent.click(
			screen.getByRole("button", { name: copy.inspect }),
		);
		await screen.findByText("Example private reference text");
		m.assemble.mockRejectedValueOnce(new Error("example-sensitive-error"));
		await userEvent.click(
			screen.getByRole("button", { name: copy.download }),
		);
		await screen.findByRole("alert");
		expect(m.assemble.mock.calls[1][0].selections).toEqual(
			packet().sources.map((s) => s.ref),
		);
		expect(m.download).not.toHaveBeenCalled();
		expect(
			screen.queryByText("Example private reference text"),
		).not.toBeInTheDocument();
		expect(
			screen.queryByText("example-sensitive-error"),
		).not.toBeInTheDocument();
	});
	it("exports only after successful current revision recheck", async () => {
		render(<ContextSelectionPanel {...props} />);
		await select();
		await userEvent.click(
			screen.getByRole("button", { name: copy.inspect }),
		);
		await screen.findByText("Example private reference text");
		await userEvent.click(
			screen.getByRole("button", { name: copy.download }),
		);
		await waitFor(() => expect(m.download).toHaveBeenCalledOnce());
		expect(m.assemble).toHaveBeenCalledTimes(2);
	});
	it("invalidates pending reads on selection change and clears content when closed", async () => {
		let resolve: (value: unknown) => void = () => {};
		m.assemble.mockImplementationOnce(
			() =>
				new Promise((r) => {
					resolve = r;
				}),
		);
		render(<ContextSelectionPanel {...props} />);
		await select();
		await userEvent.click(
			screen.getByRole("button", { name: copy.inspect }),
		);
		await userEvent.click(
			screen.getByRole("checkbox", { name: "Other source" }),
		);
		await act(async () => resolve(packet()));
		expect(
			screen.queryByText("Example private reference text"),
		).not.toBeInTheDocument();
		await userEvent.click(
			screen.getByRole("button", { name: copy.inspect }),
		);
		await screen.findByText("Example private reference text");
		await userEvent.click(screen.getByRole("button", { name: copy.title }));
		expect(
			screen.queryByText("Example private reference text"),
		).not.toBeInTheDocument();
	});
	it("invalidates old project replies and selection on scope changes", async () => {
		let resolve: (value: unknown) => void = () => {};
		m.assemble.mockImplementationOnce(
			() =>
				new Promise((r) => {
					resolve = r;
				}),
		);
		const view = render(<ContextSelectionPanel {...props} />);
		await select();
		await userEvent.click(
			screen.getByRole("button", { name: copy.inspect }),
		);
		view.rerender(
			<ContextSelectionPanel
				{...props}
				projectId="example-other-project"
			/>,
		);
		await act(async () => resolve(packet()));
		expect(
			screen.queryByText("Example private reference text"),
		).not.toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: copy.inspect }),
		).toBeDisabled();
	});
	it("guards double click before React state commits", async () => {
		m.assemble.mockReturnValue(new Promise(() => {}));
		render(<ContextSelectionPanel {...props} />);
		await select();
		const button = screen.getByRole("button", { name: copy.inspect });
		fireEvent.click(button);
		fireEvent.click(button);
		expect(m.assemble).toHaveBeenCalledOnce();
	});
	it("browses metadata only on request; Workspace denial leaves project inspection usable", async () => {
		m.queries.mockImplementation(
			(options: { name: string; enabled?: boolean }) => ({
				data: undefined,
				isFetching: false,
				isError: options.name === "workspaces" && options.enabled,
			}),
		);
		render(<ContextSelectionPanel {...props} />);
		await select();
		expect(
			m.queries.mock.calls.filter(([options]) => options.enabled),
		).toHaveLength(0);
		await userEvent.click(
			screen.getByRole("button", { name: copy.browse }),
		);
		await screen.findByText(copy.workspaceError);
		expect(
			screen.getByRole("button", { name: copy.inspect }),
		).toBeEnabled();
	});
	it("keeps selection bounded and escapes source markup", async () => {
		const sources = Array.from({ length: 13 }, (_, i) => ({
			id: `example-source-${i}`,
			title: `Example choice ${i}`,
			version: "one",
		}));
		const view = render(
			<ContextSelectionPanel {...props} sources={sources} />,
		);
		await userEvent.click(screen.getByRole("button", { name: copy.title }));
		for (let i = 0; i < 12; i++) {
			await userEvent.click(
				screen.getByRole("checkbox", { name: `Example choice ${i}` }),
			);
		}
		expect(
			screen.getByRole("checkbox", { name: "Example choice 12" }),
		).toBeDisabled();
		const result = packet();
		result.sources[0].content = "<script>exampleUntrusted()</script>";
		m.assemble.mockResolvedValue(result);
		await userEvent.click(
			screen.getByRole("button", { name: copy.inspect }),
		);
		await screen.findByText("<script>exampleUntrusted()</script>");
		expect(view.container.querySelector("script")).toBeNull();
	});
	it("has labelled controls and no detected accessibility violations", async () => {
		const view = render(<ContextSelectionPanel {...props} />);
		expect((await axe(view.container)).violations).toEqual([]);
		await select();
		await userEvent.click(
			screen.getByRole("button", { name: copy.inspect }),
		);
		await screen.findByText("Example private reference text");
		expect((await axe(view.container)).violations).toEqual([]);
	});
});

const workspace = {
	viewerId: "viewer",
	basePath: "/app/example-org",
	projectName: "Example",
	canHandoff: true,
};
const t = en.contextBrief;
const connection = {
	id: "cloud",
	enabled: true,
	baseUrl: "https://app.superplane.com/mcp",
};
function response(data: unknown) {
	return {
		success: true,
		result: { content: [{ type: "text", text: JSON.stringify(data) }] },
	};
}
async function prepare() {
	const view = render(
		<ContextSelectionPanel {...props} workspace={workspace} />,
	);
	expect(
		screen.queryByRole("checkbox", { name: "Example source" }),
	).not.toBeInTheDocument();
	await userEvent.click(screen.getByRole("button", { name: t.title }));
	await userEvent.click(
		screen.getByRole("checkbox", { name: "Example source" }),
	);
	await userEvent.click(screen.getByRole("button", { name: copy.inspect }));
	await screen.findByText("Example private reference text");
	await userEvent.click(screen.getByRole("button", { name: t.writeBrief }));
	fireEvent.change(screen.getByRole("textbox", { name: t.taskTitle }), {
		target: { value: "Keep filters" },
	});
	fireEvent.change(screen.getByRole("textbox", { name: t.outcome }), {
		target: { value: "Restore the last view." },
	});
	return view;
}
async function review() {
	await userEvent.click(screen.getByRole("button", { name: t.review }));
	return screen.findByRole("button", { name: t.create });
}
describe("task brief", () => {
	beforeEach(() => {
		m.configs.mockReset().mockResolvedValue([connection]);
		m.execute
			.mockReset()
			.mockResolvedValue(
				response({ workspaces: [{ id: "w", name: "Store" }] }),
			);
	});
	it("sizes project excerpts to the saved model and pins the inspected budget on verification", async () => {
		let contextWindow = 32768;
		m.queries.mockImplementation(({ queryKey, enabled }) => ({
			data: !enabled
				? undefined
				: queryKey?.[0] === "chat-agent-selection"
					? {
							selectedAgents: [
								{
									agentId: "model:example",
									modelOverride: "example",
								},
							],
						}
					: { models: [{ canonicalName: "example", contextWindow }] },
			isFetching: false,
		}));
		m.assemble.mockResolvedValue({
			...packet(),
			contentBudget: {
				limit: 2048,
				used: 7,
				encoding: "cl100k_base",
				byteFallback: false,
			},
		});
		render(
			<ContextSelectionPanel
				{...props}
				workspace={workspace}
				initialBudget={4096}
				embedded
			/>,
		);
		expect(m.queries.mock.calls.some(([options]) => options.enabled)).toBe(
			false,
		);
		await userEvent.click(
			screen.getByRole("checkbox", { name: "Example source" }),
		);
		await userEvent.click(
			screen.getByRole("button", { name: copy.inspect }),
		);
		const gaps = await screen.findByRole("button", { name: t.gaps });
		contextWindow = 131072;
		await userEvent.click(gaps);
		expect(
			m.assemble.mock.calls.map(([input]) => input.maxContentTokens),
		).toEqual([2048, 2048]);
		m.assemble.mockResolvedValue({
			...packet(),
			contentBudget: {
				limit: 8192,
				used: 7,
				encoding: "cl100k_base",
				byteFallback: false,
			},
		});
		await userEvent.click(
			screen.getByRole("button", { name: copy.inspect }),
		);
		expect(m.assemble.mock.calls.at(-1)?.[0].maxContentTokens).toBe(8192);
	});
	it("lets the user inspect and ask without opening the task editor or contacting SuperPlane", async () => {
		m.assemble.mockResolvedValue({
			...packet(),
			contentBudget: {
				limit: 4096,
				used: 7,
				encoding: "cl100k_base",
				byteFallback: false,
			},
		});
		render(
			<ContextSelectionPanel
				{...props}
				workspace={workspace}
				initialBudget={4096}
				embedded
			/>,
		);
		expect(screen.queryByRole("textbox", { name: t.taskTitle })).toBeNull();
		expect(screen.queryByRole("button", { name: t.gaps })).toBeNull();
		expect(m.assemble).not.toHaveBeenCalled();
		await userEvent.click(
			screen.getByRole("checkbox", { name: "Example source" }),
		);
		await userEvent.click(
			screen.getByRole("button", { name: copy.inspect }),
		);
		await userEvent.click(
			await screen.findByRole("button", { name: t.gaps }),
		);
		expect(
			m.assemble.mock.calls.map(([input]) => input.maxContentTokens),
		).toEqual([4096, 4096]);
		expect(m.open).toHaveBeenCalledWith(
			expect.objectContaining({
				prompt: expect.stringContaining(
					"Example private reference text",
				),
			}),
			{ send: false },
		);
		expect(screen.queryByRole("textbox", { name: t.taskTitle })).toBeNull();
		expect(m.configs).not.toHaveBeenCalled();
		expect(m.execute).not.toHaveBeenCalled();
		expect(screen.getByText(t.inspectionReady)).toBeInTheDocument();
	});
	it("preserves evidence and edits while managing sources", async () => {
		await prepare();
		const toggle = screen.getByRole("button", { name: t.title });
		await userEvent.click(toggle);
		expect(screen.queryByRole("textbox", { name: t.taskTitle })).toBeNull();
		await userEvent.click(toggle);
		expect(screen.getByDisplayValue("Keep filters")).toBeTruthy();
		expect(screen.getByText("Example private reference text")).toBeTruthy();
	});
	it("opens an unsent Stella draft after verifying the reviewed revision", async () => {
		const view = await prepare();
		expect(m.open).not.toHaveBeenCalled();
		expect(m.execute).not.toHaveBeenCalled();
		expect((await axe(view.container)).violations).toEqual([]);
		await userEvent.click(screen.getByRole("button", { name: t.gaps }));
		expect(m.assemble.mock.calls[1][0].selections).toEqual([
			packet().sources[0].ref,
		]);
		expect(m.open).toHaveBeenCalledWith(
			expect.objectContaining({
				projectId: props.projectId,
				prompt: expect.stringContaining(
					"Example private reference text",
				),
			}),
			{ send: false },
		);
		expect(m.open.mock.calls[0][0].prompt).toContain("Keep filters");
		const draft = readProjectEvidence(m.open.mock.calls[0][0].prompt);
		expect(draft?.notes).toBe(t.gaps);
		expect(draft?.evidence.references[0]?.excerpt).toBe(
			"Example private reference text",
		);
	});
	it("filters without clearing selections and discards private state when the viewer changes", async () => {
		const view = await prepare();
		fireEvent.change(screen.getByRole("textbox", { name: t.filter }), {
			target: { value: "other" },
		});
		expect(
			screen.getByRole("button", { name: copy.inspect }),
		).toBeEnabled();
		expect(
			screen.queryByRole("checkbox", { name: "Example source" }),
		).toBeNull();
		view.rerender(
			<ContextSelectionPanel
				{...props}
				workspace={{ ...workspace, viewerId: "next" }}
			/>,
		);
		expect(screen.queryByText("Example private reference text")).toBeNull();
		expect(screen.queryByDisplayValue("Keep filters")).toBeNull();
	});
	it("sends the reviewed text and explicitly cited metadata only, once, to the selected workspace", async () => {
		await prepare();
		await userEvent.click(
			screen.getByText("Example source", { selector: "summary" }),
		);
		await userEvent.click(
			screen.getByRole("checkbox", {
				name: `${t.cite} · 1 Example source`,
			}),
		);
		m.execute.mockResolvedValueOnce(
			response({
				workspaces: [
					{ id: "w", name: "Store" },
					{ id: "w2", name: "Returns" },
				],
			}),
		);
		const send = await review();
		expect(send).toBeDisabled();
		expect(m.execute).toHaveBeenCalledTimes(1);
		expect(m.execute.mock.calls[0][0].toolName).toEqual("list_workspaces");
		fireEvent.change(
			screen.getByRole("combobox", { name: t.destination }),
			{ target: { value: "1" } },
		);
		m.execute.mockResolvedValueOnce(
			response({
				id: "task",
				key: "ORDER-1",
				url: "https://app.superplane.com/tasks/1",
			}),
		);
		fireEvent.click(send);
		fireEvent.click(send);
		await screen.findByRole("link", { name: "ORDER-1" });
		expect(m.execute).toHaveBeenCalledTimes(2);
		expect(m.execute.mock.calls[1][0]).toEqual({
			configId: "cloud",
			organizationId: props.organizationId,
			projectId: props.projectId,
			toolName: "create_task",
			args: {
				workspace: "w2",
				title: "Keep filters",
				description:
					"## Outcome\nRestore the last view.\n\n## Evidence\n[1] Example source (aaaaaaaaaaaa)",
			},
		});
		expect(JSON.stringify(m.execute.mock.calls)).not.toContain(
			"private reference",
		);
		await userEvent.click(
			screen.getByText(t.close, { selector: "button" }),
		);
		m.execute.mockResolvedValueOnce(
			response({ id: "different", state: "closed" }),
		);
		await userEvent.click(
			screen.getByRole("button", { name: t.checkTask }),
		);
		expect(
			await screen.findByText(t.statusFailed, { exact: false }),
		).toBeTruthy();
		m.execute.mockResolvedValueOnce(
			response({
				id: "task",
				state: "open",
				description: "Untrusted external task body",
			}),
		);
		await userEvent.click(
			screen.getByRole("button", { name: t.checkTask }),
		);
		await screen.findByText(t.taskState.open, {
			exact: false,
			selector: "output",
		});
		expect(m.execute.mock.calls.at(-1)?.[0]).toEqual({
			organizationId: props.organizationId,
			projectId: props.projectId,
			configId: "cloud",
			toolName: "get_task",
			args: { workspace: "w2", task: "task" },
		});
		m.execute.mockResolvedValueOnce(
			response({ id: "task", state: "closed" }),
		);
		await userEvent.click(
			screen.getByRole("button", { name: t.checkTask }),
		);
		await screen.findByText(t.taskState.closed, {
			exact: false,
			selector: "output",
		});
		m.configs.mockResolvedValueOnce([]);
		await userEvent.click(
			screen.getByRole("button", { name: t.checkTask }),
		);
		await screen.findByText(t.statusFailed, {
			exact: false,
			selector: "output",
		});
		expect(
			screen.queryByText(t.taskState.closed, {
				exact: false,
				selector: "output",
			}),
		).toBeNull();
		expect(m.execute).toHaveBeenCalledTimes(5);
		expect(screen.queryByText(/Untrusted external task body/)).toBeNull();
		expect(
			m.execute.mock.calls.filter(
				([call]) => call.toolName === "create_task",
			),
		).toHaveLength(1);
	});
	it("keeps the destination through edits and sends only the final preview after confirming", async () => {
		await prepare();
		const send = await review();
		await userEvent.click(
			screen.getByRole("button", { name: t.editBrief }),
		);
		expect(send).toBeDisabled();
		const goal = screen.getByRole("textbox", { name: t.outcome });
		fireEvent.change(goal, { target: { value: " " } });
		const preview = screen.getByRole("button", { name: t.previewBrief });
		expect(preview).toBeDisabled();
		fireEvent.change(goal, {
			target: { value: "Restore filters per user." },
		});
		await userEvent.click(preview);
		expect(
			screen.getByText(/Restore filters per user/, { selector: "pre" }),
		).toBeVisible();
		expect(m.execute).toHaveBeenCalledTimes(1);
		m.execute.mockResolvedValueOnce(response({ id: "test-task" }));
		await userEvent.click(send);
		await screen.findByText(/test-task/);
		expect(m.execute.mock.calls[1][0].args).toEqual({
			workspace: "w",
			title: "Keep filters",
			description: "## Outcome\nRestore filters per user.",
		});
	});
	it("refuses an untrusted destination and offers the setup link", async () => {
		m.configs.mockResolvedValue([
			{
				...connection,
				baseUrl: "https://example.test/mcp",
				displayName: "SuperPlane Cloud",
			},
		]);
		await prepare();
		await userEvent.click(screen.getByRole("button", { name: t.review }));
		expect(
			await screen.findByRole("link", { name: t.connect }),
		).toHaveAttribute(
			"href",
			"/app/example-org/connections?tab=mcp&setup=superplane-cloud",
		);
		expect(m.execute).not.toHaveBeenCalled();
	});
	it("stops a handoff when the evidence changes and never opens Stella for excluded sources", async () => {
		const data = packet();
		m.assemble.mockResolvedValueOnce({
			...data,
			sources: [{ ...data.sources[0], indexingExcluded: true }],
		});
		await prepare();
		expect(screen.getByRole("button", { name: t.gaps })).toBeDisabled();
		const send = await review();
		m.assemble.mockRejectedValueOnce(new Error("revoked"));
		await userEvent.click(send);
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(screen.queryByText("Example private reference text")).toBeNull();
		expect(m.execute).toHaveBeenCalledTimes(1);
	});
	it("shows an omission without labeling readable sources private", async () => {
		m.assemble.mockResolvedValueOnce({
			...packet(),
			omissions: [{ selectionIndex: 1 }],
		});
		render(
			<ContextSelectionPanel {...props} workspace={workspace} embedded />,
		);
		await userEvent.click(
			screen.getByRole("checkbox", { name: "Example source" }),
		);
		await userEvent.click(
			screen.getByRole("checkbox", { name: "Other source" }),
		);
		await userEvent.click(
			screen.getByRole("button", { name: copy.inspect }),
		);
		expect(await screen.findByRole("alert")).toBeVisible();
		expect(
			screen.getByText(t.evidence).closest('[tabindex="-1"]'),
		).toHaveFocus();
		expect(screen.queryByText(t.private)).toBeNull();
		expect(screen.getByRole("button", { name: t.gaps })).toBeDisabled();
	});
	it("keeps a readable selection quiet until it has been inspected", async () => {
		const view = render(
			<ContextSelectionPanel {...props} workspace={workspace} embedded />,
		);
		await userEvent.click(
			screen.getByRole("checkbox", { name: "Example source" }),
		);
		view.rerender(
			<ContextSelectionPanel
				{...props}
				sources={[{ ...props.sources[0], version: "two" }]}
				workspace={workspace}
				embedded
			/>,
		);
		expect(
			screen.getByRole("checkbox", { name: "Example source" }),
		).toBeChecked();
		expect(screen.queryByText(copy.sourceChanged)).toBeNull();
		expect(m.assemble).not.toHaveBeenCalled();
	});
	it("only retries discovery after connecting and keeps the reviewed brief", async () => {
		m.configs.mockResolvedValueOnce([]);
		await prepare();
		await userEvent.click(screen.getByRole("button", { name: t.review }));
		const check = await screen.findByRole("button", { name: t.checkAgain });
		expect(m.execute).not.toHaveBeenCalled();
		await userEvent.click(check);
		expect(
			await screen.findByRole("button", { name: t.create }),
		).toBeEnabled();
		expect(screen.getByRole("dialog")).toHaveTextContent(
			"Restore the last view.",
		);
		expect(m.execute.mock.calls.map(([call]) => call.toolName)).toEqual([
			"list_workspaces",
		]);
	});
	it("does not report success or retry an ambiguous tool result", async () => {
		const view = await prepare();
		const send = await review();
		m.execute.mockResolvedValueOnce({
			success: true,
			result: { isError: true, content: [] },
		});
		await userEvent.click(send);
		expect(await screen.findByText(t.unknown)).toBeVisible();
		expect(screen.queryByRole("button", { name: t.checkAgain })).toBeNull();
		expect(screen.queryByRole("button", { name: t.create })).toBeNull();
		await userEvent.click(screen.getByRole("button", { name: t.close }));
		expect(screen.getByText(t.unknown)).toBeVisible();
		expect(screen.getByRole("button", { name: t.review })).toBeDisabled();
		view.unmount();
		await prepare();
		expect(screen.getByRole("button", { name: t.review })).toBeDisabled();
		await userEvent.click(screen.getByRole("button", { name: t.checked }));
		expect(screen.getByRole("button", { name: t.review })).toBeEnabled();
		expect(m.execute).toHaveBeenCalledTimes(2);
	});
});

describe("task review boundaries", () => {
	beforeEach(() => {
		m.configs.mockReset().mockResolvedValue([connection]);
		m.execute
			.mockReset()
			.mockResolvedValue(
				response({ workspaces: [{ id: "w", name: "Store" }] }),
			);
	});
	it("preserves the compact heading, tour, status and actions", () => {
		render(
			<ProjectSectionHero
				compact
				title="Context"
				aside={<button type="button">Add</button>}
				badges="2 ready"
				getStartedPageId="context"
			/>,
		);
		expect(
			screen.getByRole("heading", { level: 2, name: "Context" }),
		).toBeVisible();
		expect(screen.getByRole("button", { name: "Add" })).toBeVisible();
		expect(screen.getByRole("button", { name: "Tour" })).toBeVisible();
		expect(screen.getByText("2 ready")).toBeVisible();
	});
	it("does not offer external creation to viewers", async () => {
		const view = await prepare();
		view.rerender(
			<ContextSelectionPanel
				{...props}
				workspace={{ ...workspace, canHandoff: false }}
			/>,
		);
		expect(screen.queryByRole("button", { name: t.review })).toBeNull();
		expect(m.configs).not.toHaveBeenCalled();
	});
	it("keeps Workspace documents inspection-only", async () => {
		const data = packet();
		m.assemble.mockResolvedValueOnce({
			...data,
			sources: [
				{
					...data.sources[0],
					ref: {
						sourceKind: "workspace_document",
						workspaceId: "w",
						documentId: "d",
					},
				},
			],
		});
		await prepare();
		expect(screen.getByRole("button", { name: t.gaps })).toBeDisabled();
		expect(screen.queryByText(t.cite)).toBeNull();
		expect(m.open).not.toHaveBeenCalled();
	});
	it("prevents opening an oversized Stella message after escaping", async () => {
		await prepare();
		const data = packet();
		m.assemble.mockResolvedValueOnce({
			...data,
			sources: [{ ...data.sources[0], content: '"'.repeat(51000) }],
		});
		await userEvent.click(screen.getByRole("button", { name: t.tests }));
		expect(await screen.findByText(t.tooLong)).toBeVisible();
		expect(m.open).not.toHaveBeenCalled();
	});
	it("checks citations asynchronously inside the clipboard gesture", async () => {
		await prepare();
		await userEvent.click(
			screen.getByText("Example source", { selector: "summary" }),
		);
		await userEvent.click(
			screen.getByRole("checkbox", {
				name: `${t.cite} · 1 Example source`,
			}),
		);
		const pending = Promise.withResolvers<ReturnType<typeof packet>>();
		m.assemble.mockReturnValueOnce(pending.promise);
		const write = vi.fn(async ([item]) => {
			await item.data["text/plain"];
		});
		vi.stubGlobal(
			"ClipboardItem",
			class {
				constructor(public data: Record<string, Promise<Blob>>) {}
			},
		);
		vi.stubGlobal("navigator", { clipboard: { write } });
		try {
			fireEvent.click(screen.getByRole("button", { name: t.copy }));
			expect(write).toHaveBeenCalledOnce();
			expect(screen.queryByText(t.copied)).toBeNull();
			pending.resolve(packet());
			expect(await screen.findByText(t.copied)).toBeVisible();
		} finally {
			vi.unstubAllGlobals();
		}
	});
	it("does not send when the connection has changed", async () => {
		await prepare();
		const send = await review();
		m.configs.mockResolvedValueOnce([{ ...connection, enabled: false }]);
		await userEvent.click(send);
		expect(
			await screen.findByText(t.failedConnection, { exact: false }),
		).toBeVisible();
		expect(m.execute).toHaveBeenCalledTimes(1);
	});
	it("discards a previous team's delayed discovery", async () => {
		const view = await prepare();
		const pending = Promise.withResolvers<(typeof connection)[]>();
		m.configs.mockReturnValueOnce(pending.promise);
		await userEvent.click(screen.getByRole("button", { name: t.review }));
		expect(screen.getByText(t.checking)).toBeVisible();
		view.rerender(
			<ContextSelectionPanel
				{...props}
				organizationId="another-org"
				workspace={workspace}
			/>,
		);
		await act(async () => {
			pending.resolve([connection]);
		});
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(m.execute).not.toHaveBeenCalled();
	});
	it("rechecks the draft when a poll starts during connection discovery", async () => {
		const view = await prepare();
		const send = await review();
		const lookup = Promise.withResolvers<(typeof connection)[]>();
		m.configs.mockReturnValueOnce(lookup.promise);
		await userEvent.click(send);
		const poll = Promise.withResolvers<ReturnType<typeof packet>>();
		m.assemble.mockReturnValueOnce(poll.promise);
		view.rerender(
			<ContextSelectionPanel
				{...props}
				workspace={workspace}
				sources={props.sources.map((s) => ({
					...s,
					observedAt: "later",
				}))}
			/>,
		);
		expect(m.assemble).toHaveBeenCalledTimes(2);
		m.execute.mockResolvedValueOnce(
			response({ id: "example", key: "ORDER-2" }),
		);
		await act(async () => {
			lookup.resolve([connection]);
		});
		await waitFor(() => expect(m.execute).toHaveBeenCalledTimes(2));
		expect(m.assemble).toHaveBeenCalledTimes(3);
		expect(m.assemble.mock.calls[2][0].selections).toEqual([
			packet().sources[0].ref,
		]);
		await act(async () => {
			poll.resolve({ ...packet(), selectionHash: "c".repeat(64) });
		});
		expect(screen.queryByText(copy.sourceChanged)).toBeNull();
		expect(screen.getByText(/ORDER-2$/)).toBeVisible();
	});
	it.each(["sent", "unknown", "permission change"])(
		"keeps the dispatch result across a refresh (%s)",
		async (result) => {
			const view = await prepare();
			const send = await review();
			const pending = Promise.withResolvers<unknown>();
			m.execute.mockReturnValueOnce(pending.promise);
			await userEvent.click(send);
			await waitFor(() => expect(m.execute).toHaveBeenCalledTimes(2));
			view.rerender(
				<ContextSelectionPanel
					{...props}
					sources={props.sources.map((s) => ({
						...s,
						version: "new",
					}))}
					workspace={{
						...workspace,
						canHandoff: result !== "permission change",
					}}
				/>,
			);
			expect(screen.getByRole("dialog")).toBeVisible();
			await act(async () => {
				pending.resolve(
					result !== "unknown"
						? response({
								id: "example",
								key: "ORDER-2",
								url: "https://app.superplane.com/tasks/2",
							})
						: { success: false, errorCode: "TIMEOUT" },
				);
			});
			if (result !== "unknown") {
				expect(
					await screen.findByRole("link", { name: "ORDER-2" }),
				).toBeVisible();
			} else {
				expect(await screen.findByText(t.unknown)).toBeVisible();
			}
			expect(screen.queryByRole("button", { name: t.create })).toBeNull();
		},
	);
	it.each([
		["PROJECT_READ_ONLY", t.readOnly],
		["CONFIG_DISABLED", t.refused],
		["TOOL_NOT_FOUND", t.refused],
		["EXECUTION_ERROR", t.unknown],
	])(
		"distinguishes %s from an unconfirmed write",
		async (errorCode, message) => {
			await prepare();
			const send = await review();
			m.execute.mockResolvedValueOnce({ success: false, errorCode });
			await userEvent.click(send);
			expect(await screen.findByText(message)).toBeVisible();
			expect(screen.queryByRole("button", { name: t.create })).toBeNull();
		},
	);
});

describe("source freshness", () => {
	it("rechecks racing writes and preserves evidence during a temporary outage", async () => {
		const view = render(<ContextSelectionPanel {...props} />);
		await select();
		const hold = Promise.withResolvers<ReturnType<typeof packet>>();
		m.assemble.mockReturnValueOnce(hold.promise);
		await userEvent.click(
			screen.getByRole("button", { name: copy.inspect }),
		);
		const write = (observedAt: string) =>
			view.rerender(
				<ContextSelectionPanel
					{...props}
					sources={[{ ...props.sources[0], observedAt }]}
				/>,
			);
		write("first");
		hold.resolve(packet());
		const text = "Example private reference text";
		await screen.findByText(text);
		expect(m.assemble).toHaveBeenCalledTimes(2);
		m.assemble.mockRejectedValueOnce(
			Object.assign(new Error("unavailable"), { status: 503 }),
		);
		write("second");
		await screen.findByText(en.contextBrief.verificationPending);
		expect(screen.getByText(text)).toBeVisible();
		m.assemble.mockRejectedValueOnce(
			Object.assign(new Error("revoked"), { status: 403 }),
		);
		write("last");
		await screen.findByText(copy.sourceChanged);
		expect(screen.queryByText(text)).toBeNull();
	});
	it("rechecks a metadata write against pinned content without clearing unchanged evidence", async () => {
		const view = render(<ContextSelectionPanel {...props} />);
		await select();
		await userEvent.click(
			screen.getByRole("button", { name: copy.inspect }),
		);
		const text = "Example private reference text";
		await screen.findByText(text);
		const write = (observedAt: string) =>
			view.rerender(
				<ContextSelectionPanel
					{...props}
					sources={[
						{
							...props.sources[0],
							observedAt,
							stage: "sourceIndexed",
						},
					]}
				/>,
			);
		await userEvent.click(screen.getByText(copy.reuse));
		await userEvent.click(screen.getByRole("button", { name: "MCP" }));
		const example = screen.getByText("fabric_assemble_project_context");
		const poll = Promise.withResolvers<ReturnType<typeof packet>>();
		m.assemble.mockReturnValueOnce(poll.promise);
		write("later");
		expect(example.closest("[inert]")).not.toBeNull();
		await act(async () => {
			poll.resolve(packet());
		});
		expect(example).toBeVisible();
		expect(example.closest("[inert]")).toBeNull();
		await waitFor(() => expect(m.assemble).toHaveBeenCalledTimes(2));
		expect(m.assemble.mock.calls[1][0].selections).toEqual([
			packet().sources[0].ref,
		]);
		expect(screen.getByText(text)).toBeVisible();
		m.assemble.mockResolvedValueOnce({
			...packet(),
			selectionHash: "c".repeat(64),
		});
		write("changed");
		await screen.findByText(copy.sourceChanged);
		expect(screen.queryByText(text)).toBeNull();
	});
	it("keeps the preview across unrelated updates and requires inspection of a changed selection", async () => {
		const view = render(<ContextSelectionPanel {...props} />);
		await select();
		await userEvent.click(
			screen.getByRole("button", { name: copy.inspect }),
		);
		const text = "Example private reference text";
		await screen.findByText(text);
		view.rerender(
			<ContextSelectionPanel
				{...props}
				sources={[
					{ ...props.sources[1], version: "two" },
					props.sources[0],
				]}
			/>,
		);
		expect(screen.getByText(text)).toBeVisible();
		view.rerender(
			<ContextSelectionPanel
				{...props}
				sources={[{ ...props.sources[0], version: "two" }]}
			/>,
		);
		expect(
			screen.getByRole("checkbox", { name: "Example source" }),
		).toBeChecked();
		expect(screen.queryByText(text)).toBeNull();
		expect(screen.getByText(copy.sourceChanged)).toBeVisible();
		expect(
			screen.getByRole("button", { name: copy.inspect }),
		).toBeEnabled();
	});
	it("keeps readable text selectable before indexing and disables extraction", async () => {
		const onRefresh = vi.fn();
		render(
			<ContextSelectionPanel
				{...props}
				onRefresh={onRefresh}
				sources={[
					{ ...props.sources[0], stage: "sourceTextReady" },
					{ ...props.sources[1], stage: "sourceExtracting" },
				]}
			/>,
		);
		await select();
		expect(
			screen.getByRole("checkbox", { name: "Example source" }),
		).toBeChecked();
		expect(
			screen.getByRole("checkbox", { name: "Other source" }),
		).toBeDisabled();
		expect(screen.getByText(copy.sourceExtracting)).toBeVisible();
		await userEvent.click(
			screen.getByRole("button", { name: copy.refreshSources }),
		);
		expect(onRefresh).toHaveBeenCalledOnce();
	});
	it("drops a source that becomes unavailable and ignores its late result", async () => {
		const pending = Promise.withResolvers<ReturnType<typeof packet>>();
		m.assemble.mockReturnValueOnce(pending.promise);
		const view = render(<ContextSelectionPanel {...props} />);
		await select();
		await userEvent.click(
			screen.getByRole("button", { name: copy.inspect }),
		);
		view.rerender(
			<ContextSelectionPanel
				{...props}
				sources={[{ ...props.sources[0], stage: "sourceUnavailable" }]}
			/>,
		);
		await act(async () => {
			pending.resolve(packet());
		});
		expect(
			screen.getByRole("checkbox", { name: "Example source" }),
		).not.toBeChecked();
		expect(screen.getByText(copy.sourceRemoved)).toBeVisible();
		expect(screen.queryByText("Example private reference text")).toBeNull();
	});
});

it("keeps the excerpt budget on pinned handoff and Stella verification, and invalidates when changed", async () => {
	const user = userEvent.setup();
	const view = render(
		<ContextSelectionPanel {...props} workspace={workspace} />,
	);
	expect(
		screen.queryByRole("checkbox", { name: "Example source" }),
	).not.toBeInTheDocument();
	await userEvent.click(screen.getByRole("button", { name: t.title }));
	await user.click(screen.getByRole("checkbox", { name: "Example source" }));
	const budget = screen.getByRole("combobox", { name: copy.excerptBudget });
	await user.click(budget);
	await user.click(
		await screen.findByRole("option", { name: "4096 tokens" }),
	);
	m.assemble.mockResolvedValue({
		...packet(),
		contentBudget: {
			limit: 4096,
			used: 7,
			encoding: "cl100k_base",
			byteFallback: false,
		},
	});
	await user.click(screen.getByRole("button", { name: copy.inspect }));
	expect(await screen.findByText(/Excerpts use 7 of 4096/)).toBeVisible();
	expect(m.assemble.mock.calls[0][0].maxContentTokens).toBe(4096);
	expect((await axe(view.container)).violations).toEqual([]);
	await user.click(screen.getByText(copy.reuse));
	for (const target of ["MCP", "API"]) {
		await user.click(screen.getByRole("button", { name: target }));
		await user.click(
			screen.getByRole("button", { name: copy.copyRequest }),
		);
		const payload = JSON.parse(await navigator.clipboard.readText());
		expect(payload).toMatchObject({
			maxContentTokens: 4096,
			selections: [packet().sources[0].ref],
		});
		expect(JSON.stringify(payload)).not.toContain("private reference");
	}
	await user.click(screen.getByRole("button", { name: t.gaps }));
	expect(m.assemble.mock.calls.at(-1)?.[0]).toMatchObject({
		maxContentTokens: 4096,
		selections: [packet().sources[0].ref],
	});
	expect(m.open).toHaveBeenCalledWith(
		expect.objectContaining({
			prompt: expect.stringContaining("Example private reference text"),
		}),
		{ send: false },
	);
	await user.click(budget);
	await user.click(
		await screen.findByRole("option", { name: "1024 tokens" }),
	);
	expect(screen.queryByText(copy.reuse)).toBeNull();
	await user.click(screen.getByRole("button", { name: copy.inspect }));
	expect(await screen.findByText(copy.sourceChanged)).toBeVisible();
	expect(screen.queryByText("Example private reference text")).toBeNull();
});

it("verifies the same focus before drafting and invalidates old evidence on edit", async () => {
	const user = userEvent.setup();
	const view = render(
		<ContextSelectionPanel {...props} workspace={workspace} />,
	);
	await user.click(screen.getByRole("button", { name: t.title }));
	await user.click(screen.getByRole("checkbox", { name: "Example source" }));
	const search = screen.getByRole("searchbox", { name: copy.focus });
	await user.type(search, "ORD-123");
	expect(m.assemble).not.toHaveBeenCalled();
	const data = packet();
	m.assemble.mockResolvedValue({
		...data,
		sources: data.sources.map((s) => ({ ...s, focusMatched: true })),
	});
	await user.keyboard("{Enter}");
	expect(await screen.findByText(copy.focusHit)).toBeVisible();
	expect(m.assemble.mock.calls[0][0].focus).toBe("ORD-123");
	await user.click(screen.getByText(copy.reuse));
	expect(screen.getByText(copy.focusAccessNotice)).toBeVisible();
	await user.click(screen.getByRole("button", { name: "API" }));
	await user.click(screen.getByRole("button", { name: copy.copyRequest }));
	const exported = await navigator.clipboard.readText();
	expect(JSON.parse(exported)).toMatchObject({
		focus: "ORD-123",
		selections: [packet().sources[0].ref],
	});
	expect(exported).not.toContain("Example private reference text");
	expect((await axe(view.container)).violations).toEqual([]);
	await user.click(screen.getByRole("button", { name: t.gaps }));
	expect(m.assemble.mock.calls.at(-1)?.[0]).toMatchObject({
		focus: "ORD-123",
		selections: [packet().sources[0].ref],
	});
	expect(m.open).toHaveBeenCalledWith(
		expect.objectContaining({
			prompt: expect.stringContaining('"focusMatched":true'),
		}),
		{ send: false },
	);
	await user.clear(search);
	expect(screen.queryByText(copy.focusHit)).toBeNull();
});

it("keeps unmatched preview bodies out of the Stella draft", async () => {
	const user = userEvent.setup();
	render(<ContextSelectionPanel {...props} workspace={workspace} />);
	await user.click(screen.getByRole("button", { name: t.title }));
	await user.click(screen.getByRole("checkbox", { name: "Example source" }));
	await user.type(
		screen.getByRole("searchbox", { name: copy.focus }),
		"other topic",
	);
	const data = packet();
	m.assemble.mockResolvedValue({
		...data,
		sources: data.sources.map((s) => ({ ...s, focusMatched: false })),
	});
	await user.click(screen.getByRole("button", { name: copy.inspect }));
	expect(await screen.findByText(copy.focusMiss)).toBeVisible();
	await user.click(screen.getByRole("button", { name: t.gaps }));
	expect(m.open.mock.calls[0][0].prompt).toContain('"focusMatched":false');
	expect(m.open.mock.calls[0][0].prompt).not.toContain(
		"Example private reference text",
	);
});

it("opts in only on inspection, labels related evidence and propagates the setting to pinned requests", async () => {
	const user = userEvent.setup();
	const view = render(
		<ContextSelectionPanel {...props} workspace={workspace} />,
	);
	await user.click(screen.getByRole("button", { name: t.title }));
	await user.click(screen.getByRole("checkbox", { name: "Example source" }));
	await user.type(
		screen.getByRole("searchbox", { name: copy.focus }),
		"package alert",
	);
	const toggle = screen.getByRole("checkbox", { name: copy.semantic });
	expect(toggle).not.toBeChecked();
	await user.click(toggle);
	expect(screen.getByText(copy.semanticNotice)).toBeVisible();
	expect(m.assemble).not.toHaveBeenCalled();
	const data = packet();
	m.assemble.mockResolvedValue({
		...data,
		semanticStatus: "searched",
		sources: data.sources.map((s) => ({
			...s,
			focusMatched: true,
			semanticMatch: true,
		})),
	});
	await user.click(screen.getByRole("button", { name: copy.inspect }));
	expect(await screen.findByText(copy.semanticHit)).toBeVisible();
	expect(m.assemble.mock.calls[0][0]).toMatchObject({
		semantic: true,
		focus: "package alert",
	});
	await user.click(screen.getByText(copy.reuse));
	await user.click(screen.getByRole("button", { name: "API" }));
	await user.click(screen.getByRole("button", { name: copy.copyRequest }));
	expect(JSON.parse(await navigator.clipboard.readText())).toMatchObject({
		semantic: true,
		focus: "package alert",
		selections: [data.sources[0].ref],
	});
	expect((await axe(view.container)).violations).toEqual([]);
	m.assemble.mockResolvedValue({ ...data, selectionHash: "a".repeat(64) });
	await user.click(screen.getByRole("button", { name: copy.download }));
	await waitFor(() => expect(m.download).toHaveBeenCalled());
	expect(m.assemble.mock.calls.at(-1)?.[0]).toMatchObject({
		selections: [data.sources[0].ref],
		maxContentTokens: 256,
	});
	expect(m.assemble.mock.calls.at(-1)?.[0]).not.toHaveProperty("semantic");
	expect(m.assemble.mock.calls.at(-1)?.[0]).not.toHaveProperty("focus");
	await user.click(screen.getByRole("button", { name: t.gaps }));
	expect(m.open.mock.calls[0][0].prompt).toContain('"semanticMatch":true');
	await user.click(toggle);
	expect(screen.queryByText(copy.semanticHit)).toBeNull();
	await user.click(toggle);
	m.assemble.mockResolvedValue({
		...data,
		semanticStatus: "unavailable",
		sources: data.sources.map((s) => ({ ...s, focusMatched: false })),
	});
	await user.click(screen.getByRole("button", { name: copy.inspect }));
	expect(await screen.findByText(copy.semanticUnavailable)).toBeVisible();
	view.rerender(
		<ContextSelectionPanel
			{...props}
			workspace={workspace}
			sources={[{ ...props.sources[0], observedAt: "later" }]}
		/>,
	);
	expect(await screen.findByText(copy.sourceChanged)).toBeVisible();
	expect(m.assemble).toHaveBeenCalledTimes(4);
});
