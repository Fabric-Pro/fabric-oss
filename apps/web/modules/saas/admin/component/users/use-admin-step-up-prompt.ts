"use client";

/**
 * Promise bridge between the admin step-up retry helper
 * (`./admin-step-up.ts`) and the dialog that collects the code
 * (`./AdminStepUpDialog.tsx`), extracted so its settlement rules are
 * testable without mounting the user list:
 *
 *  - a request settles EXACTLY once (submit or cancel), and later
 *    submissions for the same opening are ignored;
 *  - a second request while one is pending cancels the first instead of
 *    orphaning it;
 *  - unmounting resolves a pending request as `null`, so the helper's
 *    `await` never hangs.
 */

import { useEffect, useRef, useState } from "react";

export interface AdminStepUpPrompt {
	/** True while the dialog should be open. */
	open: boolean;
	/** Ask for a code; resolves with the entered code or null on cancel. */
	requestCode: () => Promise<string | null>;
	/** Settle the pending request with the submitted code. */
	submit: (code: string) => void;
	/** Settle the pending request as cancelled. */
	cancel: () => void;
}

export function useAdminStepUpPrompt(): AdminStepUpPrompt {
	const [open, setOpen] = useState(false);
	const resolveRef = useRef<((code: string | null) => void) | null>(null);

	const settle = (code: string | null) => {
		const resolve = resolveRef.current;
		if (!resolve) {
			return;
		}
		resolveRef.current = null;
		setOpen(false);
		resolve(code);
	};

	const requestCode = () =>
		new Promise<string | null>((resolve) => {
			const previous = resolveRef.current;
			resolveRef.current = resolve;
			if (previous) {
				previous(null);
			}
			setOpen(true);
		});

	useEffect(
		() => () => {
			resolveRef.current?.(null);
			resolveRef.current = null;
		},
		[],
	);

	return {
		open,
		requestCode,
		submit: (code) => settle(code),
		cancel: () => settle(null),
	};
}
