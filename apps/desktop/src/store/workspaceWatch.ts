import { toast } from "sonner";
import { desktopApi } from "../desktopApi";
import { basename } from "../lib/filePath";
import {
	openWorkspace,
	reconcileWorkspacePath,
	refreshFileList,
} from "./actions";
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
	let warningId: string | number | undefined;
	function clearWarning() {
		if (warningId !== undefined) toast.dismiss(warningId);
		warningId = undefined;
	}
	const name = basename(workspacePath) || workspacePath;
	const warnings = {
		incomplete: {
			title: `Couldn’t check every file in “${name}”`,
			description:
				"Some changes may take longer to appear. Hubble will try again automatically.",
		},
		unavailable: {
			title: `Can’t reach “${name}”`,
			description:
				"Reconnect the drive or open the folder in its new location.",
		},
		mismatch: {
			title: `A different folder replaced “${name}”`,
			description:
				"Put the original folder back in its previous location, then resume watching.",
		},
		fallback: {
			title: `Changes in “${name}” may be delayed`,
			description:
				"If edits from other apps don’t appear, quit and reopen Hubble.",
		},
	};
	let generation: number | null = null;
	let retrying = false;
	async function resume() {
		if (
			!active ||
			generation === null ||
			retrying ||
			workspacePathStore.get() !== workspacePath
		)
			return;
		retrying = true;
		const id = warningId;
		try {
			if (await desktopApi.resumeWorkspaceWatcher(generation)) return;
		} catch (error) {
			console.error("Failed to resume workspace:", error);
		} finally {
			retrying = false;
		}
		if (active && warningId === id)
			showWarning(
				"mismatch",
				"Hubble still can’t verify the original folder. Check that it’s back in its previous location and try again.",
			);
	}
	function showWarning(
		reason: keyof typeof warnings,
		description = warnings[reason].description,
	) {
		const action =
			reason === "mismatch"
				? {
						label: "Resume watching",
						onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
							event.preventDefault();
							void resume();
						},
					}
				: reason === "unavailable"
					? { label: "Open folder", onClick: () => void openWorkspace() }
					: undefined;
		warningId = toast.warning(warnings[reason].title, {
			id: warningId,
			description,
			duration: Infinity,
			closeButton: true,
			action,
		});
	}
	let workspaceChangeQueue = Promise.resolve();
	const dispose = desktopApi.onWorkspaceChanged((change) => {
		workspaceChangeQueue = workspaceChangeQueue
			.then(async () => {
				if (!active || workspacePathStore.get() !== workspacePath) {
					return;
				}
				if (change.kind === "warning") {
					showWarning(change.reason);
					return;
				}
				if (change.kind === "recovered") {
					clearWarning();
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
		clearWarning();
		dispose();
		if (generation !== null) {
			void desktopApi.stopWorkspaceWatcher(generation);
		}
	};
}
