// @vitest-environment happy-dom

import { getCommandBindings, setCommandBindings } from "@hubble.md/editor";
import { act, createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useWindowCommands } from "../src/commands.js";
import { useEventListener } from "../src/events.js";

it("dispatches in capture with the latest handler and detaches when the target changes", async () => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	const host = document.createElement("div");
	const first = document.createElement("div");
	const second = document.createElement("div");
	const child = document.createElement("button");
	first.append(child);
	document.body.append(host, first, second);
	const root = createRoot(host);
	const calls: string[] = [];
	child.addEventListener("keydown", () => calls.push("child"));

	function Listener({ target, label }: { target: HTMLElement; label: string }) {
		useEventListener(target, "keydown", () => calls.push(label), {
			capture: true,
		});
		return null;
	}

	const press = (target: HTMLElement) =>
		target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true }));

	try {
		await act(() =>
			root.render(createElement(Listener, { target: first, label: "old" })),
		);
		await act(() =>
			root.render(createElement(Listener, { target: first, label: "current" })),
		);
		press(child);
		expect(calls.splice(0)).toEqual(["current", "child"]);

		await act(() =>
			root.render(createElement(Listener, { target: second, label: "second" })),
		);
		press(child);
		press(second);
		expect(calls.splice(0)).toEqual(["child", "second"]);

		await act(() => root.render(null));
		press(second);
		expect(calls).toEqual([]);
	} finally {
		await act(() => root.unmount());
		for (const node of [host, first, second]) node.remove();
		vi.unstubAllGlobals();
	}
});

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
