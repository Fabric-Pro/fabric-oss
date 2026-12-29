/**
 * Browsing prompts by the action they serve.
 *
 * The grid of actions is static and derived from what can actually be bound, so
 * these cover the parts that vary: that searching finds an action without first
 * knowing its feature type (FR13), and that each row says which prompt runs and
 * at which tier rather than merely that one exists (FR9).
 */

import { listPromptActions } from "@repo/utils/prompt-action-catalog";
import { PromptCatalog } from "@saas/prompts/components/PromptCatalog";
import {
	onlineManager,
	QueryClient,
	QueryClientProvider,
} from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

// The prompt actions offered depend on the Proposal artifact gate (Fizzy
// #2946), read through `useFeatureFlag`, which throws without a provider.
const flags = vi.hoisted(() => ({ proposalArtifact: false }));
vi.mock("@saas/shared/components/FeatureFlagProvider", () => ({
	useFeatureFlag: (key: string) =>
		key === "PROPOSAL_ARTIFACT" ? flags.proposalArtifact : false,
}));

const { catalogList } = vi.hoisted(() => ({ catalogList: vi.fn() }));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		prompts: { catalog: { list: (i: unknown) => catalogList(i) } },
	},
}));

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({
		organizationId: "org-1",
		basePath: "/app/acme",
	}),
}));

// Unlisted-action rows open on ActionPromptList, which asks who may clear.
const { isOrgAdmin } = vi.hoisted(() => ({ isOrgAdmin: { current: false } }));

vi.mock("@saas/organizations/hooks/use-active-organization", () => ({
	useActiveOrganization: () => ({
		isOrganizationAdmin: isOrgAdmin.current,
		activeOrganizationUserRole: isOrgAdmin.current ? "admin" : "member",
	}),
}));

const { searchParams } = vi.hoisted(() => ({
	searchParams: { current: new URLSearchParams() },
}));

vi.mock("next/navigation", () => ({
	useSearchParams: () => searchParams.current,
}));

// jsdom has no layout, so scrollIntoView is not implemented on elements.
beforeAll(() => {
	Element.prototype.scrollIntoView = vi.fn();
});

function wrap(ui: React.ReactElement) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return render(
		<QueryClientProvider client={client}>{ui}</QueryClientProvider>,
	);
}

