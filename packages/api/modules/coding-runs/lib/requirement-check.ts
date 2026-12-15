import { ORPCError } from "@orpc/client";
import { db, markPlannedOverviewFieldsForPrompt } from "@repo/database";
import { z } from "zod";
import { assertProjectPermission, Permissions } from "../../../orpc/procedures";
import { resolveProjectOrganizationId } from "../../projects/lib/project-organization";
import { remoteServerConnectionId } from "./remote-server-access";

export const requirementScope = z.strictObject({
	projectId: z.string().min(1),
	storyId: z.string().min(1),
	sessionId: z.string().min(1),
});

type Scope = z.infer<typeof requirementScope>;
type Run = {
	id: string;
	provider: string;
	organizationId: string | null;
	projectId: string;
	storyId: string;
	storyTaskId: string | null;
	providerSessionId: string | null;
	providerMetadata: unknown;
	repositoryOwner: string | null;
	repositoryName: string | null;
	promptText: string | null;
};

type Section = "story" | "criteria" | "stack" | "decision";
type Reference = {
	submitted: string;
	current: string;
	changed: boolean;
};

function inaccessible(): never {
	throw new ORPCError("NOT_FOUND", { message: "Run unavailable" });
}

// Only the detail view asks for this comparison. Never put the original request,
// decision excerpts or current story content on a public run projection.
export async function checkLoopRequirements(
	run: Run,
	scope: Scope,
	organizationId: string | null | undefined,
	userId: string,
	context: {
		allowedProjectIds?: string[];
		/** Session facts for the org-MFA gate; the oRPC handler passes its
		 *  own context, which carries both. */
		user?: { twoFactorEnabled?: boolean | null };
		session?: { impersonatedBy?: string | null };
	},
) {
	const { projectId, storyId, sessionId } = scope;
	const serverId = remoteServerConnectionId(run.providerMetadata);
	if (
		!organizationId ||
		run.organizationId !== organizationId ||
		run.provider !== "LOOP" ||
		run.projectId !== projectId ||
		run.storyId !== storyId ||
		run.providerSessionId !== sessionId ||
		!serverId
	) {
		inaccessible();
	}
	async function verify() {
		await assertProjectPermission(
			projectId,
			userId,
			Permissions.AGENT_READ,
			context,
		);
		await assertProjectPermission(
			projectId,
			userId,
			Permissions.STORY_READ,
			context,
		);
		await resolveProjectOrganizationId(organizationId, projectId);
		const visible = await db.projectRemoteAgentServer.findFirst({
			where: {
				id: serverId,
				projectId,
				kind: "FABRIC_LOOP",
				OR: [{ userId }, { scope: "TEAM" }],
			},
			select: { id: true },
		});
		if (!visible) {
			inaccessible();
		}
	}
	await verify();
	const report = await compareSubmission(
		run,
		organizationId,
		userId,
		context,
	);
	await verify();
	const latest = await db.codingRun.findFirst({
		where: {
			id: run.id,
			projectId,
			storyId,
			organizationId,
			providerSessionId: sessionId,
			provider: "LOOP",
		},
		select: { providerMetadata: true },
	});
	if (
		!latest ||
		remoteServerConnectionId(latest.providerMetadata) !== serverId
	) {
		inaccessible();
	}
	return report;
}

