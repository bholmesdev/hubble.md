import path from "node:path";
import { FolderView, HubbleSync } from "@hubble-sync/client";
import type { WorkspaceWatchEvent } from "../src/desktopApi/types";
import type { FileSubscriptions } from "./fileSubscriptions";
import { ignoreConfigFiles, isIgnoredWorkspacePath } from "./workspaceSidebar";
import {
	normalizeEventPath,
	type WatchHandle,
	watchWorkspace,
} from "./workspaceWatcher";

export function watchHubbleSync(
	root: string,
	files: FileSubscriptions,
	notify: (event: WorkspaceWatchEvent) => void,
	onError: (error: unknown) => void,
): WatchHandle {
	const controller = new AbortController();
	const { signal } = controller;
	async function run() {
		const client = await HubbleSync.connect({
			binary: () => {
				const dev =
					process.defaultApp || process.env.HUBBLE_DESKTOP_FORCE_DEV === "1";
				const resources = dev
					? path.resolve(import.meta.dirname, "..")
					: process.resourcesPath;
				return path.join(resources, "native", "hubble-sync");
			},
		});
		let backup: WatchHandle | null = null;
		try {
			if (signal.aborted) return;
			const folder = await client.openFolder(root, { persistent: false });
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
				const status = update.folder.status;
				if (status !== "incomplete" && backup) {
					backup.close();
					backup = null;
				}
				if (status === "incomplete" && !backup) {
					files.setWorkspace();
					backup = watchWorkspace(
						root,
						(paths) => notify({ kind: "paths", paths }),
						() => notify({ kind: "refresh" }),
					);
					notify({ kind: "refresh" });
				}
				if (status !== "available") {
					if (!paused)
						notify({
							kind: "warning",
							message: `Workspace observation paused (${update.folder.status}). Check the folder at ${root}.`,
						});
					paused = true;
					continue;
				}
				if (update.type === "snapshot" || paused) {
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
			backup?.close();
			client.close();
		}
	}
	void run().catch((error) => {
		if (!signal.aborted) onError(error);
	});
	return { close: () => controller.abort() };
}
