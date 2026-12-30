import { packDiscovery } from "@repo/ai/lib/stella-evidence";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { StellaResponse } from "../StellaResponse";
import { collectEvidence } from "../StellaSources";
import { evidenceMessage } from "./project-evidence-fixture";

const { context, discoveryRanges } = packDiscovery(
	[
		{ title: "Plan", content: "Restore saved filters." },
		{ title: "Notes", content: "Reset is undecided." },
	],
	1000,
	"filters",
);
const i = context.indexOf("\n") + 1;
const result = {
	evidence:
		'<retrieved_context source="documents" trust="untrusted">\n' +
		context.slice(0, i) +
		JSON.stringify([{ records: [{ passages: context.slice(i) }] }]) +
		"\n</retrieved_context>",
	previewRanges: discoveryRanges.map(({ start, end }) => [0, 0, start, end]),
};
const name = "search_fabric_context";
it("opens only exact retrieved prose citations and supports keyboard dismissal after replay", async () => {
	const user = userEvent.setup();
	render(
		<StellaResponse
			evidence={{
				steps: [
					{
						toolCalls: [
							{
								name,
								status: "success",
								result: JSON.stringify(result),
							},
						],
					},
				],
			}}
		>
			{
				"Restore filters (Plan). Unknown (Missing). `(Plan)`\n\n- Still open [Notes]"
			}
		</StellaResponse>,
	);
	const button = await screen.findByRole(
		"button",
		{ name: "Source 1, Plan" },
		{ timeout: 6000 },
	);
	expect(screen.getAllByRole("button", { name: /^Source / })).toHaveLength(2);
	button.focus();
	await user.keyboard("{Enter}");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Source preview" }),
	);
	expect(dialog.getByText("Restore saved filters.")).toBeTruthy();
	expect(dialog.queryByText("Reset is undecided.")).toBeNull();
	await user.keyboard("{Escape}");
	expect(screen.queryByRole("dialog")).toBeNull();
	await user.click(screen.getByRole("button", { name: "Source 2, Notes" }));
	expect(await screen.findByText("Reset is undecided.")).toBeTruthy();
});
it("ignores foreign tools and failed calls and skips incomplete or invalid passage ranges", () => {
	expect(
		collectEvidence({
			calls: [
				{ name: "outside", result },
				{ name, status: "failed", result },
			],
		}).entries,
	).toEqual([]);
	for (const previewRanges of [
		[],
		[[0, 0, -1, 3], null],
		[[0, 0, 1, 900], null],
	]) {
		expect(
			collectEvidence({
				calls: [{ name, result: { ...result, previewRanges } }],
			}).entries.map((e) => e.excerpt),
		).toEqual([undefined, undefined]);
	}
});
it("shows complete trusted citations while streaming and on completion", async () => {
	const title = "Web (1) · Plan (final).pdf";
	const evidence = { sources: [{ id: "one", title }] };
	const view = render(
		<StellaResponse streaming evidence={evidence}>
			{"First (Web"}
		</StellaResponse>,
	);
	await waitFor(() => expect(view.container.textContent).toContain("First"));
	expect(screen.queryByRole("button")).toBeNull();
	const text = `First (${title})`;
	view.rerender(
		<StellaResponse streaming evidence={evidence}>
			{text}
		</StellaResponse>,
	);
	const button = await screen.findByRole("button", {
		name: `Source 1, ${title}`,
	});
	view.rerender(
		<StellaResponse streaming={false} evidence={evidence}>
			{text}
		</StellaResponse>,
	);
	expect(screen.getByRole("button", { name: `Source 1, ${title}` })).toBe(
		button,
	);
});
it("updates already rendered paragraphs as source metadata arrives or is withdrawn", async () => {
	const text = "Ship (Plan).\n\nWait (Notes).";
	const renderWith = (titles: string[]) => (
		<StellaResponse
			streaming
			evidence={{
				sources: titles.map((title) => ({ id: title, title })),
			}}
		>
			{text}
		</StellaResponse>
	);
	const view = render(renderWith(["Plan"]));
	await screen.findByRole("button", { name: "Source 1, Plan" });
	await screen.findByText("Wait (Notes).");
	view.rerender(renderWith(["Plan", "Notes"]));
	expect(
		await screen.findByRole("button", { name: "Source 2, Notes" }),
	).toBeTruthy();
	view.rerender(renderWith(["Notes"]));
	expect(screen.queryByRole("button", { name: "Source 1, Plan" })).toBeNull();
	expect(
		await screen.findByRole("button", { name: "Source 1, Notes" }),
	).toBeTruthy();
});
it("leaves ambiguous names, code, and unfinished Markdown link labels alone", async () => {
	const sources = [
		{ id: "a", title: "Plan" },
		{ id: "b", title: "Plan" },
		{ id: "c", title: "Notes" },
	];
	render(
		<StellaResponse streaming evidence={{ sources }}>
			{"(Plan) and `(Notes)` see [Notes]"}
		</StellaResponse>,
	);
	await waitFor(() => expect(document.body.textContent).toContain("[Notes]"));
	expect(screen.queryByRole("button", { name: /Source/ })).toBeNull();
});

