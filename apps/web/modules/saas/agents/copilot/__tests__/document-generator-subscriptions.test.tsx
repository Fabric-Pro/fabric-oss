import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	act,
	fireEvent,
	screen,
	render as testingRender,
} from "@testing-library/react";
import type { ReactElement } from "react";
import * as React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	action: null as null | {
		renderAndWaitForResponse: (props: unknown) => ReactElement<{
			onConfirm: () => boolean;
			onReject: () => boolean;
		}>;
	},
	confirmDraft: vi.fn(),
	loading: false,
	extract: vi.fn(),
	setState: vi.fn(),
	ordinarySend: vi.fn(),
	renderSidebar: false,
	selectProjects: vi.fn<(projects: { id: string; name: string }[]) => void>(),
}));
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: { ai: { feedback: { confirmDraft: mocks.confirmDraft } } },
}));
vi.mock("@copilotkit/react-core", () => ({
	useCoAgent: () => {
		const [, refresh] = React.useReducer((n: number) => n + 1, 0);
		React.useEffect(() => {
			const sub = fake.agent.subscribe({ onStateChanged: refresh });
			return () => sub.unsubscribe();
		}, []);
		return { state: fake.agent.state, setState: fake.agent.setState };
	},
	useCopilotAction: (action: { name: string }) => {
		if (action.name === "confirm_changes") {
			mocks.action = action as typeof mocks.action;
		}
	},
	useCopilotChat: () => ({ isLoading: mocks.loading }),
	useCopilotChatInternal: () => ({ messages: [], setMessages: vi.fn() }),
	useCopilotReadable: () => {
		fake.renders++;
	},
}));
vi.mock("@copilotkit/react-ui", () => ({
	CopilotSidebar: ({
		Input,
		Messages,
	}: {
		Input: React.ComponentType<{ inProgress: boolean; onSend: () => void }>;
		Messages?: React.ComponentType;
	}) =>
		mocks.renderSidebar ? (
			<>
				<Input inProgress={false} onSend={mocks.ordinarySend} />
				{Messages && <Messages />}
			</>
		) : null,
}));
vi.mock("@saas/auth/lib/session-context", async () => {
	const { createContext } = await import("react");
	return { SessionContext: createContext({ user: { id: "example-user" } }) };
});
vi.mock(
	"@saas/agents/components/FabricChat/CrossProjectDraft",
	async (importOriginal) => {
		const actual =
			await importOriginal<
				typeof import("@saas/agents/components/FabricChat/CrossProjectDraft")
			>();
		return {
			...actual,
			useCrossProjectDraftSession: (
				...args: Parameters<typeof actual.useCrossProjectDraftSession>
			) => {
				const session = actual.useCrossProjectDraftSession(...args);
				mocks.selectProjects.mockImplementation(session.select);
				return session;
			},
		};
	},
);
vi.mock("@saas/agents/components/FabricChat/shared/ChatInput", () => ({
	ChatInput: ({
		value,
		onChange,
		onSend,
	}: {
		value: string;
		onChange: (value: string) => void;
		onSend: () => void;
	}) => (
		<>
			<input
				aria-label="Draft prompt"
				value={value}
				onChange={(event) => onChange(event.target.value)}
			/>
			<button type="button" onClick={onSend}>
				Send draft
			</button>
		</>
	),
}));
vi.mock("@tiptap/react", () => ({
	useEditor: () => editor,
	EditorContent: () => null,
}));
vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({ organizationId: "example-org" }),
}));
vi.mock("@saas/projects/lib/editor-markdown-save", () => ({
	getEditorMarkdownForSave: mocks.extract,
}));
vi.mock("@saas/projects/lib/tiptap-extensions-advanced", () => ({
	advancedExtensions: [],
}));
vi.mock("@saas/projects/components/SlashCommands", () => ({
	SlashCommandsExtension: {},
}));
vi.mock("@saas/agents/components/DocumentGeneratorChatHeader", () => ({
	createDocumentGeneratorChatHeader: () => () => null,
}));
vi.mock("@saas/agents/components/DocumentGeneratorHistoryDrawer", () => ({
	DocumentGeneratorHistoryDrawer: () => null,
}));
vi.mock("@saas/shared/components/copilot/CopilotSidebarInput", () => ({
	createCopilotSidebarInput: () =>
		function OrdinaryInput({ onSend }: { onSend: () => void }) {
			return (
				<button type="button" onClick={onSend}>
					Send editor request
				</button>
			);
		},
}));
vi.mock("@saas/shared/components/copilot/CopilotAssistantMessage", () => ({
	CopilotAssistantMessageForDocumentGenerator: () => null,
	CopilotAssistantMessageForPromptEnhancer: () => null,
}));
vi.mock("@saas/shared/components/copilot/useClarifyingQuestions", () => ({
	useClarifyingQuestions: vi.fn(),
}));
vi.mock("@saas/shared/components/copilot/use-agent-state-reseed", () => ({
	useReseedAgentStateOnRunStart: vi.fn(),
}));

