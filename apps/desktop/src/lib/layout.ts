import { getSidebarWidth } from "@hubble.md/ui";
import { store } from "@simplestack/store";
import { useStoreValue } from "@simplestack/store/react";
import { sidebarsStore, uiStore, workspacePathStore } from "../store/state";

import { reduceSidebars, type Side, type SidebarEvent } from "./sidebarMachine";

// Presentation includes exiting panels; reducer state tracks only logically open panels.
type WorkspaceMode = "wide" | "compact";
export const workspaceLayout = store({
	mode: "wide" as WorkspaceMode,
	width: 1200,
	sidebarWidth: 220,
	trafficLightInset: 70,
});

export function isCompactWorkspace() {
	return workspaceLayout.get().mode === "compact";
}
export function useCompactWorkspace() {
	return useStoreValue(workspaceLayout, (layout) => layout.mode === "compact");
}

export function openSidebar(side: Side) {
	dispatch({ type: "OPEN", side, bounds: bounds() });
}
export function closeSidebar(side: Side) {
	dispatch({ type: "CLOSE", side });
}
export function toggleSidebar(side: Side) {
	dispatch({ type: "TOGGLE", side, bounds: bounds() });
}

/** Measure space as if all open sidebars were docked, so entering overlay mode
 * cannot undo its own breakpoint. CSS owns the shared threshold. */
export function observeWorkspaceLayout(marker: HTMLSpanElement | null) {
	const container = marker?.parentElement;
	if (!marker || !container) return;
	let measured = false;
	const update = () => {
		const mode = getComputedStyle(marker.firstElementChild ?? marker)
			.getPropertyValue("--workspace-mode")
			.trim() as WorkspaceMode;
		if (mode !== "wide" && mode !== "compact") return;

		const previousWidth = workspaceLayout.get().width;
		const width = container.getBoundingClientRect().width;
		workspaceLayout.set({
			mode,
			width,
			trafficLightInset:
				Number.parseFloat(
					getComputedStyle(document.documentElement).getPropertyValue(
						"--hubble-traffic-light-inset",
					),
				) || 70,
			sidebarWidth: getSidebarWidth(workspacePathStore.get()).get(),
		});
		if (!measured) {
			dispatch({
				type: "RESTORE",
				open: uiStore.get().sidebars.open,
				bounds: bounds(),
			});
			measured = true;
		} else dispatch({ type: "RESIZE", previousWidth, bounds: bounds() });
	};
	let unsubscribeWidth: () => void = () => {};
	const followWorkspace = () => {
		unsubscribeWidth();
		unsubscribeWidth = getSidebarWidth(workspacePathStore.get()).subscribe(
			update,
		);
		update();
	};
	const unsubscribeWorkspace = workspacePathStore.subscribe(followWorkspace);
	followWorkspace();
	const observer = new ResizeObserver(update);
	observer.observe(container);
	observer.observe(marker);
	const sidebarWidthObserver = new MutationObserver(update);
	sidebarWidthObserver.observe(document.documentElement, {
		attributes: true,
		attributeFilter: ["style"],
	});
	return () => {
		unsubscribeWorkspace();
		unsubscribeWidth();
		observer.disconnect();
		sidebarWidthObserver.disconnect();
	};
}

function bounds() {
	const layout = workspaceLayout.get();
	return {
		width: layout.width,
		leftWidth: layout.sidebarWidth,
		rightWidth: uiStore.get().rightSidebarWidth,
	};
}
function dispatch(event: SidebarEvent) {
	const state = sidebarsStore.get();
	const next = reduceSidebars(state, event);
	if (next !== state) sidebarsStore.set(next);
}
