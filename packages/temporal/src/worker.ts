import { ChatReplayActivityInboundInterceptor } from "./lib/chat-replay-interceptor";
/**
 * Temporal Worker
 *
 * The worker polls the Temporal Server for workflow tasks and activity tasks,
 * executes them, and reports the results back to the server.
 *
 * Workers should be run as separate processes from the main application.
 * Multiple workers can run concurrently for horizontal scaling.
 *
 * Usage:
 *   pnpm --filter @repo/temporal worker
 *   pnpm --filter @repo/temporal worker:dev (with auto-reload)
 */

import type { Server } from "node:http";
import * as tls from "node:tls";
import {
	createMetricsHttpServer,
	initAppInsights,
	shutdownAppInsights,
} from "@repo/observability";
import { describeEncryptionKeyMisconfiguration } from "@repo/utils";
import {
	bundleWorkflowCode,
	NativeConnection,
	Worker,
	type WorkerOptions,
} from "@temporalio/worker";
import * as activities from "./activities";
import { assertInsecureConnectionAllowed, getTemporalConfig } from "./client";
import { AiInteractiveActivityInboundInterceptor } from "./lib/ai-interactive-interceptor";
import { AiUsageLimitActivityInboundInterceptor } from "./lib/ai-usage-limit-interceptor";
import { validateAuditRetentionDays } from "./lib/audit-log-env";
import { CorrelationActivityInboundInterceptor } from "./lib/correlation-interceptor";
import { startLocalOllamaWarmup } from "./lib/local-ollama-warmup";
import { validatePmSyncLogRetentionDays } from "./lib/pm-sync-log-env";
import { ProjectContextActivityInboundInterceptor } from "./lib/project-context-interceptor";
import { disconnectRedisPublisher } from "./lib/redis-publisher";
import { TurnDispatchActivityInboundInterceptor } from "./lib/turn-dispatch-interceptor";
import { startWorkerMemoryLog } from "./lib/worker-memory-log";
import { selectTaskQueues } from "./lib/worker-task-queue-selection";
import { buildWorkflowBundleOptions } from "./lib/workflow-bundle-options";
import { PUBLISHING_RECONCILE_TASK_QUEUE } from "./schedules";
import {
	AGUI_RUN_TASK_QUEUE,
	CODE_INDEX_REPOSITORY_ACTIVITY_TASK_QUEUE,
	COMPANY_CONTEXT_TASK_QUEUE,
	COMPANY_URL_SOURCE_SCRAPER_ACTIVITY_TASK_QUEUE,
	CONNECTOR_SYNC_ACTIVITY_TASK_QUEUE,
	CONTEXT_QUALITY_TASK_QUEUE,
	DIRECT_CHAT_TASK_QUEUE,
	GLOSSY_EDITION_TASK_QUEUE,
	ORCHESTRATOR_TASK_QUEUE,
	PROJECT_DOCUMENT_GENERATION_ACTIVITY_TASK_QUEUE,
	PROJECT_EMBEDDING_TASK_QUEUE,
	PROJECT_OPERATIONS_ACTIVITY_TASK_QUEUE,
	PROPOSAL_EXPORT_TASK_QUEUE,
	TRANSCRIPT_RECORDINGS_ACTIVITY_TASK_QUEUE,
	URL_SOURCE_SCRAPER_ACTIVITY_TASK_QUEUE,
} from "./task-queues";
import {
	getTelemetryInterceptors,
	initTelemetry,
	installTemporalRuntime,
	isTelemetryEnabled,
	shutdownTelemetry,
} from "./telemetry";
import { startWorkerRuntime } from "./worker-startup";

/**
 * Combine our correlation interceptors with whatever the OTEL telemetry
 * layer produces. Single registration, every worker gets:
 *   - activity inbound: correlation re-enters AsyncLocalStorage so the
 *     global logger + audit-write helpers auto-stamp correlationId
 *
 * The workflow half of the chain is deliberately NOT registered here.
 * The SDK ignores `interceptors.workflowModules` on any worker built
 * from a prebuilt `workflowBundle` — it only warns — so those modules
 * go to `bundleWorkflowCode` in getWorkflowBundle() instead. This
 * function strips the key rather than forwarding it so the discard
 * cannot silently come back.
 *
 * Covers every current AND every future workflow + activity with zero
 * per-callsite work.
 */
function getCombinedInterceptors(): Partial<
	Parameters<typeof Worker.create>[0]
> {
	const tele = getTelemetryInterceptors();
	const existingActivityInbound = tele.interceptors?.activityInbound ?? [];
	// Bundled in getWorkflowBundle() instead — see the note above.
	const { workflowModules: _bundledAtBuildTime, ...existingInterceptors } =
		tele.interceptors ?? {};
	return {
		...tele,
		interceptors: {
			...existingInterceptors,
			activityInbound: [
				...existingActivityInbound,
				() => new ChatReplayActivityInboundInterceptor(),
				() => new CorrelationActivityInboundInterceptor(),
				// Read-only mode: set ambient project context from
				// the activity input so the external-dispatch gate covers every
				// activity whose input object carries a top-level `projectId` —
				// defense-in-depth, NOT blanket coverage: an activity that nests
				// or renames the id gets no ambient context and must thread it
				// to the gate explicitly (post-ship review finding).
				() => new ProjectContextActivityInboundInterceptor(),
				// Advisor Stop: an activity whose input object carries a
				// top-level `turnScope` runs inside the turn's dispatch guard,
				// so every model and embedding request it makes through the
				// @repo/ai factory checks the turn record first and is aborted
				// by the activity's cancellation. No `turnScope`, no change.
				() => new TurnDispatchActivityInboundInterceptor(),
				// A run a person started with `planEligible: true` carries a
				// header with their user id; its activities' AI calls for that
				// user may then run on their own ChatGPT plan (Fizzy #2939).
				() => new AiInteractiveActivityInboundInterceptor(),
				// Innermost: an AI usage-limit refusal that the AI SDK wrapped
				// in a RetryError leaves the activity unwrapped, so its failure
				// type is AiUsageLimitExceededError, which proxies that list it
				// as non-retryable do not retry. Every other error passes
				// through unchanged.
				() => new AiUsageLimitActivityInboundInterceptor(),
			],
		},
	};
}

