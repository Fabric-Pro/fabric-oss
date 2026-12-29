import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function readSource(relativePath: string): string {
	return readFileSync(join(process.cwd(), relativePath), "utf-8");
}

describe("Stella chat options", () => {
	it("locks research for saved and agent conversations", () => {
		const source = readSource(
			"modules/saas/agents/components/fabric-ai/FabricAIClient.tsx",
		);
		expect(source).toMatch(
			/const engineLockedToConversation =\s*Boolean\(activeConversationId\) \|\| isAgentInstanceMode/,
		);
		expect(source).toContain("locked={engineLockedToConversation}");
		expect(source).not.toContain("InterfaceModeToggle");
	});
});

describe("MCP server toggle accessibility", () => {
	const source = readSource(
		"modules/saas/agents/components/OrchestratorConfigPanel.tsx",
	);

	it("names the server the switch belongs to", () => {
		expect(source).toMatch(
			/aria-label=\{`Enable \$\{config\.displayName \?\? "MCP server"\} for this chat`\}/,
		);
	});
});

describe("Stella conversation routing", () => {
	const source = readSource(
		"modules/saas/agents/components/fabric-ai/FabricAIClient.tsx",
	);

	it("picks the engine through resolveChatEngine with the recorded engine", () => {
		expect(source).toMatch(
			/const chatEngine = resolveChatEngine\(\{[\s\S]{0,200}?conversationEngine,/,
		);
		expect(source).toMatch(
			/const restored = restoreFromConversationMetadata\(\s*activeConversation\.metadata,[\s\S]{0,200}?\);[\s\S]{0,300}?setConversationEngine\(restored\.engine\)/,
		);
	});

	it("uses the same effort mapping as the drawer", () => {
		expect(source).toMatch(
			/executionModeOverride=\{stellaExecutionMode\(\s*reasoningMode,?\s*\)\}/,
		);
	});
});
