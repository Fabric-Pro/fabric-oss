import type {
	CodingRunExecutionChannel,
	CodingRunProvider,
} from "@repo/database/prisma/generated/client";
import {
	BackgroundAgentsProvider,
	FABRIC_BACKGROUND_CAPABILITIES,
	FabricBackgroundAdapter,
} from "./background-agents-provider";
import { isFabricAgentsBridgeEnabled } from "./bridge-rollout";
import { env } from "./env";
import { RateLimitError } from "./errors";
import {
	LEGACY_BACKGROUND_CAPABILITIES,
	LegacyBackgroundAdapter,
} from "./legacy-background-provider";
import {
	KANBAN_LOCAL_CAPABILITIES,
	KanbanLocalAdapter,
	LocalKanbanProvider,
} from "./local-kanban-provider";
import {
	FABRIC_LOOP_CAPABILITIES,
	FabricLoopAdapter,
	loopTargetFromMetadata,
} from "./loop-provider";
import type {
	CodingExecutionProvider,
	CodingExecutionProviderCapabilities,
} from "./provider";

export interface CodingExecutionAdapterDefinition {
	provider: CodingRunProvider;
	executionChannel: CodingRunExecutionChannel;
	adapterName:
		| "FabricBackgroundAdapter"
		| "LegacyBackgroundAdapter"
		| "KanbanLocalAdapter"
		| "FabricLoopAdapter";
	requiresWorkingDirectory: boolean;
	/**
	 * Capability flags (plan §F4), readable without constructing the
	 * adapter. Same object the adapter instance exposes.
	 */
	capabilities: CodingExecutionProviderCapabilities;
	create: () => CodingExecutionProvider;
}

/**
 * Rate limiter for local providers to prevent resource exhaustion
 */
class LocalProviderRateLimiter {
	private tokens: number;
	private lastRefill: number;
	private readonly maxTokens: number;
	private readonly refillIntervalMs: number;

	constructor(tokensPerInterval: number, intervalMs: number) {
		this.maxTokens = tokensPerInterval;
		this.tokens = tokensPerInterval;
		this.refillIntervalMs = intervalMs;
		this.lastRefill = Date.now();
	}

	private refill(): void {
		const now = Date.now();
		const elapsed = now - this.lastRefill;
		const tokensToAdd =
			Math.floor(elapsed / this.refillIntervalMs) * this.maxTokens;

		if (tokensToAdd > 0) {
			this.tokens = Math.min(this.maxTokens, this.tokens + tokensToAdd);
			this.lastRefill = now;
		}
	}

	tryAcquire(): boolean {
		this.refill();
		if (this.tokens > 0) {
			this.tokens--;
			return true;
		}
		return false;
	}

	getTimeUntilNextTokenMs(): number {
		this.refill();
		if (this.tokens > 0) {
			return 0;
		}

		const now = Date.now();
		const elapsed = now - this.lastRefill;
		return this.refillIntervalMs - elapsed;
	}
}

// Global rate limiter instance
const localProviderRateLimiter = new LocalProviderRateLimiter(
	env.LOCAL_PROVIDER_RATE_LIMIT_PER_MINUTE,
	60_000, // 1 minute
);

const CODING_EXECUTION_ADAPTERS: Record<
	CodingRunProvider,
	CodingExecutionAdapterDefinition
> = {
	BACKGROUND_AGENTS: {
		provider: "BACKGROUND_AGENTS",
		executionChannel: "BACKGROUND_AGENTS",
		adapterName: "FabricBackgroundAdapter",
		requiresWorkingDirectory: false,
		capabilities: FABRIC_BACKGROUND_CAPABILITIES,
		create: () => new BackgroundAgentsProvider(),
	},
	KANBAN_LOCAL: {
		provider: "KANBAN_LOCAL",
		executionChannel: "LOCAL_AGENTS",
		adapterName: "KanbanLocalAdapter",
		requiresWorkingDirectory: true,
		capabilities: KANBAN_LOCAL_CAPABILITIES,
		create: () => new LocalKanbanProvider(),
	},
	LOOP: {
		provider: "LOOP",
		executionChannel: "BACKGROUND_AGENTS",
		adapterName: "FabricLoopAdapter",
		requiresWorkingDirectory: false,
		capabilities: FABRIC_LOOP_CAPABILITIES,
		// Without a run's pinned server it can only refuse; see below.
		create: () => new FabricLoopAdapter(null),
	},
};

