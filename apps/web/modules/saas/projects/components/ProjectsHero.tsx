"use client";

import { PageHeader } from "@saas/shared/components/PageHeader";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

export function ProjectsHero({ actions }: { actions?: ReactNode }) {
	const t = useTranslations("projects.directory");
	return (
		<PageHeader
			title={t("title")}
			getStartedPageId="projects"
			className="!flex-row flex-wrap items-center justify-between !border-0 !pb-0"
			actions={actions}
		/>
	);
}
