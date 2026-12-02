import {
	db,
	isPmServerIdKeySentinel,
	readPmServerIdKeySentinel,
} from "@repo/database";
import { logger } from "@repo/logs";
import type { ContextItem } from "@repo/temporal";
import { pmServerKeyToDetectedType } from "@repo/utils";
import { buildExternalPmTarget } from "@repo/utils/pm-target";
import { resolveProjectPmConfig } from "../../lib/gitlab-pm-source";

/** Common structural comment shape (matches `PmComment` / `GitLabPMComment`). */
export interface PmCommentLike {
	author: string | null;
	createdAt: string | null;
	body: string;
}

/** Pure: map fetched comments to `PM_COMMENT` context items. */
export function pmCommentsToContextItems(
	comments: PmCommentLike[],
	opts: { toolLabel: string; linkOrId: string },
): ContextItem[] {
	return comments.map((c) => ({
		sourceLabel: `${opts.toolLabel} comment`,
		sourceType: "PM_COMMENT",
		sourceDate: c.createdAt ?? "",
		sourceLinkOrId: opts.linkOrId,
		content: c.author ? `From: ${c.author}\n${c.body}` : c.body,
	}));
}

const TOOL_LABELS: Record<string, string> = {
	"azure-devops": "Azure DevOps",
	fizzy: "Fizzy",
	github: "GitHub",
	gitlab: "GitLab",
	jira: "Jira",
	linear: "Linear",
	clickup: "ClickUp",
	trello: "Trello",
};

interface StoryPmCommentsInput {
	projectId: string;
	story: { externalId: string | null; externalUrl?: string | null };
	userId: string;
	organizationId?: string;
}

interface StoryPmCommentSource {
	comments: PmCommentLike[];
	toolLabel: string;
	linkOrId: string;
}

/**
 * Resolve the project's PM connection, fetch the linked ticket's comments, and
 * return them as `PM_COMMENT` context items. Supplemental + non-blocking:
 * returns `[]` on any miss (no link, no capability, fetch failure).
 */
export async function fetchStoryPmComments(
	args: StoryPmCommentsInput,
): Promise<ContextItem[]> {
	const source = await readStoryPmCommentSource(args);
	return source ? pmCommentsToContextItems(source.comments, source) : [];
}

