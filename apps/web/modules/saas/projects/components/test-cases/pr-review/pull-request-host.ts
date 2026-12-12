/** Code-host names are proper nouns, so they are not translated. */
const HOST_LABELS: Record<string, string> = {
	GITHUB: "GitHub",
	GITLAB: "GitLab",
	AZURE_DEVOPS: "Azure DevOps",
};

export function pullRequestHostLabel(provider: string): string {
	return HOST_LABELS[provider] ?? provider;
}

/** GitHub writes #42; GitLab and Azure DevOps both write !42. */
export function pullRequestRef(provider: string, prNumber: number): string {
	return `${provider === "GITHUB" ? "#" : "!"}${prNumber}`;
}
