import { useEventListener } from "@hubble.md/core/events";
import { useResizeObserver } from "@hubble.md/core/layout";
import type { Editor } from "@tiptap/core";
import { type RefObject, useRef, useState } from "react";
import { cn } from "../lib/utils";
import { useEditorInputMode } from "./useEditorInputMode";
import { useEditorTransaction } from "./useEditorTransaction";
import styles from "./VirtualCursor.module.css";
import type { VirtualCursorMode } from "./virtualCursorMode";

type CursorPosition = {
	left: number;
	top: number;
	width: number;
	height: number;
};

const CURSOR_SCALE = 1.5;
const BLINK_DELAY_MS = 500;

export function VirtualCursor({
	editor,
	containerRef,
	viewportRef,
	modeOverride,
}: {
	editor: Editor | null;
	containerRef: RefObject<HTMLDivElement | null>;
	viewportRef: RefObject<HTMLDivElement | null>;
	modeOverride?: VirtualCursorMode | null;
}) {
	const [cursorMode, setCursorMode] = useState<VirtualCursorMode>("hidden");
	const [cursorPosition, setCursorPosition] = useState<CursorPosition | null>(
		null,
	);
	const [animatePosition, setAnimatePosition] = useState(true);
	const blinkTimeoutRef = useRef<number | null>(null);
	const { inputMode } = useEditorInputMode({ editor, containerRef });

	const queueBlink = () => {
		setCursorMode("solid");
		clearBlinkTimeout(blinkTimeoutRef);
		blinkTimeoutRef.current = window.setTimeout(() => {
			setCursorMode("blinking");
		}, BLINK_DELAY_MS);
	};

	const updateCursor = (
		activeEditor: Editor | null,
		container: HTMLDivElement | null,
		mode: VirtualCursorMode | null | undefined,
		animate: boolean,
	) => {
		if (!container || !activeEditor || activeEditor.isDestroyed) {
			clearBlinkTimeout(blinkTimeoutRef);
			setCursorMode("hidden");
			return;
		}

		const { state, view } = activeEditor;
		if (!state.selection.empty) {
			clearBlinkTimeout(blinkTimeoutRef);
			setCursorMode("hidden");
			return;
		}

		if (mode === "hidden") {
			clearBlinkTimeout(blinkTimeoutRef);
			setCursorMode("hidden");
			return;
		}

		if (!activeEditor.isFocused && !mode) {
			clearBlinkTimeout(blinkTimeoutRef);
			setCursorMode("hidden");
			return;
		}

		const rootRect = container.getBoundingClientRect();
		const coords = view.coordsAtPos(state.selection.head);
		const left = coords.left - rootRect.left + container.scrollLeft;
		const top = coords.top - rootRect.top + container.scrollTop;
		const height = Math.max(coords.bottom - coords.top, 1);

		const scaledHeight = height * CURSOR_SCALE;
		const topOffset = (scaledHeight - height) / 2;
		const width = scaledHeight * 0.02 + 2;
		setCursorPosition({
			left,
			top: top - topOffset,
			width,
			height: scaledHeight,
		});
		setAnimatePosition(animate);

		if (mode) {
			clearBlinkTimeout(blinkTimeoutRef);
			setCursorMode(mode);
			return;
		}

		queueBlink();
	};

	const refreshCursor = () => {
		updateCursor(
			editor,
			viewportRef.current,
			modeOverride,
			inputMode === "keyboard",
		);
	};
	useEditorTransaction(editor, refreshCursor);
	useEventListener(editor ? viewportRef : null, "scroll", refreshCursor, {
		passive: true,
	});
	useEventListener(editor ? "window" : null, "resize", refreshCursor);
	useResizeObserver(editor ? containerRef : null, refreshCursor);
	useResizeObserver(
		editor && viewportRef !== containerRef ? viewportRef : null,
		refreshCursor,
	);

	const attachCursor = (cursor: HTMLSpanElement | null) => {
		if (!cursor) return;
		updateCursor(
			editor,
			viewportRef.current ?? cursor.closest<HTMLDivElement>(".editorViewport"),
			modeOverride,
			inputMode === "keyboard",
		);
		return () => clearBlinkTimeout(blinkTimeoutRef);
	};

	if (!editor) return null;

	return (
		<span
			ref={attachCursor}
			hidden={!cursorPosition || cursorMode === "hidden"}
			className={cn(
				styles.cursor,
				cursorMode === "blinking" && styles.blinking,
				!animatePosition && styles.noPositionTransition,
			)}
			aria-hidden="true"
			style={
				cursorPosition
					? {
							left: `${cursorPosition.left}px`,
							top: `${cursorPosition.top}px`,
							width: `${cursorPosition.width}px`,
							height: `${cursorPosition.height}px`,
						}
					: undefined
			}
		/>
	);
}

function clearBlinkTimeout(timeoutRef: RefObject<number | null>) {
	if (timeoutRef.current === null) return;
	window.clearTimeout(timeoutRef.current);
	timeoutRef.current = null;
}
