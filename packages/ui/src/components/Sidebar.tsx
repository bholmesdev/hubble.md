import { Menu } from "@base-ui/react/menu";
import { Select } from "@base-ui/react/select";
import {
	type CollisionDetection,
	DndContext,
	type DragEndEvent,
	type DragOverEvent,
	DragOverlay,
	type DragStartEvent,
	type Modifier,
	PointerSensor,
	pointerWithin,
	useDraggable,
	useDroppable,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import { matchesCommandShortcut } from "@hubble.md/commands/react";
import { useEventListener } from "@hubble.md/core/events";
import {
	type CSSProperties,
	type KeyboardEvent as ReactKeyboardEvent,
	type ReactNode,
	useRef,
	useState,
} from "react";
import MingcuteAddLine from "~icons/mingcute/add-line";
import MingcuteAzSortAscendingLettersLine from "~icons/mingcute/az-sort-ascending-letters-line";
import MingcuteCheckLine from "~icons/mingcute/check-line";
import MingcuteCodeLine from "~icons/mingcute/code-line";
import MingcuteCopy2Line from "~icons/mingcute/copy-2-line";
import MingcuteDeleteLine from "~icons/mingcute/delete-line";
import MingcuteDrawingBoardLine from "~icons/mingcute/drawing-board-line";
import MingcuteEditLine from "~icons/mingcute/edit-line";
import MingcuteExternalLinkLine from "~icons/mingcute/external-link-line";
import MingcuteFolderOpenLine from "~icons/mingcute/folder-open-line";
import MingcuteMore2Line from "~icons/mingcute/more-2-line";
import MingcuteNewFolderLine from "~icons/mingcute/new-folder-line";
import MingcutePinFill from "~icons/mingcute/pin-fill";
import MingcutePinLine from "~icons/mingcute/pin-line";
import MingcuteRightLine from "~icons/mingcute/right-line";
import MingcuteSortDescendingLine from "~icons/mingcute/sort-descending-line";
import { useResizeSeparator } from "../hooks/useResizeSeparator";
import { isEditableEventTarget } from "../lib/dom";
import {
	dirname,
	fileNameFromPath,
	normalizeDisplayPath,
	splitFileName,
} from "../lib/filePath";
import { shouldShowFooterDivider } from "../lib/scrollOverflow";
import { useCommandShortcut } from "../lib/shortcut";
import { cn } from "../lib/utils";
import { Button } from "../primitives/button";
import {
	EDITOR_INPUT_SELECTOR,
	useSidebarKeyboardNav,
} from "./useSidebarKeyboardNav";
import {
	type SidebarFile,
	type SidebarFolder,
	type SidebarRow,
	type SidebarSortMode,
	useSidebarTree,
} from "./useSidebarTree";

export type { SidebarFile, SidebarFolder, SidebarSortMode };

export type SidebarMoveItem =
	| { kind: "file"; path: string }
	| { kind: "folder"; folderId: string };

export type SidebarMoveItemInput = {
	items: SidebarMoveItem[];
	targetFolderId: string | null;
};

export type SidebarDeleteItem = SidebarMoveItem;

export type SidebarFocusedItem =
	| { kind: "file"; path: string }
	| { kind: "folder"; folderId: string }
	| null;

type RenameItem =
	| {
			kind: "file";
			path: string;
			origin?: "new-note";
	  }
	| {
			kind: "folder";
			path: string;
			displayPath: string;
			parentDisplayPath: string;
	  };

type SidebarSelectableRow = Extract<SidebarRow, { kind: "file" | "folder" }>;
export type SidebarActionSelection = {
	files: SidebarFile[];
	folders: string[];
	count: number;
};

export type SidebarSelectionState = {
	selectedKeys: Set<string>;
	anchorKey: string | null;
};

export type SidebarSelectionMode =
	// plain click: select only this row
	| "replace"
	// add or remove one row without a click gesture
	| "toggle"
	// shift click: select every row between the anchor and this row
	| "range";

export type SidebarRowClickMode = "range" | "new-tab" | "replace";

/** Shift range-selects. Cmd/Ctrl-click opens a file in a new tab. */
export function sidebarRowClickMode(
	event: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean },
	kind: "file" | "folder",
): SidebarRowClickMode {
	if (event.shiftKey) return "range";
	if ((event.metaKey || event.ctrlKey) && kind === "file") return "new-tab";
	return "replace";
}

export type SidebarMoveCandidate =
	| {
			kind: "file";
			path: string;
			key: string;
			parentFolderId: string | null;
	  }
	| {
			kind: "folder";
			folderId: string;
			key: string;
			parentFolderId: string | null;
	  };

function sidebarFileKey(path: string) {
	return `file:${path}`;
}

export function sidebarRowKey(row: SidebarRow): string | null {
	if (row.kind === "section") return null;
	return row.kind === "file"
		? sidebarFileKey(row.file.path)
		: `folder:${row.id}`;
}

export function sidebarFocusTarget({
	rows,
	focusedIndex,
	selectedKeys,
}: {
	rows: SidebarRow[];
	focusedIndex: number | null;
	selectedKeys: Set<string>;
}) {
	let row = focusedIndex !== null ? rows[focusedIndex] : undefined;
	if (!row && selectedKeys.size === 1) {
		row = rows.find((candidate) => {
			const key = sidebarRowKey(candidate);
			return key !== null && selectedKeys.has(key);
		});
	}
	if (!row || row.kind === "section") return null;
	return row.kind === "file"
		? { kind: "file" as const, path: row.file.path }
		: { kind: "folder" as const, folderId: row.id };
}

export function sidebarCreationFolderId(input: {
	rows: SidebarRow[];
	focusedIndex: number | null;
	selectedKeys: Set<string>;
}) {
	const item = sidebarFocusTarget(input);
	return item?.kind === "folder" ? item.folderId : null;
}

export function snapSidebarSelection(
	selection: SidebarSelectionState,
	activePath: string | null,
): SidebarSelectionState {
	if (selection.selectedKeys.size > 1) return selection;
	const key = activePath ? sidebarFileKey(activePath) : null;
	const unchanged = key
		? selection.selectedKeys.size === 1 && selection.selectedKeys.has(key)
		: selection.selectedKeys.size === 0;
	if (unchanged) return selection;
	return {
		selectedKeys: new Set(key ? [key] : []),
		anchorKey: key,
	};
}

export function applySidebarSelection({
	anchorKey,
	mode,
	rows,
	selectedKeys,
	targetKey,
}: {
	anchorKey: string | null;
	mode: SidebarSelectionMode;
	rows: SidebarRow[];
	selectedKeys: Set<string>;
	targetKey: string | null;
}): SidebarSelectionState {
	const rowKeys = rows.map(sidebarRowKey);
	const selectableKeys = new Set(rowKeys.filter((key) => key !== null));
	if (!targetKey || !selectableKeys.has(targetKey)) {
		return { selectedKeys, anchorKey };
	}
	if (mode === "replace") {
		return { selectedKeys: new Set([targetKey]), anchorKey: targetKey };
	}
	if (mode === "toggle") {
		const next = new Set(selectedKeys);
		if (next.has(targetKey)) next.delete(targetKey);
		else next.add(targetKey);
		return { selectedKeys: next, anchorKey: targetKey };
	}

	const anchorIndex = anchorKey ? rowKeys.indexOf(anchorKey) : -1;
	const targetIndex = rowKeys.indexOf(targetKey);
	if (anchorIndex < 0 || targetIndex < 0) {
		return { selectedKeys: new Set([targetKey]), anchorKey: targetKey };
	}
	const [start, end] =
		anchorIndex < targetIndex
			? [anchorIndex, targetIndex]
			: [targetIndex, anchorIndex];
	return {
		selectedKeys: new Set(
			rowKeys.slice(start, end + 1).filter((key) => key !== null),
		),
		anchorKey,
	};
}

function pruneSidebarSelection(
	selection: SidebarSelectionState,
	rows: SidebarRow[],
): SidebarSelectionState {
	const validKeys = new Set(
		rows.map(sidebarRowKey).filter((key) => key !== null),
	);
	const nextKeys = new Set(
		[...selection.selectedKeys].filter((key) => validKeys.has(key)),
	);
	const nextAnchor =
		selection.anchorKey && validKeys.has(selection.anchorKey)
			? selection.anchorKey
			: null;
	if (
		nextAnchor === selection.anchorKey &&
		nextKeys.size === selection.selectedKeys.size &&
		[...nextKeys].every((key) => selection.selectedKeys.has(key))
	) {
		return selection;
	}
	return { selectedKeys: nextKeys, anchorKey: nextAnchor };
}

export function sidebarMoveCandidateFromRow(
	row: SidebarRow,
	getDisplayPath: (path: string) => string,
): SidebarMoveCandidate | null {
	const key = sidebarRowKey(row);
	if (!key || row.kind === "section") return null;
	return row.kind === "file"
		? {
				kind: "file",
				path: row.file.path,
				key,
				// folderIds live in the display-path namespace, but file rows
				// carry an absolute disk path, so map it back to a display path
				// before deriving the parent folderId.
				parentFolderId: folderIdFromDisplayPath(getDisplayPath(row.file.path)),
			}
		: {
				kind: "folder",
				folderId: row.id,
				key,
				parentFolderId: parentFolderId(row.id),
			};
}

function sidebarMoveItemFromCandidate(
	candidate: SidebarMoveCandidate,
): SidebarMoveItem {
	return candidate.kind === "file"
		? { kind: "file", path: candidate.path }
		: { kind: "folder", folderId: candidate.folderId };
}

export function sidebarMoveItemsForDrag({
	draggedItem,
	getDisplayPath,
	rows,
	selectedKeys,
	targetFolderId,
}: {
	draggedItem: SidebarMoveCandidate;
	getDisplayPath: (path: string) => string;
	rows: SidebarRow[];
	selectedKeys: Set<string>;
	targetFolderId: string | null;
}): SidebarMoveItem[] {
	const selectedCandidates = selectedKeys.has(draggedItem.key)
		? rows
				.map((row) => sidebarMoveCandidateFromRow(row, getDisplayPath))
				.filter(
					(candidate): candidate is SidebarMoveCandidate =>
						candidate !== null && selectedKeys.has(candidate.key),
				)
		: [draggedItem];
	const validCandidates = selectedCandidates.filter(
		(candidate) => !isInvalidMove(candidate, targetFolderId),
	);
	return removeDescendantMoveCandidates(validCandidates).map(
		sidebarMoveItemFromCandidate,
	);
}

