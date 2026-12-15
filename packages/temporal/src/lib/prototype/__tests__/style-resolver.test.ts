import { describe, expect, it } from "vitest";
import {
	isUsableDesignTokens,
	PROTOTYPE_TOKEN_FIELDS,
	parseDesignDocTokens,
} from "../design-doc-tokens";
import {
	DEFAULT_PROTOTYPE_TOKENS,
	prototypeTokensCss,
	readPrototypeTokens,
	resolvePrototypeStyleFromSignals,
	styleOfExistingPage,
	withoutPrototypeTokens,
	withPrototypeTokens,
} from "../style-resolver";

const COMPLETE_DOC = `# Design System

## 3. Color Palette & Roles

### Primary

- **Ocean Blue** (\`#1D4ED8\`): primary actions
- **Deep Navy** (\`#1E3A8A\`): hover

### Accent Colors

- **Coral** (\`#F97316\`): highlights

### Semantic / Interactive Colors

- **Success** (\`#16A34A\`): confirmations
- **Warning** (\`#EAB308\`): warnings
- **Error** (\`rgb(220, 38, 38)\`): errors

### Neutral Scale

- **Body Text** (\`#111827\`): text
- **Muted Text** (\`#6B7280\`): captions

### Surface & Border Colors

- **Page Background** (\`#F9FAFB\`): page
- **Border Gray** (\`#E5E7EB\`): dividers

## 4. Typography Rules

### Font Families

- **Primary:** Inter, "Helvetica Neue", Arial, sans-serif
- **Monospace / Code:** TBD

## 5. Component Styling
`;

const HALF_TBD_DOC = `## 3. Color Palette & Roles

### Primary

- **Brand** (\`#0F766E\`): primary actions

### Accent Colors

- **<Color Name>** (\`<hex/rgb/token>\`): <usage role>

### Neutral Scale

- **Neutral** (\`TBD\`): TBD

## 4. Typography Rules

### Font Families

- **Primary:** TBD

### Hierarchy

| Role | Font | Size |
|---|---|---:|
| Body Text | Source Sans Pro, sans-serif | 16px |
`;

const TEMPLATE_ONLY_DOC = `## 3. Color Palette & Roles

### Primary

- **<Color Name>** (\`<hex/rgb/token>\`): <usage role>

## 4. Typography Rules

### Font Families

- **Primary:** <font name and fallback stack>
`;

