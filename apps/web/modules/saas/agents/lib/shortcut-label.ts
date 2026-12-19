import { useEffect, useState } from "react";

// Kept out of FabricAgentLauncher.tsx so pages that only show the label (the
// onboarding step) do not pull the whole launcher module into their bundle.

// Platform-neutral default. The server cannot know the client's platform, so
// SSR always produces this, and the client's first render must match it to
// avoid hydration mismatches (see `useShortcutLabel`).
const SHORTCUT_LABEL_FALLBACK = "Ctrl+J";

function getShortcutLabel() {
	if (typeof navigator !== "undefined") {
		const platform = navigator.platform.toLowerCase();
		if (platform.includes("mac")) {
			return "⌘J";
		}
	}
	return SHORTCUT_LABEL_FALLBACK;
}

/**
 * Hydration-safe keyboard-shortcut label.
 *
 * `getShortcutLabel()` reads `navigator.platform`, which describes the
 * client. Calling it during render makes a macOS client paint "⌘J" while the
 * server rendered "Ctrl+J" — a text mismatch that triggers React hydration
 * error #418 on every /app page (the launcher is global). Instead we render
 * the neutral fallback on the server and the first client render, then upgrade
 * to the platform-specific label after mount.
 */
export function useShortcutLabel(): string {
	const [label, setLabel] = useState(SHORTCUT_LABEL_FALLBACK);
	useEffect(() => {
		setLabel(getShortcutLabel());
	}, []);
	return label;
}
