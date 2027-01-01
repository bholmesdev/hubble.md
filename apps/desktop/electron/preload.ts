import os from "node:os";
import { contextBridge, ipcRenderer, webFrame } from "electron";
import type { DesktopApi } from "../src/desktopApi/types";

// Reserve toolbar space for the macOS traffic lights before the first paint.
// Runtime zoom changes override this stylesheet with an inline style.
const insetFlag = "--hubble-traffic-light-inset=";
const insetArg = process.argv.find((arg) => arg.startsWith(insetFlag));
if (insetArg) {
	const inset = Number(insetArg.slice(insetFlag.length));
	if (Number.isFinite(inset)) {
		webFrame.insertCSS(`:root { --hubble-traffic-light-inset: ${inset}px }`);
	}
}

function subscribe<T extends unknown[]>(
	channel: string,
	callback: (...args: T) => void,
) {
	const listener = (_event: Electron.IpcRendererEvent, ...args: T) =>
		callback(...args);
	ipcRenderer.on(channel, listener);
	return () => ipcRenderer.removeListener(channel, listener);
}

let nextWatchId = 0;

const desktopApi = {
	voiceStart: (id) => ipcRenderer.invoke("desktop:voice-start", id),
	voiceStop: (id) => ipcRenderer.invoke("desktop:voice-stop", id),
	onVoice: (callback) => subscribe("desktop:voice", callback),
	chatModels: () => ipcRenderer.invoke("desktop:chat-models"),
	chatCheckBudget: (messages) =>
		ipcRenderer.invoke("desktop:chat-check-budget", messages),
	chatSend: (request) => ipcRenderer.invoke("desktop:chat-send", request),
	chatStop: (id) => ipcRenderer.invoke("desktop:chat-stop", id),
	chatFileReply: (reply) =>
		ipcRenderer.invoke("desktop:chat-file-reply", reply),
	onChatDelta: (callback) => subscribe("desktop:chat-delta", callback),
	onChatFileRequest: (callback) =>
		subscribe("desktop:chat-file-request", callback),

	chatAccount: () => ipcRenderer.invoke("desktop:chat-account"),
	chatSignIn: () => ipcRenderer.invoke("desktop:chat-sign-in"),
	chatCancelSignIn: () => ipcRenderer.invoke("desktop:chat-cancel-sign-in"),
	chatReset: () => ipcRenderer.invoke("desktop:chat-reset"),
	chatDisconnect: () => ipcRenderer.invoke("desktop:chat-disconnect"),
	platform: process.platform,
	homeDir: os.homedir(),
	listDirectory: (path) =>
		ipcRenderer.invoke("desktop:list-directory", { path }),
	listHtmlAppFiles: (workspacePath, glob) =>
		ipcRenderer.invoke("desktop:html-app-list-files", { workspacePath, glob }),
	readWorkspaceConfig: (workspacePath) =>
		ipcRenderer.invoke("desktop:read-workspace-config", { workspacePath }),
	writeWorkspaceConfig: (workspacePath, config) =>
		ipcRenderer.invoke("desktop:write-workspace-config", {
			workspacePath,
			config,
		}),
	readFileText: (path) =>
		ipcRenderer.invoke("desktop:read-file-text", { path }),
	readNotePreviews: (paths) =>
		ipcRenderer.invoke("desktop:read-note-previews", { paths }),
	searchFileContents: (input) =>
		ipcRenderer.invoke("desktop:search-file-contents", input),
	detectHubbleSkills: (workspacePath) =>
		ipcRenderer.invoke("desktop:detect-hubble-skills", { workspacePath }),
	installHubbleSkills: () =>
		ipcRenderer.invoke("desktop:install-hubble-skills"),
	writeFileText: (path, content) => {
		// Encode in the renderer before IPC. Main should write these bytes as-is,
		// because re-encoding the string there has truncated multibyte characters.
		const bytes = Array.from(new TextEncoder().encode(String(content)));
		return ipcRenderer.invoke("desktop:write-file-text", {
			path,
			bytes,
		});
	},
	createFolder: (path) => ipcRenderer.invoke("desktop:create-folder", { path }),
	renameFile: (fromPath, toPath) =>
		ipcRenderer.invoke("desktop:rename-file", { fromPath, toPath }),
	pathExists: (path) => ipcRenderer.invoke("desktop:path-exists", { path }),
	persistPastedImage: (input) =>
		ipcRenderer.invoke("desktop:persist-pasted-image", input),
	deleteFile: (path, options) =>
		ipcRenderer.invoke("desktop:delete-file", { path, options }),
	stageDelete: (workspacePath, paths) =>
		ipcRenderer.invoke("desktop:stage-delete", { workspacePath, paths }),
	runNativeEdit: (command) =>
		ipcRenderer.invoke("desktop:run-native-edit", command),
	restoreDelete: (token) =>
		ipcRenderer.invoke("desktop:restore-delete", { token }),
	finalizeDelete: (token) =>
		ipcRenderer.invoke("desktop:finalize-delete", { token }),
	setDeleteUndoAvailable: (available) =>
		ipcRenderer.invoke("desktop:set-delete-undo-available", { available }),
	readBinaryFile: (path) =>
		ipcRenderer.invoke("desktop:read-binary-file", { path }),
	writeBinaryFile: (path, bytes) =>
		ipcRenderer.invoke("desktop:write-binary-file", { path, bytes }),
	openFilePicker: (options) =>
		ipcRenderer.invoke("desktop:open-file-picker", options),
	openFolderPicker: () => ipcRenderer.invoke("desktop:open-folder-picker"),
	createFolderPicker: () => ipcRenderer.invoke("desktop:create-folder-picker"),
	saveMarkdownFilePicker: (options) =>
		ipcRenderer.invoke("desktop:save-markdown-file-picker", options),
	startWorkspaceWatcher: (path) =>
		ipcRenderer.invoke("desktop:start-workspace-watcher", { path }),
	resumeWorkspaceWatcher: (generation) =>
		ipcRenderer.invoke("desktop:resume-workspace-watcher", { generation }),
	stopWorkspaceWatcher: (generation) =>
		ipcRenderer.invoke("desktop:stop-workspace-watcher", { generation }),
	sidebarDeltaForPath: (workspacePath, changedPath) =>
		ipcRenderer.invoke("desktop:sidebar-delta-for-path", {
			workspacePath,
			changedPath,
		}),
	watchPath: async (path, options, callback) => {
		const watchId = String(++nextWatchId);
		const unsubscribeEvents = subscribe(
			`desktop:watch-path:${watchId}`,
			(paths: string[]) => callback(paths),
		);
		await ipcRenderer.invoke("desktop:watch-path", { watchId, path, options });
		return () => {
			unsubscribeEvents();
			void ipcRenderer.invoke("desktop:unwatch-path", { watchId });
		};
	},
	openExternalUrl: (url) =>
		ipcRenderer.invoke("desktop:open-external-url", { url }),
	openAgentClient: (input) =>
		ipcRenderer.invoke("desktop:open-agent-client", input),
	openPathFromLink: (path) =>
		ipcRenderer.invoke("desktop:open-path-from-link", { path }),
	openPathInDefaultApp: (path) =>
		ipcRenderer.invoke("desktop:open-path-in-default-app", { path }),
	revealFile: (path) => ipcRenderer.invoke("desktop:reveal-file", { path }),
	resolvePath: (path) => ipcRenderer.invoke("desktop:resolve-path", { path }),
	realPath: (path) => ipcRenderer.invoke("desktop:real-path", { path }),
	toAssetUrl: (path) =>
		`hubble-asset://local/?path=${encodeURIComponent(path)}`,
	getLaunchFilePath: () => ipcRenderer.invoke("desktop:get-launch-file-path"),
	getLaunchWorkspacePath: () =>
		ipcRenderer.invoke("desktop:get-launch-workspace-path"),
	setThemeSource: (source) =>
		ipcRenderer.invoke("desktop:set-theme-source", { source }),
	getSpellcheckState: () => ipcRenderer.invoke("desktop:get-spellcheck-state"),
	setSpellcheckEnabled: (enabled) =>
		ipcRenderer.invoke("desktop:set-spellcheck-enabled", { enabled }),
	setSpellcheckLanguages: (languages) =>
		ipcRenderer.invoke("desktop:set-spellcheck-languages", { languages }),
	setMenuState: (state) => ipcRenderer.invoke("desktop:set-menu-state", state),
	setShortcutBindings: (bindings) =>
		ipcRenderer.invoke("desktop:set-shortcut-bindings", bindings),
	getUpdateState: () => ipcRenderer.invoke("desktop:get-update-state"),
	getTelemetryConsent: () =>
		ipcRenderer.invoke("desktop:get-telemetry-consent"),
	setTelemetryConsent: (consent) =>
		ipcRenderer.invoke("desktop:set-telemetry-consent", { consent }),
	recordTelemetryActivity: (input) =>
		ipcRenderer.invoke("desktop:record-telemetry-activity", input),
	getFullScreen: () => ipcRenderer.invoke("desktop:get-fullscreen"),
	moveWindow: (x, y) => ipcRenderer.invoke("desktop:move-window", { x, y }),
	zoomWindow: (direction) =>
		ipcRenderer.invoke("desktop:zoom-window", { direction }),
	checkForUpdates: () => ipcRenderer.invoke("desktop:check-for-updates"),
	installUpdate: () => ipcRenderer.invoke("desktop:install-update"),
	onOpenFile: (callback) =>
		subscribe("desktop:open-file", (path: string) => callback(path)),
	onUpdateStateChange: (callback) =>
		subscribe("desktop:update-state", callback),
	onMenuCreateMarkdownFile: (callback) =>
		subscribe("desktop:menu-create-markdown-file", callback),
	onMenuCreateHtmlFile: (callback) =>
		subscribe("desktop:menu-create-html-file", callback),
	onMenuCreateDiagramFile: (callback) =>
		subscribe("desktop:menu-create-diagram-file", callback),
	onMenuOpenFile: (callback) => subscribe("desktop:menu-open-file", callback),
	onMenuCreateWorkspace: (callback) =>
		subscribe("desktop:menu-create-workspace", callback),
	onMenuOpenFolder: (callback) =>
		subscribe("desktop:menu-open-folder", callback),
	onMenuOpenSettings: (callback) =>
		subscribe("desktop:menu-open-settings", callback),
	onMenuOpenChangelog: (callback) =>
		subscribe("desktop:menu-open-changelog", callback),
	onMenuInstallHubbleSkills: (callback) =>
		subscribe("desktop:menu-install-hubble-skills", callback),
	onMenuCopyAsMarkdown: (callback) =>
		subscribe("desktop:menu-copy-as-markdown", callback),
	onMenuShowWorkspaceSwitcher: (callback) =>
		subscribe("desktop:menu-show-workspace-switcher", callback),
	onMenuGoToFile: (callback) => subscribe("desktop:menu-go-to-file", callback),
	onMenuNewTab: (callback) => subscribe("desktop:menu-new-tab", callback),
	onMenuSyncWorkspace: (callback) =>
		subscribe("desktop:menu-sync-workspace", callback),
	onWorkspaceChanged: (callback) =>
		subscribe("desktop:workspace-changed", callback),
	onMenuToggleTerminal: (callback) =>
		subscribe("desktop:menu-toggle-terminal", callback),
	onMenuGoBack: (callback) => subscribe("desktop:menu-go-back", callback),
	onMenuGoForward: (callback) => subscribe("desktop:menu-go-forward", callback),
	onMenuCloseTab: (callback) => subscribe("desktop:menu-close-tab", callback),
	onMenuReopenClosedTab: (callback) =>
		subscribe("desktop:menu-reopen-closed-tab", callback),
	onMenuNextTab: (callback) => subscribe("desktop:menu-next-tab", callback),
	onMenuPreviousTab: (callback) =>
		subscribe("desktop:menu-previous-tab", callback),
	onMenuExpandAllFolders: (callback) =>
		subscribe("desktop:menu-expand-all-folders", callback),
	onMenuCollapseAllFolders: (callback) =>
		subscribe("desktop:menu-collapse-all-folders", callback),
	onMenuToggleSourceMode: (callback) =>
		subscribe("desktop:menu-toggle-source-mode", callback),
	onUndoDelete: (callback) => subscribe("desktop:undo-delete", callback),
	onMenuEdit: (callback) => subscribe("desktop:menu-edit", callback),
	onMenuZoom: (callback) => subscribe("desktop:menu-zoom", callback),
	onWindowFocus: (callback) => subscribe("desktop:window-focus", callback),
	onFullScreenChange: (callback) =>
		subscribe("desktop:fullscreen-change", (isFullScreen: boolean) =>
			callback(isFullScreen),
		),
	terminalStart: (cwd, options) =>
		ipcRenderer.invoke("desktop:terminal-start", { cwd, ...options }),
	terminalWrite: (sessionId, data) =>
		ipcRenderer.invoke("desktop:terminal-write", { sessionId, data }),
	terminalResize: (sessionId, cols, rows) =>
		ipcRenderer.invoke("desktop:terminal-resize", { sessionId, cols, rows }),
	terminalStop: (sessionId) =>
		ipcRenderer.invoke("desktop:terminal-stop", { sessionId }),
	onTerminalData: (sessionId, callback) => {
		const unsubscribe = subscribe(
			`desktop:terminal-data-${sessionId}`,
			callback,
		);
		void ipcRenderer.invoke("desktop:terminal-subscribe", { sessionId });
		return unsubscribe;
	},
	onTerminalExit: (sessionId, callback) =>
		subscribe(`desktop:terminal-exit-${sessionId}`, callback),
} satisfies DesktopApi;

contextBridge.exposeInMainWorld("desktopApi", desktopApi);
