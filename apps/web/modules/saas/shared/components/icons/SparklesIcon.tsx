import type { SVGProps } from "react";

/** The Stella mark shared with Fabric Studio. */
export function SparklesIcon(props: SVGProps<SVGSVGElement>) {
	return (
		<svg
			data-icon="stella"
			viewBox="0 0 48 48"
			width="1em"
			height="1em"
			aria-hidden="true"
			{...props}
		>
			<g className="fill-(--fab-accent)">
				<path d="M26.8 7.4C17.1 3.7 5.5 10.7 5.5 20c0 6.6 6.8 9.1 14.2 7.4l5.5-1.2c8.1-1.8 7.3 5.5 1.4 9.2-5.5 3.5-12.6 3.2-13.7-1.2-.9-3.7-5.4-3.9-7.7-1C-.3 40.4 9.7 46 18 46c10.7 0 22.3-7.8 22.3-18.4 0-7.4-7.2-11.1-16.1-9l-4.8 1.1c-7.4 1.7-6.2-3.5-1.8-5.7 3.8-1.9 7.4-1.5 10.2 1.5 2.1 2.3 5.1-.8 2.9-2.4-1.6-1.2-5.7-.6-3.3-4 .5-.7.1-1.4-.6-1.7Z" />
				<path d="M36 3.4Q37.5-.3 39 3.4C40 7 41 8 44.6 9Q48.3 10.5 44.6 12C41 13 40 14 39 17.6Q37.5 21.3 36 17.6C35 14 34 13 30.4 12Q26.7 10.5 30.4 9C34 8 35 7 36 3.4Z" />
			</g>
		</svg>
	);
}
