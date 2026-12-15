/**
 * Loader that marks accepted To Be Overview items in the fields a prompt
 * reader loaded (Fizzy #2188). The pure rules live in
 * `src/project-overview-prompt-marking.ts`.
 *
 * Order matters for the "off means absent" contract of the
 * PROJECT_OVERVIEW_REFRESH flag:
 *  1. no organization (a legacy personal project) → the input, untouched;
 *  2. flag off for the organization that owns the project → the input,
 *     untouched, and no Overview item is read;
 *  3. flag on → the project's items are read and To Be entries are marked.
 *
 * Never throws by default: a prompt must still build when the flag store or
 * the item read fails. The flag store's fallback is the registry default
 * (off), which leaves prompts unmarked by design and is logged by the flag
 * module. A caller that COMPARES the result with an earlier marked value (the
 * Loop reviewed-context check) passes `strict: true` instead, so a transient
 * fault throws and is retried rather than reading as a changed value.
 */

import { logger } from "@repo/logs";
import {
	markPlannedOverviewFields,
	type OverviewPromptFields,
} from "../../../src/project-overview-prompt-marking";
import { db } from "../../client";
import { isFeatureEnabled, isFeatureEnabledOrDefault } from "../feature-flags";

export interface OverviewPromptMarkingScope {
	projectId: string;
	/**
	 * The organization that OWNS the project, read from the Project row by the
	 * caller. Never a session or workflow-input organization. `undefined`
	 * makes the loader read it from the row itself; `null` means a project
	 * with no organization and leaves the input untouched.
	 */
	organizationId?: string | null;
	/**
	 * Throw on a flag-store or item-read fault instead of returning the input
	 * unmarked. For a result that is compared with an earlier marked value.
	 */
	strict?: boolean;
}

function hasAnyValue(fields: OverviewPromptFields): boolean {
	return Boolean(
		(typeof fields.goals === "string" && fields.goals.length > 0) ||
			fields.techStack?.length ||
			fields.features?.length ||
			fields.projectTypes?.length,
	);
}

async function owningOrganizationId(
	scope: OverviewPromptMarkingScope,
): Promise<string | null> {
	if (scope.organizationId !== undefined) {
		return scope.organizationId;
	}
	const project = await db.project.findUnique({
		where: { id: scope.projectId },
		select: { organizationId: true },
	});
	return project?.organizationId ?? null;
}

/**
 * The fields with accepted To Be entries marked as planned, for prompt use
 * only. Returns the input object itself whenever nothing is marked. Never
 * pass the result to a write.
 */
export async function markPlannedOverviewFieldsForPrompt<
	T extends OverviewPromptFields,
>(fields: T, scope: OverviewPromptMarkingScope): Promise<T> {
	if (!hasAnyValue(fields)) {
		return fields;
	}
	try {
		const organizationId = await owningOrganizationId(scope);
		if (!organizationId) {
			return fields;
		}
		const enabled = scope.strict
			? await isFeatureEnabled("PROJECT_OVERVIEW_REFRESH", organizationId)
			: await isFeatureEnabledOrDefault(
					"PROJECT_OVERVIEW_REFRESH",
					organizationId,
				);
		if (!enabled) {
			return fields;
		}
		const items = await db.projectOverviewItem.findMany({
			where: { projectId: scope.projectId, organizationId },
			select: {
				id: true,
				section: true,
				label: true,
				classification: true,
				horizon: true,
				position: true,
				revision: true,
			},
		});
		return markPlannedOverviewFields(fields, items);
	} catch (error) {
		if (scope.strict) {
			throw error;
		}
		logger.warn(
			"[overview-prompt-marking] could not mark planned Overview items; prompt left unmarked",
			{
				projectId: scope.projectId,
				error: error instanceof Error ? error.message : String(error),
			},
		);
		return fields;
	}
}
