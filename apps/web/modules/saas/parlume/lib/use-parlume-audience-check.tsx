"use client";

import {
	incompleteParlumeAudience,
	type ParlumeAudienceAssessment,
} from "@repo/utils/parlume-audience";
import { orpcClient } from "@shared/lib/orpc-client";
import { useCallback, useState } from "react";
import { ParlumeAudienceRestrictionDialog } from "../components/ParlumeAudienceRestrictionDialog";

/**
 * Checks who a meeting invites before Parlume is invited to it. Resolves
 * true at once when everyone was checked and no one is restricted;
 * otherwise shows the dialog and resolves with the person's choice. A check
 * that fails is shown as incomplete, never as everyone verified.
 */
export function useParlumeAudienceCheck({
	projectId,
	organizationId,
	confirmLabel,
}: {
	projectId: string;
	organizationId?: string | null;
	confirmLabel: string;
}) {
	const [pending, setPending] = useState<{
		assessment: ParlumeAudienceAssessment;
		resolve: (confirmed: boolean) => void;
	} | null>(null);

	const confirmAudience = useCallback(
		async (
			target: { meetingUrl: string } | { linkedMeetingId: string },
		): Promise<boolean> => {
			let assessment: ParlumeAudienceAssessment;
			try {
				assessment = await orpcClient.projects.parlume.audience({
					projectId,
					...(organizationId ? { organizationId } : {}),
					...target,
				});
			} catch {
				assessment = incompleteParlumeAudience("lookup_failed");
			}
			if (assessment.complete && assessment.restricted.length === 0) {
				return true;
			}
			return new Promise<boolean>((resolve) =>
				setPending({ assessment, resolve }),
			);
		},
		[projectId, organizationId],
	);

	const settle = (confirmed: boolean) => {
		pending?.resolve(confirmed);
		setPending(null);
	};

	const dialog = (
		<ParlumeAudienceRestrictionDialog
			assessment={pending?.assessment ?? null}
			confirmLabel={confirmLabel}
			onConfirm={() => settle(true)}
			onCancel={() => settle(false)}
		/>
	);

	return { confirmAudience, dialog };
}
