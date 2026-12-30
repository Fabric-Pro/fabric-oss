"use client";

import { RobotIcon } from "@saas/shared/components/icons/RobotIcon";
import { Button } from "@ui/components/button";
import {
	ArrowRightIcon,
	BarChart3Icon,
	BriefcaseIcon,
	CodeIcon,
	HeadphonesIcon,
	MegaphoneIcon,
	RocketIcon,
	ScaleIcon,
	SettingsIcon,
	SparklesIcon,
	TrashIcon,
	WalletIcon,
	ZapIcon,
} from "lucide-react";
import Link from "next/link";

export type AgentTemplateSummary = {
	id: string;
	slug: string;
	name: string;
	displayName: string;
	description: string;
	category: string;
	isFeatured: boolean;
	scope: string;
	tags: string[];
	useCount: number;
};
type Props = {
	template: AgentTemplateSummary;

	onDelete?: (id: string) => void;
	basePath?: string;
	onClick?: () => void;
};

const categoryIcons: Record<string, React.ElementType> = {
	DATA: BarChart3Icon,
	DESIGN: SparklesIcon,
	ENGINEERING: CodeIcon,
	FINANCE: WalletIcon,
	HIRING: BriefcaseIcon,
	KNOWLEDGE: RobotIcon,
	LEGAL: ScaleIcon,
	MARKETING: MegaphoneIcon,
	OPERATIONS: SettingsIcon,
	PRODUCT: RocketIcon,
	PRODUCT_MANAGEMENT: RocketIcon,
	PRODUCTIVITY: ZapIcon,
	SALES: BriefcaseIcon,
	SUPPORT: HeadphonesIcon,
	GENERAL: RobotIcon,
};

export const categoryLabels = {
	DATA: "Data",
	DESIGN: "Design",
	ENGINEERING: "Engineering",
	FINANCE: "Finance",
	HIRING: "Hiring",
	KNOWLEDGE: "Knowledge",
	LEGAL: "Legal",
	MARKETING: "Marketing",
	OPERATIONS: "Operations",
	PRODUCT: "Product",
	PRODUCT_MANAGEMENT: "Product Mgmt",
	PRODUCTIVITY: "Productivity",
	SALES: "Sales",
	SUPPORT: "Support",
	GENERAL: "General",
};

export function AgentTemplateCard({
	template,
	basePath,
	onClick,
	onDelete,
}: Props) {
	const Icon = categoryIcons[template.category] ?? RobotIcon;
	return (
		<article className="relative flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-4 transition-colors duration-150 hover:border-muted-foreground/40 hover:bg-muted/20">
			<div className="flex items-center gap-2 text-xs text-muted-foreground">
				<Icon className="size-4" />
				{categoryLabels[
					template.category as keyof typeof categoryLabels
				] ?? template.category}
				{template.isFeatured && (
					<span className="ml-auto">Featured</span>
				)}
			</div>
			<h2 className="truncate text-sm font-medium">
				<button
					type="button"
					onClick={onClick}
					className="block w-full truncate text-left after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring"
				>
					{template.displayName}
				</button>
			</h2>
			<p className="mb-2 line-clamp-3 flex-1 text-[13px] leading-5 text-muted-foreground [overflow-wrap:anywhere]">
				{template.description}
			</p>
			<div className="flex items-center justify-between text-xs text-muted-foreground">
				<span>
					{template.useCount ? `${template.useCount} uses` : "New"}
				</span>
				<div className="relative flex items-center gap-2">
					<Link
						prefetch={false}
						href={`${basePath}/${template.slug}`}
						className="inline-flex items-center gap-1 rounded py-1 hover:text-foreground"
					>
						View details <ArrowRightIcon className="size-3.5" />
					</Link>
					{template.scope !== "SYSTEM" && onDelete && (
						<Button
							size="icon-sm"
							variant="ghost"
							aria-label={`Delete ${template.displayName}`}
							onClick={() => onDelete(template.id)}
						>
							<TrashIcon className="size-4" />
						</Button>
					)}
				</div>
			</div>
		</article>
	);
}
