/**
 * Sanitize a server name into a valid tool name prefix.
 * Converts to lowercase, replaces non-alphanumeric chars with underscores.
 */
function sanitizePrefix(name: string): string {
	return name
		.toLowerCase()
		.replace(/[^a-z0-9]/g, "_")
		.replace(/_+/g, "_")
		.replace(/^_|_$/g, "")
		.slice(0, 30);
}

/**
 * Name each enabled connection's tool prefix, in the order given, appending a
 * counter to a prefix already taken (`github`, `github_2`). The one place
 * prefixes are assigned, so the names a selection is checked against and the
 * names the tools are listed under cannot drift apart.
 *
 * `fabric` starts out taken: it is the platform tools' name in a server
 * selection, so a connection named "Fabric" gets `fabric_2`.
 */
export function assignServerPrefixes<
	Config extends {
		enabled: boolean;
		displayName?: string | null;
		mcpServer?: { name?: string | null } | null;
	},
>(
	configs: Config[],
): Array<{ config: Config; serverName: string; prefix: string }> {
	const assigned: Array<{
		config: Config;
		serverName: string;
		prefix: string;
	}> = [];
	// Track used prefixes to avoid collisions
	const usedPrefixes = new Set<string>(["fabric"]);

	for (const config of configs) {
		if (!config.enabled) {
			continue;
		}

		const serverName =
			config.displayName || config.mcpServer?.name || "unknown";
		let prefix = sanitizePrefix(serverName);

		// Handle duplicate prefixes by appending a counter
		if (usedPrefixes.has(prefix)) {
			let counter = 2;
			while (usedPrefixes.has(`${prefix}_${counter}`)) {
				counter++;
			}
			prefix = `${prefix}_${counter}`;
		}
		usedPrefixes.add(prefix);
		assigned.push({ config, serverName, prefix });
	}

	return assigned;
}
