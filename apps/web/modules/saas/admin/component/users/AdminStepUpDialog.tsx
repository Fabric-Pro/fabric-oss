"use client";

/**
 * Step-up verification dialog for Tier-1 admin actions (SOC 2 CC6.1).
 *
 * Presentation only: it collects the current two-factor code and hands it to
 * the caller, which owns verification and the single retry through
 * `./admin-step-up.ts`. TOTP is the default (six digits, submitted as soon as
 * the last one is entered); an admin who lost their authenticator can switch
 * to a hyphenated backup code instead.
 */

import { Button } from "@ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@ui/components/dialog";
import { Input } from "@ui/components/input";
import {
	InputOTP,
	InputOTPGroup,
	InputOTPSeparator,
	InputOTPSlot,
} from "@ui/components/input-otp";
import { Label } from "@ui/components/label";
import { useTranslations } from "next-intl";
import { useEffect, useId, useState } from "react";

const TOTP_LENGTH = 6;

export interface AdminStepUpDialogProps {
	open: boolean;
	/** Called with the entered code (trimmed) when the admin confirms. */
	onSubmit: (code: string) => void;
	/** Called on Cancel, Escape, backdrop click or the close button. */
	onCancel: () => void;
}

export function AdminStepUpDialog({
	open,
	onSubmit,
	onCancel,
}: AdminStepUpDialogProps) {
	const t = useTranslations();
	const [useBackupCode, setUseBackupCode] = useState(false);
	const [code, setCode] = useState("");
	const otpId = useId();
	const backupCodeId = useId();

	// The component stays mounted between openings; drop the previous attempt
	// on close so a reopened prompt never shows or resubmits an old code.
	useEffect(() => {
		if (!open) {
			setUseBackupCode(false);
			setCode("");
		}
	}, [open]);

	const trimmedCode = code.trim();
	const canSubmit = useBackupCode
		? trimmedCode.length > 0
		: trimmedCode.length === TOTP_LENGTH;

	const submit = () => {
		if (canSubmit) {
			onSubmit(trimmedCode);
		}
	};

	const handleOtpChange = (value: string) => {
		setCode(value);
		const entered = value.trim();
		// Same auto-submit behaviour as the login OTP form: the sixth digit is
		// the confirmation.
		if (entered.length === TOTP_LENGTH) {
			onSubmit(entered);
		}
	};

	const toggleMode = () => {
		setUseBackupCode((previous) => !previous);
		setCode("");
	};

	return (
		<Dialog
			open={open}
			onOpenChange={(nextOpen) => {
				// Radix reports user-initiated closes here (Escape, backdrop,
				// close button). A successful submit closes through the
				// parent's state instead, so any close from here is a cancel.
				if (!nextOpen) {
					onCancel();
				}
			}}
		>
			<DialogContent className="max-w-md">
				<DialogHeader>
					<DialogTitle>{t("admin.users.stepUp.title")}</DialogTitle>
					<DialogDescription>
						{t("admin.users.stepUp.prompt")}
					</DialogDescription>
				</DialogHeader>

				<form
					className="space-y-4"
					onSubmit={(event) => {
						event.preventDefault();
						submit();
					}}
				>
					{useBackupCode ? (
						<div className="space-y-1.5">
							<Label htmlFor={backupCodeId}>
								{t("admin.users.stepUp.backupCodeLabel")}
							</Label>
							<Input
								id={backupCodeId}
								value={code}
								onChange={(event) =>
									setCode(event.target.value)
								}
								autoComplete="one-time-code"
								autoFocus
								placeholder="xxxxx-xxxxx"
							/>
						</div>
					) : (
						<div className="space-y-1.5">
							<Label htmlFor={otpId}>
								{t("admin.users.stepUp.codeLabel")}
							</Label>
							<InputOTP
								id={otpId}
								maxLength={TOTP_LENGTH}
								value={code}
								onChange={handleOtpChange}
								autoComplete="one-time-code"
							>
								<InputOTPGroup>
									<InputOTPSlot index={0} />
									<InputOTPSlot index={1} />
									<InputOTPSlot index={2} />
								</InputOTPGroup>
								<InputOTPSeparator />
								<InputOTPGroup>
									<InputOTPSlot index={3} />
									<InputOTPSlot index={4} />
									<InputOTPSlot index={5} />
								</InputOTPGroup>
							</InputOTP>
						</div>
					)}

					<Button
						type="button"
						variant="link"
						className="h-auto px-0"
						onClick={toggleMode}
					>
						{useBackupCode
							? t("admin.users.stepUp.useTotpCode")
							: t("admin.users.stepUp.useBackupCode")}
					</Button>

					<DialogFooter>
						<Button
							type="button"
							variant="ghost"
							onClick={onCancel}
						>
							{t("admin.users.stepUp.cancel")}
						</Button>
						<Button type="submit" disabled={!canSubmit}>
							{t("admin.users.stepUp.submit")}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
