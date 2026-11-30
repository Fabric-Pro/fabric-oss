/**
 * MyOverridesList (Fizzy #2068 F8): rows render with their action label and a
 * hand-back action that clears through the bind API; the empty state points at
 * the catalog.
 *
 * Run with:
 *   pnpm --filter web test __tests__/modules/saas/prompts/MyOverridesList.test.tsx
 */

import { MyOverridesList } from "@saas/prompts/components/MyOverridesList";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The prompt actions offered depend on the Proposal artifact gate (Fizzy
// #2946), read through `useFeatureFlag`, which throws without a provider.
const { flags, organization } = vi.hoisted(() => ({
	flags: { proposalArtifact: false },
	organization: {
		organizationId: "org-acme",
		organizationName: "Acme",
		userRole: "member",
		isOrganizationAdmin: true,
		loaded: true,
		isResolvingOrganization: false,
	},
}));
vi.mock("@saas/shared/components/FeatureFlagProvider", () => ({
	useFeatureFlag: (key: string) =>
		key === "PROPOSAL_ARTIFACT" ? flags.proposalArtifact : false,
}));

const listMineMock = vi.fn();
const clearMock = vi.fn();
const clearAllMock = vi.fn();
const confirmMock = vi.fn();

vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		prompts: {
			list: { key: () => ["prompts", "list"] },
			bindings: {
				listMine: {
					queryOptions: () => ({
						queryKey: ["prompts", "bindings", "listMine"],
						queryFn: () => listMineMock(),
					}),
				},
			},
		},
	},
}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		prompts: {
			bindings: {
				clear: (...args: unknown[]) => clearMock(...args),
				clearAll: (...args: unknown[]) => clearAllMock(...args),
			},
		},
	},
}));

vi.mock("@saas/shared/components/ConfirmationAlertProvider", () => ({
	useConfirmationAlert: () => ({ confirm: confirmMock }),
}));

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => organization,
}));

vi.mock("next/link", () => ({
	default: ({
		href,
		children,
	}: {
		href: string;
		children: React.ReactNode;
	}) => <a href={href}>{children}</a>,
}));

