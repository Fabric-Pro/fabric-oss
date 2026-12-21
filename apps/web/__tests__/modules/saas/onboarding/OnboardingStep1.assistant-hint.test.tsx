/**
 * The onboarding step tells a new user where the AI assistant lives before
 * they reach the app. The wizard renders outside `FabricAgentLauncherProvider`,
 * so the hint is text, not a button: it names the sidebar "Ask Fabric" button
 * and shows the launcher's own shortcut label, which must stay in step with
 * the launcher ("⌘J" on macOS, "Ctrl+J" elsewhere).
 *
 * Rendered with the real next-intl formatter and catalogues, because the hint
 * is a rich message (`<kbd>`) and the German copy must carry both placeholders.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import de from "@repo/i18n/translations/de.json";
import en from "@repo/i18n/translations/en.json";
import { render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// vitest.setup.ts mocks next-intl globally; this test needs the real one.
vi.mock("next-intl", async () => vi.importActual("next-intl"));

const { mockWorkspace } = vi.hoisted(() => ({
	mockWorkspace: { current: undefined as { name: string } | undefined },
}));

vi.mock("@saas/auth/hooks/use-session", () => ({
	useSession: () => ({
		user: { name: "Dev Example", email: "dev@example.com" },
	}),
}));

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useAccountOrganization: () => mockWorkspace.current,
}));

vi.mock("@saas/settings/components/UserAvatarUpload", () => ({
	UserAvatarUpload: () => null,
}));

vi.mock("@repo/auth/client", () => ({
	authClient: { updateUser: vi.fn() },
}));

import { OnboardingStep1 } from "@saas/onboarding/components/OnboardingStep1";

// jsdom defines `platform` as a getter on Navigator.prototype, so spy on the
// getter; `vi.restoreAllMocks()` then puts the prototype getter back.
function setPlatform(value: string) {
	vi.spyOn(window.navigator, "platform", "get").mockReturnValue(value);
}

function step(locale: "en" | "de" = "en") {
	return (
		<NextIntlClientProvider
			locale={locale}
			messages={locale === "en" ? en : de}
			timeZone="UTC"
		>
			<OnboardingStep1 onCompleted={() => undefined} />
		</NextIntlClientProvider>
	);
}

function renderStep(locale: "en" | "de" = "en") {
	return render(step(locale));
}

const repoRoot = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../../../../../..",
);

/** The paragraph's own text holds the button name; the shortcut is in its `<kbd>`. */
function getHint() {
	return screen.getByText(/Ask Fabric/);
}

describe("OnboardingStep1 — AI assistant hint", () => {
	beforeEach(() => {
		mockWorkspace.current = { name: "Example Org" };
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("names the Ask Fabric button and shows the macOS shortcut in a <kbd>", async () => {
		setPlatform("MacIntel");
		renderStep();

		const hint = getHint();
		expect(hint.textContent).toContain("AI assistant");
		await waitFor(() =>
			expect(hint.querySelector("kbd")?.textContent).toBe("⌘J"),
		);
	});

	it("shows Ctrl+J on other platforms", async () => {
		setPlatform("Win32");
		renderStep();

		const hint = getHint();
		await waitFor(() =>
			expect(hint.querySelector("kbd")?.textContent).toBe("Ctrl+J"),
		);
	});

	it("still shows the hint while the workspace has not loaded", () => {
		mockWorkspace.current = undefined;
		renderStep();

		expect(screen.queryByText(/is ready/)).toBeNull();
		expect(getHint().querySelector("kbd")).not.toBeNull();
	});

	it("renders the German copy with the button name and the shortcut", async () => {
		setPlatform("Win32");
		renderStep("de");

		const hint = getHint();
		expect(hint.textContent).toContain("Seitenleiste");
		await waitFor(() =>
			expect(hint.querySelector("kbd")?.textContent).toBe("Ctrl+J"),
		);
	});

	// The server cannot know the client's platform, so a macOS client's first
	// render must match the server's neutral label or React throws hydration
	// error #418.
	it("server-renders the neutral shortcut even on macOS", () => {
		setPlatform("MacIntel");
		const html = renderToStaticMarkup(step());

		expect(html).toContain("<kbd");
		expect(html).toContain("Ctrl+J");
		expect(html).not.toContain("⌘J");
	});

	// The hint names the sidebar button in prose, and NavBar hardcodes that
	// label. A rename there would strand the hint with no other test failing.
	it("names the label the sidebar button actually shows", () => {
		const navSource = readFileSync(
			path.resolve(
				repoRoot,
				"apps/web/modules/saas/shared/components/NavBar.tsx",
			),
			"utf8",
		);

		expect(navSource).toContain('Ask Fabric{" "}');
		expect(en.onboarding.account.assistantHint).toContain("Ask Fabric");
		expect(de.onboarding.account.assistantHint).toContain("Ask Fabric");
	});

	// The launcher module is large and the step needs only the label, so it
	// imports the small hook module and keeps the launcher out of the
	// /onboarding bundle.
	it("takes the shortcut label from the hook module, not the launcher", () => {
		const stepSource = readFileSync(
			path.resolve(
				repoRoot,
				"apps/web/modules/saas/onboarding/components/OnboardingStep1.tsx",
			),
			"utf8",
		);

		expect(stepSource).toContain('from "@saas/agents/lib/shortcut-label"');
		expect(stepSource).not.toContain("FabricAgentLauncher");
	});

	// Below `md` the sidebar shows no "Ask Fabric" label and a phone has no
	// keyboard, so the hint follows the labelled button's own breakpoint.
	it("is hidden on small screens, where the labelled button is not shown", () => {
		renderStep();

		expect(getHint()).toHaveClass("hidden", "md:block");
	});

	it("comes before the form in reading order", () => {
		renderStep();

		const nameInput = screen.getByRole("textbox");
		expect(
			getHint().compareDocumentPosition(nameInput) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
	});
});
