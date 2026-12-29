"use client";

import { authClient } from "@repo/auth/client";
import { loginPathReturningTo } from "@saas/auth/lib/login-redirect";
import {
	isVerifiedButNotSignedIn,
	verificationErrorKey,
} from "@saas/auth/lib/verification-error";
import { useRouter } from "@shared/hooks/router";
import { safeRelativePath } from "@shared/lib/safe-redirect";
import { Button } from "@ui/components/button";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { withQuery } from "ufo";

/**
 * The callback without an `error` it arrived with: the next page would report
 * it as the result of a verification that succeeded.
 */
function withoutError(callbackURL: string): string | null {
	const url = new URL(callbackURL, window.location.origin);
	if (!url.searchParams.has("error")) {
		return callbackURL;
	}
	url.searchParams.delete("error");
	// Parsing can turn an accepted path into `//host`, so check it again.
	return safeRelativePath(`${url.pathname}${url.search}${url.hash}`);
}

interface Props {
	token?: string;
}

export function ConfirmEmailForm({ token }: Props) {
	const t = useTranslations();
	const router = useRouter();
	const searchParams = useSearchParams();
	const [submitting, setSubmitting] = useState(false);

	const callbackURL = safeRelativePath(searchParams.get("callbackURL"));

	if (!token) {
		return (
			<div className="text-center text-sm text-muted-foreground">
				{t("auth.errors.verification.invalidToken")}
			</div>
		);
	}

	async function handleConfirm() {
		if (!token) {
			return;
		}
		setSubmitting(true);
		try {
			const res = await authClient.verifyEmail({
				query: { token },
			});
			const next = callbackURL && withoutError(callbackURL);
			// Opening the link again cannot help here: the address is already
			// verified, and only a sign-in is missing.
			if (isVerifiedButNotSignedIn(res.error?.code)) {
				toast.info(t("auth.verification.confirmedSignInFailed"), {
					duration: 10000,
				});
				router.replace(loginPathReturningTo(next));
				return;
			}
			if (res.error) {
				toast.error(t(verificationErrorKey(res.error.code)));
				setSubmitting(false);
				return;
			}
			// The outcome is reported here, from the server's answer to this
			// click. The next page cannot work it out: an email change signs
			// nobody in, and approving one leaves the old address verified.
			//
			// A `twoFactorEnabled` user gets no session from this call: the
			// 2FA hook in packages/auth/auth.ts revokes the one Better Auth
			// minted and issues a challenge instead, answering with the same
			// `twoFactorRedirect` payload a password sign-in returns. Better
			// Auth mints only after marking the address verified, so this is
			// a completed verification. Hand off to /auth/verify exactly as
			// LoginForm does, carrying the already-sanitized callbackURL as
			// `redirectTo` so an invited user's deep link survives the
			// challenge (OtpForm consumes it, and falls back to the default
			// landing page without it).
			const data = res.data as {
				status?: boolean;
				twoFactorRedirect?: boolean;
				user?: unknown;
			} | null;
			if (data?.twoFactorRedirect) {
				toast.success(t("auth.verification.confirmed"));
				router.replace(
					withQuery("/auth/verify", next ? { redirectTo: next } : {}),
				);
				return;
			}
			if (!data?.status) {
				toast.error(t("auth.errors.verification.genericError"));
				setSubmitting(false);
				return;
			}
			// `user` tells the three successes apart. It is null when the
			// address is verified. It is the account when an email change
			// completed, which keeps the old verified flag and so says nothing
			// about verification. It is missing when the click only approved a
			// change that the new address has yet to confirm.
			if (data.user === undefined) {
				toast.info(t("auth.verification.changeApproved"), {
					duration: 10000,
				});
			} else if (data.user === null) {
				toast.success(t("auth.verification.confirmed"));
			} else {
				toast.success(t("auth.verification.changed"));
			}
			// A first verification also sets a session cookie
			// (autoSignInAfterVerification=true), so the callbackURL (usually
			// /auth/email-verified?redirectTo=<final>) takes invited users to
			// /organization-invitation/<id> without a login. An email change
			// or an already-verified address sets none for a signed-out
			// visitor, whom an app route sends to the login page.
			router.push(next ?? "/auth/login");
		} catch {
			toast.error(t("auth.errors.verification.genericError"));
			setSubmitting(false);
		}
	}

	return (
		<div className="flex min-h-[40vh] flex-col items-center justify-center gap-6 text-center">
			<div className="space-y-2">
				<h1 className="font-semibold text-2xl">
					{t("auth.confirmEmail.heading")}
				</h1>
				<p className="max-w-md text-sm text-muted-foreground">
					{t("auth.confirmEmail.body")}
				</p>
			</div>
			<Button onClick={handleConfirm} disabled={submitting}>
				{submitting
					? t("auth.verification.confirming")
					: t("auth.confirmEmail.confirmButton")}
			</Button>
		</div>
	);
}
