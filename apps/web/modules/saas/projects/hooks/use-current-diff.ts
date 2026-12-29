import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Editor } from "@tiptap/react";
import { useEffect, useRef } from "react";
import type { DiffRange } from "../lib/editor-diff-marks";

const currentEdit = new PluginKey<DecorationSet>("currentEdit");

// Only decorate the local view. A selection or a mark would move the author's
// caret or send the reviewer's position to collaborators.
const currentEditPlugin = new Plugin<DecorationSet>({
	key: currentEdit,
	state: {
		init: () => DecorationSet.empty,
		apply(tr, previous) {
			const range: DiffRange | undefined = tr.getMeta(currentEdit);
			if (!range) {
				return tr.docChanged ? DecorationSet.empty : previous;
			}
			const attrs = {
				"data-current-edit": "true",
				class: "outline-2 outline-offset-2 outline-ring rounded-xs",
			};
			return DecorationSet.create(
				tr.doc,
				(range.moved ?? [range]).map((part) =>
					part.table
						? Decoration.node(part.from, part.to, attrs)
						: Decoration.inline(part.from, part.to, attrs),
				),
			);
		},
	},
	props: { decorations: (state) => currentEdit.getState(state) },
});

export function useCurrentDiff(
	editor: Editor | null,
	doc: Editor["state"]["doc"] | undefined,
	range: DiffRange | undefined,
) {
	const active = !!range;
	const reveal = useRef(true);
	useEffect(() => {
		if (!active || !editor?.registerPlugin || editor.isDestroyed) {
			return;
		}
		editor.registerPlugin(currentEditPlugin);
		reveal.current = true;
		return () => {
			if (!editor.isDestroyed) {
				editor.unregisterPlugin(currentEdit);
			}
		};
	}, [editor, active]);

	useEffect(() => {
		if (
			!range ||
			!editor?.registerPlugin ||
			editor.isDestroyed ||
			editor.state.doc !== doc
		) {
			return;
		}
		editor.view.dispatch(
			editor.state.tr
				.setMeta(currentEdit, range)
				.setMeta("addToHistory", false),
		);
		if (reveal.current) {
			reveal.current = false;
			editor.view.dom
				.querySelector("[data-current-edit]")
				?.scrollIntoView?.({ block: "center", inline: "nearest" });
		}
	}, [editor, doc, range]);

	return reveal;
}
