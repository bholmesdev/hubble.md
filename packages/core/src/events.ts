import { useSubscription as useObservableSubscription } from "observable-hooks";
import { useCallback, useMemo } from "react";
import { EMPTY, Observable } from "rxjs";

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
	const subscribe = useCallback(
		(listener: (event: BrowserEvent<Name>) => void) => {
			const source =
				target === "window"
					? window
					: target === "document"
						? document
						: target && "current" in target
							? target.current
							: target;
			return source
				? listen(source, name, listener, { capture, passive })
				: noop;
		},
		[target, name, capture, passive],
	);
	useSubscription(subscribe, handle);
}

type Delivery<Args, Result> = {
	args: Args;
	reply?: { value: Result } | { error: unknown };
};

function noop() {}

export function useSubscription<Args extends unknown[], Result = void>(
	subscribe: ((listener: (...args: Args) => Result) => () => void) | null,
	handle: (...args: Args) => Result,
) {
	const events = useMemo(
		() =>
			subscribe
				? new Observable<Delivery<Args, Result>>((observer) =>
						subscribe((...args) => {
							const delivery: Delivery<Args, Result> = { args };
							observer.next(delivery);
							if (delivery.reply && "error" in delivery.reply)
								throw delivery.reply.error;
							return delivery.reply?.value as Result;
						}),
					)
				: EMPTY,
		[subscribe],
	);

	useObservableSubscription(events, (delivery) => {
		// Some sources use the listener's return value or handle thrown errors.
		try {
			delivery.reply = { value: handle(...delivery.args) };
		} catch (error) {
			delivery.reply = { error };
		}
	});
}
