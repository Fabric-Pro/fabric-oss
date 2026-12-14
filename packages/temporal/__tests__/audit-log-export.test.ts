/**
 * Unit tests for the audit-log export ACTIVITY wiring
 * (`activities/audit-log-export`): env gating, the ingestion POST (URL,
 * bearer auth, gzip body), and the no-marker-on-failure rule. The export
 * orchestration semantics themselves are proven in
 * `packages/database/__tests__/audit-log-export.test.ts`; here the DB store
 * and fetch/token are injected fakes through the activity's deps seam.
 *
 * Run with: pnpm --filter @repo/temporal test __tests__/audit-log-export.test.ts
 */

import { gunzipSync } from "node:zlib";
import type {
	AuditExportMarkerInput,
	ExportableAuditRow,
	UnexportedSealWindow,
} from "@repo/database";
import { describe, expect, it, vi } from "vitest";

// The activity imports its pure core + store from the `@repo/database`
// barrel, which would load the Prisma client. Replace the barrel with the
// REAL pure module (loaded by relative path) plus inert store stubs; the
// tests inject store fakes through deps, so the stubs are never called.
vi.mock("@repo/database", async () => {
	const pure = await vi.importActual(
		"../../database/prisma/queries/audit-log-export",
	);
	return {
		...(pure as Record<string, unknown>),
		findNextUnexportedSeal: vi.fn(),
		streamSealedAuditWindow: vi.fn(),
		getAuditExportHeartbeatInfo: vi.fn(),
		writeAuditExportMarker: vi.fn(),
	};
});

import { exportAuditLogActivity } from "../src/activities/audit-log-export";

const SEAL: UnexportedSealWindow = {
	sequence: 3,
	periodStart: new Date("2026-12-14T09:00:00.000Z"),
	periodEnd: new Date("2026-12-14T10:00:00.000Z"),
};

function row(overrides: Partial<ExportableAuditRow> = {}): ExportableAuditRow {
	return {
		id: "row-1",
		organizationId: "org1",
		userId: "user1",
		actorType: "user",
		actorEmailSnapshot: "a@example.com",
		actorNameSnapshot: "Alice",
		impersonatedById: null,
		action: "auth.login.success",
		category: "auth",
		severity: "info",
		outcome: "success",
		resourceType: null,
		resourceId: null,
		resourceName: null,
		projectId: "proj1",
		ipAddress: "203.0.113.4",
		userAgent: "UA/1.0",
		requestId: "req1",
		sessionId: "sess1",
		metadata: { token: "must-not-leak" },
		durationMs: null,
		createdAt: new Date("2026-12-14T09:30:00.000Z"),
		...overrides,
	};
}

const CONFIGURED_ENV = {
	FABRIC_AUDIT_LOG_EXPORT_DCE_ENDPOINT: "https://dce.example.com/",
	FABRIC_AUDIT_LOG_EXPORT_DCR_ID: "dcr-123",
	FABRIC_AUDIT_LOG_EXPORT_STREAM_NAME: "Custom-FabricAuditLog",
};

function fakeStore(rows: ExportableAuditRow[]) {
	const markers: AuditExportMarkerInput[] = [];
	return {
		markers,
		store: {
			findNextUnexportedSeal: vi.fn(async () => SEAL),
			streamSealedAuditWindow: async function* () {
				for (const r of rows) {
					yield r;
				}
			},
			getAuditExportHeartbeatInfo: vi.fn(async () => ({
				newestSealSequence: 3,
				sealedThrough: SEAL.periodEnd,
				exportedThroughSequence: null,
			})),
			writeAuditExportMarker: vi.fn(async (m: AuditExportMarkerInput) => {
				markers.push(m);
			}),
		},
	};
}

describe("exportAuditLogActivity", () => {
	it("not configured: reports missing env and touches nothing", async () => {
		const fetchImpl = vi.fn(
			async () => new Response(null, { status: 204 }),
		);
		const getToken = vi.fn(async () => "tok");
		const { store, markers } = fakeStore([row()]);

		const result = await exportAuditLogActivity({
			env: {},
			fetchImpl: fetchImpl as unknown as typeof fetch,
			getToken,
			store,
			heartbeatImpl: () => {},
		});

		expect(result).toEqual({
			status: "not_configured",
			missing: [
				"FABRIC_AUDIT_LOG_EXPORT_DCE_ENDPOINT",
				"FABRIC_AUDIT_LOG_EXPORT_DCR_ID",
				"FABRIC_AUDIT_LOG_EXPORT_STREAM_NAME",
			],
		});
		expect(fetchImpl).not.toHaveBeenCalled();
		expect(getToken).not.toHaveBeenCalled();
		expect(store.findNextUnexportedSeal).not.toHaveBeenCalled();
		expect(markers).toEqual([]);
	});

	it("configured: POSTs gzipped batches with bearer auth, then writes the marker", async () => {
		const calls: Array<{ url: string; init: RequestInit }> = [];
		const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
			calls.push({ url, init });
			return new Response(null, { status: 204 });
		});
		const { store, markers } = fakeStore([
			row({ id: "a" }),
			row({ id: "b" }),
		]);
		const heartbeatImpl = vi.fn();

		const result = await exportAuditLogActivity({
			env: CONFIGURED_ENV,
			fetchImpl: fetchImpl as unknown as typeof fetch,
			getToken: async () => "token-123",
			store,
			heartbeatImpl,
		});

		expect(result).toMatchObject({
			status: "exported",
			sealSequence: 3,
			rowCount: 2,
			batches: 1,
		});
		expect(calls).toHaveLength(1);
		expect(calls[0].url).toBe(
			"https://dce.example.com/dataCollectionRules/dcr-123/streams/Custom-FabricAuditLog?api-version=2023-01-01",
		);
		const headers = calls[0].init.headers as Record<string, string>;
		expect(headers.Authorization).toBe("Bearer token-123");
		expect(headers["Content-Encoding"]).toBe("gzip");
		expect(headers["Content-Type"]).toBe("application/json");

		const body = gunzipSync(calls[0].init.body as Buffer).toString("utf8");
		const records = JSON.parse(body) as Array<{
			AuditId: string;
			Metadata: unknown;
		}>;
		expect(records.map((r) => r.AuditId)).toEqual(["a", "b"]);
		expect(records[0].Metadata).toEqual({ token: "[REDACTED]" });

		expect(markers).toHaveLength(1);
		expect(markers[0].sealSequence).toBe(3);
		expect(markers[0].rowCount).toBe(2);
		expect(heartbeatImpl).toHaveBeenCalled();
	});

	it("ingestion failure (HTTP 500): activity throws and NO marker is written", async () => {
		const fetchImpl = vi.fn(
			async () => new Response("boom", { status: 500 }),
		);
		const { store, markers } = fakeStore([row({ id: "a" })]);

		await expect(
			exportAuditLogActivity({
				env: CONFIGURED_ENV,
				fetchImpl: fetchImpl as unknown as typeof fetch,
				getToken: async () => "token-123",
				store,
				heartbeatImpl: () => {},
			}),
		).rejects.toThrow(/HTTP 500/);
		expect(markers).toEqual([]);
	});
});