/**
 * Prometheus scrape server for the Temporal worker. Bound to the loopback
 * port indicated by METRICS_PORT (or 9464 by default) so the Prometheus
 * scraper running on the same Container Apps environment can collect
 * worker-emitted metrics independently of the API server.
 */
/**
 * Activity concurrency per queue. Declared in one place because the sum is the
 * worker's real database-connection budget: every activity below shares the one
 * Prisma pool in this process. Exported for the worker bootstrap test.
 */
export const ACTIVITY_SLOTS = {
	aiChat: 10,
	documentProcessing: 5,
	projectDocument: 5,
	// Keep the legacy five slots for commands already recorded in histories.
	// New foreground commands get five independent slots, and indexing drains
	// through three slots. Eight added slots add four pool connections.
	projectDocumentGeneration: 5,
	projectEmbedding: 3,
	urlSourceScraper: 3,
	connectorSync: 3,
	// Original project-operation capacity, independent of indexing and generation.
	// The all-queue pool grows from 49 to 51 connections; the usual
	// general process (excluding CPU queues) grows from 46 to 49.
	projectOperations: 5,
	contextQuality: 2,
	documentRefresh: 3,
	// Glossy edition builds (Fizzy #2589, KTD3). One build fans out at most
	// four concurrent model calls (`GLOSSY_BUILD_POOL_SIZE`), so four slots run
	// one build at full width and a second waits its turn instead of widening
	// the pool. More would enlarge the connection budget below without serving
	// the two-minute build target: the calls are provider-bound, not
	// slot-bound. Through the half-the-slots rule this adds two connections.
	glossyEdition: 4,
	// Company context ingestion (Fizzy #2719): an organization's uploaded
	// files, pasted text and crawled websites, on their own queue so no
	// worker without company support can take them. Background work nobody
	// waits on second by second — an administrator loads the material once —
	// so three slots drain a batch of uploads steadily. Through the
	// half-the-slots rule this adds two connections.
	companyContext: 3,
	companyUrlSourceScraper: 3,
	// Proposal export to PDF and Word (Fizzy #2946). Each export holds one
	// headless Chromium for its whole run (about 180 MiB for a 40-page
	// document, measured), so the slots are the number of browsers this
	// process may hold at once, not throughput: two keeps a second reader's
	// export from queueing behind the first without letting a burst of them
	// fill the container's memory. Through the half-the-slots rule this adds
	// one connection.
	proposalExport: 2,
	// MP4 meeting recordings from transcript folders (Fizzy #3634). Each slot
	// holds one recording for as long as it takes to read and transcribe, up
	// to an hour and a half for three hours of meeting, almost all of it
	// waiting on the download and the provider; ffmpeg runs as a child
	// process. Two lets a second project's recording start while the first
	// runs without letting a folder backfill fill the worker. Background work
	// nobody waits on second by second. Through the half-the-slots rule this
	// adds one connection.
	transcriptRecordings: 2,
	// Coding-instructions snapshot validation. Deliberately tiny, and for a
	// different reason than most: these activities are the most I/O-bound
	// tenant of any queue here. One upload downloads and hashes every byte
	// of a snapshot (up to 50 MB) TWICE — once to gate it, once to promote
	// it — then lists and deletes up to 5000 staging keys, minutes of
	// wall clock holding one slot, with almost none of it CPU. Two is one
	// upload plus headroom for a second starting while the first drains;
	// more would buy throughput nobody is waiting on while enlarging the
	// connection budget below.
	projectInstructions: 2,
	workflowBuilder: 10,
	fabric: 5,
	fabricOrchestrator: 10,
	agents: 10,
	codeIndexing: 3,
	codeIndexRepository: 3,
	atlas: 2,
	triggerSystem: 10,
	// The reconciliation sweep. Deliberately tiny: the schedule is overlap:
	// "SKIP" and the workflow runs its activities sequentially, so the steady
	// state is one. The second slot is headroom for a manual trigger overlapping
	// a scheduled tick, not concurrency the sweep needs. 1C-2d-2b-1 added a
	// second activity to the same queue and 1C-2d-2b-2 a third, and this did not
	// move for either: the workflow AWAITS each before starting the next, so
	// three activities on one queue are still one occupied slot. The invariant
	// is the await chain, not the count — running any two concurrently would
	// double the reachable concurrency and invalidate the connection budget
	// below. Re-derived rather than assumed on both occasions, because the
	// arithmetic depends on a property of the workflow body rather than of this
	// file.
	publishingReconcile: 2,
	monitoringAlias: 5,
	// Durable CopilotKit assistant runs. One slot is one person's assistant
	// turn: it streams one HTTP response from the LangGraph agent and writes
	// each event to Redis, for up to the 840 s run bound, almost all of it
	// waiting on the agent. Ten is a starting point sized to concurrent
	// assistant turns, not to CPU. The activity never opens a database
	// connection (the AI token comes with the run's input from Redis, the agent
	// URL comes from the environment, the run's input and events live in
	// Redis), so these slots are left out of the pool budget below
	// (`DATABASE_FREE_TASK_QUEUES`) instead of adding five connections nothing
	// would use.
	aguiRuns: 10,
} as const;

