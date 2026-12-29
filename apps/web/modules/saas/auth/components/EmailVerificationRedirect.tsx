"use client";

import { useSession } from "@saas/auth/hooks/use-session";
import { verificationErrorKey } from "@saas/auth/lib/verification-error";
import { useRouter } from "@shared/hooks/router";
import { safeRelativePath } from "@shared/lib/safe-redirect";
import { Loader2Icon } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

export function EmailVerificationRedirect() {
	const t = useTranslations();
	const router = useRouter();
	const searchParams = useSearchParams();
	const { reloadSession } = useSession();
	const hasHandledRef = useRef(false);
	const hasReloadedRef = useRef(false);
	const [reloadSettled, setReloadSettled] = useState(false);

	// `redirectTo` arrives nested inside the verification callbackURL — an
	// attacker who crafts a confirm-email link can smuggle an external URL
	// here past the outer same-origin check. Validate again at this hop.
	const redirectTo =
		safeRelativePath(searchParams.get("redirectTo")) ?? "/app";
	const error = searchParams.get("error");

	useEffect(() => {
		if (hasReloadedRef.current) {
			return;
		}
		hasReloadedRef.current = true;
		void reloadSession()
			.catch(() => {})
			.finally(() => setReloadSettled(true));
	}, [reloadSession]);

	useEffect(() => {
		// The destination reads the session, and the cached one predates the
		// verification.
		if (!reloadSettled || hasHandledRef.current) {
			return;
		}

		hasHandledRef.current = true;

		// Only a refused link lands here with an outcome, in `error`.
		// ConfirmEmailForm has already reported its own; without an `error`
		// this page knows nothing about a verification and says nothing.
		if (error) {
			toast.error(t(verificationErrorKey(error)));
		}
		router.replace(redirectTo);
	}, [error, reloadSettled, redirectTo, router, t]);

	return (
		<div className="flex min-h-[40vh] flex-col items-center justify-center gap-3 text-center">
			<Loader2Icon className="size-5 animate-spin text-muted-foreground" />
			<div className="space-y-1">
				<p className="text-sm font-medium">
					{t("auth.verification.confirming")}
				</p>
				<p className="text-sm text-muted-foreground">
					{t("auth.verification.redirecting")}
				</p>
			</div>
		</div>
	);
}