describe("PromptCatalog", () => {
	beforeEach(() => {
		catalogList.mockReset();
		catalogList.mockResolvedValue({ entries: [] });
		searchParams.current = new URLSearchParams();
		isOrgAdmin.current = false;
	});

	it("groups actions under their feature type", async () => {
		wrap(<PromptCatalog />);

		expect(
			await screen.findByText(/project documents/i),
		).toBeInTheDocument();
		expect(screen.getByText(/quality & testing/i)).toBeInTheDocument();
		expect(
			screen.getByText(/security & accessibility/i),
		).toBeInTheDocument();
	});

	it("finds an action by name without picking a feature type first", async () => {
		const user = userEvent.setup();
		wrap(<PromptCatalog />);

		await user.type(
			await screen.findByLabelText(/search prompt actions/i),
			"test case",
		);

		// Matching actions are revealed; unrelated groups disappear entirely.
		expect(
			await screen.findByText(/^Test Case Drafter$/),
		).toBeInTheDocument();
		expect(
			screen.queryByText(/security & accessibility/i),
		).not.toBeInTheDocument();
	});

	it("uses concise document actions and keeps the original generator searchable", async () => {
		const user = userEvent.setup();
		wrap(<PromptCatalog />);
		await user.type(
			await screen.findByLabelText(/search prompt actions/i),
			"project document generator",
		);
		expect(await screen.findByText("PRD")).toBeInTheDocument();
		expect(
			screen.queryByText("Project Document Generator — PRD"),
		).not.toBeInTheDocument();
	});
	it("says so plainly when nothing matches the search", async () => {
		const user = userEvent.setup();
		wrap(<PromptCatalog />);

		await user.type(
			await screen.findByLabelText(/search prompt actions/i),
			"zzzznotathing",
		);

		expect(
			await screen.findByText(/no action matches/i),
		).toBeInTheDocument();
	});

	it("names the prompt in force and the tier it came from", async () => {
		catalogList.mockResolvedValue({
			entries: [
				{
					targetKey: "test_case_drafter",
					documentType: "GENERAL",
					storyKind: null,
					effectiveScope: "ORG",
					prompts: [
						{
							promptId: "p-org",
							promptName: "Our drafter",
							scope: "ORG",
							isDefault: true,
							isEffective: true,
						},
						{
							promptId: "p-sys",
							promptName: "Fabric drafter",
							scope: "SYSTEM",
							isDefault: true,
							isEffective: false,
						},
					],
				},
			],
		});

		const user = userEvent.setup();
		wrap(<PromptCatalog />);
		await user.click(await screen.findByText(/quality & testing/i));

		const row = (await screen.findByText("Our drafter")).closest("div");
		expect(row).not.toBeNull();
		expect(await screen.findByText(/^Organization$/)).toBeInTheDocument();
	});

	it("counts the other prompts available for the action", async () => {
		catalogList.mockResolvedValue({
			entries: [
				{
					targetKey: "test_case_drafter",
					documentType: "GENERAL",
					storyKind: null,
					effectiveScope: "SYSTEM",
					prompts: [
						{
							promptId: "p-sys",
							promptName: "Fabric drafter",
							scope: "SYSTEM",
							isDefault: true,
							isEffective: true,
						},
						{
							promptId: "p-alt",
							promptName: "Alternative",
							scope: "SYSTEM",
							isDefault: false,
							isEffective: false,
						},
					],
				},
			],
		});

		const user = userEvent.setup();
		wrap(<PromptCatalog />);
		await user.click(await screen.findByText(/quality & testing/i));

		expect(
			await screen.findByText(/1 other available/i),
		).toBeInTheDocument();
	});

	/** One prompt serving two actions, which is what FR20 is about. */
	const sharedPromptEntries = {
		entries: [
			{
				targetKey: "test_case_drafter",
				documentType: "GENERAL",
				storyKind: null,
				effectiveScope: "ORG",
				prompts: [
					{
						promptId: "p-shared",
						promptName: "Shared prompt",
						scope: "ORG",
						isDefault: true,
						isEffective: true,
					},
				],
			},
			{
				targetKey: "test_case_step_reviser",
				documentType: "GENERAL",
				storyKind: null,
				effectiveScope: "ORG",
				prompts: [
					{
						promptId: "p-shared",
						promptName: "Shared prompt",
						scope: "ORG",
						isDefault: true,
						isEffective: true,
					},
				],
			},
		],
	};

	it.each([
		{ role: "admin", canClear: true },
		{ role: "member", canClear: false },
	])("opens a sole default for $role", async ({ canClear }) => {
		isOrgAdmin.current = canClear;
		catalogList.mockResolvedValue({
			entries: [sharedPromptEntries.entries[0]],
		});

		const user = userEvent.setup();
		wrap(<PromptCatalog />);
		await user.click(await screen.findByText(/quality & testing/i));

		const disclosure = await screen.findByRole("button", {
			name: /view default/i,
		});
		await user.click(disclosure);
		expect(disclosure).toHaveAttribute("aria-expanded", "true");
		expect(
			screen.queryByRole("button", { name: /clear override/i }) !== null,
		).toBe(canClear);
	});

	it("says which other actions a shared prompt is also used for", async () => {
		catalogList.mockResolvedValue(sharedPromptEntries);

		const user = userEvent.setup();
		wrap(<PromptCatalog />);
		await user.click(await screen.findByText(/quality & testing/i));

		// Both rows cross-reference the other, and never themselves.
		const references = await screen.findAllByText(/also used for/i);
		expect(references.length).toBe(2);

		const links = screen.getAllByRole("link", {
			name: /test case step reviser/i,
		});
		expect(links.length).toBeGreaterThan(0);
		expect(links[0]).toHaveAttribute(
			"href",
			expect.stringContaining("action=test_case_step_reviser"),
		);
	});

	it("does not cross-reference a prompt bound to only one action", async () => {
		catalogList.mockResolvedValue({
			entries: [sharedPromptEntries.entries[0]],
		});

		const user = userEvent.setup();
		wrap(<PromptCatalog />);
		await user.click(await screen.findByText(/quality & testing/i));

		await screen.findByText("Shared prompt");
		expect(screen.queryByText(/also used for/i)).not.toBeInTheDocument();
	});

	it("opens the group a prompt deep link points into", async () => {
		// FR14: arriving from a selector at a collapsed page would show none of
		// what the link promised.
		catalogList.mockResolvedValue(sharedPromptEntries);
		searchParams.current = new URLSearchParams({ prompt: "p-shared" });

		wrap(<PromptCatalog />);

		// Expanded without anyone clicking the group open.
		expect(await screen.findAllByText("Shared prompt")).toHaveLength(2);
	});

	it("highlights the single action an action deep link names", async () => {
		catalogList.mockResolvedValue(sharedPromptEntries);
		searchParams.current = new URLSearchParams({
			action: "test_case_drafter:GENERAL:ANY",
		});

		const { container } = wrap(<PromptCatalog />);

		await screen.findByText("Test Case Drafter");
		const focused = container.querySelectorAll(".ring-primary");
		expect(focused).toHaveLength(1);
		expect(
			focused[0]
				.closest("[data-action-id]")
				?.getAttribute("data-action-id") ??
				focused[0].parentElement?.getAttribute("data-action-id"),
		).toBe("test_case_drafter:GENERAL:ANY");
	});

	it("does not present an unbound action as broken", async () => {
		// Most actions ship with no binding and fall back to the agent's
		// in-code text. Showing that as an error would be wrong and alarming.
		const user = userEvent.setup();
		wrap(<PromptCatalog />);
		await user.click(await screen.findByText(/quality & testing/i));

		await waitFor(async () =>
			expect(
				(await screen.findAllByText(/uses the built-in default/i))
					.length,
			).toBeGreaterThan(0),
		);
	});

	it("shows a retry state on a failed catalog read, not a page of built-in defaults", async () => {
		// Every action's `entry` is undefined on a failed read, which — before
		// this fix — rendered as "No prompt bound — uses the built-in default"
		// on all sixty-odd rows (Fizzy #2249).
		catalogList.mockRejectedValueOnce(new Error("database unavailable"));
		const user = userEvent.setup();
		wrap(<PromptCatalog />);

		const alert = await screen.findByRole("alert");
		expect(alert).toHaveTextContent("Could not load the prompt catalog.");
		expect(alert).not.toHaveTextContent("database unavailable");
		expect(
			screen.queryByText(/uses the built-in default/i),
		).not.toBeInTheDocument();
		expect(
			screen.queryByText(/quality & testing/i),
		).not.toBeInTheDocument();

		catalogList.mockResolvedValueOnce({ entries: [] });
		await user.click(
			within(alert).getByRole("button", { name: "Try again" }),
		);

		expect(
			await screen.findByText(/quality & testing/i),
		).toBeInTheDocument();
	});

	it("keeps the loaded catalog when a background refetch fails", async () => {
		const client = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		});
		render(
			<QueryClientProvider client={client}>
				<PromptCatalog />
			</QueryClientProvider>,
		);
		expect(
			await screen.findByText(/quality & testing/i),
		).toBeInTheDocument();

		catalogList.mockRejectedValueOnce(new TypeError("Failed to fetch"));
		await client.refetchQueries({ queryKey: ["prompt-catalog"] });
		await waitFor(() => expect(catalogList).toHaveBeenCalledTimes(2));

		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(screen.getByText(/quality & testing/i)).toBeInTheDocument();
	});

	it("does not infer built-in defaults while offline and reads on reconnect", async () => {
		// Arrange
		onlineManager.setOnline(false);

		try {
			// Act
			wrap(<PromptCatalog />);

			// Assert
			expect(
				screen.queryByText(/uses the built-in default/i),
			).not.toBeInTheDocument();
			onlineManager.setOnline(true);
			await waitFor(() => expect(catalogList).toHaveBeenCalledTimes(1));
		} finally {
			onlineManager.setOnline(true);
		}
	});
});

