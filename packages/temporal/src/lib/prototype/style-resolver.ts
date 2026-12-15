/**
 * Decides where a prototype's look comes from (Fizzy #2611). Pure, so the
 * activity that gathers the signals stays a thin read.
 *
 * - `fabric-kit`: the project is built on Fabric's own UI kit, so the kit's
 *   theme already is the product's look.
 * - `design-system`: the project's generated design document names a concrete
 *   primary colour and font; anything else it leaves open is defaulted and
 *   listed in `defaultedFields`.
 * - `default`: neither, so a neutral style that says it is not the product's.
 *
 * Tokens land on the kit's own CSS variables (see `prototypeTokensCss`), so the
 * kit components a prototype renders take the resolved look without the model
 * having to copy hex values.
 */

import type { PrototypeStyleSource } from "@repo/utils/frame-surfaces";
import {
	isUsableDesignTokens,
	PROTOTYPE_TOKEN_FIELDS,
	type PrototypeTokenField,
	type PrototypeTokens,
	parseDesignDocTokens,
} from "./design-doc-tokens";

export interface PrototypeStyleSignals {
	usesFabricUiKit: boolean;
	/** The latest DESIGN_SYSTEM document with content to read. */
	designDoc: { markdown: string } | null;
	/** Any active DESIGN_SYSTEM document at all, and whether one is generating. */
	designDocPresence: "none" | "generating" | "exists";
	repoIndexed: boolean;
}

export interface ResolvedPrototypeStyle {
	source: PrototypeStyleSource;
	reason: string;
	/** Null for `fabric-kit`: the kit's own theme applies unchanged. */
	tokens: PrototypeTokens | null;
	defaultedFields: PrototypeTokenField[];
	/**
	 * The project's repository is indexed and it has no design document at
	 * all, so a run generates one from the code before it builds the page.
	 * Never for `fabric-kit`, nor when a document exists or is generating.
	 */
	designDocumentNeeded: boolean;
}

export const DEFAULT_PROTOTYPE_TOKENS: PrototypeTokens = {
	primary: "#52606d",
	accent: "#f1f3f5",
	background: "#ffffff",
	foreground: "#1f2933",
	muted: "#f1f3f5",
	mutedForeground: "#6b7280",
	border: "#e4e7eb",
	destructive: "#c0392b",
	success: "#2f855a",
	fontFamily:
		'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
};

function defaultStyle(
	reason: string,
	designDocumentNeeded: boolean,
): ResolvedPrototypeStyle {
	return {
		source: "default",
		reason,
		tokens: DEFAULT_PROTOTYPE_TOKENS,
		defaultedFields: [...PROTOTYPE_TOKEN_FIELDS],
		designDocumentNeeded,
	};
}

export function resolvePrototypeStyleFromSignals(
	signals: PrototypeStyleSignals,
): ResolvedPrototypeStyle {
	if (signals.usesFabricUiKit) {
		return {
			source: "fabric-kit",
			reason: "The project is built on the Fabric UI kit",
			tokens: null,
			defaultedFields: [],
			designDocumentNeeded: false,
		};
	}

	if (signals.designDoc) {
		const parsed = parseDesignDocTokens(signals.designDoc.markdown);
		if (isUsableDesignTokens(parsed)) {
			const defaultedFields = PROTOTYPE_TOKEN_FIELDS.filter(
				(field) => parsed[field] === undefined,
			);
			return {
				source: "design-system",
				reason: "Style taken from the project's design system document",
				tokens: { ...DEFAULT_PROTOTYPE_TOKENS, ...parsed },
				defaultedFields,
				designDocumentNeeded: false,
			};
		}
	}

	if (signals.designDocPresence === "generating") {
		return defaultStyle(
			"A design document is being generated; try again in a few minutes",
			false,
		);
	}
	if (signals.designDoc || signals.designDocPresence === "exists") {
		return defaultStyle(
			"The design document has no concrete primary colour and font; regenerate it to use the project's style",
			false,
		);
	}

	if (signals.repoIndexed) {
		return defaultStyle("Design document not generated yet", true);
	}
	return defaultStyle("No repository is connected to this project", false);
}

