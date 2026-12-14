/**
 * Audit Log Export — pure core (SOC 2 CC7.2/CC7.3).
 *
 * App audit events used to live only in Postgres: nothing reached Log
 * Analytics, so there was no external, independently-retained copy to alert
 * on or to forensically query after a database compromise. This module is
 * the pure half of the exporter that fixes that:
 *
 *  - {@link toAuditExportPayload} maps one `audit_log` row to the record
 *    sent to Azure Log Analytics, re-running the sensitive-key redactor on
 *    `metadata` as defense in depth (rows are redacted at write time, but a
 *    row that somehow reached the DB unredacted must still not leak).
 *  - {@link AuditExportBatcher} splits the stream into ingestion batches
 *    capped by row count AND serialized size.
 *  - {@link AuditExportContentHasher} folds the ordered payloads into the
 *    SHA-256 recorded on the export marker.
 *  - {@link runAuditLogExportOnce} orchestrates one run over injected ports
 *    (find seal → stream rows → POST batches → write marker), so the
 *    marker-only-after-acceptance invariant is unit-testable with no
 *    database and no network. The DB-aware ports live in
 *    `./audit-log-export-store`; the HTTP ingestion port lives in the
 *    Temporal activity. Mirrors the pure/store split of the seal chain
 *    (`audit-log-seal.ts` / `audit-log-seal-store.ts`).
 *
 * Delivery semantics: at-least-once. A window's marker is written only
 * after every batch was accepted (HTTP 204); a failure mid-window leaves no
 * marker and the next run re-sends the same window with the same stable
 * `AuditId`s (the `audit_log` row ids), so downstream dedup by `AuditId`
 * collapses the overlap. Only SEALED windows are ever exported: selection
 * is driven by `audit_log_seal` rows, so the unsealed tail (rows newer
 * than the newest seal's `periodEnd`) is structurally unreachable.
 *
 * Every run also emits one heartbeat record (same stream) when there is no
 * unexported sealed window, so "no heartbeat in Log Analytics" is the
 * alertable signal that the exporter itself stopped.
 */

import { createHash } from "node:crypto";
import { redactSensitiveKeys } from "@repo/utils/sensitive-keys";
import { canonicalize } from "./audit-log-seal";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Domain-separation tag folded into the export content hash. */
const EXPORT_CONTENT_HASH_DOMAIN = "fabric-audit-export:v1";

/** Max records per ingestion batch (Azure DCE guidance: ≤500 rows/request). */
export const AUDIT_EXPORT_MAX_BATCH_ROWS = 500;

/** Max summed serialized record bytes per batch (~1 MB of JSON per POST). */
export const AUDIT_EXPORT_MAX_BATCH_BYTES = 1_000_000;

/** Azure Data Collection ingestion API version. */
export const AUDIT_EXPORT_INGESTION_API_VERSION = "2023-01-01";

/** Env var names for the exporter configuration (single source of truth). */
export const AUDIT_EXPORT_ENV = {
	endpoint: "FABRIC_AUDIT_LOG_EXPORT_DCE_ENDPOINT",
	dcrId: "FABRIC_AUDIT_LOG_EXPORT_DCR_ID",
	streamName: "FABRIC_AUDIT_LOG_EXPORT_STREAM_NAME",
} as const;

// ---------------------------------------------------------------------------
// Row → payload mapping (pure)
// ---------------------------------------------------------------------------

/**
 * A subset of an `audit_log` row sufficient to export: every column of the
 * Prisma `AuditLog` model. `metadata` is the JSON column as stored.
 */
export interface ExportableAuditRow {
	id: string;
	organizationId: string | null;
	userId: string | null;
	actorType: string;
	actorEmailSnapshot: string | null;
	actorNameSnapshot: string | null;
	impersonatedById: string | null;
	action: string;
	category: string;
	severity: string;
	outcome: string;
	resourceType: string | null;
	resourceId: string | null;
	resourceName: string | null;
	projectId: string | null;
	ipAddress: string | null;
	userAgent: string | null;
	requestId: string | null;
	sessionId: string | null;
	metadata: unknown;
	durationMs: number | null;
	createdAt: Date;
}