/**
 * Queues whose activities never open a database connection, so their slots
 * do not count toward this process's pool. A queue belongs here only when
 * every activity registered for it has been checked to reach no Prisma call,
 * interceptors included.
 */
const DATABASE_FREE_TASK_QUEUES: ReadonlySet<string> = new Set([
	AGUI_RUN_TASK_QUEUE,
]);

/**
 * One worker per task queue, because each worker polls exactly one queue.
 * Everything that differs between queues lives here; what they share
 * (connection, namespace, workflow bundle, activities, interceptors) is added
 * where the workers are created in `run()`.
 *
 * Declared at module scope, not inside `run()`, because the database pool is
 * sized from the slots of the queues this process polls before anything can
 * open a connection.
 */
type TaskQueueWorkerOptions = Omit<
	WorkerOptions,
	"connection" | "namespace" | "workflowBundle" | "activities"
> & {
	taskQueue: string;
	maxConcurrentActivityTaskExecutions: number;
	/**
	 * This queue only ever runs activities, so its worker gets no workflow
	 * bundle. A worker given one spawns a thread holding its own copy of the
	 * bundle and all the workflow code, about 100 MiB each in a deployed worker,
	 * whether or not a workflow ever runs there. Set this only when nothing
	 * starts a workflow on the queue: a workflow started here would wait forever
	 * with nothing polling for it. `activity-only-task-queues.test.ts` guards that.
	 */
	activitiesOnly?: true;
};

const CODE_INDEXING_TASK_QUEUE = "code-indexing";

