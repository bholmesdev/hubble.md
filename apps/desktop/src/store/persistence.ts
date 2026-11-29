import {
	CHAT_MESSAGE_LIMIT,
	CHAT_TEXT_LIMIT,
	chatAttachmentSchema,
	chatMessageSchema,
} from "@hubble.md/chat";
import {
	type CommandBindings,
	cleanCommandBindings,
} from "@hubble.md/commands";
import { z } from "zod";
import { pathEquals } from "../lib/filePath";
import { isSidebarOpen, type SidebarState } from "../lib/sidebarMachine";
import type { ThemePreference } from "../theme";
import { DEFAULT_CHAT_COMMAND } from "./settings";
import {
	emptyDoc,
	type FileEntry,
	type FolderEntry,
	type SortMode,
} from "./state";
import {
	MAX_CLOSED_TABS,
	type TabSession,
	type TabsState,
	tabSession,
	tabsFromSession,
} from "./tabs";

type WorkspaceState = {
	workspacePath: string | null;
	recentWorkspaces: string[];
	sortMode: SortMode;
	files: FileEntry[];
	folders: FolderEntry[];
	pinnedNotes: string[];
};

type DocumentState = ReturnType<typeof emptyDoc>;

export type TerminalPosition = "bottom" | "right";
export type SidebarView = "folders" | "inbox";

type UiState = {
	sidebars: SidebarState;
	rightSidebarWidth: number;
	sidebarView: SidebarView;
	isSwitcherOpen: boolean;
	isTerminalOpen: boolean;
	terminalPosition: TerminalPosition;
	pendingTerminalCommand: string | null;
};

type SettingsState = {
	chatCommand: string;
	codeFileOpenMode: CodeFileOpenMode;
	lastSeenVersion: string | null;
	shortcutBindings: CommandBindings;
	theme: ThemePreference;
	/** Grid mode for every diagram, not saved per file. */
	diagramGrid: boolean;
	/** The user closed the diagram toast that offers the Hubble skills. */
	skillToastDismissed: boolean;
};

export type CodeFileOpenMode = "hubble" | "default-app";

export type DesktopState = {
	workspace: WorkspaceState;
	document: DocumentState;
	tabs: TabsState;
	tabSessions: Record<string, TabSession>;
	ui: UiState;
	settings: SettingsState;
};

type Persisted = {
	tabSessions?: Record<string, TabSession>;
	workspace?: {
		workspacePath?: string | null;
		recentWorkspaces?: string[];
		sortMode?: SortMode;
	};
	ui?: {
		rightSidebarOpen?: boolean;
		rightSidebarWidth?: number;
		sidebarOpen?: boolean;
		sidebarView?: SidebarView;
		isTerminalOpen?: boolean;
		terminalPosition?: TerminalPosition;
	};
	settings?: {
		chatCommand?: string;
		codeFileOpenMode?: CodeFileOpenMode;
		lastSeenVersion?: string | null;
		shortcutBindings?: unknown;
		theme?: ThemePreference;
		diagramGrid?: boolean;
		skillToastDismissed?: boolean;
	};
};

export const STORAGE_KEY = "hubble-desktop-app";

function readStorage<T>(key: string): T | null {
	if (typeof localStorage === "undefined") return null;

	try {
		const raw = localStorage.getItem(key);
		if (!raw) return null;
		return JSON.parse(raw) as T;
	} catch {
		return null;
	}
}

function hydrateWorkspace(ws: Persisted["workspace"]): WorkspaceState {
	return {
		workspacePath: ws?.workspacePath ?? null,
		recentWorkspaces: Array.isArray(ws?.recentWorkspaces)
			? ws.recentWorkspaces
			: [],
		sortMode: ws?.sortMode === "alpha" ? "alpha" : "recent",
		files: [],
		folders: [],
		pinnedNotes: [],
	};
}

export function getInitialState(): DesktopState {
	const p = readStorage<Persisted>(STORAGE_KEY);
	const workspace = hydrateWorkspace(p?.workspace);
	const tabSessions = readTabSessions(p?.tabSessions);
	return {
		workspace,
		tabSessions,
		document: emptyDoc(),
		tabs: tabsFromSession(tabSessions[workspace.workspacePath ?? ""]),
		ui: {
			// Saved booleans remain the on-disk format; RESTORE validates them at the first measured size.
			sidebars: {
				mode: "docked",
				open:
					(p?.ui?.sidebarOpen ?? false)
						? (p?.ui?.rightSidebarOpen ?? true)
							? "both"
							: "left"
						: (p?.ui?.rightSidebarOpen ?? true)
							? "right"
							: "none",
			},
			rightSidebarWidth:
				typeof p?.ui?.rightSidebarWidth === "number" &&
				Number.isFinite(p.ui.rightSidebarWidth)
					? Math.max(280, Math.min(900, p.ui.rightSidebarWidth))
					: 360,
			// Older profiles without a saved view keep their original Folders default.
			sidebarView: !p || p.ui?.sidebarView === "inbox" ? "inbox" : "folders",
			isSwitcherOpen: false,
			isTerminalOpen: p?.ui?.isTerminalOpen ?? false,
			terminalPosition:
				p?.ui?.terminalPosition === "right" ? "right" : "bottom",
			pendingTerminalCommand: null,
		},
		settings: {
			chatCommand:
				typeof p?.settings?.chatCommand === "string"
					? p.settings.chatCommand
					: DEFAULT_CHAT_COMMAND,
			codeFileOpenMode:
				p?.settings?.codeFileOpenMode === "default-app"
					? "default-app"
					: "hubble",
			// A missing field on an existing install means the user updated from
			// a release that predates version tracking: treat the running version
			// as news. Only a truly fresh install starts at null (no callout).
			lastSeenVersion:
				typeof p?.settings?.lastSeenVersion === "string"
					? p.settings.lastSeenVersion
					: p
						? ""
						: null,
			shortcutBindings: cleanCommandBindings(p?.settings?.shortcutBindings),
			theme:
				p?.settings?.theme === "light" || p?.settings?.theme === "dark"
					? p.settings.theme
					: "system",
			diagramGrid: p?.settings?.diagramGrid === true,
			skillToastDismissed: p?.settings?.skillToastDismissed === true,
		},
	};
}

