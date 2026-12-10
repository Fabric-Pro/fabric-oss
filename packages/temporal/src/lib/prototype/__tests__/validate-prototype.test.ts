import { describe, expect, it } from "vitest";
import {
	MAX_PROTOTYPE_HTML_BYTES,
	stripHabitualMeta,
	validatePrototypeHtml,
} from "../validate-prototype";

const KIT_PAGE = `<!DOCTYPE html><html><head><title>Board</title></head><body><div id="root"></div>
<script>
const { Button, Card, CardContent } = window.FabricKit;
const h = window.React.createElement;
function App() {
	const [count, setCount] = window.React.useState(0);
	return h(Card, null, h(CardContent, null, h(Button, { onClick: () => setCount(count + 1) }, "Add " + count)));
}
window.ReactDOM.createRoot(document.getElementById("root")).render(h(App));
</script></body></html>`;

const TOKENS_PAGE = `<!DOCTYPE html><html><head><style>body{color:var(--foreground)}</style></head><body>
<nav><a href="#/list">List</a><a href="#/detail">Detail</a></nav><main id="app"></main>
<script>window.addEventListener("hashchange", () => {});</script></body></html>`;

describe("validatePrototypeHtml", () => {
	it("passes a kit page that builds its controls in script", () => {
		expect(validatePrototypeHtml(KIT_PAGE, "kit")).toEqual({
			ok: true,
			problems: [],
		});
	});

	it("passes a plain tokens page with hash links", () => {
		expect(validatePrototypeHtml(TOKENS_PAGE, "tokens").ok).toBe(true);
	});

	it("rejects an empty page", () => {
		expect(validatePrototypeHtml("  \n", "tokens")).toEqual({
			ok: false,
			problems: ["The page is empty."],
		});
	});

	it("rejects a page over 1.5 MB", () => {
		const big = `${TOKENS_PAGE}<!--${"x".repeat(MAX_PROTOTYPE_HTML_BYTES)}-->`;
		expect(validatePrototypeHtml(big, "tokens").problems).toContainEqual(
			expect.stringMatching(/over 1\.5 MB/),
		);
	});

	it.each([
		["iframe", '<iframe src="a.html"></iframe>'],
		["object", '<object data="x"></object>'],
		["embed", '<EMBED src="x">'],
		["base", '<base href="/">'],
		["link", '<link rel="stylesheet" href="a.css">'],
		["meta", '<meta http-equiv="refresh" content="0">'],
	])("rejects a <%s> tag", (tag, markup) => {
		const result = validatePrototypeHtml(
			`${TOKENS_PAGE}${markup}`,
			"tokens",
		);
		expect(result.ok).toBe(false);
		expect(result.problems.join(" ")).toContain(`<${tag}>`);
	});

	it.each([
		'<img src="https://example.com/a.png">',
		"<img src='HTTP://example.com/a.png'>",
		'<img src="//example.com/a.png">',
		'<a href = "https://example.com">x</a>',
		'<script>h("img", { src: "https://example.com/a.png" })</script>',
		"<style>body{background:url('https://example.com/a.png')}</style>",
		"<style>@import 'x.css';</style>",
	])("rejects a resource loaded from a URL: %s", (markup) => {
		expect(
			validatePrototypeHtml(`${TOKENS_PAGE}${markup}`, "tokens").problems,
		).toContainEqual(expect.stringMatching(/Load nothing from a URL/));
	});

	it.each([
		"<script>fetch('/api')</script>",
		"<script>new XMLHttpRequest()</script>",
		"<script>new WebSocket('wss://x')</script>",
		"<script>navigator.sendBeacon('/x')</script>",
	])("rejects a network call: %s", (markup) => {
		expect(
			validatePrototypeHtml(`${TOKENS_PAGE}${markup}`, "tokens").problems,
		).toContainEqual(expect.stringMatching(/no network calls/));
	});

	it("does not mistake the words for the calls", () => {
		const page = `${TOKENS_PAGE}<p>Live updates over WebSocket, saved in localStorage-like memory; we prefetch nothing.</p>`;
		expect(validatePrototypeHtml(page, "tokens").ok).toBe(true);
	});

	it.each([
		"<script>localStorage.setItem('a', '1')</script>",
		"<script>sessionStorage['a'] = 1</script>",
		"<script>document.cookie = 'a=1'</script>",
	])("rejects browser storage: %s", (markup) => {
		expect(
			validatePrototypeHtml(`${TOKENS_PAGE}${markup}`, "tokens").problems,
		).toContainEqual(expect.stringMatching(/no browser storage/));
	});

	it.each([
		'<input type="password">',
		"<input name=p type=password>",
		'<script>h(Input, { type: "password" })</script>',
	])("rejects a password input: %s", (markup) => {
		expect(
			validatePrototypeHtml(`${TOKENS_PAGE}${markup}`, "tokens").problems,
		).toContain("Remove every password input.");
	});

	it("rejects a form that posts", () => {
		expect(
			validatePrototypeHtml(
				`${TOKENS_PAGE}<form method="post"><button>Go</button></form>`,
				"tokens",
			).problems,
		).toContainEqual(expect.stringMatching(/Forms must not post/));
	});

	it("rejects a 100vh html or body", () => {
		expect(
			validatePrototypeHtml(
				`${TOKENS_PAGE}<style>html, body { height: 100vh; }</style>`,
				"tokens",
			).problems,
		).toContainEqual(expect.stringMatching(/100vh/));
	});

	it("rejects a page with nothing to interact with", () => {
		expect(
			validatePrototypeHtml(
				"<html><body><p>Static</p></body></html>",
				"tokens",
			).problems,
		).toContainEqual(expect.stringMatching(/nothing to interact with/));
	});

	it("rejects a kit export the manifest does not have, in either access style", () => {
		const page = `${KIT_PAGE}<script>const { Modal, Button: B } = window.FabricKit; FabricKit.Sheet;</script>`;
		const problem = validatePrototypeHtml(page, "kit").problems.find((p) =>
			p.startsWith("FabricKit has no"),
		);
		expect(problem).toMatch(/^FabricKit has no Sheet, Modal;/);
	});

	it("rejects a plain HTML page in kit mode, so the repair rebuilds it with the kit", () => {
		const { ok, problems } = validatePrototypeHtml(TOKENS_PAGE, "kit");
		expect(ok).toBe(false);
		expect(problems).toContainEqual(
			expect.stringMatching(/^Build the page from FabricKit components/),
		);
		expect(problems).toContainEqual(
			expect.stringMatching(
				/^Mount the page with window\.ReactDOM\.createRoot/,
			),
		);
	});

	it("rejects a kit page that takes components but never mounts them", () => {
		const page = KIT_PAGE.replace(
			'window.ReactDOM.createRoot(document.getElementById("root")).render(h(App));',
			"",
		);
		expect(validatePrototypeHtml(page, "kit").problems).toEqual([
			'Mount the page with window.ReactDOM.createRoot(document.getElementById("root")).render(...).',
		]);
	});

	it("rejects modules and JSX in kit mode only", () => {
		const page = `${KIT_PAGE}<script type="module">import x from "y";</script>`;
		expect(validatePrototypeHtml(page, "kit").ok).toBe(false);
		expect(
			validatePrototypeHtml(
				`${TOKENS_PAGE}<script type="text/babel"></script>`,
				"tokens",
			).ok,
		).toBe(true);
	});
});

