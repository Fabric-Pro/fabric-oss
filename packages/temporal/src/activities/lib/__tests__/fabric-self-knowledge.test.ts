import {
	FABRIC_SELF_KNOWLEDGE_FALLBACK_BODY,
	FABRIC_SELF_KNOWLEDGE_INTAKE_AGENT_KEY,
	FABRIC_SELF_KNOWLEDGE_INTAKE_FALLBACK_BODY,
	FABRIC_SELF_KNOWLEDGE_PROMPT_AGENT_KEY,
} from "@repo/utils/fabric-self-knowledge-prompt";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	isFeatureEnabledOrDefault: vi.fn(),
	getBoundPromptForAgent: vi.fn(),
	warn: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	isFeatureEnabledOrDefault: mocks.isFeatureEnabledOrDefault,
	getBoundPromptForAgent: mocks.getBoundPromptForAgent,
}));
vi.mock("@repo/logs", () => ({
	logger: { info: vi.fn(), warn: mocks.warn, error: vi.fn() },
}));

import {
	resolveFabricSelfKnowledgeHint,
	resolveFabricSelfKnowledgeIntakeRule,
} from "../fabric-self-knowledge";

const SCOPE = { userId: "user-1", organizationId: "org-1" };

function bound(content: string) {
	return {
		format: "HANDLEBARS",
		version: { content, version: 3 },
	};
}

beforeEach(() => {
	mocks.isFeatureEnabledOrDefault.mockReset().mockResolvedValue(true);
	mocks.getBoundPromptForAgent.mockReset().mockResolvedValue(null);
	mocks.warn.mockReset();
});

describe("resolveFabricSelfKnowledgeHint", () => {
	it("omits only stock product documentation on a standalone explanation", async () => {
		const input = {
			...SCOPE,
			docsToolAvailable: true,
			omitStockHint: true,
		};
		expect(await resolveFabricSelfKnowledgeHint(input)).toBeNull();
		mocks.getBoundPromptForAgent.mockResolvedValueOnce(
			bound(FABRIC_SELF_KNOWLEDGE_FALLBACK_BODY),
		);
		expect(await resolveFabricSelfKnowledgeHint(input)).toBeNull();
		mocks.getBoundPromptForAgent.mockResolvedValueOnce(
			bound("Team instructions."),
		);
		expect(await resolveFabricSelfKnowledgeHint(input)).toBe(
			"Team instructions.",
		);
	});
	it("uses Stella on old stock bindings without renaming custom text", async () => {
		const oldLine = "- Genie is the conversation for the organization.";
		const previous = FABRIC_SELF_KNOWLEDGE_FALLBACK_BODY.replace(
			"- Stella is the workspace assistant.",
			oldLine,
		);
		mocks.getBoundPromptForAgent.mockResolvedValueOnce(bound(previous));
		const input = { ...SCOPE, docsToolAvailable: false };
		const hint = await resolveFabricSelfKnowledgeHint(input);
		expect(hint).toContain("Stella is the workspace assistant");
		expect(hint).not.toContain("Genie");
		mocks.getBoundPromptForAgent.mockResolvedValueOnce(bound(oldLine));
		expect(await resolveFabricSelfKnowledgeHint(input)).toBe(oldLine);
	});

	it("returns the default hint, naming the docs tool, when the turn has it", async () => {
		const hint = await resolveFabricSelfKnowledgeHint({
			...SCOPE,
			docsToolAvailable: true,
		});

		expect(hint).toContain("You run inside Fabric");
		expect(hint).toContain("call fabric_search_docs");
		expect(mocks.isFeatureEnabledOrDefault).toHaveBeenCalledWith(
			"FABRIC_SELF_KNOWLEDGE",
			"org-1",
		);
		expect(mocks.getBoundPromptForAgent).toHaveBeenCalledWith(
			expect.objectContaining({
				agentName: FABRIC_SELF_KNOWLEDGE_PROMPT_AGENT_KEY,
				userId: "user-1",
				organizationId: "org-1",
			}),
		);
	});

	it("never names the tool when the turn does not have it", async () => {
		const hint = await resolveFabricSelfKnowledgeHint({
			...SCOPE,
			docsToolAvailable: false,
		});

		expect(hint).toContain("You run inside Fabric");
		expect(hint).not.toContain("fabric_search_docs");
	});

	it("uses the organization's bound prompt", async () => {
		mocks.getBoundPromptForAgent.mockResolvedValue(
			bound("Bound hint{{#if docs_tool_available}} with docs{{/if}}."),
		);

		await expect(
			resolveFabricSelfKnowledgeHint({
				...SCOPE,
				docsToolAvailable: true,
			}),
		).resolves.toBe("Bound hint with docs.");
	});

	it("returns null without reading a prompt when the flag is off", async () => {
		mocks.isFeatureEnabledOrDefault.mockResolvedValue(false);

		await expect(
			resolveFabricSelfKnowledgeHint({
				...SCOPE,
				docsToolAvailable: true,
			}),
		).resolves.toBeNull();
		expect(mocks.getBoundPromptForAgent).not.toHaveBeenCalled();
	});

	it("falls back to the default hint when the prompt cannot be read", async () => {
		mocks.getBoundPromptForAgent.mockRejectedValue(new Error("db down"));

		const hint = await resolveFabricSelfKnowledgeHint({
			...SCOPE,
			docsToolAvailable: true,
		});

		expect(hint).toContain("You run inside Fabric");
		expect(mocks.warn).toHaveBeenCalled();
	});
});

describe("resolveFabricSelfKnowledgeIntakeRule", () => {
	it("returns the default rule when nothing is bound", async () => {
		await expect(resolveFabricSelfKnowledgeIntakeRule(SCOPE)).resolves.toBe(
			FABRIC_SELF_KNOWLEDGE_INTAKE_FALLBACK_BODY,
		);
		expect(mocks.getBoundPromptForAgent).toHaveBeenCalledWith(
			expect.objectContaining({
				agentName: FABRIC_SELF_KNOWLEDGE_INTAKE_AGENT_KEY,
			}),
		);
	});

	it("returns null when the flag is off", async () => {
		mocks.isFeatureEnabledOrDefault.mockResolvedValue(false);

		await expect(
			resolveFabricSelfKnowledgeIntakeRule(SCOPE),
		).resolves.toBeNull();
	});

	it("returns the default rule when the prompt cannot be read", async () => {
		mocks.getBoundPromptForAgent.mockRejectedValue(new Error("db down"));

		await expect(resolveFabricSelfKnowledgeIntakeRule(SCOPE)).resolves.toBe(
			FABRIC_SELF_KNOWLEDGE_INTAKE_FALLBACK_BODY,
		);
	});
});
