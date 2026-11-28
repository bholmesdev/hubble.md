import { useEffect, useEffectEvent } from "react";

type ResizeTarget = Element | { readonly current: Element | null } | null;

function resolveElement(target: ResizeTarget) {
	return target && "current" in target ? target.current : target;
}

export function useResizeObserver(
	target: ResizeTarget,
	handle: (entry: ResizeObserverEntry) => void,
) {
	const onResize = useEffectEvent(handle);
	useEffect(() => {
		const element = resolveElement(target);
		if (!element) return;
		const observer = new ResizeObserver(([entry]) => {
			if (entry) onResize(entry);
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, [target]);
}

export function useElementMeasurement<Value>(
	target: ResizeTarget,
	measure: (element: Element) => Value,
	handle: (value: Value | null) => void,
) {
	const onMeasure = useEffectEvent(handle);
	useResizeObserver(target, (entry) => handle(measure(entry.target)));
	useEffect(() => {
		const element = resolveElement(target);
		onMeasure(element ? measure(element) : null);
	}, [target, measure]);
}
