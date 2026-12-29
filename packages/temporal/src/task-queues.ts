/**
 * Task queue names shared by the worker and every workflow starter.
 *
 * A starter that names a queue nobody polls does not fail — the workflow
 * is accepted and then sits in Temporal forever. The story-column automation
 * did exactly that for its whole life by starting the orchestrator on
 * `"orchestrator"` while the worker polled `"fabric-orchestrator"`. Keep the
 * string in one place so the worker and the starters cannot drift again.
 *
 * This module is intentionally free of imports so it can be pulled into the
 * API package, the web app and the worker without dragging the Temporal SDK
 * or the workflow bundle along.
 */

/**
 * Opt-in isolation for interactive Direct turns. Start a worker with
 * WORKER_TASK_QUEUES=fabric-direct-chat before setting
 * TEMPORAL_DIRECT_CHAT_TASK_QUEUE=fabric-direct-chat on the web process.
 * Leave the general queue running to drain existing turns during rollout.
 */
export const DIRECT_CHAT_TASK_QUEUE = "fabric-direct-chat" as const;

/** Queue the CUGA-inspired orchestrator worker polls. */
export const ORCHESTRATOR_TASK_QUEUE = "fabric-orchestrator" as const;

/**
 * Where the Living Memory repository sync workflow's OWN activities run
 * (begin, sync, record; design 2026-09-23 §5.2). The workflow itself stays on
 * `project-documents`, whose five activity slots serve a member waiting on
 * "Update using context": a twenty-minute clone-and-apply holding one of them
 * would make that member wait.
 *
 * Deliberately the same string as `INSTRUCTION_SYNC_ACTIVITY_TASK_QUEUE`
 * below: both repository syncs share the general worker's activity slots.
 */
export const CONTEXT_SYNC_ACTIVITY_TASK_QUEUE = "fabric-worker" as const;

/**
 * Where the repository sync workflow's OWN activities run (begin, acquire,
 * settle, record). The workflow itself, and the snapshot workflow it starts
 * as a child, stay on `project-instructions`; that queue's two activity slots
 * are sized for upload validation, and a ten-minute clone or a ten-minute
 * settle poll holding one of them would make an upload wait (the reaper
 * schedule is kept off it for the same reason, `schedules.ts:710-722`).
 */
export const INSTRUCTION_SYNC_ACTIVITY_TASK_QUEUE = "fabric-worker" as const;

/**
 * Glossy edition builds (Fizzy #2589, KTD3). Its own queue and activity
 * slots, so a long build cannot starve the interactive `project-documents`
 * queue; the build procedure starts `glossyEditionBuildWorkflow` here.
 */
export const GLOSSY_EDITION_TASK_QUEUE = "glossy-edition" as const;

/**
 * Company context ingestion (Fizzy #2719): workflow and schedule starts,
 * file processing, deletion, and crawl storage and status activities use
 * this queue. Reference-based scrape, map and crawl calls use the dedicated
 * company scraper queue.
 */
export const COMPANY_CONTEXT_TASK_QUEUE = "company-context" as const;

/**
 * Background project context/document embeddings, file ingestion and vector cleanup. Three
 * activity slots bound indexing independently of interactive generation.
 * Workflow starts may stay on their original queue; their embedding activities
 * explicitly use this queue, including workflows already waiting to schedule.
 * Activity queue options are replay-compatible; already-scheduled commands
 * retain their historical queue and must finish on its existing poller.
 */
export const PROJECT_EMBEDDING_TASK_QUEUE = "project-embeddings" as const;

/**
 * Reference-based project URL scrape, map and crawl tasks. Updated workers
 * also poll the original queues to drain activities already scheduled there.
 */
export const URL_SOURCE_SCRAPER_ACTIVITY_TASK_QUEUE =
	"url-source-scraper" as const;

/** Connector sync activities that load configuration or call providers. */
export const CONNECTOR_SYNC_ACTIVITY_TASK_QUEUE = "connector-sync" as const;

/** Checkout and credential check activities poll alongside code indexing. */
export const CODE_INDEX_REPOSITORY_ACTIVITY_TASK_QUEUE =
	"code-indexing-repository" as const;

/** Reference-based company URL scraping has its own activity slots. */
export const COMPANY_URL_SOURCE_SCRAPER_ACTIVITY_TASK_QUEUE =
	"company-url-source-scraper" as const;

/**
 * Interactive document generation, including tracking and dependency probes.
 * Separate from both indexing and the legacy project-documents activity queue,
 * which must keep draining commands already recorded in workflow histories.
 * Activities only: its worker has no workflow bundle, so never start a workflow
 * here.
 */
export const PROJECT_DOCUMENT_GENERATION_ACTIVITY_TASK_QUEUE =
	"project-document-generation" as const;

/**
 * Durable CopilotKit assistant runs (`agUiAgentRunWorkflow` and its one
 * activity). Their own queue, not the document-generation one: a person is
 * waiting on both, and an assistant run that cannot get a slot within the
 * web runtime's pickup timeout falls back to running in the request, so a
 * shared, busy queue would quietly turn durable runs off while also taking
 * slots from foreground document generation.
 */
export const AGUI_RUN_TASK_QUEUE = "agui-runs" as const;

/**
 * Project discovery, scope intake, meeting operations and ingestion control.
 * Five independent activity slots keep visible progress off both bulk indexing
 * and legacy scheduled commands. Workflow starts keep their existing queues.
 * Activities only: its worker has no workflow bundle, so never start a workflow
 * here.
 */
export const PROJECT_OPERATIONS_ACTIVITY_TASK_QUEUE =
	"project-operations" as const;

/**
 * Server-side export of client-document Proposals to PDF and Word (Fizzy
 * #2946). Its own queue with two activity slots: each export runs one
 * headless Chromium, so the queue bounds how many browsers one worker holds
 * at a time and keeps a slow print off the generation queues. A queue bounds
 * concurrency, not memory: every queue still shares one worker process.
 */
export const PROPOSAL_EXPORT_TASK_QUEUE = "proposal-export" as const;

/**
 * Transcribing MP4 meeting recordings from connected transcript folders
 * (Fizzy #3634). One activity holds a slot for as long as a three-hour
 * recording takes to read and transcribe, so it has its own few slots rather
 * than taking meeting operations' slots. ffmpeg runs as a child process, so
 * the event loop is not held. Activities only: the recordings workflow runs
 * on `project-documents`, so never start a workflow here.
 */
export const TRANSCRIPT_RECORDINGS_ACTIVITY_TASK_QUEUE =
	"transcript-recordings" as const;

/** Long-running remote evaluation polling has two dedicated activity slots. */
export const CONTEXT_QUALITY_TASK_QUEUE = "context-quality" as const;