/**
 * One `audit_log` row as an ingestion record. `AuditId` is the stable row
 * id — the downstream dedup key for at-least-once re-sends. Field names are
 * PascalCase to match the Log Analytics basic/custom-log table convention
 * the Data Collection Rule (batch C2) maps them into.
 */
export interface AuditExportPayload {
	RecordType: "audit_log";
	AuditId: string;
	CreatedAt: string;
	OrganizationId: string | null;
	UserId: string | null;
	ProjectId: string | null;
	ActorType: string;
	ActorEmailSnapshot: string | null;
	ActorNameSnapshot: string | null;
	ImpersonatedById: string | null;
	Action: string;
	Category: string;
	Severity: string;
	Outcome: string;
	ResourceType: string | null;
	ResourceId: string | null;
	ResourceName: string | null;
	IpAddress: string | null;
	UserAgent: string | null;
	RequestId: string | null;
	SessionId: string | null;
	/** Metadata with sensitive keys redacted (defense in depth). */
	Metadata: unknown;
	DurationMs: number | null;
}

/**
 * Liveness record posted to the same stream when no sealed window is
 * waiting to export. `AuditId` is deterministic for a given sealed-through
 * state, so a Temporal retry re-sends the identical id (dedup-stable);
 * distinct heartbeats are told apart by `HeartbeatAt`/`TimeGenerated`.
 */
export interface AuditExportHeartbeatPayload {
	RecordType: "heartbeat";
	AuditId: string;
	HeartbeatAt: string;
	SealedThrough: string | null;
	NewestSealSequence: number | null;
	ExportedThroughSequence: number | null;
	RowCount: 0;
}

/** Anything the exporter can POST: an audit row record or a heartbeat. */
export type AuditExportRecord =
	| AuditExportPayload
	| AuditExportHeartbeatPayload;

/**
 * Map one audit_log row to its ingestion payload. `metadata` is re-run
 * through the shared sensitive-key redactor unconditionally — callers are
 * not trusted to have redacted at write time (see `audit-log.ts`).
 */
export function toAuditExportPayload(
	row: ExportableAuditRow,
): AuditExportPayload {
	return {
		RecordType: "audit_log",
		AuditId: row.id,
		CreatedAt:
			row.createdAt instanceof Date
				? row.createdAt.toISOString()
				: String(row.createdAt),
		OrganizationId: row.organizationId ?? null,
		UserId: row.userId ?? null,
		ProjectId: row.projectId ?? null,
		ActorType: row.actorType,
		ActorEmailSnapshot: row.actorEmailSnapshot ?? null,
		ActorNameSnapshot: row.actorNameSnapshot ?? null,
		ImpersonatedById: row.impersonatedById ?? null,
		Action: row.action,
		Category: row.category,
		Severity: row.severity,
		Outcome: row.outcome,
		ResourceType: row.resourceType ?? null,
		ResourceId: row.resourceId ?? null,
		ResourceName: row.resourceName ?? null,
		IpAddress: row.ipAddress ?? null,
		UserAgent: row.userAgent ?? null,
		RequestId: row.requestId ?? null,
		SessionId: row.sessionId ?? null,
		Metadata: redactSensitiveKeys(row.metadata ?? null),
		DurationMs: row.durationMs ?? null,
	};
}

/** Build the per-run heartbeat record from the current seal/export state. */
export function buildAuditExportHeartbeatPayload(
	info: AuditExportHeartbeatInfo,
	now: Date,
): AuditExportHeartbeatPayload {
	const sealedThrough = info.sealedThrough?.toISOString() ?? null;
	return {
		RecordType: "heartbeat",
		AuditId: `heartbeat:${info.newestSealSequence ?? "none"}:${sealedThrough ?? "genesis"}`,
		HeartbeatAt: now.toISOString(),
		SealedThrough: sealedThrough,
		NewestSealSequence: info.newestSealSequence,
		ExportedThroughSequence: info.exportedThroughSequence,
		RowCount: 0,
	};
}

