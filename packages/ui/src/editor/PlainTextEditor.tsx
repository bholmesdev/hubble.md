import type { Editor } from "@tiptap/core";
import { EditorContent, type JSONContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useRef } from "react";
import { EmptyBlockDirectionExtension } from "./EmptyBlockDirectionExtension";
import { replaceEditorContent } from "./replaceEditorContent";
import { useEditorDocument } from "./useEditorDocument";
import { VirtualCursor } from "./VirtualCursor";
import "./EditorView.css";

export type PlainTextEditorProps = {
	path: string;
	initialText: string;
	undoableUpdate?: string;
	saveDebounceMs?: number;
	onLocalChange: (path: string, text: string) => void;
	onSave: (path: string, text: string) => void | Promise<void>;
	onScrollContainerChange?: (el: HTMLDivElement | null) => void;
};

export function PlainTextEditor({
	path,
	initialText,
	undoableUpdate,
	saveDebounceMs,
	onLocalChange,
	onSave,
	onScrollContainerChange,
}: PlainTextEditorProps) {
	const editorRootRef = useRef<HTMLDivElement | null>(null);
	const editorViewportRef = useRef<HTMLDivElement | null>(null);
	const setEditorViewport = (node: HTMLDivElement | null) => {
		editorViewportRef.current = node;
		onScrollContainerChange?.(node);
	};

	const { editor } = useEditorDocument({
		textDirection: "auto",
		extensions: [
			StarterKit.configure({
				blockquote: false,
				bold: false,
				bulletList: false,
				code: false,
				codeBlock: false,
				dropcursor: false,
				gapcursor: false,
				hardBreak: false,
				heading: false,
				horizontalRule: false,
				italic: false,
				link: false,
				listItem: false,
				listKeymap: false,
				orderedList: false,
				strike: false,
				trailingNode: false,
				underline: false,
			}),
			EmptyBlockDirectionExtension,
		],
		content: plainTextDocFromText(initialText),
		editorProps: {
			attributes: {
				"data-editor-input": "",
				"aria-label": "Plain text editor",
			},
		},
		document: {
			path,
			text: initialText,
			undoableUpdate,
			onLocalChange,
			onSave,
			saveDebounceMs,
			readUpdate: ({ editor }) => plainTextFromDoc(editor),
			applyUpdate: (editor, text, undoable) => {
				const content = plainTextDocFromText(text);
				if (undoable) replaceEditorContent(editor, content, true, true);
				else editor.commands.setContent(content, { emitUpdate: false });
				return text;
			},
		},
	});

	return (
		<div
			className="relative flex h-full min-h-0 flex-col"
			ref={editorRootRef}
			data-hubble-editor
			data-hubble-plain-text-editor
		>
			<div
				className="editorViewport relative min-h-0 flex-1 overflow-auto overscroll-contain"
				ref={setEditorViewport}
			>
				<EditorContent editor={editor} />
				<VirtualCursor
					editor={editor}
					containerRef={editorRootRef}
					viewportRef={editorViewportRef}
				/>
			</div>
		</div>
	);
}

export function plainTextDocFromText(text: string): JSONContent {
	return {
		type: "doc",
		content: text.split("\n").map((paragraph) => ({
			type: "paragraph",
			content: paragraph.length > 0 ? [{ type: "text", text: paragraph }] : [],
		})),
	};
}

export function plainTextFromDoc(editor: Editor): string {
	const paragraphs: string[] = [];
	editor.state.doc.forEach((node) => {
		paragraphs.push(node.textContent);
	});
	return paragraphs.join("\n");
}