function removeDescendantMoveCandidates(
	candidates: SidebarMoveCandidate[],
): SidebarMoveCandidate[] {
	// A moving folder already carries its descendants on disk.
	const selectedFolderIds = candidates
		.filter(
			(
				candidate,
			): candidate is Extract<SidebarMoveCandidate, { kind: "folder" }> =>
				candidate.kind === "folder",
		)
		.map((candidate) => candidate.folderId);
	return candidates.filter((candidate) => {
		if (candidate.kind === "folder") {
			return !selectedFolderIds.some(
				(folderId) =>
					folderId !== candidate.folderId &&
					candidate.folderId.startsWith(folderId),
			);
		}
		return !selectedFolderIds.some((folderId) =>
			candidate.parentFolderId?.startsWith(folderId),
		);
	});
}

const sidebarActionClass =
	"flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-start text-[11px] font-normal outline-hidden select-none";
const sidebarActionIconClass =
	"inline-flex size-4 shrink-0 items-center justify-center [&_svg]:size-3.5";
const sidebarRowContentClass =
	"flex min-w-0 flex-1 items-center gap-1 [padding-block:var(--row-pad-block)] [padding-inline-end:1.25rem] text-start text-[length:var(--font-size-sidebar)]";
const sidebarRowActionButtonClass =
	"inline-flex size-5 shrink-0 items-center justify-center rounded-sm border border-transparent bg-transparent text-current opacity-0 outline-hidden group-hover/sidebar-row:opacity-100 aria-expanded:opacity-100 focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/40";
const DEFAULT_SIDEBAR_WIDTH = 220;
const MIN_SIDEBAR_WIDTH = 180;
const MAX_SIDEBAR_WIDTH = 360;
const COLLAPSE_EDGE_DISTANCE = 24;
const RESIZE_HANDLE_WIDTH = 10;
const DRAG_EXPAND_DELAY_MS = 500;
const DRAG_CHIP_OFFSET = 2;
const SEGMENT_DROP = "sidebar-drop:segment:";
const alignChipToCursor: Modifier = ({
	activeNodeRect,
	activatorEvent,
	transform,
}) => {
	if (!activeNodeRect || !(activatorEvent instanceof MouseEvent))
		return transform;
	return {
		...transform,
		x:
			transform.x +
			activatorEvent.clientX -
			activeNodeRect.left +
			DRAG_CHIP_OFFSET,
		y:
			transform.y +
			activatorEvent.clientY -
			activeNodeRect.top +
			DRAG_CHIP_OFFSET,
	};
};
const segmentFirstCollision: CollisionDetection = (args) => {
	const pointerCollisions = pointerWithin(args);
	const segmentCollisions = pointerCollisions.filter((collision) =>
		String(collision.id).startsWith(SEGMENT_DROP),
	);
	return segmentCollisions.length > 0 ? segmentCollisions : pointerCollisions;
};

function defaultGetDisplayPath(path: string) {
	return path;
}

