import { describe, expect, it } from "vitest";
import {
	FABRIC_SELF_KNOWLEDGE_FALLBACK_BODY,
	FABRIC_SELF_KNOWLEDGE_INTAKE_AGENT_KEY,
	FABRIC_SELF_KNOWLEDGE_INTAKE_FALLBACK_BODY,
	FABRIC_SELF_KNOWLEDGE_PROMPT_AGENT_KEY,
	isPlatformManagedPromptAgent,
	PLATFORM_MANAGED_PROMPT_AGENT_KEYS,
} from "../lib/fabric-self-knowledge-prompt";
import { renderTemplate } from "../template-renderer";

const render = async (template: string, variables: Record<string, unknown>) => {
	const result = await renderTemplate({
		format: "HANDLEBARS",
		template,
		variables,
		escape: false,
	});
	expect(result.error).toBeUndefined();
	return result.rendered;
};

describe("agent keys", () => {
	it("are the exact strings the seed, the catalog and the activities share", () => {
		expect(FABRIC_SELF_KNOWLEDGE_PROMPT_AGENT_KEY).toBe(
			"assistant_fabric_self_knowledge",
		);
		expect(FABRIC_SELF_KNOWLEDGE_INTAKE_AGENT_KEY).toBe(
			"orchestrator_fabric_intake_rule",
		);
	});

	it("are the platform-managed agents, and no other agent is", () => {
		expect([...PLATFORM_MANAGED_PROMPT_AGENT_KEYS].sort()).toEqual(
			[
				FABRIC_SELF_KNOWLEDGE_PROMPT_AGENT_KEY,
				FABRIC_SELF_KNOWLEDGE_INTAKE_AGENT_KEY,
			].sort(),
		);
		expect(
			isPlatformManagedPromptAgent(
				FABRIC_SELF_KNOWLEDGE_PROMPT_AGENT_KEY,
			),
		).toBe(true);
		expect(
			isPlatformManagedPromptAgent(
				FABRIC_SELF_KNOWLEDGE_INTAKE_AGENT_KEY,
			),
		).toBe(true);
		expect(isPlatformManagedPromptAgent("document_generator")).toBe(false);
	});
});

describe("the default Fabric product knowledge", () => {
	it("tells the model to search the docs and cite them when it has the tool", async () => {
		const rendered = await render(FABRIC_SELF_KNOWLEDGE_FALLBACK_BODY, {
			docs_tool_available: true,
		});

		expect(rendered).toContain("You run inside Fabric");
		expect(rendered).toContain("Never ask which Fabric is meant.");
		expect(rendered).toContain("call fabric_search_docs");
		expect(rendered).toContain("[Title](URL)");
		expect(rendered).toContain(
			"say that you could not find it in Fabric's documentation",
		);
		expect(rendered).toContain("never from Fabric's documentation");
	});

	it("never names the tool when the turn does not have it", async () => {
		const rendered = await render(FABRIC_SELF_KNOWLEDGE_FALLBACK_BODY, {
			docs_tool_available: false,
		});

		expect(rendered).not.toContain("fabric_search_docs");
		expect(rendered).toContain("You run inside Fabric");
		expect(rendered).toContain("Never present a guess");
	});
});

describe("the default intake rule", () => {
	it("makes a question about Fabric itself clear without closing other questions", () => {
		expect(FABRIC_SELF_KNOWLEDGE_INTAKE_FALLBACK_BODY).toContain(
			"Never ask which Fabric is meant.",
		);
		expect(FABRIC_SELF_KNOWLEDGE_INTAKE_FALLBACK_BODY).toContain(
			"A question about Fabric itself",
		);
		expect(FABRIC_SELF_KNOWLEDGE_INTAKE_FALLBACK_BODY).toContain(
			"Any other ambiguity in the request is judged as usual.",
		);
	});
});

describe("the other-Fabric exception", () => {
	const EXCEPTION = "for example a project about Microsoft Fabric";

	it.each([true, false])(
		"is in the product hint (docs tool %s) and the intake rule",
		async (docsToolAvailable) => {
			const rendered = await render(FABRIC_SELF_KNOWLEDGE_FALLBACK_BODY, {
				docs_tool_available: docsToolAvailable,
			});

			expect(rendered).toContain(EXCEPTION);
			expect(FABRIC_SELF_KNOWLEDGE_INTAKE_FALLBACK_BODY).toContain(
				EXCEPTION,
			);
		},
	);
});
