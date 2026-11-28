// @vitest-environment happy-dom

import { act, createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useWindowCommands } from "../src/react.js";
import { getCommandBindings, setCommandBindings } from "../src/registry.js";

it("gives an overlapping named shortcut to the closest enabled scope regardless of registration order", async () => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const calls: string[] = [];
	const bindings = getCommandBindings();
	setCommandBindings({ ...bindings, "app.find": "F8" });

	function Shortcut({
		scope,
		active = true,
	}: {
		scope: "app" | "editor" | "dialog";
		active?: boolean;
	}) {
		useWindowCommands(
			[
				{
					command: "app.find",
					enabled: () => active,
					run: () => calls.push(scope),
				},
			],
			{ scope },
		);
		return null;
	}

	function Shortcuts({ dialog, editor }: { dialog: boolean; editor: boolean }) {
		return createElement(
			Fragment,
			null,
			createElement(Shortcut, { scope: "app" }),
			createElement(Shortcut, { scope: "editor", active: editor }),
			createElement(Shortcut, { scope: "dialog", active: dialog }),
		);
	}

	const press = () => {
		const event = new KeyboardEvent("keydown", { key: "F8", cancelable: true });
		window.dispatchEvent(event);
		expect(event.defaultPrevented).toBe(true);
	};

	try {
		await act(() =>
			root.render(createElement(Shortcuts, { dialog: true, editor: true })),
		);
		press();
		await act(() =>
			root.render(createElement(Shortcuts, { dialog: false, editor: true })),
		);
		press();
		await act(() =>
			root.render(createElement(Shortcuts, { dialog: false, editor: false })),
		);
		press();
		expect(calls).toEqual(["dialog", "editor", "app"]);
	} finally {
		await act(() => root.unmount());
		host.remove();
		setCommandBindings(bindings);
		vi.unstubAllGlobals();
	}
});
