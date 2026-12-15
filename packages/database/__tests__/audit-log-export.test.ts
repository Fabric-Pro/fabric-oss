/**
 * Unit tests for the audit-log export core (`prisma/queries/audit-log-export`).
 *
 * These prove the exporter invariants with no database and no network:
 * payload mapping + metadata redaction, batch caps (count + bytes) with
 * stable order, the content hash, sealed-window selection (the unsealed
 * tail is never reachable), the marker-only-after-all-batches-accepted
 * rule (mid-window failure ⇒ no marker; replay ⇒ identical AuditId set),
 * the heartbeat path, and the not-configured short-circuit (no ingestion,
 * no marker, never fake success).
 *
 * Run with: pnpm --filter @repo/database test __tests__/audit-log-export.test.ts
 */

import { describe, expect, it, vi } from "vitest";
import {
	AUDIT_EXPORT_ENV,
	AUDIT_EXPORT_MAX_BATCH_BYTES,
	AUDIT_EXPORT_MAX_BATCH_ROWS,
	AuditExportBatcher,
	AuditExportContentHasher,
	type AuditExportHeartbeatInfo,
	type AuditExportMarkerInput,
	type AuditExportPayload,
	type AuditExportRecord,
	buildAuditExportHeartbeatPayload,
	buildAuditExportIngestUrl,
	type ExportableAuditRow,
	resolveAuditExportConfig,
	runAuditLogExportOnce,
	selectNextUnexportedSeal,
	toAuditExportPayload,
	type UnexportedSealWindow,
} from "../prisma/queries/audit-log-export";

const NOW = new Date("2026-12-14T12:00:00.000Z");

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
		metadata: { foo: "bar" },
		durationMs: 12,
		createdAt: new Date("2026-12-14T10:00:00.000Z"),
		...overrides,
	};
}

function payload(
	overrides: Partial<ExportableAuditRow> = {},
): AuditExportPayload {
	return toAuditExportPayload(row(overrides));
}

const CONFIGURED = resolveAuditExportConfig({
	[AUDIT_EXPORT_ENV.endpoint]: "https://dce.example.com",
	[AUDIT_EXPORT_ENV.dcrId]: "dcr-123",
	[AUDIT_EXPORT_ENV.streamName]: "Custom-FabricAuditLog",
});

describe("toAuditExportPayload", () => {
	it("maps every AuditLog field, with AuditId = the stable row id", () => {
		const p = payload();
		expect(p).toEqual({
			RecordType: "audit_log",
			AuditId: "row-1",
			CreatedAt: "2026-12-14T10:00:00.000Z",
			OrganizationId: "org1",
			UserId: "user1",
			ProjectId: "proj1",
			ActorType: "user",
			ActorEmailSnapshot: "a@example.com",
			ActorNameSnapshot: "Alice",
			ImpersonatedById: null,
			Action: "auth.login.success",
			Category: "auth",
			Severity: "info",
			Outcome: "success",
			ResourceType: null,
			ResourceId: null,
			ResourceName: null,
			IpAddress: "203.0.113.4",
			UserAgent: "UA/1.0",
			RequestId: "req1",
			SessionId: "sess1",
			Metadata: { foo: "bar" },
			DurationMs: 12,
		});
	});

	it("preserves nulls for absent optional fields", () => {
		const p = payload({
			organizationId: null,
			userId: null,
			projectId: null,
			metadata: null,
			durationMs: null,
		});
		expect(p.OrganizationId).toBeNull();
		expect(p.UserId).toBeNull();
		expect(p.ProjectId).toBeNull();
		expect(p.Metadata).toBeNull();
		expect(p.DurationMs).toBeNull();
	});

	it("RE-REDACTS metadata even when a stored row somehow contains secrets", () => {
		// Defense in depth: rows are redacted at write time, but a row that
		// reached the DB unredacted must not leak into Log Analytics.
		const p = payload({
			metadata: {
				password: "hunter2",
				nested: { apiKey: "sk-test", keep: 1 },
				list: [{ accessToken: "tok", ok: true }],
				note: "ordinary value",
			},
		});
		expect(p.Metadata).toEqual({
			password: "[REDACTED]",
			nested: { apiKey: "[REDACTED]", keep: 1 },
			list: [{ accessToken: "[REDACTED]", ok: true }],
			note: "ordinary value",
		});
	});
});

