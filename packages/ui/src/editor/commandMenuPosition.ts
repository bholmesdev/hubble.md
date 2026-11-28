import {
	autoUpdate,
	computePosition,
	flip,
	offset,
	shift,
	size,
} from "@floating-ui/dom";
import type { Editor } from "@tiptap/core";
import type { RefObject } from "react";
import { editorFloatingReference } from "./editorFloatingReference";

export function mountCommandMenu({
	editor,
	menu,
	menuRef,
	pos,
	setPosition,
	viewportRef,
}: {
	editor: Editor | null;
	menu: HTMLDivElement | null;
	menuRef: RefObject<HTMLDivElement | null>;
	pos: number | null;
	setPosition: (position: { x: number; y: number }) => void;
	viewportRef: RefObject<HTMLDivElement | null>;
}) {
	if (!menu) return;
	menuRef.current = menu;
	const viewport = viewportRef.current;
	const stop =
		editor && viewport && pos !== null
			? watchCommandMenu(editor, viewport, menu, pos, setPosition)
			: undefined;
	return () => {
		stop?.();
		menuRef.current = null;
	};
}

function watchCommandMenu(
	editor: Editor,
	viewport: HTMLDivElement,
	menu: HTMLDivElement,
	pos: number,
	setPosition: (position: { x: number; y: number }) => void,
) {
	const reference = editorFloatingReference(editor, viewport, () => ({
		from: pos,
	}));
	let latest = 0;
	const stop = autoUpdate(reference, menu, () => {
		// The editor may already have removed the anchor before React closes the menu.
		const request = ++latest;
		if (editor.isDestroyed || pos > editor.state.doc.content.size) return;

		void computePosition(reference, menu, {
			strategy: "absolute",
			placement: "bottom-start",
			middleware: [
				offset(6),
				flip({
					boundary: viewport,
					fallbackPlacements: ["top-start", "bottom-end", "top-end"],
					padding: 8,
				}),
				shift({ boundary: viewport, padding: 8, crossAxis: true }),
				size({
					boundary: viewport,
					padding: 8,
					apply({ availableHeight }) {
						if (request === latest) {
							menu.style.setProperty(
								"--command-menu-height",
								`${Math.max(0, availableHeight)}px`,
							);
						}
					},
				}),
			],
		}).then(({ x, y }) => {
			if (request === latest) setPosition({ x, y });
		});
	});

	return () => {
		latest++;
		stop();
	};
}
