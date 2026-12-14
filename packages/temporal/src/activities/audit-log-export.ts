/**
 * Audit Log Export Activity
 *
 * Streams the oldest unexported SEALED audit-log window to Azure Log
 * Analytics (Data Collection Endpoint/Rule ingestion), driven by the
 * 15-minute `auditLogExportWorkflow` schedule. All mapping, batching,
 * hashing, and marker ordering lives in `@repo/database`
 * (`runAuditLogExportOnce`); this activity is the side-effecting boundary
 * that reads env, acquires the managed-identity token, POSTs batches, and
 * heartbeats progress.
 *
 * Behaviour:
 *  - Configuration comes from `FABRIC_AUDIT_LOG_EXPORT_DCE_ENDPOINT`,
 *    `FABRIC_AUDIT_LOG_EXPORT_DCR_ID`, and
 *    `FABRIC_AUDIT_LOG_EXPORT_STREAM_NAME`. When any is absent the activity
 *    reports `not_configured` and touches NOTHING — no ingestion call and
 *    no marker — so a missing configuration can never masquerade as a
 *    successful export.
 *  - Each batch is POSTed gzip-compressed to
 *    `{endpoint}/dataCollectionRules/{dcrId}/streams/{streamName}` with a
 *    managed-identity bearer token (`DefaultAzureCredential`, the lazy
 *    `@azure/identity` pattern the Azure Monitor log source already uses —
 *    `@azure/identity` is an existing dependency of this package). A
 *    non-204 response throws: the activity fails, Temporal retries, and no
 *    marker is written, so the next attempt re-sends the same window with
 *    the same `AuditId`s (at-least-once; downstream dedups by `AuditId`).
 *  - The marker is written by the DB layer only after every batch was
 *    accepted. When no sealed window is pending, one heartbeat record is
 *    posted instead, keeping the exporter's liveness visible in Log
 *    Analytics.
 *
 * The optional `deps` parameter is a test seam (fake fetch/token/store);
 * the worker always calls the activity with no arguments.
 */

import { gzipSync } from "node:zlib";
import {
	type AuditExportRecord,
	type AuditExportRunResult,
	buildAuditExportIngestUrl,
	findNextUnexportedSeal,
	getAuditExportHeartbeatInfo,
	resolveAuditExportConfig,
	runAuditLogExportOnce,
	streamSealedAuditWindow,
	writeAuditExportMarker,
} from "@repo/database";
import { logger } from "@repo/logs";
import { heartbeat } from "@temporalio/activity";

// Re-export so the workflow can type its return value without reaching into
// @repo/database directly (mirrors the seal activity/workflow split).
export type { AuditExportRunResult };

/** Azure Monitor / Log Analytics ingestion scope for the bearer token. */
const MONITOR_TOKEN_SCOPE = "https://monitor.azure.com/.default";

/** Per-batch ingestion timeout. Batches are ≤ ~1 MB serialized. */
const INGEST_TIMEOUT_MS = 120_000;

export interface AuditLogExportActivityDeps {
	/** Env source for configuration; defaults to `process.env`. */
	env?: Record<string, string | undefined>;
	/** Fetch implementation for ingestion POSTs; defaults to global fetch. */
	fetchImpl?: typeof fetch;
	/** Bearer-token provider; defaults to the managed-identity chain. */
	getToken?: () => Promise<string>;
	/** Progress heartbeat; defaults to the Temporal activity heartbeat. */
	heartbeatImpl?: () => void;
	/** DB store overrides (tests); defaults to the real `@repo/database` fns. */
	store?: {
		findNextUnexportedSeal?: typeof findNextUnexportedSeal;
		streamSealedAuditWindow?: typeof streamSealedAuditWindow;
		getAuditExportHeartbeatInfo?: typeof getAuditExportHeartbeatInfo;
		writeAuditExportMarker?: typeof writeAuditExportMarker;
	};
}

