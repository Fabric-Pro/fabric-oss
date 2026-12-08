/**
 * The work item category tools Fabric's own chat offers its model, so a person
 * can work out a category's AI instruction and value descriptions with the
 * Fabric Agent ("Assist" in project settings), and have it read, set or fill
 * the categories of work items ("set Area where it is missing"). The gateway
 * serves them to every client; only `fabric_suggest_category_instruction`
 * stays gateway-only in `platform-tools`. Saving a category's settings and
 * every AI fill ask the person each time; setting an item's values is an
 * ordinary item edit.
 */

import { defineFabricTools, TOOL_ANNOTATIONS } from "./fabric-tool-definition";

const projectId = { type: "string", minLength: 1, maxLength: 128 };
const featureId = { type: "string", minLength: 1, maxLength: 128 };
const categoryKeys = {
	type: "array",
	maxItems: 20,
	items: { type: "string", minLength: 1, maxLength: 20 },
};
const categoryKey = {
	type: "string",
	minLength: 1,
	maxLength: 20,
	description: "Category key from fabric_list_categories, e.g. area",
};

export const FABRIC_CATEGORY_TOOL_DEFINITIONS = defineFabricTools([
	{
		name: "fabric_list_categories",
		description:
			"Lists work item categories (Area first) with values, spellings, descriptions, instruction and auto-fill settings; reuse existing values.",
		inputSchema: {
			type: "object",
			properties: { projectId },
			required: ["projectId"],
			additionalProperties: false,
		},
		annotations: TOOL_ANNOTATIONS.read,
		scope: "features:read",
	},
	{
		name: "fabric_update_category",
		description:
			"Saves a category's AI instruction, autoFill, allowNewValues and value descriptions (a described value that does not exist is added). Asks the person first.",
		inputSchema: {
			type: "object",
			properties: {
				projectId,
				categoryKey,
				instruction: {
					type: ["string", "null"],
					maxLength: 4000,
					description: "How the AI chooses values; null clears it.",
				},
				autoFill: { type: "boolean" },
				allowNewValues: { type: "boolean" },
				valueDescriptions: {
					type: "array",
					maxItems: 50,
					items: {
						type: "object",
						properties: {
							name: {
								type: "string",
								minLength: 1,
								maxLength: 60,
							},
							description: { type: "string", maxLength: 500 },
						},
						required: ["name", "description"],
						additionalProperties: false,
					},
				},
			},
			required: ["projectId", "categoryKey"],
			additionalProperties: false,
		},
		annotations: TOOL_ANNOTATIONS.idempotentWrite,
		scope: "features:write",
		confirm: "always",
	},
	{
		name: "fabric_resolve_category_value",
		description:
			"Existing category value a name matches (case, plural, spellings ignored), else null.",
		inputSchema: {
			type: "object",
			properties: {
				projectId,
				categoryKey,
				name: { type: "string", minLength: 1, maxLength: 60 },
			},
			required: ["projectId", "categoryKey", "name"],
			additionalProperties: false,
		},
		annotations: TOOL_ANNOTATIONS.read,
		scope: "features:read",
	},
	{
		name: "fabric_set_feature_categories",
		description:
			"Sets a feature/bug's values for one category (e.g. Area). Names resolve first; allowCreate adds unmatched ones.",
		inputSchema: {
			type: "object",
			properties: {
				projectId,
				featureId,
				categoryKey,
				values: {
					type: "array",
					maxItems: 20,
					items: {
						type: "object",
						properties: {
							id: { type: "string", maxLength: 128 },
							name: { type: "string", maxLength: 60 },
						},
						additionalProperties: false,
					},
				},
				allowCreate: { type: "boolean", default: false },
			},
			required: ["projectId", "featureId", "categoryKey", "values"],
			additionalProperties: false,
		},
		annotations: TOOL_ANNOTATIONS.idempotentWrite,
		scope: "features:write",
	},
	{
		name: "fabric_fill_feature_categories",
		description:
			"Fills a feature/bug's categories with AI by each category's instruction; keeps values a person set.",
		inputSchema: {
			type: "object",
			properties: { projectId, featureId, categoryKeys },
			required: ["projectId", "featureId"],
			additionalProperties: false,
		},
		annotations: TOOL_ANNOTATIONS.idempotentWrite,
		scope: "features:write",
		confirm: "always",
	},
	{
		name: "fabric_refill_categories",
		description:
			"Refills categories of existing features/bugs with AI in the background; keeps values a person set.",
		inputSchema: {
			type: "object",
			properties: {
				projectId,
				categoryKeys,
				includeClosed: { type: "boolean" },
			},
			required: ["projectId"],
			additionalProperties: false,
		},
		annotations: TOOL_ANNOTATIONS.idempotentWrite,
		scope: "features:write",
		confirm: "always",
	},
	{
		name: "fabric_get_category_refill",
		description: "Latest category refill: status and counts.",
		inputSchema: {
			type: "object",
			properties: { projectId },
			required: ["projectId"],
			additionalProperties: false,
		},
		annotations: TOOL_ANNOTATIONS.read,
		scope: "features:read",
	},
]);

export type FabricCategoryToolName =
	(typeof FABRIC_CATEGORY_TOOL_DEFINITIONS)[number]["name"];