describe("AuditExportBatcher", () => {
	it("caps by row count and preserves stable order", () => {
		const batcher = new AuditExportBatcher({
			maxRows: 2,
			maxBytes: 1_000_000,
		});
		const completed: string[][] = [];
		for (const id of ["a", "b", "c", "d", "e"]) {
			const done = batcher.push(payload({ id }));
			if (done) {
				completed.push(done.map((r) => r.AuditId));
			}
		}
		const tail = batcher.flush();
		if (tail.length > 0) {
			completed.push(tail.map((r) => r.AuditId));
		}
		expect(completed).toEqual([["a", "b"], ["c", "d"], ["e"]]);
	});

	it("caps by summed serialized bytes", () => {
		const big = "x".repeat(200);
		const records = [
			payload({ id: "a", metadata: { pad: big } }),
			payload({ id: "b", metadata: { pad: big } }),
			payload({ id: "c", metadata: { pad: big } }),
		];
		// Two records fit under the cap, the third would breach it.
		const twoBytes =
			Buffer.byteLength(JSON.stringify(records[0]), "utf8") +
			Buffer.byteLength(JSON.stringify(records[1]), "utf8") +
			2;
		const batcher = new AuditExportBatcher({
			maxRows: 500,
			maxBytes: twoBytes,
		});
		expect(batcher.push(records[0])).toBeNull();
		expect(batcher.push(records[1])).toBeNull();
		const completed = batcher.push(records[2]);
		expect(completed?.map((r) => r.AuditId)).toEqual(["a", "b"]);
		expect(batcher.flush().map((r) => r.AuditId)).toEqual(["c"]);
	});

	it("emits a single oversized record alone rather than dropping it", () => {
		const batcher = new AuditExportBatcher({ maxRows: 500, maxBytes: 10 });
		expect(batcher.push(payload({ id: "big" }))).toBeNull();
		const completed = batcher.push(payload({ id: "next" }));
		expect(completed?.map((r) => r.AuditId)).toEqual(["big"]);
		expect(batcher.flush().map((r) => r.AuditId)).toEqual(["next"]);
	});

	it("pins the production caps (500 rows / ~1MB)", () => {
		expect(AUDIT_EXPORT_MAX_BATCH_ROWS).toBe(500);
		expect(AUDIT_EXPORT_MAX_BATCH_BYTES).toBe(1_000_000);
	});
});

describe("AuditExportContentHasher", () => {
	it("is stable for the same ordered payloads and counts rows", () => {
		const run = () => {
			const h = new AuditExportContentHasher();
			h.update(payload({ id: "a" }));
			h.update(payload({ id: "b" }));
			return h.digest();
		};
		expect(run()).toEqual(run());
		expect(run().rowCount).toBe(2);
		expect(run().contentHash).toMatch(/^[0-9a-f]{64}$/);
	});

	it("depends on order (canonical streaming order is part of the digest)", () => {
		const forward = new AuditExportContentHasher();
		forward.update(payload({ id: "a" }));
		forward.update(payload({ id: "b" }));
		const reverse = new AuditExportContentHasher();
		reverse.update(payload({ id: "b" }));
		reverse.update(payload({ id: "a" }));
		expect(forward.digest().contentHash).not.toBe(
			reverse.digest().contentHash,
		);
	});

	it("gives an empty window a stable, distinct hash and zero count", () => {
		const empty = new AuditExportContentHasher().digest();
		expect(empty.rowCount).toBe(0);
		expect(empty.contentHash).toMatch(/^[0-9a-f]{64}$/);
		const nonempty = new AuditExportContentHasher();
		nonempty.update(payload());
		expect(nonempty.digest().contentHash).not.toBe(empty.contentHash);
	});
});

describe("selectNextUnexportedSeal (sealed-only selection)", () => {
	const seals = [1, 2, 3].map((sequence) => ({
		sequence,
		periodStart: new Date(0),
		periodEnd: new Date(0),
	}));

	it("picks the oldest seal with no marker when nothing is exported", () => {
		expect(selectNextUnexportedSeal(seals, null)?.sequence).toBe(1);
	});

	it("picks the oldest seal after the exported prefix", () => {
		expect(selectNextUnexportedSeal(seals, 1)?.sequence).toBe(2);
		expect(selectNextUnexportedSeal(seals, 2)?.sequence).toBe(3);
	});

	it("returns null when every seal is exported (unsealed tail unreachable)", () => {
		expect(selectNextUnexportedSeal(seals, 3)).toBeNull();
	});

	it("returns null when no seals exist at all", () => {
		expect(selectNextUnexportedSeal([], null)).toBeNull();
	});
});

