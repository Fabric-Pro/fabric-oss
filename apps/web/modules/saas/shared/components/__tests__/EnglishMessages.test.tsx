import { render, screen } from "@testing-library/react";
import { useLocale, useTimeZone, useTranslations } from "next-intl";
import { expect, it, vi } from "vitest";
import { EnglishMessages } from "../EnglishMessages";

vi.unmock("next-intl");
function Page() {
	const t = useTranslations("settings.menu");
	return (
		<p>
			{useLocale()} · {useTimeZone()} · {t("connections")}
		</p>
	);
}
it("provides the same English strings and server timezone to the signed-in app", () => {
	render(
		<EnglishMessages timeZone="America/Phoenix">
			<Page />
		</EnglishMessages>,
	);
	expect(
		screen.getByText("en · America/Phoenix · Connections"),
	).toBeInTheDocument();
});
