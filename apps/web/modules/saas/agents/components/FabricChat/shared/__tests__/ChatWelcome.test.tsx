import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatWelcome } from "../ChatWelcome";

afterEach(cleanup);

const suggestions = [
	{
		label: "Capabilities",
		value: "Show me what Example Analyst can help with",
		icon: <span aria-hidden="true">+</span>,
	},
	{
		label: "Best input",
		description: "Explain how to prepare a detailed analysis request",
		value: "Help me prepare an analysis request",
		icon: <span aria-hidden="true">+</span>,
	},
];

describe("ChatWelcome flat starters", () => {
	it("lets full descriptions wrap within full-width divider rows", () => {
		render(
			<ChatWelcome
				categories={[]}
				suggestions={suggestions}
				onSuggestionClick={vi.fn()}
			/>,
		);
		expect(screen.getByRole("list")).toHaveClass(
			"w-full",
			"divide-y",
			"border-b",
		);
		for (const suggestion of suggestions) {
			const description = suggestion.description ?? suggestion.value;
			const button = screen.getByRole("button", {
				name: `${suggestion.label} — ${description}`,
			});
			expect(button).toHaveClass("min-w-0");
			expect(button.closest("li")).toHaveClass("min-w-0");
			const text = screen.getByText(description, { exact: false });
			expect(text).toHaveClass("whitespace-normal", "break-words");
			expect(text).not.toHaveClass("truncate");
		}
	});

	it.each(suggestions)(
		"selects the exact prompt for $label without submitting the composer",
		(suggestion) => {
			const onSuggestionClick = vi.fn();
			const onSubmit = vi.fn();
			render(
				<form onSubmit={onSubmit}>
					<ChatWelcome
						categories={[]}
						suggestions={suggestions}
						onSuggestionClick={onSuggestionClick}
						composer={
							<textarea
								aria-label="Draft"
								defaultValue="Existing draft"
							/>
						}
					/>
				</form>,
			);
			expect(onSuggestionClick).not.toHaveBeenCalled();
			fireEvent.click(
				screen.getByRole("button", {
					name: `${suggestion.label} — ${suggestion.description ?? suggestion.value}`,
				}),
			);
			expect(onSuggestionClick).toHaveBeenCalledExactlyOnceWith(
				suggestion.value,
			);
			expect(onSubmit).not.toHaveBeenCalled();
			expect(screen.getByRole("textbox", { name: "Draft" })).toHaveValue(
				"Existing draft",
			);
		},
	);
});

it("starts the tutor from the shared library without putting example data in the composer", async () => {
	const { findPromptStarter } = await import(
		"@saas/prompts/lib/prompt-starters"
	);
	const onChoose = vi.fn();
	render(<ChatWelcome onSuggestionClick={onChoose} />);
	const user = userEvent.setup();
	await user.click(screen.getByRole("button", { name: "More prompts" }));
	await user.click(screen.getByRole("menuitem", { name: /Socratic tutor/ }));
	expect(screen.queryByRole("menu")).toBeNull();
	expect(onChoose).toHaveBeenCalledExactlyOnceWith(
		findPromptStarter("tutor")?.content,
	);
});

it("keeps specialist starters behind More prompts and opens the exact draft", async () => {
	const { findPromptStarter } = await import(
		"@saas/prompts/lib/prompt-starters"
	);
	const choose = vi.fn();
	render(<ChatWelcome onSuggestionClick={choose} />);
	const user = userEvent.setup();
	const trigger = screen.getByRole("button", { name: "More prompts" });
	expect(screen.queryByText("Challenge a plan")).toBeNull();
	expect(screen.queryByText("Check release readiness")).toBeNull();
	trigger.focus();
	await user.keyboard("{Enter}");
	expect(screen.getAllByRole("menuitem")).toHaveLength(10);
	await user.keyboard("{Escape}");
	expect(trigger).toHaveFocus();
	expect(choose).not.toHaveBeenCalled();
	for (const id of [
		"challenge",
		"meeting",
		"brief",
		"discovery",
		"prd",
		"design",
		"release",
	]) {
		const starter = findPromptStarter(id);
		if (!starter) {
			throw new Error(id);
		}
		await user.click(trigger);
		await user.click(screen.getByText(starter.name));
		expect(choose).toHaveBeenLastCalledWith(starter.content);
		expect(screen.queryByRole("menu")).toBeNull();
	}
});
it("keeps the draft clear of suggestions and old prompt boilerplate", async () => {
	const { findPromptStarter } = await import(
		"@saas/prompts/lib/prompt-starters"
	);
	const resume = {
		title: `${findPromptStarter("meeting")?.content.slice(0, 50)}...`,
		lastActiveLabel: "Yesterday",
		onResume: vi.fn(),
	};
	const view = (drafting: boolean) => (
		<ChatWelcome
			composer={<textarea aria-label="Draft" />}
			drafting={drafting}
			onSuggestionClick={vi.fn()}
			resume={resume}
		/>
	);
	const { rerender } = render(view(false));
	expect(screen.queryByText(/Work in this chat only/)).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: /Resume/ }));
	expect(resume.onResume).toHaveBeenCalledOnce();
	rerender(view(true));
	expect(screen.getByRole("textbox")).toBeVisible();
	expect(screen.queryByRole("button")).toBeNull();
});
