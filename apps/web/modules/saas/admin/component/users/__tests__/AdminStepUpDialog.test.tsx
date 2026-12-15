/**
 * The step-up dialog is presentation only: it collects a TOTP or backup code
 * and hands it to the caller. These tests pin exactly that seam — what gets
 * submitted, once, and what happens on cancel.
 */

vi.mock(
	"next-intl",
	async (original) => await original<typeof import("next-intl")>(),
);

import messages from "@repo/i18n/translations/en.json";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

import { AdminStepUpDialog } from "../AdminStepUpDialog";

beforeAll(() => {
	// input-otp probes elementFromPoint while positioning password-manager
	// badges; jsdom has no layout, so a no-op keeps the timer quiet.
	if (!document.elementFromPoint) {
		document.elementFromPoint = () => null;
	}
});

// input-otp schedules selection updates at 0, 10 and 50 ms that outlive
// unmount. Drain them while jsdom still owns window, including on cancel.
beforeEach(() => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
	try {
		cleanup();
		vi.runOnlyPendingTimers();
	} finally {
		vi.useRealTimers();
	}
});

function show({ open = true }: { open?: boolean } = {}) {
	const onSubmit = vi.fn();
	const onCancel = vi.fn();
	render(
		<NextIntlClientProvider locale="en" messages={messages}>
			<AdminStepUpDialog
				open={open}
				onSubmit={onSubmit}
				onCancel={onCancel}
			/>
		</NextIntlClientProvider>,
	);
	return { onSubmit, onCancel };
}

describe("AdminStepUpDialog", () => {
	it("renders the prompt and the TOTP input when open", () => {
		show();

		expect(
			screen.getByRole("dialog", {
				name: messages.admin.users.stepUp.title,
			}),
		).toBeInTheDocument();
		expect(
			screen.getByText(messages.admin.users.stepUp.prompt),
		).toBeInTheDocument();
		expect(
			screen.getByLabelText(messages.admin.users.stepUp.codeLabel),
		).toBeInTheDocument();
	});

	it("submits exactly once when the sixth TOTP digit is entered", async () => {
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		const { onSubmit } = show();

		await user.type(
			screen.getByLabelText(messages.admin.users.stepUp.codeLabel),
			"123456",
		);

		expect(onSubmit).toHaveBeenCalledTimes(1);
		expect(onSubmit).toHaveBeenCalledWith("123456");
	});

	it("does not submit an incomplete TOTP", async () => {
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		const { onSubmit } = show();

		await user.type(
			screen.getByLabelText(messages.admin.users.stepUp.codeLabel),
			"12345",
		);

		expect(onSubmit).not.toHaveBeenCalled();
	});

	it("switches to the backup-code input and submits the hyphenated code", async () => {
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		const { onSubmit } = show();

		await user.click(
			screen.getByRole("button", {
				name: messages.admin.users.stepUp.useBackupCode,
			}),
		);
		const backupInput = screen.getByLabelText(
			messages.admin.users.stepUp.backupCodeLabel,
		);
		await user.type(backupInput, "abcde-12345");
		await user.click(
			screen.getByRole("button", {
				name: messages.admin.users.stepUp.submit,
			}),
		);

		expect(onSubmit).toHaveBeenCalledTimes(1);
		expect(onSubmit).toHaveBeenCalledWith("abcde-12345");
	});

	it("cancels without submitting", async () => {
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		const { onSubmit, onCancel } = show();

		await user.click(
			screen.getByRole("button", {
				name: messages.admin.users.stepUp.cancel,
			}),
		);

		expect(onCancel).toHaveBeenCalledTimes(1);
		expect(onSubmit).not.toHaveBeenCalled();
	});

	it("renders nothing while closed", () => {
		show({ open: false });

		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	});
});
