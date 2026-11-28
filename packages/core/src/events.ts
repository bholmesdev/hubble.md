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
type ListenOptions = Pick<AddEventListenerOptions, "capture" | "passive">;

export function listen<Name extends string>(
	target: EventTarget,
	name: Name,
	handle: (event: BrowserEvent<Name>) => void,
	{ capture = false, passive }: ListenOptions = {},
) {
	const listener = (event: Event) => handle(event as BrowserEvent<Name>);
	target.addEventListener(name, listener, { capture, passive });
	return () => target.removeEventListener(name, listener, capture);
}

export function useEventListener<Name extends string>(
	target: Target | null | undefined,
	name: Name,
	handle: (event: BrowserEvent<Name>) => void,
	{ capture = false, passive }: ListenOptions = {},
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
		return listen(source, name, (event) => onEvent(event), {
			capture,
			passive,
		});
	}, [target, name, capture, passive]);
}

export function useSubscription<Args extends unknown[], Result = void>(
	subscribe: ((listener: (...args: Args) => Result) => () => void) | null,
	handle: (...args: Args) => Result,
) {
	const onValue = useEffectEvent(handle);
	useEffect(() => subscribe?.((...args) => onValue(...args)), [subscribe]);
}
