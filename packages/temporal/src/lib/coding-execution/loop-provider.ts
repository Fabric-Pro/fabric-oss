/**
 * The LOOP provider's registry entry. A Loop run is one Loop item, driven by
 * `loopCodingRunWorkflow` and its activities, not a session: only cancel and
 * the health check are offered here, for the watchdog's cleanup. Every caller
 * that would use a session method is guarded on `provider === "LOOP"` first.
 */

import { ProviderError } from "./errors";
import {
	LoopClient,
	LoopItemFinished,
	type LoopServerTarget,
	loopStatusRefusal,
} from "./loop-client";
import type {
	CodingExecutionProvider,
	CodingExecutionProviderCapabilities,
	HealthCheckResult,
	PromptDeliveryResult,
} from "./provider";
import type { ValidatedSessionResult, ValidatedSessionStatus } from "./schemas";

export const FABRIC_LOOP_CAPABILITIES: CodingExecutionProviderCapabilities = {
	pushBranchWithoutPr: false,
};

function notASession(): never {
	throw new ProviderError(
		"A Fabric Loop run is not a session; use its workflow",
		"LOOP",
		"VALIDATION_ERROR",
	);
}

/** The pinned target, or null when the metadata isn't a Loop server's. */
export function loopTargetFromMetadata(
	metadata: unknown,
): LoopServerTarget | null {
	if (!metadata || typeof metadata !== "object") {
		return null;
	}
	const target = (metadata as { executionTarget?: unknown }).executionTarget;
	if (!target || typeof target !== "object") {
		return null;
	}
	const t = target as Record<string, unknown>;
	if (
		t.kind !== "FABRIC_LOOP" ||
		typeof t.connectionId !== "string" ||
		typeof t.projectId !== "string" ||
		typeof t.organizationId !== "string" ||
		typeof t.userId !== "string" ||
		typeof t.url !== "string"
	) {
		return null;
	}
	return {
		kind: "FABRIC_LOOP",
		connectionId: t.connectionId,
		projectId: t.projectId,
		organizationId: t.organizationId,
		userId: t.userId,
		url: t.url,
	};
}

export class FabricLoopAdapter implements CodingExecutionProvider {
	readonly capabilities = FABRIC_LOOP_CAPABILITIES;

	constructor(private readonly target: LoopServerTarget | null) {}

	private requireTarget(): LoopServerTarget {
		if (!this.target) {
			throw new ProviderError(
				"This Loop run has no pinned Loop server; reconcile it before continuing",
				"LOOP",
				"VALIDATION_ERROR",
			);
		}
		return this.target;
	}

	createSession(): Promise<ValidatedSessionResult> {
		notASession();
	}

	sendPrompt(): Promise<PromptDeliveryResult> {
		notASession();
	}

	getSessionStatus(): Promise<ValidatedSessionStatus> {
		notASession();
	}

	/**
	 * Returns only when the Loop cancelled the item. A finished item throws
	 * `LoopItemFinished` (with the item); a 404 throws `LoopItemUnavailable`,
	 * which is never proof the item is gone.
	 */
	async cancelSession(itemId: string): Promise<void> {
		const client = await LoopClient.forTarget(this.requireTarget());
		const result = await client.cancel(itemId);
		if (result.outcome === "refused") {
			throw new LoopItemFinished(
				await client.read(itemId).catch(() => null),
			);
		}
	}

	async healthCheck(): Promise<HealthCheckResult> {
		const started = Date.now();
		try {
			const client = await LoopClient.forTarget(this.requireTarget());
			const refusal = loopStatusRefusal(await client.status());
			return {
				healthy: refusal === null,
				latencyMs: Date.now() - started,
				...(refusal ? { details: { reason: refusal } } : {}),
			};
		} catch (error) {
			return {
				healthy: false,
				latencyMs: Date.now() - started,
				details: {
					reason:
						error instanceof Error ? error.message : "unreachable",
				},
			};
		}
	}
}
