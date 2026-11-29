import { selectionToMarkdown } from "@hubble.md/editor";
import { type Editor, Extension } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import { type EditorAttachment, REVEAL_ATTACHMENT } from "./attachments";

type Target = {
	session?: string;
	path: string;
	attach: (attachment: EditorAttachment) => boolean;
};

export function createAutoAttachResource() {
	let target: Target | null = null;
	const extension = Extension.create({
		name: "voiceSelectionAttachments",
		addProseMirrorPlugins() {
			const editor = this.editor;
			return [
				new Plugin({
					view: (view) => ({
						destroy: watchSelection(editor, () => target, view.dom),
					}),
				}),
			];
		},
	});
	return {
		extension,
		setTarget: (next: Target | null) => {
			target = next;
		},
	};
}

export function watchSelection(
	editor: Editor,
	getTarget: () => Target | null,
	dom: HTMLElement = editor.view.dom,
) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let flash: ReturnType<typeof setTimeout> | undefined;
	let dragging = false;
	let last = "";
	const clear = () => clearTimeout(timer);
	const schedule = () => {
		clear();
		const target = getTarget();
		if (!target || dragging || editor.state.selection.empty) return;
		const { from, to } = editor.state.selection;
		timer = setTimeout(() => {
			const current = getTarget();
			if (
				!current ||
				current.path !== target.path ||
				current.session !== target.session ||
				editor.isDestroyed ||
				!editor.isFocused
			)
				return;
			const selection = editor.state.selection;
			if (selection.empty || selection.from !== from || selection.to !== to)
				return;
			const text = selectionToMarkdown(selection).trimEnd();
			const key = `${target.session}:${target.path}:${from}:${to}:${text}`;
			if (!text || key === last) return;
			if (
				!current.attach({
					kind: "selection",
					path: target.path,
					text,
					source: {
						from,
						to,
						text: editor.state.doc.textBetween(from, to, "\n"),
					},
				})
			)
				return;
			last = key;
			dom.classList.add("hubble-selection-attached");
			clearTimeout(flash);
			flash = setTimeout(
				() => dom.classList.remove("hubble-selection-attached"),
				800,
			);
		}, 700);
	};
	const down = () => {
		dragging = true;
		clear();
	};
	const up = () => {
		dragging = false;
		schedule();
	};
	dom.addEventListener("pointerdown", down);
	window.addEventListener("pointerup", up);
	dom.addEventListener("keydown", clear);
	dom.addEventListener("keyup", schedule);
	const selectionUpdate = ({
		transaction,
	}: {
		transaction: import("@tiptap/pm/state").Transaction;
	}) => {
		if (transaction.getMeta(REVEAL_ATTACHMENT)) {
			clear();
			return;
		}
		schedule();
	};
	editor.on("selectionUpdate", selectionUpdate);
	editor.on("update", schedule);
	return () => {
		clear();
		clearTimeout(flash);
		dom.classList.remove("hubble-selection-attached");
		dom.removeEventListener("pointerdown", down);
		window.removeEventListener("pointerup", up);
		dom.removeEventListener("keydown", clear);
		dom.removeEventListener("keyup", schedule);
		editor.off("selectionUpdate", selectionUpdate);
		editor.off("update", schedule);
	};
}