const TASK_QUEUE_WORKERS: readonly TaskQueueWorkerOptions[] = [
	{
		taskQueue: "ai-chat", // Task queue for chat title generation
		maxConcurrentActivityTaskExecutions: ACTIVITY_SLOTS.aiChat,
		maxConcurrentWorkflowTaskExecutions: 10,
	},
	{
		taskQueue: "document-processing", // Task queue for document processing (RAG)
		maxConcurrentActivityTaskExecutions: ACTIVITY_SLOTS.documentProcessing, // lower for resource-intensive tasks
		maxConcurrentWorkflowTaskExecutions: 5,
	},
	{
		taskQueue: "project-documents", // Workflow starts and legacy scheduled activities
		maxConcurrentActivityTaskExecutions: ACTIVITY_SLOTS.projectDocument, // AI-intensive tasks
		maxConcurrentWorkflowTaskExecutions: 5,
	},
	{
		taskQueue: PROJECT_DOCUMENT_GENERATION_ACTIVITY_TASK_QUEUE,
		maxConcurrentActivityTaskExecutions:
			ACTIVITY_SLOTS.projectDocumentGeneration,
		activitiesOnly: true,
	},
	{
		taskQueue: PROJECT_EMBEDDING_TASK_QUEUE,
		maxConcurrentActivityTaskExecutions: ACTIVITY_SLOTS.projectEmbedding,
		maxConcurrentWorkflowTaskExecutions: 5,
	},
	{
		taskQueue: URL_SOURCE_SCRAPER_ACTIVITY_TASK_QUEUE,
		maxConcurrentActivityTaskExecutions: ACTIVITY_SLOTS.urlSourceScraper,
		activitiesOnly: true,
	},
	{
		taskQueue: CONNECTOR_SYNC_ACTIVITY_TASK_QUEUE,
		maxConcurrentActivityTaskExecutions: ACTIVITY_SLOTS.connectorSync,
		activitiesOnly: true,
	},
	{
		taskQueue: CONTEXT_QUALITY_TASK_QUEUE,
		maxConcurrentActivityTaskExecutions: ACTIVITY_SLOTS.contextQuality,
		maxConcurrentWorkflowTaskExecutions: 2,
	},
	{
		taskQueue: PROJECT_OPERATIONS_ACTIVITY_TASK_QUEUE,
		maxConcurrentActivityTaskExecutions: ACTIVITY_SLOTS.projectOperations,
		activitiesOnly: true,
	},
	// Living Documents auto-refresh gets its OWN queue and its own slots.
	//
	// It shared "project-documents" at first, and that was a real hazard rather
	// than a tidiness issue: the sweep is unattended and can go wide (every
	// enrolled document across every tenant becomes due at once the first time
	// the flag is switched on), while "project-documents" has 5 activity slots
	// and is what serves a human clicking "Update using context" and waiting.
	// A background feature nobody is watching must not be able to starve the
	// foreground feature someone is.
	{
		taskQueue: "document-refresh",
		// Deliberately small. These are long AI calls, the work is never urgent,
		// and a slow, steady drain is exactly the right shape for it.
		maxConcurrentActivityTaskExecutions: ACTIVITY_SLOTS.documentRefresh,
		maxConcurrentWorkflowTaskExecutions: 5,
	},
	// Glossy edition builds get their OWN queue and slots (KTD3), for the
	// same reason Living Documents did: a build holds up to four model calls
	// for minutes, and on "project-documents" it would take the slots a
	// member clicking "Update using context" is waiting on.
	{
		taskQueue: GLOSSY_EDITION_TASK_QUEUE,
		maxConcurrentActivityTaskExecutions: ACTIVITY_SLOTS.glossyEdition,
		maxConcurrentWorkflowTaskExecutions: 5,
	},
	// Proposal exports get their OWN queue (Fizzy #2946): the workflow and
	// its one render activity run here, so a print never takes a generation
	// slot, and the slot count caps how many Chromiums this process runs.
	{
		taskQueue: PROPOSAL_EXPORT_TASK_QUEUE,
		maxConcurrentActivityTaskExecutions: ACTIVITY_SLOTS.proposalExport,
		maxConcurrentWorkflowTaskExecutions: 4,
	},
	// Meeting recordings get their OWN queue (Fizzy #3634): a transcription
	// holds its slot for up to an hour and a half, which on the operations
	// queue would keep meeting operations waiting. The recordings workflow
	// itself runs on "project-documents".
	{
		taskQueue: TRANSCRIPT_RECORDINGS_ACTIVITY_TASK_QUEUE,
		maxConcurrentActivityTaskExecutions:
			ACTIVITY_SLOTS.transcriptRecordings,
		activitiesOnly: true,
	},
	// Company context ingestion gets its OWN queue (Fizzy #2719). The
	// workflows and activities are the shared ingestion ones, told apart by
	// the owner on their input; the queue is what guarantees that only a
	// worker which understands that owner ever runs a company job. A worker
	// from before company context polls the project queues alone, so it can
	// never mistake a company source for a project context, and during a
	// rollback company jobs wait here rather than fail.
	{
		taskQueue: COMPANY_CONTEXT_TASK_QUEUE,
		maxConcurrentActivityTaskExecutions: ACTIVITY_SLOTS.companyContext,
		maxConcurrentWorkflowTaskExecutions: 5,
	},
	{
		taskQueue: COMPANY_URL_SOURCE_SCRAPER_ACTIVITY_TASK_QUEUE,
		maxConcurrentActivityTaskExecutions:
			ACTIVITY_SLOTS.companyUrlSourceScraper,
		activitiesOnly: true,
	},
	// Coding-instructions snapshot validation gets its OWN queue, for the
	// same reason Living Documents did.
	//
	// It started on "project-documents", whose 5 slots serve a human
	// clicking "Update using context" and waiting. A snapshot validation
	// is watched too — someone is looking at the tab — but it is the
	// wrong SHAPE to share with a foreground queue: the gate hashes and
	// scans every byte of up to 50 MB, promotion re-hashes and re-writes
	// the same bytes, and cleanup lists and deletes up to 5000 keys, so
	// one upload holds one slot for minutes and three concurrent uploads
	// held 60% of the document queue. Separating them means neither
	// feature can starve the other, whichever is busy.
	{
		taskQueue: "project-instructions",
		maxConcurrentActivityTaskExecutions: ACTIVITY_SLOTS.projectInstructions,
		maxConcurrentWorkflowTaskExecutions: 5,
	},
	{
		taskQueue: "workflow-builder", // Task queue for workflow builder executions
		maxConcurrentActivityTaskExecutions: ACTIVITY_SLOTS.workflowBuilder,
		maxConcurrentWorkflowTaskExecutions: 10,
	},
	{
		taskQueue: "fabric-worker", // General purpose task queue for misc workflows
		maxConcurrentActivityTaskExecutions: ACTIVITY_SLOTS.fabric,
		maxConcurrentWorkflowTaskExecutions: 5,
		// Flush activity heartbeat details to the Temporal server promptly so
		// the direct-chat SSE poller surfaces partial assistant text in ~1s
		// steps instead of the SDK default (~80% of the 30s heartbeat timeout
		// ≈ 24s, which read as "no feedback then a sudden answer"). Only
		// activities that actively heartbeat are affected; the cadence is
		// bounded by maxConcurrentActivityTaskExecutions above.
		maxHeartbeatThrottleInterval: "1s",
	},
	{
		taskQueue: ORCHESTRATOR_TASK_QUEUE, // Task queue for the CUGA-inspired orchestrator
		maxConcurrentActivityTaskExecutions: ACTIVITY_SLOTS.fabricOrchestrator, // orchestrator handles many tool calls
		maxConcurrentWorkflowTaskExecutions: 5, // each can be long-running
		// Same setting as fabric-worker, for a different reason: Temporal
		// delivers an activity cancel only in the response to a heartbeat
		// the worker actually sends, and the SDK otherwise throttles those to
		// ~80% of the heartbeat timeout (48 s for the 1-minute model
		// activities). With 1 s, a Stop reaches an in-flight model call within
		// one activity heartbeat tick (5 s while waiting on a provider) plus
		// about a second. Bounded by maxConcurrentActivityTaskExecutions.
		maxHeartbeatThrottleInterval: "1s",
	},
	{
		taskQueue: "agents", // Shared task queue for agent workflows
		maxConcurrentActivityTaskExecutions: ACTIVITY_SLOTS.agents, // agent makes many tool calls
		maxConcurrentWorkflowTaskExecutions: 5, // each can be long-running
	},
	// Code indexing and Atlas are the two CPU-bound queues: a tree-sitter pass
	// or a full Atlas analysis can hold this process's single event loop for
	// minutes. Their own queues and low slot counts keep them from taking other
	// queues' slots, but not from taking the CPU, so deployments run them in a
	// separate worker process (`WORKER_TASK_QUEUES`, see
	// ./lib/worker-task-queue-selection.ts; Fizzy #2730).
	{
		taskQueue: CODE_INDEXING_TASK_QUEUE,
		maxConcurrentActivityTaskExecutions: ACTIVITY_SLOTS.codeIndexing, // Low concurrency: CPU-heavy tree-sitter + rate-limited embedding APIs
		maxConcurrentWorkflowTaskExecutions: 3,
	},
	{
		taskQueue: CODE_INDEX_REPOSITORY_ACTIVITY_TASK_QUEUE,
		maxConcurrentActivityTaskExecutions: ACTIVITY_SLOTS.codeIndexRepository,
		activitiesOnly: true,
	},
	// Atlas's own queue also keeps any foreign/stale worker polling a shared
	// queue from grabbing (and failing "not registered") these activities.
	// Concurrency is capped low because each structure activity does a
	// multi-GB-ish clone + parse.
	{
		taskQueue: "atlas", // must match ATLAS_TASK_QUEUE in @repo/atlas
		maxConcurrentActivityTaskExecutions: ACTIVITY_SLOTS.atlas,
		maxConcurrentWorkflowTaskExecutions: 2,
	},
	{
		taskQueue: "trigger-system", // Task queue for trigger system (webhooks, schedules, Slack mentions)
		maxConcurrentActivityTaskExecutions: ACTIVITY_SLOTS.triggerSystem,
		maxConcurrentWorkflowTaskExecutions: 10,
	},
	// The Publishing Suite reconciliation sweep gets its OWN queue, for the
	// same reason Living Documents auto-refresh does above — and here the
	// starvation runs the other way. This sweep drains obligations left
	// behind by the publishing dispatcher, whose schedule is overlap: "SKIP"
	// and whose workflow can hold an execution open for hours. Sharing a
	// queue with it means a reconciliation tick competes for slots with the
	// very workflow whose stalling created the rows it is draining. The
	// queue is what makes the sweep's progress independent of the
	// dispatcher's, which is the whole reason it is not simply another step
	// on the dispatcher tick.
	//
	// The queue name is IMPORTED, not copied. A schedule pointing at a
	// queue nothing polls produces workflows that queue up in Temporal
	// forever with nothing red anywhere, so the two must agree — and
	// sharing the symbol makes them the same string rather than two
	// strings a guard has to notice diverging. `./schedules` is already in
	// this process's module graph (worker.ts -> worker-startup.ts ->
	// schedules.ts), and schedules.ts's own static graph is seven modules
	// none of which is a worker, so this adds neither a load nor a cycle.
	{
		taskQueue: PUBLISHING_RECONCILE_TASK_QUEUE,
		maxConcurrentActivityTaskExecutions: ACTIVITY_SLOTS.publishingReconcile,
		maxConcurrentWorkflowTaskExecutions: 2,
	},
	// `monitoring` is a back-compat alias for the canonical
	// `fabric-worker` queue. Earlier deployments set
	// `TEMPORAL_MONITORING_TASK_QUEUE=monitoring` in their env, and the
	// alertmanager webhook handler used to default to that string.
	// We register a dedicated worker for the same queue name so those
	// deployments don't break on upgrade — workflows enqueued on
	// `monitoring` still find a consumer. The handler default has been
	// switched to `fabric-worker`, so net-new deployments use only the
	// canonical queue; this is purely a deprecation bridge.
	{
		taskQueue: "monitoring",
		maxConcurrentActivityTaskExecutions: ACTIVITY_SLOTS.monitoringAlias,
		maxConcurrentWorkflowTaskExecutions: 5,
	},
	// Durable CopilotKit assistant runs get their OWN queue: a run that waits
	// past the web runtime's pickup timeout is taken back into the request,
	// so on a shared foreground queue a burst of document generation would
	// silently turn durable runs off, and assistant turns would take the
	// slots document generation is waiting on.
	{
		taskQueue: AGUI_RUN_TASK_QUEUE,
		maxConcurrentActivityTaskExecutions: ACTIVITY_SLOTS.aguiRuns,
		maxConcurrentWorkflowTaskExecutions: 10,
		// A Stop reaches the activity only in a heartbeat response, and the
		// SDK otherwise throttles heartbeats to ~80% of the 30 s heartbeat
		// timeout. With 1 s, a stopped turn ends within about a second of its
		// next event (10 s while the agent is quiet), as on the orchestrator.
		maxHeartbeatThrottleInterval: "1s",
	},
];

