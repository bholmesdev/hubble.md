export const MIN_SIDEBAR_WIDTH = 180;
export const MAX_SIDEBAR_WIDTH = 360;
const DEFAULT_SIDEBAR_WIDTH = 220;

type SidebarWidth = {
	get: () => number;
	subscribe: (listener: () => void) => () => void;
	set: (width: number) => void;
	commit: () => void;
};
const widths = new Map<string, SidebarWidth>();

/** Width belongs to the workspace, even when its sidebar is unmounted. */
export function getSidebarWidth(storageScope?: string | null): SidebarWidth {
	const key = storageScope
		? `hubble-sidebar-width:${storageScope}`
		: "hubble-sidebar-width";
	const existing = widths.get(key);
	if (existing) return existing;
	let width = readWidth(key);
	const listeners = new Set<() => void>();
	const model: SidebarWidth = {
		get: () => width,
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		set(next) {
			const clamped = clamp(next);
			if (width === clamped) return;
			width = clamped;
			for (const listener of listeners) listener();
		},
		commit() {
			try {
				if (typeof localStorage !== "undefined")
					localStorage.setItem(key, String(width));
			} catch {
				/* Keep the live width usable when storage is unavailable. */
			}
		},
	};
	widths.set(key, model);
	return model;
}

function clamp(width: number) {
	return Number.isFinite(width)
		? Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, width))
		: DEFAULT_SIDEBAR_WIDTH;
}
function readWidth(key: string) {
	try {
		const saved =
			typeof localStorage === "undefined" ? null : localStorage.getItem(key);
		return saved === null
			? DEFAULT_SIDEBAR_WIDTH
			: clamp(Number.parseInt(saved, 10));
	} catch {
		return DEFAULT_SIDEBAR_WIDTH;
	}
}
