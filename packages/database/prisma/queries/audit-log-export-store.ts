/**
 * Audit Log Export — database orchestration.
 *
 * Thin, DB-aware layer under the pure core in `./audit-log-export`:
 *  - {@link findNextUnexportedSeal} picks the oldest sealed window with no
 *    `audit_log_export` marker (the unsealed tail is never reachable —
 *    selection is seal-driven).
 *  - {@link streamSealedAuditWindow} streams a seal's `audit_log` rows in
 *    canonical `(createdAt, id)` order, reusing the seal store's paging
 *    pattern so even the genesis seal exports with flat memory.
 *  - {@link writeAuditExportMarker} persists the marker a run writes after
 *    every ingestion batch was accepted.
 *  - {@link getAuditExportHeartbeatInfo} reads the high-water marks for the
 *    per-run heartbeat record.
 *
 * `audit_log_export` is a platform table like `audit_log_seal` (no tenant
 * columns, single system writer), so it has no RLS policy — the same
 * exemption the seal table carries in `scripts/apply-rls-direct.ts`.
 */

import { db } from "../client";
import {
	type AuditExportHeartbeatInfo,
	type AuditExportMarkerInput,
	type ExportableAuditRow,
	selectNextUnexportedSeal,
	type UnexportedSealWindow,
} from "./audit-log-export";

/** Rows read per page when streaming a window (mirrors the seal store). */
const READ_BATCH = 5_000;

/**
 * The oldest sealed window that has no export marker, or null when every
 * seal has been exported.
 *
 * Markers are written only by the exporter, strictly in seal order, so the
 * exported set is the prefix up to the highest marker sequence; the next
 * candidate is therefore the lowest seal with `sequence` greater than that
 * (see `selectNextUnexportedSeal`, whose rule this bounded query applies).
 * The unique `sealSequence` constraint makes a racing double-write fail
 * safely — the schedule's `overlap: SKIP` prevents that anyway.
 */
export async function findNextUnexportedSeal(): Promise<UnexportedSealWindow | null> {
	const latestMarker = await db.auditLogExport.findFirst({
		orderBy: { sealSequence: "desc" },
		select: { sealSequence: true },
	});
	const exportedThrough = latestMarker?.sealSequence ?? null;

	const candidates = await db.auditLogSeal.findMany({
		where: { sequence: { gt: exportedThrough ?? 0 } },
		orderBy: { sequence: "asc" },
		take: 1,
		select: { sequence: true, periodStart: true, periodEnd: true },
	});
	return selectNextUnexportedSeal(candidates, exportedThrough);
}

/** Read one page of a sealed window, resuming after `cursorId` when provided. */
async function readWindowPage(
	periodStart: Date,
	periodEnd: Date,
	cursorId: string | undefined,
): Promise<ExportableAuditRow[]> {
	const rows = await db.auditLog.findMany({
		where: { createdAt: { gte: periodStart, lt: periodEnd } },
		orderBy: [{ createdAt: "asc" }, { id: "asc" }],
		take: READ_BATCH,
		...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
	});
	return rows as unknown as ExportableAuditRow[];
}

/** Async-iterate every row of a sealed window in canonical order, paged by cursor. */
export async function* streamSealedAuditWindow(
	seal: UnexportedSealWindow,
): AsyncGenerator<ExportableAuditRow> {
	let cursorId: string | undefined;
	while (true) {
		const page = await readWindowPage(
			seal.periodStart,
			seal.periodEnd,
			cursorId,
		);
		if (page.length === 0) {
			return;
		}
		for (const row of page) {
			yield row;
		}
		if (page.length < READ_BATCH) {
			return;
		}
		cursorId = page[page.length - 1].id;
	}
}

/**
 * Persist the marker for a fully-accepted window. `exportedAt` defaults to
 * the DB clock. A unique-violation here means another run already exported
 * the window — the error propagates and the activity retries onto the next
 * unexported seal.
 */
export async function writeAuditExportMarker(
	marker: AuditExportMarkerInput,
): Promise<void> {
	await db.auditLogExport.create({
		data: {
			sealSequence: marker.sealSequence,
			rowCount: marker.rowCount,
			contentHash: marker.contentHash,
		},
	});
}

/** High-water marks for the heartbeat record: newest seal + latest marker. */
export async function getAuditExportHeartbeatInfo(): Promise<AuditExportHeartbeatInfo> {
	const [newestSeal, latestMarker] = await Promise.all([
		db.auditLogSeal.findFirst({
			orderBy: { sequence: "desc" },
			select: { sequence: true, periodEnd: true },
		}),
		db.auditLogExport.findFirst({
			orderBy: { sealSequence: "desc" },
			select: { sealSequence: true },
		}),
	]);
	return {
		newestSealSequence: newestSeal?.sequence ?? null,
		sealedThrough: newestSeal?.periodEnd ?? null,
		exportedThroughSequence: latestMarker?.sealSequence ?? null,
	};
}
