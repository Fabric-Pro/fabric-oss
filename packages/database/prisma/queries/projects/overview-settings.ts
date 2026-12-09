/**
 * The Overview refresh mode of a project (Fizzy #2188).
 *
 * The settings row is created the first time someone changes the mode; no row
 * means the default, Do Both. The write runs under the Overview's project row
 * lock (`withOverviewProjectLock`), so it refuses a trashed or draft project
 * like every other Overview write, takes the organization from the locked
 * row, and filters every statement on the project and that organization.
 * Changing the mode never starts a refresh.
 */

import {
	OVERVIEW_REFRESH_MODES,
	type OverviewRefreshMode,
	resolveOverviewRefreshMode,
} from "@repo/utils/project-overview";
import {
	type OverviewWriteOptions,
	type OverviewWriteUnavailable,
	withOverviewProjectLock,
} from "./overview-items";

/** A stored mode as the vocabulary names it; null for unset or unknown. */
export function parseOverviewRefreshMode(
	value: string | null | undefined,
): OverviewRefreshMode | null {
	return OVERVIEW_REFRESH_MODES.find((mode) => mode === value) ?? null;
}

/** The result of setting the mode. Never an HTTP error: the caller maps it. */
export type OverviewRefreshModeResult =
	| {
			status: "ok";
			/** The mode in effect before, the default when none was stored. */
			previousMode: OverviewRefreshMode;
			mode: OverviewRefreshMode;
			/** False when the project already used this mode: nothing written. */
			changed: boolean;
	  }
	| OverviewWriteUnavailable;

/**
 * Set a project's default Overview refresh mode. Setting the mode already in
 * effect, the default included, writes nothing, so a project that never
 * chose a mode keeps having no settings row.
 */
export function setOverviewRefreshMode(
	input: {
		projectId: string;
		mode: OverviewRefreshMode;
		/** Who changed it; set null when the account is deleted. */
		changedById: string;
	},
	options?: OverviewWriteOptions,
): Promise<OverviewRefreshModeResult> {
	return withOverviewProjectLock(
		input.projectId,
		async ({ tx, projectId, organizationId }) => {
			const existing = await tx.projectOverviewSettings.findFirst({
				where: { projectId, organizationId },
				select: { id: true, refreshMode: true },
			});
			const previousMode = resolveOverviewRefreshMode(
				parseOverviewRefreshMode(existing?.refreshMode),
			);
			if (previousMode === input.mode) {
				return {
					status: "ok" as const,
					previousMode,
					mode: input.mode,
					changed: false,
				};
			}
			if (existing) {
				await tx.projectOverviewSettings.updateMany({
					where: { id: existing.id, projectId, organizationId },
					data: {
						refreshMode: input.mode,
						changedById: input.changedById,
					},
				});
			} else {
				await tx.projectOverviewSettings.create({
					data: {
						projectId,
						organizationId,
						refreshMode: input.mode,
						changedById: input.changedById,
					},
				});
			}
			return {
				status: "ok" as const,
				previousMode,
				mode: input.mode,
				changed: true,
			};
		},
		options,
	);
}