/**
 * Acquire a Log Analytics ingestion token via the standard credential
 * chain. Imported lazily so a deployment that never enables the exporter
 * does not pay for the credential chain at module load (same pattern as
 * the Azure Monitor log source). `AZURE_CLIENT_ID` (the SDK's own
 * convention) selects the user-assigned managed identity on hosts that
 * have only user-assigned identities, where the chain's system-assigned
 * default would not exist.
 */
async function defaultGetMonitorToken(): Promise<string> {
	const { DefaultAzureCredential } = await import("@azure/identity");
	const managedIdentityClientId =
		process.env.AZURE_CLIENT_ID?.trim() || undefined;
	const credential = new DefaultAzureCredential(
		managedIdentityClientId ? { managedIdentityClientId } : {},
	);
	const token = await credential.getToken(MONITOR_TOKEN_SCOPE);
	if (!token?.token) {
		throw new Error(
			"Audit log export: no access token for Azure Monitor ingestion",
		);
	}
	return token.token;
}

/** Export the next unexported sealed audit-log window (or heartbeat). */
export async function exportAuditLogActivity(
	deps: AuditLogExportActivityDeps = {},
): Promise<AuditExportRunResult> {
	const resolution = resolveAuditExportConfig(deps.env ?? process.env);

	if (!resolution.configured) {
		logger.warn(
			{
				event: "audit.export.not_configured",
				missing: resolution.missing,
			},
			"[AuditExport] Not configured — skipping ingestion and NOT advancing any marker. Missing env: " +
				resolution.missing.join(", "),
		);
		return { status: "not_configured", missing: resolution.missing };
	}

	const { config } = resolution;
	const ingestUrl = buildAuditExportIngestUrl(config);
	const doFetch = deps.fetchImpl ?? fetch;
	const getToken = deps.getToken ?? defaultGetMonitorToken;
	const beat = deps.heartbeatImpl ?? (() => heartbeat());

	logger.info(
		{ event: "audit.export.started", streamName: config.streamName },
		"[AuditExport] Exporting next sealed audit-log window",
	);

	const result = await runAuditLogExportOnce(
		{
			findNextUnexportedSeal:
				deps.store?.findNextUnexportedSeal ?? findNextUnexportedSeal,
			streamSealedWindowRows:
				deps.store?.streamSealedAuditWindow ?? streamSealedAuditWindow,
			getHeartbeatInfo:
				deps.store?.getAuditExportHeartbeatInfo ??
				getAuditExportHeartbeatInfo,
			writeMarker:
				deps.store?.writeAuditExportMarker ?? writeAuditExportMarker,
			postBatch: async (records: readonly AuditExportRecord[]) => {
				const token = await getToken();
				const body = gzipSync(JSON.stringify(records));
				const controller = new AbortController();
				const timer = setTimeout(
					() => controller.abort(),
					INGEST_TIMEOUT_MS,
				);
				try {
					const response = await doFetch(ingestUrl, {
						method: "POST",
						headers: {
							Authorization: `Bearer ${token}`,
							"Content-Type": "application/json",
							"Content-Encoding": "gzip",
						},
						body,
						signal: controller.signal,
					});
					if (response.status !== 204) {
						// Throwing aborts the run BEFORE any marker is written; the
						// Temporal retry re-sends the same window (same AuditIds).
						throw new Error(
							`Audit log export ingestion failed: HTTP ${response.status} for stream ${config.streamName}`,
						);
					}
				} finally {
					clearTimeout(timer);
				}
			},
			onBatchPosted: () => beat(),
			now: () => new Date(),
		},
		resolution,
	);

	if (result.status === "heartbeat") {
		logger.info(
			{
				event: "audit.export.heartbeat",
				sealedThrough: result.sealedThrough,
				exportedThroughSequence: result.exportedThroughSequence,
			},
			"[AuditExport] No unexported sealed window; posted heartbeat",
		);
	} else if (result.status === "exported") {
		logger.info(
			{
				event: "audit.export.completed",
				sealSequence: result.sealSequence,
				rowCount: result.rowCount,
				batches: result.batches,
				contentHash: result.contentHash,
			},
			`[AuditExport] Exported ${result.rowCount} audit_log rows (seal #${result.sealSequence}) in ${result.batches} batches`,
		);
	}

	return result;
}
