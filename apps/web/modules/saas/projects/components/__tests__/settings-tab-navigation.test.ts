import { afterEach, describe, expect, it, vi } from "vitest";
import {
	NAVIGATE_TO_SETTINGS_TAB_EVENT,
	type NavigateToSettingsTabDetail,
	navigateToProjectSettingsTab,
	scrollToWhenRendered,
} from "../settings-tab-navigation";

/**
 * Ported from the deleted `sync-history-navigation.test.ts`. That module was
 * removed when the sync log left Settings, but the contract it pinned is now
 * shared by every settings deep link (Atlas "Reconnect", the Release Notes
 * gear), so it is worth more here than it was there.
 */
describe("navigateToProjectSettingsTab", () => {
	afterEach(() => {
		sessionStorage.clear();
		vi.restoreAllMocks();
	});

	it("persists the sub-tab to sessionStorage BEFORE dispatching", () => {
		// Ordering is load-bearing: `ProjectSettings` reads the key in its
		// `useSettingsTab` initializer as it mounts, which the event triggers.
		let storedWhenEventFired: string | null = null;
		const handler = () => {
			storedWhenEventFired = sessionStorage.getItem(
				"fabric-project-settings-tab-p1",
			);
		};
		window.addEventListener(NAVIGATE_TO_SETTINGS_TAB_EVENT, handler);

		navigateToProjectSettingsTab("p1", "development");

		expect(storedWhenEventFired).toBe("development");
		window.removeEventListener(NAVIGATE_TO_SETTINGS_TAB_EVENT, handler);
	});

	it("dispatches once, carrying the project and the target sub-tab", () => {
		const received: NavigateToSettingsTabDetail[] = [];
		const handler = (event: Event) => {
			received.push(
				(event as CustomEvent<NavigateToSettingsTabDetail>).detail,
			);
		};
		window.addEventListener(NAVIGATE_TO_SETTINGS_TAB_EVENT, handler);

		navigateToProjectSettingsTab("p1", "newsletter");

		expect(received).toEqual([
			{ projectId: "p1", settingsTab: "newsletter" },
		]);
		window.removeEventListener(NAVIGATE_TO_SETTINGS_TAB_EVENT, handler);
	});

	// The original regression: the sub-tab was persisted to localStorage, which
	// leaked the selection across browser tabs. It must stay tab-scoped.
	it("writes to sessionStorage, never localStorage", () => {
		const localSpy = vi.spyOn(Storage.prototype, "setItem");

		navigateToProjectSettingsTab("p1", "development");

		expect(sessionStorage.getItem("fabric-project-settings-tab-p1")).toBe(
			"development",
		);
		expect(
			localStorage.getItem("fabric-project-settings-tab-p1"),
		).toBeNull();
		localSpy.mockRestore();
	});

	// A quota/private-mode failure must not swallow the navigation.
	it("still dispatches when sessionStorage throws", () => {
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw new Error("QuotaExceededError");
		});
		const handler = vi.fn();
		window.addEventListener(NAVIGATE_TO_SETTINGS_TAB_EVENT, handler);

		expect(() =>
			navigateToProjectSettingsTab("p1", "development"),
		).not.toThrow();
		expect(handler).toHaveBeenCalledTimes(1);

		window.removeEventListener(NAVIGATE_TO_SETTINGS_TAB_EVENT, handler);
	});

	it("keeps event detail limited to projectId and settingsTab when anchorId is passed", () => {
		const received: NavigateToSettingsTabDetail[] = [];
		const handler = (event: Event) => {
			received.push(
				(event as CustomEvent<NavigateToSettingsTabDetail>).detail,
			);
		};
		window.addEventListener(NAVIGATE_TO_SETTINGS_TAB_EVENT, handler);

		navigateToProjectSettingsTab("p1", "development", {
			anchorId: "project-pm-settings",
		});

		expect(received).toEqual([
			{
				projectId: "p1",
				settingsTab: "development",
			},
		]);
		window.removeEventListener(NAVIGATE_TO_SETTINGS_TAB_EVENT, handler);
	});

	it("scrolls matching data-onboarding-target anchors when no element id exists", () => {
		const target = document.createElement("div");
		target.setAttribute("data-onboarding-target", "settings-chat-monitors");
		const scrollIntoView = vi.fn();
		target.scrollIntoView = scrollIntoView;
		document.body.appendChild(target);

		vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
			cb(0);
			return 1;
		});

		try {
			scrollToWhenRendered("settings-chat-monitors");
			expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" });
		} finally {
			target.remove();
		}
	});

	it("moves focus to the anchor only when asked", () => {
		const target = document.createElement("section");
		target.id = "settings-auto-capture";
		target.tabIndex = -1;
		target.scrollIntoView = vi.fn();
		document.body.appendChild(target);
		vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
			cb(0);
			return 1;
		});

		try {
			scrollToWhenRendered("settings-auto-capture");
			expect(document.activeElement).not.toBe(target);

			scrollToWhenRendered("settings-auto-capture", { focus: true });
			expect(document.activeElement).toBe(target);
		} finally {
			target.remove();
		}
	});

	it("scrolls again when content loading above pushes the anchor down", () => {
		vi.useFakeTimers();
		const target = document.createElement("section");
		target.id = "settings-late-card";
		let top = 0;
		target.getBoundingClientRect = () => ({ top }) as DOMRect;
		const scrollIntoView = vi.fn(() => {
			top = 0;
		});
		target.scrollIntoView = scrollIntoView;
		document.body.appendChild(target);
		vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
			cb(0);
			return 1;
		});

		try {
			scrollToWhenRendered("settings-late-card");
			expect(scrollIntoView).toHaveBeenCalledTimes(1);
			top = 600;
			vi.advanceTimersByTime(100);
			expect(scrollIntoView).toHaveBeenCalledTimes(2);
		} finally {
			target.remove();
			vi.useRealTimers();
		}
	});

	it("stops holding the anchor once the reader scrolls", () => {
		vi.useFakeTimers();
		const target = document.createElement("section");
		target.id = "settings-read-card";
		let top = 0;
		target.getBoundingClientRect = () => ({ top }) as DOMRect;
		const scrollIntoView = vi.fn();
		target.scrollIntoView = scrollIntoView;
		document.body.appendChild(target);
		vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
			cb(0);
			return 1;
		});

		try {
			scrollToWhenRendered("settings-read-card");
			window.dispatchEvent(new Event("wheel"));
			top = -400;
			vi.advanceTimersByTime(500);
			expect(scrollIntoView).toHaveBeenCalledTimes(1);
		} finally {
			target.remove();
			vi.useRealTimers();
		}
	});
});