/**
 * An override saved at a slot the action list no longer contains — the Feature
 * Clean Spec default was saved at DRAFT before it moved to CLEAN_SPEC — has no
 * listed row, so without this section it could not be cleared from anywhere.
 */
describe("PromptCatalog — overrides on actions no longer listed", () => {
	const binding = (
		name: string,
		scope: "SYSTEM" | "ORG" | "USER",
		isDefault: boolean,
		isEffective: boolean,
	) => ({
		promptId: `p-${name}`,
		promptName: name,
		promptVersionId: `pv-${name}`,
		scope,
		projectId: null,
		isDefault,
		isEffective,
	});
	const retiredSlot = (prompts: ReturnType<typeof binding>[]) => ({
		entries: [
			{
				targetKey: "feature_clean_spec_generator",
				documentType: "DRAFT",
				storyKind: "FEATURE",
				effectiveScope:
					prompts.find((p) => p.isEffective)?.scope ?? null,
				prompts,
			},
		],
	});

	beforeEach(() => {
		catalogList.mockReset();
		searchParams.current = new URLSearchParams();
		isOrgAdmin.current = true;
	});

	it("lists a live override on a retired slot, open on its clear control", async () => {
		catalogList.mockResolvedValue(
			retiredSlot([
				binding("Old org clean spec", "ORG", true, true),
				binding("Fabric clean spec", "SYSTEM", true, false),
			]),
		);
		wrap(<PromptCatalog />);

		// A named region, labelled like its sibling groups rather than as an
		// h2, which the global stylesheet renders larger than them.
		const section = await screen.findByRole("region", {
			name: /no longer listed/i,
		});
		expect(section.querySelector("h2")).toBeNull();
		expect(
			screen.getByText("Feature Clean Spec Generator — Draft (Feature)"),
		).toBeInTheDocument();
		expect(
			await screen.findByRole("button", { name: /clear override/i }),
		).toBeInTheDocument();
	});

	it("offers no way to write a new default to a retired slot", async () => {
		catalogList.mockResolvedValue(
			retiredSlot([
				binding("Old org clean spec", "ORG", true, true),
				binding("Fabric clean spec", "SYSTEM", true, false),
			]),
		);
		wrap(<PromptCatalog />);

		await screen.findByText("Fabric clean spec");
		expect(
			screen.queryByRole("button", { name: /use this/i }),
		).not.toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: /set for org/i }),
		).not.toBeInTheDocument();
	});

	it("leaves out a retired slot holding only Fabric's own prompt", async () => {
		catalogList.mockResolvedValue(
			retiredSlot([binding("Fabric clean spec", "SYSTEM", true, true)]),
		);
		wrap(<PromptCatalog />);

		await screen.findByText(/project documents/i);
		await waitFor(() => expect(catalogList).toHaveBeenCalled());
		expect(screen.queryByText(/no longer listed/i)).not.toBeInTheDocument();
	});

	it("leaves out an override that was already cleared", async () => {
		catalogList.mockResolvedValue(
			retiredSlot([
				binding("Old org clean spec", "ORG", false, false),
				binding("Fabric clean spec", "SYSTEM", true, true),
			]),
		);
		wrap(<PromptCatalog />);

		await screen.findByText(/project documents/i);
		await waitFor(() => expect(catalogList).toHaveBeenCalled());
		expect(screen.queryByText(/no longer listed/i)).not.toBeInTheDocument();
	});
});