export function Sidebar({
	files,
	folders = [],
	currentPath,
	pendingPath,
	sortMode,
	storageScope,
	header,
	children,
	footer,
	emptyState,
	getDisplayPath = defaultGetDisplayPath,
	onCollapse,
	onSortModeChange,
	onSelectFile,
	onOpenFileInNewTab,
	onOpenFileInDefaultApp,
	onRevealFile,
	onCopyFilePath,
	onRevealFolder,
	onCopyFolderPath,
	onFocusedItemChange,
	revealLabel,
	onRenameFile,
	onRenameFolder,
	onDeleteFile,
	onDeleteItems,
	onTogglePinnedFile,
	onCreateFile,
	onCreateHtmlFile,
	onCreateDiagramFile,
	onCreateFolder,
	onDeleteFolder,
	onMoveItem,
}: {
	files: SidebarFile[];
	folders?: SidebarFolder[];
	currentPath: string | null;
	pendingPath?: string | null;
	sortMode: SidebarSortMode;
	/** Stable key used to persist folder expansion for one workspace/open folder. */
	storageScope?: string | null;
	header?: ReactNode;
	/** Replaces the file tree, e.g. with another view over the same files. */
	children?: ReactNode;
	footer?: ReactNode;
	emptyState?: ReactNode;
	getDisplayPath?: (path: string) => string;
	onCollapse?: () => void;
	onSortModeChange: (mode: SidebarSortMode) => void;
	onSelectFile: (path: string) => void;
	onOpenFileInNewTab?: (
		path: string,
		options?: { background: boolean },
	) => void;
	onOpenFileInDefaultApp?: (path: string) => void;
	onRevealFile?: (path: string) => void;
	onCopyFilePath?: (path: string) => void;
	onRevealFolder?: (folderId: string) => void;
	onCopyFolderPath?: (folderId: string) => void;
	onFocusedItemChange?: (item: SidebarFocusedItem) => void;
	revealLabel?: string;
	onRenameFile?: (
		path: string,
		nextName: string,
		options: {
			origin: "new-note" | "rename";
			commit: "enter" | "blur";
		},
	) => void;
	onRenameFolder?: (
		folderId: string,
		nextName: string,
		targetDisplayPath: string,
	) => void;
	onDeleteFile?: (path: string) => void;
	onDeleteItems?: (items: SidebarDeleteItem[]) => void;
	onTogglePinnedFile?: (path: string) => void;
	onCreateFile?: (folderId: string | null) => Promise<string | null>;
	/** HTML apps and diagrams: the app names them, not the sidebar. */
	onCreateHtmlFile?: (folderId: string | null) => void;
	onCreateDiagramFile?: (folderId: string | null) => void;
	onCreateFolder?: (folderId: string | null) => Promise<string | null>;
	onDeleteFolder?: (folderId: string) => void;
	onMoveItem?: (input: SidebarMoveItemInput) => Promise<void> | void;
}) {
	const navRef = useRef<HTMLDivElement>(null);
	const dragExpansion = useRef<{
		folderId: string;
		nav: HTMLDivElement;
		timer: number;
	} | null>(null);
	const focusedRowElement = useRef<HTMLElement | null>(null);
	const renameInputRef = useRef<HTMLInputElement | null>(null);
	const attachRenameInput = (input: HTMLInputElement | null) => {
		renameInputRef.current = input;
		input?.focus();
		input?.select();
	};
	const [openActionsPath, setOpenActionsPath] = useState<string | null>(null);
	const [renamingItem, setRenamingItem] = useState<RenameItem | null>(null);
	const [renameDraft, setRenameDraft] = useState("");
	const [showFooterBorder, setShowFooterBorder] = useState(false);
	// Which list (the tree or a replacement view) has scrolled away from its top.
	const [scrolledList, setScrolledList] = useState<"tree" | "children" | null>(
		null,
	);
	const [deleteOnCancel, setDeleteOnCancel] = useState<{
		kind: RenameItem["kind"];
		path: string;
		draft: string;
	} | null>(null);
	const [renameError, setRenameError] = useState<string | null>(null);
	const [pendingFocusDisplayPath, setPendingFocusDisplayPath] = useState<
		string | null
	>(null);
	const [activeDragLabel, setActiveDragLabel] = useState<string | null>(null);
	const [activeDragKeys, setActiveDragKeys] = useState<Set<string>>(new Set());
	const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
	const highlightPath = pendingPath ?? currentPath;
	// Whether the file tree or a replacement view (`children`) is showing.
	const list = children ? "children" : "tree";
	const uncompactFolderId =
		deleteOnCancel?.kind === "folder" ? deleteOnCancel.path : null;
	const { collapseFolder, expandFolder, persistExpansion, rows, toggleFolder } =
		useSidebarTree({
			files,
			folders,
			getDisplayPath,
			highlightPath,
			sortMode,
			storageScope,
			uncompactFolderId,
		});
	const [selection, setSelection] = useState<SidebarSelectionState>({
		selectedKeys: new Set(),
		anchorKey: null,
	});
	const selectedKeys = selection.selectedKeys;
	const sensors = useSensors(
		useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
	);
	const beginRename = (
		item: RenameItem,
		label: string,
		options?: { deleteOnUnchangedCancel?: boolean },
	) => {
		const name = splitFileName(label).name;
		setOpenActionsPath(null);
		setRenamingItem(item);
		setRenameDraft(name);
		setDeleteOnCancel(
			options?.deleteOnUnchangedCancel
				? { kind: item.kind, path: item.path, draft: name }
				: null,
		);
		setRenameError(null);
	};
	const createFile = async (folderId: string | null) => {
		if (!onCreateFile) return;
		setOpenActionsPath(null);
		if (folderId) expandFolder(folderId);
		const path = await onCreateFile(folderId);
		if (!path) return;
		beginRename(
			{ kind: "file", path, origin: "new-note" },
			fileNameFromPath(getDisplayPath(path)),
			{
				deleteOnUnchangedCancel: true,
			},
		);
	};
	const createTypedFile = (
		create: ((folderId: string | null) => void) | undefined,
		folderId: string | null,
	) => {
		if (!create) return;
		setOpenActionsPath(null);
		if (folderId) expandFolder(folderId);
		create(folderId);
	};
	const createFolder = async (folderId: string | null) => {
		if (!onCreateFolder) return;
		setOpenActionsPath(null);
		if (folderId) expandFolder(folderId);
		const path = await onCreateFolder(folderId);
		if (!path) return;
		const displayPath = normalizeDisplayPath(getDisplayPath(path));
		const id = displayPath.endsWith("/") ? displayPath : `${displayPath}/`;
		beginRename(
			{
				kind: "folder",
				path: id,
				displayPath,
				parentDisplayPath: dirname(displayPath),
			},
			fileNameFromPath(displayPath),
			{
				deleteOnUnchangedCancel: true,
			},
		);
	};
	const activateRow = (row: SidebarRow) => {
		if (row.kind === "file") onSelectFile(row.file.path);
		else if (row.kind === "folder") toggleFolder(row.id);
	};
	const updateSelection = (row: SidebarRow, mode: SidebarSelectionMode) => {
		const targetKey = sidebarRowKey(row);
		setSelection((current) =>
			applySidebarSelection({
				anchorKey: current.anchorKey,
				mode,
				rows,
				selectedKeys: current.selectedKeys,
				targetKey,
			}),
		);
	};
	const replaceSelection = (row: SidebarRow) => {
		updateSelection(row, "replace");
	};
	const handleRowClick = (
		row: SidebarSelectableRow,
		event: React.MouseEvent<HTMLButtonElement>,
	) => {
		const clickMode = sidebarRowClickMode(event, row.kind);
		if (clickMode === "range") {
			updateSelection(row, "range");
			event.preventDefault();
			return;
		}
		if (clickMode === "new-tab" && onOpenFileInNewTab && row.kind === "file") {
			event.preventDefault();
			onOpenFileInNewTab(row.file.path, { background: true });
			return;
		}
		updateSelection(row, "replace");
		if (row.kind === "file" && event.detail > 1) return;
		activateRow(row);
		requestAnimationFrame(() => navRef.current?.focus());
	};
	const enterRowEdit = (row: SidebarRow) => {
		if (row.kind === "file" && onRenameFile)
			beginRename({ kind: "file", path: row.file.path }, row.label);
		else if (row.kind === "folder" && onRenameFolder)
			beginRename(
				{
					kind: "folder",
					path: row.id,
					displayPath: folderDisplayPath(row),
					parentDisplayPath: folderRenameParentDisplayPath(row),
				},
				row.label,
			);
		else if (row.kind === "section") return;
		else activateRow(row);
	};
	const expandRow = (row: SidebarRow) => {
		if (row.kind === "folder") expandFolder(row.id);
	};
	const collapseRow = (row: SidebarRow) => {
		if (row.kind === "folder") collapseFolder(row.id);
	};
	const activeIndex = rows.findIndex(
		(row) => row.kind === "file" && row.file.path === highlightPath,
	);
	const activeItem = activeIndex >= 0 ? rows[activeIndex] : null;
	const { focusedIndex, focusItem, onKeyDown, setFocusKey } =
		useSidebarKeyboardNav({
			items: rows,
			onSelect: activateRow,
			onEnter: enterRowEdit,
			onExpand: expandRow,
			onCollapse: collapseRow,
			activeIndex,
			getItemKey: sidebarRowKey,
			// Arrow keys leave multi-select mode.
			onNavigate: replaceSelection,
		});
	const creationFolderId = sidebarCreationFolderId({
		rows,
		focusedIndex,
		selectedKeys,
	});
	const handleDeleteSelection = (targetSelection: SidebarActionSelection) => {
		const actionable = sidebarDeleteSelection(
			targetSelection,
			getDisplayPath,
			Boolean(onDeleteItems || onDeleteFile),
			Boolean(onDeleteItems || onDeleteFolder),
		);
		if (actionable.count === 0) return;
		if (
			!window.confirm(
				`Delete ${actionable.count} ${actionable.count === 1 ? "item" : "items"}?`,
			)
		)
			return;
		if (onDeleteItems) {
			onDeleteItems([
				...actionable.files.map((file) => ({
					kind: "file" as const,
					path: file.path,
				})),
				...actionable.folders.map((folderId) => ({
					kind: "folder" as const,
					folderId,
				})),
			]);
			return;
		}
		for (const file of actionable.files) onDeleteFile?.(file.path);
		for (const folderId of actionable.folders) onDeleteFolder?.(folderId);
	};
	const handleTreeKeyDown = (event: React.KeyboardEvent) => {
		if (
			!isEditableEventTarget(event.target) &&
			matchesCommandShortcut(event.nativeEvent, "app.delete")
		) {
			const focusedRow = focusedIndex === null ? null : rows[focusedIndex];
			const focusedKey = focusedRow ? sidebarRowKey(focusedRow) : null;
			const activeKey = sidebarRowKey(rows[activeIndex]);
			const keys = focusedKey
				? selectedKeys.has(focusedKey)
					? selectedKeys
					: new Set([focusedKey])
				: selectedKeys.size > 0
					? selectedKeys
					: activeKey
						? new Set([activeKey])
						: selectedKeys;
			if (keys.size > 0) {
				event.preventDefault();
				handleDeleteSelection(sidebarActionSelection(rows, keys));
				return;
			}
		}
		onKeyDown(event);
	};
	const focusTarget = sidebarFocusTarget({ rows, focusedIndex, selectedKeys });
	const focusTargetKey =
		focusTarget?.kind === "file"
			? `file:${focusTarget.path}`
			: focusTarget?.kind === "folder"
				? `folder:${focusTarget.folderId}`
				: null;
	const connectFocusTarget = (node: HTMLElement) => {
		if (!onFocusedItemChange) return;
		focusedRowElement.current = node;
		onFocusedItemChange(focusTarget);
		return () => {
			if (focusedRowElement.current !== node) return;
			focusedRowElement.current = null;
			// A different focused row may attach in this same commit.
			queueMicrotask(() => {
				if (!focusedRowElement.current) onFocusedItemChange(null);
			});
		};
	};

	if (pendingFocusDisplayPath) {
		const row = rows.find(
			(row) =>
				row.kind === "file" &&
				normalizeDisplayPath(getDisplayPath(row.file.path)) ===
					pendingFocusDisplayPath,
		);
		if (row) {
			setFocusKey(sidebarRowKey(row));
			setPendingFocusDisplayPath(null);
		}
	}

	const prunedSelection = pruneSidebarSelection(selection, rows);
	if (prunedSelection !== selection) setSelection(prunedSelection);

	const [previousHighlightPath, setPreviousHighlightPath] = useState<
		string | null | undefined
	>(undefined);
	if (previousHighlightPath !== highlightPath) {
		setPreviousHighlightPath(highlightPath);
		setFocusKey(
			selectedKeys.size > 1
				? null
				: activeItem
					? sidebarRowKey(activeItem)
					: null,
		);
		const next = snapSidebarSelection(prunedSelection, highlightPath);
		if (next !== prunedSelection) setSelection(next);
	}

	// The selection follows the open file, so a bold row is always highlighted
	// too, however the file was opened. Returning to the editor also snaps a
	// selection that keyboard navigation moved back to the open file.
	const selectOpenFile = () => {
		focusItem(selectedKeys.size > 1 ? null : activeItem);
		setSelection((current) => snapSidebarSelection(current, highlightPath));
	};

	const isEditorTarget = (target: EventTarget | null) =>
		target instanceof Element && target.closest(EDITOR_INPUT_SELECTOR);

	useEventListener("document", "focusin", (event: FocusEvent) => {
		if (isEditorTarget(event.target)) selectOpenFile();
	});

	// Each list remounts at its top when shown. Reveal the open file when the
	// tree comes back, since it may have changed while another view showed.
	const [previousList, setPreviousList] = useState(list);
	if (list !== previousList) {
		setPreviousList(list);
		setScrolledList(null);
	}
	const [cancelDragExpansion] = useState(() => () => {
		const pending = dragExpansion.current;
		if (pending) window.clearTimeout(pending.timer);
		dragExpansion.current = null;
	});

	const [attachNavigation] = useState(() => (nav: HTMLDivElement | null) => {
		navRef.current = nav;
		if (!nav) return;
		nav
			.querySelector('[aria-current="page"]')
			?.scrollIntoView({ block: "nearest" });
		if (nav.scrollTop > 0) setScrolledList("tree");

		const update = () => setShowFooterBorder(shouldShowFooterDivider(nav));
		update();
		const observer = new MutationObserver(update);
		observer.observe(nav, { childList: true, subtree: true });
		return () => {
			observer.disconnect();
			if (navRef.current === nav) navRef.current = null;
			const pending = dragExpansion.current;
			if (pending?.nav === nav) {
				// The drag library can reattach its ref while the tree stays mounted.
				queueMicrotask(() => {
					if (!nav.isConnected && dragExpansion.current === pending) {
						cancelDragExpansion();
					}
				});
			}
		};
	});

	const handleDragStart = (event: DragStartEvent) => {
		const data = event.active.data.current as DragItemData | undefined;
		setActiveDragLabel(data?.label ?? null);
		setActiveDragKeys(
			data
				? new Set(selectedKeys.has(data.key) ? selectedKeys : [data.key])
				: new Set(),
		);
	};
	const endDrag = () => {
		cancelDragExpansion();
		setActiveDragLabel(null);
		setActiveDragKeys(new Set());
		setDropTarget(null);
	};
	const handleDragEnd = (event: DragEndEvent) => {
		endDrag();
		if (!onMoveItem || !event.over) return;
		const item = event.active.data.current as DragItemData | undefined;
		const target = event.over.data.current as DropTargetData | undefined;
		if (!item || !target) return;
		const targetFolderId = target.folderId;
		const items = sidebarMoveItemsForDrag({
			draggedItem: item,
			getDisplayPath,
			rows,
			selectedKeys,
			targetFolderId,
		});
		if (items.length === 0) return;
		void onMoveItem({
			items,
			targetFolderId,
		});
		setSelection({ selectedKeys: new Set(), anchorKey: null });
	};
	const handleDragOver = (event: DragOverEvent) => {
		const target = event.over?.data.current as DropTargetData | undefined;
		const folderId = target?.folderId ?? null;
		setDropTarget(event.over ? { id: String(event.over.id), folderId } : null);
		if (dragExpansion.current?.folderId === folderId) return;
		cancelDragExpansion();
		if (!folderId) return;
		const targetRow = rows.find(
			(row) =>
				row.kind === "folder" &&
				!row.expanded &&
				(row.id === folderId ||
					row.segments.some((segment) => segment.id === folderId)),
		);
		const nav = navRef.current;
		if (targetRow?.kind !== "folder" || !nav) return;
		// Let users hover a collapsed folder while dragging to reveal nested targets.
		const timer = window.setTimeout(() => {
			dragExpansion.current = null;
			if (!nav.isConnected) return;
			const row = nav.querySelector(
				`[data-sidebar-folder="${CSS.escape(targetRow.id)}"]`,
			);
			if (row?.getAttribute("aria-expanded") === "false") {
				expandFolder(targetRow.id);
			}
		}, DRAG_EXPAND_DELAY_MS);
		dragExpansion.current = { folderId, nav, timer };
	};

	const updateFooterBorder = () => {
		const navEl = navRef.current;
		setShowFooterBorder(navEl ? shouldShowFooterDivider(navEl) : false);
	};
	useEventListener(navRef, "scroll", updateFooterBorder, { passive: true });
	useEventListener("window", "resize", updateFooterBorder);

	const resetRename = () => {
		setRenamingItem(null);
		setRenameDraft("");
		setDeleteOnCancel(null);
		setRenameError(null);
	};

	const cancelRename = () => {
		const shouldDelete =
			deleteOnCancel &&
			renamingItem &&
			deleteOnCancel.kind === renamingItem.kind &&
			deleteOnCancel.path === renamingItem.path &&
			deleteOnCancel.draft === renameDraft;
		if (shouldDelete) {
			if (deleteOnCancel.kind === "file" && onDeleteFile)
				onDeleteFile(deleteOnCancel.path);
			else if (deleteOnCancel.kind === "folder" && onDeleteFolder)
				onDeleteFolder(deleteOnCancel.path);
		}
		resetRename();
		requestAnimationFrame(() => navRef.current?.focus());
	};

	const getRenameError = (item: RenameItem, draft: string) => {
		const nextName = draft.trim();
		if (!nextName) return null;
		const targetName = renameTargetName(item, nextName, getDisplayPath);
		if (!renameTargetExists(item, nextName, files, folders, getDisplayPath)) {
			return null;
		}
		return `A ${item.kind} ${targetName} already exists at this location.`;
	};

	const commitRename = (commit: "enter" | "blur") => {
		const item = renamingItem;
		if (!item) return;
		const nextName = renameDraft.trim();
		if (!nextName) {
			resetRename();
			if (commit === "enter")
				requestAnimationFrame(() => navRef.current?.focus());
			return;
		}
		const error = getRenameError(item, nextName);
		if (error) {
			setRenameError(error);
			requestAnimationFrame(() => renameInputRef.current?.focus());
			return;
		}
		const origin = item.kind === "file" ? (item.origin ?? "rename") : "rename";
		const handsOffFocus = origin === "new-note" && commit === "enter";
		if (commit === "enter" && !handsOffFocus) {
			setPendingFocusDisplayPath(
				renameTargetDisplayPath(item, nextName, getDisplayPath),
			);
			requestAnimationFrame(() => navRef.current?.focus());
		}
		resetRename();
		if (item.kind === "file")
			onRenameFile?.(item.path, nextName, {
				origin,
				commit,
			});
		else
			onRenameFolder?.(
				item.path,
				nextName,
				renameTargetDisplayPath(item, nextName, getDisplayPath),
			);
	};

	const tree = (
		<DndContext
			key={storageScope}
			collisionDetection={segmentFirstCollision}
			sensors={sensors}
			onDragStart={handleDragStart}
			onDragOver={handleDragOver}
			onDragEnd={handleDragEnd}
			onDragCancel={endDrag}
		>
			<DroppableSidebarNav
				onAttach={attachNavigation}
				active={isRootDropTarget(dropTarget)}
				enabled={Boolean(onMoveItem)}
				onBlur={(event) => {
					if (!event.currentTarget.contains(event.relatedTarget)) {
						focusItem(null);
					}
				}}
				onKeyDown={handleTreeKeyDown}
			>
				{rows.length === 0 && emptyState}
				{rows.map((row, index) => {
					const isFocused = focusedIndex === index;
					const isOpen = row.kind === "file" && row.file.path === highlightPath;
					const rowKey = sidebarRowKey(row);
					const isSelected = rowKey ? selectedKeys.has(rowKey) : false;
					const actionSelection =
						rowKey && isSelected
							? sidebarActionSelection(rows, selectedKeys)
							: sidebarActionSelection(
									rows,
									rowKey ? new Set([rowKey]) : new Set(),
								);
					const isRenaming =
						(row.kind === "file" &&
							renamingItem?.kind === "file" &&
							row.file.path === renamingItem.path) ||
						(row.kind === "folder" &&
							renamingItem?.kind === "folder" &&
							row.id === renamingItem.path);
					const isPinnedFile = row.kind === "file" && row.file.pinned;
					const canTogglePinnedFile = isPinnedFile && onTogglePinnedFile;
					const isPinnedSectionEnd =
						isPinnedFile && rows[index + 1]?.kind !== "file";
					if (row.kind === "section") {
						return (
							<div
								key={row.id}
								role="presentation"
								data-sidebar-index={index}
								className="flex items-center gap-1 px-2 pb-1 pt-2 text-[10px] font-medium uppercase text-muted-foreground"
							>
								<MingcutePinFill className="size-3 shrink-0" />
								{row.label}
							</div>
						);
					}
					const rowStyle = {
						paddingInlineStart: `${0.5 + row.depth * 0.75}rem`,
					} as React.CSSProperties;
					const chevron = (
						<span className="inline-flex size-3 shrink-0 items-center justify-center text-muted-foreground">
							{row.kind === "folder" && (
								<MingcuteRightLine
									className={cn(
										"size-3 transition-transform duration-150 ease-out",
										row.expanded && "rotate-90",
									)}
								/>
							)}
						</span>
					);
					const dropGroup = dropTarget
						? rowDropGroup({
								target: dropTarget,
								getDisplayPath,
								index,
								rows,
							})
						: null;
					const selectionGroup =
						isSelected && !dropGroup
							? rowSelectionGroup({ index, rows, selectedKeys })
							: null;
					return (
						<DraggableSidebarRow
							key={row.kind === "folder" ? row.id : row.file.path}
							enabled={Boolean(onMoveItem) && !isRenaming}
							row={row}
							getDisplayPath={getDisplayPath}
							focusIndex={isFocused ? index : null}
							connectFocusTarget={
								rowKey === focusTargetKey ? connectFocusTarget : undefined
							}
							persistReveal={isOpen ? persistExpansion : undefined}
						>
							{({ attributes, isDragging, listeners, setNodeRef }) => (
								<div
									ref={setNodeRef}
									role="treeitem"
									data-sidebar-folder={
										row.kind === "folder" ? row.id : undefined
									}
									tabIndex={-1}
									data-sidebar-index={index}
									aria-expanded={
										row.kind === "folder" ? row.expanded : undefined
									}
									aria-current={isOpen ? "page" : undefined}
									aria-selected={isSelected}
									data-selected={isSelected ? "true" : undefined}
									className={cn(
										"group/sidebar-row relative flex w-full items-center text-sidebar-foreground",
										isSelected &&
											"bg-sidebar-accent text-sidebar-accent-foreground",
										isOpen && "font-medium",
										// Hover must not move the keyboard cursor.
										!isSelected && "hover:bg-accent",
										!isSelected && isFocused && "bg-accent",
										dropGroup
											? [
													"bg-sidebar-accent/40",
													dropGroup.start &&
														"rounded-se-[var(--radius-row)] rounded-ss-[var(--radius-row)]",
													dropGroup.end &&
														"rounded-ee-[var(--radius-row)] rounded-es-[var(--radius-row)]",
												]
											: // Round only the outer corners of a contiguous
												// multi-select run so adjacent rows look like one block
												selectionGroup
												? [
														selectionGroup.start &&
															"rounded-se-[var(--radius-row)] rounded-ss-[var(--radius-row)]",
														selectionGroup.end &&
															"rounded-ee-[var(--radius-row)] rounded-es-[var(--radius-row)]",
													]
												: "rounded-[var(--radius-row)]",
										isRenaming && "relative z-30",
										isPinnedSectionEnd && "mb-3",
										// Fade the whole dragged group so a multi-row drag reads
										// as one move, not just the row under the cursor
										rowKey &&
											activeDragKeys.has(rowKey) &&
											!dropGroup &&
											"opacity-60 grayscale",
										isDragging && "opacity-50",
									)}
									onContextMenu={(event) => {
										if (
											row.kind === "file" &&
											!onRevealFile &&
											!onOpenFileInNewTab &&
											!onOpenFileInDefaultApp &&
											!onCopyFilePath &&
											!onRenameFile &&
											!onDeleteItems &&
											!onDeleteFile
										)
											return;
										if (
											row.kind === "folder" &&
											!onRevealFolder &&
											!onCopyFolderPath &&
											!onCreateFolder &&
											!onRenameFolder &&
											!onCreateFile &&
											!onDeleteItems &&
											!onDeleteFolder
										)
											return;
										event.preventDefault();
										focusItem(row);
										if (!isSelected) replaceSelection(row);
										setOpenActionsPath(
											row.kind === "file" ? row.file.path : row.id,
										);
									}}
									title={row.label}
								>
									{isRenaming ? (
										<div
											className={cn(sidebarRowContentClass, "overflow-visible")}
											style={rowStyle}
										>
											{chevron}
											<FileRenameInput
												ref={attachRenameInput}
												value={renameDraft}
												error={renameError}
												onChange={(value) => {
													setRenameDraft(value);
													setRenameError(
														row.kind === "file"
															? getRenameError(
																	{ kind: "file", path: row.file.path },
																	value,
																)
															: getRenameError(
																	{
																		kind: "folder",
																		path: row.id,
																		displayPath: folderDisplayPath(row),
																		parentDisplayPath:
																			folderRenameParentDisplayPath(row),
																	},
																	value,
																),
													);
												}}
												onCancel={cancelRename}
												onCommit={commitRename}
											/>
										</div>
									) : (
										<DroppableRowButton
											row={row}
											getDisplayPath={getDisplayPath}
											enabled={Boolean(onMoveItem)}
											className={cn(
												sidebarRowContentClass,
												"truncate border-none bg-transparent",
											)}
											style={rowStyle}
											onClick={(event) => {
												focusItem(row);
												handleRowClick(row, event);
											}}
											onDoubleClick={(event) => {
												if (row.kind !== "file" || !onRenameFile) return;
												event.preventDefault();
												beginRename(
													{ kind: "file", path: row.file.path },
													row.label,
												);
											}}
											dragAttributes={attributes}
											dragListeners={listeners}
										>
											{chevron}
											{row.kind === "folder" ? (
												<FolderSegmentLabel
													dropTarget={dropTarget}
													row={row}
													enabled={Boolean(onMoveItem)}
												/>
											) : (
												<span
													className={cn(
														"min-w-0 flex-1 truncate",
														isPinnedFile && "[direction:rtl] [text-align:left]",
													)}
												>
													{row.label}
												</span>
											)}
										</DroppableRowButton>
									)}
									{canTogglePinnedFile && (
										<span
											className={cn(
												"pointer-events-none absolute inset-y-0 end-0 w-16 rounded-e-[var(--radius-row)] opacity-0 group-hover/sidebar-row:opacity-100",
												isSelected
													? "bg-linear-to-r from-transparent from-0% via-sidebar-accent via-25% to-sidebar-accent"
													: "bg-linear-to-r from-transparent from-0% via-accent via-25% to-accent",
											)}
										/>
									)}
									<div className="absolute inset-y-0 end-0.5 flex items-center gap-0.5">
										{row.kind === "folder" &&
											(onRevealFolder ||
												onCopyFolderPath ||
												onCreateFile ||
												onCreateFolder ||
												onRenameFolder ||
												onDeleteItems ||
												onDeleteFolder) && (
												<FolderActionsMenu
													id={row.id}
													label={row.label}
													open={openActionsPath === row.id}
													onOpenChange={(open) =>
														setOpenActionsPath(open ? row.id : null)
													}
													onRevealFolder={onRevealFolder}
													onCopyFolderPath={onCopyFolderPath}
													revealLabel={revealLabel}
													onCreateFile={(id) => void createFile(id)}
													onCreateHtmlFile={
														onCreateHtmlFile
															? (id) => createTypedFile(onCreateHtmlFile, id)
															: undefined
													}
													onCreateDiagramFile={
														onCreateDiagramFile
															? (id) => createTypedFile(onCreateDiagramFile, id)
															: undefined
													}
													onCreateFolder={(id) => void createFolder(id)}
													onRenameFolder={
														onRenameFolder
															? (id, label) =>
																	beginRename(
																		{
																			kind: "folder",
																			path: id,
																			displayPath: folderDisplayPath(row),
																			parentDisplayPath:
																				folderRenameParentDisplayPath(row),
																		},
																		label,
																	)
															: undefined
													}
													onDeleteFolder={onDeleteFolder}
													onDeleteSelection={handleDeleteSelection}
													selection={actionSelection}
													onDeleteFiles={onDeleteFile}
													onTogglePinnedFile={onTogglePinnedFile}
													getDisplayPath={getDisplayPath}
												/>
											)}
										{canTogglePinnedFile && (
											<button
												type="button"
												className={sidebarRowActionButtonClass}
												aria-label="Unpin"
												title="Unpin"
												onClick={(event) => {
													event.stopPropagation();
													onTogglePinnedFile(row.file.path);
												}}
											>
												<MingcutePinFill className="size-3.5" />
											</button>
										)}
										{row.kind === "file" &&
											(onOpenFileInNewTab ||
												onRevealFile ||
												onOpenFileInDefaultApp ||
												onCopyFilePath ||
												onRenameFile ||
												onDeleteItems ||
												onDeleteFile ||
												onTogglePinnedFile) && (
												<FileActionsMenu
													file={row.file}
													label={row.label}
													open={openActionsPath === row.file.path}
													onOpenChange={(open) =>
														setOpenActionsPath(open ? row.file.path : null)
													}
													onRevealFile={onRevealFile}
													onOpenFileInNewTab={onOpenFileInNewTab}
													onOpenFileInDefaultApp={onOpenFileInDefaultApp}
													onCopyFilePath={onCopyFilePath}
													revealLabel={revealLabel}
													onRenameFile={(file, label) =>
														beginRename(
															{ kind: "file", path: file.path },
															label,
														)
													}
													onTogglePinnedFile={onTogglePinnedFile}
													onDeleteFile={onDeleteFile}
													onDeleteSelection={handleDeleteSelection}
													selection={actionSelection}
													onDeleteFolders={onDeleteFolder}
													getDisplayPath={getDisplayPath}
												/>
											)}
									</div>
								</div>
							)}
						</DraggableSidebarRow>
					);
				})}
			</DroppableSidebarNav>
			<DragOverlay
				dropAnimation={null}
				modifiers={[alignChipToCursor]}
				style={{ pointerEvents: "none", width: "max-content" }}
			>
				{activeDragLabel ? (
					<div className="inline-flex w-max max-w-48 truncate rounded-sm border border-sidebar-border bg-sidebar px-1.5 py-0.5 text-[10px] text-sidebar-foreground shadow-overlay">
						{activeDragKeys.size > 1
							? `Move ${activeDragKeys.size} items`
							: fileNameFromPath(activeDragLabel)}
					</div>
				) : null}
			</DragOverlay>
		</DndContext>
	);
	const sortLabel = sortMode === "recent" ? "Recent" : "Name";

	return (
		<SidebarFrame onCollapse={onCollapse} storageScope={storageScope}>
			<div
				className={cn(
					// Dashed divider only once the list scrolls beneath the header.
					"relative flex items-center justify-between px-2.5 py-1.5 after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:border-b after:border-dashed",
					scrolledList === list
						? "after:border-sidebar-border"
						: "after:border-transparent",
				)}
			>
				{header ?? (
					<span className="text-[11px] font-medium uppercase text-muted-foreground">
						Files
					</span>
				)}
				<div className="flex items-center gap-1">
					{onCreateFile && (
						<NewFileMenu
							onCreateFile={() => void createFile(creationFolderId)}
							onCreateHtmlFile={
								onCreateHtmlFile
									? () => createTypedFile(onCreateHtmlFile, creationFolderId)
									: undefined
							}
							onCreateDiagramFile={
								onCreateDiagramFile
									? () => createTypedFile(onCreateDiagramFile, creationFolderId)
									: undefined
							}
						/>
					)}
					{children ? null : (
						<>
							{onCreateFolder && (
								<Button
									variant="ghost"
									size="icon-xs"
									aria-label="New folder"
									title="New folder"
									onClick={() => void createFolder(null)}
								>
									<MingcuteNewFolderLine className="size-3.5" />
								</Button>
							)}
							<Select.Root
								value={sortMode}
								onValueChange={(mode) => {
									if (mode) onSortModeChange(mode);
								}}
							>
								<Select.Trigger
									render={
										<Button
											variant="ghost"
											size="icon-xs"
											aria-label={`Sort files: ${sortLabel}`}
											title={`Sort files: ${sortLabel}`}
										/>
									}
								>
									{sortMode === "alpha" ? (
										<MingcuteAzSortAscendingLettersLine className="size-3.5" />
									) : (
										<MingcuteSortDescendingLine className="size-3.5" />
									)}
								</Select.Trigger>
								<Select.Portal>
									<Select.Positioner
										align="end"
										side="bottom"
										sideOffset={4}
										className="isolate z-50"
									>
										<Select.Popup className="z-50 w-36 origin-(--transform-origin) rounded-[var(--radius-popover)] border border-border bg-popover p-1 text-[11px] text-popover-foreground shadow-overlay outline-hidden transition-[transform,opacity] data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95">
											<SortOption value="recent" label="Recent" />
											<SortOption value="alpha" label="Name" />
										</Select.Popup>
									</Select.Positioner>
								</Select.Portal>
							</Select.Root>
						</>
					)}
				</div>
			</div>
			<div
				className="contents"
				onScrollCapture={(event) => {
					const scrolled = (event.target as HTMLElement).scrollTop > 0;
					setScrolledList(scrolled ? list : null);
				}}
			>
				{children ?? tree}
			</div>
			{footer ? (
				<div
					className={cn(
						"p-2",
						showFooterBorder
							? "[border-block-start:1px_dashed_var(--sidebar-border)]"
							: "border-transparent",
					)}
				>
					{footer}
				</div>
			) : null}
		</SidebarFrame>
	);
}

