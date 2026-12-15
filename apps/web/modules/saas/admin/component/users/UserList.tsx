"use client";

import { authClient } from "@repo/auth/client";
import { useConfirmationAlert } from "@saas/shared/components/ConfirmationAlertProvider";
import { Pagination } from "@saas/shared/components/Pagination";
import { Spinner } from "@shared/components/Spinner";
import { UserAvatar } from "@shared/components/UserAvatar";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import {
	flexRender,
	getCoreRowModel,
	getPaginationRowModel,
	useReactTable,
} from "@tanstack/react-table";
import { Button } from "@ui/components/button";
import { Card } from "@ui/components/card";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@ui/components/dropdown-menu";
import { Input } from "@ui/components/input";
import { Table, TableBody, TableCell, TableRow } from "@ui/components/table";
import {
	MoreVerticalIcon,
	Repeat1Icon,
	ShieldCheckIcon,
	ShieldXIcon,
	SquareUserRoundIcon,
	TrashIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { parseAsInteger, parseAsString, useQueryState } from "nuqs";
import { useEffect, useMemo, useRef } from "react";
import { toast } from "sonner";
import { useDebounceValue } from "usehooks-ts";
import { EmailVerified } from "../EmailVerified";
import { AdminStepUpDialog } from "./AdminStepUpDialog";
import { type AdminStepUpDeps, withAdminStepUpRetry } from "./admin-step-up";
import { useAdminStepUpPrompt } from "./use-admin-step-up-prompt";

const ITEMS_PER_PAGE = 10;

export function UserList() {
	const t = useTranslations();
	const queryClient = useQueryClient();
	const { confirm } = useConfirmationAlert();
	const [currentPage, setCurrentPage] = useQueryState(
		"currentPage",
		parseAsInteger.withDefault(1),
	);
	const [searchTerm, setSearchTerm] = useQueryState(
		"query",
		parseAsString.withDefault(""),
	);
	const [debouncedSearchTerm] = useDebounceValue(searchTerm, 300);

	const { data, isLoading, refetch } = useQuery(
		orpc.admin.users.list.queryOptions({
			input: {
				query: debouncedSearchTerm.trim() || undefined,
				limit: ITEMS_PER_PAGE,
				offset: (Math.max(1, currentPage) - 1) * ITEMS_PER_PAGE,
			},
		}),
	);

	// Tier-1 admin step-up (enforce mode only; inert while the server
	// observes): collect the current two-factor code in a dialog, verify it
	// through the existing two-factor client, and retry the action once.
	// Backup codes (hyphenated) take the same verify route the settings
	// two-factor block uses. An unenrolled admin is routed to enrolment
	// instead. See ./admin-step-up.ts and ./AdminStepUpDialog.tsx.
	const stepUpPrompt = useAdminStepUpPrompt();

	const adminStepUpDeps: AdminStepUpDeps = {
		promptForCode: stepUpPrompt.requestCode,
		verifyCode: async (code: string) =>
			code.includes("-")
				? authClient.twoFactor.verifyBackupCode({
						code,
						disableSession: true,
					})
				: authClient.twoFactor.verifyTotp({ code }),
		onTwoFactorRequired: () => {
			toast.error(t("admin.users.stepUp.twoFactorRequired"));
			window.location.href = new URL(
				"/app/settings/security",
				window.location.origin,
			).toString();
		},
	};

	const previousSearchTerm = useRef(debouncedSearchTerm);
	useEffect(() => {
		if (previousSearchTerm.current !== debouncedSearchTerm) {
			previousSearchTerm.current = debouncedSearchTerm;
			void setCurrentPage(1);
		}
	}, [debouncedSearchTerm, setCurrentPage]);

	useEffect(() => {
		if (currentPage < 1) {
			void setCurrentPage(1, { history: "replace" });
		} else if (data && data.total > 0) {
			const lastPage = Math.ceil(data.total / ITEMS_PER_PAGE);
			if (currentPage > lastPage) {
				void setCurrentPage(lastPage, { history: "replace" });
			}
		}
	}, [currentPage, data?.total, setCurrentPage]);

	const impersonateUser = async (
		userId: string,
		{ name }: { name: string },
	) => {
		const toastId = toast.loading(
			t("admin.users.impersonation.impersonating", {
				name,
			}),
		);

		const { error } = await withAdminStepUpRetry(
			() => authClient.admin.impersonateUser({ userId }),
			adminStepUpDeps,
		);
		toast.dismiss(toastId);
		if (error) {
			toast.error(error.message);
			return;
		}
		await refetch();
		window.location.href = new URL(
			"/app",
			window.location.origin,
		).toString();
	};

	const deleteUser = async (id: string) => {
		toast.promise(
			async () => {
				const { error } = await withAdminStepUpRetry(
					() => authClient.admin.removeUser({ userId: id }),
					adminStepUpDeps,
				);

				if (error) {
					throw error;
				}
			},
			{
				loading: t("admin.users.deleteUser.deleting"),
				success: () => {
					return t("admin.users.deleteUser.deleted");
				},
				error: t("admin.users.deleteUser.notDeleted"),
			},
		);
	};

	const resendVerificationMail = async (email: string) => {
		toast.promise(
			async () => {
				const { error } = await authClient.sendVerificationEmail({
					email,
				});

				if (error) {
					throw error;
				}
			},
			{
				loading: t("admin.users.resendVerificationMail.submitting"),
				success: () => {
					return t("admin.users.resendVerificationMail.success");
				},
				error: t("admin.users.resendVerificationMail.error"),
			},
		);
	};

	const assignAdminRole = async (id: string) => {
		const { error } = await withAdminStepUpRetry(
			() => authClient.admin.setRole({ userId: id, role: "admin" }),
			adminStepUpDeps,
		);

		if (error) {
			toast.error(error.message);
			return;
		}

		await queryClient.invalidateQueries({
			queryKey: orpc.admin.users.list.key(),
		});
	};

	const removeAdminRole = async (id: string) => {
		const { error } = await withAdminStepUpRetry(
			() => authClient.admin.setRole({ userId: id, role: "user" }),
			adminStepUpDeps,
		);

		if (error) {
			toast.error(error.message);
			return;
		}

		await queryClient.invalidateQueries({
			queryKey: orpc.admin.users.list.key(),
		});
	};

	const columns: ColumnDef<
		NonNullable<
			Awaited<ReturnType<typeof authClient.admin.listUsers>>["data"]
		>["users"][number]
	>[] = useMemo(
		() => [
			{
				accessorKey: "user",
				header: "",
				accessorFn: (row) => row.name,
				cell: ({ row }) => (
					<div className="flex items-center gap-2">
						<UserAvatar
							name={row.original.name ?? row.original.email}
							avatarUrl={row.original.image}
						/>
						<div className="leading-tight">
							<strong className="block">
								{row.original.name ?? row.original.email}
							</strong>
							<small className="flex items-center gap-1 text-muted-foreground">
								<span className="block">
									{!!row.original.name && row.original.email}
								</span>
								<EmailVerified
									verified={row.original.emailVerified}
								/>
								<strong className="block">
									{row.original.role === "admin"
										? "Admin"
										: ""}
								</strong>
							</small>
						</div>
					</div>
				),
			},
			{
				accessorKey: "actions",
				header: "",
				cell: ({ row }) => {
					return (
						<div className="flex flex-row justify-end gap-2">
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<Button size="icon" variant="ghost">
										<MoreVerticalIcon
											strokeWidth={2.5}
											className="size-4"
										/>
									</Button>
								</DropdownMenuTrigger>
								<DropdownMenuContent>
									<DropdownMenuItem
										onClick={() =>
											impersonateUser(row.original.id, {
												name: row.original.name ?? "",
											})
										}
									>
										<SquareUserRoundIcon className="mr-2 size-4" />
										{t("admin.users.impersonate")}
									</DropdownMenuItem>

									{!row.original.emailVerified && (
										<DropdownMenuItem
											onClick={() =>
												resendVerificationMail(
													row.original.email,
												)
											}
										>
											<Repeat1Icon className="mr-2 size-4" />
											{t(
												"admin.users.resendVerificationMail.title",
											)}
										</DropdownMenuItem>
									)}

									{row.original.role !== "admin" ? (
										<DropdownMenuItem
											onClick={() =>
												assignAdminRole(row.original.id)
											}
										>
											<ShieldCheckIcon className="mr-2 size-4" />
											{t("admin.users.assignAdminRole")}
										</DropdownMenuItem>
									) : (
										<DropdownMenuItem
											onClick={() =>
												removeAdminRole(row.original.id)
											}
										>
											<ShieldXIcon className="mr-2 size-4" />
											{t("admin.users.removeAdminRole")}
										</DropdownMenuItem>
									)}

									<DropdownMenuItem
										onClick={() =>
											confirm({
												title: t(
													"admin.users.confirmDelete.title",
												),
												message: t(
													"admin.users.confirmDelete.message",
												),
												confirmLabel: t(
													"admin.users.confirmDelete.confirm",
												),
												destructive: true,
												onConfirm: () =>
													deleteUser(row.original.id),
											})
										}
									>
										<span className="flex items-center text-destructive hover:text-destructive">
											<TrashIcon className="mr-2 size-4" />
											{t("admin.users.delete")}
										</span>
									</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>
						</div>
					);
				},
			},
		],
		[],
	);

	const users = useMemo(() => data?.users ?? [], [data?.users]);

	const table = useReactTable({
		data: users,
		columns,
		getCoreRowModel: getCoreRowModel(),
		getPaginationRowModel: getPaginationRowModel(),
		manualPagination: true,
	});

	return (
		<Card className="p-6">
			<h2 className="mb-4 font-semibold text-2xl">
				{t("admin.users.title")}
			</h2>
			<Input
				type="search"
				placeholder={t("admin.users.search")}
				value={searchTerm}
				onChange={(e) => setSearchTerm(e.target.value)}
				className="mb-4"
			/>

			<div className="rounded-md border">
				<Table>
					<TableBody>
						{table.getRowModel().rows?.length ? (
							table.getRowModel().rows.map((row) => (
								<TableRow
									key={row.id}
									data-state={
										row.getIsSelected() && "selected"
									}
									className="group"
								>
									{row.getVisibleCells().map((cell) => (
										<TableCell
											key={cell.id}
											className="py-2 group-first:rounded-t-md group-last:rounded-b-md"
										>
											{flexRender(
												cell.column.columnDef.cell,
												cell.getContext(),
											)}
										</TableCell>
									))}
								</TableRow>
							))
						) : (
							<TableRow>
								<TableCell
									colSpan={columns.length}
									className="h-24 text-center"
								>
									{isLoading ? (
										<div className="flex h-full items-center justify-center">
											<Spinner className="mr-2 size-4 text-primary" />
											{t("admin.users.loading")}
										</div>
									) : (
										<p>No results.</p>
									)}
								</TableCell>
							</TableRow>
						)}
					</TableBody>
				</Table>
			</div>

			{!!data?.total && data.total > ITEMS_PER_PAGE && (
				<Pagination
					className="mt-4"
					totalItems={data.total}
					itemsPerPage={ITEMS_PER_PAGE}
					currentPage={currentPage}
					onChangeCurrentPage={setCurrentPage}
				/>
			)}

			<AdminStepUpDialog
				open={stepUpPrompt.open}
				onSubmit={stepUpPrompt.submit}
				onCancel={stepUpPrompt.cancel}
			/>
		</Card>
	);
}
