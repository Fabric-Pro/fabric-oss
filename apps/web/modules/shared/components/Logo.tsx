import { cn } from "@ui/lib";
import Image from "next/image";

export function Logo({
	className,
	compact = false,
}: {
	className?: string;
	compact?: boolean;
}) {
	return (
		<span
			className={cn(
				"flex shrink-0 items-center justify-center",
				className,
			)}
		>
			<Image
				src="/images/fabric-black-logo.svg"
				alt="Fabric AI"
				width={compact ? 104 : 139}
				height={compact ? 24 : 32}
				className="dark:invert"
				loading="eager"
			/>
		</span>
	);
}
