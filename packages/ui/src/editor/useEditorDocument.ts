import { resetEditorHistory } from "@hubble.md/editor";
import type { Editor, EditorEvents, EditorOptions } from "@tiptap/core";
import { useEditor } from "@tiptap/react";
import { useRef } from "react";
import {
	flushPendingSave,
	type PendingSave,
	schedulePendingSave,
} from "./pendingSave";

const DEFAULT_SAVE_DEBOUNCE_MS = 120;

type DocumentOptions = {
	path: string;
	documentId?: string;
	text: string;
	initialLocalText?: string;
	undoableUpdate?: string;
	onLocalChange: (path: string, text: string) => void;
	onSave: (path: string, text: string) => void | Promise<void>;
	saveDebounceMs?: number;
	readUpdate?: (event: EditorEvents["update"]) => string;
	readTransaction?: (event: EditorEvents["transaction"]) => string | undefined;
	applyUpdate: (editor: Editor, text: string, undoable: boolean) => string;
};

type EditorDocumentOptions = Omit<
	Partial<EditorOptions>,
	"onUpdate" | "onTransaction"
> & { document: DocumentOptions };

export function useEditorDocument({
	document: {
		path,
		documentId,
		text,
		initialLocalText = text,
		undoableUpdate,
		onLocalChange,
		onSave,
		saveDebounceMs = DEFAULT_SAVE_DEBOUNCE_MS,
		readUpdate,
		readTransaction,
		applyUpdate,
	},
	...options
}: EditorDocumentOptions) {
	const pathRef = useRef(path);
	const editorRootRef = useRef<HTMLDivElement | null>(null);
	const latestText = useRef(initialLocalText);
	const lastUndoableUpdate = useRef(undoableUpdate);
	const pendingSave = useRef<PendingSave | null>(null);
	const committedDocument = useRef<{
		editor: Editor | null;
		owner: string;
		documentId: string | undefined;
		text: string;
		undoableUpdate: string | undefined;
	} | null>(null);
	const owner = documentId ?? path;

	function publishEdit(text: string) {
		const path = pathRef.current;
		latestText.current = text;
		onLocalChange(path, text);
		schedulePendingSave({
			delay: saveDebounceMs,
			markdown: text,
			path,
			ref: pendingSave,
			save: onSave,
		});
	}

	const editor = useEditor({
		...options,
		onUpdate: readUpdate && ((event) => publishEdit(readUpdate(event))),
		onTransaction:
			readTransaction &&
			((event) => {
				const next = readTransaction(event);
				if (next !== undefined) publishEdit(next);
			}),
	});

	const attachDocument = (node: HTMLDivElement | null) => {
		if (!node) return;
		editorRootRef.current = node;
		pathRef.current = path;

		const previous = committedDocument.current;
		committedDocument.current = {
			editor,
			owner,
			documentId,
			text,
			undoableUpdate,
		};
		if (previous && previous.owner !== owner) {
			// Let commit-time editor work enqueue edits for the new owner first.
			queueMicrotask(() => flushPendingSave(pendingSave));
		}
		if (
			editor &&
			(previous?.editor !== editor ||
				previous.documentId !== documentId ||
				previous.text !== text ||
				previous.undoableUpdate !== undoableUpdate)
		) {
			const undoable = Boolean(
				undoableUpdate && lastUndoableUpdate.current !== undoableUpdate,
			);
			lastUndoableUpdate.current = undoableUpdate;
			if (text !== latestText.current) {
				latestText.current = applyUpdate(editor, text, undoable);
			}
			if (
				documentId !== undefined &&
				(previous?.editor !== editor || previous.documentId !== documentId)
			) {
				resetEditorHistory(editor);
			}
		}

		return () => {
			editorRootRef.current = null;
			queueMicrotask(() => {
				// This ref reattaches when the mounted surface receives a document.
				if (!editorRootRef.current) flushPendingSave(pendingSave);
			});
		};
	};

	return { editor, publishEdit, editorRootRef, attachDocument };
}
