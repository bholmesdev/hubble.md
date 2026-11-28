// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";

let dispose: (() => void) | undefined;
afterEach(() => {
	dispose?.();
	dispose = undefined;
	document.body.replaceChildren();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

it.each([
	{ left: 180, right: 720, open: "both" },
	{ left: 360, right: 600, open: "left" },
] as const)("uses saved $left px width while the file sidebar is unmounted", async ({
	left,
	right,
	open,
}) => {
	vi.resetModules();
	localStorage.clear();
	const workspace = `/workspace/width-${left}`;
	localStorage.setItem(`hubble-sidebar-width:${workspace}`, String(left));
	let resize = () => {};
	vi.stubGlobal(
		"ResizeObserver",
		class {
			constructor(callback: () => void) {
				resize = callback;
			}
			observe() {}
			disconnect() {}
		},
	);
	const { appStore, sidebarsStore, uiStore } = await import("../store/state");
	const { observeWorkspaceLayout, toggleSidebar, workspaceLayout } =
		await import("./layout");
	const { getSidebarWidth } = await import("@hubble.md/ui");
	appStore.set((state) => ({
		...state,
		workspace: { ...state.workspace, workspacePath: workspace },
	}));
	uiStore.set((ui) => ({
		...ui,
		sidebars: { mode: "docked", open: "right" },
		rightSidebarWidth: right,
	}));
	const container = document.createElement("main");
	const marker = document.createElement("span");
	marker.style.setProperty("--workspace-mode", "wide");
	container.append(marker);
	document.body.append(container);
	// happy-dom has no layout engine; supply the browser measurement at its boundary.
	let measuredWidth = 1200;
	vi.spyOn(container, "getBoundingClientRect").mockImplementation(
		() => ({ width: measuredWidth }) as DOMRect,
	);
	dispose = observeWorkspaceLayout(marker);
	toggleSidebar("left");
	expect(sidebarsStore.get()).toEqual({ mode: "docked", open });
	expect(workspaceLayout.get().sidebarWidth).toBe(left);
	// Remounting the observer must restore the same legal state from the saved width.
	dispose?.();
	dispose = observeWorkspaceLayout(marker);
	expect(sidebarsStore.get()).toEqual({ mode: "docked", open });
	const width = getSidebarWidth(workspace);
	width.set(200);
	expect(workspaceLayout.get().sidebarWidth).toBe(200);
	measuredWidth = 400;
	marker.style.setProperty("--workspace-mode", "compact");
	resize();
	expect(sidebarsStore.get()).toEqual({ mode: "docked", open: "none" });
	expect(workspaceLayout.get().mode).toBe("compact");
	dispose?.();
	dispose = undefined;
	width.set(300);
	expect(workspaceLayout.get().sidebarWidth).toBe(200);
});
