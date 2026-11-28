import { useCallback } from "react";
import { useSubscription } from "./events.js";

type ResizeTarget = Element | { readonly current: Element | null } | null;

function resolveElement(target: ResizeTarget) {
	return target && "current" in target ? target.current : target;
}

function observeSize(
	element: Element,
	handle: (entry: ResizeObserverEntry) => void,
) {
	const observer = new ResizeObserver(([entry]) => {
		if (entry) handle(entry);
	});
	observer.observe(element);
	return () => observer.disconnect();
}

function noop() {}

export function useResizeObserver(
	target: ResizeTarget,
	handle: (entry: ResizeObserverEntry) => void,
) {
	const subscribe = useCallback(
		(listener: (entry: ResizeObserverEntry) => void) => {
			const element = resolveElement(target);
			return element ? observeSize(element, listener) : noop;
		},
		[target],
	);
	useSubscription(subscribe, handle);
}

export function useElementMeasurement<Value>(
	target: ResizeTarget,
	measure: (element: Element) => Value,
	handle: (value: Value | null) => void,
) {
	useResizeObserver(target, ({ target: element }) => handle(measure(element)));
	const readMeasurement = useCallback(
		(listener: (value: Value | null) => void) => {
			const element = resolveElement(target);
			listener(element ? measure(element) : null);
			return noop;
		},
		[target, measure],
	);
	useSubscription(readMeasurement, handle);
}
