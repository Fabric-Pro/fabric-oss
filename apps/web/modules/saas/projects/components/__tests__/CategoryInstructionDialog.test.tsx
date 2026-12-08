import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
	updateSettings: vi.fn(),
}));
const launcher = vi.hoisted(() => ({
	current: null as null | { openLauncher: ReturnType<typeof vi.fn> },
}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: { projects: { stories: { categories: api } } },
}));
vi.mock("@saas/agents/components/FabricAgentLauncher", () => ({
	useOptionalFabricAgentLauncher: () => launcher.current,
}));
vi.mock("sonner", () => ({
	toast: { error: vi.fn(), success: vi.fn() },
}));

const { CategoryInstructionDialog, buildCategoryAssistPrompt } = await import(
	"../CategoryInstructionDialog"
);

const area = {
	id: "c1",
	key: "area",
	name: "Area",
	isSystem: true,
	instruction: "Choose the product area.",
	values: [
		{
			id: "v1",
			slug: "payments",
			name: "Payments",
			aliases: ["payment"],
			description: "Checkout and refunds.",
			usageCount: 12,
		},
		{
			id: "v2",
			slug: "onboarding",
			name: "Onboarding",
			aliases: [],
			usageCount: 3,
		},
	],
};

const customer = {
	id: "c2",
	key: "customer",
	name: "Customer",
	isSystem: false,
	instruction: null,
	values: [],
};

const scope = { projectId: "p1", organizationId: "org-1" };

beforeEach(() => {
	api.updateSettings.mockReset().mockResolvedValue({});
	launcher.current = { openLauncher: vi.fn() };
});

function renderDialog() {
	const onOpenChange = vi.fn();
	const onSaved = vi.fn(async () => undefined);
	render(
		<CategoryInstructionDialog
			category={area}
			scope={scope}
			projectName="Example Project"
			open
			onOpenChange={onOpenChange}
			onSaved={onSaved}
		/>,
	);
	return { onOpenChange, onSaved };
}

describe("CategoryInstructionDialog", () => {
	it("saves the edited instruction", async () => {
		const { onOpenChange, onSaved } = renderDialog();
		const field = screen.getByLabelText("Instruction");
		expect(field).toHaveValue("Choose the product area.");

		await userEvent.clear(field);
		await userEvent.type(field, "Pick the area the item changes.");
		await userEvent.click(screen.getByRole("button", { name: "Save" }));

		await waitFor(() => expect(onSaved).toHaveBeenCalled());
		expect(api.updateSettings).toHaveBeenCalledWith({
			...scope,
			categoryKey: "area",
			instruction: "Pick the area the item changes.",
		});
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it("opens the Fabric Agent on this category with its settings and the draft, and closes", async () => {
		const { onOpenChange } = renderDialog();
		const field = screen.getByLabelText("Instruction");
		await userEvent.clear(field);
		await userEvent.type(field, "Pick the area the item changes.");

		await userEvent.click(screen.getByRole("button", { name: /Assist/ }));

		const call = launcher.current?.openLauncher.mock.calls[0]?.[0];
		expect(call).toMatchObject({
			projectId: "p1",
			projectName: "Example Project",
			categoryFocus: { key: "area", name: "Area" },
		});
		expect(call.prompt).toContain("Choose the product area.");
		expect(call.prompt).toContain(
			"My unsaved draft of the Area instruction:\nPick the area the item changes.",
		);
		expect(onOpenChange).toHaveBeenCalledWith(false);
		expect(api.updateSettings).not.toHaveBeenCalled();
	});

	it("offers no Assist where the agent panel is not available", () => {
		launcher.current = null;
		renderDialog();

		expect(
			screen.queryByRole("button", { name: /Assist/ }),
		).not.toBeInTheDocument();
	});
});

describe("buildCategoryAssistPrompt", () => {
	it("states what categories are and asks for a draft from the project, not questions", () => {
		const prompt = buildCategoryAssistPrompt({
			focus: area,
			categories: [area, customer],
			projectName: "Example Project",
		});

		expect(prompt).toContain(
			"the Area work item category of the Example Project project",
		);
		expect(prompt).toContain(
			"Fabric's own labels on this project's work items",
		);
		expect(prompt).toContain("do not ask me first");
		expect(prompt).not.toContain("Ask me what you need to know first");
		expect(prompt).toContain("Area (key: area, built in)");
		expect(prompt).toContain(
			"- Payments (also: payment), 12 items: Checkout and refunds.",
		);
		expect(prompt).toContain("- Onboarding, 3 items: no description");
		expect(prompt).not.toContain("Customer (key");
		expect(prompt).not.toContain("unsaved draft");
	});

	it("lists every category when asked for all", () => {
		const prompt = buildCategoryAssistPrompt({
			focus: "all",
			categories: [area, customer],
		});

		expect(prompt).toContain("every work item category.");
		expect(prompt).toContain("Area (key: area, built in)");
		expect(prompt).toContain("Customer (key: customer)");
		expect(prompt).toContain("Instruction: none yet");
		expect(prompt).toContain("Values: none yet");
	});
});