import { DocumentGeneratorEditor } from "../../components/DocumentGeneratorEditor";

const fake = vi.hoisted(() => {
	const listeners = new Set<Record<string, (args: any) => void>>();
	const agent = {
		state: {} as Record<string, unknown>,
		subscribe: (subscriber: any) => {
			listeners.add(subscriber);
			return { unsubscribe: () => listeners.delete(subscriber) };
		},
		setState: (state: any) => {
			agent.state = structuredClone(state);
			for (const s of listeners) {
				s.onStateChanged?.({ state });
			}
		},
	};
	const runtimeListeners = new Set<Record<string, (args: any) => void>>();
	const runtime = {
		agents: { "example-agent": agent },
		subscribe: (subscriber: any) => {
			runtimeListeners.add(subscriber);
			return { unsubscribe: () => runtimeListeners.delete(subscriber) };
		},
	};
	return { agent, listeners, runtime, runtimeListeners, renders: 0 };
});
vi.mock("@copilotkit/react-core/v2", () => ({
	useAgent: vi.fn(() => ({ agent: fake.agent })),
	useCopilotKit: () => ({ copilotkit: fake.runtime }),
}));
vi.mock("@copilotkit/react-core/v2/context", () => ({
	useCopilotKit: () => ({ copilotkit: fake.runtime }),
}));

const editor = {
	commands: { setContent: vi.fn() },
	setEditable: vi.fn(),
	state: { doc: {} },
};
vi.mock("@saas/projects/lib/diff-utils", () => ({
	fromMarkdown: (text: string) => text,
	resetScrollTracking: vi.fn(),
	diffPartialText: (_before: string, after: string) => after,
	focusOnLastDiff: vi.fn(),
	focusOnAnchor: vi.fn(),
	repairMarkdownDocument: (text: string) => text,
}));
const emptyMessages: unknown[] = [];
vi.mock("@saas/shared/components/copilot/CopilotChatSessionProvider", () => ({
	useCopilotChatSessionActions: () => ({ setMessages: mocks.setState }),
	useCopilotChatSessionSelector: (select: any) =>
		select({ isLoading: mocks.loading, messages: emptyMessages }),
}));
beforeEach(() => {
	emptyMessages.length = 0;
	fake.listeners.clear();
	fake.runtimeListeners.clear();
	fake.agent.state = {};
	fake.renders = 0;
	mocks.loading = true;
	mocks.renderSidebar = false;
	mocks.ordinarySend.mockClear();
	mocks.setState.mockClear();
	mocks.extract.mockReturnValue("");
	editor.commands.setContent.mockReset();
});
afterEach(() => vi.unstubAllGlobals());
it("ignores unrelated agent updates but applies document updates for a custom agent", () => {
	render(<DocumentGeneratorEditor agentId="example-agent" />);
	const before = fake.renders;
	act(() =>
		fake.agent.setState({
			...fake.agent.state,
			reasoningByTurn: { 1: { text: "Thinking" } },
		}),
	);
	expect(fake.renders).toBe(before);
	act(() =>
		fake.agent.setState({
			...fake.agent.state,
			document: "Generated content",
		}),
	);
	expect(fake.renders).toBeGreaterThan(before);
	expect(editor.commands.setContent).toHaveBeenCalledWith(
		"Generated content",
	);
});

it("seeds an empty custom-agent run with document and attachment context", () => {
	render(<DocumentGeneratorEditor agentId="example-agent" />);
	act(() => {
		fake.agent.state = {};
		for (const subscriber of fake.listeners) {
			subscriber.onRunInitialized?.({ state: {} });
		}
	});
	expect(fake.agent.state).toEqual(
		expect.objectContaining({
			document: "",
			documentType: "general",
			ragContexts: [],
			reasoningByTurn: {},
		}),
	);
});

it("uses the assistant sidebar for attributed drafts without sending to the editor agent", async () => {
	mocks.loading = false;
	mocks.renderSidebar = true;
	const fetchDraft = vi.fn().mockResolvedValue(
		Response.json({
			text: "Read-only draft",
			sources: [
				{
					projectId: "project-a",
					projectName: "Alpha",
					status: "available",
				},
			],
		}),
	);
	vi.stubGlobal("fetch", fetchDraft);
	render(<DocumentGeneratorEditor agentId="example-agent" />);
	expect(
		screen.getByRole("button", { name: "Send editor request" }),
	).toBeTruthy();

	act(() =>
		mocks.selectProjects([
			{ id: "project-a", name: "Alpha" },
			{ id: "project-b", name: "Beta" },
		]),
	);
	expect(
		screen.queryByRole("button", { name: "Send editor request" }),
	).toBeNull();
	fireEvent.change(screen.getByRole("textbox", { name: "Draft prompt" }), {
		target: { value: "Compare these projects" },
	});
	fireEvent.click(screen.getByRole("button", { name: "Send draft" }));

	await screen.findByText("Read-only draft");
	expect(screen.getByText("Alpha · Context included")).toBeTruthy();
	expect(mocks.ordinarySend).not.toHaveBeenCalled();
	expect(mocks.setState).not.toHaveBeenCalled();
	expect(editor.commands.setContent).not.toHaveBeenCalled();

	fireEvent.click(
		screen.getByRole("button", { name: "Clear multi-project context" }),
	);
	fireEvent.click(
		screen.getByRole("button", { name: "Send editor request" }),
	);
	expect(mocks.ordinarySend).toHaveBeenCalledOnce();
	expect(fetchDraft).toHaveBeenCalledOnce();
	expect(screen.queryByText("Read-only draft")).toBeNull();
});

