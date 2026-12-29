import { projectBriefStarters } from "@repo/utils/stella-guide";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The activity dynamically imports `ai` (generateText) + `@repo/ai`
// (getAIModel). vitest's vi.mock intercepts both static and dynamic imports,
// so these factories back the `await import(...)` calls inside the activity.
const generateText = vi.fn();
vi.mock("ai", () => ({
	generateText: (...a: unknown[]) => generateText(...a),
}));
const getAIModel = vi.fn().mockResolvedValue({});
vi.mock("@repo/ai", () => ({
	getAIModel: (...a: unknown[]) => getAIModel(...a),
}));
vi.mock("@repo/logs", () => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
const resolveIntakeRule = vi.fn();
vi.mock("../../lib/fabric-self-knowledge", () => ({
	resolveFabricSelfKnowledgeIntakeRule: (...a: unknown[]) =>
		resolveIntakeRule(...a),
}));

import { FABRIC_SELF_KNOWLEDGE_INTAKE_FALLBACK_BODY } from "@repo/utils/fabric-self-knowledge-prompt";
import { companyContextHintLine } from "../../../lib/company-context-hint";
import { analyzeIntentClarityActivity } from "../clarification";

describe("analyzeIntentClarityActivity", () => {
	beforeEach(() => {
		generateText.mockReset();
		// FABRIC_SELF_KNOWLEDGE off unless a test turns it on, so the prompt
		// assertions below read the prompt as it was before the rule.
		resolveIntakeRule.mockReset().mockResolvedValue(null);
	});

	it.each(Object.values(projectBriefStarters))(
		"skips clarification for an attached project brief",
		async (message) => {
			expect(
				await analyzeIntentClarityActivity({
					message,
					userId: "example",
					projectId: "example-project",
				}),
			).toMatchObject({ needsClarification: false });
			expect(generateText).not.toHaveBeenCalled();
		},
	);
	it.each([
		"What is an ontology and what's the purpose of it?",
		"How does photosynthesis work?",
		"What does API mean?",
		"What is a service catalog and how does it help with approvals and access?",
		"Explain event sourcing.",
	])(
		"skips the extra model round for a standalone definition %s",
		async (message) => {
			expect(
				await analyzeIntentClarityActivity({
					message,
					plainChat: true,
					userId: "example-user",
				}),
			).toMatchObject({ needsClarification: false });
			expect(generateText).not.toHaveBeenCalled();
			expect(resolveIntakeRule).not.toHaveBeenCalled();
		},
	);
	it.each([
		["Compare January (12) and February (8) as a chart", undefined],
		["Show this comparison as a chart", "User: January 12 and February 8"],
		["Draw a sequence diagram of client authentication", undefined],
	])(
		"answers an inline visual request without another model round: %s",
		async (message, conversationSummary) => {
			expect(
				await analyzeIntentClarityActivity({
					message,
					conversationSummary,
					plainChat: true,
					userId: "example",
				}),
			).toMatchObject({ needsClarification: false });
			expect(generateText).not.toHaveBeenCalled();
		},
	);
	it("answers explanatory follow-ups using the existing conversation", async () => {
		const response = await analyzeIntentClarityActivity({
			message:
				"How can we use this to build better services? How can a catalog help here?",
			conversationSummary: "User: Explain service ownership",
			plainChat: true,
			userId: "example-user",
		});
		expect(response.needsClarification).toBe(false);
		expect(generateText).not.toHaveBeenCalled();
	});
	it.each([
		{ message: "What is an ontology?", plainChat: false },
		{ message: "Show this as a chart" },
		{ message: "Draw a diagram and send it to the team" },
		{ message: "Plot the latest company figures as a chart" },
		{ message: "What is this?" },
		{ message: "How can we use this to model access?" },
		{ message: "What is a service? Send it to the team?" },
		{
			message: "How does our company manage access?",
			conversationSummary: "Discussion of access",
		},
		{ message: "What is our release plan?" },
		{ message: "What is an API and delete it?" },
		{ message: "What is a branch?", projectContext: "Example" },
		{ message: "Explain branches", conversationSummary: "A follow-up" },
		{ message: "Explain branches", organizationContext: "Company sources" },
		{ message: "Explain branches", projectId: "example-project" },
	])(
		"keeps clarification for ambiguous, contextual and mixed requests %s",
		async (input) => {
			generateText.mockResolvedValue({
				text: '{"needsClarification":true,"question":"Which one?"}',
			});
			expect(
				await analyzeIntentClarityActivity({
					plainChat: true,
					...input,
					userId: "example-user",
				}),
			).toMatchObject({ needsClarification: true });
		},
	);

	it("returns needsClarification:false for an empty message without calling the model", async () => {
		const res = await analyzeIntentClarityActivity({
			message: "   ",
			userId: "u",
		});
		expect(res.needsClarification).toBe(false);
		expect(generateText).not.toHaveBeenCalled();
	});

	it("returns the question and caps options at 3 when the model flags ambiguity", async () => {
		generateText.mockResolvedValue({
			text: JSON.stringify({
				needsClarification: true,
				question: "Which environment should I target?",
				options: ["staging", "production", "local", "a fourth option"],
				reasoning: "unclear deploy target",
			}),
		});

		const res = await analyzeIntentClarityActivity({
			message: "deploy it",
			userId: "u",
		});

		expect(res.needsClarification).toBe(true);
		expect(res.question).toBe("Which environment should I target?");
		// 4 supplied → capped to 3.
		expect(res.options).toEqual(["staging", "production", "local"]);
	});

	it("tags its model call as chat-agent so the AI Usage page can name it", async () => {
		generateText.mockResolvedValue({
			text: JSON.stringify({ needsClarification: false }),
		});

		await analyzeIntentClarityActivity({
			message: "deploy it",
			userId: "u",
		});

		expect(getAIModel).toHaveBeenCalledWith(
			{ taskType: "SIMPLE" },
			expect.objectContaining({
				featureKey: "chat-agent",
				callPurpose: "intent-clarity",
			}),
		);
	});

	it("records its model call against the chat it was made for", async () => {
		generateText.mockResolvedValue({
			text: JSON.stringify({ needsClarification: false }),
		});
		getAIModel.mockClear();

		await analyzeIntentClarityActivity({
			message: "deploy it",
			userId: "u",
			conversationId: "conv-1",
			frameId: "frame-1",
		});
		await analyzeIntentClarityActivity({
			message: "deploy it",
			userId: "u",
		});

		expect(getAIModel.mock.calls[0][1]).toMatchObject({
			conversationId: "conv-1",
			frameId: "frame-1",
		});
		expect(getAIModel.mock.calls[1][1]).not.toHaveProperty(
			"conversationId",
		);
		expect(getAIModel.mock.calls[1][1]).not.toHaveProperty("frameId");
		expect(getAIModel.mock.calls[0][1]).not.toHaveProperty(
			"workflowExecutionId",
		);
	});

	it("returns needsClarification:false when the model judges the request clear", async () => {
		generateText.mockResolvedValue({
			text: JSON.stringify({
				needsClarification: false,
				reasoning: "clear enough to act",
			}),
		});

		const res = await analyzeIntentClarityActivity({
			message: "add a dark-mode toggle to the settings page",
			userId: "u",
		});

		expect(res.needsClarification).toBe(false);
	});

	it("does not pause when the model flags ambiguity but supplies no question", async () => {
		generateText.mockResolvedValue({
			text: JSON.stringify({ needsClarification: true, question: "   " }),
		});

		const res = await analyzeIntentClarityActivity({
			message: "do the thing",
			userId: "u",
		});

		expect(res.needsClarification).toBe(false);
	});

	it("is fail-safe: returns needsClarification:false when the model call throws", async () => {
		generateText.mockRejectedValue(new Error("provider unavailable"));

		const res = await analyzeIntentClarityActivity({
			message: "anything",
			userId: "u",
		});

		expect(res.needsClarification).toBe(false);
	});

	it("returns needsClarification:false when the model output has no JSON object", async () => {
		generateText.mockResolvedValue({
			text: "Sorry, I can't structure that.",
		});

		const res = await analyzeIntentClarityActivity({
			message: "anything",
			userId: "u",
		});

		expect(res.needsClarification).toBe(false);
	});

	it("drops non-string / empty options entries", async () => {
		generateText.mockResolvedValue({
			text: JSON.stringify({
				needsClarification: true,
				question: "Pick one",
				options: ["valid", "", 42, "  trimmed  "],
			}),
		});

		const res = await analyzeIntentClarityActivity({
			message: "ambiguous",
			userId: "u",
		});

		expect(res.needsClarification).toBe(true);
		expect(res.options).toEqual(["valid", "trimmed"]);
	});

	// The gate used to be called with only the current message, so it re-asked
	// questions the conversation had already answered (Fizzy #2406). These pin
	// that the conversation actually reaches the model, and that the prompt
	// tells it what to do with it — in BOTH directions, since suppressing a
	// genuinely needed question is also a failure (AC-3).
	describe("conversation context", () => {
		const clearResponse = JSON.stringify({
			needsClarification: false,
			reasoning: "clear",
		});

		function promptFor(call: unknown) {
			const args = call as {
				instructions: string;
				messages: Array<{ content: string }>;
			};
			return {
				instructions: args.instructions,
				user: args.messages[0].content,
			};
		}

		it("sends the conversation to the model, ahead of the request", async () => {
			generateText.mockResolvedValue({ text: clearResponse });

			await analyzeIntentClarityActivity({
				message: "generate 10 of them",
				conversationSummary:
					"User: Let's talk about Fabric Open source\nAssistant: Sure.",
				userId: "u",
			});

			const { user } = promptFor(generateText.mock.calls[0][0]);
			expect(user).toContain("## Conversation so far");
			expect(user).toContain("Let's talk about Fabric Open source");
			// Context must precede the request, or the reviewer anchors on the
			// bare message and re-asks what the conversation settled.
			expect(user.indexOf("## Conversation so far")).toBeLessThan(
				user.indexOf("## User request"),
			);
		});

		it("omits the conversation section entirely when there is none", async () => {
			generateText.mockResolvedValue({ text: clearResponse });

			await analyzeIntentClarityActivity({
				message: "deploy it",
				userId: "u",
			});

			const { user } = promptFor(generateText.mock.calls[0][0]);
			expect(user).not.toContain("## Conversation so far");
			expect(user).toContain("## User request");
		});

		it("instructs the model never to re-ask what the conversation answered", async () => {
			generateText.mockResolvedValue({ text: clearResponse });

			await analyzeIntentClarityActivity({
				message: "anything",
				userId: "u",
			});

			const { instructions: system } = promptFor(
				generateText.mock.calls[0][0],
			);
			expect(system).toContain("NEVER ask something the conversation");
			expect(system).toContain("Clarification —");
		});

		it("still instructs the model to ask when the conversation does not settle it", async () => {
			generateText.mockResolvedValue({ text: clearResponse });

			await analyzeIntentClarityActivity({
				message: "anything",
				userId: "u",
			});

			const { instructions: system } = promptFor(
				generateText.mock.calls[0][0],
			);
			// Guards AC-3: the fix must not turn into blanket suppression.
			expect(system).toContain("do NOT stay silent on a real gap");
		});

		it("sends the attached project ahead of the request (Fizzy #2040, F41)", async () => {
			generateText.mockResolvedValue({ text: clearResponse });

			await analyzeIntentClarityActivity({
				message: "list the meeting transcripts for this project",
				projectContext: "Attached project: Example Portal",
				userId: "u",
			});

			const { user } = promptFor(generateText.mock.calls[0][0]);
			expect(user).toContain(
				"## Project context\nAttached project: Example Portal",
			);
			expect(user.indexOf("## Project context")).toBeLessThan(
				user.indexOf("## User request"),
			);
		});

		it("tells the model that 'this project' means the attached one", async () => {
			generateText.mockResolvedValue({ text: clearResponse });

			await analyzeIntentClarityActivity({
				message: "anything",
				userId: "u",
			});

			const { instructions: system } = promptFor(
				generateText.mock.calls[0][0],
			);
			expect(system).toContain(
				'"This project", "the project", "our project"',
			);
			expect(system).toContain("Never ask which project is meant");
		});

		it("tells the model that F-/US-/B- identifiers name the attached project's roadmap items", async () => {
			generateText.mockResolvedValue({ text: clearResponse });

			await analyzeIntentClarityActivity({
				message: "compare F-003 and F-005",
				userId: "u",
				projectContext: "Attached project: Example Portal",
			});

			const { instructions: system } = promptFor(
				generateText.mock.calls[0][0],
			);
			expect(system).toMatch(
				/"F-12".*"US-7" \(features\).*"B-3" \(bugs\).*name items on that project's roadmap/,
			);
			expect(system).toContain(
				"Never ask what such an identifier is, what kind of item it names or where it lives",
			);
			// The balance survives: a real gap is still asked.
			expect(system).toContain("do NOT stay silent on a real gap");
		});

		// Fizzy #2578: "What does this project's PRD say about auth?" was met
		// with "one PRD or multiple?" — the system can list them itself.
		it("never asks which of the attached project's documents or sources exist", async () => {
			generateText.mockResolvedValue({ text: clearResponse });

			await analyzeIntentClarityActivity({
				message:
					"What does this project's PRD say about authentication?",
				userId: "u",
				projectContext: "Attached project: Example Portal",
			});

			const { instructions: system } = promptFor(
				generateText.mock.calls[0][0],
			);
			expect(system).toContain(
				"Never ask which documents, PRDs, files or sources exist",
			);
			expect(system).toContain("do NOT stay silent on a real gap");
		});

		it("still asks when the model judges the conversation insufficient", async () => {
			generateText.mockResolvedValue({
				text: JSON.stringify({
					needsClarification: true,
					question: "Which project should I target?",
					options: ["Project A", "Project B"],
				}),
			});

			const res = await analyzeIntentClarityActivity({
				message: "ship it",
				conversationSummary: "User: hello\nAssistant: hi",
				userId: "u",
			});

			expect(res.needsClarification).toBe(true);
			expect(res.question).toBe("Which project should I target?");
		});

		// Without the organization the gate asked "which company?" for "our
		// company", although the Advisor can search its company context
		// (Fizzy #2719).
		it("sends the organization ahead of the project and the request", async () => {
			generateText.mockResolvedValue({ text: clearResponse });

			await analyzeIntentClarityActivity({
				message: "What case studies does our company have?",
				organizationContext:
					'- This chat works for the organization "Example Org".',
				projectContext: "Attached project: Example Portal",
				userId: "u",
			});

			const { user } = promptFor(generateText.mock.calls[0][0]);
			expect(user).toContain(
				'## Organization context\n- This chat works for the organization "Example Org".',
			);
			expect(user.indexOf("## Organization context")).toBeLessThan(
				user.indexOf("## Project context"),
			);
			expect(user.indexOf("## Project context")).toBeLessThan(
				user.indexOf("## User request"),
			);
		});

		it("omits the organization section when there is none", async () => {
			generateText.mockResolvedValue({ text: clearResponse });

			await analyzeIntentClarityActivity({
				message: "What case studies does our company have?",
				userId: "u",
			});

			const { user } = promptFor(generateText.mock.calls[0][0]);
			expect(user).not.toContain("## Organization context");
		});

		it("tells the model that 'our company' means the organization, and nothing more", async () => {
			generateText.mockResolvedValue({ text: clearResponse });

			await analyzeIntentClarityActivity({
				message: "anything",
				organizationContext:
					'- This chat works for the organization "Example Org".',
				userId: "u",
			});

			const { instructions: system } = promptFor(
				generateText.mock.calls[0][0],
			);
			expect(system).toContain(
				'"Our company", "our organization" and similar explicit references to the user\'s own company mean that organization',
			);
			// "We" can be a client's team; only the explicit phrases are fixed.
			expect(system).toContain(
				'"We" and "us" are read in the conversation\'s context like any other reference',
			);
			// A client or partner the conversation does not name is still a
			// question worth asking.
			expect(system).toContain(
				"A request about another company (a client, prospect, partner or competitor) that the conversation does not name is judged as usual.",
			);
			// Searching finds the material; it does not pick one of several
			// case studies that would lead to different work.
			expect(system).toContain(
				"Never ask what material exists or where it is.",
			);
			expect(system).toContain(
				"when several would lead to materially different work, asking is fine",
			);
			expect(system).toContain("do NOT stay silent on a real gap");
		});

		it("leaves the prompt as it was for a turn without organization context", async () => {
			generateText.mockResolvedValue({ text: clearResponse });

			await analyzeIntentClarityActivity({
				message: "What case studies does our company have?",
				userId: "u",
			});

			const { instructions: system } = promptFor(
				generateText.mock.calls[0][0],
			);
			expect(system).not.toContain("Organization context");
			expect(system).not.toContain("never ask which company");
		});

		it("takes the preload's company-context hint as it is", async () => {
			generateText.mockResolvedValue({ text: clearResponse });
			const hint = `COMPANY CONTEXT:\n${companyContextHintLine("Example Org")}`;

			await analyzeIntentClarityActivity({
				message: "What case studies does our company have?",
				organizationContext: hint,
				userId: "u",
			});

			const { user } = promptFor(generateText.mock.calls[0][0]);
			expect(user).toContain(`## Organization context\n${hint}\n\n`);
			expect(user).toContain('the organization "Example Org"');
		});
	});

	// "In one short sentence, what can Fabric do?" was met with "Which
	// Fabric do you mean? Microsoft Fabric / Fabric.js": the reviewer did not
	// know it runs inside a product called Fabric.
	describe("the Fabric rule", () => {
		const clearResponse = JSON.stringify({ needsClarification: false });
		const MESSAGE = "in one short sentence, what can Fabric do?";

		function instructions(callIndex = 0) {
			return (
				generateText.mock.calls[callIndex][0] as {
					instructions: string;
				}
			).instructions;
		}

		it("sends the rule when FABRIC_SELF_KNOWLEDGE is on", async () => {
			generateText.mockResolvedValue({ text: clearResponse });
			resolveIntakeRule.mockResolvedValue(
				FABRIC_SELF_KNOWLEDGE_INTAKE_FALLBACK_BODY,
			);

			await analyzeIntentClarityActivity({
				message: MESSAGE,
				userId: "u",
				organizationId: "org-1",
				projectId: "project-1",
			});

			expect(resolveIntakeRule).toHaveBeenCalledWith({
				userId: "u",
				organizationId: "org-1",
				projectId: "project-1",
			});
			const system = instructions();
			expect(system).toContain(
				FABRIC_SELF_KNOWLEDGE_INTAKE_FALLBACK_BODY,
			);
			expect(system).toContain("Never ask which Fabric is meant.");
			// The rule sits with the other rules, before the balance clause.
			expect(
				system.indexOf(FABRIC_SELF_KNOWLEDGE_INTAKE_FALLBACK_BODY),
			).toBeLessThan(system.indexOf("That said, do NOT stay silent"));
		});

		it("sends it beside the organization rule when both apply", async () => {
			generateText.mockResolvedValue({ text: clearResponse });
			resolveIntakeRule.mockResolvedValue(
				FABRIC_SELF_KNOWLEDGE_INTAKE_FALLBACK_BODY,
			);

			await analyzeIntentClarityActivity({
				message: MESSAGE,
				organizationContext:
					'- This chat works for the organization "Example Org".',
				userId: "u",
			});

			const system = instructions();
			expect(system).toContain('"Our company", "our organization"');
			expect(system).toContain(
				FABRIC_SELF_KNOWLEDGE_INTAKE_FALLBACK_BODY,
			);
			expect(system).toContain(
				`asking is fine.\n\n${FABRIC_SELF_KNOWLEDGE_INTAKE_FALLBACK_BODY}\n\nThat said, do NOT stay silent`,
			);
		});

		it("leaves the prompt byte-for-byte as before when the flag is off", async () => {
			generateText.mockResolvedValue({ text: clearResponse });
			await analyzeIntentClarityActivity({
				message: MESSAGE,
				userId: "u",
			});
			await analyzeIntentClarityActivity({
				message: MESSAGE,
				organizationContext: "- Example Org.",
				userId: "u",
			});

			expect(instructions(0)).not.toContain("Fabric");
			expect(instructions(1)).not.toContain("Fabric");
			// Nothing is inserted between the project rules and the balance
			// clause, as before the rule existed.
			expect(instructions(0)).toContain(
				"reads every match when there is more than one.\n\nThat said, do NOT stay silent",
			);
			expect(instructions(1)).toContain(
				'more than one.\n\n"Organization context" names',
			);
			expect(instructions(1)).toContain(
				"asking is fine.\n\nThat said, do NOT stay silent",
			);
		});

		it("still sends the rule when the model call fails, and stays fail-safe", async () => {
			generateText.mockRejectedValue(new Error("provider unavailable"));
			resolveIntakeRule.mockResolvedValue(
				FABRIC_SELF_KNOWLEDGE_INTAKE_FALLBACK_BODY,
			);

			const res = await analyzeIntentClarityActivity({
				message: MESSAGE,
				userId: "u",
			});

			expect(res.needsClarification).toBe(false);
			expect(instructions()).toContain(
				FABRIC_SELF_KNOWLEDGE_INTAKE_FALLBACK_BODY,
			);
		});

		it("is asked for the per-step check too, which sends no organization context", async () => {
			generateText.mockResolvedValue({ text: clearResponse });
			resolveIntakeRule.mockResolvedValue(
				FABRIC_SELF_KNOWLEDGE_INTAKE_FALLBACK_BODY,
			);

			await analyzeIntentClarityActivity({
				message: "Summarize what Fabric offers for onboarding",
				projectContext: "Attached project: Example Portal",
				conversationSummary: "User: what can Fabric do?",
				userId: "u",
			});

			expect(instructions()).toContain(
				FABRIC_SELF_KNOWLEDGE_INTAKE_FALLBACK_BODY,
			);
			expect(instructions()).not.toContain('"Our company"');
		});
	});
});
