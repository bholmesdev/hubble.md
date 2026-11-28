import { afterEach, expect, it, vi } from "vitest";
import { createDesktopApi, loadStoreActions } from "./testUtils";

afterEach(() => vi.unstubAllGlobals());

it.each([
	"left",
	"right",
] as const)("the %s button dispatches priority and close transitions through the shared store", async (side) => {
	const app = await loadStoreActions(createDesktopApi());
	const { workspaceLayout, toggleSidebar } = await import("../lib/layout");
	workspaceLayout.set({
		...workspaceLayout.get(),
		width: 879,
		sidebarWidth: 220,
	});
	await app.openNewTabPage();
	app.uiStore.set((ui) => ({
		...ui,
		sidebars: { mode: "docked", open: side === "right" ? "left" : "right" },
		rightSidebarWidth: 360,
	}));
	const toggle = () => toggleSidebar(side);
	toggle();
	expect(app.uiStore.get().sidebars).toEqual({ mode: "docked", open: side });
	toggle();
	expect(app.uiStore.get().sidebars).toEqual({ mode: "docked", open: "none" });
});

it("opening another file-sidebar view uses the same reducer", async () => {
	const app = await loadStoreActions(createDesktopApi());
	const { workspaceLayout } = await import("../lib/layout");
	workspaceLayout.set({
		...workspaceLayout.get(),
		width: 700,
		sidebarWidth: 220,
	});
	app.uiStore.set((ui) => ({
		...ui,
		sidebars: { mode: "docked", open: "right" },
		rightSidebarWidth: 360,
	}));
	app.toggleSidebarView("inbox");
	expect(app.uiStore.get()).toMatchObject({
		sidebars: { mode: "docked", open: "left" },
		sidebarView: "inbox",
	});
});

it("keeps the saved preference format while hydrating and serializing machine state", async () => {
	const app = await loadStoreActions(
		createDesktopApi(),
		JSON.stringify({ ui: { sidebarOpen: true } }),
	);
	expect(app.uiStore.get().sidebars).toEqual({ mode: "docked", open: "left" });
	const { serialize } = await import("./persistence");
	expect(serialize(app.appStore.get()).ui).toMatchObject({
		sidebarOpen: true,
	});
});
