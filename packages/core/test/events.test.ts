// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useEventListener, useSubscription } from "../src/events.js";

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

it("delivers initial and subsequent values with the current handler and preserves its result", async () => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	const root = createRoot(document.createElement("div"));
	let listener: ((value: string) => string) | undefined;
	const initial: string[] = [];
	const subscribe = vi.fn((handle: (value: string) => string) => {
		listener = handle;
		initial.push(handle("initial"));
		return () => {
			listener = undefined;
		};
	});

	function Receiver({ prefix }: { prefix: string }) {
		useSubscription(subscribe, (value) => prefix + value);
		return null;
	}

	try {
		await act(() => root.render(createElement(Receiver, { prefix: "old:" })));
		expect(initial).toEqual(["old:initial"]);
		await act(() => root.render(createElement(Receiver, { prefix: "new:" })));
		expect(listener?.("event")).toBe("new:event");
		expect(subscribe).toHaveBeenCalledOnce();
		await act(() => root.render(null));
		expect(listener).toBeUndefined();
	} finally {
		await act(() => root.unmount());
		vi.unstubAllGlobals();
	}
});
