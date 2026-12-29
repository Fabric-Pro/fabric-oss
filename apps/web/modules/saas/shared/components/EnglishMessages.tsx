"use client";

import messages from "@repo/i18n/translations/en.json";
import { NextIntlClientProvider } from "next-intl";
import type { PropsWithChildren } from "react";

// The catalog is static and shared by every signed-in page. Keep it in a
// cacheable chunk instead of serializing it in each server component payload.
export function EnglishMessages({
	timeZone,
	children,
}: PropsWithChildren<{ timeZone: string }>) {
	return (
		<NextIntlClientProvider
			locale="en"
			timeZone={timeZone}
			messages={messages}
		>
			{children}
		</NextIntlClientProvider>
	);
}
