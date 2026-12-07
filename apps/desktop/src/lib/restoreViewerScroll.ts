import { recallScroll, setScrollContainer } from "./scrollMemory";

// Bound retries while the editor lays out the reopened note.
const RESTORE_FRAMES = 60;

let frame = 0;

/** Retry while the editor lays out the reopened note. */
export function restoreViewerScroll(
	path: string | null,
	container: HTMLElement | null,
) {
	cancelAnimationFrame(frame);
	setScrollContainer(container);
	if (!path || !container) return;

	const target = recallScroll(path);
	if (target === undefined || target <= 0) return;

	let attempts = 0;
	const apply = () => {
		container.scrollTop = target;
		attempts += 1;
		if (container.scrollTop < target && attempts < RESTORE_FRAMES) {
			frame = requestAnimationFrame(apply);
		}
	};
	frame = requestAnimationFrame(apply);
}
