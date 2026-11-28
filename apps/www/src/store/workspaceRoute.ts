import { createConvexSubscriber } from "@hubble.md/convex-client";
import {
	applyRemoteChange,
	clearCurrentPath,
	getActionCtx,
	loadPath,
	loadWorkspaceSnapshot,
	markRemoteDeleted,
	refreshAssets,
	teardownActions,
} from "./actions";
import { viewerStore, workspaceStore } from "./state";

export function watchWorkspaceRoute(onLoaded: (id: string) => void) {
	let current: ReturnType<typeof openWorkspace> | undefined;

	return {
		update(
			url: string | null | undefined,
			id: string | undefined,
			path: string | null,
		) {
			if (current && current.url === url && current.id === id) {
				current.select(path);
				return;
			}
			current?.close();
			current = url && id ? openWorkspace(url, id, path, onLoaded) : undefined;
		},
		reload() {
			void current?.reload();
		},
		dispose() {
			current?.close();
			current = undefined;
		},
	};
}

function openWorkspace(
	url: string,
	id: string,
	initialPath: string | null,
	onLoaded: (id: string) => void,
) {
	const session = new AbortController();
	let fileRequest: AbortController | undefined;
	let selectedPath = initialPath;
	let subscribed = false;
	let stopWatching: (() => void) | undefined;

	function loadSelection() {
		fileRequest?.abort();
		if (selectedPath === null) {
			clearCurrentPath();
		} else {
			const viewer = viewerStore.get();
			if (viewer.currentPath !== selectedPath) {
				fileRequest = new AbortController();
				void loadPath(selectedPath, fileRequest.signal);
			} else if (viewer.pendingPath !== null) {
				viewerStore.set({ ...viewer, pendingPath: null, status: "ready" });
			}
		}
	}

	async function reload() {
		fileRequest?.abort();
		const loaded = await loadWorkspaceSnapshot(
			url,
			id,
			selectedPath,
			session.signal,
		);
		if (!loaded || session.signal.aborted) return;
		if (!subscribed) {
			stopWatching = watchRemoteChanges(url, id, session.signal);
			subscribed = true;
		}
		onLoaded(id);
		loadSelection();
	}

	void reload();

	return {
		url,
		id,
		select(path: string | null) {
			if (selectedPath === path) return;
			selectedPath = path;
			if (subscribed) loadSelection();
		},
		reload,
		close() {
			session.abort();
			fileRequest?.abort();
			stopWatching?.();
			teardownActions();
		},
	};
}

function watchRemoteChanges(url: string, id: string, signal: AbortSignal) {
	const subscriber = createConvexSubscriber(url);
	const unsubscribeFiles = subscriber.onFilesChanged(
		id,
		() => {
			void onRemoteFilesChanged(signal).catch((error) => {
				if (!signal.aborted) console.error("file subscription error:", error);
			});
		},
		(error) => console.error("file subscription error:", error),
	);
	const unsubscribeAssets = subscriber.onAssetsChanged(
		id,
		() => {
			if (!signal.aborted) void refreshAssets(signal);
		},
		(error) => console.error("asset subscription error:", error),
	);
	return () => {
		unsubscribeFiles();
		unsubscribeAssets();
		void subscriber.close();
	};
}

async function onRemoteFilesChanged(signal: AbortSignal) {
	const ctx = getActionCtx();
	if (!ctx || signal.aborted) return;
	const remote = await ctx.backend.getFiles(ctx.workspaceId, {
		includeDeleted: true,
	});
	if (signal.aborted) return;
	const visible = remote
		.filter((file) => !file.deleted)
		.map((file) => ({
			path: file.path,
			contentHash: file.contentHash,
			updatedAt: file.updatedAt,
			deleted: file.deleted,
		}));
	workspaceStore.set((state) => ({ ...state, files: visible }));

	const viewer = viewerStore.get();
	if (!viewer.currentPath) return;
	const current = remote.find((file) => file.path === viewer.currentPath);
	if (!current || current.deleted) {
		markRemoteDeleted(viewer.currentPath);
		return;
	}
	applyRemoteChange(viewer.currentPath, current.content, current.contentHash);
}
