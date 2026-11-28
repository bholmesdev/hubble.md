import { useEffect, useEffectEvent } from "react";

type Target =
	| EventTarget
	| "window"
	| "document"
	| {
			readonly current: EventTarget | null;
	  };

type BrowserEvent<Name extends string> = Name extends keyof WindowEventMap
	? WindowEventMap[Name]
	: Event;

export function useEventListener<Name extends string>(
	target: Target | null | undefined,
	name: Name,
	handle: (event: BrowserEvent<Name>) => void,
	{ capture = false, passive }: { capture?: boolean; passive?: boolean } = {},
) {
	const onEvent = useEffectEvent(handle);
	useEffect(() => {
		if (!target) return;
		const source =
			target === "window"
				? window
				: target === "document"
					? document
					: "current" in target
						? target.current
						: target;
		if (!source) return;
		const listener = (event: Event) => onEvent(event as BrowserEvent<Name>);
		source.addEventListener(name, listener, { capture, passive });
		return () => source.removeEventListener(name, listener, capture);
	}, [target, name, capture, passive]);
}

export function useSubscription<Value>(
	subscribe: (listener: (value: Value) => void) => () => void,
	handle: (value: Value) => void,
) {
	const onValue = useEffectEvent(handle);
	useEffect(() => subscribe((value) => onValue(value)), [subscribe]);
}
