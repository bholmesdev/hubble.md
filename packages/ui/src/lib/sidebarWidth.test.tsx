// @vitest-environment happy-dom
import { act } from "react";
// @ts-expect-error This package does not ship @types/react-dom.
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { SidebarFrame } from "../components/Sidebar";
import { getSidebarWidth } from "./sidebarWidth";

afterEach(() => vi.unstubAllGlobals());

it("keeps the current scoped width available between mounted consumers", () => {
	const setItem = vi.fn();
	vi.stubGlobal("localStorage", { getItem: vi.fn(() => "180"), setItem });
	const first = getSidebarWidth("width-lifetime");
	expect(first.get()).toBe(180);
	const changed = vi.fn();
	const unsubscribe = first.subscribe(changed);
	first.set(360);
	unsubscribe();
	expect(getSidebarWidth("width-lifetime").get()).toBe(360);
	expect(changed).toHaveBeenCalledOnce();
	first.commit();
	expect(setItem).toHaveBeenCalledWith(
		"hubble-sidebar-width:width-lifetime",
		"360",
	);
});

it("isolates workspace widths and clamps saved and resized values", () => {
	vi.stubGlobal("localStorage", {
		getItem: vi.fn((key: string) =>
			key.endsWith("width-large") ? "999" : "100",
		),
		setItem: vi.fn(),
	});
	const large = getSidebarWidth("width-large");
	const small = getSidebarWidth("width-small");
	expect(large.get()).toBe(360);
	expect(small.get()).toBe(180);
	large.set(250);
	expect(small.get()).toBe(180);
	large.set(Number.NaN);
	expect(large.get()).toBe(220);
});

it("retains the live width if reading or saving preferences fails", () => {
	vi.stubGlobal("localStorage", {
		getItem() {
			throw Error("Unavailable");
		},
		setItem() {
			throw Error("Unavailable");
		},
	});
	const width = getSidebarWidth("width-unavailable");
	expect(width.get()).toBe(220);
	width.set(300);
	expect(() => width.commit()).not.toThrow();
	expect(getSidebarWidth("width-unavailable").get()).toBe(300);
});

it("commits a live resize when the frame unmounts before pointer-up", async () => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	const setItem = vi.fn();
	vi.stubGlobal("localStorage", { getItem: () => "220", setItem });
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const width = getSidebarWidth("width-interrupted-drag");
	try {
		await act(async () =>
			root.render(
				<SidebarFrame storageScope="width-interrupted-drag">
					Content
				</SidebarFrame>,
			),
		);
		await act(async () => width.set(320));
	} finally {
		await act(async () => root.unmount());
		host.remove();
	}
	expect(setItem).toHaveBeenCalledWith(
		"hubble-sidebar-width:width-interrupted-drag",
		"320",
	);
});
