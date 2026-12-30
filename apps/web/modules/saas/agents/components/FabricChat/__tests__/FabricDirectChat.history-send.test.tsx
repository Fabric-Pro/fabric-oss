/**
 * Sending in a conversation opened from History with the REAL Direct stream
 * hook (Fizzy #2040, staging QA after the F27 switch fix).
 *
 * Opening a saved conversation resets the stream, which arms the hook's
 * "start fresh" flag; the first send then replaced the thread it was handed
 * with just the new exchange. The older messages vanished from the screen
 * until reload although the history still carried them to the model.
 *
 * Same thin harness as the conversation-switch test, minus its
 * `useDirectStream` stand-in: the defect lived in the hook.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import type { Editor } from "@tiptap/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Capture every render of the button so the test can assert on its
// props. We re-export a vi.fn from the mock and read it back below.
const insertDiagramButtonMock = vi.fn();
vi.mock(
	"@saas/projects/components/excalidraw-auto-insert/ChatMessageInsertDiagramButton",
	() => ({
		ChatMessageInsertDiagramButton: (props: Record<string, unknown>) => {
			insertDiagramButtonMock(props);
			return (
				<div
					data-testid="chat-message-insert-diagram-button"
					data-surface={props.surface as string}
					data-message-id={props.chatMessageId as string}
				/>
			);
		},
	}),
);

// Capture McpAppFrame props for negative-path assertion (the button must
// NOT render when McpAppFrame is for a non-Excalidraw resource).
const mcpAppFrameMock = vi.fn();
vi.mock("@/components/ai-elements/McpAppFrame", () => ({
	McpAppFrame: (props: Record<string, unknown>) => {
		mcpAppFrameMock(props);
		return (
			<div
				data-testid="mcp-app-frame"
				data-resource-uri={props.resourceUri as string}
			/>
		);
	},
}));

// ---------------------------------------------------------------------------
// Launcher / org / resolver hook stubs.
// ---------------------------------------------------------------------------

const launchContextMock = {
	projectId: "proj_feature_1",
	storyId: "story_F-007",
	storyIdentifier: "F-007",
	storyTitle: "Login flow",
	prompt: "Sketch the auth state machine",
};

vi.mock("@saas/agents/components/FabricAgentLauncher", () => ({
	useFabricAgentLauncher: () => ({
		applyToDocument: null,
		launchContext: launchContextMock,
		isOpen: false,
		openLauncher: vi.fn(),
		closeLauncher: vi.fn(),
		clearContext: vi.fn(),
		registerAmbientContext: vi.fn(() => () => {}),
		registerDocumentEditor: vi.fn(() => () => {}),
	}),
	// `useRegisterFabricAgentContext` is referenced indirectly by other
	// FabricDirectChat siblings — provide a passthrough no-op so the
	// module import resolves.
	useRegisterFabricAgentContext: vi.fn(),
	FabricAgentLauncherProvider: ({
		children,
	}: {
		children: React.ReactNode;
	}) => children,
}));

// COPILOTKIT_DIRECT_CHAT off: the chat runs on the Direct stream route.
vi.mock("@saas/shared/components/FeatureFlagProvider", () => ({
	useFeatureFlag: () => false,
}));
vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useEffectiveOrganizationId: (provided?: string | null) =>
		provided ?? "org_example",
	useOrganizationContext: () => ({
		organizationId: "org_example",
		organizationSlug: "example-org",
		organizationName: "Example Organization",
		basePath: "/app/example-org",
		isOrgContext: true,
		isPersonalContext: false,
		isOrganizationAdmin: true,
		userRole: "admin",
		loaded: true,
		organization: { id: "org_example", slug: "example-org" },
	}),
}));

// The resolver returns a stable target so the button branch picks the
// "active" path. We swap the editor for a JSDOM-safe stub so any
// downstream ProseMirror touches inside the (mocked) button don't trip.
const fakeEditor = {
	on: vi.fn(),
	off: vi.fn(),
} as unknown as Editor;

const resolverTargetMock = {
	kind: "story" as const,
	editor: fakeEditor,
	projectId: "proj_feature_1",
	documentLabel: "F-007 Login flow",
	storyId: "story_F-007",
};

vi.mock(
	"@saas/projects/components/excalidraw-auto-insert/useActiveTipTapEditor",
	() => ({
		useActiveTipTapEditor: vi.fn(() => resolverTargetMock),
	}),
);

vi.mock(
	"@saas/projects/components/excalidraw-auto-insert/useChatScopedProject",
	() => ({
		useChatScopedProjectFromLauncher: () => ({
			projectId: "proj_feature_1",
			organizationId: null,
			lastUserPromptForMessage: (_id: string) =>
				"Sketch the auth state machine",
		}),
	}),
);

// `deriveDiagramTitle` is a pure util — passthrough to verify the
// FabricDirectChat call site forwards the launcher prompt correctly.
vi.mock(
	"@saas/projects/components/excalidraw-auto-insert/deriveDiagramTitle",
	() => ({
		deriveDiagramTitle: (input: { userPromptText?: string | null }) =>
			(input.userPromptText ?? "Untitled diagram from chat").slice(0, 60),
	}),
);

// ---------------------------------------------------------------------------
// FabricDirectChat sibling-hook stubs. These have to exist because
// `FabricDirectChat`'s body wires them up unconditionally; we keep the
// stub surface tiny — just enough that the messages list reaches the
// .map block we care about.
// ---------------------------------------------------------------------------

vi.mock("@saas/auth/hooks/use-session", () => ({
	useSession: () => ({
		user: { id: "user_1", name: "Test User", email: "test@example.com" },
	}),
}));

vi.mock("@analytics", () => ({
	useAnalytics: () => ({ trackEvent: vi.fn() }),
}));

const createConversationMock = vi.fn();
const createUploadMock = vi.fn();
const addMessageMock = vi.fn();
const updateSettingsMock = vi.fn();
const selectionMock = vi.fn();
const instanceGetMock = vi.fn();
const detachProjectMock = vi.fn();
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		ai: {
			documents: {
				createUploadUrl: (...args: unknown[]) =>
					createUploadMock(...args),
				process: vi.fn(async () => ({
					extractedContent: "Example text",
				})),
			},
		},
		agentTemplates: {
			instances: {
				get: (...args: unknown[]) => instanceGetMock(...args),
			},
		},
		projects: {
			diagrams: { createFromChat: vi.fn() },
			conversations: {
				getProject: vi.fn(async () => null),
				attach: vi.fn(),
				detach: (...args: unknown[]) => detachProjectMock(...args),
			},
		},
		agents: {
			conversations: {
				create: (...args: unknown[]) => createConversationMock(...args),
				addMessage: (...args: unknown[]) => addMessageMock(...args),
				update: vi.fn(),
				updateSettings: (...args: unknown[]) =>
					updateSettingsMock(...args),
			},
		},
		users: {
			chatAgentSelection: {
				get: (...args: unknown[]) => selectionMock(...args),
				set: vi.fn(async () => null),
			},
		},
	},
}));

vi.mock("@saas/agents/lib/cancel-telemetry", () => ({
	emitCancelEvent: vi.fn(),
}));

vi.mock("@saas/agents/hooks/useEscToStopOrClose", () => ({
	useEscToStopOrClose: vi.fn(),
}));

vi.mock("@saas/agents/hooks/useSkillSlashCommand", () => ({
	useSkillSlashCommand: () => ({
		isOpen: false,
		query: "",
		results: [],
		isLoading: false,
		selectedIndex: 0,
		open: vi.fn(),
		close: vi.fn(),
		selectSkill: vi.fn(),
		setSelectedIndex: vi.fn(),
		handleKeyDown: vi.fn(() => false),
	}),
}));

vi.mock("@saas/agents/hooks/useSkillSuggestions", () => ({
	useSkillSuggestions: () => ({
		suggestions: [],
		isLoading: false,
		clear: vi.fn(),
	}),
}));

vi.mock("@saas/agents/hooks/useToolSuggestions", () => ({
	useToolSuggestions: () => ({
		suggestions: [],
		isLoading: false,
	}),
}));

vi.mock("@saas/agents/lib/derive-trajectory", () => ({
	deriveTrajectorySteps: () => [],
}));

vi.mock("@saas/agents/lib/tool-call-status", () => ({
	persistedToToolCallStatus: (s: string) => s,
	toolCallToPersistedStatus: (s: string) => s,
}));

vi.mock("@saas/agents/lib/direct-chat-tools", async (importOriginal) => ({
	getConversationPlanModel: (
		await importOriginal<typeof import("../../../lib/direct-chat-tools")>()
	).getConversationPlanModel,
	getSelectedConversationToolIds: (
		await importOriginal<typeof import("../../../lib/direct-chat-tools")>()
	).getSelectedConversationToolIds,
	mergeDirectConversationMetadata: (
		await importOriginal<typeof import("../../../lib/direct-chat-tools")>()
	).mergeDirectConversationMetadata,
}));

vi.mock("@saas/agents/lib/code-references", () => ({
	buildComprehensiveFileContext: () => "",
	deduplicateCodeReferences: (r: unknown[]) => r,
	extractCodeReferences: () => [],
	formatCodeReference: () => "",
	hasCodeReferences: () => false,
	identifyRelatedFiles: () => [],
}));

vi.mock("@saas/agents/components/FabricChat/ConversationToolPicker", () => ({
	ConversationToolPicker: ({
		onChange,
	}: {
		onChange: (ids: string[]) => void;
	}) => (
		<>
			<button type="button" onClick={() => onChange(["A", "B"])}>
				add tool B
			</button>
			<button type="button" onClick={() => onChange(["A"])}>
				remove tool B
			</button>
		</>
	),
}));

vi.mock("@saas/agents/components/FabricChat/shared", async () => ({
	ActiveContextIndicator: (props: {
		projectId?: string | null;
		onProjectRemove?: () => void;
	}) =>
		props.projectId ? (
			<button
				type="button"
				aria-label="remove project"
				onClick={props.onProjectRemove}
			>
				{props.projectId}
			</button>
		) : null,
	AgentModelPicker: (props: {
		onToggleAgent: (agent: {
			agentId: string;
			name: string;
			modelOverride?: string;
			chatOnly?: boolean;
		}) => void;
	}) => (
		<>
			<button
				type="button"
				onClick={() =>
					props.onToggleAgent({
						agentId: "plan-model:example-plan-model",
						name: "Example Plan Model",
						modelOverride: "chatgpt-plan:example-plan-model",
						chatOnly: true,
					})
				}
			>
				choose plan model
			</button>
			<button
				type="button"
				onClick={() => props.onToggleAgent(restoredAgent)}
			>
				choose other agent
			</button>
			<button
				type="button"
				onClick={() =>
					props.onToggleAgent({
						agentId: "model:example-model",
						name: "Example Model",
						modelOverride: "example-model",
					})
				}
			>
				choose model
			</button>
			<button
				type="button"
				onClick={() =>
					props.onToggleAgent({
						agentId: `template-instance:${savedAgent.id}`,
						name: savedAgent.name,
					})
				}
			>
				choose saved agent
			</button>
		</>
	),
	ChatInput: (props: {
		onSend: (prompt: string) => void;
		headerSlot?: React.ReactNode;
		modelPickerSlot?: React.ReactNode;
		hasHeaderContent?: boolean;
	}) => (
		<>
			{props.hasHeaderContent && props.headerSlot}
			{props.modelPickerSlot && (
				<div data-testid="welcome-picker">{props.modelPickerSlot}</div>
			)}
			<button
				type="button"
				onClick={() => props.onSend("third question")}
			>
				send
			</button>
		</>
	),
	ChatWelcome: (await import("../shared/ChatWelcome")).ChatWelcome,
	getLatestSuccessfulFrameFromGroups: () => null,
	InteractiveContentPanel: () => null,
	ToolCallList: () => null,
}));

vi.mock("@saas/agents/components/FabricChat/shared/SkillAutocomplete", () => ({
	SkillAutocomplete: () => null,
}));

vi.mock(
	"@saas/agents/components/FabricChat/shared/SkillSuggestionChips",
	() => ({
		SkillSuggestionChips: () => null,
	}),
);

vi.mock("@saas/agents/components/FabricChat/TrajectorySteps", () => ({
	TrajectorySteps: () => null,
}));

// The shared ai-elements that the .map block sits between are not
// part of the F3 contract — replace them with passthroughs so the
// render reaches the `.map((tc) => ...)` branch.
vi.mock("@/components/ai-elements/checkpoint", () => ({
	CheckpointCreateButton: () => null,
	CheckpointHistory: () => null,
	CheckpointProvider: ({ children }: { children: React.ReactNode }) =>
		children,
	createCheckpoint: vi.fn(),
}));

vi.mock("@/components/ai-elements/conversation", () => ({
	Conversation: ({ children }: { children: React.ReactNode }) => (
		<div>{children}</div>
	),
	ConversationContent: ({ children }: { children: React.ReactNode }) => (
		<div>{children}</div>
	),
	ConversationScrollButton: () => null,
}));

vi.mock("@/components/ai-elements/message", () => ({
	Message: ({ children }: { children: React.ReactNode }) => (
		<div>{children}</div>
	),
	MessageAvatar: () => null,
	MessageContent: ({ children }: { children: React.ReactNode }) => (
		<div>{children}</div>
	),
}));

vi.mock("@/components/ai-elements/response", () => ({
	Response: ({ children }: { children: React.ReactNode }) => (
		<div>{children}</div>
	),
}));

vi.mock("@/components/ai-elements/sources", () => ({
	Sources: () => null,
}));

vi.mock("@saas/agents/components/StoppedIndicator", () => ({
	StoppedIndicator: () => null,
}));

vi.mock("@saas/shared/components/FabricLogo", () => ({
	FabricLogo: () => null,
}));

// JSDOM doesn't implement ResizeObserver; Radix primitives need it.
class ResizeObserverStub {
	observe() {}
	unobserve() {}
	disconnect() {}
}
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??=
	ResizeObserverStub;

let renderRealVersionIdentity = false;
vi.mock(
	"@saas/agents/components/FabricChat/shared/AgentVersionIdentity",
	async (importOriginal) => {
		const actual =
			await importOriginal<
				typeof import("../shared/AgentVersionIdentity")
			>();
		return {
			AgentVersionIdentity: (
				props: React.ComponentProps<typeof actual.AgentVersionIdentity>,
			) =>
				renderRealVersionIdentity ? (
					<actual.AgentVersionIdentity {...props} />
				) : (
					<span
						data-testid="agent-identity"
						data-instance-id={props.instanceId}
					>
						{props.name ?? "Agent"}
					</span>
				),
		};
	},
);
const { FabricDirectChat } = await import("../FabricDirectChat");

function conversation(id: string, texts: Array<[string, string]>) {
	return {
		id,
		title: id,
		metadata: null,
		messages: texts.map(([role, content], index) => ({
			id: `${id}-m${index}`,
			role: role as "user" | "assistant",
			content,
			timestamp: "2026-09-01T00:00:00.000Z",
		})),
	};
}

const convA = conversation("conv_A", [["user", "question in A"]]);
const convOld = conversation("conv_old", [
	["user", "first question"],
	["assistant", "first answer"],
	["user", "second question"],
	["assistant", "second answer"],
]);

function sseStream(events: Array<Record<string, unknown>>) {
	const encoder = new TextEncoder();
	const chunks = events.map((event) =>
		encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
	);
	return {
		ok: true,
		body: {
			getReader: () => ({
				releaseLock: vi.fn(),
				cancel: vi.fn(async () => {}),
				read: async () => {
					const value = chunks.shift();
					return value ? { value, done: false } : { done: true };
				},
			}),
		},
		json: async () => ({}),
	};
}

let streamBodies: Array<Record<string, unknown>> = [];

beforeEach(() => {
	streamBodies = [];
	renderRealVersionIdentity = false;
	selectionMock.mockReset().mockResolvedValue(null);
	instanceGetMock.mockReset().mockResolvedValue({ instance: projectAgent });
	detachProjectMock.mockReset().mockResolvedValue({});
	createConversationMock.mockReset();
	addMessageMock.mockReset();
	updateSettingsMock.mockReset().mockResolvedValue({});
	addMessageMock.mockResolvedValue({});
	vi.spyOn(global, "fetch").mockImplementation((async (
		input: RequestInfo | URL,
		init?: RequestInit,
	) => {
		if (String(input).includes("/api/agents/fabric-ai/stream")) {
			streamBodies.push(JSON.parse(String(init?.body ?? "{}")));
			return sseStream([
				{ type: "text", content: "third answer" },
				{ type: "done" },
			]);
		}
		return { ok: true, json: async () => ({}) };
	}) as unknown as typeof fetch);
});

afterEach(() => {
	vi.restoreAllMocks();
});

function harness(
	props: Partial<React.ComponentProps<typeof FabricDirectChat>> = {},
) {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	const ui = (
		activeConversationId: string | null,
		activeConversation: ReturnType<typeof conversation> | null | undefined,
	) => (
		<QueryClientProvider client={queryClient}>
			<FabricDirectChat
				organizationId="org_example"
				reasoningMode="balanced"
				activeConversationId={activeConversationId}
				activeConversation={activeConversation as never}
				onConversationCreated={vi.fn()}
				compactMode={false}
				{...props}
			/>
		</QueryClientProvider>
	);
	return { ui, queryClient };
}

const EXCHANGES = [
	"first question",
	"first answer",
	"second question",
	"second answer",
	"third question",
	"third answer",
];

async function sendAndSettle(view: ReturnType<typeof render>) {
	await act(async () => {
		fireEvent.click(view.getByRole("button", { name: "send" }));
	});
	await waitFor(() => {
		expect(view.container.textContent).toContain("third answer");
	});
}

describe("FabricDirectChat — sending in a conversation opened from History", () => {
	it("keeps the opened thread on screen and appends the new exchange", async () => {
		const { ui } = harness();
		const view = render(ui("conv_old", convOld));
		await waitFor(() => {
			expect(view.container.textContent).toContain("second answer");
		});

		await sendAndSettle(view);

		const text = view.container.textContent ?? "";
		const positions = EXCHANGES.map((line) => text.indexOf(line));
		expect(positions.every((p) => p >= 0)).toBe(true);
		expect([...positions].sort((a, b) => a - b)).toEqual(positions);
		// The model received the same thread the screen shows.
		expect(
			(streamBodies[0].history as Array<{ content: string }>).map(
				(h) => h.content,
			),
		).toEqual(EXCHANGES.slice(0, 4));
		await waitFor(() => {
			expect(addMessageMock).toHaveBeenCalled();
		});
		for (const call of addMessageMock.mock.calls) {
			expect((call[0] as { conversationId: string }).conversationId).toBe(
				"conv_old",
			);
		}
	});

	it("after switching away from another conversation, shows only the opened one plus the new exchange", async () => {
		const { ui } = harness();
		const view = render(ui("conv_A", convA));
		await waitFor(() => {
			expect(view.container.textContent).toContain("question in A");
		});

		view.rerender(ui("conv_old", convOld));
		await waitFor(() => {
			expect(view.container.textContent).toContain("second answer");
		});
		await sendAndSettle(view);

		const text = view.container.textContent ?? "";
		for (const line of EXCHANGES) {
			expect(text).toContain(line);
		}
		expect(text).not.toContain("question in A");
	});
});

const projectAgent = {
	id: "example-agent",
	name: "Example Agent",
	sId: "example-stable-agent",
	version: 1,
	status: "ARCHIVED",
	organizationId: "org_example",
	template: { instructions: "Use project context." },
	toolConnections: {
		"project-context": { enabled: true, projectId: "example-project" },
	},
	workspaceIds: [],
};
const restoredAgent = {
	agentId: "template-instance:example-agent",
	name: "Example Agent",
};

describe("FabricDirectChat instance selection context", () => {
	it("inherits sidebar MCP bindings for an unconfigured dedicated instance", async () => {
		instanceGetMock.mockResolvedValue({
			instance: { ...projectAgent, toolConnections: {} },
		});
		const { ui } = harness({
			instanceId: "example-agent",
			enabledMcpConfigIds: ["example-sidebar-mcp"],
		});
		const view = render(ui("conv_old", convOld));
		await sendAndSettle(view);
		expect(streamBodies[0].enabledMcpConfigIds).toEqual([
			"example-sidebar-mcp",
		]);
	});
	it("restricts restored selected-agent MCP access while its UI configuration query is pending", async () => {
		selectionMock.mockResolvedValue({ selectedAgents: [restoredAgent] });
		instanceGetMock.mockImplementationOnce(() => new Promise(() => {}));
		instanceGetMock.mockResolvedValue({
			instance: { ...projectAgent, toolConnections: {} },
		});
		const { ui } = harness({
			enabledMcpConfigIds: ["example-sidebar-mcp"],
		});
		const view = render(ui("conv_old", convOld));
		await waitFor(() => expect(instanceGetMock).toHaveBeenCalledTimes(1));
		await sendAndSettle(view);
		expect(streamBodies[0].instanceId).toBe("example-agent");
		expect(streamBodies[0].enabledMcpConfigIds).toEqual([]);
	});

	it("restores an identity-only selection, displays its project, and sends its configured tools", async () => {
		selectionMock.mockResolvedValue({ selectedAgents: [restoredAgent] });
		const { ui } = harness();
		const view = render(ui("conv_old", convOld));
		await waitFor(() =>
			expect(view.container.textContent).toContain("example-project"),
		);
		await sendAndSettle(view);
		expect(streamBodies[0]).toMatchObject({
			instanceId: "example-agent",
			projectId: "example-project",
		});
		expect(streamBodies[0].enabledFabricToolIds).toContain(
			"project_rag_query",
		);
	});
	it("sends during asynchronous restoration only after resolving the instance binding", async () => {
		selectionMock.mockResolvedValue({ selectedAgents: [restoredAgent] });
		let finish!: (value: { instance: typeof projectAgent }) => void;
		const pending = new Promise<{ instance: typeof projectAgent }>(
			(resolve) => {
				finish = resolve;
			},
		);
		instanceGetMock.mockReturnValue(pending);
		const { ui } = harness();
		const view = render(ui("conv_old", convOld));
		await waitFor(() => expect(instanceGetMock).toHaveBeenCalled());
		await act(async () => {
			fireEvent.click(view.getByRole("button", { name: "send" }));
		});
		expect(streamBodies).toEqual([]);
		await act(async () => {
			finish({ instance: projectAgent });
		});
		await waitFor(() =>
			expect(streamBodies[0]?.projectId).toBe("example-project"),
		);
	});
	it("keeps an attached project ahead of the restored agent default", async () => {
		selectionMock.mockResolvedValue({ selectedAgents: [restoredAgent] });
		const { ui } = harness({
			attachedProjectId: "example-attached-project",
		});
		const view = render(ui("conv_old", convOld));
		await waitFor(() => expect(instanceGetMock).toHaveBeenCalled());
		await sendAndSettle(view);
		expect(streamBodies[0].projectId).toBe("example-attached-project");
	});
	it("does not restore the agent project after the user removes it", async () => {
		selectionMock.mockResolvedValue({ selectedAgents: [restoredAgent] });
		const { ui } = harness();
		const view = render(ui(null, null));
		await waitFor(() =>
			expect(view.container.textContent).toContain("example-project"),
		);
		await act(async () => {
			fireEvent.click(
				view.getByRole("button", { name: "remove project" }),
			);
		});
		expect(view.container.textContent).not.toContain("example-project");
		createConversationMock.mockResolvedValue({
			conversation: { id: "example-conversation" },
		});
		await sendAndSettle(view);
		expect(streamBodies[0].projectId).toBeNull();
	});
	it("applies the default again when opening another conversation after removal", async () => {
		selectionMock.mockResolvedValue({ selectedAgents: [restoredAgent] });
		const { ui } = harness();
		const view = render(ui("conv_old", convOld));
		await waitFor(() =>
			expect(view.container.textContent).toContain("example-project"),
		);
		await act(async () => {
			fireEvent.click(
				view.getByRole("button", { name: "remove project" }),
			);
		});
		await waitFor(() =>
			expect(view.container.textContent).not.toContain("example-project"),
		);
		view.rerender(ui("conv_A", convA));
		await waitFor(() =>
			expect(view.container.textContent).toContain("example-project"),
		);
	});
	it.each([false, true])(
		"ignores a delayed project removal after changing conversations (return to origin: %s)",
		async (returnToOrigin) => {
			selectionMock.mockResolvedValue({
				selectedAgents: [restoredAgent],
			});
			let finishDetach!: (value: object) => void;
			detachProjectMock.mockReturnValue(
				new Promise((resolve) => {
					finishDetach = resolve;
				}),
			);
			const onProjectRemove = vi.fn();
			const { ui } = harness({ onProjectRemove });
			const view = render(ui("conv_old", convOld));
			await waitFor(() =>
				expect(view.container.textContent).toContain("example-project"),
			);
			await act(async () => {
				fireEvent.click(
					view.getByRole("button", { name: "remove project" }),
				);
			});
			expect(detachProjectMock).toHaveBeenCalledWith({
				conversationId: "conv_old",
				organizationId: "org_example",
			});
			view.rerender(ui("conv_A", convA));
			await waitFor(() =>
				expect(view.container.textContent).toContain("question in A"),
			);
			if (returnToOrigin) {
				view.rerender(ui("conv_old", convOld));
				await waitFor(() =>
					expect(view.container.textContent).toContain(
						"second answer",
					),
				);
			}
			await act(async () => {
				finishDetach({});
			});
			await sendAndSettle(view);
			expect
				.soft(view.container.textContent)
				.toContain("example-project");
			expect.soft(streamBodies[0].projectId).toBe("example-project");
			expect.soft(onProjectRemove).not.toHaveBeenCalled();
		},
	);
});

const savedAgent = {
	...projectAgent,
	id: "example-saved-agent",
	name: "Saved Agent",
	status: "ACTIVE",
	version: 2,
	toolConnections: {
		"project-context": {
			enabled: true,
			projectId: "example-saved-project",
		},
		"create-story": { enabled: true },
	},
};

function mockVersionedInstances() {
	instanceGetMock.mockImplementation(
		async ({ id, sId }: { id?: string; sId?: string }) => ({
			instance:
				id === savedAgent.id || sId === savedAgent.sId
					? savedAgent
					: projectAgent,
		}),
	);
	createConversationMock.mockResolvedValue({ id: "example-new-chat" });
}

describe("FabricDirectChat dedicated instance scope", () => {
	it("persists an explicit picker override in an existing conversation", async () => {
		mockVersionedInstances();
		const { ui } = harness({ instanceId: savedAgent.id });
		const view = render(
			ui("conv_old", {
				...convOld,
				metadata: { instanceId: savedAgent.id },
			}),
		);
		fireEvent.click(
			view.getByRole("button", { name: "choose other agent" }),
		);
		await sendAndSettle(view);
		expect(streamBodies[0].instanceId).toBe(projectAgent.id);
		await waitFor(() =>
			expect(updateSettingsMock).toHaveBeenCalledWith(
				expect.objectContaining({
					conversationId: "conv_old",
					settings: expect.objectContaining({
						instanceId: streamBodies[0].instanceId,
					}),
				}),
			),
		);
	});
	it("reopens the explicitly chosen concrete version from saved conversation metadata", async () => {
		mockVersionedInstances();
		const launched = harness({ instanceId: savedAgent.id });
		const view = render(launched.ui(null, null));
		fireEvent.click(
			view.getByRole("button", { name: "choose other agent" }),
		);
		await sendAndSettle(view);
		const metadata = createConversationMock.mock.calls[0][0].metadata;
		expect(metadata.instanceId).toBe(streamBodies[0].instanceId);
		view.unmount();
		// FabricAIClient restores this concrete metadata ID when no URL ID is present.
		const restored = harness({ instanceId: metadata.instanceId });
		restored.queryClient.setQueryData(
			["chat-agent-selection", "user_1", "org_example"],
			{
				selectedAgents: [
					{
						agentId: `template-instance:${savedAgent.id}`,
						name: savedAgent.name,
					},
				],
				defaultAgent: null,
			},
		);
		const reopened = render(
			restored.ui("conv_old", { ...convOld, metadata }),
		);
		await sendAndSettle(reopened);
		expect(streamBodies[1].instanceId).toBe(projectAgent.id);
	});
	it("shows the same authorized version it dispatches after launch and an explicit picker change", async () => {
		renderRealVersionIdentity = true;
		mockVersionedInstances();
		const { ui, queryClient } = harness({ instanceId: savedAgent.id });
		queryClient.setQueryData(
			["chat-agent-selection", "user_1", "org_example"],
			{
				selectedAgents: [restoredAgent],
				defaultAgent: null,
			},
		);
		const view = render(ui(null, null));
		await waitFor(() =>
			expect(view.container.textContent).toContain("Saved Agent · v2"),
		);
		await sendAndSettle(view);
		expect(streamBodies[0].instanceId).toBe(savedAgent.id);
		fireEvent.click(
			view.getByRole("button", { name: "choose other agent" }),
		);
		await waitFor(() =>
			expect(view.container.textContent).toContain("Example Agent · v1"),
		);
		expect(view.container.textContent).not.toContain("Saved Agent · v2");
		await sendAndSettle(view);
		expect(streamBodies[1].instanceId).toBe(projectAgent.id);
	});
	it("shows the authorized dedicated version with the picker hidden and dispatches that instance", async () => {
		renderRealVersionIdentity = true;
		mockVersionedInstances();
		const { ui } = harness({
			instanceId: savedAgent.id,
			showAgentPicker: false,
		});
		const view = render(ui(null, null));
		await waitFor(() =>
			expect(view.container.textContent).toContain("Saved Agent · v2"),
		);
		await sendAndSettle(view);
		expect(streamBodies[0].instanceId).toBe(savedAgent.id);
		expect(view.container.textContent).toContain("Saved Agent · v2");
	});
	it.each(["models", "all"] as const)(
		"uses the launched saved version instead of a cached global selection in the %s catalog",
		async (catalog) => {
			mockVersionedInstances();
			const { ui, queryClient } = harness({
				instanceId: savedAgent.id,
				enabledFabricToolIds: [
					"project_rag_query",
					"fabric_create_story",
				],
				showAgentPicker: true,
				agentPickerCatalog: catalog,
			});
			queryClient.setQueryData(
				["chat-agent-selection", "user_1", "org_example"],
				{
					selectedAgents: [restoredAgent],
					defaultAgent: null,
				},
			);
			const view = render(ui(null, null));
			await sendAndSettle(view);
			expect.soft(streamBodies[0].instanceId).toBe(savedAgent.id);
			expect
				.soft(
					view
						.getByTestId("agent-identity")
						.getAttribute("data-instance-id"),
				)
				.toBe(streamBodies[0].instanceId);
			expect
				.soft(streamBodies[0].projectId)
				.toBe("example-saved-project");
			expect
				.soft(streamBodies[0].enabledFabricToolIds)
				.toContain("fabric_create_story");
			expect.soft(selectionMock).not.toHaveBeenCalled();
			expect
				.soft(
					createConversationMock.mock.calls[0][0].metadata.instanceId,
				)
				.toBe(savedAgent.id);
		},
	);
	it("keeps a restored conversation pinned to its concrete older version", async () => {
		mockVersionedInstances();
		const { ui, queryClient } = harness({ instanceId: projectAgent.id });
		queryClient.setQueryData(
			["chat-agent-selection", "user_1", "org_example"],
			{
				selectedAgents: [
					{
						agentId: `template-instance:${savedAgent.id}`,
						name: "Saved Agent",
					},
				],
				defaultAgent: null,
			},
		);
		const pinnedConversation = {
			...convOld,
			metadata: { instanceId: projectAgent.id },
		};
		const view = render(ui("conv_old", pinnedConversation));
		await sendAndSettle(view);
		expect(streamBodies[0].instanceId).toBe(projectAgent.id);
		expect(streamBodies[0].enabledFabricToolIds).not.toContain(
			"fabric_create_story",
		);
	});
	it("does not replace a dedicated instance with the global default agent", async () => {
		mockVersionedInstances();
		const { ui, queryClient } = harness({ instanceId: savedAgent.id });
		queryClient.setQueryData(
			["chat-agent-selection", "user_1", "org_example"],
			{
				selectedAgents: [],
				defaultAgent: restoredAgent,
			},
		);
		const view = render(ui(null, null));
		await sendAndSettle(view);
		expect(streamBodies[0].instanceId).toBe(savedAgent.id);
	});
	it("allows an explicit picker choice to override the dedicated instance", async () => {
		mockVersionedInstances();
		const { ui } = harness({ instanceId: savedAgent.id });
		const view = render(ui(null, null));
		fireEvent.click(
			view.getByRole("button", { name: "choose other agent" }),
		);
		await waitFor(() =>
			expect(view.container.textContent).toContain("Example Agent"),
		);
		await sendAndSettle(view);
		expect(streamBodies[0].instanceId).toBe(projectAgent.id);
		expect(
			view.getByTestId("agent-identity").getAttribute("data-instance-id"),
		).toBe(streamBodies[0].instanceId);
		expect(streamBodies[0].projectId).toBe("example-project");
		expect(
			createConversationMock.mock.calls[0][0].metadata.instanceId,
		).toBe(streamBodies[0].instanceId);
		expect(streamBodies[0].enabledFabricToolIds).not.toContain(
			"fabric_create_story",
		);
	});
});

describe("FabricDirectChat clears an obsolete conversation instance pin", () => {
	it.each(["clear", "model"] as const)(
		"removes the pin after %s and reopens without the old instance",
		async (choice) => {
			mockVersionedInstances();
			selectionMock.mockResolvedValue({
				selectedAgents: [restoredAgent],
				defaultAgent: null,
			});
			const { ui } = harness();
			const view = render(
				ui("conv_old", {
					...convOld,
					metadata: { instanceId: projectAgent.id, custom: true },
				}),
			);
			await waitFor(() =>
				expect(
					view.getByRole("button", { name: "Clear Example Agent" }),
				).toBeTruthy(),
			);
			fireEvent.click(
				view.getByRole("button", {
					name:
						choice === "clear"
							? "Clear Example Agent"
							: "choose model",
				}),
			);
			await sendAndSettle(view);
			expect(streamBodies[0]).not.toHaveProperty("instanceId");
			if (choice === "model") {
				expect(streamBodies[0].modelOverride).toBe("example-model");
			}
			const lastUpdate = updateSettingsMock.mock.calls.at(-1);
			expect(lastUpdate).toBeDefined();
			const metadata = lastUpdate?.[0].settings;
			expect.soft(metadata).toHaveProperty("instanceId", null);
			expect(metadata).not.toHaveProperty("custom");
			view.unmount();
			selectionMock.mockResolvedValue({
				selectedAgents:
					choice === "model"
						? [
								{
									agentId: "model:example-model",
									name: "Example Model",
									modelOverride: "example-model",
								},
							]
						: [],
				defaultAgent: null,
			});
			const reopened = harness();
			const reopenedView = render(
				reopened.ui("conv_old", { ...convOld, metadata }),
			);
			await sendAndSettle(reopenedView);
			expect(streamBodies[1]).not.toHaveProperty("instanceId");
		},
	);
});

describe("FabricDirectChat orders conversation metadata writes", () => {
	it.each(["saved", "clear"] as const)(
		"keeps the final %s choice when an earlier update is delayed",
		async (choice) => {
			mockVersionedInstances();
			let persisted: Record<string, unknown> = {};
			let finishEarlier!: () => void;
			updateSettingsMock.mockImplementation(
				async (input: { settings: Record<string, unknown> }) => {
					persisted = input.settings;
				},
			);
			const { ui } = harness();
			const view = render(
				ui("conv_old", {
					...convOld,
					metadata: { selectedMcpConfigIds: ["old"] },
				}),
			);
			await act(async () => {});
			updateSettingsMock.mockImplementation(
				(input: { settings: Record<string, unknown> }) =>
					input.settings.instanceId === projectAgent.id
						? new Promise<void>((resolve) => {
								finishEarlier = () => {
									persisted = input.settings;
									resolve();
								};
							})
						: Promise.resolve().then(() => {
								persisted = input.settings;
							}),
			);
			fireEvent.click(
				view.getByRole("button", { name: "choose other agent" }),
			);
			await waitFor(() => expect(finishEarlier).toBeDefined());
			fireEvent.click(
				view.getByRole("button", {
					name:
						choice === "saved"
							? "choose saved agent"
							: "Clear Example Agent",
				}),
			);
			await act(async () => {
				await Promise.resolve();
			});
			await act(async () => {
				finishEarlier();
			});
			await waitFor(() =>
				choice === "saved"
					? expect(persisted.instanceId).toBe(savedAgent.id)
					: expect(persisted).toHaveProperty("instanceId", null),
			);
			await sendAndSettle(view);
			expect(streamBodies[0].instanceId).toBe(
				choice === "saved" ? savedAgent.id : undefined,
			);
		},
	);
	it("recovers a queued choice after the preceding update rejects", async () => {
		mockVersionedInstances();
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		let persisted: Record<string, unknown> = {};
		let rejectEarlier!: () => void;
		updateSettingsMock.mockImplementation(
			async (input: { settings: Record<string, unknown> }) => {
				persisted = input.settings;
			},
		);
		const { ui } = harness();
		const view = render(
			ui("conv_old", {
				...convOld,
				metadata: { selectedMcpConfigIds: ["old"] },
			}),
		);
		await act(async () => {});
		updateSettingsMock.mockImplementation(
			(input: { settings: Record<string, unknown> }) =>
				input.settings.instanceId === projectAgent.id
					? new Promise<void>((_, reject) => {
							rejectEarlier = () =>
								reject(new Error("Example update failure"));
						})
					: Promise.resolve().then(() => {
							persisted = input.settings;
						}),
		);
		fireEvent.click(
			view.getByRole("button", { name: "choose other agent" }),
		);
		await waitFor(() => expect(rejectEarlier).toBeDefined());
		fireEvent.click(
			view.getByRole("button", { name: "choose saved agent" }),
		);
		await act(async () => {
			rejectEarlier();
		});
		await waitFor(() => expect(persisted.instanceId).toBe(savedAgent.id));
		expect(error).toHaveBeenCalled();
	});
	it("lets another conversation save independently and keeps captured target IDs", async () => {
		mockVersionedInstances();
		const persisted = new Map<string, Record<string, unknown>>();
		let finishEarlier!: () => void;
		updateSettingsMock.mockImplementation(
			async (input: {
				conversationId: string;
				settings: Record<string, unknown>;
			}) => {
				persisted.set(input.conversationId, input.settings);
			},
		);
		const { ui } = harness();
		const view = render(
			ui("conv_old", {
				...convOld,
				metadata: { selectedMcpConfigIds: ["old"] },
			}),
		);
		persisted.set("conv_old", {});
		await act(async () => {});
		updateSettingsMock.mockImplementation(
			(input: {
				conversationId: string;
				settings: Record<string, unknown>;
			}) =>
				input.conversationId === "conv_old"
					? new Promise<void>((resolve) => {
							finishEarlier = () => {
								persisted.set(
									input.conversationId,
									input.settings,
								);
								resolve();
							};
						})
					: Promise.resolve().then(() => {
							persisted.set(input.conversationId, input.settings);
						}),
		);
		fireEvent.click(
			view.getByRole("button", { name: "choose other agent" }),
		);
		await waitFor(() => expect(finishEarlier).toBeDefined());
		view.rerender(ui("conv_A", convA));
		await waitFor(() =>
			expect(persisted.get("conv_A")?.instanceId).toBe(projectAgent.id),
		);
		expect(persisted.get("conv_old")).not.toHaveProperty("instanceId");
		await act(async () => {
			finishEarlier();
		});
		await waitFor(() =>
			expect(persisted.get("conv_old")?.instanceId).toBe(projectAgent.id),
		);
		expect(persisted.get("conv_A")?.instanceId).toBe(projectAgent.id);
	});
});

it("orders writes across remounts of the same conversation", async () => {
	mockVersionedInstances();
	let persisted: Record<string, unknown> = {};
	let finishEarlier!: () => void;
	updateSettingsMock.mockImplementation(
		async (input: { settings: Record<string, unknown> }) => {
			persisted = input.settings;
		},
	);
	const first = harness();
	const view = render(
		first.ui("conv_old", {
			...convOld,
			metadata: { selectedMcpConfigIds: ["old"] },
		}),
	);
	await act(async () => {});
	updateSettingsMock.mockImplementation(
		(input: { settings: Record<string, unknown> }) =>
			input.settings.instanceId === projectAgent.id
				? new Promise<void>((resolve) => {
						finishEarlier = () => {
							persisted = input.settings;
							resolve();
						};
					})
				: Promise.resolve().then(() => {
						persisted = input.settings;
					}),
	);
	fireEvent.click(view.getByRole("button", { name: "choose other agent" }));
	await waitFor(() => expect(finishEarlier).toBeDefined());
	view.unmount();
	const second = harness({ instanceId: savedAgent.id });
	render(
		second.ui("conv_old", {
			...convOld,
			metadata: { selectedMcpConfigIds: ["old"] },
		}),
	);
	await act(async () => {
		await Promise.resolve();
	});
	await act(async () => {
		finishEarlier();
	});
	await waitFor(() => expect(persisted.instanceId).toBe(savedAgent.id));
});

it.each(["clear", "model"] as const)(
	"preserves a dedicated instance pin when the picker chooses %s",
	async (choice) => {
		mockVersionedInstances();
		const { ui } = harness({ instanceId: savedAgent.id });
		const view = render(
			ui("conv_old", {
				...convOld,
				metadata: {},
			}),
		);
		if (choice === "clear") {
			fireEvent.click(
				view.getByRole("button", { name: "choose other agent" }),
			);
			fireEvent.click(
				view.getByRole("button", { name: "Clear Example Agent" }),
			);
		} else {
			fireEvent.click(view.getByRole("button", { name: "choose model" }));
		}
		await sendAndSettle(view);
		expect(streamBodies[0].instanceId).toBe(savedAgent.id);
		await waitFor(() => expect(updateSettingsMock).toHaveBeenCalled());
		expect(
			updateSettingsMock.mock.calls.at(-1)?.[0].settings.instanceId,
		).toBe(savedAgent.id);
	},
);

it("resets the selection when production instance keys remount a generic or dedicated chat", async () => {
	const nextAgent = {
		...savedAgent,
		id: "example-next-agent",
		name: "Next Agent",
		version: 3,
	};
	mockVersionedInstances();
	instanceGetMock.mockImplementation(
		async ({ id, sId }: { id?: string; sId?: string }) => ({
			instance:
				id === nextAgent.id
					? nextAgent
					: id === savedAgent.id || sId
						? savedAgent
						: projectAgent,
		}),
	);
	selectionMock.mockResolvedValue({
		selectedAgents: [restoredAgent],
		defaultAgent: null,
	});
	const { queryClient } = harness();
	// FabricAIClient uses distinct generic/instance keys and includes the concrete ID.
	const surface = (instanceId?: string) => (
		<QueryClientProvider client={queryClient}>
			<FabricDirectChat
				key={
					instanceId
						? `agent-direct-${instanceId}-example-session`
						: "direct-example-session"
				}
				organizationId="org_example"
				reasoningMode="balanced"
				instanceId={instanceId}
			/>
		</QueryClientProvider>
	);
	const view = render(surface());
	await waitFor(() =>
		expect(
			view.getByRole("button", { name: "Clear Example Agent" }),
		).toBeTruthy(),
	);
	view.rerender(surface(savedAgent.id));
	await sendAndSettle(view);
	expect(streamBodies[0].instanceId).toBe(savedAgent.id);
	expect(
		view.getByTestId("agent-identity").getAttribute("data-instance-id"),
	).toBe(savedAgent.id);
	expect(
		createConversationMock.mock.calls.at(-1)?.[0].metadata.instanceId,
	).toBe(savedAgent.id);
	fireEvent.click(view.getByRole("button", { name: "choose other agent" }));
	await sendAndSettle(view);
	expect(streamBodies[1].instanceId).toBe(projectAgent.id);
	view.rerender(surface(nextAgent.id));
	await sendAndSettle(view);
	expect(streamBodies[2].instanceId).toBe(nextAgent.id);
	expect(
		view.getByTestId("agent-identity").getAttribute("data-instance-id"),
	).toBe(nextAgent.id);
	expect(
		createConversationMock.mock.calls.at(-1)?.[0].metadata.instanceId,
	).toBe(nextAgent.id);
});

/**
 * A ChatGPT plan model picked in the picker applies to this chat only: the
 * conversation keeps it across a reload, and it never answers in another
 * conversation, where the member's saved selection applies.
 */
