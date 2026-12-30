import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useComposerGlide } from "../use-composer-glide";

function Composer({
	welcome,
	sending = false,
}: {
	welcome: boolean;
	sending?: boolean;
}) {
	const ref = useComposerGlide(welcome, sending);
	return (
		<div data-scroll-container="" key={String(welcome)} ref={ref}>
			<div
				data-chat-composer=""
				data-layout={welcome ? "center" : "dock"}
			/>
		</div>
	);
}

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

it.each([true, false])(
	"moves once between measured positions unless motion is reduced (%s)",
	(reduce) => {
		vi.stubGlobal(
			"matchMedia",
			vi.fn(() => ({ matches: reduce })),
		);
		const animate = vi.fn();
		const original = Object.getOwnPropertyDescriptor(
			HTMLElement.prototype,
			"animate",
		);
		Object.defineProperty(HTMLElement.prototype, "animate", {
			value: animate,
			configurable: true,
		});
		try {
			vi.spyOn(
				HTMLElement.prototype,
				"getBoundingClientRect",
			).mockImplementation(function (this: HTMLElement) {
				return new DOMRect(
					0,
					this.dataset.layout === "center" ? 250 : 600,
					720,
					90,
				);
			});
			const { rerender } = render(<Composer welcome />);
			rerender(<Composer welcome />);
			expect(animate).not.toHaveBeenCalled();
			rerender(<Composer welcome={false} />);
			rerender(<Composer welcome />);
			expect(animate).not.toHaveBeenCalled();
			rerender(<Composer welcome={false} sending />);
			rerender(<Composer welcome={false} />);
			if (reduce) {
				expect(animate).not.toHaveBeenCalled();
			} else {
				expect(animate.mock.contexts[0]).toHaveAttribute(
					"data-scroll-container",
				);
				expect(animate).toHaveBeenCalledExactlyOnceWith(
					[
						{ transform: "translateY(-350px)" },
						{ transform: "translateY(0)" },
					],
					{ duration: 220, easing: "cubic-bezier(0.2, 0, 0, 1)" },
				);
			}
		} finally {
			if (original) {
				Object.defineProperty(
					HTMLElement.prototype,
					"animate",
					original,
				);
			} else {
				Reflect.deleteProperty(HTMLElement.prototype, "animate");
			}
		}
	},
);
