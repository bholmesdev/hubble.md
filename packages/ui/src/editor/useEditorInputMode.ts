import { useEventListener } from "@hubble.md/core/events";
import type { Editor } from "@tiptap/core";
import { type RefObject, useState } from "react";

export type EditorInputMode = "pointer" | "keyboard";

export function useEditorInputMode({
	editor,
	containerRef,
}: {
	editor: Editor | null;
	containerRef: RefObject<HTMLDivElement | null>;
}) {
	const [inputMode, setInputMode] = useState<EditorInputMode>("keyboard");

	const setMode = (nextMode: EditorInputMode) => {
		setInputMode(nextMode);
	};

	const isEditorRelatedEvent = (target: EventTarget | null) => {
		const container = containerRef.current;
		if (!container) return Boolean(editor?.isFocused);
		if (!(target instanceof Node)) return Boolean(editor?.isFocused);
		return container.contains(target) || Boolean(editor?.isFocused);
	};

	useEventListener(
		"window",
		"mousedown",
		(event: MouseEvent) => {
			if (!isEditorRelatedEvent(event.target)) return;
			setMode("pointer");
		},
		{ capture: true },
	);

	useEventListener(
		"window",
		"keydown",
		(event: KeyboardEvent) => {
			if (!isEditorRelatedEvent(event.target)) return;
			setMode("keyboard");
		},
		{ capture: true },
	);

	return {
		inputMode,
	};
}
