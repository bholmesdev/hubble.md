// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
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
