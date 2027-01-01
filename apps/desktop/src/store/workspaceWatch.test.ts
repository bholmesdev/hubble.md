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

it("only offers a folder picker for a missing folder and clears stale warnings", async () => {
	vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
		callback(0),
	);
	let emit!: (event: WorkspaceWatchEvent) => void;
	const api = {
		...createDesktopApi(),
		openFolderPicker: vi.fn(async () => null),
		startWorkspaceWatcher: vi.fn(async () => 1),
		stopWorkspaceWatcher: vi.fn(async () => {}),
		onWorkspaceChanged(listener: typeof emit) {
			emit = listener;
			return () => {};
		},
	};
	const { workspacePathStore } = await loadStoreActions(api);
	const { toast } = await import("sonner");
	const { watchOpenWorkspace } = await import("./workspaceWatch");
	workspacePathStore.set("/test/Documents");
	const dispose = watchOpenWorkspace();
	try {
		emit({ kind: "warning", reason: "incomplete" });
		await vi.waitFor(() => expect(toast.getToasts()).toHaveLength(1));
		const warning = toast.getToasts()[0];
		if (!("title" in warning)) throw Error("Expected a visible warning");
		expect(warning.title).toContain("Documents");
		expect(warning.description).toContain("try again");
		expect(warning.duration).toBe(Infinity);
		expect(warning.closeButton).toBe(true);
		expect(warning.action).toBeUndefined();
		expect(warning.description).not.toContain("smaller folder");
		emit({ kind: "recovered" });
		await vi.waitFor(() => expect(toast.getToasts()).toHaveLength(0));
		emit({ kind: "warning", reason: "unavailable" });
		await vi.waitFor(() => expect(toast.getToasts()).toHaveLength(1));
		const missing = toast.getToasts()[0];
		if (!("action" in missing)) throw Error("Missing action");
		const action = missing.action;
		if (!action || typeof action !== "object" || !("onClick" in action))
			throw Error("Missing action");
		action.onClick({} as React.MouseEvent<HTMLButtonElement>);
		expect(api.openFolderPicker).toHaveBeenCalledOnce();
		workspacePathStore.set("/other");
		await vi.waitFor(() => expect(toast.getToasts()).toHaveLength(0));
	} finally {
		dispose();
	}
});

it("keeps a mismatched folder paused until recovery and ignores stale retries", async () => {
	vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
		callback(0),
	);
	let emit!: (event: WorkspaceWatchEvent) => void;
	const pending = deferred<boolean>();
	const api = {
		...createDesktopApi(),
		startWorkspaceWatcher: vi.fn(async () => 7),
		stopWorkspaceWatcher: vi.fn(async () => {}),
		resumeWorkspaceWatcher: vi.fn(() => pending.promise),
		onWorkspaceChanged(listener: typeof emit) {
			emit = listener;
			return () => {};
		},
	};
	const { workspacePathStore } = await loadStoreActions(api);
	const { toast } = await import("sonner");
	const { watchOpenWorkspace } = await import("./workspaceWatch");
	workspacePathStore.set("/test/Notes");
	const dispose = watchOpenWorkspace();
	try {
		emit({ kind: "warning", reason: "mismatch" });
		await vi.waitFor(() => expect(toast.getToasts()).toHaveLength(1));
		const warning = toast.getToasts()[0];
		if (
			!("action" in warning) ||
			!warning.action ||
			typeof warning.action !== "object" ||
			!("onClick" in warning.action)
		)
			throw Error("Missing action");
		const action = warning.action;
		expect(action.label).toBe("Resume watching");
		const event = {
			preventDefault: vi.fn(),
		} as unknown as React.MouseEvent<HTMLButtonElement>;
		action.onClick(event);
		action.onClick(event);
		expect(event.preventDefault).toHaveBeenCalled();
		expect(api.resumeWorkspaceWatcher.mock.calls).toEqual([[7]]);
		pending.resolve(false);
		await vi.waitFor(() =>
			expect(toast.getToasts()[0]).toMatchObject({
				description: expect.stringContaining("still can’t verify"),
			}),
		);
		emit({ kind: "recovered" });
		await vi.waitFor(() => expect(toast.getToasts()).toHaveLength(0));
		workspacePathStore.set("/other");
		action.onClick(event);
		expect(api.resumeWorkspaceWatcher).toHaveBeenCalledOnce();
	} finally {
		dispose();
	}
});