describe("FabricDirectChat keeps a plan model in its own chat", () => {
	const planModel = {
		canonicalName: "example-plan-model",
		name: "Example Plan Model",
	};
	const savedModel = {
		agentId: "model:example-model",
		name: "Example Model",
		modelOverride: "example-model",
	};

	it("answers with the plan model the conversation keeps after a reload", async () => {
		selectionMock.mockResolvedValue({ selectedAgents: [savedModel] });
		const { ui } = harness();
		const view = render(
			ui("conv_old", { ...convOld, metadata: { planModel } }),
		);
		await waitFor(() => expect(selectionMock).toHaveBeenCalled());
		await act(async () => {});

		await sendAndSettle(view);

		expect(streamBodies[0].modelOverride).toBe(
			"chatgpt-plan:example-plan-model",
		);
	});

	it("saves a plan model picked here in the conversation's settings", async () => {
		const { ui } = harness();
		const view = render(ui("conv_old", convOld));
		await act(async () => {});
		updateSettingsMock.mockClear();

		fireEvent.click(
			view.getByRole("button", { name: "choose plan model" }),
		);

		await waitFor(() =>
			expect(updateSettingsMock).toHaveBeenCalledWith(
				expect.objectContaining({
					conversationId: "conv_old",
					settings: expect.objectContaining({ planModel }),
				}),
			),
		);
	});

	it("answers another conversation with the member's saved selection", async () => {
		selectionMock.mockResolvedValue({ selectedAgents: [savedModel] });
		const { ui } = harness();
		const view = render(
			ui("conv_old", { ...convOld, metadata: { planModel } }),
		);
		await waitFor(() => expect(selectionMock).toHaveBeenCalled());
		await act(async () => {});

		view.rerender(ui("conv_A", convA));
		await waitFor(() =>
			expect(view.container.textContent).toContain("question in A"),
		);
		await sendAndSettle(view);

		expect(streamBodies[0].modelOverride).toBe("example-model");
	});
});