type DragItemData = SidebarMoveCandidate & { label: string };

type DropTargetData = {
	folderId: string | null;
};

type DropTarget = DropTargetData & {
	id: string;
};

type DragRenderProps = ReturnType<typeof useDraggable> & {
	isDragging: boolean;
};

function DraggableSidebarRow({
	children,
	connectFocusTarget,
	focusIndex,
	persistReveal,
	enabled,
	getDisplayPath,
	row,
}: {
	children: (props: DragRenderProps) => ReactNode;
	connectFocusTarget?: (node: HTMLElement) => (() => void) | undefined;
	focusIndex: number | null;
	persistReveal?: () => void;
	enabled: boolean;
	getDisplayPath: (path: string) => string;
	row: Extract<SidebarRow, { kind: "file" | "folder" }>;
}) {
	const candidate = sidebarMoveCandidateFromRow(
		row,
		getDisplayPath,
	) as SidebarMoveCandidate;
	const data = { ...candidate, label: row.label } satisfies DragItemData;
	const draggable = useDraggable({
		id: `sidebar-drag:${row.kind}:${row.kind === "file" ? row.file.path : row.id}`,
		data,
		disabled: !enabled,
	});
	const { setNodeRef } = draggable;
	const attachRow = (node: HTMLElement | null) => {
		setNodeRef(node);
		if (!node) return;
		if (focusIndex !== null) node.scrollIntoView({ block: "nearest" });
		persistReveal?.();
		const disconnect = connectFocusTarget?.(node);
		if (disconnect) {
			return () => {
				disconnect();
				setNodeRef(null);
			};
		}
	};
	return children({ ...draggable, setNodeRef: attachRow });
}

