import { useCallback, useSyncExternalStore } from "react";

type ReadResult<T> =
	| { status: "pending" }
	| { status: "ready"; value: T }
	| { status: "error"; error: unknown };

type ReadResource<T> = {
	getSnapshot: (key: string) => ReadResult<T>;
	subscribe: (key: string, notify: () => void) => () => void;
};

type Read<T> = {
	result: ReadResult<T>;
	listeners: Set<() => void>;
};

const pending = { status: "pending" } as const;

export function useReadResource<T>(
	resource: ReadResource<T>,
	key: string | null,
): ReadResult<T> {
	const subscribe = useCallback(
		(notify: () => void) =>
			key === null ? () => {} : resource.subscribe(key, notify),
		[key, resource],
	);
	return useSyncExternalStore(subscribe, () =>
		key === null ? pending : resource.getSnapshot(key),
	);
}

/** Share a read among current subscribers and release its result on last unsubscribe. */
export function createReadResource<T>(
	load: (key: string) => Promise<T>,
): ReadResource<T> {
	const reads = new Map<string, Read<T>>();

	async function start(key: string, read: Read<T>) {
		try {
			read.result = { status: "ready", value: await load(key) };
		} catch (error) {
			read.result = { status: "error", error };
		}
		for (const notify of read.listeners) notify();
	}

	return {
		getSnapshot: (key) => reads.get(key)?.result ?? pending,
		subscribe(key, notify) {
			const existing = reads.get(key);
			const read = existing ?? { result: pending, listeners: new Set() };
			const listener = () => notify();
			read.listeners.add(listener);
			if (!existing) {
				reads.set(key, read);
				void start(key, read);
			}
			return () => {
				if (read.listeners.delete(listener) && read.listeners.size === 0) {
					reads.delete(key);
				}
			};
		},
	};
}
