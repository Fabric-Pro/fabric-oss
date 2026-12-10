/**
 * Checks a generated prototype page before it is saved (Fizzy #2611).
 *
 * The page renders in the strict sandbox with no network and no Fabric
 * runtime, so most of these would only break the page rather than leak
 * anything. They are checked anyway because a page that loads nothing, asks
 * for nothing and posts nothing is what the prototype promises its viewer, and
 * a failed check buys one repair call with the problems spelled out.
 *
 * A kit-mode page builds its UI with `React.createElement` inside a script, so
 * its markup may hold no `<button>` at all: interactivity and password inputs
 * are looked for in script props as well as in tags.
 */

import { PROTOTYPE_KIT_MANIFEST } from "@repo/utils/prototype-kit-manifest";

export type PrototypeMode = "kit" | "tokens";

/** Under Temporal's 2 MB payload limit with room for the activity envelope. */
export const MAX_PROTOTYPE_HTML_BYTES = 1.5 * 1024 * 1024;

export interface PrototypeValidation {
	ok: boolean;
	problems: string[];
}

const KIT_EXPORTS: ReadonlySet<string> = new Set(
	PROTOTYPE_KIT_MANIFEST.map((entry) => entry.name),
);

const FORBIDDEN_TAG =
	/<\s*(iframe|object|embed|base|link|meta|frame|frameset|portal)\b/gi;

