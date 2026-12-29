import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { ProviderCatalog } from "../ProviderCatalog";

it("keeps the focused row as connection status loads, and searches hosted and custom providers", async () => {
	const user = userEvent.setup();
	const catalog = (connected: string) => (
		<ProviderCatalog
			saved={connected ? [{ provider: connected }] : []}
			canSwitch={() => false}
			onSwitch={vi.fn()}
			switchPending={false}
			renderProvider={(provider) => (
				<button type="button" key={provider.id}>
					{provider.name}
				</button>
			)}
		/>
	);
	const view = render(catalog(""));
	const openAI = screen.getByRole("button", { name: "OpenAI" });
	openAI.focus();
	view.rerender(catalog("OPENAI_DIRECT"));
	expect(openAI).toHaveFocus();
	expect(screen.getAllByRole("button")[0]).toBe(openAI);
	const field = screen.getByRole("searchbox");
	await user.type(field, "Ollama");
	expect(screen.getByText("OpenAI-Compatible Endpoint")).toBeVisible();
	expect(screen.queryByRole("button", { name: "OpenAI" })).toBeNull();
	await user.type(field, "xyz");
	expect(screen.getByRole("status")).toHaveTextContent("No providers match");
	await user.clear(field);
	expect(screen.getByRole("button", { name: "OpenAI" })).toBeVisible();
});

it("keeps previously configured providers visible without offering new connections or bypassing switch permissions", async () => {
	const user = userEvent.setup();
	const onSwitch = vi.fn();
	const catalog = (canSwitch: boolean) => (
		<ProviderCatalog
			saved={[
				{ provider: "HYBRID", isDefault: true },
				{ provider: "REPLICATE", displayName: "Example endpoint" },
				{ provider: "HUGGINGFACE", purpose: "EMBEDDINGS_ONLY" },
			]}
			onSwitch={onSwitch}
			switchPending={false}
			canSwitch={() => canSwitch}
			renderProvider={() => null}
		/>
	);
	const view = render(catalog(false));
	expect(screen.getByText(/Example endpoint/)).toBeVisible();
	expect(screen.queryByRole("button", { name: "Set Default" })).toBeNull();
	view.rerender(catalog(true));
	await user.click(screen.getByRole("button", { name: "Set Default" }));
	expect(onSwitch).toHaveBeenCalledWith("REPLICATE");
});