function DroppableSidebarNav({
	active,
	children,
	enabled,
	onAttach,
	onBlur,
	onKeyDown,
}: {
	active: boolean;
	children: ReactNode;
	enabled: boolean;
	onAttach: (node: HTMLDivElement | null) => (() => void) | undefined;
	onBlur: (event: React.FocusEvent<HTMLDivElement>) => void;
	onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
}) {
	const { setNodeRef } = useDroppable({
		id: "sidebar-drop:root",
		data: { folderId: null } satisfies DropTargetData,
		disabled: !enabled,
	});
	const setRefs = (node: HTMLDivElement | null) => {
		setNodeRef(node);
		const cleanup = onAttach(node);
		if (cleanup) {
			return () => {
				cleanup();
				setNodeRef(null);
			};
		}
	};
	return (
		<div
			ref={setRefs}
			role="tree"
			className={cn(
				"flex-1 overflow-y-auto overscroll-contain px-1.5 py-1 outline-none",
				"rounded-[var(--radius-row)] inset-ring-1 inset-ring-transparent",
				active && "inset-ring-sidebar-accent/70",
			)}
			tabIndex={0}
			onBlur={onBlur}
			onKeyDown={onKeyDown}
			data-sidebar-nav
		>
			{children}
		</div>
	);
}

function DroppableRowButton({
	children,
	className,
	dragAttributes,
	dragListeners,
	enabled,
	getDisplayPath,
	onClick,
	onDoubleClick,
	row,
	style,
}: {
	children: ReactNode;
	className: string;
	dragAttributes: ReturnType<typeof useDraggable>["attributes"];
	dragListeners: ReturnType<typeof useDraggable>["listeners"];
	enabled: boolean;
	getDisplayPath: (path: string) => string;
	onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
	onDoubleClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
	row: Extract<SidebarRow, { kind: "file" | "folder" }>;
	style: React.CSSProperties;
}) {
	const folderId =
		row.kind === "folder"
			? row.id
			: folderIdFromDisplayPath(getDisplayPath(row.file.path));
	const { setNodeRef } = useDroppable({
		id: `sidebar-drop:row:${row.kind === "folder" ? row.id : row.file.path}`,
		data: { folderId } satisfies DropTargetData,
		disabled: !enabled,
	});
	return (
		<button
			ref={setNodeRef}
			type="button"
			className={className}
			style={style}
			onClick={onClick}
			onDoubleClick={onDoubleClick}
			{...(enabled ? dragAttributes : {})}
			{...dragListeners}
		>
			{children}
		</button>
	);
}

function FolderSegmentLabel({
	enabled,
	dropTarget,
	row,
}: {
	enabled: boolean;
	dropTarget: DropTarget | null;
	row: Extract<SidebarRow, { kind: "folder" }>;
}) {
	return (
		<span className="flex min-w-0 flex-1 truncate">
			{row.segments.map((segment, index) => (
				<FolderSegment
					active={isActiveSegmentDrop(dropTarget, segment.id)}
					key={segment.id}
					enabled={enabled && row.segments.length > 1}
					segment={segment}
					separator={index > 0}
				/>
			))}
		</span>
	);
}

