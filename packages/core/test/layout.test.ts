// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useResizeObserver } from "../src/layout.js";

it("uses the current callback and disconnects when observation moves or ends", async () => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	const observers: ResizeObserverStub[] = [];
	class ResizeObserverStub {
		observe = vi.fn();
		disconnect = vi.fn();

		constructor(readonly notify: (entries: ResizeObserverEntry[]) => void) {
			observers.push(this);
		}
	}
	vi.stubGlobal("ResizeObserver", ResizeObserverStub);
	const root = createRoot(document.createElement("div"));
	const first = document.createElement("div");
	const second = document.createElement("div");
	const old = vi.fn();
	const current = vi.fn();
	type Props = Parameters<typeof useResizeObserver>;
	function Listener({
		target,
		handle,
	}: {
		target: Props[0];
		handle: Props[1];
	}) {
		useResizeObserver(target, handle);
		return null;
	}
	const render = (target: Props[0], handle: Props[1]) =>
		act(() => root.render(createElement(Listener, { target, handle })));

	try {
		await render(first, old);
		await render(first, current);
		expect(observers).toHaveLength(1);
		expect(observers[0].observe).toHaveBeenCalledWith(first);
		const entry: ResizeObserverEntry = {
			target: first,
			contentRect: first.getBoundingClientRect(),
			borderBoxSize: [],
			contentBoxSize: [],
			devicePixelContentBoxSize: [],
		};
		observers[0].notify([entry]);
		expect(old).not.toHaveBeenCalled();
		expect(current).toHaveBeenCalledWith(entry);

		await render({ current: second }, current);
		expect(observers[0].disconnect).toHaveBeenCalledOnce();
		expect(observers[1].observe).toHaveBeenCalledWith(second);
		await render(null, current);
		expect(observers[1].disconnect).toHaveBeenCalledOnce();
		expect(observers).toHaveLength(2);

		await render(second, current);
		await act(() => root.render(null));
		expect(observers[2].disconnect).toHaveBeenCalledOnce();
	} finally {
		await act(() => root.unmount());
		vi.unstubAllGlobals();
	}
});
