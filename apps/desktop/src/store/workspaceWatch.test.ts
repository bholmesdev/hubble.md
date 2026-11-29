import { afterEach, expect, it, vi } from "vitest";
import type { WorkspaceWatchEvent } from "../desktopApi/types";
import { createDesktopApi, loadStoreActions } from "./testUtils";

afterEach(() => vi.unstubAllGlobals());

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((finish) => {
		resolve = finish;
	});
	return { promise, resolve };
}

it("retires a pending watcher and drops queued changes after switching workspaces", async () => {
	const firstStart = deferred<number>();
	const firstUpdate = deferred<null>();
	type Listener = (event: WorkspaceWatchEvent) => void;
	const listeners = new Set<Listener>();
	const api = {
		...createDesktopApi(),
		startWorkspaceWatcher: vi.fn(async (path: string) =>
			path === "/first" ? firstStart.promise : 2,
		),
		stopWorkspaceWatcher: vi.fn(async (_generation: number) => {}),
		onWorkspaceChanged: (listener: Listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
	api.sidebarDeltaForPath.mockImplementationOnce(() => firstUpdate.promise);
	const { workspacePathStore } = await loadStoreActions(api);
	const { watchOpenWorkspace } = await import("./workspaceWatch");

	workspacePathStore.set("/first");
	const dispose = watchOpenWorkspace();
	try {
		expect(api.startWorkspaceWatcher.mock.calls).toEqual([["/first"]]);
		for (const listener of listeners) {
			listener({ kind: "paths", paths: ["/first/a.md", "/first/b.md"] });
		}
		await vi.waitFor(() =>
			expect(api.sidebarDeltaForPath).toHaveBeenCalledWith(
				"/first",
				"/first/a.md",
			),
		);

		workspacePathStore.set("/second");
		await vi.waitFor(() =>
			expect(api.startWorkspaceWatcher.mock.calls).toEqual([
				["/first"],
				["/second"],
			]),
		);
		expect(listeners.size).toBe(1);
		firstStart.resolve(1);
		firstUpdate.resolve(null);
		await vi.waitFor(() =>
			expect(api.stopWorkspaceWatcher.mock.calls).toEqual([[1]]),
		);
		expect(api.sidebarDeltaForPath).toHaveBeenCalledTimes(1);
		for (const listener of listeners) {
			listener({ kind: "paths", paths: ["/second/c.md"] });
		}
		await vi.waitFor(() =>
			expect(api.sidebarDeltaForPath.mock.calls).toEqual([
				["/first", "/first/a.md"],
				["/second", "/second/c.md"],
			]),
		);
	} finally {
		dispose();
	}
	expect(listeners.size).toBe(0);
	expect(api.stopWorkspaceWatcher.mock.calls).toEqual([[1], [2]]);
});
