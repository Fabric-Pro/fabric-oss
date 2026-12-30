/**
 * AI Workflow Generation API
 * Converts natural language descriptions into structured workflows
 * Supports both creation and modification modes
 * Based on Vercel workflow-builder-template pattern
 */

import { getAIModelWithMetadata } from "@repo/ai";
import { enterAiInteractiveContext } from "@repo/ai/lib/chatgpt-plan/interactive-context";
import { findAiUsageLimitError } from "@repo/ai/lib/find-usage-limit-error";
import { computeMaxOutputTokenBudget } from "@repo/ai/lib/output-token-budget";
import { chatGptPlanRefusalToORPCError } from "@repo/api/lib/chatgpt-plan-errors";
import {
	forbiddenOrganizationResponse,
	resolveRequestedOrganization,
} from "@repo/api/lib/requested-organization";
import {
	graphInstructions,
	workflowPromptContext,
} from "@repo/api/lib/workflow-prompt-context";
import { auth } from "@repo/auth";
import { generateText } from "ai";
import { headers } from "next/headers";
import type { NextRequest } from "next/server";
import { z } from "zod";

// Input schema for workflow generation
const GenerateWorkflowSchema = z
	.object({
		prompt: z
			.string()
			.trim()
			.max(4000)
			.min(10, "Prompt must be at least 10 characters"),
		organizationId: z.string().optional(),
		// NEW: Support for modification mode
		existingWorkflow: workflowPromptContext.optional(),
		mode: z.enum(["create", "modify"]).optional().default("create"),
	})
	.refine(
		(input) => input.mode !== "modify" || Boolean(input.existingWorkflow),
		"Select a workflow to modify.",
	);

// Output schema for generated workflow nodes
const WorkflowNodeSchema = z.object({
	id: z.string(),
	type: z.string(),
	position: z.object({
		x: z.number(),
		y: z.number(),
	}),
	data: z.object({
		label: z.string(),
		config: z.record(z.string(), z.unknown()).optional(),
	}),
});

const WorkflowEdgeSchema = z.object({
	id: z.string(),
	source: z.string(),
	target: z.string(),
	sourceHandle: z.string().optional(),
	targetHandle: z.string().optional(),
});

// Schema for node updates (preserves ID, changes config)
const NodeUpdateSchema = z.object({
	nodeId: z.string().describe("The existing node ID to update"),
	newLabel: z.string().optional().describe("New label for the node"),
	newConfig: z
		.record(z.string(), z.unknown())
		.optional()
		.describe("New config values to merge"),
});

// Enhanced response schema supporting both create and modify modes
const GeneratedWorkflowSchema = z.object({
	// Action tells the frontend how to apply changes
	action: z
		.enum(["replace", "update", "append"])
		.describe(
			"replace: replace entire workflow, update: modify existing nodes, append: add new nodes",
		),
	// For 'update' action - which nodes to modify in place
	updates: z
		.array(NodeUpdateSchema)
		.optional()
		.describe("Nodes to update in place (keep same ID, change config)"),
	// For 'append' or 'replace' action - new nodes to add
	nodes: z
		.array(WorkflowNodeSchema)
		.optional()
		.describe("New nodes to add or entire workflow nodes for replace"),
	// For 'append' or 'replace' action - edges
	edges: z
		.array(WorkflowEdgeSchema)
		.optional()
		.describe("Edges for new nodes or entire workflow edges for replace"),
	// Node IDs to remove (for modify mode)
	removals: z
		.array(z.string())
		.optional()
		.describe("Node IDs to remove from the workflow"),
	// Human-readable description
	description: z
		.string()
		.optional()
		.describe("Brief description of changes made"),
});