describe("resolveAuditExportConfig + buildAuditExportIngestUrl", () => {
	it("reports every missing var by name when nothing is configured", () => {
		expect(resolveAuditExportConfig({})).toEqual({
			configured: false,
			missing: [
				AUDIT_EXPORT_ENV.endpoint,
				AUDIT_EXPORT_ENV.dcrId,
				AUDIT_EXPORT_ENV.streamName,
			],
		});
	});

	it("reports only the absent subset (partial configuration)", () => {
		expect(
			resolveAuditExportConfig({
				[AUDIT_EXPORT_ENV.endpoint]: "https://dce.example.com",
			}),
		).toEqual({
			configured: false,
			missing: [AUDIT_EXPORT_ENV.dcrId, AUDIT_EXPORT_ENV.streamName],
		});
	});

	it("treats whitespace-only values as missing and trims real ones", () => {
		const res = resolveAuditExportConfig({
			[AUDIT_EXPORT_ENV.endpoint]: "  https://dce.example.com/  ",
			[AUDIT_EXPORT_ENV.dcrId]: "   ",
			[AUDIT_EXPORT_ENV.streamName]: "Custom-FabricAuditLog",
		});
		expect(res).toEqual({
			configured: false,
			missing: [AUDIT_EXPORT_ENV.dcrId],
		});
		expect(CONFIGURED).toEqual({
			configured: true,
			config: {
				dceEndpoint: "https://dce.example.com",
				dcrImmutableId: "dcr-123",
				streamName: "Custom-FabricAuditLog",
			},
		});
	});

	it("builds the DCR ingestion URL, stripping trailing slashes and encoding segments", () => {
		expect(
			buildAuditExportIngestUrl({
				dceEndpoint: "https://dce.example.com///",
				dcrImmutableId: "dcr 123",
				streamName: "Custom-FabricAuditLog",
			}),
		).toBe(
			"https://dce.example.com/dataCollectionRules/dcr%20123/streams/Custom-FabricAuditLog?api-version=2023-01-01",
		);
	});
});

describe("buildAuditExportHeartbeatPayload", () => {
	const info: AuditExportHeartbeatInfo = {
		newestSealSequence: 7,
		sealedThrough: new Date("2026-12-14T11:00:00.000Z"),
		exportedThroughSequence: 7,
	};

	it("carries the sealed-through state with a deterministic AuditId", () => {
		const hb = buildAuditExportHeartbeatPayload(info, NOW);
		expect(hb).toEqual({
			RecordType: "heartbeat",
			AuditId: "heartbeat:7:2026-12-14T11:00:00.000Z",
			HeartbeatAt: "2026-12-14T12:00:00.000Z",
			SealedThrough: "2026-12-14T11:00:00.000Z",
			NewestSealSequence: 7,
			ExportedThroughSequence: 7,
			RowCount: 0,
		});
		// Same state ⇒ same AuditId (retry-safe dedup); new state ⇒ new id.
		expect(buildAuditExportHeartbeatPayload(info, NOW).AuditId).toBe(
			hb.AuditId,
		);
	});

	it("handles the no-seals-yet state", () => {
		const hb = buildAuditExportHeartbeatPayload(
			{
				newestSealSequence: null,
				sealedThrough: null,
				exportedThroughSequence: null,
			},
			NOW,
		);
		expect(hb.AuditId).toBe("heartbeat:none:genesis");
		expect(hb.SealedThrough).toBeNull();
	});
});

// ---------------------------------------------------------------------------
// runAuditLogExportOnce with fake ports
// ---------------------------------------------------------------------------

interface FakeRun {
	ports: Parameters<typeof runAuditLogExportOnce>[0];
	posted: AuditExportRecord[][];
	markers: AuditExportMarkerInput[];
	events: string[];
}

const SEAL_1: UnexportedSealWindow = {
	sequence: 1,
	periodStart: new Date("2026-12-14T09:00:00.000Z"),
	periodEnd: new Date("2026-12-14T10:00:00.000Z"),
};

