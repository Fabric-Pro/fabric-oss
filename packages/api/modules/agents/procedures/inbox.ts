import { ORPCError } from "@orpc/client";
import { db, type Prisma } from "@repo/database";
import { z } from "zod";
import {
	Permissions,
	requireInputOrgPermission,
	resolveOrganizationId,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";
import { projectRuntimeVisibility } from "../../coding-runs/lib/public-run";
import { readableRunInstances } from "../../external-api/procedures/get-execution";
import { verifyOrganizationMembership } from "../../organizations/lib/membership";
import { stripRemoteCodingRunSummary } from "../../projects/lib/strip-internal-story-fields";

const inboxStatusSchema = z.enum([
	"all",
	"attention",
	"running",
	"needs_review",
	"failed",
	"completed",
	"agent_replies",
]);

const inputSchema = z.object({
	organizationId: z.string().nullable().optional(),
	limit: z.number().int().min(1).max(100).default(50),
	status: inboxStatusSchema.default("all"),
});

type InboxItemStatus = "running" | "needs_review" | "failed" | "completed";

type InboxItem = {
	id: string;
	type:
		| "agent_reply"
		| "coding_run"
		| "agent_task"
		| "deployment_execution"
		| "project_update_draft";
	status: InboxItemStatus;
	title: string;
	description?: string | null;
	createdAt: Date;
	updatedAt?: Date;
	project?: { id: string; name: string | null };
	target?: {
		agentRun?: { instanceId: string; executionId: string };
		loopRunId?: string;
		storyId?: string;
		storyIdentifier?: string;
		storyTitle?: string;
		taskId?: string;
		taskIdentifier?: string;
		taskTitle?: string;
	};
	href?: string;
	metadata?: Record<string, unknown>;
};

function truncate(value: string | null | undefined, max = 180) {
	if (!value) {
		return value;
	}
	return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

export function codingInboxState(run: {
	status: string;
	provider: string;
	providerMetadata: unknown;
	pullRequestNumber: number | null;
	mergedAt: Date | null;
}): Pick<InboxItem, "status" | "description"> {
	const loop =
		run.provider === "LOOP"
			? (
					run.providerMetadata as {
						loop?: {
							unreachable?: boolean;
							state?: string;
							checkpoint?: { id?: string };
						};
					} | null
				)?.loop
			: undefined;
	if (run.status === "COMPLETED") {
		if (run.mergedAt) {
			return { status: "completed", description: "Merged" };
		}
		if (run.pullRequestNumber) {
			return {
				status: "needs_review",
				description: `Review PR #${run.pullRequestNumber}`,
			};
		}
		return { status: "completed", description: "Delivered" };
	}
	if (run.status === "CANCELLED") {
		return { status: "completed", description: "Cancelled" };
	}
	if (["FAILED", "TERMINATED_STALE"].includes(run.status)) {
		return { status: "failed", description: "Inspect failed run" };
	}
	if (loop?.unreachable) {
		return { status: "failed", description: "Check machine connection" };
	}
	if (run.status === "AWAITING_APPROVAL") {
		return { status: "needs_review", description: "Review plan" };
	}
	if (loop?.state === "needs_human" || loop?.checkpoint?.id) {
		return { status: "needs_review", description: "Decision needed" };
	}
	if (["AWAITING_REVIEW", "DEMO_READY"].includes(run.status)) {
		return { status: "needs_review", description: "Review work" };
	}
	return {
		status: "running",
		description:
			run.status === "PR_OPENED" ? "Pull request opened" : "In progress",
	};
}

function getMetadataStatus(metadata: unknown) {
	return typeof metadata === "object" &&
		metadata !== null &&
		!Array.isArray(metadata)
		? (metadata as Record<string, unknown>).status
		: undefined;
}

export function mapAgentReplyStatus(metadata: unknown): InboxItemStatus {
	return getMetadataStatus(metadata) === "failed" ? "failed" : "completed";
}

const failedStatuses = ["failed", "error", "blocked", "timed_out"];
const completedStatuses = [
	"completed",
	"complete",
	"cancelled",
	"canceled",
	"success",
	"succeeded",
];
const decisionStatuses = [
	"waiting_input",
	"awaiting_approval",
	"needs_review",
	"pending_approval",
];
function mapGenericStatus(status: string): InboxItemStatus {
	const value = status.toLowerCase();
	if (failedStatuses.includes(value)) {
		return "failed";
	}
	if (completedStatuses.includes(value)) {
		return "completed";
	}
	if (decisionStatuses.includes(value)) {
		return "needs_review";
	}
	return "running";
}

type Filter = z.infer<typeof inboxStatusSchema>;
function taskFilter(status: Filter): Prisma.AgentTaskWhereInput {
	const approval = { approvals: { some: { status: "pending" } } };
	const matching = (values: string[]): Prisma.AgentTaskWhereInput => ({
		status: { in: values, mode: "insensitive" },
	});
	switch (status) {
		case "attention":
			return {
				OR: [
					approval,
					matching([...failedStatuses, ...decisionStatuses]),
				],
			};
		case "needs_review":
			return { OR: [approval, matching(decisionStatuses)] };
		case "completed":
			return { ...matching(completedStatuses), NOT: approval };
		case "failed":
			return { ...matching(failedStatuses), NOT: approval };
		case "running":
			return {
				NOT: [
					approval,
					matching([
						...failedStatuses,
						...completedStatuses,
						...decisionStatuses,
					]),
				],
			};
		default:
			return {};
	}
}

function deploymentFilter(
	status: Filter,
): Prisma.AgentDeploymentExecutionWhereInput {
	switch (status) {
		case "attention":
			return { status: { in: ["WAITING_INPUT", "FAILED", "TIMED_OUT"] } };
		case "needs_review":
			return { status: "WAITING_INPUT" };
		case "completed":
			return { status: { in: ["COMPLETED", "CANCELLED"] } };
		case "failed":
			return { status: { in: ["FAILED", "TIMED_OUT"] } };
		case "running":
			return { status: { in: ["PENDING", "RUNNING"] } };
		default:
			return {};
	}
}
function runFilter(status: Filter): Prisma.CodingRunWhereInput {
	const active: Prisma.CodingRunWhereInput = {
		status: { in: ["RUNNING", "STARTING", "QUEUED", "PR_OPENED"] },
	};
	const offline: Prisma.CodingRunWhereInput = {
		provider: "LOOP",
		providerMetadata: { path: ["loop", "unreachable"], equals: true },
	};
	const failure: Prisma.CodingRunWhereInput[] = [
		{ status: { in: ["FAILED", "TERMINATED_STALE"] } },
		{
			...offline,
			status: {
				in: [
					"RUNNING",
					"STARTING",
					"QUEUED",
					"PR_OPENED",
					"AWAITING_REVIEW",
					"AWAITING_APPROVAL",
				],
			},
		},
	];
	// Loop normalizes checkpoints and needs_human to AWAITING_APPROVAL and AWAITING_REVIEW.
	const decisions: Prisma.CodingRunWhereInput[] = [
		{
			status: {
				in: ["AWAITING_APPROVAL", "AWAITING_REVIEW", "DEMO_READY"],
			},
		},
		{
			status: "COMPLETED",
			mergedAt: null,
			pullRequestNumber: { not: null },
		},
	];
	switch (status) {
		case "attention":
			return { OR: [...decisions, ...failure] };
		case "needs_review":
			return { OR: decisions };
		case "failed":
			return { OR: failure };
		case "running":
			return active;
		case "completed":
			return { status: { in: ["COMPLETED", "CANCELLED"] } };
		default:
			return {};
	}
}

function shouldInclude(
	item: InboxItem,
	status: z.infer<typeof inboxStatusSchema>,
) {
	if (
		status === "completed" &&
		item.type === "coding_run" &&
		item.metadata?.delivered === true
	) {
		return true;
	}
	if (status === "attention") {
		return item.status === "failed" || item.status === "needs_review";
	}
	if (status === "all") {
		return true;
	}
	if (status === "agent_replies") {
		return item.type === "agent_reply";
	}
	return item.status === status;
}

export const listAgentInbox = tenantProtectedProcedure
	.use(requireInputOrgPermission(Permissions.AGENT_READ))
	.route({
		method: "GET",
		path: "/agents/inbox",
		tags: ["Agents", "Inbox"],
		summary: "List workspace agent inbox items",
		description:
			"Returns a workspace-wide activity inbox across Fabric Agent replies, coding runs, deployment executions, agent tasks, and project update drafts.",
	})
	.input(inputSchema)
	.handler(async ({ input, context }) => {
		const organizationId = resolveOrganizationId(
			input.organizationId,
			context.session,
		);

		if (
			!organizationId ||
			!(await verifyOrganizationMembership(
				organizationId,
				context.user.id,
			))
		) {
			throw new ORPCError("FORBIDDEN", {
				message: "Organization membership required",
			});
		}
		const userId = context.user.id;
		const tenantWhere = { organizationId };
		const project: Prisma.ProjectWhereInput = {
			organizationId,
			deletedAt: null,
			OR: [
				{ userId },
				{
					members: {
						some: {
							userId,
							acceptedAt: { not: null },
							OR: [
								{ expiresAt: null },
								{ expiresAt: { gt: new Date() } },
							],
						},
					},
				},
			],
		};
		const storyCommentTenantWhere = { organizationId, story: { project } };
		const taskCommentTenantWhere = {
			organizationId,
			task: { story: { project } },
		};
		// Restrict actionable rows before the per-source limit so active agents
		// and update drafts cannot push an outstanding plan off the first page.
		const attention =
			input.status === "attention" || input.status === "needs_review";
		const codingFilter = runFilter(input.status);
		const failedReplies =
			input.status === "attention" || input.status === "failed";
		const replyFilter = failedReplies
			? { metadata: { path: ["status"], equals: "failed" } }
			: {};
		const skipReplies =
			input.status === "needs_review" || input.status === "running";
		const repliesOnly = input.status === "agent_replies";
		const [
			storyAgentComments,
			taskAgentComments,
			codingRuns,
			agentTasks,
			deploymentExecutions,
			projectUpdateDrafts,
		] = await Promise.all([
			skipReplies
				? []
				: db.userStoryComment.findMany({
						where: {
							authorType: "AGENT",
							deletedAt: null,
							...storyCommentTenantWhere,
							...replyFilter,
						},
						orderBy: { createdAt: "desc" },
						take: input.limit,
						select: {
							id: true,
							content: true,
							createdAt: true,
							updatedAt: true,
							sourceCommentId: true,
							workflowId: true,
							metadata: true,
							story: {
								select: {
									id: true,
									identifier: true,
									title: true,
									project: {
										select: { id: true, name: true },
									},
								},
							},
						},
					}),
			skipReplies
				? []
				: db.storyTaskComment.findMany({
						where: {
							authorType: "AGENT",
							deletedAt: null,
							...taskCommentTenantWhere,
							...replyFilter,
						},
						orderBy: { createdAt: "desc" },
						take: input.limit,
						select: {
							id: true,
							content: true,
							createdAt: true,
							updatedAt: true,
							sourceCommentId: true,
							workflowId: true,
							metadata: true,
							task: {
								select: {
									id: true,
									identifier: true,
									title: true,
									story: {
										select: {
											id: true,
											identifier: true,
											title: true,
											project: {
												select: {
													id: true,
													name: true,
												},
											},
										},
									},
								},
							},
						},
					}),
			repliesOnly
				? []
				: db.codingRun
						.findMany({
							where: { ...tenantWhere, project, ...codingFilter },
							orderBy: { updatedAt: "desc" },
							take: input.limit,
							select: {
								id: true,
								status: true,
								provider: true,
								executionChannel: true,
								projectId: true,
								pullRequestNumber: true,
								mergedAt: true,
								externalUrl: true,
								providerMetadata: true,
								pullRequestUrl: true,
								createdAt: true,
								updatedAt: true,
								project: { select: { id: true, name: true } },
								story: {
									select: {
										id: true,
										identifier: true,
										title: true,
										projectId: true,
									},
								},
								storyTask: {
									select: {
										id: true,
										identifier: true,
										title: true,
										storyId: true,
									},
								},
							},
						})
						.then(async (runs) =>
							(
								await projectRuntimeVisibility(runs, userId)
							).filter(
								(run) =>
									run.story.projectId === run.projectId &&
									(!run.storyTask ||
										run.storyTask.storyId ===
											run.story.id) &&
									!(
										run.providerMetadata &&
										typeof run.providerMetadata ===
											"object" &&
										"privateSession" in
											run.providerMetadata &&
										run.providerMetadata.privateSession
									),
							),
						),
			repliesOnly
				? []
				: db.agentTask.findMany({
						where: { ...tenantWhere, ...taskFilter(input.status) },
						orderBy: { updatedAt: "desc" },
						take: input.limit,
						select: {
							id: true,
							agentId: true,
							status: true,
							stage: true,
							workflowId: true,
							createdAt: true,
							updatedAt: true,
							completedAt: true,
							approvals: {
								where: { status: "pending" },
								select: { id: true },
								take: 1,
							},
						},
					}),
			repliesOnly
				? []
				: db.agentDeploymentExecution.findMany({
						where: {
							...tenantWhere,
							...deploymentFilter(input.status),
						},
						orderBy: { updatedAt: "desc" },
						take: input.limit,
						select: {
							id: true,
							userId: true,
							executionId: true,
							triggerType: true,
							status: true,
							workflowId: true,
							createdAt: true,
							updatedAt: true,
							queuedAt: true,
							startedAt: true,
							completedAt: true,
							deployment: { select: { id: true, name: true } },
						},
					}),
			attention ||
			input.status === "failed" ||
			repliesOnly ||
			input.status === "running"
				? []
				: db.chatArtifact.findMany({
						where: {
							...tenantWhere,
							OR: [{ project }, { projectId: null, userId }],
							type: "SUMMARY",
						},
						orderBy: { createdAt: "desc" },
						take: input.limit,
						select: {
							id: true,
							title: true,
							description: true,
							metadata: true,
							projectId: true,
							createdAt: true,
							updatedAt: true,
							project: { select: { id: true, name: true } },
						},
					}),
		]);

		const items: InboxItem[] = [
			...storyAgentComments.map((comment) => ({
				id: `story-comment-${comment.id}`,
				type: "agent_reply" as const,
				status: mapAgentReplyStatus(comment.metadata),
				title: `Fabric Agent replied on ${comment.story.identifier}`,
				description: truncate(comment.content),
				createdAt: comment.createdAt,
				updatedAt: comment.updatedAt,
				project: comment.story.project,
				target: {
					storyId: comment.story.id,
					storyIdentifier: comment.story.identifier,
					storyTitle: comment.story.title,
				},
				metadata: {
					commentId: comment.id,
					sourceCommentId: comment.sourceCommentId,
					workflowId: comment.workflowId,
				},
			})),
			...taskAgentComments.map((comment) => ({
				id: `task-comment-${comment.id}`,
				type: "agent_reply" as const,
				status: mapAgentReplyStatus(comment.metadata),
				title: `Fabric Agent replied on ${comment.task.identifier}`,
				description: truncate(comment.content),
				createdAt: comment.createdAt,
				updatedAt: comment.updatedAt,
				project: comment.task.story.project,
				target: {
					storyId: comment.task.story.id,
					storyIdentifier: comment.task.story.identifier,
					storyTitle: comment.task.story.title,
					taskId: comment.task.id,
					taskIdentifier: comment.task.identifier,
					taskTitle: comment.task.title,
				},
				metadata: {
					commentId: comment.id,
					sourceCommentId: comment.sourceCommentId,
					workflowId: comment.workflowId,
				},
			})),
			...codingRuns.map((run) => ({
				id: `coding-run-${run.id}`,
				type: "coding_run" as const,
				...codingInboxState(run),
				title: run.storyTask?.title || run.story.title,
				createdAt: run.createdAt,
				updatedAt: run.updatedAt,
				project: run.project,
				target: {
					loopRunId: run.provider === "LOOP" ? run.id : undefined,
					storyId: run.story.id,
					storyIdentifier: run.story.identifier,
					storyTitle: run.story.title,
					taskId: run.storyTask?.id,
					taskIdentifier: run.storyTask?.identifier,
					taskTitle: run.storyTask?.title,
				},
				metadata: {
					codingRunId: run.id,
					delivered: run.status === "COMPLETED",
					externalUrl: stripRemoteCodingRunSummary(run).externalUrl,
					pullRequestUrl: run.pullRequestUrl,
					executionChannel: run.executionChannel,
				},
			})),
			...agentTasks.map((task) => ({
				id: `agent-task-${task.id}`,
				type: "agent_task" as const,
				status:
					task.approvals.length > 0
						? ("needs_review" as const)
						: mapGenericStatus(task.status),
				title: `Agent task: ${task.agentId}`,
				description: task.approvals.length
					? "Approval requested"
					: task.stage,
				createdAt: task.createdAt,
				updatedAt: task.updatedAt,
				metadata: {
					agentTaskId: task.id,
					agentId: task.agentId,
					workflowId: task.workflowId,
					stage: task.stage,
				},
			})),
			...deploymentExecutions.map((execution) => ({
				id: `deployment-execution-${execution.id}`,
				type: "deployment_execution" as const,
				status: mapGenericStatus(execution.status),
				title: `Deployment run: ${execution.deployment.name}`,
				description: `Triggered by ${execution.triggerType}`,
				createdAt: execution.createdAt,
				updatedAt: execution.updatedAt,
				metadata: {
					executionId: execution.executionId,
					deploymentId: execution.deployment.id,
					workflowId: execution.workflowId,
					triggerType: execution.triggerType,
				},
			})),
			...projectUpdateDrafts
				.filter((artifact) => {
					const metadata = artifact.metadata;
					return (
						typeof metadata === "object" &&
						metadata !== null &&
						!Array.isArray(metadata) &&
						metadata.kind === "project_update_draft"
					);
				})
				.map((artifact) => ({
					id: `project-update-draft-${artifact.id}`,
					type: "project_update_draft" as const,
					status: "completed" as const,
					title: `Project update draft: ${artifact.title}`,
					description: artifact.description,
					createdAt: artifact.createdAt,
					updatedAt: artifact.updatedAt,
					project: artifact.project ?? undefined,
					metadata: { artifactId: artifact.id },
				})),
		]
			.filter((item) => shouldInclude(item, input.status))
			.sort(
				(a, b) =>
					(attention
						? Number(b.status === "needs_review") -
							Number(a.status === "needs_review")
						: 0) ||
					(b.updatedAt ?? b.createdAt).getTime() -
						(a.updatedAt ?? a.createdAt).getTime(),
			)
			.slice(0, input.limit);

		// Keep workspace summaries informational when the viewer cannot open
		// the run. Only check owned deployments that made the final page.
		const byId = new Map(items.map((item) => [item.id, item]));
		const visibleIds = deploymentExecutions
			.filter(
				(run) =>
					run.userId === userId &&
					byId.has(`deployment-execution-${run.id}`),
			)
			.map((run) => run.id);
		const instances = await readableRunInstances(visibleIds, {
			userId,
			organizationId,
		}).catch(() => new Map<string, string>());
		for (const [executionId, instanceId] of instances) {
			const item = byId.get(`deployment-execution-${executionId}`);
			if (item) {
				item.target = { agentRun: { executionId, instanceId } };
			}
		}
		const counts = items.reduce(
			(acc, item) => {
				acc[item.status] += 1;
				if (item.type === "agent_reply") {
					acc.agent_replies += 1;
				}
				return acc;
			},
			{
				running: 0,
				needs_review: 0,
				failed: 0,
				completed: 0,
				agent_replies: 0,
			},
		);

		return { items, counts };
	});