describe("parseDesignDocTokens", () => {
	it("reads padded headings, functional colors and trimmed font stacks", () => {
		const palette =
			"## Colors\n###  \t Primary\n- **Brand** (rgb(10, 20, 30))";
		const fonts = "## Typography\n| Body Text |   `Open Sans`   |";
		expect(parseDesignDocTokens(`${palette}\n${fonts}`)).toEqual({
			primary: "rgb(10, 20, 30)",
			fontFamily: "Open Sans",
		});
		expect(
			parseDesignDocTokens(`${fonts}\n* **Primary**:   \`Inter\`  `),
		).toEqual({ fontFamily: "Inter" });
	});

	it("keeps the first complete bullet even when its nested color is invalid", () => {
		const palette =
			"## Colors\n### Primary\n- **Brand** (rgb(calc(1)) **Other** (#abc)";
		expect(parseDesignDocTokens(palette)).toEqual({});
		expect(
			parseDesignDocTokens(
				"## Colors\n### Primary\n- **Brand** (bad(x) **Other** (#abc)",
			),
		).toEqual({ primary: "#abc" });
	});

	it("handles line separators in padding but not inside a bullet name", () => {
		expect(
			parseDesignDocTokens(
				"## Colors\n###  \r Primary\n- **Bad\rName** (#def)\n- **Brand** (#abc)\n## Typography\n- **Primary:**  \r Inter",
			),
		).toEqual({ primary: "#abc", fontFamily: "Inter" });
	});

	it("skips an incomplete value and accepts a later function with its own close", () => {
		expect(
			parseDesignDocTokens(
				"## Colors\n### Primary\n- **Brand** (bad(x) **Other** (rgb(1, 2, 3))",
			),
		).toEqual({ primary: "rgb(1, 2, 3)" });
	});

	it.each([
		["heading", `## Colors\n### ${" ".repeat(80_000)}x\r!`],
		["color", `## Colors\n### Primary\n- **Brand${"** ((".repeat(52_000)}`],
		[
			"shared close",
			`## Colors\n### Primary\n- **Brand${"** ((".repeat(52_000)})!`,
		],
		[
			"primary font",
			`## Typography\n- **Primary:** ${" ".repeat(80_000)}x\r!`,
		],
		["body row", `## Typography\n| Body Text |${" ".repeat(80_000)}`],
	])("scans a malformed %s promptly", (_, markdown) => {
		const start = performance.now();
		expect(parseDesignDocTokens(markdown)).toEqual({});
		expect(performance.now() - start).toBeLessThan(1_000);
	});

	it("reads every role a complete document names", () => {
		expect(parseDesignDocTokens(COMPLETE_DOC)).toEqual({
			primary: "#1D4ED8",
			accent: "#F97316",
			success: "#16A34A",
			destructive: "rgb(220, 38, 38)",
			foreground: "#111827",
			mutedForeground: "#6B7280",
			background: "#F9FAFB",
			border: "#E5E7EB",
			fontFamily: 'Inter, "Helvetica Neue", Arial, sans-serif',
		});
	});

	it("skips TBD and template placeholders, and falls back to the body-text row for the font", () => {
		const tokens = parseDesignDocTokens(HALF_TBD_DOC);
		expect(tokens).toEqual({
			primary: "#0F766E",
			fontFamily: "Source Sans Pro, sans-serif",
		});
		expect(isUsableDesignTokens(tokens)).toBe(true);
	});

	it("finds nothing in an unfilled template", () => {
		const tokens = parseDesignDocTokens(TEMPLATE_ONLY_DOC);
		expect(tokens).toEqual({});
		expect(isUsableDesignTokens(tokens)).toBe(false);
	});

	it("refuses values that could break out of a CSS declaration", () => {
		const doc = `## Color Palette

### Primary

- **Evil** (\`rgb(1;}body{display:none\`): x
- **Fine** (\`#123456\`): y

## Typography

### Font Families

- **Primary:** Inter;}body{display:none
`;
		expect(parseDesignDocTokens(doc)).toEqual({ primary: "#123456" });
	});
});

describe("parseDesignDocTokens font stacks", () => {
	it("refuses a font stack with an unbalanced quote", () => {
		const doc = (stack: string) =>
			`## Typography Rules\n\n### Font Families\n\n- **Primary:** ${stack}\n`;
		expect(parseDesignDocTokens(doc('"Inter, sans-serif')).fontFamily).toBe(
			undefined,
		);
		expect(parseDesignDocTokens(doc("Inter', serif")).fontFamily).toBe(
			undefined,
		);
		expect(
			parseDesignDocTokens(
				doc("\"Helvetica Neue\", 'Segoe UI', sans-serif"),
			).fontFamily,
		).toBe("\"Helvetica Neue\", 'Segoe UI', sans-serif");
	});
});

