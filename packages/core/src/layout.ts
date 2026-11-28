import { useEffect, useEffectEvent } from "react";

type ResizeTarget = Element | { readonly current: Element | null } | null;

export function useResizeObserver(
	target: ResizeTarget,
	handle: (entry: ResizeObserverEntry) => void,
) {
	const onResize = useEffectEvent(handle);
	useEffect(() => {
		const element = target && "current" in target ? target.current : target;
		if (!element) return;
		const observer = new ResizeObserver(([entry]) => {
			if (entry) onResize(entry);
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, [target]);
}