describe("PromptCatalog — the Proposal artifact gate (Fizzy #2946)", () => {
	const LEGACY = "project_document_generator:PROPOSAL:ANY";
	const LEGACY_GENERATOR = "document_generator:PROPOSAL:ANY";
	const MAIN = "proposal_client_main:PROPOSAL:ANY";
	const legacyLabel = listPromptActions().find((a) => a.id === LEGACY)?.label;

	const binding = (
		name: string,
		scope: "SYSTEM" | "ORG" | "USER",
		isDefault: boolean,
		isEffective: boolean,
	) => ({
		promptId: `p-${name}`,
		promptName: name,
		promptVersionId: `pv-${name}`,
		scope,
		projectId: null,
		isDefault,
		isEffective,
	});
	const legacySlot = (
		prompts: Array<
			ReturnType<typeof binding> & {
				bindingId?: string;
				bindingUpdatedAt?: string;
				systemEnforced?: boolean;
			}
		>,
	) => ({
		targetKey: "project_document_generator",
		documentType: "PROPOSAL",
		storyKind: null,
		effectiveScope: prompts.find((p) => p.isEffective)?.scope ?? null,
		prompts,
	});

	it.each([true, false])(
		"keeps an enforced legacy System row discoverable after its final override clears (operator: %s)",
		async (operator) => {
			catalogList.mockResolvedValue({
				canManageSystemEnforcement: operator,
				entries: [
					legacySlot([
						{
							...binding("Enforced legacy", "SYSTEM", true, true),
							bindingId: "example-binding",
							bindingUpdatedAt: "2026-11-30T12:00:00.000Z",
							systemEnforced: true,
						},
					]),
				],
			});
			wrap(<PromptCatalog />);
			expect(
				await screen.findByText("System enforced"),
			).toBeInTheDocument();
			const links = screen.getAllByRole("link", {
				name: "Enforced legacy",
			});
			expect(links).toHaveLength(2);
			for (const link of links) {
				expect(link).toHaveAttribute(
					"href",
					"/app/acme/prompts/p-Enforced legacy",
				);
			}
			expect(
				Boolean(
					screen.queryByRole("button", {
						name: "Disable enforcement",
					}),
				),
			).toBe(operator);
		},
	);

	it("offers an unlisted disabled System row for operator management", async () => {
		catalogList.mockResolvedValue({
			canManageSystemEnforcement: true,
			entries: [
				legacySlot([
					{
						...binding("Legacy system", "SYSTEM", true, true),
						bindingId: "example-binding",
						bindingUpdatedAt: "2026-11-30T12:00:00.000Z",
						systemEnforced: false,
					},
				]),
			],
		});
		wrap(<PromptCatalog />);
		expect(
			await screen.findByRole("button", {
				name: "Enforce System default",
			}),
		).toBeInTheDocument();
	});

	beforeEach(() => {
		catalogList.mockReset();
		searchParams.current = new URLSearchParams();
		isOrgAdmin.current = true;
		flags.proposalArtifact = true;
	});
	afterEach(() => {
		flags.proposalArtifact = false;
	});

	it("offers Client proposal (Main), and not the legacy Proposal actions, with the gate on", async () => {
		catalogList.mockResolvedValue({ entries: [] });
		const user = userEvent.setup();
		const { container } = wrap(<PromptCatalog />);

		await user.click(await screen.findByText(/project documents/i));

		await waitFor(() =>
			expect(
				container.querySelector(`[data-action-id="${MAIN}"]`),
			).not.toBeNull(),
		);
		expect(
			container.querySelector(`[data-action-id="${LEGACY}"]`),
		).toBeNull();
		expect(
			container.querySelector(`[data-action-id="${LEGACY_GENERATOR}"]`),
		).toBeNull();
		expect(screen.queryByText(/no longer listed/i)).not.toBeInTheDocument();
	});

	it("lists an organization default at the legacy action as no longer listed, with Clear and the Client proposal (Main) note", async () => {
		catalogList.mockResolvedValue({
			entries: [
				legacySlot([
					binding("Org proposal", "ORG", true, true),
					binding("Fabric proposal", "SYSTEM", true, false),
				]),
			],
		});
		const user = userEvent.setup();
		const { container } = wrap(<PromptCatalog />);

		const section = await screen.findByRole("region", {
			name: /no longer listed/i,
		});
		expect(within(section).getByText(legacyLabel as string)).toBeVisible();
		expect(
			within(section).getByTestId("catalog-superseded-note"),
		).toHaveTextContent("actionNote");
		expect(
			await within(section).findByRole("button", {
				name: /clear override/i,
			}),
		).toBeInTheDocument();

		// Not in the grid as well: the only row for it is the unlisted one.
		await user.click(screen.getByText(/project documents/i));
		expect(
			container.querySelectorAll(`[data-action-id="${LEGACY}"]`),
		).toHaveLength(1);
		expect(
			section.querySelector(`[data-action-id="${LEGACY}"]`),
		).not.toBeNull();
	});

	it("lists a personal default at the legacy action the same way", async () => {
		catalogList.mockResolvedValue({
			entries: [
				legacySlot([
					binding("My proposal", "USER", true, true),
					binding("Fabric proposal", "SYSTEM", true, false),
				]),
			],
		});
		wrap(<PromptCatalog />);

		const section = await screen.findByRole("region", {
			name: /no longer listed/i,
		});
		expect(within(section).getByText(legacyLabel as string)).toBeVisible();
		expect(
			within(section).getByTestId("catalog-superseded-note"),
		).toHaveTextContent("actionNote");
		expect(
			await within(section).findByRole("button", {
				name: /clear override/i,
			}),
		).toBeInTheDocument();
	});

	it("shows the legacy action nowhere when only Fabric's own prompt is bound there", async () => {
		catalogList.mockResolvedValue({
			entries: [
				legacySlot([binding("Fabric proposal", "SYSTEM", true, true)]),
			],
		});
		const user = userEvent.setup();
		const { container } = wrap(<PromptCatalog />);

		await user.click(await screen.findByText(/project documents/i));
		await waitFor(() => expect(catalogList).toHaveBeenCalled());
		await screen.findByText(/client proposal \(main\)/i);
		expect(screen.queryByText(/no longer listed/i)).not.toBeInTheDocument();
		expect(
			container.querySelector(`[data-action-id="${LEGACY}"]`),
		).toBeNull();
	});

	it("keeps the legacy action in the grid, and nothing unlisted, with the gate off", async () => {
		flags.proposalArtifact = false;
		catalogList.mockResolvedValue({
			entries: [
				legacySlot([
					binding("Org proposal", "ORG", true, true),
					binding("Fabric proposal", "SYSTEM", true, false),
				]),
			],
		});
		const user = userEvent.setup();
		const { container } = wrap(<PromptCatalog />);

		await user.click(await screen.findByText(/project documents/i));

		await screen.findByText("Org proposal");
		expect(
			container.querySelector(`[data-action-id="${LEGACY}"]`),
		).not.toBeNull();
		expect(screen.queryByText(/no longer listed/i)).not.toBeInTheDocument();
		expect(
			screen.queryByTestId("catalog-superseded-note"),
		).not.toBeInTheDocument();
	});

	it("names the legacy action by its label under Also used for, never by its id", async () => {
		const shared = binding("Shared proposal", "ORG", true, true);
		catalogList.mockResolvedValue({
			entries: [
				{
					targetKey: "proposal_client_main",
					documentType: "PROPOSAL",
					storyKind: null,
					effectiveScope: "ORG",
					prompts: [shared],
				},
				legacySlot([
					shared,
					binding("Fabric proposal", "SYSTEM", true, false),
				]),
			],
		});
		const user = userEvent.setup();
		wrap(<PromptCatalog />);

		await user.click(await screen.findByText(/project documents/i));

		const links = await screen.findAllByRole("link", {
			name: legacyLabel as string,
		});
		expect(links.length).toBeGreaterThan(0);
		expect(links[0]).toHaveAttribute(
			"href",
			expect.stringContaining(`action=${encodeURIComponent(LEGACY)}`),
		);
		expect(screen.queryByText(LEGACY)).not.toBeInTheDocument();
	});
});
