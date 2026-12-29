import { isCodingRunActive } from "../coding-run-visibility";
import type { LatestCodingRun } from "./types";

type RunSummary = Pick<
	LatestCodingRun,
	| "id"
	| "provider"
	| "status"
	| "kind"
	| "storyTask"
	| "pullRequestNumber"
	| "mergedAt"
> & {
	providerMetadata?: unknown;
};

export function isPrivateRun(run?: { providerMetadata?: unknown } | null) {
	const meta = run?.providerMetadata;
	return (
		!!meta &&
		typeof meta === "object" &&
		"privateSession" in meta &&
		meta.privateSession === true
	);
}

// Open only the project workbench. A task, spike or private session does not
// deliver the whole work item. An existing PR number alone does not mean ready.
export function workItemRun(run?: RunSummary | null) {
	if (
		!run?.id ||
		run.provider !== "LOOP" ||
		run.kind === "SPIKE" ||
		run.storyTask ||
		isPrivateRun(run)
	) {
		return null;
	}
	const number = run.pullRequestNumber;
	if (
		!run.mergedAt &&
		run.status === "COMPLETED" &&
		typeof number === "number" &&
		Number.isSafeInteger(number) &&
		number > 0
	) {
		return { kind: "pr" as const, id: run.id, number };
	}
	if (
		run.mergedAt ||
		isCodingRunActive(run) ||
		run.status === "FAILED" ||
		run.status === "TERMINATED_STALE"
	) {
		return { kind: "activity" as const, id: run.id };
	}
	return null;
}