// ---------------------------------------------------------------------------
// Batching (pure)
// ---------------------------------------------------------------------------

export interface AuditExportBatchLimits {
	maxRows: number;
	maxBytes: number;
}

export const DEFAULT_AUDIT_EXPORT_BATCH_LIMITS: AuditExportBatchLimits = {
	maxRows: AUDIT_EXPORT_MAX_BATCH_ROWS,
	maxBytes: AUDIT_EXPORT_MAX_BATCH_BYTES,
};

/** Serialized size of one record toward the batch byte cap (JSON + comma). */
export function auditExportRecordBytes(record: AuditExportRecord): number {
	return Buffer.byteLength(JSON.stringify(record), "utf8") + 1;
}

/**
 * Incremental batch splitter: records are pushed in canonical order and
 * `push` returns a completed batch whenever the next record would breach
 * either cap (row count or summed serialized bytes). Order is stable —
 * batches partition the input sequence. A single record larger than the
 * byte cap is emitted alone (a record cannot be split); if Azure rejects
 * it, the run fails without a marker rather than silently dropping data.
 */
export class AuditExportBatcher {
	private records: AuditExportRecord[] = [];
	private bytes = 0;

	constructor(
		private readonly limits: AuditExportBatchLimits = DEFAULT_AUDIT_EXPORT_BATCH_LIMITS,
	) {}

	push(record: AuditExportRecord): AuditExportRecord[] | null {
		const size = auditExportRecordBytes(record);
		if (
			this.records.length > 0 &&
			(this.records.length >= this.limits.maxRows ||
				this.bytes + size > this.limits.maxBytes)
		) {
			const completed = this.drain();
			this.add(record, size);
			return completed;
		}
		this.add(record, size);
		return null;
	}

	/** Drain whatever remains (the final partial batch). */
	flush(): AuditExportRecord[] {
		return this.drain();
	}

	private add(record: AuditExportRecord, size: number): void {
		this.records.push(record);
		this.bytes += size;
	}

	private drain(): AuditExportRecord[] {
		const out = this.records;
		this.records = [];
		this.bytes = 0;
		return out;
	}
}

// ---------------------------------------------------------------------------
// Content hash (pure)
// ---------------------------------------------------------------------------

/**
 * Incremental SHA-256 over the exported payloads, fed in canonical order.
 * Per record it folds the `AuditId` and the digest of the canonical payload
 * (key-sorted, via the seal module's {@link canonicalize}), so the stored
 * marker hash detects any divergence between what was sealed in Postgres
 * and what was sent. The domain tag keeps an EMPTY window's hash stable and
 * distinct, mirroring `ContentHasher` in the seal chain.
 */
export class AuditExportContentHasher {
	private readonly hash = createHash("sha256");
	private count = 0;

	constructor() {
		this.hash.update(`${EXPORT_CONTENT_HASH_DOMAIN}\n`);
	}

	update(payload: AuditExportPayload): void {
		const payloadDigest = createHash("sha256")
			.update(canonicalize(payload))
			.digest("hex");
		this.hash.update(payload.AuditId);
		this.hash.update("\n");
		this.hash.update(payloadDigest);
		this.hash.update("\n");
		this.count += 1;
	}

	digest(): { contentHash: string; rowCount: number } {
		return { contentHash: this.hash.digest("hex"), rowCount: this.count };
	}
}

// ---------------------------------------------------------------------------
// Configuration + ingestion URL (pure)
// ---------------------------------------------------------------------------

export interface AuditExportConfig {
	dceEndpoint: string;
	dcrImmutableId: string;
	streamName: string;
}

