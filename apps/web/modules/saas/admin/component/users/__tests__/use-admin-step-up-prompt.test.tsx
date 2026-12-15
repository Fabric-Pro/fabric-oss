/**
 * Settlement rules of the admin step-up prompt bridge: exactly once,
 * superseding cancels the previous request, unmount never leaves the
 * helper's await pending.
 */

import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useAdminStepUpPrompt } from "../use-admin-step-up-prompt";

describe("useAdminStepUpPrompt", () => {
	it("opens on request and resolves with the submitted code", async () => {
		const { result } = renderHook(() => useAdminStepUpPrompt());

		let pending: Promise<string | null> = Promise.resolve(null);
		act(() => {
			pending = result.current.requestCode();
		});
		expect(result.current.open).toBe(true);

		act(() => {
			result.current.submit("123456");
		});
		await expect(pending).resolves.toBe("123456");
		expect(result.current.open).toBe(false);
	});

	it("resolves null on cancel", async () => {
		const { result } = renderHook(() => useAdminStepUpPrompt());
		let pending: Promise<string | null> = Promise.resolve(null);
		act(() => {
			pending = result.current.requestCode();
		});
		act(() => {
			result.current.cancel();
		});
		await expect(pending).resolves.toBeNull();
	});

	it("settles exactly once: later submissions are ignored", async () => {
		const { result } = renderHook(() => useAdminStepUpPrompt());
		let pending: Promise<string | null> = Promise.resolve(null);
		act(() => {
			pending = result.current.requestCode();
		});
		act(() => {
			result.current.submit("111111");
			result.current.submit("222222");
			result.current.cancel();
		});
		await expect(pending).resolves.toBe("111111");
	});

	it("a second request cancels the first instead of orphaning it", async () => {
		const { result } = renderHook(() => useAdminStepUpPrompt());
		let first: Promise<string | null> = Promise.resolve(null);
		let second: Promise<string | null> = Promise.resolve(null);
		act(() => {
			first = result.current.requestCode();
		});
		act(() => {
			second = result.current.requestCode();
		});
		await expect(first).resolves.toBeNull();
		act(() => {
			result.current.submit("654321");
		});
		await expect(second).resolves.toBe("654321");
	});

	it("resolves a pending request as null on unmount", async () => {
		const { result, unmount } = renderHook(() => useAdminStepUpPrompt());
		let pending: Promise<string | null> = Promise.resolve(null);
		act(() => {
			pending = result.current.requestCode();
		});
		unmount();
		await expect(pending).resolves.toBeNull();
	});
});