/**
 * The queues this process polls, chosen by `WORKER_TASK_QUEUES` or
 * `WORKER_EXCLUDED_TASK_QUEUES` (all of them when neither is set). Exported
 * for the worker bootstrap test.
 */
export function selectTaskQueueWorkers(
	env: Readonly<Record<string, string | undefined>> = process.env,
): TaskQueueWorkerOptions[] {
	// Treat the checkout activity queue as part of the code-indexing deployment
	// group so existing heavy/general worker selections keep it on the heavy copy.
	const selectedQueueName = (taskQueue: string) =>
		taskQueue === CODE_INDEX_REPOSITORY_ACTIVITY_TASK_QUEUE
			? CODE_INDEXING_TASK_QUEUE
			: taskQueue;
	// Only a worker explicitly assigned to Direct should reserve these slots.
	const dedicated = env.WORKER_TASK_QUEUES?.split(",").some(
		(name) => name.trim() === DIRECT_CHAT_TASK_QUEUE,
	);
	const queues: readonly TaskQueueWorkerOptions[] = dedicated
		? [
				...TASK_QUEUE_WORKERS,
				{
					taskQueue: DIRECT_CHAT_TASK_QUEUE,
					maxConcurrentActivityTaskExecutions: ACTIVITY_SLOTS.fabric,
					maxConcurrentWorkflowTaskExecutions: 5,
					// Direct streams cumulative text via activity heartbeats.
					maxHeartbeatThrottleInterval: "200ms",
				},
			]
		: TASK_QUEUE_WORKERS;
	const selected = selectTaskQueues(
		[...new Set(queues.map((queue) => selectedQueueName(queue.taskQueue)))],
		env,
	);
	return queues.filter((queue) =>
		selected.includes(selectedQueueName(queue.taskQueue)),
	);
}