describe("FabricDirectChat workflow confirmation", () => {
	it("renders a confirmation-only reply and consumes it without an AI follow-up", async () => {
		const requests: Record<string, unknown>[] = [];
		vi.mocked(global.fetch).mockImplementation((async (input, init) => {
			if (String(input).endsWith("/execute-workflow")) {
				requests.push(JSON.parse(String(init?.body)));
				return Response.json({
					success: true,
					executionId: "execution-1",
				});
			}
			if (String(input).endsWith("/stream")) {
				return sseStream([
					{
						type: "confirmation_required",
						workflowId: "workflow-1",
						workflowName: "Example workflow",
						message: "Start this workflow?",
					},
					{ type: "done" },
				]);
			}
			return Response.json({});
		}) as typeof fetch);
		const { ui } = harness();
		const view = render(ui("conv_old", convOld));
		await act(async () => {
			fireEvent.click(view.getByRole("button", { name: "send" }));
		});
		await waitFor(() =>
			expect(view.getByRole("button", { name: "Execute" })).toBeEnabled(),
		);
		await act(async () => {
			fireEvent.click(view.getByRole("button", { name: "Execute" }));
		});
		await waitFor(() =>
			expect(view.getByRole("status")).toHaveTextContent(
				"Workflow started.",
			),
		);
		expect(requests).toEqual([
			{ workflowId: "workflow-1", organizationId: "org_example" },
		]);
		expect(
			view.queryByRole("button", { name: "Execute" }),
		).not.toBeInTheDocument();
	});
});

