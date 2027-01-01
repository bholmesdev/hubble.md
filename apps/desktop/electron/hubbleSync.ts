import { lstat } from "node:fs/promises";
import path from "node:path";
import {
	DaemonOwner,
	type FolderInfo,
	FolderView,
	HubbleSync,
} from "@hubble-sync/client";
import chokidar from "chokidar";
import type { WorkspaceWatchEvent } from "../src/desktopApi/types";
import type { FileSubscriptions } from "./fileSubscriptions";
import { ignoreConfigFiles, isIgnoredWorkspacePath } from "./workspaceSidebar";
import {
	createPathCoalescer,
	normalizeEventPath,
	type WatchHandle,
	watchWorkspace,
} from "./workspaceWatcher";

export const syncOwner = new DaemonOwner();

export function watchHubbleSync(
	root: string,
	files: FileSubscriptions,
	notify: (event: WorkspaceWatchEvent) => void,
	onError: (error: unknown) => void,
): WatchHandle & { resume(): Promise<boolean> } {
	let resume: (() => Promise<boolean>) | undefined;
	const controller = new AbortController();
	const { signal } = controller;
	async function run() {
		const client = await HubbleSync.connect({
			owner: syncOwner,
			binary: () => {
				const dev =
					process.defaultApp || process.env.HUBBLE_DESKTOP_FORCE_DEV === "1";
				const resources = dev
					? path.resolve(import.meta.dirname, "..")
					: process.resourcesPath;
				return path.join(
					resources,
					"native",
					process.platform === "win32" ? "hubble.exe" : "hubble",
				);
			},
		});
		let status: FolderInfo["status"] | undefined;
		let hints: WatchHandle | null = null;
		try {
			if (signal.aborted) return;
			const folder = await client.openFolder(root, { persistent: false });
			resume = async () => {
				if (signal.aborted || status !== "mismatch") return false;
				return (await folder.resume()).status === "available";
			};
			let view: FolderView | undefined;
			let paused = false;
			for await (const update of folder.subscribe({
				signal,
				reconnect: false,
			})) {
				if (signal.aborted) break;
				if (update.type === "snapshot") {
					view = new FolderView(update);
				}
				// Advance the view even while paused. A resumed folder gets a full refresh.
				const changes =
					update.type === "batch" ? view?.apply(update) : undefined;
				const previousStatus = status;
				status = update.folder.status;
				if (status !== previousStatus) {
					hints?.close();
					hints = null;
					if (status === "available" && view) {
						hints = watchAliases(root, view.root, notify);
					} else if (status === "incomplete") {
						files.setWorkspace();
						hints = watchWorkspace(
							root,
							(paths) => notify({ kind: "paths", paths }),
							() => notify({ kind: "refresh" }),
						);
						notify({ kind: "refresh" });
					}
				}
				if (status === "initializing") continue;
				if (status !== "available") {
					if (status !== previousStatus)
						notify({ kind: "warning", reason: status });
					paused = true;
					continue;
				}
				if (update.type === "snapshot" || paused) {
					if (paused) notify({ kind: "recovered" });
					paused = false;
					files.setWorkspace(root, view?.root);
					files.changed();
					notify({ kind: "refresh" });
					continue;
				}
				if (!changes || !view) continue;
				const filesChanged = new Set<string>();
				const sidebar = new Set<string>();
				for (const { change, previousPath, path: next } of changes) {
					for (const candidate of [previousPath, next]) {
						if (!candidate) continue;
						// The daemon canonicalizes its root. Keep paths in the renderer's grant.
						const file = normalizeEventPath(
							root,
							path.relative(view.root, candidate),
						);
						if (!file) continue;
						filesChanged.add(file);
						if (isIgnoredWorkspacePath(file)) continue;
						if (
							change.type !== "modified" ||
							ignoreConfigFiles.includes(path.basename(file))
						)
							sidebar.add(file);
					}
				}
				files.changed(filesChanged);
				// Large imports should cost one listing instead of thousands of IPC calls.
				if (sidebar.size > 100) notify({ kind: "refresh" });
				else if (sidebar.size) notify({ kind: "paths", paths: [...sidebar] });
			}
		} finally {
			hints?.close();
			client.close();
		}
	}
	void run().catch((error) => {
		if (!signal.aborted) onError(error);
	});
	return {
		close: () => controller.abort(),
		resume: async () => resume?.() ?? false,
	};
}

// Sync excludes links. Node's recursive Linux watcher follows their targets
// and can miss unlink events, so watch directory entries without following links.
function watchAliases(
	root: string,
	canonicalRoot: string,
	notify: (event: WorkspaceWatchEvent) => void,
): WatchHandle | null {
	// A single FSEvents stream covers the tree on macOS. Opening and closing
	// a watcher per directory can block Electron for minutes on large folders.
	if (process.platform === "darwin") {
		let closed = false;
		const watcher = watchWorkspace(
			root,
			async (paths) => {
				const visible = paths.filter(
					(file) => !isIgnoredWorkspacePath(path.relative(root, file)),
				);
				if (visible.length > 100) {
					notify({ kind: "refresh" });
					return;
				}
				// Missing entries may be deleted aliases. Existing ordinary files
				// and directories are already covered by the daemon.
				const aliases = await Promise.all(
					visible.map(async (file) => {
						const stat = await lstat(file).catch(() => null);
						return !stat || stat.isSymbolicLink();
					}),
				);
				const changed = visible.filter((_, index) => aliases[index]);
				if (!closed && changed.length)
					notify({ kind: "paths", paths: changed });
			},
			() => notify({ kind: "refresh" }),
		);
		if (!watcher) return null;
		return {
			close() {
				closed = true;
				watcher.close();
			},
		};
	}
	const pending = createPathCoalescer((paths) =>
		notify(paths.length > 100 ? { kind: "refresh" } : { kind: "paths", paths }),
	);
	const watcher = chokidar.watch(canonicalRoot, {
		followSymlinks: false,
		ignoreInitial: true,
		ignored: (file, stat) =>
			stat?.isFile() === true ||
			isIgnoredWorkspacePath(path.relative(canonicalRoot, file)),
	});
	watcher.on("all", (event, file) => {
		if (event === "addDir" || event === "unlinkDir") return;
		const alias = normalizeEventPath(root, path.relative(canonicalRoot, file));
		if (alias) pending.add(alias);
	});
	watcher.on("error", (error) =>
		console.error("Sidebar alias watcher failed:", error),
	);
	return {
		close() {
			pending.close();
			void watcher.close();
		},
	};
}