/** Activity slots a set of queue workers can run at once. */
export function activitySlotTotal(
	queues: readonly Pick<
		TaskQueueWorkerOptions,
		"maxConcurrentActivityTaskExecutions"
	>[],
): number {
	return queues.reduce(
		(sum, queue) => sum + queue.maxConcurrentActivityTaskExecutions,
		0,
	);
}

/**
 * Activity slots that may hold a database connection: the queues' slots less
 * those of `DATABASE_FREE_TASK_QUEUES`. Exported for the worker bootstrap test.
 */
export function databaseSlotTotal(
	queues: readonly Pick<
		TaskQueueWorkerOptions,
		"taskQueue" | "maxConcurrentActivityTaskExecutions"
	>[],
): number {
	return activitySlotTotal(
		queues.filter(
			(queue) => !DATABASE_FREE_TASK_QUEUES.has(queue.taskQueue),
		),
	);
}

/**
 * Resolved once at load, so an invalid selection stops the process before it
 * connects to anything instead of leaving a queue silently unpolled.
 */
const SELECTED_TASK_QUEUE_WORKERS = selectTaskQueueWorkers();

/**
 * Size the database pool against the work this process actually admits.
 *
 * `pg` defaults to 10 connections. That default was silently governing a
 * process that admits 89 concurrent activities — the sum of `ACTIVITY_SLOTS`
 * above, so re-add it whenever a key is added or changed rather than trusting
 * this figure — so the pool saturated under ordinary scheduled bursts and,
 * because `connectionTimeoutMillis` also bounds queued callers, surfaced as
 * timeout-shaped Prisma errors rather than as anything recognisably
 * pool-related. A process limited to some queues (`WORKER_TASK_QUEUES`) is
 * sized from those queues' slots alone, and slots on a queue that never
 * touches the database (`DATABASE_FREE_TASK_QUEUES`) are not counted.
 *
 * Half the slot count is the compromise: activities hold a connection for a
 * fraction of their lifetime (most of it is spent in LLM and HTTP calls), so
 * one-per-slot would reserve capacity that is never concurrently used, and the
 * ceiling has to leave room for every other replica sharing the same database.
 * Set DATABASE_POOL_MAX explicitly to override.
 */
function applyDatabasePoolBudget(): void {
	if (process.env.DATABASE_POOL_MAX) {
		return;
	}
	process.env.DATABASE_POOL_MAX = String(
		Math.ceil(databaseSlotTotal(SELECTED_TASK_QUEUE_WORKERS) / 2),
	);
}

let metricsServer: Server | null = null;

/** Workers currently polling, so the signal handler can drain them. */
let activeWorkers: Worker[] = [];

/** Resolves when every worker has finished draining. */
let workersRunning: Promise<unknown> | null = null;

/** Guards against SIGINT and SIGTERM both arriving. */
let shuttingDown = false;
let stopWarmup: (() => void) | undefined;

function stopLocalModelsWarmup() {
	stopWarmup?.();
	stopWarmup = undefined;
}

/**
 * How long to let in-flight work finish before exiting anyway. Container
 * runtimes send SIGKILL a fixed interval after SIGTERM, so this has to expire
 * first or the drain is cut off mid-write with no chance to report back.
 */
const SHUTDOWN_DRAIN_TIMEOUT_MS = 25_000;
const SHUTDOWN_REDIS_TIMEOUT_MS = 3_000;

/**
 * Bundle workflows once at boot; every task queue below is created from
 * the result. The options — including the workflow interceptor modules,
 * which only take effect when passed here — live in
 * ./lib/workflow-bundle-options so a test can assert against the same
 * object this passes to the bundler.
 */
async function getWorkflowBundle() {
	return await bundleWorkflowCode(
		buildWorkflowBundleOptions(require.resolve("./workflows")),
	);
}

/**
 * Main worker function
 */
