/**
 * What a LOOP coding run sends to the Loop: the story as one Loop item.
 *
 * Pure, so the API refuses a story the Loop would refuse before a run starts,
 * and the submit activity builds the same body later.
 */

import {
	criterionDisplayText,
	parseAcceptanceCriteria,
} from "@repo/utils/acceptance-criteria";
import type { LoopSubmitBody } from "./loop-client";

export const LOOP_TITLE_MAX = 200;
export const LOOP_DESCRIPTION_MAX = 60_000;
export const LOOP_CRITERIA_MAX = 50;
export const LOOP_CRITERION_MAX = 2_000;
const LOOP_URL_MAX = 2_000;

export interface LoopRequestStory {
	identifier: string;
	title: string;
	description: string | null;
	acceptanceCriteria: string | null;
	tasks: Array<{
		id: string;
		identifier: string;
		title: string;
		description: string | null;
	}>;
}

export interface LoopRequestRun {
	codingRunId: string;
	storyId: string;
	projectId: string;
	storyTaskId?: string | null;
	repositoryOwner: string;
	repositoryName: string;
	gates: readonly "plan"[];
	/** The run's page in Fabric; sent only when it is a plain https URL. */
	runUrl?: string | null;
}

export type LoopRequestResult =
	| { ok: true; body: LoopSubmitBody }
	| { ok: false; reason: string };

/** Cut at a word boundary, ending in "…", within `max` characters. */
export function truncateTitle(title: string, max = LOOP_TITLE_MAX): string {
	const clean = title.replace(/\s+/g, " ").trim();
	if (clean.length <= max) {
		return clean;
	}
	const room = clean.slice(0, max - 1);
	const space = room.lastIndexOf(" ");
	return `${(space > max / 2 ? room.slice(0, space) : room).trimEnd()}…`;
}

/** The run's page, if it can go to the Loop: https, no credentials, short. */
export function loopExternalUrl(url: string | null | undefined): string | null {
	if (!url || url.length > LOOP_URL_MAX) {
		return null;
	}
	try {
		const parsed = new URL(url);
		return parsed.protocol === "https:" &&
			!parsed.username &&
			!parsed.password
			? parsed.href
			: null;
	} catch {
		return null;
	}
}

/** The story's criteria as the Loop takes them, or why they can't go. */
export function loopCriteria(
	acceptanceCriteria: string | null | undefined,
): { ok: true; criteria: string[] } | { ok: false; reason: string } {
	const criteria = parseAcceptanceCriteria(acceptanceCriteria)
		.map((criterion) => criterionDisplayText(criterion.text))
		.filter((text) => text.length > 0);
	if (criteria.length > LOOP_CRITERIA_MAX) {
		return {
			ok: false,
			reason: `The story has ${criteria.length} acceptance criteria; the Loop takes at most ${LOOP_CRITERIA_MAX}.`,
		};
	}
	const long = criteria.findIndex((text) => text.length > LOOP_CRITERION_MAX);
	if (long >= 0) {
		return {
			ok: false,
			reason: `Acceptance criterion ${long + 1} is longer than ${LOOP_CRITERION_MAX} characters.`,
		};
	}
	return { ok: true, criteria };
}

/**
 * The item's description: the story and its open tasks. The acceptance
 * criteria go separately (the Loop adds them), and there is nothing about
 * pushing or opening a pull request: the Loop opens it itself.
 */
export function buildLoopRequest(
	story: LoopRequestStory,
	run: LoopRequestRun,
): LoopRequestResult {
	const criteria = loopCriteria(story.acceptanceCriteria);
	if (!criteria.ok) {
		return criteria;
	}
	const focused = run.storyTaskId
		? (story.tasks.find((task) => task.id === run.storyTaskId) ?? null)
		: null;
	const remaining = focused
		? story.tasks.filter((task) => task.id !== focused.id)
		: story.tasks;

	const parts: string[] = [`# ${story.identifier}: ${story.title.trim()}`];
	if (story.description?.trim()) {
		parts.push("", story.description.trim());
	}
	if (focused) {
		parts.push("", "## Start with this task", taskLine(focused));
	}
	if (remaining.length > 0) {
		parts.push(
			"",
			focused ? "## The story's other open tasks" : "## Tasks",
			...remaining.map(taskLine),
		);
	}
	const description = parts.join("\n");
	if (description.length > LOOP_DESCRIPTION_MAX) {
		return {
			ok: false,
			reason: `The story and its tasks come to ${description.length} characters; the Loop takes at most ${LOOP_DESCRIPTION_MAX}.`,
		};
	}

	const url = loopExternalUrl(run.runUrl);
	return {
		ok: true,
		body: {
			title: truncateTitle(story.title) || story.identifier,
			description,
			repo: `${run.repositoryOwner}/${run.repositoryName}`.toLowerCase(),
			criteria: criteria.criteria,
			gates: [...run.gates],
			external: {
				system: "fabric",
				runId: run.codingRunId,
				storyId: run.storyId,
				projectId: run.projectId,
				...(url ? { url } : {}),
			},
		},
	};
}

function taskLine(task: LoopRequestStory["tasks"][number]): string {
	const line = `- ${task.identifier}: ${task.title.trim()}`;
	return task.description?.trim()
		? `${line}\n  ${task.description.trim().replace(/\n/g, "\n  ")}`
		: line;
}
