import { render } from "@testing-library/react";
import { ServerInsertedHTMLContext } from "next/navigation";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { contrastPreferenceBootstrapScript } from "../../lib/contrast-preference-dom";
import { ContrastPreferenceScript } from "../ContrastPreferenceScript";

vi.unmock("next/navigation");

describe("ContrastPreferenceScript", () => {
	it("leaves client navigation to the contrast provider", () => {
		const { container } = render(
			<ContrastPreferenceScript preference="high" userId="user_a" />,
		);
		expect(container).toBeEmptyDOMElement();
	});

	it("inserts the account preference once across server stream flushes", () => {
		const callbacks: (() => ReactNode)[] = [];
		const markup = renderToStaticMarkup(
			<ServerInsertedHTMLContext.Provider
				value={(callback) => callbacks.push(callback)}
			>
				<ContrastPreferenceScript preference="high" userId="user_a" />
			</ServerInsertedHTMLContext.Provider>,
		);
		expect(markup).toBe("");
		const flush = () =>
			callbacks
				.map((callback) => renderToStaticMarkup(callback()))
				.join("");
		expect(flush()).toBe(
			`<script>${contrastPreferenceBootstrapScript("high", "user_a")}</script>`,
		);
		expect(flush()).toBe("");
	});
});
