import { toast } from "sonner";
import { desktopApi } from "../desktopApi";
import { reconcileWorkspacePath, refreshFileList } from "./actions";
import { workspacePathStore } from "./state";

export function watchOpenWorkspace() {
	let stopWatching: (() => void) | undefined;

	const unsubscribe = workspacePathStore.subscribe((path) => {
		stopWatching?.();
		stopWatching = path ? watchWorkspace(path) : undefined;
	});

	return () => {
		unsubscribe();
		stopWatching?.();
	};
}

function watchWorkspace(workspacePath: string) {
	let active = true;
	let generation: number | null = null;
	let workspaceChangeQueue = Promise.resolve();
	const dispose = desktopApi.onWorkspaceChanged((change) => {
		workspaceChangeQueue = workspaceChangeQueue
			.then(async () => {
				if (!active || workspacePathStore.get() !== workspacePath) {
					return;
				}
				if (change.kind === "warning") {
					toast.warning("Hubble Sync interrupted", {
						description: change.message,
					});
					return;
				}
				if (change.kind === "refresh") {
					await refreshFileList(workspacePath);
					return;
				}
				for (const changedPath of change.paths) {
					if (!active) return;
					await reconcileWorkspacePath(workspacePath, changedPath);
				}
			})
			.catch((error) => {
				console.error("Workspace change reconciliation failed:", error);
			});
	});
	void desktopApi
		.startWorkspaceWatcher(workspacePath)
		.then((nextGeneration) => {
			if (!active) {
				if (nextGeneration !== null) {
					void desktopApi.stopWorkspaceWatcher(nextGeneration);
				}
				return;
			}
			generation = nextGeneration;
		})
		.catch((error) => {
			if (active) {
				console.error("Failed to start workspace watcher:", error);
			}
		});
	return () => {
		active = false;
		dispose();
		if (generation !== null) {
			void desktopApi.stopWorkspaceWatcher(generation);
		}
	};
}