async function run() {
	console.log("[Worker] Starting Temporal worker...");

	// Non-fatal config check for the PartyKit realtime publishers. PartyKit is
	// optional in some environments, so a missing value only degrades a
	// feature (no live progress broadcasts) rather than blocking worker boot —
	// but the degradation is otherwise silent, so warn loudly at startup
	// instead of letting operators discover it via an empty activity feed.
	if (!process.env.NEXT_PUBLIC_PARTYKIT_HOST) {
		console.warn(
			"[Worker] NEXT_PUBLIC_PARTYKIT_HOST is not set — PartyKit realtime broadcasts will target the localhost:1999 fallback and likely fail outside local dev.",
		);
	}
	// Local dev PartyKit (localhost) doesn't expect auth, so a missing secret
	// is only worth a warning when broadcasts target a real host.
	const partykitHost =
		process.env.NEXT_PUBLIC_PARTYKIT_HOST || "localhost:1999";
	if (
		!process.env.AGENT_SERVICE_SECRET &&
		!partykitHost.startsWith("localhost")
	) {
		console.warn(
			"[Worker] AGENT_SERVICE_SECRET is not set — PartyKit publishes will be sent unauthenticated.",
		);
	}

	// Surface env warnings early so they land on the same boot log line
	// operators see when they restart manually. Non-fatal — audit
	// retention is opt-in and operators may deliberately configure a
	// shorter window.
	validateAuditRetentionDays();
	validatePmSyncLogRetentionDays();

	// Key material is read lazily at the first encrypt or decrypt, so a worker
	// configured with an active key version it does not hold starts cleanly and
	// then fails EVERY credential read for as long as it runs — surfacing far
	// away, as a per-feature error at the end of a workflow, long after the
	// deploy that caused it.
	//
	// Fatal, because the damage is not confined to this worker. Workers compete
	// for tasks on a shared queue, so one that cannot read credentials does not
	// simply do less work — it wins a share of the work and fails it, while a
	// correctly-configured sibling succeeds at the rest. That reads as an
	// intermittent product bug, which is the hardest kind to trace back to a
	// deployment. Refusing to start removes it from the pool instead.
	//
	// Safe to be fatal only because the deploy no longer activates a key version
	// an environment has no material for (deployment/azure/main.bicep takes it as
	// a parameter, resolved from the vault), so an unseeded environment gets the
	// legacy key and boots. `advisory` covers the states that still work.
	const encryptionProblem = describeEncryptionKeyMisconfiguration();
	if (encryptionProblem?.severity === "fatal") {
		throw new Error(
			`[Worker] Encryption is misconfigured — every stored-credential read would fail, and this worker would fail a share of the queue's tasks while its siblings succeed. ${encryptionProblem.message}`,
		);
	}
	if (encryptionProblem) {
		console.warn(`[Worker] ${encryptionProblem.message}`);
	}

	// Install the Temporal runtime with core metrics export before any native
	// call (connect / Worker.create) creates the default, exporter-less one.
	installTemporalRuntime();

	// Initialize OpenTelemetry before starting the worker
	initTelemetry();

	// Azure Application Insights — metrics + alerting backend. Idempotent
	// + safe; no-ops when APPLICATIONINSIGHTS_CONNECTION_STRING is unset.
	initAppInsights();

	// Started before bundling and connecting, so a worker that dies during
	// startup or its first replays still leaves a line.
	startWorkerMemoryLog();

	// Start the Prometheus scrape server. Bound to METRICS_PORT (or 9464).
	const metricsPort = Number.parseInt(process.env.METRICS_PORT ?? "9464", 10);
	try {
		metricsServer = createMetricsHttpServer({ port: metricsPort });
		console.log(
			`[Worker] Prometheus /metrics endpoint listening on :${metricsPort}`,
		);
	} catch (err) {
		// Failure to bind the scrape port must NOT prevent worker boot —
		// metrics are observability, not a correctness gate.
		console.warn(
			"[Worker] Failed to start metrics HTTP server",
			err instanceof Error ? err.message : err,
		);
	}

	const config = getTemporalConfig();

	try {
		// Create connection to Temporal Server
		console.log(`[Worker] Connecting to ${config.address}...`);

		const connectionOptions: Parameters<
			typeof NativeConnection.connect
		>[0] = {
			address: config.address,
		};

		// Configure authentication for Temporal Cloud
		if (config.apiKey) {
			// API Key authentication (recommended for Temporal Cloud)
			connectionOptions.apiKey = config.apiKey;
			// Get system root CA certificates for TLS verification
			// The native Rust core doesn't have access to system CAs, so we must provide them
			const rootCerts = tls.rootCertificates.join("\n");
			connectionOptions.tls = {
				serverRootCACertificate: Buffer.from(rootCerts),
			};
			console.log(
				"[Worker] Using API Key authentication for Temporal Cloud",
			);
		} else if (
			config.tls &&
			process.env.TEMPORAL_CLIENT_CERT &&
			process.env.TEMPORAL_CLIENT_KEY
		) {
			// mTLS authentication (alternative method using client certificates)
			connectionOptions.tls = {
				clientCertPair: {
					crt: Buffer.from(process.env.TEMPORAL_CLIENT_CERT),
					key: Buffer.from(process.env.TEMPORAL_CLIENT_KEY),
				},
			};
			console.log("[Worker] Using mTLS certificate authentication");
		} else if (config.tls) {
			// TLS enabled but no authentication (useful for self-hosted with TLS)
			connectionOptions.tls = true;
			console.log("[Worker] Using TLS without authentication");
		} else {
			assertInsecureConnectionAllowed("[Worker]");
			console.log(
				"[Worker] Using insecure connection (local development)",
			);
		}

		const connection = await NativeConnection.connect(connectionOptions);
		console.log("[Worker] Connected to Temporal Server");

		// Bundle workflows once (with publicPath fix for Temporal's VM sandbox)
		console.log("[Worker] Bundling workflows...");
		const workflowBundle = await getWorkflowBundle();
		console.log("[Worker] Workflow bundle created");

		// Combined interceptor options: OTEL telemetry (if enabled) +
		// correlation-ID propagation (always on). Every worker below
		// spreads this so the correlation interceptors land once at the
		// boundary and cover all current + future activities/workflows
		// with no per-callsite work.
		const telemetryOptions = getCombinedInterceptors();
		if (isTelemetryEnabled()) {
			console.log("[Worker] OpenTelemetry tracing enabled");
		}
		console.log(
			"[Worker] Correlation-ID propagation enabled (activity inbound + workflow outbound)",
		);

		// One worker per selected queue, created in the order declared above.
		// Assigned to activeWorkers as each is created, so a signal arriving
		// mid-startup still drains whatever is already polling.
		activeWorkers = [];
		for (const queueWorker of SELECTED_TASK_QUEUE_WORKERS) {
			const { activitiesOnly, ...queue } = queueWorker;
			activeWorkers.push(
				await Worker.create({
					connection,
					namespace: config.namespace,
					// Use pre-bundled workflows with publicPath fix
					...(activitiesOnly ? {} : { workflowBundle }),
					activities, // Activity implementations
					// Reuse V8 context across workflow executions — major RAM/CPU
					// reduction with no behavior change (sandbox isolation is preserved).
					reuseV8Context: true,
					...queue,
					...telemetryOptions,
				}),
			);
		}

		console.log("[Worker] Workers created successfully");
		console.log(`[Worker] Namespace: ${config.namespace}`);
		console.log(
			`[Worker] Task Queues: ${SELECTED_TASK_QUEUE_WORKERS.map((queue) => queue.taskQueue).join(", ")}`,
		);

		workersRunning = startWorkerRuntime(activeWorkers);
		const servesChat = SELECTED_TASK_QUEUE_WORKERS.some(
			({ taskQueue }) =>
				taskQueue === ORCHESTRATOR_TASK_QUEUE ||
				taskQueue === DIRECT_CHAT_TASK_QUEUE,
		);
		if (servesChat && !shuttingDown) {
			stopWarmup = startLocalOllamaWarmup();
		}
		try {
			await workersRunning;
		} finally {
			stopLocalModelsWarmup();
		}
	} catch (error) {
		console.error("[Worker] Failed to start worker:", error);
		process.exit(1);
	}
}

