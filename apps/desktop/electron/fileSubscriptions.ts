import { realpathSync } from "node:fs";
import path from "node:path";
import chokidar, { type FSWatcher } from "chokidar";
import { normalizeEventPath } from "./workspaceWatcher";

type FileSubscription = {
	file: string;
	notify: () => void;
	watcher?: FSWatcher;
};

/** Open documents and embeds can outlive the workspace that contains them. */
export class FileSubscriptions {
	private files = new Map<string, FileSubscription>();
	private root?: string;
	private canonicalRoot?: string;

	add(id: string, file: string, notify: () => void) {
		this.remove(id);
		const entry = { file, notify };
		this.files.set(id, entry);
		this.bind(entry);
	}

	remove(id: string) {
		const entry = this.files.get(id);
		this.files.delete(id);
		if (entry?.watcher) {
			void entry.watcher.close();
			entry.watcher = undefined;
		}
	}

	clear() {
		for (const id of this.files.keys()) this.remove(id);
	}

	setWorkspace(root?: string, canonicalRoot?: string) {
		if (this.root === root && this.canonicalRoot === canonicalRoot) return;
		this.canonicalRoot = canonicalRoot;
		this.root = root;
		for (const entry of this.files.values()) this.bind(entry, true);
	}

	private indexed(file: string) {
		if (
			!this.root ||
			!this.canonicalRoot ||
			!normalizeEventPath(this.root, file)
		)
			return false;
		// Sync skips symlinks. Only the workspace root itself can be an alias.
		try {
			return (
				realpathSync.native(file) ===
				path.resolve(this.canonicalRoot, path.relative(this.root, file))
			);
		} catch {
			return false;
		}
	}

	private bind(entry: FileSubscription, reconcile = false) {
		// Never register an entire parent directory just to follow a standalone file.
		if (this.indexed(entry.file)) {
			void entry.watcher?.close();
			entry.watcher = undefined;
		} else if (!entry.watcher) {
			const watcher = chokidar
				.watch(entry.file, { ignoreInitial: true, depth: 0 })
				.on("all", entry.notify)
				.on("error", (error) => console.error("File watcher failed:", error));
			entry.watcher = watcher;
			// A write missed by Sync can already be part of Chokidar's initial scan.
			if (reconcile)
				watcher.once("ready", () => {
					if (entry.watcher === watcher) entry.notify();
				});
		}
	}

	changed(paths?: Set<string>) {
		for (const { file, notify, watcher } of this.files.values()) {
			if (watcher) continue;
			// A moved directory produces one event for all its descendants.
			if (!paths || hasChangedAncestor(file, paths)) notify();
		}
	}
}

function hasChangedAncestor(file: string, paths: Set<string>) {
	let current = file;
	while (!paths.has(current)) {
		const parent = path.dirname(current);
		if (parent === current) return false;
		current = parent;
	}
	return true;
}
