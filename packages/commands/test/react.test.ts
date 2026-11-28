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
	const originalRun = vi.fn();
	const capture = { key: "capture", capture: true };
	const bubble = { key: "bubble", capture: false };

	type ShortcutProps = {
		capture: boolean;
		enabled?: boolean;
		run?: () => void;
	};
	function Shortcut({ capture, enabled, run = originalRun }: ShortcutProps) {
		useWindowCommands([{ key: "F8", run }], { scope: "app", capture, enabled });
		return null;
	}

	const render = (...shortcuts: (ShortcutProps & { key: string })[]) =>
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

		const currentRun = vi.fn();
		await render({ ...bubble, run: currentRun });
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "F8" }));
		expect(currentRun).toHaveBeenCalledOnce();
		expect(originalRun).not.toHaveBeenCalled();
		expect(listeners(add.mock.calls)).toHaveLength(3);

		await render({ ...bubble, capture: true });
		const active = listeners(add.mock.calls).at(-1);
		expect(active?.capture).toBe(true);
		expect(listeners(remove.mock.calls).at(-1)?.capture).toBe(false);
		await render({ ...bubble, capture: true, enabled: false });
		expect(listeners(remove.mock.calls).at(-1)).toEqual(active);
		expect(listeners(add.mock.calls)).toHaveLength(4);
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