describe("resolvePrototypeStyleFromSignals", () => {
	it("uses the Fabric kit's own theme when the project is built on it", () => {
		const style = resolvePrototypeStyleFromSignals({
			usesFabricUiKit: true,
			designDoc: { markdown: COMPLETE_DOC },
			designDocPresence: "exists",
			repoIndexed: true,
		});
		expect(style).toMatchObject({
			source: "fabric-kit",
			tokens: null,
			defaultedFields: [],
		});
	});

	it("takes the design system when it names a primary colour and font", () => {
		const style = resolvePrototypeStyleFromSignals({
			usesFabricUiKit: false,
			designDoc: { markdown: COMPLETE_DOC },
			designDocPresence: "exists",
			repoIndexed: true,
		});
		expect(style.source).toBe("design-system");
		expect(style.tokens?.primary).toBe("#1D4ED8");
		expect(style.defaultedFields).toEqual(["muted"]);
		expect(style.tokens?.muted).toBe(DEFAULT_PROTOTYPE_TOKENS.muted);
	});

	it("lists what a half-filled document left to the defaults", () => {
		const style = resolvePrototypeStyleFromSignals({
			usesFabricUiKit: false,
			designDoc: { markdown: HALF_TBD_DOC },
			designDocPresence: "exists",
			repoIndexed: false,
		});
		expect(style.source).toBe("design-system");
		expect(style.defaultedFields).toEqual(
			PROTOTYPE_TOKEN_FIELDS.filter(
				(field) => field !== "primary" && field !== "fontFamily",
			),
		);
	});

	it("falls back to the default when the document is not usable yet", () => {
		const style = resolvePrototypeStyleFromSignals({
			usesFabricUiKit: false,
			designDoc: { markdown: TEMPLATE_ONLY_DOC },
			designDocPresence: "exists",
			repoIndexed: true,
		});
		expect(style.source).toBe("default");
		expect(style.reason).toBe(
			"The design document has no concrete primary colour and font; regenerate it to use the project's style",
		);
		expect(style.tokens).toEqual(DEFAULT_PROTOTYPE_TOKENS);
		expect(style.designDocumentNeeded).toBe(false);
	});

	it("never generates a second document over one that exists without content", () => {
		const style = resolvePrototypeStyleFromSignals({
			usesFabricUiKit: false,
			designDoc: null,
			designDocPresence: "exists",
			repoIndexed: true,
		});
		expect(style.reason).toMatch(/regenerate it/);
		expect(style.designDocumentNeeded).toBe(false);
	});

	it("waits for a design document that is generating instead of starting another", () => {
		const style = resolvePrototypeStyleFromSignals({
			usesFabricUiKit: false,
			designDoc: { markdown: TEMPLATE_ONLY_DOC },
			designDocPresence: "generating",
			repoIndexed: true,
		});
		expect(style.source).toBe("default");
		expect(style.reason).toBe(
			"A design document is being generated; try again in a few minutes",
		);
		expect(style.designDocumentNeeded).toBe(false);
	});

	it("still uses the previous content of a document that is being regenerated", () => {
		const style = resolvePrototypeStyleFromSignals({
			usesFabricUiKit: false,
			designDoc: { markdown: COMPLETE_DOC },
			designDocPresence: "generating",
			repoIndexed: true,
		});
		expect(style.source).toBe("design-system");
	});

	it("says the design document is not generated yet for an indexed repository without one", () => {
		const style = resolvePrototypeStyleFromSignals({
			usesFabricUiKit: false,
			designDoc: null,
			designDocPresence: "none",
			repoIndexed: true,
		});
		expect(style.source).toBe("default");
		expect(style.reason).toBe("Design document not generated yet");
		expect(style.designDocumentNeeded).toBe(true);
		expect(style.defaultedFields).toEqual([...PROTOTYPE_TOKEN_FIELDS]);
	});

	it("says no repository is connected otherwise", () => {
		const style = resolvePrototypeStyleFromSignals({
			usesFabricUiKit: false,
			designDoc: null,
			designDocPresence: "none",
			repoIndexed: false,
		});
		expect(style.reason).toBe("No repository is connected to this project");
	});
});

