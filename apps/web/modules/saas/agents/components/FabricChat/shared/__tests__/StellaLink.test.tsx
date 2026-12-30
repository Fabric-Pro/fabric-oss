import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { StellaLink } from "../StellaLink";
import { StellaResponse } from "../StellaResponse";
import { StellaSources } from "../StellaSources";

afterEach(cleanup);

it("shows an external destination before following a model-written link", async () => {
	const address = "https://example.com/guide?q=x#step";
	render(<StellaResponse>{`See [docs](${address}).`}</StellaResponse>);
	const trigger = await screen.findByRole(
		"button",
		{ name: /docs.*unverified link to example.com/i },
		{ timeout: 10000 },
	);
	expect(screen.queryByRole("link")).toBeNull();
	fireEvent.click(trigger);
	expect(await screen.findByText(address)).toBeVisible();
	const link = screen.getByRole("link", { name: "Open example.com" });
	expect(link).toHaveAttribute("href", address);
	expect(link).toHaveAttribute("rel", "noopener noreferrer");
	fireEvent.keyDown(link, { key: "Escape" });
	expect(screen.queryByRole("link")).toBeNull();
});

it("does not convert a model label into evidence or change actual source links", async () => {
	render(
		<>
			<StellaResponse>
				{"[Handbook](https://other.example.com/fake)"}
			</StellaResponse>
			<StellaSources
				sources={[
					{
						id: "real",
						title: "Handbook",
						url: "https://example.com/handbook",
						type: "web",
					},
				]}
			/>
		</>,
	);
	await screen.findByRole("button", { name: /unverified link/i });
	fireEvent.click(screen.getByRole("button", { name: /Sources \(1\)/ }));
	expect(
		screen.getByRole("link", { name: /Open Handbook/i }),
	).toHaveAttribute("href", "https://example.com/handbook");
	expect(screen.getAllByRole("link")).toHaveLength(1);
});

it("preserves direct workspace navigation", async () => {
	const path = "/app/example-org/projects?tab=notes#design";
	render(<StellaResponse>{`[Project](${path})`}</StellaResponse>);
	expect(
		await screen.findByRole("link", { name: "Project" }),
	).toHaveAttribute("href", path);
});
it.each([
	undefined,
	"javascript:alert(1)",
	"data:text/html,unsafe",
	"https://user@example.com",
	"https://[",
])("keeps unsafe or incomplete destinations inert (%s)", (href) => {
	render(<StellaLink href={href}>Docs</StellaLink>);
	expect(screen.getByText("Docs")).toBeVisible();
	expect(screen.queryByRole("link")).toBeNull();
	expect(screen.queryByRole("button")).toBeNull();
});

it("requires review again if a streamed destination changes", async () => {
	const view = render(
		<StellaLink href="//example.org/foo">Details</StellaLink>,
	);
	fireEvent.click(screen.getByRole("button"));
	await screen.findByRole("link", { name: "Open example.org" });
	view.rerender(<StellaLink href="//example.com/bar">Details</StellaLink>);
	expect(screen.queryByRole("link")).toBeNull();
	expect(screen.getByRole("button")).toHaveAccessibleName(/example.com/);
});