it("keeps earlier step numbers stable when the current search moves into history", () => {
	const first = {
		name: "project_rag_query",
		result: { sources: ["Spec"] },
	};
	const live = { name, result };
	const steps = [{ toolCalls: [first] }];
	const streaming = collectEvidence({ steps, liveCalls: [live] });
	const replay = collectEvidence({
		steps: [...steps, { toolCalls: [live] }],
	});
	expect(streaming.entries).toEqual(replay.entries);
	expect(streaming.entries.map((x) => x.title)).toEqual([
		"Spec",
		"Plan",
		"Notes",
	]);
	expect(streaming.entries[1].excerpt).toBe("Restore saved filters.");
});

it("withdraws the inline citation when a later search gives a conflicting passage for its name", async () => {
	const steps = [{ toolCalls: [{ name, result }] }];
	const view = render(
		<StellaResponse streaming evidence={{ steps }}>
			{"Decided (Plan). Pending (Notes)."}
		</StellaResponse>,
	);
	await screen.findByRole("button", { name: "Source 1, Plan" });
	await screen.findByRole("button", { name: "Source 2, Notes" });
	const liveCalls = [
		{
			name,
			result: {
				...result,
				evidence: result.evidence.replace("Restore", "Discard"),
			},
		},
	];
	view.rerender(
		<StellaResponse streaming evidence={{ steps, liveCalls }}>
			{"Decided (Plan). Pending (Notes)."}
		</StellaResponse>,
	);
	expect(screen.queryByRole("button", { name: "Source 1, Plan" })).toBeNull();
	expect(
		screen.getByRole("button", { name: "Source 2, Notes" }),
	).toBeTruthy();
	expect(
		collectEvidence({ steps, liveCalls }).entries[0].excerpt,
	).toBeUndefined();
});

it("resolves supplied project numbers per turn without treating links, code or other numbers as citations", async () => {
	const view = render(
		<StellaResponse projectPrompt={evidenceMessage}>
			{"Ship [1]. Wait [2]. `[1]` [1](https://example.org)"}
		</StellaResponse>,
	);
	const button = await screen.findByRole(
		"button",
		{ name: "Source 1, Review notes" },
		{ timeout: 6000 },
	);
	expect(screen.getAllByRole("button", { name: /Source / })).toHaveLength(1);
	await userEvent.click(button);
	expect(await screen.findByRole("dialog")).toHaveTextContent(
		"See example.ts:42",
	);
	expect(document.querySelector("img")).toBeNull();
	view.rerender(
		<StellaResponse projectPrompt="Unrelated question">
			{"Ship [1]. Wait [2]. `[1]` [1](https://example.org)"}
		</StellaResponse>,
	);
	expect(screen.queryByRole("button", { name: /Source / })).toBeNull();
	expect(screen.queryByRole("dialog")).toBeNull();
});

it("preserves numbering across a missed focus and never borrows a tool's numeric title", async () => {
	const parts = evidenceMessage.split("\n\n");
	const data = JSON.parse(parts.pop() ?? "");
	const [reference] = data.references;
	data.references = [
		{
			citation: 1,
			title: "No match",
			revision: "b".repeat(64),
			focusMatched: false,
			truncated: true,
		},
		{ ...reference, citation: 2 },
	];
	const prompt = [
		...parts,
		"References marked focusMatched=false have no matching excerpt. Report the gap and do not cite those references.",
		JSON.stringify(data),
	].join("\n\n");
	render(
		<StellaResponse
			projectPrompt={prompt}
			evidence={{ sources: [{ id: "other", title: "1" }] }}
		>
			{"Ignore [1]. Use [2]."}
		</StellaResponse>,
	);
	await screen.findByRole("button", { name: "Source 2, Review notes" });
	expect(screen.getAllByRole("button", { name: /Source / })).toHaveLength(1);
});

it("leaves array indexes in prose alone and keeps tool names distinct from project numbers", async () => {
	const evidence = { sources: [{ title: "Plan", id: "plan" }] };
	render(
		<StellaResponse projectPrompt={evidenceMessage} evidence={evidence}>
			{"Read items[1] and [1]. See (Plan)."}
		</StellaResponse>,
	);
	const link = await screen.findByRole("button", { name: "Source 1, Plan" });
	expect(link).toHaveTextContent("Plan");
	expect(
		screen.getAllByRole("button", { name: "Source 1, Review notes" }),
	).toHaveLength(1);
});
it("retains numeric tool titles in a turn without project evidence", async () => {
	render(
		<StellaResponse evidence={{ sources: [{ title: "2024", id: "year" }] }}>
			{"Read (2024)."}
		</StellaResponse>,
	);
	expect(
		await screen.findByRole("button", { name: "Source 1, 2024" }),
	).toBeTruthy();
});
