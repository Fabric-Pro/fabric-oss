import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";

/**
 * Navigates inside a transition and reports the destination until its page
 * renders, then calls `onOpened`. Search stays open meanwhile, so a slow page
 * shows progress instead of a closed dialog and no response.
 */
export function usePendingNavigation(onOpened: () => void) {
	const router = useRouter();
	const [isNavigating, startNavigation] = useTransition();
	const [pendingHref, setPendingHref] = useState<string | null>(null);
	useEffect(() => {
		if (pendingHref && !isNavigating) {
			onOpened();
		}
	}, [pendingHref, isNavigating, onOpened]);
	const navigate = (href: string) => {
		setPendingHref(href);
		startNavigation(() => router.push(href));
	};
	return { pendingHref, navigate };
}
