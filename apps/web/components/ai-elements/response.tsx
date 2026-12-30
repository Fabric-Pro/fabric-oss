"use client";

import {
	Children,
	type ComponentProps,
	memo,
	type ReactNode,
	useMemo,
} from "react";
import { Streamdown, type StreamdownProps } from "streamdown";
import {
	chatMarkdownComponents,
	getChatMarkdownClassName,
	getChatMarkdownRehypePlugins,
} from "./chat-markdown";
import { normalizeTextToMarkdown } from "./text-normalizer";

export interface ResponseProps {
	children?: string;
	renderProse?: (text: string) => ReactNode;
	className?: string;
	components?: Record<string, any>;
	remarkPlugins?: StreamdownProps["remarkPlugins"];
	streaming?: boolean;
	animateWords?: boolean;
	/**
	 * Normalize Unicode formatting to markdown (default: true).
	 * Converts Unicode bullets (•), decorative headers, etc. to proper markdown.
	 * Useful for reasoning models that output plain text with Unicode formatting.
	 */
	normalizeMarkdown?: boolean;
}

// Keep earlier words mounted as the current token grows. Only short plain
// paragraphs use spans. Rich content, replay backlogs and code stay intact.
function StreamingParagraph({ children, ...props }: ComponentProps<"p">) {
	const Paragraph = chatMarkdownComponents.p;
	if (typeof children !== "string" || children.length > 600) {
		return <Paragraph {...props}>{children}</Paragraph>;
	}
	return (
		<Paragraph {...props}>
			{Array.from(children.matchAll(/\S+\s*|\s+/gu), (match) => (
				<span key={match.index} data-stella-word="">
					{match[0]}
				</span>
			))}
		</Paragraph>
	);
}

export const Response = memo(
	({
		children,
		className,
		components,
		renderProse,
		remarkPlugins,
		streaming = false,
		animateWords = false,
		normalizeMarkdown = true,
	}: ResponseProps) => {
		const renderers = useMemo(() => {
			const prose: Record<
				string,
				(props: { children?: ReactNode }) => ReactNode
			> = {};
			if (renderProse) {
				for (const key of ["p", "li", "td"] as const) {
					const Element = chatMarkdownComponents[key];
					prose[key] = ({ children, ...props }) => (
						<Element {...props}>
							{Children.map(children, (child) =>
								typeof child === "string"
									? renderProse(child)
									: child,
							)}
						</Element>
					);
				}
			}
			return {
				...chatMarkdownComponents,
				...(animateWords && streaming ? { p: StreamingParagraph } : {}),
				...prose,
				...components,
			};
		}, [animateWords, streaming, components, renderProse]);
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
				// Streamdown memoizes blocks by text, ignoring renderer changes.
				key={renderProse ? "cited" : "plain"}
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
		prevProps.animateWords === nextProps.animateWords &&
		prevProps.normalizeMarkdown === nextProps.normalizeMarkdown &&
		prevProps.components === nextProps.components &&
		prevProps.renderProse === nextProps.renderProse &&
		prevProps.remarkPlugins === nextProps.remarkPlugins,
);

Response.displayName = "Response";
