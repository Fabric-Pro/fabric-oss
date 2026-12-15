/** Accept the same scheme-less and Git SCP forms as the server's parseRepoUrl. */
export function parseRepositoryUrl(value: string): URL | null {
	const trimmed = value.trim();
	const scp = trimmed.match(/^git@([^:]+):(.+)$/i);
	const candidate = scp
		? `https://${scp[1]}/${scp[2]}`
		: /^[a-z][a-z\d+.-]*:\/\//i.test(trimmed)
			? trimmed
			: `https://${trimmed}`;
	try {
		return new URL(candidate);
	} catch {
		return null;
	}
}

/** UI routing only. The server validates the full repository URL. */
export function detectProvider(
	url: string,
): "GITHUB" | "GITLAB" | "AZURE_DEVOPS" | "BITBUCKET" | null {
	const host = parseRepositoryUrl(url)?.hostname.toLowerCase();
	switch (host) {
		case "github.com":
			return "GITHUB";
		case "gitlab.com":
			return "GITLAB";
		case "bitbucket.org":
		case "www.bitbucket.org":
			return "BITBUCKET";
		case "dev.azure.com":
			return "AZURE_DEVOPS";
		default:
			return host && /^[^.]+\.visualstudio\.com$/.test(host)
				? "AZURE_DEVOPS"
				: null;
	}
}