function FolderSegment({
	active,
	enabled,
	segment,
	separator,
}: {
	active: boolean;
	enabled: boolean;
	segment: { id: string; name: string };
	separator: boolean;
}) {
	const {
		attributes,
		listeners,
		setNodeRef: setDragRef,
	} = useDraggable({
		id: `sidebar-drag:segment:${segment.id}`,
		data: {
			kind: "folder",
			folderId: segment.id,
			key: `folder:${segment.id}`,
			parentFolderId: parentFolderId(segment.id),
			label: segment.name,
		} satisfies DragItemData,
		disabled: !enabled,
	});
	const { setNodeRef } = useDroppable({
		id: `sidebar-drop:segment:${segment.id}`,
		data: { folderId: segment.id } satisfies DropTargetData,
		disabled: !enabled,
	});
	const setRefs = (node: HTMLSpanElement | null) => {
		setDragRef(node);
		setNodeRef(node);
	};
	return (
		<>
			{separator ? <span className="text-muted-foreground">/</span> : null}
			<span
				ref={setRefs}
				className={cn(
					"min-w-0 truncate rounded-sm",
					active && "bg-sidebar-accent/70",
				)}
				{...(enabled ? attributes : {})}
				{...listeners}
			>
				{segment.name}
			</span>
		</>
	);
}

// Root drops have no folder to highlight, so the tree itself becomes the target
function isRootDropTarget(target: DropTarget | null) {
	return target !== null && target.folderId === null;
}

function isActiveSegmentDrop(target: DropTarget | null, segmentId: string) {
	return target?.folderId === segmentId && target.id.startsWith(SEGMENT_DROP);
}

function folderIdFromDisplayPath(displayPath: string): string | null {
	const dir = dirname(normalizeDisplayPath(displayPath));
	return dir ? `${normalizeDisplayPath(dir)}/` : null;
}

function parentFolderId(folderId: string): string | null {
	const normalized = folderId.replace(/\/+$/, "");
	const parent = dirname(normalized);
	return parent ? `${normalizeDisplayPath(parent)}/` : null;
}

function folderDisplayPath(row: Extract<SidebarRow, { kind: "folder" }>) {
	const firstSegmentId = row.segments[0]?.id ?? row.id;
	const parent = parentFolderId(firstSegmentId);
	return normalizeDisplayPath(parent ? `${parent}${row.label}` : row.label);
}

function folderRenameParentDisplayPath(
	row: Extract<SidebarRow, { kind: "folder" }>,
) {
	const firstSegmentId = row.segments[0]?.id ?? row.id;
	const parent = parentFolderId(firstSegmentId);
	return parent ? normalizeDisplayPath(parent).replace(/\/+$/, "") : "";
}

function rowDropGroup({
	getDisplayPath,
	index,
	rows,
	target,
}: {
	getDisplayPath: (path: string) => string;
	index: number;
	rows: SidebarRow[];
	target: DropTarget;
}) {
	const row = rows[index];
	if (!row || row.kind === "section") return null;
	if (
		target.id.startsWith(SEGMENT_DROP) &&
		row.kind === "folder" &&
		row.segments.some((segment) => segment.id === target.folderId)
	) {
		return null;
	}
	if (!rowInFolderDropTarget(row, target.folderId, getDisplayPath)) return null;

	const previous = previousSidebarItem(rows, index);
	const next = nextSidebarItem(rows, index);
	return {
		start:
			!previous ||
			!rowInFolderDropTarget(previous, target.folderId, getDisplayPath),
		end: !next || !rowInFolderDropTarget(next, target.folderId, getDisplayPath),
	};
}

function rowSelectionGroup({
	index,
	rows,
	selectedKeys,
}: {
	index: number;
	rows: SidebarRow[];
	selectedKeys: Set<string>;
}) {
	const inSelection = (row: SidebarRow | null) => {
		const key = row ? sidebarRowKey(row) : null;
		return key ? selectedKeys.has(key) : false;
	};
	if (!inSelection(rows[index])) return null;
	return {
		start: !inSelection(previousSidebarItem(rows, index)),
		end: !inSelection(nextSidebarItem(rows, index)),
	};
}

function sidebarActionSelection(
	rows: SidebarRow[],
	selectedKeys: Set<string>,
): SidebarActionSelection {
	const files: SidebarFile[] = [];
	const folders: string[] = [];
	for (const row of rows) {
		const key = sidebarRowKey(row);
		if (!key || !selectedKeys.has(key)) continue;
		if (row.kind === "file") files.push(row.file);
		else if (row.kind === "folder") folders.push(row.id);
	}
	return { files, folders, count: files.length + folders.length };
}

export function sidebarDeleteSelection(
	selection: SidebarActionSelection,
	getDisplayPath: (path: string) => string,
	canDeleteFiles: boolean,
	canDeleteFolders: boolean,
): SidebarActionSelection {
	// Deleting a folder already removes its descendants; issuing both operations can race.
	const folders = canDeleteFolders
		? selection.folders.filter(
				(folderId) =>
					!selection.folders.some(
						(ancestorId) =>
							ancestorId !== folderId && folderId.startsWith(ancestorId),
					),
			)
		: [];
	const files = canDeleteFiles
		? selection.files.filter((file) => {
				const displayPath = normalizeDisplayPath(getDisplayPath(file.path));
				return !folders.some((folderId) => displayPath.startsWith(folderId));
			})
		: [];
	return { files, folders, count: files.length + folders.length };
}

function previousSidebarItem(rows: SidebarRow[], index: number) {
	for (let cursor = index - 1; cursor >= 0; cursor--) {
		const row = rows[cursor];
		if (row?.kind !== "section") return row;
	}
	return null;
}

function nextSidebarItem(rows: SidebarRow[], index: number) {
	for (let cursor = index + 1; cursor < rows.length; cursor++) {
		const row = rows[cursor];
		if (row?.kind !== "section") return row;
	}
	return null;
}

function rowInFolderDropTarget(
	row: Extract<SidebarRow, { kind: "file" | "folder" }>,
	folderId: string | null,
	getDisplayPath: (path: string) => string,
) {
	if (folderId === null) return true;
	if (row.kind === "file") {
		const parent = folderIdFromDisplayPath(getDisplayPath(row.file.path));
		return parent === folderId || Boolean(parent?.startsWith(folderId));
	}
	return row.id === folderId || row.id.startsWith(folderId);
}

function isInvalidMove(
	item: SidebarMoveCandidate,
	targetFolderId: string | null,
) {
	if (item.parentFolderId === targetFolderId) return true;
	if (item.kind === "file") return false;
	if (item.folderId === targetFolderId) return true;
	if (!targetFolderId) return false;
	return targetFolderId.startsWith(item.folderId);
}

export function SidebarFrame({
	children,
	onCollapse,
	storageScope,
}: {
	children: ReactNode;
	onCollapse?: () => void;
	storageScope?: string | null;
}) {
	const asideRef = useRef<HTMLElement | null>(null);
	const widthStorageKey = sidebarWidthStorageKey(storageScope);
	const [sidebarWidth, setSidebarWidth] = useState(() =>
		readSidebarWidth(widthStorageKey),
	);
	const previewCollapsedRef = useRef(false);
	const [previewCollapsed, setPreviewCollapsedState] = useState(false);

	const [previousWidthKey, setPreviousWidthKey] = useState(widthStorageKey);
	if (previousWidthKey !== widthStorageKey) {
		setPreviousWidthKey(widthStorageKey);
		setSidebarWidth(readSidebarWidth(widthStorageKey));
	}

	function setPreviewCollapsed(nextPreviewCollapsed: boolean) {
		if (previewCollapsedRef.current === nextPreviewCollapsed) return;
		previewCollapsedRef.current = nextPreviewCollapsed;
		setPreviewCollapsedState(nextPreviewCollapsed);
	}

	function commitResize(width: number) {
		const shouldCollapse = previewCollapsedRef.current;
		if (shouldCollapse && onCollapse) {
			onCollapse();
			return;
		}
		writeSidebarWidth(widthStorageKey, width);
	}

	const { isResizing, separatorProps } = useResizeSeparator({
		axis: "col",
		label: "Resize sidebar",
		value: sidebarWidth,
		min: MIN_SIDEBAR_WIDTH,
		max: MAX_SIDEBAR_WIDTH,
		onChange: setSidebarWidth,
		targetRef: asideRef,
		onResizeStart: () => {
			setPreviewCollapsed(false);
		},
		onResizeEnd: () => {
			setPreviewCollapsed(false);
		},
		onCommit: (width) => {
			commitResize(width);
			setPreviewCollapsed(false);
		},
		getPointerValue: ({ event, startRect }) => {
			if (onCollapse && event.clientX <= COLLAPSE_EDGE_DISTANCE) {
				setPreviewCollapsed(true);
				return null;
			}
			setPreviewCollapsed(false);
			return event.clientX - (startRect?.left ?? 0);
		},
	});

	return (
		<aside
			ref={asideRef}
			data-sidebar-root
			className={cn(
				"relative flex shrink-0 flex-col overflow-visible border-e border-sidebar-border bg-sidebar",
				isResizing && "select-none",
			)}
			style={
				{
					"--sidebar-width": `${sidebarWidth}px`,
					inlineSize: previewCollapsed ? 0 : sidebarWidth,
					maxInlineSize: MAX_SIDEBAR_WIDTH,
					minInlineSize: previewCollapsed ? 0 : MIN_SIDEBAR_WIDTH,
				} as CSSProperties & Record<"--sidebar-width", string>
			}
		>
			<style>{`:root { --sidebar-width: ${sidebarWidth}px; }`}</style>
			<div className="flex min-h-0 flex-1 flex-col overflow-hidden">
				{children}
			</div>
			<div
				className="group absolute z-20 cursor-col-resize outline-none [inset-block:0]"
				style={{
					inlineSize: RESIZE_HANDLE_WIDTH,
					insetInlineEnd: -(RESIZE_HANDLE_WIDTH / 2),
				}}
				// A resizable split pane maps to the ARIA separator pattern:
				// arrow keys resize, Home/End jump to min/max, and pointer drag works normally.
				{...separatorProps}
			>
				<span
					className={cn(
						"absolute bg-transparent [inset-block:0] [inset-inline-start:50%] [inline-size:1px] group-focus:bg-primary",
						isResizing && "bg-primary",
					)}
				/>
			</div>
		</aside>
	);
}

