// Match the editor-space container query in index.css.
export const MIN_EDITOR_WIDTH = 300;
export type Side = "left" | "right";
export type SidebarState =
	| { mode: "docked"; open: "none" | Side | "both" }
	| { mode: "overlay"; open: Side };
export type SidebarBounds = {
	width: number;
	leftWidth: number;
	rightWidth: number;
};
export type SidebarEvent =
	| { type: "TOGGLE" | "OPEN"; side: Side; bounds: SidebarBounds }
	| { type: "CLOSE"; side: Side }
	| { type: "RESIZE"; bounds: SidebarBounds; previousWidth: number }
	| { type: "RESTORE"; open: SidebarState["open"]; bounds: SidebarBounds };
export function isSidebarOpen(state: SidebarState, side: Side) {
	return state.open === side || state.open === "both";
}
export const fileSidebarOpen = (state: SidebarState) =>
	isSidebarOpen(state, "left");
export const rightSidebarOpen = (state: SidebarState) =>
	isSidebarOpen(state, "right");
export function reduceSidebars(
	state: SidebarState,
	event: SidebarEvent,
): SidebarState {
	const next = transition(state, event);
	return next.mode === state.mode && next.open === state.open ? state : next;
}

function transition(state: SidebarState, event: SidebarEvent): SidebarState {
	if (
		event.type === "CLOSE" ||
		(event.type === "TOGGLE" && isSidebarOpen(state, event.side))
	) {
		if (!isSidebarOpen(state, event.side)) return state;
		return {
			mode: "docked",
			open:
				state.open === "both"
					? event.side === "left"
						? "right"
						: "left"
					: "none",
		};
	}
	if (event.type === "RESTORE") {
		// Reopening an overlay requires an explicit press, rather than merely restoring a preference.
		return fits(event.open, event.bounds)
			? arrange(event.open, event.bounds)
			: { mode: "docked", open: "none" };
	}
	if (event.type === "RESIZE") {
		if (
			state.mode === "docked" &&
			event.bounds.width < event.previousWidth &&
			!fits(state.open, event.bounds)
		)
			return { mode: "docked", open: "none" };
		return arrange(state.open, event.bounds);
	}
	const other = event.side === "left" ? "right" : "left";
	const open =
		isSidebarOpen(state, other) && fits("both", event.bounds)
			? "both"
			: event.side;
	return arrange(open, event.bounds);
}

function fits(open: SidebarState["open"], bounds: SidebarBounds) {
	return (
		bounds.width -
			(open === "left" || open === "both" ? bounds.leftWidth : 0) -
			(open === "right" || open === "both" ? bounds.rightWidth : 0) >=
		MIN_EDITOR_WIDTH
	);
}
function arrange(
	open: SidebarState["open"],
	bounds: SidebarBounds,
): SidebarState {
	if (open === "none" || fits(open, bounds)) return { mode: "docked", open };
	return open === "both"
		? { mode: "docked", open: "none" }
		: { mode: "overlay", open };
}
