/**
 * Fizzy #2249: a `get.byId` failure of any kind used to render the same
 * "Prompt not found" copy as an absent prompt — no retry for a transport/5xx
 * failure that has nothing to do with the prompt being gone.
 *
 * Run with:
 *   pnpm --filter web test __tests__/modules/saas/prompts/PromptEnhancePage.test.tsx
 */

import { ORPCError } from "@orpc/client";
import { PromptEnhancePage } from "@saas/prompts/components/PromptEnhancePage";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
	getById,
	setIsFullscreen,
	listForPrompt,
	confirmMock,
	fullscreenState,
} = vi.hoisted(() => ({
	getById: vi.fn(),
	setIsFullscreen: vi.fn(),
	listForPrompt: vi.fn(),
	confirmMock: vi.fn(),
	fullscreenState: { isRailExpanded: false },
}));

vi.mock("@saas/shared/contexts/FullscreenContext", () => ({
	useFullscreen: () => ({
		isFullscreen: false,
		setIsFullscreen,
		isRailExpanded: fullscreenState.isRailExpanded,
	}),
}));

vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		prompts: {
			get: {
				byId: {
					queryOptions: ({ input }: { input: unknown }) => ({
						queryKey: ["prompts.get.byId", input],
						queryFn: () => getById(input),
					}),
					queryKey: ({ input }: { input: unknown }) => [
						"prompts.get.byId",
						input,
					],
				},
			},
		},
	},
}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		prompts: {
			version: { create: vi.fn() },
			bindings: {
				listForPrompt: (input: unknown) => listForPrompt(input),
			},
		},
	},
}));

vi.mock("@saas/shared/components/ConfirmationAlertProvider", () => ({
	useConfirmationAlert: () => ({ confirm: confirmMock }),
}));

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({
		organizationId: null,
		basePath: "/app",
	}),
}));

