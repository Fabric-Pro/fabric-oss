import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { bundleWorkflowCode, Worker } from "@temporalio/worker";
import { beforeAll, describe, expect, it } from "vitest";

let workflowBundle: Awaited<ReturnType<typeof bundleWorkflowCode>>;
beforeAll(async () => {
	workflowBundle = await bundleWorkflowCode({
		workflowsPath: resolve(
			import.meta.dirname,
			"../src/workflows/loop-coding-run-workflow.ts",
		),
	});
}, 60_000);

describe("loopCodingRunWorkflow history compatibility", () => {
	it.each(["no-gate-to-pull-request", "plan-gate-approved"])(
		"replays the synthetic SDK history %s",
		async (name) => {
			const history = JSON.parse(
				await readFile(
					resolve(
						import.meta.dirname,
						"__fixtures__/loop-histories",
						`${name}.json`,
					),
					"utf8",
				),
			);
			await expect(
				Worker.runReplayHistory(
					{ workflowBundle },
					history,
					`example-${name}`,
				),
			).resolves.toBeUndefined();
		},
		30_000,
	);
});
