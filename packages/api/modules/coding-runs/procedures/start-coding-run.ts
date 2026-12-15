/**
 * Start Coding Run Procedure
 *
 * AUTHORIZATION: Uses canEditProject() - verifies org membership + editor role
 *
 * Starts an implementation session for a feature (UserStory).
 * Creates a CodingRun-backed record and starts a Temporal codingRunWorkflow
 * that dispatches the work to the selected execution provider.
 */

import { createHash } from "node:crypto";
import { ORPCError } from "@orpc/client";
import { createId } from "@paralleldrive/cuid2";
import {
	canSteerLoopRun,
	db,
	getProjectRepositoryBranch,
} from "@repo/database";
import { implementationScopeHash } from "@repo/database/src/implementation-scope";
import { logger, logWorkflowEvent } from "@repo/logs";
import { getTemporalClient } from "@repo/temporal";
import {
	fabricLoopRunMaxDays,
	isFabricAgentsBridgeEnabled,
	isFabricLoopProviderEnabled,
} from "@repo/temporal/coding-execution-rollout";
import { READ_ONLY_MODE_ERROR_CODE, READ_ONLY_MODE_MESSAGE } from "@repo/utils";
import { z } from "zod";
import { isUniqueConstraintViolation } from "../../../lib/prisma-unique-violation";
import { withCorrelationMemo } from "../../../lib/temporal-correlation";
import {
	assertProjectPermission,
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";
import { assertStoryReadyForRun } from "../../projects/lib/run-readiness";
import { buildRef, loadComparison, matchesBuild } from "../lib/loop-comparison";
import {
	loopSelection,
	previewLoopContext,
	selectLoopContext,
} from "../lib/loop-context";
import {
	blockingLoopChecks,
	chooseLoopServer,
	type LoopReadinessAnswer,
	type LoopServerTargetInput,
	loopReadinessError,
	readLoopReadiness,
} from "../lib/loop-readiness";
import { requireRemoteServerAccess } from "../lib/remote-server-access";
import { defaultSpikeQuestion } from "../lib/spike-question";
import { codingRunWorkflowId } from "../lib/workflow-id";

/** Partial unique index from plan §F2 (one active coding run per story). */
const ACTIVE_RUN_INDEX = "coding_run_one_active_per_story";
const ACTIVE_RUN_CONFLICT_MESSAGE =
	"A coding run is already active for this feature.";
const SPIKE_AWAITING_DECISION_MESSAGE =
	"A spike for this feature is awaiting a decision. Accept or discard it first.";

/** Statuses covered by the §F2 partial index (includes DEMO_READY). */
const ACTIVE_RUN_STATUSES = [
	"QUEUED",
	"STARTING",
	"RUNNING",
	"AWAITING_REVIEW",
	"AWAITING_APPROVAL",
	"PR_OPENED",
	"DEMO_READY",
] as const;

/**
 * Plan §F4: a provider may only run spikes when it has proven it can push
 * `fabric-spike/<runId>` without a PR. Read from the adapter definition so
 * no adapter is constructed in the API process (the background adapter's
 * constructor requires worker-only env). Dynamic import keeps Temporal
 * worker code out of the API bundle, as in `pollLiveStatus`.
 */
async function providerCanRunSpikes(
	provider: "BACKGROUND_AGENTS" | "KANBAN_LOCAL",
): Promise<boolean> {
	const { getCodingExecutionAdapterDefinition, getProviderCapabilities } =
		await import("@repo/temporal/coding-execution");
	return getProviderCapabilities(
		getCodingExecutionAdapterDefinition(provider),
	).pushBranchWithoutPr;
}

type TemporalClient = Awaited<ReturnType<typeof getTemporalClient>>;

/**
 * Temporal rejects a second start for a workflow id whose execution is
 * still open. Because the id is derived from the run row, hitting this
 * means an earlier attempt for this same row already started the
 * workflow, so the start is confirmed rather than failed. Matched by
 * name: `@temporalio/client` is not a direct dependency of this package.
 */
function isWorkflowAlreadyStartedError(error: unknown): boolean {
	return (
		error instanceof Error &&
		error.name === "WorkflowExecutionAlreadyStartedError"
	);
}

/** Temporal's typed "no such execution" error, matched by name as above. */
function isWorkflowNotFoundError(error: unknown): boolean {
	return error instanceof Error && error.name === "WorkflowNotFoundError";
}

type WorkflowStartOutcome =
	| { status: "exists"; runId: string }
	| { status: "not-found" }
	| { status: "unknown"; error: unknown };

/**
 * A start request can fail on the client (timeout, dropped connection)
 * after the server has already accepted it, so a generic start error does
 * not say whether an execution exists. Describing the deterministic
 * workflow id settles it: a description means the workflow exists, a typed
 * WorkflowNotFoundError means the start never happened, and any other
 * failure leaves the question open.
 */
async function describeWorkflowStart(
	client: TemporalClient,
	workflowId: string,
): Promise<WorkflowStartOutcome> {
	try {
		const description = await client.workflow
			.getHandle(workflowId)
			.describe();
		return { status: "exists", runId: description.runId };
	} catch (error) {
		if (isWorkflowNotFoundError(error)) {
			return { status: "not-found" };
		}
		return { status: "unknown", error };
	}
}

/**
 * Refuses a Loop run its server can't take now: an error in the
 * repository's own readiness checks, or a server-wide one (another
 * repository's never blocks). Warnings don't block. A server too old to
 * answer, or a read that fails on the network, lets the run start (its own
 * retries take over); a refusal that can't be retried (the token may not use
 * the repository, refused, or the server disconnected) is PRECONDITION_FAILED
 * with words a person can act on.
 */
async function requireLoopReady(
	target: LoopServerTargetInput,
	repo: string,
	requireContext = false,
): Promise<void> {
	let readiness: LoopReadinessAnswer | null = null;
	try {
		readiness = await readLoopReadiness(target, repo);
	} catch (error) {
		const refusal = loopReadinessError(error, repo);
		if (requireContext || refusal.code === "PRECONDITION_FAILED") {
			throw refusal;
		}
		logger.warn("Fabric Loop readiness could not be read before a start", {
			connectionId: target.connectionId,
		});
		return;
	}
	if (
		requireContext &&
		(!readiness.available || !readiness.supportsContext)
	) {
		throw new ORPCError("PRECONDITION_FAILED", {
			message:
				"Update Fabric Agents to send project references, or remove them and try again.",
		});
	}
	if (!readiness.available) {
		return;
	}
	const blocking = blockingLoopChecks(readiness.checks, repo);
	if (blocking.length) {
		throw new ORPCError("PRECONDITION_FAILED", {
			message: `The Loop server isn't ready for ${repo}: ${blocking
				.map(
					(check) =>
						`${check.title}: ${check.detail}${check.fix ? ` (${check.fix})` : ""}`,
				)
				.join("; ")}`,
			data: { code: "FABRIC_LOOP_NOT_READY", checks: blocking },
		});
	}
}

function toStartError(error: unknown): ORPCError<string, unknown> {
	if (error instanceof ORPCError) {
		return error;
	}
	return new ORPCError("INTERNAL_SERVER_ERROR", {
		message: `Failed to start coding run: ${error instanceof Error ? error.message : "Unknown error"}`,
	});
}

export const startCodingRunProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.AGENT_EXECUTE))
	.route({
		method: "POST",
		path: "/coding-runs/start",
		tags: ["CodingRuns"],
		summary: "Start an implementation session for a feature",
	})
	.input(
		z.object({
			projectId: z.string(),
			storyId: z.string(),
			taskId: z.string().nullable().optional(),
			submissionId: z.string().uuid().optional(),
			organizationId: z.string().nullable().optional(),
			executionChannel: z.enum(["BACKGROUND_AGENTS"]).optional(),
			provider: z.enum(["BACKGROUND_AGENTS"]).optional(),
			/**
			 * Run kind (plan §1.3). SPIKE (Slice 3) requires the story to be on
			 * the SPIKE track and the provider to hold the §F4 capability; it
			 * does not require PUBLISHED/readiness — the spike is how the item
			 * becomes ready.
			 */
			kind: z.enum(["IMPLEMENT", "SPIKE"]).default("IMPLEMENT"),
			/** SPIKE only. Defaults to the story title + description summary. */
			spikeQuestion: z.string().min(10).max(2000).optional(),
			/** Optional Fabric Agents backend connection slug (e.g. "claude-max", "codex", "cursor", "antigravity", "droid", "grok", "kimi"). */
			llmConnection: z.string().min(1).max(120).optional(),
			/** Optional model override for Fabric Agents session. */
			model: z.string().min(1).max(200).optional(),
			/** Optional target machine / host identifier. */
			targetMachine: z.string().min(1).max(200).optional(),
			serverId: z.string().min(1).max(200).optional(),
			loopContext: loopSelection.optional(),
			// A fresh proposal. Never send a message to a terminal Loop session.
			revisionOf: z
				.strictObject({
					runId: z.string().min(1).max(200),
					build: buildRef,
					feedback: z.string().trim().min(1).max(2000),
				})
				.optional(),
			loopAlternates: z
				.array(z.string().min(1).max(200))
				.min(1)
				.max(7)
				.optional(),
			/**
			 * Fabric Loop servers only: wait for a person to approve the plan
			 * before the Loop builds it (the Loop's `plan` gate).
			 */
			approvePlan: z.boolean().default(true),
			/** Optional quota-limit fallback preference stored with this run. */
			fallbackPolicy: z
				.enum([
					"subscription_harnesses",
					"org_paid_api",
					"pause_on_limit",
				])
				.optional(),
		}),
	)
	.output(
		z.object({
			codingRunId: z.string(),
			workflowId: z.string(),
			status: z.string(),
		}),
	)
	.handler(async ({ input, context }) => {
		const { user } = context;
		const { projectId, storyId } = input;
		const taskId = input.taskId?.trim() || undefined;
		const kind = input.kind ?? "IMPLEMENT";

		// Fetch story with project context
		const story = await db.userStory.findFirst({
			where: { id: storyId, projectId },
			include: {
				tasks: {
					where: { isCompleted: false },
					orderBy: { order: "asc" },
					select: {
						id: true,
						title: true,
						identifier: true,
						description: true,
						repositoryUrl: true,
						repositoryOwner: true,
						repositoryName: true,
						targetBranch: true,
					},
				},
				project: {
					select: {
						name: true,
						organizationId: true,
						repositoryUrl: true,
						repositoryOwner: true,
						repositoryName: true,
						defaultBranch: true,
						readOnlyMode: true,
						applyTddApproach: true,
					},
				},
				// Only whether ANY live case is linked, not the cases themselves:
				// the gate below asks a yes/no question, and a full fetch would
				// load a whole suite to answer it. Soft-deleted cases are
				// excluded — a link outlives the case it points at, and a
				// deleted case is not coverage.
				testCaseLinks: {
					where: { testCase: { deletedAt: null } },
					select: { id: true },
					take: 1,
				},
			},
		});

		if (!story) {
			throw new ORPCError("NOT_FOUND", {
				message: "Feature not found",
			});
		}

		// Read-only mode: a coding run ends in a branch + PR on
		// the project's connected repository — an external write. Block the
		// start with the same typed error the PM-sync push uses (product
		// decision 2026-07-23: code repos ARE in read-only scope).
		if (story.project.readOnlyMode) {
			throw new ORPCError("CONFLICT", {
				message: READ_ONLY_MODE_MESSAGE,
				data: { errorCode: READ_ONLY_MODE_ERROR_CODE },
			});
		}

		// Test-first projects: no implementation before there is something to
		// implement against. Spikes are exempt: a spike is exploration that
		// produces the evidence the feature is written against, not the
		// implementation itself.
		//
		// This is the only place Fabric can actually hold the line, because it
		// is the only implementation it starts — somebody writing code in their
		// own editor is not gated by anything, which is why the feature's QA
		// panel says "no test cases yet" rather than relying on this alone.
		//
		// Deliberately checks that a case EXISTS, not that one passes. Nothing
		// can pass before the code is written, so a stricter gate would make
		// test-first projects unable to start any work at all. Equally it does
		// not care where the case came from: a hand-written one counts, which
		// keeps this consistent with the ruling that the generation switch gates
		// AI DRAFTING rather than authorship.
		//
		// Off by default. A project that never turns test-first on never sees
		// this.
		if (
			kind !== "SPIKE" &&
			story.project.applyTddApproach &&
			story.testCaseLinks.length === 0
		) {
			throw new ORPCError("CONFLICT", {
				message:
					"This project works test-first, and this feature has no test cases yet. Add at least one — by hand or with AI — before starting implementation, or turn off “Apply TDD approach” in Settings ▸ Testing.",
				data: { errorCode: "TDD_REQUIRES_TEST_CASES" },
			});
		}

		const executionChannel = "BACKGROUND_AGENTS";
		const fabricAgentsBridgeEnabled = isFabricAgentsBridgeEnabled();
		const loopEnabled = isFabricLoopProviderEnabled();

		// The chosen server decides the provider: a Fabric Loop server takes
		// the whole run as one Loop item.
		const selectedServer =
			input.serverId && (fabricAgentsBridgeEnabled || loopEnabled)
				? await requireRemoteServerAccess({
						id: input.serverId,
						projectId,
						userId: user.id,
					})
				: undefined;
		if (
			selectedServer &&
			"dormant" in selectedServer &&
			selectedServer.dormant
		) {
			throw new ORPCError("PRECONDITION_FAILED", {
				message:
					"This machine is offline. Reconnect it or choose another machine.",
			});
		}
		const isLoop = selectedServer?.kind === "FABRIC_LOOP";
		if (input.loopContext && input.loopAlternates) {
			throw new ORPCError("BAD_REQUEST", {
				message: "Choose one server to send project references.",
			});
		}
		if ((input.loopContext || input.loopAlternates) && !isLoop) {
			throw new ORPCError("BAD_REQUEST", {
				message: "Select a Loop server to use automatic routing.",
			});
		}
		const provider = isLoop ? "LOOP" : "BACKGROUND_AGENTS";
		if (isLoop) {
			if (!loopEnabled) {
				throw new ORPCError("PRECONDITION_FAILED", {
					message:
						"Fabric Loop runs are not enabled on this deployment.",
					data: { code: "FABRIC_LOOP_DISABLED" },
				});
			}
			if (kind !== "IMPLEMENT") {
				throw new ORPCError("BAD_REQUEST", {
					message:
						"A Fabric Loop server runs implementations, not spikes.",
				});
			}
			if (
				input.llmConnection ||
				input.model ||
				input.targetMachine ||
				input.fallbackPolicy
			) {
				throw new ORPCError("BAD_REQUEST", {
					message:
						"A Fabric Loop server chooses its own agents and models (its fabric-loop.yaml); leave the backend, model, machine and fallback unset.",
				});
			}
			if (!story.project.organizationId) {
				throw new ORPCError("PRECONDITION_FAILED", {
					message: "Fabric Loop runs need an organization project.",
				});
			}
			const access = await canSteerLoopRun(
				projectId,
				user.id,
				story.project.organizationId,
			);
			if (!access.ok) {
				throw new ORPCError("FORBIDDEN", {
					message: "You can't run agents on this project.",
				});
			}
		} else if (selectedServer && !fabricAgentsBridgeEnabled) {
			throw new ORPCError("PRECONDITION_FAILED", {
				message:
					"Native Fabric backend controls are disabled until the server cutover is enabled.",
				data: { code: "FABRIC_BRIDGE_DISABLED" },
			});
		}

		if (
			!isLoop &&
			!fabricAgentsBridgeEnabled &&
			(input.llmConnection ||
				input.model ||
				input.targetMachine ||
				input.serverId ||
				input.fallbackPolicy)
		) {
			throw new ORPCError("PRECONDITION_FAILED", {
				message:
					"Native Fabric backend controls are disabled until the server cutover is enabled.",
				data: { code: "FABRIC_BRIDGE_DISABLED" },
			});
		}

		let spikeQuestion: string | undefined;
		if (kind === "SPIKE") {
			// Spike gates (plan Slice 3): track must be SPIKE and the provider
			// must hold the §F4 capability. No PUBLISHED/readiness gate: the
			// spike produces the evidence that makes the item ready.
			if (story.deliveryTrack !== "SPIKE") {
				throw new ORPCError("PRECONDITION_FAILED", {
					message:
						"Spikes can only run for features on the SPIKE delivery track.",
					data: {
						code: "TRACK_NOT_SPIKE",
						deliveryTrack: story.deliveryTrack,
					},
				});
			}
			if (isLoop || !(await providerCanRunSpikes("BACKGROUND_AGENTS"))) {
				throw new ORPCError("PRECONDITION_FAILED", {
					message: "This execution provider cannot run spikes",
					data: { code: "PROVIDER_CANNOT_SPIKE", provider },
				});
			}
			spikeQuestion =
				input.spikeQuestion?.trim() || defaultSpikeQuestion(story);
		} else {
			// Run-start gate (plan §F1 / Slice 5): the feature must be
			// PUBLISHED and pass readiness for its delivery track. Re-checked
			// here because evidence can change after publish. Throws
			// PRECONDITION_FAILED with `data.missing` for the UI.
			await assertStoryReadyForRun({ storyId, projectId });
		}

		const selectedTask = taskId
			? (story.tasks.find((task) => task.id === taskId) ?? null)
			: null;
		if (taskId && !selectedTask) {
			throw new ORPCError("BAD_REQUEST", {
				message:
					"Selected task was not found on this feature or is already completed.",
			});
		}

		// Validate repository context exists
		const repoUrl =
			selectedTask?.repositoryUrl || story.project.repositoryUrl;
		const repoOwner =
			selectedTask?.repositoryOwner || story.project.repositoryOwner;
		const repoName =
			selectedTask?.repositoryName || story.project.repositoryName;
		if (!repoOwner || !repoName) {
			throw new ORPCError("BAD_REQUEST", {
				message:
					"Configure a repository on the project or selected task before starting an implementation session.",
			});
		}
		// A task's own target branch wins. Otherwise the branch belongs to
		// the repository the run works in: the project's stored branch only
		// for the project's repository, else that repository's connected
		// integration (its provider default unless someone chose another).
		// "main" only when nothing is known.
		const usesTaskRepository = Boolean(
			selectedTask?.repositoryOwner && selectedTask?.repositoryName,
		);
		const targetBranch =
			selectedTask?.targetBranch ||
			(usesTaskRepository ? null : story.project.defaultBranch) ||
			(await getProjectRepositoryBranch(projectId, {
				owner: repoOwner,
				name: repoName,
			})) ||
			"main";

		// Project is the source of truth for tenant scope — don't fall back
		// to session org, as that would mis-scope a personal project run.
		const workflowOrgId = story.project.organizationId || undefined;
		const organization = workflowOrgId
			? await db.organization.findUnique({
					where: { id: workflowOrgId },
					select: { name: true },
				})
			: null;

		// A new client gives one user gesture one opaque identity. The existing
		// primary key serializes simultaneous retries, even after completion.
		// Never look up a submission until project and runner access are checked.
		const submission = input.submissionId;
		const revision = input.revisionOf;
		if (
			revision &&
			(!isLoop ||
				!submission ||
				!workflowOrgId ||
				workflowOrgId !== input.organizationId ||
				!input.approvePlan ||
				input.loopAlternates ||
				input.loopContext ||
				selectedServer?.id !== revision.build.connectionId ||
				repoOwner !== revision.build.owner ||
				repoName !== revision.build.repo)
		) {
			throw new ORPCError("BAD_REQUEST", {
				message:
					"Revisions require the original Loop machine, repository and plan approval.",
			});
		}
		if (submission && (!isLoop || !workflowOrgId)) {
			throw new ORPCError("BAD_REQUEST", {
				message:
					"A submission ID requires an organization Loop machine.",
			});
		}
		const runId = submission ? `sub_${submission}` : undefined;
		const digest = submission
			? createHash("sha256")
					.update(
						JSON.stringify({
							// Bind the effective Loop request. The story supplies the
							// organization, never the optional client hint.
							projectId,
							storyId,
							taskId,
							kind,
							spikeQuestion: input.spikeQuestion,
							serverId: input.serverId,
							loopContext: input.loopContext,
							revisionOf: revision,
							loopAlternates: input.loopAlternates,
							approvePlan: input.approvePlan,
							actor: user.id,
							workflowOrgId,
							repoOwner,
							repoName,
							targetBranch,
							version: story.version,
							scope: implementationScopeHash(story),
							selectedTask,
						}),
					)
					.digest("hex")
			: undefined;
		async function replay() {
			if (!runId || !digest) {
				return null;
			}
			const row = await db.codingRun.findFirst({
				where: {
					id: runId,
					organizationId: workflowOrgId,
					projectId,
					storyId,
					userId: user.id,
					provider: "LOOP",
				},
				select: {
					id: true,
					status: true,
					providerMetadata: true,
					workflowId: true,
				},
			});
			if (!row) {
				return null;
			}
			const meta = row.providerMetadata as {
				submissionDigest?: string;
				executionTarget?: { connectionId?: string };
			} | null;
			if (
				meta?.submissionDigest !== digest ||
				!meta.executionTarget?.connectionId
			) {
				throw new ORPCError("CONFLICT", {
					message:
						"The original submission used different requirements, machine or options. Open that run first.",
				});
			}
			await requireRemoteServerAccess({
				id: meta.executionTarget.connectionId,
				projectId,
				userId: user.id,
			});
			const workflowId = codingRunWorkflowId(row.id);
			if (row.status === "FAILED") {
				throw new ORPCError("PRECONDITION_FAILED", {
					message:
						"This submission failed. Open its history or start a new run.",
				});
			}
			if (row.status === "QUEUED" && row.workflowId !== workflowId) {
				// A parallel request may still be starting the execution. Never launch
				// another workflow or release the row based on an unconfirmed start.
				const state = await describeWorkflowStart(
					await getTemporalClient(),
					workflowId,
				);
				if (state.status !== "exists") {
					throw new ORPCError("SERVICE_UNAVAILABLE", {
						message:
							"Submission recorded. The workflow start is unconfirmed. Check the run before retrying.",
					});
				}
			}
			return {
				codingRunId: row.id,
				workflowId,
				status: row.status,
			};
		}
		const previous = await replay();
		if (previous) {
			return previous;
		}

		// Check for active coding run on this story (tenant-scoped)
		const activeRun = await db.codingRun.findFirst({
			where: {
				storyId,
				...(workflowOrgId
					? { organizationId: workflowOrgId }
					: { organizationId: null }),
				status: { in: [...ACTIVE_RUN_STATUSES] },
			},
		});

		if (activeRun) {
			if (runId === activeRun.id && runId) {
				const concurrent = await replay();
				if (concurrent) {
					return concurrent;
				}
			}
			const awaitingDecision = activeRun.status === "DEMO_READY";
			throw new ORPCError("CONFLICT", {
				message: awaitingDecision
					? SPIKE_AWAITING_DECISION_MESSAGE
					: `${ACTIVE_RUN_CONFLICT_MESSAGE} Cancel it first.`,
				data: {
					code: awaitingDecision
						? "SPIKE_AWAITING_DECISION"
						: "ACTIVE_RUN_EXISTS",
					storyId,
					activeRunId: activeRun.id,
				},
			});
		}

		let nativeExecutionMetadata:
			| {
					executionRuntime: string;
					executionTarget: {
						url: string;
						profileId: string;
						connectionId?: string;
						projectId?: string;
						organizationId?: string;
						userId?: string;
					};
					serverName?: string;
					fallbackPolicy?:
						| "subscription_harnesses"
						| "org_paid_api"
						| "pause_on_limit";
			  }
			| undefined;
		let pinnedRequest: { id: string; promptText: string } | undefined;
		let loopMetadata:
			| {
					executionRuntime: "fabric-loop";
					executionTarget: {
						kind: "FABRIC_LOOP";
						name: string;
						url: string;
						connectionId: string;
						projectId: string;
						organizationId: string;
						userId: string;
					};
			  }
			| undefined;
		let requirementsLength = 0;
		const loopGates: "plan"[] = input.approvePlan ? ["plan"] : [];
		if (isLoop && selectedServer && workflowOrgId) {
			// The Loop's own limits, checked before anything is created.
			const { buildLoopRequest, storyUrlFor } = await import(
				"@repo/temporal/coding-execution"
			);
			const request = buildLoopRequest(story, {
				codingRunId: "pending",
				runUrl:
					input.loopContext || submission
						? await storyUrlFor(workflowOrgId, projectId, storyId)
						: null,
				storyId,
				projectId,
				storyTaskId: selectedTask?.id ?? null,
				repositoryOwner: repoOwner,
				repositoryName: repoName,
				gates: loopGates,
			});
			if (!request.ok) {
				throw new ORPCError("BAD_REQUEST", { message: request.reason });
			}
			// Keep the canonical story and open tasks intact as a prefix. The
			// requirements comparison must never treat review feedback as a story edit.
			if (revision) {
				requirementsLength = request.body.description.length;
				request.body.description += [
					"",
					"## Revision request",
					`Prepare a separate proposal for the current requirements. Use PR #${revision.build.number} at ${revision.build.head} as reference. Do not modify that PR.`,
					revision.feedback,
				].join("\n\n");
				if (request.body.description.length > 60000) {
					throw new ORPCError("BAD_REQUEST", {
						message:
							"The story and revision exceed the server limit. Shorten the feedback.",
					});
				}
			}
			if (input.loopContext) {
				const preview = await previewLoopContext(
					projectId,
					storyId,
					workflowOrgId,
					user.id,
				);
				const contextSnapshot = selectLoopContext(
					preview,
					input.loopContext,
					projectId,
					storyId,
				);
				if (
					request.body.description.length +
						JSON.stringify(contextSnapshot).length +
						128 >
					60000
				) {
					throw new ORPCError("BAD_REQUEST", {
						message:
							"Story and project references exceed the server limit. Select fewer references.",
					});
				}
				const id = runId ?? createId();
				pinnedRequest = {
					id,
					promptText: JSON.stringify({
						...request.body,
						external: { ...request.body.external, runId: id },
						contextSnapshot,
					}),
				};
			} else if (runId) {
				pinnedRequest = {
					id: runId,
					promptText: JSON.stringify({
						...request.body,
						external: { ...request.body.external, runId },
					}),
				};
			}
			loopMetadata = {
				executionRuntime: "fabric-loop",
				executionTarget: {
					kind: "FABRIC_LOOP",
					name: selectedServer.name,
					url: selectedServer.url,
					connectionId: selectedServer.id,
					projectId,
					organizationId: workflowOrgId,
					userId: user.id,
				},
			};
			const repo = `${repoOwner}/${repoName}`;
			if (input.loopAlternates) {
				const candidates = [loopMetadata.executionTarget];
				for (const id of new Set(input.loopAlternates)) {
					if (id === selectedServer.id) {
						continue;
					}
					const alternate = await requireRemoteServerAccess({
						id,
						projectId,
						userId: user.id,
					});
					if (
						alternate.kind !== "FABRIC_LOOP" ||
						("dormant" in alternate && alternate.dormant) ||
						alternate.scope !== selectedServer.scope
					) {
						throw new ORPCError("FORBIDDEN", {
							message:
								"Choose Loop servers with the same sharing scope.",
						});
					}
					candidates.push({
						...loopMetadata.executionTarget,
						name: alternate.name,
						url: alternate.url,
						connectionId: alternate.id,
					});
				}
				loopMetadata.executionTarget = await chooseLoopServer(
					candidates,
					repo,
					readLoopReadiness,
				);
			} else {
				if (submission) {
					// Require the same positive repo, role and capacity checks as a pool.
					await chooseLoopServer(
						[loopMetadata.executionTarget],
						repo,
						readLoopReadiness,
					);
				}
				if (!submission || input.loopContext) {
					await requireLoopReady(
						loopMetadata.executionTarget,
						repo,
						!!input.loopContext,
					);
				}
			}
		}
		if (!isLoop && fabricAgentsBridgeEnabled) {
			const server = selectedServer;
			// A bridge server always has its profile (the kind CHECK).
			if (server && !server.profileId) {
				throw new ORPCError("PRECONDITION_FAILED", {
					message: "This remote server has no execution profile.",
				});
			}
			const target = server?.profileId
				? {
						name: server.name,
						url: server.url,
						profileId: server.profileId,
						connectionId: server.id,
						projectId,
						organizationId: workflowOrgId,
						userId: user.id,
					}
				: undefined;
			const { FabricBackgroundAdapter } = await import(
				"@repo/temporal/coding-execution"
			);
			try {
				const readiness = await new FabricBackgroundAdapter(
					target,
				).executionReadiness({
					repoOwner,
					repoName,
					organizationId: workflowOrgId,
					llmConnection: input.llmConnection,
					model: input.model,
					targetMachine: input.targetMachine,
				});
				nativeExecutionMetadata = {
					executionRuntime: "fabric-agent-server",
					executionTarget: {
						...target,
						...readiness.executionTarget,
					},
					...(server ? { serverName: server.name } : {}),
					...(input.fallbackPolicy
						? { fallbackPolicy: input.fallbackPolicy }
						: {}),
				};
			} catch {
				throw new ORPCError("SERVICE_UNAVAILABLE", {
					message:
						"Fabric Agents execution is not ready. Check host authentication, the selected provider/model, repository push access, and API/worker configuration.",
				});
			}
		}

		// Check after readiness and idempotent replay. Only read the projected
		// build fields, never the previous prompt, private notes or project excerpts.
		if (revision && workflowOrgId) {
			const { build } = revision;
			const verifySource = async () => {
				await assertProjectPermission(
					projectId,
					user.id,
					Permissions.AGENT_READ,
					context,
				);
				await assertProjectPermission(
					projectId,
					user.id,
					Permissions.REPOSITORY_READ,
					context,
				);
				const machine = await requireRemoteServerAccess({
					id: build.connectionId,
					projectId,
					userId: user.id,
				});
				const source = await db.codingRun.findFirst({
					where: {
						id: revision.runId,
						organizationId: workflowOrgId,
						projectId,
						storyId,
						storyTaskId: selectedTask?.id ?? null,
						targetBranch,
						provider: "LOOP",
						kind: "IMPLEMENT",
						status: "COMPLETED",
						mergedAt: null,
					},
					select: {
						provider: true,
						repositoryOwner: true,
						repositoryName: true,
						pullRequestNumber: true,
						pullRequestUrl: true,
						providerMetadata: true,
						loopEvidence: true,
					},
				});
				if (
					machine.kind !== "FABRIC_LOOP" ||
					("dormant" in machine && machine.dormant) ||
					!matchesBuild(source, build)
				) {
					throw new ORPCError("PRECONDITION_FAILED", {
						message:
							"The original run or machine is no longer available.",
					});
				}
			};
			await verifySource();
			const result = await loadComparison(
				build,
				user.id,
				workflowOrgId,
				true,
				true,
			);
			if (result.state !== "current" || result.head !== build.head) {
				throw new ORPCError("PRECONDITION_FAILED", {
					message:
						"Check the latest open pull request before requesting changes.",
				});
			}
			await verifySource();
		}

		// Create CodingRun record. The pre-check above is racy on its own;
		// the partial unique index (plan §F2) is the real guard — a P2002
		// here means a concurrent start won.
		let codingRun: Awaited<ReturnType<typeof db.codingRun.create>>;
		try {
			codingRun = await db.codingRun.create({
				data: {
					projectId,
					storyId,
					storyTaskId: selectedTask?.id,
					userId: user.id,
					organizationId: workflowOrgId,
					executionChannel,
					provider,
					...pinnedRequest,
					...(runId ? { id: runId } : {}),
					providerMetadata:
						digest && loopMetadata
							? {
									...loopMetadata,
									submissionDigest: digest,
									...(revision
										? {
												revisionOf: {
													runId: revision.runId,
													requirementsLength,
													number: revision.build
														.number,
													head: revision.build.head,
												},
											}
										: {}),
								}
							: (loopMetadata ?? nativeExecutionMetadata),
					repositoryUrl: repoUrl,
					repositoryOwner: repoOwner,
					repositoryName: repoName,
					targetBranch: targetBranch,
					status: "QUEUED",
					kind,
					implementationScopeHash:
						kind === "IMPLEMENT" && !selectedTask
							? implementationScopeHash(story)
							: null,
					spikeQuestion,
				},
			});
		} catch (error) {
			if (runId && (error as { code?: string })?.code === "P2002") {
				const winner = await replay();
				if (winner) {
					return winner;
				}
			}
			if (isUniqueConstraintViolation(error, ACTIVE_RUN_INDEX)) {
				throw new ORPCError("CONFLICT", {
					message: `${ACTIVE_RUN_CONFLICT_MESSAGE} If a spike is awaiting a decision, accept or discard it first.`,
					data: { code: "ACTIVE_RUN_EXISTS", storyId },
				});
			}
			throw error;
		}

		// Deterministic: derivable from the row even if persisting it below
		// fails, and a retried start for the same row maps onto the same
		// Temporal execution instead of a second one.
		const workflowId = codingRunWorkflowId(codingRun.id);

		/** Releases the QUEUED row. Only valid while no execution exists. */
		const releaseQueuedRow = async () => {
			await db.codingRun
				.update({
					where: { id: codingRun.id },
					data: { status: "FAILED" },
				})
				.catch(() => {});
		};

		// Phase A — start the workflow. This is the only place the QUEUED row
		// may be released. Once Temporal has accepted the start there is a
		// live execution behind this row; marking it FAILED after that point
		// would drop it out of the one-active-per-story index and let a retry
		// launch a second execution for the same feature.
		//
		// The client is obtained before the start attempt so a failure to
		// build it is known to precede any start request.
		let temporal: TemporalClient;
		try {
			temporal = await getTemporalClient();
		} catch (error) {
			await releaseQueuedRow();
			throw toStartError(error);
		}

		// Hard ceiling — env-overridable. Bounds the worst-case
		// runaway-coding-run leak; the every-5-minute watchdog cron
		// catches rows once Temporal terminates the workflow.
		const maxRunMinutesRaw = Number.parseInt(
			process.env.CODING_RUN_MAX_MINUTES ?? "120",
			10,
		);
		const maxRunMinutes =
			Number.isFinite(maxRunMinutesRaw) && maxRunMinutesRaw > 0
				? maxRunMinutesRaw
				: 120;

		const loopMaxDays = fabricLoopRunMaxDays();
		try {
			if (loopMetadata && workflowOrgId) {
				// The workflow ends itself at its deadline; Temporal's own
				// timeout is an outer ceiling a day later that runs no code.
				await temporal.workflow.start(
					"loopCodingRunWorkflow",
					withCorrelationMemo({
						taskQueue: "agents",
						workflowId,
						workflowExecutionTimeout: `${(loopMaxDays + 1) * 24}h`,
						args: [
							{
								codingRunId: codingRun.id,
								organizationId: workflowOrgId,
								projectId,
								storyId,
								userId: user.id,
								gates: loopGates,
								deadlineMs:
									Date.now() + loopMaxDays * 86_400_000,
								maxDays: loopMaxDays,
							},
						],
					}),
				);
			} else {
				await temporal.workflow.start(
					nativeExecutionMetadata?.executionTarget?.connectionId
						? "remoteCodingRunWorkflow"
						: "codingRunWorkflow",
					withCorrelationMemo({
						taskQueue: "agents",
						workflowId,
						workflowExecutionTimeout: `${maxRunMinutes}m`,
						args: [
							{
								codingRunId: codingRun.id,
								providerMetadata: nativeExecutionMetadata,
								projectId,
								storyId,
								storyTaskId: taskId,
								userId: user.id,
								organizationId: workflowOrgId,
								provider,
								fabricAgentsBridgeEnabled,
								projectName: story.project.name,
								organizationName:
									organization?.name ?? undefined,
								repositoryOwner: repoOwner,
								repositoryName: repoName,
								targetBranch: targetBranch,
								storyTitle: `${story.identifier} - ${story.title}`,
								kind,
								spikeQuestion,
								...(input.llmConnection
									? { llmConnection: input.llmConnection }
									: {}),
								...(input.model ? { model: input.model } : {}),
								...(input.targetMachine
									? { targetMachine: input.targetMachine }
									: {}),
							},
						],
					}),
				);
			}
		} catch (error) {
			if (isWorkflowAlreadyStartedError(error)) {
				logger.info(
					{ codingRunId: codingRun.id, workflowId },
					"[CodingRun] Workflow already started; treating start as confirmed",
				);
			} else {
				// The rejection alone does not say whether Temporal accepted
				// the start before the client gave up; ask the server.
				const outcome = await describeWorkflowStart(
					temporal,
					workflowId,
				);

				if (outcome.status === "not-found") {
					// Temporal has no execution for this id, so nothing is
					// running for this row: release it so the feature can be
					// retried.
					await releaseQueuedRow();
					throw toStartError(error);
				}

				if (outcome.status === "unknown") {
					// Neither the start nor the describe reached a verdict. An
					// execution may already be live behind this row, and
					// marking it FAILED would drop it out of the
					// one-active-per-story index and let a retry launch a
					// second execution for the same feature. Leave the row
					// active: a stuck QUEUED row can be cancelled (cancel
					// signals the deterministic id and only then releases),
					// whereas a duplicate execution cannot be undone.
					logger.warn(
						{
							err: error,
							describeErr: outcome.error,
							codingRunId: codingRun.id,
							workflowId,
						},
						"[CodingRun] Workflow start outcome unknown; leaving row active",
					);
					throw new ORPCError("INTERNAL_SERVER_ERROR", {
						message: `Could not confirm whether the coding run workflow started (${error instanceof Error ? error.message : "Unknown error"}). The run remains active; retry once Temporal is reachable or cancel it.`,
					});
				}

				logger.info(
					{ err: error, codingRunId: codingRun.id, workflowId },
					"[CodingRun] Start rejected but the workflow exists; treating start as confirmed",
				);
			}
		}

		// Phase B — bookkeeping for a workflow that is already running. A
		// failure here must not change the row status (see Phase A); the
		// workflow id stays derivable from the row id, so log and return the
		// started ids.
		try {
			// Persist workflowId + startedAt so the watchdog can identify
			// stale rows (it scans on `status` non-terminal AND
			// `startedAt < cutoff`).
			await db.codingRun.update({
				where: { id: codingRun.id },
				data: { workflowId, startedAt: new Date() },
			});

			await logWorkflowEvent(
				"AGENT_TRIGGERED",
				workflowId,
				user.id,
				true,
				{
					organizationId: workflowOrgId,
					projectId,
					storyId,
					storyTaskId: taskId,
					codingRunId: codingRun.id,
					provider,
					executionChannel,
					kind,
					source: "coding_runs_start",
				},
			).catch((error) => {
				logger.warn(
					{ err: error, codingRunId: codingRun.id, workflowId },
					"[AuditLog] Failed to log implementation session start",
				);
			});
		} catch (error) {
			logger.warn(
				{ err: error, codingRunId: codingRun.id, workflowId },
				"[CodingRun] Workflow started but post-start bookkeeping failed",
			);
		}

		return {
			codingRunId: codingRun.id,
			workflowId,
			status: "started",
		};
	});
