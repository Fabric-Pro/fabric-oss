import type { PreloadedResources } from "./types";

export const STELLA_TURN_PATCH = "orch-stella-turn-v1";
export const DELEGATION_PREFIX = "delegate_to_";

// Use the registered skill, not agent descriptions, endpoint names or
// retrieved content, to decide which specialist to offer on the first call.
// A miss still has the normal search_tools path.
function words(text: string) {
	return (
		text
			.toLowerCase()
			.replace(/user stor(?:y|ies)/g, "story")
			.replace(/technical spec(?:ification)?s?/g, "tech spec")
			.replace(/product requirements? document/g, "prd")
			.replace(
				/\b(?:draft|write|make|generate|prepare|produce|create|build)\b/g,
				"create",
			)
			.replace(
				/\b(?:improve|enhance|refine|optimize|rewrite)\b/g,
				"improve",
			)
			.match(/[a-z0-9]+/g) ?? []
	);
}

export function preferredSpecialist(
	question: string,
	agents: PreloadedResources["agents"],
	enabled: string[] | null | undefined,
) {
	if (
		!question ||
		question.length > 2000 ||
		/\b(?:never|no|not|without|avoid|explain|instead|what|why|how|example|sample|pretend|locally|only)\b|n['’]t\b|[`<>]/i.test(
			question,
		)
	) {
		return;
	}
	const tokens = new Set(words(question));
	const matches = new Map<string, string>();
	for (const agent of agents) {
		if (
			!agent.systemSpecialist ||
			!agent.endpoint ||
			!/^[a-zA-Z0-9_-]{1,52}$/.test(agent.agentId) ||
			(enabled != null &&
				(!Array.isArray(enabled) || !enabled.includes(agent.agentId)))
		) {
			continue;
		}
		const skills = agent.capabilities?.skills;
		if (!Array.isArray(skills)) {
			continue;
		}
		for (const skill of skills.slice(0, 32)) {
			if (typeof skill?.name !== "string" || skill.name.length > 80) {
				continue;
			}
			const terms = words(skill.name);
			if (terms.length >= 2 && terms.every((term) => tokens.has(term))) {
				matches.set(agent.agentId, skill.name);
				break;
			}
		}
	}
	// Ambiguous matches belong to the model's normal discovery step.
	if (matches.size === 1) {
		const [agentId, skill] = [...matches][0];
		return { agentId, skill };
	}
}

export function delegationDefinition(description: string) {
	return {
		description,
		inputSchema: {
			type: "object",
			properties: {
				message: {
					type: "string",
					description:
						"Detailed task description to delegate to this agent. Be specific about what you need done.",
				},
			},
			required: ["message"],
		},
	};
}