export type AuditExportConfigResolution =
	| { configured: true; config: AuditExportConfig }
	| { configured: false; missing: string[] };

function readEnvTrimmed(
	env: Record<string, string | undefined>,
	name: string,
): string | undefined {
	const raw = env[name]?.trim();
	return raw ? raw : undefined;
}

/**
 * Resolve exporter configuration from env. All three ingestion settings are
 * required; when any is absent the exporter must behave as NOT-CONFIGURED
 * (skip ingestion, never advance a marker, never fake success) — the caller
 * reports the missing names so an operator can fix configuration.
 */
export function resolveAuditExportConfig(
	env: Record<string, string | undefined>,
): AuditExportConfigResolution {
	const dceEndpoint = readEnvTrimmed(env, AUDIT_EXPORT_ENV.endpoint);
	const dcrImmutableId = readEnvTrimmed(env, AUDIT_EXPORT_ENV.dcrId);
	const streamName = readEnvTrimmed(env, AUDIT_EXPORT_ENV.streamName);

	const missing: string[] = [];
	if (!dceEndpoint) {
		missing.push(AUDIT_EXPORT_ENV.endpoint);
	}
	if (!dcrImmutableId) {
		missing.push(AUDIT_EXPORT_ENV.dcrId);
	}
	if (!streamName) {
		missing.push(AUDIT_EXPORT_ENV.streamName);
	}

	if (missing.length > 0) {
		return { configured: false, missing };
	}
	return {
		configured: true,
		// Non-null by the checks above.
		config: {
			dceEndpoint: dceEndpoint as string,
			dcrImmutableId: dcrImmutableId as string,
			streamName: streamName as string,
		},
	};
}

/** Azure Monitor ingestion URL for one DCR stream. */
export function buildAuditExportIngestUrl(config: AuditExportConfig): string {
	const endpoint = config.dceEndpoint.replace(/\/+$/, "");
	return (
		`${endpoint}/dataCollectionRules/${encodeURIComponent(config.dcrImmutableId)}` +
		`/streams/${encodeURIComponent(config.streamName)}` +
		`?api-version=${AUDIT_EXPORT_INGESTION_API_VERSION}`
	);
}

// ---------------------------------------------------------------------------
// Seal selection (pure)
// ---------------------------------------------------------------------------

/** A sealed window candidate: the slice of `audit_log` one seal covers. */
export interface UnexportedSealWindow {
	sequence: number;
	periodStart: Date;
	periodEnd: Date;
}

/**
 * Pick the next seal to export: the oldest (lowest-sequence) seal strictly
 * after `exportedThroughSequence` (the highest marker sequence, or null
 * when nothing has been exported yet).
 *
 * Correct because markers are written ONLY by this exporter, strictly in
 * seal order (the schedule's overlap SKIP plus the marker's unique
 * `sealSequence` keep a single writer at a time), so the exported set is
 * always the prefix `[1..exportedThroughSequence]`. The DB store applies
 * the same rule with a bounded `sequence > exportedThrough` query.
 */
export function selectNextUnexportedSeal<T extends { sequence: number }>(
	sealsAsc: readonly T[],
	exportedThroughSequence: number | null,
): T | null {
	const threshold = exportedThroughSequence ?? 0;
	return sealsAsc.find((seal) => seal.sequence > threshold) ?? null;
}

// ---------------------------------------------------------------------------
// One export run (orchestration over injected ports)
// ---------------------------------------------------------------------------

/** Seal/export state reported by the heartbeat when nothing is pending. */
export interface AuditExportHeartbeatInfo {
	newestSealSequence: number | null;
	sealedThrough: Date | null;
	exportedThroughSequence: number | null;
}

export interface AuditExportMarkerInput {
	sealSequence: number;
	rowCount: number;
	contentHash: string;
}

/**
 * Side-effecting ports for one run. In production the Temporal activity
 * wires the DB store (`audit-log-export-store.ts`) and the HTTP ingestion
 * call; in tests they are in-memory fakes.
 */
