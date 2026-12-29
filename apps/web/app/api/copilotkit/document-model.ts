import { CHATGPT_PLAN_MODEL_OVERRIDE_PREFIX } from "@repo/agent-types/chatgpt-plan-fetch";
import { resolveOllamaPick } from "@repo/ai/lib/ollama-servers";
import { listAvailableModels } from "@repo/api/modules/ai-config/lib/available-models";
import { assertSessionOrganizationPermission } from "@repo/api/orpc/middleware/require-permission";
import { Permissions } from "@repo/permissions";

// The URL carries a catalog id only. Never accept a provider, address, key,
// or arbitrary deployment name. Document access is checked before this gate.
export async function allowsDocumentModel(input: {
	userId: string;
	organizationId: string;
	activeOrganizationId?: string | null;
	impersonatedBy?: string | null;
	agentId: unknown;
	documentId: string | null;
	pick: string;
}) {
	const { userId, organizationId, pick } = input;
	if (
		!input.documentId ||
		input.agentId !== "project_document_generator" ||
		organizationId !== input.activeOrganizationId ||
		input.impersonatedBy ||
		!pick ||
		pick.length > 200
	) {
		return false;
	}
	try {
		await assertSessionOrganizationPermission(
			Permissions.ORG_AI_CONFIG_READ,
			{ userId, activeOrganizationId: organizationId },
		);
		const catalog = await listAvailableModels({
			userId,
			organizationId,
			sessionOrganizationId: organizationId,
			taskType: "TOOL_CALLING",
		});
		if (catalog.usingPersonalFallback) {
			return false;
		}
		const plan = catalog.chatgptPlan;
		if (plan) {
			return (
				!plan.spent &&
				plan.models.some(
					(m) =>
						CHATGPT_PLAN_MODEL_OVERRIDE_PREFIX + m.canonicalName ===
						pick,
				)
			);
		}
		if (pick.startsWith("ollama:")) {
			await resolveOllamaPick(pick, userId, organizationId);
			return true;
		}
		if (
			pick.startsWith(CHATGPT_PLAN_MODEL_OVERRIDE_PREFIX) ||
			!catalog.defaultProvider ||
			catalog.configuredProviders.some(
				(p) =>
					p.provider === catalog.defaultProvider && p.hasFixedModel,
			)
		) {
			return false;
		}
		return catalog.models.some((m) => m.canonicalName === pick);
	} catch {
		return false;
	}
}
