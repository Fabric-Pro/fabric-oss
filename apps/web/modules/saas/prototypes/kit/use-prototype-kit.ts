"use client";

import { useEffect, useState } from "react";

export interface PrototypeKit {
	css: string;
	js: string;
}

/**
 * The prototype kit, loaded only when `enabled`: it is a few hundred kilobytes
 * that no other page needs, so it is a separate chunk fetched on demand. Null
 * until it has loaded.
 */
export function usePrototypeKit(enabled: boolean): PrototypeKit | null {
	const [kit, setKit] = useState<PrototypeKit | null>(null);
	useEffect(() => {
		if (!enabled || kit) {
			return;
		}
		let cancelled = false;
		void import("./prototype-kit.generated").then((module) => {
			if (!cancelled) {
				setKit({
					css: module.PROTOTYPE_KIT_CSS,
					js: module.PROTOTYPE_KIT_JS,
				});
			}
		});
		return () => {
			cancelled = true;
		};
	}, [enabled, kit]);
	return enabled ? kit : null;
}
