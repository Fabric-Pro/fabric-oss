import { createHash } from "node:crypto";
import { ORPCError } from "@orpc/client";
import { canEditProject, createTask, db } from "@repo/database";
import { z } from "zod";
import { buildRef, matchesBuild } from "./loop-comparison";

export const reviewFinding = z.strictObject({
	runId: z.string().min(1),
	build: buildRef,
	source: z.enum(["reviewer", "red_team"]),
	state: z.enum(["open", "advisory"]),
	where: z.string().max(300),
	evidence: z.string().min(1).max(1000),
});

const evidenceSchema = z.object({ findings: z.array(z.unknown()) });
const entrySchema = reviewFinding
	.omit({ runId: true, build: true })
	.strip()
	.extend({ where: z.string().nullish(), head: z.string() });

function changed() {
	return new ORPCError("CONFLICT", {
		message:
			"This finding is no longer available for this revision. Refresh the run.",
	});
}

export async function createReviewFollowUp(input: {
	projectId: string;
	storyId: string;
	organizationId: string;
	userId: string;
	title: string;
	finding: z.infer<typeof reviewFinding>;
}) {
	const { projectId, storyId, organizationId, userId, finding } = input;
	const { runId, build, where, evidence, source, state } = finding;
	return db.$transaction(async (tx) => {
		// Lock the run and story before rechecking the exact evidence. A retry
		// after a lost response returns the first task without dispatching twice.
		const rows = await tx.$queryRaw<
			{ id: string }[]
		>`SELECT r.id FROM coding_run r
 JOIN user_story s ON s.id=r."storyId" AND s."projectId"=r."projectId"
 JOIN project_remote_agent_server server ON server."projectId"=r."projectId"
 WHERE r.id=${runId} AND r."storyId"=${storyId} AND r."projectId"=${projectId}
 AND r."organizationId"=${organizationId} AND server.id=${build.connectionId}
 AND server.scope='TEAM' AND server.kind='FABRIC_LOOP'
 FOR UPDATE OF r,s FOR SHARE OF server`;
		if (!rows.length || !(await canEditProject(projectId, userId, tx))) {
			throw new ORPCError("FORBIDDEN", {
				message: "A shared run and project edit access are required.",
			});
		}
		const run = await tx.codingRun.findFirst({
			where: {
				id: runId,
				projectId,
				storyId,
				organizationId,
				project: { organizationId },
			},
			select: {
				provider: true,
				repositoryOwner: true,
				repositoryName: true,
				pullRequestNumber: true,
				pullRequestUrl: true,
				providerMetadata: true,
				loopEvidence: true,
			},
		});
		if (!run || !matchesBuild(run, build)) {
			throw changed();
		}
		const result = evidenceSchema.safeParse(run.loopEvidence);
		if (
			!result.success ||
			!result.data.findings.some((value) => {
				const parsed = entrySchema.safeParse(value);
				return (
					parsed.success &&
					parsed.data.head === build.head &&
					parsed.data.source === source &&
					parsed.data.state === state &&
					(parsed.data.where ?? "") === where &&
					parsed.data.evidence === evidence
				);
			})
		) {
			throw changed();
		}
		const digest = createHash("sha256")
			.update(
				JSON.stringify([
					projectId,
					storyId,
					runId,
					build.head,
					source,
					where,
					evidence,
				]),
			)
			.digest("hex");
		const id = `review-${digest.slice(0, 32)}`;
		const previous = await tx.storyTask.findFirst({
			where: { id, storyId },
			include: { subtasks: true },
		});
		if (previous) {
			return { task: previous, created: false };
		}
		const description = [
			`Fabric Loop · ${source === "red_team" ? "Red team" : "Review"} · ${state}`,
			`Run ${runId} · finding ${digest.slice(0, 12)}`,
			`https://github.com/${build.owner}/${build.repo}/pull/${build.number}`,
			`Commit ${build.head}`,
			where ? `Location: ${where}` : "",
			"",
			evidence,
		]
			.join("\n")
			.slice(0, 2000);
		const task = await createTask(
			{ storyId, title: input.title, description },
			tx,
			id,
		);
		return { task, created: true };
	});
}
