/**
 * Platform-managed prompts in the Set as Default dialog.
 *
 * The bind and nomination procedures refuse an organization, project or
 * personal binding on the two Fabric self-knowledge agents; only a platform
 * admin may set them, at SYSTEM. The dialog must not offer a write the server
 * refuses:
 *
 *   - a member or an organization admin is not offered those agents at all,
 *     as the agent or from the "Also apply to" pre-fill;
 *   - a platform admin who picks one is offered System only;
 *   - every other agent keeps the tiers it had.
 */

import {
	FABRIC_SELF_KNOWLEDGE_INTAKE_AGENT_KEY,
	FABRIC_SELF_KNOWLEDGE_PROMPT_AGENT_KEY,
} from "@repo/utils/fabric-self-knowledge-prompt";
import { SetAsDefaultDialog } from "@saas/prompts/components/SetAsDefaultDialog";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@saas/shared/components/FeatureFlagProvider", () => ({
	useFeatureFlag: () => false,
}));

const { bindSet, bindSetMany, listForPrompt, nominate, orgAdmin, sessionUser } =
	vi.hoisted(() => ({
		bindSet: vi.fn(),
		bindSetMany: vi.fn(),
		listForPrompt: vi.fn(),
		nominate: vi.fn(),
		orgAdmin: { current: false },
		sessionUser: {
			current: { id: "user-1", role: null as string | null },
		},
	}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		prompts: {
			bindings: {
				set: (input: unknown) => bindSet(input),
				setMany: (input: unknown) => bindSetMany(input),
				listForPrompt: (input: unknown) => listForPrompt(input),
			},
			nominations: { create: (input: unknown) => nominate(input) },
		},
	},
}));

vi.mock("sonner", () => ({
	toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@saas/auth/hooks/use-session", () => ({
	useSession: () => ({ user: sessionUser.current }),
}));

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({
		organizationId: "org-1",
		isOrgContext: true,
		basePath: "/app/example-org",
	}),
}));

vi.mock("@saas/organizations/hooks/use-active-organization", () => ({
	useActiveOrganization: () => ({
		isOrganizationAdmin: orgAdmin.current,
	}),
}));

const PRODUCT_KNOWLEDGE = /^assistant fabric product knowledge$/i;
const INTAKE_RULE = /^assistant fabric intake rule$/i;

function openDialog() {
	const client = new QueryClient({
		defaultOptions: {
			queries: { retry: false },
			mutations: { retry: false },
		},
	});
	return render(
		<QueryClientProvider client={client}>
			<SetAsDefaultDialog
				open
				onOpenChange={() => {}}
				promptName="Example prompt"
				promptVersionId="pv-1"
				promptId="p-1"
			/>
		</QueryClientProvider>,
	);
}

async function pick(
	user: ReturnType<typeof userEvent.setup>,
	label: RegExp,
	option: RegExp,
) {
	await user.click(await screen.findByRole("combobox", { name: label }));
	await user.click(await screen.findByRole("option", { name: option }));
}

/** The options a select offers, by their visible names. */
async function optionsOf(
	user: ReturnType<typeof userEvent.setup>,
	label: RegExp,
) {
	await user.click(await screen.findByRole("combobox", { name: label }));
	const names = (await screen.findAllByRole("option")).map(
		(option) => option.textContent ?? "",
	);
	await user.keyboard("{Escape}");
	return names;
}

