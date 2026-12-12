/** Keep API and worker settings aligned; drain runs before changing the endpoint or mode. */
export function isFabricAgentsBridgeEnabled(): boolean {
	return process.env.FABRIC_AGENTS_EXECUTION_BRIDGE_ENABLED === "true";
}

/**
 * Fabric Loop coding runs (provider LOOP). Independent of the sessions
 * bridge. Checked when a run starts, a Loop server connects and an item is
 * submitted; never for reads and cancels, so runs already under way can
 * still be followed and stopped after it is turned off, except on a server
 * reached through the relay, whose relay closes with it.
 */
export function isFabricLoopProviderEnabled(): boolean {
	return process.env.FABRIC_LOOP_PROVIDER_ENABLED === "true";
}

/** How long a Loop run may take before Fabric cancels it (days, 1-60). */
export function fabricLoopRunMaxDays(): number {
	const days = Number.parseInt(
		process.env.FABRIC_LOOP_RUN_MAX_DAYS ?? "",
		10,
	);
	return Number.isInteger(days) && days >= 1 && days <= 60 ? days : 14;
}