function NewFileMenu({
	onCreateFile,
	onCreateHtmlFile,
	onCreateDiagramFile,
}: {
	onCreateFile: () => void;
	onCreateHtmlFile?: () => void;
	onCreateDiagramFile?: () => void;
}) {
	const newFileShortcut = useCommandShortcut("app.new-file");
	const [open, setOpen] = useState(false);
	return (
		<Menu.Root open={open} onOpenChange={setOpen}>
			<Menu.Trigger
				render={
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label="New file"
						title="New file"
					/>
				}
			>
				<MingcuteEditLine className="size-3.5" />
			</Menu.Trigger>
			<Menu.Portal>
				<Menu.Positioner
					data-sidebar-portal
					align="end"
					side="bottom"
					sideOffset={4}
					className="isolate z-50"
				>
					<Menu.Popup className="z-50 w-44 origin-(--transform-origin) rounded-[var(--radius-popover)] border border-border bg-popover p-1 text-[11px] text-popover-foreground shadow-overlay outline-hidden transition-[transform,opacity] data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95">
						<ActionItem
							icon={<MingcuteEditLine />}
							onClick={onCreateFile}
							shortcut={newFileShortcut ?? undefined}
						>
							New Note
						</ActionItem>
						{onCreateHtmlFile && (
							<ActionItem
								icon={<MingcuteCodeLine />}
								onClick={onCreateHtmlFile}
							>
								New HTML App
							</ActionItem>
						)}
						{onCreateDiagramFile && (
							<ActionItem
								icon={<MingcuteDrawingBoardLine />}
								onClick={onCreateDiagramFile}
							>
								New Diagram
							</ActionItem>
						)}
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.Root>
	);
}

function FolderActionsMenu({
	id,
	label,
	open,
	onOpenChange,
	selection,
	onRevealFolder,
	onCopyFolderPath,
	revealLabel,
	onCreateFile,
	onCreateHtmlFile,
	onCreateDiagramFile,
	onCreateFolder,
	onRenameFolder,
	onDeleteFolder,
	onDeleteFiles,
	onDeleteSelection,
	onTogglePinnedFile,
	getDisplayPath,
}: {
	id: string;
	label: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	selection: SidebarActionSelection;
	onRevealFolder?: (id: string) => void;
	onCopyFolderPath?: (id: string) => void;
	revealLabel?: string;
	onCreateFile?: (id: string) => void;
	onCreateHtmlFile?: (id: string) => void;
	onCreateDiagramFile?: (id: string) => void;
	onCreateFolder?: (id: string) => void;
	onRenameFolder?: (id: string, label: string) => void;
	onDeleteFolder?: (id: string) => void;
	onDeleteFiles?: (path: string) => void;
	onDeleteSelection?: (selection: SidebarActionSelection) => void;
	onTogglePinnedFile?: (path: string) => void;
	getDisplayPath: (path: string) => string;
}) {
	const revealShortcut = useCommandShortcut("app.reveal");
	const newFileShortcut = useCommandShortcut("app.new-file");
	const deleteShortcut = useCommandShortcut("app.delete");
	if (selection.count > 1) {
		return (
			<ActionsMenu label={label} open={open} onOpenChange={onOpenChange}>
				<BulkPinAction
					selection={selection}
					onTogglePinnedFile={onTogglePinnedFile}
				/>
				<BulkDeleteAction
					selection={selection}
					onDeleteFile={onDeleteFiles}
					onDeleteFolder={onDeleteFolder}
					onDeleteSelection={onDeleteSelection}
					getDisplayPath={getDisplayPath}
				/>
			</ActionsMenu>
		);
	}
	return (
		<ActionsMenu label={label} open={open} onOpenChange={onOpenChange}>
			{onRevealFolder && (
				<ActionItem
					icon={<MingcuteFolderOpenLine />}
					onClick={() => onRevealFolder(id)}
					shortcut={revealShortcut ?? undefined}
				>
					{revealLabel ?? "Reveal in File Manager"}
				</ActionItem>
			)}
			{onCopyFolderPath && (
				<ActionItem
					icon={<MingcuteCopy2Line />}
					onClick={() => onCopyFolderPath(id)}
				>
					Copy folder path
				</ActionItem>
			)}
			{onCreateFile && (
				<ActionItem
					icon={<MingcuteEditLine />}
					onClick={() => onCreateFile(id)}
					shortcut={newFileShortcut ?? undefined}
				>
					New file
				</ActionItem>
			)}
			{onCreateHtmlFile && (
				<ActionItem
					icon={<MingcuteCodeLine />}
					onClick={() => onCreateHtmlFile(id)}
				>
					New HTML App
				</ActionItem>
			)}
			{onCreateDiagramFile && (
				<ActionItem
					icon={<MingcuteDrawingBoardLine />}
					onClick={() => onCreateDiagramFile(id)}
				>
					New Diagram
				</ActionItem>
			)}
			{onCreateFolder && (
				<ActionItem
					icon={<MingcuteNewFolderLine />}
					onClick={() => onCreateFolder(id)}
				>
					New folder
				</ActionItem>
			)}
			{onRenameFolder && (
				<ActionItem
					icon={<MingcuteEditLine />}
					onClick={() => onRenameFolder(id, label)}
				>
					Rename
				</ActionItem>
			)}
			{(onDeleteSelection || onDeleteFolder) && (
				<ActionItem
					destructive
					icon={<MingcuteDeleteLine />}
					shortcut={deleteShortcut ?? undefined}
					onClick={() =>
						onDeleteSelection
							? onDeleteSelection({ files: [], folders: [id], count: 1 })
							: window.confirm(`Delete ${label} and all its contents?`) &&
								onDeleteFolder?.(id)
					}
				>
					Delete
				</ActionItem>
			)}
		</ActionsMenu>
	);
}

function FileActionsMenu({
	file,
	label,
	open,
	onOpenChange,
	selection,
	onRevealFile,
	onOpenFileInNewTab,
	onOpenFileInDefaultApp,
	onCopyFilePath,
	revealLabel,
	onRenameFile,
	onTogglePinnedFile,
	onDeleteFile,
	onDeleteFolders,
	onDeleteSelection,
	getDisplayPath,
}: {
	file: SidebarFile;
	label: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	selection: SidebarActionSelection;
	onRevealFile?: (path: string) => void;
	onOpenFileInNewTab?: (
		path: string,
		options?: { background: boolean },
	) => void;
	onOpenFileInDefaultApp?: (path: string) => void;
	onCopyFilePath?: (path: string) => void;
	revealLabel?: string;
	onRenameFile?: (file: SidebarFile, label: string) => void;
	onTogglePinnedFile?: (path: string) => void;
	onDeleteFile?: (path: string) => void;
	onDeleteFolders?: (id: string) => void;
	onDeleteSelection?: (selection: SidebarActionSelection) => void;
	getDisplayPath: (path: string) => string;
}) {
	if (selection.count > 1) {
		return (
			<ActionsMenu label={label} open={open} onOpenChange={onOpenChange}>
				<BulkPinAction
					selection={selection}
					onTogglePinnedFile={onTogglePinnedFile}
				/>
				<BulkDeleteAction
					selection={selection}
					onDeleteFile={onDeleteFile}
					onDeleteFolder={onDeleteFolders}
					onDeleteSelection={onDeleteSelection}
					getDisplayPath={getDisplayPath}
				/>
			</ActionsMenu>
		);
	}
	return (
		<ActionsMenu label={label} open={open} onOpenChange={onOpenChange}>
			<FileActionItems
				file={file}
				label={label}
				onRevealFile={onRevealFile}
				onOpenFileInNewTab={onOpenFileInNewTab}
				onOpenFileInDefaultApp={onOpenFileInDefaultApp}
				onCopyFilePath={onCopyFilePath}
				revealLabel={revealLabel}
				onRenameFile={onRenameFile}
				onTogglePinnedFile={onTogglePinnedFile}
				onDeleteFile={onDeleteFile}
				onDeleteSelection={onDeleteSelection}
			/>
		</ActionsMenu>
	);
}

type FileActionHandlers = {
	onRevealFile?: (path: string) => void;
	onOpenFileInNewTab?: (
		path: string,
		options?: { background: boolean },
	) => void;
	onOpenFileInDefaultApp?: (path: string) => void;
	onCopyFilePath?: (path: string) => void;
	revealLabel?: string;
	onRenameFile?: (file: SidebarFile, label: string) => void;
	onTogglePinnedFile?: (path: string) => void;
	onDeleteFile?: (path: string) => void;
	onDeleteSelection?: (selection: SidebarActionSelection) => void;
};

/** One file's actions; each appears only when its handler is given. */
function FileActionItems({
	file,
	label,
	onRevealFile,
	onOpenFileInNewTab,
	onOpenFileInDefaultApp,
	onCopyFilePath,
	revealLabel,
	onRenameFile,
	onTogglePinnedFile,
	onDeleteFile,
	onDeleteSelection,
}: FileActionHandlers & { file: SidebarFile; label: string }) {
	const revealShortcut = useCommandShortcut("app.reveal");
	const copyPathShortcut = useCommandShortcut("app.copy-path");
	const deleteShortcut = useCommandShortcut("app.delete");
	return (
		<>
			{onOpenFileInNewTab && (
				<ActionItem
					icon={<MingcuteAddLine />}
					onClick={() => onOpenFileInNewTab(file.path)}
				>
					Open in new tab
				</ActionItem>
			)}
			{onOpenFileInDefaultApp && (
				<ActionItem
					icon={<MingcuteExternalLinkLine />}
					onClick={() => onOpenFileInDefaultApp(file.path)}
				>
					Open in default app
				</ActionItem>
			)}
			{onRevealFile && (
				<ActionItem
					icon={<MingcuteFolderOpenLine />}
					onClick={() => onRevealFile(file.path)}
					shortcut={revealShortcut ?? undefined}
				>
					{revealLabel ?? "Reveal in File Manager"}
				</ActionItem>
			)}
			{onCopyFilePath && (
				<ActionItem
					icon={<MingcuteCopy2Line />}
					onClick={() => onCopyFilePath(file.path)}
					shortcut={copyPathShortcut ?? undefined}
				>
					Copy file path
				</ActionItem>
			)}
			{onRenameFile && (
				<ActionItem
					icon={<MingcuteEditLine />}
					onClick={() => onRenameFile(file, label)}
				>
					Rename
				</ActionItem>
			)}
			{onTogglePinnedFile && (
				<ActionItem
					icon={<MingcutePinLine />}
					onClick={() => onTogglePinnedFile(file.path)}
				>
					{file.pinned ? "Unpin" : "Pin"}
				</ActionItem>
			)}
			{(onDeleteSelection || onDeleteFile) && (
				<ActionItem
					destructive
					icon={<MingcuteDeleteLine />}
					shortcut={deleteShortcut ?? undefined}
					onClick={() =>
						onDeleteSelection
							? onDeleteSelection({ files: [file], folders: [], count: 1 })
							: window.confirm(`Delete ${label}?`) && onDeleteFile?.(file.path)
					}
				>
					Delete
				</ActionItem>
			)}
		</>
	);
}

