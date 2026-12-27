import type { WorkspaceWatchEvent } from "../src/desktopApi/types";
import { FileSubscriptions } from "./fileSubscriptions";
import { watchHubbleSync } from "./hubbleSync";
import {
	type WatchFactory,
	type WatchHandle,
	watchWorkspace,
} from "./workspaceWatcher";

/** Tracks the selected workspace even if native file watching is unavailable. */
export class WorkspaceSession {
	readonly files = new FileSubscriptions();
	private current: {
		root: string;
		generation: number;
		watcher: WatchHandle | null;
	} | null = null;
	private generation = 0;
	constructor(
		private onChange: (change: WorkspaceWatchEvent) => void,
		private watch?: WatchFactory,
	) {}
	get root() {
		return this.current?.root;
	}
	start(root: string) {
		// Strict Mode can start twice before the older effect cleans up. Each start needs its own ID.
		this.clear();
		const generation = this.generation;
		const notify = (event: WorkspaceWatchEvent) => {
			if (this.current?.generation === generation) this.onChange(event);
		};
		const native = () =>
			watchWorkspace(
				root,
				(paths) => notify({ kind: "paths", paths }),
				(reason) => {
					if (this.current?.generation !== generation) return;
					if (reason === "watch-error") this.current.watcher = null;
					this.onChange({ kind: "refresh" });
				},
				this.watch,
			);
		const session: NonNullable<typeof this.current> = {
			root,
			generation,
			watcher: null,
		};
		this.current = session;
		// Only macOS ships the daemon. Keep the native watcher available when
		// the shared daemon cannot start or speaks an incompatible protocol.
		if (process.platform === "darwin" && !this.watch) {
			session.watcher = watchHubbleSync(root, this.files, notify, (error) => {
				if (this.current !== session) return;
				this.files.setWorkspace();
				session.watcher = native();
				notify({
					kind: "warning",
					message: error instanceof Error ? error.message : String(error),
				});
				notify({ kind: "refresh" });
			});
		} else {
			session.watcher = native();
		}
		return generation;
	}
	stop(generation: number) {
		if (this.current?.generation === generation) this.clear();
	}
	close() {
		this.files.clear();
		this.clear();
	}
	private clear() {
		this.generation++;
		this.current?.watcher?.close();
		this.current = null;
		this.files.setWorkspace();
	}
}
