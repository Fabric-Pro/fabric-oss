/**
 * The gateway tools that investigate a pending backlog proposal and read the
 * stored result: the MCP side of the one implementation in
 * `@repo/api/modules/projects/lib/proposal-investigation`. Starting needs
 * story-update rights and asks the person each time (it spends AI credits);
 * reading needs read access. The handlers live in `platform-tools`.
 */

import { defineFabricTools } from "@repo/temporal/fabric-tool-definition";

const properties = {
	projectId: { type: "string" },
	proposalId: { type: "string", description: "From the Proposal Inbox" },
};

export const PROPOSAL_INVESTIGATION_TOOL_DEFINITIONS = defineFabricTools([
	{
		name: "fabric_investigate_proposal",
		description:
			"Investigates a pending proposal against the project's code and context in the background; findings go on the proposal.",
		inputSchema: {
			type: "object",
			properties: {
				...properties,
				changeIndexes: {
					type: "array",
					items: { type: "integer" },
					description:
						"Only these items; omit for the scored selection",
				},
			},
			required: ["projectId", "proposalId"],
			additionalProperties: false,
		},
		scope: "features:write",
		confirm: "always",
		annotations: {
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: true,
		},
	},
	{
		name: "fabric_get_proposal_investigation",
		description:
			"A pending proposal's investigation: findings, file/line evidence, proposed text, bug verdicts.",
		inputSchema: {
			type: "object",
			properties,
			required: ["projectId", "proposalId"],
			additionalProperties: false,
		},
		scope: "features:read",
		annotations: { readOnlyHint: true },
	},
	{
		name: "fabric_pre_investigate_feature",
		description:
			"Pre-investigates a feature or bug against the project's code and context in the background; findings go on the item.",
		inputSchema: {
			type: "object",
			properties: {
				projectId: { type: "string" },
				featureId: { type: "string" },
			},
			required: ["projectId", "featureId"],
			additionalProperties: false,
		},
		scope: "features:write",
		confirm: "always",
		annotations: {
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: true,
		},
	},
	{
		name: "fabric_get_feature_pre_investigation",
		description:
			"A feature's or bug's pre-investigation: need score, findings, file/line evidence, proposed text.",
		inputSchema: {
			type: "object",
			properties: {
				projectId: { type: "string" },
				featureId: { type: "string" },
			},
			required: ["projectId", "featureId"],
			additionalProperties: false,
		},
		scope: "features:read",
		annotations: { readOnlyHint: true },
	},
]);
