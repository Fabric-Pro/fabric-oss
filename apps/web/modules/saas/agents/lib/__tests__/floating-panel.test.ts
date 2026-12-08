import { describe, expect, it } from "vitest";
import {
	clampRect,
	defaultFloatingRect,
	fitRect,
	MIN_PANEL_HEIGHT,
	MIN_PANEL_WIDTH,
	moveRect,
	parseStoredRect,
	resizeRect,
} from "../floating-panel";

const viewport = { width: 1600, height: 900 };
const rect = { x: 600, y: 100, width: 500, height: 600 };

describe("floating agent panel geometry", () => {
	it("first floats on the right side, inside the window", () => {
		expect(defaultFloatingRect(viewport)).toEqual({
			x: 1024,
			y: 70,
			width: 560,
			height: 760,
		});
	});

	it("moves by the drag distance", () => {
		expect(moveRect(rect, -200, 50, viewport)).toEqual({
			...rect,
			x: 400,
			y: 150,
		});
	});

	it("keeps the header below the top edge and part of the panel on screen", () => {
		expect(moveRect(rect, 5000, -500, viewport)).toMatchObject({
			x: 1600 - 48,
			y: 0,
		});
		expect(moveRect(rect, -5000, 5000, viewport)).toMatchObject({
			x: 48 - 500,
			y: 900 - 48,
		});
	});

	it("resizes from the right and bottom without moving", () => {
		expect(resizeRect(rect, "se", 100, -50, viewport)).toEqual({
			...rect,
			width: 600,
			height: 550,
		});
	});

	it("resizes from the left and top, keeping the opposite edges in place", () => {
		const next = resizeRect(rect, "nw", -100, 40, viewport);
		expect(next).toEqual({ x: 500, y: 140, width: 600, height: 560 });
		expect(next.x + next.width).toBe(rect.x + rect.width);
		expect(next.y + next.height).toBe(rect.y + rect.height);
	});

	it("stops at the minimum size with the opposite edge still in place", () => {
		const next = resizeRect(rect, "w", 1000, 0, viewport);
		expect(next.width).toBe(MIN_PANEL_WIDTH);
		expect(next.x + next.width).toBe(rect.x + rect.width);
		expect(resizeRect(rect, "n", 0, 1000, viewport).height).toBe(
			MIN_PANEL_HEIGHT,
		);
	});

	it("stops at the window's height when raised by the top edge, bottom in place", () => {
		const low = { x: 300, y: 136, width: 560, height: 667 };
		const next = resizeRect(low, "n", 0, -100, {
			width: 1488,
			height: 699,
		});
		expect(next.height).toBe(699);
		expect(next.y + next.height).toBe(low.y + low.height);
	});

	it("never grows past the window", () => {
		expect(
			clampRect({ x: 0, y: 0, width: 4000, height: 3000 }, viewport),
		).toMatchObject({ width: 1600, height: 900 });
	});

	it("reads back only a well-formed stored rect", () => {
		expect(parseStoredRect(JSON.stringify(rect))).toEqual(rect);
		expect(parseStoredRect(null)).toBeNull();
		expect(parseStoredRect("not json")).toBeNull();
		expect(parseStoredRect('{"x":1,"y":2,"width":"wide"}')).toBeNull();
	});
});

describe("fitRect", () => {
	it("brings a rect stored in a wider window fully into this one", () => {
		expect(
			fitRect(
				{ x: 1282, y: 71, width: 969, height: 683 },
				{ width: 1488, height: 699 },
			),
		).toEqual({ x: 519, y: 16, width: 969, height: 683 });
	});

	it("leaves a rect that already fits where it is", () => {
		expect(fitRect(rect, viewport)).toEqual(rect);
	});
});
