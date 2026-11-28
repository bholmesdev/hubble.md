// @vitest-environment happy-dom

import { act, createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useWindowCommands } from "../src/react.js";
import { getCommandBindings, setCommandBindings } from "../src/registry.js";

it("shares one native listener per phase until its last command unregisters", async () => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	const host = document.createElement("div");
	const root = createRoot(host);
	const add = vi.spyOn(window, "addEventListener");
	const remove = vi.spyOn(window, "removeEventListener");
	const commands = [{ key: "F8", run: vi.fn() }];
	const capture = { key: "capture", capture: true };
	const bubble = { key: "bubble", capture: false };

	function Shortcut({ capture }: { capture: boolean }) {
		useWindowCommands(commands, { scope: "app", capture });
		return null;
	}

	const render = (...shortcuts: (typeof capture)[]) =>
		act(() =>
			root.render(
				createElement(
					Fragment,
					null,
					...shortcuts.map((shortcut) => createElement(Shortcut, shortcut)),
				),
			),
		);
	const listeners = (calls: typeof add.mock.calls) =>
		calls
			.filter(([name]) => name === "keydown")
			.map(([, listener, options]) => ({
				listener,
				capture:
					typeof options === "boolean" ? options : (options?.capture ?? false),
			}));

	try {
		await render(
			capture,
			bubble,
			{ ...capture, key: "extra-capture" },
			{ ...bubble, key: "extra-bubble" },
		);
		const attached = listeners(add.mock.calls);
		expect(attached.map(({ capture }) => capture)).toEqual([true, false]);
		const [captureListener] = attached;

		await render(capture, bubble);
		expect(listeners(remove.mock.calls)).toEqual([]);
		await render(bubble);
		expect(listeners(remove.mock.calls)).toEqual([captureListener]);
		await render();
		expect(listeners(remove.mock.calls)).toEqual(attached);
		await render(bubble);
		expect(listeners(add.mock.calls)).toHaveLength(3);
	} finally {
		await act(() => root.unmount());
		add.mockRestore();
		remove.mockRestore();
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