/**
 * Graceful shutdown handler
 */
function setupShutdownHandlers() {
	const shutdown = async (signal: string) => {
		if (shuttingDown) {
			return;
		}
		shuttingDown = true;
		stopLocalModelsWarmup();
		console.log(`[Worker] Received ${signal}, shutting down gracefully...`);

		// Ask every worker to stop accepting tasks and finish what it holds.
		// This used to be left entirely to the SDK's own signal handling while
		// this function raced ahead to process.exit(0) — and won, because
		// closing a metrics server and flushing telemetry takes far less time
		// than draining activities. In-flight work was killed mid-task on every
		// deploy and every autoscale-down, which Temporal then reports as
		// "Task not found when completing" / "Activity not found".
		//
		// shutdown() is synchronous and only signals intent; the promise
		// returned by run() is what actually resolves once draining completes.
		for (const worker of activeWorkers) {
			try {
				worker.shutdown();
			} catch (error) {
				console.error(
					"[Worker] Failed to signal shutdown to a worker:",
					error instanceof Error ? error.message : error,
				);
			}
		}

		if (workersRunning) {
			let drainTimer: NodeJS.Timeout | undefined;
			const drained = await Promise.race([
				workersRunning.then(() => true).catch(() => true),
				new Promise<false>((resolve) => {
					drainTimer = setTimeout(
						() => resolve(false),
						SHUTDOWN_DRAIN_TIMEOUT_MS,
					);
				}),
			]);
			if (drainTimer) {
				clearTimeout(drainTimer);
			}
			if (!drained) {
				console.warn(
					`[Worker] Drain did not finish within ${SHUTDOWN_DRAIN_TIMEOUT_MS}ms; exiting with work still in flight.`,
				);
			}
		}

		// Bound the whole Redis cleanup, including a pending handshake.
		let redisTimer: NodeJS.Timeout | undefined;
		try {
			await Promise.race([
				disconnectRedisPublisher(),
				new Promise<void>((resolve) => {
					redisTimer = setTimeout(() => {
						console.warn(
							`[Worker] Redis cleanup did not finish within ${SHUTDOWN_REDIS_TIMEOUT_MS}ms.`,
						);
						resolve();
					}, SHUTDOWN_REDIS_TIMEOUT_MS);
				}),
			]);
		} catch (error) {
			console.warn("[Worker] Redis cleanup failed:", error);
		} finally {
			clearTimeout(redisTimer);
		}

		// Close metrics HTTP server so the loopback port releases.
		if (metricsServer) {
			await new Promise<void>((resolve) =>
				metricsServer?.close(() => resolve()),
			);
			metricsServer = null;
		}
		// Flush the optional isolated Application Insights client before its
		// providers are released, then flush the process-wide OTel pipeline.
		await shutdownAppInsights();
		await shutdownTelemetry();
		process.exit(0);
	};

	process.on("SIGINT", () => shutdown("SIGINT"));
	process.on("SIGTERM", () => shutdown("SIGTERM"));
}

// Size the DB pool before any activity can open a connection.
applyDatabasePoolBudget();

// Set up shutdown handlers
setupShutdownHandlers();

// Add unhandled rejection and exception handlers for debugging
process.on("unhandledRejection", (reason, promise) => {
	console.error("[Worker] Unhandled Promise Rejection:", reason);
	console.error("[Worker] Promise:", promise);
});

process.on("uncaughtException", (error) => {
	console.error("[Worker] Uncaught Exception:", error);
	process.exit(1);
});

// Start the worker
run().catch((error) => {
	console.error("[Worker] Fatal error:", error);
	process.exit(1);
});