function render(ui: ReactElement) {
	const client = new QueryClient();
	return testingRender(ui, {
		wrapper: ({ children }) => (
			<QueryClientProvider client={client}>
				{children}
			</QueryClientProvider>
		),
	});
}

it("refuses an empty confirmation against an existing draft", () => {
	mocks.loading = false;
	mocks.extract.mockReturnValue("Keep this draft");
	const view = render(<DocumentGeneratorEditor />);
	mocks.loading = true;
	view.rerender(<DocumentGeneratorEditor />);
	editor.commands.setContent.mockClear();
	mocks.extract.mockReturnValue("");
	const card = mocks.action?.renderAndWaitForResponse({
		args: {},
		respond: vi.fn(),
		status: "executing",
	});
	if (!card) {
		throw new Error("Missing confirmation");
	}
	expect(card.props.onConfirm()).toBe(false);
	expect(editor.commands.setContent).not.toHaveBeenCalled();
	mocks.loading = false;
	view.rerender(<DocumentGeneratorEditor />);
	expect(fake.agent.state.document).toBe("Keep this draft");
	editor.state.doc = {};
	view.rerender(<DocumentGeneratorEditor />);
	expect(fake.agent.state.document).toBe("");
});

it.each(["confirm-button", "reject-button", "failed"])(
	"preserves the draft through the review and acknowledgment for %s",
	async (button) => {
		mocks.loading = false;
		const original = "Original draft";
		const proposal = "Proposed draft";
		let text = original;
		mocks.extract.mockImplementation(() => text);
		editor.commands.setContent.mockImplementation((next: string) => {
			editor.state.doc = {};
			text = next;
			return true;
		});
		const view = render(
			<DocumentGeneratorEditor agentId="example-agent" />,
		);
		mocks.loading = true;
		view.rerender(<DocumentGeneratorEditor agentId="example-agent" />);
		act(() =>
			fake.agent.setState({ ...fake.agent.state, document: proposal }),
		);
		expect(text).toBe(proposal);
		emptyMessages.push({
			role: "assistant",
			toolCalls: [
				{ id: "review", function: { name: "confirm_changes" } },
			],
		});
		mocks.loading = false;
		view.rerender(<DocumentGeneratorEditor agentId="example-agent" />);
		expect(editor.setEditable).toHaveBeenLastCalledWith(false);
		const respond = vi.fn();
		const card = mocks.action?.renderAndWaitForResponse({
			args: {},
			respond,
			status: "executing",
		});
		if (!card) {
			throw new Error("Missing review");
		}
		render(card);
		if (button === "failed") {
			editor.commands.setContent.mockImplementation(() => {
				throw new Error("Editor write failed");
			});
		}
		await act(async () => {
			fireEvent.click(
				screen.getByTestId(
					button === "failed" ? "confirm-button" : button,
				),
			);
		});
		const accepted = button === "confirm-button";
		expect(respond).toHaveBeenCalledExactlyOnceWith({ accepted });
		if (button !== "failed") {
			expect(screen.getByTestId("status-display")).toHaveTextContent(
				accepted ? "Changes accepted" : "Changes rejected",
			);
			expect(text).toBe(accepted ? proposal : original);
			expect(fake.agent.state.document).toBe(text);
		} else {
			expect(screen.getByRole("alert")).toBeVisible();
		}
		editor.commands.setContent.mockClear();
		emptyMessages.push({ role: "tool", toolCallId: "review" });
		mocks.loading = true;
		act(() => {
			for (const listener of fake.listeners) {
				listener.onRunStartedEvent?.({});
			}
		});
		view.rerender(<DocumentGeneratorEditor agentId="example-agent" />);
		mocks.loading = false;
		act(() => {
			for (const listener of fake.listeners) {
				listener.onRunFinishedEvent?.({ outcome: "success" });
			}
		});
		view.rerender(<DocumentGeneratorEditor agentId="example-agent" />);
		expect(editor.commands.setContent).not.toHaveBeenCalled();
		expect(editor.setEditable).toHaveBeenLastCalledWith(true);
		text = "Edited by hand";
		editor.state.doc = {};
		view.rerender(<DocumentGeneratorEditor agentId="example-agent" />);
		expect(fake.agent.state.document).toBe(text);
	},
);
