"use client";

import type { PrototypeStyleSource } from "@repo/utils/frame-surfaces";
import { Alert, AlertDescription, AlertTitle } from "@ui/components/alert";
import { Checkbox } from "@ui/components/checkbox";
import { Label } from "@ui/components/label";
import { TriangleAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";

interface PrototypeStyleView {
	source: PrototypeStyleSource;
	reason: string;
	designDocumentNeeded: boolean;
}

/**
 * The style a prototype run will use, shown before anything is spent
 * (Fizzy #2611), with the warning when the page will not look like the
 * product.
 */
export function PrototypeStyleSummary({
	style,
	failed,
}: {
	style: PrototypeStyleView | undefined;
	failed: boolean;
}) {
	const t = useTranslations("projects.stories.prototype");
	return (
		<>
			<div className="space-y-1" data-testid="prototype-style">
				<p className="text-sm font-medium">{t("styleLabel")}</p>
				{style ? (
					<>
						<p className="text-sm">
							{style.designDocumentNeeded
								? t("styleFromRepository")
								: t(`styleSource.${style.source}`)}
						</p>
						<p className="text-xs text-muted-foreground">
							{style.designDocumentNeeded
								? t("designDocumentFirst")
								: style.reason}
						</p>
					</>
				) : failed ? (
					<p role="alert" className="text-sm text-destructive">
						{t("styleFailed")}
					</p>
				) : (
					<p className="text-sm text-muted-foreground">
						{t("styleLoading")}
					</p>
				)}
			</div>

			{style?.source === "default" && !style.designDocumentNeeded && (
				<Alert variant="warning">
					<TriangleAlertIcon className="size-4" />
					<AlertTitle>{t("defaultWarningTitle")}</AlertTitle>
					<AlertDescription>{t("defaultWarning")}</AlertDescription>
				</Alert>
			)}
		</>
	);
}

/** The requester's acknowledgement that the project's style material goes to the AI model. */
export function PrototypeDisclosureCheckbox({
	checked,
	onCheckedChange,
}: {
	checked: boolean;
	onCheckedChange: (checked: boolean) => void;
}) {
	const t = useTranslations("projects.stories.prototype");
	return (
		<div className="flex items-start gap-2">
			<Checkbox
				id="prototype-disclosure"
				checked={checked}
				onCheckedChange={(value) => onCheckedChange(value === true)}
			/>
			<Label
				htmlFor="prototype-disclosure"
				className="text-sm font-normal leading-snug"
			>
				{t("disclosure")}
			</Label>
		</div>
	);
}
