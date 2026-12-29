"use client";

import { useId } from "react";

// A tilted lattice of woven strands. Each step brings the threads closer
// together. Use shared SVG paths so resizing costs no canvas redraws.
export function SetupArtwork({ level }: { level: number }) {
	const id = useId();
	return (
		<div
			className="hidden min-w-0 flex-1 items-center justify-center overflow-hidden border-l border-border bg-card lg:flex"
			aria-hidden
		>
			<svg
				aria-hidden="true"
				className="w-full max-w-3xl text-foreground"
				viewBox="-300 -300 600 600"
				fill="none"
			>
				<defs>
					<linearGradient id={id} x1="0" y1="0" x2="0.8" y2="1">
						<stop stopColor="currentColor" stopOpacity=".3" />
						<stop offset=".45" stopColor="currentColor" />
						<stop
							offset=".8"
							stopColor="currentColor"
							stopOpacity=".65"
						/>
						<stop
							offset="1"
							stopColor="currentColor"
							stopOpacity=".1"
						/>
					</linearGradient>
				</defs>
				<g
					transform={`rotate(${-32 + level * 6})`}
					stroke={`url(#${id})`}
					strokeLinecap="round"
					strokeWidth="1.8"
					strokeDasharray="0.1 6"
				>
					{Array.from({ length: 81 }, (_, index) => {
						const y = (index - 40) / 40;
						const width = 200 * Math.sqrt(1 - y * y);
						const wave = width * (1 - 0.08 * level);
						return (
							<path
								key={y}
								d={`M${-width} ${200 * y} C${-width * 0.34} ${y * 200 - wave} ${width * 0.34} ${y * 200 + wave} ${width} ${200 * y}`}
							/>
						);
					})}
				</g>
			</svg>
		</div>
	);
}
