import { buildAgentDetailsHref } from "./fabric-agent-links";

export function inboxItemHref(
	basePath: string,
	item: {
		type: string;
		project?: { id: string; name: string | null } | null;
		target?: {
			agentRun?: { instanceId: string; executionId: string };
			loopRunId?: string;
			storyId?: string;
			taskId?: string;
		} | null;
	},
) {
	if (item.type === "agent_task") {
		return `${basePath}/agents?tab=tasks&delegated=1#delegated-work`;
	}
	if (item.type === "deployment_execution") {
		const run = item.target?.agentRun;
		return run?.instanceId && run.executionId
			? buildAgentDetailsHref({
					basePath,
					instanceId: run.instanceId,
					executionId: run.executionId,
					view: "runs",
					directoryQuery: "tab=tasks",
				})
			: null;
	}
	if (!item.project?.id) {
		return null;
	}
	const params = new URLSearchParams();
	if (item.target?.loopRunId && item.target.storyId) {
		params.set("loopStory", item.target.storyId);
		params.set("loopRun", item.target.loopRunId);
		return `${basePath}/projects/${encodeURIComponent(item.project.id)}?${params}`;
	}
	if (item.target?.storyId) {
		params.set("story", item.target.storyId);
	}
	if (item.target?.taskId) {
		params.set("task", item.target.taskId);
	}
	const suffix = params.toString() ? `?${params.toString()}` : "";
	return `${basePath}/projects/${item.project.id}${suffix}`;
}
