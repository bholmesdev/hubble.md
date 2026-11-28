import type { Editor } from "@tiptap/core";
import Document from "@tiptap/extension-document";
import { EditorContent, type JSONContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useEffect } from "react";
import { HubbleCodeBlock } from "./CodeBlockExtension";
import { replaceEditorContent } from "./replaceEditorContent";
import { useEditorDocument } from "./useEditorDocument";
import "./EditorView.css";

const SourceDocument = Document.extend({ content: "codeBlock" });

export type MarkdownSourceEditorProps = {
	path: string;
	/** Stable note identity; physical paths may change without replacing a note. */
	documentId?: string;
	initialMarkdown: string;
	sourceLanguage?: string;
	/** Focus on mount; wanted for the source-mode toggle, not for navigation. */
	autoFocus?: boolean;
	preserveHistoryOnUpdate?: boolean;
	undoableUpdate?: string;
	saveDebounceMs?: number;
	onLocalChange: (path: string, markdown: string) => void;
	onSave: (path: string, markdown: string) => void | Promise<void>;
	onScrollContainerChange?: (el: HTMLDivElement | null) => void;
};

export function MarkdownSourceEditor({
	path,
	documentId = path,
	initialMarkdown,
	sourceLanguage = "md",
	autoFocus = true,
	preserveHistoryOnUpdate = false,
	undoableUpdate,
	saveDebounceMs,
	onLocalChange,
	onSave,
	onScrollContainerChange,
}: MarkdownSourceEditorProps) {
	const setEditorViewport = (node: HTMLDivElement | null) => {
		onScrollContainerChange?.(node);
	};

	const { editor } = useEditorDocument({
		textDirection: "ltr",
		extensions: [
			SourceDocument,
			StarterKit.configure({ codeBlock: false, document: false }),
			HubbleCodeBlock.configure({ defaultLanguage: sourceLanguage }),
		],
		content: sourceDocFromMarkdown(initialMarkdown, sourceLanguage),
		editorProps: {
			attributes: {
				"data-editor-input": "",
				"aria-label":
					sourceLanguage === "html"
						? "HTML source"
						: sourceLanguage === "text"
							? "Text editor"
							: sourceLanguage === "md"
								? "Markdown source"
								: "Code editor",
			},
		},
		document: {
			path,
			documentId,
			text: initialMarkdown,
			undoableUpdate,
			onLocalChange,
			onSave,
			saveDebounceMs,
			readUpdate: ({ editor }) => markdownFromSourceDoc(editor),
			applyUpdate: (editor, markdown, undoable) => {
				replaceEditorContent(
					editor,
					sourceDocFromMarkdown(markdown, sourceLanguage),
					undoable,
					preserveHistoryOnUpdate,
				);
				return markdown;
			},
		},
	});

	useEffect(() => {
		if (!editor || !autoFocus) return;
		editor.commands.focus("end");
	}, [editor, autoFocus]);

	return (
		<div
			className="relative flex h-full min-h-0 flex-col"
			data-hubble-editor
			data-hubble-source-editor
		>
			<div
				className="editorViewport relative min-h-0 flex-1 overflow-auto overscroll-contain"
				ref={setEditorViewport}
			>
				<EditorContent editor={editor} />
			</div>
		</div>
	);
}

export function sourceDocFromMarkdown(
	markdown: string,
	language = "md",
): JSONContent {
	return {
		type: "doc",
		content: [
			{
				type: "codeBlock",
				attrs: { language },
				content: markdown.length > 0 ? [{ type: "text", text: markdown }] : [],
			},
		],
	};
}

export function markdownFromSourceDoc(editor: Editor) {
	return editor.state.doc.textBetween(
		0,
		editor.state.doc.content.size,
		"\n",
		"\n",
	);
}