vi.mock("next/navigation", () => ({
	useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("sonner", () => ({
	toast: { success: vi.fn(), error: vi.fn() },
}));

// None of these mount on the error/not-found branches under test, but their
// real modules pull in CopilotKit's own CSS and a streamdown/katex chain that
// vitest's jsdom environment cannot load — stubbed rather than exercised.
vi.mock("@copilotkit/react-core", () => ({
	CopilotKit: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@copilotkit/react-ui/styles.css", () => ({}));
vi.mock("@saas/shared/components/copilot/CopilotChatSessionProvider", () => ({
	CopilotChatSessionProvider: ({ children }: { children: React.ReactNode }) =>
		children,
}));
vi.mock("@saas/prompts/components/PromptContentEnhancer", () => ({
	PromptContentEnhancer: ({
		onSave,
	}: {
		onSave: (content: string) => void;
	}) => (
		<button type="button" onClick={() => onSave("Changed body")}>
			Save enhanced body
		</button>
	),
}));

function wrap(ui: React.ReactElement) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return render(
		<QueryClientProvider client={client}>{ui}</QueryClientProvider>,
	);
}

describe("PromptEnhancePage — load failure vs not found", () => {
	beforeEach(() => {
		getById.mockReset();
	});

	it("says the prompt does not exist or is inaccessible on NOT_FOUND, with no alert or retry", async () => {
		getById.mockRejectedValue(new ORPCError("NOT_FOUND"));

		wrap(<PromptEnhancePage promptId="p-1" />);

		await screen.findByText(
			/does not exist, or you do not have access to it/i,
		);
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Try again" }),
		).not.toBeInTheDocument();
	});

	it("shows a retry alert for a transport/500 failure, not a not-found dead end", async () => {
		getById.mockRejectedValue(new Error("upstream 500"));

		wrap(<PromptEnhancePage promptId="p-1" />);

		const alert = await screen.findByRole("alert");
		expect(alert).toHaveTextContent("Could not load this prompt.");
		expect(alert).not.toHaveTextContent("upstream 500");
		expect(
			screen.queryByText(/does not exist, or you do not have access/i),
		).not.toBeInTheDocument();
	});

	it("retries the read when Try again is clicked", async () => {
		// Second call also fails (this time NOT_FOUND), so the assertion stays
		// inside the two error branches under test rather than depending on
		// the CopilotKit-wrapped success view, which is out of scope here.
		getById
			.mockRejectedValueOnce(new Error("upstream 500"))
			.mockRejectedValueOnce(new ORPCError("NOT_FOUND"));
		const user = userEvent.setup();

		wrap(<PromptEnhancePage promptId="p-1" />);

		const alert = await screen.findByRole("alert");
		await user.click(
			within(alert).getByRole("button", { name: "Try again" }),
		);

		await screen.findByText(
			/does not exist, or you do not have access to it/i,
		);
		expect(getById).toHaveBeenCalledTimes(2);
	});
});

// Fizzy #2250: the page painted `fixed inset-0` over the whole viewport, under
// the expanded app sidebar on the left and the docked assistant panel on the
// right, so the editor's title and inline error were cut off. It now follows
// the full-bleed CopilotSidebar host pattern the document and story editors
// use (docs/solutions/ui-bugs/copilotkit-sidebar-editor-overlap.md).
describe("PromptEnhancePage — full-bleed CopilotSidebar host", () => {
	beforeEach(() => {
		getById.mockReset();
		setIsFullscreen.mockReset();
	});

	it("collapses the app sidebar while mounted and restores it on leave", async () => {
		getById.mockResolvedValue({
			id: "p-1",
			name: "Meeting summary",
			format: "PLAIN_TEXT",
			tags: [],
			versions: [{ content: "Summarise the notes." }],
		});

		const { unmount } = wrap(<PromptEnhancePage promptId="p-1" />);
		await screen.findByText("Enhance Content");

		expect(setIsFullscreen).toHaveBeenCalledWith(true);
		unmount();
		expect(setIsFullscreen).toHaveBeenLastCalledWith(false);
	});

	it.each([
		[false, "md:left-[72px]"],
		[true, "md:left-[232px]"],
	])(
		"starts its fixed chrome at the rail edge (rail expanded: %s)",
		async (isRailExpanded, leftClass) => {
			fullscreenState.isRailExpanded = isRailExpanded;
			getById.mockResolvedValue({
				id: "p-1",
				name: "Meeting summary",
				format: "PLAIN_TEXT",
				tags: [],
				versions: [{ content: "Summarise the notes." }],
			});

			try {
				const { container } = wrap(
					<PromptEnhancePage promptId="p-1" />,
				);
				await screen.findByText("Enhance Content");

				const shell = container.querySelector("div.fixed");
				expect(shell?.className).toContain(leftClass);
				expect(shell?.className).not.toContain("inset-0");
				expect(shell?.className).toContain("transition-[left,right]");
			} finally {
				fullscreenState.isRailExpanded = false;
			}
		},
	);
});

describe("PromptEnhancePage — shared-content save warning", () => {
	beforeEach(() => {
		getById.mockReset();
		getById.mockResolvedValue({
			id: "p-1",
			name: "Meeting summary",
			format: "PLAIN_TEXT",
			tags: [],
			versions: [{ content: "Original body" }],
		});
		listForPrompt.mockReset();
		listForPrompt.mockResolvedValue({
			actions: [
				{ targetKey: "specs", documentType: "PRD", storyKind: null },
				{
					targetKey: "architecture",
					documentType: "ARCHITECTURE",
					storyKind: null,
				},
			],
		});
		confirmMock.mockReset();
	});

	it("checks current bindings before saving enhanced content", async () => {
		// Arrange
		const user = userEvent.setup();
		wrap(<PromptEnhancePage promptId="p-1" />);
		const save = await screen.findByRole("button", {
			name: "Save enhanced body",
		});

		// Act
		await user.click(save);

		// Assert
		expect(listForPrompt).toHaveBeenCalledWith({
			promptId: "p-1",
			organizationId: null,
		});
		expect(confirmMock).toHaveBeenCalledWith(
			expect.objectContaining({
				title: "This prompt is used by several actions",
			}),
		);
	});

	it("asks before saving when the fresh bindings read fails", async () => {
		// Arrange
		listForPrompt.mockRejectedValue(new Error("network error"));
		const user = userEvent.setup();
		wrap(<PromptEnhancePage promptId="p-1" />);
		const save = await screen.findByRole("button", {
			name: "Save enhanced body",
		});

		// Act
		await user.click(save);

		// Assert
		expect(confirmMock).toHaveBeenCalledWith(
			expect.objectContaining({
				title: "Could not check which actions use this prompt",
			}),
		);
	});
});