describe("SetAsDefaultDialog — platform-managed prompts", () => {
	beforeEach(() => {
		bindSet.mockReset();
		bindSet.mockResolvedValue({ id: "binding-1" });
		bindSetMany.mockReset();
		bindSetMany.mockResolvedValue({ count: 2 });
		listForPrompt.mockReset();
		listForPrompt.mockResolvedValue({ actions: [] });
		nominate.mockReset();
		nominate.mockResolvedValue({ id: "nom-1" });
		orgAdmin.current = false;
		sessionUser.current = { id: "user-1", role: null };
	});

	it.each([
		["a member", false],
		["an organization admin", true],
	])(
		"does not offer the platform-managed agents to %s",
		async (_who, isAdmin) => {
			orgAdmin.current = isAdmin;
			const user = userEvent.setup();
			openDialog();
			await waitFor(() => expect(listForPrompt).toHaveBeenCalledTimes(1));

			const agents = await optionsOf(user, /agent/i);
			expect(agents).not.toEqual(
				expect.arrayContaining([
					expect.stringMatching(PRODUCT_KNOWLEDGE),
				]),
			);
			expect(agents).not.toEqual(
				expect.arrayContaining([expect.stringMatching(INTAKE_RULE)]),
			);
			// Negative control: the rest of the catalog is still offered.
			expect(agents).toEqual(
				expect.arrayContaining([
					expect.stringMatching(/^document generator$/i),
				]),
			);
		},
	);

	it("leaves the personal and organization tiers on other agents", async () => {
		const user = userEvent.setup();
		openDialog();
		await waitFor(() => expect(listForPrompt).toHaveBeenCalledTimes(1));
		await pick(user, /agent/i, /^document generator$/i);
		await pick(user, /document type/i, /^prd$/i);

		const scopes = await optionsOf(user, /scope/i);
		expect(scopes).toEqual(
			expect.arrayContaining([
				expect.stringMatching(/my prompts/i),
				expect.stringMatching(/organization/i),
				expect.stringMatching(/system/i),
			]),
		);
		expect(
			screen.queryByTestId("set-default-platform-managed"),
		).not.toBeInTheDocument();
	});

	it("drops a platform-managed action from the pre-fill for a non-platform admin", async () => {
		orgAdmin.current = true;
		listForPrompt.mockResolvedValue({
			actions: [
				{
					targetKey: FABRIC_SELF_KNOWLEDGE_PROMPT_AGENT_KEY,
					documentType: "GENERAL",
					storyKind: null,
				},
			],
		});
		const user = userEvent.setup();
		openDialog();
		await waitFor(() => expect(listForPrompt).toHaveBeenCalledTimes(1));
		await pick(user, /agent/i, /^document generator$/i);
		await pick(user, /document type/i, /^prd$/i);

		// The list itself is rendered; only the platform-managed rows are not.
		expect(screen.getAllByRole("checkbox").length).toBeGreaterThan(0);
		expect(
			screen.queryByRole("checkbox", {
				name: /assistant fabric product knowledge/i,
			}),
		).not.toBeInTheDocument();
		expect(
			screen.getByRole("combobox", { name: /scope/i }),
		).toHaveTextContent(/my prompts/i);

		await user.click(
			screen.getByRole("button", { name: /^set as default$/i }),
		);

		await waitFor(() => expect(bindSet).toHaveBeenCalledTimes(1));
		expect(bindSet).toHaveBeenCalledWith(
			expect.objectContaining({
				targetKey: "document_generator",
				documentType: "PRD",
				scope: "USER",
			}),
		);
		expect(bindSetMany).not.toHaveBeenCalled();
	});

	it("offers a platform admin System only, and writes a SYSTEM binding", async () => {
		sessionUser.current = { id: "user-1", role: "admin" };
		orgAdmin.current = true;
		const user = userEvent.setup();
		openDialog();
		await waitFor(() => expect(listForPrompt).toHaveBeenCalledTimes(1));
		await pick(user, /agent/i, INTAKE_RULE);

		const scopes = await optionsOf(user, /scope/i);
		expect(scopes).toHaveLength(1);
		expect(scopes[0]).toMatch(/system/i);
		expect(
			screen.getByTestId("set-default-platform-managed"),
		).toHaveTextContent(/fabric platform administrators/i);

		await user.click(
			screen.getByRole("button", { name: /^set as default$/i }),
		);

		await waitFor(() => expect(bindSet).toHaveBeenCalledTimes(1));
		expect(bindSet).toHaveBeenCalledWith(
			expect.objectContaining({
				targetKey: FABRIC_SELF_KNOWLEDGE_INTAKE_AGENT_KEY,
				documentType: "GENERAL",
				scope: "SYSTEM",
				organizationId: null,
			}),
		);
		expect(nominate).not.toHaveBeenCalled();
	});
});
