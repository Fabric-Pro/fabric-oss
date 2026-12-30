"use client";

import {
	createContext,
	type PropsWithChildren,
	useCallback,
	useContext,
	useState,
} from "react";

interface FullscreenContextType {
	historySlot: HTMLDivElement | null;
	setHistorySlot?: (node: HTMLDivElement | null) => void;
	isFullscreen: boolean;
	setIsFullscreen: (value: boolean) => void;
	isRailExpanded: boolean;
	setIsRailExpanded: (value: boolean) => void;
}

const FullscreenContext = createContext<FullscreenContextType | undefined>(
	undefined,
);

export function FullscreenProvider({ children }: PropsWithChildren) {
	const [historySlot, setHistorySlot] = useState<HTMLDivElement | null>(null);
	const [isFullscreen, setFullscreenState] = useState(false);
	const [isRailExpanded, setIsRailExpanded] = useState(false);
	const setIsFullscreen = useCallback((value: boolean) => {
		setFullscreenState(value);
		if (!value) {
			setIsRailExpanded(false);
		}
	}, []);

	return (
		<FullscreenContext.Provider
			value={{
				historySlot,
				setHistorySlot,
				isFullscreen,
				setIsFullscreen,
				isRailExpanded,
				setIsRailExpanded,
			}}
		>
			{children}
		</FullscreenContext.Provider>
	);
}

export function useFullscreen() {
	const context = useContext(FullscreenContext);
	// Return a safe default when used outside provider
	if (context === undefined) {
		return {
			historySlot: null,
			isFullscreen: false,
			setIsFullscreen: () => {},
			isRailExpanded: false,
			setIsRailExpanded: () => {},
		};
	}
	return context;
}
