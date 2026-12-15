import { createHash } from "node:crypto";
import { ORPCError } from "@orpc/client";
import { canSteerLoopRun } from "@repo/database";
import { z } from "zod";

export const loopSelection = z
	.object({
		digest: z.string().regex(/^[a-f0-9]{64}$/),
		refs: z.array(z.string().min(1).max(100)).min(1).max(8),
	})
	.strict();

export async function previewLoopContext(
	projectId: string,
	storyId: string,
	organizationId: string,
	userId: string,
) {
	if (!(await canSteerLoopRun(projectId, userId, organizationId)).ok) {
		throw new ORPCError("FORBIDDEN");
	}
	const { loopContextSources } = await import(
		"@repo/temporal/coding-execution"
	);
	const sources = await loopContextSources(
		projectId,
		storyId,
		organizationId,
		userId,
	);
	if (!sources) {
		throw new ORPCError("NOT_FOUND");
	}
	const digest = createHash("sha256")
		.update(
			JSON.stringify({
				version: 1,
				organizationId,
				projectId,
				storyId,
				sources,
			}),
		)
		.digest("hex");
	return { sources, digest };
}

export function selectLoopContext(
	preview: Awaited<ReturnType<typeof previewLoopContext>>,
	selection: z.infer<typeof loopSelection>,
	projectId: string,
	storyId: string,
) {
	const sources = preview.sources.filter((s) =>
		selection.refs.includes(s.ref),
	);
	if (
		preview.digest !== selection.digest ||
		sources.length !== selection.refs.length ||
		new Set(selection.refs).size !== selection.refs.length
	) {
		throw new ORPCError("PRECONDITION_FAILED", {
			message:
				"Project context has changed. Refresh the preview and select the sources again.",
		});
	}
	const snapshot = { version: 1 as const, projectId, storyId, sources };
	if (JSON.stringify(snapshot).length > 16000) {
		throw new ORPCError("BAD_REQUEST", {
			message: "Select fewer project references.",
		});
	}
	return snapshot;
}
