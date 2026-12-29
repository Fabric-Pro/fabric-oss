import { config } from "@repo/config";
import { SessionProvider } from "@saas/auth/components/SessionProvider";
import { sessionQueryKey } from "@saas/auth/lib/api";
import {
	loginPathReturningTo,
	RETURN_TO_HEADER,
} from "@saas/auth/lib/login-redirect";
import { getOrganizationList, getSession } from "@saas/auth/lib/server";
import { ActiveOrganizationProvider } from "@saas/organizations/components/ActiveOrganizationProvider";
import { organizationListQueryKey } from "@saas/organizations/lib/api";
import { AiUsageLimitQueryErrorListener } from "@saas/payments/lib/ai-usage-limit-query-error-listener";
import { ConfirmationAlertProvider } from "@saas/shared/components/ConfirmationAlertProvider";
import { ContrastPreferenceProvider } from "@saas/shared/components/ContrastPreferenceProvider";
import { ContrastPreferenceScript } from "@saas/shared/components/ContrastPreferenceScript";
import { CopilotFetchErrorInterceptor } from "@saas/shared/components/copilot/CopilotFetchErrorInterceptor";
import { EnglishMessages } from "@saas/shared/components/EnglishMessages";
import { measureCatalogRequestPhase } from "@saas/shared/lib/catalog-request-timing";
import { sessionContrastPreference } from "@saas/shared/lib/session-contrast-preference";
import { orpc } from "@shared/lib/orpc-query-utils";
import { getServerQueryClient } from "@shared/lib/server";
import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTimeZone } from "next-intl/server";
import type { PropsWithChildren } from "react";

export default async function SaaSLayout({ children }: PropsWithChildren) {
	const [locale, session] = await Promise.all([
		measureCatalogRequestPhase("saas_locale", getLocale),
		measureCatalogRequestPhase("saas_session", getSession),
	]);

	if (!session) {
		redirect(loginPathReturningTo((await headers()).get(RETURN_TO_HEADER)));
	}

	// High-contrast theme (Fizzy #1444): the account's choice, resolved and
	// painted before any app content (see sessionContrastPreference).
	const contrastPreference = sessionContrastPreference(session.user);

	const queryClient = getServerQueryClient();

	// Parallelize independent prefetch queries for better performance
	// See: async-parallel rule from Vercel React Best Practices
	const prefetchPromises: Promise<void>[] = [
		queryClient.prefetchQuery({
			queryKey: sessionQueryKey,
			queryFn: () => session,
		}),
	];

	if (config.organizations.enable) {
		prefetchPromises.push(
			queryClient.prefetchQuery({
				queryKey: organizationListQueryKey,
				queryFn: getOrganizationList,
			}),
		);
	}

	if (config.users.enableBilling) {
		const purchasesQueryOptions = orpc.payments.listPurchases.queryOptions({
			input: {},
		});
		prefetchPromises.push(
			queryClient.prefetchQuery(purchasesQueryOptions).catch((error) => {
				// Don't fail the layout. Drop the failed query from the cache
				// so dehydrate doesn't serialize it to the client (which
				// would surface as "dehydrated as pending ended up rejecting"
				// for any consumer that reads this query key).
				console.warn(
					"[SaaSLayout] Skipping purchases prefetch:",
					error,
				);
				queryClient.removeQueries({
					queryKey: purchasesQueryOptions.queryKey,
				});
			}),
		);
	}

	await measureCatalogRequestPhase("saas_prefetch", () =>
		Promise.all(prefetchPromises),
	);

	const content = (
		<>
			{/* First, so the class is on <html> before any app content parses. */}
			<ContrastPreferenceScript
				preference={contrastPreference}
				userId={session.user.id}
			/>
			<HydrationBoundary state={dehydrate(queryClient)}>
				<ContrastPreferenceProvider
					initialPreference={contrastPreference}
					userId={session.user.id}
				>
					<SessionProvider>
						<ActiveOrganizationProvider>
							<ConfirmationAlertProvider>
								<CopilotFetchErrorInterceptor />
								{/*
								 * Global AI-usage-limit toast listener — must
								 * sit inside NextIntlClientProvider because it
								 * calls useTranslations. Subscribes to
								 * QueryCache + MutationCache `error` events
								 * across every oRPC-mediated AI surface
								 */}
								<AiUsageLimitQueryErrorListener />
								{/*
								 * The persistent AI-usage-limit warning banner
								 * is mounted INSIDE `AppWrapper` (modules/saas/
								 * shared/components/AppWrapper.tsx) so it sits
								 * in the sidebar-offset content area instead of
								 * overlapping the fixed NavBar — keep the toast
								 * listener at the layout level (no offset
								 * needed) but the banner lives one layer in.
								 */}
								{children}
							</ConfirmationAlertProvider>
						</ActiveOrganizationProvider>
					</SessionProvider>
				</ContrastPreferenceProvider>
			</HydrationBoundary>
		</>
	);
	if (locale === "en" && config.i18n.defaultLocale === "en") {
		return (
			<EnglishMessages timeZone={await getTimeZone()}>
				{content}
			</EnglishMessages>
		);
	}
	// Other locales use the server's merged translations and fallback rules.
	const messages = await measureCatalogRequestPhase(
		"saas_messages",
		getMessages,
	);
	return (
		<NextIntlClientProvider locale={locale} messages={messages}>
			{content}
		</NextIntlClientProvider>
	);
}