describe("Direct settings session baseline (Fizzy #3472)", () => {
	it("saves drawer tool and pin changes to the conversation created here", async () => {
		mockVersionedInstances();
		createConversationMock.mockResolvedValue({ id: "drawer-chat" });
		const { ui } = harness();
		const view = render(ui(null, undefined));
		await sendAndSettle(view);
		await act(async () => {});
		updateSettingsMock.mockClear();
		fireEvent.click(view.getByRole("button", { name: "add tool B" }));
		await waitFor(() =>
			expect(updateSettingsMock).toHaveBeenCalledWith(
				expect.objectContaining({
					conversationId: "drawer-chat",
					settings: {
						instanceId: null,
						selectedMcpConfigIds: ["A", "B"],
					},
				}),
			),
		);
		updateSettingsMock.mockClear();
		fireEvent.click(
			view.getByRole("button", { name: "choose other agent" }),
		);
		await waitFor(() =>
			expect(updateSettingsMock).toHaveBeenCalledWith(
				expect.objectContaining({
					conversationId: "drawer-chat",
					settings: {
						instanceId: projectAgent.id,
						selectedMcpConfigIds: ["A", "B"],
					},
				}),
			),
		);
	});
	it("saves tool undo after the earlier write finishes against a stale detail", async () => {
		const detail = {
			...convOld,
			metadata: { selectedMcpConfigIds: ["A"] },
		};
		const { ui } = harness();
		const view = render(ui("conv_old", detail));
		fireEvent.click(view.getByRole("button", { name: "add tool B" }));
		await waitFor(() =>
			expect(updateSettingsMock).toHaveBeenCalledWith(
				expect.objectContaining({
					conversationId: "conv_old",
					settings: {
						instanceId: null,
						selectedMcpConfigIds: ["A", "B"],
					},
				}),
			),
		);
		await act(async () => {});
		updateSettingsMock.mockClear();
		fireEvent.click(view.getByRole("button", { name: "remove tool B" }));
		await waitFor(() =>
			expect(updateSettingsMock).toHaveBeenCalledWith(
				expect.objectContaining({
					conversationId: "conv_old",
					settings: { instanceId: null, selectedMcpConfigIds: ["A"] },
				}),
			),
		);
	});
	it("saves pin undo as an explicit null after the earlier write finishes", async () => {
		mockVersionedInstances();
		const { ui } = harness();
		const view = render(ui("conv_old", { ...convOld, metadata: {} }));
		fireEvent.click(
			view.getByRole("button", { name: "choose other agent" }),
		);
		await waitFor(() =>
			expect(updateSettingsMock).toHaveBeenCalledWith(
				expect.objectContaining({
					conversationId: "conv_old",
					settings: {
						instanceId: projectAgent.id,
						selectedMcpConfigIds: null,
					},
				}),
			),
		);
		await act(async () => {});
		updateSettingsMock.mockClear();
		fireEvent.click(
			view.getByRole("button", { name: "Clear Example Agent" }),
		);
		await waitFor(() =>
			expect(updateSettingsMock).toHaveBeenCalledWith(
				expect.objectContaining({
					conversationId: "conv_old",
					settings: { instanceId: null, selectedMcpConfigIds: null },
				}),
			),
		);
	});
	it("does not use a different conversation detail for a thread not created here", async () => {
		const { ui } = harness();
		const view = render(ui("conv_old", convOld));
		await act(async () => {});
		updateSettingsMock.mockClear();
		view.rerender(
			ui("conv_other", {
				...convOld,
				metadata: {
					instanceId: "foreign",
					selectedMcpConfigIds: ["foreign"],
				},
			}),
		);
		fireEvent.click(view.getByRole("button", { name: "add tool B" }));
		await act(async () => {});
		// The mismatched detail is ignored: nothing it holds reaches a write,
		// and nothing is written to the id it was rendered under.
		for (const [input] of updateSettingsMock.mock.calls) {
			expect(input.conversationId).not.toBe("conv_other");
			expect(input.settings.instanceId).not.toBe("foreign");
			expect(input.settings.selectedMcpConfigIds ?? []).not.toContain(
				"foreign",
			);
		}
	});
});

