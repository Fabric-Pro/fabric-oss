"use client";
import { memo } from "react";
import { Response, type ResponseProps } from "./response";
import { usePacedMarkdown } from "./use-paced-markdown";

export const TypingResponse = memo(function TypingResponse({
	children,
	animate = true,
	...props
}: ResponseProps & { animate?: boolean }) {
	const text = usePacedMarkdown(children, animate && props.streaming);
	return <Response {...props}>{text}</Response>;
});
