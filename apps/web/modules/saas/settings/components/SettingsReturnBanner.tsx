"use client";

import { RETURN_REDIRECT_EVENT } from "@saas/settings/hooks/use-return-to-redirect";
import {
	clearReturnTo,
	getReturnToFromUrl,
} from "@saas/settings/lib/settings-return-url";
import { Button } from "@ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@ui/components/dialog";
import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

/** Keep a draft accessible while connecting services, including OAuth returns. */
export function SettingsReturnBanner() {
	const router = useRouter();
	const [returnTo, setReturnTo] = useState<string | null>(null);
	const [redirecting, setRedirecting] = useState(false);
	const [cancelled, setCancelled] = useState(false);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		const target = getReturnToFromUrl();
		setReturnTo(target);

		const params = new URLSearchParams(window.location.search);

		// Surface OAuth errors from the full-page redirect callback flow.
		// The callback redirects with ?oauth=error&message=... when there's
		// no window.opener (i.e. not a popup).
		if (params.get("oauth") === "error") {
			const message = params.get("message");
			toast.error(message || "OAuth connection failed");
		}

		// Auto-trigger redirect if returning from a successful OAuth flow
		if (target) {
			if (
				params.get("oauth") === "success" ||
				params.get("github_oauth") === "success" ||
				params.get("gitlab_oauth") === "success"
			) {
				setRedirecting(true);
			}
		}
	}, []);

	// Listen for redirect trigger from useReturnToRedirect hook
	useEffect(() => {
		const handler = (event: Event) => {
			if (!returnTo) {
				return;
			}
			// Only one component should schedule the navigation.
			event.preventDefault();
			setRedirecting(true);
			setCancelled(false);
		};
		window.addEventListener(RETURN_REDIRECT_EVENT, handler);
		return () => window.removeEventListener(RETURN_REDIRECT_EVENT, handler);
	}, [returnTo]);

	// Listen for OAuth popup postMessage (covers all popup OAuth flows).
	// Mounted unconditionally so failures surface even when the user
	// did not arrive via a project-setup returnTo link.
	useEffect(() => {
		const handler = (event: MessageEvent) => {
			if (event.origin !== window.location.origin) {
				return;
			}
			const type = event.data?.type;
			if (typeof type !== "string") {
				return;
			}

			if (
				type.includes("oauth_success") &&
				event.data?.success !== false
			) {
				if (returnTo) {
					setRedirecting(true);
					setCancelled(false);
				}
				return;
			}

			if (type.includes("oauth_error") || event.data?.success === false) {
				const message = event.data?.message;
				toast.error(
					typeof message === "string" && message
						? message
						: "OAuth connection failed",
				);
			}
		};

		window.addEventListener("message", handler);
		return () => window.removeEventListener("message", handler);
	}, [returnTo]);

	// Auto-navigate after 3s countdown
	useEffect(() => {
		if (!redirecting || cancelled || !returnTo) {
			return;
		}

		timerRef.current = setTimeout(() => {
			clearReturnTo();
			router.push(returnTo);
		}, 3000);

		return () => {
			if (timerRef.current) {
				clearTimeout(timerRef.current);
				timerRef.current = null;
			}
		};
	}, [redirecting, cancelled, returnTo, router]);

	const handleStay = () => {
		setCancelled(true);
		setRedirecting(false);
		if (timerRef.current) {
			clearTimeout(timerRef.current);
			timerRef.current = null;
		}
		// Dispatch cancel event so the hook clears its timer
		window.dispatchEvent(new CustomEvent("settings:return-cancel"));
	};

	if (!returnTo || !returnTo.split("?")[0].endsWith("/projects/new")) {
		return null;
	}
	return (
		<>
			<div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-4 py-3">
				<p className="text-sm text-muted-foreground">
					Finish connecting, then return to project setup.
				</p>
				<Button variant="outline" size="sm" asChild>
					<Link href={returnTo} onClick={clearReturnTo}>
						<ArrowLeftIcon className="size-4" aria-hidden />
						Return to project
					</Link>
				</Button>
			</div>
			<Dialog
				open={redirecting && !cancelled}
				onOpenChange={(open) => {
					if (!open) {
						handleStay();
					}
				}}
			>
				<DialogContent className="max-w-sm">
					<DialogHeader>
						<DialogTitle>Settings saved</DialogTitle>
						<DialogDescription>
							Returning to project setup in 3 seconds.
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<Button variant="outline" onClick={handleStay}>
							Stay here
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}
