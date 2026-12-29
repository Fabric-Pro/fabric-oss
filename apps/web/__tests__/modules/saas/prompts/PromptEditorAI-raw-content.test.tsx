import { PromptCreator } from "@saas/prompts/components/PromptCreator";
import { findPromptStarter } from "@saas/prompts/lib/prompt-starters";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
/**
 * The prompt editor opens in its raw view, where the textarea is the
 * content. The hidden rich editor, when it holds text of its own, re-applies
 * it on a format change, and those updates used to replace the content to
 * save: the raw edits were lost and the older body was saved while the
 * textarea still showed the new one.
 *
 * TipTap and the Radix select are real; only CopilotKit and the toolbar are
 * stubbed.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@copilotkit/react-core", () => ({
	CopilotKit: ({ children }: { children: ReactNode }) => <>{children}</>,
	useCopilotChat: () => ({ isLoading: false }),
	useCopilotReadable: () => undefined,
	useCopilotAction: () => undefined,
}));
vi.mock("@copilotkit/react-ui", () => ({
	CopilotSidebar: () => null,
}));
vi.mock("@copilotkit/react-ui/styles.css", () => ({}));
vi.mock("@saas/shared/components/copilot/CopilotChatSessionProvider", () => ({
	CopilotChatSessionProvider: ({ children }: { children: ReactNode }) => (
		<>{children}</>
	),
}));
vi.mock("@saas/shared/components/copilot/use-copilot-error-handler", () => ({
	useCopilotErrorHandler: () => () => undefined,
}));
vi.mock("@saas/shared/components/copilot/CopilotAssistantMessage", () => ({
	CopilotAssistantMessageForPromptEnhancer: () => null,
}));
vi.mock("@saas/projects/components/EditorToolbar", () => ({
	EditorToolbar: () => null,
}));

import { PromptEditorAI } from "@saas/prompts/components/PromptEditorAI";

const BODY =
	"You are a careful reviewer.\n\nCheck every claim against the sources.";

function renderEditor(initialContent?: string) {
	const onSave = vi.fn();
	render(
		<PromptEditorAI
			onSave={onSave}
			onCancel={() => undefined}
			organizationId="org-1"
			initialData={
				initialContent === undefined
					? undefined
					: {
							name: "Reviewer",
							scope: "ORG",
							format: "PLAIN_TEXT",
							tags: [],
							isPublic: false,
							content: initialContent,
						}
			}
		/>,
	);
	return onSave;
}

describe("PromptEditorAI — raw view content", () => {
	it("saves the raw edits, not the rich editor's older text, after the format changes", async () => {
		const user = userEvent.setup();
		const onSave = renderEditor("An older body.");

		const textarea = screen.getByPlaceholderText(
			"Enter your plain text prompt here...",
		);
		await user.clear(textarea);
		await user.click(textarea);
		await user.paste(BODY);
		await user.click(screen.getByRole("combobox", { name: /format/i }));
		await user.click(
			await screen.findByRole("option", { name: "Markdown" }),
		);

		// The textarea still shows the edit.
		expect(
			screen.getByPlaceholderText("Enter your markdown prompt here..."),
		).toHaveValue(BODY);

		await user.click(screen.getByRole("button", { name: /save prompt/i }));

		expect(onSave).toHaveBeenCalledWith(
			expect.objectContaining({ content: BODY, format: "MARKDOWN" }),
		);
	});

	it("saves text pasted into a new prompt", async () => {
		const user = userEvent.setup();
		const onSave = renderEditor();

		await user.type(
			screen.getByPlaceholderText("Enter prompt name"),
			"Reviewer",
		);
		await user.click(
			screen.getByPlaceholderText("Enter your plain text prompt here..."),
		);
		await user.paste(BODY);
		await user.click(screen.getByRole("button", { name: /save prompt/i }));

		expect(onSave).toHaveBeenCalledWith(
			expect.objectContaining({ name: "Reviewer", content: BODY }),
		);
	});

	it("still saves no content for an empty prompt", async () => {
		const user = userEvent.setup();
		const onSave = renderEditor();

		await user.type(
			screen.getByPlaceholderText("Enter prompt name"),
			"Draft",
		);
		await user.click(screen.getByRole("button", { name: /save prompt/i }));

		expect(onSave).toHaveBeenCalledWith(
			expect.objectContaining({ name: "Draft", content: undefined }),
		);
	});
});

const { getById, create, route } = vi.hoisted(() => ({
	getById: vi.fn(),
	create: vi.fn(),
	route: { search: "" },
}));
vi.mock("next/navigation", () => ({
	useRouter: () => ({ push: vi.fn() }),
	useSearchParams: () => new URLSearchParams(route.search),
}));
vi.mock("@saas/auth/hooks/use-session", () => ({
	useSession: () => ({ user: { role: "member" } }),
}));
vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({
		basePath: "/app/team",
		isOrganizationAdmin: false,
	}),
}));
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: { prompts: { create } },
}));
vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		prompts: {
			list: { key: () => ["prompts"] },
			get: {
				byId: {
					queryOptions: ({ input }: { input: unknown }) => ({
						queryKey: ["get", input],
						queryFn: () => getById(input),
					}),
				},
			},
		},
	},
}));
function renderCreator(search: string) {
	route.search = search;
	render(
		<QueryClientProvider client={new QueryClient()}>
			<PromptCreator organizationId="team" />
		</QueryClientProvider>,
	);
}

it("customizes a starter as a private draft without fetching system rules", async () => {
	const user = userEvent.setup();
	create.mockResolvedValue({ prompt: { id: "new" } });
	renderCreator("starter=tutor");
	expect(screen.getByLabelText("Prompt instructions")).toHaveValue(
		findPromptStarter("tutor")?.content,
	);
	expect(getById).not.toHaveBeenCalled();
	expect(create).not.toHaveBeenCalled();
	await user.click(screen.getByRole("button", { name: /save prompt/i }));
	expect(create).toHaveBeenCalledWith(
		expect.objectContaining({
			name: "Socratic tutor",
			initialContent: findPromptStarter("tutor")?.content,
			scope: "USER",
			organizationId: "team",
			isPublic: false,
		}),
	);
});

it("uses the latest accessible version for a copy without copying its publication settings", async () => {
	getById.mockResolvedValue({
		name: "Shared",
		scope: "SYSTEM",
		isPublic: true,
		versions: [{ content: BODY }, { content: "old" }],
	});
	renderCreator("duplicateFrom=example");
	expect(await screen.findByLabelText("Prompt instructions")).toHaveValue(
		BODY,
	);
	expect(screen.getByDisplayValue("Copy of Shared")).toBeVisible();
	expect(getById).toHaveBeenCalledWith({
		id: "example",
		organizationId: "team",
	});
	expect(screen.getByRole("combobox", { name: /scope/i })).toHaveTextContent(
		"My prompts",
	);
});
it("avoids a blank editor for an unavailable source", async () => {
	getById.mockResolvedValue(null);
	renderCreator("duplicateFrom=missing");
	expect(await screen.findByRole("alert")).toHaveTextContent("unavailable");
	expect(screen.queryByLabelText("Prompt instructions")).toBeNull();
});
