import { getSettingsSearchDestinations } from "@saas/settings/lib/workspace-settings-menu";
import { AppWrapper } from "@saas/shared/components/AppWrapper";
import type { PropsWithChildren } from "react";

export default async function UserLayout({ children }: PropsWithChildren) {
	const searchSettings = await getSettingsSearchDestinations();
	return <AppWrapper searchSettings={searchSettings}>{children}</AppWrapper>;
}
