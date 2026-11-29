import type { VirtualElement } from "@floating-ui/dom";
import type { Editor } from "@tiptap/core";

export function editorFloatingReference(
	editor: Editor,
	viewport: Element,
	getRange: () => { from: number; to?: number },
): VirtualElement {
	return {
		contextElement: viewport,
		getBoundingClientRect() {
			const { from, to = from } = getRange();
			const start = editor.view.coordsAtPos(from);
			const end = from === to ? start : editor.view.coordsAtPos(to);
			const left = Math.min(start.left, end.left);
			const right = Math.max(start.right, end.right);
			const top = Math.min(start.top, end.top);
			const bottom = Math.max(start.bottom, end.bottom);
			return {
				x: left,
				y: top,
				left,
				top,
				right,
				bottom,
				width: right - left,
				height: bottom - top,
			};
		},
	};
}