function makePorts(options: {
	seal?: UnexportedSealWindow | null;
	rows?: ExportableAuditRow[];
	failOnBatch?: number;
	batchLimits?: { maxRows: number; maxBytes: number };
	heartbeatInfo?: AuditExportHeartbeatInfo;
}): FakeRun {
	const posted: AuditExportRecord[][] = [];
	const markers: AuditExportMarkerInput[] = [];
	const events: string[] = [];
	let batchCount = 0;
	const seal = options.seal === undefined ? SEAL_1 : options.seal;
	const rows = options.rows ?? [];
	return {
		posted,
		markers,
		events,
		ports: {
			findNextUnexportedSeal: vi.fn(async () => seal),
			streamSealedWindowRows: (window) => {
				events.push(`stream:${window.sequence}`);
				return (async function* () {
					for (const r of rows) {
						yield r;
					}
				})();
			},
			getHeartbeatInfo: vi.fn(
				async () =>
					options.heartbeatInfo ?? {
						newestSealSequence: null,
						sealedThrough: null,
						exportedThroughSequence: null,
					},
			),
			postBatch: vi.fn(async (records: readonly AuditExportRecord[]) => {
				batchCount += 1;
				if (options.failOnBatch === batchCount) {
					events.push(`post-fail:${batchCount}`);
					throw new Error("ingestion rejected");
				}
				posted.push([...records]);
				events.push(`post:${records.map((r) => r.AuditId).join(",")}`);
			}),
			writeMarker: vi.fn(async (marker: AuditExportMarkerInput) => {
				markers.push(marker);
				events.push(`marker:${marker.sealSequence}:${marker.rowCount}`);
			}),
			now: () => NOW,
			batchLimits: options.batchLimits,
		},
	};
}