/**
 * The tree's row actions for a file shown outside the tree (e.g. an inbox
 * row): an unpin button for pinned files and the "more" menu. Both appear
 * while a `group/sidebar-row` ancestor is hovered.
 */
export function SidebarFileActionsMenu({
	open,
	onOpenChange,
	...items
}: FileActionHandlers & {
	file: SidebarFile;
	label: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const { file, onTogglePinnedFile } = items;
	return (
		<>
			{file.pinned && onTogglePinnedFile && (
				<button
					type="button"
					className={sidebarRowActionButtonClass}
					aria-label="Unpin"
					title="Unpin"
					onClick={() => onTogglePinnedFile(file.path)}
				>
					<MingcutePinFill className="size-3.5" />
				</button>
			)}
			<ActionsMenu label={items.label} open={open} onOpenChange={onOpenChange}>
				<FileActionItems {...items} />
			</ActionsMenu>
		</>
	);
}

function BulkPinAction({
	selection,
	onTogglePinnedFile,
}: {
	selection: SidebarActionSelection;
	onTogglePinnedFile?: (path: string) => void;
}) {
	if (!onTogglePinnedFile || selection.files.length === 0) return null;
	const pinning = selection.files.some((file) => !file.pinned);
	const filesToToggle = pinning
		? selection.files.filter((file) => !file.pinned)
		: selection.files;
	const count = selection.files.length;
	return (
		<ActionItem
			icon={<MingcutePinLine />}
			onClick={() => {
				for (const file of filesToToggle) onTogglePinnedFile(file.path);
			}}
		>
			{pinning ? "Pin" : "Unpin"} {count} {count === 1 ? "file" : "files"}
		</ActionItem>
	);
}

function BulkDeleteAction({
	selection,
	onDeleteFile,
	onDeleteFolder,
	onDeleteSelection,
	getDisplayPath,
}: {
	selection: SidebarActionSelection;
	onDeleteFile?: (path: string) => void;
	onDeleteFolder?: (id: string) => void;
	onDeleteSelection?: (selection: SidebarActionSelection) => void;
	getDisplayPath: (path: string) => string;
}) {
	const deleteShortcut = useCommandShortcut("app.delete");
	const actionable = sidebarDeleteSelection(
		selection,
		getDisplayPath,
		Boolean(onDeleteSelection || onDeleteFile),
		Boolean(onDeleteSelection || onDeleteFolder),
	);
	if (actionable.count === 0) return null;
	return (
		<ActionItem
			destructive
			icon={<MingcuteDeleteLine />}
			shortcut={deleteShortcut ?? undefined}
			onClick={() => {
				if (onDeleteSelection) {
					onDeleteSelection(actionable);
					return;
				}
				if (
					!window.confirm(
						`Delete ${actionable.count} ${actionable.count === 1 ? "item" : "items"}?`,
					)
				)
					return;
				for (const file of actionable.files) onDeleteFile?.(file.path);
				for (const folderId of actionable.folders) onDeleteFolder?.(folderId);
			}}
		>
			Delete {actionable.count} {actionable.count === 1 ? "item" : "items"}
		</ActionItem>
	);
}

function ActionsMenu({
	label,
	open,
	onOpenChange,
	children,
}: {
	label: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	children: React.ReactNode;
}) {
	return (
		<Menu.Root open={open} onOpenChange={onOpenChange}>
			<Menu.Trigger
				render={
					<button
						type="button"
						className={sidebarRowActionButtonClass}
						aria-label={`Actions for ${label}`}
						title={`Actions for ${label}`}
						onContextMenu={(event) => {
							event.preventDefault();
							onOpenChange(true);
						}}
					/>
				}
			>
				<MingcuteMore2Line className="size-3.5" />
			</Menu.Trigger>
			<Menu.Portal>
				<Menu.Positioner
					data-sidebar-portal
					align="end"
					side="bottom"
					sideOffset={4}
					className="isolate z-50"
				>
					<Menu.Popup className="z-50 w-44 origin-(--transform-origin) rounded-[var(--radius-popover)] border border-border bg-popover p-1 text-[11px] text-popover-foreground shadow-overlay outline-hidden transition-[transform,opacity] data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95">
						{children}
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.Root>
	);
}

function ActionItem({
	children,
	destructive,
	icon,
	onClick,
	shortcut,
}: {
	children: React.ReactNode;
	destructive?: boolean;
	icon: React.ReactNode;
	onClick: () => void;
	shortcut?: string;
}) {
	return (
		<Menu.Item
			className={cn(
				sidebarActionClass,
				"cursor-pointer data-highlighted:bg-accent",
				destructive && "text-destructive",
			)}
			onClick={onClick}
		>
			<span className={sidebarActionIconClass}>{icon}</span>
			<span className="min-w-0 flex-1">{children}</span>
			{shortcut ? <ShortcutHint>{shortcut}</ShortcutHint> : null}
		</Menu.Item>
	);
}

function ShortcutHint({ children }: { children: string }) {
	return (
		<span
			className="ms-auto shrink-0 text-[11px] leading-none text-muted-foreground/60"
			aria-hidden="true"
		>
			{children}
		</span>
	);
}

function FileRenameInput({
	ref,
	value,
	error,
	onChange,
	onCancel,
	onCommit,
}: {
	ref: React.Ref<HTMLInputElement>;
	value: string;
	error: string | null;
	onChange: (value: string) => void;
	onCancel: () => void;
	onCommit: (commit: "enter" | "blur") => void;
}) {
	return (
		<span className="relative flex min-w-0 flex-1 items-center">
			<input
				ref={ref}
				aria-invalid={error ? true : undefined}
				className="min-w-0 flex-1 rounded-none border-0 bg-muted/70 p-0 text-[13px] text-sidebar-foreground outline-none selection:bg-selected/70 selection:text-sidebar-foreground focus:outline-none focus-visible:outline-none focus-visible:ring-0"
				value={value}
				onBlur={() => onCommit("blur")}
				onChange={(event) => onChange(event.target.value)}
				onKeyDown={(event) => {
					if (event.key === "Enter") {
						event.preventDefault();
						onCommit("enter");
					} else if (event.key === "Escape") {
						event.preventDefault();
						onCancel();
					}
				}}
			/>
			{error && (
				<span className="absolute top-full start-0 z-20 mt-1 w-max max-w-[calc(var(--sidebar-width)-2rem)] rounded-sm bg-[oklch(0.78_0.11_4)] px-2 py-1.5 text-[11px] font-normal leading-4 text-[oklch(0.18_0.02_4)] shadow-overlay">
					{error}
				</span>
			)}
		</span>
	);
}

function clampSidebarWidth(width: number) {
	return Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, width));
}

function sidebarWidthStorageKey(storageScope?: string | null) {
	return storageScope
		? `hubble-sidebar-width:${storageScope}`
		: "hubble-sidebar-width";
}

function readSidebarWidth(storageKey: string) {
	if (typeof localStorage === "undefined") return DEFAULT_SIDEBAR_WIDTH;
	try {
		const value = Number.parseInt(localStorage.getItem(storageKey) ?? "", 10);
		return Number.isFinite(value)
			? clampSidebarWidth(value)
			: DEFAULT_SIDEBAR_WIDTH;
	} catch {
		return DEFAULT_SIDEBAR_WIDTH;
	}
}

function writeSidebarWidth(storageKey: string, width: number) {
	if (typeof localStorage === "undefined") return;
	localStorage.setItem(storageKey, String(clampSidebarWidth(width)));
}

function renameTargetExists(
	item: RenameItem,
	nextName: string,
	files: SidebarFile[],
	folders: SidebarFolder[],
	getDisplayPath: (path: string) => string,
) {
	const targetDisplayPath = renameTargetDisplayPath(
		item,
		nextName,
		getDisplayPath,
	);
	const sourceDisplayPath = normalizeDisplayPath(
		item.kind === "folder" ? item.displayPath : getDisplayPath(item.path),
	).replace(/\/+$/, "");

	const fileExists = files.some((file) => {
		const displayPath = normalizeDisplayPath(getDisplayPath(file.path));
		if (item.kind === "file" && file.path === item.path) return false;
		return (
			displayPath.toLocaleLowerCase() === targetDisplayPath.toLocaleLowerCase()
		);
	});
	if (fileExists) return true;

	return folders.some((folder) => {
		const displayPath = normalizeDisplayPath(
			getDisplayPath(folder.path),
		).replace(/\/+$/, "");
		if (item.kind === "folder" && displayPath === sourceDisplayPath)
			return false;
		return (
			displayPath.toLocaleLowerCase() === targetDisplayPath.toLocaleLowerCase()
		);
	});
}

function renameTargetName(
	item: RenameItem,
	nextName: string,
	getDisplayPath: (path: string) => string,
) {
	return fileNameFromPath(
		renameTargetDisplayPath(item, nextName, getDisplayPath),
	);
}

function renameTargetDisplayPath(
	item: RenameItem,
	nextName: string,
	getDisplayPath: (path: string) => string,
) {
	const sourceDisplayPath = normalizeDisplayPath(
		item.kind === "folder" ? item.displayPath : getDisplayPath(item.path),
	).replace(/\/+$/, "");
	const sourceName = fileNameFromPath(sourceDisplayPath);
	const { extension } =
		item.kind === "file" ? splitFileName(sourceName) : { extension: "" };
	const parent =
		item.kind === "folder"
			? item.parentDisplayPath
			: dirname(sourceDisplayPath);
	const targetName = stripMatchingExtension(nextName.trim(), extension);
	return normalizeDisplayPath(
		parent
			? `${parent}/${targetName}${extension}`
			: `${targetName}${extension}`,
	);
}

function stripMatchingExtension(name: string, extension: string) {
	if (!extension) return name;
	return name.toLocaleLowerCase().endsWith(extension.toLocaleLowerCase())
		? name.slice(0, -extension.length)
		: name;
}

function SortOption({
	value,
	label,
}: {
	value: SidebarSortMode;
	label: string;
}) {
	return (
		<Select.Item
			value={value}
			className="flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-start text-[11px] text-foreground outline-hidden select-none data-highlighted:bg-accent"
		>
			<Select.ItemIndicator className="inline-flex" keepMounted>
				<MingcuteCheckLine className="size-3 [[data-selected]_&]:opacity-100 opacity-0" />
			</Select.ItemIndicator>
			<Select.ItemText>{label}</Select.ItemText>
		</Select.Item>
	);
}