export interface AuditExportPorts {
	/** Oldest sealed window with no export marker, or null when caught up. */
	findNextUnexportedSeal(): Promise<UnexportedSealWindow | null>;
	/** Stream every audit_log row of `seal`'s window in (createdAt, id) order. */
	streamSealedWindowRows(
		seal: UnexportedSealWindow,
	): AsyncIterable<ExportableAuditRow>;
	/** Current seal/export high-water marks, for the heartbeat record. */
	getHeartbeatInfo(): Promise<AuditExportHeartbeatInfo>;
	/**
	 * POST one batch to Log Analytics. MUST throw on any non-204 response —
	 * a rejected batch aborts the run before the marker is written.
	 */
	postBatch(records: readonly AuditExportRecord[]): Promise<void>;
	/** Persist the export marker for a fully-accepted window. */
	writeMarker(marker: AuditExportMarkerInput): Promise<void>;
	/** Optional progress callback (Temporal activity heartbeat). */
	onBatchPosted?(info: { batchIndex: number; rowCount: number }): void;
	/** Clock for the heartbeat timestamp. */
	now(): Date;
	/** Batch caps override (tests); defaults to the production caps. */
	batchLimits?: AuditExportBatchLimits;
}

export type AuditExportRunResult =
	| { status: "not_configured"; missing: string[] }
	| {
			status: "heartbeat";
			sealedThrough: string | null;
			exportedThroughSequence: number | null;
	  }
	| {
			status: "exported";
			sealSequence: number;
			rowCount: number;
			batches: number;
			contentHash: string;
	  };

/**
 * Run one export pass:
 *  1. Not configured → report and touch nothing (no reads that matter, no
 *     ingestion, NO marker — never fake success).
 *  2. Oldest unexported sealed window → stream its rows in canonical order,
 *     POST each capped batch, and write the marker ONLY after the last
 *     batch is accepted. Any `postBatch` failure propagates and leaves the
 *     window unmarked, so the next run re-sends it identically.
 *  3. Nothing pending → POST one heartbeat record to the same stream.
 */
export async function runAuditLogExportOnce(
	ports: AuditExportPorts,
	resolution: AuditExportConfigResolution,
): Promise<AuditExportRunResult> {
	if (!resolution.configured) {
		return { status: "not_configured", missing: resolution.missing };
	}

	const seal = await ports.findNextUnexportedSeal();

	if (!seal) {
		const info = await ports.getHeartbeatInfo();
		const heartbeat = buildAuditExportHeartbeatPayload(info, ports.now());
		await ports.postBatch([heartbeat]);
		ports.onBatchPosted?.({ batchIndex: 1, rowCount: 1 });
		return {
			status: "heartbeat",
			sealedThrough: heartbeat.SealedThrough,
			exportedThroughSequence: heartbeat.ExportedThroughSequence,
		};
	}

	const batcher = new AuditExportBatcher(ports.batchLimits);
	const hasher = new AuditExportContentHasher();
	let batches = 0;

	const post = async (
		records: readonly AuditExportRecord[],
	): Promise<void> => {
		await ports.postBatch(records);
		batches += 1;
		ports.onBatchPosted?.({
			batchIndex: batches,
			rowCount: records.length,
		});
	};

	for await (const row of ports.streamSealedWindowRows(seal)) {
		const payload = toAuditExportPayload(row);
		hasher.update(payload);
		const completed = batcher.push(payload);
		if (completed) {
			await post(completed);
		}
	}
	const tail = batcher.flush();
	if (tail.length > 0) {
		await post(tail);
	}

	const { contentHash, rowCount } = hasher.digest();
	await ports.writeMarker({
		sealSequence: seal.sequence,
		rowCount,
		contentHash,
	});

	return {
		status: "exported",
		sealSequence: seal.sequence,
		rowCount,
		batches,
		contentHash,
	};
}