function hexLuminance(hex: string): number | null {
	const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex);
	if (!match) {
		return null;
	}
	const digits =
		match[1].length === 3
			? match[1]
					.split("")
					.map((digit) => digit + digit)
					.join("")
			: match[1];
	const [r, g, b] = [0, 2, 4].map((offset) => {
		const channel =
			Number.parseInt(digits.slice(offset, offset + 2), 16) / 255;
		return channel <= 0.03928
			? channel / 12.92
			: ((channel + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Dark text on light fills, white on dark ones; white when the value is not a hex colour. */
function readableOn(color: string): string {
	const luminance = hexLuminance(color);
	return luminance !== null && luminance > 0.45 ? "#111827" : "#ffffff";
}

/**
 * The resolved tokens as overrides of the kit's theme variables. Unlayered, so
 * they win over the kit's `@layer theme` values whatever order the two
 * stylesheets load in.
 */
export function prototypeTokensCss(tokens: PrototypeTokens): string {
	const declarations: [string, string][] = [
		["--primary", tokens.primary],
		["--primary-foreground", readableOn(tokens.primary)],
		["--primary-hover", tokens.primary],
		["--primary-active", tokens.primary],
		["--ring", tokens.primary],
		["--background", tokens.background],
		["--foreground", tokens.foreground],
		["--card", tokens.background],
		["--card-foreground", tokens.foreground],
		["--popover", tokens.background],
		["--popover-foreground", tokens.foreground],
		["--secondary", tokens.muted],
		["--secondary-foreground", tokens.foreground],
		["--muted", tokens.muted],
		["--muted-foreground", tokens.mutedForeground],
		["--accent", tokens.accent],
		["--accent-foreground", tokens.foreground],
		["--border", tokens.border],
		["--input", tokens.border],
		["--destructive", tokens.destructive],
		["--destructive-foreground", readableOn(tokens.destructive)],
		["--success", tokens.success],
		["--success-foreground", readableOn(tokens.success)],
		["--font-sans", tokens.fontFamily],
	];
	const body = declarations
		.map(([name, value]) => `${name}:${value}`)
		.join(";");
	return `:root{${body}}body{font-family:var(--font-sans);background:var(--background);color:var(--foreground)}`;
}

const TOKENS_STYLE_OPEN = "<style data-prototype-tokens>";
const STYLE_CLOSE = "</style>";

/** Prepends the token overrides to a generated page, inside its `<head>` when it has one. */
export function withPrototypeTokens(
	html: string,
	tokens: PrototypeTokens,
): string {
	const style = `${TOKENS_STYLE_OPEN}${prototypeTokensCss(tokens)}${STYLE_CLOSE}`;
	// The first eligible opener owns the next ">", even in malformed HTML.
	const head = /<head(?=[\s>])/i.exec(html);
	const close = head ? html.indexOf(">", head.index + head[0].length) : -1;
	if (close !== -1) {
		const at = close + 1;
		return `${html.slice(0, at)}${style}${html.slice(at)}`;
	}
	return `${style}${html}`;
}

/** The token overrides' stylesheet in a page, located without a backtracking regex. */
function findTokensStyle(
	html: string,
	from = 0,
): { start: number; end: number; css: string } | null {
	const start = html.indexOf(TOKENS_STYLE_OPEN, from);
	if (start === -1) {
		return null;
	}
	const cssStart = start + TOKENS_STYLE_OPEN.length;
	const close = html.indexOf(STYLE_CLOSE, cssStart);
	if (close === -1) {
		return null;
	}
	return {
		start,
		end: close + STYLE_CLOSE.length,
		css: html.slice(cssStart, close),
	};
}

/**
 * A page without the token overrides `withPrototypeTokens` put in, so a model
 * editing it never sees, copies or changes them; the save puts them back.
 */
export function withoutPrototypeTokens(html: string): string {
	let out = "";
	let kept = 0;
	for (
		let found = findTokensStyle(html);
		found;
		found = findTokensStyle(html, kept)
	) {
		out += html.slice(kept, found.start);
		kept = found.end;
	}
	return out + html.slice(kept);
}

const TOKEN_VARIABLES: Record<PrototypeTokenField, string> = {
	primary: "--primary",
	accent: "--accent",
	background: "--background",
	foreground: "--foreground",
	muted: "--muted",
	mutedForeground: "--muted-foreground",
	border: "--border",
	destructive: "--destructive",
	success: "--success",
	fontFamily: "--font-sans",
};

/**
 * The tokens a saved page was styled with, read back from the overrides
 * `prototypeTokensCss` wrote into it. Null when the page has none, or when
 * any token is missing (the page was changed by hand).
 */
export function readPrototypeTokens(html: string): PrototypeTokens | null {
	const found = findTokensStyle(html);
	const root = found ? /:root\{([^}]*)\}/.exec(found.css) : null;
	if (!root) {
		return null;
	}
	const declared = new Map<string, string>();
	for (const declaration of root[1].split(";")) {
		const colon = declaration.indexOf(":");
		if (colon > 0) {
			declared.set(
				declaration.slice(0, colon).trim(),
				declaration.slice(colon + 1).trim(),
			);
		}
	}
	const tokens: Partial<PrototypeTokens> = {};
	for (const field of PROTOTYPE_TOKEN_FIELDS) {
		const value = declared.get(TOKEN_VARIABLES[field]);
		if (!value) {
			return null;
		}
		tokens[field] = value;
	}
	return tokens as PrototypeTokens;
}

const KEPT_STYLE_REASON = "Kept from the current version of the page";

/**
 * The style a page already has, for a new version that edits it: the source
 * its disclaimer names and the tokens it was saved with, so the checks, the
 * prompt and the save all agree with the page being changed. A page whose
 * tokens cannot be read back takes the default ones.
 */
export function styleOfExistingPage(input: {
	source: PrototypeStyleSource | undefined;
	html: string;
}): ResolvedPrototypeStyle {
	const tokens = readPrototypeTokens(input.html);
	const source = input.source ?? (tokens ? "default" : "fabric-kit");
	return {
		source,
		reason: KEPT_STYLE_REASON,
		tokens:
			source === "fabric-kit"
				? null
				: (tokens ?? DEFAULT_PROTOTYPE_TOKENS),
		defaultedFields: [],
		designDocumentNeeded: false,
	};
}
