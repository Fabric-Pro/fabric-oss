// Both entry points open the authorized workbench. Never link to a runner URL.
export function deliveredPullRequest(
	run?: {
		id: string;
		provider?: string;
		status: string;
		providerMetadata?: unknown;
		pullRequestNumber?: number | null;
	} | null,
) {
	const meta = run?.providerMetadata;
	return run?.provider === "LOOP" &&
		run.status === "COMPLETED" &&
		run.id &&
		!(
			meta &&
			typeof meta === "object" &&
			"privateSession" in meta &&
			meta.privateSession === true
		) &&
		typeof run.pullRequestNumber === "number" &&
		Number.isSafeInteger(run.pullRequestNumber) &&
		run.pullRequestNumber > 0
		? { id: run.id, number: run.pullRequestNumber }
		: null;
}
