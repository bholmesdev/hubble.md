import type {
	ChatAccount,
	ChatDelta,
	ChatMessage,
	ChatModel,
	ChatRequest,
	ChatResult,
} from "@hubble.md/chat";
import type { CommandBindings } from "@hubble.md/commands";
import type { FileKind } from "../lib/filePath";
import type { NotePreview } from "../lib/titleGeneration";
import type { ThemePreference } from "../theme";
import type { ChatFileReply, ChatFileRequest } from "./chat";
import type { VoiceEvent } from "./voice";

export type FileEntry = {
	path: string;
	modified_at: number;
	kind: FileKind;
};

export type FolderEntry = {
	path: string;
	modified_at: number;
};

export type DirectoryListing = {
	files: FileEntry[];
	folders: FolderEntry[];
};

export type WorkspaceWatchEvent =
	| {
			kind: "warning";
			reason: "incomplete" | "unavailable" | "mismatch" | "fallback";
	  }
	| { kind: "recovered" }
	| { kind: "paths"; paths: string[] }
	| { kind: "refresh" };

export type WorkspaceDelta =
	| { kind: "file"; entry: FileEntry }
	| { kind: "subtree"; path: string; listing: DirectoryListing }
	| { kind: "remove"; path: string }
	| { kind: "refresh" };

export type HtmlAppFileEntry = {
	name: string;
	path: string;
	modified_at: number;
	size: number;
};

export type SearchContentMatch = {
	/** 1-indexed line number within the file. */
	line: number;
	/** Trimmed line, windowed around the match, with ellipses when clipped. */
	excerpt: string;
	matchStart: number;
	matchEnd: number;
};

export type SearchFileResult = {
	path: string;
	matches: SearchContentMatch[];
};

export type SearchFileContentsInput = {
	/** Monotonic per-renderer id. Main abandons a search once it is superseded. */
	requestId: number;
	/** Candidate paths, taken from the sidebar snapshot. Main never re-walks. */
	paths: string[];
	query: string;
};

export type SearchFileContentsOutput = {
	requestId: number;
	results: SearchFileResult[];
	/** True when the file cap was hit before every candidate was scanned. */
	truncated: boolean;
};

export type PersistPastedImageInput = {
	filePath: string;
	bytes: number[];
	mimeType: string | null;
};

export type PersistPastedImageOutput = {
	relativeMarkdownPath: string;
	deduped: boolean;
};

export type OpenPathFromLinkResult =
	| { kind: "file"; path: string }
	| { kind: "opened" };

export type AgentClient = "codex" | "claude";

export type OpenAgentClientInput = {
	client: AgentClient;
	prompt: string;
	workspacePath: string;
};

export type WatchOptions = {
	recursive: boolean;
};

export type Unsubscribe = () => void;

export type ZoomDirection = "in" | "out" | "reset";

export type MenuState = {
	hasWorkspace: boolean;
	isFolderViewOpen: boolean;
	hasSourceViewOpen: boolean;
	isSourceMode: boolean;
	canGoBack: boolean;
	canGoForward: boolean;
	tabCount: number;
	hasClosedTabs: boolean;
	hasDiagramOpen: boolean;
};

/** Edit menu commands the app reroutes to the open diagram. */
export type EditCommand = "undo" | "redo" | "selectAll";
export type ZoomCommand = "in" | "out" | "reset" | "fit";

export type DesktopUpdateStatus =
	| "idle"
	| "checking"
	| "up-to-date"
	| "downloading"
	| "ready"
	| "error";

export type DesktopUpdateState = {
	isSupported: boolean;
	status: DesktopUpdateStatus;
	currentVersion: string;
	availableVersion: string | null;
	progressPercent: number | null;
	message: string | null;
	lastCheckedAt: number | null;
};

export type DesktopPlatform = NodeJS.Platform;

export type TelemetryChoice = "enabled" | "declined";
export type TelemetryConsent = TelemetryChoice | "unset";

export type TerminalStartOptions = {
	notePath?: string;
	initialCommand?: string;
};

export type WorkspaceConfig = {
	version: 1;
	pinnedNotes: string[];
};