export function getCodingExecutionAdapterDefinition(
	provider: CodingRunProvider,
): CodingExecutionAdapterDefinition {
	if (provider === "BACKGROUND_AGENTS" && !isFabricAgentsBridgeEnabled()) {
		return {
			provider,
			executionChannel: "BACKGROUND_AGENTS",
			adapterName: "LegacyBackgroundAdapter",
			requiresWorkingDirectory: false,
			capabilities: LEGACY_BACKGROUND_CAPABILITIES,
			create: () => new LegacyBackgroundAdapter(),
		};
	}
	const definition = CODING_EXECUTION_ADAPTERS[provider];
	if (!definition) {
		throw new Error(`Unknown provider: ${provider}`);
	}
	return definition;
}

export function listCodingExecutionAdapterDefinitions(): CodingExecutionAdapterDefinition[] {
	return (Object.keys(CODING_EXECUTION_ADAPTERS) as CodingRunProvider[]).map(
		getCodingExecutionAdapterDefinition,
	);
}

/**
 * Gets a coding execution provider with optional rate limiting for local providers
 * @throws {RateLimitError} If local provider rate limit is exceeded
 */
export function getCodingExecutionProvider(
	provider: CodingRunProvider,
	metadata?: unknown,
): CodingExecutionProvider {
	if (
		provider === "BACKGROUND_AGENTS" &&
		metadata &&
		typeof metadata === "object" &&
		"executionRuntime" in metadata &&
		metadata.executionRuntime === "fabric-agent-server"
	) {
		if (!isFabricAgentsBridgeEnabled()) {
			throw new Error(
				"Restore the native execution mode for this run before continuing",
			);
		}
		const target =
			"executionTarget" in metadata
				? metadata.executionTarget
				: undefined;
		if (
			!target ||
			typeof target !== "object" ||
			!("url" in target) ||
			typeof target.url !== "string" ||
			!("profileId" in target) ||
			typeof target.profileId !== "string"
		) {
			throw new Error(
				"This historical session has no pinned execution target; reconcile it before continuing",
			);
		}
		return new FabricBackgroundAdapter({
			...target,
			url: target.url,
			profileId: target.profileId,
		});
	}
	if (
		provider === "BACKGROUND_AGENTS" &&
		metadata &&
		typeof metadata === "object" &&
		"executionRuntime" in metadata &&
		metadata.executionRuntime === "legacy-background-agents" &&
		isFabricAgentsBridgeEnabled()
	) {
		throw new Error(
			"This legacy session cannot be routed to the native executor; restore its original execution mode",
		);
	}
	// A Loop run uses its pinned server. The flag isn't checked here, so runs
	// already under way can still be cancelled and reaped after it is off.
	if (provider === "LOOP") {
		return new FabricLoopAdapter(loopTargetFromMetadata(metadata));
	}
	// Apply rate limiting for local providers
	if (provider !== "BACKGROUND_AGENTS") {
		if (!localProviderRateLimiter.tryAcquire()) {
			const retryAfterMs =
				localProviderRateLimiter.getTimeUntilNextTokenMs();
			throw new RateLimitError(
				provider,
				`Local provider rate limit exceeded. Try again in ${Math.ceil(retryAfterMs / 1000)}s.`,
				retryAfterMs,
			);
		}
	}

	return getCodingExecutionAdapterDefinition(provider).create();
}

export function getBackgroundAgentsProvider(): CodingExecutionProvider {
	return getCodingExecutionProvider("BACKGROUND_AGENTS");
}

export { FabricBackgroundAdapter, KanbanLocalAdapter };
