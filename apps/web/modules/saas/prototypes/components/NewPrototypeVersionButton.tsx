"use client";

import { isPrototypeFrame } from "@repo/utils/frame-surfaces";
import { useFeatureFlag } from "@saas/shared/components/FeatureFlagProvider";
import { Button } from "@ui/components/button";
import { MessageSquareTextIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import {
	NewPrototypeVersionDialog,
	type StartedPrototypeVersion,
} from "./NewPrototypeVersionDialog";

/**
 * "New version from feedback" on a prototype page (Fizzy #2611). Only the
 * page's owner sees it, as every page edit is the owner's, and only while the
 * PROTOTYPE_SANDBOX flag is on; the server refuses everyone else too. Disabled
 * while a version is being generated.
 */
export function NewPrototypeVersionButton({
	frame,
	organizationId,
	generating,
	onStarted,
}: {
	frame: {
		frameId: string;
		projectId?: string;
		ownedByCaller?: boolean;
		sourceRunType?: string;
		styleSource?: string;
	};
	organizationId: string;
	generating: boolean;
	onStarted: (started: StartedPrototypeVersion) => void;
}) {
	const t = useTranslations("projects.stories.prototype");
	const enabled = useFeatureFlag("PROTOTYPE_SANDBOX");
	const [open, setOpen] = useState(false);

	if (
		!enabled ||
		!frame.ownedByCaller ||
		!frame.projectId ||
		!isPrototypeFrame(frame)
	) {
		return null;
	}

	return (
		<>
			<Button
				variant="outline"
				size="sm"
				disabled={generating}
				onClick={() => setOpen(true)}
			>
				<MessageSquareTextIcon className="mr-2 size-4" aria-hidden />
				{t("iterate.button")}
			</Button>
			<NewPrototypeVersionDialog
				open={open}
				onOpenChange={setOpen}
				frameId={frame.frameId}
				projectId={frame.projectId}
				organizationId={organizationId}
				pageStyleSource={frame.styleSource}
				onStarted={onStarted}
			/>
		</>
	);
}