export type SpellcheckState = {
	enabled: boolean;
	languages: string[];
	availableLanguages: string[];
	systemLanguage: string;
};

export type DesktopApi = {
	voiceStart(id: string): Promise<void>;
	voiceStop(id: string): Promise<void>;
	onVoice(callback: (event: VoiceEvent) => void): () => void;
	chatModels(): Promise<ChatModel[]>;
	chatCheckBudget(messages: ChatMessage[]): Promise<boolean>;
	chatSend(request: ChatRequest): Promise<ChatResult>;
	chatStop(id: string): Promise<void>;
	chatFileReply(reply: ChatFileReply): Promise<void>;
	onChatDelta(callback: (delta: ChatDelta) => void): () => void;
	onChatFileRequest(callback: (request: ChatFileRequest) => void): () => void;

	chatAccount(): Promise<ChatAccount>;
	chatSignIn(): Promise<ChatAccount>;
	chatCancelSignIn(): Promise<void>;
	chatReset(): Promise<void>;
	chatDisconnect(): Promise<void>;
	platform: DesktopPlatform;
	homeDir: string;
	listDirectory(path: string): Promise<DirectoryListing>;
	listHtmlAppFiles(
		workspacePath: string,
		glob: string,
	): Promise<HtmlAppFileEntry[]>;
	readWorkspaceConfig(workspacePath: string): Promise<WorkspaceConfig>;
	writeWorkspaceConfig(
		workspacePath: string,
		config: WorkspaceConfig,
	): Promise<void>;
	readFileText(path: string): Promise<string>;
	/** Titles and first lines for many notes, reading only the start of each. */
	readNotePreviews(
		paths: string[],
	): Promise<Record<string, NotePreview | null>>;
	searchFileContents(
		input: SearchFileContentsInput,
	): Promise<SearchFileContentsOutput>;
	detectHubbleSkills(workspacePath?: string): Promise<boolean>;
	/**
	 * Copies the skills bundled with Hubble into the user's agent folders.
	 * Resolves to the folders left alone because a skill Hubble didn't install
	 * already has that name.
	 */
	installHubbleSkills(): Promise<string[]>;
	writeFileText(path: string, content: string): Promise<void>;
	createFolder(path: string): Promise<void>;
	renameFile(fromPath: string, toPath: string): Promise<void>;
	pathExists(path: string): Promise<boolean>;
	persistPastedImage(
		input: PersistPastedImageInput,
	): Promise<PersistPastedImageOutput>;
	deleteFile(path: string, options?: { recursive?: boolean }): Promise<void>;
	stageDelete(workspacePath: string, paths: string[]): Promise<string>;
	/** Runs the browser's built-in editing command in the focused element. */
	runNativeEdit(command: EditCommand): Promise<void>;
	restoreDelete(token: string): Promise<void>;
	finalizeDelete(token: string): Promise<void>;
	setDeleteUndoAvailable(available: boolean): Promise<void>;
	readBinaryFile(path: string): Promise<number[]>;
	writeBinaryFile(path: string, bytes: number[]): Promise<void>;
	openFilePicker(options: { defaultPath?: string }): Promise<string | null>;
	openFolderPicker(): Promise<string | null>;
	createFolderPicker(): Promise<string | null>;
	saveMarkdownFilePicker(options: {
		defaultPath?: string;
	}): Promise<string | null>;
	startWorkspaceWatcher(path: string): Promise<number | null>;
	resumeWorkspaceWatcher(generation: number): Promise<boolean>;
	stopWorkspaceWatcher(generation: number): Promise<void>;
	sidebarDeltaForPath(
		workspacePath: string,
		changedPath: string,
	): Promise<WorkspaceDelta | null>;
	watchPath(
		path: string,
		options: WatchOptions,
		callback: (paths: string[]) => void,
	): Promise<Unsubscribe>;
	openExternalUrl(url: string): Promise<void>;
	openAgentClient(input: OpenAgentClientInput): Promise<void>;
	openPathFromLink(path: string): Promise<OpenPathFromLinkResult>;
	openPathInDefaultApp(path: string): Promise<void>;
	revealFile(path: string): Promise<void>;
	resolvePath(path: string): Promise<string>;
	realPath(path: string): Promise<string>;
	toAssetUrl(path: string): string;
	getLaunchFilePath(): Promise<string | null>;
	getLaunchWorkspacePath(): Promise<string | null>;
	setThemeSource(source: ThemePreference): Promise<void>;
	getSpellcheckState(): Promise<SpellcheckState>;
	setSpellcheckEnabled(enabled: boolean): Promise<void>;
	setSpellcheckLanguages(languages: string[]): Promise<void>;
	setMenuState(state: MenuState): Promise<void>;
	setShortcutBindings(bindings: CommandBindings): Promise<void>;
	getUpdateState(): Promise<DesktopUpdateState>;
	getTelemetryConsent(): Promise<TelemetryConsent>;
	setTelemetryConsent(consent: TelemetryChoice): Promise<TelemetryConsent>;
	recordTelemetryActivity(input: { usedHtmlApp: boolean }): Promise<void>;
	getFullScreen(): Promise<boolean>;
	/** Sends title drag moves over IPC to the main process, which owns BrowserWindow. */
	moveWindow(x: number, y: number): Promise<void>;
	zoomWindow(direction: ZoomDirection): Promise<void>;
	checkForUpdates(): Promise<void>;
	installUpdate(): Promise<void>;
	onOpenFile(callback: (path: string) => void): Unsubscribe;
	onUpdateStateChange(
		callback: (state: DesktopUpdateState) => void,
	): Unsubscribe;
	onMenuCreateMarkdownFile(callback: () => void): Unsubscribe;
	onMenuCreateHtmlFile(callback: () => void): Unsubscribe;
	onMenuCreateDiagramFile(callback: () => void): Unsubscribe;
	onMenuOpenFile(callback: () => void): Unsubscribe;
	onMenuCreateWorkspace(callback: () => void): Unsubscribe;
	onMenuOpenFolder(callback: () => void): Unsubscribe;
	onMenuOpenSettings(callback: () => void): Unsubscribe;
	onMenuOpenChangelog(callback: () => void): Unsubscribe;
	onMenuInstallHubbleSkills(callback: () => void): Unsubscribe;
	onMenuCopyAsMarkdown(callback: () => void): Unsubscribe;
	onMenuShowWorkspaceSwitcher(callback: () => void): Unsubscribe;
	onMenuGoToFile(callback: () => void): Unsubscribe;
	onMenuNewTab(callback: () => void): Unsubscribe;
	onMenuSyncWorkspace(callback: () => void): Unsubscribe;
	onWorkspaceChanged(
		callback: (event: WorkspaceWatchEvent) => void,
	): Unsubscribe;
	onMenuToggleTerminal(callback: () => void): Unsubscribe;
	onMenuGoBack(callback: () => void): Unsubscribe;
	onMenuGoForward(callback: () => void): Unsubscribe;
	onMenuCloseTab(callback: () => void): Unsubscribe;
	onMenuReopenClosedTab(callback: () => void): Unsubscribe;
	onMenuNextTab(callback: () => void): Unsubscribe;
	onMenuPreviousTab(callback: () => void): Unsubscribe;
	onMenuExpandAllFolders(callback: () => void): Unsubscribe;
	onMenuCollapseAllFolders(callback: () => void): Unsubscribe;
	onMenuToggleSourceMode(callback: () => void): Unsubscribe;
	onUndoDelete(callback: () => void): Unsubscribe;
	onMenuEdit(callback: (command: EditCommand) => void): Unsubscribe;
	onMenuZoom(callback: (command: ZoomCommand) => void): Unsubscribe;
	onWindowFocus(callback: () => void): Unsubscribe;
	onFullScreenChange(callback: (isFullScreen: boolean) => void): Unsubscribe;

	// Terminal
	terminalStart(cwd: string, options?: TerminalStartOptions): Promise<string>;
	terminalWrite(sessionId: string, data: string): Promise<void>;
	terminalResize(sessionId: string, cols: number, rows: number): Promise<void>;
	terminalStop(sessionId: string): Promise<void>;
	onTerminalData(
		sessionId: string,
		callback: (data: string) => void,
	): Unsubscribe;
	onTerminalExit(sessionId: string, callback: () => void): Unsubscribe;
};
