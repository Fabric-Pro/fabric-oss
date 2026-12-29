"use client";

import { Button } from "@ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@ui/components/dialog";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";

const WorkspaceSetup = dynamic(() =>
	import("./WorkspaceSetup").then((m) => m.WorkspaceSetup),
);

type Props = {
	guided?: boolean;
	connections?: React.ReactNode;
	/** Start the guided tour. */
	onStartTour: () => void;
	/**
	 * Close without starting the tour. Deliberately writes nothing: the sidebar
	 * badge is gated on the tour status still being untouched, so declining here
	 * is exactly what keeps the standing pointer in place.
	 */
	onDismiss: () => void;
};

/** The controller owns the one-time welcome and its tour actions. */
export function GetStartedWelcomeDialog({
	onStartTour,
	onDismiss,
	guided,
	connections,
}: Props) {
	const t = useTranslations();

	const fallback = (
		<Dialog
			open
			onOpenChange={(next) => {
				// Esc / outside click resolves to declining, not to starting a
				// tour the user never asked for.
				if (!next) {
					onDismiss();
				}
			}}
		>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>
						{t("onboarding.tour.welcome.title")}
					</DialogTitle>
					<DialogDescription>
						{t("onboarding.tour.welcome.body")}
					</DialogDescription>
				</DialogHeader>
				{connections}
				<DialogFooter className="sm:justify-between">
					<Button type="button" variant="ghost" onClick={onDismiss}>
						{t("onboarding.tour.welcome.dismiss")}
					</Button>
					<Button type="button" onClick={onStartTour}>
						{t("onboarding.tour.welcome.start")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
	return guided ? (
		<WorkspaceSetup
			onStartTour={onStartTour}
			onDismiss={onDismiss}
			fallback={fallback}
		/>
	) : (
		fallback
	);
}
