import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { checkOutcome, LoopEvidenceCard } from "../LoopEvidenceCard";

const providerMetadata = {
	loop: {
		criteria: [
			{
				id: "AC-1",
				text: "Refunds are logged",
				checks: [{ command: "bun test", cwd: ".", timeoutSeconds: 60 }],
			},
			{ id: "AC-2", text: "An email is sent" },
		],
	},
};
const evidence = {
	v: 1,
	head: "abc",
	criteria: [
		{
			id: "AC-1",
			status: "verified",
			checks: [{ ok: true, tail: "all tests passed" }],
			claimed: true,
			how: "audit log",
			why: "the test reads the row",
		},
		{ id: "AC-2", status: "claimed", claimed: true, how: "mailer" },
	],
	requirements: [],
	tests: ["refunds.test.ts"],
	checks: [
		{ name: "tests", step: "checks", ok: true },
		{ name: "lint", ok: false, advisory: true },
	],
	findings: [
		{
			source: "reviewer",
			severity: "high",
			kind: "requirement",
			where: "src/refunds.ts",
			evidence: "no email is sent",
			state: "fixed",
			head: "h0",
		},
		{
			source: "red_team",
			severity: "critical",
			kind: "security",
			where: "src/auth.ts",
			evidence: "bypass",
			state: "open",
			head: "abc",
		},
	],
	builtBy: ["claude-sonnet-5-5"],
	checkedBy: ["gpt-6-2-astra"],
	summary: { verified: 1, total: 2 },
};

it("shows criteria verified against the total, each with its status and reason, checks, findings by state, and who built and checked it", () => {
	render(
		<LoopEvidenceCard
			evidence={evidence}
			providerMetadata={providerMetadata}
		/>,
	);
	expect(screen.getByText("1 of 2 criteria verified")).toBeTruthy();
	expect(screen.getByText(/Refunds are logged/)).toBeTruthy();
	expect(screen.getByText("Verified")).toBeTruthy();
	expect(screen.getByText("the test reads the row")).toBeTruthy();
	expect(screen.getByText("Claimed by the builder")).toBeTruthy();
	expect(screen.getByText("tests: passed")).toBeTruthy();
	expect(screen.getByText("lint: advisory")).toBeTruthy();
	expect(screen.getByText("Open (1)")).toBeTruthy();
	expect(screen.getByText("Fixed after review (1)")).toBeTruthy();
	expect(screen.getByText(/no email is sent/)).toBeTruthy();
	expect(
		screen.getByText(
			"Built by claude-sonnet-5-5, checked by gpt-6-2-astra",
		),
	).toBeTruthy();
});

it("shows nothing for a run without evidence, and only what's known of who built it", () => {
	const { container } = render(<LoopEvidenceCard evidence={null} />);
	expect(container.textContent).toBe("");
	render(
		<LoopEvidenceCard
			evidence={{
				...evidence,
				builtBy: [],
				checkedBy: ["gpt-6-2-astra"],
			}}
		/>,
	);
	expect(screen.getByText("Checked by gpt-6-2-astra")).toBeTruthy();
});

it("never shows no tests, no CI or skipped CI as a pass", () => {
	const base = {
		name: "CI",
		ok: true,
		advisory: false,
		noTests: false,
		state: null,
	};
	expect(checkOutcome(base)).toEqual({
		label: "result unavailable",
		tone: "neutral",
	});
	expect(checkOutcome({ ...base, state: "none" })).toEqual({
		label: "no CI",
		tone: "neutral",
	});
	expect(checkOutcome({ ...base, state: "skipped" })).toEqual({
		label: "skipped",
		tone: "neutral",
	});
	expect(checkOutcome({ ...base, name: "tests", noTests: true })).toEqual({
		label: "no tests ran",
		tone: "warning",
	});
	expect(checkOutcome({ ...base, state: "success" }).tone).toBe("passed");
	expect(checkOutcome({ ...base, ok: false, state: "failure" })).toEqual({
		label: "failure",
		tone: "failed",
	});
});

it("shows plan commands and results without counting review-only evidence", () => {
	render(
		<LoopEvidenceCard
			evidence={{
				...evidence,
				criteria: [
					evidence.criteria[0],
					{ id: "AC-2", status: "judged", why: "Read the change" },
				],
			}}
			providerMetadata={providerMetadata}
		/>,
	);
	const command = screen.getByText("bun test");
	expect(command.closest("details")?.open).toBe(false);
	expect(command.closest("summary")).toBeNull();
	expect(screen.getByText("all tests passed")).toBeTruthy();
	expect(screen.getByText("Judged by the reviewer")).toBeTruthy();
	expect(
		screen.getByText(
			"1 automated criterion passed · 1 assessed by reviewer",
		),
	).toBeTruthy();
});
it("hides evidence from another commit", () => {
	const { container } = render(
		<LoopEvidenceCard
			evidence={evidence}
			providerMetadata={{
				loop: { ...providerMetadata.loop, head: "different" },
			}}
		/>,
	);
	expect(container.firstChild).toBeNull();
});

it("identifies results without a linked pull request revision", () => {
	render(
		<LoopEvidenceCard
			evidence={evidence}
			providerMetadata={{
				loop: { ...providerMetadata.loop, head: null },
			}}
		/>,
	);
	expect(screen.getByText(/No linked commit is recorded/)).toBeTruthy();
});

it("labels older reviews without claiming executable verification", () => {
	render(
		<LoopEvidenceCard
			evidence={{ ...evidence, head: null }}
			providerMetadata={{ loop: { head: "abc", criteria: [] } }}
		/>,
	);
	expect(screen.getByText("1 of 2 criteria met by review")).toBeTruthy();
	expect(screen.getByText(/No linked commit is recorded/)).toBeTruthy();
});