export async function POST(req: NextRequest) {
	try {
		console.log("[AI Workflow Generation] Request started");

		// Get user session
		const headersList = await headers();
		const session = await auth.api.getSession({
			headers: headersList,
		});

		if (!session?.user) {
			console.log("[AI Workflow Generation] Unauthorized - no session");
			return new Response(JSON.stringify({ error: "Unauthorized" }), {
				status: 401,
				headers: { "Content-Type": "application/json" },
			});
		}
		// This person's own request — or an admin acting as them, which no
		// ChatGPT plan may serve (Fizzy #2939).
		enterAiInteractiveContext({
			userId: session.user.id,
			impersonated: Boolean(session.session.impersonatedBy),
		});

		// Parse request body
		const body = await req.json().catch(() => null);
		const validation = GenerateWorkflowSchema.safeParse(body);

		if (!validation.success) {
			return new Response(
				JSON.stringify({
					error: validation.error.issues.some(
						(issue) => issue.path[0] === "existingWorkflow",
					)
						? "This workflow is too large or incomplete for an AI edit. Edit the step directly."
						: "Enter a workflow description of 10 to 4,000 characters.",
					details: validation.error.issues,
				}),
				{
					status: 400,
					headers: { "Content-Type": "application/json" },
				},
			);
		}

		const {
			prompt,
			organizationId: requestedOrganizationId,
			existingWorkflow,
			mode,
		} = validation.data;

		const userId = session.user.id;

		// The organization picks the AI provider (and its key) that serves
		// this request and the tenant its usage is logged against, so a
		// client-supplied id is honoured only when the caller has a tie to
		// that organization. An omitted id resolves to the session's active
		// organization, tie-checked the same way; neither is a 403 (ADR-018).
		const organizationResolution = await resolveRequestedOrganization({
			userId,
			requestedOrganizationId,
			activeOrganizationId: session.session.activeOrganizationId,
		});
		if (!organizationResolution.ok) {
			console.warn(
				"[AI Workflow Generation] Requested organization refused",
				{ userId, organizationId: requestedOrganizationId },
			);
			return forbiddenOrganizationResponse(organizationResolution);
		}
		const organizationId = organizationResolution.organizationId;

		// The resolved model records its own AiUsageLog row for each provider
		// call, so this route writes none of its own.
		const { model, metadata, trackUsage } = await getAIModelWithMetadata(
			{ taskType: "COMPLEX" },
			{
				userId,
				organizationId,
				// A person is driving this request, so it may run on their own
				// ChatGPT plan where they turned it on (Fizzy #2939).
				planEligible: true,
			},
		);

		// Track provider last-used timestamp (fire-and-forget)
		trackUsage();

		// Generate workflow using AI
		const workflow = await generateWorkflowFromPrompt(
			prompt,
			model,
			metadata,
			mode,
			existingWorkflow,
		);

		console.log("[AI Workflow Generation] Generated workflow:", {
			action: workflow.action,
			nodes: workflow.nodes?.length ?? 0,
			edges: workflow.edges?.length ?? 0,
			updates: workflow.updates?.length ?? 0,
			removals: workflow.removals?.length ?? 0,
		});

		return new Response(JSON.stringify(workflow), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	} catch (error: unknown) {
		// AI usage-limit chokepoint hit a HARD limit, at model resolution or
		// at the check the model repeats before each request (inside the AI
		// SDK's RetryError when it refused a retry). Surface the rich payload
		// so the workflow builder client renders the shared destructive toast.
		const limitError = findAiUsageLimitError(error);
		if (limitError) {
			return new Response(
				JSON.stringify({
					error: limitError.message,
					code: "AI_USAGE_LIMIT_EXCEEDED",
					data: {
						limitId: limitError.limitId,
						dimension: limitError.dimension,
						window: limitError.window,
						used: limitError.used.toString(),
						max: limitError.max.toString(),
						manageLimitsUrl: limitError.manageLimitsUrl,
					},
				}),
				{
					status: 429,
					headers: { "Content-Type": "application/json" },
				},
			);
		}

		const refusal = chatGptPlanRefusalToORPCError(error);
		if (refusal) {
			return Response.json(
				{
					error: refusal.message,
					code: refusal.code,
					data: refusal.data,
				},
				{ status: refusal.status },
			);
		}
		console.error(
			"[AI Workflow Generation] Generation failed",
			error instanceof SyntaxError
				? "parse"
				: error instanceof z.ZodError
					? "schema"
					: "provider",
		);

		return new Response(
			JSON.stringify({
				error: "Could not generate a workflow. Check your AI provider and try again.",
			}),
			{
				status: 500,
				headers: { "Content-Type": "application/json" },
			},
		);
	}
}

// Base system prompt with available node types
const BASE_SYSTEM_PROMPT = `You are a workflow automation expert.

Available node types:
1. trigger - Start point (triggerType: manual, schedule, webhook, event; for schedule also scheduleCron and scheduleTimezone, an IANA time zone such as Europe/Berlin, default UTC)
2. ai-generate-text - Generate text using AI (aiModel, aiPrompt, aiFormat)
3. ai-generate-image - Generate images (imageModel, imagePrompt)
4. firecrawl-scrape - Scrape URL content (url)
5. firecrawl-search - Search the web (query, limit)
6. http-request - Make HTTP requests (method, url)
7. condition - Branch based on conditions (expression)
8. linear-create-ticket - Create Linear ticket (ticketTitle, ticketDescription, priority)
9. linear-find-issues - Find Linear issues (assignee, teamId, status, label)
10. email-send - Send email via Resend (to, subject, body)
11. slack-send - Send Slack message (slackChannel, slackMessage)
12. mcp-tool - Execute MCP server tool (mcpServers, toolName, toolArgs)
13. agent-task - Unattended AI agent that calls the user's MCP servers and writes up a result (prompt, mcpConfigIds, builtInToolNames, outputFormat: html or markdown; outputs html, markdown, text). Label it "Agent Task". Never invent mcpConfigIds; use [] when unknown. A schedule that runs one must fire no more often than every 15 minutes.
14. publish-frame - Save a result as a versioned frame on the project's Artifacts tab (title, content, format, surface: artifact or workspace, mode: new-version or new-frame). Place it after agent-task with content "{{Agent Task.html}}"; label it "Publish Frame".

Position nodes from left to right (x: 0, 250, 500, etc.) with staggered y positions.
Use variable syntax {{NodeLabel.field}} to reference previous node outputs.`;

// System prompt for creating new workflows
const CREATE_SYSTEM_PROMPT = `${BASE_SYSTEM_PROMPT}

You are creating a NEW workflow from scratch.

Response format:
- action: "replace" (always for new workflows)
- nodes: array of all workflow nodes
- edges: array of connections between nodes
- description: brief description of the workflow

Rules:
1. Always start with a trigger node
2. Connect nodes in logical execution order
3. Use descriptive labels for nodes`;

// System prompt for modifying existing workflows
const MODIFY_SYSTEM_PROMPT = `${BASE_SYSTEM_PROMPT}

${graphInstructions}
You are MODIFYING an existing workflow. The user wants to change something specific.

IMPORTANT RULES FOR MODIFICATION:
1. PRESERVE existing node IDs when updating nodes - use the "updates" array
2. Only use "nodes" array for truly NEW nodes that don't exist yet
3. Use "removals" array for nodes to delete
4. Analyze what the user wants to change and make MINIMAL modifications

Response format based on the change type:

For UPDATES to existing nodes (e.g., "change email to different address"):
- action: "update"
- updates: [{nodeId: "existing-id", newConfig: {to: "new@example.com"}}]
- description: what was changed

For ADDING new nodes while keeping existing:
- action: "append"
- nodes: [only the new nodes to add]
- edges: [edges connecting new nodes]
- description: what was added

For REMOVING nodes:
- action: "update"
- removals: ["node-id-to-remove"]
- description: what was removed

For REPLACING entire workflow (only when user explicitly asks):
- action: "replace"
- nodes: [complete new workflow]
- edges: [all new edges]
- description: why workflow was replaced

CRITICAL: When user says things like "change X to Y", "update the email", "modify the message":
- Find the existing node that matches
- Use action: "update" with the updates array
- DO NOT create new duplicate nodes`;

/**
 * Generate workflow from natural language prompt using AI
 * Supports both create and modify modes
 * Returns the validated workflow object
 * Uses generateText instead of generateObject to avoid OpenAI structured output
 * restrictions on z.record (which generates 'propertyNames' — not permitted).
 */
async function generateWorkflowFromPrompt(
	prompt: string,
	model: import("ai").LanguageModel,
	metadata: Parameters<typeof computeMaxOutputTokenBudget>[0],
	mode: "create" | "modify" = "create",
	existingWorkflow?: string,
): Promise<z.infer<typeof GeneratedWorkflowSchema>> {
	// Select system prompt based on mode
	const systemPrompt =
		mode === "modify" ? MODIFY_SYSTEM_PROMPT : CREATE_SYSTEM_PROMPT;

	// Build user prompt
	let userPrompt: string;
	if (mode === "modify" && existingWorkflow) {
		userPrompt = `EXISTING WORKFLOW:
${existingWorkflow}

USER REQUEST: ${prompt}

Analyze the existing workflow and make the requested changes. Remember to use "updates" for modifying existing nodes (keeping their IDs) and only use "nodes" for truly new nodes.

Respond with a JSON object only, no markdown or code fences.`;
	} else {
		userPrompt = `Create a workflow for: ${prompt}

Respond with a JSON object only, no markdown or code fences.`;
	}

	const maxOutputTokens = computeMaxOutputTokenBudget(metadata, {
		promptChars: systemPrompt.length + userPrompt.length,
	});
	const result = await generateText({
		model,
		instructions: systemPrompt,
		prompt: userPrompt,
		...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
	});

	// Parse JSON from text response
	const responseText = result.text.trim();
	let parsed: unknown;
	try {
		parsed = JSON.parse(responseText);
	} catch {
		// Try to extract JSON from markdown code block
		const jsonMatch = responseText.match(/```(?:json)?\s*([\s\S]*?)```/);
		if (jsonMatch) {
			parsed = JSON.parse(jsonMatch[1].trim());
		} else {
			throw new Error("Could not parse AI response as JSON");
		}
	}

	// Validate with Zod schema
	return GeneratedWorkflowSchema.parse(parsed);
}

export const runtime = "nodejs";
