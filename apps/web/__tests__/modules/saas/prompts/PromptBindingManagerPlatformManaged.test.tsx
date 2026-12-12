/**
 * Platform-managed prompts in the binding dialog.
 *
 * The bind procedures refuse an organization or personal binding on the two
 * Fabric self-knowledge agents; only a platform admin may set them, at SYSTEM.
 * Anyone else is not offered them, even when the prompt's key preselects one,
 * and a platform admin who binds one is offered System only.
 */

import {
	FABRIC_SELF_KNOWLEDGE_INTAKE_AGENT_KEY,
	FABRIC_SELF_KNOWLEDGE_PROMPT_AGENT_KEY,
} from "@repo/utils/fabric-self-knowledge-prompt";
import { PromptBindingManager } from "@saas/prompts/components/PromptBindingManager";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@saas/shared/components/FeatureFlagProvider", () => ({
	useFeatureFlag: () => false,
}));

const { getById, bindSet, sessionUser } = vi.hoisted(() => ({
	getById: vi.fn(),
	bindSet: vi.fn(),
	sessionUser: { current: { id: "user-1", role: null as string | null } },
}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		prompts: {
			get: { byId: (input: unknown) => getById(input) },
			bindings: { set: (input: unknown) => bindSet(input) },
		},
	},
}));

vi.mock("sonner", () => ({
	toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@saas/auth/hooks/use-session", () => ({
	useSession: () => ({ user: sessionUser.current }),
}));

const PRODUCT_KNOWLEDGE = /^assistant fabric product knowledge$/i;
const INTAKE_RULE = /^assistant fabric intake rule$/i;

function renderManager(promptKey?: string) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return render(
		<QueryClientProvider client={client}>
			<PromptBindingManager
				promptId="prompt-1"
				promptName="Example prompt"
				promptScope="SYSTEM"
				promptKey={promptKey}
				organizationId="org-1"
			/>
		</QueryClientProvider>,
	);
}

/** The options a select offers, by their visible names. */
async function optionsOf(
	user: ReturnType<typeof userEvent.setup>,
	label: RegExp,
) {
	await user.click(await screen.findByLabelText(label));
	const names = (await screen.findAllByRole("option")).map(
		(option) => option.textContent ?? "",
	);
	await user.keyboard("{Escape}");
	return names;
}

async function openDialog() {
	const user = userEvent.setup();
	await user.click(screen.getByRole("button", { name: /set as default/i }));
	return user;
}

describe("PromptBindingManager — platform-managed prompts", () => {
	beforeEach(() => {
		getById.mockReset();
		bindSet.mockReset();
		getById.mockResolvedValue({
			id: "prompt-1",
			format: "HANDLEBARS",
			versions: [{ id: "pv-1", version: 1, content: "body" }],
		});
		bindSet.mockResolvedValue({ id: "binding-1" });
		sessionUser.current = { id: "user-1", role: null };
	});

	it("does not offer the platform-managed agents to anyone but a platform admin", async () => {
		renderManager(FABRIC_SELF_KNOWLEDGE_PROMPT_AGENT_KEY);
		const user = await openDialog();

		// The prompt's key names a platform-managed agent, which is not
		// preselected: the dialog falls back as for a key matching no agent.
		expect(
			await screen.findByRole("combobox", { name: /agent/i }),
		).not.toHaveTextContent(PRODUCT_KNOWLEDGE);

		const agents = await optionsOf(user, /^agent$/i);
		expect(agents).not.toEqual(
			expect.arrayContaining([expect.stringMatching(PRODUCT_KNOWLEDGE)]),
		);
		expect(agents).not.toEqual(
			expect.arrayContaining([expect.stringMatching(INTAKE_RULE)]),
		);
		expect(agents).toEqual(
			expect.arrayContaining([
				expect.stringMatching(/^document generator$/i),
			]),
		);

		// Negative control: other agents keep the tiers a non-admin had.
		const scopes = await optionsOf(user, /binding scope/i);
		expect(scopes).toEqual(
			expect.arrayContaining([
				expect.stringMatching(/personal/i),
				expect.stringMatching(/organization/i),
			]),
		);
		expect(
			screen.queryByTestId("prompt-binding-platform-managed"),
		).not.toBeInTheDocument();
	});

	it("offers a platform admin System only, and writes a SYSTEM binding", async () => {
		sessionUser.current = { id: "user-1", role: "admin" };
		renderManager(FABRIC_SELF_KNOWLEDGE_INTAKE_AGENT_KEY);
		const user = await openDialog();

		expect(
			await screen.findByRole("combobox", { name: /agent/i }),
		).toHaveTextContent(INTAKE_RULE);

		const scopes = await optionsOf(user, /binding scope/i);
		expect(scopes).toHaveLength(1);
		expect(scopes[0]).toMatch(/system/i);
		expect(
			screen.getByTestId("prompt-binding-platform-managed"),
		).toHaveTextContent(/fabric platform administrators/i);

		await user.click(
			await screen.findByRole("combobox", { name: /document type/i }),
		);
		await user.click(screen.getByRole("option", { name: /general/i }));
		await waitFor(() => expect(getById).toHaveBeenCalled());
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
	});

	it("keeps every tier for a platform admin on any other agent", async () => {
		sessionUser.current = { id: "user-1", role: "admin" };
		renderManager("test_case_drafter");
		const user = await openDialog();

		const scopes = await optionsOf(user, /binding scope/i);
		expect(scopes).toEqual(
			expect.arrayContaining([
				expect.stringMatching(/personal/i),
				expect.stringMatching(/organization/i),
				expect.stringMatching(/system/i),
			]),
		);
	});
});