export function serialize(state: DesktopState): Persisted {
	return {
		tabSessions: {
			...state.tabSessions,
			[state.workspace.workspacePath ?? ""]: tabSession(state.tabs),
		},
		workspace: {
			workspacePath: state.workspace.workspacePath,
			recentWorkspaces: state.workspace.recentWorkspaces,
			sortMode: state.workspace.sortMode,
		},
		ui: {
			rightSidebarOpen: isSidebarOpen(state.ui.sidebars, "right"),
			rightSidebarWidth: state.ui.rightSidebarWidth,
			sidebarOpen: isSidebarOpen(state.ui.sidebars, "left"),
			sidebarView: state.ui.sidebarView,
			isTerminalOpen: state.ui.isTerminalOpen,
			terminalPosition: state.ui.terminalPosition,
		},
		settings: {
			chatCommand: state.settings.chatCommand,
			codeFileOpenMode: state.settings.codeFileOpenMode,
			lastSeenVersion: state.settings.lastSeenVersion,
			shortcutBindings: state.settings.shortcutBindings,
			theme: state.settings.theme,
			diagramGrid: state.settings.diagramGrid,
			skillToastDismissed: state.settings.skillToastDismissed,
		},
	};
}

const closedTabSchema = z.object({
	path: z.string().min(1),
	index: z.number().int().nonnegative(),
});

const conversationSchema = z.object({
	messages: z
		.array(chatMessageSchema)
		.max(CHAT_MESSAGE_LIMIT)
		.transform((messages) =>
			messages.map((message) =>
				message.status === "streaming"
					? { ...message, status: "stopped" as const }
					: message,
			),
		),
	draft: z.string().max(CHAT_TEXT_LIMIT),
	attachments: z.array(chatAttachmentSchema).max(20).optional(),
	model: z.string().max(200),
});

const tabSessionSchema = z
	.object({
		entries: z
			.array(
				z.object({
					id: z.string().uuid(),
					path: z.string().min(1),
				}),
			)
			.optional()
			.catch(undefined),
		chats: z
			.record(z.string(), conversationSchema.nullable().catch(null))
			.catch({}),
		activeTabId: z.string().uuid().nullable().optional().catch(undefined),
		// Legacy input only: older releases saved paths instead of tab IDs.
		paths: z
			.array(z.string().min(1).catch(""))
			.optional()
			.catch(undefined)
			.transform((paths) =>
				(paths ?? []).filter(
					(path, index, all) =>
						path &&
						!all.slice(0, index).some((previous) => pathEquals(previous, path)),
				),
			),
		activePath: z.string().nullable().optional().catch(null),

		closed: z
			.array(closedTabSchema)
			.catch([])
			.transform((closed) => closed.slice(-MAX_CLOSED_TABS)),
	})
	.transform(
		({
			paths,
			activePath,
			closed,
			entries,
			activeTabId,
			chats,
		}): TabSession => {
			// Convert every saved workspace before it reaches the tab model, so the
			// next preference save also upgrades workspaces that haven't been opened.
			const ids = new Set<string>();
			const currentEntries = (
				entries ??
				// Legacy migration: assign stable IDs to the saved paths.
				paths.map((path) => ({ id: crypto.randomUUID(), path }))
			).map((entry) => {
				const id = ids.has(entry.id) ? crypto.randomUUID() : entry.id;
				ids.add(id);
				return { id, path: entry.path };
			});
			let active = activeTabId && ids.has(activeTabId) ? activeTabId : null;
			// Legacy migration: translate the selected path to its new tab ID.
			if (!active && !entries && activePath)
				active =
					currentEntries.find((entry) => pathEquals(entry.path, activePath))
						?.id ?? null;
			return {
				entries: currentEntries,
				activeTabId: active ?? currentEntries[0]?.id ?? null,
				closed,
				chats: Object.fromEntries(
					Object.entries(chats).filter(
						([id, chat]) => ids.has(id) && chat !== null,
					),
				) as NonNullable<TabSession["chats"]>,
			};
		},
	);

const tabSessionsSchema = z
	.record(z.string(), tabSessionSchema.nullable().catch(null))
	.catch({});

function readTabSessions(value: unknown): Record<string, TabSession> {
	return Object.fromEntries(
		Object.entries(tabSessionsSchema.parse(value)).filter(
			(entry): entry is [string, TabSession] => entry[1] !== null,
		),
	);
}
