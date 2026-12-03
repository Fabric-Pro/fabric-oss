import { logger } from "@repo/logs";
import { FEATURE_DEFAULTS_GENERATION } from "@repo/utils/feature-flag-registry";
import { db } from "../client";

let installGeneration: number | undefined;

/** Test seam — the generation is memoized for the life of the process. */
export function __resetFeatureDefaultsInstallationForTest(): void {
	installGeneration = undefined;
}

/**
 * The feature-defaults generation this deployment was first initialized at.
 *
 * The first read on a fresh installation stamps the running release's
 * generation; later reads, including after an upgrade, return the stored
 * value. A failed read returns `undefined`, which applies no mature default,
 * and is retried on the next call.
 */
export async function getFeatureDefaultsInstallGeneration(): Promise<
	number | undefined
> {
	if (installGeneration !== undefined) {
		return installGeneration;
	}
	try {
		await db.featureDefaultsInstallation.createMany({
			data: [{ generation: FEATURE_DEFAULTS_GENERATION }],
			skipDuplicates: true,
		});
		const row = await db.featureDefaultsInstallation.findUnique({
			where: { id: "deployment" },
			select: { generation: true },
		});
		installGeneration = row?.generation;
		return installGeneration;
	} catch (err) {
		logger.error(
			{
				event: "feature_flags.install_generation_read_failed",
				err: {
					message: err instanceof Error ? err.message : String(err),
					name: err instanceof Error ? err.name : "UnknownError",
				},
			},
			"Feature defaults installation read failed; mature defaults are not applied",
		);
		return undefined;
	}
}