describe("runAuditLogExportOnce", () => {
	it("not-configured: no ingestion, no marker, no fake success", async () => {
		const fake = makePorts({ rows: [row()] });
		const result = await runAuditLogExportOnce(
			fake.ports,
			resolveAuditExportConfig({}),
		);
		expect(result.status).toBe("not_configured");
		expect(fake.posted).toEqual([]);
		expect(fake.markers).toEqual([]);
		expect(fake.ports.findNextUnexportedSeal).not.toHaveBeenCalled();
	});

	it("exports a sealed window and writes the marker only after acceptance", async () => {
		const fake = makePorts({
			rows: [
				row({ id: "a", metadata: { token: "should-not-leak" } }),
				row({ id: "b" }),
			],
		});
		const result = await runAuditLogExportOnce(fake.ports, CONFIGURED);

		expect(result).toMatchObject({
			status: "exported",
			sealSequence: 1,
			rowCount: 2,
			batches: 1,
		});
		// Marker strictly after the (only) accepted batch.
		expect(fake.events).toEqual(["stream:1", "post:a,b", "marker:1:2"]);
		expect(fake.markers).toHaveLength(1);
		// Redaction applied on the way out.
		const postedPayload = fake.posted[0][0] as AuditExportPayload;
		expect(postedPayload.Metadata).toEqual({ token: "[REDACTED]" });
		// Marker hash equals the fold over exactly what was posted.
		const hasher = new AuditExportContentHasher();
		for (const r of fake.posted.flat()) {
			if (r.RecordType === "audit_log") {
				hasher.update(r);
			}
		}
		expect(fake.markers[0].contentHash).toBe(hasher.digest().contentHash);
	});

	it("mid-window failure: throws, writes NO marker", async () => {
		const fake = makePorts({
			rows: [row({ id: "a" }), row({ id: "b" }), row({ id: "c" })],
			batchLimits: { maxRows: 1, maxBytes: 1_000_000 },
			failOnBatch: 2,
		});
		await expect(
			runAuditLogExportOnce(fake.ports, CONFIGURED),
		).rejects.toThrow("ingestion rejected");
		expect(fake.markers).toEqual([]);
		// Only the first batch was accepted before the failure.
		expect(fake.posted.map((b) => b.map((r) => r.AuditId))).toEqual([
			["a"],
		]);
	});

	it("replay re-sends the identical AuditId set (at-least-once, dedupable)", async () => {
		const rows = [row({ id: "a" }), row({ id: "b" }), row({ id: "c" })];
		const first = makePorts({
			rows,
			batchLimits: { maxRows: 2, maxBytes: 1_000_000 },
		});
		await runAuditLogExportOnce(first.ports, CONFIGURED);

		// Simulate the retry: no marker landed, same seal found again.
		const second = makePorts({
			rows,
			batchLimits: { maxRows: 2, maxBytes: 1_000_000 },
		});
		await runAuditLogExportOnce(second.ports, CONFIGURED);

		const ids = (f: FakeRun) => f.posted.flat().map((r) => r.AuditId);
		expect(ids(second)).toEqual(ids(first));
		expect(ids(first)).toEqual(["a", "b", "c"]);
		// And the marker content hash is identical across the replay.
		expect(second.markers[0].contentHash).toBe(
			first.markers[0].contentHash,
		);
	});

	it("exports an empty sealed window with a zero-row marker and no POSTs", async () => {
		const fake = makePorts({ rows: [] });
		const result = await runAuditLogExportOnce(fake.ports, CONFIGURED);
		expect(result).toMatchObject({
			status: "exported",
			rowCount: 0,
			batches: 0,
		});
		expect(fake.posted).toEqual([]);
		expect(fake.markers).toEqual([
			{
				sealSequence: 1,
				rowCount: 0,
				contentHash: new AuditExportContentHasher().digest()
					.contentHash,
			},
		]);
	});

	it("heartbeats instead when no sealed window is pending", async () => {
		const fake = makePorts({
			seal: null,
			heartbeatInfo: {
				newestSealSequence: 7,
				sealedThrough: new Date("2026-12-14T11:00:00.000Z"),
				exportedThroughSequence: 7,
			},
		});
		const result = await runAuditLogExportOnce(fake.ports, CONFIGURED);
		expect(result).toEqual({
			status: "heartbeat",
			sealedThrough: "2026-12-14T11:00:00.000Z",
			exportedThroughSequence: 7,
		});
		expect(fake.posted).toHaveLength(1);
		expect(fake.posted[0][0].RecordType).toBe("heartbeat");
		expect(fake.markers).toEqual([]);
	});

	it("never exports the unsealed tail: only rows inside a seal window flow", async () => {
		// Two seals back to back, then an unsealed tail row after seal 2.
		const seal2: UnexportedSealWindow = {
			sequence: 2,
			periodStart: SEAL_1.periodEnd,
			periodEnd: new Date("2026-12-14T11:00:00.000Z"),
		};
		const allRows = [
			row({
				id: "in-1",
				createdAt: new Date("2026-12-14T09:30:00.000Z"),
			}),
			row({
				id: "in-2",
				createdAt: new Date("2026-12-14T10:30:00.000Z"),
			}),
			// Unsealed tail: newer than every seal's periodEnd.
			row({
				id: "tail",
				createdAt: new Date("2026-12-14T13:00:00.000Z"),
			}),
		];
		const seals = [SEAL_1, seal2];
		const exportedThrough = { value: null as number | null };
		const postedIds: string[] = [];

		const ports = {
			findNextUnexportedSeal: async () =>
				selectNextUnexportedSeal(seals, exportedThrough.value),
			streamSealedWindowRows: (window: UnexportedSealWindow) =>
				(async function* () {
					// Faithful fake of the store: only the window's rows stream.
					for (const r of allRows) {
						if (
							r.createdAt >= window.periodStart &&
							r.createdAt < window.periodEnd
						) {
							yield r;
						}
					}
				})(),
			getHeartbeatInfo: async () => ({
				newestSealSequence: 2,
				sealedThrough: seal2.periodEnd,
				exportedThroughSequence: exportedThrough.value,
			}),
			postBatch: async (records: readonly AuditExportRecord[]) => {
				postedIds.push(...records.map((r) => r.AuditId));
			},
			writeMarker: async (marker: AuditExportMarkerInput) => {
				exportedThrough.value = marker.sealSequence;
			},
			now: () => NOW,
		};

		await runAuditLogExportOnce(ports, CONFIGURED); // seal 1
		await runAuditLogExportOnce(ports, CONFIGURED); // seal 2
		const third = await runAuditLogExportOnce(ports, CONFIGURED); // heartbeat

		expect(third.status).toBe("heartbeat");
		expect(postedIds).toEqual([
			"in-1",
			"in-2",
			"heartbeat:2:2026-12-14T11:00:00.000Z",
		]);
		expect(postedIds).not.toContain("tail");
	});
});