it("saves document chat undo after a completed settings write", async () => {
	const props: Partial<React.ComponentProps<typeof FabricDirectChat>> = {
		documentChatId: "doc-A",
	};
	const detail = { ...convOld, metadata: { documentChatId: "doc-A" } };
	const { ui } = harness(props);
	const view = render(ui("conv_old", detail));
	await act(async () => {});
	props.documentChatId = "doc-B";
	view.rerender(ui("conv_old", detail));
	await waitFor(() =>
		expect(updateSettingsMock).toHaveBeenCalledWith(
			expect.objectContaining({
				conversationId: "conv_old",
				settings: {
					documentChatId: "doc-B",
					instanceId: null,
					selectedMcpConfigIds: null,
				},
			}),
		),
	);
	await act(async () => {});
	updateSettingsMock.mockClear();
	props.documentChatId = "doc-A";
	view.rerender(ui("conv_old", detail));
	await waitFor(() =>
		expect(updateSettingsMock).toHaveBeenCalledWith(
			expect.objectContaining({
				conversationId: "conv_old",
				settings: {
					documentChatId: "doc-A",
					instanceId: null,
					selectedMcpConfigIds: null,
				},
			}),
		),
	);
});

it("does not send without a failed Direct attachment", async () => {
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	createUploadMock
		.mockReset()
		.mockRejectedValueOnce(new Error("storage offline"));
	const { ui } = harness();
	const view = render(ui("conv_old", convOld));
	await waitFor(() =>
		expect(view.container.textContent).toContain("second answer"),
	);
	await act(async () =>
		fireEvent.change(
			view.container.querySelector(
				'input[type="file"]',
			) as HTMLInputElement,
			{
				target: {
					files: [
						new File(["image"], "example.png", {
							type: "image/png",
						}),
					],
				},
			},
		),
	);
	await act(async () =>
		fireEvent.click(
			view.getByRole("button", { name: "send", exact: true }),
		),
	);
	expect(createUploadMock).toHaveBeenCalledTimes(1);
	expect(streamBodies).toHaveLength(0);
	expect(view.getByTestId("send-preparation-status")).toBeEmptyDOMElement();
});

