import { useSyncExternalStore } from "react";

// Tailwind's `sm`, so `max-sm:` styles flip at the same width.
const COMPACT_WINDOW_QUERY = "(width < 40rem)";

export function isCompactWindow() {
	return window.matchMedia(COMPACT_WINDOW_QUERY).matches;
}

export function subscribeCompactWindow(update: () => void) {
	const query = window.matchMedia(COMPACT_WINDOW_QUERY);
	query.addEventListener("change", update);
	return () => query.removeEventListener("change", update);
}

export function useCompactWindow() {
	return useSyncExternalStore(subscribeCompactWindow, isCompactWindow);
}
