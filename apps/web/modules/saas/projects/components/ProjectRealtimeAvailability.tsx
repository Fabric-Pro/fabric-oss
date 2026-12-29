"use client";

import { createContext, type ReactNode, useContext } from "react";

const Available = createContext(true);

/** Share only the server capability with the project and its editors. */
export function ProjectRealtimeAvailability({
	available,
	children,
}: {
	available: boolean;
	children: ReactNode;
}) {
	return (
		<Available.Provider value={available}>{children}</Available.Provider>
	);
}

export function useProjectRealtimeAvailable() {
	return useContext(Available);
}