it("shows preparation and uploads Direct attachments together in one chat", async () => {
	let next = 0;
	createUploadMock.mockReset().mockImplementation(async () => {
		const id = ++next;
		return {
			documentId: `example-document-${id}`,
			chatId: "example-chat",
			signedUploadUrl: `https://example.com/upload/${id}`,
		};
	});
	const releases: Array<() => void> = [];
	const previousFetch = vi.mocked(global.fetch).getMockImplementation();
	if (!previousFetch) {
		throw new Error("Expected the stream fetch fixture");
	}
	vi.spyOn(global, "fetch").mockImplementation((input, init) =>
		String(input).startsWith("https://example.com/upload/")
			? new Promise<Response>((resolve) => {
					releases.push(() => resolve({ ok: true } as Response));
				})
			: previousFetch(input, init),
	);
	const { ui } = harness();
	const view = render(ui("conv_old", convOld));
	await waitFor(() =>
		expect(view.container.textContent).toContain("second answer"),
	);
	const live = view.getByTestId("send-preparation-status");
	expect(live).toBeEmptyDOMElement();
	await act(async () =>
		fireEvent.change(
			view.container.querySelector(
				'input[type="file"]',
			) as HTMLInputElement,
			{
				target: {
					files: ["a.png", "b.png", "c.png"].map(
						(name) =>
							new File(["image"], name, { type: "image/png" }),
					),
				},
			},
		),
	);
	fireEvent.click(view.getByRole("button", { name: "send", exact: true }));
	await waitFor(() => expect(releases).toHaveLength(3));
	await act(async () =>
		fireEvent.click(
			view.getByRole("button", { name: "send", exact: true }),
		),
	);
	expect(streamBodies).toHaveLength(0);
	expect(createUploadMock).toHaveBeenCalledTimes(3);
	expect(view.getByTestId("send-preparation-status")).toHaveTextContent(
		"Preparing message",
	);
	expect(view.getByTestId("send-preparation-status")).toBe(live);
	expect(
		view
			.getByText("second answer")
			.compareDocumentPosition(view.getByText("third question")) &
			Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy();
	expect(view.getByText("third question")).toBeVisible();
	expect(createUploadMock.mock.calls.map(([input]) => input.chatId)).toEqual([
		undefined,
		"example-chat",
		"example-chat",
	]);
	await act(async () => {
		releases[2]();
		releases[0]();
		releases[1]();
	});
	await waitFor(() =>
		expect(view.container.textContent).toContain("third answer"),
	);
	expect(view.queryByTestId("send-preparation-status")).toBeEmptyDOMElement();
	expect(view.getAllByText("third question")).toHaveLength(1);
	expect(streamBodies[0].attachedDocumentIds).toEqual([
		"example-document-1",
		"example-document-2",
		"example-document-3",
	]);
});

it("shows a text-only question before Direct begins the turn", async () => {
	const { ui } = harness();
	const view = render(ui("conv_old", convOld));
	await waitFor(() =>
		expect(view.container.textContent).toContain("second answer"),
	);
	fireEvent.click(view.getByRole("button", { name: "send", exact: true }));
	expect(view.getByTestId("send-preparation-status")).toHaveTextContent(
		"Preparing message",
	);
	expect(view.getByText("third question")).toBeVisible();
	await waitFor(() =>
		expect(view.container.textContent).toContain("third answer"),
	);
	expect(view.queryByTestId("send-preparation-status")).toBeEmptyDOMElement();
	expect(view.getAllByText("third question")).toHaveLength(1);
});

it("shows one model picker without a spare Options row before the first message and keeps it in a thread", async () => {
	const { ui } = harness({ showAgentPicker: true, showToolPicker: false });
	const view = render(ui(null, null));
	const button = { name: "choose plan model" };
	const picker = await view.findByRole("button", button);
	expect(picker.closest(".stella-greeting")).toContainElement(
		view.getByRole("heading", { level: 1 }),
	);
	expect(view.queryByTestId("welcome-picker")).toBeNull();
	view.rerender(ui("conv_old", convOld));
	await waitFor(() =>
		expect(view.container.textContent).toContain("second answer"),
	);
	expect(view.getByTestId("welcome-picker")).toContainElement(
		view.getByRole("button", button),
	);
	expect(view.getAllByRole("button", button)).toHaveLength(1);
});
