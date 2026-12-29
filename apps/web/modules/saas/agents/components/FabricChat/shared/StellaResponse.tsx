"use client";
import type { ComponentProps } from "react";
import { DeferredResponse } from "../../../../../../components/ai-elements/deferred-response";
import { usePacedMarkdown } from "../../../../../../components/ai-elements/use-paced-markdown";

export function StellaResponse({
	children,
	...props
}: ComponentProps<typeof DeferredResponse>) {
	const text = usePacedMarkdown(children, props.streaming);
	return <DeferredResponse {...props}>{text}</DeferredResponse>;
}