const EXTERNAL_ATTRIBUTE =
	/\b(?:src|href|action|formaction|poster|srcset|xlink:href|data)\s*=\s*["']?\s*(?:https?:)?\/\//i;
const EXTERNAL_PROP =
	/\b(?:src|href|action|poster|srcSet)\s*:\s*["'`]\s*(?:https?:)?\/\//;
const EXTERNAL_CSS = /(?:url\(\s*["']?\s*(?:https?:)?\/\/|@import\b)/i;

const NETWORK_CALL =
	/(?:\bfetch\s*\(|\bnew\s+(?:XMLHttpRequest|WebSocket|EventSource)\s*\(|\.sendBeacon\s*\(|\bimportScripts\s*\()/;
const STORAGE_ACCESS =
	/(?:\b(?:localStorage|sessionStorage)\s*[.[]|\bindexedDB\s*\.|\bdocument\s*\.\s*cookie\b|\bcaches\s*\.\s*open\b)/;

/**
 * The sandbox blocks popups and top-level navigation, but a frame can still
 * navigate itself, so a page could swap itself for a look-alike sign-in page.
 * In-page hash routing (`location.hash = …`, `location.href = "#…"`) stays
 * allowed.
 */
const WINDOW_OPEN = /\bwindow\s*\.\s*open\s*\(/;
const LOCATION_ASSIGNMENT = /\blocation(?:\s*\.\s*href)?\s*=(?!=)(?!\s*["'`]#)/;
const LOCATION_NAVIGATION =
	/\blocation\s*\.\s*(?:assign|replace)\s*\((?!\s*["'`]#)/;
const BASE64_DECODE = /\batob\s*\(/;
// The object form is a `target` prop whose value is a window name ("_blank",
// "preview"); a `target` key holding markup, such as an icon's SVG, is not one.
const LINK_TARGET =
	/(?:<a\b[^>]*\btarget\s*=\s*(?!["']?_self\b)|\btarget\s*:\s*["'`](?!_self\b)[\w-]*["'`])/i;

const PASSWORD_INPUT =
	/(?:<input\b[^>]*\btype\s*=\s*["']?\s*password|\btype\s*:\s*["'`]password["'`])/i;
const POSTING_FORM = /<form\b[^>]*\b(?:action|method\s*=\s*["']?\s*post)/i;

const MODULE_OR_JSX_SCRIPT =
	/<script\b[^>]*\btype\s*=\s*["']?\s*(?:module|text\/babel|text\/jsx)/i;

const FULL_VIEWPORT_ROOT =
	/(?:^|[}\s,])(?:html|body)\b[^{}]*\{[^}]*\b(?:min-)?height\s*:\s*100vh/i;

const INTERACTIVE_MARKUP =
	/<(?:button|select|textarea|input|details|summary)\b|<a\b[^>]*\bhref\s*=|\bon(?:click|change|input|submit)\s*=/i;
const INTERACTIVE_SCRIPT =
	/\b(?:addEventListener\s*\(|onClick\b|onChange\b|onValueChange\b|onCheckedChange\b|onSubmit\b|createElement\(\s*["'](?:button|a|input|select|textarea)["']|href\s*:\s*["'`]#)/;

/** Harmless head tags models add by habit; the sandbox document sets its own. */
const HABITUAL_META =
	/<meta\b[^>]*\b(?:charset\s*=|name\s*=\s*["']?\s*viewport)[^>]*>/gi;

export function stripHabitualMeta(html: string): string {
	return html.replace(HABITUAL_META, "");
}

/** A kit page mounts its React tree; one that never does renders nothing. */
const REACT_MOUNT = /\bReactDOM\s*\.\s*(?:createRoot|render)\s*\(/;

function kitNamesUsed(html: string): Set<string> {
	const names = new Set<string>();
	for (const match of html.matchAll(
		/\bFabricKit\s*\.\s*([A-Za-z_$][\w$]*)/g,
	)) {
		names.add(match[1]);
	}
	for (const match of html.matchAll(
		/\{([^{}]*)\}\s*=\s*(?:window\s*\.\s*)?FabricKit\b/g,
	)) {
		for (const part of match[1].split(",")) {
			const name = part
				.split(":")[0]
				.replace(/\.\.\./, "")
				.trim();
			if (/^[A-Za-z_$][\w$]*$/.test(name)) {
				names.add(name);
			}
		}
	}
	return names;
}

export function validatePrototypeHtml(
	html: string,
	mode: PrototypeMode,
): PrototypeValidation {
	const problems: string[] = [];
	const trimmed = html.trim();
	if (!trimmed) {
		return { ok: false, problems: ["The page is empty."] };
	}

	if (Buffer.byteLength(html, "utf8") > MAX_PROTOTYPE_HTML_BYTES) {
		problems.push(
			"The page is over 1.5 MB. Use fewer screens and less sample data.",
		);
	}

	const forbidden = new Set(
		[...html.matchAll(FORBIDDEN_TAG)].map((match) =>
			match[1].toLowerCase(),
		),
	);
	if (forbidden.size > 0) {
		problems.push(
			`Remove every <${[...forbidden].join(">, <")}> tag; the page must be one self-contained document.`,
		);
	}

	if (
		EXTERNAL_ATTRIBUTE.test(html) ||
		EXTERNAL_PROP.test(html) ||
		EXTERNAL_CSS.test(html)
	) {
		problems.push(
			"Load nothing from a URL: no external src, href, url() or @import. Draw images with inline SVG or CSS.",
		);
	}
	if (NETWORK_CALL.test(html)) {
		problems.push(
			"Make no network calls (fetch, XMLHttpRequest, WebSocket, EventSource, sendBeacon); keep all data in memory.",
		);
	}
	if (STORAGE_ACCESS.test(html)) {
		problems.push(
			"Use no browser storage (localStorage, sessionStorage, indexedDB, cookies); keep state in memory.",
		);
	}
	if (
		WINDOW_OPEN.test(html) ||
		LOCATION_ASSIGNMENT.test(html) ||
		LOCATION_NAVIGATION.test(html) ||
		LINK_TARGET.test(html)
	) {
		problems.push(
			"Do not navigate away from the page: no window.open, no assigning location (only location.hash), no location.assign or replace, and no link target other than _self. Switch screens with hash routing.",
		);
	}
	if (BASE64_DECODE.test(html)) {
		problems.push(
			"Do not decode base64 with atob; write the page's data and markup as plain text.",
		);
	}
	if (PASSWORD_INPUT.test(html)) {
		problems.push("Remove every password input.");
	}
	if (POSTING_FORM.test(html)) {
		problems.push(
			"Forms must not post anywhere: no action or method=post; handle submit in script and prevent the default.",
		);
	}
	if (FULL_VIEWPORT_ROOT.test(html)) {
		problems.push(
			"Do not set a 100vh height on html or body; the page must grow to its content height.",
		);
	}
	if (!INTERACTIVE_MARKUP.test(html) && !INTERACTIVE_SCRIPT.test(html)) {
		problems.push(
			"The page has nothing to interact with; add at least one working control or navigation between screens.",
		);
	}

	if (mode === "kit") {
		if (MODULE_OR_JSX_SCRIPT.test(html)) {
			problems.push(
				'Use plain scripts with window.React.createElement: no type="module", no JSX and no imports.',
			);
		}
		const used = kitNamesUsed(html);
		if (used.size === 0) {
			problems.push(
				"Build the page from FabricKit components: take them from window.FabricKit (for example const { Button, Card } = window.FabricKit) and render them with window.React.createElement.",
			);
		}
		if (!REACT_MOUNT.test(html)) {
			problems.push(
				'Mount the page with window.ReactDOM.createRoot(document.getElementById("root")).render(...).',
			);
		}
		const unknown = [...used].filter((name) => !KIT_EXPORTS.has(name));
		if (unknown.length > 0) {
			problems.push(
				`FabricKit has no ${unknown.join(", ")}; use only: ${[...KIT_EXPORTS].join(", ")}.`,
			);
		}
	}

	return { ok: problems.length === 0, problems };
}
