import { describe, expect, it } from "vitest";
import {
	generatedWalkthroughScriptBodySchema,
	isWalkthroughBlockingDecision,
	WALKTHROUGH_SCRIPT_SCAFFOLD,
	walkthroughScriptDraftSchema,
} from "../lib/publishing-walkthrough-script";

describe("new walkthrough output", () => {
	it("accepts the complete safe scaffold", () => {
		expect(
			generatedWalkthroughScriptBodySchema.safeParse(
				WALKTHROUGH_SCRIPT_SCAFFOLD,
			).success,
		).toBe(true);
	});

	it.each([
		"Unstructured generated prose.",
		WALKTHROUGH_SCRIPT_SCAFFOLD.replace(
			"## Recommended Audience",
			"## Audience",
		),
		WALKTHROUGH_SCRIPT_SCAFFOLD.replace(
			"**Viewer takeaway:** [Takeaway to confirm]",
			"",
		),
		WALKTHROUGH_SCRIPT_SCAFFOLD.replace("### Missing / TBD", "### Assets"),
		`\`\`\`markdown\n${WALKTHROUGH_SCRIPT_SCAFFOLD}\n\`\`\``,
	])("rejects incomplete or fenced model output %#", (body) => {
		expect(
			generatedWalkthroughScriptBodySchema.safeParse(body).success,
		).toBe(false);
	});

	it("keeps historical and manually edited drafts readable", () => {
		expect(
			walkthroughScriptDraftSchema.safeParse({
				body: "My edited script.",
			}).success,
		).toBe(true);
	});
});

describe("walkthrough blockers", () => {
	it.each([
		{
			decisionKind: "MISSING_ASSET",
			subject: "A screenshot of the queue",
			expected: true,
		},
		{
			decisionKind: "MISSING_APPROVAL",
			subject: "Public visual permission",
			expected: true,
		},
		{
			decisionKind: "MISSING_DATA",
			subject: "Video walkthrough sequence",
			expected: true,
		},
		{
			decisionKind: "MISSING_DATA",
			subject: "Blog post length",
			expected: false,
		},
		{
			decisionKind: "MISSING_ASSET",
			subject: "Webinar script screenshot",
			expected: false,
		},
		{
			decisionKind: "MISSING_DATA",
			subject: "Optional background detail",
			expected: false,
		},
	])(
		"checks $decisionKind for $subject",
		({ decisionKind, subject, expected }) => {
			expect(
				isWalkthroughBlockingDecision({
					root: {
						kind: "BLOCKER",
						status: "OPEN",
						decisionKind,
						subject,
					},
				}),
			).toBe(expected);
		},
	);

	it.each(["RESOLVED", "REJECTED", "FORMATTING_ONLY"])(
		"ignores %s blockers",
		(status) => {
			expect(
				isWalkthroughBlockingDecision({
					root: {
						kind: "BLOCKER",
						status,
						decisionKind: "MISSING_ASSET",
						subject: "Walkthrough script screenshot",
					},
				}),
			).toBe(false);
		},
	);
});
