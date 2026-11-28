import { store } from "@simplestack/store";
import { desktopApi } from "../desktopApi";
import type { DesktopUpdateState } from "../desktopApi/types";
import {
	isDiagramFile,
	isEditableFile,
	supportsSourceToggle,
} from "../lib/filePath";
import { isCompactWindow, subscribeCompactWindow } from "../lib/layout";
import { isVirtualPath } from "../lib/newTabPage";
import {
	getPendingRenameTarget,
	handleExternalFileChange,
	loadPath,
	loadSettingsState,
	openNewTabPage,
	openWorkspace,
	restoreTabs,
	setLastSeenVersion,
	setSidebarOpen,
} from "./actions";
import { trackFullscreen } from "./fullscreen";
import { canGoBack, canGoForward } from "./history";
import {
	appStore,
	currentPathStore,
	historyStore,
	lastSeenVersionStore,
	launchFileSettledStore,
	shortcutBindingsStore,
	viewerStore,
} from "./state";
import { animateTabStrip } from "./tabStripTransition";
import { watchOpenWorkspace } from "./workspaceWatch";

export const updateStateStore = store<DesktopUpdateState | null>(null);

let initialUpdate: Promise<void> | undefined;

export function checkUpdateForExpiredDiagram() {
	void initialUpdate?.then(() => {
		const update = updateStateStore.get();
		if (update?.isSupported && update.status === "idle") {
			void desktopApi.checkForUpdates();
		}
	});
}

export function startDesktopRuntime() {
	const controller = new AbortController();
	const { signal } = controller;
	loadSettingsState();
	const stop = [
		watchOpenWorkspace(),
		watchOpenDocument(),
		animateTabStrip(),
		publishNativeMenu(),
		shortcutBindingsStore.subscribe((bindings) => {
			void desktopApi.setShortcutBindings(bindings);
		}),
		subscribeCompactWindow(closeSidebarInCompactWindow),
		trackFullscreen(signal),
		trackUpdater(signal),
		keepBlankTab(signal),
	];
	closeSidebarInCompactWindow();
	void restoreLaunch(signal).catch((error) => {
		if (!signal.aborted)
			console.error("Failed to restore desktop session:", error);
	});
	return () => {
		controller.abort();
		for (const unsubscribe of stop) unsubscribe();
	};
}

function closeSidebarInCompactWindow() {
	if (isCompactWindow()) setSidebarOpen(false);
}

async function restoreLaunch(signal: AbortSignal) {
	const launchPath = await desktopApi.getLaunchFilePath();
	if (signal.aborted) return;
	if (launchPath) {
		try {
			await loadPath(launchPath);
		} finally {
			launchFileSettledStore.set(true);
		}
		return;
	}
	launchFileSettledStore.set(true);
	const workspace = await desktopApi.getLaunchWorkspacePath();
	if (signal.aborted) return;
	if (workspace) {
		await openWorkspace(workspace);
		if (!signal.aborted && !isCompactWindow()) setSidebarOpen(true);
		return;
	}
	await restoreTabs();
}

function readMenuState() {
	const { document, tabs, ui, workspace } = appStore.get();
	const { currentPath } = document;
	const hasWorkspace = workspace.workspacePath !== null;
	return {
		hasWorkspace,
		isFolderViewOpen:
			hasWorkspace && ui.sidebarOpen && ui.sidebarView === "folders",
		hasSourceViewOpen: !!currentPath && supportsSourceToggle(currentPath),
		isSourceMode: document.viewMode === "source",
		canGoBack: canGoBack(),
		canGoForward: canGoForward(),
		tabCount: tabs.order.length,
		hasClosedTabs: tabs.closed.length > 0,
		hasDiagramOpen: !!currentPath && isDiagramFile(currentPath),
	};
}

function publishNativeMenu() {
	let last: string | undefined;
	let queued = false;
	let active = true;
	const sync = () => {
		if (queued) return;
		queued = true;
		queueMicrotask(() => {
			queued = false;
			if (!active) return;
			const state = readMenuState();
			const key = JSON.stringify(state);
			if (key === last) return;
			last = key;
			void desktopApi.setMenuState(state);
		});
	};
	const stopApp = appStore.subscribe(sync);
	const stopHistory = historyStore.subscribe(sync);
	return () => {
		active = false;
		stopApp();
		stopHistory();
	};
}

function trackUpdater(signal: AbortSignal) {
	let receivedChange = false;
	const publish = (update: DesktopUpdateState) => {
		if (update.currentVersion && lastSeenVersionStore.get() === null) {
			setLastSeenVersion(update.currentVersion);
		}
		updateStateStore.set(update);
	};
	const stop = desktopApi.onUpdateStateChange((update) => {
		receivedChange = true;
		publish(update);
	});
	initialUpdate = desktopApi.getUpdateState().then((update) => {
		if (!signal.aborted && !receivedChange) publish(update);
	});
	return stop;
}

function keepBlankTab(signal: AbortSignal) {
	let needed = false;
	let queued = false;
	return appStore.subscribe(({ workspace, tabs, document }) => {
		const next =
			workspace.workspacePath !== null &&
			tabs.order.length === 0 &&
			document.status !== "loading";
		if (next && !needed && !queued) {
			queued = true;
			queueMicrotask(() => {
				queued = false;
				if (!signal.aborted && needed) void openNewTabPage();
			});
		}
		needed = next;
	});
}

function watchOpenDocument() {
	let watching: AbortController | undefined;
	const unsubscribe = currentPathStore.subscribe((path) => {
		watching?.abort();
		if (!path || isVirtualPath(path) || !isEditableFile(path)) return;
		watching = new AbortController();
		void watchDocument(path, watching.signal);
	});
	return () => {
		unsubscribe();
		watching?.abort();
	};
}

async function watchDocument(path: string, signal: AbortSignal) {
	const handleChange = async (paths: string[]) => {
		if (signal.aborted || !paths.includes(path) || getPendingRenameTarget(path))
			return;
		try {
			const content = await desktopApi.readFileText(path);
			if (signal.aborted || viewerStore.get().currentPath !== path) return;
			handleExternalFileChange(path, content);
		} catch {
			if (signal.aborted || viewerStore.get().currentPath !== path) return;
			await loadPath(path, { launchExternal: false });
		}
	};
	try {
		const stop = await desktopApi.watchPath(
			path,
			{ recursive: false },
			(paths) => {
				void handleChange(paths);
			},
		);
		if (signal.aborted) stop();
		else signal.addEventListener("abort", stop, { once: true });
	} catch (error) {
		if (!signal.aborted) console.error("Failed to watch open document:", error);
	}
}
