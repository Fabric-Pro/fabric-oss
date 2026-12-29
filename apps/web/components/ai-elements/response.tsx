"use client";

import { memo, useMemo } from "react";
import { Streamdown, type StreamdownProps } from "streamdown";
import {
	chatMarkdownComponents,
	getChatMarkdownClassName,
	getChatMarkdownRehypePlugins,
} from "./chat-markdown";
import { normalizeTextToMarkdown } from "./text-normalizer";

export interface ResponseProps {
	children?: string;
	className?: string;
	components?: Record<string, any>;
	remarkPlugins?: StreamdownProps["remarkPlugins"];
	streaming?: boolean;
	/**
	 * Normalize Unicode formatting to markdown (default: true).
	 * Converts Unicode bullets (•), decorative headers, etc. to proper markdown.
	 * Useful for reasoning models that output plain text with Unicode formatting.
	 */
	normalizeMarkdown?: boolean;
}

export const Response = memo(
	({
		children,
		className,
		components,
		remarkPlugins,
		streaming = false,
		normalizeMarkdown = true,
	}: ResponseProps) => {
		const renderers = useMemo(
			() => ({ ...chatMarkdownComponents, ...components }),
			[components],
		);
		const rehypePlugins = useMemo(getChatMarkdownRehypePlugins, []);
		// Normalize text to convert Unicode formatting to markdown
		const normalizedText = useMemo(() => {
			if (!children) {
				return "";
			}
			if (!normalizeMarkdown || typeof children !== "string") {
				return children;
			}
			return normalizeTextToMarkdown(children, streaming);
		}, [children, normalizeMarkdown, streaming]);

		return (
			<Streamdown
				className={getChatMarkdownClassName(className)}
				components={renderers}
				rehypePlugins={rehypePlugins}
				remarkPlugins={remarkPlugins}
				parseIncompleteMarkdown={streaming}
			>
				{normalizedText}
			</Streamdown>
		);
	},
	(prevProps, nextProps) =>
		prevProps.children === nextProps.children &&
		prevProps.className === nextProps.className &&
		prevProps.streaming === nextProps.streaming &&
		prevProps.normalizeMarkdown === nextProps.normalizeMarkdown &&
		prevProps.components === nextProps.components &&
		prevProps.remarkPlugins === nextProps.remarkPlugins,
);

Response.displayName = "Response";
