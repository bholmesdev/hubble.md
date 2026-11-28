import { resetEditorHistory } from "@hubble.md/editor";
import type { Editor, EditorEvents, EditorOptions } from "@tiptap/core";
import { useEditor } from "@tiptap/react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";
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
	const latestText = useRef(initialLocalText);
	const lastUndoableUpdate = useRef(undoableUpdate);
	const pendingSave = useRef<PendingSave | null>(null);
	const historyOwner = useRef<{ editor: Editor; documentId: string } | null>(
		null,
	);
	const saveOwner = documentId ?? path;

	// Parent layout work can edit before passive effects synchronize the document.
	useLayoutEffect(() => {
		pathRef.current = path;
	}, [path]);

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

	const applyExternalUpdate = useEffectEvent(applyUpdate);
	useEffect(() => {
		if (!editor) {
			historyOwner.current = null;
			return;
		}
		const undoable = Boolean(
			undoableUpdate && lastUndoableUpdate.current !== undoableUpdate,
		);
		lastUndoableUpdate.current = undoableUpdate;
		if (text !== latestText.current) {
			latestText.current = applyExternalUpdate(editor, text, undoable);
		}
		if (
			documentId !== undefined &&
			(historyOwner.current?.editor !== editor ||
				historyOwner.current.documentId !== documentId)
		) {
			historyOwner.current = { editor, documentId };
			resetEditorHistory(editor);
		}
	}, [editor, documentId, text, undoableUpdate]);

	useEffect(() => {
		return () => {
			// The queued edit retains its path even if the component now shows another file.
			void saveOwner;
			flushPendingSave(pendingSave);
		};
	}, [saveOwner]);

	return { editor, publishEdit };
}