describe("prototype token stylesheet", () => {
	it("overrides the kit's theme variables with readable foregrounds", () => {
		const css = prototypeTokensCss({
			...DEFAULT_PROTOTYPE_TOKENS,
			primary: "#FDE047",
		});
		expect(css).toContain("--primary:#FDE047");
		expect(css).toContain("--primary-foreground:#111827");
		expect(css).toContain(
			`--font-sans:${DEFAULT_PROTOTYPE_TOKENS.fontFamily}`,
		);
		expect(prototypeTokensCss(DEFAULT_PROTOTYPE_TOKENS)).toContain(
			"--primary-foreground:#ffffff",
		);
	});

	it("inserts after the first complete mixed-case head and preserves the suffix", () => {
		const style = withPrototypeTokens("", DEFAULT_PROTOTYPE_TOKENS);
		const prefix = '<header></header><HeAd\nlang="en">';
		const suffix = "<head><head ";
		expect(
			withPrototypeTokens(prefix + suffix, DEFAULT_PROTOTYPE_TOKENS),
		).toBe(prefix + style + suffix);
		expect(withPrototypeTokens("<head ", DEFAULT_PROTOTYPE_TOKENS)).toBe(
			`${style}<head `,
		);
	});

	it("scans unfinished head tags promptly", () => {
		const html = `<html>${"<head ".repeat(46_000)}`;
		const start = performance.now();
		expect(withPrototypeTokens(html, DEFAULT_PROTOTYPE_TOKENS)).toBe(
			withPrototypeTokens("", DEFAULT_PROTOTYPE_TOKENS) + html,
		);
		expect(performance.now() - start).toBeLessThan(1_000);
	});

	it("goes inside the page's head, or first when there is none", () => {
		const withHead = withPrototypeTokens(
			'<html><head lang="en"><title>x</title></head><body></body></html>',
			DEFAULT_PROTOTYPE_TOKENS,
		);
		expect(withHead).toMatch(
			/^<html><head lang="en"><style data-prototype-tokens>:root\{/,
		);
		expect(
			withPrototypeTokens("<div></div>", DEFAULT_PROTOTYPE_TOKENS),
		).toMatch(/^<style data-prototype-tokens>/);
		expect(
			withPrototypeTokens(
				'<header class="top"><h1>x</h1></header>',
				DEFAULT_PROTOTYPE_TOKENS,
			),
		).toMatch(
			/^<style data-prototype-tokens>.*<\/style><header class="top">/,
		);
	});
});

describe("reading a saved page's style back", () => {
	const TOKENS = {
		...DEFAULT_PROTOTYPE_TOKENS,
		primary: "#0F766E",
		fontFamily: '"Inter Display", Inter, sans-serif',
	};
	const PAGE = "<html><head><title>x</title></head><body>hi</body></html>";

	it("reads back exactly the tokens the page was saved with", () => {
		expect(readPrototypeTokens(withPrototypeTokens(PAGE, TOKENS))).toEqual(
			TOKENS,
		);
	});

	it("reads nothing from a page without overrides, or with one changed by hand", () => {
		expect(readPrototypeTokens(PAGE)).toBeNull();
		expect(
			readPrototypeTokens(
				withPrototypeTokens(PAGE, TOKENS).replace("--success:", "--x:"),
			),
		).toBeNull();
	});

	it("removes every override block and nothing else", () => {
		const twice = withPrototypeTokens(
			withPrototypeTokens(PAGE, TOKENS),
			DEFAULT_PROTOTYPE_TOKENS,
		);
		expect(withoutPrototypeTokens(twice)).toBe(PAGE);
		expect(withoutPrototypeTokens(PAGE)).toBe(PAGE);
	});

	it("keeps an edited page's source and tokens, and never asks for a design document", () => {
		expect(
			styleOfExistingPage({
				source: "design-system",
				html: withPrototypeTokens(PAGE, TOKENS),
			}),
		).toMatchObject({
			source: "design-system",
			tokens: TOKENS,
			designDocumentNeeded: false,
		});
		expect(
			styleOfExistingPage({ source: "fabric-kit", html: PAGE }),
		).toMatchObject({ source: "fabric-kit", tokens: null });
		expect(
			styleOfExistingPage({ source: "default", html: PAGE }).tokens,
		).toEqual(DEFAULT_PROTOTYPE_TOKENS);
	});
});
