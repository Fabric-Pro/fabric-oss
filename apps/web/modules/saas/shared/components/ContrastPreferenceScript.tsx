"use client";

import type { ContrastPreference } from "@repo/utils/contrast-preference";
import { contrastPreferenceBootstrapScript } from "@saas/shared/lib/contrast-preference-dom";
import { useServerInsertedHTML } from "next/navigation";
import { useRef } from "react";

/**
 * Apply contrast before the authenticated page paints. Only the server HTML
 * stream needs the script. On client navigation ContrastPreferenceProvider
 * applies the class in its layout effect.
 */
export function ContrastPreferenceScript({
	preference,
	userId,
}: {
	preference: ContrastPreference;
	userId: string;
}) {
	const inserted = useRef(false);
	useServerInsertedHTML(() => {
		// Next can flush multiple chunks for the same document.
		if (inserted.current) {
			return null;
		}
		inserted.current = true;
		return (
			<script
				// biome-ignore lint/security/noDangerouslySetInnerHtml: the bootstrap serializes and escapes its inputs in contrastPreferenceBootstrapScript.
				dangerouslySetInnerHTML={{
					__html: contrastPreferenceBootstrapScript(
						preference,
						userId,
					),
				}}
			/>
		);
	});
	return null;
}