describe("validatePrototypeHtml self-navigation", () => {
	it.each([
		"<script>window.open('https://example.com')</script>",
		"<script>location = '/login'</script>",
		"<script>window.location = next</script>",
		"<script>document.location.href = '/signin'</script>",
		"<script>location.href = url</script>",
		"<script>location.assign('/x')</script>",
		"<script>window.location.replace(target)</script>",
		'<a href="#/x" target="_blank">x</a>',
		'<script>h("a", { href: "#/x", target: "_top" })</script>',
		"<script>h('a', { href: '#/x', target: 'preview' })</script>",
	])("rejects navigating away: %s", (markup) => {
		expect(
			validatePrototypeHtml(`${TOKENS_PAGE}${markup}`, "tokens").problems,
		).toContainEqual(expect.stringMatching(/Do not navigate away/));
	});

	it("rejects base64 decoding", () => {
		expect(
			validatePrototypeHtml(
				`${TOKENS_PAGE}<script>eval(atob("YWxlcnQoMSk="))</script>`,
				"tokens",
			).problems,
		).toContainEqual(expect.stringMatching(/atob/));
	});

	it("keeps hash routing working", () => {
		const page = `${TOKENS_PAGE}<a href="#/detail" target="_self">Open</a><script>
location.hash = "#/list";
window.location.hash = route;
location.href = "#/detail";
location.replace("#/list");
if (location.hash === "#/list") { render(); }
const ICONS = { check: '<path d="M20 6L9 17l-5-5"/>', target: '<circle cx="12" cy="12" r="9"/>' };
</script>`;
		expect(validatePrototypeHtml(page, "tokens")).toEqual({
			ok: true,
			problems: [],
		});
	});
});

describe("stripHabitualMeta", () => {
	it("drops charset and viewport tags but keeps any other meta for the checks", () => {
		const html =
			'<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="refresh" content="0"></head>';
		expect(stripHabitualMeta(html)).toBe(
			'<head><meta http-equiv="refresh" content="0"></head>',
		);
	});
});