async function compareSubmission(
	run: Run,
	organizationId: string,
	userId: string,
	context: {
		allowedProjectIds?: string[];
		/** Session facts for the org-MFA gate; the oRPC handler passes its
		 *  own context, which carries both. */
		user?: { twoFactorEnabled?: boolean | null };
		session?: { impersonatedBy?: string | null };
	},
) {
	const { projectId, storyId } = run;
	const unavailable = { state: "unavailable" as const };
	if (
		!run.promptText ||
		// A full story and 50 criteria can expand to six times their
		// original size when the saved JSON uses Unicode escapes.
		run.promptText.length > 1200000 ||
		!run.repositoryOwner ||
		!run.repositoryName
	) {
		return unavailable;
	}
	const {
		buildLoopRequest,
		loopSubmitSnapshot,
		loopContextSources,
		loopCriteria,
	} = await import("@repo/temporal/coding-execution");
	let parsed: ReturnType<typeof loopSubmitSnapshot.safeParse>;
	try {
		parsed = loopSubmitSnapshot.safeParse(JSON.parse(run.promptText));
	} catch {
		return unavailable;
	}
	if (!parsed.success) {
		return unavailable;
	}
	const {
		external,
		contextSnapshot,
		repo,
		gates,
		title,
		description,
		criteria,
	} = parsed.data;
	if (
		external.runId !== run.id ||
		external.storyId !== storyId ||
		external.projectId !== projectId ||
		repo !== `${run.repositoryOwner}/${run.repositoryName}`.toLowerCase() ||
		(contextSnapshot &&
			(contextSnapshot.projectId !== projectId ||
				contextSnapshot.storyId !== storyId))
	) {
		return unavailable;
	}
	const story = await db.userStory.findFirst({
		where: { id: storyId, projectId, project: { organizationId } },
		select: {
			identifier: true,
			title: true,
			description: true,
			acceptanceCriteria: true,
			tasks: {
				where: { isCompleted: false },
				orderBy: { order: "asc" },
				select: {
					id: true,
					identifier: true,
					title: true,
					description: true,
				},
			},
			project: { select: { techStack: true, organizationId: true } },
		},
	});
	if (!story) {
		return unavailable;
	}
	const revision = (run.providerMetadata as { revisionOf?: unknown } | null)
		?.revisionOf;
	let requirements = description;
	if (revision !== undefined) {
		const parsedRevision = z
			.object({ requirementsLength: z.number().int().positive() })
			.safeParse(revision);
		if (
			!parsedRevision.success ||
			!description.startsWith(
				"\n\n## Revision request\n\n",
				parsedRevision.data.requirementsLength,
			)
		) {
			return unavailable;
		}
		requirements = description.slice(
			0,
			parsedRevision.data.requirementsLength,
		);
	}
	const changed = new Set<Section>();
	const references: Reference[] = [];
	// A newly over-limit criterion must not mask an edit to a task, or vice versa.
	const currentCriteria = loopCriteria(story.acceptanceCriteria);
	const current = buildLoopRequest(
		{ ...story, acceptanceCriteria: null },
		{
			codingRunId: run.id,
			storyId,
			projectId,
			storyTaskId: run.storyTaskId,
			repositoryOwner: run.repositoryOwner,
			repositoryName: run.repositoryName,
			gates,
		},
	);
	if (
		!current.ok ||
		title !== current.body.title ||
		requirements !== current.body.description
	) {
		changed.add("story");
	}
	if (
		!currentCriteria.ok ||
		JSON.stringify(criteria) !== JSON.stringify(currentCriteria.criteria)
	) {
		changed.add("criteria");
	}
	const sources = contextSnapshot?.sources ?? [];
	if (
		new Set(
			sources.map((s) =>
				s.kind === "stack"
					? "stack"
					: `decision:${s.ref.replace(/\.v\d+$/, "")}`,
			),
		).size !== sources.length ||
		sources.some((s) =>
			s.kind === "stack"
				? s.ref !== "tech-stack"
				: !/^.+\.v\d+$/.test(s.ref),
		)
	) {
		return unavailable;
	}
	const stack = sources.find((s) => s.kind === "stack");
	if (stack) {
		// The snapshot's stack is the marked join `loopContextSources` built
		// (Fizzy #2188); compare it with the same marked join, scoped by the
		// organization that owns the project row.
		const { techStack } = await markPlannedOverviewFieldsForPrompt(
			{ techStack: story.project.techStack },
			{ projectId, organizationId: story.project.organizationId },
		);
		if (stack.text !== techStack.join(", ").trim()) {
			changed.add("stack");
		}
	}
	const decisions = sources.filter((s) => s.kind !== "stack");
	let restricted = false;
	if (decisions.length) {
		try {
			await assertProjectPermission(
				projectId,
				userId,
				Permissions.ARCHITECTURE_DECISION_READ,
				context,
			);
		} catch (error) {
			if (
				!(error instanceof ORPCError) ||
				!["FORBIDDEN", "NOT_FOUND"].includes(error.code)
			) {
				throw error;
			}
			restricted = true;
		}
		if (!restricted) {
			const available = await loopContextSources(
				projectId,
				storyId,
				organizationId,
				userId,
			);
			if (!available) {
				return unavailable;
			}
			for (const pinned of decisions) {
				const id = pinned.ref.replace(/\.v\d+$/, "");
				const match = available.find(
					(s) =>
						s.kind === pinned.kind &&
						s.ref.replace(/\.v\d+$/, "") === id,
				);
				const different =
					!match ||
					match.ref !== pinned.ref ||
					match.text !== pinned.text;
				if (different) {
					changed.add("decision");
				}
				// Only describe decisions still visible in the current preview.
				if (match) {
					references.push({
						submitted: pinned.ref,
						current: match.ref,
						changed: different,
					});
				}
			}
			await assertProjectPermission(
				projectId,
				userId,
				Permissions.ARCHITECTURE_DECISION_READ,
				context,
			);
		}
	}
	return {
		state: "checked" as const,
		changed: [...changed],
		restricted,
		missingDecision: !restricted && references.length < decisions.length,
		references,
	};
}
