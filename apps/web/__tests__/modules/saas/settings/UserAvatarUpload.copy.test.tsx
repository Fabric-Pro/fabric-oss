/**
 * The avatar uploader edits the user's own photo, not an organization logo,
 * so its buttons, hint, remove label and crop title use the avatar's copy in
 * every locale. Rendered with the real next-intl formatter and catalogues.
 */

import de from "@repo/i18n/translations/de.json";
import en from "@repo/i18n/translations/en.json";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

// vitest.setup.ts mocks next-intl globally; this test needs the real one.
vi.mock("next-intl", async () => vi.importActual("next-intl"));

const { mockUser } = vi.hoisted(() => ({
	mockUser: {
		current: {
			name: "Dev Example",
			email: "dev@example.com",
			image: null as string | null,
		},
	},
}));

vi.mock("@saas/auth/hooks/use-session", () => ({
	useSession: () => ({ user: mockUser.current, reloadSession: vi.fn() }),
}));

vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		users: {
			avatarUploadUrl: {
				mutationOptions: () => ({ mutationFn: vi.fn() }),
			},
		},
	},
}));

vi.mock("@repo/auth/client", () => ({
	authClient: { updateUser: vi.fn() },
}));

vi.mock("@saas/settings/components/CropImageDialog", () => ({
	CropImageDialog: ({ title }: { title: string }) => (
		<div data-testid="crop-dialog" data-title={title} />
	),
}));

import { UserAvatarUpload } from "@saas/settings/components/UserAvatarUpload";

function renderUpload(locale: "en" | "de" = "en") {
	return render(
		<QueryClientProvider client={new QueryClient()}>
			<NextIntlClientProvider
				locale={locale}
				messages={locale === "en" ? en : de}
				timeZone="UTC"
			>
				<UserAvatarUpload onSuccess={vi.fn()} onError={vi.fn()} />
			</NextIntlClientProvider>
		</QueryClientProvider>,
	);
}

describe("UserAvatarUpload — avatar copy", () => {
	beforeEach(() => {
		mockUser.current = {
			name: "Dev Example",
			email: "dev@example.com",
			image: null,
		};
	});

	it("offers to upload a photo, not a logo, when there is no avatar", () => {
		renderUpload();

		expect(
			screen.getByRole("button", { name: "Upload photo" }),
		).toBeInTheDocument();
		expect(screen.queryByText(/logo/i)).toBeNull();
		expect(
			screen.getByText(/Drag a file onto the picture/),
		).toBeInTheDocument();
	});

	it("offers to replace or remove the photo once there is one", () => {
		mockUser.current.image = "avatars/example.png";
		renderUpload();

		expect(
			screen.getByRole("button", { name: "Replace photo" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Remove avatar" }),
		).toBeInTheDocument();
		expect(screen.getByTestId("crop-dialog")).toHaveAttribute(
			"data-title",
			"Crop your photo",
		);
		expect(screen.queryByText(/logo/i)).toBeNull();
	});

	it("uses the German avatar copy, including the remove label and crop title", () => {
		mockUser.current.image = "avatars/example.png";
		renderUpload("de");

		expect(
			screen.getByRole("button", { name: "Foto ersetzen" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Avatar entfernen" }),
		).toBeInTheDocument();
		expect(screen.getByTestId("crop-dialog")).toHaveAttribute(
			"data-title",
			"Foto zuschneiden",
		);
		expect(screen.queryByText(/Logo/)).toBeNull();
	});
});
