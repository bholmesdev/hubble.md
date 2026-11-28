import { useRef, useState } from "react";
import { isEditableEventTarget } from "../lib/dom";

export const EDITOR_INPUT_SELECTOR = "[data-editor-input]";

export function useSidebarKeyboardNav<T>({
	items,
	onSelect,
	onEnter,
	onExpand,
	onCollapse,
	activeIndex = -1,
	onNavigate,
	getItemKey,
}: {
	items: T[];
	onSelect: (item: T) => void;
	onEnter?: (item: T) => void;
	onExpand?: (item: T) => void;
	onCollapse?: (item: T) => void;
	activeIndex?: number;
	onNavigate?: (item: T) => void;
	getItemKey: (item: T) => string | null;
}) {
	const [focus, setFocus] = useState<{ key: string | null }>({ key: null });
	const pendingFocus = useRef<{
		from: typeof focus;
		key: string | null;
	} | null>(null);
	const findIndex = (key: string | null) => {
		if (key === null) return null;
		const index = items.findIndex((item) => getItemKey(item) === key);
		return index < 0 ? null : index;
	};
	const currentIndex = findIndex(focus.key);
	if (focus.key !== null && currentIndex === null) setFocus({ key: null });

	const focusKeyFromEvent = (key: string | null) => {
		// Repeated key events can advance before React commits the next row.
		pendingFocus.current = { from: focus, key };
		setFocus({ key });
	};
	const focusItem = (item: T | null) =>
		focusKeyFromEvent(item === null ? null : getItemKey(item));
	const getActionIndex = () => {
		const pending = pendingFocus.current;
		const key = pending?.from === focus ? pending.key : focus.key;
		return findIndex(key) ?? (activeIndex >= 0 ? activeIndex : null);
	};

	const onKeyDown = (event: React.KeyboardEvent) => {
		if (items.length === 0) return;
		if (isEditableEventTarget(event.target)) return;

		switch (event.key) {
			case "ArrowDown":
			case "ArrowUp": {
				event.preventDefault();
				const delta = event.key === "ArrowDown" ? 1 : -1;
				const start = getActionIndex() ?? -1;
				let next = Math.max(0, Math.min(start + delta, items.length - 1));
				while (
					items[next] &&
					getItemKey(items[next]) === null &&
					next + delta >= 0 &&
					next + delta < items.length
				) {
					next += delta;
				}
				const key = items[next] ? getItemKey(items[next]) : null;
				if (key === null) break;
				focusKeyFromEvent(key);
				onNavigate?.(items[next]);
				break;
			}
			case "Enter": {
				const idx = getActionIndex();
				if (idx !== null && items[idx]) {
					event.preventDefault();
					(onEnter ?? onSelect)(items[idx]);
				}
				break;
			}
			case " ": {
				const idx = getActionIndex();
				if (idx !== null && items[idx]) {
					event.preventDefault();
					onSelect(items[idx]);
				}
				break;
			}
			case "ArrowRight": {
				const idx = getActionIndex();
				if (idx !== null && items[idx] && onExpand) {
					event.preventDefault();
					onExpand(items[idx]);
				}
				break;
			}
			case "ArrowLeft": {
				const idx = getActionIndex();
				if (idx !== null && items[idx] && onCollapse) {
					event.preventDefault();
					onCollapse(items[idx]);
				}
				break;
			}
			case "Escape": {
				event.preventDefault();
				focusKeyFromEvent(null);
				document.querySelector<HTMLElement>(EDITOR_INPUT_SELECTOR)?.focus();
				break;
			}
		}
	};

	return {
		focusedIndex: currentIndex,
		focusItem,
		onKeyDown,
		setFocusKey: (key: string | null) => setFocus({ key }),
	};
}
