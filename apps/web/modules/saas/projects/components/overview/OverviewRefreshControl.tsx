"use client";

/**
 * Refresh now, with a menu for a one-time mode (Fizzy #2188).
 *
 * The button uses the project's default mode; the menu runs one refresh with
 * another mode and never changes the default, which only the mode setting
 * does. Shown to people who may edit the project (`canDecide`) only. Without
 * an AI provider the button stays focusable, refuses the click, and says what
 * is missing and where to set it up.
 */

import {
	OVERVIEW_REFRESH_MODES,
	type OverviewRefreshMode,
} from "@repo/utils/project-overview";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { Button } from "@ui/components/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from "@ui/components/dropdown-menu";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@ui/components/tooltip";
import { cn } from "@ui/lib";
import { ChevronDownIcon, RefreshCwIcon, SettingsIcon } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useId } from "react";

type Props = {
	canDecide: boolean;
	aiProviderAvailable: boolean;
	/** The mode a plain Refresh now uses. */
	defaultMode: OverviewRefreshMode;
	/** A run is starting or being followed. */
	busy: boolean;
	onRefresh: (mode?: OverviewRefreshMode) => void;
};

export function OverviewRefreshControl({
	canDecide,
	aiProviderAvailable,
	defaultMode,
	busy,
	onRefresh,
}: Props) {
	const t = useTranslations("projects.overviewRefresh");
	const tTips = useTranslations("tooltips.overviewRefresh");
	const { basePath } = useOrganizationContext();
	const missingId = useId();

	if (!canDecide) {
		return null;
	}

	if (!aiProviderAvailable) {
		return (
			<div className="flex flex-col items-end gap-1.5">
				<Button
					type="button"
					size="sm"
					variant="outline"
					aria-disabled="true"
					aria-describedby={missingId}
					className="cursor-not-allowed opacity-50"
					// Not `disabled`: a disabled button leaves the tab order, and
					// this one stays focusable so its description (what is
					// missing, where to set it up) is read. The click does nothing.
					onClick={() => undefined}
				>
					<RefreshCwIcon aria-hidden="true" className="size-3.5" />
					{t("refresh.now")}
				</Button>
				<p
					id={missingId}
					className="max-w-xs text-right text-xs text-muted-foreground"
				>
					<span className="block font-medium text-foreground">
						{t("aiProviderMissing.title")}
					</span>
					{t("aiProviderMissing.body")}{" "}
					<Link
						href={`${basePath}/settings/ai-providers`}
						className="inline-flex items-center gap-1 underline underline-offset-2 hover:text-foreground"
					>
						<SettingsIcon aria-hidden="true" className="size-3" />
						{t("aiProviderMissing.configure")}
					</Link>
				</p>
			</div>
		);
	}

	return (
		<div className="inline-flex items-center">
			<Button
				type="button"
				size="sm"
				variant="outline"
				className="rounded-r-none"
				disabled={busy}
				onClick={() => onRefresh()}
			>
				<RefreshCwIcon
					aria-hidden="true"
					className={cn("size-3.5", busy && "animate-spin")}
				/>
				{busy ? t("refresh.running") : t("refresh.now")}
			</Button>
			<DropdownMenu>
				<Tooltip>
					<TooltipTrigger asChild>
						<DropdownMenuTrigger asChild>
							<Button
								type="button"
								size="sm"
								variant="outline"
								className="rounded-l-none border-l-0 px-2"
								aria-label={t("refresh.moreOptions")}
								disabled={busy}
							>
								<ChevronDownIcon
									aria-hidden="true"
									className="size-3.5"
								/>
							</Button>
						</DropdownMenuTrigger>
					</TooltipTrigger>
					<TooltipContent>{tTips("oneTimeMode")}</TooltipContent>
				</Tooltip>
				<DropdownMenuContent align="end">
					<DropdownMenuLabel>
						{t("refresh.runOnceWith")}
					</DropdownMenuLabel>
					{OVERVIEW_REFRESH_MODES.map((mode) => (
						<DropdownMenuItem
							key={mode}
							onSelect={() => onRefresh(mode)}
						>
							{mode === defaultMode
								? t("refresh.modeIsDefault", {
										mode: t(`modes.${mode}`),
									})
								: t(`modes.${mode}`)}
						</DropdownMenuItem>
					))}
				</DropdownMenuContent>
			</DropdownMenu>
		</div>
	);
}
