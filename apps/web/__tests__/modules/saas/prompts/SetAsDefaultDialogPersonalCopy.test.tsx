/**
 * A personal default chosen from an organization prompt.
 *
 * A personal default carries no organization and applies in every context the
 * user works in, so organization content cannot back one directly — the bind
 * procedure refuses it with "You cannot use this prompt version". The dialog
 * offered "My prompts (just for me)" anyway, so the choice failed on submit.
 *
 * The choice now copies that exact version into the user's own prompts and
 * binds the copy, and the dialog says so before anything is written. A system
 * or personal prompt is still bound as it is.
 *
 * Run with:
 *   pnpm --filter web test __tests__/modules/saas/prompts/SetAsDefaultDialogPersonalCopy.test.tsx
 */

import { SetAsDefaultDialog } from "@saas/prompts/components/SetAsDefaultDialog";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The prompt actions offered depend on the Proposal artifact gate (Fizzy
// #2946), read through `useFeatureFlag`, which throws without a provider.
vi.mock("@saas/shared/components/FeatureFlagProvider", () => ({
	useFeatureFlag: () => false,
}));

const { bindSet, fork, listForPrompt, nominate } = vi.hoisted(() => ({
	bindSet: vi.fn(),
	fork: vi.fn(),
	listForPrompt: vi.fn(),
	nominate: vi.fn(),
}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		prompts: {
			bindings: {
				set: (i: unknown) => bindSet(i),
				setMany: vi.fn(),
				listForPrompt: (i: unknown) => listForPrompt(i),
			},
			fork: { fork: (i: unknown) => fork(i) },
			// Present so the library list's query key can be derived when the
			// copy invalidates it.
			list: vi.fn(),
			nominations: { create: (i: unknown) => nominate(i) },
		},
	},
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock("@saas/auth/hooks/use-session", () => ({
	useSession: () => ({ user: { id: "user-1", role: null } }),
}));

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({
		organizationId: "org-1",
		isOrgContext: true,
	}),
}));

vi.mock("@saas/organizations/hooks/use-active-organization", () => ({
	useActiveOrganization: () => ({ isOrganizationAdmin: true }),
}));

async function openDialog(promptScope: "SYSTEM" | "ORG" | "USER") {
	const client = new QueryClient({
		defaultOptions: {
			queries: { retry: false },
			mutations: { retry: false },
		},
	});
	render(
		<QueryClientProvider client={client}>
			<SetAsDefaultDialog
				open
				onOpenChange={() => {}}
				promptName="Team drafter"
				promptVersionId="pv-chosen"
				promptId="p-1"
				promptScope={promptScope}
				initialDocumentType="GENERAL"
			/>
		</QueryClientProvider>,
	);
	await waitFor(() => expect(listForPrompt).toHaveBeenCalledTimes(1));
}

beforeEach(() => {
	bindSet.mockReset();
	bindSet.mockResolvedValue({ id: "binding-1" });
	fork.mockReset();
	fork.mockResolvedValue({ id: "p-copy", versionId: "pv-copy-1" });
	listForPrompt.mockReset();
	listForPrompt.mockResolvedValue({ actions: [] });
	nominate.mockReset();
});

describe("SetAsDefaultDialog — personal default for an organization prompt", () => {
	it("says a copy is made before anything is written", async () => {
		await openDialog("ORG");

		expect(
			await screen.findByTestId("set-default-copy-note"),
		).toHaveTextContent(/copy is saved to My prompts/i);
		expect(
			screen.getByRole("button", { name: /^copy and set as default$/i }),
		).toBeInTheDocument();
	});

	it("copies the chosen version, then binds the copy as a personal default", async () => {
		const user = userEvent.setup();
		await openDialog("ORG");

		await user.click(
			await screen.findByRole("button", {
				name: /^copy and set as default$/i,
			}),
		);

		await waitFor(() => expect(bindSet).toHaveBeenCalledTimes(1));
		expect(fork).toHaveBeenCalledWith({
			sourcePromptId: "p-1",
			sourceVersionId: "pv-chosen",
			targetScope: "USER",
			// Lets the server confirm the caller may read the source; the copy
			// itself is personal.
			organizationId: "org-1",
		});
		expect(bindSet).toHaveBeenCalledWith(
			expect.objectContaining({
				scope: "USER",
				organizationId: null,
				promptVersionId: "pv-copy-1",
				isDefault: true,
			}),
		);
		expect(nominate).not.toHaveBeenCalled();
	});

	it("does not bind the organization version when the copy fails", async () => {
		fork.mockRejectedValue(new Error("Source prompt not found"));
		const user = userEvent.setup();
		await openDialog("ORG");

		await user.click(
			await screen.findByRole("button", {
				name: /^copy and set as default$/i,
			}),
		);

		await waitFor(() => expect(fork).toHaveBeenCalledTimes(1));
		expect(bindSet).not.toHaveBeenCalled();
	});

	it("binds an organization prompt directly at the organization tier", async () => {
		// Only the personal choice needs a copy; the organization may use its
		// own content.
		const user = userEvent.setup();
		await openDialog("ORG");

		await user.click(
			await screen.findByRole("combobox", { name: /scope/i }),
		);
		await user.click(
			await screen.findByRole("option", { name: /^Organization \(/i }),
		);

		expect(
			screen.queryByTestId("set-default-copy-note"),
		).not.toBeInTheDocument();
		await user.click(
			await screen.findByRole("button", { name: /^set as default$/i }),
		);

		await waitFor(() => expect(bindSet).toHaveBeenCalledTimes(1));
		expect(fork).not.toHaveBeenCalled();
		expect(bindSet).toHaveBeenCalledWith(
			expect.objectContaining({
				scope: "ORG",
				organizationId: "org-1",
				promptVersionId: "pv-chosen",
			}),
		);
	});

	for (const promptScope of ["SYSTEM", "USER"] as const) {
		it(`binds a ${promptScope} prompt as it is, with no copy`, async () => {
			const user = userEvent.setup();
			await openDialog(promptScope);

			expect(
				screen.queryByTestId("set-default-copy-note"),
			).not.toBeInTheDocument();
			await user.click(
				await screen.findByRole("button", {
					name: /^set as default$/i,
				}),
			);

			await waitFor(() => expect(bindSet).toHaveBeenCalledTimes(1));
			expect(fork).not.toHaveBeenCalled();
			expect(bindSet).toHaveBeenCalledWith(
				expect.objectContaining({
					scope: "USER",
					organizationId: null,
					promptVersionId: "pv-chosen",
				}),
			);
		});
	}
});