vi.mock("sonner", () => ({
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const ROW = {
	targetKey: "test_case_drafter",
	documentType: "GENERAL",
	storyKind: null,
	actionLabel: "Test Case Drafter — General",
	promptId: "p-1",
	promptName: "My drafter",
	promptVersionId: "pv-1",
	updatedAt: "2026-08-24T00:00:00.000Z",
};

function renderList() {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return render(
		<QueryClientProvider client={client}>
			<MyOverridesList basePath="/app/acme" />
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	listMineMock.mockReset();
	clearMock.mockReset().mockResolvedValue({});
	clearAllMock.mockReset().mockResolvedValue({
		personalCleared: 1,
		organizationCleared: 0,
	});
	organization.userRole = "member";
	// `confirm` is callback-based and returns void: it never resolves to a
	// boolean. Confirming means the provider invoking `onConfirm`.
	confirmMock
		.mockReset()
		.mockImplementation((options: { onConfirm: () => void }) =>
			options.onConfirm(),
		);
});

describe("MyOverridesList", () => {
	it("renders each override with its action label, prompt link, and hand-back", async () => {
		listMineMock.mockResolvedValue([ROW]);

		renderList();

		expect(
			await screen.findByText("Test Case Drafter — General"),
		).toBeInTheDocument();
		const link = screen.getByRole("link", { name: "My drafter" });
		expect(link).toHaveAttribute("href", "/app/acme/prompts/p-1");
		expect(
			screen.getByRole("button", { name: "Hand back" }),
		).toBeInTheDocument();
	});

	it("hands a override back through the bind clear API after confirm", async () => {
		listMineMock.mockResolvedValue([ROW]);
		renderList();
		await screen.findByText("Test Case Drafter — General");

		await userEvent.click(
			screen.getByRole("button", { name: "Hand back" }),
		);

		await waitFor(() => {
			expect(clearMock).toHaveBeenCalledWith({
				targetType: "AGENT",
				targetKey: "test_case_drafter",
				documentType: "GENERAL",
				storyKind: null,
				scope: "USER",
				organizationId: null,
			});
		});
		expect(confirmMock).toHaveBeenCalledTimes(1);
		expect(confirmMock.mock.calls[0][0]).toMatchObject({
			title: "Hand back Test Case Drafter — General?",
			confirmLabel: "Hand back",
		});
	});

	it("does not clear when the confirm is dismissed", async () => {
		listMineMock.mockResolvedValue([ROW]);
		// Dismissing is the provider simply never calling `onConfirm`.
		confirmMock.mockImplementation(() => undefined);
		renderList();
		await screen.findByText("Test Case Drafter — General");

		await userEvent.click(
			screen.getByRole("button", { name: "Hand back" }),
		);

		expect(clearMock).not.toHaveBeenCalled();
	});

	it("points the empty state at the catalog", async () => {
		listMineMock.mockResolvedValue([]);

		renderList();

		const link = await screen.findByRole("link", { name: "catalog" });
		expect(link).toHaveAttribute("href", "/app/acme/prompts/catalog");
		expect(screen.getByText(/No personal overrides/)).toBeInTheDocument();
	});

	it("offers a member only their own defaults, even with platform admin access", async () => {
		listMineMock.mockResolvedValue([ROW]);
		renderList();

		await userEvent.click(
			await screen.findByRole("button", { name: "Clear all overrides" }),
		);

		await waitFor(() => {
			expect(clearAllMock).toHaveBeenCalledWith({
				organizationId: "org-acme",
				confirmOrganization: false,
			});
		});
		expect(confirmMock).toHaveBeenCalledWith(
			expect.objectContaining({
				message: expect.stringMatching(/your personal defaults/),
			}),
		);
	});

	it("offers an owner both scopes when their personal list is empty", async () => {
		organization.userRole = "owner";
		listMineMock.mockResolvedValue([]);
		renderList();

		await userEvent.click(
			await screen.findByRole("button", { name: "Clear all overrides" }),
		);

		await waitFor(() => {
			expect(clearAllMock).toHaveBeenCalledWith({
				organizationId: "org-acme",
				confirmOrganization: true,
			});
		});
		expect(confirmMock).toHaveBeenCalledWith(
			expect.objectContaining({
				message: expect.stringMatching(
					/organization defaults for Acme/,
				),
			}),
		);
	});

	it("does not clear all when the confirmation is dismissed", async () => {
		listMineMock.mockResolvedValue([ROW]);
		confirmMock.mockImplementation(() => undefined);
		renderList();

		await userEvent.click(
			await screen.findByRole("button", { name: "Clear all overrides" }),
		);

		expect(clearAllMock).not.toHaveBeenCalled();
	});
});

describe("MyOverridesList — a personal default at a legacy Proposal action (Fizzy #2946)", () => {
	const LEGACY_ROW = {
		...ROW,
		targetKey: "project_document_generator",
		documentType: "PROPOSAL",
		actionLabel: "Project Document Generator — Proposal",
		promptId: "p-proposal",
		promptName: "My proposal",
		promptVersionId: "pv-proposal",
	};

	beforeEach(() => {
		flags.proposalArtifact = true;
	});
	afterEach(() => {
		flags.proposalArtifact = false;
	});

	it("says it is not used while the Proposal artifact is on, and only on that row", async () => {
		listMineMock.mockResolvedValue([LEGACY_ROW, ROW]);
		renderList();

		await screen.findByText("Project Document Generator — Proposal");
		const notes = screen.getAllByTestId("my-override-superseded-note");
		expect(notes).toHaveLength(1);
		expect(notes[0]).toHaveTextContent("actionNote");
		expect(
			notes[0].closest("li")?.textContent?.includes("My proposal"),
		).toBe(true);
	});

	it("still hands it back", async () => {
		listMineMock.mockResolvedValue([LEGACY_ROW]);
		renderList();
		await screen.findByText("Project Document Generator — Proposal");

		await userEvent.click(
			screen.getByRole("button", { name: "Hand back" }),
		);

		await waitFor(() =>
			expect(clearMock).toHaveBeenCalledWith({
				targetType: "AGENT",
				targetKey: "project_document_generator",
				documentType: "PROPOSAL",
				storyKind: null,
				scope: "USER",
				organizationId: null,
			}),
		);
	});

	it("says nothing with the gate off", async () => {
		flags.proposalArtifact = false;
		listMineMock.mockResolvedValue([LEGACY_ROW]);
		renderList();

		await screen.findByText("Project Document Generator — Proposal");
		expect(
			screen.queryByTestId("my-override-superseded-note"),
		).not.toBeInTheDocument();
	});
});