export async function readStoryPmCommentSource(
	args: StoryPmCommentsInput,
	expectedTarget?: string,
): Promise<StoryPmCommentSource | null> {
	const { projectId, story, userId } = args;
	const externalId = story.externalId;
	if (!externalId) {
		return null;
	}

	try {
		const project = await db.project.findUnique({
			where: { id: projectId },
			select: {
				organizationId: true,
				projectManagementMcpServerId: true,
				projectManagementMcpConfigId: true,
				projectManagementContainerId: true,
				projectManagementContainerName: true,
				projectManagementAdditionalContext: true,
			},
		});
		if (!project || !project.projectManagementContainerId) {
			return null;
		}
		if (
			expectedTarget &&
			project.organizationId !== (args.organizationId ?? null)
		) {
			return null;
		}

		const additionalContext =
			project.projectManagementAdditionalContext &&
			typeof project.projectManagementAdditionalContext === "object" &&
			!Array.isArray(project.projectManagementAdditionalContext)
				? (project.projectManagementAdditionalContext as Record<
						string,
						string
					>)
				: undefined;

		// Resolve the PM server key (sentinel → inline, catalog id → lookup) to
		// route GitLab (REST) vs the generic MCP path.
		let serverKey: string | null = null;
		const sid = project.projectManagementMcpServerId;
		if (sid) {
			serverKey = isPmServerIdKeySentinel(sid)
				? readPmServerIdKeySentinel(sid)
				: ((
						await db.mCPServer.findUnique({
							where: { id: sid },
							select: { key: true },
						})
					)?.key ?? null);
		}
		const detectedFromKey =
			pmServerKeyToDetectedType(serverKey) ?? undefined;
		const linkOrId = story.externalUrl ?? externalId;
		const matchesTarget = (
			pmTool: string | undefined,
			config?: NonNullable<
				Parameters<typeof buildExternalPmTarget>[0]["config"]
			> & {
				mcpServerId: string;
			},
		) =>
			!expectedTarget ||
			buildExternalPmTarget({
				mcpServerId: config?.mcpServerId ?? sid,
				pmTool,
				config,
				containerId: project.projectManagementContainerId,
				additionalContext,
			}) === expectedTarget;

		// GitHub Projects: issue comments through the caller's own GitHub
		// connection (drafts have none). Never MCP.
		if (detectedFromKey === "github") {
			if (!matchesTarget(detectedFromKey)) {
				return null;
			}
			const { getGitHubWorkflowCredential } = await import(
				"@repo/integrations/github"
			);
			const {
				getGitHubIssueCommentsForPM,
				readGitHubProjectsRepository,
			} = await import("@repo/integrations/github/projects-pm-adapter");
			const credential = await getGitHubWorkflowCredential(
				userId,
				project.organizationId ?? undefined,
			);
			if (!credential) {
				return null;
			}
			const comments = await getGitHubIssueCommentsForPM({
				source: {
					token: credential.token,
					projectId: project.projectManagementContainerId,
					repository: readGitHubProjectsRepository(
						project.projectManagementAdditionalContext,
					),
				},
				externalId,
			});
			return {
				comments,
				toolLabel: TOOL_LABELS.github,
				linkOrId,
			};
		}

		// GitLab: REST Notes path (no MCP comments tool, no RAG coverage).
		if (detectedFromKey === "gitlab") {
			if (!matchesTarget(detectedFromKey)) {
				return null;
			}
			const { resolveGitLabPMSource, getGitLabIssueNotesForPM } =
				await import("@repo/integrations/gitlab");
			// A connection on another GitLab instance than the container's
			// throws here, before any request: no comments, like a failure.
			const source = await resolveGitLabPMSource({
				userId,
				organizationId: project.organizationId,
				projectId,
				pmAdditionalContext: project.projectManagementAdditionalContext,
			});
			if (!source) {
				return null;
			}
			const comments = await getGitLabIssueNotesForPM({
				source,
				gitlabProjectId: project.projectManagementContainerId,
				externalId,
				userId,
				organizationId: project.organizationId,
			});
			return {
				comments,
				toolLabel: TOOL_LABELS.gitlab,
				linkOrId,
			};
		}

		// Generic MCP path.
		const userMcpConfig = await resolveProjectPmConfig({
			configId: project.projectManagementMcpConfigId,
			pmAdditionalContext: project.projectManagementAdditionalContext,
			mcpServerId: project.projectManagementMcpServerId,
			userId,
			organizationId: project.organizationId || undefined,
		});
		if (!userMcpConfig || !userMcpConfig.enabled) {
			return null;
		}

		const { discoverPMToolCapabilities, fetchPmComments } = await import(
			"@repo/temporal"
		);
		const capabilities = await discoverPMToolCapabilities({
			mcpConfigId: userMcpConfig.id,
			userId,
			organizationId: project.organizationId || undefined,
		});
		if (
			!capabilities?.taskComments ||
			!matchesTarget(
				capabilities.detectedType ?? detectedFromKey,
				userMcpConfig,
			)
		) {
			return null;
		}

		const comments = await fetchPmComments({
			mcpConfigId: userMcpConfig.id,
			userId,
			organizationId: project.organizationId || undefined,
			capabilities,
			externalId,
			containerId: project.projectManagementContainerId,
			containerName: project.projectManagementContainerName ?? undefined,
			additionalContext,
		});

		const toolLabel =
			TOOL_LABELS[capabilities.detectedType ?? detectedFromKey ?? ""] ??
			"PM tool";
		return { comments, toolLabel, linkOrId };
	} catch (error) {
		logger.warn("PM comment fetch failed; skipping", {
			projectId,
			externalId,
			err: error instanceof Error ? error.message : String(error),
		});
		return null;
	}
}
