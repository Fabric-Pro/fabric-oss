"use client";

import { PageHeader } from "@saas/shared/components/PageHeader";

export function PromptsHero({ actions }: { actions?: React.ReactNode }) {
	return (
		<PageHeader
			label="Prompt library"
			title="Prompts"
			getStartedPageId="prompts"
			actions={actions}
		/>
	);
}
